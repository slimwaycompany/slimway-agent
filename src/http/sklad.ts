import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, canDo } from './auth';
import { getActiveBranchId, FIRST_BRANCH_ID, checkSql176 } from '../core/branch';
import { notify } from '../lib/notify';
import { idempotent } from '../core/idempotency';
import { renderDoc } from './docs';

type Row = Record<string, unknown>;

const KIND_LABEL: Record<string, string> = {
  receipt: 'Поступление', transfer: 'Перемещение',
  writeoff: 'Списание', reprice: 'Переоценка', branch_transfer: 'Межфилиальное',
};

function tableCheck(err: unknown): boolean {
  const msg = String((err as Row).message ?? (err as Row).code ?? err);
  return msg.includes('42P01') || msg.includes('does not exist');
}

async function writeAudit(entity_type: string, entityId: string, action: string, by: string, _branchId?: string) {
  try { await supabase.from('crm_audit_log').insert({ entity_type, entity_id: entityId, action, actor: by }); } catch { /* ignore */ }
}

// ── Схема SQL-135-A ↔ поля клиента ────────────────────────────────────────────
// Документ: warehouse_from_id/warehouse_to_id (клиент: wh_from_id/wh_to_id/wh_id),
// строка: purchase_price/retail_price (клиент: price_in/price_out/price_new),
// остатки: sum(crm_product_supplies.remaining) по warehouse_id.
async function whIdByKind(kind: string, branchId: string): Promise<string | null> {
  const { data } = await supabase.from('sklad_warehouses').select('id').eq('branch_id', branchId).eq('kind', kind).eq('is_deleted', false).order('sort').limit(1);
  const rows = data as Row[] | null;
  return rows?.[0]?.id ? String(rows[0].id) : null;
}

function docOut(d: Row, whStock: string | null, whWriteoff: string | null): Row {
  const kind = String(d.kind);
  const whId = kind === 'receipt' ? (d.warehouse_to_id ?? whStock) : kind === 'writeoff' ? (d.warehouse_from_id ?? whWriteoff) : null;
  return {
    ...d,
    number: String(d.number ?? '').padStart(6, '0'),
    wh_id: whId,
    wh_from_id: kind === 'transfer' ? d.warehouse_from_id : undefined,
    wh_to_id: kind === 'transfer' ? d.warehouse_to_id : undefined,
  };
}

function lineOut(l: Row, kind: string): Row {
  return {
    ...l,
    price_in: l.purchase_price ?? null,
    price_out: kind === 'reprice' ? (l.old_retail_price ?? null) : (l.retail_price ?? null),
    price_new: kind === 'reprice' ? (l.retail_price ?? null) : null,
  };
}

async function docFieldsIn(kind: string, b: Row, branchId: string): Promise<Row> {
  const f: Row = {};
  if (b.doc_date !== undefined) f.doc_date = b.doc_date;
  if (b.comment !== undefined) f.comment = b.comment;
  if (b.supplier_id !== undefined) f.supplier_id = b.supplier_id || null;
  if (kind === 'transfer') {
    if (b.wh_from_id !== undefined) f.warehouse_from_id = b.wh_from_id || null;
    if (b.wh_to_id !== undefined) f.warehouse_to_id = b.wh_to_id || null;
  } else if (kind === 'writeoff') {
    f.warehouse_from_id = b.wh_id ? String(b.wh_id) : await whIdByKind('writeoff', branchId);
    const reason = b.reason !== undefined ? b.reason : b.comment;
    if (reason !== undefined) f.reason = reason;
  } else if (kind === 'receipt') {
    f.warehouse_to_id = b.wh_id ? String(b.wh_id) : await whIdByKind('stock', branchId);
  }
  return f;
}

/** Остатки: product_id → warehouse_id → qty (по партиям). */
export async function skladStockMap(whIds?: string[]): Promise<Map<string, Map<string, number>>> {
  let q = supabase.from('crm_product_supplies').select('product_id,warehouse_id,remaining').gt('remaining', 0);
  if (whIds?.length) q = q.in('warehouse_id', whIds);
  const { data, error } = await q;
  if (error) throw error;
  const agg = new Map<string, Map<string, number>>();
  for (const m of ((data as Row[]) ?? [])) {
    const pid = String(m.product_id); const wid = String(m.warehouse_id);
    if (!agg.has(pid)) agg.set(pid, new Map());
    agg.get(pid)!.set(wid, (agg.get(pid)!.get(wid) ?? 0) + Number(m.remaining));
  }
  return agg;
}

