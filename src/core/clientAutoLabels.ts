import { supabase } from '../db/supabase';
import { acquireLock, releaseLock } from './lock';
import { emitLive } from './liveBus';

// In-memory defs cache — reset when label settings change
let _defsCache: Map<string, LabelDef> | null = null;
export function invalidateDefsCache(): void { _defsCache = null; }

export interface AutoLabelResult {
  code: string; name: string; short_name: string; color: string; sort: number;
  emoji: string | null; card_style: string | null; description?: string | null;
  appear_text?: string | null; disappear_text?: string | null; params?: Record<string,unknown> | null;
}

export interface ClientExtraData {
  profile_complete?: boolean;
  birth_date?: string | null;
}

export interface BookingInputForLabels {
  id: string; client_id: string; booking_date: string; kind: string;
  client_plan_id: string | null; client_plan_item_id: string | null;
  sessions_left: number | null; starts_at: string; status: string;
  is_free_booking?: boolean;
}

type LabelDef = {
  code: string; name: string; short_name: string; color: string; sort: number;
  emoji: string | null; card_style: string | null; description: string | null;
  appear_text: string | null; disappear_text: string | null;
  params: Record<string, unknown>;
};

function nowUTC5(): Date { return new Date(Date.now() + 5 * 3600_000); }
function daysDiff(from: Date, to: Date): number { return (to.getTime() - from.getTime()) / 86_400_000; }

