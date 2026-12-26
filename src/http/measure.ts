import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms, requirePerm } from './auth';
import { tvNotify } from './tv';
import { addClientNote, paginateGet, rawGet, FITBASE_PAGE_SIZE } from './fitbase';
import { fetchAll } from './metrics';
import { FIRST_BRANCH_ID, getActiveBranchId, checkSql176, checkSql178 } from '../core/branch';
import { refreshLabelCacheForClient } from '../core/clientAutoLabels';
import { buildOrParts } from '../lib/phoneSearch';

const CIRC_FIELDS = ['neck','chest','arm_l','arm_r','waist','belly','glutes','thigh_l','thigh_r','shin_l','shin_r'] as const;

export async function getOrCreateShareToken(clientId: string): Promise<string | null> {
  const { data: c } = await supabase.from('body_clients').select('share_token').eq('id', clientId).single();
  if (!c) return null;
  let token = c.share_token as string | null;
  if (!token) {
    token = crypto.randomBytes(18).toString('base64url');
    const { error } = await supabase.from('body_clients').update({ share_token: token }).eq('id', clientId);
    if (error) return null;
  }
  return token;
}

function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 11 && d[0] === '7') return '+' + d;
  return null;
}

// Yekaterinburg = UTC+5
function yekDay(iso: string): string {
  return new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString().slice(0, 10);
}
function todayYek(): string { return yekDay(new Date().toISOString()); }
function isSameDayYek(a: string, b: string): boolean { return yekDay(a) === yekDay(b); }

function validateMeasurement(body: Record<string, unknown>): { ok: true; data: Record<string, number | null> } | { ok: false; error: string } {
  const out: Record<string, number | null> = {};
  const w = body.weight;
  if (w !== undefined && w !== null && w !== '') {
    const n = Number(String(w).replace(',', '.'));
    if (isNaN(n) || n < 30 || n > 250) return { ok: false, error: 'Вес: от 30 до 250 кг' };
    out.weight = Math.round(n * 10) / 10;
  } else {
    out.weight = null;
  }
  for (const f of CIRC_FIELDS) {
    const v = String((body as Record<string, unknown>)[f] ?? '').replace(',', '.');
    const n = Number(v);
    if (isNaN(n) || n < 10 || n > 200) return { ok: false, error: `${f}: введите значение от 10 до 200 см` };
    out[f] = Math.round(n * 10) / 10;
  }
  return { ok: true, data: out };
}

type Meas = Record<string, unknown>;

