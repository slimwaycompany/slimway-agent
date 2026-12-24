import { supabase } from '../../db/supabase';
import {
  evalCondition, loadAutomationSettings, loadClientData, loadLeadTasks,
  type ClientDataBundle, type AutomationSettingsData, type LeadTaskRow,
} from './conditions';
import { emitLive } from '../liveBus';
import { runLeadRules } from '../leadRules';
import { createCard } from '../tasks';
import { FIRST_BRANCH_ID } from '../branch';

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: automation not yet multi-branch
const LOG_DAYS   = 30;

const ABONEMENT_TYPES = new Set(['has_active_plan','plan_days_left_lte','plan_sessions_left_lte','plan_ended_days']);

function inBatches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// fetchAll: paginate a Supabase query that may return more than 1000 rows.
// Pass a fully-built query (without .range); fetchAll adds .order('id') as tiebreaker
// and pages through until the response is shorter than 1000.
async function fetchAll<T>(
  q: { range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }> },
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await q.range(from, from + 999);
    if (error) { console.error('[crm-automation] fetchAll:', error.message); throw new Error(error.message); }
    if (!data?.length) break;
    all.push(...data);
    if (data.length < 1000) break;
    from += 1000;
  }
  return all;
}

export interface RunAutomationOpts {
  ruleId?: string;
  clientIds?: string[];
  dry?: boolean; // skip all DB writes (preview mode)
}

export interface RunAutomationResult {
  stats: Record<string, { matched: number; moved: number; created: number; skipped: number }>;
  previewLeads?: { lead_id: string; title: string | null; from: string; to: string }[];
}

interface AutoRule {
  id: string; name: string;
  target_funnel_id: string; target_stage_id: string;
  source_scope: { funnel_ids?: string[]; stage_ids?: string[] };
  match: 'all' | 'any';
  conditions: { type: string; params: Record<string, unknown> }[];
  actions: {
    create_lead_if_missing?: boolean;
    task?: { type_id: string | null; text: string; due_in_hours: number; responsible: string } | null;
  };
  mode: 'test' | 'live';
  priority: number;
}

interface LeadRow {
  id: string; client_id: string | null; funnel_id: string; stage_id: string;
  stage_changed_at: string | null; created_at: string; fb_created_at: string | null;
  title: string | null; name: string | null; phone: string | null;
  manager_user_id: string | null;
}

interface AnyLeadRow {
  id: string; client_id: string | null; funnel_id: string; stage_id: string;
  stage_changed_at: string | null; created_at: string;
  title: string | null; name: string | null; phone: string | null;
  is_archived: boolean; fitbase_client_id: number | null;
}

interface ClientInfo {
  full_name: string | null;
  phone: string | null;
  fitbase_client_id: number | null;
  manager_user_id: string | null;
  ad_source_id: string | null;
}

function evalSet(
  rule: AutoRule, lead: { stage_changed_at: string | null; created_at: string; fb_created_at?: string | null; client_id: string | null },
  clientId: string | null, bundle: ClientDataBundle, settings: AutomationSettingsData, tasks: LeadTaskRow[],
): boolean {
  const fn = (c: { type: string; params: Record<string, unknown> }) =>
    evalCondition(c, lead, clientId, bundle, settings, tasks);
  return rule.match === 'any' ? rule.conditions.some(fn) : rule.conditions.every(fn);
}

