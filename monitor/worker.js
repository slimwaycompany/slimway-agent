/**
 * SlimWay independent monitor — Cloudflare Worker
 * Checks /health, /health/deep, /login every 2 minutes via cron.
 * State (failure counts, last check, alert timestamps) stored in KV binding STATE.
 * Sends alerts via email (MAIL_RELAY) and optionally Telegram.
 * No imports from CRM code — fully independent.
 */

const SLOW_DEFAULT = 5000;

// ── Helpers ───────────────────────────────────────────────────────────────────

function almatyTime(d = new Date()) {
  const utc5 = new Date(d.getTime() + 5 * 3600_000);
  return utc5.toISOString().replace('T', ' ').slice(0, 16) + ' (UTC+5)';
}

async function probe(url, timeout) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeout);
  const t0 = Date.now();
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(id);
    return { ok: res.ok, status: res.status, ms: Date.now() - t0, body: res };
  } catch (e) {
    clearTimeout(id);
    return { ok: false, status: null, ms: Date.now() - t0, error: String(e) };
  }
}

async function sendEmail(env, subject, body) {
  if (!env.MAIL_RELAY_URL || !env.MAIL_RELAY_SECRET || !env.ALERT_TO) return false;
  try {
    const res = await fetch(env.MAIL_RELAY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-relay-secret': env.MAIL_RELAY_SECRET },
      body: JSON.stringify({ to: env.ALERT_TO, subject, body }),
    });
    return res.ok;
  } catch { return false; }
}

async function sendTelegram(env, text) {
  if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TG_CHAT_ID, text, parse_mode: 'HTML' }),
    });
    return res.ok;
  } catch { return false; }
}

async function sendAlert(env, subject, text) {
  const channels = (env.ALERT_CHANNELS || 'email').split(',').map(s => s.trim());
  const tasks = [];
  if (channels.includes('email')) tasks.push(sendEmail(env, subject, text));
  if (channels.includes('telegram')) tasks.push(sendTelegram(env, `<b>${subject}</b>\n${text}`));
  const results = await Promise.all(tasks);

  // Retry failed channels after 2 min via KV flag
  const failed = channels.filter((_, i) => !results[i]);
  if (failed.length) {
    await env.STATE.put('retry_alert', JSON.stringify({ subject, text, channels: failed, at: Date.now() }), { expirationTtl: 300 });
  }
  return results.some(Boolean);
}

// ── POST /health/events back to server ───────────────────────────────────────

