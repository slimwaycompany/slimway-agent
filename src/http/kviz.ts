import path from 'path';
import fs from 'fs';
import express, { Router, Application, Request, Response, NextFunction } from 'express';
import { getTeamChatInfo } from './teamChat';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms, requireAdmin, can, invalidateOrgCache } from './auth';
import { PERM_CATALOG as permCatalog } from '../core/permissions';
import { liveBus, emitLive } from '../core/liveBus';
import { buildMeasureRouter } from './measure';
import { buildManagerRouter } from './manager';
import { buildShiftsRouter } from './shifts';
import { buildCashRouter } from './cash';
import { buildInbodyRouter } from './inbody';
import { buildMetricsRouter } from './metrics';
import { buildPayrollRouter } from './payroll';
import { buildFinRouter } from './fin';
import { buildCrmRouter } from './crm';
import { buildCrmLeadsRouter } from './crmLeads';
import { buildCrmAutomationRouter } from './crmAutomation';
import { buildControlRouter } from './control';
import { buildTvRouter, resolveTvBranch } from './tv';
import { addLeadNote } from './fitbase';
import { buildChatsRouter } from './chats';
import { buildKbRouter } from './kb';
import { buildBpRouter } from './bp';
import { buildSkladRouter } from './sklad';
import { buildFinanceRouter } from './finance';
import { buildCashReportsRouter } from './cashReports';
import { buildDocsRouter } from './docs';
import { buildReportVariantsRouter } from './reportVariants';
import { getBuildInfo, getStartedAt } from '../core/serverBoots';
import { getPlanBalances } from '../core/planBalance';
import { buildImportantRouter, invalidateImportantCache } from './important';
import * as presence from '../core/presence';
import { buildProfileRouter } from './profile';
import { buildSearchRouter } from './search';
import { buildLinkPreviewRouter } from './linkPreview';
import { buildMonitorRouter } from './monitor';
import { buildDashboardsRouter } from './dashboards';
import { almatyNow } from '../core/almatyNow';
import { getActiveBranchId, getAllowedBranches, FIRST_BRANCH_ID, checkSql176 } from '../core/branch';
import { getBranchControl } from '../core/branchControl';
import { checkSql167Available, invalidateUserCache } from './auth';
import { studioToday } from '../core/studioToday';
import { dbAls } from '../core/dbContext';
import { countMyActiveTasks } from '../core/tasks';

const CLIENT_DIST = path.resolve(process.cwd(), 'kviz', 'client', 'dist');

function requireKvizAuth(req: Request, res: Response): boolean {
  if (getSession(req)) return true;
  res.status(401).json({ error: 'Unauthorized' });
  return false;
}

function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1);
  if (digits.length === 11 && digits[0] === '7') return '+' + digits;
  return null;
}

// Simple in-memory rate limiter: max 30 req per IP per minute for public /r/ routes
const shareRateMap = new Map<string, { count: number; resetAt: number }>();
function shareRateOk(ip: string): boolean {
  const now = Date.now();
  let entry = shareRateMap.get(ip);
  if (!entry || entry.resetAt < now) { entry = { count: 0, resetAt: now + 60_000 }; shareRateMap.set(ip, entry); }
  entry.count++;
  return entry.count <= 30;
}

// Active live SSE responses (for graceful shutdown)
const liveClients = new Set<Response>();
export function closeAllLiveSse(): void {
  for (const r of liveClients) { try { r.end(); } catch {} }
  liveClients.clear();
}

// sseCounts replaced by src/core/presence

const _weatherCache = new Map<string, { ts: number; data: { icon: string; temp: number; description: string; city?: string } | null; lastOk?: { ts: number; data: { icon: string; temp: number; description: string; city?: string } } }>();

function weatherCodeToIcon(code: number): { icon: string; description: string } {
  if (code === 0)   return { icon: '☀️',  description: 'Ясно' };
  if (code <= 3)    return { icon: '⛅',  description: 'Облачно' };
  if (code <= 48)   return { icon: '🌫️', description: 'Туман' };
  if (code <= 57)   return { icon: '🌦️', description: 'Морось' };
  if (code <= 67)   return { icon: '🌧️', description: 'Дождь' };
  if (code <= 77)   return { icon: '❄️',  description: 'Снег' };
  if (code <= 82)   return { icon: '🌧️', description: 'Ливень' };
  if (code <= 86)   return { icon: '❄️',  description: 'Снегопад' };
  return { icon: '⛈️', description: 'Гроза' };
}

async function fetchWeather(branchId: string): Promise<{ icon: string; temp: number; description: string; city?: string; stale?: boolean } | null> {
  const now = Date.now();
  const cached = _weatherCache.get(branchId);
  if (cached) {
    const ttl = cached.data ? 30 * 60_000 : 2 * 60_000;
    if (now - cached.ts < ttl) {
      if (cached.data) return cached.data;
      // null cached (error) but we have a recent successful one
      if (cached.lastOk && now - cached.lastOk.ts < 3 * 3600_000) return { ...cached.lastOk.data, stale: true };
      return null;
    }
  }
  try {
    const { data: branch } = await supabase.from('crm_branches')
      .select('lat, lon, city').eq('id', branchId).maybeSingle();
    const lat = (branch as Record<string, unknown> | null)?.lat as number | null;
    const lon = (branch as Record<string, unknown> | null)?.lon as number | null;
    const city = (branch as Record<string, unknown> | null)?.city as string | null;
    if (!lat || !lon) {
      console.warn('[weather] нет координат филиала', branchId);
      _weatherCache.set(branchId, { ts: now, data: null, lastOk: cached?.lastOk });
      return null;
    }
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weathercode&timezone=Asia%2FYekaterinburg`;
    const _fetch = (globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>);
    const resp = await _fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) {
      console.warn('[weather] сервис вернул', resp.status);
      _weatherCache.set(branchId, { ts: now, data: null, lastOk: cached?.lastOk });
      if (cached?.lastOk && now - cached.lastOk.ts < 3 * 3600_000) return { ...cached.lastOk.data, stale: true };
      return null;
    }
    const json = await resp.json() as Record<string, unknown>;
    const current = json.current as Record<string, unknown>;
    const temp = Math.round(current.temperature_2m as number);
    const { icon, description } = weatherCodeToIcon(current.weathercode as number);
    const result = { icon, temp, description, ...(city ? { city } : {}) };
    _weatherCache.set(branchId, { ts: now, data: result, lastOk: { ts: now, data: result } });
    return result;
  } catch (e) {
    console.warn('[weather] ошибка запроса:', e);
    _weatherCache.set(branchId, { ts: now, data: null, lastOk: cached?.lastOk });
    if (cached?.lastOk && now - cached.lastOk.ts < 3 * 3600_000) return { ...cached.lastOk.data, stale: true };
    return null;
  }
}

async function geocodeBranch(branchId: string): Promise<{ lat: number; lon: number } | null> {
  const { data: branch } = await supabase.from('crm_branches').select('city').eq('id', branchId).maybeSingle();
  const city = (branch as Record<string, unknown> | null)?.city as string | null;
  if (!city) return null;
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=ru&format=json`;
    const _fetch = (globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<{ ok: boolean; json(): Promise<unknown> }>);
    const resp = await _fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const json = await resp.json() as { results?: Array<{ latitude: number; longitude: number }> };
    const r = json.results?.[0];
    if (!r) return null;
    await supabase.from('crm_branches').update({ lat: r.latitude, lon: r.longitude }).eq('id', branchId);
    _weatherCache.delete(branchId); // invalidate
    return { lat: r.latitude, lon: r.longitude };
  } catch { return null; }
}

function getGreeting(): string {
  const tz = almatyNow();
  const h = tz.getUTCHours();
  if (h >= 5 && h < 12) return 'Доброе утро';
  if (h >= 12 && h < 18) return 'Добрый день';
  if (h >= 18 && h < 23) return 'Добрый вечер';
  return 'Доброй ночи';
}

