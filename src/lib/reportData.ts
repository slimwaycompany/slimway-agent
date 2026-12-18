/**
 * reportData.ts — CRM-based data layer for all reports.
 * All endpoints check getReportSource() and either use this layer (CRM) or fall through to fitbase_*.
 */
import { supabase } from '../db/supabase';
import { FIRST_BRANCH_ID } from '../core/branch';

const YEK_MS = 5 * 3600_000;

function yekDate(ts: number): string {
  const d = new Date(ts + YEK_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}
function isoToYekDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : yekDate(d.getTime());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchAll(build: (off: number, lim: number) => any): Promise<Record<string, unknown>[]> {
  const PAGE = 1000;
  const all: Record<string, unknown>[] = [];
  let off = 0;
  while (true) {
    const { data, error } = await build(off, PAGE);
    if (error) throw new Error((error as { message: string }).message);
    if (!data?.length) break;
    all.push(...(data as Record<string, unknown>[]));
    if ((data as unknown[]).length < PAGE) break;
    off += PAGE;
  }
  return all;
}

// ── Report source ─────────────────────────────────────────────────────────────

let _srcCache: { v: 'crm'|'fitbase'; ts: number } | null = null;

export async function getReportSource(): Promise<'crm'|'fitbase'> {
  if (_srcCache && Date.now() - _srcCache.ts < 30_000) return _srcCache.v;
  try {
    const { data } = await supabase.from('crm_settings')
      .select('value').eq('branch_id', FIRST_BRANCH_ID /* ASTANA-ONLY */).eq('key', 'reports.source').maybeSingle();
    const v: 'crm'|'fitbase' = data?.value === 'fitbase' ? 'fitbase' : 'crm';
    _srcCache = { v, ts: Date.now() };
    return v;
  } catch { return 'crm'; }
}

export function invalidateReportSourceCache() { _srcCache = null; }

// ── Staff key (normalize fitbase_name ↔ display_name) ────────────────────────

export interface StaffKeyResult { key: string; label: string; fitbase_name: string | null }

let _staffKeyMap: Map<string, StaffKeyResult> | null = null;
let _staffKeyTs = 0;

export async function loadStaffKeyMap(): Promise<Map<string, StaffKeyResult>> {
  if (_staffKeyMap && Date.now() - _staffKeyTs < 60_000) return _staffKeyMap;
  const { data } = await supabase.from('fin_staff').select('fitbase_name,display_name').eq('branch_id', FIRST_BRANCH_ID /* ASTANA-ONLY */);
  const m = new Map<string, StaffKeyResult>();
  for (const row of (data ?? []) as Array<{ fitbase_name: string|null; display_name: string }>) {
    const key = row.fitbase_name || row.display_name;
    const r: StaffKeyResult = { key, label: row.display_name, fitbase_name: row.fitbase_name ?? null };
    if (row.fitbase_name) m.set(row.fitbase_name, r);
    m.set(row.display_name, r);
  }
  _staffKeyMap = m; _staffKeyTs = Date.now();
  return m;
}

export function staffKey(name: string | null, m: Map<string, StaffKeyResult>): StaffKeyResult | null {
  if (!name) return null;
  return m.get(name) ?? null;
}

export function invalidateStaffKeyCache() { _staffKeyMap = null; }

// ── CRM data types ────────────────────────────────────────────────────────────

export interface CrmSaleItem {
  id: string;
  item_type: string;    // 'plan'|'product'|'deposit'
  name: string | null;
  total: number;
  fitbase_contract_id: number | null;
}

export interface CrmSaleRow {
  id: string;
  date: string;              // YYYY-MM-DD in +05:00
  paid_at: string | null;
  amount: number;            // net (without deposit/bonus)
  cashier: string | null;
  manager: string | null;
  client_id: string | null;
  client_name: string | null;
  client_fitbase_id: number | null;
  items: CrmSaleItem[];
  source: string;
  fitbase_order_id: number | null;
}

export interface CrmRefundRow {
  id: string;
  date: string;
  amount: number;
  client_id: string | null;
  sale_id: string | null;
  original_cashier: string | null;
  created_at: string | null;
}

export interface CrmVisitRow {
  booking_id: string | null;
  client_id: string | null;
  client_fitbase_id: number | null;
  client_phone: string | null;
  client_name: string | null;
  status_str: string;
  status_num: number;    // 3=attended, 2=cancelled, 0=booked, 4=no_show
  is_trial: boolean;
  visit_date: string | null;
  visit_at: string | null;
  booked_at: string | null;
  device_name: string | null;
  trainer_name: string | null;
  booking_date: string | null;
  source: 'crm'|'fitbase';
}

// Lightweight trial visit row for funnel/cohort/peak use
export interface CrmTrialVisit {
  client_fitbase_id: number | null;
  client_phone: string | null;
  status_num: number;
  is_trial: boolean;
  booked_at: string | null;
  visit_at: string | null;
  visit_date: string | null;
}

// ContractRecord-compatible type for crmContractsByFbClient
export interface CrmContractRec {
  fitbase_id: number;
  client_fitbase_id: number;
  name: string | null;
  payment_date: string | null;
  end_date: string | null;
  status: string;
  price: number;
}

export interface CrmLeadRow {
  id: string;
  created_date: string;
  source: string | null;
  manager: string | null;
  client_id: string | null;
  client_fitbase_id: number | null;
  client_phone: string | null;
  client_name: string | null;
  stage_kind: string | null;
  stage_name: string | null;
  funnel_name: string | null;
  is_qualified: boolean;
}

// ── salesInRange ──────────────────────────────────────────────────────────────

export async function salesInRange(from: string, to: string, branchId: string = FIRST_BRANCH_ID): Promise<CrmSaleRow[]> {
  // Date filter: paid_at in +05:00 falls on [from, to]
  const fromUtc = new Date(`${from}T00:00:00+05:00`).toISOString();
  const toUtc   = new Date(`${to}T23:59:59+05:00`).toISOString();

  const { data: salesData, error } = await supabase
    .from('crm_sales')
    .select(`id, cashier, manager, client_id, paid_at, created_at, source, fitbase_order_id, fitbase_client_id,
             crm_sale_items(id, item_type, name, total, fitbase_contract_id),
             crm_sale_payments(payment_method_id, amount, crm_payment_methods(kind))`)
    .eq('branch_id', branchId)
    .eq('status', 'completed')
    .gte('paid_at', fromUtc)
    .lte('paid_at', toUtc);

  if (error) throw new Error(error.message);

  // Load client names + fitbase_client_id for sales with client_id
  const clientIds = [...new Set((salesData ?? []).map((s: Record<string,unknown>) => s.client_id as string).filter(Boolean))];
  const clientMap = new Map<string, { full_name: string; fitbase_client_id: number | null }>();
  if (clientIds.length > 0) {
    const CHUNK = 150;
    for (let i = 0; i < clientIds.length; i += CHUNK) {
      const { data: cd } = await supabase.from('crm_clients')
        .select('id,full_name,fitbase_client_id').in('id', clientIds.slice(i, i + CHUNK));
      for (const c of (cd ?? []) as Array<{ id: string; full_name: string; fitbase_client_id: number | null }>) {
        clientMap.set(c.id, { full_name: c.full_name, fitbase_client_id: c.fitbase_client_id });
      }
    }
  }

  const rows: CrmSaleRow[] = [];
  for (const s of (salesData ?? []) as Record<string,unknown>[]) {
    const paidAt = (s.paid_at ?? s.created_at) as string | null;
    const date = isoToYekDate(paidAt) ?? from;
    const items = ((s.crm_sale_items as Record<string,unknown>[]) ?? []).map(i => ({
      id: i.id as string,
      item_type: i.item_type as string,
      name: i.name as string | null,
      total: Number(i.total ?? 0),
      fitbase_contract_id: i.fitbase_contract_id != null ? Number(i.fitbase_contract_id) : null,
    }));
    const payments = ((s.crm_sale_payments as Record<string,unknown>[]) ?? []);
    // Net amount: sum of payments excluding deposit/bonus kinds
    const netAmount = payments
      .filter(p => {
        const kind = ((p.crm_payment_methods as Record<string,unknown>)?.kind as string) ?? '';
        return kind !== 'deposit' && kind !== 'bonus';
      })
      .reduce((acc, p) => acc + Number(p.amount ?? 0), 0);

    const clientInfo = s.client_id ? clientMap.get(s.client_id as string) : null;
    // fitbase_client_id: from crm_sales directly (SQL-145) or from client join
    const fbClientId = s.fitbase_client_id != null ? Number(s.fitbase_client_id)
      : (clientInfo?.fitbase_client_id ?? null);

    rows.push({
      id: s.id as string,
      date,
      paid_at: paidAt,
      amount: netAmount,
      cashier: s.cashier as string | null,
      manager: s.manager as string | null,
      client_id: s.client_id as string | null,
      client_name: clientInfo?.full_name ?? null,
      client_fitbase_id: fbClientId,
      items,
      source: s.source as string ?? 'crm',
      fitbase_order_id: s.fitbase_order_id != null ? Number(s.fitbase_order_id) : null,
    });
  }
  return rows;
}

// ── refundsInRange ────────────────────────────────────────────────────────────

export async function refundsInRange(from: string, to: string, branchId: string = FIRST_BRANCH_ID): Promise<CrmRefundRow[]> {
  const fromUtc = new Date(`${from}T00:00:00+05:00`).toISOString();
  const toUtc   = new Date(`${to}T23:59:59+05:00`).toISOString();

  const { data, error } = await supabase
    .from('crm_refunds')
    .select('id, sale_id, amount, created_at, crm_sales(cashier, client_id)')
    .eq('branch_id', branchId)
    .gte('created_at', fromUtc)
    .lte('created_at', toUtc);
  if (error) throw new Error(error.message);

  return ((data ?? []) as Record<string,unknown>[]).map(r => {
    const sale = r.crm_sales as Record<string,unknown> | null;
    return {
      id: r.id as string,
      date: isoToYekDate(r.created_at as string) ?? from,
      amount: Number(r.amount ?? 0),
      client_id: sale?.client_id as string | null ?? null,
      sale_id: r.sale_id as string | null,
      original_cashier: sale?.cashier as string | null ?? null,
      created_at: r.created_at as string | null,
    };
  });
}

// ── classifyCrmSale ───────────────────────────────────────────────────────────

export function classifyCrmSale(
  saleId: string,
  saleDate: string,
  clientId: string | null,
  saleItems: CrmSaleItem[],
  clientSales: CrmSaleRow[],           // all sales for this client (from salesInRange or historical)
  planEndByItemId: Map<string, string | null>, // crm_client_plans.valid_until keyed by crm_sale_items.id
): 'new'|'renewal'|'returned'|'goods' {
  const planItem = saleItems.find(i => i.item_type === 'plan' && i.total > 0 && !/(пробн)/i.test(i.name ?? ''));
  if (!planItem) return 'goods';
  if (!clientId) return 'new';

  const prevPlanSales = clientSales.filter(s =>
    s.id !== saleId && s.date < saleDate &&
    s.items.some(i => i.item_type === 'plan' && i.total > 0 && !/(пробн)/i.test(i.name ?? ''))
  );
  if (prevPlanSales.length === 0) return 'new';

  const latest = prevPlanSales.reduce((a, b) => a.date > b.date ? a : b);
  const latestPlanItem = latest.items.find(i => i.item_type === 'plan' && i.total > 0);
  const prevEnd = latestPlanItem ? (planEndByItemId.get(latestPlanItem.id) ?? null) : null;
  if (!prevEnd) return 'renewal';
  const days = Math.floor((new Date(saleDate).getTime() - new Date(prevEnd).getTime()) / 86400_000);
  return days <= 30 ? 'renewal' : 'returned';
}

// Load crm_client_plans.valid_until for a set of sale_item_ids
export async function loadPlanEnds(saleItemIds: string[]): Promise<Map<string, string | null>> {
  const m = new Map<string, string | null>();
  if (!saleItemIds.length) return m;
  const CHUNK = 150;
  for (let i = 0; i < saleItemIds.length; i += CHUNK) {
    const { data } = await supabase.from('crm_client_plans')
      .select('sale_item_id, valid_until')
      .in('sale_item_id', saleItemIds.slice(i, i + CHUNK));
    for (const p of (data ?? []) as Array<{ sale_item_id: string; valid_until: string | null }>) {
      m.set(p.sale_item_id, p.valid_until ?? null);
    }
  }
  return m;
}

// ── visitsInRange ─────────────────────────────────────────────────────────────

function mapStatusNum(s: string): number {
  if (s === 'attended')  return 3;
  if (s === 'cancelled') return 2;
  if (s === 'no_show')   return 4;
  return 0; // booked/confirmed
}

export async function visitsInRange(from: string, to: string, branchId: string = FIRST_BRANCH_ID): Promise<CrmVisitRow[]> {
  const rows: CrmVisitRow[] = [];

  // 1. crm_bookings
  const bkData = await fetchAll((off, lim) =>
    supabase.from('crm_bookings')
      .select('id, client_id, booking_date, starts_at, status, kind, fitbase_reg_id, device_id, created_at, crm_devices(name)')
      .eq('branch_id', branchId)
      .gte('booking_date', from).lte('booking_date', to)
      .range(off, off + lim - 1)
  );

  // Collect fitbase_reg_ids from bookings to exclude from history
  const bkRegIds = new Set(
    bkData.filter(b => b.fitbase_reg_id != null).map(b => Number(b.fitbase_reg_id))
  );

  // Load client info for bookings
  const bkClientIds = [...new Set(bkData.map(b => b.client_id as string).filter(Boolean))];
  const bkClientMap = new Map<string, { fitbase_client_id: number|null; phone: string|null; full_name: string }>();
  if (bkClientIds.length) {
    const CHUNK = 150;
    for (let i = 0; i < bkClientIds.length; i += CHUNK) {
      const { data: cd } = await supabase.from('crm_clients')
        .select('id,fitbase_client_id,phone,full_name').in('id', bkClientIds.slice(i, i + CHUNK));
      for (const c of (cd ?? []) as Array<{id:string;fitbase_client_id:number|null;phone:string|null;full_name:string}>) {
        bkClientMap.set(c.id, { fitbase_client_id: c.fitbase_client_id, phone: c.phone, full_name: c.full_name });
      }
    }
  }

  for (const b of bkData) {
    const clientInfo = b.client_id ? bkClientMap.get(b.client_id as string) : null;
    const deviceName = (b.crm_devices as Record<string,unknown>|null)?.name as string|null ?? null;
    const visitDate = b.booking_date as string | null;
    rows.push({
      booking_id: b.id as string,
      client_id: b.client_id as string | null,
      client_fitbase_id: clientInfo?.fitbase_client_id ?? null,
      client_phone: clientInfo?.phone ?? null,
      client_name: clientInfo?.full_name ?? null,
      status_str: b.status as string ?? 'booked',
      status_num: mapStatusNum(b.status as string ?? 'booked'),
      is_trial: b.kind === 'free',
      visit_date: visitDate,
      visit_at: b.starts_at as string | null,
      booked_at: b.created_at as string | null,
      device_name: deviceName,
      trainer_name: null,
      booking_date: visitDate,
      source: 'crm',
    });
  }

  // 2. crm_visit_history (excluding those already in bookings via fitbase_reg_id)
  const histData = await fetchAll((off, lim) => {
    const q = supabase.from('crm_visit_history')
      .select('client_id, client_fitbase_id, fitbase_reg_id, status, visit_at, starts_at, is_trial, device_name, trainer_name, client_name, branch_id, training_name, booked_at')
      .eq('branch_id', branchId)
      .range(off, off + lim - 1);
    // date filter via visit_at (timestamp)
    return q.gte('visit_at', new Date(`${from}T00:00:00+05:00`).toISOString())
            .lte('visit_at', new Date(`${to}T23:59:59+05:00`).toISOString());
  });

  // Load client phones for history rows
  const histClientIds = [...new Set(histData.map(h => h.client_id as string).filter(Boolean))];
  const histClientMap = new Map<string, { phone: string|null; fitbase_client_id: number|null }>();
  if (histClientIds.length) {
    const CHUNK = 150;
    for (let i = 0; i < histClientIds.length; i += CHUNK) {
      const { data: cd } = await supabase.from('crm_clients')
        .select('id,phone,fitbase_client_id').in('id', histClientIds.slice(i, i + CHUNK));
      for (const c of (cd ?? []) as Array<{id:string;phone:string|null;fitbase_client_id:number|null}>) {
        histClientMap.set(c.id, { phone: c.phone, fitbase_client_id: c.fitbase_client_id });
      }
    }
  }

  for (const h of histData) {
    const regId = h.fitbase_reg_id != null ? Number(h.fitbase_reg_id) : null;
    if (regId != null && bkRegIds.has(regId)) continue; // covered by booking
    const clientInfo = h.client_id ? histClientMap.get(h.client_id as string) : null;
    const fbClientId = h.client_fitbase_id != null ? Number(h.client_fitbase_id)
      : (clientInfo?.fitbase_client_id ?? null);
    const visitAt = (h.starts_at ?? h.visit_at) as string | null;
    const visitDate = isoToYekDate(visitAt);
    rows.push({
      booking_id: null,
      client_id: h.client_id as string | null,
      client_fitbase_id: fbClientId,
      client_phone: clientInfo?.phone ?? null,
      client_name: h.client_name as string | null,
      status_str: h.status as string ?? 'booked',
      status_num: mapStatusNum(h.status as string ?? 'booked'),
      is_trial: Boolean(h.is_trial),
      visit_date: visitDate,
      visit_at: visitAt,
      booked_at: h.booked_at as string | null,
      device_name: h.device_name as string | null,
      trainer_name: h.trainer_name as string | null,
      booking_date: visitDate,
      source: 'fitbase',
    });
  }

  return rows;
}

// ── leadsInRange ──────────────────────────────────────────────────────────────

export async function leadsInRange(from: string, to: string, branchId: string = FIRST_BRANCH_ID): Promise<CrmLeadRow[]> {
  // Date filter: coalesce(fb_created_at, created_at) in +05:00 falls on [from, to]
  const fromUtc = new Date(`${from}T00:00:00+05:00`).toISOString();
  const toUtc   = new Date(`${to}T23:59:59+05:00`).toISOString();

  const { data, error } = await supabase
    .from('crm_leads')
    .select(`id, fitbase_id, created_at, fb_created_at, ad_source_id, manager_user_id, fitbase_manager_name,
             fitbase_client_id, client_id, phone, is_duplicate,
             crm_ad_sources(name),
             app_users(display_name),
             crm_funnel_stages!stage_id(name, kind, crm_funnels!funnel_id(name))`)
    .eq('branch_id', branchId)
    .eq('is_duplicate', false)
    .gte('fb_created_at', fromUtc)
    .lte('fb_created_at', toUtc);

  // Also get leads without fb_created_at in range (created_at fallback)
  // We do a union approach: also fetch created_at-based leads missing fb_created_at
  if (error) throw new Error(error.message);

  const { data: data2 } = await supabase
    .from('crm_leads')
    .select(`id, fitbase_id, created_at, fb_created_at, ad_source_id, manager_user_id, fitbase_manager_name,
             fitbase_client_id, client_id, phone, is_duplicate,
             crm_ad_sources(name),
             app_users(display_name),
             crm_funnel_stages!stage_id(name, kind, crm_funnels!funnel_id(name))`)
    .eq('branch_id', branchId)
    .eq('is_duplicate', false)
    .is('fb_created_at', null)
    .gte('created_at', fromUtc)
    .lte('created_at', toUtc);

  const all = [...(data ?? []), ...(data2 ?? [])] as Record<string,unknown>[];
  const seen = new Set<string>();

  return all
    .filter(l => { const dup = seen.has(l.id as string); seen.add(l.id as string); return !dup; })
    .map(l => {
      const dateTs = l.fb_created_at ? new Date(l.fb_created_at as string).getTime()
        : new Date(l.created_at as string).getTime();
      const created_date = yekDate(dateTs);
      const stage = l.crm_funnel_stages as Record<string,unknown>|null;
      const funnel = (stage?.crm_funnels as Record<string,unknown>|null)?.name as string|null;
      const manager = (l.app_users as Record<string,unknown>|null)?.display_name as string|null
        ?? l.fitbase_manager_name as string|null;
      const source = (l.crm_ad_sources as Record<string,unknown>|null)?.name as string|null;
      const fbClientId = l.fitbase_client_id != null ? Number(l.fitbase_client_id) : null;
      return {
        id: l.id as string,
        created_date,
        source,
        manager,
        client_id: l.client_id as string|null,
        client_fitbase_id: fbClientId,
        client_phone: l.phone as string|null,
        client_name: null,
        stage_kind: stage?.kind as string|null,
        stage_name: stage?.name as string|null,
        funnel_name: funnel,
        is_qualified: (l.client_id != null) || (fbClientId != null),
      };
    });
}

// ── clientLeadMap ─────────────────────────────────────────────────────────────

export interface LeadInfo { source: string|null; manager: string|null }

export interface ClientLeadMap {
  byId:    Map<string, LeadInfo>;   // keyed by crm_clients.id UUID
  byFbId:  Map<number, LeadInfo>;   // keyed by fitbase_client_id
  byPhone: Map<string, LeadInfo>;   // keyed by last 10 digits of phone
}

function digitsOnly(p: string|null): string|null {
  if (!p) return null;
  const d = p.replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}

// ── crmAllTrialVisits ─────────────────────────────────────────────────────────
// All trial visits (no date filter) for funnel/cohort matching
export async function crmAllTrialVisits(branchId: string = FIRST_BRANCH_ID): Promise<CrmTrialVisit[]> {
  const bkData = await fetchAll((off, lim) =>
    supabase.from('crm_bookings')
      .select('client_id, booking_date, starts_at, status, created_at, fitbase_reg_id')
      .eq('branch_id', branchId).eq('kind', 'free')
      .range(off, off + lim - 1)
  );
  const bkRegIds = new Set(bkData.filter(b => b.fitbase_reg_id != null).map(b => Number(b.fitbase_reg_id)));
  const bkClientIds = [...new Set(bkData.map(b => b.client_id as string).filter(Boolean))];
  const bkCMap = new Map<string, { fitbase_client_id: number|null; phone: string|null }>();
  if (bkClientIds.length) {
    const CHUNK = 150;
    for (let i = 0; i < bkClientIds.length; i += CHUNK) {
      const { data } = await supabase.from('crm_clients').select('id,fitbase_client_id,phone').in('id', bkClientIds.slice(i, i + CHUNK));
      for (const c of (data ?? []) as Array<{ id: string; fitbase_client_id: number|null; phone: string|null }>) bkCMap.set(c.id, { fitbase_client_id: c.fitbase_client_id, phone: c.phone });
    }
  }
  const rows: CrmTrialVisit[] = bkData.map(b => {
    const ci = b.client_id ? bkCMap.get(b.client_id as string) : null;
    return { client_fitbase_id: ci?.fitbase_client_id ?? null, client_phone: ci?.phone ?? null, status_num: mapStatusNum(b.status as string ?? 'booked'), is_trial: true, booked_at: b.created_at as string|null, visit_at: b.starts_at as string|null, visit_date: b.booking_date as string|null };
  });

  const histData = await fetchAll((off, lim) =>
    supabase.from('crm_visit_history')
      .select('client_id, client_fitbase_id, fitbase_reg_id, status, visit_at, starts_at, booked_at')
      .eq('branch_id', branchId).eq('is_trial', true)
      .range(off, off + lim - 1)
  );
  const histClientIds = [...new Set(histData.map(h => h.client_id as string).filter(Boolean))];
  const hCMap = new Map<string, { fitbase_client_id: number|null; phone: string|null }>();
  if (histClientIds.length) {
    const CHUNK = 150;
    for (let i = 0; i < histClientIds.length; i += CHUNK) {
      const { data } = await supabase.from('crm_clients').select('id,fitbase_client_id,phone').in('id', histClientIds.slice(i, i + CHUNK));
      for (const c of (data ?? []) as Array<{ id: string; fitbase_client_id: number|null; phone: string|null }>) hCMap.set(c.id, { fitbase_client_id: c.fitbase_client_id, phone: c.phone });
    }
  }
  for (const h of histData) {
    const regId = h.fitbase_reg_id != null ? Number(h.fitbase_reg_id) : null;
    if (regId != null && bkRegIds.has(regId)) continue;
    const ci = h.client_id ? hCMap.get(h.client_id as string) : null;
    const fbCid = h.client_fitbase_id != null ? Number(h.client_fitbase_id) : (ci?.fitbase_client_id ?? null);
    const visitAt = (h.starts_at ?? h.visit_at) as string|null;
    rows.push({ client_fitbase_id: fbCid, client_phone: ci?.phone ?? null, status_num: mapStatusNum(h.status as string ?? 'booked'), is_trial: true, booked_at: h.booked_at as string|null, visit_at: visitAt, visit_date: isoToYekDate(visitAt) });
  }
  return rows;
}

// ── crmContractsByFbClient ────────────────────────────────────────────────────
// CRM-based lookup for classifyPurchase: plan items from crm_client_plans keyed by fitbase_client_id
export async function crmContractsByFbClient(fbClientIds: number[]): Promise<Map<number, CrmContractRec[]>> {
  const m = new Map<number, CrmContractRec[]>();
  if (!fbClientIds.length) return m;
  const CHUNK = 150;
  type SInfo = { fitbase_client_id: number; paid_at: string|null };
  const saleMap = new Map<string, SInfo>();
  for (let i = 0; i < fbClientIds.length; i += CHUNK) {
    const { data } = await supabase.from('crm_sales').select('id, fitbase_client_id, paid_at')
      .in('fitbase_client_id', fbClientIds.slice(i, i + CHUNK)).eq('status', 'completed');
    for (const s of (data ?? []) as Array<{ id: string } & SInfo>) saleMap.set(s.id, { fitbase_client_id: Number(s.fitbase_client_id), paid_at: s.paid_at });
  }
  const saleIds = [...saleMap.keys()];
  if (!saleIds.length) return m;
  type IInfo = { id: string; name: string|null; total: number; fitbase_contract_id: number|null; sale_id: string };
  const items: IInfo[] = [];
  for (let i = 0; i < saleIds.length; i += CHUNK) {
    const { data } = await supabase.from('crm_sale_items').select('id, name, total, fitbase_contract_id, sale_id')
      .in('sale_id', saleIds.slice(i, i + CHUNK)).eq('item_type', 'plan');
    items.push(...((data ?? []) as IInfo[]));
  }
  if (!items.length) return m;
  const planEnds = new Map<string, { valid_until: string|null; status: string|null }>();
  for (let i = 0; i < items.length; i += CHUNK) {
    const { data } = await supabase.from('crm_client_plans').select('sale_item_id, valid_until, status')
      .in('sale_item_id', items.slice(i, i + CHUNK).map(it => it.id));
    for (const p of (data ?? []) as Array<{ sale_item_id: string; valid_until: string|null; status: string|null }>) planEnds.set(p.sale_item_id, { valid_until: p.valid_until ?? null, status: p.status ?? null });
  }
  for (const item of items) {
    const sale = saleMap.get(item.sale_id);
    if (!sale) continue;
    const fbCid = sale.fitbase_client_id;
    const pe = planEnds.get(item.id);
    const payDate = sale.paid_at ? new Date(new Date(sale.paid_at).getTime() + YEK_MS).toISOString().slice(0, 10) : null;
    if (!m.has(fbCid)) m.set(fbCid, []);
    m.get(fbCid)!.push({ fitbase_id: item.fitbase_contract_id ?? 0, client_fitbase_id: fbCid, name: item.name, payment_date: payDate, end_date: pe?.valid_until ?? null, status: pe?.status ?? 'active', price: Number(item.total) });
  }
  return m;
}

// ── crmRevByDate ──────────────────────────────────────────────────────────────
// Revenue breakdown by date for fin.ts charts
export async function crmRevByDate(from: string, to: string, branchId: string = FIRST_BRANCH_ID): Promise<Map<string, { contracts: number; goods: number }>> {
  const [sales, refunds] = await Promise.all([salesInRange(from, to, branchId), refundsInRange(from, to, branchId)]);
  const m = new Map<string, { contracts: number; goods: number }>();
  const getDay = (d: string) => { if (!m.has(d)) m.set(d, { contracts: 0, goods: 0 }); return m.get(d)!; };
  for (const s of sales) {
    const r = getDay(s.date);
    for (const item of s.items) {
      if (item.item_type === 'plan') r.contracts += item.total;
      else if (item.item_type === 'product') r.goods += item.total;
    }
  }
  for (const ref of refunds) getDay(ref.date).contracts -= ref.amount;
  return m;
}

export async function clientLeadMap(branchId: string = FIRST_BRANCH_ID): Promise<ClientLeadMap> {
  // Load all crm_leads (ascending = last write wins) with client info
  const leads = await fetchAll((off, lim) =>
    supabase.from('crm_leads')
      .select('client_id, fitbase_client_id, phone, ad_source_id, manager_user_id, fitbase_manager_name, crm_ad_sources(name), app_users(display_name)')
      .eq('branch_id', branchId).eq('is_duplicate', false)
      .order('created_at', { ascending: true }).range(off, off + lim - 1)
  );

  const byId    = new Map<string, LeadInfo>();
  const byFbId  = new Map<number, LeadInfo>();
  const byPhone = new Map<string, LeadInfo>();

  for (const l of leads) {
    const manager = (l.app_users as Record<string,unknown>|null)?.display_name as string|null
      ?? l.fitbase_manager_name as string|null;
    const source = (l.crm_ad_sources as Record<string,unknown>|null)?.name as string|null;
    const info: LeadInfo = { source, manager };
    if (l.client_id) byId.set(l.client_id as string, info);
    if (l.fitbase_client_id != null) byFbId.set(Number(l.fitbase_client_id), info);
    const ph = digitsOnly(l.phone as string|null);
    if (ph) byPhone.set(ph, info);
  }

  return { byId, byFbId, byPhone };
}
