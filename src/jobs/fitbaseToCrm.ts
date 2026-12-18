import { supabase } from '../db/supabase';
import { isTrialServiceName } from '../config';
import { FIRST_BRANCH_ID } from '../core/branch';

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: Fitbase-to-CRM sync

function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = String(raw).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 11 && d[0] === '7') return d;
  if (d.length === 10) return '7' + d;
  return null;
}

function mapToVisitStatus(n: number): string {
  if (n === 0 || n === 1) return 'booked';
  if (n === 2) return 'cancelled';
  if (n === 3) return 'attended';
  if (n === 4) return 'no_show';
  return 'booked';
}

export interface FitbaseToCrmResult {
  clients_created: number;
  clients_linked: number;
  visits_upserted: number;
  booking_statuses_updated: number;
  sales_linked: number;
  leads_linked: number;
  errors: string[];
}

// 1.1 New Fitbase clients → crm_clients (idempotent, by fitbase_client_id; phone link for unmatched)
export async function mirrorClients(): Promise<Pick<FitbaseToCrmResult, 'clients_created'|'clients_linked'|'errors'>> {
  let clients_created = 0, clients_linked = 0;
  const errors: string[] = [];
  try {
    const PAGE = 1000;
    const cache: Array<{ fitbase_client_id: number; name: string | null; phone: string | null }> = [];
    for (let off = 0; ; off += PAGE) {
      const { data, error } = await supabase.from('fitbase_clients_cache')
        .select('fitbase_client_id,name,phone').range(off, off + PAGE - 1);
      if (error) throw new Error(error.message);
      if (!data?.length) break;
      cache.push(...(data as typeof cache));
      if (data.length < PAGE) break;
    }

    const existing: Array<{ id: string; fitbase_client_id: number | null; phone: string | null }> = [];
    for (let off = 0; ; off += PAGE) {
      const { data, error } = await supabase.from('crm_clients')
        .select('id,fitbase_client_id,phone').eq('is_deleted', false).range(off, off + PAGE - 1);
      if (error) throw new Error(error.message);
      if (!data?.length) break;
      existing.push(...(data as typeof existing));
      if (data.length < PAGE) break;
    }

    const byFitId = new Map<number, string>();
    const byPhone = new Map<string, { id: string; has_fit: boolean }>();
    for (const c of existing) {
      if (c.fitbase_client_id != null) byFitId.set(c.fitbase_client_id, c.id);
      const ph = normalizePhone(c.phone);
      if (ph) byPhone.set(ph, { id: c.id, has_fit: c.fitbase_client_id != null });
    }

    const toInsert: Record<string, unknown>[] = [];
    const usedPhones = new Set(byPhone.keys());

    for (const c of cache) {
      const fitId = Number(c.fitbase_client_id);
      if (!fitId || byFitId.has(fitId)) continue;
      const rawName = String(c.name ?? '').trim();
      if (!rawName) continue;
      const phone = normalizePhone(c.phone);
      if (phone && byPhone.has(phone)) {
        const ex = byPhone.get(phone)!;
        if (!ex.has_fit) {
          const { error } = await supabase.from('crm_clients').update({ fitbase_client_id: fitId }).eq('id', ex.id);
          if (error) { errors.push(`link ph ${phone}: ${error.message}`); continue; }
          byFitId.set(fitId, ex.id);
          ex.has_fit = true;
          clients_linked++;
        }
        continue;
      }
      toInsert.push({ branch_id: BRANCH_ID, full_name: rawName, phone, fitbase_client_id: fitId, source: 'fitbase_import', status: 'active', is_deleted: false, profile_complete: false, created_by: 'fitbase_sync' });
      if (phone) usedPhones.add(phone);
    }

    for (let i = 0; i < toInsert.length; i += 100) {
      const { data: ins, error } = await supabase.from('crm_clients').insert(toInsert.slice(i, i + 100)).select('id');
      if (error) errors.push(`insert: ${error.message}`);
      else clients_created += (ins ?? []).length;
    }
  } catch (e) { errors.push(String(e)); }
  return { clients_created, clients_linked, errors };
}

