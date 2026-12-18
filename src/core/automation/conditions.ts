import { supabase } from '../../db/supabase';

export interface ConditionParamDef { key: string; label: string; unit?: string }
export interface ConditionDef { type: string; label: string; paramDefs: ConditionParamDef[]; needsClient: boolean }

export const CONDITION_CATALOG: ConditionDef[] = [
  { type: 'has_active_plan',           label: 'Есть купленный абонемент',                    paramDefs: [],                                                                                   needsClient: true  },
  { type: 'plan_days_left_lte',        label: 'До конца абонемента ≤ … дней',                paramDefs: [{ key: 'days', label: 'Дней', unit: 'дн.' }],                                       needsClient: true  },
  { type: 'plan_sessions_left_lte',    label: 'Осталось занятий ≤ …',                        paramDefs: [{ key: 'sessions', label: 'Занятий' }],                                              needsClient: true  },
  { type: 'plan_ended_days',           label: 'Абонемент закончился от … до … дней назад',   paramDefs: [{ key: 'from', label: 'от', unit: 'дн.' }, { key: 'to', label: 'до', unit: 'дн.' }], needsClient: true  },
  { type: 'trial_attended_no_purchase', label: 'Пришла на пробное и не купила',               paramDefs: [],                                                                                   needsClient: true  },
  { type: 'days_on_stage_gte',         label: 'На этапе ≥ … дней',                           paramDefs: [{ key: 'days', label: 'Дней', unit: 'дн.' }],                                       needsClient: false },
  { type: 'no_future_task',            label: 'Нет задачи с датой в будущем',                 paramDefs: [],                                                                                   needsClient: false },
  { type: 'days_since_last_visit',     label: 'Последний визит от … до … дней назад',        paramDefs: [{ key: 'from', label: 'от', unit: 'дн.' }, { key: 'to', label: 'до', unit: 'дн.' }], needsClient: true  },
  { type: 'days_since_created',        label: 'Заявка создана от … до … дней назад',         paramDefs: [{ key: 'from', label: 'от', unit: 'дн.' }, { key: 'to', label: 'до', unit: 'дн.' }], needsClient: false },
];

export const CONDITION_TYPES = new Set(CONDITION_CATALOG.map(c => c.type));

export interface AutomationSettingsData {
  min_plan_price: number;
  manual_hold_hours: number;
}

export interface ClientPlanRow {
  id: string;
  plan_id: string;
  status: string;
  valid_until: string | null;
  extra_until: string | null;
  sessions_left: number | null;
  price: number | null;
  purchased_at: string | null;
  cp_name: string | null;
  plan_kind: string;
  plan_is_free: boolean;
  plan_is_system: boolean;
  plan_price: number;
  plan_name: string;
  items: { sessions_left: number | null; is_unlimited: boolean }[];
}

export interface ClientDataBundle {
  // by client_id
  plans: Map<string, ClientPlanRow[]>;
  // by client_id: last attended booking_date (epoch ms)
  lastVisitMs: Map<string, number>;
  // by client_id: has attended trial booking + no subsequent purchase
  trialAttendedNoPurchase: Map<string, boolean>;
  // by client_id: last purchase date ms (for trial check)
  lastPurchaseMs: Map<string, number>;
}

export interface LeadTaskRow { lead_id: string; due_at: string | null; status: string }

function nowMs(): number { return Date.now(); }
function daysToMs(d: number): number { return d * 86400_000; }
function msAgo(ms: number): number { return nowMs() - ms; }

function inBatches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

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

export async function loadAutomationSettings(branchId: string): Promise<AutomationSettingsData> {
  const { data } = await supabase.from('crm_settings')
    .select('key,value').eq('branch_id', branchId)
    .in('key', ['automation.min_plan_price', 'automation.manual_hold_hours']);
  const map = new Map((data ?? []).map(r => [r.key as string, r.value as string]));
  return {
    min_plan_price:     Number(map.get('automation.min_plan_price')    ?? 40000),
    manual_hold_hours:  Number(map.get('automation.manual_hold_hours') ?? 24),
  };
}