function fmtDiff(d: number): string {
  return (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(1);
}

function buildFitbaseComment(m: Meas, prev: Meas | null, start: Meas | null): string {
  const dateStr = new Date(String(m.measured_at)).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const isFirst = !prev;
  const header = isFirst
    ? `📏 Стартовый замер от ${dateStr} (${m.consultant})`
    : `📏 Замер №${m.measure_no} от ${dateStr} (${m.consultant})`;

  const lines = [header];
  const total = Number(m.total_cm ?? 0);

  if (m.weight != null) {
    let wLine = `Вес: ${Number(m.weight).toFixed(1)} кг`;
    if (prev?.weight != null) {
      const dp = Number(m.weight) - Number(prev.weight);
      wLine += ` (${fmtDiff(dp)} к прошлому`;
      if (start && start !== prev && start.weight != null) {
        wLine += `, ${fmtDiff(Number(m.weight) - Number(start.weight))} со старта`;
      }
      wLine += ')';
    }
    lines.push(wLine);
  }

  const prevTotal = prev ? Number(prev.total_cm ?? 0) : null;
  const startTotal = start && start !== prev ? Number(start.total_cm ?? 0) : null;
  let tLine = `Сумма обхватов: ${total.toFixed(1)} см`;
  if (prevTotal !== null) {
    tLine += ` (${fmtDiff(total - prevTotal)} к прошлому`;
    if (startTotal !== null) tLine += `, ${fmtDiff(total - startTotal)} со старта`;
    tLine += ')';
  }
  lines.push(tLine);

  const waist  = Number(m.waist   ?? 0);
  const belly  = Number(m.belly   ?? 0);
  const lThigh = Number(m.thigh_l ?? 0);
  const rThigh = Number(m.thigh_r ?? 0);

  let kLine = `Талия ${waist.toFixed(1)}`;
  if (prev?.waist != null) kLine += ` (${fmtDiff(waist - Number(prev.waist))})`;
  kLine += ` · Живот ${belly.toFixed(1)}`;
  if (prev?.belly != null) kLine += ` (${fmtDiff(belly - Number(prev.belly))})`;
  kLine += ` · Бёдра Л/П ${lThigh.toFixed(1)}/${rThigh.toFixed(1)}`;
  if (prev?.thigh_l != null && prev?.thigh_r != null) {
    kLine += ` (${fmtDiff(lThigh - Number(prev.thigh_l))}/${fmtDiff(rThigh - Number(prev.thigh_r))})`;
  }
  lines.push(kLine);

  return lines.join('\n');
}

async function postFitbaseComment(measurementId: string, clientId: string): Promise<void> {
  const { data: client } = await supabase.from('body_clients').select('fitbase_client_id').eq('id', clientId).single();
  if (!client?.fitbase_client_id) return;

  const { data: allM } = await supabase
    .from('body_measurements').select('*').eq('client_id', clientId)
    .order('measured_at', { ascending: true });
  const sorted = (allM || []) as Meas[];
  const idx = sorted.findIndex(m => m.id === measurementId);
  if (idx === -1) return;
  const m     = sorted[idx];
  const prev  = idx > 0 ? sorted[idx - 1] : null;
  const start = idx > 0 ? sorted[0] : null;

  const comment = buildFitbaseComment(m, prev, start);
  await addClientNote(Number(client.fitbase_client_id), comment);
  await supabase.from('body_measurements').update({ fitbase_comment_at: new Date().toISOString() }).eq('id', measurementId);
}

// ── Auto-link body_clients to fitbase_clients_cache by phone ──────────────────

async function autoLinkClients(): Promise<number> {
  const { data: unlinked } = await supabase
    .from('body_clients').select('id, phone').is('fitbase_client_id', null);
  if (!unlinked?.length) return 0;

  const phones = unlinked.map(c => c.phone).filter(Boolean) as string[];
  if (!phones.length) return 0;

  const { data: cached } = await supabase
    .from('fitbase_clients_cache').select('fitbase_client_id, phone').in('phone', phones);
  if (!cached?.length) return 0;

  const phoneMap = new Map<string, number[]>();
  for (const c of cached) {
    if (!c.phone) continue;
    const arr = phoneMap.get(c.phone) || [];
    arr.push(Number(c.fitbase_client_id));
    phoneMap.set(c.phone, arr);
  }

  let linked = 0;
  for (const client of unlinked) {
    if (!client.phone) continue;
    const matches = phoneMap.get(client.phone);
    if (matches?.length === 1) {
      await supabase.from('body_clients').update({ fitbase_client_id: matches[0] }).eq('id', client.id);
      linked++;
    }
  }
  return linked;
}

// ── CRM → body_clients pairing ───────────────────────────────────────────────

const BRANCH_ID_M = FIRST_BRANCH_ID; // ASTANA-ONLY: InBody hardware is Astana-only

export async function ensureBodyClientForCrm(
  crmClientId: string,
): Promise<{ id: string; created: boolean }> {
  // 1. Already linked
  const { data: linked } = await supabase.from('body_clients')
    .select('id').eq('crm_client_id', crmClientId).maybeSingle();
  if (linked?.id) return { id: linked.id as string, created: false };

  // Load CRM client data
  const { data: crm } = await supabase.from('crm_clients')
    .select('id,full_name,phone,fitbase_client_id')
    .eq('id', crmClientId).eq('is_deleted', false).maybeSingle();
  if (!crm) throw new Error(`CRM-клиент не найден: ${crmClientId}`);

  const crmPhone = crm.phone as string | null; // 7XXXXXXXXXX (11 digits)
  const bodyPhone = crmPhone ? '+' + crmPhone : null; // +7XXXXXXXXXX for body_clients

  // 2. Find by phone (last 10 digits match via phone_digits == crmPhone)
  if (crmPhone) {
    const { data: byPhone } = await supabase.from('body_clients')
      .select('id,name,crm_client_id,crm_link_method')
      .eq('phone_digits', crmPhone)  // body_clients.phone_digits is 7XXXXXXXXXX
      .is('crm_client_id', null)
      .neq('crm_link_method', 'manual');
    if (byPhone && byPhone.length === 1) {
      const bc = byPhone[0] as Record<string, unknown>;
      await supabase.from('body_clients')
        .update({ crm_client_id: crmClientId, crm_link_method: 'phone' })
        .eq('id', bc.id);
      return { id: bc.id as string, created: false };
    }
    if (byPhone && byPhone.length > 1) {
      // Check none linked to other CRM client
      const conflict = (byPhone as Record<string,unknown>[]).find(b => b.crm_client_id && b.crm_client_id !== crmClientId);
      if (conflict) {
        const { data: other } = await supabase.from('body_clients').select('name').eq('id', conflict.id).maybeSingle();
        const name = (other as Record<string,unknown> | null)?.name ?? '?';
        throw new Error(`Телефон уже привязан к клиенту ${name} в замерах`);
      }
    }
    // Check conflict: phone used by body_clients linked to DIFFERENT crm client
    const { data: occupied } = await supabase.from('body_clients')
      .select('id,name,crm_client_id')
      .eq('phone_digits', crmPhone)
      .not('crm_client_id', 'is', null)
      .neq('crm_client_id', crmClientId);
    if (occupied && occupied.length > 0) {
      const name = (occupied[0] as Record<string,unknown>).name ?? '?';
      console.error(`[ensureBodyClient] phone conflict: crm=${crmClientId} occupied by body_client ${(occupied[0] as Record<string,unknown>).id} (crm_client_id=${(occupied[0] as Record<string,unknown>).crm_client_id}) name=${name}`);
      throw new Error(`Телефон уже привязан к клиенту ${name} в замерах`);
    }
  }

  // 3. Find by fitbase_client_id
  const fitbaseId = crm.fitbase_client_id as number | null;
  if (fitbaseId) {
    const { data: byFit } = await supabase.from('body_clients')
      .select('id').eq('fitbase_client_id', fitbaseId)
      .is('crm_client_id', null)
      .neq('crm_link_method', 'manual')
      .maybeSingle();
    if (byFit?.id) {
      await supabase.from('body_clients')
        .update({ crm_client_id: crmClientId, crm_link_method: 'fitbase_id' })
        .eq('id', byFit.id);
      return { id: byFit.id as string, created: false };
    }
  }

  // 4. Create new body_clients record
  const { data: created, error } = await supabase.from('body_clients').insert({
    name: String(crm.full_name || '').trim(),
    phone: bodyPhone,
    fitbase_client_id: fitbaseId,
    crm_client_id: crmClientId,
    crm_link_method: 'phone',
  }).select('id').single();
  if (error) throw new Error(`Не удалось создать запись замеров: ${error.message}`);
  return { id: (created as Record<string, unknown>).id as string, created: true };
}

// ── Shared sync logic ─────────────────────────────────────────────────────────

export async function runClientsSync(): Promise<{ ok: true; total: number; upserted: number; linked: number; pages: number; elapsed_ms: number; last_sync_at: string }> {
  const startMs = Date.now();
  const clients = await paginateGet('/client', { page_size: FITBASE_PAGE_SIZE }, 'clients-sync');
  const pages   = Math.ceil(clients.length / FITBASE_PAGE_SIZE) || 1;

  const rows = clients
    .map(c => {
      // Fitbase uses name=Имя, surname=Фамилия (not first_name/last_name)
      const cap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
      const rawFirst = String(c.name    || '').trim();
      const rawLast  = String(c.surname || '').trim();
      const name = [cap(rawFirst), cap(rawLast)].filter(Boolean).join(' ');

      // Phone is in contacts[].contact where contact_type === 'phone'
      let phoneRaw = '';
      if (Array.isArray(c.contacts)) {
        const contacts = c.contacts as Record<string, unknown>[];
        const ph = contacts.find(ct => ct.contact_type === 'phone' && ct.priority === 1)
                ?? contacts.find(ct => ct.contact_type === 'phone');
        if (ph) phoneRaw = String(ph.contact || '');
      }
      const phone = normalizePhone(phoneRaw) || (phoneRaw || null);

      let fitbaseUpdatedAt: string | null = null;
      if (c.updated_at) {
        try { fitbaseUpdatedAt = new Date(String(c.updated_at)).toISOString(); } catch { /* skip */ }
      }
      return {
        fitbase_client_id:  Number(c.id),
        name,
        phone,
        raw:                c,
        fitbase_updated_at: fitbaseUpdatedAt,
        synced_at:          new Date().toISOString(),
      };
    })
    .filter(c => c.fitbase_client_id && c.name);

  let upserted = 0;
  const BS = 200;
  for (let i = 0; i < rows.length; i += BS) {
    const { error } = await supabase
      .from('fitbase_clients_cache')
      .upsert(rows.slice(i, i + BS), { onConflict: 'fitbase_client_id' });
    if (error) throw error;
    upserted += Math.min(BS, rows.length - i);
  }

  const linked = await autoLinkClients();

  const now = new Date().toISOString();
  await supabase.from('sync_state').upsert(
    { key: 'fitbase_clients', value: { last_sync_at: now, total_count: rows.length }, updated_at: now },
    { onConflict: 'key' },
  );

  return { ok: true, total: rows.length, upserted, linked, pages, elapsed_ms: Date.now() - startMs, last_sync_at: now };
}

// ── Studio result auto-recalculation ─────────────────────────────────────────

type MeasRow = { measure_no: number; total_cm: number | null; measured_at: string };
type IbRow   = { tested_at: string; weight: number | null; bfm: number | null };

export function calcLosses(
  measurements: MeasRow[],
  ibTests: IbRow[],
): { cmLost: number; kgLost: number; fatKgLost: number | null } {
  const firstM = measurements[0];
  const lastM  = measurements.length ? measurements[measurements.length - 1] : undefined;
  const cmLost = firstM && lastM
    ? Math.max(0, Number(firstM.total_cm ?? 0) - Number(lastM.total_cm ?? 0))
    : 0;

  let kgLost = 0, fatKgLost: number | null = null;
  if (ibTests.length) {
    const firstDate = firstM ? String(firstM.measured_at ?? '').slice(0, 10) : '2000-01-01';
    const ibAfterFirst = ibTests.filter(t => String(t.tested_at ?? '') >= firstDate);
    const ibRef = ibAfterFirst.length ? ibAfterFirst : ibTests;
    const ibFirst = ibRef[0], ibLast = ibRef[ibRef.length - 1];
    if (ibFirst.weight != null && ibLast.weight != null)
      kgLost = Math.max(0, Number(ibFirst.weight) - Number(ibLast.weight));
    if (ibRef.length >= 2 && ibFirst.bfm != null && ibLast.bfm != null)
      fatKgLost = Math.max(0, Number(ibFirst.bfm) - Number(ibLast.bfm));
  }

  return { cmLost, kgLost, fatKgLost };
}

export async function recalcStudioResultForClient(
  clientId: string,
  sentBy: string,
  fallbackBranchId?: string,
): Promise<{ action: 'upserted' | 'deleted' | 'none'; error?: string }> {
  try {
    const [{ data: ms }, { data: clientRow }, sql178] = await Promise.all([
      supabase.from('body_measurements')
        .select('measure_no,total_cm,measured_at,branch_id')
        .eq('client_id', clientId)
        .order('measure_no', { ascending: true }),
      supabase.from('body_clients').select('phone_digits').eq('id', clientId).maybeSingle(),
      checkSql178(),
    ]);

    let ibTests: IbRow[] = [];
    if (clientRow?.phone_digits) {
      const { data: ib } = await supabase.from('inbody_tests')
        .select('tested_at,weight,bfm')
        .eq('phone_digits', clientRow.phone_digits)
        .order('tested_at', { ascending: true });
      ibTests = (ib || []) as IbRow[];
    }

    const { cmLost, kgLost, fatKgLost } = calcLosses(
      (ms || []) as MeasRow[],
      ibTests,
    );

    if (cmLost <= 0 && kgLost <= 0 && (fatKgLost == null || fatKgLost <= 0)) {
      const { data: existing } = await supabase.from('studio_results')
        .select('id').eq('client_id', clientId).maybeSingle();
      if (existing) {
        await supabase.from('studio_results').delete().eq('client_id', clientId);
        tvNotify();
        return { action: 'deleted' };
      }
      return { action: 'none' };
    }

    const firstM = (ms || [])[0] as MeasRow | undefined;
    const lastM  = (ms || []).length ? ((ms || []) as MeasRow[])[(ms || []).length - 1] : undefined;
    const branchId = (lastM as unknown as Record<string, unknown>)?.branch_id as string | undefined
      || fallbackBranchId || FIRST_BRANCH_ID;
    const { error } = await supabase.from('studio_results').upsert({
      client_id: clientId,
      from_measure_no: firstM?.measure_no ?? null,
      to_measure_no: lastM?.measure_no ?? null,
      cm_lost: cmLost, kg_lost: kgLost, fat_kg_lost: fatKgLost,
      sent_by: sentBy, sent_at: new Date().toISOString(),
      ...(sql178 ? { branch_id: branchId } : {}),
    }, { onConflict: 'client_id' });
    if (error) return { action: 'none', error: `Результаты студии: ${error.message}` };
    tvNotify();
    return { action: 'upserted' };
  } catch (e) {
    return { action: 'none', error: `Результаты студии: ${String(e)}` };
  }
}

// ── Measure router ────────────────────────────────────────────────────────────

export function buildMeasureRouter(): Router {
  const r = Router();

  // Auth guard for all /kviz/api/measure/* routes
  r.use('/kviz/api/measure', (req: Request, res: Response, next: NextFunction) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
    next();
  });

  // Manual sync button (rate-limited to once per minute)
  let lastManualSync = 0;
  r.post('/kviz/api/measure/clients/sync', async (_req, res) => {
    const now = Date.now();
    if (now - lastManualSync < 60_000) {
      res.status(429).json({ error: 'Подождите минуту перед следующим обновлением' }); return;
    }
    lastManualSync = now;
    try {
      const result = await runClientsSync();
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client search ──────────────────────────────────────────────────────────

  r.get('/kviz/api/measure/clients', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) { res.json([]); return; }
    try {
      // Build safe .or() clauses — raw q may contain PostgREST metacharacters
      const bcParts  = buildOrParts(q, 'name', 'phone_digits');
      const crmParts = buildOrParts(q, 'full_name', 'phone');

      const [bcRes, fcRes, crmRes] = await Promise.all([
        supabase.from('body_clients')
          .select('id, name, phone, phone_digits, fitbase_client_id, crm_client_id, created_at')
          .or(bcParts.join(','))
          .order('name').limit(50),
        supabase.from('fitbase_clients_cache')
          .select('fitbase_client_id, name, phone, phone_digits')
          .or(bcParts.join(','))
          .order('name').limit(50),
        supabase.from('crm_clients')
          .select('id, full_name, phone, fitbase_client_id')
          .or(crmParts.join(','))
          .eq('is_deleted', false)
          .order('full_name').limit(50),
      ]);

      // Log but don't fail on individual source errors
      if (bcRes.error) console.warn('[measure/clients bc]', bcRes.error.message);
      if (fcRes.error) console.warn('[measure/clients fc]', fcRes.error.message);
      if (crmRes.error) console.warn('[measure/clients crm]', crmRes.error.message);
      if (bcRes.error && fcRes.error && crmRes.error) {
        res.status(500).json({ error: 'Ошибка поиска клиентов' }); return;
      }

      const bc = (bcRes.data || []) as Meas[];
      const fc = (fcRes.data || []) as Meas[];
      const crm = (crmRes.data || []) as Meas[];

      // Load body_clients paired with found CRM clients
      const crmIds = crm.map(c => c.id as string).filter(Boolean);
      const pairedMap = new Map<string, string>(); // crm_client_id → body_client_id
      if (crmIds.length > 0) {
        const { data: paired } = await supabase.from('body_clients')
          .select('id, crm_client_id').in('crm_client_id', crmIds);
        for (const p of (paired || []) as Meas[]) {
          pairedMap.set(String(p.crm_client_id), String(p.id));
        }
      }

      // Load measurement counts for known body_clients
      const bcIds = [...bc.map(c => c.id as string), ...Array.from(pairedMap.values())].filter(Boolean);
      const countMap: Record<string, number> = {};
      const lastMap: Record<string, string> = {};

      if (bcIds.length > 0) {
        const { data: cnt } = await supabase
          .from('body_measurements').select('client_id, measured_at')
          .in('client_id', bcIds).order('measured_at', { ascending: false });
        for (const m of (cnt || []) as Meas[]) {
          const cid = String(m.client_id);
          countMap[cid] = (countMap[cid] || 0) + 1;
          if (!lastMap[cid]) lastMap[cid] = String(m.measured_at);
        }
      }

      const results: Meas[] = [];
      // Track seen phones and fitbase ids to deduplicate
      const seenFbIds = new Set<number>();
      const seenPhones = new Set<string>(); // 11-digit phone_digits

      // CRM clients first
      for (const c of crm) {
        const bodyId = pairedMap.get(String(c.id)) || null;
        const ph11 = c.phone as string | null; // 7XXXXXXXXXX
        if (ph11) seenPhones.add(ph11);
        if (c.fitbase_client_id) seenFbIds.add(Number(c.fitbase_client_id));
        results.push({
          id: bodyId,
          crm_client_id: c.id,
          name: c.full_name, phone: ph11 ? '+' + ph11 : null,
          fitbase_client_id: c.fitbase_client_id,
          source: 'crm',
          measure_count: bodyId ? (countMap[bodyId] || 0) : 0,
          last_measured: bodyId ? (lastMap[bodyId] || null) : null,
        });
      }

      // body_clients (not already shown via CRM)
      for (const c of bc) {
        const ph11 = c.phone_digits as string | null;
        if (ph11 && seenPhones.has(ph11)) continue; // already in CRM row
        if (c.crm_client_id && crmIds.includes(String(c.crm_client_id))) continue;
        if (c.fitbase_client_id) seenFbIds.add(Number(c.fitbase_client_id));
        if (ph11) seenPhones.add(ph11);
        results.push({
          id: c.id, name: c.name, phone: c.phone, fitbase_client_id: c.fitbase_client_id,
          crm_client_id: c.crm_client_id || null,
          source: 'measure',
          measure_count: countMap[String(c.id)] || 0,
          last_measured: lastMap[String(c.id)] || null,
        });
      }

      // Fitbase cache (not already shown)
      for (const c of fc) {
        if (seenFbIds.has(Number(c.fitbase_client_id))) continue;
        const ph11 = c.phone_digits as string | null;
        if (ph11 && seenPhones.has(ph11)) continue;
        results.push({ id: null, crm_client_id: null, fitbase_client_id: c.fitbase_client_id, name: c.name, phone: c.phone, source: 'fitbase', measure_count: 0, last_measured: null });
      }

      // Sort: exact name match first, then starts-with, then contains
      const qLow = q.toLowerCase();
      results.sort((a, b) => {
        const aName = String(a.name || '').toLowerCase();
        const bName = String(b.name || '').toLowerCase();
        const rank = (n: string) => n === qLow ? 0 : n.startsWith(qLow) ? 1 : 2;
        return rank(aName) - rank(bName);
      });
      const limited = results.slice(0, 20);
      if (results.length > 20) (limited as Meas[]).push({ id: null, name: 'Уточните запрос', phone: null, source: 'hint' });
      res.json(limited);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/measure/clients', async (req, res) => {
    const { name, phone: rawPhone, fitbase_client_id, crm_client_id } = req.body as Record<string, unknown>;

    // If crm_client_id passed → ensure pair via shared function
    if (crm_client_id) {
      try {
        const result = await ensureBodyClientForCrm(String(crm_client_id));
        const { data: full } = await supabase.from('body_clients').select('*').eq('id', result.id).single();
        res.json(full);
      } catch (e) { res.status(400).json({ error: String(e) }); }
      return;
    }

    const n = String(name || '').trim();
    if (!n) { res.status(400).json({ error: 'name обязателен' }); return; }
    const phone = rawPhone ? normalizePhone(String(rawPhone)) : null;
    const fbId  = fitbase_client_id ? Number(fitbase_client_id) : null;
    if (!phone && !fbId) { res.status(400).json({ error: 'Укажите телефон или выберите из Fitbase' }); return; }

    if (phone) {
      const { data: ex } = await supabase.from('body_clients').select('id, name').eq('phone', phone).maybeSingle();
      if (ex) { res.status(409).json({ error: 'Клиент с этим телефоном уже есть', existing: ex }); return; }
    }
    if (fbId) {
      const { data: ex } = await supabase.from('body_clients').select('id, name').eq('fitbase_client_id', fbId).maybeSingle();
      if (ex) { res.status(409).json({ error: 'Клиент уже добавлен', existing: ex }); return; }
    }

    const { data, error } = await supabase.from('body_clients')
      .insert({ name: n.charAt(0).toUpperCase() + n.slice(1), phone: phone || null, fitbase_client_id: fbId })
      .select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  r.patch('/kviz/api/measure/clients/:id', async (req, res) => {
    try {
      const b = req.body as Record<string, unknown>;
      const allowed: Record<string, unknown> = {};
      if (b.fitbase_client_id !== undefined) allowed.fitbase_client_id = b.fitbase_client_id != null ? Number(b.fitbase_client_id) : null;
      if (!Object.keys(allowed).length) { res.status(400).json({ error: 'Нечего обновлять' }); return; }
      const { data: upd, error } = await supabase.from('body_clients').update(allowed).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(upd);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/measure/clients/:id', async (req, res) => {
    try {
      const { data: client, error } = await supabase.from('body_clients').select('*').eq('id', req.params.id).single();
      if (error) { res.status(404).json({ error: 'Клиент не найден' }); return; }
      const { data: ms } = await supabase.from('body_measurements').select('*')
        .eq('client_id', req.params.id).order('measured_at', { ascending: true });
      res.json({ ...client, measurements: ms || [] });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/measure/clients/:id/results', async (req, res) => {
    const { data, error } = await supabase.from('studio_results').select('*').eq('client_id', req.params.id).maybeSingle();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  r.post('/kviz/api/measure/clients/:id/results', async (req, res) => {
    try {
      const session = await getSessionWithPerms(req);
      if (!session?.display_name) { res.status(401).json({ error: 'Нет сессии' }); return; }
      const [{ data: ms, error: msError }, { data: clientRow }] = await Promise.all([
        supabase.from('body_measurements').select('measure_no,total_cm,measured_at')
          .eq('client_id', req.params.id).order('measure_no', { ascending: true }),
        supabase.from('body_clients').select('phone_digits').eq('id', req.params.id).maybeSingle(),
      ]);
      if (msError) { res.status(500).json({ error: msError.message }); return; }
      const firstM = ms?.[0], lastM = ms?.length ? ms[ms.length - 1] : undefined;
      const cmLost = firstM && lastM ? Math.max(0, Number(firstM.total_cm ?? 0) - Number(lastM.total_cm ?? 0)) : 0;
      let kgLost = 0, fatKgLost: number | null = null;
      if (clientRow?.phone_digits) {
        const firstDate = firstM ? String(firstM.measured_at ?? '').slice(0, 10) : '2000-01-01';
        const { data: ibAll } = await supabase.from('inbody_tests')
          .select('tested_at,weight,bfm').eq('phone_digits', clientRow.phone_digits)
          .order('tested_at', { ascending: true });
        if (ibAll?.length) {
          const ibAfterFirst = ibAll.filter((t: Record<string,unknown>) => String(t.tested_at ?? '') >= firstDate);
          const ibRef = ibAfterFirst.length ? ibAfterFirst : ibAll;
          const ibFirst = ibRef[0], ibLast = ibRef[ibRef.length - 1];
          if (ibFirst.weight != null && ibLast.weight != null)
            kgLost = Math.max(0, Number(ibFirst.weight) - Number(ibLast.weight));
          if (ibRef.length >= 2 && ibFirst.bfm != null && ibLast.bfm != null)
            fatKgLost = Math.max(0, Number(ibFirst.bfm) - Number(ibLast.bfm));
        }
      }
      if (cmLost <= 0 && kgLost <= 0 && (fatKgLost == null || fatKgLost <= 0)) {
        res.status(400).json({ error: 'Потерь со старта пока нет' }); return;
      }
      const sql178 = await checkSql178();
      const branchId = getActiveBranchId(session);
      const row = { client_id: req.params.id,
        from_measure_no: firstM?.measure_no ?? null, to_measure_no: lastM?.measure_no ?? null,
        cm_lost: cmLost, kg_lost: kgLost, fat_kg_lost: fatKgLost, sent_by: session.display_name, sent_at: new Date().toISOString(),
        ...(sql178 ? { branch_id: branchId } : {}),
      };
      const { data, error } = await supabase.from('studio_results').upsert(row, { onConflict: 'client_id' }).select('*').single();
      if (error) { console.error('studio_results upsert error:', error); res.status(500).json({ error: 'Не удалось сохранить результаты студии, попробуйте ещё раз' }); return; }
      tvNotify();
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Measurements ───────────────────────────────────────────────────────────

  r.post('/kviz/api/measure/measurements', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const client_id  = String(body.client_id  || '').trim();
    const session    = await getSessionWithPerms(req);
    const consultant = session?.display_name || '';
    const measured_at = String(body.measured_at || '').trim();

    if (!client_id)   { res.status(400).json({ error: 'client_id обязателен' }); return; }
    if (!consultant)  { res.status(401).json({ error: 'Нет сессии' }); return; }
    if (!measured_at || measured_at > todayYek()) {
      res.status(400).json({ error: 'Дата не может быть в будущем' }); return;
    }

    const val = validateMeasurement(body);
    if (!val.ok) { res.status(400).json({ error: val.error }); return; }

    // Check measured_at >= last measurement date for this client
    const { data: prevMs } = await supabase.from('body_measurements')
      .select('measured_at').eq('client_id', client_id)
      .order('measured_at', { ascending: false }).limit(1);
    if (prevMs && prevMs.length > 0) {
      const prevDay = yekDay(String(prevMs[0].measured_at));
      if (measured_at < prevDay) {
        res.status(400).json({ error: `Дата раньше прошлого замера (${prevDay.split('-').reverse().join('.')})` }); return;
      }
    }

    const { data: client } = await supabase.from('body_clients').select('id, fitbase_client_id, crm_client_id').eq('id', client_id).single();
    if (!client) { res.status(404).json({ error: 'Клиент не найден' }); return; }

    const sql176 = await checkSql176();
    const branchId = session ? getActiveBranchId(session) : FIRST_BRANCH_ID;
    const extraFields = sql176 ? { branch_id: branchId } : {};
    const { data: m, error } = await supabase.from('body_measurements')
      .insert({ client_id, consultant, measured_at, ...val.data, ...extraFields })
      .select('*').single();
    if (error) { res.status(500).json({ error: error.message }); return; }

    const crmClientId = (client as Record<string,unknown>).crm_client_id as string | null;
    if (crmClientId) refreshLabelCacheForClient(crmClientId, branchId).catch(() => {});

    const sr = await recalcStudioResultForClient(client_id, consultant, branchId);
    res.json({ ...(m as Record<string, unknown>), ...(sr.error ? { studioWarning: sr.error } : {}) });
  });

  r.get('/kviz/api/measure/measurements', async (req, res) => {
    try {
      const data = await fetchAll((off, lim) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let q: any = supabase.from('body_measurements')
          .select('*, body_clients!inner(name, phone, fitbase_client_id)')
          .order('measured_at', { ascending: false })
          .range(off, off + lim - 1);
        if (req.query.from)       q = q.gte('measured_at', req.query.from as string);
        if (req.query.to)         q = q.lte('measured_at', req.query.to as string);
        if (req.query.client_id)  q = q.eq('client_id', req.query.client_id as string);
        if (req.query.consultant) q = q.ilike('consultant', `%${req.query.consultant}%`);
        return q;
      });
      const ids = [...new Set(data.map((m: any) => m.client_id))];
      const { data: results } = ids.length ? await supabase.from('studio_results').select('client_id,cm_lost,kg_lost,sent_by,sent_at').in('client_id', ids) : { data: [] };
      const byClient = new Map((results || []).map((x: any) => [x.client_id, x]));
      res.json(data.map((m: any) => ({ ...m, studio_result: byClient.get(m.client_id) || null })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/measure/measurements/:id', async (req, res) => {
    try {
      const { data: existing, error: fe } = await supabase.from('body_measurements').select('*').eq('id', req.params.id).single();
      if (fe || !existing) { res.status(404).json({ error: 'Замер не найден' }); return; }
      if (!isSameDayYek(String(existing.created_at), new Date().toISOString())) {
        res.status(409).json({ error: 'Замер можно менять только в день создания' }); return;
      }

      const body = req.body as Record<string, unknown>;
      const merged = { ...existing, ...body };
      const val = validateMeasurement(merged);
      if (!val.ok) { res.status(400).json({ error: val.error }); return; }

      const session       = getSession(req);
      const consultantName = session?.display_name || String(existing.consultant);
      const measured_at   = body.measured_at ? String(body.measured_at) : String(existing.measured_at);
      if (measured_at > todayYek()) { res.status(400).json({ error: 'Дата не может быть в будущем' }); return; }
      if (body.measured_at) {
        // Validate date is between adjacent measurements (prev and next)
        const { data: adjacent } = await supabase.from('body_measurements')
          .select('measured_at,id').eq('client_id', existing.client_id)
          .neq('id', req.params.id).order('measured_at');
        const adjDays = (adjacent ?? []).map((r: Record<string,unknown>) => yekDay(String(r.measured_at)));
        const before = adjDays.filter(d => d < yekDay(String(existing.measured_at)));
        const after  = adjDays.filter(d => d > yekDay(String(existing.measured_at)));
        const minDate = before.at(-1) ?? null;
        const maxDate = after[0] ?? todayYek();
        const newDay = yekDay(measured_at);
        if (minDate && newDay < minDate) {
          res.status(400).json({ error: `Дата раньше прошлого замера (${minDate.split('-').reverse().join('.')})` }); return;
        }
        if (newDay > maxDate) {
          res.status(400).json({ error: `Дата позже следующего замера (${maxDate.split('-').reverse().join('.')})` }); return;
        }
      }

      const nowHHMM = new Date(Date.now() + 5 * 3600_000).toISOString().slice(11, 16);
      const note = `исправлено ${consultantName} ${nowHHMM}`;

      const { data: updated, error } = await supabase.from('body_measurements')
        .update({ ...val.data, consultant: consultantName, measured_at, note, updated_at: new Date().toISOString(), fitbase_comment_at: null })
        .eq('id', req.params.id).select('*').single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      res.json(updated);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/measure/measurements/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'measure.delete', 'edit', session)) return;
    try {
      const { data: existing } = await supabase.from('body_measurements').select('created_at').eq('id', req.params.id).single();
      if (!existing) { res.status(404).json({ error: 'Замер не найден' }); return; }
      if (!isSameDayYek(String(existing.created_at), new Date().toISOString())) {
        res.status(409).json({ error: 'Замер можно менять только в день создания' }); return;
      }
      await supabase.from('body_measurements').delete().eq('id', req.params.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/measure/measurements/:id/fitbase', async (req, res) => {
    try {
      const { data: m } = await supabase.from('body_measurements').select('client_id').eq('id', req.params.id).single();
      if (!m) { res.status(404).json({ error: 'Замер не найден' }); return; }
      await postFitbaseComment(req.params.id, String(m.client_id));
      const { data: upd } = await supabase.from('body_measurements').select('fitbase_comment_at').eq('id', req.params.id).single();
      res.json({ ok: true, fitbase_comment_at: upd?.fitbase_comment_at ?? new Date().toISOString() });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Share link (staff-authenticated) ────────────────────────────────────────

  r.get('/kviz/api/measure/clients/:id/share', async (req, res) => {
    try {
      const token = await getOrCreateShareToken(req.params.id);
      if (!token) { res.status(404).json({ error: 'Клиент не найден' }); return; }
      res.json({ token, url: `/r/${token}` });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/measure/clients/:id/share/refresh', async (req, res) => {
    try {
      const token = crypto.randomBytes(18).toString('base64url');
      const { error } = await supabase.from('body_clients').update({ share_token: token }).eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ token, url: `/r/${token}` });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}

// Fitbase clients sync — cron endpoint + shared runClientsSync
export function buildClientsSyncRoute(): Router {
  const r = Router();

  r.get('/run/clients-sync', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers['x-cron-secret'] !== secret && req.query.key !== secret && req.query.secret !== secret) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    try {
      const result = await runClientsSync();
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Debug: returns 2 raw Fitbase client objects (phones masked) to verify field names
  r.get('/run/clients-debug', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers['x-cron-secret'] !== secret && req.query.key !== secret && req.query.secret !== secret) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    try {
      const resp  = await rawGet('/client?page_size=2');
      const items = (resp.items || []) as Record<string, unknown>[];
      const masked = items.map(c => {
        const out: Record<string, unknown> = { ...c };
        for (const k of ['phone', 'phones', 'mobile']) {
          if (!out[k]) continue;
          if (typeof out[k] === 'string') {
            const s = String(out[k]);
            out[k] = s.length > 2 ? s.slice(0, -2) + 'XX' : 'XX';
          } else if (Array.isArray(out[k])) {
            out[k] = (out[k] as unknown[]).map(p => {
              if (typeof p === 'object' && p !== null) {
                const po = { ...(p as Record<string, unknown>) };
                if (po.number) po.number = String(po.number).slice(0, -2) + 'XX';
                return po;
              }
              return p;
            });
          }
        }
        return out;
      });
      res.json(masked);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Migrate InBody clients → body_clients (idempotent) ───────────────────────
  r.post('/kviz/api/measure/migrate-inbody', async (req, res) => {
    try {
      const session = getSession(req);
      if (session?.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }

      // Get all unique phone_digits from inbody_tests
      const { data: ibRows } = await supabase.from('inbody_tests').select('phone_digits,phone').not('phone_digits', 'is', null);
      const uniqueDigits = [...new Set((ibRows ?? []).map((r: Record<string,unknown>) => r.phone_digits as string).filter(Boolean))];
      if (!uniqueDigits.length) { res.json({ added: 0, already: 0 }); return; }

      // Existing body_clients by phone_digits
      const { data: existing } = await supabase.from('body_clients').select('phone_digits').in('phone_digits', uniqueDigits);
      const existingSet = new Set((existing ?? []).map((c: Record<string,unknown>) => c.phone_digits as string));

      const newDigits = uniqueDigits.filter(d => !existingSet.has(d));
      if (!newDigits.length) { res.json({ added: 0, already: uniqueDigits.length }); return; }

      // Lookup names from fitbase_clients_cache
      const { data: fbRows } = await supabase.from('fitbase_clients_cache').select('name,phone,phone_digits').in('phone_digits', newDigits);
      type FbC = { name: string; phone: string | null; phone_digits: string };
      const fbMap = new Map((fbRows ?? [] as FbC[]).map((c: FbC) => [c.phone_digits, c]));

      // Build insert rows — one per new phone_digits
      const phoneByDigits = new Map((ibRows ?? []).map((r: Record<string,unknown>) => [r.phone_digits as string, r.phone as string | null]));
      const toInsert = newDigits.map(d => {
        const fb = fbMap.get(d);
        const phone = fb?.phone ?? phoneByDigits.get(d) ?? null;
        const name = fb?.name ?? (phone ?? d);
        return { name, phone };
      });

      // Insert in batches of 100
      let added = 0;
      for (let i = 0; i < toInsert.length; i += 100) {
        const { error } = await supabase.from('body_clients').insert(toInsert.slice(i, i + 100));
        if (error) { res.status(500).json({ error: error.message }); return; }
        added += Math.min(100, toInsert.length - i);
      }
      res.json({ added, already: existingSet.size });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Bulk results: calculate losses for all clients ────────────────────────────
  async function calcAllResults(sentBy: string) {
    const { data: allClients } = await supabase.from('body_clients').select('id,phone_digits');
    const clients = (allClients ?? []) as Array<{ id: string; phone_digits: string | null }>;
    if (!clients.length) return { rows: [], skipped: 0 };

    // All measurements grouped by client_id — include branch_id for studio_results
    const { data: allMs } = await supabase.from('body_measurements')
      .select('client_id,measure_no,measured_at,total_cm,weight,branch_id').order('measure_no', { ascending: true });
    const msMap = new Map<string, Array<Record<string,unknown>>>();
    for (const m of (allMs ?? [])) {
      const cid = m.client_id as string;
      if (!msMap.has(cid)) msMap.set(cid, []);
      msMap.get(cid)!.push(m);
    }

    // All InBody tests grouped by phone_digits
    const { data: allIb } = await supabase.from('inbody_tests')
      .select('phone_digits,tested_at,weight,bfm').order('tested_at', { ascending: true });
    const ibMap = new Map<string, Array<Record<string,unknown>>>();
    for (const t of (allIb ?? [])) {
      const d = t.phone_digits as string | null;
      if (!d) continue;
      if (!ibMap.has(d)) ibMap.set(d, []);
      ibMap.get(d)!.push(t);
    }

    const rows: Array<{ client_id: string; from_measure_no: number | null; to_measure_no: number | null; cm_lost: number; kg_lost: number; fat_kg_lost: number | null; sent_by: string; sent_at: string; branch_id: string }> = [];
    let skipped = 0;
    const now = new Date().toISOString();

    for (const { id, phone_digits } of clients) {
      const ms = msMap.get(id) ?? [];
      const ibTests = phone_digits ? (ibMap.get(phone_digits) ?? []) : [];
      let cm_lost = 0, kg_lost = 0, fat_kg_lost: number | null = null;

      if (ms.length >= 2) {
        const first = ms[0], last = ms[ms.length - 1];
        cm_lost = Math.max(0, Number(first.total_cm ?? 0) - Number(last.total_cm ?? 0));
      }

      // kg and fat always from InBody
      if (ibTests.length >= 2) {
        const firstDate = ms[0] ? String(ms[0].measured_at ?? '').slice(0, 10) : '2000-01-01';
        const afterFirst = ibTests.filter(t => String(t.tested_at ?? '').slice(0, 10) >= firstDate);
        const ibRef = afterFirst.length ? afterFirst : ibTests;
        const ib0 = ibRef[0], ibN = ibRef[ibRef.length - 1];
        if (ib0.weight != null && ibN.weight != null)
          kg_lost = Math.max(0, Number(ib0.weight) - Number(ibN.weight));
        if (ib0.bfm != null && ibN.bfm != null)
          fat_kg_lost = Math.max(0, Number(ib0.bfm) - Number(ibN.bfm));
      }

      if (cm_lost <= 0 && kg_lost <= 0 && (fat_kg_lost == null || fat_kg_lost <= 0)) { skipped++; continue; }
      const from_measure_no = ms.length ? Number(ms[0].measure_no) : null;
      const to_measure_no   = ms.length ? Number(ms[ms.length - 1].measure_no) : null;
      const branch_id = (ms.length ? ms[ms.length - 1].branch_id as string | null : null) ?? FIRST_BRANCH_ID;
      rows.push({ client_id: id, from_measure_no, to_measure_no, cm_lost, kg_lost, fat_kg_lost: fat_kg_lost ?? null, sent_by: sentBy, sent_at: now, branch_id });
    }
    return { rows, skipped };
  }

  r.get('/kviz/api/measure/bulk-results/preview', async (req, res) => {
    try {
      const session = getSession(req);
      if (session?.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }
      const { rows } = await calcAllResults(session.display_name);
      if (!rows.length) { res.json({ will_add: 0, will_update: 0, delta_cm: 0, delta_kg: 0, delta_fat: 0 }); return; }

      const clientIds = rows.map(r => r.client_id);
      const { data: existing } = await supabase.from('studio_results').select('client_id,cm_lost,kg_lost,fat_kg_lost').in('client_id', clientIds);
      const existMap = new Map((existing ?? []).map((e: Record<string,unknown>) => [e.client_id as string, e]));

      let will_add = 0, will_update = 0, delta_cm = 0, delta_kg = 0, delta_fat = 0;
      for (const r of rows) {
        const ex = existMap.get(r.client_id);
        if (!ex) {
          will_add++;
          delta_cm  += r.cm_lost;
          delta_kg  += r.kg_lost;
          delta_fat += r.fat_kg_lost ?? 0;
        } else {
          const changed = Math.abs(Number(ex.cm_lost) - r.cm_lost) > 0.01
            || Math.abs(Number(ex.kg_lost) - r.kg_lost) > 0.01
            || Math.abs(Number(ex.fat_kg_lost ?? 0) - (r.fat_kg_lost ?? 0)) > 0.01;
          if (changed) {
            will_update++;
            delta_cm  += r.cm_lost  - Number(ex.cm_lost ?? 0);
            delta_kg  += r.kg_lost  - Number(ex.kg_lost ?? 0);
            delta_fat += (r.fat_kg_lost ?? 0) - Number(ex.fat_kg_lost ?? 0);
          }
        }
      }
      res.json({ will_add, will_update, delta_cm, delta_kg, delta_fat });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/measure/bulk-results', async (req, res) => {
    try {
      const session = getSession(req);
      if (session?.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }
      const { rows } = await calcAllResults(session.display_name);
      if (!rows.length) { res.json({ added: 0, updated: 0 }); return; }

      const clientIds = rows.map(r => r.client_id);
      const { data: existing } = await supabase.from('studio_results').select('client_id,cm_lost,kg_lost,fat_kg_lost').in('client_id', clientIds);
      const existMap = new Map((existing ?? []).map((e: Record<string,unknown>) => [e.client_id as string, e]));

      const toUpsert = rows.filter(r => {
        const ex = existMap.get(r.client_id);
        if (!ex) return true;
        return Math.abs(Number(ex.cm_lost) - r.cm_lost) > 0.01
          || Math.abs(Number(ex.kg_lost) - r.kg_lost) > 0.01
          || Math.abs(Number(ex.fat_kg_lost ?? 0) - (r.fat_kg_lost ?? 0)) > 0.01;
      });

      if (!toUpsert.length) { res.json({ added: 0, updated: 0 }); return; }

      const sql178 = await checkSql178();
      const toWrite = sql178 ? toUpsert : toUpsert.map(({ branch_id: _bid, ...rest }) => rest);
      const newIds = new Set(toUpsert.filter(r => !existMap.has(r.client_id)).map(r => r.client_id));
      let added = 0, updated = 0;
      for (let i = 0; i < toWrite.length; i += 100) {
        const { error } = await supabase.from('studio_results').upsert(toWrite.slice(i, i + 100), { onConflict: 'client_id' });
        if (error) { console.error('bulk-results upsert error:', error); res.status(500).json({ error: 'Не удалось сохранить результаты студии, попробуйте ещё раз' }); return; }
      }
      for (const r of toUpsert) { if (newIds.has(r.client_id)) added++; else updated++; }
      tvNotify();
      res.json({ added, updated });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