export async function runAutomation(opts: RunAutomationOpts = {}): Promise<RunAutomationResult> {
  const startMs = Date.now();
  const { ruleId, clientIds, dry = false } = opts;

  // Load enabled rules
  let rulesQ = supabase.from('crm_automation_rules')
    .select('id,name,target_funnel_id,target_stage_id,source_scope,match,conditions,actions,mode,priority')
    .eq('branch_id', BRANCH_ID).neq('mode', 'off').order('priority');
  if (ruleId) rulesQ = rulesQ.eq('id', ruleId);
  const { data: rawRules, error: rulesErr } = await rulesQ;
  if (rulesErr) { console.error('[crm-automation] rules:', rulesErr.message); throw rulesErr; }
  if (!rawRules?.length) return { stats: {} };
  const rules = rawRules as unknown as AutoRule[];

  const settings = await loadAutomationSettings(BRANCH_ID);
  const holdMs   = settings.manual_hold_hours * 3600_000;

  const needCreate = rules.some(r => r.actions?.create_lead_if_missing && r.conditions.some(c => ABONEMENT_TYPES.has(c.type)));

  // ── 1.3 Back-fill client_id from fitbase_client_id ─────────────────────────
  if (!dry && !clientIds?.length) {
    const { data: orphaned } = await supabase.from('crm_leads')
      .select('id,fitbase_client_id').eq('branch_id', BRANCH_ID)
      .eq('is_archived', false).is('client_id', null).not('fitbase_client_id', 'is', null);
    if (orphaned?.length) {
      const fbIds = [...new Set((orphaned as { fitbase_client_id: number }[]).map(l => l.fitbase_client_id))];
      for (const batch of inBatches(fbIds, 150)) {
        const { data: cRows } = await supabase.from('crm_clients')
          .select('id,fitbase_client_id').in('fitbase_client_id', batch).eq('branch_id', BRANCH_ID);
        if (!cRows?.length) continue;
        const fbToClient = new Map<number, string>();
        for (const c of cRows as { id: string; fitbase_client_id: number }[]) fbToClient.set(c.fitbase_client_id, c.id);
        for (const lead of orphaned as { id: string; fitbase_client_id: number }[]) {
          const cid = fbToClient.get(lead.fitbase_client_id);
          if (cid) await supabase.from('crm_leads').update({ client_id: cid }).eq('id', lead.id);
        }
      }
    }
  }

  // ── Load non-archived leads (paginated) ────────────────────────────────────
  let leadsBaseQ = supabase.from('crm_leads')
    .select('id,client_id,funnel_id,stage_id,stage_changed_at,created_at,fb_created_at,title,name,phone,manager_user_id')
    .eq('branch_id', BRANCH_ID).eq('is_archived', false).order('id');
  if (clientIds?.length) leadsBaseQ = leadsBaseQ.in('client_id', clientIds);
  const allLeads = await fetchAll<LeadRow>(leadsBaseQ);

  // Collect all client IDs from loaded leads
  const clientIdSet = new Set<string>();
  for (const l of allLeads) if (l.client_id) clientIdSet.add(l.client_id);
  if (clientIds?.length) for (const c of clientIds) clientIdSet.add(c);

  // If create_lead_if_missing is needed and not in targeted mode, load extra clients from plans
  if (needCreate && !clientIds?.length) {
    const cutoff400 = new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10);
    const activeRows = await fetchAll<{ client_id: string }>(
      supabase.from('crm_client_plans').select('client_id').in('status', ['active', 'not_activated', 'frozen']).order('id'),
    );
    for (const r of activeRows) clientIdSet.add(r.client_id);

    const expRows = await fetchAll<{ client_id: string }>(
      supabase.from('crm_client_plans').select('client_id').eq('status', 'expired')
        .or(`valid_until.gte.${cutoff400},extra_until.gte.${cutoff400}`).order('id'),
    );
    for (const r of expRows) clientIdSet.add(r.client_id);
  }

  const allClientIds = [...clientIdSet];

  // Batch load
  const bundle   = await loadClientData(allClientIds, BRANCH_ID);
  const leadIds  = allLeads.map(l => l.id);
  const tasksMap = await loadLeadTasks(leadIds, BRANCH_ID);

  // Leads manually moved in last N hours → hold (batched)
  const holdSince = new Date(Date.now() - holdMs).toISOString();
  const actRows: { lead_id: string; author: string }[] = [];
  for (const batch of inBatches(leadIds, 150)) {
    const { data, error } = await supabase.from('crm_lead_activity')
      .select('lead_id,author')
      .eq('branch_id', BRANCH_ID).eq('kind', 'stage_change')
      .gte('created_at', holdSince).in('lead_id', batch);
    if (error) { console.error('[crm-automation] activity:', error.message); throw error; }
    actRows.push(...(data as { lead_id: string; author: string }[]));
  }
  const manualHeld = new Set<string>();
  for (const a of actRows) {
    if (a.author !== 'Автоматизация' && a.author !== 'система') manualHeld.add(a.lead_id);
  }

  // Latest open lead per client (by stage_changed_at desc, then created_at)
  const latestByClient = new Map<string, string>(); // client_id → lead_id
  for (const l of allLeads) {
    if (!l.client_id) continue;
    const cur = latestByClient.get(l.client_id);
    if (!cur) { latestByClient.set(l.client_id, l.id); continue; }
    const existing = allLeads.find(x => x.id === cur)!;
    const a = l.stage_changed_at ?? l.created_at;
    const b = existing.stage_changed_at ?? existing.created_at;
    if (a > b) latestByClient.set(l.client_id, l.id);
  }

  // Load funnel/stage names for log entries
  const stageIds  = new Set<string>(allLeads.map(l => l.stage_id));
  const funnelIds = new Set<string>(allLeads.map(l => l.funnel_id));
  for (const r of rules) { stageIds.add(r.target_stage_id); funnelIds.add(r.target_funnel_id); }
  const [stagesRes, funnelsRes] = await Promise.all([
    stageIds.size  ? supabase.from('crm_funnel_stages').select('id,name').in('id', [...stageIds])  : Promise.resolve({ data: [] }),
    funnelIds.size ? supabase.from('crm_funnels').select('id,name').in('id', [...funnelIds]) : Promise.resolve({ data: [] }),
  ]);
  const stageNames  = new Map((stagesRes.data ?? []).map((s: Record<string,unknown>) => [s.id as string, s.name as string]));
  const funnelNames = new Map((funnelsRes.data ?? []).map((f: Record<string,unknown>) => [f.id as string, f.name as string]));

  // Load crm_clients for create_lead_if_missing (extended fields)
  const clientsMap = new Map<string, ClientInfo>();
  if (needCreate && allClientIds.length) {
    for (const batch of inBatches(allClientIds, 150)) {
      const { data: cRows, error: cErr } = await supabase.from('crm_clients')
        .select('id,full_name,phone,fitbase_client_id,manager_user_id,ad_source_id').in('id', batch);
      if (cErr) { console.error('[crm-automation] clients:', cErr.message); throw cErr; }
      for (const c of (cRows ?? []) as { id: string; full_name: string | null; phone: string | null; fitbase_client_id: number | null; manager_user_id: string | null; ad_source_id: string | null }[])
        clientsMap.set(c.id, { full_name: c.full_name, phone: c.phone, fitbase_client_id: c.fitbase_client_id ?? null, manager_user_id: c.manager_user_id ?? null, ad_source_id: c.ad_source_id ?? null });
    }
  }

  const clientsWithLead = new Set(allLeads.map(l => l.client_id).filter(Boolean) as string[]);
  const phonesWithActiveLead = new Set(allLeads.map(l => l.phone).filter(Boolean) as string[]);

  // ── 1.2 Pre-load any existing leads for no-lead candidates (incl. archived) ──
  const noLeadCandidates = needCreate ? allClientIds.filter(cid => !clientsWithLead.has(cid)) : [];
  const anyLeadByClient = new Map<string, AnyLeadRow[]>();

  if (noLeadCandidates.length) {
    // By client_id
    for (const batch of inBatches(noLeadCandidates, 150)) {
      const { data, error } = await supabase.from('crm_leads')
        .select('id,client_id,funnel_id,stage_id,stage_changed_at,created_at,title,name,phone,is_archived,fitbase_client_id')
        .eq('branch_id', BRANCH_ID).in('client_id', batch);
      if (error) { console.error('[crm-automation] any-leads:', error.message); throw error; }
      for (const l of (data ?? []) as AnyLeadRow[]) {
        const cid = l.client_id as string;
        if (!anyLeadByClient.has(cid)) anyLeadByClient.set(cid, []);
        anyLeadByClient.get(cid)!.push(l);
      }
    }

    // By fitbase_client_id (for leads without client_id)
    const fbMap = new Map<number, string>(); // fb_id → crm_client_id
    for (const cid of noLeadCandidates) {
      const fb = clientsMap.get(cid)?.fitbase_client_id;
      if (fb) fbMap.set(fb, cid);
    }
    if (fbMap.size) {
      for (const batch of inBatches([...fbMap.keys()], 150)) {
        const { data } = await supabase.from('crm_leads')
          .select('id,client_id,funnel_id,stage_id,stage_changed_at,created_at,title,name,phone,is_archived,fitbase_client_id')
          .eq('branch_id', BRANCH_ID).in('fitbase_client_id', batch);
        for (const l of (data ?? []) as AnyLeadRow[]) {
          const cid = fbMap.get(l.fitbase_client_id ?? 0);
          if (!cid) continue;
          if (!anyLeadByClient.has(cid)) anyLeadByClient.set(cid, []);
          // Avoid duplicates
          if (!anyLeadByClient.get(cid)!.some(x => x.id === l.id)) anyLeadByClient.get(cid)!.push(l);
        }
      }
    }

    // By phone
    const phoneMap = new Map<string, string>(); // phone_digits → crm_client_id
    for (const cid of noLeadCandidates) {
      const ph = clientsMap.get(cid)?.phone;
      if (ph) phoneMap.set(ph, cid);
    }
    if (phoneMap.size) {
      for (const batch of inBatches([...phoneMap.keys()], 150)) {
        const { data } = await supabase.from('crm_leads')
          .select('id,client_id,funnel_id,stage_id,stage_changed_at,created_at,title,name,phone,is_archived,fitbase_client_id')
          .eq('branch_id', BRANCH_ID).in('phone', batch);
        for (const l of (data ?? []) as AnyLeadRow[]) {
          const cid = phoneMap.get(l.phone ?? '');
          if (!cid) continue;
          if (!anyLeadByClient.has(cid)) anyLeadByClient.set(cid, []);
          if (!anyLeadByClient.get(cid)!.some(x => x.id === l.id)) anyLeadByClient.get(cid)!.push(l);
        }
      }
    }
  }

  const result: RunAutomationResult = { stats: {} };
  if (dry) result.previewLeads = [];
  const logRows: Record<string, unknown>[] = [];
  const movedLeads   = new Set<string>();
  const createdInRun = new Set<string>(); // prevent creating >1 lead per client per run

  for (const rule of rules) {
    const rStats = { matched: 0, moved: 0, created: 0, skipped: 0 };
    result.stats[rule.id] = rStats;
    const tStageName  = stageNames.get(rule.target_stage_id)  ?? '';
    const tFunnelName = funnelNames.get(rule.target_funnel_id) ?? '';
    const srcFunnels  = rule.source_scope?.funnel_ids ?? [];
    const srcStages   = rule.source_scope?.stage_ids  ?? [];

    for (const lead of allLeads) {
      if (movedLeads.has(lead.id)) continue;
      if (srcFunnels.length && !srcFunnels.includes(lead.funnel_id)) continue;
      if (srcStages.length  && !srcStages.includes(lead.stage_id))  continue;
      if (lead.stage_id === rule.target_stage_id) continue;
      if (lead.client_id && latestByClient.get(lead.client_id) !== lead.id) continue;

      if (manualHeld.has(lead.id)) {
        rStats.skipped++;
        if (!dry) logRows.push({
          branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name,
          lead_id: lead.id, lead_title: lead.title ?? lead.name, client_id: lead.client_id,
          action: 'skip', mode: rule.mode,
          from_stage_id: lead.stage_id, from_funnel_id: lead.funnel_id,
          to_stage_id: rule.target_stage_id, to_funnel_id: rule.target_funnel_id,
          skip_reason: 'manual_hold',
        });
        continue;
      }

      const tasks  = tasksMap.get(lead.id) ?? [];
      const matched = rule.conditions.length === 0 || evalSet(rule, lead, lead.client_id, bundle, settings, tasks);
      if (!matched) continue;

      rStats.matched++;
      const fromStageName  = stageNames.get(lead.stage_id)   ?? '';
      const fromFunnelName = funnelNames.get(lead.funnel_id)  ?? '';

      if (dry) {
        result.previewLeads!.push({
          lead_id: lead.id, title: lead.title ?? lead.name,
          from: `${fromFunnelName} / ${fromStageName}`,
          to:   `${tFunnelName} / ${tStageName}`,
        });
        rStats.moved++;
        continue;
      }

      if (rule.mode === 'live') {
        const now = new Date().toISOString();
        await supabase.from('crm_leads').update({
          stage_id: rule.target_stage_id, funnel_id: rule.target_funnel_id, stage_changed_at: now,
        }).eq('id', lead.id);
        await supabase.from('crm_lead_activity').insert({
          branch_id: BRANCH_ID, lead_id: lead.id, kind: 'stage_change',
          text: `[АВТО] Правило «${rule.name}»: ${fromFunnelName}/${fromStageName} → ${tFunnelName}/${tStageName}`,
          author: 'Автоматизация', meta: { rule_id: rule.id },
        });
        if (rule.actions?.task) await createRuleTask(rule, lead).catch(console.error);
        await runLeadRules({ type: 'stage_enter', leadId: lead.id, stageId: rule.target_stage_id }).catch(console.error);
        emitLive({ topic: 'leads', action: 'automation' });
        rStats.moved++;
        movedLeads.add(lead.id);
      } else {
        // test mode: count as "would move"
        rStats.moved++;
      }

      logRows.push({
        branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name,
        lead_id: lead.id, lead_title: lead.title ?? lead.name, client_id: lead.client_id,
        action: 'move', mode: rule.mode,
        from_stage_id: lead.stage_id, from_funnel_id: lead.funnel_id,
        to_stage_id: rule.target_stage_id, to_funnel_id: rule.target_funnel_id,
      });
    }

    // create_lead_if_missing for clients with no open lead
    if (rule.actions?.create_lead_if_missing && rule.conditions.some(c => ABONEMENT_TYPES.has(c.type))) {
      for (const cid of allClientIds) {
        if (clientsWithLead.has(cid)) continue;
        if (createdInRun.has(cid)) continue;
        const mockLead = { stage_changed_at: null, created_at: new Date().toISOString(), fb_created_at: null, client_id: cid };
        const matches = rule.conditions.length === 0 || evalSet(rule, mockLead, cid, bundle, settings, []);
        if (!matches) continue;
        const info = clientsMap.get(cid);
        if (!info) continue;
        const name = info.full_name ?? '';

        // ── 1.2 Check for any existing lead (incl. archived) before creating ──
        const existingLeads = anyLeadByClient.get(cid);
        if (existingLeads?.length) {
          // Sort: non-archived first, then latest by stage_changed_at/created_at
          const sorted = [...existingLeads].sort((a, b) => {
            if (a.is_archived !== b.is_archived) return a.is_archived ? 1 : -1;
            const da = a.stage_changed_at ?? a.created_at;
            const db = b.stage_changed_at ?? b.created_at;
            return da > db ? -1 : 1;
          });
          const best = sorted[0];

          const inScope = (!srcFunnels.length || srcFunnels.includes(best.funnel_id)) &&
                          (!srcStages.length  || srcStages.includes(best.stage_id));

          if (inScope && best.stage_id !== rule.target_stage_id) {
            if (!dry && rule.mode === 'live') {
              const updFields: Record<string, unknown> = {
                stage_id: rule.target_stage_id, funnel_id: rule.target_funnel_id,
                stage_changed_at: new Date().toISOString(),
              };
              if (best.is_archived) updFields.is_archived = false;
              if (!best.client_id) updFields.client_id = cid;
              await supabase.from('crm_leads').update(updFields).eq('id', best.id);
              await supabase.from('crm_lead_activity').insert({
                branch_id: BRANCH_ID, lead_id: best.id, kind: 'stage_change',
                text: `[АВТО] Перенесена автоматизацией: правило «${rule.name}»`,
                author: 'Автоматизация', meta: { rule_id: rule.id },
              });
              emitLive({ topic: 'leads', action: 'automation' });
              movedLeads.add(best.id);
            }
            rStats.moved++;
            logRows.push({
              branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name,
              lead_id: best.id, lead_title: best.title ?? best.name, client_id: cid,
              action: 'move', mode: rule.mode,
              from_stage_id: best.stage_id, from_funnel_id: best.funnel_id,
              to_stage_id: rule.target_stage_id, to_funnel_id: rule.target_funnel_id,
            });
          } else {
            rStats.skipped++;
            logRows.push({
              branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name,
              lead_id: best.id, lead_title: best.title ?? best.name, client_id: cid,
              action: 'skip', mode: rule.mode, skip_reason: 'lead_found',
            });
          }
          createdInRun.add(cid);
          clientsWithLead.add(cid);
          continue;
        }

        // No existing lead — create
        // Skip if the same phone already has an active lead (phone-based duplicate)
        if (info.phone && phonesWithActiveLead.has(info.phone)) {
          rStats.skipped++;
          logRows.push({ branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name, lead_id: '', lead_title: name, client_id: cid, action: 'skip', mode: rule.mode, skip_reason: 'phone_has_lead' });
          createdInRun.add(cid);
          continue;
        }
        // Get budget from first active paid abonement price
        let budget = 0;
        const plans = bundle.plans.get(cid) ?? [];
        const activePlan = plans.find(p => p.status === 'active' && p.plan_kind === 'abonement');
        if (activePlan) budget = activePlan.plan_price > 0 ? activePlan.plan_price : (activePlan.price ?? 0);

        if (!dry && rule.mode === 'live') {
          const { data: nl, error: nlErr } = await supabase.from('crm_leads').insert({
            branch_id: BRANCH_ID, client_id: cid, funnel_id: rule.target_funnel_id,
            stage_id: rule.target_stage_id, title: name, name, phone: info.phone,
            origin: 'manual', tags: ['auto'], budget,
            manager_user_id: info.manager_user_id ?? null,
            ad_source_id: info.ad_source_id ?? null,
            stage_changed_at: new Date().toISOString(),
            fb_created_at: new Date().toISOString(),
            is_archived: false,
          }).select('id').single();
          if (nlErr) { console.error('[crm-automation] create_lead:', nlErr.message); continue; }
          if (nl) {
            const newId = (nl as Record<string,unknown>).id as string;
            await supabase.from('crm_lead_activity').insert({
              branch_id: BRANCH_ID, lead_id: newId, kind: 'system',
              text: `Заявка создана автоматизацией: правило «${rule.name}»`,
              author: 'Автоматизация', meta: { rule_id: rule.id },
            });
            emitLive({ topic: 'leads', action: 'automation' });
            rStats.created++;
            createdInRun.add(cid);
            clientsWithLead.add(cid);
            logRows.push({
              branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name,
              lead_id: newId, lead_title: name, client_id: cid,
              action: 'create_lead', mode: rule.mode,
              to_stage_id: rule.target_stage_id, to_funnel_id: rule.target_funnel_id,
            });
          }
        } else {
          // test mode or dry: log the action without inserting
          rStats.created++;
          createdInRun.add(cid);
          clientsWithLead.add(cid);
          logRows.push({
            branch_id: BRANCH_ID, rule_id: rule.id, rule_name: rule.name,
            lead_id: null, lead_title: name, client_id: cid,
            action: 'create_lead', mode: dry ? 'dry' : rule.mode,
            to_stage_id: rule.target_stage_id, to_funnel_id: rule.target_funnel_id,
          });
        }
      }
    }

    if (!dry) {
      await supabase.from('crm_automation_rules').update({
        last_run_at: new Date().toISOString(), last_run_stats: rStats,
      }).eq('id', rule.id);
    }
  }

  if (!dry && logRows.length) {
    const { error: logErr } = await supabase.from('crm_automation_log').insert(logRows);
    if (logErr) console.error('[crm-automation] log insert:', logErr.message);
  }

  // Prune old log (only on full cron run)
  if (!dry && !ruleId && !clientIds?.length) {
    const cutoff = new Date(Date.now() - LOG_DAYS * 86400_000).toISOString();
    await supabase.from('crm_automation_log').delete().eq('branch_id', BRANCH_ID).lt('created_at', cutoff);
  }

  // Summary log
  const totals = Object.values(result.stats).reduce(
    (a, s) => ({ matched: a.matched + s.matched, moved: a.moved + s.moved, created: a.created + s.created, skipped: a.skipped + s.skipped }),
    { matched: 0, moved: 0, created: 0, skipped: 0 },
  );
  const modeStr = [...new Set(rules.map(r => r.mode))].join('/') || (dry ? 'dry' : '—');
  console.log(`[crm-automation] rules=${rules.length} leads=${allLeads.length} clients=${allClientIds.length} matched=${totals.matched} moved=${totals.moved} created=${totals.created} skipped=${totals.skipped} mode=${modeStr} duration=${Date.now() - startMs}ms`);

  return result;
}

