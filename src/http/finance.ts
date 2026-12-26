import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, canDo, scopeOfAction, allow, scopeCoversDoc, accessFilter, isV3User } from './auth';
import { emitLive } from '../core/liveBus';
import { cashInShift } from './crm';
import { amountInWords } from '../lib/xlsxTemplate';
import { renderDoc } from './docs';
import { getActiveBranchId } from '../core/branch';
import { resolveBranches, parseReportSettings } from '../core/reportFilter';
import { idempotent } from '../core/idempotency';
import { assertShiftForMoney, ShiftError } from '../core/cashShift';

type Row = Record<string, unknown>;


function tableCheck(err: unknown): string | null {
  const msg = String((err as Row).message ?? (err as Row).code ?? err);
  const details = String((err as Row).details ?? '');
  if (msg.includes('42P01') || msg.includes('does not exist')) return 'Не выполнен SQL-139';
  if (msg.includes('PGRST204') || msg.includes('42703') || msg.includes('Could not find the') || details.includes('Could not find the')) return 'Не выполнен SQL-139.1 (обратитесь к администратору)';
  return null;
}

async function writeAudit(entity_type: string, entityId: string, action: string, by: string, _branchId?: string) {
  try { await supabase.from('crm_audit_log').insert({ entity_type, entity_id: entityId, action, actor: by }); } catch { /* ignore */ }
}

/** Returns the currently open shift for the branch, or null. */
async function openShift(branchId: string): Promise<Row | null> {
  const { data } = await supabase.from('crm_cash_shifts').select('id,status').eq('branch_id', branchId).eq('status', 'open').maybeSingle();
  return data as Row | null;
}