export function buildSkladRouter(): Router {
  const r = Router();

  // ── Warehouses ───────────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/warehouses', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && !canDo(session, 'settings.sklad_warehouses', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const isAdmin = session.role === 'admin';
      const branchRes = await supabase.from('crm_branches').select('short_code').eq('id', branchId).maybeSingle();
      const shortCode = String((branchRes.data as Row | null)?.short_code ?? '');
      const allBranches = req.query.all === '1';
      let whQuery = supabase.from('sklad_warehouses').select('id,code,kind,name,sort,branch_id').eq('is_deleted', false).order('sort');
      if (!allBranches) whQuery = whQuery.eq('branch_id', branchId);
      const { data, error } = await whQuery;
      if (error) {
        if (tableCheck(error)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      const whIds = (data || []).map((w: Row) => String(w.id));
      const { data: supData } = whIds.length
        ? await supabase.from('crm_product_supplies').select('warehouse_id,remaining').gt('remaining', 0).in('warehouse_id', whIds)
        : { data: [] };
      const stockByWh = new Map<string, number>();
      for (const s of ((supData as Row[]) ?? [])) {
        const wid = String(s.warehouse_id);
        stockByWh.set(wid, (stockByWh.get(wid) ?? 0) + Number(s.remaining));
      }
      // If all branches, load branch short_codes
      let branchCodeMap = new Map<string, string>();
      if (allBranches) {
        const branchIds = [...new Set((data || []).map((w: Row) => String(w.branch_id ?? '')).filter(Boolean))];
        if (branchIds.length) {
          const { data: brs } = await (supabase.from('crm_branches') as any).select('id,short_code,name').in('id', branchIds);
          for (const br of (brs || []) as Row[]) {
            branchCodeMap.set(String(br.id), String(br.short_code ?? br.name ?? ''));
          }
        }
      }
      const prefix = shortCode ? `${shortCode}_` : '';
      res.json((data || []).map((w: Row) => {
        const code = String(w.code ?? '');
        const branchPrefix = allBranches ? (branchCodeMap.get(String(w.branch_id ?? '')) + '_' || '') : prefix;
        const label = isAdmin && code ? `${branchPrefix}${code} · ${w.name}` : String(w.name ?? '');
        const stock_qty = stockByWh.get(String(w.id)) ?? 0;
        const base = { id: w.id, kind: w.kind, name: w.name, sort: w.sort, label, stock_qty, branch_id: w.branch_id };
        return isAdmin ? { ...base, code } : base;
      }));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Warehouse CRUD (admin or settings.sklad_warehouses) ──────────────────────

  const KIND_VALUES = ['sale','stock','writeoff','balance','repair','temp','other'];

  r.post('/kviz/api/sklad/warehouses', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.sklad_warehouses', 'create')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Row;
      const name = String(b.name ?? '').trim();
      const kind = String(b.kind ?? '');
      if (!name) { res.status(400).json({ error: 'Название обязательно' }); return; }
      if (!KIND_VALUES.includes(kind)) { res.status(400).json({ error: 'Неверный тип склада' }); return; }
      const { data: last } = await supabase.from('sklad_warehouses').select('sort').eq('branch_id', branchId).order('sort', { ascending: false }).limit(1).maybeSingle();
      const sort = Number((last as Row | null)?.sort ?? 0) + 10;
      const ins: Row = { branch_id: branchId, name, kind, sort };
      if (session.role === 'admin' && b.code) ins.code = String(b.code).trim() || null;
      const { data, error } = await supabase.from('sklad_warehouses').insert(ins).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('sklad_warehouse', String((data as Row).id), 'create', session.display_name, branchId);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/sklad/warehouses/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.sklad_warehouses', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Row;
      const upd: Row = {};
      if (b.name !== undefined) { const n = String(b.name).trim(); if (!n) { res.status(400).json({ error: 'Название обязательно' }); return; } upd.name = n; }
      if (b.kind !== undefined) { if (!KIND_VALUES.includes(String(b.kind))) { res.status(400).json({ error: 'Неверный тип склада' }); return; } upd.kind = b.kind; }
      if (b.sort !== undefined) upd.sort = Number(b.sort);
      if (session.role === 'admin' && b.code !== undefined) upd.code = b.code ? String(b.code).trim() : null;
      const { data, error } = await supabase.from('sklad_warehouses').update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('sklad_warehouse', req.params.id, 'update', session.display_name, branchId);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/sklad/warehouses/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.sklad_warehouses', 'delete')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      // Check remaining stock
      const { data: whData } = await supabase.from('sklad_warehouses').select('id,name').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (!whData) { res.status(404).json({ error: 'Склад не найден' }); return; }
      const { data: supplies } = await supabase.from('crm_product_supplies').select('remaining').gt('remaining', 0).eq('warehouse_id', req.params.id);
      const totalQty = ((supplies as Row[]) ?? []).reduce((s, r) => s + Number(r.remaining ?? 0), 0);
      if (totalQty > 0) { res.status(409).json({ error: `Сначала переместите остатки (${totalQty} шт.)` }); return; }
      // Check if has any docs or supply history
      const { count: docCount } = await supabase.from('sklad_docs').select('id', { count: 'exact', head: true })
        .eq('branch_id', branchId).or(`warehouse_from_id.eq.${req.params.id},warehouse_to_id.eq.${req.params.id}`);
      const { count: supplyCount } = await supabase.from('crm_product_supplies').select('id', { count: 'exact', head: true }).eq('warehouse_id', req.params.id);
      if ((docCount ?? 0) > 0 || (supplyCount ?? 0) > 0) {
        // Soft delete
        const { error } = await supabase.from('sklad_warehouses').update({ is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: session.display_name }).eq('id', req.params.id);
        if (error) { res.status(500).json({ error: error.message }); return; }
      } else {
        const { error } = await supabase.from('sklad_warehouses').delete().eq('id', req.params.id);
        if (error) { res.status(500).json({ error: error.message }); return; }
      }
      await writeAudit('sklad_warehouse', req.params.id, 'delete', session.display_name, branchId);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Stock by warehouse ────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/stock', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    const whCode = req.query.warehouse as string | undefined;
    try {
      const { data: whs, error: whe } = await supabase.from('sklad_warehouses').select('id,code').eq('branch_id', branchId);
      if (whe) {
        if (tableCheck(whe)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: whe.message }); return;
      }
      const whMap = new Map((whs as Row[]).map(w => [String(w.id), String(w.code)]));
      let whIds: string[] | undefined;
      if (whCode) {
        whIds = (whs as Row[]).filter(w => w.code === whCode).map(w => String(w.id));
      }
      const stock = await skladStockMap(whIds);
      const agg = new Map<string, Map<string, number>>(); // product_id → wh_code → qty
      for (const [pid, byWh] of stock) {
        const m = new Map<string, number>();
        for (const [wid, qty] of byWh) m.set(whMap.get(wid) ?? wid, qty);
        agg.set(pid, m);
      }
      const result: { product_id: string; wh_code: string; qty: number }[] = [];
      for (const [pid, byWh] of agg) for (const [code, qty] of byWh) result.push({ product_id: pid, wh_code: code, qty });
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Documents journal ──────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/docs', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const kind = req.query.kind as string | undefined;
    const permKey = kind ? `sklad.${kind}` : 'sklad.main';
    if (!can(session, permKey, 'view') && !can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const from = (req.query.from as string) || (() => { const d = new Date(Date.now() + 5*3600_000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-01`; })();
      const to = (req.query.to as string) || (() => { const d = new Date(Date.now() + 5*3600_000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`; })();
      const q = req.query.q as string | undefined;
      const showDeleted = req.query.deleted === '1';
      const warehouseId = req.query.warehouse_id as string | undefined;
      const statusFilter = req.query.status as string | undefined;
      const createdBy = req.query.created_by as string | undefined;

      // For transfer kind with SQL-176, also fetch incoming transfers to this branch
      let isTransferWide = false;
      let myWhIds: string[] = [];
      if (kind === 'transfer' && await checkSql176()) {
        const { data: whs } = await supabase.from('sklad_warehouses').select('id').eq('branch_id', branchId).eq('is_deleted', false);
        myWhIds = (whs as Row[] ?? []).map(w => String(w.id));
        isTransferWide = myWhIds.length > 0;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let query: any;
      if (isTransferWide) {
        query = supabase.from('sklad_docs').select('*')
          .or(`branch_id.eq.${branchId},warehouse_to_id.in.(${myWhIds.join(',')})`)
          .eq('kind', 'transfer')
          .gte('doc_date', from).lte('doc_date', to).order('doc_date', { ascending: false }).order('number', { ascending: false });
      } else {
        query = supabase.from('sklad_docs').select('*').eq('branch_id', branchId)
          .gte('doc_date', from).lte('doc_date', to).order('doc_date', { ascending: false }).order('number', { ascending: false });
        if (kind) query = query.eq('kind', kind);
      }
      if (statusFilter) query = query.eq('status', statusFilter);
      else if (!showDeleted) query = query.neq('status', 'deleted');
      if (warehouseId) query = query.or(`warehouse_from_id.eq.${warehouseId},warehouse_to_id.eq.${warehouseId}`);
      if (createdBy) query = query.ilike('created_by', `%${createdBy}%`);
      if (q) {
        const digits = q.replace(/\D/g, '');
        if (digits && /^[^а-яa-z]*\d+$/i.test(q.replace(/^[А-ЯA-Z]{2}-/i, ''))) query = query.eq('number', Number(digits));
        else query = query.or(`comment.ilike.%${q}%,reason.ilike.%${q}%`);
      }

      const { data, error } = await query;
      if (error) {
        if (tableCheck(error)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      const [whStock, whWriteoff] = await Promise.all([whIdByKind('stock', branchId), whIdByKind('writeoff', branchId)]);

      // Enrich transfer docs with from/to branch+warehouse names
      if (kind === 'transfer' && (data as Row[]).length > 0) {
        const whIdSet = new Set<string>();
        for (const d of data as Row[]) {
          if (d.warehouse_from_id) whIdSet.add(String(d.warehouse_from_id));
          if (d.warehouse_to_id) whIdSet.add(String(d.warehouse_to_id));
        }
        const whInfoMap = new Map<string, { name: string; branchId: string }>();
        const branchNameMap = new Map<string, string>();
        if (whIdSet.size > 0) {
          const { data: whs } = await supabase.from('sklad_warehouses').select('id,name,branch_id').in('id', [...whIdSet]);
          const bIds = new Set<string>();
          for (const w of (whs as Row[] ?? [])) {
            whInfoMap.set(String(w.id), { name: String(w.name ?? ''), branchId: String(w.branch_id ?? '') });
            if (w.branch_id) bIds.add(String(w.branch_id));
          }
          if (bIds.size > 0) {
            const { data: brs } = await supabase.from('crm_branches').select('id,name').in('id', [...bIds]);
            for (const b of (brs as Row[] ?? [])) branchNameMap.set(String(b.id), String(b.name ?? ''));
          }
        }
        res.json((data as Row[]).map(d => {
          const fromWh = d.warehouse_from_id ? whInfoMap.get(String(d.warehouse_from_id)) : null;
          const toWh = d.warehouse_to_id ? whInfoMap.get(String(d.warehouse_to_id)) : null;
          return {
            ...docOut(d, whStock, whWriteoff),
            from_branch_name: fromWh ? (branchNameMap.get(fromWh.branchId) ?? null) : null,
            from_wh_name: fromWh?.name ?? null,
            to_branch_name: toWh ? (branchNameMap.get(toWh.branchId) ?? null) : null,
            to_wh_name: toWh?.name ?? null,
          };
        }));
        return;
      }
      res.json(((data as Row[]) || []).map(d => docOut(d, whStock, whWriteoff)));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/sklad/docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const [docRes, linesRes, branchRes] = await Promise.all([
        supabase.from('sklad_docs').select('*').eq('id', req.params.id).eq('branch_id', branchId).single(),
        supabase.from('sklad_doc_lines').select('*').eq('doc_id', req.params.id).order('sort'),
        supabase.from('crm_branches').select('legal_name,bin,address,city,short_code').eq('id', branchId).maybeSingle(),
      ]);
      if (docRes.error) { res.status(docRes.error.code === 'PGRST116' ? 404 : 500).json({ error: docRes.error.message }); return; }
      if (!docRes.data) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const [whStock, whWriteoff] = await Promise.all([whIdByKind('stock', branchId), whIdByKind('writeoff', branchId)]);
      const kindD = String((docRes.data as Row).kind);

      // Enrich lines with product info
      const lineRows = (linesRes.data as Row[]) ?? [];
      const productIds = [...new Set(lineRows.map(l => String(l.product_id)).filter(Boolean))];
      const productMap = new Map<string, Row>();
      if (productIds.length > 0) {
        const { data: products } = await supabase.from('crm_products')
          .select('id,name,barcode,nomenclature,unit').in('id', productIds);
        for (const p of (products as Row[] ?? [])) productMap.set(String(p.id), p);
      }

      // Cost from sklad_moves (supply_id → crm_product_supplies) for posted writeoff/transfer
      let costByProduct: Map<string, number> | null = null;
      if ((kindD === 'writeoff' || kindD === 'transfer') && (docRes.data as Row).status === 'posted') {
        try {
          const { data: moves } = await supabase
            .from('sklad_moves').select('qty,supply_id,crm_product_supplies(id,product_id,purchase_price)')
            .eq('doc_id', req.params.id);
          if (moves) {
            costByProduct = new Map<string, number>();
            for (const m of (moves as Row[])) {
              const sup = m.crm_product_supplies as Row | null;
              if (!sup) continue;
              const pid = String(sup.product_id);
              const pp = Number(sup.purchase_price ?? 0);
              costByProduct.set(pid, (costByProduct.get(pid) ?? 0) + Number(m.qty) * pp);
            }
          }
        } catch { /* graceful — cost_sum stays null */ }
      }

      const lines = lineRows.map(l => {
        const prod = productMap.get(String(l.product_id));
        return {
          ...lineOut(l, kindD),
          name:        prod?.name ?? l.name ?? null,
          barcode:     prod?.barcode ?? null,
          nomenclature: prod?.nomenclature ?? null,
          unit:        prod?.unit ?? null,
          cost_sum:    costByProduct?.get(String(l.product_id)) ?? null,
        };
      });

      const bd = branchRes.data as Row | null;
      const org = bd ? { legal_name: bd.legal_name ?? null, bin: bd.bin ?? null, address: bd.address ?? null, city: bd.city ?? null, short_code: bd.short_code ?? null } : null;

      res.json({ ...docOut(docRes.data as Row, whStock, whWriteoff), lines, org });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Create / update draft ─────────────────────────────────────────────────────

  r.post('/kviz/api/sklad/docs', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const b = req.body as Row;
    const kind = String(b.kind ?? '');
    const permKey = `sklad.${kind}`;
    if (!can(session, permKey, 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    if (!KIND_LABEL[kind] || kind === 'surplus') { res.status(400).json({ error: 'Неверный тип документа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const docDate = String(b.doc_date || new Date().toISOString().slice(0, 10));
      const fields = await docFieldsIn(kind, b, branchId);
      let docData: Row | null = null;
      for (let attempt = 0; attempt < 5 && !docData; attempt++) {
        const { data: last, error: lastErr } = await supabase.from('sklad_docs').select('number')
          .eq('branch_id', branchId).eq('kind', kind).order('number', { ascending: false }).limit(1).maybeSingle();
        if (lastErr) {
          if (tableCheck(lastErr)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
          res.status(500).json({ error: lastErr.message }); return;
        }
        const number = Number((last as Row | null)?.number ?? 0) + 1;
        const { data: ins, error: docErr } = await supabase.from('sklad_docs').insert({
          branch_id: branchId, kind, number, doc_date: docDate, status: 'draft',
          created_by: session.display_name, created_by_id: (session as unknown as Row).id ?? null,
          ...fields,
        }).select().single();
        if (docErr) {
          if (docErr.code === '23505') continue; // номер занят параллельно — повтор
          res.status(500).json({ error: docErr.message }); return;
        }
        docData = ins as Row;
      }
      if (!docData) { res.status(500).json({ error: 'Не удалось присвоить номер, попробуйте ещё раз' }); return; }
      await _saveLines(String(docData.id), kind, (b.lines as Row[] | undefined) ?? []);
      await writeAudit('sklad_doc', String(docData.id), 'create', session.display_name, branchId);
      const [whStock, whWriteoff] = await Promise.all([whIdByKind('stock', branchId), whIdByKind('writeoff', branchId)]);
      res.json(docOut(docData, whStock, whWriteoff));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/sklad/docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: existing } = await supabase.from('sklad_docs').select('kind,status').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (!existing) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const kind = String((existing as Row).kind);
      if (!can(session, `sklad.${kind}`, 'edit') && session.role !== 'admin') {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      if ((existing as Row).status !== 'draft') { res.status(400).json({ error: 'Редактировать можно только черновик' }); return; }

      const b = req.body as Row;
      const upd: Row = { updated_at: new Date().toISOString(), ...(await docFieldsIn(kind, b, branchId)) };
      const { data, error } = await supabase.from('sklad_docs').update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (b.lines !== undefined) await _saveLines(req.params.id, kind, (b.lines as Row[]) ?? []);
      await writeAudit('sklad_doc', req.params.id, 'update', session.display_name, branchId);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Post (провести) ───────────────────────────────────────────────────────────

  r.post('/kviz/api/sklad/docs/:id/post', idempotent('sklad.post'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: existing } = await supabase.from('sklad_docs').select('kind,status').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (!existing) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const kind = String((existing as Row).kind);
      const approveKey = kind === 'writeoff' ? 'sklad.writeoff_approve' : `sklad.${kind}`;
      const canPost = kind === 'writeoff'
        ? canDo(session, 'sklad.writeoff_confirm', 'create') || can(session, 'sklad.writeoff_approve', 'edit')
        : can(session, approveKey, 'edit');
      if (!canPost && session.role !== 'admin') {
        res.status(403).json({ error: 'Нет прав на проведение' }); return;
      }
      if ((existing as Row).status === 'posted') { res.status(400).json({ error: 'Уже проведён' }); return; }

      const { data, error } = await supabase.rpc('sklad_post', { p_doc: req.params.id, p_by: session.display_name });
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAudit('sklad_doc', req.params.id, 'post', session.display_name, branchId);
      res.json({ ok: true, data });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Accept (принять) in-transit transfer ─────────────────────────────────────

  r.post('/kviz/api/sklad/docs/:id/accept', idempotent('sklad.accept'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const sql176 = await checkSql176();
    if (!sql176) { res.status(503).json({ error: 'Не выполнен SQL-176' }); return; }
    if (!can(session, 'sklad.transfer', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав на приёмку' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const { data: doc } = await supabase.from('sklad_docs')
        .select('kind,status,branch_id,number,created_by_id,warehouse_to_id').eq('id', req.params.id).maybeSingle();
      if (!doc) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const d = doc as Row;
      if (d.kind !== 'transfer') { res.status(400).json({ error: 'Это не перемещение' }); return; }
      if (d.status !== 'in_transit') { res.status(400).json({ error: 'Документ не в пути' }); return; }

      // Verify recipient warehouse belongs to current branch
      const { data: whData } = await supabase.from('sklad_warehouses')
        .select('branch_id').eq('id', d.warehouse_to_id as string).maybeSingle();
      if (!whData || (whData as Row).branch_id !== branchId) {
        res.status(403).json({ error: 'Склад-получатель не принадлежит вашему филиалу' }); return;
      }

      const { data: rpcData, error } = await supabase.rpc('sklad_accept', {
        p_doc: req.params.id, p_by: session.display_name, p_by_id: session.id ?? null,
      });
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAudit('sklad_doc', req.params.id, 'accept', session.display_name, branchId);

      // Notify sender
      const senderId = d.created_by_id as string | null;
      if (senderId) {
        notify([senderId], {
          kind: 'sklad_transfer_accepted',
          title: `Перемещение №${String(d.number ?? '').padStart(6, '0')} принято`,
          entity_type: 'sklad_doc', entity_id: req.params.id,
        }).catch(() => {/* ignore */});
      }

      res.json({ ok: true, data: rpcData });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Mark deleted ──────────────────────────────────────────────────────────────

  // ── Stock at point-in-time (requires SQL-138: sklad_stock_at) ────────────────

  r.get('/kviz/api/sklad/stock-at', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const hasStock = can(session, 'reports.stock', 'view');
    const hasSklad = can(session, 'sklad.main', 'view');
    if (!hasStock && !hasSklad && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      // Parse `at` (ISO, default = now)
      const atParam = req.query.at as string | undefined;
      const atTs = atParam ? new Date(atParam) : new Date();
      if (isNaN(atTs.getTime())) { res.status(400).json({ error: 'Неверный формат at' }); return; }
      const atIso = atTs.toISOString();
      const isNow = Math.abs(atTs.getTime() - Date.now()) < 60_000;

      // Call RPC
      const { data: rpcData, error: rpcErr } = await supabase.rpc('sklad_stock_at', { p_branch: branchId, p_at: atIso });
      if (rpcErr) {
        const msg = rpcErr.message ?? '';
        if (msg.includes('42883') || msg.includes('does not exist') || msg.includes('function')) {
          res.status(503).json({ error: 'Не выполнен SQL-138' }); return;
        }
        res.status(500).json({ error: msg }); return;
      }

      // Enrich with product and warehouse info
      const [productsRes, whRes] = await Promise.all([
        supabase.from('crm_products').select('id,name,barcode,nomenclature,unit,purchase_price,retail_price').eq('branch_id', branchId),
        supabase.from('sklad_warehouses').select('id,code,name,sort').eq('branch_id', branchId).order('sort'),
      ]);
      const branchRes = await supabase.from('crm_branches').select('short_code,legal_name,bin,address,city').eq('id', branchId).maybeSingle();
      const branchData2 = branchRes.data as Row | null;
      const shortCode = String(branchData2?.short_code ?? '');
      const prefix = shortCode ? `${shortCode}_` : '';

      const productMap = new Map<string, Row>((productsRes.data as Row[] ?? []).map(p => [String(p.id), p]));
      const whMap = new Map<string, Row>((whRes.data as Row[] ?? []).map(w => [String(w.id), { ...w, label: `${prefix}${w.code} · ${w.name}` }]));

      // Parse filters
      const whFilter = (req.query.warehouse_ids as string | undefined)?.split(',').filter(Boolean) ?? [];
      const productQ = (req.query.product_q as string | undefined)?.toLowerCase() ?? '';
      const withZero = req.query.with_zero === '1';

      const rawRows = (rpcData as Row[] ?? []).filter(r => {
        const qty = Number(r.qty ?? 0);
        if (!withZero && qty <= 0) return false;
        const wid = String(r.warehouse_id);
        if (whFilter.length && !whFilter.includes(wid)) return false;
        if (productQ) {
          const p = productMap.get(String(r.product_id));
          const haystack = `${p?.name ?? ''} ${p?.nomenclature ?? ''} ${p?.barcode ?? ''}`.toLowerCase();
          if (!haystack.includes(productQ)) return false;
        }
        return true;
      });

      const rows = rawRows.map(r => {
        const p = productMap.get(String(r.product_id)) ?? {} as Row;
        const w = whMap.get(String(r.warehouse_id)) ?? {} as Row;
        return {
          product_id:   r.product_id,
          warehouse_id: r.warehouse_id,
          wh_code:      w.code,
          wh_name:      w.name,
          wh_label:     (w as Row & { label?: string }).label,
          name:         p.name,
          barcode:      p.barcode,
          nomenclature: p.nomenclature,
          unit:         p.unit,
          purchase_price: Number(p.purchase_price ?? 0),
          retail_price:   Number(p.retail_price ?? 0),
          qty:          Number(r.qty ?? 0),
        };
      });

      const warehouses = (whRes.data as Row[] ?? []).map(w => ({ id: w.id, code: w.code, name: w.name, label: `${prefix}${w.code} · ${w.name}` }));

      // Discrepancy check if at ≈ now
      let discrepancy: { count: number } | null = null;
      if (isNow) {
        try {
          const { data: curStock } = await supabase.from('crm_product_supplies')
            .select('product_id,warehouse_id,remaining').gt('remaining', 0).eq('branch_id', branchId);
          const curMap = new Map<string, number>();
          for (const s of (curStock as Row[] ?? [])) {
            const k = `${s.product_id}|${s.warehouse_id}`;
            curMap.set(k, (curMap.get(k) ?? 0) + Number(s.remaining));
          }
          const rpcMap = new Map<string, number>();
          for (const r2 of (rpcData as Row[] ?? [])) {
            const k = `${r2.product_id}|${r2.warehouse_id}`;
            rpcMap.set(k, (rpcMap.get(k) ?? 0) + Number(r2.qty));
          }
          let mismatch = 0;
          const allKeys = new Set([...curMap.keys(), ...rpcMap.keys()]);
          for (const k of allKeys) {
            if (Math.abs((curMap.get(k) ?? 0) - (rpcMap.get(k) ?? 0)) > 0.001) {
              mismatch++;
              const [pid, wid] = k.split('|');
              const pName = String(productMap.get(pid)?.name ?? pid);
              console.warn(`[stock-at] mismatch ${pName} wh=${wid}: rpc=${rpcMap.get(k) ?? 0} cur=${curMap.get(k) ?? 0}`);
            }
          }
          if (mismatch > 0) discrepancy = { count: mismatch };
        } catch { /* ignore comparison error */ }
      }

      const org2 = branchData2 ? { legal_name: branchData2.legal_name ?? null, bin: branchData2.bin ?? null, address: branchData2.address ?? null, city: branchData2.city ?? null } : null;
      res.json({ rows, warehouses, discrepancy, org: org2 });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/sklad/docs/:id/delete', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'sklad.receipt', 'delete') && !can(session, 'sklad.delete', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав на пометку' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.rpc('sklad_mark_deleted', { p_doc: req.params.id, p_by: session.display_name });
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAudit('sklad_doc', req.params.id, 'delete', session.display_name, branchId);
      res.json({ ok: true, data });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Print ────────────────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/docs/:id/print', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const [docRes, linesRes, branchRes] = await Promise.all([
        supabase.from('sklad_docs').select('*').eq('id', req.params.id).eq('branch_id', branchId).single(),
        supabase.from('sklad_doc_lines').select('*,crm_products(name,unit)').eq('doc_id', req.params.id).order('sort'),
        supabase.from('crm_branches').select('legal_name,bin,city,address').eq('id', branchId).maybeSingle(),
      ]);
      if (docRes.error) { res.status(docRes.error.code === 'PGRST116' ? 404 : 500).json({ error: docRes.error.message }); return; }
      const doc = docRes.data as Row;
      const kind = String(doc.kind);
      if (!['transfer', 'writeoff'].includes(kind)) { res.status(400).json({ error: 'Печать доступна для перемещения и списания' }); return; }

      const br = (branchRes.data as Row) ?? {};
      const fmtDate = (d: string) => { const dt = new Date(d); return `${String(dt.getDate()).padStart(2,'0')}.${String(dt.getMonth()+1).padStart(2,'0')}.${dt.getFullYear()}`; };

      // Load warehouse names
      const whIds = [doc.warehouse_from_id, doc.warehouse_to_id].filter(Boolean) as string[];
      const whMap = new Map<string, string>();
      if (whIds.length) {
        const { data: whs } = await supabase.from('sklad_warehouses').select('id,name').in('id', whIds);
        for (const w of (whs as Row[] ?? [])) whMap.set(String(w.id), String(w.name ?? ''));
      }

      // Build items HTML table
      const lines = (linesRes.data as Row[]) ?? [];
      const city = String(br.city ?? ''); const addr = String(br.address ?? '');
      const rows = lines.map((l, i) => {
        const prod = l.crm_products as Row | null;
        const name = String(prod?.name ?? l.name ?? '');
        const unit = String(prod?.unit ?? '');
        const qty  = Number(l.qty ?? 0);
        const price = Number(l.retail_price ?? l.purchase_price ?? 0);
        const sum  = qty * price;
        return `<tr><td class="c">${i+1}</td><td>${name}</td><td class="c">${unit}</td><td class="r">${qty}</td><td class="r">${price > 0 ? price.toLocaleString('ru-RU') : ''}</td><td class="r">${sum > 0 ? sum.toLocaleString('ru-RU') : ''}</td></tr>`;
      });
      const totalQty = lines.reduce((s, l) => s + Number(l.qty ?? 0), 0);
      rows.push(`<tr class="total"><td colspan="3">Итого</td><td class="r">${totalQty}</td><td></td><td></td></tr>`);
      const items_table = `<table><thead><tr><th style="width:30px">№</th><th>Наименование</th><th style="width:60px">Ед.</th><th style="width:60px">Кол-во</th><th style="width:90px">Цена</th><th style="width:90px">Сумма</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;

      let vars: Record<string, string>;
      if (kind === 'transfer') {
        const comment = String(doc.comment ?? '');
        vars = {
          doc_no:        String(doc.number ?? '').padStart(6, '0'),
          doc_date:      doc.created_at ? fmtDate(String(doc.created_at)) : '',
          org_name:      String(br.legal_name ?? ''),
          org_bin:       String(br.bin ?? ''),
          org_address:   [city, addr].filter(Boolean).join(', '),
          wh_from_label: doc.warehouse_from_id ? (whMap.get(String(doc.warehouse_from_id)) ?? '') : '',
          wh_to_label:   doc.warehouse_to_id   ? (whMap.get(String(doc.warehouse_to_id))   ?? '') : '',
          created_by:    String(doc.created_by ?? ''),
          items_table,
          comment_block: comment ? `<div class="comment">Комментарий: ${comment}</div>` : '',
        };
      } else {
        vars = {
          doc_no:      String(doc.number ?? '').padStart(6, '0'),
          doc_date:    doc.created_at ? fmtDate(String(doc.created_at)) : '',
          org_name:    String(br.legal_name ?? ''),
          org_bin:     String(br.bin ?? ''),
          org_address: [city, addr].filter(Boolean).join(', '),
          wh_label:    doc.warehouse_from_id ? (whMap.get(String(doc.warehouse_from_id)) ?? '') : '',
          reason:      String(doc.comment ?? ''),
          created_by:  String(doc.created_by ?? ''),
          items_table,
        };
      }

      const html = await renderDoc(kind === 'transfer' ? 'transfer' : 'writeoff_act', vars);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Moves report ─────────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/moves', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'reports.sklad_moves', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = session.role !== 'admin'
      ? getActiveBranchId(session)
      : (String(req.query.branch_id || '') || null);
    const from = String(req.query.from || '');
    const to   = String(req.query.to || '');
    const kind = String(req.query.kind || '');
    if (!from || !to) { res.status(400).json({ error: 'Укажите период' }); return; }
    try {
      let docsQ = supabase.from('sklad_docs')
        .select('id,kind,number,doc_date,status,warehouse_from_id,warehouse_to_id,comment')
        .in('status', ['posted', 'in_transit'])
        .gte('doc_date', from).lte('doc_date', to)
        .order('doc_date', { ascending: false }).order('number', { ascending: false });
      if (branchId) docsQ = docsQ.eq('branch_id', branchId);
      if (kind) docsQ = docsQ.eq('kind', kind);
      const { data: docs, error: docsErr } = await docsQ;
      if (docsErr) {
        if (tableCheck(docsErr)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: docsErr.message }); return;
      }
      const docList = (docs ?? []) as Row[];
      if (!docList.length) { res.json({ rows: [], truncated: false }); return; }

      const docIds = docList.map(d => String(d.id));
      const whIdSet = new Set<string>();
      for (const d of docList) {
        if (d.warehouse_from_id) whIdSet.add(String(d.warehouse_from_id));
        if (d.warehouse_to_id)   whIdSet.add(String(d.warehouse_to_id));
      }

      const [linesRes, whRes] = await Promise.all([
        supabase.from('sklad_doc_lines')
          .select('id,doc_id,product_id,qty,purchase_price,retail_price')
          .in('doc_id', docIds).order('doc_id').order('sort'),
        whIdSet.size > 0
          ? supabase.from('sklad_warehouses').select('id,name').in('id', [...whIdSet])
          : Promise.resolve({ data: [], error: null }),
      ]);

      const lines = (linesRes.data ?? []) as Row[];
      const whMap = new Map<string, string>();
      for (const w of ((whRes.data ?? []) as Row[])) whMap.set(String(w.id), String(w.name ?? ''));

      // Product names
      const pidSet = new Set(lines.map(l => String(l.product_id)));
      let prodMap = new Map<string, string>();
      if (pidSet.size > 0) {
        const { data: prods } = await supabase.from('crm_products').select('id,name').in('id', [...pidSet]);
        for (const p of ((prods ?? []) as Row[])) prodMap.set(String(p.id), String(p.name ?? ''));
      }

      const docMap = new Map(docList.map(d => [String(d.id), d]));
      const rows: Row[] = [];
      let truncated = false;
      for (const l of lines) {
        if (rows.length >= 20000) { truncated = true; break; }
        const d = docMap.get(String(l.doc_id));
        if (!d) continue;
        const isIn = d.kind === 'receipt' || (d.kind === 'transfer' && Number(l.qty ?? 0) > 0);
        const qty = Number(l.qty ?? 0);
        const price = Number(l.purchase_price ?? l.retail_price ?? 0);
        rows.push({
          line_id:   String(l.id),
          doc_id:    String(d.id),
          doc_kind:  String(d.kind),
          kind_label: KIND_LABEL[String(d.kind)] ?? String(d.kind),
          number:    String(d.number ?? '').padStart(6, '0'),
          doc_date:  String(d.doc_date ?? ''),
          status:    String(d.status ?? ''),
          wh_from:   d.warehouse_from_id ? (whMap.get(String(d.warehouse_from_id)) ?? '') : '',
          wh_to:     d.warehouse_to_id   ? (whMap.get(String(d.warehouse_to_id))   ?? '') : '',
          product:   prodMap.get(String(l.product_id)) ?? String(l.product_id),
          qty_in:    isIn  ? qty : 0,
          qty_out:   !isIn ? qty : 0,
          amount:    qty * price,
        });
      }
      res.json({ rows, truncated });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}

// ── Line helpers ───────────────────────────────────────────────────────────────

async function _saveLines(docId: string, kind: string, lines: Row[]) {
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
  const { error: delErr } = await supabase.from('sklad_doc_lines').delete().eq('doc_id', docId);
  if (delErr) throw delErr;
  const rows = lines.filter(l => l.product_id).map((l, i) => ({
    doc_id: docId,
    product_id: l.product_id,
    sort: i * 10,
    qty: Number(l.qty ?? 0),
    purchase_price: kind === 'reprice' ? null : num(l.price_in),
    retail_price: kind === 'reprice' ? num(l.price_new) : num(l.price_out),
  }));
  if (!rows.length) return;
  const { error } = await supabase.from('sklad_doc_lines').insert(rows);
  if (error) throw error;
}
