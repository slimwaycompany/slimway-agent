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
