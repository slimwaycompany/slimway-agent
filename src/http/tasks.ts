import { Application } from 'express';
import multer from 'multer';
import { randomUUID } from 'crypto';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { emitLive } from '../core/liveBus';
import { notify } from '../lib/notify';
import { almatyNow } from '../core/almatyNow';
import { getActiveBranchId, FIRST_BRANCH_ID } from '../core/branch';
import { closeDeviceLabelByTaskCard } from '../core/deviceService';
import { createCard, moveCard, countMyActiveTasks, canSeeCard, canEditCard } from '../core/tasks';
import { nextRunAt, type RepeatRule } from './tasksDue';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Lazy check: returns true once SQL-165.1 columns exist in staff_cards
let _sql165: boolean | null = null;
async function checkSQL165(): Promise<boolean> {
  if (_sql165 !== null) return _sql165;
  const { error } = await supabase.from('staff_cards').select('is_template').limit(1);
  _sql165 = !error;
  return _sql165;
}

// Lazy check: returns true once SQL-198 (staff_boards + board_id on columns) is applied
let _sql198: boolean | null = null;
async function checkSQL198(): Promise<boolean> {
  if (_sql198 !== null) return _sql198;
  const { error } = await supabase.from('staff_boards').select('id').limit(1);
  _sql198 = !error;
  return _sql198;
}