// 1.2 Link crm_sales.client_id by fitbase_client_id
export async function mirrorSalesLinks(): Promise<Pick<FitbaseToCrmResult, 'sales_linked'|'errors'>> {
  let sales_linked = 0;
  const errors: string[] = [];
  try {
    let off = 0;
    while (true) {
      const { data: unlinked, error } = await supabase.from('crm_sales')
        .select('id,fitbase_client_id').is('client_id', null).not('fitbase_client_id', 'is', null)
        .range(off, off + 999);
      if (error) throw new Error(error.message);
      if (!unlinked?.length) break;

      const fbIds = [...new Set((unlinked as Array<{ fitbase_client_id: number }>).map(s => s.fitbase_client_id))];
      const clientMap = new Map<number, string>();
      const CHUNK = 150;
      for (let i = 0; i < fbIds.length; i += CHUNK) {
        const { data: cd } = await supabase.from('crm_clients')
          .select('id,fitbase_client_id').in('fitbase_client_id', fbIds.slice(i, i + CHUNK)).eq('is_deleted', false);
        for (const c of (cd ?? []) as Array<{ id: string; fitbase_client_id: number }>) clientMap.set(c.fitbase_client_id, c.id);
      }

      for (const sale of unlinked as Array<{ id: string; fitbase_client_id: number }>) {
        const clientId = clientMap.get(sale.fitbase_client_id);
        if (!clientId) continue;
        const { error: ue } = await supabase.from('crm_sales').update({ client_id: clientId }).eq('id', sale.id);
        if (ue) { errors.push(`sale ${sale.id}: ${ue.message}`); continue; }
        sales_linked++;
      }

      if (unlinked.length < 1000) break;
      off += 1000;
    }
  } catch (e) { errors.push(String(e)); }
  return { sales_linked, errors };
}

// 1.3 fitbase_visits → crm_visit_history (upsert by fitbase_reg_id)
export async function mirrorVisits(fullScan = false): Promise<Pick<FitbaseToCrmResult, 'visits_upserted'|'booking_statuses_updated'|'errors'>> {
  let visits_upserted = 0, booking_statuses_updated = 0;
  const errors: string[] = [];
  try {
    const PAGE = 1000;
    const fbVisits: Record<string, unknown>[] = [];
    for (let off = 0; ; off += PAGE) {
      const q = supabase.from('fitbase_visits')
        .select('fitbase_id,client_fitbase_id,client_name,is_trial,booked_at,visit_at,visit_date,status,service,manager,resource,abonement')
        .range(off, off + PAGE - 1);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      if (!data?.length) break;
      fbVisits.push(...data);
      if (data.length < PAGE) break;
    }
    if (!fbVisits.length) return { visits_upserted, booking_statuses_updated, errors };

    // Load crm_bookings by fitbase_reg_id
    const bookingByRegId = new Map<number, string>();
    const { data: bkData } = await supabase.from('crm_bookings').select('fitbase_reg_id,status').not('fitbase_reg_id', 'is', null);
    for (const b of (bkData ?? []) as Array<{ fitbase_reg_id: number; status: string }>) bookingByRegId.set(b.fitbase_reg_id, b.status);

    // Build fitbase_client_id → crm_clients.id map
    const fbIds = [...new Set(fbVisits.map(v => v.client_fitbase_id as number).filter(Boolean))];
    const clientMap = new Map<number, string>();
    const CHUNK = 150;
    for (let i = 0; i < fbIds.length; i += CHUNK) {
      const { data: cd } = await supabase.from('crm_clients').select('id,fitbase_client_id').in('fitbase_client_id', fbIds.slice(i, i + CHUNK));
      for (const c of (cd ?? []) as Array<{ id: string; fitbase_client_id: number }>) clientMap.set(c.fitbase_client_id, c.id);
    }

    const toUpsert: Record<string, unknown>[] = [];
    const bookingStatusUpdates: Array<{ regId: number; status: string }> = [];

    for (const v of fbVisits) {
      const regId = Number(v.fitbase_id);
      const statusNum = v.status != null ? Number(v.status) : 0;
      const statusStr = mapToVisitStatus(statusNum);
      const fbClientId = v.client_fitbase_id != null ? Number(v.client_fitbase_id) : null;
      const clientId = fbClientId != null ? (clientMap.get(fbClientId) ?? null) : null;

      if (bookingByRegId.has(regId)) {
        if (bookingByRegId.get(regId) === 'booked' && statusStr !== 'booked') {
          bookingStatusUpdates.push({ regId, status: statusStr });
        }
        continue;
      }

      const isTrial = Boolean(v.is_trial) || isTrialServiceName(v.service as string | null) || isTrialServiceName(v.abonement as string | null);
      toUpsert.push({
        fitbase_reg_id: regId,
        client_id: clientId,
        client_fitbase_id: fbClientId,
        client_name: v.client_name as string | null,
        status: statusStr,
        visit_at: v.visit_at as string | null,
        starts_at: v.visit_at as string | null,
        training_name: v.service as string | null,
        is_trial: isTrial,
        booked_at: v.booked_at as string | null,
        abonement: v.abonement as string | null,
        device_name: v.resource as string | null,
        trainer_name: v.manager as string | null,
        source: 'fitbase',
        branch_id: BRANCH_ID,
      });
    }

    for (let i = 0; i < toUpsert.length; i += 100) {
      const { error } = await supabase.from('crm_visit_history').upsert(toUpsert.slice(i, i + 100), { onConflict: 'fitbase_reg_id' });
      if (error) { errors.push(`history upsert: ${error.message}`); continue; }
      visits_upserted += toUpsert.slice(i, i + 100).length;
    }

    for (const bu of bookingStatusUpdates) {
      const { error } = await supabase.from('crm_bookings').update({ status: bu.status }).eq('fitbase_reg_id', bu.regId).eq('status', 'booked');
      if (!error) booking_statuses_updated++;
    }
  } catch (e) { errors.push(String(e)); }
  return { visits_upserted, booking_statuses_updated, errors };
}

