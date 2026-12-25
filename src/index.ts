import 'dotenv/config';
import path from 'path';
import express from 'express';
import compression from 'compression';
import { env, isDry }    from './config';
import { isInWorkWindow, isInWatchWindow } from './core/window';
import { acquireLock, releaseLock } from './core/lock';
import { supabase }      from './db/supabase';
import { runTrial,        JOB_NAME as TRIAL_JOB }   from './jobs/trial';
import { runDailySummary, JOB_NAME as SUMMARY_JOB }  from './jobs/dailySummary';
import { runBudget }                                  from './jobs/budget';
import { runProbeLtv }                                from './jobs/probeLtv';
import { runProbeContracts }                          from './jobs/probeContracts';
import { runProbeUnsorted }                           from './jobs/probeUnsorted';
import { runLifecyclePlan }                           from './jobs/lifecyclePlan';
import { runWatch,      JOB_NAME as WATCH_JOB }      from './jobs/watch';
import { runNewLeads,  JOB_NAME as NEW_LEADS_JOB }   from './jobs/newLeads';
import { runWatchBrief, JOB_NAME as BRIEF_JOB }      from './jobs/watchBrief';
import { runProbeTasks }                              from './jobs/probeTasks';
import { runProbeLeadsApi }                           from './jobs/probeLeadsApi';
import { runInactive,  JOB_NAME as INACTIVE_JOB }    from './jobs/inactive';
import { mountWindowRoutes }                          from './http/window';
import { mountKvizRoutes }                            from './http/kviz';
import { mountShellRoutes }                           from './http/shell';
import { buildClientsSyncRoute }                      from './http/measure';
import { buildShiftsAutocloseRoute }                  from './http/shifts';
import { runTasksDue }                                  from './http/tasksDue';
import { runFitbaseOps, JOB_NAME as FITBASE_OPS_JOB } from './jobs/fitbaseOps';
import { runFitbaseCrmSync } from './jobs/fitbaseCrmSync';
import { mountScriptologRoutes } from './http/scriptolog';
import { mountStaffRoutes } from './http/staff';
import { buildTvRouter } from './http/tv';
import { runCrmLifecycle } from './http/crm';
import { runAutomation } from './core/automation/engine';
import { runCrmLeadsSync } from './jobs/crmLeadsSync';
import { runScriptologReminders, JOB_NAME as REMINDERS_JOB } from './jobs/scriptologReminders';
import { runControl, runControlRange } from './jobs/control';
import { syncControlSheet, shouldSyncSheet } from './jobs/controlSheetSync';
import { runProbeControl } from './jobs/probeControl';
import { runProbeClientHistory } from './jobs/probeClientHistory';
import { runFitbaseHistoryImport, startHistoryImport, getHistoryImportJob } from './jobs/fitbaseHistoryImport';
import { POSITION_PRESETS, AccessScope, AccessAction } from './core/permissions';
import { mountTelegramRoute } from './http/telegram';
import { buildCheckinRouter } from './http/checkin';
import { buildPbxRouter, runPbxSync } from './http/pbx';
import { buildControl2Router } from './http/control2';
import { runControl2, runControl2Range } from './jobs/control2';
import { buildWebhookRoute } from './http/chats';
import { seedDefaultVersions } from './control/lineVersions';
import { seedKb } from './http/kb';
import { isFitbaseDisabled } from './core/featureFlags';
import { mirrorFitbaseOpsToCrm } from './jobs/fitbaseSalesMirror';
import { runFitbaseToCrm, mirrorSalesLinks } from './jobs/fitbaseToCrm';
import { mountVaultRoutes, buildMaintenanceMiddleware, buildPz1Middleware, isMaintenance } from './http/vault';
import { checkStagingGuard } from './core/appEnv';
import { mountFeedRoutes, runFeedAuto } from './http/feed';
import { mountTasksRoutes } from './http/tasks';
import { mountLinksRoutes } from './http/links';
import { buildServiceRouter } from './http/service';
import { evaluateDevices, checkSql188 } from './core/deviceService';
import { buildStaffScheduleRouter } from './http/staffSchedule';
import { materializeAllStaff } from './core/staffSchedule';
import { initServerBoots, markCleanShutdown, markUncleanShutdown } from './core/serverBoots';
import { monitorMiddleware, startMonitor, addMonitorError } from './core/monitor';
import { closeAllLiveSse } from './http/kviz';
import { closeAllTvSse } from './http/tv';
import { mountTeamChatRoutes } from './http/teamChat';
import { patchExpressAsync } from './lib/expressAsync';
import { runJob, startScheduler, stopScheduler } from './core/scheduler';

const PROCESS_STARTED_AT = new Date().toISOString();

// Patch Express Layer to auto-catch async handler rejections (before ANY route/app is created)
patchExpressAsync();

checkStagingGuard();

const app = express();

const JOBS: Record<string, () => Promise<unknown>> = {
  [TRIAL_JOB]:   runTrial,
  [SUMMARY_JOB]: runDailySummary,
  budget:        runBudget,
};

function checkSecret(req: express.Request): boolean {
  return (
    req.headers['x-cron-secret'] === env.CRON_SECRET ||
    req.query.key                 === env.CRON_SECRET
  );
}

// ── Routes ───────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// ── /health/deep — secured deep health check ──────────────────────────────────
{
  import('crypto').then(({ timingSafeEqual } ) => { /* noop — ensure crypto loaded */ });
  let deepCache: { body: string; at: number } | null = null;
  const DEEP_TTL = 20_000;

  app.get('/health/deep', async (req, res) => {
    const secret = env.HEALTH_SECRET;
    const hdr = req.headers['x-health-secret'];
    if (!secret || typeof hdr !== 'string') { res.status(404).end(); return; }
    try {
      const { timingSafeEqual } = await import('crypto');
      const a = Buffer.from(hdr, 'utf8');
      const b = Buffer.from(secret, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) { res.status(404).end(); return; }
    } catch { res.status(404).end(); return; }

    if (deepCache && Date.now() - deepCache.at < DEEP_TTL) {
      res.setHeader('Content-Type', 'application/json');
      res.send(deepCache.body); return;
    }

    const maintenance = isMaintenance();
    const startupS = Math.round((Date.now() - new Date(PROCESS_STARTED_AT).getTime()) / 1000);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const bi = (() => { try { return require('./buildInfo.json') as { commit?: string; number?: number }; } catch { return {}; } })();
    const version = `${bi.number ?? '?'}@${bi.commit ?? 'dev'}`;

    async function withTimeout<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
      return Promise.race([fn(), new Promise<T>(r => setTimeout(() => r(fallback), 4000))]);
    }

    const [db, storage, errors] = await Promise.all([
      withTimeout(async () => {
        const t0 = Date.now();
        const { error } = await supabase.from('crm_settings').select('key').limit(1);
        return { ok: !error, ms: Date.now() - t0 };
      }, { ok: false, ms: 4000 }),
      withTimeout(async () => {
        const t0 = Date.now();
        const { error } = await supabase.storage.from('bp-files').list('', { limit: 1 });
        return { ok: !error, ms: Date.now() - t0 };
      }, { ok: false, ms: 4000 }),
      withTimeout(async () => {
        const since = new Date(Date.now() - 10 * 60_000).toISOString();
        const { count, error } = await supabase.from('app_api_errors').select('id', { count: 'exact', head: true }).gt('at', since);
        return { ok: !error, last10m: count ?? 0 };
      }, { ok: false, last10m: -1 }),
    ]);

    const allOk = db.ok && storage.ok && errors.ok;
    const body = JSON.stringify({
      ok: allOk, version, uptime_s: startupS, maintenance,
      checks: { db, storage, errors },
    });
    deepCache = { body, at: Date.now() };
    res.status(allOk ? 200 : 503).setHeader('Content-Type', 'application/json').send(body);
  });
}

