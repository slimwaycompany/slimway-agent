import { supabase } from '../db/supabase';

export interface StudioTodayResult {
  sales_total?: number;
  sales_count?: number;
  refunds_total?: number;
  has_refunds?: boolean;
  sales_plan?: number | null;
  attended?: number;
  attended_total?: number;
  trials?: number;
  trials_total?: number;
}

interface Full {
  sales_total: number;
  sales_count: number;
  refunds_total: number;
  sales_plan: number | null;
  attended: number;
  attended_total: number;
  trials: number;
  trials_total: number;
}

const _cache = new Map<string, { ts: number; data: Full }>();

export async function studioToday(
  branchId: string,
  date: string,
  perms: { canSales: boolean; canSchedule: boolean },
): Promise<StudioTodayResult> {
  const key = `${branchId}:${date}`;
  const hit = _cache.get(key);
  if (hit && Date.now() - hit.ts < 30_000) return _filter(hit.data, perms);

  const dayStart = new Date(`${date}T00:00:00+05:00`).toISOString();
  const dayEnd   = new Date(`${date}T23:59:59+05:00`).toISOString();

  const [salesR, refundsR, dayPlanR, bookingsR] = await Promise.allSettled([
    supabase.from('crm_sales').select('total')
      .eq('branch_id', branchId).in('status', ['completed', 'refunded', 'partially_refunded'])
      .gte('paid_at', dayStart).lte('paid_at', dayEnd),

    supabase.from('crm_refunds').select('amount')
      .eq('branch_id', branchId)
      .gte('created_at', dayStart).lte('created_at', dayEnd),

    supabase.from('metrics_day_input').select('sales_plan')
      .eq('branch_id', branchId).eq('day', date).maybeSingle(),

    supabase.from('crm_bookings').select('group_id,status,kind')
      .eq('branch_id', branchId)
      .gte('starts_at', dayStart).lte('starts_at', dayEnd)
      .not('status', 'in', '(cancelled,late_cancel)'),
  ]);

  const salesRows = salesR.status === 'fulfilled' ? (salesR.value.data ?? []) as Array<{total: unknown}> : [];
  const sales_total = salesRows.reduce((s, r) => s + (Number(r.total) || 0), 0);
  const sales_count = salesRows.length;

  const refundRows = refundsR.status === 'fulfilled' ? (refundsR.value.data ?? []) as Array<{amount: unknown}> : [];
  const refunds_total = refundRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  // Plan: day plan first, then month plan / working days
  let sales_plan: number | null = null;
  if (dayPlanR.status === 'fulfilled' && (dayPlanR.value.data as Record<string,unknown> | null)?.sales_plan != null) {
    sales_plan = Number((dayPlanR.value.data as Record<string,unknown>).sales_plan);
  } else {
    const month = date.slice(0, 7) + '-01';
    const { data: mp } = await supabase.from('metrics_month_plan')
      .select('sales_plan').eq('branch_id', branchId).eq('month', month).maybeSingle();
    if ((mp as Record<string,unknown> | null)?.sales_plan != null) {
      const monthEnd = new Date(new Date(month + 'T00:00:00Z').getFullYear(),
        new Date(month + 'T00:00:00Z').getMonth() + 1, 0).toISOString().slice(0, 10);
      const { data: days } = await supabase.from('metrics_day_input')
        .select('is_day_off').eq('branch_id', branchId).gte('day', month).lte('day', monthEnd);
      const working = ((days ?? []) as Array<{is_day_off: boolean}>).filter(d => !d.is_day_off).length;
      if (working > 0) sales_plan = Math.round(Number((mp as Record<string,unknown>).sales_plan) / working);
    }
  }

  // Bookings: count groups
  const bRows = bookingsR.status === 'fulfilled' ? (bookingsR.value.data ?? []) as Array<{group_id: string; status: string; kind: string}> : [];
  const groups = new Map<string, { statuses: Set<string>; kinds: Set<string> }>();
  for (const b of bRows) {
    const gid = b.group_id || b.group_id; // group_id is always set per schema
    if (!groups.has(gid)) groups.set(gid, { statuses: new Set(), kinds: new Set() });
    groups.get(gid)!.statuses.add(b.status);
    groups.get(gid)!.kinds.add(b.kind);
  }
  let attended = 0, attended_total = groups.size, trials = 0, trials_total = 0;
  for (const [, g] of groups) {
    if (g.statuses.has('attended')) attended++;
    if (g.kinds.has('free')) {
      trials_total++;
      if (g.statuses.has('attended')) trials++;
    }
  }

  const data: Full = { sales_total, sales_count, refunds_total, sales_plan, attended, attended_total, trials, trials_total };
  _cache.set(key, { ts: Date.now(), data });
  return _filter(data, perms);
}

function _filter(d: Full, perms: { canSales: boolean; canSchedule: boolean }): StudioTodayResult {
  const r: StudioTodayResult = {};
  if (perms.canSales) {
    r.sales_total = d.sales_total;
    r.sales_count = d.sales_count;
    r.sales_plan  = d.sales_plan;
    if (d.refunds_total > 0) { r.refunds_total = d.refunds_total; r.has_refunds = true; }
  }
  if (perms.canSchedule) {
    r.attended       = d.attended;
    r.attended_total = d.attended_total;
    r.trials         = d.trials;
    r.trials_total   = d.trials_total;
  }
  return r;
}
