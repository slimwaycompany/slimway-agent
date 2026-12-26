import { supabase } from '../db/supabase';
import { runAutomation } from './automation/engine';
import { emitLive } from './liveBus';
import { refreshMainPlan } from './mainPlan';
import { FIRST_BRANCH_ID } from './branch';
import { refreshLabelCacheForClient } from './clientAutoLabels';

type Row = Record<string, unknown>;

function todayUtc5() {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}
function addDays(d: string, n: number) {
  const dt = new Date(d); dt.setUTCDate(dt.getUTCDate() + n); return dt.toISOString().slice(0, 10);
}
function formatDate(iso: string) {
  return iso.slice(8, 10) + '.' + iso.slice(5, 7);
}
function parseRpcError(msg: string): string {
  if (msg.includes('ALREADY_FROZEN')) {
    const m = msg.match(/ALREADY_FROZEN:(\S+)/);
    return `Клиент уже заморожен до ${m ? formatDate(m[1]) : ''}`.trimEnd();
  }
  if (msg.includes('NO_PLANS_TO_FREEZE')) return 'Нет действующих абонементов';
  if (msg.includes('NOT_FROZEN')) return 'Клиент не заморожен';
  if (msg.includes('BAD_DAYS')) return 'От 1 до 365 дней';
  return msg;
}

async function getOrCreateFreezeTag(branchId: string): Promise<string | null> {
  const { data } = await supabase.from('crm_client_tags')
    .select('id').eq('branch_id', branchId).ilike('name', '%заморо%')
    .eq('is_active', true).eq('is_archived', false).limit(1).maybeSingle();
  if (data) return String((data as Row).id);
  const { data: created } = await supabase.from('crm_client_tags')
    .insert({ branch_id: branchId, name: 'Заморожен', emoji: '❄️', is_active: true, sort: 999, card_style: 'none' })
    .select('id').single();
  return created ? String((created as Row).id) : null;
}

async function applyFreezeEffects(clientId: string, branchId: string, reason: string, by: string, fzStageId?: string) {
  await supabase.from('crm_client_comments').insert({ client_id: clientId, kind: 'freeze', text: reason || 'Заморозка', author: by });
  const tagId = await getOrCreateFreezeTag(branchId);
  if (tagId) await supabase.from('crm_client_tag_links').upsert({ client_id: clientId, tag_id: tagId }, { onConflict: 'client_id,tag_id' });
  if (fzStageId) {
    const { data: stage } = await supabase.from('crm_funnel_stages').select('id,funnel_id').eq('id', fzStageId).single();
    if (stage) {
      const { data: lead } = await supabase.from('crm_leads')
        .select('id,funnel_id,stage_id').eq('client_id', clientId).eq('is_archived', false)
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
      if (lead) {
        await supabase.from('crm_leads').update({
          funnel_id: (stage as Row).funnel_id, stage_id: fzStageId,
          frozen_prev_funnel_id: (lead as Row).funnel_id, frozen_prev_stage_id: (lead as Row).stage_id,
        }).eq('id', (lead as Row).id);
      } else {
        const { data: cl } = await supabase.from('crm_clients').select('manager_user_id').eq('id', clientId).single();
        await supabase.from('crm_leads').insert({ branch_id: branchId, client_id: clientId, funnel_id: (stage as Row).funnel_id, stage_id: fzStageId, manager_user_id: (cl as Row)?.manager_user_id ?? null });
      }
    }
  }
  runAutomation({ clientIds: [clientId] }).catch(console.error);
  refreshMainPlan(clientId, by).catch(() => {});
  refreshLabelCacheForClient(clientId, branchId).catch(() => {});
  emitLive({ topic: 'clients', id: clientId });
  emitLive({ topic: 'schedule' });
  emitLive({ topic: 'funnel' });
}

