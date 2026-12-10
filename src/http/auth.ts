import crypto from 'crypto';
import express from 'express';
import { supabase } from '../db/supabase';
import { env } from '../config';

export const COOKIE_NAME  = 'swtoken';
export const COOKIE_MAX_S = 30 * 86400;

export interface TokenPayload {
  exp: number;
  id: string;
  login: string;
  display_name: string;
  role: string;
  v: number; // auth_version — tokens without v are invalid
  sid?: string; // app_sessions id — optional, old tokens without sid still work
}

export interface PermEntry { level: 'view' | 'edit'; see_all: boolean; scope?: 'own' | 'branch' | 'all' }

export interface ExtendedSession extends TokenPayload {
  perms: Record<string, PermEntry>; // empty for admin (can() handles admin shortcut)
  branch_id: string | null;
  all_branches: boolean;
  departments: string[];  // dept codes user belongs to
  head_of: string[];      // dept codes user heads
  branches: string[] | 'all'; // branch ids accessible (ТЗ 143 filtering)
}

export function windowSecret(): string {
  return env.WINDOW_SECRET || env.CRON_SECRET;
}

export function makeToken(user: Omit<TokenPayload, 'exp'>): string {
  const exp     = Math.floor(Date.now() / 1000) + COOKIE_MAX_S;
  const payload = Buffer.from(JSON.stringify({ exp, ...user })).toString('base64url');
  const sig     = crypto.createHmac('sha256', windowSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function parseToken(token: string): TokenPayload | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload  = token.slice(0, dot);
  const sig      = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', windowSecret()).update(payload).digest('base64url');
  try {
    const eSig = Buffer.from(expected, 'base64url');
    const gSig = Buffer.from(sig,      'base64url');
    if (eSig.length !== gSig.length) return null;
    if (!crypto.timingSafeEqual(eSig, gSig)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as TokenPayload;
    if (data.exp <= Math.floor(Date.now() / 1000)) return null;
    if (!data.id || !data.login) return null;
    if (data.v === undefined || data.v === null) return null; // reject old tokens without auth_version
    return data;
  } catch { return null; }
}

export function getSession(req: express.Request): TokenPayload | null {
  const header = req.headers.cookie || '';
  const part   = header.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE_NAME + '='));
  const cookieToken = part ? part.slice(COOKIE_NAME.length + 1) : null;
  if (cookieToken) { const s = parseToken(cookieToken); if (s) return s; }
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return parseToken(auth.slice(7));
  return null;
}

// ── Permission cache (30 s TTL) ───────────────────────────────────────────────

interface CacheEntry { session: ExtendedSession; exp: number }
const permCache = new Map<string, CacheEntry>();

// Track last last_seen_at update per session (once per 60s)
const lastSeenUpdates = new Map<string, number>();

export async function getSessionWithPerms(req: express.Request): Promise<ExtendedSession | null> {
  const base = getSession(req);
  if (!base) return null;

  const cached = permCache.get(base.id);
  if (cached && Date.now() < cached.exp && cached.session.v === base.v) {
    // Even with cache hit, still update last_seen_at for active sessions
    if (base.sid) {
      const last = lastSeenUpdates.get(base.sid) ?? 0;
      if (Date.now() - last > 60_000) {
        lastSeenUpdates.set(base.sid, Date.now());
        void Promise.resolve(supabase.from('app_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', base.sid)).catch(() => {});
      }
    }
    return cached.session;
  }

  const { data: user } = await supabase
    .from('app_users')
    .select('auth_version, is_active, fired_at, position_id, custom_permissions, branch_id, all_branches, is_dietitian, full_name')
    .eq('id', base.id)
    .maybeSingle();

  if (!user || !user.is_active || user.fired_at || user.auth_version !== base.v) return null;

  // Check session revocation (sid present = new login with session tracking)
  if (base.sid) {
    const { data: sess } = await supabase
      .from('app_sessions').select('revoked_at').eq('id', base.sid).maybeSingle();
    if (sess?.revoked_at) return null;
    // Update last_seen_at once per 60s
    const last = lastSeenUpdates.get(base.sid) ?? 0;
    if (Date.now() - last > 60_000) {
      lastSeenUpdates.set(base.sid, Date.now());
      void Promise.resolve(supabase.from('app_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', base.sid)).catch(() => {});
    }
  }

  let perms: Record<string, PermEntry> = {};
  if (base.role !== 'admin') {
    let rows: Array<{ perm_key: string; level: string; see_all: boolean; scope?: string | null }> | null = null;
    if (user.custom_permissions) {
      const { data } = await supabase
        .from('app_user_permissions')
        .select('perm_key, level, see_all, scope')
        .eq('user_id', base.id);
      rows = data;
    } else if (user.position_id) {
      const { data } = await supabase
        .from('app_position_permissions')
        .select('perm_key, level, see_all, scope')
        .eq('position_id', user.position_id);
      rows = data;
    }
    for (const r of rows || []) {
      const sc = (r.scope as 'own' | 'branch' | 'all' | null) ?? 'branch';
      perms[r.perm_key] = { level: r.level as 'view' | 'edit', see_all: Boolean(r.see_all), scope: sc };
    }
    // is_dietitian flag: grant reports.dietitian + chats.main edit if not already at edit level
    if (user.is_dietitian) {
      const rd = perms['reports.dietitian'];
      if (!rd || rd.level !== 'edit') perms['reports.dietitian'] = { level: 'edit', see_all: rd?.see_all ?? false, scope: rd?.scope ?? 'branch' };
      const cm = perms['chats.main'];
      if (!cm || cm.level !== 'edit') perms['chats.main'] = { level: 'edit', see_all: cm?.see_all ?? false, scope: cm?.scope ?? 'branch' };
    }
  }

  // Load departments and branches
  const [deptRows, branchRows] = await Promise.all([
    supabase.from('app_user_departments').select('dept_code').eq('user_id', base.id),
    supabase.from('app_user_branches').select('branch_id').eq('user_id', base.id),
  ]);
  const departments = (deptRows.data || []).map(r => r.dept_code as string);
  const userBranchIds = (branchRows.data || []).map(r => r.branch_id as string);

  // Determine head_of: departments where this user is head_user_id
  const { data: headDepts } = await supabase
    .from('app_departments')
    .select('code, perm_blocks')
    .eq('head_user_id', base.id)
    .eq('is_archived', false);
  const head_of = (headDepts || []).map(d => d.code as string);

  // Dept head scope boost: for each dept this user heads, raise scope to 'all' on matching perm_blocks keys
  if (head_of.length > 0 && base.role !== 'admin') {
    for (const dept of headDepts || []) {
      const blocks = (dept.perm_blocks as string[] | null) ?? [];
      for (const blockKey of blocks) {
        for (const key of Object.keys(perms)) {
          if (key === blockKey || key.startsWith(blockKey + '.')) {
            if (perms[key].scope !== 'all') {
              perms[key] = { ...perms[key], scope: 'all', see_all: true };
            }
          }
        }
      }
    }
  }

  const branches: string[] | 'all' = Boolean(user.all_branches) ? 'all' : userBranchIds;

  const extended: ExtendedSession = {
    ...base,
    perms,
    branch_id: (user.branch_id as string | null) ?? null,
    all_branches: Boolean(user.all_branches),
    departments,
    head_of,
    branches,
  };
  permCache.set(base.id, { session: extended, exp: Date.now() + 30_000 });
  return extended;
}

