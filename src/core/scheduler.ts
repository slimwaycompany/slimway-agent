import { supabase } from '../db/supabase';
import { runFeedAuto } from '../http/feed';
import { runTasksDue } from '../http/tasksDue';
import { evaluateDevices, checkSql188 } from './deviceService';
import { runScheduledTeamChat } from '../http/teamChat';
import { isMaintenance, isAz5Mode } from '../http/vault';
import { runFreezeTick } from './freeze';
import { refreshLabelCacheFull } from './clientAutoLabels';
import { env } from '../config';

type JobResult = Record<string, unknown>;
export type SchedulerSource = 'server' | 'cron' | 'manual';

/** Current UTC+5 time (Asia/Yekaterinburg). */
function utc5Now(): Date {
  return new Date(Date.now() + 5 * 3600_000);
}

/** "2026-12-25" in UTC+5. */
export function dateSlot(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Floor time to intervalMin, return "2026-12-25T08:30" in UTC+5. */
export function intervalSlot(now: Date, intervalMin: number): string {
  const totalMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const flooredMin = Math.floor(totalMin / intervalMin) * intervalMin;
  const h = Math.floor(flooredMin / 60) % 24;
  const m = flooredMin % 60;
  return `${now.toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

interface JobDef {
  name: string;
  slot: (now: Date) => string;
  shouldRun: (now: Date) => boolean;
  run: () => Promise<JobResult>;
}

const JOBS: JobDef[] = [
  {
    name: 'feed-auto',
    // daily slot; run only after 08:00 UTC+5
    slot: (now) => dateSlot(now),
    shouldRun: (now) => now.getUTCHours() >= 8,
    run: async () => { const r = await runFeedAuto(); return r as JobResult; },
  },
  {
    name: 'tasks-due',
    slot: (now) => intervalSlot(now, 15),
    shouldRun: () => true,
    run: async () => { const r = await runTasksDue(); return r as JobResult; },
  },
  {
    name: 'team-chat-scheduled',
    slot: (now) => intervalSlot(now, 1),
    shouldRun: () => true,
    run: async () => { const r = await runScheduledTeamChat(); return r as JobResult; },
  },
  {
    name: 'freeze-tick',
    slot: (now) => intervalSlot(now, 60),
    shouldRun: () => true,
    run: async () => { const r = await runFreezeTick(); return r as JobResult; },
  },
  {
    name: 'client-labels-morning',
    slot: (now) => dateSlot(now),
    shouldRun: (now) => now.getUTCHours() >= 4, // 09:00 UTC+5
    run: async () => {
      const { data: branches, error: bErr } = await (supabase as any).from('crm_branches').select('id').eq('is_active', true);
      if (bErr) throw bErr;
      const branchIds = (branches ?? []).map((b: any) => b.id as string).filter(Boolean);
      await Promise.all(branchIds.map((id: string) => refreshLabelCacheFull(id)));
      return { branches: branchIds.length };
    },
  },
  {
    name: 'device-maintenance',
    slot: (now) => intervalSlot(now, 30),
    shouldRun: () => true,
    run: async () => {
      if (!(await checkSql188())) return { skipped: 'SQL-188 not applied' };
      const { data: branches } = await (supabase.from('app_org_units') as any)
        .select('branch_id').eq('kind', 'branch').eq('is_archived', false);
      const ids: string[] = (branches ?? []).map((b: any) => b.branch_id).filter(Boolean);
      await Promise.all(ids.map((id: string) => evaluateDevices(id)));
      return { branches: ids.length };
    },
  },
  {
    name: 'bonus-sync-recent',
    slot: (now) => intervalSlot(now, 10),
    shouldRun: () => true,
    run: async () => {
      const { data, error } = await (supabase as any).rpc('crm_bonus_sync_recent', { p_hours: 72 });
      if (error) {
        if (error.message?.includes('does not exist')) return { skipped: 'SQL-228 not applied' };
        throw new Error(error.message);
      }
      return { result: data };
    },
  },
  {
    name: 'bonus-expire',
    slot: (now) => dateSlot(now),
    // 00:10 UTC+5 = 19:10 UTC previous day
    shouldRun: (now) => now.getUTCHours() === 19 && now.getUTCMinutes() >= 10,
    run: async () => {
      const { data, error } = await (supabase as any).rpc('crm_bonus_expire');
      if (error) {
        if (error.message?.includes('does not exist')) return { skipped: 'SQL-228 not applied' };
        throw new Error(error.message);
      }
      return { result: data };
    },
  },
];

let _stopping = false;
let _tableChecked = false;
let _tableOk = false;
let _lastCleanupDay = '';

async function ensureTable(): Promise<boolean> {
  if (_tableChecked) return _tableOk;
  try {
    const { error } = await supabase.from('app_scheduled_runs').select('job').limit(1);
    _tableOk = !error || error.code !== '42P01';
    if (!_tableOk) console.log('[scheduler] app_scheduled_runs not found — scheduler disabled; SQL-221 must be applied first');
  } catch { _tableOk = false; }
  _tableChecked = true;
  return _tableOk;
}

/** Try to claim the slot. Returns true if this process should run the job. */
async function claimSlot(name: string, slot: string, source: SchedulerSource): Promise<boolean> {
  const { error } = await supabase.from('app_scheduled_runs').insert({
    job: name, slot, source,
    status: 'running', attempts: 1, started_at: new Date().toISOString(),
  });

  if (!error) return true;
  if (error.code !== '23505') {
    console.error(`[scheduler] insert error ${name}/${slot}:`, error.message);
    return false;
  }

  // Slot exists. Stale recovery: running > 15 min → reclaim.
  const staleAt = new Date(Date.now() - 15 * 60_000).toISOString();
  const { data: stale } = await supabase.from('app_scheduled_runs')
    .update({ status: 'running', started_at: new Date().toISOString(), source, error: null, result: null })
    .eq('job', name).eq('slot', slot).eq('status', 'running').lt('started_at', staleAt)
    .select('job');
  if ((stale ?? []).length > 0) return true;

  // Error retry: status=error, attempts < 3, finished > 5 min ago.
  const retryAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const { data: errRow } = await supabase.from('app_scheduled_runs')
    .select('id,attempts')
    .eq('job', name).eq('slot', slot).eq('status', 'error')
    .lt('finished_at', retryAt)
    .maybeSingle();

  if (!errRow) return false;
  const row = errRow as { id: string; attempts: number };
  if (row.attempts >= 3) return false;

  const { data: claimed } = await supabase.from('app_scheduled_runs')
    .update({ status: 'running', attempts: row.attempts + 1, started_at: new Date().toISOString(), source, error: null, result: null })
    .eq('id', row.id).eq('status', 'error') // optimistic lock
    .select('id');
  return (claimed ?? []).length > 0;
}

async function finishSlot(name: string, slot: string, ok: boolean, result: JobResult | null, errMsg: string | null): Promise<void> {
  await supabase.from('app_scheduled_runs')
    .update({ status: ok ? 'ok' : 'error', finished_at: new Date().toISOString(), result: ok ? result : null, error: ok ? null : errMsg })
    .eq('job', name).eq('slot', slot).eq('status', 'running');
}

/**
 * Run a job by name. Called from /run/* cron endpoints.
 * Falls back to direct run if app_scheduled_runs table doesn't exist.
 */
export async function runJob(
  name: string,
  source: SchedulerSource,
): Promise<{ ok: boolean; skipped?: string; result?: JobResult; error?: string }> {
  const job = JOBS.find(j => j.name === name);
  if (!job) return { ok: false, error: 'unknown job' };

  if (!(await ensureTable())) {
    // No table: run directly (old behaviour)
    try { return { ok: true, result: await job.run() }; }
    catch (e) { return { ok: false, error: String(e) }; }
  }

  const now = utc5Now();
  // Manual runs get a unique slot to avoid colliding with the scheduler's slot.
  const slot = source === 'manual' ? new Date().toISOString().slice(0, 19) : job.slot(now);

  const claimed = await claimSlot(name, slot, source);
  if (!claimed) return { ok: true, skipped: 'already done' };

  try {
    const result = await job.run();
    await finishSlot(name, slot, true, result, null);
    return { ok: true, result };
  } catch (e) {
    const errMsg = String(e);
    await finishSlot(name, slot, false, null, errMsg);
    return { ok: false, error: errMsg };
  }
}

async function tick(): Promise<void> {
  if (_stopping || isMaintenance() || isAz5Mode()) return;
  if (!(await ensureTable())) return;

  const now = utc5Now();

  for (const job of JOBS) {
    if (_stopping) break;
    if (!job.shouldRun(now)) continue;
    const slot = job.slot(now);
    const claimed = await claimSlot(job.name, slot, 'server');
    if (!claimed) continue;
    // Run async — don't block the tick.
    job.run().then(
      result => finishSlot(job.name, slot, true, result, null),
      err    => finishSlot(job.name, slot, false, null, String(err)),
    ).catch(e => console.error('[scheduler] finishSlot error:', e));
  }

  // Delete rows older than 60 days once per day.
  const today = dateSlot(now);
  if (today !== _lastCleanupDay) {
    _lastCleanupDay = today;
    const cutoff = new Date(Date.now() - 60 * 86400_000).toISOString();
    void (async () => { try { await supabase.from('app_scheduled_runs').delete().lt('started_at', cutoff); } catch {} })();
  }
}

let _started = false;
let _intervalId: ReturnType<typeof setInterval> | null = null;
let _firstTimeout: ReturnType<typeof setTimeout> | null = null;

export function startScheduler(): void {
  if (!env.RENDER || env.SCHEDULER_OFF) {
    console.log('[scheduler] disabled (RENDER not set or SCHEDULER_OFF=1)');
    return;
  }
  if (_started) return;
  _started = true;

  // First tick after 30s — catches up on anything missed while server was down.
  _firstTimeout = setTimeout(async () => {
    _firstTimeout = null;
    if (_stopping) return;
    await tick().catch(e => console.error('[scheduler] tick error:', e));
    if (!_stopping) {
      _intervalId = setInterval(() => {
        tick().catch(e => console.error('[scheduler] tick error:', e));
      }, 60_000);
    }
  }, 30_000);
}

export function stopScheduler(): void {
  _stopping = true;
  if (_firstTimeout)  { clearTimeout(_firstTimeout);   _firstTimeout  = null; }
  if (_intervalId)    { clearInterval(_intervalId);     _intervalId    = null; }
}
