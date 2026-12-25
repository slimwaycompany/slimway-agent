import { supabase } from '../db/supabase';

// ── Types ─────────────────────────────────────────────────────────────────────

interface BranchHour {
  branch_id: string;
  weekday: number; // 1=Mon..7=Sun
  is_open: boolean;
  open_time: string | null;  // 'HH:MM'
  close_time: string | null; // 'HH:MM'
}

interface BranchException {
  branch_id: string;
  day: string; // 'YYYY-MM-DD'
  is_open: boolean;
  note: string | null;
}

interface CashShiftRow {
  id: string;
  branch_id: string;
  shift_date: string;
  number: number;
  closing_no: number | null;
  opened_by: string | null;
  opened_at: string | null;
  status: 'open' | 'closed';
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
}

interface BpCardRow {
  id: string;
  branch_id: string;
  process: string;
  stage: string;
  card_date: string;
  has_discrepancy: boolean;
  cash_shift_id: string | null;
  author_name: string | null;
  is_deleted: boolean;
}

export interface CashNotClosedItem {
  branch_id: string;
  shift_id: string | null;
  shift_date: string;
  shift_number: number | null;
  opened_by: string | null;
  opened_at: string | null;
  overdue_minutes: number;
  kind: 'open' | 'no_shift' | 'past_day';
}

export interface ShiftNotAcceptedItem {
  branch_id: string;
  date: string;
  kind: 'today' | 'yesterday';
}

export interface CashDiffItem {
  branch_id: string;
  date: string;
  shift_id: string | null;
  closing_no: number | null;
  difference: number | null;
  closed_by: string | null;
  bp_card_id: string | null;
  bp_stage: string | null;
}

export interface BranchControlResult {
  cash_not_closed: CashNotClosedItem[];
  shift_not_accepted: ShiftNotAcceptedItem[];
  cash_diff: CashDiffItem[];
  no_schedule: string[]; // branch IDs with no schedule configured
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function p2(n: number): string { return String(n).padStart(2, '0'); }

function dateStr(d: Date): string {
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
}

// JS getUTCDay: 0=Sun..6=Sat → ISO 1=Mon..7=Sun
function isoWeekday(d: Date): number {
  const wd = d.getUTCDay();
  return wd === 0 ? 7 : wd;
}

function timeToMins(t: string | null): number | null {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

// nowMins: current time in minutes since midnight (UTC+5)
// Returns how many minutes ago the 1h grace period expired, or null if not yet
function minsOverdue(nowMins: number, closeTimeMins: number): number | null {
  // Cross-midnight: close_time < 12h means it's next-day close (e.g. 02:00 AM)
  let effectiveClose = closeTimeMins;
  if (closeTimeMins < 240) { // ≤04:00 AM → treat as next-day close
    effectiveClose = closeTimeMins + 24 * 60;
  }
  const dueAt = effectiveClose + 60; // 1h grace
  if (nowMins >= dueAt) return nowMins - dueAt;
  return null;
}

function getDayInfo(
  hours: BranchHour[],
  exceptions: BranchException[],
  branchId: string,
  day: string,
  weekday: number,
): { is_open: boolean; open_time: string | null; close_time: string | null; no_schedule: boolean } {
  const exc = exceptions.find(e => e.branch_id === branchId && e.day === day);
  const h = hours.find(h => h.branch_id === branchId && h.weekday === weekday);
  if (exc) {
    return { is_open: exc.is_open, open_time: h?.open_time ?? null, close_time: h?.close_time ?? null, no_schedule: !h };
  }
  if (!h) return { is_open: false, open_time: null, close_time: null, no_schedule: true };
  return { is_open: h.is_open, open_time: h.open_time, close_time: h.close_time, no_schedule: false };
}

// ── Main function ─────────────────────────────────────────────────────────────

// shortcut: db param for test injection; production always passes supabase
export async function getBranchControl(branchIds: string[], now: Date, db = supabase): Promise<BranchControlResult> {
  if (!branchIds.length) return { cash_not_closed: [], shift_not_accepted: [], cash_diff: [], no_schedule: [] };

  const todayStr = dateStr(now);
  const yesterdayD = new Date(now);
  yesterdayD.setUTCDate(yesterdayD.getUTCDate() - 1);
  const yesterdayStr = dateStr(yesterdayD);
  const nowMins = now.getUTCHours() * 60 + now.getUTCMinutes();

  // Date range: past 7 days for cash_diff
  const days7: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - i);
    days7.push(dateStr(d));
  }
  const minDate = days7[0];

