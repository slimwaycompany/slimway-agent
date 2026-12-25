import nodemailer from 'nodemailer';
import { env } from '../config';
import { supabase } from '../db/supabase';
import { isStaging } from './appEnv';

const COOLDOWN_MS = 2 * 3600 * 1000; // max 1 alert per type per 2 hours

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
});

async function canSend(alertType: string): Promise<boolean> {
  const { data } = await supabase
    .from('alert_throttle')
    .select('last_sent_at')
    .eq('alert_type', alertType)
    .maybeSingle();
  if (!data) return true;
  return Date.now() - new Date(data.last_sent_at as string).getTime() > COOLDOWN_MS;
}

async function markSent(alertType: string): Promise<void> {
  await supabase.from('alert_throttle').upsert(
    { alert_type: alertType, last_sent_at: new Date().toISOString() },
    { onConflict: 'alert_type' },
  );
}

async function send(subject: string, body: string): Promise<void> {
  const to = isStaging ? (env.STAGING_MAIL_TO || null) : env.ALERT_EMAIL;
  if (!to) return;
  try {
    await transporter.sendMail({ from: env.SMTP_USER, to, subject, text: body });
    console.log('[mail] sent:', subject);
  } catch (e) {
    console.error('[mail] sendMail error:', (e as Error).message);
  }
}

export async function alertError(errorKey: string, message: string): Promise<void> {
  if (!(await canSend(errorKey))) return;
  await markSent(errorKey);
  const tag = env.TRIAL_AGENT_DRY_RUN ? '[DRY] ' : '';
  await send(
    `${tag}[SlimWay Agent] Ошибка: ${errorKey}`,
    String(message).substring(0, 2000),
  );
}

export async function alertAuthError(): Promise<void> {
  const key = 'AUTH_ERROR';
  if (!(await canSend(key))) return;
  await markSent(key);
  await send(
    '[SlimWay Agent] Ошибка авторизации Fitbase',
    'Fitbase вернул 401/403. Проверить FITBASE_TOKEN.',
  );
}

export async function sendDailySummary(subject: string, body: string): Promise<void> {
  await send(subject, body);
}

// ── Transactional auth mail (no throttle) ────────────────────────────────────

export async function sendAuthMail(
  to: string, subject: string, html: string, text: string,
): Promise<{ ok: true } | { error: string }> {
  try {
    await transporter.sendMail({ from: env.SMTP_USER, to, subject, html, text });
    return { ok: true };
  } catch (smtpErr) {
    const smtpMsg = (smtpErr as Error).message;
    // Relay fallback when SMTP port is blocked
    if (env.MAIL_RELAY_URL && env.MAIL_RELAY_SECRET) {
      try {
        const r = await fetch(env.MAIL_RELAY_URL, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: env.MAIL_RELAY_SECRET, to, subject, html, text }),
          signal: AbortSignal.timeout(15_000),
        });
        if (r.ok) return { ok: true };
        const body = await r.text().catch(() => '');
        return { error: `relay: ${r.status} ${body.slice(0, 200)}` };
      } catch (relayErr) {
        return { error: `smtp: ${smtpMsg}; relay: ${(relayErr as Error).message}` };
      }
    }
    return { error: smtpMsg };
  }
}