// ── POST /health/events — from Cloudflare monitor Worker ──────────────────────
app.post('/health/events', async (req, res) => {
  const secret = env.HEALTH_SECRET;
  const hdr = req.headers['x-health-secret'];
  if (!secret || hdr !== secret) { res.status(404).end(); return; }
  const { check_name, status, started_at, ended_at, duration_s, details } = req.body as Record<string, unknown>;
  if (!check_name || !status || !started_at) { res.status(400).json({ error: 'check_name, status, started_at required' }); return; }
  try {
    await supabase.from('app_uptime_events').upsert({
      check_name, status, started_at, ended_at: ended_at ?? null,
      duration_s: duration_s ?? null, details: details ?? null,
    }, { onConflict: 'check_name,started_at' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

// Vault live link + vault API (before maintenance/PZ1 middleware)
mountVaultRoutes(app);

// probe-ltv: synchronous, returns JSON directly (bypasses work-window + lock)
async function handleProbeLtv(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  try {
    const limit  = req.query.limit ? Number(req.query.limit) : 15;
    const result = await runProbeLtv({ limit });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}

// Must be registered before the generic /run/:job route
app.get('/run/probe-ltv',  handleProbeLtv);
app.post('/run/probe-ltv', handleProbeLtv);

// probe-contracts: synchronous, returns JSON directly
async function handleProbeContracts(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  try {
    const result = await runProbeContracts();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}

app.get('/run/probe-contracts',  handleProbeContracts);
app.post('/run/probe-contracts', handleProbeContracts);

// probe-unsorted: synchronous, returns JSON directly
async function handleProbeUnsorted(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  try {
    const result = await runProbeUnsorted();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}

app.get('/run/probe-unsorted',  handleProbeUnsorted);
app.post('/run/probe-unsorted', handleProbeUnsorted);

// watch: checks work window (08:00-22:30 / 08:00-21:00), fire-and-forget with lock
async function handleWatch(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  if (!isInWatchWindow()) {
    await insertRun(WATCH_JOB, 'skipped', 0, null, null);
    res.json({ status: 'skipped', reason: 'outside watch window' }); return;
  }
  const locked = await acquireLock(WATCH_JOB, 4 * 60);
  if (!locked) {
    res.json({ status: 'already_running' }); return;
  }
  res.status(202).json({ status: 'accepted', job: WATCH_JOB });
  executeJob(WATCH_JOB, runWatch);
}

app.get('/run/watch',  handleWatch);
app.post('/run/watch', handleWatch);

// new-leads: lightweight job every minute — fast NEW_LEAD / NEW_LEAD_NO_TASK intake
async function handleNewLeads(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  if (!isInWatchWindow()) {
    await insertRun(NEW_LEADS_JOB, 'skipped', 0, null, null);
    res.json({ status: 'skipped', reason: 'outside watch window' }); return;
  }
  const locked = await acquireLock(NEW_LEADS_JOB, 2 * 60); // 2-min TTL
  if (!locked) {
    res.json({ status: 'already_running' }); return;
  }
  res.status(202).json({ status: 'accepted', job: NEW_LEADS_JOB });
  executeJob(NEW_LEADS_JOB, runNewLeads);
}

app.get('/run/new-leads',  handleNewLeads);
app.post('/run/new-leads', handleNewLeads);

// watch-brief: single run per day at 08:00
async function handleWatchBrief(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  const locked = await acquireLock(BRIEF_JOB, 5 * 60);
  if (!locked) {
    res.json({ status: 'already_running' }); return;
  }
  res.status(202).json({ status: 'accepted', job: BRIEF_JOB });
  executeJob(BRIEF_JOB, runWatchBrief);
}

app.get('/run/watch-brief',  handleWatchBrief);
app.post('/run/watch-brief', handleWatchBrief);

// probe-tasks: synchronous, returns JSON directly
async function handleProbeTasks(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  try {
    const result = await runProbeTasks();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}

app.get('/run/probe-tasks',  handleProbeTasks);
app.post('/run/probe-tasks', handleProbeTasks);

// probe-leads-api: synchronous, read-only Fitbase exploration
async function handleProbeLeadsApi(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  try {
    const result = await runProbeLeadsApi();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}

app.get('/run/probe-leads-api',  handleProbeLeadsApi);
app.post('/run/probe-leads-api', handleProbeLeadsApi);

// inactive: once per day at 09:00, fire-and-forget with lock
async function handleInactive(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  if (await isFitbaseDisabled()) { await insertRun(INACTIVE_JOB, 'skipped', 0, null, null); res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  if (!isInWorkWindow()) {
    await insertRun(INACTIVE_JOB, 'skipped', 0, null, null);
    res.json({ status: 'skipped', reason: 'outside work window' }); return;
  }
  const locked = await acquireLock(INACTIVE_JOB, 10 * 60);
  if (!locked) {
    res.json({ status: 'already_running' }); return;
  }
  res.status(202).json({ status: 'accepted', job: INACTIVE_JOB });
  executeJob(INACTIVE_JOB, runInactive);
}

app.get('/run/inactive',  handleInactive);
app.post('/run/inactive', handleInactive);

// lifecycle-plan: fire-and-forget, 30-min lock, manages its own job_runs entry via runId
async function handleLifecyclePlan(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  if (isDry('lifecycle')) {
    res.json({ status: 'dry_run', message: 'LIFECYCLE_DRY_RUN=true — set to false in env to enable' }); return;
  }

  const locked = await acquireLock('lifecycle-plan', 30 * 60);
  if (!locked) {
    res.json({ status: 'already_running' }); return;
  }

  res.status(202).json({ status: 'accepted', job: 'lifecycle-plan' });
  executeLifecyclePlan(); // fire-and-forget
}

app.get('/run/lifecycle-plan',  handleLifecyclePlan);
app.post('/run/lifecycle-plan', handleLifecyclePlan);

// fitbase-ops sync: fire-and-forget with lock
async function handleFitbaseOps(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  const locked = await acquireLock(FITBASE_OPS_JOB, 10 * 60);
  if (!locked) { res.json({ status: 'already_running' }); return; }
  res.status(202).json({ status: 'accepted', job: FITBASE_OPS_JOB });
  // Also run sales mirror after ops (Part 3)
  executeJob(FITBASE_OPS_JOB, async () => { await runFitbaseOps(); await mirrorFitbaseOpsToCrm(); mirrorSalesLinks().catch(console.error); });
}
app.get('/run/fitbase-ops',  handleFitbaseOps);
app.post('/run/fitbase-ops', handleFitbaseOps);

// fitbase-crm-sync: leads + visits
async function handleFitbaseCrmSync(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  const locked = await acquireLock('fitbase-crm-sync', 10 * 60);
  if (!locked) { res.json({ status: 'already_running' }); return; }
  res.status(202).json({ status: 'accepted', job: 'fitbase-crm-sync' });
  executeJob('fitbase-crm-sync', async () => { await runFitbaseCrmSync(); runFitbaseToCrm().catch(console.error); });
}
app.get('/run/fitbase-crm-sync',  handleFitbaseCrmSync);
app.post('/run/fitbase-crm-sync', handleFitbaseCrmSync);

// crm-leads-sync: sync funnels + leads + tasks from Fitbase, every 5 min
async function handleCrmLeadsSync(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  const locked = await acquireLock('crm-leads-sync', 5 * 60);
  if (!locked) { res.json({ status: 'already_running' }); return; }
  res.status(202).json({ status: 'accepted', job: 'crm-leads-sync' });
  executeJob('crm-leads-sync', runCrmLeadsSync);
}
app.get('/run/crm-leads-sync',  handleCrmLeadsSync);
app.post('/run/crm-leads-sync', handleCrmLeadsSync);

// crm-automation: automation rules engine, every 15 min
const CRM_AUTOMATION_JOB = 'crm-automation';
async function handleCrmAutomation(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const locked = await acquireLock(CRM_AUTOMATION_JOB, 10 * 60);
  if (!locked) { res.json({ status: 'already_running' }); return; }
  res.status(202).json({ status: 'accepted', job: CRM_AUTOMATION_JOB });
  runAutomation().catch(console.error).finally(() => releaseLock(CRM_AUTOMATION_JOB));
}
app.get('/run/crm-automation',  handleCrmAutomation);
app.post('/run/crm-automation', handleCrmAutomation);

// crm-lifecycle: plan activation/expiry, daily at 00:05 UTC+5
async function handleCrmLifecycle(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const result = await runCrmLifecycle();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
app.get('/run/crm-lifecycle',  handleCrmLifecycle);
app.post('/run/crm-lifecycle', handleCrmLifecycle);

// crm-import-fix-prices: fix ~515 Fitbase sales imported with total=0
async function runCrmImportFixPrices(dry: boolean): Promise<Record<string, number>> {
  let checked = 0, updated = 0, skipped = 0;

  // Get crm_sales with fitbase_order_id and total=0
  const { data: zeroes, error: ze } = await supabase
    .from('crm_sales')
    .select('id, fitbase_order_id')
    .eq('total', 0)
    .not('fitbase_order_id', 'is', null)
    .limit(600);
  if (ze) throw new Error(ze.message);

  for (const sale of (zeroes || [])) {
    checked++;
    const orderId = Number(sale.fitbase_order_id);
    if (!orderId) { skipped++; continue; }

    // Find in fitbase_operations by raw->>'order_id'
    const { data: ops } = await supabase
      .from('fitbase_operations')
      .select('id, raw')
      .filter('raw->>order_id', 'eq', String(orderId))
      .limit(1);
    const op = ops?.[0] as Record<string, unknown> | undefined;
    if (!op) { skipped++; continue; }

    const raw = op.raw as Record<string, unknown>;
    const amount = Number(raw.amount ?? raw.total ?? 0);
    if (!amount) { skipped++; continue; }

    // Parse items and payments from raw
    const rawItems = Array.isArray(raw.items) ? raw.items as Record<string, unknown>[] : [];
    const rawPays  = Array.isArray(raw.payments) ? raw.payments as Record<string, unknown>[] : [];

    if (!dry) {
      await supabase.from('crm_sales').update({ total: amount }).eq('id', sale.id as string);
      // Update items if present
      for (const it of rawItems) {
        const itemAmt = Number(it.amount ?? it.price ?? 0);
        if (it.id && itemAmt) {
          await supabase.from('crm_sale_items')
            .update({ amount: itemAmt, unit_price: Number(it.unit_price ?? it.price ?? itemAmt) })
            .eq('sale_id', sale.id as string)
            .eq('id', it.id as string);
        }
      }
      // Update payments if present
      for (const p of rawPays) {
        const payAmt = Number(p.amount ?? 0);
        if (p.id && payAmt) {
          await supabase.from('crm_sale_payments')
            .update({ amount: payAmt })
            .eq('sale_id', sale.id as string)
            .eq('id', p.id as string);
        }
      }
    }
    updated++;
  }
  return { checked, updated, skipped, dry: dry ? 1 : 0 };
}

async function handleCrmImportFixPrices(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const dry = req.query.mode !== 'apply';
  try {
    const result = await runCrmImportFixPrices(dry);
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
app.get('/run/crm-import-fix-prices',  handleCrmImportFixPrices);
app.post('/run/crm-import-fix-prices', handleCrmImportFixPrices);

// crm-fill-plan-prices: backfill price/sale_id/sold_by in crm_client_plans from crm_sale_items
async function runCrmFillPlanPrices(dry: boolean): Promise<Record<string, number>> {
  let checked = 0, updated = 0, skipped = 0;

  const { data: plans, error: pe } = await supabase
    .from('crm_client_plans')
    .select('id, client_id, plan_id, purchased_at')
    .is('price', null)
    .eq('source', 'fitbase')
    .limit(2000);
  if (pe) throw new Error(pe.message);

  for (const cp of (plans ?? []) as Record<string,unknown>[]) {
    checked++;
    if (!cp.plan_id) { skipped++; continue; }

    // Find sale item matching this client+plan closest by date
    const { data: items } = await supabase
      .from('crm_sale_items')
      .select('id, sale_id, unit_price, crm_sales!inner(id, client_id, cashier, source)')
      .eq('item_type', 'plan')
      .eq('plan_id', cp.plan_id as string)
      .eq('crm_sales.client_id', cp.client_id as string)
      .order('created_at', { ascending: false })
      .limit(5);

    const si = ((items ?? []) as Record<string,unknown>[])[0];
    if (!si || !si.unit_price || Number(si.unit_price) <= 0) { skipped++; continue; }

    const sale = (si.crm_sales as Record<string,unknown>[] | Record<string,unknown>);
    const saleRow = Array.isArray(sale) ? sale[0] : sale;
    if (!dry) {
      const { error: ue } = await supabase.from('crm_client_plans').update({
        price:   Number(si.unit_price),
        sale_id: si.sale_id as string,
        sold_by: (saleRow?.cashier as string) ?? null,
      }).eq('id', cp.id as string);
      if (ue) { console.error('[fill-plan-prices] update error', cp.id, ue.message); skipped++; continue; }
    }
    updated++;
  }
  return { checked, updated, skipped, dry: dry ? 1 : 0 };
}

async function handleCrmFillPlanPrices(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const dry = req.query.mode !== 'apply';
  try {
    const result = await runCrmFillPlanPrices(dry);
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
app.get('/run/crm-fill-plan-prices',  handleCrmFillPlanPrices);
app.post('/run/crm-fill-plan-prices', handleCrmFillPlanPrices);

// scriptolog-reminders: every 15 min 09:00-22:00 Almaty (window checked inside job)
async function handleScriptologReminders(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  const locked = await acquireLock(REMINDERS_JOB, 5 * 60);
  if (!locked) { res.json({ status: 'already_running' }); return; }
  res.status(202).json({ status: 'accepted', job: REMINDERS_JOB });
  executeJob(REMINDERS_JOB, runScriptologReminders);
}
app.get('/run/scriptolog-reminders',  handleScriptologReminders);
app.post('/run/scriptolog-reminders', handleScriptologReminders);

// control: 5-standard manager check, every 10 min 08:00-23:00 + finalize at 07:55
async function handleControl(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const finalize = req.query.finalize === '1';
  const date     = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
  const qFrom    = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : undefined;
  const qTo      = typeof req.query.to   === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)   ? req.query.to   : undefined;

  if (qFrom && qTo) {
    const locked = await acquireLock('control', 30 * 60);
    if (!locked) { res.json({ status: 'already_running' }); return; }
    res.status(202).json({ status: 'accepted', job: 'control-range', from: qFrom, to: qTo });
    executeJob('control', () => runControlRange(qFrom, qTo));
  } else {
    const locked = await acquireLock('control', 8 * 60);
    if (!locked) { res.json({ status: 'already_running' }); return; }
    res.status(202).json({ status: 'accepted', job: 'control', finalize, date });
    executeJob('control', async () => {
      if (await shouldSyncSheet()) await syncControlSheet();
      return runControl(finalize, date);
    });
  }
}
app.get('/run/control',  handleControl);
app.post('/run/control', handleControl);

async function handleControlSheetSync(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const result = await syncControlSheet();
    res.json(result);
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/control-sheet-sync',  handleControlSheetSync);
app.post('/run/control-sheet-sync', handleControlSheetSync);

// control2: v2 engine, once per day or range; supports ?date=, ?from=&to=
async function handleControl2(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const qDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
  const qFrom = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : undefined;
  const qTo   = typeof req.query.to   === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)   ? req.query.to   : undefined;

  if (qFrom && qTo) {
    const locked = await acquireLock('control2', 30 * 60);
    if (!locked) { res.json({ status: 'already_running' }); return; }
    res.status(202).json({ status: 'accepted', job: 'control2-range', from: qFrom, to: qTo });
    executeJob('control2', () => runControl2Range(qFrom, qTo));
  } else {
    const locked = await acquireLock('control2', 10 * 60);
    if (!locked) { res.json({ status: 'already_running' }); return; }
    res.status(202).json({ status: 'accepted', job: 'control2', date: qDate });
    executeJob('control2', () => runControl2(qDate));
  }
}
app.get('/run/control2',  handleControl2);
app.post('/run/control2', handleControl2);

// staff-schedule-night: materialize schedule 60 days forward for all staff (nightly)
async function handleStaffScheduleNight(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const locked = await acquireLock('staff-schedule-night', 10 * 60);
  if (!locked) { res.json({ status: 'already_running' }); return; }
  try {
    const result = await materializeAllStaff();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  } finally {
    await releaseLock('staff-schedule-night');
  }
}
app.get('/run/staff-schedule-night',  handleStaffScheduleNight);
app.post('/run/staff-schedule-night', handleStaffScheduleNight);

// probe-control: synchronous, read-only, Fitbase + Supabase exploration
async function handleProbeControl(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const result = await runProbeControl();
    res.json({ ok: true, ...result });
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/probe-control',  handleProbeControl);
app.post('/run/probe-control', handleProbeControl);

// probe-client-history: synchronous, read-only Fitbase + Supabase exploration
async function handleProbeClientHistory(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const { client_ids, phone } = req.query as Record<string, string>;
    const result = await runProbeClientHistory({ client_ids, phone });
    res.json({ ok: true, ...result });
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/probe-client-history',  handleProbeClientHistory);
app.post('/run/probe-client-history', handleProbeClientHistory);

// pbx-sync: pull last 2h from OnlinePBX API
async function handlePbxSync(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const result = await runPbxSync();
    res.json({ ok: true, ...result });
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/pbx-sync',  handlePbxSync);
app.post('/run/pbx-sync', handlePbxSync);

// feed-auto: birthday/anniversary auto-posts, once per day at 08:00 UTC+5
async function handleFeedAuto(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const { ok: _ok, ...rest } = await runJob('feed-auto', 'cron');
    res.json({ ok: true, ...rest });
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/feed-auto',  handleFeedAuto);
app.post('/run/feed-auto', handleFeedAuto);

// device-maintenance: re-evaluate all device labels every 30 min
async function handleDeviceMaintenance(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (!(await checkSql188())) { res.json({ status: 'skipped', reason: 'SQL-188 not applied' }); return; }
  try {
    const { ok: _ok, ...rest } = await runJob('device-maintenance', 'cron');
    res.json({ ok: true, ...rest });
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/device-maintenance',  handleDeviceMaintenance);
app.post('/run/device-maintenance', handleDeviceMaintenance);

// fitbase-history-import — start full or nightly history import
async function handleFitbaseHistoryImport(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  if (await isFitbaseDisabled()) { res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return; }
  const kind = (req.query.kind === 'nightly' ? 'nightly' : 'full') as 'full' | 'nightly';
  const job = startHistoryImport(kind);
  if (!job) { res.status(409).json({ error: 'Импорт уже идёт', ...getHistoryImportJob() }); return; }
  res.status(202).json({ status: 'accepted', kind });
  runFitbaseHistoryImport(kind).catch(e => {
    const j = getHistoryImportJob();
    if (j) { j.status = 'error'; j.errors.push(String(e)); }
  });
}

async function handleFitbaseHistoryStatus(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const job = getHistoryImportJob();
  if (!job) { res.json({ status: 'idle' }); return; }
  res.json(job);
}

app.get('/run/fitbase-history-import',         handleFitbaseHistoryImport);
app.post('/run/fitbase-history-import',        handleFitbaseHistoryImport);
app.get('/run/fitbase-history-import/status',  handleFitbaseHistoryStatus);
app.post('/run/fitbase-history-import/status', handleFitbaseHistoryStatus);

// tasks-due — must be before generic /run/:job
async function handleTasksDue(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const { ok: _ok, ...rest } = await runJob('tasks-due', 'cron');
    res.json({ ok: true, ...rest });
  } catch (e) { res.status(500).json({ error: String(e) }); }
}
app.get('/run/tasks-due',  handleTasksDue);
app.post('/run/tasks-due', handleTasksDue);

// shifts-autoclose — must be before generic /run/:job
app.use(buildShiftsAutocloseRoute());

// clients-sync and clients-debug — must be before generic /run/:job
app.use(buildClientsSyncRoute());

async function handleRun(req: express.Request, res: express.Response): Promise<void> {
  if (!checkSecret(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }

  const jobName = req.params.job;
  const handler = JOBS[jobName];
  if (!handler) {
    res.status(404).json({ error: `Unknown job: ${jobName}` }); return;
  }

  if (await isFitbaseDisabled()) {
    await insertRun(jobName, 'skipped', 0, null, null);
    res.json({ status: 'skipped', reason: 'Fitbase отключён' }); return;
  }

  if (!isInWorkWindow()) {
    await insertRun(jobName, 'skipped', 0, null, null);
    res.json({ status: 'skipped', reason: 'outside work window' }); return;
  }

  const locked = await acquireLock(jobName);
  if (!locked) {
    res.json({ status: 'already_running' }); return;
  }

  // Respond immediately, then execute
  res.status(202).json({ status: 'accepted', job: jobName });
  executeJob(jobName, handler); // fire-and-forget
}

app.get('/run/:job',  handleRun);
app.post('/run/:job', handleRun);

// ── Lifecycle-plan runner (separate from JOBS map — uses runId) ──────────────

async function executeLifecyclePlan(): Promise<void> {
  const started = Date.now();
  let runId     = 0;
  try {
    runId = await startRun('lifecycle-plan');
    const stats = await runLifecyclePlan(runId);
    await finishRun(runId, 'ok', Date.now() - started, stats as Record<string, unknown>, null);
  } catch (e) {
    const msg = (e as Error).message;
    console.error(`[lifecycle-plan] FATAL: ${msg}`);
    if (runId) await finishRun(runId, 'error', Date.now() - started, null, msg);
  } finally {
    await releaseLock('lifecycle-plan');
  }
}

// ── Job runner ───────────────────────────────────────────────────────────────

async function executeJob(jobName: string, handler: () => Promise<unknown>): Promise<void> {
  const started = Date.now();
  let runId = 0;
  try {
    runId = await startRun(jobName);
    const stats = await handler();
    await finishRun(runId, 'ok', Date.now() - started, stats as Record<string, unknown> | null, null);
  } catch (e) {
    const msg = (e as Error).message;
    console.error(`[${jobName}] FATAL: ${msg}`);
    if (runId) await finishRun(runId, 'error', Date.now() - started, null, msg);
  } finally {
    await releaseLock(jobName);
  }
}

async function startRun(job: string): Promise<number> {
  const { data, error } = await supabase
    .from('job_runs')
    .insert({ job, started_at: new Date().toISOString(), status: 'running' })
    .select('id')
    .single();
  if (error) throw new Error(`[startRun] insert failed (job=${job}): ${error.message}`);
  if (!data?.id) throw new Error(`[startRun] no id returned (job=${job})`);
  console.log(`[${job}] run started, runId=${data.id}`);
  return data.id as number;
}

async function finishRun(
  id: number,
  status: 'ok' | 'error',
  durationMs: number,
  stats: Record<string, unknown> | null,
  error: string | null,
): Promise<void> {
  const { error: updateErr } = await supabase.from('job_runs').update({
    finished_at: new Date().toISOString(),
    duration_ms: durationMs,
    status,
    stats: stats ?? null,
    error: error ?? null,
  }).eq('id', id);
  if (updateErr) console.error(`[finishRun] update failed (id=${id}): ${updateErr.message}`);
  else console.log(`[finishRun] id=${id} status=${status} duration=${durationMs}ms`);
}

async function insertRun(
  job: string,
  status: 'skipped',
  durationMs: number,
  stats: Record<string, unknown> | null,
  error: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  await supabase.from('job_runs').insert({
    job, started_at: now, finished_at: now, duration_ms: durationMs,
    status, stats: stats ?? null, error: error ?? null,
  });
}

// ── Shell, window, kviz, scriptolog ──────────────────────────────────────────

// Raise body limit only for InBody CSV endpoints — must come BEFORE global express.json()
app.use('/kviz/api/inbody/csv-preview', express.json({ limit: '2mb' }));
app.use('/kviz/api/inbody/csv-import',  express.json({ limit: '2mb' }));
// Raise limit for Wazzup webhook (can send batches of messages with media URLs)
app.use('/hooks/wazzup', express.json({ limit: '2mb' }));
// Raise limit for materials upload (base64 file content)
app.use('/api/scriptolog/settings/materials', express.json({ limit: '20mb' }));
// Raise limit for TV image uploads (base64, max ~11MB for 8MB binary)
app.use('/kviz/api/tv', express.json({ limit: '16mb' }));
app.use(express.json());
app.use(monitorMiddleware);
// System mode middlewares (after body parsing, after vault API mounts)
app.use(buildMaintenanceMiddleware());
app.use(buildPz1Middleware());
// Gzip for /kviz/api/* and static assets; exclude SSE streams (liveBus, chats live)
app.use(compression({
  filter: (req, res) => {
    if (req.path === '/kviz/api/live') return false;
    return compression.filter(req, res);
  },
}));
// Serve PWA manifest, icons and other public root assets
app.use(express.static(path.join(__dirname, '../public'), { index: false, maxAge: '1d' }));
// KB images served without auth (public static assets in public/kb-img/)
app.use('/kb-img', express.static(path.join(__dirname, '../public/kb-img'), { maxAge: '7d' }));
mountShellRoutes(app);
mountStaffRoutes(app);
mountScriptologRoutes(app);
mountKvizRoutes(app);
mountFeedRoutes(app);
mountTasksRoutes(app);
mountLinksRoutes(app);
mountTeamChatRoutes(app);
mountWindowRoutes(app);
mountTelegramRoute(app);
app.use(buildCheckinRouter());
app.use(buildStaffScheduleRouter());
app.use(buildPbxRouter());
app.use(buildControl2Router());
app.use(buildServiceRouter());
buildWebhookRoute(app);

// Central error handler — must be last, 4-arg signature
app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const route = req.path ?? '';
  const method = req.method ?? '';
  const userId = (req as unknown as { session?: { id?: string } }).session?.id ?? null;
  const text = `${err.message}\n${err.stack ?? ''}`.substring(0, 1000);
  console.error(`[error] ${method} ${route} user=${userId ?? 'anon'}`, err);
  addMonitorError(route, method, userId, text);
  if (res.headersSent) { try { res.end(); } catch {} return; }
  res.status(500).json({ error: 'Ошибка сервера, попробуйте ещё раз' });
});

// ── Startup: seed default permissions for managers without any ────────────────

// New system positions added in ТЗ 140 (seed only if not present)
const NEW_POSITIONS_140: Array<{ code: string; name: string; depts: string[] }> = [
  { code: 'ceo',              name: 'CEO (директор)',                   depts: ['okk','or','op','om','ot','of','sb','ovn','orv'] },
  { code: 'rom',              name: 'РОМ (рук. отдела маркетинга)',     depts: ['om'] },
  { code: 'rop',              name: 'РОП (рук. отдела продаж)',         depts: ['op'] },
  { code: 'fin_director',     name: 'Финансовый директор',              depts: ['of'] },
  { code: 'senior_accountant',name: 'Старший бухгалтер',               depts: ['of'] },
  { code: 'sb_head',          name: 'Руководитель СБ',                  depts: ['sb','ovn'] },
  { code: 'senior_auditor',   name: 'Старший ревизор',                  depts: ['or'] },
  { code: 'sysadmin',         name: 'Системный администратор',          depts: ['orv'] },
  { code: 'assistant',        name: 'Ассистент',                        depts: ['op'] },
  { code: 'consultant',       name: 'Консультант',                      depts: ['op'] },
  { code: 'tech_staff',       name: 'Тех. персонал',                    depts: [] },
  { code: 'call_center',      name: 'Call center',                      depts: ['op'] },
  { code: 'marketer',         name: 'Маркетолог',                       depts: ['om'] },
  { code: 'merchandiser',     name: 'Товаровед',                        depts: ['ot'] },
  { code: 'aho',              name: 'АХО',                              depts: [] },
  { code: 'company_staff',    name: 'Сотрудник компании',               depts: [] },
];
// Default depts for existing positions
const EXISTING_POSITION_DEPTS: Record<string, string[]> = {
  okk:            ['okk'],
  accountant:     ['of'],
  trainer:        ['op'],
  branch_manager: ['op'],
};

// Ensure "ОКК" row exists in app_positions so seedPositionPresets can seed its perms
async function seedOkkPosition(): Promise<void> {
  try {
    const { data: pos } = await supabase
      .from('app_positions')
      .select('id')
      .eq('code', 'okk')
      .maybeSingle();
    if (!pos) {
      await supabase.from('app_positions').insert({ code: 'okk', name: 'ОКК', is_active: true });
      console.log('[startup] created app_position: okk');
    }
  } catch (e) {
    console.error('[startup] seedOkkPosition error:', (e as Error).message);
  }
}

// Seed app_position_permissions from POSITION_PRESETS if a position has no rows yet
async function seedPositionPresets(): Promise<void> {
  try {
    // Create new positions from ТЗ 140 if they don't exist
    for (const np of NEW_POSITIONS_140) {
      const { data: existing } = await supabase.from('app_positions').select('id').eq('code', np.code).maybeSingle();
      if (!existing) {
        await supabase.from('app_positions').insert({ code: np.code, name: np.name });
        console.log(`[startup] created position ${np.code}: ${np.name}`);
      }
    }

    const { data: positions } = await supabase
      .from('app_positions')
      .select('id, code')
      .not('code', 'is', null);
    for (const pos of positions || []) {
      const code = pos.code as string;
      if (POSITION_PRESETS[code]) {
        const { count } = await supabase
          .from('app_position_permissions')
          .select('*', { count: 'exact', head: true })
          .eq('position_id', pos.id);
        if (!count) {
          const rows = POSITION_PRESETS[code].map(p => ({
            position_id: pos.id,
            perm_key: p.perm_key,
            level: p.level,
            see_all: p.see_all,
            scope: p.scope || (p.see_all ? 'all' : 'branch'),
          }));
          await supabase.from('app_position_permissions').insert(rows);
          console.log(`[startup] seeded ${rows.length} perms for position ${code}`);
        }
      }
      // Seed default departments if position has none
      const allDepts: Record<string, string[]> = {
        ...EXISTING_POSITION_DEPTS,
        ...Object.fromEntries(NEW_POSITIONS_140.map(np => [np.code, np.depts])),
      };
      if (allDepts[code]) {
        const { count: deptCount } = await supabase
          .from('app_position_departments')
          .select('*', { count: 'exact', head: true })
          .eq('position_id', pos.id);
        if (!deptCount && allDepts[code].length > 0) {
          await supabase.from('app_position_departments').insert(
            allDepts[code].map(dc => ({ position_id: pos.id, dept_code: dc })),
          );
          console.log(`[startup] seeded depts [${allDepts[code].join(',')}] for position ${code}`);
        }
      }
    }
  } catch (e) {
    console.error('[startup] seedPositionPresets error:', (e as Error).message);
  }
}

// Remove legacy tab:* and cashier:* perm keys from app_user_permissions (one-time migration)
async function cleanLegacyPermKeys(): Promise<void> {
  try {
    const { count, error } = await supabase
      .from('app_user_permissions')
      .delete({ count: 'exact' })
      .or('perm_key.like.tab:%,perm_key.like.cashier:%');
    if (error) throw error;
    if (count) {
      console.log(`[startup] removed ${count} legacy perm keys (tab:*/cashier:*)`);
      await supabase.from('crm_audit_log').insert({
        entity_type: 'app_user_permissions',
        action: 'migrate',
        actor: 'system',
        details: { note: `removed ${count} legacy perm keys (tab:*/cashier:*) — task-56 migration` },
      });
    }
  } catch (e) {
    console.error('[startup] cleanLegacyPermKeys error:', (e as Error).message);
  }
}

// ── Seed v3 access templates (Part 3, ТЗ 140.3.1) ────────────────────────────

type TplRule = { item: string; action: string; scope: AccessScope };
function tpl(item: string, actions: string[], scope: AccessScope): TplRule[] {
  return actions.map(action => ({ item, action, scope }));
}
const B: AccessScope = 'branch';
const O: AccessScope = 'own';
const C: AccessScope = 'city';
const N: AccessScope = 'network';
const ALL_TEMPLATES: Array<{ name: string; rules: TplRule[] }> = (() => {
  const feedAll = (sc: AccessScope) => [
    ...tpl('feed.main', ['view', 'create'], sc),
    ...tpl('ideas.main', ['view', 'create'], sc),
    ...tpl('chats.main', ['view', 'create'], sc),
  ];
  return [
    {
      name: 'Кассир',
      rules: [
        ...tpl('kassa.window', ['view'], B),
        ...tpl('kassa.sale', ['view', 'create', 'print'], B),
        ...tpl('kassa.shift', ['view', 'shift'], B),
        ...tpl('kassa.refunds', ['view', 'post'], B),
        ...tpl('finance.rko', ['view', 'create', 'edit', 'print'], B),
        ...tpl('finance.pko', ['view', 'create', 'edit', 'print'], B),
        ...tpl('bp.refunds', ['view', 'create'], B),
        ...tpl('bp.z_report', ['view', 'create'], O),
        ...tpl('bp.shift_accept', ['view', 'create'], O),
        ...tpl('bp.checkin', ['view', 'create'], O),
        ...tpl('clients.list', ['view', 'create', 'edit'], B),
        ...tpl('clients.plans', ['view'], B),
        ...tpl('schedule.main', ['view'], B),
        ...tpl('manager.tasks', ['view', 'create', 'edit'], O),
        ...feedAll(B),
      ],
    },
    {
      name: 'Консультант',
      rules: [
        ...tpl('kassa.window', ['view'], B),
        ...tpl('kassa.sale', ['view', 'create', 'print'], B),
        ...tpl('clients.list', ['view', 'create', 'edit', 'assign'], B),
        ...tpl('clients.plans', ['view', 'freeze'], B),
        ...tpl('funnel.leads', ['view', 'create', 'edit', 'stage'], O),
        ...tpl('schedule.main', ['view', 'create', 'edit', 'attend'], B),
        ...tpl('measure.new', ['view', 'create', 'edit'], B),
        ...tpl('measure.inbody_import', ['import'], B),
        ...tpl('bp.checkin', ['view', 'create'], O),
        ...tpl('bp.refunds', ['view', 'create'], O),
        ...tpl('bp.client_statement', ['view', 'create'], O),
        ...tpl('manager.tasks', ['view', 'create', 'edit'], O),
        ...tpl('reports.tasks', ['view'], O),
        ...tpl('reports.measures', ['view'], O),
        ...tpl('reports.inbody', ['view'], O),
        ...feedAll(B),
      ],
    },
    {
      name: 'Тренер',
      rules: [
        ...tpl('schedule.main', ['view', 'attend'], B),
        ...tpl('clients.list', ['view'], B),
        ...tpl('measure.new', ['view', 'create'], B),
        ...tpl('bp.checkin', ['view', 'create'], O),
        ...tpl('manager.tasks', ['view', 'create', 'edit'], O),
        ...feedAll(B),
      ],
    },
    {
      name: 'Управляющий',
      rules: [
        ...tpl('kassa.window', ['view'], B),
        ...tpl('kassa.sale', ['view', 'create', 'print', 'discount', 'backdate'], B),
        ...tpl('kassa.shift', ['view', 'shift'], B),
        ...tpl('kassa.refunds', ['view', 'post', 'minus'], B),
        ...tpl('kassa.closings', ['view', 'export'], B),
        ...tpl('finance.rko', ['view', 'create', 'edit', 'post', 'delete', 'unpost', 'print', 'export'], B),
        ...tpl('finance.pko', ['view', 'create', 'edit', 'post', 'delete', 'unpost', 'print', 'export'], B),
        ...tpl('bp.refunds', ['view', 'create', 'status'], B),
        ...tpl('bp.checkin', ['view', 'create', 'status'], B),
        ...tpl('bp.z_report', ['view', 'create', 'status'], B),
        ...tpl('bp.shift_accept', ['view', 'create', 'status'], B),
        ...tpl('bp.client_statement', ['view', 'create', 'status'], B),
        ...tpl('bp.expense', ['view', 'create'], B),
        ...tpl('clients.list', ['view', 'create', 'edit', 'assign'], B),
        ...tpl('clients.plans', ['view', 'freeze', 'extend', 'transfer', 'make_main'], B),
        ...tpl('funnel.leads', ['view', 'assign', 'lost'], B),
        ...tpl('schedule.main', ['view', 'create', 'edit', 'attend', 'reschedule', 'delete'], B),
        ...tpl('sklad.main', ['view', 'money'], B),
        ...tpl('sklad.receipt', ['view', 'create', 'edit', 'post', 'print', 'money'], B),
        ...tpl('sklad.transfer', ['view', 'create', 'edit', 'post', 'print', 'money'], B),
        ...tpl('sklad.surplus', ['view', 'create', 'edit', 'post', 'print', 'money'], B),
        ...tpl('sklad.writeoff', ['view', 'create', 'edit', 'post', 'print', 'money'], B),
        ...tpl('sklad.reprice', ['view', 'create', 'edit', 'post', 'print', 'money'], B),
        ...tpl('reports.sales', ['view', 'export'], B),
        ...tpl('reports.renewals', ['view', 'export'], B),
        ...tpl('reports.refunds', ['view', 'export'], B),
        ...tpl('reports.occupancy', ['view', 'export'], B),
        ...tpl('reports.fact_day', ['view', 'export'], B),
        ...tpl('reports.bp_checkin', ['view', 'export'], B),
        ...tpl('reports.bp_z_report', ['view', 'export'], B),
        ...tpl('reports.bp_shift_accept', ['view', 'export'], B),
        ...tpl('reports.stock', ['view', 'export'], B),
        ...tpl('settings.branch', ['view'], B),
        ...tpl('manager.tasks', ['view', 'create', 'edit'], B),
        ...feedAll(B),
      ],
    },
    {
      name: 'РОП',
      rules: [
        ...tpl('funnel.leads', ['view', 'create', 'edit', 'stage', 'lost', 'assign', 'delete', 'export'], C),
        ...tpl('clients.list', ['view', 'edit', 'assign', 'export'], C),
        ...tpl('kassa.sale', ['view'], C),
        ...tpl('reports.sales', ['view', 'export'], C),
        ...tpl('reports.renewals', ['view', 'export'], C),
        ...tpl('reports.control', ['view', 'export'], C),
        ...tpl('reports.control_cc', ['view', 'export'], C),
        ...tpl('reports.control_consultant', ['view', 'export'], C),
        ...tpl('reports.tasks', ['view', 'export'], C),
        ...tpl('manager.tasks', ['view', 'create', 'edit'], C),
        ...tpl('bp.refunds', ['view'], C),
        ...tpl('bp.client_statement', ['view'], C),
        ...feedAll(B),
      ],
    },
    {
      name: 'ОКК',
      rules: [
        ...tpl('kassa.window', ['view'], N),
        ...tpl('kassa.sale', ['view'], N),
        ...tpl('kassa.shift', ['view'], N),
        ...tpl('kassa.refunds', ['view'], N),
        ...tpl('kassa.closings', ['view'], N),
        ...tpl('finance.rko', ['view', 'create', 'edit', 'post', 'delete', 'unpost', 'print', 'export'], N),
        ...tpl('finance.pko', ['view', 'create', 'edit', 'post', 'delete', 'unpost', 'print', 'export'], N),
        ...tpl('bp.refunds', ['view', 'status'], N),
        ...tpl('bp.checkin', ['view', 'status'], N),
        ...tpl('bp.z_report', ['view', 'status'], N),
        ...tpl('bp.shift_accept', ['view', 'status'], N),
        ...tpl('bp.expense', ['view', 'status'], N),
        ...tpl('bp.client_statement', ['view', 'status'], N),
        ...tpl('sklad.main', ['view'], N),
        ...tpl('sklad.writeoff', ['view', 'approve'], N),
        ...tpl('clients.list', ['view'], N),
        ...tpl('funnel.leads', ['view', 'lost'], N),
        ...tpl('reports.tasks', ['view', 'export'], N),
        ...tpl('reports.shifts', ['view', 'export'], N),
        ...tpl('reports.control', ['view', 'export'], N),
        ...tpl('reports.control_cc', ['view', 'export'], N),
        ...tpl('reports.control_consultant', ['view', 'export'], N),
        ...tpl('reports.sales', ['view', 'export'], N),
        ...tpl('reports.renewals', ['view', 'export'], N),
        ...tpl('reports.refunds', ['view', 'export'], N),
        ...tpl('reports.payroll', ['view', 'export'], N),
        ...tpl('reports.tbu', ['view', 'export'], N),
        ...tpl('reports.measures', ['view', 'export'], N),
        ...tpl('reports.inbody', ['view', 'export'], N),
        ...tpl('reports.studio', ['view', 'export'], N),
        ...tpl('reports.occupancy', ['view', 'export'], N),
        ...tpl('reports.fact_day', ['view', 'export'], N),
        ...tpl('reports.bp_checkin', ['view', 'export'], N),
        ...tpl('reports.bp_z_report', ['view', 'export'], N),
        ...tpl('reports.bp_shift_accept', ['view', 'export'], N),
        ...tpl('reports.bp_expense', ['view', 'export'], N),
        ...tpl('reports.bp_client_statement', ['view', 'export'], N),
        ...tpl('reports.stock', ['view', 'export'], N),
        ...tpl('settings.control', ['view', 'approve'], N),
        ...tpl('settings.control_schedule', ['view'], N),
        ...feedAll(B),
      ],
    },
    {
      name: 'Бухгалтер',
      rules: [
        ...tpl('finance.rko', ['view', 'create', 'edit', 'post', 'delete', 'unpost', 'print', 'export'], N),
        ...tpl('finance.pko', ['view', 'create', 'edit', 'post', 'delete', 'unpost', 'print', 'export'], N),
        ...tpl('kassa.refunds', ['view'], N),
        ...tpl('kassa.closings', ['view', 'export'], N),
        ...tpl('bp.expense', ['view', 'status'], N),
        ...tpl('bp.z_report', ['view'], N),
        ...tpl('sklad.main', ['view', 'money'], N),
        ...tpl('sklad.receipt', ['view', 'money'], N),
        ...tpl('sklad.transfer', ['view', 'money'], N),
        ...tpl('sklad.surplus', ['view', 'money'], N),
        ...tpl('sklad.writeoff', ['view', 'money'], N),
        ...tpl('sklad.reprice', ['view', 'money'], N),
        ...tpl('reports.sales', ['view', 'export'], N),
        ...tpl('reports.refunds', ['view', 'export'], N),
        ...tpl('reports.payroll', ['view', 'export'], N),
        ...tpl('reports.tbu', ['view', 'export'], N),
        ...tpl('reports.stock', ['view', 'export'], N),
        ...tpl('reports.cash_ledger', ['view', 'export'], N),
        ...tpl('reports.cash_flow', ['view', 'export'], N),
        ...tpl('reports.cash_docs', ['view', 'export'], N),
        ...tpl('settings.finance', ['view', 'edit'], N),
        ...tpl('settings.payments', ['view', 'edit'], N),
        ...tpl('settings.expense_items', ['view', 'edit'], N),
        ...tpl('settings.suppliers', ['view', 'edit'], N),
        ...feedAll(B),
      ],
    },
    {
      name: 'Маркетолог',
      rules: [
        ...tpl('funnel.leads', ['view', 'export'], N),
        ...tpl('clients.list', ['view', 'export'], N),
        ...tpl('reports.sales', ['view', 'export'], N),
        ...tpl('reports.renewals', ['view', 'export'], N),
        ...tpl('reports.daily_metrics', ['view', 'export'], N),
        ...tpl('reports.occupancy', ['view', 'export'], N),
        ...tpl('settings.sources', ['view', 'edit'], N),
        ...tpl('settings.promos', ['view', 'edit'], N),
        ...tpl('settings.lead_tags', ['view', 'edit'], N),
        ...feedAll(B),
      ],
    },
    {
      name: 'Товаровед',
      rules: [
        ...tpl('sklad.main', ['view', 'export', 'money'], N),
        ...tpl('sklad.receipt', ['view', 'create', 'edit', 'post', 'print', 'money'], N),
        ...tpl('sklad.transfer', ['view', 'create', 'edit', 'post', 'print', 'money'], N),
        ...tpl('sklad.surplus', ['view', 'create', 'edit', 'post', 'print', 'money'], N),
        ...tpl('sklad.reprice', ['view', 'create', 'edit', 'post', 'print', 'money'], N),
        ...tpl('sklad.writeoff', ['view', 'create', 'edit', 'print'], N),
        ...tpl('reports.stock', ['view', 'export'], N),
        ...tpl('settings.products', ['view', 'edit'], N),
        ...tpl('settings.suppliers', ['view', 'edit'], N),
        ...feedAll(B),
      ],
    },
  ];
})();

async function seedAccessTemplates(): Promise<void> {
  try {
    for (const tplDef of ALL_TEMPLATES) {
      const { data: existing, error: chkErr } = await supabase
        .from('app_access_templates').select('id').eq('name', tplDef.name).maybeSingle();
      if (chkErr?.code === '42P01') return; // SQL-140.3 not executed yet
      if (chkErr) { console.error(`[startup] seedAccessTemplates check: ${chkErr.message}`); continue; }
      if (existing) continue;
      const { data: created, error: insErr } = await supabase
        .from('app_access_templates').insert({ name: tplDef.name }).select('id').single();
      if (insErr) { console.error(`[startup] seedAccessTemplates insert ${tplDef.name}: ${insErr.message}`); continue; }
      const templateId = (created as { id: string }).id;
      const rows = tplDef.rules.map(r => ({ template_id: templateId, item_key: r.item, action: r.action, scope: r.scope }));
      const { error: rErr } = await supabase.from('app_access_template_rules').insert(rows);
      if (rErr) console.error(`[startup] seedAccessTemplates rules ${tplDef.name}: ${rErr.message}`);
      else console.log(`[startup] seeded template "${tplDef.name}" (${rows.length} rules)`);
    }
  } catch (e) {
    console.error('[startup] seedAccessTemplates error:', (e as Error).message);
  }
}

// ── Startup: clear stale locks and orphaned running job_runs ──────────────────

async function clearStaleLocks(): Promise<void> {
  try {
    const { count: lockCount } = await supabase
      .from('job_locks')
      .delete({ count: 'exact' })
      .neq('job', '');

    const { count: runCount } = await supabase
      .from('job_runs')
      .update(
        { status: 'error', error: 'прервано перезапуском сервера', finished_at: PROCESS_STARTED_AT },
        { count: 'exact' },
      )
      .eq('status', 'running')
      .lt('started_at', PROCESS_STARTED_AT);

    console.log(`[startup] cleared ${lockCount ?? 0} locks, closed ${runCount ?? 0} stale runs`);
  } catch (e) {
    console.error('[startup] clearStaleLocks error:', (e as Error).message);
  }
}

// ── Start ─────────────────────────────────────────────────────────────────────

// Server boots tracking
initServerBoots().catch((e: Error) => console.error('[serverBoots] init:', e.message));

// Log unhandled errors — async route rejections now go through the error handler,
// but keep handlers for truly unexpected cases
process.on('unhandledRejection', (reason: unknown) => {
  // just log — do not exit; a single bad async call should not kill the server
  console.error('[unhandledRejection]', reason);
  addMonitorError('(unhandledRejection)', '', null, String(reason).substring(0, 1000));
});
process.on('uncaughtException', (err: Error) => {
  console.error('[uncaughtException]', err);
  markUncleanShutdown().catch(() => {}).finally(() => process.exit(1));
});

// Graceful SIGTERM (Render deploy) — stop accepting, drain in-flight, then exit
let _server: ReturnType<typeof app.listen> | null = null;
async function gracefulShutdown(signal: string): Promise<void> {
  console.log(`[server] ${signal} received, shutting down`);
  stopScheduler();
  closeAllLiveSse();
  closeAllTvSse();
  if (_server) _server.close();
  await markCleanShutdown();
  // Wait up to 10 s for in-flight requests to finish
  await new Promise<void>(resolve => setTimeout(resolve, 10_000));
  process.exit(0);
}
process.on('SIGTERM', () => { gracefulShutdown('SIGTERM').catch(() => process.exit(0)); });
process.on('SIGINT',  () => { gracefulShutdown('SIGINT').catch(() => process.exit(0)); });

// Memory warning: log once/hour if RSS > 400 MB
let _memWarnAt = 0;
setInterval(() => {
  const rss = process.memoryUsage().rss;
  const now = Date.now();
  if (rss > 400 * 1024 * 1024 && now - _memWarnAt > 3_600_000) {
    _memWarnAt = now;
    console.warn(`[memory] rss=${Math.round(rss / 1024 / 1024)} MB — высокое потребление памяти`);
  }
}, 60_000).unref();

clearStaleLocks().catch(() => {/* already logged inside */});
cleanLegacyPermKeys().catch(() => {/* already logged inside */});
const _kmph = process.env.KASSA_MASTER_PASSWORD_HASH;
if (_kmph && !/^\$2[aby]\$\d{2}\$.{53}$/.test(_kmph)) {
  console.warn('[kassa] KASSA_MASTER_PASSWORD_HASH задан, но это не bcrypt-хэш — мастер-пароль отключён');
}
seedOkkPosition().then(() => seedPositionPresets()).then(() => seedAccessTemplates()).catch(() => {/* already logged inside */});
seedDefaultVersions().catch((e: Error) => console.error('[startup] seedDefaultVersions:', e.message));
seedKb().catch((e: Error) => console.error('[startup] seedKb:', e.message));
runJob('feed-auto', 'server').catch((e: Error) => console.error('[startup] runFeedAuto:', e.message));
startMonitor();
startScheduler();
_server = app.listen(env.PORT, '0.0.0.0', () => console.log(`[server] port ${env.PORT}`));
_server.keepAliveTimeout = 120_000;
_server.headersTimeout   = 121_000;
