import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';

const BRANCH_ID = '00000000-0000-0000-0000-000000000001';
type Row = Record<string, unknown>;

const KIND_LABEL: Record<string, string> = {
  receipt: 'Поступление', transfer: 'Перемещение', surplus: 'Оприходование',
  writeoff: 'Списание', reprice: 'Переоценка', branch_transfer: 'Межфилиальное',
};

function tableCheck(err: unknown): boolean {
  const msg = String((err as Row).message ?? (err as Row).code ?? err);
  return msg.includes('42P01') || msg.includes('does not exist');
}

async function writeAudit(entity: string, entityId: string, action: string, by: string) {
  try { await supabase.from('crm_audit_log').insert({ entity, entity_id: entityId, action, performed_by: by, branch_id: BRANCH_ID }); } catch { /* ignore */ }
}

export function buildSkladRouter(): Router {
  const r = Router();

  // ── Warehouses ───────────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/warehouses', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const branchRes = await supabase.from('crm_branches').select('short_code').eq('id', BRANCH_ID).maybeSingle();
      const shortCode = String((branchRes.data as Row | null)?.short_code ?? '');
      const { data, error } = await supabase.from('sklad_warehouses').select('id,code,kind,name,sort').eq('branch_id', BRANCH_ID).order('sort');
      if (error) {
        if (tableCheck(error)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      const prefix = shortCode ? `${shortCode}_` : '';
      res.json((data || []).map((w: Row) => ({ ...w, label: `${prefix}${w.code} · ${w.name}` })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Stock by warehouse ────────────────────────────────────────────────────────

  r.get('/kviz/api/sklad/stock', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const whCode = req.query.warehouse as string | undefined;
    try {
      const { data: whs, error: whe } = await supabase.from('sklad_warehouses').select('id,code').eq('branch_id', BRANCH_ID);
      if (whe) {
        if (tableCheck(whe)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: whe.message }); return;
      }
      const whMap = new Map((whs as Row[]).map(w => [String(w.id), String(w.code)]));
      let whIds: string[] | undefined;
      if (whCode) {
        whIds = (whs as Row[]).filter(w => w.code === whCode).map(w => String(w.id));
      }
      let q = supabase.from('sklad_moves').select('product_id,wh_id,qty');
      if (whIds?.length) q = q.in('wh_id', whIds);
      const { data: moves, error: me } = await q;
      if (me) { res.status(500).json({ error: me.message }); return; }

      // aggregate: product_id + wh_code → qty
      const agg = new Map<string, Map<string, number>>(); // product_id → wh_code → qty
      for (const m of ((moves as Row[]) ?? [])) {
        const pid = String(m.product_id); const code = whMap.get(String(m.wh_id)) ?? String(m.wh_id);
        if (!agg.has(pid)) agg.set(pid, new Map());
        agg.get(pid)!.set(code, (agg.get(pid)!.get(code) ?? 0) + Number(m.qty));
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
    try {
      const from = (req.query.from as string) || (() => { const d = new Date(Date.now() + 5*3600_000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-01`; })();
      const to = (req.query.to as string) || (() => { const d = new Date(Date.now() + 5*3600_000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`; })();
      const q = req.query.q as string | undefined;
      const showDeleted = req.query.deleted === '1';

      let query = supabase.from('sklad_docs').select('*').eq('branch_id', BRANCH_ID)
        .gte('doc_date', from).lte('doc_date', to).order('doc_date', { ascending: false }).order('number', { ascending: false });
      if (kind) query = query.eq('kind', kind);
      if (!showDeleted) query = query.neq('status', 'deleted');
      if (q) query = query.or(`number.ilike.%${q}%,comment.ilike.%${q}%`);

      const { data, error } = await query;
      if (error) {
        if (tableCheck(error)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/sklad/docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.main', 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const [docRes, linesRes] = await Promise.all([
        supabase.from('sklad_docs').select('*').eq('id', req.params.id).eq('branch_id', BRANCH_ID).single(),
        supabase.from('sklad_doc_lines').select('*').eq('doc_id', req.params.id).order('sort'),
      ]);
      if (docRes.error) { res.status(docRes.error.code === 'PGRST116' ? 404 : 500).json({ error: docRes.error.message }); return; }
      if (!docRes.data) { res.status(404).json({ error: 'Документ не найден' }); return; }
      res.json({ ...docRes.data, lines: linesRes.data ?? [] });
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
    if (!KIND_LABEL[kind]) { res.status(400).json({ error: 'Неверный тип документа' }); return; }
    try {
      const docDate = String(b.doc_date || new Date().toISOString().slice(0, 10));
      const doc: Row = {
        branch_id: BRANCH_ID, kind, doc_date: docDate, status: 'draft',
        created_by: session.display_name, comment: b.comment ?? null,
      };
      if (b.wh_id) doc.wh_id = b.wh_id;
      if (b.wh_from_id) doc.wh_from_id = b.wh_from_id;
      if (b.wh_to_id) doc.wh_to_id = b.wh_to_id;
      if (b.supplier_id) doc.supplier_id = b.supplier_id;

      const { data: docData, error: docErr } = await supabase.from('sklad_docs').insert(doc).select().single();
      if (docErr) {
        if (tableCheck(docErr)) { res.status(503).json({ error: 'Не выполнен SQL-135-A' }); return; }
        res.status(500).json({ error: docErr.message }); return;
      }
      await _saveLines(docData.id, (b.lines as Row[] | undefined) ?? []);
      await writeAudit('sklad_doc', docData.id, 'create', session.display_name);
      res.json(docData);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/sklad/docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: existing } = await supabase.from('sklad_docs').select('kind,status').eq('id', req.params.id).eq('branch_id', BRANCH_ID).single();
      if (!existing) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const kind = String((existing as Row).kind);
      if (!can(session, `sklad.${kind}`, 'edit') && session.role !== 'admin') {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      if ((existing as Row).status !== 'draft') { res.status(400).json({ error: 'Редактировать можно только черновик' }); return; }

      const b = req.body as Row;
      const upd: Row = { updated_at: new Date().toISOString() };
      for (const k of ['doc_date','comment','wh_id','wh_from_id','wh_to_id','supplier_id']) if (b[k] !== undefined) upd[k] = b[k];
      const { data, error } = await supabase.from('sklad_docs').update(upd).eq('id', req.params.id).eq('branch_id', BRANCH_ID).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (b.lines !== undefined) await _saveLines(req.params.id, (b.lines as Row[]) ?? []);
      await writeAudit('sklad_doc', req.params.id, 'update', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Post (провести) ───────────────────────────────────────────────────────────

  r.post('/kviz/api/sklad/docs/:id/post', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: existing } = await supabase.from('sklad_docs').select('kind,status').eq('id', req.params.id).eq('branch_id', BRANCH_ID).single();
      if (!existing) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const kind = String((existing as Row).kind);
      const approveKey = kind === 'writeoff' ? 'sklad.writeoff_approve' : `sklad.${kind}`;
      if (!can(session, approveKey, 'edit') && session.role !== 'admin') {
        res.status(403).json({ error: 'Нет прав на проведение' }); return;
      }
      if ((existing as Row).status === 'posted') { res.status(400).json({ error: 'Уже проведён' }); return; }

      const { data, error } = await supabase.rpc('sklad_post', { p_doc: req.params.id, p_by: session.display_name });
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAudit('sklad_doc', req.params.id, 'post', session.display_name);
      res.json({ ok: true, data });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Mark deleted ──────────────────────────────────────────────────────────────

  r.post('/kviz/api/sklad/docs/:id/delete', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'sklad.delete', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав на пометку' }); return;
    }
    try {
      const { data, error } = await supabase.rpc('sklad_mark_deleted', { p_doc: req.params.id, p_by: session.display_name });
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAudit('sklad_doc', req.params.id, 'delete', session.display_name);
      res.json({ ok: true, data });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}

// ── Line helpers ───────────────────────────────────────────────────────────────

async function _saveLines(docId: string, lines: Row[]) {
  await supabase.from('sklad_doc_lines').delete().eq('doc_id', docId);
  if (!lines.length) return;
  const rows = lines.map((l, i) => ({
    doc_id: docId,
    product_id: l.product_id,
    sort: i * 10,
    qty: Number(l.qty ?? 0),
    price_in: l.price_in !== undefined ? Number(l.price_in) : null,
    price_out: l.price_out !== undefined ? Number(l.price_out) : null,
    price_new: l.price_new !== undefined ? Number(l.price_new) : null,
  }));
  await supabase.from('sklad_doc_lines').insert(rows);
}
