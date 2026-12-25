import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { env } from '../config';

// ── SQL-224-A guard ──────────────────────────────────────────────────────────

let _sql224AChecked: boolean | null = null;
export async function checkSql224A(): Promise<boolean> {
  if (_sql224AChecked !== null) return _sql224AChecked;
  const { error } = await supabase.from('app_auth_codes').select('id').limit(1);
  _sql224AChecked = !error || (error as any).code !== '42P01';
  return _sql224AChecked;
}

// ── HMAC helpers ─────────────────────────────────────────────────────────────

function hmacKey(): string { return env.WINDOW_SECRET || env.CRON_SECRET; }

export function hashCode(recordId: string, code: string): string {
  return crypto.createHmac('sha256', hmacKey()).update(`${recordId}:${code}`).digest('hex');
}

function safeCompare(a: string, b: string): boolean {
  const ab = Buffer.from(a.padEnd(64, '0').slice(0, 64), 'hex');
  const bb = Buffer.from(b.padEnd(64, '0').slice(0, 64), 'hex');
  return crypto.timingSafeEqual(ab, bb) && a === b;
}

// ── Email mask ───────────────────────────────────────────────────────────────

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const m = local.length <= 1 ? '*' : local[0] + '***' + local[local.length - 1];
  return `${m}@${domain}`;
}

// ── Rate limiters ────────────────────────────────────────────────────────────

type RLBucket = { count: number; resetAt: number };
const RL_1H = 3_600_000;
const rlStaff    = new Map<string, RLBucket>();
const rlEmail    = new Map<string, RLBucket>();
const rlIp       = new Map<string, RLBucket>();
const cooldowns  = new Map<string, number>();  // staffId → last request ms

function consume(map: Map<string, RLBucket>, key: string, limit: number): boolean {
  const now = Date.now();
  let b = map.get(key);
  if (!b || b.resetAt < now) { b = { count: 0, resetAt: now + RL_1H }; map.set(key, b); }
  if (b.count >= limit) return false;
  b.count++;
  return true;
}

export function checkStaffRL(staffId: string, limit: number): boolean { return consume(rlStaff, staffId, limit); }
export function checkEmailRL(email: string, limit: number): boolean   { return consume(rlEmail, email.toLowerCase(), limit); }
export function checkIpRL(ip: string, limit: number): boolean         { return consume(rlIp, ip, limit); }

export function checkAndSetCooldown(staffId: string, seconds = 60): boolean {
  const now = Date.now();
  if (now - (cooldowns.get(staffId) ?? 0) < seconds * 1000) return false;
  cooldowns.set(staffId, now);
  return true;
}

// ── Create email-verify code (6 digits, 15 min, 5 attempts) ─────────────────

export async function createEmailVerifyCode(
  userId: string, email: string, requestedBy: string, ip: string,
): Promise<{ id: string; code: string } | { error: string }> {
  if (!await checkSql224A()) return { error: 'Выполните SQL-224-A' };
  if (!checkAndSetCooldown(userId)) return { error: 'Повторите через 60 секунд' };
  if (!checkStaffRL(userId, 5))     return { error: 'Превышен лимит кодов, попробуйте через час' };
  if (!checkEmailRL(email, 10))     return { error: 'Слишком много запросов на этот адрес' };

  // Cancel previous pending codes
  await supabase.from('app_auth_codes')
    .update({ cancelled_at: new Date().toISOString() })
    .eq('user_id', userId).eq('kind', 'email_verify')
    .is('used_at', null).is('cancelled_at', null);

  const id = crypto.randomUUID();
  const code = String(100000 + Math.floor(Math.random() * 900000));
  const { error } = await supabase.from('app_auth_codes').insert({
    id, user_id: userId, kind: 'email_verify', email,
    secret_hash: hashCode(id, code),
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    attempts: 0, max_attempts: 5,
    send_status: 'queued', requested_by_id: userId, requested_by: requestedBy, ip,
  });
  if (error) return { error: 'Не удалось создать код' };
  return { id, code };
}

// ── Verify email code ────────────────────────────────────────────────────────