// 1.4 Link crm_leads.client_id by fitbase_client_id
export async function linkLeadClients(): Promise<Pick<FitbaseToCrmResult, 'leads_linked'|'errors'>> {
  let leads_linked = 0;
  const errors: string[] = [];
  try {
    const { data: unlinked, error } = await supabase.from('crm_leads')
      .select('id,fitbase_client_id').is('client_id', null).not('fitbase_client_id', 'is', null).limit(1000);
    if (error) throw new Error(error.message);
    if (!unlinked?.length) return { leads_linked, errors };

    const fbIds = [...new Set((unlinked as Array<{ fitbase_client_id: number }>).map(l => l.fitbase_client_id))];
    const clientMap = new Map<number, string>();
    const CHUNK = 150;
    for (let i = 0; i < fbIds.length; i += CHUNK) {
      const { data: cd } = await supabase.from('crm_clients').select('id,fitbase_client_id').in('fitbase_client_id', fbIds.slice(i, i + CHUNK));
      for (const c of (cd ?? []) as Array<{ id: string; fitbase_client_id: number }>) clientMap.set(c.fitbase_client_id, c.id);
    }

    for (const lead of unlinked as Array<{ id: string; fitbase_client_id: number }>) {
      const clientId = clientMap.get(lead.fitbase_client_id);
      if (!clientId) continue;
      const { error: ue } = await supabase.from('crm_leads').update({ client_id: clientId }).eq('id', lead.id);
      if (ue) { errors.push(`lead ${lead.id}: ${ue.message}`); continue; }
      leads_linked++;
    }
  } catch (e) { errors.push(String(e)); }
  return { leads_linked, errors };
}

export async function runFitbaseToCrm(): Promise<FitbaseToCrmResult> {
  const result: FitbaseToCrmResult = { clients_created: 0, clients_linked: 0, visits_upserted: 0, booking_statuses_updated: 0, sales_linked: 0, leads_linked: 0, errors: [] };
  const push = (e: string[]) => { result.errors.push(...e); };

  const r1 = await mirrorClients();
  result.clients_created = r1.clients_created; result.clients_linked = r1.clients_linked; push(r1.errors);

  const r2 = await mirrorVisits();
  result.visits_upserted = r2.visits_upserted; result.booking_statuses_updated = r2.booking_statuses_updated; push(r2.errors);

  const r3 = await linkLeadClients();
  result.leads_linked = r3.leads_linked; push(r3.errors);

  const r4 = await mirrorSalesLinks();
  result.sales_linked = r4.sales_linked; push(r4.errors);

  try {
    await supabase.from('sync_state').upsert({ key: 'fitbase_to_crm_last', value: JSON.stringify({ at: new Date().toISOString(), clients_created: result.clients_created, clients_linked: result.clients_linked, visits_upserted: result.visits_upserted, sales_linked: result.sales_linked, leads_linked: result.leads_linked, errors: result.errors.length }) }, { onConflict: 'key' });
  } catch {}
  return result;
}