function todayStr(): string {
  const d = almatyNow();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

type SessionT = NonNullable<Awaited<ReturnType<typeof getSessionWithPerms>>>;
function canSeeAll(session: SessionT): boolean {
  if (session.role === 'admin') return true;
  return !!(session.perms?.['tasks.cards']?.see_all);
}

function participantFilter(userId: string) {
  return `assignee_ids.cs.{"${userId}"},watcher_ids.cs.{"${userId}"},created_by.eq.${userId}`;
}

/** Load card + board member_ids for canSeeCard / canEditCard checks. */
async function getCardForAccess(cardId: string, branchId: string) {
  const { data: card } = await supabase.from('staff_cards')
    .select('id,created_by,assignee_ids,watcher_ids,column_id,files')
    .eq('id', cardId).eq('branch_id', branchId).maybeSingle();
  if (!card) return null;
  const c = card as Record<string, unknown>;
  const { data: col } = await supabase.from('staff_board_columns').select('board_id').eq('id', c.column_id as string).maybeSingle();
  const boardId = (col as Record<string, unknown> | null)?.board_id as string | null;
  let boardMemberIds: string[] | undefined;
  if (boardId) {
    const { data: brd } = await supabase.from('staff_boards').select('member_ids').eq('id', boardId).maybeSingle();
    boardMemberIds = (brd as Record<string, unknown> | null)?.member_ids as string[] | undefined;
  }
  return { card: c, boardMemberIds };
}

export function mountTasksRoutes(app: Application): void {
  // ── Boards ───────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/boards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSQL198())) {
      return res.json({ boards: [{ id: 'default', name: 'Основная', background: null, member_ids: [] }] });
    }
    const { data, error } = await supabase.from('staff_boards')
      .select('id,name,background,member_ids,is_default,created_by').eq('is_archived', false).order('created_at');
    if (error) return res.status(500).json({ error: error.message });
    const isSupervisor = session.role === 'admin' || can(session, 'tasks.boards', 'view');
    const boards = (data ?? []).filter((b: Record<string, unknown>) => {
      if (isSupervisor) return true;
      if (b.is_default) return true; // main board visible to all
      if (b.created_by === session.id) return true;
      return !!((b.member_ids as string[] | null)?.includes(session.id));
    });
    res.json({ boards });
  });

  app.post('/kviz/api/tasks/boards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.boards', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL198())) return res.status(503).json({ error: 'SQL-198 не выполнен' });
    const { name, background, member_ids } = req.body as Record<string, unknown>;
    if (!name) return res.status(400).json({ error: 'name required' });
    const { data, error } = await supabase.from('staff_boards').insert({
      name: String(name).trim(), background: (background as string) ?? 'green',
      member_ids: (member_ids as string[]) ?? [], created_by: session.id,
    }).select('id').single();
    if (error) return res.status(500).json({ error: error.message });
    // Create default columns: «Новые» (first) and «Готово» (is_done=true, last)
    if (data?.id) {
      await supabase.from('staff_board_columns').insert([
        { name: 'Новые', color: null, sort: 1000, is_done: false, board_id: data.id },
        { name: 'Готово', color: null, sort: 2000, is_done: true, board_id: data.id },
      ]);
    }
    emitLive({ topic: 'tasks' });
    res.json({ id: data.id });
  });

  app.patch('/kviz/api/tasks/boards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.boards', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL198())) return res.status(503).json({ error: 'SQL-198 не выполнен' });
    const patch = req.body as Record<string, unknown>;
    const safe: Record<string, unknown> = {};
    for (const k of ['name', 'background', 'member_ids']) if (k in patch) safe[k] = patch[k];
    const { error } = await supabase.from('staff_boards').update(safe).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/boards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.boards', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL198())) return res.status(503).json({ error: 'SQL-198 не выполнен' });
    const { error } = await supabase.from('staff_boards').update({ is_archived: true }).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Columns ─────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/columns', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const boardId = req.query.board_id ? String(req.query.board_id) : null;
    let q = supabase.from('staff_board_columns')
      .select('id, name, color, sort, is_done, is_collapsed_default, is_archived, board_id')
      .order('sort', { ascending: true });
    if (boardId) q = (q as any).eq('board_id', boardId);
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    res.json({ columns: (data ?? []).map(c => ({ ...c, title: c.name })) });
  });

  app.post('/kviz/api/tasks/columns', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { name, color, board_id } = req.body as { name: string; color?: string; board_id?: string };
    if (!name?.trim()) return res.status(400).json({ error: 'name required' });
    let sortQ = supabase.from('staff_board_columns').select('sort').order('sort', { ascending: false }).limit(1);
    if (board_id) sortQ = (sortQ as any).eq('board_id', board_id);
    const { data: maxRow } = await sortQ.maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const insertData: Record<string, unknown> = { name: name.trim(), color: color ?? null, sort };
    if (board_id) insertData.board_id = board_id;
    const { data, error } = await supabase.from('staff_board_columns').insert(insertData).select().single();
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ column: { ...data, title: data.name } });
  });

  app.patch('/kviz/api/tasks/columns/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { id } = req.params;
    const patch = req.body as Partial<{ name: string; color: string; sort: number; is_done: boolean; is_archived: boolean }>;
    const { error } = await supabase.from('staff_board_columns').update(patch).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/columns/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { error } = await supabase.from('staff_board_columns').update({ is_archived: true }).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Labels ───────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/labels', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data, error } = await supabase.from('staff_card_labels')
      .select('id, name, color, sort').eq('is_archived', false).order('sort');
    if (error) return res.status(500).json({ error: error.message });
    // return array directly (client checks Array.isArray), add title alias for name
    res.json((data ?? []).map(l => ({ ...l, title: l.name })));
  });

  app.post('/kviz/api/tasks/labels', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { name, color } = req.body as { name: string; color?: string };
    if (!name?.trim()) return res.status(400).json({ error: 'name required' });
    const { data: maxRow } = await supabase.from('staff_card_labels').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const { data, error } = await supabase.from('staff_card_labels').insert({ name: name.trim(), color: color ?? '#6366f1', sort }).select().single();
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ label: { ...data, title: data.name } });
  });

  app.patch('/kviz/api/tasks/labels/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const patch = req.body as Partial<{ name: string; color: string; sort: number; is_archived: boolean }>;
    const { error } = await supabase.from('staff_card_labels').update(patch).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/labels/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { error } = await supabase.from('staff_card_labels').update({ is_archived: true }).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Board (columns + cards grouped by column_id) ─────────────────────────────

  app.get('/kviz/api/tasks/board', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.cards', 'view'))
      return res.status(403).json({ error: 'forbidden' });

    const branchId = getActiveBranchId(session);
    const seeAll = canSeeAll(session);
    const isSupervisor = session.role === 'admin' || can(session, 'tasks.boards', 'view');
    const mode = String(req.query.mode ?? 'assigned');
    const q_text = req.query.q ? String(req.query.q) : null;
    const q_label = req.query.label ? String(req.query.label) : null;
    const q_assignee = req.query.assignee ? String(req.query.assignee) : null;
    const q_overdue = req.query.overdue === '1';
    const q_done = req.query.done === '1';
    const q_board_id = req.query.board_id ? String(req.query.board_id) : null;

    // Resolve board
    let boardId = q_board_id;
    let board: Record<string, unknown> | null = null;
    if (boardId) {
      const { data: b } = await supabase.from('staff_boards').select('id,name,background,member_ids,is_default,created_by').eq('id', boardId).maybeSingle();
      board = (b as Record<string, unknown> | null);
      // 403 if requested board exists and user has no access to it
      if (board && !board.is_default && !isSupervisor) {
        const isCreator = board.created_by === session.id;
        const isMember = !!((board.member_ids as string[] | null)?.includes(session.id));
        if (!isCreator && !isMember) return res.status(403).json({ error: 'forbidden' });
      }
    } else {
      const { data: b } = await supabase.from('staff_boards').select('id,name,background,member_ids,is_default').eq('is_default', true).eq('is_archived', false).limit(1).maybeSingle();
      board = (b as Record<string, unknown> | null);
      boardId = board?.id as string | null;
    }

    // Columns for this board
    let colsQ = supabase.from('staff_board_columns').select('id,name,color,sort,is_done,is_collapsed_default').eq('is_archived', false).order('sort');
    if (boardId) colsQ = (colsQ as any).eq('board_id', boardId);

    const [colsRes, labelsRes] = await Promise.all([
      colsQ,
      supabase.from('staff_card_labels').select('id,name,color,sort').eq('is_archived', false).order('sort'),
    ]);

    // Visibility: board members + supervisor see all; others see only own tasks
    const isBoardMember = !!(board?.member_ids as string[] | null | undefined)?.includes(session.id)
      || !!(board?.is_default); // main board: apply role filter
    const isNonDefaultBoard = board && !board.is_default;
    const canSeeAllOnBoard = seeAll || isSupervisor
      || (isNonDefaultBoard && (isBoardMember || isSupervisor));

    const baseSelect = 'id,column_id,title,sort,created_by,assignee_ids,watcher_ids,label_ids,due_at,is_done,done_at,is_archived,client_id,lead_id,source,files,priority,start_at';
    let cardQ = supabase.from('staff_cards')
      .select(baseSelect)
      .eq('branch_id', branchId)
      .eq('is_archived', false)
      .neq('is_template', true);

    // staff_cards has no board_id column; filter by column_id of this board's columns
    const colIds = (colsRes.data ?? []).map((c: Record<string, unknown>) => c.id as string);
    if (boardId) {
      if (colIds.length) cardQ = cardQ.in('column_id', colIds);
      else {
        // board exists but has no columns → no cards to show
        return res.json({
          board: board ? { id: board.id, name: board.name, background: board.background, member_ids: board.member_ids, is_default: board.is_default } : null,
          columns: [],
          labels: (labelsRes.data ?? []).map((l: Record<string, unknown>) => ({ ...l, title: l.name })),
          cards: {},
          counts: { assigned: 0, created: 0, watching: 0, all: 0, overdue: 0 },
        });
      }
    }

    if (mode === 'assigned') {
      cardQ = cardQ.contains('assignee_ids', [session.id]);
    } else if (mode === 'created') {
      cardQ = cardQ.eq('created_by', session.id);
    } else if (mode === 'watching') {
      cardQ = cardQ.contains('watcher_ids', [session.id]);
    } else {
      // mode 'all' or default
      if (!canSeeAllOnBoard) cardQ = cardQ.or(participantFilter(session.id));
    }

    // Show undone + recently done (last 7 days) unless ?done=1 (all done)
    if (!q_done) {
      const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
      cardQ = (cardQ as any).or(`is_done.eq.false,and(is_done.eq.true,done_at.gte.${sevenDaysAgo})`);
    }
    if (q_overdue) cardQ = (cardQ as any).lt('due_at', new Date().toISOString()).not('due_at', 'is', null);
    if (q_text) cardQ = cardQ.ilike('title', `%${q_text}%`);
    if (q_label) cardQ = cardQ.contains('label_ids', [q_label]);
    if (q_assignee) cardQ = cardQ.contains('assignee_ids', [q_assignee]);

    const { data: cardsRaw, error: cardsErr } = await cardQ.order('sort', { ascending: true });
    if (cardsErr) return res.status(500).json({ error: cardsErr.message });
    const cards = (cardsRaw ?? []) as unknown as Record<string, unknown>[];

    // Batch counters
    const cardIds = cards.map(c => c.id as string);

    const [eventsRes, checklistsRes, clientsRes, leadsRes] = await Promise.all([
      cardIds.length
        ? supabase.from('staff_card_events').select('card_id').in('card_id', cardIds).eq('kind', 'comment')
        : Promise.resolve({ data: [] }),
      cardIds.length
        ? supabase.from('staff_card_checklists').select('id,card_id').in('card_id', cardIds)
        : Promise.resolve({ data: [] }),
      (() => {
        const clientIds = [...new Set(cards.map(c => c.client_id as string | null).filter(Boolean) as string[])];
        return clientIds.length ? supabase.from('crm_clients').select('id,full_name').in('id', clientIds) : Promise.resolve({ data: [] });
      })(),
      (() => {
        const leadIds = [...new Set(cards.map(c => c.lead_id as string | null).filter(Boolean) as string[])];
        return leadIds.length ? supabase.from('crm_leads').select('id,name').in('id', leadIds) : Promise.resolve({ data: [] });
      })(),
    ]);

    const commentCounts: Record<string, number> = {};
    for (const ev of (eventsRes.data ?? []) as Record<string, unknown>[]) {
      const cid = ev.card_id as string;
      commentCounts[cid] = (commentCounts[cid] ?? 0) + 1;
    }

    const checklistsByCard: Record<string, string[]> = {};
    for (const cl of (checklistsRes.data ?? []) as Record<string, unknown>[]) {
      const cid = cl.card_id as string;
      if (!checklistsByCard[cid]) checklistsByCard[cid] = [];
      checklistsByCard[cid].push(cl.id as string);
    }

    const allClIds = Object.values(checklistsByCard).flat();
    const { data: itemsData } = allClIds.length
      ? await supabase.from('staff_card_checklist_items').select('checklist_id,done').in('checklist_id', allClIds)
      : { data: [] };

    const clToCard: Record<string, string> = {};
    for (const [cardId, clIds] of Object.entries(checklistsByCard)) {
      for (const clId of clIds) clToCard[clId] = cardId;
    }
    const checkStats: Record<string, { total: number; done: number }> = {};
    for (const item of (itemsData ?? []) as Record<string, unknown>[]) {
      const cardId = clToCard[item.checklist_id as string];
      if (!cardId) continue;
      if (!checkStats[cardId]) checkStats[cardId] = { total: 0, done: 0 };
      checkStats[cardId].total++;
      if (item.done) checkStats[cardId].done++;
    }

    const clientNames: Record<string, string> = {};
    for (const c of (clientsRes.data ?? []) as Record<string, unknown>[]) clientNames[c.id as string] = c.full_name as string;
    const leadNames: Record<string, string> = {};
    for (const l of (leadsRes.data ?? []) as Record<string, unknown>[]) leadNames[l.id as string] = l.name as string;

    // Enrich and group cards
    const enrichedCards = cards.map(c => ({
      ...c,
      comments_count: commentCounts[c.id as string] ?? 0,
      checklist_total: checkStats[c.id as string]?.total ?? 0,
      checklist_done: checkStats[c.id as string]?.done ?? 0,
      files_count: Array.isArray(c.files) ? (c.files as unknown[]).length : 0,
      client_name: c.client_id ? (clientNames[c.client_id as string] ?? null) : null,
      lead_name: c.lead_id ? (leadNames[c.lead_id as string] ?? null) : null,
    }));

    const grouped: Record<string, typeof enrichedCards> = {};
    for (const c of enrichedCards) {
      const colId = (c as Record<string, unknown>).column_id as string;
      if (!grouped[colId]) grouped[colId] = [];
      grouped[colId]!.push(c);
    }

    const baseCountQ = () => supabase.from('staff_cards').select('id', { count: 'exact', head: true })
      .eq('branch_id', branchId).eq('is_archived', false).eq('is_done', false).neq('is_template', true);

    const [assigned, created, watching, all, overdue] = await Promise.all([
      baseCountQ().contains('assignee_ids', [session.id]),
      baseCountQ().eq('created_by', session.id),
      baseCountQ().contains('watcher_ids', [session.id]),
      seeAll ? baseCountQ() : Promise.resolve({ count: null }),
      baseCountQ().contains('assignee_ids', [session.id]).lt('due_at', new Date().toISOString()).not('due_at', 'is', null),
    ]);

    res.json({
      board: board ? { id: board.id, name: board.name, background: board.background, member_ids: board.member_ids, is_default: board.is_default } : null,
      columns: (colsRes.data ?? []).map(c => ({ ...c, title: c.name })),
      labels: (labelsRes.data ?? []).map(l => ({ ...l, title: l.name })),
      cards: grouped,
      counts: { assigned: assigned.count ?? 0, created: created.count ?? 0, watching: watching.count ?? 0, all: all.count ?? 0, overdue: overdue.count ?? 0 },
    });
  });

  // ── My Tasks ─────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/my', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const role = String(req.query.role ?? 'assignee');

    let cardQ = supabase.from('staff_cards')
      .select('id,column_id,title,due_at,is_done,done_at,priority,assignee_ids,watcher_ids,created_by,created_by_name,label_ids,files')
      .eq('branch_id', branchId)
      .eq('is_archived', false)
      .neq('is_template', true);

    if (role === 'creator') cardQ = cardQ.eq('created_by', session.id);
    else if (role === 'watcher') cardQ = cardQ.contains('watcher_ids', [session.id]);
    else cardQ = cardQ.contains('assignee_ids', [session.id]);

    const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
    cardQ = (cardQ as any).or(`is_done.eq.false,and(is_done.eq.true,done_at.gte.${sevenDaysAgo})`);

    const { data: cardsRaw, error } = await (cardQ as any).order('due_at', { ascending: true, nullsFirst: false });
    if (error) return res.status(500).json({ error: error.message });
    const cards = (cardsRaw ?? []) as Record<string, unknown>[];

    // Resolve board names via column_id → board_id
    const colIds = [...new Set(cards.map(c => c.column_id as string).filter(Boolean))];
    const { data: colData } = colIds.length
      ? await supabase.from('staff_board_columns').select('id,board_id').in('id', colIds)
      : { data: [] as Record<string, unknown>[] };
    const colToBoard: Record<string, string> = {};
    for (const col of (colData ?? []) as Record<string, unknown>[]) {
      if (col.board_id) colToBoard[col.id as string] = col.board_id as string;
    }
    const boardIds = [...new Set(Object.values(colToBoard))];
    const { data: boardData } = boardIds.length
      ? await supabase.from('staff_boards').select('id,name').in('id', boardIds)
      : { data: [] as Record<string, unknown>[] };
    const boardNames: Record<string, string> = {};
    for (const b of (boardData ?? []) as Record<string, unknown>[]) boardNames[b.id as string] = b.name as string;

    // Group by UTC+5 date
    const now = new Date();
    const utc5 = new Date(now.getTime() + 5 * 3600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const todayStr = `${utc5.getUTCFullYear()}-${pad(utc5.getUTCMonth() + 1)}-${pad(utc5.getUTCDate())}`;
    const tomorrowU5 = new Date(utc5.getTime() + 86400_000);
    const tomorrowStr = `${tomorrowU5.getUTCFullYear()}-${pad(tomorrowU5.getUTCMonth() + 1)}-${pad(tomorrowU5.getUTCDate())}`;
    const dow = utc5.getUTCDay();
    const weekEnd = new Date(utc5.getTime() + (dow === 0 ? 0 : 7 - dow) * 86400_000);
    const weekEndStr = `${weekEnd.getUTCFullYear()}-${pad(weekEnd.getUTCMonth() + 1)}-${pad(weekEnd.getUTCDate())}`;

    const groups: Record<string, Record<string, unknown>[]> = {};
    const addTo = (key: string, c: Record<string, unknown>) => { if (!groups[key]) groups[key] = []; groups[key]!.push(c); };

    for (const c of cards) {
      const boardId = colToBoard[c.column_id as string];
      c.board_name = boardId ? (boardNames[boardId] ?? null) : null;

      if (c.is_done) { addTo('done', c); continue; }
      if (!c.due_at) { addTo('no_due', c); continue; }

      const due = new Date(c.due_at as string);
      const dueU5 = new Date(due.getTime() + 5 * 3600_000);
      const dueDateStr = `${dueU5.getUTCFullYear()}-${pad(dueU5.getUTCMonth() + 1)}-${pad(dueU5.getUTCDate())}`;

      if (due.getTime() < now.getTime()) addTo('overdue', c);
      else if (dueDateStr === todayStr) addTo('today', c);
      else if (dueDateStr === tomorrowStr) addTo('tomorrow', c);
      else if (dueDateStr <= weekEndStr) addTo('week', c);
      else addTo('later', c);
    }

    res.json({ groups });
  });

  // ── Calendar ─────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/calendar', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.calendar', 'view'))
      return res.status(403).json({ error: 'forbidden' });

    const branchId = getActiveBranchId(session);
    const from = req.query.from ? String(req.query.from) : null;
    const to = req.query.to ? String(req.query.to) : null;
    const mode = String(req.query.mode ?? 'assigned');
    const seeAll = canSeeAll(session);

    if (!from || !to) return res.status(400).json({ error: 'from and to required' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    let cardQ = supabase.from('staff_cards')
      .select('id,column_id,title,due_at,is_done,priority,assignee_ids,watcher_ids,label_ids,created_by')
      .eq('branch_id', branchId)
      .eq('is_archived', false)
      .neq('is_template', true)
      .gte('due_at', from)
      .lte('due_at', to);

    if (mode === 'assigned') cardQ = cardQ.contains('assignee_ids', [session.id]);
    else if (mode === 'created') cardQ = cardQ.eq('created_by', session.id);
    else if (mode === 'watching') cardQ = cardQ.contains('watcher_ids', [session.id]);
    else if (!seeAll) cardQ = cardQ.or(participantFilter(session.id));

    const { data: cards, error } = await cardQ.order('due_at');
    if (error) return res.status(500).json({ error: error.message });

    res.json({ cards: cards ?? [] });
  });

  // ── Archive ───────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/archive', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.archive', 'view'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const q = req.query.q ? String(req.query.q) : null;
    const column_id = req.query.column_id ? String(req.query.column_id) : null;
    const from = req.query.from ? String(req.query.from) : null;
    const to = req.query.to ? String(req.query.to) : null;
    const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10));
    const pageSize = 50;
    const offset = (page - 1) * pageSize;

    let cardQ = supabase.from('staff_cards')
      .select('id,column_id,title,priority,assignee_ids,is_done,done_at,archived_at,created_by,label_ids', { count: 'exact' })
      .eq('branch_id', branchId)
      .eq('is_archived', true)
      .neq('is_template', true);

    if (q) cardQ = cardQ.ilike('title', `%${q}%`);
    if (column_id) cardQ = cardQ.eq('column_id', column_id);
    if (from) cardQ = cardQ.gte('archived_at', from);
    if (to) cardQ = cardQ.lte('archived_at', to + 'T23:59:59Z');

    const { data: cards, count, error } = await cardQ
      .order('archived_at', { ascending: false })
      .range(offset, offset + pageSize - 1);
    if (error) return res.status(500).json({ error: error.message });

    res.json({ cards: cards ?? [], total: count ?? 0, page, pageSize });
  });

  app.post('/kviz/api/tasks/cards/:id/restore', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.archive', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const { error } = await supabase.from('staff_cards')
      .update({ is_archived: false, archived_at: null })
      .eq('id', req.params.id).eq('branch_id', branchId);
    if (error) return res.status(500).json({ error: error.message });

    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Templates ─────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/templates', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.templates', 'view'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const { data, error } = await supabase.from('staff_cards')
      .select('id,title,description,label_ids,assignee_ids,template_name')
      .eq('branch_id', branchId)
      .eq('is_template', true)
      .eq('is_archived', false)
      .order('title');
    if (error) return res.status(500).json({ error: error.message });

    // Also fetch checklists for each template
    const tmplIds = (data ?? []).map(t => t.id);
    const { data: checklists } = tmplIds.length
      ? await supabase.from('staff_card_checklists').select('id,card_id,title,sort').in('card_id', tmplIds).order('sort')
      : { data: [] };
    const clIds = (checklists ?? []).map(cl => cl.id);
    const { data: items } = clIds.length
      ? await supabase.from('staff_card_checklist_items').select('id,checklist_id,text,done,sort').in('checklist_id', clIds).order('sort')
      : { data: [] };

    const templates = (data ?? []).map(t => ({
      ...t,
      checklists: (checklists ?? []).filter(cl => cl.card_id === t.id).map(cl => ({
        ...cl,
        items: (items ?? []).filter(i => i.checklist_id === cl.id),
      })),
    }));

    res.json({ templates });
  });

  app.post('/kviz/api/tasks/templates', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.templates', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const { title, description, label_ids, assignee_ids, template_name } = req.body as Record<string, unknown>;
    if (!title) return res.status(400).json({ error: 'title required' });

    const { data: col } = await supabase.from('staff_board_columns').select('id').eq('is_archived', false).order('sort').limit(1).maybeSingle();
    if (!col) return res.status(500).json({ error: 'no columns' });

    const { data, error } = await supabase.from('staff_cards').insert({
      column_id: (col as Record<string, unknown>).id,
      title: String(title).trim(),
      description: (description as string | null) ?? null,
      label_ids: (label_ids as string[]) ?? [],
      assignee_ids: (assignee_ids as string[]) ?? [],
      watcher_ids: [],
      sort: 0,
      created_by: session.id,
      branch_id: branchId,
      source: 'manual',
      is_template: true,
      template_name: (template_name as string | null) ?? null,
    }).select('id').single();
    if (error) return res.status(500).json({ error: error.message });

    emitLive({ topic: 'tasks' });
    res.json({ id: data.id });
  });

  app.patch('/kviz/api/tasks/templates/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.templates', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const patch = req.body as Record<string, unknown>;
    const allowed = ['title', 'description', 'label_ids', 'assignee_ids', 'template_name'];
    const safe: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) safe[k] = patch[k];

    const { error } = await supabase.from('staff_cards').update(safe)
      .eq('id', req.params.id).eq('branch_id', branchId).eq('is_template', true);
    if (error) return res.status(500).json({ error: error.message });

    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/templates/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.templates', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const { error } = await supabase.from('staff_cards').delete()
      .eq('id', req.params.id).eq('branch_id', branchId).eq('is_template', true);
    if (error) return res.status(500).json({ error: error.message });

    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.post('/kviz/api/tasks/templates/:id/create', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.cards', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const { data: tmpl, error: tmplErr } = await supabase.from('staff_cards')
      .select('*').eq('id', req.params.id).eq('is_template', true).eq('branch_id', branchId).maybeSingle();
    if (tmplErr || !tmpl) return res.status(404).json({ error: 'template not found' });
    const t = tmpl as Record<string, unknown>;

    const { column_id: colOverride, assignee_ids: assigneeOverride } = req.body as Record<string, unknown>;

    let targetColId = colOverride as string | null;
    if (!targetColId) {
      // Use current board's first non-done column; fall back to any first non-done column
      let colQ = supabase.from('staff_board_columns').select('id').eq('is_archived', false).eq('is_done', false).order('sort').limit(1);
      const templateColRes = await supabase.from('staff_board_columns').select('board_id').eq('id', t.column_id as string).maybeSingle();
      const tmplBoardId = (templateColRes.data as Record<string, unknown> | null)?.board_id as string | null;
      if (tmplBoardId) colQ = (colQ as any).eq('board_id', tmplBoardId);
      const { data: firstCol } = await colQ.maybeSingle();
      targetColId = (firstCol as Record<string, unknown> | null)?.id as string ?? null;
    }
    if (!targetColId) return res.status(500).json({ error: 'no columns' });

    const assignees = (assigneeOverride as string[] | null) ?? (t.assignee_ids as string[] ?? []);
    try {
      const id = await createCard({
        column_id: targetColId,
        title: t.title as string,
        description: t.description as string | null,
        assignee_ids: assignees, watcher_ids: [], label_ids: t.label_ids as string[] ?? [],
        priority: (t.priority as string) ?? 'low',
        source: 'template', branch_id: branchId,
        created_by: session.id, created_by_name: session.display_name ?? session.login,
      });
      // Copy checklists
      const { data: checklists } = await supabase.from('staff_card_checklists').select('id,title,sort').eq('card_id', t.id as string).order('sort');
      for (const cl of checklists ?? []) {
        const { data: newCl } = await supabase.from('staff_card_checklists').insert({ card_id: id, title: cl.title, sort: cl.sort }).select('id').single();
        if (!newCl) continue;
        const { data: items } = await supabase.from('staff_card_checklist_items').select('text,sort').eq('checklist_id', cl.id).order('sort');
        for (const item of items ?? []) {
          await supabase.from('staff_card_checklist_items').insert({ checklist_id: newCl.id, text: (item as Record<string, unknown>).text, done: false, sort: item.sort });
        }
      }
      emitLive({ topic: 'tasks' });
      return res.json({ id });
    } catch (e) {
      return res.status(500).json({ error: (e as Error).message });
    }
  });

  app.post('/kviz/api/tasks/cards/:id/save-as-template', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.templates', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    if (!(await checkSQL165())) return res.status(503).json({ error: 'SQL-165.1 не выполнен' });

    const branchId = getActiveBranchId(session);
    const { data: card, error } = await supabase.from('staff_cards').select('*').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (error || !card) return res.status(404).json({ error: 'not found' });
    const c = card as Record<string, unknown>;

    const { template_name } = req.body as { template_name?: string };

    // Use card's own board's first non-done column
    let saveColQ = supabase.from('staff_board_columns').select('id').eq('is_archived', false).eq('is_done', false).order('sort').limit(1);
    const saveColBoardRes = await supabase.from('staff_board_columns').select('board_id').eq('id', c.column_id as string).maybeSingle();
    const saveColBoardId = (saveColBoardRes.data as Record<string, unknown> | null)?.board_id as string | null;
    if (saveColBoardId) saveColQ = (saveColQ as any).eq('board_id', saveColBoardId);
    const { data: firstCol } = await saveColQ.maybeSingle();
    if (!firstCol) return res.status(500).json({ error: 'no columns' });

    const { data: tmpl, error: tmplErr } = await supabase.from('staff_cards').insert({
      column_id: (firstCol as Record<string, unknown>).id,
      title: c.title as string,
      description: c.description as string | null,
      label_ids: c.label_ids as string[] ?? [],
      assignee_ids: c.assignee_ids as string[] ?? [],
      priority: (c.priority as string) ?? 'low',
      watcher_ids: [], sort: 0,
      created_by: session.id, branch_id: branchId,
      source: 'manual', is_template: true,
      template_name: template_name ?? c.title as string,
    }).select('id').single();
    if (tmplErr || !tmpl) return res.status(500).json({ error: 'create failed' });

    const { data: checklists } = await supabase.from('staff_card_checklists').select('id,title,sort').eq('card_id', c.id as string).order('sort');
    for (const cl of checklists ?? []) {
      const { data: newCl } = await supabase.from('staff_card_checklists').insert({ card_id: tmpl.id, title: cl.title, sort: cl.sort }).select('id').single();
      if (!newCl) continue;
      const { data: items } = await supabase.from('staff_card_checklist_items').select('text,sort').eq('checklist_id', cl.id).order('sort');
      for (const item of items ?? []) {
        await supabase.from('staff_card_checklist_items').insert({ checklist_id: newCl.id, text: (item as Record<string, unknown>).text, done: false, sort: item.sort });
      }
    }

    emitLive({ topic: 'tasks' });
    res.json({ id: tmpl.id });
  });

  // ── Settings (auto_archive_days) ──────────────────────────────────────────────

  app.get('/kviz/api/tasks/settings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data } = await supabase.from('app_system_flags').select('value').eq('key', 'tasks.auto_archive_days').maybeSingle();
    res.json({ auto_archive_days: parseInt((data as Record<string, unknown> | null)?.value as string ?? '0', 10) || 0 });
  });

  app.patch('/kviz/api/tasks/settings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { auto_archive_days } = req.body as { auto_archive_days?: number };
    const days = Math.max(0, parseInt(String(auto_archive_days ?? 0), 10));
    await supabase.from('app_system_flags').upsert({ key: 'tasks.auto_archive_days', value: String(days) }, { onConflict: 'key' });
    res.json({ ok: true });
  });

  // ── Cards CRUD ───────────────────────────────────────────────────────────────

  app.post('/kviz/api/tasks/cards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.cards', 'edit'))
      return res.status(403).json({ error: 'forbidden' });

    const branchId = getActiveBranchId(session);
    const { column_id, board_id, title, description, assignee_ids, watcher_ids, label_ids, due_at, start_at, client_id, lead_id, priority, remind_before_min, check_result, repeat_rule } =
      req.body as Record<string, unknown>;

    if (!title) return res.status(400).json({ error: 'title required' });
    if (!column_id && !board_id) return res.status(400).json({ error: 'column_id or board_id required' });

    try {
      const id = await createCard({
        title: String(title).trim(), description: (description as string | null) ?? null,
        column_id: column_id ? String(column_id) : undefined,
        board_id: board_id ? String(board_id) : undefined,
        assignee_ids: assignee_ids as string[] | undefined,
        watcher_ids: (watcher_ids as string[]) ?? [],
        label_ids: (label_ids as string[]) ?? [],
        due_at: (due_at as string | null) ?? null,
        start_at: (start_at as string | null) ?? null,
        client_id: (client_id as string | null) ?? null,
        lead_id: (lead_id as string | null) ?? null,
        source: 'manual', branch_id: branchId,
        created_by: session.id,
        created_by_name: session.display_name ?? session.login,
        priority: (priority as string) ?? 'low',
      });
      const extra: Record<string, unknown> = {};
      if (remind_before_min !== undefined) extra.remind_before_min = remind_before_min;
      if (check_result !== undefined) extra.check_result = check_result;
      if (repeat_rule !== undefined) {
        extra.repeat_rule = repeat_rule;
        if (repeat_rule) {
          const nr = nextRunAt(repeat_rule as RepeatRule, new Date());
          extra.next_run_at = nr ? nr.toISOString() : null;
        } else {
          extra.next_run_at = null;
        }
      }
      if (Object.keys(extra).length > 0) await supabase.from('staff_cards').update(extra).eq('id', id);
      emitLive({ topic: 'tasks' });
      res.json({ id });
    } catch (e) {
      return res.status(500).json({ error: (e as Error).message });
    }
  });

  app.get('/kviz/api/tasks/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const { data: card, error } = await supabase.from('staff_cards')
      .select('*')
      .eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (error || !card) return res.status(404).json({ error: 'not found' });

    const c = card as Record<string, unknown>;
    // Resolve board membership for access check
    const { data: colForBoard } = await supabase.from('staff_board_columns').select('board_id').eq('id', c.column_id as string).maybeSingle();
    const cardBoardId = (colForBoard as Record<string, unknown> | null)?.board_id as string | null;
    let boardMemberIds: string[] | undefined;
    if (cardBoardId) {
      const { data: brd } = await supabase.from('staff_boards').select('member_ids').eq('id', cardBoardId).maybeSingle();
      boardMemberIds = (brd as Record<string, unknown> | null)?.member_ids as string[] | undefined;
    }
    if (!canSeeCard(session, c as { created_by?: string; assignee_ids?: string[]; watcher_ids?: string[] }, boardMemberIds))
      return res.status(403).json({ error: 'forbidden' });

    const assigneeIds = (c.assignee_ids as string[]) ?? [];
    const watcherIds = (c.watcher_ids as string[]) ?? [];
    const labelIds = (c.label_ids as string[]) ?? [];
    const createdBy = c.created_by as string | undefined;
    const allUserIds = Array.from(new Set([...assigneeIds, ...watcherIds, ...(createdBy ? [createdBy] : [])]));

    const [colRes, staffRes, labelsDataRes, checklistsRes, eventsRes] = await Promise.all([
      supabase.from('staff_board_columns').select('name, board_id').eq('id', c.column_id as string).maybeSingle(),
      allUserIds.length
        ? supabase.from('app_users').select('id, display_name, login').in('id', allUserIds)
        : Promise.resolve({ data: [] as Array<{ id: string; display_name: string | null; login: string }> }),
      labelIds.length
        ? supabase.from('staff_card_labels').select('id, name, color').in('id', labelIds)
        : Promise.resolve({ data: [] as Array<{ id: string; name: string; color: string }> }),
      supabase.from('staff_card_checklists').select('id,title,sort').eq('card_id', req.params.id).order('sort'),
      supabase.from('staff_card_events').select('id,kind,text,user_name,created_at').eq('card_id', req.params.id).order('created_at'),
    ]);

    const clIds = (checklistsRes.data ?? []).map((cl: Record<string, unknown>) => cl.id as string);
    const { data: items } = clIds.length
      ? await supabase.from('staff_card_checklist_items').select('id,checklist_id,text,done,sort').in('checklist_id', clIds).order('sort')
      : { data: [] };

    const staffMap: Record<string, string> = {};
    for (const s of (staffRes.data ?? []) as Array<{ id: string; display_name: string | null; login: string }>) {
      staffMap[s.id] = s.display_name ?? s.login;
    }

    const checklists = (checklistsRes.data ?? []).map((cl: Record<string, unknown>) => ({
      ...cl,
      items: (items ?? []).filter((i: Record<string, unknown>) => i.checklist_id === cl.id),
    }));

    res.json({
      ...card,
      column_title: (colRes.data as Record<string, unknown> | null)?.name ?? '',
      board_id: (colRes.data as Record<string, unknown> | null)?.board_id ?? null,
      created_by_name: createdBy ? (staffMap[createdBy] ?? undefined) : undefined,
      assignees: assigneeIds.map(id => ({ id, name: staffMap[id] ?? id })),
      watchers: watcherIds.map(id => ({ id, name: staffMap[id] ?? id })),
      watching: watcherIds.includes(session.id),
      labels: (labelsDataRes.data ?? []).map((l: { id: string; name: string; color: string }) => ({ id: l.id, title: l.name, color: l.color })),
      checklists,
      events: eventsRes.data ?? [],
    });
  });

  app.patch('/kviz/api/tasks/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const { data: card } = await supabase.from('staff_cards')
      .select('created_by,assignee_ids,watcher_ids,due_at,is_archived,column_id,is_done,check_result,title')
      .eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });
    const c = card as Record<string, unknown>;
    if (!canEditCard(session, c as { created_by?: string; assignee_ids?: string[] }))
      return res.status(403).json({ error: 'forbidden' });

    const patch = req.body as Record<string, unknown>;

    // ── Review: author accepts ──────────────────────────────────────────────────
    if (patch.review_accept === true) {
      if (c.created_by !== session.id && session.role !== 'admin')
        return res.status(403).json({ error: 'только автор может принять результат' });
      const { data: curCol } = await supabase.from('staff_board_columns')
        .select('board_id').eq('id', c.column_id as string).maybeSingle();
      const boardId2 = (curCol as Record<string, unknown> | null)?.board_id as string | null;
      let doneColQ = supabase.from('staff_board_columns').select('id').eq('is_done', true).eq('is_archived', false).order('sort').limit(1);
      if (boardId2) doneColQ = (doneColQ as any).eq('board_id', boardId2);
      const { data: doneColR } = await doneColQ.maybeSingle();
      const doneColId = (doneColR as Record<string, unknown> | null)?.id as string | null;
      const { data: maxRow2 } = doneColId ? await supabase.from('staff_cards').select('sort').eq('column_id', doneColId).order('sort', { ascending: false }).limit(1).maybeSingle() : { data: null };
      const doneSort = ((maxRow2?.sort as number | null) ?? 0) + 65536;
      if (doneColId) await moveCard(req.params.id, doneColId, doneSort, session.id, session.display_name ?? session.login);
      await supabase.from('staff_cards').update({ review_requested_at: null, review_requested_by: null }).eq('id', req.params.id);
      emitLive({ topic: 'tasks' });
      return res.json({ ok: true });
    }

    // ── Review: author returns ──────────────────────────────────────────────────
    if (patch.review_return === true) {
      if (c.created_by !== session.id && session.role !== 'admin')
        return res.status(403).json({ error: 'только автор может вернуть задачу' });
      const comment = String(patch.comment ?? '').trim();
      if (!comment) return res.status(400).json({ error: 'комментарий обязателен' });
      const { data: curCol2 } = await supabase.from('staff_board_columns')
        .select('board_id').eq('id', c.column_id as string).maybeSingle();
      const boardId3 = (curCol2 as Record<string, unknown> | null)?.board_id as string | null;
      let firstColQ = supabase.from('staff_board_columns').select('id').eq('is_done', false).eq('is_archived', false).order('sort').limit(1);
      if (boardId3) firstColQ = (firstColQ as any).eq('board_id', boardId3);
      const { data: firstColR } = await firstColQ.maybeSingle();
      const firstColId = (firstColR as Record<string, unknown> | null)?.id as string | null;
      if (firstColId) {
        const { data: maxRow3 } = await supabase.from('staff_cards').select('sort').eq('column_id', firstColId).order('sort', { ascending: false }).limit(1).maybeSingle();
        await moveCard(req.params.id, firstColId, ((maxRow3?.sort as number | null) ?? 0) + 65536, session.id, session.display_name ?? session.login);
      }
      await supabase.from('staff_cards').update({ review_requested_at: null, review_requested_by: null }).eq('id', req.params.id);
      await supabase.from('staff_card_events').insert({ card_id: req.params.id, kind: 'comment', user_id: session.id, user_name: session.display_name ?? session.login, text: comment });
      const assignees = ((c.assignee_ids as string[]) ?? []).filter(id => id !== session.id);
      if (assignees.length) await notify(assignees, { kind: 'task_returned', title: 'Задача возвращена', body: String(c.title ?? ''), link: `#tasks/${req.params.id}` });
      emitLive({ topic: 'tasks' });
      return res.json({ ok: true });
    }

    // Server-only fields not accepted from client
    const allowed = [
      'title', 'description', 'assignee_ids', 'watcher_ids', 'label_ids',
      'due_at', 'client_id', 'lead_id', 'sort', 'files', 'priority',
      'start_at', 'remind_before_min', 'repeat_rule', 'template_name', 'check_result',
    ];
    const safe: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) safe[k] = patch[k];

    // Handle is_archived
    if (patch.is_archived === true && !c.is_archived) {
      safe.is_archived = true;
      safe.archived_at = new Date().toISOString();
      await supabase.from('staff_card_events').insert({
        card_id: req.params.id, kind: 'archived',
        user_id: session.id, user_name: session.display_name ?? session.login, text: null,
      });
    } else if (patch.is_archived === false) {
      safe.is_archived = false;
      safe.archived_at = null;
    }

    // Reset reminders when due_at changes
    if ('due_at' in safe && safe.due_at !== c.due_at) {
      safe.reminded_at = null;
      safe.overdue_notified_at = null;
    }

    // Set next_run_at when repeat_rule changes
    if ('repeat_rule' in safe) {
      if (safe.repeat_rule) {
        const nr = nextRunAt(safe.repeat_rule as RepeatRule, new Date());
        safe.next_run_at = nr ? nr.toISOString() : null;
      } else {
        safe.next_run_at = null;
      }
    }

    // Notify new assignees
    if (safe.assignee_ids) {
      const prevIds = (c.assignee_ids as string[]) ?? [];
      const newIds = safe.assignee_ids as string[];
      const added = newIds.filter(id => !prevIds.includes(id) && id !== session.id);
      if (added.length) {
        await notify(added, { kind: 'task_assigned', title: 'Вам назначена задача', body: String(c.title ?? ''), link: `#tasks/${req.params.id}` });
      }
    }

    // Apply non-move fields first so a move failure doesn't leave half-state
    if (Object.keys(safe).length > 0) {
      const { error } = await supabase.from('staff_cards').update(safe).eq('id', req.params.id);
      if (error) return res.status(500).json({ error: error.message });
    }

    // Route column change and is_done through moveCard
    const hasColumnChange = 'column_id' in patch;
    const hasDoneChange = 'is_done' in patch;
    if (hasColumnChange || hasDoneChange) {
      const { data: curCol } = await supabase.from('staff_board_columns')
        .select('board_id').eq('id', c.column_id as string).maybeSingle();
      const boardId = (curCol as Record<string, unknown> | null)?.board_id as string | null;

      let targetColId: string | null = null;
      if (hasColumnChange) {
        targetColId = patch.column_id as string;
      } else if (patch.is_done === true) {
        let q = supabase.from('staff_board_columns').select('id').eq('is_done', true).eq('is_archived', false).order('sort').limit(1);
        if (boardId) q = (q as any).eq('board_id', boardId);
        const { data: doneCol } = await q.maybeSingle();
        targetColId = (doneCol as Record<string, unknown> | null)?.id as string ?? null;
      } else if (patch.is_done === false) {
        let q = supabase.from('staff_board_columns').select('id').eq('is_done', false).eq('is_archived', false).order('sort').limit(1);
        if (boardId) q = (q as any).eq('board_id', boardId);
        const { data: firstCol } = await q.maybeSingle();
        targetColId = (firstCol as Record<string, unknown> | null)?.id as string ?? null;
      }

      if (targetColId) {
        // check_result: if completing (→ done col) and not author → start review flow instead
        const targetIsDoneCol = await (async () => {
          const { data: tc } = await supabase.from('staff_board_columns').select('is_done').eq('id', targetColId!).maybeSingle();
          return !!(tc as Record<string, unknown> | null)?.is_done;
        })();
        if (targetIsDoneCol && c.check_result && c.created_by !== session.id) {
          // Не автор завершает задачу с check_result → запросить проверку
          const reviewPatch: Record<string, unknown> = {
            review_requested_at: new Date().toISOString(),
            review_requested_by: session.id,
          };
          // Найти колонку «На проверке»
          let reviewColQ = supabase.from('staff_board_columns').select('id').ilike('name', '%провер%').eq('is_archived', false).order('sort').limit(1);
          if (boardId) reviewColQ = (reviewColQ as any).eq('board_id', boardId);
          const { data: reviewColR } = await reviewColQ.maybeSingle();
          const reviewColId = (reviewColR as Record<string, unknown> | null)?.id as string | null;
          if (reviewColId) {
            const { data: maxRowR } = await supabase.from('staff_cards').select('sort').eq('column_id', reviewColId).order('sort', { ascending: false }).limit(1).maybeSingle();
            await moveCard(req.params.id, reviewColId, ((maxRowR?.sort as number | null) ?? 0) + 65536, session.id, session.display_name ?? session.login);
          }
          await supabase.from('staff_cards').update(reviewPatch).eq('id', req.params.id);
          if (c.created_by) await notify([String(c.created_by)], { kind: 'task_review', title: 'Задача ждёт проверки', body: String(c.title ?? ''), link: `#tasks/${req.params.id}` });
          emitLive({ topic: 'tasks' });
          return res.json({ ok: true, review: true });
        }

        const sortVal = typeof patch.sort === 'number' ? patch.sort : null;
        let targetSort: number;
        if (sortVal != null) {
          targetSort = sortVal;
        } else {
          const { data: maxRow } = await supabase.from('staff_cards').select('sort').eq('column_id', targetColId).order('sort', { ascending: false }).limit(1).maybeSingle();
          targetSort = ((maxRow?.sort as number | null) ?? 0) + 65536;
        }
        try {
          await moveCard(req.params.id, targetColId, targetSort, session.id, session.display_name ?? session.login);
        } catch (e) {
          return res.status(500).json({ error: (e as Error).message });
        }
        // Close linked device label if card is now done
        const { data: upd } = await supabase.from('staff_cards').select('is_done').eq('id', req.params.id).maybeSingle();
        if ((upd as Record<string, unknown>)?.is_done) {
          closeDeviceLabelByTaskCard(req.params.id, session.id, session.display_name).catch(() => {});
        }
      }
    }

    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.patch('/kviz/api/tasks/cards/:id/move', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const { column_id, sort } = req.body as { column_id: string; sort: number };
    if (!column_id || sort == null) return res.status(400).json({ error: 'column_id and sort required' });

    const { data: card } = await supabase.from('staff_cards').select('id').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });

    // Check access to target board
    if (!(await checkSQL198())) {
      // SQL-198 not applied — skip board access check
    } else {
      const { data: targetCol } = await supabase.from('staff_board_columns')
        .select('board_id').eq('id', column_id).maybeSingle();
      const targetBoardId = (targetCol as Record<string, unknown> | null)?.board_id as string | null;
      if (targetBoardId) {
        const { data: targetBoard } = await supabase.from('staff_boards')
          .select('member_ids,is_default').eq('id', targetBoardId).maybeSingle();
        const tb = targetBoard as Record<string, unknown> | null;
        const isSupervisor = session.role === 'admin' || can(session, 'tasks.boards', 'view');
        const isMember = !!(tb?.is_default) || !!((tb?.member_ids as string[] | null | undefined)?.includes(session.id));
        if (!isSupervisor && !isMember) return res.status(403).json({ error: 'forbidden' });
      }
    }

    try {
      await moveCard(req.params.id, column_id, sort, session.id, session.display_name ?? session.login);
    } catch (e) {
      console.error('[tasks/move] moveCard error:', (e as Error).message);
      return res.status(500).json({ error: 'Не удалось переместить карточку: ' + (e as Error).message });
    }
    const { data: upd } = await supabase.from('staff_cards').select('is_done').eq('id', req.params.id).maybeSingle();
    if ((upd as Record<string, unknown>)?.is_done) {
      closeDeviceLabelByTaskCard(req.params.id, session.id, session.display_name).catch(() => {});
    }
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const canDelete = session.role === 'admin' || can(session, 'tasks.cards.delete', 'edit');
    if (!canDelete) return res.status(403).json({ error: 'forbidden' });

    const { error } = await supabase.from('staff_cards').update({ is_archived: true, archived_at: new Date().toISOString() }).eq('id', req.params.id).eq('branch_id', branchId);
    if (error) return res.status(500).json({ error: error.message });

    await supabase.from('staff_card_events').insert({
      card_id: req.params.id, kind: 'archived',
      user_id: session.id, user_name: session.display_name ?? session.login, text: null,
    });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Watch ────────────────────────────────────────────────────────────────────

  app.post('/kviz/api/tasks/cards/:id/watch', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const acc = await getCardForAccess(req.params.id, branchId);
    if (!acc) return res.status(404).json({ error: 'not found' });
    if (!canSeeCard(session, acc.card as any, acc.boardMemberIds))
      return res.status(403).json({ error: 'forbidden' });
    const ids: string[] = Array.from(new Set([...((acc.card.watcher_ids as string[]) ?? []), session.id]));
    await supabase.from('staff_cards').update({ watcher_ids: ids }).eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/cards/:id/watch', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const acc = await getCardForAccess(req.params.id, branchId);
    if (!acc) return res.status(404).json({ error: 'not found' });
    if (!canSeeCard(session, acc.card as any, acc.boardMemberIds))
      return res.status(403).json({ error: 'forbidden' });
    const ids = ((acc.card.watcher_ids as string[]) ?? []).filter(id => id !== session.id);
    await supabase.from('staff_cards').update({ watcher_ids: ids }).eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Events / comments ────────────────────────────────────────────────────────

  app.post('/kviz/api/tasks/cards/:id/events', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const acc = await getCardForAccess(req.params.id, branchId);
    if (!acc) return res.status(404).json({ error: 'not found' });
    if (!canSeeCard(session, acc.card as any, acc.boardMemberIds))
      return res.status(403).json({ error: 'forbidden' });
    const { body: commentBody } = req.body as { body: string };
    if (!commentBody?.trim()) return res.status(400).json({ error: 'body required' });

    const { data, error } = await supabase.from('staff_card_events').insert({
      card_id: req.params.id, kind: 'comment', text: commentBody.trim(),
      user_id: session.id, user_name: session.display_name ?? session.login,
    }).select('id,created_at').single();
    if (error) return res.status(500).json({ error: error.message });

    const { data: card } = await supabase.from('staff_cards').select('created_by,assignee_ids,watcher_ids,title').eq('id', req.params.id).maybeSingle();
    if (card) {
      const cp = card as Record<string, unknown>;
      const all: string[] = Array.from(new Set([
        ...(cp.assignee_ids as string[] ?? []),
        ...(cp.watcher_ids as string[] ?? []),
        String(cp.created_by ?? ''),
      ])).filter(id => id && id !== session.id);
      if (all.length) {
        await notify(all, { kind: 'task_comment', title: `Комментарий: ${String(cp.title ?? '')}`, body: commentBody.trim(), link: `#tasks/${req.params.id}` });
      }
    }

    emitLive({ topic: 'tasks' });
    res.json({ ok: true, id: data.id, created_at: data.created_at });
  });

  app.delete('/kviz/api/tasks/events/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data: ev } = await supabase.from('staff_card_events').select('user_id').eq('id', req.params.id).maybeSingle();
    const isOwn = (ev as Record<string, unknown>)?.user_id === session.id;
    if (!isOwn && session.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
    await supabase.from('staff_card_events').delete().eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Checklists ───────────────────────────────────────────────────────────────

  app.post('/kviz/api/tasks/cards/:id/checklists', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const acc = await getCardForAccess(req.params.id, branchId);
    if (!acc) return res.status(404).json({ error: 'not found' });
    if (!canEditCard(session, acc.card as any))
      return res.status(403).json({ error: 'forbidden' });
    const { title } = req.body as { title?: string };
    const { data: maxRow } = await supabase.from('staff_card_checklists').select('sort').eq('card_id', req.params.id).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const { data, error } = await supabase.from('staff_card_checklists').insert({
      card_id: req.params.id, title: (title ?? 'Чек-лист').trim(), sort,
    }).select('id').single();
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true, id: data.id });
  });

  app.patch('/kviz/api/tasks/checklists/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const { data: cl } = await supabase.from('staff_card_checklists').select('card_id').eq('id', req.params.id).maybeSingle();
    const cardId = (cl as Record<string, unknown> | null)?.card_id as string | null;
    if (!cardId) return res.status(404).json({ error: 'not found' });
    const acc = await getCardForAccess(cardId, branchId);
    if (!acc || !canEditCard(session, acc.card as any))
      return res.status(403).json({ error: 'forbidden' });
    const { title, sort } = req.body as { title?: string; sort?: number };
    const patch: Record<string, unknown> = {};
    if (title !== undefined) patch.title = title;
    if (sort !== undefined) patch.sort = sort;
    await supabase.from('staff_card_checklists').update(patch).eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/checklists/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const { data: cl } = await supabase.from('staff_card_checklists').select('card_id').eq('id', req.params.id).maybeSingle();
    const cardId = (cl as Record<string, unknown> | null)?.card_id as string | null;
    if (!cardId) return res.status(404).json({ error: 'not found' });
    const acc = await getCardForAccess(cardId, branchId);
    if (!acc || !canEditCard(session, acc.card as any))
      return res.status(403).json({ error: 'forbidden' });
    await supabase.from('staff_card_checklist_items').delete().eq('checklist_id', req.params.id);
    await supabase.from('staff_card_checklists').delete().eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.post('/kviz/api/tasks/checklists/:id/items', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const { data: cl } = await supabase.from('staff_card_checklists').select('card_id').eq('id', req.params.id).maybeSingle();
    const cardId = (cl as Record<string, unknown> | null)?.card_id as string | null;
    if (!cardId) return res.status(404).json({ error: 'not found' });
    const acc = await getCardForAccess(cardId, branchId);
    if (!acc || !canEditCard(session, acc.card as any))
      return res.status(403).json({ error: 'forbidden' });
    const body = req.body as { text?: string; texts?: string[] };
    const rawTexts = body.texts ?? (body.text ? [body.text] : []);
    const texts = rawTexts.map((t: string) => t.trim()).filter(Boolean).slice(0, 100);
    if (!texts.length) return res.status(400).json({ error: 'text required' });
    const { data: maxRow } = await supabase.from('staff_card_checklist_items').select('sort').eq('checklist_id', req.params.id).order('sort', { ascending: false }).limit(1).maybeSingle();
    let sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const rows = texts.map(t => ({ checklist_id: req.params.id, text: t, done: false, sort: (sort += 1000) - 1000 }));
    const { data, error } = await supabase.from('staff_card_checklist_items').insert(rows).select('id');
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true, ids: (data ?? []).map((r: { id: string }) => r.id) });
  });

  app.patch('/kviz/api/tasks/items/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const { data: item } = await supabase.from('staff_card_checklist_items').select('checklist_id').eq('id', req.params.id).maybeSingle();
    const checklistId = (item as Record<string, unknown> | null)?.checklist_id as string | null;
    if (!checklistId) return res.status(404).json({ error: 'not found' });
    const { data: cl } = await supabase.from('staff_card_checklists').select('card_id').eq('id', checklistId).maybeSingle();
    const cardId = (cl as Record<string, unknown> | null)?.card_id as string | null;
    if (!cardId) return res.status(404).json({ error: 'not found' });
    const acc = await getCardForAccess(cardId, branchId);
    if (!acc || !canSeeCard(session, acc.card as any, acc.boardMemberIds))
      return res.status(403).json({ error: 'forbidden' });
    const { text: pText, done: pDone, assignee_id, due_at, sort } = req.body as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (pText !== undefined) patch.text = pText;
    if (pDone !== undefined) patch.done = pDone;
    if (assignee_id !== undefined) patch.assignee_id = assignee_id;
    if (due_at !== undefined) patch.due_at = due_at;
    if (sort !== undefined) patch.sort = sort;
    await supabase.from('staff_card_checklist_items').update(patch).eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/items/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const { data: item } = await supabase.from('staff_card_checklist_items').select('checklist_id').eq('id', req.params.id).maybeSingle();
    const checklistId = (item as Record<string, unknown> | null)?.checklist_id as string | null;
    if (!checklistId) return res.status(404).json({ error: 'not found' });
    const { data: cl } = await supabase.from('staff_card_checklists').select('card_id').eq('id', checklistId).maybeSingle();
    const cardId = (cl as Record<string, unknown> | null)?.card_id as string | null;
    if (!cardId) return res.status(404).json({ error: 'not found' });
    const acc = await getCardForAccess(cardId, branchId);
    if (!acc || !canEditCard(session, acc.card as any))
      return res.status(403).json({ error: 'forbidden' });
    await supabase.from('staff_card_checklist_items').delete().eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Files ────────────────────────────────────────────────────────────────────

  const ALLOWED_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'docx', 'xlsx', 'txt'];

  app.post('/kviz/api/tasks/cards/:id/files', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!req.file) return res.status(400).json({ error: 'Файл не прикреплён' });

    const branchId = getActiveBranchId(session);
    const { data: card } = await supabase.from('staff_cards')
      .select('created_by,assignee_ids,watcher_ids,files').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });

    const c = card as Record<string, unknown>;
    if (!canEditCard(session, c as any))
      return res.status(403).json({ error: 'forbidden' });

    const { originalname, mimetype, buffer } = req.file;
    const ext = (originalname.split('.').pop() ?? 'bin').toLowerCase();
    if (!ALLOWED_EXTS.includes(ext)) return res.status(400).json({ error: `Разрешены: ${ALLOWED_EXTS.join(', ')}` });

    const fileName = `${randomUUID()}.${ext}`;
    const path = `tasks/${req.params.id}/${fileName}`;

    const { error: uploadErr } = await supabase.storage.from('task-files').upload(path, buffer, { contentType: mimetype });
    if (uploadErr) {
      const msg = uploadErr.message.includes('Bucket') || uploadErr.message.includes('not found')
        ? 'Создайте bucket task-files в Supabase Storage (private)'
        : uploadErr.message;
      return res.status(500).json({ error: msg });
    }

    // Re-read files list to avoid overwriting concurrent uploads (read-modify-write race)
    const { data: fresh } = await supabase.from('staff_cards').select('files').eq('id', req.params.id).maybeSingle();
    const existing = ((fresh as Record<string, unknown> | null)?.files as Record<string, unknown>[] | null) ?? [];
    const fileEntry = { path, name: originalname, mime: mimetype, size: buffer.length, by: session.id, at: new Date().toISOString() };
    const newFiles = [...existing, fileEntry];
    await supabase.from('staff_cards').update({ files: newFiles }).eq('id', req.params.id);

    await supabase.from('staff_card_events').insert({
      card_id: req.params.id, kind: 'attachment',
      user_id: session.id, user_name: session.display_name ?? session.login,
      text: originalname, data: { path },
    });

    emitLive({ topic: 'tasks' });
    res.json({ ok: true, file: fileEntry });
  });

  app.get('/kviz/api/tasks/cards/:id/files/:fname', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const { data: card } = await supabase.from('staff_cards')
      .select('created_by,assignee_ids,watcher_ids,column_id,files').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });

    const c = card as Record<string, unknown>;
    // board membership lookup for canSeeCard
    const { data: colR } = await supabase.from('staff_board_columns').select('board_id').eq('id', c.column_id as string).maybeSingle();
    const brdId2 = (colR as Record<string, unknown> | null)?.board_id as string | null;
    let brdMembers: string[] | undefined;
    if (brdId2) {
      const { data: brdR } = await supabase.from('staff_boards').select('member_ids').eq('id', brdId2).maybeSingle();
      brdMembers = (brdR as Record<string, unknown> | null)?.member_ids as string[] | undefined;
    }
    if (!canSeeCard(session, c as any, brdMembers))
      return res.status(403).json({ error: 'forbidden' });

    const expectedPath = `tasks/${req.params.id}/${req.params.fname}`;
    const files = (c.files as Record<string, unknown>[] | null) ?? [];
    const fileEntry = files.find(f => f.path === expectedPath);
    if (!fileEntry) return res.status(403).json({ error: 'forbidden' });

    const { data, error } = await supabase.storage.from('task-files').createSignedUrl(expectedPath, 3600);
    if (error || !data?.signedUrl) return res.status(500).json({ error: error?.message ?? 'sign failed' });

    res.json({ url: data.signedUrl });
  });

  app.delete('/kviz/api/tasks/cards/:id/files/:fname', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const { data: card } = await supabase.from('staff_cards')
      .select('created_by,assignee_ids,files').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });

    const c = card as Record<string, unknown>;
    if (!canEditCard(session, c as any))
      return res.status(403).json({ error: 'forbidden' });

    const expectedPath = `tasks/${req.params.id}/${req.params.fname}`;
    const files = (c.files as Record<string, unknown>[] | null) ?? [];
    const fileEntry = files.find(f => f.path === expectedPath);
    if (!fileEntry) return res.status(404).json({ error: 'not found' });

    await supabase.storage.from('task-files').remove([expectedPath]);
    const newFiles = files.filter(f => f.path !== expectedPath);
    await supabase.from('staff_cards').update({ files: newFiles }).eq('id', req.params.id);

    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Badge / My-counts ────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/badge', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    res.json({ count: await countMyActiveTasks(session.id, branchId) });
  });

  app.get('/kviz/api/tasks/my-counts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const seeAll = canSeeAll(session);
    const today = almatyNow();
    const todayS = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
    const tbl = () => supabase.from('staff_cards').select('id', { count: 'exact', head: true })
      .eq('branch_id', branchId).eq('is_archived', false).eq('is_done', false).neq('is_template', true);
    const [assignedCards, created, watching, all, overdue] = await Promise.all([
      supabase.from('staff_cards').select('id, assignee_ids')
        .eq('branch_id', branchId).eq('is_archived', false).eq('is_done', false).neq('is_template', true)
        .contains('assignee_ids', [session.id]).limit(500),
      tbl().eq('created_by', session.id),
      tbl().contains('watcher_ids', [session.id]),
      seeAll ? tbl() : Promise.resolve({ count: 0 }),
      tbl().contains('assignee_ids', [session.id]).lt('due_at', todayS),
    ]);
    const cards = (assignedCards.data || []) as { assignee_ids: string[] }[];
    const doing   = cards.filter(c => c.assignee_ids?.[0] === session.id).length;
    const helping = cards.filter(c => c.assignee_ids?.[0] !== session.id).length;
    res.json({ assigned: cards.length, doing, helping, created: created.count ?? 0, watching: watching.count ?? 0, all: (all as { count: number }).count ?? 0, overdue: overdue.count ?? 0 });
  });

  // ── Settings: staff list (for assignee picker) ───────────────────────────────

  app.get('/kviz/api/tasks/staff', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data, error } = await supabase.from('app_users').select('id, display_name, login').eq('is_active', true).order('display_name');
    if (error) return res.status(500).json({ error: error.message });
    res.json({ staff: data ?? [] });
  });
}

// ── Badge count for shell ─────────────────────────────────────────────────────
export async function getTasksBadge(userId: string, branchId: string = FIRST_BRANCH_ID): Promise<number> {
  return countMyActiveTasks(userId, branchId);
}
