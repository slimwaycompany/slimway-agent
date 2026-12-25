import { supabase } from '../db/supabase';

export function todayUtc5(): string {
  const d = new Date(Date.now() + 5 * 3600_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface ShiftRow {
  id: string; number: number; opened_by: string; opened_at: string;
  shift_date: string; branch_id: string; status: string;
}

export async function getOpenShift(branchId: string): Promise<ShiftRow | null> {
  const { data } = await supabase.from('crm_cash_shifts')
    .select('id,number,opened_by,opened_at,shift_date,branch_id,status')
    .eq('branch_id', branchId).eq('status', 'open').maybeSingle();
  return data as ShiftRow | null;
}

export class ShiftError extends Error {
  readonly status = 409;
  readonly body: Record<string, unknown>;
  constructor(code: string, message: string, shift?: ShiftRow) {
    super(message);
    this.name = 'ShiftError';
    this.body = {
      code, error: message,
      ...(shift ? { shift: { id: shift.id, number: shift.number, opened_by: shift.opened_by, opened_at: shift.opened_at, shift_date: shift.shift_date } } : {}),
    };
  }
}

/** Core validation — pure, no DB. Exported for tests. */
export function validateShift(shift: ShiftRow | null, branchId: string, today: string): ShiftRow {
  if (!shift || shift.status !== 'open') {
    throw new ShiftError('NO_SHIFT', 'Нет открытой смены');
  }
  if (shift.branch_id !== branchId) {
    throw new ShiftError('SHIFT_OTHER_BRANCH', 'Смена открыта в другом филиале', shift);
  }
  if (shift.shift_date !== today) {
    const parts = shift.shift_date.split('-');
    const dateStr = parts.length === 3 ? `${parts[2]}.${parts[1]}` : shift.shift_date;
    throw new ShiftError('SHIFT_PAST_DAY', `Не закрыта смена № ${shift.number} от ${dateStr}. Закройте её и откройте новую`, shift);
  }
  return shift;
}

/** Validates that the shift is open, belongs to branchId, and is for today (UTC+5).
 *  Throws ShiftError with code NO_SHIFT | SHIFT_PAST_DAY | SHIFT_OTHER_BRANCH.
 *  If shiftId is null, finds the open shift for the branch. */
export async function assertShiftForMoney(shiftId: string | null, branchId: string): Promise<ShiftRow> {
  let shift: ShiftRow | null = null;
  if (shiftId) {
    const { data } = await supabase.from('crm_cash_shifts')
      .select('id,number,opened_by,opened_at,shift_date,branch_id,status')
      .eq('id', shiftId).maybeSingle();
    shift = data as ShiftRow | null;
  } else {
    shift = await getOpenShift(branchId);
  }
  return validateShift(shift, branchId, todayUtc5());
}
