import { supabase } from '../db/supabase';
import { onlineIds } from './presence';
import { dbAls } from './dbContext';
import type { Request, Response, NextFunction } from 'express';

// ── Path normalization ──────────────────────────────────────────────────────
const UUID_RE = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const NUM_RE  = /\/\d+/g;
function normalizePath(p: string): string {
  return p.replace(UUID_RE, '/:id').replace(NUM_RE, '/:id');
}

// ── Window buffers ──────────────────────────────────────────────────────────
const MAX_BUF = 20_000;
let reqBuf:   number[] = [];
let dbMsBuf:  number[] = []; // per-request average DB call ms
let count4xx  = 0;
let count5xx  = 0;
let reqCount  = 0;

interface SlowEntry { route: string; method: string; ms: number; user_id: string | null }
let slowBuf: SlowEntry[] = [];

interface ErrEntry  { route: string; method: string; status: number; ms: number; user_id: string | null; text: string }
let errBuf:  ErrEntry[] = [];
let errPerMin = 0;
let errMinTs  = Date.now();

let dbErrStreak = 0;

// ── Minute-level system snapshots ───────────────────────────────────────────
interface MinSnap { rss: number; heap: number; cpu: number }
let minSnaps:  MinSnap[] = [];
let prevCpu    = process.cpuUsage();
let prevCpuTs  = Date.now();

// ── Event-loop lag (simple measure via setInterval drift) ───────────────────
let elLag = 0;
function measureElLag() {
  const t0 = Date.now();
  setImmediate(() => { elLag = Date.now() - t0; });
}

// ── DB latency probe ────────────────────────────────────────────────────────
let dbPingMs = 0;

async function pingDb() {
  try {
    const t0 = Date.now();
    await supabase.from('crm_settings').select('key').limit(1);
    dbPingMs = Date.now() - t0;
  } catch {}
}

// ── Window state ────────────────────────────────────────────────────────────
let windowStart = Date.now();

// ── Alerts ──────────────────────────────────────────────────────────────────
let consecutiveHighP95 = 0;
const alertLastSent: Record<string, number> = {};
const ALERT_COOLDOWN = 60 * 60_000;

// ── Public record functions ─────────────────────────────────────────────────
export function recordRequest(route: string, method: string, status: number, ms: number, userId: string | null) {
  reqCount++;
  if (status >= 400 && status < 500) count4xx++;
  if (status >= 500) {
    count5xx++;
    _addError(route, method, status, ms, userId, '');
  }
  if (ms > 500 && slowBuf.length < 200) slowBuf.push({ route, method, ms, user_id: userId });
  if (reqBuf.length >= MAX_BUF) {
    reqBuf[Math.floor(Math.random() * MAX_BUF)] = ms;
  } else {
    reqBuf.push(ms);
  }
}

function _addError(route: string, method: string, status: number, ms: number, userId: string | null, text: string) {
  const now = Date.now();
  if (now - errMinTs > 60_000) { errPerMin = 0; errMinTs = now; }
  if (errPerMin < 100) {
    errBuf.push({ route, method, status, ms, user_id: userId, text: text.substring(0, 500) });
    errPerMin++;
  }
}

export function addMonitorError(route: string, method: string, userId: string | null, text: string) {
  _addError(route, method, 500, 0, userId, text);
}

export function recordDbError()   { dbErrStreak++; }
export function recordDbSuccess() { dbErrStreak = 0; }

export function recordDbRequestTime(totalMs: number, calls: number): void {
  if (calls > 0 && totalMs > 0) {
    const avg = Math.round(totalMs / calls);
    if (dbMsBuf.length >= MAX_BUF) dbMsBuf[Math.floor(Math.random() * MAX_BUF)] = avg;
    else dbMsBuf.push(avg);
  }
}

/** Lightweight monitor middleware. */
export function monitorMiddleware(req: Request, res: Response, next: NextFunction) {
  const p = req.path;
  if (
    p === '/kviz/api/live' || p === '/api/tv/stream' || p === '/kviz/api/status' ||
    p === '/health' || p.startsWith('/kb-img/') ||
    (req.method === 'GET' && /\.(js|css|png|jpg|ico|woff2?|map|svg|webp)$/.test(p))
  ) return next();

  const ctx = { calls: 0, ms: 0 };
  const t0 = process.hrtime.bigint();
  dbAls.run(ctx, () => {
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const uid = (req as unknown as Record<string, unknown>)._userId as string | null ?? null;
      const route = normalizePath(p);
      recordRequest(route, req.method, res.statusCode, Math.round(ms), uid);
      recordDbRequestTime(ctx.ms, ctx.calls);
      if (ms > 500 && ctx.calls > 0) {
        console.log(`[slow] ${req.method} ${route} ${Math.round(ms)}ms db=${ctx.calls} dbMs=${Math.round(ctx.ms)}`);
      }
    });
    next();
  });
}