export function invalidateUserCache(userId: string): void {
  permCache.delete(userId);
}

export async function invalidatePositionCache(positionId: string): Promise<void> {
  const { data } = await supabase
    .from('app_users')
    .select('id')
    .eq('position_id', positionId)
    .eq('custom_permissions', false);
  for (const u of data || []) permCache.delete(u.id as string);
}

export function requirePerm(
  req: express.Request, res: express.Response,
  key: string, level: 'view' | 'edit' = 'view',
  session: ExtendedSession | null,
): session is ExtendedSession {
  if (!session) { res.status(401).json({ error: 'Unauthorized' }); return false; }
  if (can(session, key, level)) return true;
  res.status(403).json({ error: 'Нет доступа' });
  return false;
}

export function can(session: ExtendedSession | null, permKey: string, level: 'view' | 'edit' = 'view'): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  const p = session.perms[permKey];
  if (!p) return false;
  return level === 'view' ? true : p.level === 'edit';
}

export function seeAll(session: ExtendedSession | null, permKey: string): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  return Boolean(session.perms[permKey]?.see_all);
}

export function scopeOf(session: ExtendedSession | null, permKey: string): 'own' | 'branch' | 'all' {
  if (!session) return 'own';
  if (session.role === 'admin') return 'all';
  return session.perms[permKey]?.scope ?? 'branch';
}

export function allowedBranches(session: ExtendedSession, permKey: string): string[] | 'all' {
  if (session.role === 'admin') return 'all';
  const sc = scopeOf(session, permKey);
  if (sc === 'all' || session.all_branches) return 'all';
  // 'branch' or 'own' → return user's branches list
  return session.branches === 'all' ? 'all' : session.branches;
}

// ── Auth helpers ──────────────────────────────────────────────────────────────

export function requireAuth(req: express.Request, res: express.Response): boolean {
  if (getSession(req)) return true;
  res.status(401).json({ error: 'Unauthorized' });
  return false;
}

export function requireAdmin(req: express.Request, res: express.Response): boolean {
  const session = getSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthorized' }); return false; }
  if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return false; }
  return true;
}

// ── Login log ─────────────────────────────────────────────────────────────────

export async function writeLoginLog(
  userId: string | null,
  login: string,
  ok: boolean,
  reason: string | null,
  ip: string,
  ua: string,
): Promise<void> {
  try {
    await supabase.from('app_login_log').insert({
      user_id: userId,
      login,
      ok,
      reason,
      ip,
      user_agent: ua,
    });
  } catch (e) {
    console.error('[writeLoginLog]', e);
  }
}

// ── DB-based rate limiter (replaces in-memory failMap) ────────────────────────

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX       = 10;

export async function checkLoginRate(login: string, ip: string): Promise<{ ok: boolean; waitMin: number }> {
  try {
    const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
    const { count } = await supabase
      .from('app_login_log')
      .select('*', { count: 'exact', head: true })
      .eq('login', login)
      .eq('ip', ip)
      .eq('ok', false)
      .gte('created_at', since);
    if ((count ?? 0) >= RATE_MAX) return { ok: false, waitMin: 15 };
    return { ok: true, waitMin: 0 };
  } catch {
    return { ok: true, waitMin: 0 }; // fail open if DB is unavailable
  }
}

// ── Legacy helpers — kept for callers not yet updated ─────────────────────────

export function getToken(req: express.Request): string | null {
  const header = req.headers.cookie || '';
  const part   = header.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE_NAME + '='));
  return part ? part.slice(COOKIE_NAME.length + 1) : null;
}

export function verifyToken(token: string): boolean {
  return parseToken(token) !== null;
}