async function applyUnfreezeEffects(clientId: string, branchId: string, reason: string, by: string) {
  await supabase.from('crm_client_comments').insert({ client_id: clientId, kind: 'unfreeze', text: reason || 'Разморозка', author: by });
  const { data: fzTag } = await supabase.from('crm_client_tags')
    .select('id').eq('branch_id', branchId).ilike('name', '%заморо%').eq('is_active', true).eq('is_archived', false).limit(1).maybeSingle();
  if (fzTag) await supabase.from('crm_client_tag_links').delete().eq('client_id', clientId).eq('tag_id', (fzTag as Row).id);
  const { data: frozenLead } = await supabase.from('crm_leads')
    .select('id,funnel_id,stage_id,frozen_prev_funnel_id,frozen_prev_stage_id')
    .eq('client_id', clientId).eq('is_archived', false).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  const fl = frozenLead as Row | null;
  if (fl?.frozen_prev_stage_id) {
    await supabase.from('crm_leads').update({ funnel_id: fl.frozen_prev_funnel_id, stage_id: fl.frozen_prev_stage_id, frozen_prev_funnel_id: null, frozen_prev_stage_id: null }).eq('id', fl.id);
  } else if (fl?.frozen_prev_funnel_id) {
    const { data: firstStage } = await supabase.from('crm_funnel_stages').select('id').eq('funnel_id', fl.frozen_prev_funnel_id as string).order('sort', { ascending: true }).limit(1).maybeSingle();
    await supabase.from('crm_leads').update({ funnel_id: fl.frozen_prev_funnel_id, stage_id: (firstStage as Row | null)?.id ?? null, frozen_prev_funnel_id: null, frozen_prev_stage_id: null }).eq('id', fl.id);
  }
  runAutomation({ clientIds: [clientId] }).catch(console.error);
  refreshMainPlan(clientId, by).catch(() => {});
  refreshLabelCacheForClient(clientId, branchId).catch(() => {});
  emitLive({ topic: 'clients', id: clientId });
  emitLive({ topic: 'schedule' });
  emitLive({ topic: 'funnel' });
}

export interface FreezeOpts {
  days: number;
  from?: string;
  reason: string;
  by: string;
  bpCardId?: string | null;
}
export interface FreezeResult {
  freeze_until: string;
  stageWarning?: string;
}

export async function freezeClient(clientId: string, branchId: string, opts: FreezeOpts): Promise<FreezeResult> {
  if (!opts.days || opts.days < 1 || opts.days > 365) throw new Error('От 1 до 365 дней');
  const from = opts.from ?? todayUtc5();
  const { error } = await supabase.rpc('crm_client_freeze', {
    p_client_id: clientId, p_days: opts.days, p_from: from,
    p_reason: opts.reason, p_by: opts.by, p_bp_card_id: opts.bpCardId ?? null,
  });
  if (error) throw new Error(parseRpcError(error.message));

  const freeze_until = addDays(from, opts.days);

  const { data: fzSetting } = await supabase.from('crm_settings')
    .select('value').eq('branch_id', branchId).eq('key', 'freeze.stage_id').maybeSingle();
  const fzStageId = (fzSetting as Row | null)?.value as string | undefined;
  const stageWarning = fzStageId ? undefined : 'Этап для замороженных не выбран, карточка не перенесена';

  await applyFreezeEffects(clientId, branchId, opts.reason, opts.by, fzStageId);
  supabase.from('crm_audit_log').insert({ entity_type: 'client', entity_id: clientId, action: `freeze:${opts.days}d`, actor: opts.by });

  return { freeze_until, stageWarning };
}

export async function unfreezeClient(clientId: string, branchId: string, opts: { reason: string; by: string }): Promise<void> {
  const { error } = await supabase.rpc('crm_client_unfreeze', { p_client_id: clientId, p_by: opts.by });
  if (error) throw new Error(parseRpcError(error.message));
  await applyUnfreezeEffects(clientId, branchId, opts.reason, opts.by);
  supabase.from('crm_audit_log').insert({ entity_type: 'client', entity_id: clientId, action: 'unfreeze', actor: opts.by });
}

/** Process planned→active and expired freezes. Call hourly and in daily lifecycle. */
export async function runFreezeTick(): Promise<{ started: number; finished: number }> {
  const { data, error } = await supabase.rpc('crm_freezes_tick');
  if (error) { console.error('[freeze_tick]', error.message); return { started: 0, finished: 0 }; }
  const result = (data ?? {}) as { started?: Row[]; finished?: Row[]; failed?: Row[] };
  for (const item of result.started ?? []) {
    const cId = String(item.client_id);
    const bId = String(item.branch_id ?? FIRST_BRANCH_ID);
    try {
      const { data: fzSetting } = await supabase.from('crm_settings').select('value').eq('branch_id', bId).eq('key', 'freeze.stage_id').maybeSingle();
      await applyFreezeEffects(cId, bId, 'Плановая заморозка', 'system', (fzSetting as Row | null)?.value as string | undefined);
    } catch (e) { console.error('[freeze_tick started]', cId, e); }
  }
  for (const item of result.finished ?? []) {
    const cId = String(item.client_id);
    const bId = String(item.branch_id ?? FIRST_BRANCH_ID);
    try {
      await applyUnfreezeEffects(cId, bId, 'Автоматическая разморозка', 'system');
    } catch (e) { console.error('[freeze_tick finished]', cId, e); }
  }
  for (const item of result.failed ?? []) console.error('[freeze_tick] failed:', item);
  return { started: (result.started ?? []).length, finished: (result.finished ?? []).length };
}