function topicsFromPath(p: string): string[] {
  if (/\/chats/.test(p)) return ['chats'];
  if (/\/crm\/leads/.test(p) || /\/crm\/lead-tags/.test(p) || /\/crm\/lost-reasons/.test(p)) return ['leads'];
  if (/\/crm\/funnels/.test(p) || /\/crm\/funnel-stages/.test(p)) return ['funnels'];
  if (/\/crm\/lead-tasks/.test(p) || /\/manager\/tasks/.test(p)) return ['lead_tasks'];
  if (/\/crm\/schedule/.test(p) || /\/crm\/booking-labels/.test(p)) return ['schedule'];
  if (/\/crm\/clients/.test(p) || /\/crm\/client-tags/.test(p) || /\/crm\/client-comments/.test(p) || /\/crm\/client-plans/.test(p) || /\/crm\/body-clients/.test(p)) return ['clients'];
  if (/\/crm\/refund/.test(p)) return ['refund.changed', 'kassa.changed', 'clients'];
  if (/\/crm\/kassa/.test(p) || /\/crm\/shifts/.test(p) || /\/crm\/checkout/.test(p)) return ['kassa.changed'];
  if (/\/finance\//.test(p)) return ['finance.changed', 'kassa.changed'];
  if (/\/sklad\//.test(p)) return ['sklad.changed'];
  if (/\/crm\/plans/.test(p) || /\/crm\/plan-items/.test(p) || /\/crm\/promo-codes/.test(p) || /\/crm\/products/.test(p) || /\/crm\/payment-methods/.test(p)) return ['plans'];
  if (/\/measure\//.test(p) || /\/inbody\//.test(p)) return ['measure'];
  if (/\/crm\/bp/.test(p)) return ['bp.changed'];
  if (/\/crm\//.test(p)) return ['settings'];
  return [];
}

// 20-second badge cache per userId:branchId
const badgesCache = new Map<string, { data: unknown; exp: number }>();

function buildRouter(): Router {
  const router = Router();

  // Server-Timing: measure every /kviz/api/* response; skip SSE streams
  router.use('/kviz/api', (req, res, next) => {
    if (req.path === '/live') { next(); return; }
    const t0 = Date.now();
    const origEnd = res.end.bind(res) as typeof res.end;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (res as any).end = (...args: Parameters<typeof origEnd>) => {
      const ms = Date.now() - t0;
      if (!res.headersSent) {
        const ctx = dbAls.getStore();
        const dbPart = ctx && ctx.calls > 0 ? `, db;dur=${Math.round(ctx.ms)};desc="${ctx.calls}q"` : '';
        res.setHeader('Server-Timing', `total;dur=${ms}${dbPart}`);
      }
      if (ms > 500) {
        const len = res.getHeader('content-length') ?? '';
        console.log(`[slow] ${req.method} ${req.path} ${ms}ms${len ? ` ${len}b` : ''}`);
      }
      return origEnd(...args);
    };
    next();
  });

  // Public TV screen and key protected aggregate API. No client identifiers or names leave this route.
  router.get('/api/results/summary', async (req, res) => {
    const expected = process.env.RESULTS_DISPLAY_KEY;
    if (!expected || typeof req.query.key !== 'string' || req.query.key !== expected) { res.status(404).end(); return; }
    try {
      const [{ data: rows, error }, { data: missionRow }] = await Promise.all([
        supabase.from('studio_results').select('cm_lost,kg_lost,fat_kg_lost'),
        supabase.from('studio_settings').select('value').eq('key', 'mission').maybeSingle(),
      ]);
      if (error) { res.status(500).json({ error: 'Не удалось загрузить результаты' }); return; }
      const totals = (rows || []).reduce((a, row) => ({
        cm_lost: a.cm_lost + Number(row.cm_lost || 0),
        kg_lost: a.kg_lost + Number(row.kg_lost || 0),
        fat_kg_lost: a.fat_kg_lost + Number(row.fat_kg_lost || 0),
      }), { cm_lost: 0, kg_lost: 0, fat_kg_lost: 0 });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ...totals, clients: (rows || []).length, mission: String(missionRow?.value || '') });
    } catch (e) { res.status(500).json({ error: 'Не удалось загрузить результаты' }); }
  });

  router.get('/results', async (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    const branchId = await resolveTvBranch(key);
    if (!branchId) { res.status(404).end(); return; }
    if (!fs.existsSync(CLIENT_DIST)) { res.status(404).end(); return; }
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });

  // Staff-only proxy: redirects to /results with key so managers can view without seeing the key in their URL bar
  router.get('/kviz/results-view', (req, res) => {
    if (!getSession(req)) { res.redirect('/login?returnTo=/kviz/results-view'); return; }
    const key = process.env.RESULTS_DISPLAY_KEY;
    if (!key) { res.status(503).send('RESULTS_DISPLAY_KEY не задан'); return; }
    res.redirect(302, `/results?key=${encodeURIComponent(key)}`);
  });

  router.get('/img/logo.png', (_req, res) => {
    const logo = path.resolve(process.cwd(), 'img', 'logo.png');
    if (!fs.existsSync(logo)) { res.status(404).end(); return; }
    res.sendFile(logo);
  });

  // Public: auth status check with permissions
  router.get('/kviz/api/me', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.json({ authed: false }); return; }
    const { data: themeRow } = await supabase.from('app_users').select('ui_theme, ui_tabs_collapsed, ui_tips_enabled').eq('id', session.id).maybeSingle();
    const ui_theme = (themeRow?.ui_theme as string) || 'light';
    const ui_tabs_collapsed = !!(themeRow?.ui_tabs_collapsed);
    const ui_tips_enabled = themeRow?.ui_tips_enabled !== false;
    res.json({ authed: true, id: session.id, login: session.login, display_name: session.display_name, role: session.role, perms: session.perms, ui_theme, ui_tabs_collapsed, ui_tips_enabled, access: session.access ?? {}, subordinates: session.subordinates ?? [], can_change_passwords: session.can_change_passwords ?? false, active_branch_id: session.active_branch_id ?? null });
  });

  // Combined badge counts — 4 queries in parallel, one round-trip instead of four
  router.get('/kviz/api/badges', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const badgeKey = `${session.id}:${branchId}`;
    const badgeHit = badgesCache.get(badgeKey);
    if (badgeHit && Date.now() < badgeHit.exp) { res.json(badgeHit.data); return; }
    const tz = almatyNow();
    const p2 = (n: number) => String(n).padStart(2, '0');
    const today = `${tz.getUTCFullYear()}-${p2(tz.getUTCMonth() + 1)}-${p2(tz.getUTCDate())}`;
    const hasChats = session.role === 'admin' || can(session, 'chats.main', 'view');
    const hasRefunds = session.role === 'admin' || can(session, 'bp.refunds', 'view') || can(session, 'bp.refunds_approve', 'view');
    const hasTasks = session.role === 'admin' || Object.keys(session.perms).some(k => k.startsWith('tasks.')) || Object.keys(session.access).some(k => k.startsWith('tasks.'));
    const hasService = session.role === 'admin' || can(session, 'service.labels', 'view') || can(session, 'service.passport', 'view');
    const [chatsRes, refundsRes, tasksRes, notifRes] = await Promise.all([
      hasChats
        ? supabase.from('crm_chats').select('id', { count: 'exact', head: true }).eq('branch_id', branchId).gt('unread_count', 0)
        : Promise.resolve({ count: 0 }),
      hasRefunds
        ? supabase.from('crm_refund_requests').select('id', { count: 'exact', head: true }).eq('branch_id', branchId).eq('status', 'new')
        : Promise.resolve({ count: 0 }),
      hasTasks
        ? countMyActiveTasks(session.id, branchId).then(n => ({ count: n }))
        : Promise.resolve({ count: 0 }),
      supabase.from('app_notifications').select('id', { count: 'exact', head: true }).eq('user_id', session.id).is('read_at', null),
    ]);
    const serviceAlertRes = hasService
      ? await (supabase as any).from('crm_devices').select('id', { count: 'exact', head: true }).eq('branch_id', branchId).not('blocked_at', 'is', null)
      : { count: 0 };
    const [swRowRes, branchCtrlRes] = await Promise.all([
      supabase.from('crm_settings').select('value').eq('branch_id', FIRST_BRANCH_ID).eq('key', 'ui.sw_enabled').maybeSingle(),
      (session.role === 'admin' || can(session, 'kassa.closings') || can(session, 'bp.z_report_approve') || can(session, 'bp.shift_accept') || can(session, 'bp.shift_accept_approve'))
        ? (async () => {
            try {
              const allowed = getAllowedBranches(session);
              const bids = allowed === 'all' ? [branchId] : (allowed as string[]);
              const ctrl = await getBranchControl(bids, tz);
              return ctrl.cash_not_closed.length + ctrl.shift_not_accepted.filter(s => s.kind === 'today').length + ctrl.cash_diff.length;
            } catch { return 0; }
          })()
        : Promise.resolve(0),
    ]);
    const sw_enabled = (swRowRes.data as null | { value: unknown })?.value !== 'false';
    const teamChatInfo = await getTeamChatInfo(session.id);
    const badgesResult = {
      chats:              (chatsRes.count ?? 0),
      refunds:            (refundsRes.count ?? 0),
      tasks:              (tasksRes.count ?? 0),
      notifications:      (notifRes.count ?? 0),
      summary_alerts:     branchCtrlRes,
      service_alert:      (serviceAlertRes.count ?? 0),
      team_chat_unread:   teamChatInfo.unread,
      team_chat_available: teamChatInfo.available,
      sw_enabled,
    };
    badgesCache.set(badgeKey, { data: badgesResult, exp: Date.now() + 20_000 });
    res.json(badgesResult);
  });

  // GET/PATCH service worker enabled flag (admin only)
  router.get('/kviz/api/crm/settings/sw', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Нет прав' }); return; }
    const { data } = await supabase.from('crm_settings').select('value').eq('branch_id', FIRST_BRANCH_ID).eq('key', 'ui.sw_enabled').maybeSingle();
    res.json({ sw_enabled: (data as null | { value: unknown })?.value !== 'false' });
  });

  router.patch('/kviz/api/crm/settings/sw', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Нет прав' }); return; }
    const { sw_enabled } = req.body as { sw_enabled?: boolean };
    if (typeof sw_enabled !== 'boolean') { res.status(400).json({ error: 'sw_enabled должно быть boolean' }); return; }
    await supabase.from('crm_settings').upsert({ branch_id: FIRST_BRANCH_ID, key: 'ui.sw_enabled', value: String(sw_enabled) }, { onConflict: 'branch_id,key' });
    res.json({ ok: true });
  });

  // Personal theme preference — no special perm required
  router.put('/kviz/api/me/theme', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { ui_theme } = req.body as { ui_theme?: string };
    if (ui_theme !== 'light' && ui_theme !== 'dark') {
      res.status(400).json({ error: 'Допустимые значения темы: light, dark' }); return;
    }
    const { error } = await supabase.from('app_users').update({ ui_theme }).eq('id', session.id);
    if (error) { console.error('theme update error', error); res.status(500).json({ error: 'Ошибка сохранения темы' }); return; }
    res.json({ ok: true });
  });

  // Personal UI flags (tabs_collapsed, tips_enabled) — no special perm required
  router.put('/kviz/api/me/ui', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const body = req.body as { ui_tabs_collapsed?: boolean; ui_tips_enabled?: boolean };
    const patch: Record<string, unknown> = {};
    if (typeof body.ui_tabs_collapsed === 'boolean') patch.ui_tabs_collapsed = body.ui_tabs_collapsed;
    if (typeof body.ui_tips_enabled   === 'boolean') patch.ui_tips_enabled   = body.ui_tips_enabled;
    if (!Object.keys(patch).length) { res.status(400).json({ error: 'Нет допустимых полей' }); return; }
    const { error } = await supabase.from('app_users').update(patch).eq('id', session.id);
    if (error) { console.error('me/ui update', error); res.status(500).json({ error: 'Ошибка сохранения' }); return; }
    res.json({ ok: true });
  });

  // Server status (cached 10 s) — any authenticated user
  let _statusCache: { ts: number; data: unknown } | null = null;
  router.get('/kviz/api/status', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const now = Date.now();
    if (_statusCache && now - _statusCache.ts < 10_000) { res.json(_statusCache.data); return; }

    const { version, commit, built_at } = getBuildInfo();
    const started_at = getStartedAt();
    const uptime_s = started_at ? Math.floor((now - new Date(started_at).getTime()) / 1000) : null;

    const dbStart = Date.now();
    let db_ms: number | null = null;
    let ok = true;
    try {
      const { error } = await supabase.from('crm_branches').select('id').limit(1);
      db_ms = Date.now() - dbStart;
      if (error) ok = false;
    } catch { ok = false; }

    const { data: crashRow } = await supabase
      .from('server_boots')
      .select('ended_at')
      .eq('ended_clean', false)
      .not('ended_at', 'is', null)
      .order('ended_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const last_crash_at = (crashRow as { ended_at?: string } | null)?.ended_at ?? null;
    const last_crash_ago_s = last_crash_at ? Math.floor((now - new Date(last_crash_at).getTime()) / 1000) : null;

    const data = { ok, version, commit, built_at, started_at, uptime_s, db_ms, last_crash_at, last_crash_ago_s };
    _statusCache = { ts: now, data };
    res.json(data);
  });

  // Personal UI prefs (schedule_view, card_style, progress_pos)
  router.get('/kviz/api/me/ui-prefs', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data } = await supabase.from('app_users').select('ui_prefs').eq('id', session.id).maybeSingle();
    res.json((data?.ui_prefs as Record<string, unknown>) ?? {});
  });

  router.put('/kviz/api/me/ui-prefs', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const allowed = ['schedule_view', 'card_style', 'progress_pos', 'show_plan', 'nav_mode', 'nav_mini', 'side_buttons', 'nav_open', 'app_bg'] as const;
    const patch: Record<string, unknown> = {};
    for (const k of allowed) { if ((req.body as Record<string, unknown>)[k] !== undefined) patch[k] = (req.body as Record<string, unknown>)[k]; }
    if (!Object.keys(patch).length) { res.status(400).json({ error: 'Нет допустимых полей' }); return; }
    const { data: row } = await supabase.from('app_users').select('ui_prefs').eq('id', session.id).maybeSingle();
    const merged = { ...(row?.ui_prefs as Record<string, unknown> ?? {}), ...patch };
    const { error } = await supabase.from('app_users').update({ ui_prefs: merged }).eq('id', session.id);
    if (error) { console.error('ui_prefs update', error); res.status(500).json({ error: 'Ошибка сохранения настроек' }); return; }
    res.json({ ok: true });
  });

  // Branch switcher — list of branches the current user has access to
  router.get('/kviz/api/me/branches', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data: allBranches } = await (supabase.from('crm_branches') as any)
      .select('id, short_code, name, city, sort, is_active')
      .order('sort');
    const allowed = getAllowedBranches(session);
    const activeBranchId = getActiveBranchId(session);
    const result = ((allBranches || []) as any[])
      .filter((b: any) => {
        if (b.is_active === false) return false; // SQL-167: is_active column; before SQL-167 is undefined → keep
        if (allowed === 'all') return true;
        return (allowed as string[]).includes(b.id as string);
      })
      .map((b: any) => ({
        id: b.id as string,
        short_code: (b.short_code as string) ?? '',
        name: (b.name as string) ?? '',
        city: (b.city as string) ?? null,
        active: b.id === activeBranchId,
      }));
    res.json({ ok: true, data: result });
  });

  // Set active branch for current user
  router.put('/kviz/api/me/branch', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { branch_id } = req.body as { branch_id?: string };
    if (!branch_id) { res.status(400).json({ error: 'branch_id обязателен' }); return; }
    const allowed = getAllowedBranches(session);
    if (allowed !== 'all' && !(allowed as string[]).includes(branch_id)) {
      res.status(403).json({ error: 'Нет доступа к этому филиалу' }); return;
    }
    const sql167 = await checkSql167Available();
    if (!sql167) { res.status(503).json({ error: 'SQL-167 ещё не выполнен' }); return; }
    const { error } = await (supabase.from('app_users') as any).update({ active_branch_id: branch_id }).eq('id', session.id);
    if (error) { console.error('branch update', error); res.status(500).json({ error: 'Ошибка сохранения' }); return; }
    invalidateUserCache(session.id);
    emitLive({ topic: 'branch.changed', id: session.id, by: branch_id });
    res.json({ ok: true });
  });

  // ── Personal prefs helpers ───────────────────────────────────────────────────

  function prefsTableError(error: { code?: string; message?: string }): string {
    const msg = error.message || '';
    if (error.code === '42P01' || msg.includes('does not exist') || msg.includes('PGRST205'))
      return 'SQL_MISSING';
    return 'OTHER';
  }

  // ── Sounds policy helpers ────────────────────────────────────────────────────

  async function getSoundsPolicy(userId: string): Promise<Record<string, unknown> | null> {
    // Load user's departments
    const { data: memberships } = await supabase.from('app_org_unit_members').select('unit_id').eq('user_id', userId) as { data: Array<{ unit_id: string }> | null };
    const deptIds = (memberships || []).map(u => u.unit_id);
    if (!deptIds.length) return null;

    const { data: setting } = await supabase.from('crm_settings')
      .select('value').eq('branch_id', FIRST_BRANCH_ID).eq('key', 'sounds.policy_by_department').maybeSingle();
    const policyByDept = (setting?.value as Record<string, Record<string, unknown>>) ?? {};

    // Merge: most strict
    let minVol: number | null = null;
    let lockEnabled = false;
    const lockedEvents = new Set<string>();
    for (const deptId of deptIds) {
      const p = policyByDept[deptId];
      if (!p) continue;
      if (p.lock_enabled) lockEnabled = true;
      if (typeof p.min_volume === 'number') {
        if (minVol === null || p.min_volume > minVol) minVol = p.min_volume;
      }
      if (Array.isArray(p.locked_events)) for (const ev of p.locked_events) lockedEvents.add(String(ev));
    }
    if (!lockEnabled && minVol === null && !lockedEvents.size) return null;
    return { lock_enabled: lockEnabled, min_volume: minVol, locked_events: [...lockedEvents] };
  }

  function enforcePolicy(raw: Record<string, unknown>, policy: Record<string, unknown> | null): Record<string, unknown> {
    if (!policy) return raw;
    const result = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
    if (policy.lock_enabled) result.enabled = true;
    const minVol = policy.min_volume as number | null;
    if (typeof minVol === 'number') {
      if (typeof result.volume !== 'number' || result.volume < minVol) result.volume = minVol;
    }
    const locked = Array.isArray(policy.locked_events) ? policy.locked_events as string[] : [];
    if (!result.events || typeof result.events !== 'object') result.events = {};
    const events = result.events as Record<string, Record<string, unknown>>;
    for (const ev of locked) {
      if (!events[ev]) events[ev] = {};
      events[ev].on = true;
      if (typeof minVol === 'number') {
        const evVol = events[ev].volume as number | null | undefined;
        if (evVol !== null && evVol !== undefined && evVol < minVol) events[ev].volume = minVol;
      }
    }
    return result;
  }

  function migrateOldSoundsPrefs(raw: Record<string, unknown>): Record<string, unknown> {
    if (!raw || raw.events !== undefined) return raw;
    // Old format: { enabled: bool, new_lead: bool, ... }
    const OLD_EVENTS = ['new_lead', 'touch_due', 'task_due', 'booking_missed', 'shift_start', 'message', 'feed', 'summary_open'];
    const events: Record<string, Record<string, unknown>> = {};
    for (const k of OLD_EVENTS) {
      if (raw[k] === false) events[k] = { on: false, sound: null, volume: null };
    }
    return { enabled: raw.enabled !== false, volume: raw.volume ?? 70, events };
  }

  // Personal sounds prefs — returns { prefs, policy, effective }
  router.get('/kviz/api/me/prefs/sounds', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data, error } = await supabase.from('app_user_prefs').select('sounds').eq('user_id', session.id).maybeSingle();
    if (error) { console.error('prefs/sounds GET', error.code, error.message); res.json({ prefs: {}, policy: null, effective: {} }); return; }
    const rawPrefs = (data?.sounds as Record<string, unknown>) ?? {};
    const prefs = migrateOldSoundsPrefs(rawPrefs);
    const policy = session.role === 'developer' ? null : await getSoundsPolicy(session.id);
    const effective = enforcePolicy(prefs, policy);
    res.json({ prefs, policy, effective });
  });

  router.put('/kviz/api/me/prefs/sounds', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const body = req.body as Record<string, unknown>;

    // Load existing prefs for merge-patch
    const { data: existing } = await supabase.from('app_user_prefs').select('sounds').eq('user_id', session.id).maybeSingle();
    const currentRaw = (existing?.sounds as Record<string, unknown>) ?? {};
    const current = migrateOldSoundsPrefs(currentRaw);

    // Merge-patch: only update sent fields
    const merged: Record<string, unknown> = { ...current };
    if (typeof body.enabled === 'boolean') merged.enabled = body.enabled;
    if (typeof body.volume === 'number') merged.volume = Math.max(0, Math.min(100, Math.round(body.volume)));
    if (body.events && typeof body.events === 'object') {
      const VALID_EVENTS = ['new_lead', 'touch_due', 'task_due', 'booking_missed', 'shift_start', 'message', 'feed', 'summary_open', 'notify', 'achievement'];
      const VALID_SOUNDS = ['2toon', 'ok', 'classic', 'crash', 'disck', 'error', 'hw', 'old', 'old2', 'rim', 'steam', 'toon'];
      const events = (merged.events as Record<string, Record<string, unknown>>) || {};
      for (const [evKey, evVal] of Object.entries(body.events as Record<string, unknown>)) {
        if (!VALID_EVENTS.includes(evKey)) continue;
        if (!evVal || typeof evVal !== 'object') continue;
        const ev = evVal as Record<string, unknown>;
        const existing = events[evKey] || {};
        const updated: Record<string, unknown> = { ...existing };
        if (typeof ev.on === 'boolean') updated.on = ev.on;
        if (ev.sound === null || (typeof ev.sound === 'string' && VALID_SOUNDS.includes(ev.sound))) updated.sound = ev.sound;
        if (ev.volume === null || (typeof ev.volume === 'number')) updated.volume = ev.volume === null ? null : Math.max(0, Math.min(100, Math.round(ev.volume as number)));
        events[evKey] = updated;
      }
      merged.events = events;
    }

    // Enforce policy
    const policy = session.role === 'developer' ? null : await getSoundsPolicy(session.id);
    const sounds = enforcePolicy(merged, policy);

    const { error } = await supabase.from('app_user_prefs')
      .upsert({ user_id: session.id, sounds, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) {
      console.error('prefs/sounds PUT', error.code, error.message, error.details);
      const kind = prefsTableError(error);
      res.status(kind === 'SQL_MISSING' ? 503 : 500).json({
        error: kind === 'SQL_MISSING' ? 'Не выполнен SQL-169 (таблица app_user_prefs)' : 'Не удалось сохранить настройку',
      });
      return;
    }
    const effective = enforcePolicy(sounds, policy);
    res.json({ ok: true, effective });
  });

  // Geocode branch by city name (admin or settings.branch)
  router.post('/kviz/api/crm/branches/:id/geocode', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branch', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const coords = await geocodeBranch(req.params.id);
    if (!coords) { res.status(404).json({ error: 'Город не найден или не задан' }); return; }
    res.json({ ok: true, lat: coords.lat, lon: coords.lon });
  });

  // Sounds policy by department (admin or settings.sounds)
  router.get('/kviz/api/settings/sounds/policy', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.sounds')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const [{ data: depts }, { data: setting }] = await Promise.all([
      supabase.from('app_org_units').select('id, name').eq('kind', 'department').eq('is_archived', false).order('name'),
      supabase.from('crm_settings').select('value').eq('branch_id', FIRST_BRANCH_ID).eq('key', 'sounds.policy_by_department').maybeSingle(),
    ]);
    const config = (setting?.value as Record<string, unknown>) ?? {};
    res.json({ departments: depts || [], config });
  });

  router.put('/kviz/api/settings/sounds/policy', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.sounds', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const body = req.body as Record<string, unknown>;
    if (!body.config || typeof body.config !== 'object') {
      res.status(400).json({ error: 'config обязателен' }); return;
    }
    const VALID_EVENTS = ['new_lead', 'touch_due', 'task_due', 'booking_missed', 'shift_start', 'message', 'feed', 'summary_open', 'notify', 'achievement'];
    const config: Record<string, unknown> = {};
    for (const [deptId, v] of Object.entries(body.config as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const p = v as Record<string, unknown>;
      config[deptId] = {
        lock_enabled: !!p.lock_enabled,
        min_volume: typeof p.min_volume === 'number' ? Math.max(0, Math.min(100, Math.round(p.min_volume))) : 0,
        locked_events: Array.isArray(p.locked_events) ? (p.locked_events as unknown[]).filter(e => typeof e === 'string' && VALID_EVENTS.includes(e as string)) : [],
      };
    }
    const { error } = await supabase.from('crm_settings')
      .upsert({ branch_id: FIRST_BRANCH_ID, key: 'sounds.policy_by_department', value: config }, { onConflict: 'branch_id,key' });
    if (error) { console.error('settings/sounds/policy', error); res.status(500).json({ error: 'Ошибка сохранения' }); return; }
    // Emit live event so clients reload effective prefs
    emitLive({ topic: 'sound.policy' });
    res.json({ ok: true });
  });

  // About settings (readable by all, editable by admin)
  router.get('/kviz/api/settings/about', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data } = await supabase.from('crm_settings')
      .select('key, value')
      .in('key', ['about.author', 'about.owner', 'about.support'])
      .eq('branch_id', FIRST_BRANCH_ID);
    const out: Record<string, string> = {};
    for (const row of (data || [])) out[(row as { key: string; value: unknown }).key.replace('about.', '')] = String((row as { key: string; value: unknown }).value ?? '');
    res.json(out);
  });

  router.patch('/kviz/api/settings/about', async (req, res) => {
    const session = getSession(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Нет прав' }); return; }
    const body = req.body as Record<string, unknown>;
    const allowed = ['author', 'owner', 'support'];
    const rows = allowed
      .filter(k => typeof body[k] === 'string')
      .map(k => ({ branch_id: FIRST_BRANCH_ID, key: `about.${k}`, value: (body[k] as string).trim() }));
    if (rows.length === 0) { res.json({ ok: true }); return; }
    const { error } = await supabase.from('crm_settings').upsert(rows, { onConflict: 'branch_id,key' });
    if (error) { console.error('settings/about PATCH', error); res.status(500).json({ error: 'Ошибка сохранения' }); return; }
    res.json({ ok: true });
  });

  // Personal summary prefs
  router.get('/kviz/api/me/prefs/summary', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data, error } = await supabase.from('app_user_prefs').select('summary').eq('user_id', session.id).maybeSingle();
    if (error) { console.error('prefs/summary GET', error.code, error.message); }
    res.json((data?.summary as Record<string, unknown>) ?? { enabled: true, auto_open: true });
  });

  router.put('/kviz/api/me/prefs/summary', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const body = req.body as Record<string, unknown>;
    const { data: existing } = await supabase.from('app_user_prefs').select('summary').eq('user_id', session.id).maybeSingle();
    const current = (existing?.summary as Record<string, unknown>) ?? {};
    const patch = { ...current };
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (typeof body.auto_open === 'boolean') patch.auto_open = body.auto_open;
    if (typeof body.last_auto_date === 'string') patch.last_auto_date = body.last_auto_date;
    if (Array.isArray(body.blocks)) {
      const KB = ['my_bookings','my_tasks','my_sales_shift','branch_plan','new_leads','birthdays','plans_ending','next_shift','cash_not_closed','shift_not_accepted','cash_diff'];
      patch.blocks = (body.blocks as unknown[]).filter(b => typeof b === 'string' && KB.includes(b as string));
    }
    if (Array.isArray(body.seen_blocks)) {
      const KB2 = ['cash_not_closed','shift_not_accepted','cash_diff'];
      patch.seen_blocks = (body.seen_blocks as unknown[]).filter(b => typeof b === 'string' && KB2.includes(b as string));
    }
    const { error } = await supabase.from('app_user_prefs')
      .upsert({ user_id: session.id, summary: patch, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) {
      console.error('prefs/summary PUT', error.code, error.message, error.details);
      const kind = prefsTableError(error);
      res.status(kind === 'SQL_MISSING' ? 503 : 500).json({
        error: kind === 'SQL_MISSING' ? 'Не выполнен SQL-169 (таблица app_user_prefs)' : 'Не удалось сохранить настройку',
      });
      return;
    }
    res.json({ ok: true });
  });

  // ── Summary endpoint with blocks ─────────────────────────────────────────────

  const _summaryCache = new Map<string, { ts: number; data: unknown }>();

  router.get('/kviz/api/summary', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const now = Date.now();
    const branchId = getActiveBranchId(session);
    const cacheKey = `${session.id}:${branchId}`;
    const cached = _summaryCache.get(cacheKey);
    if (cached && now - cached.ts < 60_000) { res.json(cached.data); return; }

    const tz = almatyNow();
    const p2 = (n: number) => String(n).padStart(2, '0');
    const todayStr = `${tz.getUTCFullYear()}-${p2(tz.getUTCMonth() + 1)}-${p2(tz.getUTCDate())}`;
    const mmdd = `${p2(tz.getUTCMonth() + 1)}-${p2(tz.getUTCDate())}`;

    // Load user's summary prefs to know which blocks they want
    const { data: prefsRow } = await supabase.from('app_user_prefs').select('summary').eq('user_id', session.id).maybeSingle();
    const prefs = (prefsRow?.summary as Record<string, unknown>) ?? {};
    const DEFAULT_BLOCKS = ['my_bookings', 'my_tasks', 'next_shift'];
    const KNOWN_BLOCKS = [...DEFAULT_BLOCKS, 'my_sales_shift', 'branch_plan', 'new_leads', 'birthdays', 'plans_ending', 'cash_not_closed', 'shift_not_accepted', 'cash_diff'];
    const storedBlocks: string[] = Array.isArray(prefs.blocks) ? (prefs.blocks as string[]) : DEFAULT_BLOCKS;
    const seenBlocks: string[] = Array.isArray(prefs.seen_blocks) ? (prefs.seen_blocks as string[]) : [];

    // Auto-add new privileged blocks if user has the perm and hasn't dismissed them yet
    const newPrivBlocks: string[] = [];
    const canClosings = session.role === 'admin' || can(session, 'kassa.closings') || can(session, 'bp.z_report_approve');
    const canShiftAccept = session.role === 'admin' || can(session, 'bp.shift_accept') || can(session, 'bp.shift_accept_approve');
    if (canClosings && !storedBlocks.includes('cash_not_closed') && !seenBlocks.includes('cash_not_closed')) newPrivBlocks.push('cash_not_closed');
    if (canShiftAccept && !storedBlocks.includes('shift_not_accepted') && !seenBlocks.includes('shift_not_accepted')) newPrivBlocks.push('shift_not_accepted');
    if (canClosings && !storedBlocks.includes('cash_diff') && !seenBlocks.includes('cash_diff')) newPrivBlocks.push('cash_diff');

    const wantedBlocks: string[] = [...storedBlocks, ...newPrivBlocks].filter(b => KNOWN_BLOCKS.includes(b));
    if (newPrivBlocks.length) {
      // Persist newly added blocks + seen_blocks update (best-effort, fire-and-forget)
      const newSeen = [...seenBlocks, ...newPrivBlocks];
      void (async () => {
        try {
          const { error: prefErr } = await supabase.from('app_user_prefs').upsert({
            user_id: session.id,
            summary: { ...prefs, blocks: wantedBlocks, seen_blocks: newSeen },
            updated_at: new Date().toISOString(),
          }, { onConflict: 'user_id' });
          if (prefErr) console.error('[summary] prefs upsert:', prefErr.code, prefErr.message);
        } catch (e) { console.error('[summary] prefs upsert:', e); }
      })();
    }

    const blocks: Record<string, unknown> = {};

    // Fetch branch control once if any of the three blocks need it
    const needsCtrl = wantedBlocks.some(c => ['cash_not_closed','shift_not_accepted','cash_diff'].includes(c));
    const allowedBranchesOnce = getAllowedBranches(session);
    const bidsOnce = allowedBranchesOnce === 'all' ? [branchId] : (allowedBranchesOnce as string[]);
    const ctrlPromise = needsCtrl
      ? Promise.race([
          getBranchControl(bidsOnce, tz),
          new Promise<null>((_, reject) => setTimeout(() => reject(new Error('ctrl timeout')), 8000)),
        ]).catch(() => null)
      : Promise.resolve(null);

    const _blockRun = (code: string, work: Promise<void>): Promise<void> =>
      Promise.race([work, new Promise<void>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))])
        .catch(e => { console.error('[summary] block', code, e); blocks[code] = { error: true }; });

    await Promise.all(wantedBlocks.map((code) => _blockRun(code, (async () => {
      try {
        if (code === 'my_bookings' && can(session, 'schedule.main')) {
          const { data } = await supabase.from('crm_bookings')
            .select('id, starts_at, status')
            .eq('branch_id', branchId).eq('booking_date', todayStr)
            .not('status', 'in', '("cancelled")')
            .order('starts_at').limit(20);
          const items = (data || []) as Record<string, unknown>[];
          blocks[code] = { count: items.length, upcoming: items.filter(b => new Date(b.starts_at as string) > new Date()).length };
        }
        else if (code === 'my_tasks' && can(session, 'tasks.cards')) {
          const q = supabase.from('staff_cards')
            .select('id, title, due_at')
            .eq('branch_id', branchId).eq('is_archived', false).eq('is_done', false)
            .contains('assignee_ids', [session.id])
            .order('due_at', { nullsFirst: false }).limit(10);
          const { data } = await q;
          const items = (data || []) as Record<string, unknown>[];
          blocks[code] = {
            count: items.length,
            overdue: items.filter(t => t.due_at && (t.due_at as string).slice(0,10) < todayStr).length,
            items: items.slice(0, 5).map(t => ({ id: t.id, title: t.title, due_at: t.due_at })),
          };
        }
        else if (code === 'my_sales_shift' && can(session, 'kassa.window')) {
          const dayStart = `${todayStr}T00:00:00+05:00`;
          const dayEnd   = `${todayStr}T23:59:59+05:00`;
          const { data } = await supabase.from('crm_sales')
            .select('id, total')
            .eq('branch_id', branchId).eq('status', 'completed')
            .eq('cashier_user_id', session.id)
            .gte('paid_at', dayStart).lte('paid_at', dayEnd);
          const items = (data || []) as Record<string, unknown>[];
          const total = items.reduce((s, r) => s + (Number(r.total) || 0), 0);
          blocks[code] = { count: items.length, total };
        }
        else if (code === 'branch_plan' && can(session, 'reports.sales')) {
          const studio = await studioToday(branchId, todayStr, { canSales: true, canSchedule: false });
          blocks[code] = { count: studio.sales_count ?? 0, total: studio.sales_total ?? 0 };
        }
        else if (code === 'new_leads' && can(session, 'funnel.leads')) {
          const { data: stage } = await supabase.from('crm_funnel_stages')
            .select('id').eq('branch_id', branchId).eq('kind', 'inbox').is('funnel_id', null).maybeSingle();
          const inboxId = (stage as Record<string, unknown> | null)?.id as string | null;
          if (inboxId) {
            const { count } = await supabase.from('crm_leads')
              .select('id', { count: 'exact', head: true })
              .eq('branch_id', branchId).eq('is_archived', false).eq('stage_id', inboxId);
            blocks[code] = { count: count || 0 };
          } else {
            blocks[code] = { count: 0 };
          }
        }
        else if (code === 'birthdays' && (session.role === 'admin' || can(session, 'feed.main'))) {
          const { data, error } = await supabase.from('app_users')
            .select('id, display_name, birth_date').eq('is_active', true).is('fired_at', null);
          if (error) { blocks[code] = { error: true }; return; }
          // today and tomorrow
          const tomorrowD = new Date(Date.now() + 5 * 3600_000 + 86400000);
          const tmdd = `${p2(tomorrowD.getUTCMonth() + 1)}-${p2(tomorrowD.getUTCDate())}`;
          const items = ((data || []) as Record<string, unknown>[])
            .filter(u => u.birth_date && (String(u.birth_date).slice(5) === mmdd || String(u.birth_date).slice(5) === tmdd));
          blocks[code] = { items: items.map(u => ({ id: u.id, name: u.display_name, today: String(u.birth_date).slice(5) === mmdd })) };
        }
        else if (code === 'plans_ending' && (session.role === 'admin' || can(session, 'clients.list'))) {
          const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
          const { data, error } = await supabase.from('crm_client_plans')
            .select('id, client_id, valid_until, sessions_left, crm_clients!client_id(full_name)')
            .eq('branch_id', branchId).eq('status', 'active')
            .gte('valid_until', todayStr).lte('valid_until', in7)
            .order('valid_until').limit(10);
          if (error) { blocks[code] = { error: true }; return; }
          const kItems = (data || []) as Record<string, unknown>[];
          const kBalMap = kItems.length ? await getPlanBalances(kItems.map(p => p.id as string)) : new Map();
          blocks[code] = {
            count: kItems.length,
            items: kItems.slice(0, 5).map(p => {
              const bal = kBalMap.get(p.id as string);
              return { id: p.id, client_id: p.client_id, client_name: (p.crm_clients as Record<string,unknown>)?.full_name, valid_until: p.valid_until, sessions_left: bal ? bal.sessions_left : (p.sessions_left as number | null) };
            }),
          };
        }
        else if (code === 'cash_not_closed' && (session.role === 'admin' || can(session, 'kassa.closings') || can(session, 'bp.z_report_approve'))) {
          const ctrl = await ctrlPromise;
          if (ctrl) {
            if (ctrl.no_schedule.length) blocks['_no_schedule'] = ctrl.no_schedule;
            const showAmounts = session.role === 'admin' || can(session, 'kassa.closings');
            blocks[code] = { items: ctrl.cash_not_closed, show_amounts: showAmounts };
          }
        }
        else if (code === 'shift_not_accepted' && (session.role === 'admin' || can(session, 'bp.shift_accept') || can(session, 'bp.shift_accept_approve'))) {
          const ctrl = await ctrlPromise;
          if (ctrl) blocks[code] = { items: ctrl.shift_not_accepted };
        }
        else if (code === 'cash_diff' && (session.role === 'admin' || can(session, 'kassa.closings') || can(session, 'bp.z_report_approve'))) {
          const ctrl = await ctrlPromise;
          if (ctrl) {
            const showAmounts = session.role === 'admin' || can(session, 'kassa.closings');
            blocks[code] = { items: ctrl.cash_diff, show_amounts: showAmounts };
          }
        }
        else if (code === 'next_shift') {
          // Find next non-day-off entry in staff_schedule_days within 14 days
          const dates: string[] = [];
          for (let i = 0; i <= 14; i++) {
            const d = new Date(Date.now() + (5 + i) * 3600000); // approx UTC+5 days
            const dd = new Date(todayStr + 'T00:00:00Z');
            dd.setUTCDate(dd.getUTCDate() + i);
            dates.push(dd.toISOString().slice(0, 10));
          }
          const { data } = await supabase.from('staff_schedule_days')
            .select('shift_date, time_from, time_to, role')
            .eq('user_id', session.id).eq('is_day_off', false)
            .in('shift_date', dates)
            .order('shift_date').limit(1);
          const row = ((data || []) as Record<string, unknown>[])[0] ?? null;
          blocks[code] = row ? { date: row.shift_date, time_from: row.time_from, time_to: row.time_to } : null;
        }
      } catch (e) {
        console.error('[summary] block error', code, e);
        blocks[code] = { error: true };
      }
    })())));

    const greeting_name = session.display_name.split(' ')[0];
    const weather = await Promise.race([
      fetchWeather(branchId),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 1000)),
    ]);
    // If weather wasn't ready, update cache in background
    if (weather === null) fetchWeather(branchId).catch(() => {});
    const data = {
      greeting: getGreeting(), greeting_name,
      date: `${tz.getUTCDate()} ${['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'][tz.getUTCMonth()]}`,
      weather,
      blocks,
      server_time: new Date().toISOString(),
    };
    const hasBlockError = Object.values(blocks).some(b => b && typeof b === 'object' && (b as Record<string,unknown>).error);
    if (!hasBlockError) _summaryCache.set(cacheKey, { ts: now, data });
    res.json(data);
  });

  // ── Settings: Important kinds per department ──────────────────────────────────

  router.get('/kviz/api/settings/important/kinds', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.important')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    const [{ data: depts }, { data: setting }] = await Promise.all([
      supabase.from('app_org_units').select('id, name').eq('kind', 'department').eq('is_archived', false).order('name'),
      supabase.from('crm_settings').select('value').eq('branch_id', FIRST_BRANCH_ID).eq('key', 'important.kinds_by_department').maybeSingle(),
    ]);
    const config = (setting?.value as Record<string, string[]>) ?? {};
    res.json({ departments: depts || [], config });
  });

  router.put('/kviz/api/settings/important/kinds', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.important', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const body = req.body as Record<string, unknown>;
    if (!body.config || typeof body.config !== 'object') {
      res.status(400).json({ error: 'config обязателен' }); return;
    }
    const VALID_KINDS = ['lead','touch','task','booking','no_show','plan_ending','bp_waiting','refund_waiting'];
    const config: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(body.config as Record<string, unknown>)) {
      if (Array.isArray(v)) config[k] = (v as unknown[]).filter(x => typeof x === 'string' && VALID_KINDS.includes(x as string)) as string[];
    }
    const { error } = await supabase.from('crm_settings')
      .upsert({ branch_id: FIRST_BRANCH_ID, key: 'important.kinds_by_department', value: config }, { onConflict: 'branch_id,key' });
    if (error) { console.error('settings/important/kinds', error); res.status(500).json({ error: 'Ошибка сохранения' }); return; }
    invalidateImportantCache();
    res.json({ ok: true });
  });

  // Public: permissions catalog
  router.get('/kviz/api/permissions/catalog', (_req, res) => {
    res.json(permCatalog);
  });

  // Protect all other /kviz/api/* routes
  router.use('/kviz/api', (req: Request, res: Response, next: NextFunction) => {
    if (!requireKvizAuth(req, res)) return;
    next();
  });

  // Online people for right rail
  router.get('/kviz/api/presence/people', async (req: Request, res: Response) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const ids = presence.onlineIds().filter(id => id !== session.id);
    if (!ids.length) { res.json([]); return; }
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name, photo_path, position_id, branch_id')
      .in('id', ids).eq('is_active', true);
    if (!users?.length) { res.json([]); return; }
    // Collect position and branch names
    const posIds = [...new Set(users.map((u: any) => u.position_id).filter(Boolean))];
    const branchIds = [...new Set(users.map((u: any) => u.branch_id).filter(Boolean))];
    const [{ data: positions }, { data: branches }] = await Promise.all([
      posIds.length ? supabase.from('app_positions').select('id,name').in('id', posIds) : Promise.resolve({ data: [] }),
      branchIds.length ? supabase.from('crm_branches').select('id,short_code').in('id', branchIds) : Promise.resolve({ data: [] }),
    ]);
    const posMap: Record<string, string> = {};
    for (const p of (positions || [])) posMap[(p as any).id] = (p as any).name;
    const brMap: Record<string, string> = {};
    for (const b of (branches || [])) brMap[(b as any).id] = (b as any).short_code || '';
    const { getPhotoUrl } = await import('./profile') as typeof import('./profile');
    const myBranch = (users.find((u: any) => u.id === session.id) as any)?.branch_id;
    const result = await Promise.all(users.map(async (u: any) => ({
      id: u.id,
      name: (u.display_name as string) || '',
      position: posMap[u.position_id as string] || null,
      branch: brMap[u.branch_id as string] || null,
      photo_url: u.photo_path ? await getPhotoUrl(u.photo_path as string) : null,
      _own: u.branch_id === (session as any).branch_id,
    })));
    // Own branch first
    result.sort((a, b) => (b._own ? 1 : 0) - (a._own ? 1 : 0));
    res.json(result.map(({ _own: _, ...r }) => r));
  });

  // SSE realtime stream
  router.get('/kviz/api/live', (req: Request, res: Response) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const sid = session.id;
    if (!presence.canConnect(sid)) { res.status(429).json({ error: 'Слишком много SSE-соединений' }); return; }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

    presence.track(sid, 1);
    liveClients.add(res);

    const ping = setInterval(() => { try { res.write(':ping\n\n'); } catch {} }, 25_000);

    const onEvent = (e: unknown) => {
      const ev = e as import('../core/liveBus').LiveEvent;
      if (ev.users && !ev.users.includes(sid)) return;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { users: _u, ...payload } = ev;
      try { res.write(`event: live\ndata: ${JSON.stringify(payload)}\n\n`); } catch {}
    };
    liveBus.on('live', onEvent);

    req.on('close', () => {
      clearInterval(ping);
      liveBus.off('live', onEvent);
      presence.track(sid, -1);
      liveClients.delete(res);
    });
  });

  // Post-mutation middleware: emit live events on successful mutations
  router.use('/kviz/api', (req: Request, res: Response, next: NextFunction) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      res.on('finish', () => {
        if (res.statusCode < 400) {
          const topics = topicsFromPath(req.path);
          for (const topic of topics) emitLive({ topic, action: req.method });
          if (topics.some(t => ['leads', 'lead_tasks', 'schedule'].includes(t))) {
            invalidateImportantCache();
            emitLive({ topic: 'important', action: req.method });
          }
        }
      });
    }
    next();
  });

  // Authenticated staff summary (no RESULTS_DISPLAY_KEY required)
  router.get('/kviz/api/results/summary', async (req, res) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const [{ data: rows }, { data: missionRow }] = await Promise.all([
        supabase.from('studio_results').select('cm_lost,kg_lost,fat_kg_lost'),
        supabase.from('studio_settings').select('value').eq('key', 'mission').maybeSingle(),
      ]);
      const totals = (rows || []).reduce((a: Record<string,number>, row) => ({
        cm_lost: a.cm_lost + Number(row.cm_lost || 0),
        kg_lost: a.kg_lost + Number(row.kg_lost || 0),
        fat_kg_lost: a.fat_kg_lost + Number(row.fat_kg_lost || 0),
      }), { cm_lost: 0, kg_lost: 0, fat_kg_lost: 0 });
      res.json({ ...totals, clients: (rows || []).length, mission: String(missionRow?.value || '') });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.get('/kviz/api/results/mission', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { data, error } = await supabase.from('studio_settings').select('value').eq('key', 'mission').maybeSingle();
    if (error) { res.status(500).json({ error: error.message }); return; }
    const key = process.env.RESULTS_DISPLAY_KEY;
    res.json({ mission: String(data?.value || ''), display_url: key ? `/results?key=${encodeURIComponent(key)}` : '' });
  });

  router.put('/kviz/api/results/mission', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const mission = String((req.body as Record<string, unknown>).mission ?? '').trim();
    if (mission.length > 500) { res.status(400).json({ error: 'Текст миссии: не более 500 символов' }); return; }
    const { data, error } = await supabase.from('studio_settings').upsert({ key: 'mission', value: mission }, { onConflict: 'key' }).select('key,value').single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  router.post('/kviz/api/sessions', async (req, res) => {
    try {
      const session = getSession(req);
      const consultant = session?.display_name;
      if (!consultant) { res.status(401).json({ error: 'Нет сессии' }); return; }
      const { fitbase_lead_id, client_name, client_phone } = req.body as Record<string, unknown>;
      const insert: Record<string, unknown> = {
        consultant, status: 'draft', current_step: 1, answers: {},
      };
      if (fitbase_lead_id) insert.fitbase_lead_id = fitbase_lead_id;
      if (client_name) {
        const n = String(client_name).trim();
        insert.client_name = n.charAt(0).toUpperCase() + n.slice(1);
      }
      if (client_phone) {
        const norm = normalizePhone(String(client_phone));
        if (norm) insert.client_phone = norm;
      }
      const { data, error } = await supabase.from('qualify_sessions').insert(insert).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.get('/kviz/api/sessions', async (req, res) => {
    try {
      let q = supabase.from('qualify_sessions').select('*').order('created_at', { ascending: false }).limit(200);
      if (req.query.status)      q = q.eq('status', req.query.status as string);
      if (req.query.temperature) q = q.eq('temperature', req.query.temperature as string);
      if (req.query.consultant)  q = q.ilike('consultant', `%${req.query.consultant}%`);
      if (req.query.from)        q = q.gte('created_at', req.query.from as string);
      if (req.query.to)          q = q.lte('created_at', (req.query.to as string) + 'T23:59:59');
      if (req.query.phone)       q = q.eq('client_phone', req.query.phone as string);
      if (req.query.lead_id)     q = q.eq('fitbase_lead_id', req.query.lead_id as string);
      if (req.query.search) {
        const s = req.query.search as string;
        q = (q as any).or(`client_name.ilike.%${s}%,client_phone.ilike.%${s}%`);
      }
      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.get('/kviz/api/sessions/:id', async (req, res) => {
    try {
      const { data, error } = await supabase.from('qualify_sessions').select('*').eq('id', req.params.id).single();
      if (error) { res.status(404).json({ error: 'Not found' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.patch('/kviz/api/sessions/:id', async (req, res) => {
    try {
      const { data: curr } = await supabase.from('qualify_sessions').select('status').eq('id', req.params.id).single();
      if (curr?.status === 'done') { res.status(409).json({ error: 'Квалификация закрыта, только просмотр' }); return; }
      const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
      const body = req.body as Record<string, unknown>;
      if (body.answers      !== undefined) update.answers      = body.answers;
      if (body.current_step !== undefined) update.current_step = body.current_step;
      if (body.client_name  !== undefined) {
        const name = String(body.client_name).trim();
        if (!name) { res.status(400).json({ error: 'client_name cannot be empty' }); return; }
        update.client_name = name.charAt(0).toUpperCase() + name.slice(1);
      }
      if (body.client_phone !== undefined) {
        const phone = normalizePhone(String(body.client_phone));
        if (!phone) { res.status(400).json({ error: 'Проверьте номер' }); return; }
        update.client_phone = phone;
      }
      const { data, error } = await supabase.from('qualify_sessions').update(update).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.post('/kviz/api/sessions/:id/complete', async (req, res) => {
    try {
      const { data: curr } = await supabase.from('qualify_sessions').select('status').eq('id', req.params.id).single();
      if (curr?.status === 'done') { res.status(409).json({ error: 'Квалификация закрыта, только просмотр' }); return; }
      const { score, temperature, bmi, weeks_left, sessions_possible, recommendation, summary_text } = req.body as Record<string, unknown>;
      const { data, error } = await supabase.from('qualify_sessions')
        .update({ status: 'done', score, temperature, bmi, weeks_left, sessions_possible, recommendation, summary_text,
          completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.delete('/kviz/api/sessions/:id', async (req, res) => {
    try {
      const { error } = await supabase.from('qualify_sessions').delete().eq('id', req.params.id).eq('status', 'draft');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.post('/kviz/api/sessions/:id/fitbase', async (req, res) => {
    try {
      const { data: s } = await supabase.from('qualify_sessions').select('fitbase_lead_id, summary_text, answers').eq('id', req.params.id).single();
      if (!s) { res.status(404).json({ error: 'Not found' }); return; }
      if (!s.fitbase_lead_id) { res.status(400).json({ error: 'Нет привязки к заявке Fitbase' }); return; }
      if (!s.summary_text) { res.status(400).json({ error: 'Нет текста квалификации' }); return; }
      await addLeadNote(Number(s.fitbase_lead_id), String(s.summary_text));
      const fitbase_sent_at = new Date().toISOString();
      await supabase.from('qualify_sessions').update({ answers: { ...(s.answers as object || {}), fitbase_sent_at } }).eq('id', req.params.id);
      res.json({ ok: true, fitbase_sent_at });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Error handler for /kviz/api — forward to central handler in index.ts (logs + Russian message)
  router.use('/kviz/api', (err: unknown, _req: Request, _res: Response, next: NextFunction) => {
    next(err);
  });

  // Public share page data (no auth, rate-limited)
  router.get('/api/r/:token', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!shareRateOk(ip)) { res.status(429).json({ error: 'Слишком много запросов' }); return; }
    const token = req.params.token;
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) { res.status(404).end(); return; }
    try {
      const { data: client } = await supabase.from('body_clients')
        .select('id, name, share_token, phone_digits').eq('share_token', token).maybeSingle();
      if (!client) { res.status(404).json({ error: 'Ссылка недействительна' }); return; }
      const [{ data: ms, error: msErr }, { data: result }] = await Promise.all([
        supabase.from('body_measurements')
          .select('measure_no,measured_at,weight,total_cm,neck,chest,arm_l,arm_r,waist,belly,glutes,thigh_l,thigh_r,shin_l,shin_r')
          .eq('client_id', client.id).order('measured_at', { ascending: true }),
        supabase.from('studio_results')
          .select('cm_lost,kg_lost,fat_kg_lost').eq('client_id', client.id).maybeSingle(),
      ]);
      if (msErr) console.error('[share] measurements error:', msErr.message);
      let ibs: unknown[] = [];
      if (client.phone_digits) {
        const { data: ibData, error: ibErr } = await supabase.from('inbody_tests')
          .select('tested_at,weight,bfm,pbf,smm,bmi,vfl')
          .eq('phone_digits', client.phone_digits).order('tested_at', { ascending: true });
        if (ibErr) console.error('[share] inbody_tests error:', ibErr.message);
        else ibs = ibData ?? [];
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ name: client.name, measurements: ms || [], inbody_tests: ibs, result: result || null });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Branches admin ────────────────────────────────────────────────────────────

  // GET /kviz/api/branches — list all branches (requires settings.branches view)
  router.get('/kviz/api/branches', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'view')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    const sql176 = await checkSql176();
    const sel = sql176
      ? 'id, short_code, name, city, city_id, address, sort, is_active, timezone, crm_cities!city_id(id,name)'
      : 'id, short_code, name, city, address, sort, is_active, timezone';
    const { data, error } = await (supabase.from('crm_branches') as any).select(sel).order('sort');
    if (error) { res.status(500).json({ error: error.message }); return; }
    const rows = (data || []).map((b: any) => {
      const { crm_cities, ...rest } = b;
      return { ...rest, city_name: crm_cities?.name ?? b.city ?? null };
    });
    res.json(rows);
  });

  // PATCH /kviz/api/branches/:id — update is_active, sort, name, city, address
  router.patch('/kviz/api/branches/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'edit')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    const b = req.body as Record<string, unknown>;
    const upd: Record<string, unknown> = {};
    if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
    if (b.name !== undefined) upd.name = String(b.name).trim();
    if (b.city !== undefined) upd.city = b.city;
    if (b.address !== undefined) upd.address = b.address;
    if (b.sort !== undefined) upd.sort = Number(b.sort);
    if (b.city_id !== undefined && await checkSql176()) {
      upd.city_id = b.city_id || null;
      // If city name provided, keep city text in sync for legacy code
      if (b.city_name) upd.city = String(b.city_name);
    }
    if (!Object.keys(upd).length) { res.status(400).json({ error: 'Нет полей для обновления' }); return; }
    const { data, error } = await (supabase.from('crm_branches') as any)
      .update(upd).eq('id', req.params.id).select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  // POST /kviz/api/branches/wizard — create a new branch with full setup (idempotent)
  router.post('/kviz/api/branches/wizard', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'edit')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    const b = req.body as Record<string, unknown>;
    const short_code = String(b.short_code ?? '').trim().toUpperCase();
    const name       = String(b.name ?? '').trim();
    const city       = b.city ? String(b.city).trim() : null;
    const address    = b.address ? String(b.address).trim() : null;
    const source_branch_id = String(b.source_branch_id ?? FIRST_BRANCH_ID);
    const city_id    = (b.city_id && await checkSql176()) ? String(b.city_id) : null;
    const copy = {
      plans:    b.copy_plans    !== false,
      payments: b.copy_payments !== false,
      settings: b.copy_settings !== false,
    };

    if (!short_code) { res.status(400).json({ error: 'Укажите сокращение (напр. Б3)' }); return; }
    if (!name)       { res.status(400).json({ error: 'Укажите название' }); return; }

    try {
      // Idempotency check
      const { data: existing } = await (supabase.from('crm_branches') as any)
        .select('id').eq('short_code', short_code).maybeSingle();
      if (existing) {
        res.status(409).json({ error: `Филиал ${short_code} уже существует`, branch_id: existing.id }); return;
      }

      // 1. Get timezone from source branch
      const { data: srcBranch } = await (supabase.from('crm_branches') as any)
        .select('timezone').eq('id', source_branch_id).maybeSingle();
      const timezone = (srcBranch as any)?.timezone ?? 'Asia/Yekaterinburg';

      // 2. Create the branch
      const branchInsert: Record<string, unknown> = { short_code, name, city, address, timezone, is_active: true, sort: 100 };
      if (city_id) branchInsert.city_id = city_id;
      const { data: branch, error: brErr } = await (supabase.from('crm_branches') as any)
        .insert(branchInsert)
        .select('id').single();
      if (brErr) { res.status(500).json({ error: `Создание филиала: ${brErr.message}` }); return; }
      const branchId: string = (branch as any).id;
      const created: string[] = [`crm_branches:${branchId}`];

      // 3. Create 4 warehouses
      const whs = [
        { code: `${short_code}_0090`, kind: 'sale',     name: 'Витрина', sort: 10 },
        { code: `${short_code}_0092`, kind: 'stock',    name: 'Запасы',  sort: 20 },
        { code: `${short_code}_0097`, kind: 'writeoff', name: 'К списанию', sort: 30 },
        { code: `${short_code}_0900`, kind: 'balance',  name: 'Баланс', sort: 40 },
      ];
      const { data: whData, error: whErr } = await supabase.from('sklad_warehouses')
        .insert(whs.map(w => ({ ...w, branch_id: branchId }))).select('id');
      if (whErr) {
        await (supabase.from('crm_branches') as any).delete().eq('id', branchId);
        res.status(500).json({ error: `Склады: ${whErr.message}` }); return;
      }
      created.push(...((whData ?? []) as any[]).map((w: any) => `sklad_warehouses:${w.id}`));

      // 4. Copy payment methods
      if (copy.payments) {
        const { data: srcPm } = await (supabase.from('crm_payment_methods') as any)
          .select('name,kind,is_system,is_active,sort').eq('branch_id', source_branch_id).order('sort');
        if ((srcPm ?? []).length) {
          const { data: pmData, error: pmErr } = await (supabase.from('crm_payment_methods') as any)
            .insert((srcPm as any[]).map((p: any) => ({ name: p.name, kind: p.kind, is_system: p.is_system, is_active: p.is_active, sort: p.sort, branch_id: branchId })))
            .select('id');
          if (!pmErr) created.push(...((pmData ?? []) as any[]).map((p: any) => `crm_payment_methods:${p.id}`));
        }
      }

      // 5. Add crm_plan_branches rows for all existing shared plans (SQL-176+), or legacy copy
      if (copy.plans) {
        const sql176 = await checkSql176();
        if (sql176) {
          // Post-SQL-176: plans are shared; just add crm_plan_branches rows for this branch
          const { data: srcPlans } = await supabase.from('crm_plans')
            .select('id,price,is_active,sort').eq('branch_id', source_branch_id).eq('is_system', false);
          if ((srcPlans ?? []).length) {
            await (supabase.from('crm_plan_branches') as any).insert(
              (srcPlans as any[]).map((p: any) => ({ plan_id: p.id, branch_id: branchId, price: null, is_active: true, sort: p.sort ?? 0 }))
            );
          }
        } else {
          // Legacy: copy plans + plan_items
          const { data: srcPlans } = await supabase.from('crm_plans')
            .select('id,kind,name,description,price,is_promo,is_free_booking,validity_days,extra_days,freeze_days,guest_visits,auto_activate_days,max_deferred_start_days,is_active,sort,allowed_weekdays,time_from,time_to')
            .eq('branch_id', source_branch_id).eq('is_system', false).eq('is_active', true);
          for (const sp of ((srcPlans ?? []) as any[])) {
            const { id: oldId, ...planFields } = sp as any;
            const { data: np } = await supabase.from('crm_plans').insert({ ...planFields, branch_id: branchId }).select('id').single();
            if (!np) continue;
            const newPlanId: string = (np as any).id;
            created.push(`crm_plans:${newPlanId}`);
            const { data: srcItems } = await supabase.from('crm_plan_items')
              .select('device_type_code,device_type_codes,phase,sessions,is_unlimited,daily_limit,sort').eq('plan_id', oldId);
            if ((srcItems ?? []).length) {
              await supabase.from('crm_plan_items').insert(
                (srcItems as any[]).map((it: any) => ({ ...it, plan_id: newPlanId }))
              );
            }
          }
        }
      }

      // 6. Copy settings
      if (copy.settings) {
        const { data: srcSettings } = await supabase.from('crm_settings')
          .select('key,value').eq('branch_id', source_branch_id as string);
        if ((srcSettings ?? []).length) {
          await supabase.from('crm_settings').insert(
            (srcSettings as any[]).map((s: any) => ({ key: s.key, value: s.value, branch_id: branchId }))
          );
        }
      }

      // 7. Create org structure node for the branch
      // Find root node to attach under
      const { data: rootUnit } = await supabase.from('app_org_units').select('id').eq('kind', 'root').maybeSingle();
      const { data: branchUnit } = await supabase.from('app_org_units').insert({
        name: `Филиал ${short_code}`, kind: 'branch', branch_id: branchId,
        parent_id: (rootUnit as any)?.id ?? null, sort: 100,
      }).select('id').single();
      if (branchUnit) {
        const buId: string = (branchUnit as any).id;
        created.push(`app_org_units:${buId}`);
        const groups = ['Консультанты', 'Тренеры', 'Тех. персонал'];
        for (let i = 0; i < groups.length; i++) {
          const { data: g } = await supabase.from('app_org_units').insert({
            name: groups[i], kind: 'dept', parent_id: buId, branch_id: branchId, sort: (i + 1) * 10,
          }).select('id').single();
          if (g) created.push(`app_org_units:${(g as any).id}`);
        }
        invalidateOrgCache();
      }

      res.json({ ok: true, branch_id: branchId, created });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Branch contacts CRUD ──────────────────────────────────────────────────────

  const CONTACT_KINDS = new Set(['phone','whatsapp','telegram','instagram','tiktok','site','2gis','email','other']);

  function validateContact(kind: string, value: string): string | null {
    if (!CONTACT_KINDS.has(kind)) return `Неизвестный тип контакта: ${kind}`;
    const v = value.trim();
    if (!v) return 'Значение не может быть пустым';
    if (kind === 'phone' || kind === 'whatsapp') {
      if (!/^7\d{10}$/.test(v)) return 'Телефон/WhatsApp: 11 цифр, начинается с 7 (напр. 77001234567)';
    }
    return null;
  }

  router.get('/kviz/api/branches/:id/contacts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'view')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    if (!await checkSql176()) { res.json([]); return; }
    const { data, error } = await (supabase.from('crm_branch_contacts') as any)
      .select('id,kind,value,label,is_primary,sort').eq('branch_id', req.params.id).order('sort').order('id');
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  router.post('/kviz/api/branches/:id/contacts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'edit')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    if (!await checkSql176()) { res.status(503).json({ error: 'Не выполнен SQL-176' }); return; }
    const b = req.body as Record<string, unknown>;
    const kind = String(b.kind ?? '');
    const value = String(b.value ?? '').trim();
    const err = validateContact(kind, value);
    if (err) { res.status(400).json({ error: err }); return; }
    const is_primary = Boolean(b.is_primary);
    // If setting as primary, unset others of same kind
    if (is_primary) {
      await (supabase.from('crm_branch_contacts') as any)
        .update({ is_primary: false }).eq('branch_id', req.params.id).eq('kind', kind);
    }
    const { data: last } = await (supabase.from('crm_branch_contacts') as any)
      .select('sort').eq('branch_id', req.params.id).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = Number((last as any)?.sort ?? 0) + 10;
    const { data, error } = await (supabase.from('crm_branch_contacts') as any)
      .insert({ branch_id: req.params.id, kind, value, label: b.label ? String(b.label).trim() : null, is_primary, sort }).select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  router.patch('/kviz/api/branches/:id/contacts/:cid', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'edit')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    if (!await checkSql176()) { res.status(503).json({ error: 'Не выполнен SQL-176' }); return; }
    const b = req.body as Record<string, unknown>;
    const upd: Record<string, unknown> = {};
    if (b.value !== undefined) {
      const kind = b.kind ? String(b.kind) : undefined;
      if (kind) {
        const err = validateContact(kind, String(b.value));
        if (err) { res.status(400).json({ error: err }); return; }
        upd.value = String(b.value).trim();
        upd.kind = kind;
      } else upd.value = String(b.value).trim();
    }
    if (b.label !== undefined) upd.label = b.label ? String(b.label).trim() : null;
    if (b.sort !== undefined) upd.sort = Number(b.sort);
    if (b.is_primary !== undefined) {
      upd.is_primary = Boolean(b.is_primary);
      if (upd.is_primary) {
        // Load kind if not in body
        const { data: row } = await (supabase.from('crm_branch_contacts') as any)
          .select('kind').eq('id', req.params.cid).maybeSingle();
        const k = (row as any)?.kind ?? upd.kind;
        if (k) await (supabase.from('crm_branch_contacts') as any)
          .update({ is_primary: false }).eq('branch_id', req.params.id).eq('kind', k).neq('id', req.params.cid);
      }
    }
    if (!Object.keys(upd).length) { res.status(400).json({ error: 'Нет полей для обновления' }); return; }
    const { data, error } = await (supabase.from('crm_branch_contacts') as any)
      .update(upd).eq('id', req.params.cid).eq('branch_id', req.params.id).select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  router.delete('/kviz/api/branches/:id/contacts/:cid', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.branches', 'edit')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    if (!await checkSql176()) { res.status(503).json({ error: 'Не выполнен SQL-176' }); return; }
    const { error } = await (supabase.from('crm_branch_contacts') as any)
      .delete().eq('id', req.params.cid).eq('branch_id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  });

  // Public share client page — serves SPA, no auth required
  router.get('/r/:token', (req, res) => {
    if (!fs.existsSync(CLIENT_DIST)) { res.status(503).end(); return; }
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });

  // Serve kviz client static files and SPA fallback
  if (fs.existsSync(CLIENT_DIST)) {
    console.log('[kviz] dist found:', CLIENT_DIST);
    router.use('/kviz', (_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      next();
    });
    // Hashed filenames → immutable cache (1 year)
    router.use('/kviz/assets', express.static(path.join(CLIENT_DIST, 'assets'), { maxAge: '365d', immutable: true }));
    // 404 for missing assets — don't fall through to SPA index.html
    router.get('/kviz/assets/*', (_req, res) => { res.status(404).end(); });
    router.use('/kviz', express.static(CLIENT_DIST));
    // SPA fallback: redirect direct browser access to shell; serve index for iframes
    router.get(/^\/kviz(?!\/api)/, (req: Request, res: Response) => {
      if (req.headers['sec-fetch-dest'] === 'document') { res.redirect(302, '/'); return; }
      res.sendFile(path.join(CLIENT_DIST, 'index.html'));
    });
  } else {
    console.warn('[kviz] dist NOT found:', CLIENT_DIST);
    router.get('/kviz', (_req, res) => res.status(503).send('kviz client not built — run npm run build:kviz'));
  }

  return router;
}

export function mountKvizRoutes(app: Application): void {
  try {
    app.use(buildRouter());
    app.use(buildMeasureRouter());
    app.use(buildManagerRouter());
    app.use(buildShiftsRouter());
    app.use(buildCashRouter());
    app.use(buildInbodyRouter());
    app.use(buildMetricsRouter());
    app.use(buildPayrollRouter());
    app.use(buildFinRouter());
    app.use(buildCrmRouter());
    app.use(buildCrmLeadsRouter());
    app.use(buildCrmAutomationRouter());
    app.use(buildControlRouter());
    app.use(buildTvRouter());
    app.use(buildChatsRouter());
    app.use(buildKbRouter());
    app.use(buildBpRouter());
    app.use(buildSkladRouter());
    app.use(buildFinanceRouter());
    app.use(buildCashReportsRouter());
    app.use(buildDocsRouter());
    app.use(buildReportVariantsRouter());
    app.use(buildImportantRouter());
    app.use(buildProfileRouter());
    app.use(buildSearchRouter());
    app.use(buildLinkPreviewRouter());
    app.use(buildMonitorRouter());
    app.use(buildDashboardsRouter());
  } catch (e) {
    console.warn('[kviz] failed to mount routes:', (e as Error).message);
  }
}