export async function verifyEmailCode(
  userId: string, code: string,
): Promise<{ ok: true; recordId: string; email: string } | { error: string }> {
  if (!await checkSql224A()) return { error: 'Выполните SQL-224-A' };

  const { data: recs } = await supabase.from('app_auth_codes')
    .select('id, email, secret_hash, expires_at, attempts, max_attempts')
    .eq('user_id', userId).eq('kind', 'email_verify')
    .is('used_at', null).is('cancelled_at', null)
    .order('created_at', { ascending: false }).limit(1);

  const rec = recs?.[0];
  if (!rec) return { error: 'Код не найден или уже использован' };
  if (new Date(rec.expires_at as string) < new Date()) return { error: 'Срок кода истёк, запросите новый' };

  // Atomic attempt increment — only if attempts < max_attempts
  const { data: upd } = await supabase.from('app_auth_codes')
    .update({ attempts: (rec.attempts as number) + 1 })
    .eq('id', rec.id as string)
    .lt('attempts', rec.max_attempts as number)
    .select('attempts, max_attempts, secret_hash, email, id')
    .maybeSingle();

  if (!upd) {
    await supabase.from('app_auth_codes').update({ cancelled_at: new Date().toISOString() }).eq('id', rec.id as string);
    return { error: 'Превышено число попыток, запросите новый код' };
  }

  if (!safeCompare(hashCode(upd.id as string, code), upd.secret_hash as string)) {
    if ((upd.attempts as number) >= (upd.max_attempts as number)) {
      await supabase.from('app_auth_codes').update({ cancelled_at: new Date().toISOString() }).eq('id', upd.id as string);
      return { error: 'Превышено число попыток, запросите новый код' };
    }
    return { error: 'Неверный код' };
  }

  await supabase.from('app_auth_codes').update({ used_at: new Date().toISOString() }).eq('id', upd.id as string);
  return { ok: true, recordId: upd.id as string, email: upd.email as string };
}

// ── Create password-reset / invite token (32 random bytes, SHA-256 stored) ──

export async function createResetToken(
  userId: string, email: string, kind: 'password_reset' | 'invite',
  requestedById: string, requestedBy: string, ip: string,
): Promise<{ id: string; token: string } | { error: string }> {
  if (!await checkSql224A()) return { error: 'Выполните SQL-224-A' };

  // Rate limit: 60s cooldown + 5/hour per staff
  if (!checkAndSetCooldown(userId)) return { error: 'Повторите через 60 секунд' };
  if (!checkStaffRL(userId, 5))     return { error: 'Превышен лимит ссылок, попробуйте через час' };

  // Cancel previous pending codes of this kind
  await supabase.from('app_auth_codes')
    .update({ cancelled_at: new Date().toISOString() })
    .eq('user_id', userId).eq('kind', kind)
    .is('used_at', null).is('cancelled_at', null);

  const token = crypto.randomBytes(32).toString('base64url');
  const id = crypto.randomUUID();
  const ttlMs = kind === 'invite' ? 72 * 3600_000 : 30 * 60_000;
  const { error } = await supabase.from('app_auth_codes').insert({
    id, user_id: userId, kind, email,
    secret_hash: crypto.createHash('sha256').update(token).digest('hex'),
    expires_at: new Date(Date.now() + ttlMs).toISOString(),
    attempts: 0, max_attempts: 1,
    send_status: 'queued', requested_by_id: requestedById, requested_by: requestedBy, ip,
  });
  if (error) return { error: 'Не удалось создать запись' };
  return { id, token };
}

// ── Redeem a reset/invite token ──────────────────────────────────────────────

export async function redeemResetToken(
  token: string,
): Promise<{ ok: true; userId: string; email: string; codeId: string } | { error: string }> {
  if (!await checkSql224A()) return { error: 'Выполните SQL-224-A' };

  const secretHash = crypto.createHash('sha256').update(token).digest('hex');
  const { data: upd } = await supabase.from('app_auth_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('secret_hash', secretHash)
    .is('used_at', null).is('cancelled_at', null)
    .gt('expires_at', new Date().toISOString())
    .in('kind', ['password_reset', 'invite'])
    .select('id, user_id, email')
    .maybeSingle();

  if (!upd) return { error: 'Ссылка уже использована или устарела' };
  return { ok: true, userId: upd.user_id as string, email: upd.email as string, codeId: upd.id as string };
}

// ── Look up token without redeeming (for /api/reset/check) ──────────────────

export async function checkResetToken(
  token: string,
): Promise<{ ok: true; login: string; email: string } | { error: string }> {
  if (!await checkSql224A()) return { error: 'Выполните SQL-224-A' };

  const secretHash = crypto.createHash('sha256').update(token).digest('hex');
  const { data } = await supabase.from('app_auth_codes')
    .select('user_id, email, expires_at, used_at, cancelled_at')
    .eq('secret_hash', secretHash)
    .in('kind', ['password_reset', 'invite'])
    .maybeSingle();

  if (!data) return { error: 'Ссылка не найдена' };
  if (data.used_at || data.cancelled_at) return { error: 'Ссылка уже использована или отменена' };
  if (new Date(data.expires_at as string) < new Date()) return { error: 'Срок ссылки истёк' };

  const { data: user } = await supabase.from('app_users')
    .select('login, is_active, fired_at').eq('id', data.user_id as string).maybeSingle();
  if (!user || !user.is_active || user.fired_at) return { error: 'Сотрудник деактивирован' };

  return { ok: true, login: user.login as string, email: data.email as string };
}

// ── Mark code send result ────────────────────────────────────────────────────

export async function markCodeSent(id: string, ok: boolean, errMsg?: string): Promise<void> {
  await supabase.from('app_auth_codes').update(
    ok ? { send_status: 'sent' } : { send_status: 'failed', send_error: errMsg?.slice(0, 500) ?? null },
  ).eq('id', id);
}