export async function loadClientData(clientIds: string[], branchId: string): Promise<ClientDataBundle> {
  if (!clientIds.length) {
    return { plans: new Map(), lastVisitMs: new Map(), trialAttendedNoPurchase: new Map(), lastPurchaseMs: new Map() };
  }

  // Load trial plan IDs: all plans named "пробн*", no extra filters
  const { data: trialPlansData, error: tpErr } = await supabase.from('crm_plans')
    .select('id').eq('branch_id', branchId).ilike('name', '%пробн%');
  if (tpErr) { console.error('[crm-automation] trial plans:', tpErr.message); throw new Error(tpErr.message); }
  const trialPlanIds = new Set((trialPlansData ?? []).map(p => p.id as string));

  // Batch: client plans with plan details and items; alias avoids the "crm_plans!plan_id" key bug
  const cpRaw: Record<string, unknown>[] = [];
  for (const batch of inBatches(clientIds, 150)) {
    const rows = await fetchAll<Record<string, unknown>>(
      supabase.from('crm_client_plans')
        .select('id,client_id,plan_id,source,kind,name,status,valid_until,extra_until,sessions_left,price,purchased_at,plan:crm_plans!plan_id(id,kind,is_free_booking,is_system,price,name),crm_client_plan_items(sessions_left,is_unlimited)')
        .in('client_id', batch).not('status', 'in', '(cancelled)').order('purchased_at', { ascending: false }),
    );
    cpRaw.push(...rows);
  }

  const plans = new Map<string, ClientPlanRow[]>();
  for (const cp of cpRaw) {
    const cid = cp.client_id as string;
    const p = cp['plan'] as Record<string, unknown> | null ?? null;
    const items = ((cp.crm_client_plan_items ?? []) as Record<string, unknown>[]).map(it => ({
      sessions_left: it.sessions_left != null ? Number(it.sessions_left) : null,
      is_unlimited: Boolean(it.is_unlimited),
    }));
    const row: ClientPlanRow = {
      id: cp.id as string,
      plan_id: cp.plan_id as string,
      status: cp.status as string,
      valid_until: (cp.valid_until as string | null) ?? null,
      extra_until: (cp.extra_until as string | null) ?? null,
      sessions_left: cp.sessions_left != null ? Number(cp.sessions_left) : null,
      price: cp.price != null ? Number(cp.price) : null,
      purchased_at: (cp.purchased_at as string | null) ?? null,
      cp_name: (cp.name as string | null) ?? null,
      // Fitbase plans (source='fitbase', plan_id=null) have kind='abonement' in the row itself
      plan_kind: (p?.kind as string) ?? (cp.kind as string) ?? '',
      plan_is_free: Boolean(p?.is_free_booking),
      plan_is_system: Boolean(p?.is_system),
      plan_price: p?.price != null ? Number(p.price) : 0,
      plan_name: (p?.name as string) ?? '',
      items,
    };
    if (!plans.has(cid)) plans.set(cid, []);
    plans.get(cid)!.push(row);
  }

  // Batch: attended bookings (plan_id for direct trial check; paginate — heavy table)
  const bkRaw: Record<string, unknown>[] = [];
  for (const batch of inBatches(clientIds, 150)) {
    const rows = await fetchAll<Record<string, unknown>>(
      supabase.from('crm_bookings')
        .select('client_id,booking_date,status,kind,client_plan_id,plan_id')
        .in('client_id', batch).in('status', ['attended']).order('id'),
    );
    bkRaw.push(...rows);
  }

  // Batch: attended visits (training_name for Fitbase trial detection; paginate)
  const visitRaw: Record<string, unknown>[] = [];
  for (const batch of inBatches(clientIds, 150)) {
    const rows = await fetchAll<Record<string, unknown>>(
      supabase.from('crm_visit_history')
        .select('client_id,visit_at,status,training_name')
        .in('client_id', batch).eq('status', 'attended').order('id'),
    );
    visitRaw.push(...rows);
  }

  // Compute lastVisitMs and trialAttendedNoPurchase per client
  const lastVisitMs = new Map<string, number>();
  const trialAttendedMs = new Map<string, number>();
  const lastPurchaseMs = new Map<string, number>();

  for (const bk of bkRaw) {
    const cid = bk.client_id as string;
    const ms = new Date(bk.booking_date as string).getTime();
    if (!isNaN(ms)) {
      if (!lastVisitMs.has(cid) || ms > lastVisitMs.get(cid)!) lastVisitMs.set(cid, ms);
    }
    // Trial via crm_bookings.plan_id (not via client_plan_id — Fitbase trials have client_plan_id=null)
    if (trialPlanIds.size > 0 && bk.plan_id && trialPlanIds.has(bk.plan_id as string)) {
      if (!isNaN(ms) && (!trialAttendedMs.has(cid) || ms > trialAttendedMs.get(cid)!)) trialAttendedMs.set(cid, ms);
    }
  }

  for (const v of visitRaw) {
    const cid = v.client_id as string;
    const ms = new Date(v.visit_at as string).getTime();
    if (!isNaN(ms)) {
      if (!lastVisitMs.has(cid) || ms > lastVisitMs.get(cid)!) lastVisitMs.set(cid, ms);
    }
    // Trial via training_name in Fitbase visit history
    const tname = (v.training_name as string | null) ?? '';
    if (tname.toLowerCase().includes('пробн') && !isNaN(ms)) {
      if (!trialAttendedMs.has(cid) || ms > trialAttendedMs.get(cid)!) trialAttendedMs.set(cid, ms);
    }
  }

  // Compute lastPurchaseMs from client_plans (paid abonements only)
  for (const [cid, cps] of plans) {
    for (const cp of cps) {
      const name = (cp.plan_name || cp.cp_name || '').toLowerCase();
      if (cp.plan_kind === 'abonement' && !cp.plan_is_free && !cp.plan_is_system && !name.includes('пробн')) {
        const ms = cp.purchased_at ? new Date(cp.purchased_at).getTime() : NaN;
        if (!isNaN(ms) && (!lastPurchaseMs.has(cid) || ms > lastPurchaseMs.get(cid)!)) {
          lastPurchaseMs.set(cid, ms);
        }
      }
    }
  }

  // trial_attended_no_purchase: has trial attended AND (no purchase OR purchase is before trial)
  const trialAttendedNoPurchase = new Map<string, boolean>();
  for (const [cid, trialMs] of trialAttendedMs) {
    const purchaseMs = lastPurchaseMs.get(cid) ?? 0;
    trialAttendedNoPurchase.set(cid, purchaseMs <= trialMs);
  }

  return { plans, lastVisitMs, trialAttendedNoPurchase, lastPurchaseMs };
}

