import { supabase } from '../db/supabase';

export interface PlanBalance {
  sessions_total: number;
  sessions_left: number;
  sessions_used: number;
  is_unlimited: boolean;
  from_items: boolean; // true when sessions_left in crm_client_plans was null (new CRM plans)
}

/** Batch call crm_plan_balance RPC in chunks of 200. Returns map plan_id → balance. */
export async function getPlanBalances(ids: string[]): Promise<Map<string, PlanBalance>> {
  const result = new Map<string, PlanBalance>();
  if (!ids.length) return result;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await supabase.rpc('crm_plan_balance', { p_plan_ids: chunk });
    if (error) { console.error('[planBalance]', error.message); continue; }
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      result.set(String(row.plan_id), {
        sessions_total: Number(row.sessions_total ?? 0),
        sessions_left:  Number(row.sessions_left ?? 0),
        sessions_used:  Number(row.sessions_used ?? 0),
        is_unlimited:   Boolean(row.is_unlimited),
        from_items:     Boolean(row.from_items),
      });
    }
  }
  return result;
}