  const [hoursRes, excRes, shiftsRes, bpRes] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db.from('crm_branch_hours').select('branch_id,weekday,is_open,open_time,close_time').in('branch_id', branchIds) as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db.from('crm_branch_hours_exceptions').select('branch_id,day,is_open,note').in('branch_id', branchIds).gte('day', minDate) as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db.from('crm_cash_shifts').select('id,branch_id,shift_date,number,closing_no,opened_by,opened_at,status,expected_cash,counted_cash,difference').in('branch_id', branchIds).gte('shift_date', minDate) as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db.from('bp_cards').select('id,branch_id,process,stage,card_date,has_discrepancy,cash_shift_id,author_name,is_deleted').in('branch_id', branchIds).gte('card_date', minDate).eq('is_deleted', false) as any,
  ]);

  const hours: BranchHour[] = hoursRes.data || [];
  const exceptions: BranchException[] = excRes.data || [];
  const shifts: CashShiftRow[] = shiftsRes.data || [];
  const bpCards: BpCardRow[] = bpRes.data || [];

  const result: BranchControlResult = { cash_not_closed: [], shift_not_accepted: [], cash_diff: [], no_schedule: [] };

  for (const bid of branchIds) {
    const todayWd = isoWeekday(now);
    const yesterdayWd = isoWeekday(yesterdayD);
    const todayInfo = getDayInfo(hours, exceptions, bid, todayStr, todayWd);
    const yesterdayInfo = getDayInfo(hours, exceptions, bid, yesterdayStr, yesterdayWd);

    if (todayInfo.no_schedule && !hours.some(h => h.branch_id === bid)) {
      result.no_schedule.push(bid);
    }

    // ── cash_not_closed ─────────────────────────────────────────────────────

    // Past open shifts (before today) → always overdue
    const pastOpenShifts = shifts.filter(s => s.branch_id === bid && s.status === 'open' && s.shift_date < todayStr);
    for (const s of pastOpenShifts) {
      result.cash_not_closed.push({
        branch_id: bid, shift_id: s.id, shift_date: s.shift_date,
        shift_number: s.number, opened_by: s.opened_by, opened_at: s.opened_at,
        overdue_minutes: nowMins + (24 * 60), kind: 'past_day',
      });
    }

    // Today's open shifts: overdue if 1h after closing
    const todayOpenShifts = shifts.filter(s => s.branch_id === bid && s.status === 'open' && s.shift_date === todayStr);
    if (todayInfo.is_open) {
      const closeM = timeToMins(todayInfo.close_time);
      const overdue = closeM !== null ? minsOverdue(nowMins, closeM) : null;
      if (overdue !== null) {
        for (const s of todayOpenShifts) {
          result.cash_not_closed.push({
            branch_id: bid, shift_id: s.id, shift_date: todayStr,
            shift_number: s.number, opened_by: s.opened_by, opened_at: s.opened_at,
            overdue_minutes: overdue, kind: 'open',
          });
        }

        // No shift today and 1h after closing
        if (!shifts.some(s => s.branch_id === bid && s.shift_date === todayStr)) {
          result.cash_not_closed.push({
            branch_id: bid, shift_id: null, shift_date: todayStr,
            shift_number: null, opened_by: null, opened_at: null,
            overdue_minutes: overdue, kind: 'no_shift',
          });
        }
      }
    }

    // Yesterday: closed branches may have unclosed shifts (cross-midnight case)
    // Already handled by pastOpenShifts above

    // ── shift_not_accepted ──────────────────────────────────────────────────

    const todayAccept = bpCards.some(c => c.branch_id === bid && c.process === 'shift_accept' && c.card_date === todayStr);
    const yesterdayAccept = bpCards.some(c => c.branch_id === bid && c.process === 'shift_accept' && c.card_date === yesterdayStr);

    if (todayInfo.is_open) {
      const openM = timeToMins(todayInfo.open_time);
      const dueAt = openM !== null ? openM + 60 : null;
      if (dueAt !== null && nowMins >= dueAt && !todayAccept) {
        result.shift_not_accepted.push({ branch_id: bid, date: todayStr, kind: 'today' });
      }
    }

    // Yesterday missing: show until end of today
    if (yesterdayInfo.is_open && !yesterdayAccept) {
      result.shift_not_accepted.push({ branch_id: bid, date: yesterdayStr, kind: 'yesterday' });
    }

    // ── cash_diff ───────────────────────────────────────────────────────────

    const seen = new Set<string>(); // shift IDs already added

    // Closed shifts with difference!=0 where no z_report card for that shift
    const closedShifts = shifts.filter(s => s.branch_id === bid && s.status === 'closed' && s.difference !== 0 && s.difference !== null);
    for (const s of closedShifts) {
      const hasZReport = bpCards.some(c => c.branch_id === bid && c.process === 'z_report' && c.cash_shift_id === s.id && c.stage === 'success');
      if (!hasZReport) {
        seen.add(s.id);
        const reviewCard = bpCards.find(c => c.branch_id === bid && c.process === 'z_report' && c.cash_shift_id === s.id);
        result.cash_diff.push({
          branch_id: bid, date: s.shift_date, shift_id: s.id,
          closing_no: s.closing_no, difference: s.difference,
          closed_by: null, // closed_by not in schema
          bp_card_id: reviewCard?.id ?? null, bp_stage: reviewCard?.stage ?? null,
        });
      }
    }

    // BP cards (z_report or shift_accept) with has_discrepancy=true, not success
    for (const c of bpCards.filter(c => c.branch_id === bid && (c.process === 'z_report' || c.process === 'shift_accept') && c.has_discrepancy && c.stage !== 'success')) {
      const shift = c.cash_shift_id ? shifts.find(s => s.id === c.cash_shift_id) : null;
      if (shift && seen.has(shift.id)) continue; // already added from shift
      const key = c.cash_shift_id ?? `card:${c.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.cash_diff.push({
        branch_id: bid, date: c.card_date, shift_id: c.cash_shift_id ?? null,
        closing_no: shift?.closing_no ?? null, difference: shift?.difference ?? null,
        closed_by: null, bp_card_id: c.id, bp_stage: c.stage,
      });
    }
  }

  return result;
}