async function createRuleTask(rule: AutoRule, lead: LeadRow): Promise<void> {
  const task = rule.actions.task!;
  // Duplicate guard
  const { count } = await supabase.from('crm_lead_activity')
    .select('id', { count: 'exact', head: true })
    .eq('branch_id', BRANCH_ID).eq('lead_id', lead.id).eq('kind', 'task')
    .filter('meta->>rule_id', 'eq', rule.id);
  if ((count ?? 0) > 0) return;

  const dueAt = task.due_in_hours > 0 ? new Date(Date.now() + task.due_in_hours * 3600_000).toISOString().slice(0, 10) : null;
  let responsible: string | null = null;
  if (task.responsible === 'lead_manager') responsible = lead.manager_user_id;
  else if (task.responsible && !['lead_manager','all_managers'].includes(task.responsible)) responsible = task.responsible;

  const title = '[АВТО] ' + task.text;
  try {
    await createCard({ title, source: 'automation', lead_id: lead.id, due_at: dueAt, assignee_ids: responsible ? [responsible] : [], created_by: null });
  } catch (e) { console.error('[engine] createCard failed:', e); }
  await supabase.from('crm_lead_activity').insert({
    branch_id: BRANCH_ID, lead_id: lead.id, kind: 'task',
    text: title, author: 'Автоматизация', meta: { rule_id: rule.id },
  });
}