function chunkArray<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// Fetches all PostgREST rows via range pagination (default limit=1000)
async function fetchAllPages<T>(
  makeQ: (from: number, to: number) => Promise<{ data: T[] | null; error: { message: string } | null }>,
  label: string
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;
  const PAGE = 1000;
  for (;;) {
    const { data, error } = await makeQ(from, from + PAGE - 1);
    if (error) {
      console.error(`[autoLabels] ${label}: ${error.message}`);
      throw new Error(`[autoLabels] ${label}: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

async function loadDefs(): Promise<Map<string, LabelDef>> {
  if (_defsCache) return _defsCache;
  const { data } = await supabase.from('crm_client_auto_labels')
    .select('code,name,short_name,color,sort,params,emoji,card_style,description,appear_text,disappear_text')
    .eq('is_active', true).eq('is_archived', false).order('sort');
  if (!data || data.length === 0) return new Map();
  _defsCache = new Map((data as LabelDef[]).map(d => [d.code, d]));
  return _defsCache;
}

export const loadAutoLabelDefs = loadDefs;

function pushLabel(labels: AutoLabelResult[], def: LabelDef) {
  labels.push({ code: def.code, name: def.name, short_name: def.short_name, color: def.color, sort: def.sort, emoji: def.emoji ?? null, card_style: def.card_style ?? null, description: def.description ?? null, appear_text: def.appear_text ?? null, disappear_text: def.disappear_text ?? null, params: def.params ?? null });
}

function p(def: LabelDef, key: string, fallback: number): number {
  return Number((def.params as Record<string, unknown>)[key] ?? fallback);
}

function isBirthdayWindow(birthISO: string, daysBefore: number, daysAfter: number, todayISO: string): boolean {
  const bdMD    = birthISO.slice(5); // MM-DD
  const yr      = Number(todayISO.slice(0, 4));
  const todayMs = Date.UTC(yr, Number(todayISO.slice(5, 7)) - 1, Number(todayISO.slice(8, 10)));
  for (const y of [yr - 1, yr, yr + 1]) {
    const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const md    = (bdMD === '02-29' && !isLeap) ? '02-28' : bdMD;
    const bdMs  = Date.UTC(y, Number(md.slice(0, 2)) - 1, Number(md.slice(3, 5)));
    if (todayMs >= bdMs - daysBefore * 86400_000 && todayMs <= bdMs + daysAfter * 86400_000) return true;
  }
  return false;
}

// Mode (a): per-booking labels for schedule/day view
export async function batchAutoLabelsForDay(
  bookings: BookingInputForLabels[],
  branchId: string,
): Promise<Map<string, AutoLabelResult[]>> {
  const result = new Map<string, AutoLabelResult[]>();
  for (const b of bookings) result.set(b.id, []);
  if (bookings.length === 0) return result;

  const defs = await loadDefs();
  if (defs.size === 0) return result;

  const clientIds = [...new Set(bookings.map(b => b.client_id).filter(Boolean))];
  const itemIds   = [...new Set(bookings.map(b => b.client_plan_item_id).filter((x): x is string => !!x))];

  const { data: blockDaysRow } = await (supabase.from('crm_settings').select('value').eq('key', 'kassa.installment_block_days').eq('branch_id', branchId) as any).maybeSingle();
  const installmentBlockDays = blockDaysRow ? Number((blockDaysRow as Record<string,unknown>).value ?? 3) : 3;
  const installmentCutoff = new Date(Date.now() - installmentBlockDays * 86400_000).toISOString().slice(0, 10);

  // Round 1: parallel queries (attended/history use pagination to bypass PostgREST 1000-row limit)
  const [attendedData, histData, plansRes, bodyClientsRes, bookedItemsRes, debtSalesRes, overdueInstallRes, birthRes, planSalesForPPRes] = await Promise.all([
    fetchAllPages<Record<string,unknown>>(
      (f, t) => supabase.from('crm_bookings').select('client_id,client_plan_id,starts_at')
        .eq('branch_id', branchId).eq('status', 'attended').in('client_id', clientIds).range(f, t) as any,
      'forDay.bookings.attended'
    ).then(data => ({ data, error: null })),
    fetchAllPages<Record<string,unknown>>(
      (f, t) => supabase.from('crm_visit_history').select('client_id,visit_at')
        .eq('status', 'attended').in('client_id', clientIds).range(f, t) as any,
      'forDay.visit_history'
    ).then(data => ({ data, error: null })),
    supabase.from('crm_client_plans')
      .select('id,client_id,plan_id,status,sessions_left,valid_until,extra_until,activated_at')
      .in('client_id', clientIds).in('status', ['active', 'not_activated']),
    clientIds.length
      ? supabase.from('body_clients').select('id,crm_client_id,phone_digits')
          .in('crm_client_id', clientIds).not('crm_client_id', 'is', null)
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    itemIds.length
      ? supabase.from('crm_bookings').select('client_plan_item_id,starts_at')
          .in('client_plan_item_id', itemIds).in('status', ['booked', 'confirmed'])
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    supabase.from('crm_sales').select('client_id').eq('branch_id', branchId).gt('debt_amount', 0).in('client_id', clientIds),
    supabase.from('crm_installments').select('client_id').in('status', ['pending', 'partial']).lt('due_date', installmentCutoff).in('client_id', clientIds),
    supabase.from('crm_clients').select('id,birth_date').in('id', clientIds),
    // partial_paid: active/frozen plans with a sale_id (checked for debt below)
    clientIds.length
      ? supabase.from('crm_client_plans').select('client_id,sale_id')
          .in('client_id', clientIds).in('status', ['active', 'not_activated', 'frozen']).not('sale_id', 'is', null)
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
  ]);
  const attendedRes = { data: attendedData.data, error: attendedData.error };
  const histRes     = { data: histData.data,     error: histData.error };

  // Build maps from Round 1
  const attendedTsByClient = new Map<string, string[]>();
  const attendedTsByPlan   = new Map<string, string[]>();
  for (const b of (attendedRes.data || []) as Record<string,unknown>[]) {
    const cid = b.client_id as string;
    if (!attendedTsByClient.has(cid)) attendedTsByClient.set(cid, []);
    attendedTsByClient.get(cid)!.push(b.starts_at as string);
    if (b.client_plan_id) {
      const pid = b.client_plan_id as string;
      if (!attendedTsByPlan.has(pid)) attendedTsByPlan.set(pid, []);
      attendedTsByPlan.get(pid)!.push(b.starts_at as string);
    }
  }
  const histTsByClient = new Map<string, string[]>();
  for (const v of (histRes.data || []) as Record<string,unknown>[]) {
    const cid = v.client_id as string;
    if (!histTsByClient.has(cid)) histTsByClient.set(cid, []);
    histTsByClient.get(cid)!.push(v.visit_at as string);
  }

  const plansByClient = new Map<string, Record<string,unknown>[]>();
  const planById      = new Map<string, Record<string,unknown>>();
  for (const p of (plansRes.data || []) as Record<string,unknown>[]) {
    const cid = p.client_id as string;
    if (!plansByClient.has(cid)) plansByClient.set(cid, []);
    plansByClient.get(cid)!.push(p);
    planById.set(p.id as string, p);
  }

  const bodyClientByClient = new Map<string, Record<string,unknown>>();
  const bodyClientIds: string[] = [];
  const phoneDigitsList: string[] = [];
  for (const bc of (bodyClientsRes.data || []) as Record<string,unknown>[]) {
    if (!bc.crm_client_id) continue;
    bodyClientByClient.set(bc.crm_client_id as string, bc);
    bodyClientIds.push(bc.id as string);
    if (bc.phone_digits) phoneDigitsList.push(bc.phone_digits as string);
  }

  const bookedTsByItem = new Map<string, string[]>();
  for (const b of (bookedItemsRes.data || []) as Record<string,unknown>[]) {
    const iid = b.client_plan_item_id as string;
    if (!bookedTsByItem.has(iid)) bookedTsByItem.set(iid, []);
    bookedTsByItem.get(iid)!.push(b.starts_at as string);
  }

  const debtClientSet = new Set<string>(
    ((debtSalesRes.data || []) as Record<string,unknown>[]).map(r => r.client_id as string)
  );
  const overdueInstallClientSet = new Set<string>(
    ((overdueInstallRes.data || []) as Record<string,unknown>[]).map(r => r.client_id as string)
  );

  const birthDateByClient = new Map<string, string | null>();
  for (const c of (birthRes.data || []) as Record<string,unknown>[])
    birthDateByClient.set(c.id as string, (c.birth_date as string | null) ?? null);

  const clientPlanIds = [...new Set((plansRes.data || []).map((p: Record<string,unknown>) => p.plan_id as string).filter(Boolean))];

  // Build plan→client map for partial_paid detection
  const planSaleToClient = new Map<string, string>();
  for (const r of ((planSalesForPPRes as any).data || []) as Record<string,unknown>[]) {
    if (r.sale_id) planSaleToClient.set(r.sale_id as string, r.client_id as string);
  }
  const planSaleIds = [...planSaleToClient.keys()];

  // Round 2: parallel queries dependent on Round 1
  const [inbodyRes, bodyMeasRes, crmPlansRes, debtPlanSalesRes] = await Promise.all([
    phoneDigitsList.length
      ? supabase.from('inbody_tests').select('phone_digits,tested_at,weight')
          .in('phone_digits', phoneDigitsList).order('tested_at', { ascending: false })
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    bodyClientIds.length
      ? supabase.from('body_measurements').select('client_id,measured_at')
          .in('client_id', bodyClientIds).order('measured_at', { ascending: false })
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    clientPlanIds.length
      ? supabase.from('crm_plans').select('id,validity_days').in('id', clientPlanIds)
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    // partial_paid: which of those plan-sale_ids actually have debt?
    planSaleIds.length
      ? supabase.from('crm_sales').select('id').in('id', planSaleIds).gt('debt_amount', 0)
      : Promise.resolve({ data: [] as Record<string,unknown>[] }),
  ]);

  const inbodyByPhone = new Map<string, { tested_at: string; weight: number | null }[]>();
  for (const t of (inbodyRes.data || []) as Record<string,unknown>[]) {
    const ph = t.phone_digits as string;
    if (!inbodyByPhone.has(ph)) inbodyByPhone.set(ph, []);
    inbodyByPhone.get(ph)!.push({ tested_at: t.tested_at as string, weight: t.weight as number | null });
  }
  const bodyMeasByBodyClient = new Map<string, string[]>();
  for (const m of (bodyMeasRes.data || []) as Record<string,unknown>[]) {
    const cid = m.client_id as string;
    if (!bodyMeasByBodyClient.has(cid)) bodyMeasByBodyClient.set(cid, []);
    bodyMeasByBodyClient.get(cid)!.push(m.measured_at as string);
  }
  const validityDaysById = new Map<string, number | null>();
  for (const p of (crmPlansRes.data || []) as Record<string,unknown>[]) {
    validityDaysById.set(p.id as string, (p.validity_days as number | null) ?? null);
  }

  // partial_paid: clients with active plans that have sale debt
  const partialPaidClientSet = new Set<string>();
  for (const s of ((debtPlanSalesRes as any).data || []) as Record<string,unknown>[]) {
    const cid = planSaleToClient.get(s.id as string);
    if (cid) partialPaidClientSet.add(cid);
  }

  const now = nowUTC5();

  for (const b of bookings) {
    const labels: AutoLabelResult[] = [];
    const clientPlan  = b.client_plan_id ? planById.get(b.client_plan_id) : null;
    const bodyClient  = bodyClientByClient.get(b.client_id);
    const bodyClId    = bodyClient?.id as string | undefined;
    const phoneDig    = bodyClient?.phone_digits as string | undefined;
    const clientPlans = plansByClient.get(b.client_id) || [];

    // Visits before this booking (bookings + history)
    const visitsBefore = (attendedTsByClient.get(b.client_id) || []).filter(ts => ts < b.starts_at).length
      + (histTsByClient.get(b.client_id) || []).filter(ts => ts < b.starts_at).length;

    // new_client
    const dNew = defs.get('new_client');
    if (dNew && visitsBefore < p(dNew, 'visits', 3)) pushLabel(labels, dNew);

    // last_session
    const dLast = defs.get('last_session');
    let isLast = false;
    if (dLast && b.client_plan_item_id && b.sessions_left !== null) {
      const bookedBefore = (bookedTsByItem.get(b.client_plan_item_id) || []).filter(ts => ts < b.starts_at).length;
      isLast = (b.sessions_left - bookedBefore) === 1;
      if (!isLast && clientPlan) {
        const expiry = (clientPlan.extra_until ?? clientPlan.valid_until) as string | null;
        if (expiry && b.booking_date === expiry) isLast = true;
      }
      if (isLast) pushLabel(labels, dLast);
    }

    // measure_inbody
    const dInbody = defs.get('measure_inbody');
    if (dInbody) {
      let need = false;
      if (b.kind === 'free') need = true;
      if (!need && b.client_plan_id) {
        const planVisitsBefore = (attendedTsByPlan.get(b.client_plan_id) || []).filter(ts => ts < b.starts_at).length;
        if (planVisitsBefore === 0) need = true;
      }
      if (!need && isLast) need = true;
      if (!need && bodyClient && phoneDig) {
        const tests = inbodyByPhone.get(phoneDig) || [];
        need = tests.length === 0 || daysDiff(new Date(tests[0].tested_at), now) >= p(dInbody, 'days', 7);
      }
      if (need) pushLabel(labels, dInbody);
    }

    // measure_body (plan only)
    const dBody = defs.get('measure_body');
    if (dBody && b.kind !== 'free' && b.client_plan_id) {
      let need = false;
      const planVisitsBefore = (attendedTsByPlan.get(b.client_plan_id) || []).filter(ts => ts < b.starts_at).length;
      if (planVisitsBefore === 0) need = true;
      if (!need && isLast) need = true;
      if (!need && clientPlan && bodyClient && bodyClId) {
        const planId = clientPlan.plan_id as string | null;
        const vd = planId ? (validityDaysById.get(planId) ?? null) : null;
        if (vd !== null && vd >= p(dBody, 'min_plan_days', 31)) {
          const meas = bodyMeasByBodyClient.get(bodyClId) || [];
          need = meas.length === 0 || daysDiff(new Date(meas[0]), now) >= p(dBody, 'days', 30);
        }
      }
      if (need) pushLabel(labels, dBody);
    }

    // plan_ending (plan only)
    const dEnding = defs.get('plan_ending');
    if (dEnding && clientPlan) {
      const sessLeft = (clientPlan.sessions_left as number | null) ?? null;
      let ending = sessLeft !== null && sessLeft <= p(dEnding, 'sessions', 2);
      if (!ending) {
        const expiry = (clientPlan.extra_until ?? clientPlan.valid_until) as string | null;
        if (expiry) ending = daysDiff(now, new Date(expiry + 'T00:00:00+05:00')) <= p(dEnding, 'days', 7);
      }
      if (ending) pushLabel(labels, dEnding);
    }

    // plan_ended: has plans but no active sessions and no unlimited plan
    const dEnded = defs.get('plan_ended');
    if (dEnded && clientPlans.length > 0) {
      const hasUnlimited = clientPlans.some(p => (p.sessions_left as number | null) === null);
      const hasSessions  = clientPlans.some(p => (p.sessions_left as number | null) !== null && (p.sessions_left as number) > 0);
      if (!hasUnlimited && !hasSessions) pushLabel(labels, dEnded);
    }

    // no_visits: has active plan AND last visit > params.days ago
    const dNoVisits = defs.get('no_visits');
    if (dNoVisits && clientPlans.some(p => p.status === 'active')) {
      const allTs = [...(attendedTsByClient.get(b.client_id) || []), ...(histTsByClient.get(b.client_id) || [])];
      const lastTs = allTs.sort().pop();
      const daysAgo = lastTs ? daysDiff(new Date(lastTs), now) : Infinity;
      if (daysAgo > p(dNoVisits, 'days', 7)) pushLabel(labels, dNoVisits);
    }

    // weight_plateau
    const dPlateau = defs.get('weight_plateau');
    if (dPlateau && phoneDig) {
      const tests = inbodyByPhone.get(phoneDig) || [];
      if (tests.length >= 2 && tests[0].weight !== null && tests[1].weight !== null) {
        if (Math.abs(tests[0].weight - tests[1].weight) < p(dPlateau, 'kg', 0.3))
          pushLabel(labels, dPlateau);
      }
    }

    // irregular: active plan activated ≥ weeks*7 days ago AND visits in that window < per_week*weeks
    const dIrr = defs.get('irregular');
    if (dIrr) {
      const perWeek = p(dIrr, 'per_week', 2);
      const weeks   = p(dIrr, 'weeks', 2);
      const windowMs = weeks * 7 * 86_400_000;
      const hasOld = clientPlans.some(p =>
        p.status === 'active' && p.activated_at &&
        daysDiff(new Date(p.activated_at as string), now) >= weeks * 7
      );
      if (hasOld) {
        const windowStart = new Date(now.getTime() - windowMs).toISOString();
        const allTs = [...(attendedTsByClient.get(b.client_id) || []), ...(histTsByClient.get(b.client_id) || [])];
        const recentCount = allTs.filter(ts => ts >= windowStart).length;
        if (recentCount < perWeek * weeks) pushLabel(labels, dIrr);
      }
    }

    // payment_needed: booking (this or future) has no plan, is not free
    const dPayNeeded = defs.get('payment_needed');
    if (dPayNeeded && ['booked', 'confirmed'].includes(b.status) && b.client_plan_id === null && b.kind !== 'free' && !b.is_free_booking)
      pushLabel(labels, dPayNeeded);

    // ── New v2 labels ────────────────────────────────────────────────────

    // renewal_talk: booking's plan has few sessions left (null = unlimited = skip)
    const dRenewal = defs.get('renewal_talk');
    if (dRenewal && clientPlan) {
      const sessLeft = clientPlan.sessions_left as number | null;
      if (sessLeft !== null && sessLeft <= p(dRenewal, 'sessions_left', 4)) pushLabel(labels, dRenewal);
    }

    // weight_stuck: last two InBody weight diff < params.grams decrease
    const dWeightStuck = defs.get('weight_stuck');
    if (dWeightStuck && phoneDig) {
      const tests = inbodyByPhone.get(phoneDig) || [];
      if (tests.length >= 2 && tests[0].weight !== null && tests[1].weight !== null) {
        const diff = tests[1].weight - tests[0].weight; // positive = gained/stable (older - newer)
        if (diff < p(dWeightStuck, 'grams', 300) / 1000) pushLabel(labels, dWeightStuck);
      }
    }

    // inbody_due: ≥ days since last InBody
    const dInbodyDue = defs.get('inbody_due');
    if (dInbodyDue && phoneDig) {
      const tests = inbodyByPhone.get(phoneDig) || [];
      const need = tests.length === 0 || daysDiff(new Date(tests[0].tested_at), now) >= p(dInbodyDue, 'days', 7);
      if (need) pushLabel(labels, dInbodyDue);
    }

    // body_due: ≥ days since last body measurement
    const dBodyDue = defs.get('body_due');
    if (dBodyDue && bodyClId) {
      const meas = bodyMeasByBodyClient.get(bodyClId) || [];
      const need = meas.length === 0 || daysDiff(new Date(meas[0]), now) >= p(dBodyDue, 'days', 7);
      if (need) pushLabel(labels, dBodyDue);
    }

    // rare_visits: ≤ per_week visits in last 7 days with active plan
    const dRareVisits = defs.get('rare_visits');
    if (dRareVisits && clientPlans.some(cp => cp.status === 'active')) {
      const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
      const allTs = [...(attendedTsByClient.get(b.client_id) || []), ...(histTsByClient.get(b.client_id) || [])];
      const recentCount = allTs.filter(ts => ts >= weekAgo).length;
      if (recentCount <= p(dRareVisits, 'per_week', 1)) pushLabel(labels, dRareVisits);
    }

    // review_ask: penultimate or last session of main plan
    const dReviewAsk = defs.get('review_ask');
    if (dReviewAsk && clientPlan && b.client_plan_item_id && b.sessions_left !== null) {
      const mode = String((dReviewAsk.params as Record<string, unknown>).mode ?? 'penultimate');
      const bookedBefore = (bookedTsByItem.get(b.client_plan_item_id) || []).filter(ts => ts < b.starts_at).length;
      const sessAfterThis = (b.sessions_left - bookedBefore) - 1;
      if (mode === 'last' && sessAfterThis === 0) pushLabel(labels, dReviewAsk);
      else if (mode === 'penultimate' && sessAfterThis === 1) pushLabel(labels, dReviewAsk);
    }

    // partial_paid: has active plan with sale debt (shown instead of debt for plan-linked debt)
    const dPartialPaid = defs.get('partial_paid');
    if (dPartialPaid && partialPaidClientSet.has(b.client_id)) pushLabel(labels, dPartialPaid);

    // debt: unpaid balance NOT tied to an active plan (mutually exclusive with partial_paid)
    const dDebt = defs.get('debt');
    if (dDebt && debtClientSet.has(b.client_id) && !partialPaidClientSet.has(b.client_id)) pushLabel(labels, dDebt);

    // payment_overdue: client has overdue installment payment
    const dOverdue = defs.get('payment_overdue');
    if (dOverdue && overdueInstallClientSet.has(b.client_id)) pushLabel(labels, dOverdue);

    // birthday
    const dBirthdayF = defs.get('birthday');
    if (dBirthdayF) {
      const bd = birthDateByClient.get(b.client_id);
      if (bd) {
        const daysBefore = p(dBirthdayF, 'days_before', 5);
        const daysAfter  = p(dBirthdayF, 'days_after',  5);
        if (isBirthdayWindow(bd, daysBefore, daysAfter, b.booking_date)) pushLabel(labels, dBirthdayF);
      }
    }

    labels.sort((a, z) => a.sort - z.sort);
    result.set(b.id, labels);
  }

  return result;
}

// Mode (b): per-client "as of today" for client list (task 93b)
export async function batchAutoLabelsToday(
  clientIds: string[],
  extras?: Map<string, ClientExtraData>,
  branchId?: string,
): Promise<Map<string, AutoLabelResult[]>> {
  const result = new Map<string, AutoLabelResult[]>();
  for (const id of clientIds) result.set(id, []);
  if (clientIds.length === 0) return result;

  const defs = await loadDefs();
  if (defs.size === 0) return result;

  const now = nowUTC5();
  const todayIso = now.toISOString().slice(0, 10);
  const settingsQT = supabase.from('crm_settings').select('value').eq('key', 'kassa.installment_block_days');
  const { data: blockDaysRowT } = await (branchId ? (settingsQT as any).eq('branch_id', branchId) : settingsQT).maybeSingle();
  const installmentBlockDaysT = blockDaysRowT ? Number((blockDaysRowT as Record<string,unknown>).value ?? 3) : 3;
  const installmentCutoffT = new Date(Date.now() - installmentBlockDaysT * 86400_000).toISOString().slice(0, 10);

  const chunks = chunkArray(clientIds, 100);

  async function processChunk(chunk: string[]): Promise<void> {
    const [attendedData, histData] = await Promise.all([
      fetchAllPages<Record<string,unknown>>(
        (f, t) => supabase.from('crm_bookings').select('client_id,client_plan_id,starts_at')
          .eq('status', 'attended').in('client_id', chunk).range(f, t) as any,
        'today.bookings.attended'
      ),
      fetchAllPages<Record<string,unknown>>(
        (f, t) => supabase.from('crm_visit_history').select('client_id,visit_at')
          .eq('status', 'attended').in('client_id', chunk).range(f, t) as any,
        'today.visit_history'
      ),
    ]);

    const [plansRes, bodyClientsRes, payNeededRes, debtSalesResT, overdueInstallResT, clientsMainPlanRes, planSalesForPPResT] = await Promise.all([
      supabase.from('crm_client_plans')
        .select('id,client_id,plan_id,status,sessions_left,valid_until,extra_until,activated_at')
        .in('client_id', chunk).in('status', ['active', 'not_activated']),
      supabase.from('body_clients').select('id,crm_client_id,phone_digits')
        .in('crm_client_id', chunk).not('crm_client_id', 'is', null),
      supabase.from('crm_bookings')
        .select('client_id')
        .in('status', ['booked', 'confirmed'])
        .is('client_plan_id', null)
        .neq('kind', 'free')
        .gte('starts_at', todayIso)
        .in('client_id', chunk),
      supabase.from('crm_sales').select('client_id').gt('debt_amount', 0).in('client_id', chunk),
      supabase.from('crm_installments').select('client_id').in('status', ['pending', 'partial']).lt('due_date', installmentCutoffT).in('client_id', chunk),
      supabase.from('crm_clients').select('id,main_client_plan_id').in('id', chunk),
      supabase.from('crm_client_plans').select('client_id,sale_id')
        .in('client_id', chunk).in('status', ['active', 'not_activated', 'frozen']).not('sale_id', 'is', null),
    ]);

    if (plansRes.error) throw new Error(`[autoLabels] today.plans: ${plansRes.error.message}`);
    if (bodyClientsRes.error) throw new Error(`[autoLabels] today.bodyClients: ${bodyClientsRes.error.message}`);
    if (payNeededRes.error) throw new Error(`[autoLabels] today.payNeeded: ${payNeededRes.error.message}`);
    if (debtSalesResT.error) throw new Error(`[autoLabels] today.debtSales: ${debtSalesResT.error.message}`);
    if (overdueInstallResT.error) throw new Error(`[autoLabels] today.overdueInstall: ${overdueInstallResT.error.message}`);

    const visitsByClient = new Map<string, string[]>();
    for (const b of attendedData) {
      const cid = b.client_id as string;
      if (!visitsByClient.has(cid)) visitsByClient.set(cid, []);
      visitsByClient.get(cid)!.push(b.starts_at as string);
    }
    for (const v of histData) {
      const cid = v.client_id as string;
      if (!visitsByClient.has(cid)) visitsByClient.set(cid, []);
      visitsByClient.get(cid)!.push(v.visit_at as string);
    }

    const plansByClient = new Map<string, Record<string,unknown>[]>();
    for (const pl of (plansRes.data || []) as Record<string,unknown>[]) {
      const cid = pl.client_id as string;
      if (!plansByClient.has(cid)) plansByClient.set(cid, []);
      plansByClient.get(cid)!.push(pl);
    }

    const bodyClientByClient = new Map<string, Record<string,unknown>>();
    const bodyClientIds: string[] = [];
    const phoneDigitsList: string[] = [];
    for (const bc of (bodyClientsRes.data || []) as Record<string,unknown>[]) {
      if (!bc.crm_client_id) continue;
      bodyClientByClient.set(bc.crm_client_id as string, bc);
      bodyClientIds.push(bc.id as string);
      if (bc.phone_digits) phoneDigitsList.push(bc.phone_digits as string);
    }

    const payNeededSet = new Set<string>(
      ((payNeededRes.data || []) as Record<string,unknown>[]).map(r => r.client_id as string)
    );
    const debtClientSetT = new Set<string>(
      ((debtSalesResT.data || []) as Record<string,unknown>[]).map(r => r.client_id as string)
    );
    const overdueInstallClientSetT = new Set<string>(
      ((overdueInstallResT.data || []) as Record<string,unknown>[]).map(r => r.client_id as string)
    );

    const mainPlanIdByClient = new Map<string, string | null>();
    for (const c of ((clientsMainPlanRes as any).data || []) as Record<string,unknown>[]) {
      mainPlanIdByClient.set(c.id as string, (c.main_client_plan_id as string | null) ?? null);
    }

    const planSaleToClientT = new Map<string, string>();
    for (const r of ((planSalesForPPResT as any).data || []) as Record<string,unknown>[]) {
      if (r.sale_id) planSaleToClientT.set(r.sale_id as string, r.client_id as string);
    }
    const planSaleIdsT = [...planSaleToClientT.keys()];

    const clientPlanIds = [...new Set((plansRes.data || []).map((pl: Record<string,unknown>) => pl.plan_id as string).filter(Boolean))];

    const [inbodyRes, bodyMeasRes, crmPlansRes, debtPlanSalesResT] = await Promise.all([
      phoneDigitsList.length
        ? supabase.from('inbody_tests').select('phone_digits,tested_at,weight')
            .in('phone_digits', phoneDigitsList).order('tested_at', { ascending: false })
        : Promise.resolve({ data: [] as Record<string,unknown>[], error: null }),
      bodyClientIds.length
        ? supabase.from('body_measurements').select('client_id,measured_at')
            .in('client_id', bodyClientIds).order('measured_at', { ascending: false })
        : Promise.resolve({ data: [] as Record<string,unknown>[], error: null }),
      clientPlanIds.length
        ? supabase.from('crm_plans').select('id,validity_days').in('id', clientPlanIds)
        : Promise.resolve({ data: [] as Record<string,unknown>[], error: null }),
      planSaleIdsT.length
        ? supabase.from('crm_sales').select('id').in('id', planSaleIdsT).gt('debt_amount', 0)
        : Promise.resolve({ data: [] as Record<string,unknown>[], error: null }),
    ]);

    if (inbodyRes.error) throw new Error(`[autoLabels] today.inbody: ${inbodyRes.error.message}`);
    if (bodyMeasRes.error) throw new Error(`[autoLabels] today.bodyMeas: ${bodyMeasRes.error.message}`);
    if (crmPlansRes.error) throw new Error(`[autoLabels] today.crmPlans: ${crmPlansRes.error.message}`);

    const inbodyByPhone = new Map<string, { tested_at: string; weight: number | null }[]>();
    for (const t of (inbodyRes.data || []) as Record<string,unknown>[]) {
      const ph = t.phone_digits as string;
      if (!inbodyByPhone.has(ph)) inbodyByPhone.set(ph, []);
      inbodyByPhone.get(ph)!.push({ tested_at: t.tested_at as string, weight: t.weight as number | null });
    }
    const bodyMeasByBodyClient = new Map<string, string[]>();
    for (const m of (bodyMeasRes.data || []) as Record<string,unknown>[]) {
      const cid = m.client_id as string;
      if (!bodyMeasByBodyClient.has(cid)) bodyMeasByBodyClient.set(cid, []);
      bodyMeasByBodyClient.get(cid)!.push(m.measured_at as string);
    }
    const validityDaysById = new Map<string, number | null>();
    for (const pl of (crmPlansRes.data || []) as Record<string,unknown>[]) {
      validityDaysById.set(pl.id as string, (pl.validity_days as number | null) ?? null);
    }

    const partialPaidClientSetT = new Set<string>();
    for (const s of ((debtPlanSalesResT as any).data || []) as Record<string,unknown>[]) {
      const cid = planSaleToClientT.get(s.id as string);
      if (cid) partialPaidClientSetT.add(cid);
    }

    for (const clientId of chunk) {
      const labels: AutoLabelResult[] = [];
      const bodyClient  = bodyClientByClient.get(clientId);
      const bodyClId    = bodyClient?.id as string | undefined;
      const phoneDig    = bodyClient?.phone_digits as string | undefined;
      const clientPlans = plansByClient.get(clientId) || [];
      const visits      = visitsByClient.get(clientId) || [];

      const dNew = defs.get('new_client');
      if (dNew && visits.length < p(dNew, 'visits', 3)) pushLabel(labels, dNew);

      const dEnding = defs.get('plan_ending');
      if (dEnding && clientPlans.length > 0) {
        for (const plan of clientPlans) {
          const sessLeft = (plan.sessions_left as number | null) ?? null;
          let ending = sessLeft !== null && sessLeft <= p(dEnding, 'sessions', 2);
          if (!ending) {
            const expiry = (plan.extra_until ?? plan.valid_until) as string | null;
            if (expiry) ending = daysDiff(now, new Date(expiry + 'T00:00:00+05:00')) <= p(dEnding, 'days', 7);
          }
          if (ending) { pushLabel(labels, dEnding); break; }
        }
      }

      const dEnded = defs.get('plan_ended');
      if (dEnded && clientPlans.length > 0) {
        const hasUnlimitedT = clientPlans.some(pl => (pl.sessions_left as number | null) === null);
        const hasSessionsT  = clientPlans.some(pl => (pl.sessions_left as number | null) !== null && (pl.sessions_left as number) > 0);
        if (!hasUnlimitedT && !hasSessionsT) pushLabel(labels, dEnded);
      }

      const dNoVisits = defs.get('no_visits');
      if (dNoVisits && clientPlans.some(pl => pl.status === 'active')) {
        const lastTs = visits.length > 0 ? [...visits].sort().pop() : null;
        const daysAgo = lastTs ? daysDiff(new Date(lastTs), now) : Infinity;
        if (daysAgo > p(dNoVisits, 'days', 7)) pushLabel(labels, dNoVisits);
      }

      const dInbody = defs.get('measure_inbody');
      if (dInbody && bodyClient && phoneDig) {
        const tests = inbodyByPhone.get(phoneDig) || [];
        const need = tests.length === 0 || daysDiff(new Date(tests[0].tested_at), now) >= p(dInbody, 'days', 7);
        if (need) pushLabel(labels, dInbody);
      }

      const dBody = defs.get('measure_body');
      if (dBody && bodyClient && bodyClId && clientPlans.length > 0) {
        const hasLongPlan = clientPlans.some(cp => {
          const vd = cp.plan_id ? (validityDaysById.get(cp.plan_id as string) ?? null) : null;
          return vd !== null && vd >= p(dBody, 'min_plan_days', 31);
        });
        if (hasLongPlan) {
          const meas = bodyMeasByBodyClient.get(bodyClId) || [];
          const need = meas.length === 0 || daysDiff(new Date(meas[0]), now) >= p(dBody, 'days', 30);
          if (need) pushLabel(labels, dBody);
        }
      }

      const dPlateau = defs.get('weight_plateau');
      if (dPlateau && phoneDig) {
        const tests = inbodyByPhone.get(phoneDig) || [];
        if (tests.length >= 2 && tests[0].weight !== null && tests[1].weight !== null) {
          if (Math.abs(tests[0].weight - tests[1].weight) < p(dPlateau, 'kg', 0.3))
            pushLabel(labels, dPlateau);
        }
      }

      const dIrr = defs.get('irregular');
      if (dIrr) {
        const perWeek = p(dIrr, 'per_week', 2);
        const weeks   = p(dIrr, 'weeks', 2);
        const windowMs = weeks * 7 * 86_400_000;
        const hasOld = clientPlans.some(pl =>
          pl.status === 'active' && pl.activated_at &&
          daysDiff(new Date(pl.activated_at as string), now) >= weeks * 7
        );
        if (hasOld) {
          const windowStart = new Date(now.getTime() - windowMs).toISOString();
          const recentCount = visits.filter(ts => ts >= windowStart).length;
          if (recentCount < perWeek * weeks) pushLabel(labels, dIrr);
        }
      }

      const dIncompletePrfl = defs.get('incomplete_profile');
      if (dIncompletePrfl) {
        const extra = extras?.get(clientId);
        if (extra?.profile_complete === false) pushLabel(labels, dIncompletePrfl);
      }

      const dBirthday = defs.get('birthday');
      if (dBirthday) {
        const extra = extras?.get(clientId);
        const bd = extra?.birth_date;
        if (bd) {
          const daysBefore = p(dBirthday, 'days_before', 5);
          const daysAfter  = p(dBirthday, 'days_after',  5);
          if (isBirthdayWindow(bd, daysBefore, daysAfter, now.toISOString().slice(0, 10)))
            pushLabel(labels, dBirthday);
        }
      }

      const dPayNeeded = defs.get('payment_needed');
      if (dPayNeeded && payNeededSet.has(clientId)) pushLabel(labels, dPayNeeded);

      const dRenewal = defs.get('renewal_talk');
      if (dRenewal && clientPlans.length > 0) {
        // Use main plan if set; fall back to first active plan (null sessions_left = unlimited = skip)
        const mainPlanId = mainPlanIdByClient.get(clientId);
        const renewalPlan = mainPlanId
          ? clientPlans.find(pl => pl.id === mainPlanId)
          : (clientPlans.find(pl => pl.status === 'active') ?? clientPlans[0]);
        if (renewalPlan) {
          const sessLeft = renewalPlan.sessions_left as number | null;
          if (sessLeft !== null && sessLeft <= p(dRenewal, 'sessions_left', 4)) pushLabel(labels, dRenewal);
        }
      }

      const dWeightStuck = defs.get('weight_stuck');
      if (dWeightStuck && phoneDig) {
        const tests = inbodyByPhone.get(phoneDig) || [];
        if (tests.length >= 2 && tests[0].weight !== null && tests[1].weight !== null) {
          const diff = tests[1].weight - tests[0].weight;
          if (diff < p(dWeightStuck, 'grams', 300) / 1000) pushLabel(labels, dWeightStuck);
        }
      }

      const dInbodyDue = defs.get('inbody_due');
      if (dInbodyDue && phoneDig) {
        const tests = inbodyByPhone.get(phoneDig) || [];
        const need = tests.length === 0 || daysDiff(new Date(tests[0].tested_at), now) >= p(dInbodyDue, 'days', 7);
        if (need) pushLabel(labels, dInbodyDue);
      }

      const dBodyDue = defs.get('body_due');
      if (dBodyDue && bodyClId) {
        const meas = bodyMeasByBodyClient.get(bodyClId) || [];
        const need = meas.length === 0 || daysDiff(new Date(meas[0]), now) >= p(dBodyDue, 'days', 7);
        if (need) pushLabel(labels, dBodyDue);
      }

      const dRareVisits = defs.get('rare_visits');
      if (dRareVisits && clientPlans.some(cp => cp.status === 'active')) {
        const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
        const recentCount = visits.filter(ts => ts >= weekAgo).length;
        if (recentCount <= p(dRareVisits, 'per_week', 1)) pushLabel(labels, dRareVisits);
      }

      const dPartialPaidT = defs.get('partial_paid');
      if (dPartialPaidT && partialPaidClientSetT.has(clientId)) pushLabel(labels, dPartialPaidT);

      const dDebtT = defs.get('debt');
      if (dDebtT && debtClientSetT.has(clientId) && !partialPaidClientSetT.has(clientId)) pushLabel(labels, dDebtT);

      const dOverdueT = defs.get('payment_overdue');
      if (dOverdueT && overdueInstallClientSetT.has(clientId)) pushLabel(labels, dOverdueT);

      labels.sort((a, z) => a.sort - z.sort);
      result.set(clientId, labels);
    }
  }

  for (let i = 0; i < chunks.length; i += 4) {
    await Promise.all(chunks.slice(i, i + 4).map(processChunk));
  }

  return result;
}

// ── Label cache (crm_client_label_cache) ──────────────────────────────────────

async function writeLabelCacheBatch(entries: { client_id: string; codes: string[] }[]): Promise<void> {
  if (!entries.length) return;
  const now = new Date().toISOString();
  const rows = entries.map(e => ({ client_id: e.client_id, codes: e.codes, computed_at: now }));
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await (supabase.from('crm_client_label_cache') as any).upsert(rows.slice(i, i + 200), { onConflict: 'client_id' });
    if (error) console.error('[labelCache] write error:', error.message);
  }
}

export async function refreshLabelCacheForClient(clientId: string, branchId: string): Promise<void> {
  try {
    const labelMap = await batchAutoLabelsToday([clientId], undefined, branchId);
    const codes = (labelMap.get(clientId) ?? []).map(l => l.code);
    await writeLabelCacheBatch([{ client_id: clientId, codes }]);
  } catch (e) {
    console.error('[labelCache] single refresh error:', e);
  }
}

let _lastEmitLive = 0;
function maybeEmitLiveClients(): void {
  const now = Date.now();
  if (now - _lastEmitLive < 30_000) return;
  _lastEmitLive = now;
  emitLive({ topic: 'clients', action: 'labels_refreshed' });
}

export async function refreshLabelCacheFull(branchId: string): Promise<void> {
  const got = await acquireLock('label_cache_full', 900);
  if (!got) return;
  try {
    const { data: allRows } = await supabase.from('crm_clients').select('id').eq('is_deleted', false).eq('branch_id', branchId);
    const ids = ((allRows ?? []) as { id: string }[]).map(r => r.id);
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const labelMap = await batchAutoLabelsToday(chunk, undefined, branchId);
      const entries = chunk.map(id => ({ client_id: id, codes: (labelMap.get(id) ?? []).map(l => l.code) }));
      await writeLabelCacheBatch(entries);
    }
    maybeEmitLiveClients();
  } catch (e) {
    console.error('[labelCache] full refresh error:', e);
  } finally {
    await releaseLock('label_cache_full');
  }
}

let _lastFullRefresh = 0;
export function maybeRefreshLabelCache(branchId: string): void {
  if (Date.now() - _lastFullRefresh < 15 * 60_000) return;
  _lastFullRefresh = Date.now();
  refreshLabelCacheFull(branchId).catch(() => { _lastFullRefresh = 0; });
}
