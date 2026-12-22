import { supabase } from '../db/supabase';

export interface MainPlanResult {
  client_id: string;
  old_main: string | null;
  new_main: string | null;
  changed: boolean;
  paused: string[];
  unpaused: string[];
}

async function planNameMap(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { data } = await supabase.from('crm_client_plans')
    .select('id,name,crm_plans!plan_id(name)').in('id', ids);
  const m = new Map<string, string>();
  for (const p of (data || []) as Record<string, unknown>[]) {
    const n = (p.name as string) || ((p.crm_plans as Record<string, unknown>)?.name as string) || String(p.id).slice(-6);
    m.set(p.id as string, n);
  }
  return m;
}

async function handleResult(result: MainPlanResult, by: string): Promise<void> {
  if (!result?.changed && !result?.paused?.length && !result?.unpaused?.length) return;
  for (const id of result.paused ?? []) {
    await supabase.from('crm_audit_log').insert({ entity_type: 'client_plan', entity_id: id, action: 'paused_by_main', actor: by, details: {} }).then(() => {}, () => {});
  }
  for (const id of result.unpaused ?? []) {
    await supabase.from('crm_audit_log').insert({ entity_type: 'client_plan', entity_id: id, action: 'unpaused_by_main', actor: by, details: {} }).then(() => {}, () => {});
  }
  if (result.changed) {
    const action = result.new_main ? `main_plan:${result.new_main}` : 'main_plan:clear';
    await supabase.from('crm_audit_log').insert({ entity_type: 'crm_client', entity_id: result.client_id, action, actor: by, details: {} }).then(() => {}, () => {});
  }
  const allIds = [...new Set([result.new_main, ...(result.paused ?? []), ...(result.unpaused ?? [])].filter(Boolean) as string[])];
  const names = await planNameMap(allIds);
  const parts: string[] = [];
  if (result.new_main) parts.push(`Основной: «${names.get(result.new_main) ?? '?'}»`);
  if (result.paused?.length) parts.push(`На паузе: ${result.paused.map(id => `«${names.get(id) ?? '?'}»`).join(', ')}`);
  if (result.unpaused?.length) parts.push(`Возобновлены: ${result.unpaused.map(id => `«${names.get(id) ?? '?'}»`).join(', ')}`);
  if (parts.length) {
    await supabase.from('crm_client_comments').insert({ client_id: result.client_id, kind: 'system', text: parts.join('. '), author: by || 'system' }).then(() => {}, () => {});
  }
}

export async function setMainPlan(clientId: string, planId: string | null, by: string): Promise<MainPlanResult> {
  const { data, error } = await supabase.rpc('crm_client_set_main_plan', { p_client_id: clientId, p_plan_id: planId });
  if (error) throw error;
  const result = (Array.isArray(data) ? data[0] : data) as MainPlanResult;
  await handleResult(result, by);
  return result;
}

export async function refreshMainPlan(clientId: string, by: string): Promise<MainPlanResult | null> {
  const { data, error } = await supabase.rpc('crm_client_refresh_main_plan', { p_client_id: clientId });
  if (error) { console.warn('[mainPlan] refresh error:', error.message); return null; }
  if (!data) return null;
  const result = (Array.isArray(data) ? data[0] : data) as MainPlanResult;
  if (!result) return null;
  await handleResult(result, by);
  return result;
}

export async function refreshAllMainPlans(): Promise<number> {
  const { data, error } = await supabase.rpc('crm_main_plans_refresh_all');
  if (error) { console.warn('[mainPlan] refreshAll error:', error.message); return 0; }
  return (Array.isArray(data) ? data : []).length;
}
