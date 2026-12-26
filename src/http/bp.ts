import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'crypto';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, canDo, seeAll, allow, isV3User, scopeOfAction, scopeCoversDoc } from './auth';
import { emitLive } from '../core/liveBus';
import { notify } from '../lib/notify';
import { BP_PROCESS_MAP, BP_STAGE_EDITABLE, DENOMINATIONS, type BpProcess, type BpStage, bpFileName } from '../core/bpProcesses';
import { LEGACY_TO_V3 } from '../core/permissions';
import { getActiveBranchId, FIRST_BRANCH_ID } from '../core/branch';
import { resolveBranches, parseReportSettings } from '../core/reportFilter';
import { idempotent } from '../core/idempotency';
import { renderDoc } from './docs';
import { freezeClient } from '../core/freeze';
import { getPlanBalances } from '../core/planBalance';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

type Row = Record<string, unknown>;

function yekToday() {
  const d = new Date(Date.now() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth()+1)}-${p(d.getUTCDate())}`;
}

function tableCheck(err: unknown): boolean {
  const msg = String((err as Row).message ?? (err as Row).code ?? err);
  return msg.includes('relation "public.bp_cards" does not exist') || msg.includes('42P01');
}

async function signFiles(files: Row[]): Promise<Row[]> {
  if (!files.length) return files;
  return Promise.all(files.map(async f => {
    if (!f.path) return f;
    const name = String(f.name ?? 'file');
    const [inline, dl] = await Promise.all([
      supabase.storage.from('bp-files').createSignedUrl(String(f.path), 600),
      supabase.storage.from('bp-files').createSignedUrl(String(f.path), 600, { download: name }),
    ]);
    return { ...f, url: inline.data?.signedUrl ?? '', download_url: dl.data?.signedUrl ?? '' };
  }));
}

// Find users with a v3 access item+action (for notifications)
async function findUsersWithV3Action(itemKey: string, action: string): Promise<string[]> {
  const [unitRes, userRes] = await Promise.all([
    supabase.from('app_org_unit_access')
      .select('unit_id').eq('item_key', itemKey).eq('action', action).neq('scope', 'none'),
    supabase.from('app_user_access')
      .select('user_id').eq('item_key', itemKey).eq('action', action).neq('scope', 'none'),
  ]);
  const unitIds = (unitRes.data ?? []).map((r: Row) => String(r.unit_id));
  const personalIds = (userRes.data ?? []).map((r: Row) => String(r.user_id));
  if (!unitIds.length) return [...new Set(personalIds)];
  const { data: members } = await supabase.from('app_org_unit_members')
    .select('user_id').in('unit_id', unitIds);
  return [...new Set([...(members ?? []).map((r: Row) => String(r.user_id)), ...personalIds])];
}

// Collect user IDs with a specific legacy perm key (edit level), also covers v3 users
async function usersWithPerm(permKey: string): Promise<string[]> {
  const { data } = await supabase.from('app_user_permissions')
    .select('user_id').eq('perm_key', permKey).eq('level', 'edit');
  const legacyIds = (data ?? []).map((r: Row) => String(r.user_id));
  const v3Map = LEGACY_TO_V3[permKey];
  if (!v3Map) return legacyIds;
  const v3Action = v3Map.editActions[0] ?? 'edit';
  const v3Ids = await findUsersWithV3Action(v3Map.item, v3Action).catch(() => []);
  return [...new Set([...legacyIds, ...v3Ids])];
}

// ── BP access helpers (task 140.4.2) ────────────────────────────────────────
// Доступ к процессу = bp.<proc>.view ИЛИ view любого этапа этого процесса.
// Охват карточки в этапе S = max(bp.<proc>.view, bp.<proc>.<S>.view).
// Подход к «approver» для перехода в этап T — только bp.<proc>.<T>.status;
// у legacy-пользователя — fallback can(approvePerm,'edit').

function bpViewOfProcess(session: ReturnType<typeof getSessionWithPerms> extends Promise<infer S> ? S : never, proc: string): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  const cfg = BP_PROCESS_MAP.get(proc as BpProcess);
  if (!cfg) return false;
  if (!isV3User(session)) {
    return can(session, cfg.basePerm, 'view') || can(session, cfg.approvePerm, 'view');
  }
  if (canDo(session, `bp.${proc}`, 'view')) return true;
  for (const st of cfg.stages) {
    if (canDo(session, `bp.${proc}.${st.key}`, 'view')) return true;
  }
  return false;
}

/** Scope охвата просмотра карточек на этапе этапе S (own/branch/city/network/none). */
function bpStageViewScope(session: any, proc: string, stage: string): 'none' | 'own' | 'branch' | 'city' | 'network' {
  if (!session) return 'none';
  if (session.role === 'admin') return 'network';
  const sProc = scopeOfAction(session, `bp.${proc}`, 'view');
  const sStage = scopeOfAction(session, `bp.${proc}.${stage}`, 'view');
  const rank = { none: 0, own: 1, branch: 2, city: 3, network: 4 } as const;
  return (rank[sProc] >= rank[sStage] ? sProc : sStage) as any;
}

/** Максимальный охват view по любому этапу + process view (для фильтра списка). */
function bpMaxViewScope(session: any, proc: string): 'none' | 'own' | 'branch' | 'city' | 'network' {
  if (!session) return 'none';
  if (session.role === 'admin') return 'network';
  const cfg = BP_PROCESS_MAP.get(proc as BpProcess);
  if (!cfg) return 'none';
  const rank = { none: 0, own: 1, branch: 2, city: 3, network: 4 } as const;
  let best: 'none' | 'own' | 'branch' | 'city' | 'network' = scopeOfAction(session, `bp.${proc}`, 'view');
  for (const st of cfg.stages) {
    const s = scopeOfAction(session, `bp.${proc}.${st.key}`, 'view');
    if (rank[s] > rank[best]) best = s;
  }
  return best;
}

/** Переход в этап T — право bp.<proc>.<T>.status; legacy — approvePerm.edit. */
function bpCanMoveToStage(session: any, cfg: any, toStage: string): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  if (isV3User(session)) return canDo(session, `bp.${cfg.key}.${toStage}`, 'status');
  return can(session, cfg.approvePerm, 'edit');
}

/** Approver хотя бы одного этапа процесса (для комментариев, файлов, уведомлений). */
function bpIsAnyStageApprover(session: any, cfg: any): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  if (!isV3User(session)) return can(session, cfg.approvePerm, 'edit');
  for (const st of cfg.stages) {
    if (canDo(session, `bp.${cfg.key}.${st.key}`, 'status')) return true;
  }
  return false;
}

interface BpRights {
  can_view: boolean;
  can_edit_fields: boolean;
  can_files_add: boolean;
  can_files_delete: boolean;
  moves: BpStage[];
  editable_fields: string[];
}

/** Is this session a "worker" on the given stage of a card? (author/subject or has stage.edit scope covering card branch) */
function bpIsWorkerOnStage(session: any, proc: string, stage: string, cardBranchId: string, cardAuthorId: string | null, cardSubjectId: string | null): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  const isAuthorSubject = session.id === cardAuthorId || session.id === cardSubjectId;
  if (isAuthorSubject) return true;
  const cfg = BP_PROCESS_MAP.get(proc as BpProcess);
  if (!cfg) return false;
  if (isV3User(session)) {
    return scopeCoversDoc(session, `bp.${proc}.${stage}`, 'edit', { branch_id: cardBranchId, created_by_id: cardAuthorId ?? undefined });
  }
  // Legacy: has base perm edit
  return can(session, cfg.basePerm, 'edit');
}

/** Compute what the given session may do on a card. Returns rights object attached to GET /cards/:id response. */
function bpCardRights(session: any, card: Row): BpRights {
  const none: BpRights = { can_view: false, can_edit_fields: false, can_files_add: false, can_files_delete: false, moves: [], editable_fields: [] };
  if (!session) return none;
  const proc = String(card.process ?? '') as BpProcess;
  const stage = String(card.stage ?? '') as BpStage;
  const cfg = BP_PROCESS_MAP.get(proc);
  if (!cfg) return none;
  const cardBranchId = String(card.branch_id ?? '');
  const authorId = card.author_user_id ? String(card.author_user_id) : null;
  const subjectId = card.subject_user_id ? String(card.subject_user_id) : null;
  const isAdmin = session.role === 'admin';

  // view
  const viewScope = bpStageViewScope(session, proc, stage);
  const can_view = isAdmin || viewScope !== 'none';

  const isTerminal = cfg.terminalStages.includes(stage);
  const isApprover = isAdmin || bpIsAnyStageApprover(session, cfg);
  const isWorker = bpIsWorkerOnStage(session, proc, stage, cardBranchId, authorId, subjectId);
  const stagePerm = BP_STAGE_EDITABLE[`${proc}.${stage}`];

  const can_edit_fields = !isTerminal && isWorker && (stagePerm?.editableFields?.length ?? 0) > 0;
  const can_files_add = !isTerminal && (
    (isWorker && (stagePerm?.canFilesAdd ?? false)) ||
    (isApprover && (stagePerm?.approverFilesAdd ?? false))
  );
  const can_files_delete = !isTerminal && isWorker && (stagePerm?.canFilesAdd ?? false);

  // available moves
  const transitions = cfg.transitions[stage] ?? [];
  const moves: BpStage[] = [];
  for (const tx of transitions) {
    if (tx.who === 'author' && isWorker) moves.push(tx.to);
    else if (tx.who === 'approver' && (isAdmin || bpCanMoveToStage(session, cfg, tx.to))) moves.push(tx.to);
  }

  return { can_view, can_edit_fields, can_files_add, can_files_delete, moves, editable_fields: stagePerm?.editableFields ?? [] };
}

export function buildBpRouter(): Router {
  const r = Router();

  // ── Helpers / meta ──────────────────────────────────────────────────────────

  // GET /kviz/api/bp/users — users of this branch for pickers
  r.get('/kviz/api/bp/users', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data } = await supabase.from('app_users')
        .select('id,display_name,role').eq('is_active', true).order('display_name');
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/bp/positions — active positions for role picker
  r.get('/kviz/api/bp/positions', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data } = await supabase.from('app_positions')
        .select('id,code,name').eq('is_archived', false).order('sort').order('name');
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/bp/shifts/closed-last — last closed cash shift (for Z-report)
  r.get('/kviz/api/bp/shifts/closed-last', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await supabase.from('crm_cash_shifts')
        .select('id,number,closing_no,closed_at,expected_cash,counted_cash,closing_doc')
        .eq('branch_id', branchId).eq('status', 'closed')
        .order('closed_at', { ascending: false }).limit(7);
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/bp/shifts/:id/totals — cash_report + cashless_report for closed shift
  r.get('/kviz/api/bp/shifts/:id/totals', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const shiftId = req.params.id;
      const { data: shift } = await supabase.from('crm_cash_shifts')
        .select('expected_cash,status').eq('id', shiftId).maybeSingle();
      if (!shift) { res.status(404).json({ error: 'Смена не найдена' }); return; }
      const cash_report = Number((shift as Row).expected_cash ?? 0);

      // Cashless: sum cashless sale payments - cashless refund payments for this shift
      const { data: salesInShift } = await supabase.from('crm_sales').select('id').eq('shift_id', shiftId);
      const saleIds = (salesInShift ?? []).map((s: Row) => s.id as string);
      const { data: refundsInShift } = await supabase.from('crm_refunds').select('id').eq('shift_id', shiftId);
      const refundIds = (refundsInShift ?? []).map((r: Row) => r.id as string);

      const [spRes, rpRes] = await Promise.all([
        saleIds.length
          ? supabase.from('crm_sale_payments').select('amount,crm_payment_methods(kind)').in('sale_id', saleIds)
          : Promise.resolve({ data: [] as Row[] }),
        refundIds.length
          ? supabase.from('crm_refund_payments').select('amount,crm_payment_methods(kind)').in('refund_id', refundIds)
          : Promise.resolve({ data: [] as Row[] }),
      ]);
      let cashless_report = 0;
      for (const p of (spRes.data ?? []) as Row[]) {
        const kind = ((p.crm_payment_methods as Row | null)?.kind as string) ?? '';
        if (kind === 'cashless') cashless_report += Number(p.amount);
      }
      for (const p of (rpRes.data ?? []) as Row[]) {
        const kind = ((p.crm_payment_methods as Row | null)?.kind as string) ?? '';
        if (kind === 'cashless') cashless_report -= Number(p.amount);
      }

      res.json({ cash_report, cashless_report: Math.max(0, cashless_report) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/bp/badges — pending cards per process for badge
  r.get('/kviz/api/bp/badges', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      // Count cards where user is approver and card is in a stage needing approval
      const processes = ['checkin', 'z_report', 'shift_accept', 'expense', 'client_statement'];
      const result: Record<string, number> = {};
      for (const proc of processes) {
        const cfg = BP_PROCESS_MAP.get(proc as BpProcess);
        if (!cfg) continue;
        if (!can(session, cfg.approvePerm, 'edit') && session.role !== 'admin') continue;
        // Stages that have outgoing approver transitions
        const approverStages = Object.entries(cfg.transitions)
          .filter(([, txs]) => (txs ?? []).some(t => t.who === 'approver'))
          .map(([s]) => s);
        if (!approverStages.length) continue;
        const { count } = await supabase.from('bp_cards')
          .select('id', { count: 'exact', head: true })
          .eq('process', proc).eq('branch_id', branchId)
          .in('stage', approverStages).eq('is_deleted', false);
        result[proc] = count ?? 0;
      }
      res.json(result);
    } catch (e) { res.json({}); }
  });

  // ── Cards list ───────────────────────────────────────────────────────────────

  r.get('/kviz/api/bp/:process/cards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const proc = req.params.process as BpProcess;
    const cfg = BP_PROCESS_MAP.get(proc);
    if (!cfg) { res.status(404).json({ error: 'Процесс не найден' }); return; }
    if (!bpViewOfProcess(session, proc)) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      let q = supabase.from('bp_cards').select('*')
        .eq('process', proc).eq('branch_id', branchId).eq('is_deleted', false)
        .order('card_date', { ascending: false }).order('created_at', { ascending: false });
      if (req.query.from)         q = q.gte('card_date', String(req.query.from));
      if (req.query.to)           q = q.lte('card_date', String(req.query.to));
      if (req.query.subject)      q = q.ilike('subject_name', `%${req.query.subject}%`);
      if (req.query.author)       q = q.ilike('author_name', `%${req.query.author}%`);
      if (req.query.stage) {
        const stages = String(req.query.stage).split(',').map(s => s.trim()).filter(Boolean);
        q = stages.length === 1 ? q.eq('stage', stages[0]) : q.in('stage', stages);
      }
      if (req.query.f_q) {
        const fq = String(req.query.f_q).replace(/[%_]/g, c => `\\${c}`);
        q = q.or(`subject_name.ilike.%${fq}%,author_name.ilike.%${fq}%`);
      }
      if (req.query.subject_id)   q = q.eq('subject_user_id', String(req.query.subject_id));
      if (req.query.author_id)    q = q.eq('author_user_id', String(req.query.author_id));
      if (req.query.decided_by)   q = q.eq('decided_by', String(req.query.decided_by));
      if (req.query.amount_min)   q = q.gte('amount', Number(req.query.amount_min));
      if (req.query.amount_max)   q = q.lte('amount', Number(req.query.amount_max));
      if (req.query.discrepancy === 'true') q = q.eq('has_discrepancy', true);
      if (req.query.result)       q = q.filter('data->>result', 'eq', String(req.query.result));
      if (req.query.pay_kind)     q = q.filter('data->>pay_kind', 'eq', String(req.query.pay_kind));
      if (req.query.expense_item_id) q = q.filter('data->>expense_item_id', 'eq', String(req.query.expense_item_id));
      if (req.query.stmt_type)    q = q.filter('data->>statement_type', 'eq', String(req.query.stmt_type));
      if (req.query.overdue_days) {
        const cutoff = new Date(Date.now() - Number(req.query.overdue_days) * 86400_000).toISOString();
        q = q.lte('stage_changed_at', cutoff);
      }
      // Own-scope filter: users with 'own' max view scope see only their own cards
      if (bpMaxViewScope(session, proc) === 'own') {
        q = q.or(`author_user_id.eq.${session.id},subject_user_id.eq.${session.id}`);
      }
      const { data, error } = await q.limit(500);
      if (error) {
        if (tableCheck(error)) { res.status(503).json({ error: 'Не выполнен SQL-131' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      // Sign file URLs
      const cards = await Promise.all((data ?? []).map(async (card: Row) => ({
        ...card,
        files: await signFiles((card.files as Row[]) ?? []),
      })));
      res.json(cards);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Single card ──────────────────────────────────────────────────────────────

  r.get('/kviz/api/bp/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: card, error } = await supabase.from('bp_cards').select('*').eq('id', req.params.id).single();
      if (error || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      const cfg = BP_PROCESS_MAP.get((card as Row).process as BpProcess);
      if (!cfg) { res.status(400).json({ error: 'Неизвестный процесс' }); return; }
      if (!bpViewOfProcess(session, String((card as Row).process ?? ''))) {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      // Branch access check: own-scope users cannot see other people's cards from other branches
      const cardViewScope = bpMaxViewScope(session, String((card as Row).process ?? ''));
      if (cardViewScope === 'own') {
        const isOwn = String((card as Row).author_user_id) === session.id || String((card as Row).subject_user_id) === session.id;
        if (!isOwn) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      }
      const { data: events } = await supabase.from('bp_card_events')
        .select('*').eq('card_id', req.params.id).order('created_at');
      const rights = bpCardRights(session, card as Row);
      let signedCard: Row = { ...card, files: await signFiles((card as Row).files as Row[] ?? []), rights };
      // Enrich checkin card with shift photo URL
      if ((card as Row).process === 'checkin' && (card as Row).staff_shift_id) {
        const { data: sh } = await supabase.from('staff_shifts')
          .select('photo_in_path,started_at,ended_at,role').eq('id', (card as Row).staff_shift_id as string).maybeSingle();
        if (sh) {
          let photo_url: string | null = null;
          if ((sh as Row).photo_in_path) {
            const { data: su } = await supabase.storage.from('shift-photos').createSignedUrl(String((sh as Row).photo_in_path), 600);
            photo_url = su?.signedUrl ?? null;
          }
          signedCard = { ...signedCard, shift_photo_url: photo_url, shift_started_at: (sh as Row).started_at, shift_ended_at: (sh as Row).ended_at, shift_role: (sh as Row).role };
        }
      }
      res.json({ card: signedCard, events: events ?? [] });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Create card ──────────────────────────────────────────────────────────────

  r.post('/kviz/api/bp/cards', idempotent('bp.card'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const b = req.body as Row;
    const proc = String(b.process ?? '') as BpProcess;
    const cfg = BP_PROCESS_MAP.get(proc);
    if (!cfg) { res.status(400).json({ error: 'Неизвестный процесс' }); return; }
    if (!can(session, cfg.basePerm, 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const today = yekToday();
      const insert: Row = {
        process:         proc,
        stage:           'new',
        branch_id:       branchId,
        author_user_id:  session.id,
        author_name:     session.display_name,
        subject_user_id: b.subject_user_id ?? session.id,
        subject_name:    b.subject_name ?? session.display_name,
        manager_user_id: b.manager_user_id ?? null,
        client_id:       b.client_id ?? null,
        staff_shift_id:  b.staff_shift_id ?? null,
        cash_shift_id:   b.cash_shift_id ?? null,
        card_date:       b.card_date ?? today,
        amount:          b.amount ?? null,
        title:           b.title ?? null,
        data:            b.data ?? {},
        files:           b.files ?? [],
        has_discrepancy: b.has_discrepancy ?? false,
      };

      // Check uniqueness for z_report (one card per cash_shift)
      if (proc === 'z_report' && insert.cash_shift_id) {
        const { data: existing } = await supabase.from('bp_cards')
          .select('id,no').eq('process', 'z_report').eq('cash_shift_id', insert.cash_shift_id as string).eq('is_deleted', false).maybeSingle();
        if (existing) {
          res.status(409).json({ error: `Карточка Z-отчёта для этой смены уже есть (№${(existing as Row).no})`, existing_id: (existing as Row).id });
          return;
        }
      }

      const { data: card, error } = await supabase.from('bp_cards').insert(insert).select().single();
      if (error) {
        if (tableCheck(error)) { res.status(503).json({ error: 'Не выполнен SQL-131' }); return; }
        res.status(500).json({ error: error.message }); return;
      }

      await supabase.from('bp_card_events').insert({
        card_id: (card as Row).id, kind: 'created',
        user_id: session.id, user_name: session.display_name,
      });

      supabase.from('crm_audit_log').insert({
        entity_type: 'bp_card', entity_id: String((card as Row).id),
        action: 'create', actor: session.display_name, details: insert,
      });

      // Notify approvers
      try {
        const approvers = await usersWithPerm(cfg.approvePerm);
        if (approvers.length) {
          await notify(approvers, {
            kind: 'bp_new',
            title: `Новая карточка: ${cfg.label}`,
            body: String(insert.title ?? insert.subject_name ?? ''),
            link: `/kviz/crm/bp/${proc}?card=${(card as Row).id}`,
            entity_type: 'bp_card', entity_id: String((card as Row).id),
          });
        }
      } catch { /* non-fatal */ }

      emitLive({ topic: 'bp.changed', id: String((card as Row).id) });
      if (proc === 'checkin') {
        emitLive({ topic: 'sound', sound: 'shift_start', users: [session.id] });
      }
      res.json(card);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Update card fields ───────────────────────────────────────────────────────

  r.patch('/kviz/api/bp/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: card, error: ce } = await supabase.from('bp_cards').select('*').eq('id', req.params.id).single();
      if (ce || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }

      const rights = bpCardRights(session, card as Row);
      if (!rights.can_edit_fields) {
        const stage = String((card as Row).stage);
        const hint = ['review', 'considering', 'approved'].includes(stage)
          ? 'На проверке суммы не меняются. Попросите вернуть на доработку.'
          : 'Редактирование недоступно на этой стадии';
        res.status(403).json({ error: hint }); return;
      }

      const b = req.body as Row;

      // Optimistic concurrency
      const expectedUA = String(b.expected_updated_at ?? '').trim();
      if (expectedUA && expectedUA !== String((card as Row).updated_at ?? '')) {
        res.status(409).json({ error: 'Карточку изменил другой сотрудник, обновите' }); return;
      }

      // Reject forbidden fields
      const FORBIDDEN = new Set(['has_discrepancy', 'result', 'applied_at', 'last_fix', 'author_user_id', 'author_name', 'branch_id', 'cash_shift_id', 'process', 'stage']);
      for (const f of Object.keys(b)) {
        if (FORBIDDEN.has(f) && b[f] !== undefined) {
          res.status(400).json({ error: `Поле ${f} нельзя изменить через это действие` }); return;
        }
      }
      // Z-report cash fields go through /z-fix only
      const ZFX = new Set(['cash_count', 'counted_cash', 'difference', 'cashless_terminal', 'cash_in_kassa', 'cash_terminal']);
      for (const f of Object.keys(b)) {
        if (ZFX.has(f)) { res.status(400).json({ error: 'Суммы Z-отчёта меняются только через «Исправить суммы»' }); return; }
      }

      const allowed: Row = {};
      const diff: Row = {};
      const editFields = rights.editable_fields;

      for (const f of editFields) {
        if (f.startsWith('data.')) {
          // handled below as merged data
          continue;
        }
        if (b[f] !== undefined && JSON.stringify(b[f]) !== JSON.stringify((card as Row)[f])) {
          diff[f] = { from: (card as Row)[f], to: b[f] };
          allowed[f] = b[f];
        }
      }

      // Merge data fields
      const dataFields = editFields.filter(f => f.startsWith('data.'));
      if (dataFields.length && b.data !== undefined) {
        const curData = ((card as Row).data as Row) ?? {};
        const incoming = (b.data as Row) ?? {};
        const mergedData: Row = { ...curData };
        for (const f of dataFields) {
          const key = f.slice(5); // strip 'data.'
          if (incoming[key] !== undefined && JSON.stringify(incoming[key]) !== JSON.stringify(curData[key])) {
            diff[f] = { from: curData[key], to: incoming[key] };
            mergedData[key] = incoming[key];
          }
        }
        if (JSON.stringify(mergedData) !== JSON.stringify(curData)) {
          allowed.data = mergedData;
        }
      }

      // shift_accept: recalculate server-side
      if ((card as Row).process === 'shift_accept' && (allowed.data as Row | undefined)?.denominations !== undefined) {
        const denoms = ((allowed.data as Row).denominations as Record<string,number>) ?? {};
        const counted = DENOMINATIONS.reduce((s, d) => s + d * (Number(denoms[d]) || 0), 0);
        const cashReport = Number(((card as Row).data as Row)?.cash_report ?? 0);
        const cashDiff = counted - cashReport;
        if (cashDiff !== 0 && !((allowed.data as Row)?.comment as string)?.trim() && !((card as Row).data as Row)?.comment) {
          res.status(400).json({ error: 'При расхождении укажите комментарий' }); return;
        }
        (allowed.data as Row) = { ...((allowed.data as Row) ?? {}), counted, diff: cashDiff };
        allowed.amount = counted;
        allowed.has_discrepancy = cashDiff !== 0;
      }

      if (!Object.keys(allowed).length) { res.json({ ok: true }); return; }

      allowed.updated_at = new Date().toISOString();
      const { error: ue } = await supabase.from('bp_cards').update(allowed).eq('id', req.params.id);
      if (ue) { res.status(500).json({ error: ue.message }); return; }

      await supabase.from('bp_card_events').insert({
        card_id: req.params.id, kind: 'edited',
        user_id: session.id, user_name: session.display_name,
        text: Object.keys(diff).map(k => `${k}: ${JSON.stringify((diff[k] as Row).from)} → ${JSON.stringify((diff[k] as Row).to)}`).join('; '),
      });

      emitLive({ topic: 'bp.changed', id: req.params.id });
      res.json({ ok: true, updated_at: allowed.updated_at });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Move stage ───────────────────────────────────────────────────────────────

  r.post('/kviz/api/bp/cards/:id/move', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: card, error: ce } = await supabase.from('bp_cards').select('*').eq('id', req.params.id).single();
      if (ce || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      const cfg = BP_PROCESS_MAP.get((card as Row).process as BpProcess)!;

      const b = req.body as { to_stage: BpStage; comment?: string; result?: string };
      const toStage = b.to_stage;
      const fromStage = String((card as Row).stage) as BpStage;
      const transitions = cfg.transitions[fromStage] ?? [];
      const tx = transitions.find(t => t.to === toStage);
      if (!tx) {
        res.status(400).json({ error: `Переход ${fromStage}→${toStage} недопустим` }); return;
      }

      const proc = String((card as Row).process);
      const moveBranchId = String((card as Row).branch_id ?? '');
      const moveAuthorId = (card as Row).author_user_id ? String((card as Row).author_user_id) : null;
      const moveSubjectId = (card as Row).subject_user_id ? String((card as Row).subject_user_id) : null;
      const isApprover = canDo(session, `bp.${proc}.${toStage}`, 'status') || can(session, cfg.approvePerm, 'edit') || session.role === 'admin';
      const isWorker = bpIsWorkerOnStage(session, proc, fromStage, moveBranchId, moveAuthorId, moveSubjectId);
      const isAuthorSubject = session.id === moveAuthorId || session.id === moveSubjectId;

      if (tx.who === 'approver' && !isApprover) {
        res.status(403).json({ error: 'Только проверяющий' }); return;
      }
      if (tx.who === 'author' && !isWorker) {
        res.status(403).json({ error: 'Только автор или исполнитель' }); return;
      }
      // Cannot approve own card (unless admin or developer)
      if (tx.who === 'approver' && isAuthorSubject && session.role !== 'admin' && session.role !== 'developer') {
        res.status(403).json({ error: 'Нельзя проверять свою заявку' }); return;
      }
      // Cannot approve if you last fixed the sums (z_report/shift_accept)
      const moveCardData = (card as Row).data as Row ?? {};
      if (tx.who === 'approver' && toStage === 'success'
          && moveCardData.last_fix && (moveCardData.last_fix as Row).by === session.id
          && session.role !== 'admin' && session.role !== 'developer') {
        res.status(403).json({ error: 'Нельзя утверждать: вы последний раз изменяли суммы' }); return;
      }
      if (tx.requireComment && !b.comment?.trim()) {
        res.status(400).json({ error: 'Необходим комментарий' }); return;
      }
      if (tx.requireResult) {
        if (b.result !== 'even' && b.result !== 'uneven') {
          res.status(400).json({ error: 'Выберите итог: ровно или не ровно' }); return;
        }
        if (b.result === 'uneven' && !b.comment?.trim()) {
          res.status(400).json({ error: 'Опишите, что не сошлось' }); return;
        }
      }
      if (tx.requireFile) {
        const files = (card as Row).files as Row[] ?? [];
        // Must have files uploaded after last approval
        const { data: evts } = await supabase.from('bp_card_events')
          .select('kind,created_at').eq('card_id', req.params.id)
          .in('kind', ['moved']).order('created_at', { ascending: false }).limit(10);
        const lastApprovedAt = (evts as Row[] ?? []).find(e => {
          const toS = (e as Row).to_stage as string;
          return toS === 'approved' || toS === 'clarify';
        })?.created_at as string | undefined;
        const hasNewFile = lastApprovedAt
          ? files.some(f => new Date(String(f.uploaded_at)).getTime() > new Date(lastApprovedAt).getTime())
          : files.length > 0;
        if (!hasNewFile) { res.status(400).json({ error: 'Необходим хотя бы один прикреплённый документ' }); return; }
      }

      // z_report: require z + terminal files when moving to review/success
      if ((card as Row).process === 'z_report' && (toStage === 'review' || toStage === 'success')) {
        const files = (card as Row).files as Row[] ?? [];
        const hasZ = files.some(f => !f.kind || f.kind === 'z'); // old files without kind count as z
        const hasTerminal = files.some(f => f.kind === 'terminal');
        if (!hasZ) { res.status(400).json({ error: 'Прикрепите Z-отчёт' }); return; }
        if (!hasTerminal) {
          // Check if shift had cashless ops
          const cashShiftId = (card as Row).cash_shift_id as string | null;
          let hasCashless = false;
          if (cashShiftId) {
            const cardData = (card as Row).data as Row ?? {};
            const cashlessReport = Number(cardData.cashless_report ?? -1);
            if (cashlessReport > 0) {
              hasCashless = true;
            } else if (cashlessReport < 0) {
              // No cashless_report in data — query sales
              const { data: salesInShift } = await supabase.from('crm_sales').select('id').eq('shift_id', cashShiftId);
              const saleIds = (salesInShift ?? []).map((s: Row) => s.id as string);
              if (saleIds.length) {
                const { data: payments } = await supabase.from('crm_sale_payments')
                  .select('crm_payment_methods(kind)').in('sale_id', saleIds);
                hasCashless = (payments ?? []).some((p: Row) => ((p.crm_payment_methods as Row | null)?.kind) === 'cashless');
              }
            }
          }
          if (hasCashless) {
            res.status(400).json({ error: 'Прикрепите отчёт терминала: в смене были безналичные операции' }); return;
          }
        }
      }

      const now = new Date().toISOString();
      const updateFields: Row = {
        stage: toStage, stage_changed_at: now, updated_at: now,
      };
      if (toStage === 'success' || toStage === 'rejected' || toStage === 'approved') {
        updateFields.decided_by = session.id;
        updateFields.decided_name = session.display_name;
        updateFields.decided_at = now;
        if (b.comment) updateFields.decision_comment = b.comment;
      }
      if (tx.requireResult && b.result) {
        const existingData = (card as Row).data as Row ?? {};
        updateFields.data = { ...existingData, result: b.result, result_by: session.id, result_by_name: session.display_name, result_at: now };
      }

      // ── client_statement → success: execute action once (guard applied_at) ────
      if ((card as Row).process === 'client_statement' && toStage === 'success') {
        const cardData = ((card as Row).data ?? {}) as Row;
        if (!cardData.applied_at) {
          if (!canDo(session, 'bp.client_statement.in_work', 'status') && !can(session, 'bp.client_statement_approve', 'edit') && session.role !== 'admin') {
            res.status(403).json({ error: 'Нет права bp.client_statement_approve' }); return;
          }
          const stType = String(cardData.statement_type ?? '');
          const clientId = String(cardData.client_id ?? '');
          let applyResult = 'ok';
          try {
            if (stType === 'Заморозка') {
              const days = Number(cardData.freeze_days ?? 0);
              const freezeFrom = typeof cardData.freeze_from === 'string' ? cardData.freeze_from : undefined;
              if (!days || days < 1) throw new Error('Укажите количество дней заморозки');
              if (!clientId) throw new Error('Не указан клиент');
              await freezeClient(clientId, branchId, { days, from: freezeFrom, reason: String(cardData.note ?? 'Заявление клиента'), by: session.display_name, bpCardId: req.params.id });

            } else if (stType === 'Передача абонемента') {
              const planId = String(cardData.client_plan_id ?? '');
              const recipientId = String(cardData.recipient_client_id ?? '');
              if (!planId) throw new Error('Не указан абонемент для передачи');
              if (!recipientId) throw new Error('Не указан получатель');

              let transferItems = cardData.transfer_items as { item_id: string; sessions: number }[] | undefined;
              if (!transferItems || !transferItems.length) {
                // Backward compat: old format with transfer_sessions
                const { data: items } = await supabase.from('crm_client_plan_items').select('id').eq('client_plan_id', planId);
                if (!items?.length) throw new Error('Нет состава абонемента');
                if (items.length > 1) throw new Error('У абонемента несколько видов занятий — выберите состав в форме заявления');
                const sessions = Number(cardData.transfer_sessions ?? 0);
                if (!sessions) throw new Error('Укажите количество сеансов для передачи');
                transferItems = [{ item_id: String((items[0] as Row).id), sessions }];
              }

              const { error: trErr } = await supabase.rpc('crm_plan_transfer', {
                p_plan_id: planId, p_to_client: recipientId,
                p_items: transferItems, p_by: session.display_name,
              });
              if (trErr) {
                const msg = trErr.message;
                if (msg.includes('PLAN_FROZEN')) throw new Error('Сначала разморозьте абонемент');
                if (msg.includes('NOT_ENOUGH_SESSIONS')) throw new Error('Недостаточно сеансов');
                if (msg.includes('NO_SESSIONS')) throw new Error('Нет сеансов для передачи');
                if (msg.includes('UNLIMITED_ONLY_WHOLE')) throw new Error('Безлимит передаётся только целиком');
                if (msg.includes('SAME_CLIENT')) throw new Error('Нельзя передать самому себе');
                if (msg.includes('RECIPIENT_NOT_FOUND')) throw new Error('Получатель не найден');
                if (msg.includes('PLAN_INACTIVE')) throw new Error('Абонемент не активен');
                throw new Error(msg);
              }

            } else if (stType === 'Возврат средств') {
              if (!clientId) throw new Error('Не указан клиент');
              const reqAmount = Number(cardData.refund_amount ?? 0);
              const clientPlanId = cardData.client_plan_id
                ? String(cardData.client_plan_id)
                : (cardData.plan_id ? String(cardData.plan_id) : null);
              if (!clientPlanId && !reqAmount) {
                throw new Error('Укажите абонемент или сумму возврата');
              }
              let saleId: string | null = null;
              let saleItemId: string | null = null;
              let paidAmount = 0;
              let visitsUsed = 0;
              let sessionsTotal = 0;
              if (clientPlanId) {
                const { data: cp } = await supabase.from('crm_client_plans')
                  .select('sale_id,sale_item_id,sessions_total').eq('id', clientPlanId).maybeSingle();
                if (cp) {
                  saleId = (cp as Row).sale_id as string | null ?? null;
                  saleItemId = (cp as Row).sale_item_id as string | null ?? null;
                  sessionsTotal = Number((cp as Row).sessions_total ?? 0);
                  const bal = (await getPlanBalances([clientPlanId])).get(clientPlanId);
                  visitsUsed = bal ? bal.sessions_used : 0;
                  if (bal) sessionsTotal = bal.sessions_total;
                }
                if (saleItemId) {
                  const { data: si } = await supabase.from('crm_sale_items')
                    .select('total').eq('id', saleItemId).maybeSingle();
                  if (si) paidAmount = Number((si as Row).total ?? 0);
                }
              }
              // Read fee settings from card data; fall back to defaults for old cards
              const feeOn = cardData.fee_on !== undefined ? Boolean(cardData.fee_on) : true;
              const feePercent = cardData.fee_percent !== undefined ? Number(cardData.fee_percent) : 30;
              const recountVisits = cardData.recount_visits !== undefined ? Boolean(cardData.recount_visits) : true;
              const fullRefund = Boolean(cardData.full_refund);
              const extraAmount = Number(cardData.extra_amount ?? 0);
              const extraComment = cardData.extra_comment ? String(cardData.extra_comment) : null;
              const feeAmount = (!fullRefund && feeOn) ? Math.round(paidAmount * feePercent / 100) : 0;
              const visitsAmount = (!fullRefund && recountVisits && sessionsTotal > 0)
                ? Math.round(paidAmount * visitsUsed / sessionsTotal) : 0;
              const calcAmount = Math.max(0, paidAmount - feeAmount - visitsAmount - extraAmount);
              const approvedAmount = reqAmount > 0 ? reqAmount : calcAmount;
              const reason = String(cardData.note ?? '').trim() || `Заявление клиента №${req.params.id}`;
              const { data: refReq, error: refErr } = await supabase.from('crm_refund_requests').insert({
                branch_id: branchId, client_id: clientId,
                client_plan_id: clientPlanId,
                sale_id: saleId,
                sale_item_id: saleItemId,
                status: 'new',
                fee_on: feeOn, fee_percent: feePercent, recount_visits: recountVisits, full_refund: fullRefund,
                extra_amount: extraAmount || null, extra_comment: extraComment,
                paid_amount: paidAmount,
                fee_amount: feeAmount,
                visits_used: visitsUsed,
                visits_amount: visitsAmount,
                calc_amount: calcAmount,
                approved_amount: approvedAmount,
                reason,
                created_by: session.id,
                created_by_name: session.display_name,
                bp_card_id: req.params.id,
              }).select('id').single();
              if (refErr) {
                const userMsg = refErr.message.includes('violates') ? 'Ошибка создания заявки на возврат' : refErr.message;
                throw new Error(userMsg);
              }
              const updatedData: Row = { ...cardData, refund_request_id: (refReq as Row).id };
              updateFields.data = updatedData;
            }
            // Жалоба / Другое — no action needed
          } catch (actionErr) {
            res.status(400).json({ error: String(actionErr) }); return;
          }

          // Mark applied
          const existingData = (updateFields.data ?? cardData) as Row;
          updateFields.data = { ...existingData, applied_at: now, applied_by: session.display_name, apply_result: applyResult };
        }
      }

      const { data: moveData, error: moveErr } = await supabase.from('bp_cards')
        .update(updateFields).eq('id', req.params.id).eq('stage', fromStage)
        .select('id');
      if (moveErr) { res.status(500).json({ error: moveErr.message }); return; }
      if (!moveData?.length) { res.status(409).json({ error: 'Карточку уже перевели' }); return; }

      const eventText: string | null = tx.requireResult && b.result
        ? (b.result === 'even' ? 'Итог: ровно' : `Итог: не ровно — ${b.comment ?? ''}`)
        : (b.comment ?? null);
      await supabase.from('bp_card_events').insert({
        card_id: req.params.id, kind: 'moved',
        from_stage: fromStage, to_stage: toStage,
        text: eventText,
        user_id: session.id, user_name: session.display_name,
      });

      supabase.from('crm_audit_log').insert({
        entity_type: 'bp_card', entity_id: req.params.id,
        action: `move_${fromStage}_${toStage}`, actor: session.display_name,
      });

      // Notify author/subject of stage change
      try {
        const notifyIds: string[] = [];
        if ((card as Row).author_user_id && (card as Row).author_user_id !== session.id)
          notifyIds.push(String((card as Row).author_user_id));
        if ((card as Row).subject_user_id && (card as Row).subject_user_id !== session.id
          && (card as Row).subject_user_id !== (card as Row).author_user_id)
          notifyIds.push(String((card as Row).subject_user_id));
        if (notifyIds.length) {
          await notify(notifyIds, {
            kind: 'bp_stage',
            title: `${cfg.label}: стадия изменена`,
            body: `${BP_STAGE_LABELS_MAP[fromStage]} → ${BP_STAGE_LABELS_MAP[toStage]}${b.comment ? ': ' + b.comment : ''}`,
            link: `/kviz/crm/bp/${(card as Row).process}?card=${req.params.id}`,
            entity_type: 'bp_card', entity_id: req.params.id,
          });
        }
      } catch { /* non-fatal */ }

      emitLive({ topic: 'bp.changed', id: req.params.id });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Z-fix (correct cash amounts, writes to card + cash shift) ───────────────

  r.post('/kviz/api/bp/cards/:id/z-fix', idempotent('bp.z_fix'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: card, error: ce } = await supabase.from('bp_cards').select('process,stage,branch_id').eq('id', req.params.id).single();
      if (ce || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      const cfg = BP_PROCESS_MAP.get((card as Row).process as BpProcess);
      if (!cfg || !bpIsAnyStageApprover(session, cfg)) {
        res.status(403).json({ error: 'Только проверяющий' }); return;
      }
      const b = req.body as { cash_count?: Record<string, number>; counted_cash?: number; difference?: number; cashless_terminal?: number; comment?: string };
      const { error: rpcErr } = await supabase.rpc('bp_z_fix', {
        p_card_id: req.params.id,
        p_cash_count: b.cash_count ?? {},
        p_counted_cash: Number(b.counted_cash ?? 0),
        p_difference: Number(b.difference ?? 0),
        p_cashless_terminal: b.cashless_terminal ?? null,
        p_comment: b.comment ?? null,
        p_fixed_by: session.id,
        p_fixed_by_name: session.display_name,
      });
      if (rpcErr) {
        const CODE_MSG: Record<string, string> = {
          BP_NOT_FOUND: 'Карточка не найдена',
          BP_NOT_Z: 'Это не Z-отчёт',
          BP_STAGE_LOCKED: 'Правка недоступна на этой стадии',
          BP_NEED_COMMENT: 'При расхождении укажите комментарий',
          BP_CONFLICT: 'Данные изменились, обновите страницу',
          BP_SHIFT_OPEN: 'Смена ещё открыта',
          BP_NEED_CASH_COUNT: 'Укажите купюры',
          BP_BAD_CASH_COUNT: 'Неверный формат купюр',
          BP_BAD_AMOUNT: 'Неверная сумма',
          PGRST202: 'Не выполнен SQL-184 (функция bp_z_fix)',
        };
        const msg = CODE_MSG[rpcErr.message] ?? CODE_MSG[rpcErr.code ?? ''] ?? rpcErr.message;
        res.status(400).json({ error: msg }); return;
      }
      emitLive({ topic: 'bp.changed', id: req.params.id });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Add comment ──────────────────────────────────────────────────────────────

  r.post('/kviz/api/bp/cards/:id/comment', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: card, error: ce } = await supabase.from('bp_cards').select('process,author_user_id,subject_user_id').eq('id', req.params.id).single();
      if (ce || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      const cfg = BP_PROCESS_MAP.get((card as Row).process as BpProcess)!;
      const hasAccess = can(session, cfg.basePerm, 'view') || can(session, cfg.approvePerm, 'view') || session.role === 'admin';
      if (!hasAccess) { res.status(403).json({ error: 'Нет прав' }); return; }

      const text = String((req.body as Row).text ?? '').trim();
      if (!text) { res.status(400).json({ error: 'Комментарий не может быть пустым' }); return; }

      await supabase.from('bp_card_events').insert({
        card_id: req.params.id, kind: 'comment',
        text, user_id: session.id, user_name: session.display_name,
      });
      await supabase.from('bp_cards').update({ updated_at: new Date().toISOString() }).eq('id', req.params.id);

      // Notify other side
      try {
        const isApprover = can(session, cfg.approvePerm, 'edit') || session.role === 'admin';
        const otherIds: string[] = [];
        if (isApprover) {
          if ((card as Row).author_user_id) otherIds.push(String((card as Row).author_user_id));
          if ((card as Row).subject_user_id && (card as Row).subject_user_id !== (card as Row).author_user_id)
            otherIds.push(String((card as Row).subject_user_id));
        } else {
          const approvers = await usersWithPerm(cfg.approvePerm);
          otherIds.push(...approvers);
        }
        const toNotify = otherIds.filter(id => id !== session.id);
        if (toNotify.length) {
          await notify(toNotify, {
            kind: 'bp_comment',
            title: `${cfg.label}: новый комментарий`,
            body: text.slice(0, 100),
            link: `/kviz/crm/bp/${(card as Row).process}?card=${req.params.id}`,
            entity_type: 'bp_card', entity_id: req.params.id,
          });
        }
      } catch { /* non-fatal */ }

      emitLive({ topic: 'bp.changed', id: req.params.id });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── File upload ──────────────────────────────────────────────────────────────

  r.post('/kviz/api/bp/cards/:id/files', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не прикреплён' }); return; }
    try {
      const { data: card, error: ce } = await supabase.from('bp_cards').select('*').eq('id', req.params.id).single();
      if (ce || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      const rights = bpCardRights(session, card as Row);
      if (!rights.can_files_add) { res.status(403).json({ error: 'Нет прав добавлять файлы' }); return; }

      const { originalname, mimetype, buffer } = req.file;
      const ext = originalname.split('.').pop()?.toLowerCase() || 'bin';
      const allowed = ['jpg','jpeg','png','webp','heic','pdf'];
      if (!allowed.includes(ext)) { res.status(400).json({ error: 'Поддерживаются jpg/png/webp/heic/pdf' }); return; }
      const path = `${(card as Row).process}/${req.params.id}/${randomUUID()}.${ext}`;

      const { error: uploadErr } = await supabase.storage.from('bp-files').upload(path, buffer, { contentType: mimetype });
      if (uploadErr) {
        const msg = uploadErr.message.includes('bucket') || uploadErr.message.includes('not found')
          ? 'Создайте bucket bp-files в Supabase Storage (private)'
          : uploadErr.message;
        res.status(500).json({ error: msg }); return;
      }

      // Auto-name the file
      const kind = String(req.query.kind ?? '').trim() || undefined;
      // z_report requires kind=z or kind=terminal
      if ((card as Row).process === 'z_report') {
        if (kind !== 'z' && kind !== 'terminal') {
          res.status(400).json({ error: 'Выберите тип вложения: Z-отчёт или Терминал' }); return;
        }
      }
      const existingNames = ((card as Row).files as Row[] ?? []).map(f => String(f.name ?? ''));
      const cardBranchId = String((card as Row).branch_id ?? getActiveBranchId(session));
      const { data: branchRow } = await supabase.from('crm_branches').select('short_code').eq('id', cardBranchId).maybeSingle();
      const branchCode = String((branchRow as Row | null)?.short_code ?? 'Б');
      const cardData = (card as Row).data as Row ?? {};
      const autoName = bpFileName({
        process: String((card as Row).process ?? ''),
        cardDate: String((card as Row).card_date ?? yekToday()),
        subjectName: String((card as Row).subject_name ?? ''),
        statementType: String(cardData.statement_type ?? ''),
        clientName: String(cardData.client_name ?? (card as Row).title ?? ''),
        branchCode,
        ext,
        existingNames,
        kind,
      });
      const finalName = autoName || originalname;

      const fileEntry: Row = {
        path, name: finalName, orig_name: originalname, type: mimetype, size: buffer.length,
        uploaded_by: session.display_name, uploaded_at: new Date().toISOString(),
        ...(kind ? { kind } : {}),
      };
      const files = [...((card as Row).files as Row[] ?? []), fileEntry];
      await supabase.from('bp_cards').update({ files, updated_at: new Date().toISOString() }).eq('id', req.params.id);

      await supabase.from('bp_card_events').insert({
        card_id: req.params.id, kind: 'file_added',
        text: finalName, user_id: session.id, user_name: session.display_name,
      });

      const { data: su } = await supabase.storage.from('bp-files').createSignedUrl(path, 600);
      emitLive({ topic: 'bp.changed', id: req.params.id });
      res.json({ ...fileEntry, url: su?.signedUrl ?? '' });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── File delete ──────────────────────────────────────────────────────────────

  r.delete('/kviz/api/bp/cards/:id/files/:idx', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: card, error: ce } = await supabase.from('bp_cards').select('*').eq('id', req.params.id).single();
      if (ce || !card) { res.status(404).json({ error: 'Карточка не найдена' }); return; }
      const rights = bpCardRights(session, card as Row);
      if (!rights.can_files_delete) { res.status(403).json({ error: 'Нельзя удалять файлы на этой стадии' }); return; }

      const idx = Number(req.params.idx);
      const files = [...((card as Row).files as Row[] ?? [])];
      if (idx < 0 || idx >= files.length) { res.status(404).json({ error: 'Файл не найден' }); return; }
      const removed = files.splice(idx, 1)[0];

      await supabase.storage.from('bp-files').remove([String(removed.path)]).catch(() => {});
      await supabase.from('bp_cards').update({ files, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      await supabase.from('bp_card_events').insert({
        card_id: req.params.id, kind: 'file_removed',
        text: String(removed.name), user_id: session.id, user_name: session.display_name,
      });

      emitLive({ topic: 'bp.changed', id: req.params.id });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Expense items catalog ───────────────────────────────────────────────────

  r.get('/kviz/api/bp/expense-items', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const hasAccess = can(session, 'bp.expense', 'view') || can(session, 'bp.expense_approve', 'view') || can(session, 'settings.expense_items', 'view') || canDo(session, 'bp.expense', 'create') || canDo(session, 'finance.rko', 'view') || canDo(session, 'finance.rko', 'create') || canDo(session, 'finance.pko', 'view') || canDo(session, 'finance.pko', 'create') || session.role === 'admin';
    if (!hasAccess) { res.status(403).json({ error: 'Нет прав' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q: any = supabase.from('bp_expense_items').select('id,name,is_active,sort,kind,code,is_system').eq('branch_id', branchId).order('sort').order('name');
      if (!req.query.all) q = q.eq('is_active', true);
      if (req.query.kind) q = q.eq('kind', String(req.query.kind));
      let { data, error } = await q;
      if (error) {
        if (String(error.code) === '42P01') { res.status(503).json({ error: 'Не выполнен SQL-134' }); return; }
        // SQL-175 columns not yet added — fall back to base columns
        if (String((error as Row).code ?? '') === 'PGRST204' || String((error as Row).message ?? '').includes('42703') || String((error as Row).message ?? '').includes('Could not find')) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          let qFallback: any = supabase.from('bp_expense_items').select('id,name,is_active,sort').eq('branch_id', branchId).order('sort').order('name');
          if (!req.query.all) qFallback = qFallback.eq('is_active', true);
          const fb = await qFallback;
          if (fb.error) { res.status(500).json({ error: fb.error.message }); return; }
          res.json(fb.data ?? []); return;
        }
        res.status(500).json({ error: error.message }); return;
      }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/bp/expense-items', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'settings.expense_items', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    const name = String(req.body.name ?? '').trim();
    if (!name) { res.status(400).json({ error: 'Название обязательно' }); return; }
    const kind = ['income', 'expense'].includes(String(req.body.kind ?? '')) ? String(req.body.kind) : 'expense';
    try {
      const { data: last } = await supabase.from('bp_expense_items').select('sort').eq('branch_id', branchId).order('sort', { ascending: false }).limit(1).maybeSingle();
      const sort = Number((last as Row | null)?.sort ?? 0) + 10;
      const { data, error } = await supabase.from('bp_expense_items').insert({ branch_id: branchId, name, sort, is_active: true, kind }).select().single();
      if (error) {
        if (String(error.code) === '42P01') { res.status(503).json({ error: 'Не выполнен SQL-134' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/bp/expense-items/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'settings.expense_items', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    const b = req.body as Row;
    // Block system items from name edits
    const { data: existing } = await supabase.from('bp_expense_items').select('is_system').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if ((existing as Row | null)?.is_system && b.name !== undefined) {
      res.status(409).json({ error: 'Системную статью нельзя переименовать' }); return;
    }
    const allowed: Row = {};
    if (b.name !== undefined) {
      const n = String(b.name).trim();
      if (!n) { res.status(400).json({ error: 'Название обязательно' }); return; }
      allowed.name = n;
    }
    if (b.is_active !== undefined) allowed.is_active = Boolean(b.is_active);
    if (b.sort !== undefined) allowed.sort = Number(b.sort);
    if (!Object.keys(allowed).length) { res.status(400).json({ error: 'Нечего обновить' }); return; }
    try {
      const { data, error } = await supabase.from('bp_expense_items').update(allowed).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (!data) { res.status(404).json({ error: 'Статья не найдена' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Reports ──────────────────────────────────────────────────────────────────

  r.get('/kviz/api/bp/reports/:process', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const proc = req.params.process as BpProcess;
    const reportKey = `bp_${proc}`;
    const reportPerm = `reports.${reportKey}`;
    if (!can(session, reportPerm, 'view') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const settings = parseReportSettings(req.query.s as string | undefined, reportKey);
      if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
      const resolved = await resolveBranches(session, reportKey, settings);
      if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
      if (Array.isArray(resolved.branches) && resolved.branches.length === 0) { res.json({ rows: [], truncated: false }); return; }

      const selectFields = proc === 'checkin'
        ? '*,bp_card_events(kind,from_stage,to_stage,text,user_name,created_at),staff_shifts(started_at,ended_at,status,sheet_synced_end,replacing,comment,role,position_id,late_minutes,left_early_minutes)'
        : '*,bp_card_events(kind,from_stage,to_stage,text,user_name,created_at)';
      const p = settings.period ?? {};
      let q = supabase.from('bp_cards').select(selectFields)
        .eq('process', proc)
        .order('card_date', { ascending: false }).order('created_at', { ascending: false });
      if (resolved.branches !== 'all') q = q.in('branch_id', resolved.branches as string[]) as typeof q;
      else { const branchId = getActiveBranchId(session); q = q.eq('branch_id', branchId); }
      const dateFrom = String(req.query.from || p.from || '');
      const dateTo   = String(req.query.to   || p.to   || '');
      if (dateFrom) q = q.gte('card_date', dateFrom);
      if (dateTo)   q = q.lte('card_date', dateTo);
      if (req.query.subject)      q = q.ilike('subject_name', `%${req.query.subject}%`);
      if (req.query.stage)        q = q.eq('stage', String(req.query.stage));
      if (req.query.discrepancy === 'true') q = q.eq('has_discrepancy', true);
      if (req.query.subject_id)   q = q.eq('subject_user_id', String(req.query.subject_id));
      if (req.query.author_id)    q = q.eq('author_user_id', String(req.query.author_id));
      if (req.query.decided_by)   q = q.eq('decided_by', String(req.query.decided_by));
      if (req.query.amount_min)   q = q.gte('amount', Number(req.query.amount_min));
      if (req.query.amount_max)   q = q.lte('amount', Number(req.query.amount_max));
      if (req.query.result)       q = q.filter('data->>result', 'eq', String(req.query.result));
      if (req.query.pay_kind)     q = q.filter('data->>pay_kind', 'eq', String(req.query.pay_kind));
      if (req.query.expense_item_id) q = q.filter('data->>expense_item_id', 'eq', String(req.query.expense_item_id));
      if (req.query.stmt_type)    q = q.filter('data->>statement_type', 'eq', String(req.query.stmt_type));
      // see_all: for checkin, non-admin/non-see_all users see only own cards
      if (proc === 'checkin' && session.role !== 'admin' && !seeAll(session, reportPerm)) {
        q = q.eq('subject_user_id', session.id);
      }
      const allRows: Row[] = [];
      let truncated = false;
      const PG = 500;
      for (let pg = 0; ; pg++) {
        const { data, error } = await q.range(pg * PG, (pg + 1) * PG - 1);
        if (error) { res.status(500).json({ error: error.message }); return; }
        allRows.push(...((data ?? []) as unknown as Row[]));
        if (!data || data.length < PG) break;
        if (allRows.length >= 5000) { truncated = true; break; }
      }
      res.json({ rows: allRows, truncated });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/bp/z-report/backfill — create Z-cards for old closings (admin only)
  r.post('/kviz/api/bp/z-report/backfill', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: shifts } = await supabase.from('crm_cash_shifts')
        .select('id,shift_date,opened_by,closed_by,closing_doc')
        .eq('status', 'closed').eq('branch_id', branchId)
        .not('closing_no', 'is', null);
      const toProcess = (shifts ?? []) as Row[];
      let created = 0;
      for (const sh of toProcess) {
        const { data: existing } = await supabase.from('bp_cards')
          .select('id').eq('process', 'z_report').eq('cash_shift_id', sh.id as string).eq('is_deleted', false).maybeSingle();
        if (existing) continue;
        const doc = sh.closing_doc as Row | null;
        await supabase.from('bp_cards').insert({
          process: 'z_report', stage: 'success', branch_id: branchId,
          author_name: String(sh.closed_by ?? sh.opened_by ?? 'Система'),
          subject_name: String(sh.closed_by ?? sh.opened_by ?? 'Система'),
          cash_shift_id: sh.id, card_date: String(sh.shift_date ?? ''),
          has_discrepancy: doc ? Number(doc.difference ?? 0) !== 0 : false,
          data: doc ? { ...doc, is_backfill: true } : { is_backfill: true },
          files: [],
        });
        created++;
      }
      res.json({ ok: true, created });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Z-report print ───────────────────────────────────────────────────────────

  r.get('/kviz/api/bp/cards/:id/print/z_report', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: card, error } = await supabase.from('bp_cards')
        .select('id,process,data').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (error) { res.status(error.code === 'PGRST116' ? 404 : 500).json({ error: error.message }); return; }
      const d = (card as Row).data as Row ?? {};
      if ((card as Row).process !== 'z_report' || d.closing_no === undefined) {
        res.status(400).json({ error: 'Это не карточка Z-отчёта' }); return;
      }

      function fmtMoney(n: unknown): string {
        const v = Math.round(Number(n ?? 0));
        return isNaN(v) ? '0' : v.toLocaleString('ru-RU');
      }
      function fmtDT(iso: unknown): string {
        if (!iso) return '';
        try {
          const parts = new Intl.DateTimeFormat('ru-RU', {
            timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit',
          }).formatToParts(new Date(String(iso)));
          const get = (t: string) => parts.find(x => x.type === t)?.value ?? '';
          return `${get('day')}.${get('month')}.${get('year')} ${get('hour')}:${get('minute')}`;
        } catch { return String(iso); }
      }

      const cashIn  = Number(d.cash_sales ?? 0) + Number(d.mov_in ?? 0);
      const cashOut = Number(d.cash_refunds ?? 0) + Number(d.mov_out ?? 0);
      const cashLeft = Number(d.opening_cash ?? 0) + cashIn - cashOut;
      const addressParts = [d.city, d.address].filter(Boolean).join(', ');
      const org = (d.legal_name && d.bin) ? `ТОО "${d.legal_name}" БИН:${d.bin}` : String(d.legal_name ?? '');
      const kassaName = 'Касса 1  ' + addressParts;
      const cc = (d.cash_count as Record<string, unknown>) ?? {};
      const cnt = (k: number) => String(cc[String(k)] ?? 0);

      const vars: Record<string, string> = {
        closing_no:   String(d.closing_no ?? ''),
        org, address: addressParts,
        opened_at:    fmtDT(d.opened_at),
        closed_at:    fmtDT(d.closed_at),
        opening_cash: fmtMoney(d.opening_cash),
        kassa_name:   kassaName,
        cash_in:      fmtMoney(cashIn),
        cash_out:     fmtMoney(cashOut),
        cash_left:    fmtMoney(cashLeft),
        card_in:      fmtMoney(d.card_sales),
        card_out:     fmtMoney(d.card_refunds),
        n500: cnt(500), n1000: cnt(1000), n2000: cnt(2000),
        n5000: cnt(5000), n10000: cnt(10000), n20000: cnt(20000),
        c200: cnt(200), c100: cnt(100), c50: cnt(50), c20: cnt(20),
        c10: cnt(10), c5: cnt(5), c2: cnt(2), c1: cnt(1),
        counted_cash: fmtMoney(d.counted_cash),
        handed_sum:   fmtMoney(d.counted_cash),
        handed_fio:   String(d.closed_by ?? ''),
      };

      const html = await renderDoc('z_report', vars);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}

// Map for notification text (avoid importing full bpProcesses to keep this file leaner)
const BP_STAGE_LABELS_MAP: Record<string, string> = {
  new: 'Новые', review: 'На проверке', rework: 'На доработке', success: 'Успех',
  considering: 'На рассмотрении', approved: 'Одобрено', wait_docs: 'Ждёт закрывашку',
  clarify: 'Выяснение', in_work: 'В работе', rejected: 'Отказ',
};

// Called from shifts.ts after shift start to auto-create checkin card
export async function createCheckinCard(shiftId: string, userId: string, userName: string, shiftDate: string): Promise<void> {
  try {
    const { data: sh } = await supabase.from('staff_shifts').select('branch_id,photo_in_path').eq('id', shiftId).maybeSingle();
    const branchId = String((sh as Row | null)?.branch_id ?? FIRST_BRANCH_ID);
    const { data: card, error } = await supabase.from('bp_cards').insert({
      process: 'checkin', stage: 'new', branch_id: branchId,
      author_user_id: userId, author_name: userName,
      subject_user_id: userId, subject_name: userName,
      staff_shift_id: shiftId, card_date: shiftDate,
      data: {}, files: [],
    }).select('id').single();
    if (error || !card) { console.warn('[bp] createCheckinCard failed:', error?.message); return; }

    // Copy checkin photo from shift-photos to bp-files
    try {
      if ((sh as Row | null)?.photo_in_path) {
        const srcPath = String((sh as Row).photo_in_path);
        const { data: srcData } = await supabase.storage.from('shift-photos').download(srcPath);
        if (srcData) {
          const cardId = String((card as Row).id);
          const destPath = `checkin/${cardId}/${randomUUID()}.jpg`;
          const { error: upErr } = await supabase.storage.from('bp-files').upload(destPath, srcData, { contentType: 'image/jpeg' });
          if (!upErr) {
            const { data: branchRow } = await supabase.from('crm_branches').select('short_code').eq('id', branchId).maybeSingle();
            const branchCode = String((branchRow as Row | null)?.short_code ?? 'Б');
            const autoName = bpFileName({ process: 'checkin', cardDate: shiftDate, subjectName: userName, branchCode, ext: 'jpg', existingNames: [] });
            const fileEntry: Row = {
              path: destPath, name: autoName || `Отметка_${userName}.jpg`, orig_name: srcPath.split('/').pop() ?? 'photo.jpg',
              type: 'image/jpeg', kind: 'checkin_in',
              uploaded_by: 'Система', uploaded_at: new Date().toISOString(),
            };
            await supabase.from('bp_cards').update({ files: [fileEntry] }).eq('id', cardId);
          }
        }
      }
    } catch (e) { console.error('[bp] createCheckinCard photo copy error:', e); }
  } catch (e) { console.warn('[bp] createCheckinCard error:', e); }
}

// Called from shifts.ts after shift end to update checkin card data
export async function updateCheckinCard(shiftId: string, endedAt: string, autoClose: boolean, leftEarlyMinutes?: number): Promise<void> {
  try {
    const { data: card } = await supabase.from('bp_cards').select('id,data').eq('process', 'checkin').eq('staff_shift_id', shiftId).maybeSingle();
    if (!card) return;
    const data = { ...((card as Row).data as Row ?? {}), ended_at: endedAt, auto_closed: autoClose, left_early_minutes: leftEarlyMinutes ?? null };
    await supabase.from('bp_cards').update({ data, updated_at: new Date().toISOString() }).eq('id', (card as Row).id);
    await supabase.from('bp_card_events').insert({
      card_id: (card as Row).id, kind: 'edited',
      diff: { ended_at: { from: null, to: endedAt }, auto_closed: { from: null, to: autoClose } },
      user_name: 'Система',
    });
  } catch (e) { console.warn('[bp] updateCheckinCard error:', e); }
}

// Called from crm.ts after cash shift close to auto-create Z-report card
export async function createZReportCard(
  cashShiftId: string,
  closingDoc: Row,
  closedBy: string,
  closedByUserId?: string,
): Promise<void> {
  try {
    // Skip if card already exists
    const { data: existing } = await supabase.from('bp_cards')
      .select('id').eq('process', 'z_report').eq('cash_shift_id', cashShiftId).eq('is_deleted', false).maybeSingle();
    if (existing) return;

    const { data: shift } = await supabase.from('crm_cash_shifts').select('branch_id').eq('id', cashShiftId).maybeSingle();
    const branchId = String((shift as Row | null)?.branch_id ?? FIRST_BRANCH_ID);
    const shiftDate = String(closingDoc.shift_date ?? '');
    const { error } = await supabase.from('bp_cards').insert({
      process: 'z_report', stage: 'new', branch_id: branchId,
      author_name: closedBy, subject_name: closedBy,
      author_user_id: closedByUserId ?? null,
      subject_user_id: closedByUserId ?? null,
      cash_shift_id: cashShiftId, card_date: shiftDate,
      has_discrepancy: Number(closingDoc.difference ?? 0) !== 0,
      data: { ...closingDoc },
      files: [],
    });
    if (error) { console.error('[bp] createZReportCard insert error:', error.message); }
  } catch (e) { console.error('[bp] createZReportCard error:', e); }
}
