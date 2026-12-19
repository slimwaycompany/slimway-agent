import { supabase } from '../db/supabase';
import { FIRST_BRANCH_ID } from './branch';

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: control_shift_schedule
const TZ_MS = 5 * 3600_000; // UTC+5

type CycleCode = '5_2' | '6_1' | '2_2' | '1_2' | '3_1';
const CYCLE_DEF: Record<CycleCode, { work: number; off: number }> = {
  '5_2': { work: 5, off: 2 },
  '6_1': { work: 6, off: 1 },
  '2_2': { work: 2, off: 2 },
  '1_2': { work: 1, off: 2 },
  '3_1': { work: 3, off: 1 },
};

function yekToday(): string {
  const d = new Date(Date.now() + TZ_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysDiff(a: string, b: string): number {
  return Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86_400_000);
}

export interface EffectiveDayResult {
  time_from: string | null;
  time_to: string | null;
  role: string | null;
  is_day_off: boolean;
  source: 'manual' | 'cycle' | 'none';
}

/** Returns what a user is scheduled to do on a given date. */
export async function effectiveDay(userId: string, date: string): Promise<EffectiveDayResult> {
  // 1. Manual override in staff_schedule_days
  const { data: manual } = await supabase
    .from('staff_schedule_days')
    .select('is_day_off,time_from,time_to,role')
    .eq('user_id', userId)
    .eq('shift_date', date)
    .maybeSingle();
  if (manual) {
    return {
      time_from: (manual.is_day_off ? null : manual.time_from) as string | null,
      time_to:   (manual.is_day_off ? null : manual.time_to)   as string | null,
      role:      (manual.role as string | null) ?? null,
      is_day_off: !!manual.is_day_off,
      source: 'manual',
    };
  }

  // 2. Active cycle rule
  const { data: rules } = await supabase
    .from('staff_work_schedules')
    .select('*')
    .eq('user_id', userId)
    .eq('mode', 'cycle')
    .or(`valid_to.is.null,valid_to.gte.${date}`)
    .lte('valid_from', date)
    .order('valid_from', { ascending: false })
    .limit(1);
  const rule = rules?.[0] as Record<string, unknown> | undefined;
  if (!rule) return { time_from: null, time_to: null, role: null, is_day_off: false, source: 'none' };

  const def = CYCLE_DEF[rule.cycle_code as CycleCode];
  if (!def) return { time_from: null, time_to: null, role: null, is_day_off: false, source: 'none' };

  const period = def.work + def.off;
  const cycleStart = String(rule.cycle_start);
  const pos = daysDiff(cycleStart, date) % period;
  const normalizedPos = pos < 0 ? pos + period : pos;
  const isWorkDay = normalizedPos < def.work;

  if (!isWorkDay) return { time_from: null, time_to: null, role: null, is_day_off: true, source: 'cycle' };
  return {
    time_from: (rule.time_from as string | null) ?? null,
    time_to:   (rule.time_to   as string | null) ?? null,
    role:      (rule.role as string | null) ?? null,
    is_day_off: false,
    source: 'cycle',
  };
}

export interface MaterializeOpts {
  userId: string;
  userName: string;    // display_name for control_shift_schedule
  fromDate: string;
  toDate: string;
  skipPast?: boolean;  // skip dates before today
}

/** Writes crm-sourced plan rows into control_shift_schedule for the date range. */
export async function materialize(opts: MaterializeOpts): Promise<{ written: number; deleted: number }> {
  const { userId, userName, fromDate, toDate, skipPast = false } = opts;
  const today = yekToday();

  let written = 0;
  let deleted = 0;

  // Collect all dates in range
  const dates: string[] = [];
  let cur = fromDate;
  while (cur <= toDate) {
    dates.push(cur);
    cur = addDays(cur, 1);
  }

  for (const date of dates) {
    if (skipPast && date < today) continue;

    const day = await effectiveDay(userId, date);

    if (day.source === 'none') continue; // no schedule rule at all

    if (day.is_day_off) {
      // Delete crm-sourced plan row if exists (don't touch is_fact rows)
      const { error } = await supabase
        .from('control_shift_schedule')
        .delete()
        .eq('branch_id', BRANCH_ID)
        .eq('shift_date', date)
        .eq('user_name', userName)
        .eq('source', 'crm')
        .eq('is_fact', false);
      if (!error) deleted++;
    } else {
      // Upsert plan row (skip if is_fact row exists)
      const { data: existing } = await supabase
        .from('control_shift_schedule')
        .select('id,is_fact')
        .eq('branch_id', BRANCH_ID)
        .eq('shift_date', date)
        .eq('user_name', userName)
        .maybeSingle();

      if (existing && existing.is_fact) continue; // never overwrite fact row

      const { error } = await supabase
        .from('control_shift_schedule')
        .upsert({
          branch_id: BRANCH_ID,
          shift_date: date,
          user_name: userName,
          user_id: userId,
          plan_start: day.time_from,
          plan_end:   day.time_to,
          role:       day.role,
          source:     'crm',
          is_fact:    false,
        }, { onConflict: 'branch_id,shift_date,user_name', ignoreDuplicates: false });
      if (!error) written++;
    }
  }

  return { written, deleted };
}

export const LATE_GRACE_MINUTES = 15;

export interface AttendanceResult {
  planStart: string | null;
  planEnd: string | null;
  planRole: string | null;
  factStart: string | null;
  factEnd: string | null;
  lateMinutes: number;
  leftEarlyMinutes: number;
  status: 'ok' | 'late' | 'absent' | 'day_off' | 'flexible' | 'no_plan';
}

/** Plan from control_shift_schedule (by user_id), fact from staff_shifts. Stored late_minutes takes priority over recomputed. */
export async function computeAttendance(opts: { userId: string; date: string }): Promise<AttendanceResult> {
  const { userId, date } = opts;
  const none: AttendanceResult = { planStart: null, planEnd: null, planRole: null, factStart: null, factEnd: null, lateMinutes: 0, leftEarlyMinutes: 0, status: 'no_plan' };

  const [userRes, planRes, shiftRes] = await Promise.all([
    supabase.from('app_users').select('flexible_schedule').eq('id', userId).maybeSingle(),
    supabase.from('control_shift_schedule')
      .select('plan_start,plan_end,role')
      .eq('branch_id', BRANCH_ID).eq('shift_date', date).eq('user_id', userId)
      .maybeSingle(),
    supabase.from('staff_shifts')
      .select('started_at,ended_at,late_minutes,left_early_minutes')
      .eq('user_id', userId).eq('shift_date', date)
      .order('started_at', { ascending: false }).limit(1).maybeSingle(),
  ]);

  if ((userRes.data as Record<string,unknown> | null)?.flexible_schedule) return { ...none, status: 'flexible' };
  if (!planRes.data) return none;

  const p = planRes.data as Record<string, unknown>;
  const planStart = p.plan_start as string | null;
  const planEnd   = p.plan_end   as string | null;
  const planRole  = p.role       as string | null;

  if (!planStart) return { ...none, planEnd, planRole, status: 'day_off' };
  if (!shiftRes.data) return { ...none, planStart, planEnd, planRole, status: 'absent' };

  const sh = shiftRes.data as Record<string, unknown>;
  const factStart = sh.started_at ? new Date(new Date(sh.started_at as string).getTime() + TZ_MS).toISOString().slice(11, 16) : null;
  const factEnd   = sh.ended_at   ? new Date(new Date(sh.ended_at   as string).getTime() + TZ_MS).toISOString().slice(11, 16) : null;

  let lateMinutes: number;
  if (sh.late_minutes !== null && sh.late_minutes !== undefined) {
    lateMinutes = Number(sh.late_minutes);
  } else {
    const planMs = new Date(`${date}T${planStart}:00+05:00`).getTime();
    const factMs = new Date(sh.started_at as string).getTime();
    lateMinutes = factMs > planMs + LATE_GRACE_MINUTES * 60_000 ? Math.round((factMs - planMs) / 60_000) : 0;
  }

  let leftEarlyMinutes: number;
  if (sh.left_early_minutes !== null && sh.left_early_minutes !== undefined) {
    leftEarlyMinutes = Number(sh.left_early_minutes);
  } else if (planEnd && sh.ended_at) {
    const planEndMs = new Date(`${date}T${planEnd}:00+05:00`).getTime();
    leftEarlyMinutes = new Date(sh.ended_at as string).getTime() < planEndMs
      ? Math.round((planEndMs - new Date(sh.ended_at as string).getTime()) / 60_000) : 0;
  } else {
    leftEarlyMinutes = 0;
  }

  return { planStart, planEnd, planRole, factStart, factEnd, lateMinutes, leftEarlyMinutes, status: lateMinutes > 0 ? 'late' : 'ok' };
}

/** Nightly: materialize 60 days forward for all active staff. */
export async function materializeAllStaff(): Promise<{ users: number; written: number; deleted: number }> {
  // Get users who have a schedule rule
  const { data: rules } = await supabase
    .from('staff_work_schedules')
    .select('user_id')
    .or('valid_to.is.null,valid_to.gte.' + yekToday());

  if (!rules?.length) return { users: 0, written: 0, deleted: 0 };

  const userIds = [...new Set(rules.map(r => String(r.user_id)))];
  const today = yekToday();
  const end = addDays(today, 59); // 60 days including today

  let totalWritten = 0, totalDeleted = 0;

  for (const userId of userIds) {
    // Resolve display_name
    const { data: u } = await supabase
      .from('app_users')
      .select('display_name')
      .eq('id', userId)
      .maybeSingle();
    if (!u?.display_name) continue;

    const r = await materialize({ userId, userName: String(u.display_name), fromDate: today, toDate: end });
    totalWritten  += r.written;
    totalDeleted  += r.deleted;
  }

  return { users: userIds.length, written: totalWritten, deleted: totalDeleted };
}