export async function loadLeadTasks(leadIds: string[], branchId: string): Promise<Map<string, LeadTaskRow[]>> {
  if (!leadIds.length) return new Map();
  const rows: Record<string, unknown>[] = [];
  for (const batch of inBatches(leadIds, 150)) {
    const [legacyRows, kanbanRows] = await Promise.all([
      fetchAll<Record<string, unknown>>(
        supabase.from('crm_lead_tasks')
          .select('lead_id,due_at,status').in('lead_id', batch).eq('branch_id', branchId).order('id'),
      ),
      fetchAll<Record<string, unknown>>(
        supabase.from('staff_cards')
          .select('lead_id,due_at,is_done').in('lead_id', batch).eq('branch_id', branchId).eq('is_archived', false).order('id'),
      ),
    ]);
    rows.push(...legacyRows);
    // normalize kanban cards to LeadTaskRow shape
    for (const k of kanbanRows) {
      rows.push({ lead_id: k.lead_id, due_at: k.due_at ?? null, status: k.is_done ? 'done' : 'open' });
    }
  }
  const m = new Map<string, LeadTaskRow[]>();
  for (const t of rows) {
    const lid = t.lead_id as string;
    if (!m.has(lid)) m.set(lid, []);
    m.get(lid)!.push({ lead_id: lid, due_at: t.due_at as string | null, status: t.status as string });
  }
  return m;
}

interface CondInput { type: string; params: Record<string, unknown> }

function activePlans(cps: ClientPlanRow[]): ClientPlanRow[] {
  return cps.filter(cp => cp.status === 'active' || cp.status === 'not_activated' || cp.status === 'frozen');
}

function isPaidAbonement(cp: ClientPlanRow, minPrice: number): boolean {
  if (cp.plan_kind !== 'abonement') return false;
  if (cp.plan_is_free || cp.plan_is_system) return false;
  const name = (cp.plan_name || cp.cp_name || '').toLowerCase();
  if (name.includes('пробн')) return false;
  // plan_price is from crm_plans join; fallback to cp.price (crm_client_plans.price); null → treat as paid
  const price = cp.plan_price > 0 ? cp.plan_price : (cp.price ?? Number.MAX_SAFE_INTEGER);
  return price >= minPrice;
}