async function reportEvent(env, check_name, status, started_at, ended_at, duration_s, details) {
  if (!env.SERVER_URL || !env.HEALTH_SECRET) return;
  try {
    await fetch(`${env.SERVER_URL}/health/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-health-secret': env.HEALTH_SECRET },
      body: JSON.stringify({ check_name, status, started_at, ended_at, duration_s, details }),
    });
  } catch {}
}

// ── Main check logic ──────────────────────────────────────────────────────────

async function runChecks(env) {
  if (!env.SERVER_URL) return { error: 'SERVER_URL not set' };

  const slowMs = Number(env.SLOW_MS || SLOW_DEFAULT);
  const now = new Date();
  const results = {};

  // /health — 10s limit
  const h = await probe(`${env.SERVER_URL}/health`, 10_000);
  results.site = { ok: h.ok, status: h.status, ms: h.ms };

  // /health/deep — 10s limit, requires HEALTH_SECRET header
  if (env.HEALTH_SECRET) {
    const d = await probe(`${env.SERVER_URL}/health/deep`, 10_000);
    // deep needs x-health-secret header; probe doesn't send it, so it returns 404 (expected)
    // We use a custom fetch here
    const deepResult = await (async () => {
      const ctrl = new AbortController();
      const id = setTimeout(() => ctrl.abort(), 10_000);
      const t0 = Date.now();
      try {
        const res = await fetch(`${env.SERVER_URL}/health/deep`, {
          headers: { 'x-health-secret': env.HEALTH_SECRET },
          signal: ctrl.signal,
        });
        clearTimeout(id);
        const ms = Date.now() - t0;
        let body = null;
        try { body = await res.json(); } catch {}
        return { ok: res.ok, status: res.status, ms, body };
      } catch (e) {
        clearTimeout(id);
        return { ok: false, status: null, ms: Date.now() - t0, error: String(e) };
      }
    })();
    results.deep = { ok: deepResult.ok, status: deepResult.status, ms: deepResult.ms, version: deepResult.body?.version };
    void d; // unused plain probe
  }

  // /login — must respond 200 and contain a form
  const loginResult = await (async () => {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), 10_000);
    const t0 = Date.now();
    try {
      const res = await fetch(`${env.SERVER_URL}/login`, { signal: ctrl.signal });
      clearTimeout(id);
      const ms = Date.now() - t0;
      const text = await res.text();
      return { ok: res.ok && text.includes('<form'), status: res.status, ms, hasForm: text.includes('<form') };
    } catch (e) {
      clearTimeout(id);
      return { ok: false, status: null, ms: Date.now() - t0 };
    }
  })();
  results.login = { ok: loginResult.ok, status: loginResult.status, ms: loginResult.ms };

  // Determine overall status
  const allOk = results.site.ok && (!results.deep || results.deep.ok) && results.login.ok;
  const slow = Object.values(results).some(r => r.ms > slowMs);

  return { ok: allOk, slow, results, now: now.toISOString(), version: results.deep?.version };
}

// ── Scheduled cron handler ────────────────────────────────────────────────────

async function handleScheduled(env) {
  const check = await runChecks(env);
  const slowMs = Number(env.SLOW_MS || SLOW_DEFAULT);
  const now = Date.now();

  // Load state
  const stateRaw = await env.STATE.get('state', 'json') || {};
  const failCount = stateRaw.failCount || 0;
  const slowCount = stateRaw.slowCount || 0;
  const isDown = stateRaw.isDown || false;
  const isSlow = stateRaw.isSlow || false;
  const downSince = stateRaw.downSince || null;
  const slowSince = stateRaw.slowSince || null;
  const lastAlertAt = stateRaw.lastAlertAt || 0;
  const lastVersion = stateRaw.lastVersion || null;

  const currentVersion = check.version || null;
  const versionChanged = currentVersion && lastVersion && currentVersion !== lastVersion;

  let newState = { ...stateRaw, lastCheck: check.now, lastVersion: currentVersion || lastVersion };

  if (!check.ok) {
    const newFail = failCount + 1;
    newState.failCount = newFail;
    newState.slowCount = 0;

    if (newFail >= 2 && !isDown) {
      // Transition to down
      newState.isDown = true;
      newState.downSince = check.now;
      newState.isSlow = false;
      newState.slowSince = null;
      newState.lastAlertAt = now;

      const failing = Object.entries(check.results || {})
        .filter(([, r]) => !r.ok)
        .map(([name, r]) => `${name}: ${r.status ?? 'нет ответа'} (${r.ms}мс)`)
        .join(', ');
      const suffix = versionChanged ? ' (после обновления)' : '';
      await sendAlert(env, `🔴 Сервер недоступен${suffix}`, `${almatyTime()}\nНе работает: ${failing}`);
      await reportEvent(env, 'site', 'down', check.now, null, null, check.results);
    } else if (isDown && now - lastAlertAt > 30 * 60_000) {
      // Reminder every 30 min
      newState.lastAlertAt = now;
      const mins = downSince ? Math.round((now - new Date(downSince).getTime()) / 60_000) : '?';
      await sendAlert(env, `🔴 Сервер всё ещё недоступен`, `${almatyTime()}\nСбой продолжается ${mins} мин.`);
    }
  } else {
    newState.failCount = 0;

    if (isDown) {
      // Recovered
      newState.isDown = false;
      const dur = downSince ? Math.round((now - new Date(downSince).getTime()) / 1000) : null;
      const suffix = versionChanged ? ' (после обновления)' : '';
      await sendAlert(env, `🟢 Сервер восстановлен${suffix}`, `${almatyTime()}\nВремя сбоя: ${dur != null ? (dur < 60 ? `${dur}с` : `${Math.round(dur/60)}м`) : '?'}`);
      await reportEvent(env, 'site', 'up', downSince || check.now, check.now, dur, check.results);
    }

    // Slow detection
    const anySlow = Object.values(check.results || {}).some(r => r.ms > slowMs);
    if (anySlow) {
      const newSlow = slowCount + 1;
      newState.slowCount = newSlow;
      if (newSlow >= 3 && !isSlow) {
        newState.isSlow = true;
        newState.slowSince = check.now;
        newState.lastAlertAt = now;
        await sendAlert(env, `🟡 Сервер отвечает медленно`, `${almatyTime()}\n>${slowMs}мс три раза подряд`);
        await reportEvent(env, 'site', 'slow', check.now, null, null, check.results);
      }
    } else {
      if (isSlow) {
        const dur = slowSince ? Math.round((now - new Date(slowSince).getTime()) / 1000) : null;
        await reportEvent(env, 'site', 'up', slowSince || check.now, check.now, dur, check.results);
        newState.isSlow = false;
        newState.slowSince = null;
      }
      newState.slowCount = 0;
    }
  }

  // Write state only on change to stay within KV free tier
  const changed = JSON.stringify(newState) !== JSON.stringify(stateRaw);
  if (changed) {
    await env.STATE.put('state', JSON.stringify(newState));
  }

  // Retry pending alert
  const retry = await env.STATE.get('retry_alert', 'json');
  if (retry && retry.at && now - retry.at > 2 * 60_000) {
    await env.STATE.delete('retry_alert');
    const tasks = [];
    if (retry.channels.includes('email')) tasks.push(sendEmail(env, retry.subject, retry.text));
    if (retry.channels.includes('telegram')) tasks.push(sendTelegram(env, `<b>${retry.subject}</b>\n${retry.text}`));
    await Promise.all(tasks);
  }

  return newState;
}

// ── Fetch handler (GET /) ─────────────────────────────────────────────────────

async function handleFetch(request, env) {
  const url = new URL(request.url);

  // GET /test?key=<secret> — send test alert
  if (url.pathname === '/test') {
    if (!env.MONITOR_SECRET || url.searchParams.get('key') !== env.MONITOR_SECRET) {
      return new Response('Unauthorized', { status: 401 });
    }
    await sendAlert(env, '🔔 Тест мониторинга', `${almatyTime()}\nТестовое сообщение от Cloudflare Worker.`);
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
  }

  // GET / — status page
  const state = await env.STATE.get('state', 'json') || {};
  return new Response(JSON.stringify({
    ok: true,
    isDown: state.isDown || false,
    isSlow: state.isSlow || false,
    lastCheck: state.lastCheck || null,
    lastVersion: state.lastVersion || null,
  }), { headers: { 'Content-Type': 'application/json' } });
}

// ── Worker export ─────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    return handleFetch(request, env);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
};