/** Format number with zero-padding to 9 digits. */
function fmtNo(n: number): string { return String(n).padStart(9, '0'); }

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()}`;
}

function fmtDateLong(iso: string): string {
  const d = new Date(iso);
  const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  const day = String(d.getDate()).padStart(2, '0');
  return `${day} ${months[d.getMonth()]} ${d.getFullYear()} г.`;
}

function fmtMoney(n: number): string {
  const int = Math.floor(n), frac = Math.round((n - int) * 100);
  return int.toLocaleString('ru-RU') + ',' + String(frac).padStart(2, '0');
}

/** Build template values map for a cash doc + branch info. */
async function buildValues(doc: Row, branchId: string): Promise<Record<string, string>> {
  const { data: branch } = await supabase.from('crm_branches').select('legal_name,bin,city,address,short_code,director_name,chief_accountant_name').eq('id', branchId).maybeSingle();
  const br = (branch as Row) ?? {};
  const amount = Number(doc.amount ?? 0);
  const city = String(br.city ?? '');
  const address = String(br.address ?? '');
  const branchAddress = [city, address].filter(Boolean).join(', ');

  return {
    org_name:          String(br.legal_name ?? ''),
    bin:               String(br.bin ?? ''),
    branch_address:    branchAddress,
    branch_short:      String(br.short_code ?? ''),
    doc_no:            fmtNo(Number(doc.number ?? 0)),
    doc_date:          doc.created_at ? fmtDate(String(doc.created_at)) : '',
    doc_date_long:     doc.created_at ? fmtDateLong(String(doc.created_at)) : '',
    amount:            fmtMoney(amount),
    amount_words:      amountInWords(amount),
    person_name:       String(doc.person_name ?? ''),
    person_doc:        String(doc.person_doc ?? ''),
    basis:             String(doc.basis ?? ''),
    attachment:        String(doc.attachment ?? ''),
    corr_account:      String(doc.corr_account ?? ''),
    purpose_code:      String(doc.purpose_code ?? ''),
    cash_account:      String(doc.cash_account ?? '1010'),
    director:          String(br.director_name ?? ''),
    chief_accountant:  String(br.chief_accountant_name ?? ''),
    cashier:           String(doc.posted_by ?? doc.created_by ?? ''),
  };
}

// ── SQL-175 guard ─────────────────────────────────────────────────────────────

let _sql175Available: boolean | null = null;
async function checkSql175(): Promise<boolean> {
  if (_sql175Available !== null) return _sql175Available;
  const { error } = await supabase.from('crm_safe_movements').select('id').limit(1);
  _sql175Available = !(error && String((error as unknown as Row).message ?? '').includes('42P01'));
  return _sql175Available;
}

async function getSafeBalance(branchId: string): Promise<number> {
  const { data } = await supabase.from('crm_safe_movements').select('type, amount').eq('branch_id', branchId);
  let bal = 0;
  for (const m of (data ?? []) as Row[]) bal += (m.type === 'in' ? 1 : -1) * Number(m.amount ?? 0);
  return bal;
}

export function buildFinanceRouter(): Router {
  const r = Router();

  // ── Safe balance ──────────────────────────────────────────────────────────────

  r.get('/kviz/api/finance/safe', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'kassa.safe', 'view', 'kassa.safe', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    if (!await checkSql175()) {
      res.status(503).json({ error: 'Не выполнен SQL-175 (crm_safe_movements)' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const balance = await getSafeBalance(branchId);
      res.json({ balance });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Branches (for finance scope) ──────────────────────────────────────────────

  r.get('/kviz/api/finance/branches', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'finance.rko', 'view', 'finance.rko', 'view') &&
        !allow(session, 'finance.pko', 'view', 'finance.pko', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const f = accessFilter(session, 'finance.rko', 'view');
      let q = supabase.from('crm_branches').select('id, name, short_code').eq('is_active', true).order('name');
      if (!('all' in f) && f.branchIds.length > 0) q = q.in('id', f.branchIds);
      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Journal ───────────────────────────────────────────────────────────────────

  r.get('/kviz/api/finance/cash-docs', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const kind = String(req.query.kind ?? '');
    const permKey = kind === 'rko' ? 'finance.rko' : kind === 'pko' ? 'finance.pko' : 'finance.rko';
    if (!allow(session, permKey, 'view', permKey, 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const reportKey = kind === 'pko' ? 'pko' : 'rko';
      const settings = parseReportSettings(req.query.s as string | undefined, reportKey);
      if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
      const resolved = await resolveBranches(session, reportKey, settings);
      if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
      if (Array.isArray(resolved.branches) && resolved.branches.length === 0) { res.json({ docs: [], total_posted: 0 }); return; }

      const now = new Date(Date.now() + 5*3600_000);
      const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth()+1).padStart(2,'0')}-01`;
      const todayStr   = `${now.getUTCFullYear()}-${String(now.getUTCMonth()+1).padStart(2,'0')}-${String(now.getUTCDate()).padStart(2,'0')}`;
      const p = settings.period ?? {};
      const from   = (req.query.from as string) || p.from || monthStart;
      const to     = (req.query.to   as string) || p.to   || todayStr;
      const status = req.query.status as string | undefined;
      const q      = req.query.q as string | undefined;

      let query = supabase.from('finance_cash_docs')
        .select('id,kind,number,created_at,amount,person_name,basis,status,posted_by,posted_at,created_by,created_by_id,expense_card_id,branch_id,crm_branches(name)')
        .gte('created_at', from + 'T00:00:00+05:00')
        .lte('created_at', to   + 'T23:59:59+05:00')
        .order('created_at', { ascending: false });

      // Branch scope from resolveBranches
      if (Array.isArray(resolved.branches)) query = query.in('branch_id', resolved.branches);
      // Owner scope (preserved from original logic)
      if (isV3User(session)) {
        const f = accessFilter(session, permKey, 'view');
        if (!('all' in f) && f.ownerIds) query = query.in('created_by_id', f.ownerIds);
      } else if (scopeOfAction(session, permKey, 'view') === 'own') {
        query = query.eq('created_by_id', session.id);
      }
      if (kind) query = query.eq('kind', kind);
      if (status) query = query.eq('status', status);
      else query = query.neq('status', 'deleted');
      if (q) {
        const digits = q.replace(/\D/g, '');
        if (digits) query = query.eq('number', Number(digits));
        else query = query.or(`person_name.ilike.%${q}%,basis.ilike.%${q}%`);
      }

      // Paginate to avoid default 1000-row cap
      const allRows: Row[] = [];
      const PG = 1000;
      for (let pg = 0; ; pg++) {
        const { data, error } = await (query as any).range(pg * PG, (pg + 1) * PG - 1);
        if (error) {
          { const tce = tableCheck(error); if (tce) { res.status(503).json({ error: tce }); return; } }
          res.status(500).json({ error: error.message }); return;
        }
        allRows.push(...((data ?? []) as Row[]));
        if (!data || data.length < PG) break;
      }
      const posted = allRows.filter(d => d.status === 'posted');
      const total  = posted.reduce((s, d) => s + Number(d.amount ?? 0), 0);
      res.json({ docs: allRows.map(d => ({ ...d, number: fmtNo(Number(d.number ?? 0)) })), total_posted: total });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Single doc ────────────────────────────────────────────────────────────────

  r.get('/kviz/api/finance/cash-docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('finance_cash_docs').select('*').eq('id', req.params.id).single();
      if (error) {
        { const tce = tableCheck(error); if (tce) { res.status(503).json({ error: tce }); return; } }
        res.status(error.code === 'PGRST116' ? 404 : 500).json({ error: error.message }); return;
      }
      const doc = data as Row;
      const permKey = String(doc.kind) === 'pko' ? 'finance.pko' : 'finance.rko';
      if (!allow(session, permKey, 'view', permKey, 'view')) {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      if (!scopeCoversDoc(session, permKey, 'view', doc)) {
        res.status(403).json({ error: 'Нет доступа к этому документу' }); return;
      }
      res.json({ ...doc, number: fmtNo(Number(doc.number ?? 0)) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Create draft ──────────────────────────────────────────────────────────────

  r.post('/kviz/api/finance/cash-docs', idempotent('fin.cash_doc'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const b = req.body as Row;
    const kind = String(b.kind ?? '');
    if (!['rko', 'pko'].includes(kind)) { res.status(400).json({ error: 'kind должен быть rko или pko' }); return; }
    const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
    if (!allow(session, permKey, 'create', permKey, 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    // Branch: use provided branch_id if user has city/network scope, else active branch
    const activeBranch = getActiveBranchId(session);
    const branchId = b.branch_id && canDo(session, permKey, 'view') ? String(b.branch_id) : activeBranch;
    if (!b.amount || Number(b.amount) <= 0) { res.status(400).json({ error: 'Укажите сумму > 0' }); return; }
    if (!b.basis || !String(b.basis).trim()) { res.status(400).json({ error: 'Укажите основание' }); return; }
    if (!b.person_name || !String(b.person_name).trim()) { res.status(400).json({ error: 'Укажите получателя / плательщика' }); return; }

    // Generate number with retry on conflict
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const { data: maxRow } = await supabase.from('finance_cash_docs')
          .select('number').eq('branch_id', branchId).eq('kind', kind)
          .order('number', { ascending: false }).limit(1).maybeSingle();
        const nextNo = Number((maxRow as Row | null)?.number ?? 0) + 1;

        const sql175 = await checkSql175();
        const insert: Row = {
          branch_id:        branchId,
          kind,
          number:           nextNo,
          status:           'draft',
          amount:           Number(b.amount),
          person_name:      String(b.person_name).trim(),
          person_doc:       b.person_doc ? String(b.person_doc).trim() : null,
          basis:            String(b.basis).trim(),
          attachment:       b.attachment ? String(b.attachment).trim() : null,
          corr_account:     b.corr_account ? String(b.corr_account).trim() : null,
          purpose_code:     b.purpose_code ? String(b.purpose_code).trim() : null,
          cash_account:     b.cash_account ? String(b.cash_account).trim() : '1010',
          comment:          b.comment ? String(b.comment).trim() : null,
          created_by:       session.display_name,
          created_by_id:    session.id,
          expense_card_id:  b.expense_card_id ? String(b.expense_card_id) : null,
        };
        if (sql175) {
          if (b.item_id) insert.item_id = String(b.item_id);
          if (b.source && ['cash', 'safe'].includes(String(b.source))) insert.source = String(b.source);
        }

        const { data, error } = await supabase.from('finance_cash_docs').insert(insert).select('*').single();
        if (error) {
          { const tce = tableCheck(error); if (tce) { res.status(503).json({ error: tce }); return; } }
          if (error.code === '23505' && attempt < 4) continue; // number conflict — retry
          res.status(500).json({ error: error.message }); return;
        }
        const doc = data as Row;
        await writeAudit('finance_cash_doc', String(doc.id), 'created', session.display_name, branchId);
        res.status(201).json({ ...doc, number: fmtNo(Number(doc.number ?? 0)) });
        return;
      } catch (e) { res.status(500).json({ error: String(e) }); return; }
    }
    res.status(500).json({ error: 'Не удалось сгенерировать номер' });
  });

  // ── Update draft ──────────────────────────────────────────────────────────────

  r.patch('/kviz/api/finance/cash-docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: existing, error: ge } = await supabase.from('finance_cash_docs').select('*').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (ge) { res.status(ge.code === 'PGRST116' ? 404 : 500).json({ error: ge.message }); return; }
      const doc = existing as Row;
      const permKey = String(doc.kind) === 'pko' ? 'finance.pko' : 'finance.rko';
      if (!allow(session, permKey, 'edit', permKey, 'edit')) {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      if (!scopeCoversDoc(session, permKey, 'edit', doc)) {
        res.status(403).json({ error: 'Нет доступа к этому документу' }); return;
      }
      if (doc.status !== 'draft') { res.status(409).json({ error: 'Редактировать можно только черновик' }); return; }
      const b = req.body as Row;
      const upd: Row = {};
      if (b.amount !== undefined && Number(b.amount) > 0) upd.amount = Number(b.amount);
      if (b.person_name !== undefined) upd.person_name = String(b.person_name).trim() || null;
      if (b.person_doc  !== undefined) upd.person_doc  = String(b.person_doc).trim()  || null;
      if (b.basis       !== undefined) upd.basis       = String(b.basis).trim()       || null;
      if (b.attachment  !== undefined) upd.attachment  = String(b.attachment).trim()  || null;
      if (b.corr_account !== undefined) upd.corr_account = String(b.corr_account).trim() || null;
      if (b.purpose_code !== undefined) upd.purpose_code = String(b.purpose_code).trim() || null;
      if (b.cash_account !== undefined) upd.cash_account = String(b.cash_account).trim() || '1010';
      if (b.comment     !== undefined) upd.comment     = String(b.comment).trim()     || null;
      if (b.item_id     !== undefined) upd.item_id     = b.item_id     || null;
      if (b.source      !== undefined) upd.source      = b.source      || null;
      if (b.branch_id   !== undefined && b.branch_id !== doc.branch_id) {
        if (scopeCoversDoc(session, permKey, 'edit', { branch_id: String(b.branch_id) })) {
          upd.branch_id = String(b.branch_id);
        }
      }

      const { data: updated, error: ue } = await supabase.from('finance_cash_docs').update(upd).eq('id', req.params.id).select('*').single();
      if (ue) { res.status(500).json({ error: ue.message }); return; }
      await writeAudit('finance_cash_doc', req.params.id, 'updated', session.display_name, branchId);
      const updDoc = updated as Row;
      res.json({ ...updDoc, number: fmtNo(Number(updDoc.number ?? 0)) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Post (провести) ───────────────────────────────────────────────────────────

  r.post('/kviz/api/finance/cash-docs/:id/post', idempotent('fin.post'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      // Read doc for permission check (not status — will be checked atomically)
      const { data: existing, error: ge } = await supabase.from('finance_cash_docs').select('*').eq('id', req.params.id).single();
      if (ge) {
        { const tce = tableCheck(ge); if (tce) { res.status(503).json({ error: tce }); return; } }
        res.status(ge.code === 'PGRST116' ? 404 : 500).json({ error: ge.message }); return;
      }
      const docPre = existing as Row;
      const kind = String(docPre.kind);
      const docBranchId = docPre.branch_id ? String(docPre.branch_id) : branchId;
      const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
      const postPerm = kind === 'pko' ? 'finance.pko_post' : 'finance.rko_post';
      if (!allow(session, permKey, 'post', postPerm, 'edit')) {
        res.status(403).json({ error: 'Нет прав на проведение' }); return;
      }
      if (!scopeCoversDoc(session, permKey, 'post', docPre)) {
        res.status(403).json({ error: 'Нет права «Провести» для документов этого филиала' }); return;
      }

      const sql175 = await checkSql175();
      const source = sql175 && docPre.source ? String(docPre.source) : 'cash';

      // For cash source: need current open shift in doc's branch
      let shift: Row | null = null;
      if (source === 'cash') {
        try {
          shift = await assertShiftForMoney(null, docBranchId) as unknown as Row;
        } catch (se) {
          if (se instanceof ShiftError) { res.status(se.status).json(se.body); return; }
          throw se;
        }
      }

      const amount = Number(docPre.amount ?? 0);

      // For РКО cash: check balance
      if (kind === 'rko' && source === 'cash' && shift) {
        const cashNow = await cashInShift(String(shift.id));
        if (amount > cashNow) {
          const allowNeg = (req.body as Row).allow_negative === true;
          if (!allowNeg || !allow(session, 'kassa.refund_minus', 'create', 'kassa.refund_negative', 'view')) {
            res.status(409).json({
              error: `В кассе ${cashNow.toLocaleString('ru-RU')} ₸, РКО на ${amount.toLocaleString('ru-RU')} ₸`,
              code:  'INSUFFICIENT_CASH',
              cash_now: cashNow,
            }); return;
          }
        }
      }

      // Atomic: set status='posted' only if still 'draft' (prevents double-post)
      const now = new Date().toISOString();
      const { data: atomicDoc, error: ae } = await supabase.from('finance_cash_docs')
        .update({ status: 'posted', posted_by: session.display_name, posted_by_id: session.id, posted_at: now })
        .eq('id', req.params.id).eq('status', 'draft')
        .select('*').single();
      if (ae) {
        if (ae.code === 'PGRST116') { res.status(409).json({ error: 'Провести можно только черновик (документ уже проводится)' }); return; }
        res.status(500).json({ error: ae.message }); return;
      }
      const doc = atomicDoc as Row;

      try {
        const movComment = `${kind.toUpperCase()} № ${fmtNo(Number(doc.number ?? 0))}: ${doc.basis}, ${doc.person_name}`;
        let movementId: string | null = null;

        if (source === 'cash' && shift) {
          const movType = kind === 'pko' ? 'in' : 'out';
          const { data: mov, error: me } = await supabase.from('crm_cash_movements').insert({
            shift_id: String(shift.id), type: movType, amount,
            comment: movComment, created_by: session.display_name,
            doc_id: req.params.id, doc_kind: kind,
          }).select('id').single();
          if (me) throw new Error(me.message);
          movementId = String((mov as Row).id);
        } else if (source === 'safe' && sql175) {
          const safeMov = kind === 'pko' ? 'in' : 'out';
          const { data: mov, error: me } = await supabase.from('crm_safe_movements').insert({
            branch_id: docBranchId, type: safeMov, amount,
            comment: movComment, created_by: session.display_name,
            doc_id: req.params.id, doc_kind: kind,
          }).select('id').single();
          if (me) throw new Error(me.message);
          movementId = String((mov as Row).id);
        }

        // Check if item has safe side-effect (incasso: RKO cash → also safe in; PKO from safe → also safe out)
        if (sql175 && source === 'cash' && doc.item_id && shift) {
          const { data: itemRow } = await supabase.from('bp_expense_items').select('code').eq('id', String(doc.item_id)).maybeSingle();
          const code = (itemRow as Row | null)?.code;
          if (code === 'safe_in') {
            await supabase.from('crm_safe_movements').insert({ branch_id: docBranchId, type: 'in', amount, comment: movComment, created_by: session.display_name, doc_id: req.params.id, doc_kind: kind });
          } else if (code === 'safe_out') {
            await supabase.from('crm_safe_movements').insert({ branch_id: docBranchId, type: 'out', amount, comment: movComment, created_by: session.display_name, doc_id: req.params.id, doc_kind: kind });
          }
        }

        const updFields: Row = {};
        if (shift) updFields.shift_id = String(shift.id);
        if (movementId) updFields.movement_id = movementId;
        if (Object.keys(updFields).length) {
          await supabase.from('finance_cash_docs').update(updFields).eq('id', req.params.id);
        }

        await writeAudit('finance_cash_doc', req.params.id, 'posted', session.display_name, docBranchId);
        res.json({ ...doc, ...updFields, number: fmtNo(Number(doc.number ?? 0)) });
      } catch (e) {
        // Revert to draft on movement failure
        await supabase.from('finance_cash_docs').update({ status: 'draft', posted_by: null, posted_by_id: null, posted_at: null }).eq('id', req.params.id);
        res.status(500).json({ error: `Ошибка проведения: ${e}` });
      }
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Unpost (отменить проведение / пометить на удаление) ──────────────────────
  // Проведённый → 'deleted' с обратным движением; черновик → 'deleted' без движения.

  r.post('/kviz/api/finance/cash-docs/:id/unpost', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: existing, error: ge } = await supabase.from('finance_cash_docs').select('*').eq('id', req.params.id).single();
      if (ge) {
        { const tce = tableCheck(ge); if (tce) { res.status(503).json({ error: tce }); return; } }
        res.status(ge.code === 'PGRST116' ? 404 : 500).json({ error: ge.message }); return;
      }
      const doc = existing as Row;
      const kind = String(doc.kind);
      const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
      const postPerm = kind === 'pko' ? 'finance.pko_post' : 'finance.rko_post';
      if (!allow(session, permKey, 'unpost', postPerm, 'edit')) {
        res.status(403).json({ error: 'Нет прав «Отменить проведение»' }); return;
      }
      if (!scopeCoversDoc(session, permKey, 'unpost', doc)) {
        res.status(403).json({ error: 'Нет доступа к этому документу' }); return;
      }
      if (doc.status === 'deleted') { res.status(409).json({ error: 'Уже помечен на удаление' }); return; }

      if (doc.status === 'posted') {
        const sql175 = await checkSql175();
        const source = sql175 && doc.source ? String(doc.source) : 'cash';
        const amount = Number(doc.amount ?? 0);
        const revComment = `Отмена ${kind.toUpperCase()} № ${fmtNo(Number(doc.number ?? 0))}`;

        if (source === 'cash' && doc.shift_id) {
          const { data: shift } = await supabase.from('crm_cash_shifts').select('id,status').eq('id', String(doc.shift_id)).maybeSingle();
          if (!shift || (shift as Row).status !== 'open') {
            res.status(409).json({ error: 'Смена уже закрыта (Z-отчёт). Оформите обратный документ' }); return;
          }
          const revType = kind === 'pko' ? 'out' : 'in';
          await supabase.from('crm_cash_movements').insert({
            shift_id: String(doc.shift_id), type: revType, amount,
            comment: revComment, created_by: session.display_name,
            doc_id: req.params.id, doc_kind: `${kind}_cancel`,
          });
          // Reverse safe side-effect if applicable
          if (sql175 && doc.item_id) {
            const { data: itemRow } = await supabase.from('bp_expense_items').select('code').eq('id', String(doc.item_id)).maybeSingle();
            const code = (itemRow as Row | null)?.code;
            const docBranchId = doc.branch_id ? String(doc.branch_id) : branchId;
            if (code === 'safe_in') {
              await supabase.from('crm_safe_movements').insert({ branch_id: docBranchId, type: 'out', amount, comment: revComment, created_by: session.display_name, doc_id: req.params.id, doc_kind: `${kind}_cancel` });
            } else if (code === 'safe_out') {
              await supabase.from('crm_safe_movements').insert({ branch_id: docBranchId, type: 'in', amount, comment: revComment, created_by: session.display_name, doc_id: req.params.id, doc_kind: `${kind}_cancel` });
            }
          }
        } else if (source === 'safe' && sql175) {
          const docBranchId = doc.branch_id ? String(doc.branch_id) : branchId;
          const revType = kind === 'pko' ? 'out' : 'in';
          await supabase.from('crm_safe_movements').insert({ branch_id: docBranchId, type: revType, amount, comment: revComment, created_by: session.display_name, doc_id: req.params.id, doc_kind: `${kind}_cancel` });
        }
      }

      await supabase.from('finance_cash_docs').update({ status: 'deleted', deleted_by: session.display_name, deleted_at: new Date().toISOString() }).eq('id', req.params.id);
      await writeAudit('finance_cash_doc', req.params.id, 'unposted', session.display_name, String(doc.branch_id ?? branchId));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Delete (физическое удаление, только draft/deleted) ───────────────────────

  r.delete('/kviz/api/finance/cash-docs/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: existing, error: ge } = await supabase.from('finance_cash_docs').select('*').eq('id', req.params.id).single();
      if (ge) {
        { const tce = tableCheck(ge); if (tce) { res.status(503).json({ error: tce }); return; } }
        res.status(ge.code === 'PGRST116' ? 404 : 500).json({ error: ge.message }); return;
      }
      const doc = existing as Row;
      const kind = String(doc.kind);
      const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
      const postPerm = kind === 'pko' ? 'finance.pko_post' : 'finance.rko_post';
      if (!allow(session, permKey, 'delete', postPerm, 'edit')) {
        res.status(403).json({ error: 'Нет прав «Удалить»' }); return;
      }
      if (!scopeCoversDoc(session, permKey, 'delete', doc)) {
        res.status(403).json({ error: 'Нет доступа к этому документу' }); return;
      }
      if (doc.status === 'posted') {
        res.status(409).json({ error: 'Сначала «Отменить проведение», затем «Удалить»' }); return;
      }
      // Аудит с копией документа
      try { await supabase.from('crm_audit_log').insert({ entity_type: 'finance_cash_doc', entity_id: req.params.id, action: 'hard_deleted', actor: session.display_name, details: doc }); } catch { /* ignore */ }
      const { error: de } = await supabase.from('finance_cash_docs').delete().eq('id', req.params.id);
      if (de) { res.status(500).json({ error: de.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Print / Download ──────────────────────────────────────────────────────────

  r.get('/kviz/api/finance/cash-docs/:id/print', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data, error: ge } = await supabase.from('finance_cash_docs').select('*').eq('id', req.params.id).single();
      if (ge) {
        { const tce = tableCheck(ge); if (tce) { res.status(503).json({ error: tce }); return; } }
        res.status(ge.code === 'PGRST116' ? 404 : 500).json({ error: ge.message }); return;
      }
      const doc = data as Row;
      const kind = String(doc.kind);
      const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
      if (!allow(session, permKey, 'print', permKey, 'view')) {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      if (!scopeCoversDoc(session, permKey, 'print', doc)) {
        res.status(403).json({ error: 'Нет доступа к этому документу' }); return;
      }

      const values = await buildValues(doc, String(doc.branch_id ?? branchId));
      const html = await renderDoc(kind, values);
      await writeAudit('finance_cash_doc', req.params.id, 'print', session.display_name, branchId);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Movements (кассовые/сейфовые движения по документу) ─────────────────────

  r.get('/kviz/api/finance/cash-docs/:id/movements', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: doc } = await supabase.from('finance_cash_docs').select('branch_id,kind').eq('id', req.params.id).maybeSingle();
      if (!doc) { res.status(404).json({ error: 'Документ не найден' }); return; }
      const kind = String((doc as Row).kind);
      const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
      if (!allow(session, permKey, 'view', permKey, 'view') && session.role !== 'admin') {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      const [cashRes, safeRes] = await Promise.all([
        supabase.from('crm_cash_movements').select('id,type,amount,comment,created_by,created_at').eq('doc_id', req.params.id).order('created_at'),
        supabase.from('crm_safe_movements').select('id,type,amount,comment,created_by,created_at').eq('doc_id', req.params.id).order('created_at'),
      ]);
      type MovRowTyped = Row & { created_at: string };
      const rows = [
        ...((cashRes.data ?? []) as unknown as MovRowTyped[]).map(r => ({ ...r, source: 'cash' })),
        ...((safeRes.data ?? []) as unknown as MovRowTyped[]).map(r => ({ ...r, source: 'safe' })),
      ].sort((a, b) => a.created_at.localeCompare(b.created_at));
      res.json(rows);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Sale view for reports (no kassa token required) ───────────────────────────

  r.get('/kviz/api/reports/sale/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'reports.sales', 'view', 'reports.sales', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const { data, error } = await supabase.from('crm_sales')
        .select('id,number,created_at,cashier,manager,branch_id,client_id,status,total,paid_amount,debt_amount,pay_mode,crm_clients(full_name,phone),crm_branches(name),crm_sale_items(id,item_type,name,qty,unit_price,discount,total),crm_sale_payments(payment_method_id,amount,kind,paid_at)')
        .eq('id', req.params.id).single();
      if (error) {
        if (error.code === 'PGRST116') { res.status(404).json({ error: 'Продажа не найдена' }); return; }
        console.error('[reports/sale]', error.message);
        res.status(500).json({ error: 'Ошибка базы данных' }); return;
      }
      if (!data) { res.status(404).json({ error: 'Продажа не найдена' }); return; }
      if (!scopeCoversDoc(session, 'reports.sales', 'view', data as Row)) {
        res.status(403).json({ error: 'Нет доступа к этой записи' }); return;
      }
      const [pmResult, refundsResult] = await Promise.all([
        supabase.from('crm_payment_methods').select('id,name,kind'),
        supabase.from('crm_refund_requests').select('id,number,status,calc_amount,created_at,created_by_name').eq('sale_id', req.params.id).order('created_at', { ascending: false }),
      ]);
      const pmMap = new Map((pmResult.data ?? []).map((p: Row) => [p.id as number, { name: p.name as string, kind: p.kind as string }]));
      const payments = ((data as Row).crm_sale_payments as Row[] ?? []).map((p: Row) => ({
        payment_method_id: p.payment_method_id,
        amount: p.amount,
        kind: p.kind,
        paid_at: p.paid_at,
        method_name: pmMap.get(p.payment_method_id as number)?.name ?? null,
        method_kind: pmMap.get(p.payment_method_id as number)?.kind ?? null,
      }));
      const showPhone = can(session, 'clients.phone', 'view');
      const clientRow = (data as Row).crm_clients as Row | null;
      const maskedClient = clientRow ? {
        full_name: clientRow.full_name,
        phone: showPhone ? clientRow.phone : (clientRow.phone ? '***' : null),
      } : null;
      const items = ((data as Row).crm_sale_items as Row[] ?? []);
      const has_plan = items.some((it: Row) => it.item_type === 'plan');
      const branch_name = ((data as Row).crm_branches as Row | null)?.name ?? null;
      const refunds = (refundsResult.data ?? []).map((r: Row) => ({
        id: r.id, number: r.number, status: r.status, calc_amount: r.calc_amount,
        created_at: r.created_at, created_by_name: r.created_by_name,
      }));
      res.json({ ...data, crm_clients: maskedClient, crm_branches: undefined, branch_name, has_plan, payments, refunds });
    } catch (e) {
      console.error('[reports/sale]', e);
      res.status(500).json({ error: 'Ошибка сервера' });
    }
  });

  return r;
}