export function evalCondition(
  cond: CondInput,
  lead: { stage_changed_at: string | null; created_at: string; fb_created_at?: string | null; client_id: string | null },
  clientId: string | null,
  bundle: ClientDataBundle,
  settings: AutomationSettingsData,
  tasks: LeadTaskRow[],
): boolean {
  const p = cond.params ?? {};
  const now = nowMs();

  switch (cond.type) {
    case 'has_active_plan': {
      if (!clientId) return false;
      const cps = bundle.plans.get(clientId) ?? [];
      return activePlans(cps).some(cp => isPaidAbonement(cp, settings.min_plan_price));
    }

    case 'plan_days_left_lte': {
      if (!clientId) return false;
      const days = Number(p.days ?? 0);
      const cps = bundle.plans.get(clientId) ?? [];
      const active = activePlans(cps).filter(cp => isPaidAbonement(cp, settings.min_plan_price));
      if (!active.length) return false;
      // Latest end date among active plans
      let latestEndMs = -Infinity;
      for (const cp of active) {
        const endStr = cp.extra_until ?? cp.valid_until;
        if (!endStr) continue;
        const ms = new Date(endStr).getTime();
        if (ms > latestEndMs) latestEndMs = ms;
      }
      if (latestEndMs === -Infinity) return false;
      return (latestEndMs - now) <= daysToMs(days);
    }

    case 'plan_sessions_left_lte': {
      if (!clientId) return false;
      const maxSess = Number(p.sessions ?? 0);
      const cps = bundle.plans.get(clientId) ?? [];
      const active = activePlans(cps).filter(cp => isPaidAbonement(cp, settings.min_plan_price));
      if (!active.length) return false;
      let total = 0;
      let hasNonUnlimited = false;
      for (const cp of active) {
        for (const item of cp.items) {
          if (!item.is_unlimited) { hasNonUnlimited = true; total += item.sessions_left ?? 0; }
        }
      }
      if (!hasNonUnlimited) return false; // all unlimited
      return total <= maxSess;
    }

    case 'plan_ended_days': {
      if (!clientId) return false;
      const from = Number(p.from ?? 0);
      const to = p.to != null && p.to !== '' ? Number(p.to) : null;
      const cps = bundle.plans.get(clientId) ?? [];
      // No active plans
      if (activePlans(cps).some(cp => isPaidAbonement(cp, settings.min_plan_price))) return false;
      // Find last ended paid abonement
      let lastEndMs = -Infinity;
      for (const cp of cps) {
        if (!isPaidAbonement(cp, settings.min_plan_price)) continue;
        if (cp.status !== 'expired' && cp.status !== 'cancelled') continue;
        const endStr = cp.extra_until ?? cp.valid_until;
        if (!endStr) continue;
        const ms = new Date(endStr).getTime();
        if (ms > lastEndMs) lastEndMs = ms;
      }
      if (lastEndMs === -Infinity) return false;
      const daysAgo = msAgo(lastEndMs) / daysToMs(1);
      return daysAgo >= from && (to === null || daysAgo <= to);
    }

    case 'trial_attended_no_purchase': {
      if (!clientId) return false;
      return bundle.trialAttendedNoPurchase.get(clientId) === true;
    }

    case 'days_on_stage_gte': {
      const days = Number(p.days ?? 0);
      const changedAt = lead.stage_changed_at;
      if (!changedAt) return false;
      return msAgo(new Date(changedAt).getTime()) >= daysToMs(days);
    }

    case 'no_future_task': {
      return !tasks.some(t => t.status === 'open' && t.due_at && new Date(t.due_at).getTime() > now);
    }

    case 'days_since_last_visit': {
      if (!clientId) return false;
      const from = Number(p.from ?? 0);
      const to = p.to != null && p.to !== '' ? Number(p.to) : null;
      let lastMs = bundle.lastVisitMs.get(clientId);
      if (!lastMs) {
        if (!p.fallback_created) return false;
        const fbMs = new Date((lead.fb_created_at ?? lead.created_at) as string).getTime();
        if (isNaN(fbMs)) return false;
        lastMs = fbMs;
      }
      const daysAgo = msAgo(lastMs) / daysToMs(1);
      return daysAgo >= from && (to === null || daysAgo <= to);
    }

    case 'days_since_created': {
      const from = Number(p.from ?? 0);
      const to = p.to != null && p.to !== '' ? Number(p.to) : null;
      const ms = new Date((lead.fb_created_at ?? lead.created_at) as string).getTime();
      if (isNaN(ms)) return false;
      const daysAgo = msAgo(ms) / daysToMs(1);
      return daysAgo >= from && (to === null || daysAgo <= to);
    }

    default: return false;
  }
}