// ── 5-min flush ─────────────────────────────────────────────────────────────
function percentile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.ceil(p / 100 * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

async function flushWindow() {
  const durationSec = Math.max(1, (Date.now() - windowStart) / 1000);
  const p50  = percentile(reqBuf, 50);
  const p95  = percentile(reqBuf, 95);
  const p99  = percentile(reqBuf, 99);
  const rps  = parseFloat((reqCount / durationSec).toFixed(3));
  const online = onlineIds().length;

  const maxRss  = minSnaps.length ? Math.max(...minSnaps.map(m => m.rss))  : Math.round(process.memoryUsage().rss  / 1024 / 1024);
  const maxHeap = minSnaps.length ? Math.max(...minSnaps.map(m => m.heap)) : Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
  const maxCpu  = minSnaps.length ? Math.max(...minSnaps.map(m => m.cpu))  : 0;

  const slowRoutes: Array<{ route: string; p95: number }> = [];
  if (slowBuf.length) {
    const rm = new Map<string, number[]>();
    for (const s of slowBuf) { const k = `${s.method} ${s.route}`; (rm.get(k) ?? (rm.set(k, []), rm.get(k)!)).push(s.ms); }
    [...rm.entries()].sort((a, b) => percentile(b[1], 95) - percentile(a[1], 95)).slice(0, 10)
      .forEach(([route, ms]) => slowRoutes.push({ route, p95: Math.round(percentile(ms, 95)) }));
  }

  try {
    await supabase.from('app_metrics_5m').insert({
      bucket_at: new Date(windowStart).toISOString(),
      req_count: reqCount, rps, p50_ms: Math.round(p50), p95_ms: Math.round(p95), p99_ms: Math.round(p99),
      err_4xx: count4xx, err_5xx: count5xx,
      rss_mb: maxRss, heap_mb: maxHeap, cpu_pct: maxCpu,
      loop_lag_ms: elLag,
      online_users: online,
      top_routes: slowRoutes,
    });
  } catch (e) { console.warn('[monitor] metrics insert:', e); }

  if (slowBuf.length) {
    try {
      await supabase.from('app_api_slow').insert(
        slowBuf.map(s => ({ route: s.route, method: s.method, ms: s.ms, user_id: s.user_id }))
      );
    } catch (e) { console.warn('[monitor] slow insert:', e); }
  }

  if (errBuf.length) {
    try {
      await supabase.from('app_api_errors').insert(
        errBuf.map(e => ({ route: e.route, method: e.method, status: e.status, ms: e.ms, user_id: e.user_id, message: e.text }))
      );
    } catch (e) { console.warn('[monitor] err insert:', e); }
  }

  await checkAlerts(Math.round(p95), count5xx, maxRss, durationSec);

  // Reset
  reqBuf = []; dbMsBuf = []; count4xx = 0; count5xx = 0; reqCount = 0;
  slowBuf = []; errBuf = []; minSnaps = []; dbErrStreak = 0;
  windowStart = Date.now();
}

async function checkAlerts(p95: number, fivexx: number, rss: number, durSec: number) {
  const { data } = await supabase.from('crm_settings').select('value').eq('key', 'monitor.p95_alert_ms').maybeSingle();
  const threshold = Number((data as null | { value: unknown })?.value ?? 1500);

  if (p95 > threshold) {
    consecutiveHighP95++;
    if (consecutiveHighP95 >= 2) {
      await doSendAlert('p95', p95, threshold, `p95 = ${p95} мс (порог ${threshold} мс)`,
        `p95 latency выше порога ${threshold} мс два окна подряд. Последнее: ${p95} мс.`);
    }
  } else { consecutiveHighP95 = 0; }

  if (fivexx >= 10) await doSendAlert('errors_5xx', fivexx, 10, `5xx ошибок: ${fivexx} за окно`,
    `За ${Math.round(durSec / 60)} мин: ${fivexx} ошибок 5xx.`);

  if (rss > 450) await doSendAlert('memory', rss, 450, `Память RSS = ${rss} МБ`,
    `RSS процесса ${rss} МБ (порог 450 МБ). Возможна утечка памяти.`);

  if (dbErrStreak >= 3) await doSendAlert('db_down', dbErrStreak, 3, `3 ошибки базы данных подряд`,
    `Supabase недоступен (3 ошибки подряд). Проверьте статус базы.`);
}

async function doSendAlert(kind: string, value: number, threshold: number, subject: string, body: string) {
  const now = Date.now();
  if ((alertLastSent[kind] ?? 0) + ALERT_COOLDOWN > now) return;
  alertLastSent[kind] = now;

  try { await supabase.from('app_monitor_alerts').insert({ kind, value, threshold, channel: 'email', sent_at: new Date().toISOString() }); } catch {}

  if (!process.env.ALERT_EMAIL) { console.warn(`[monitor alert] ${kind}: ${subject}`); return; }
  try {
    const { alertError } = await import('./mail') as typeof import('./mail');
    await alertError(`monitor.${kind}`, `${subject}\n\n${body}\n\nСервер: ${process.env.PUBLIC_BASE_URL ?? ''}`);
  } catch (e) { console.warn('[monitor] mail:', e); }
}

// ── Minute tick ─────────────────────────────────────────────────────────────
function minuteTick() {
  const mem  = process.memoryUsage();
  const now  = Date.now();
  const cu   = process.cpuUsage(prevCpu);
  const elap = Math.max(1, (now - prevCpuTs) / 1000);
  const cpu  = parseFloat(((cu.user + cu.system) / 1e6 / elap * 100).toFixed(1));
  prevCpu   = process.cpuUsage();
  prevCpuTs = now;
  minSnaps.push({ rss: Math.round(mem.rss / 1024 / 1024), heap: Math.round(mem.heapUsed / 1024 / 1024), cpu });
  if (minSnaps.length > 10) minSnaps.shift();
  measureElLag();
}

// ── Hourly cleanup ──────────────────────────────────────────────────────────
async function hourlyCleanup() {
  const now = new Date();
  const cut24h = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const cut30d = new Date(now.getTime() - 30 * 86400_000).toISOString();
  const cut90d = new Date(now.getTime() - 90 * 86400_000).toISOString();
  const cut60d = new Date(now.getTime() - 60 * 86400_000).toISOString();
  const tasks = [
    () => supabase.from('app_idempotency_keys').delete().lt('created_at', cut24h),
    () => supabase.from('app_api_errors').delete().lt('at', cut30d),
    () => supabase.from('app_api_slow').delete().lt('at', cut30d),
    () => supabase.from('app_client_perf').delete().lt('at', cut30d),
    () => supabase.from('app_metrics_5m').delete().lt('bucket_at', cut90d),
    () => supabase.from('app_auth_codes').delete().lt('created_at', cut90d),
    () => supabase.from('app_client_errors').delete().lt('day', cut60d.slice(0, 10)),
    () => supabase.from('app_uptime_events').delete().lt('started_at', cut60d),
  ];
  for (const t of tasks) {
    try { await t(); }
    catch (e) { console.warn('[monitor cleanup]', e); }
  }
}

// ── Current snapshot for API ─────────────────────────────────────────────────
export function currentSnapshot() {
  const durationSec = Math.max(1, (Date.now() - windowStart) / 1000);
  const p95  = percentile(reqBuf, 95);
  const rps  = parseFloat((reqCount / durationSec).toFixed(3));
  const mem  = process.memoryUsage();
  return {
    online:      onlineIds().length,
    p95:         Math.round(p95),
    rps,
    count_5xx:   count5xx,
    mem_rss_mb:  Math.round(mem.rss  / 1024 / 1024),
    mem_heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
    req_count:   reqCount,
    window_start: new Date(windowStart).toISOString(),
    el_lag_ms:   elLag,
    db_p50_ms:   Math.round(percentile(dbMsBuf, 50)),
    db_p95_ms:   Math.round(percentile(dbMsBuf, 95)),
    db_ping_ms:  dbPingMs,
  };
}

/** Call once from src/index.ts after setting up routes. */
export function startMonitor() {
  setInterval(() => flushWindow().catch(e => console.warn('[monitor] flush:', e)), 5 * 60_000);
  setInterval(minuteTick, 60_000);
  setInterval(() => hourlyCleanup().catch(e => console.warn('[monitor] cleanup:', e)), 3600_000);
  setInterval(measureElLag, 60_000);
  setInterval(() => pingDb().catch(() => {}), 5 * 60_000);
  minuteTick(); // initial snapshot
  void pingDb(); // first measurement
}
