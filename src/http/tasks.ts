import { Application } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { emitLive } from '../core/liveBus';
import { notify } from '../lib/notify';
import { almatyNow } from '../core/almatyNow';
import { getActiveBranchId, FIRST_BRANCH_ID } from '../core/branch';
import { closeDeviceLabelByTaskCard } from '../core/deviceService';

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

export function mountTasksRoutes(app: Application): void {
  // ── Boards ───────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/boards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSQL198())) {
      return res.json({ boards: [{ id: 'default', name: 'Основная', background: null, member_ids: [] }] });
    }
    const { data, error } = await supabase.from('staff_boards')
      .select('id,name,background,member_ids').eq('is_archived', false).order('created_at');
    if (error) return res.status(500).json({ error: error.message });
    const isSupervisor = session.role === 'admin' || can(session, 'tasks.boards', 'view');
    const boards = (data ?? []).filter((b: Record<string, unknown>) =>
      isSupervisor || !(b.member_ids as string[])?.length || (b.member_ids as string[]).includes(session.id)
    );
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
    const mode = String(req.query.mode ?? 'assigned');
    const q_text = req.query.q ? String(req.query.q) : null;
    const q_label = req.query.label ? String(req.query.label) : null;
    const q_assignee = req.query.assignee ? String(req.query.assignee) : null;
    const q_overdue = req.query.overdue === '1';
    const q_done = req.query.done === '1';
    const q_board_id = req.query.board_id ? String(req.query.board_id) : null;

    const sql198 = await checkSQL198();
    let colsQ = supabase.from('staff_board_columns').select('id,name,color,sort,is_done,is_collapsed_default').eq('is_archived', false).order('sort');
    if (sql198 && q_board_id && q_board_id !== 'default') colsQ = (colsQ as any).eq('board_id', q_board_id);

    const [colsRes, labelsRes] = await Promise.all([
      colsQ,
      supabase.from('staff_card_labels').select('id,name,color,sort').eq('is_archived', false).order('sort'),
    ]);

    const sql165 = await checkSQL165();

    const baseSelect = 'id,column_id,title,sort,created_by,assignee_ids,watcher_ids,label_ids,due_at,is_done,done_at,is_archived,client_id,lead_id,source,files,priority';
    let cardQ = supabase.from('staff_cards')
      .select(sql165 ? baseSelect + ',start_at' : baseSelect)
      .eq('branch_id', branchId)
      .eq('is_archived', false);
    if (sql165) cardQ = (cardQ as any).neq('is_template', true);

    if (mode === 'assigned') {
      cardQ = cardQ.contains('assignee_ids', [session.id]);
    } else if (mode === 'created') {
      cardQ = cardQ.eq('created_by', session.id);
    } else if (mode === 'watching') {
      cardQ = cardQ.contains('watcher_ids', [session.id]);
    } else if (mode === 'all') {
      if (!seeAll) cardQ = cardQ.or(participantFilter(session.id));
    } else {
      if (!seeAll) cardQ = cardQ.or(participantFilter(session.id));
    }

    if (!q_done) cardQ = cardQ.eq('is_done', false);
    if (q_overdue) cardQ = cardQ.lt('due_at', todayStr()).not('due_at', 'is', null);
    if (q_text) cardQ = cardQ.ilike('title', `%${q_text}%`);
    if (q_label) cardQ = cardQ.contains('label_ids', [q_label]);
    if (q_assignee) cardQ = cardQ.contains('assignee_ids', [q_assignee]);

    const { data: cardsRaw, error: cardsErr } = await cardQ.order('sort', { ascending: true });
    if (cardsErr) return res.status(500).json({ error: cardsErr.message });
    const cards = (cardsRaw ?? []) as unknown as Record<string, unknown>[];

    // Group cards by column_id
    const grouped: Record<string, typeof cards> = {};
    for (const c of cards) {
      const colId = c.column_id as string;
      if (!grouped[colId]) grouped[colId] = [];
      grouped[colId]!.push(c);
    }

    const baseCountQ = () => supabase.from('staff_cards').select('id', { count: 'exact', head: true })
      .eq('branch_id', branchId).eq('is_archived', false).eq('is_done', false);
    const noTmpl = (q: any) => sql165 ? q.neq('is_template', true) : q;

    const [assigned, created, watching, all, overdue] = await Promise.all([
      noTmpl(baseCountQ()).contains('assignee_ids', [session.id]),
      noTmpl(baseCountQ()).eq('created_by', session.id),
      noTmpl(baseCountQ()).contains('watcher_ids', [session.id]),
      seeAll ? noTmpl(baseCountQ()) : Promise.resolve({ count: null }),
      noTmpl(baseCountQ()).contains('assignee_ids', [session.id]).lt('due_at', todayStr()).not('due_at', 'is', null),
    ]);

    res.json({
      columns: (colsRes.data ?? []).map(c => ({ ...c, title: c.name })),
      labels: (labelsRes.data ?? []).map(l => ({ ...l, title: l.name })),
      cards: grouped,
      counts: { assigned: assigned.count ?? 0, created: created.count ?? 0, watching: watching.count ?? 0, all: all.count ?? 0, overdue: overdue.count ?? 0 },
    });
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
      const { data: firstCol } = await supabase.from('staff_board_columns').select('id').eq('is_archived', false).order('sort').limit(1).maybeSingle();
      targetColId = (firstCol as Record<string, unknown> | null)?.id as string ?? null;
    }
    if (!targetColId) return res.status(500).json({ error: 'no columns' });

    const { data: maxRow } = await supabase.from('staff_cards').select('sort').eq('column_id', targetColId).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;
    const assignees = (assigneeOverride as string[] | null) ?? (t.assignee_ids as string[] ?? []);

    const { data: newCard, error: newCardErr } = await supabase.from('staff_cards').insert({
      column_id: targetColId,
      title: t.title as string,
      description: t.description as string | null,
      sort, created_by: session.id, branch_id: branchId,
      assignee_ids: assignees, watcher_ids: [],
      label_ids: t.label_ids as string[] ?? [],
      source: 'template',
    }).select('id').single();
    if (newCardErr || !newCard) return res.status(500).json({ error: 'create failed' });

    // Copy checklists with items (reset is_done)
    const { data: checklists } = await supabase.from('staff_card_checklists').select('id,title,sort').eq('card_id', t.id as string).order('sort');
    for (const cl of checklists ?? []) {
      const { data: newCl } = await supabase.from('staff_card_checklists').insert({ card_id: newCard.id, title: cl.title, sort: cl.sort }).select('id').single();
      if (!newCl) continue;
      const { data: items } = await supabase.from('staff_card_checklist_items').select('text,sort').eq('checklist_id', cl.id).order('sort');
      for (const item of items ?? []) {
        await supabase.from('staff_card_checklist_items').insert({ checklist_id: newCl.id, text: (item as Record<string, unknown>).text, done: false, sort: item.sort });
      }
    }

    const toNotify = assignees.filter((id: string) => id !== session.id);
    if (toNotify.length) {
      await notify(toNotify, { kind: 'task_assigned', title: 'Вам назначена задача', body: t.title as string, link: `#tasks/${newCard.id}` });
    }

    emitLive({ topic: 'tasks' });
    res.json({ id: newCard.id });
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

    const { data: firstCol } = await supabase.from('staff_board_columns').select('id').eq('is_archived', false).order('sort').limit(1).maybeSingle();
    if (!firstCol) return res.status(500).json({ error: 'no columns' });

    const { data: tmpl, error: tmplErr } = await supabase.from('staff_cards').insert({
      column_id: (firstCol as Record<string, unknown>).id,
      title: c.title as string,
      description: c.description as string | null,
      label_ids: c.label_ids as string[] ?? [],
      assignee_ids: c.assignee_ids as string[] ?? [],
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
    const { column_id, title, description, assignee_ids, watcher_ids, label_ids, due_at, start_at, client_id, lead_id, priority } =
      req.body as Record<string, unknown>;

    if (!column_id || !title) return res.status(400).json({ error: 'column_id and title required' });

    const sql165 = await checkSQL165();
    const { data: maxRow } = await supabase.from('staff_cards').select('sort')
      .eq('column_id', String(column_id)).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;

    const insertData: Record<string, unknown> = {
      column_id, title: String(title).trim(), description: description ?? null,
      sort, created_by: session.id, branch_id: branchId,
      assignee_ids: (assignee_ids as string[]) ?? [], watcher_ids: (watcher_ids as string[]) ?? [],
      label_ids: (label_ids as string[]) ?? [], due_at: due_at ?? null,
      client_id: client_id ?? null, lead_id: lead_id ?? null, source: 'manual',
      priority: (priority as string) ?? 'low',
    };
    if (sql165) insertData.start_at = start_at ?? null;

    const { data, error } = await supabase.from('staff_cards').insert(insertData).select('id').single();
    if (error) return res.status(500).json({ error: error.message });

    await supabase.from('staff_card_events').insert({
      card_id: data.id, kind: 'created',
      user_id: session.id, user_name: session.display_name ?? session.login, text: null,
    });

    const toNotify = ((assignee_ids as string[]) ?? []).filter(id => id !== session.id);
    if (toNotify.length) {
      await notify(toNotify, { kind: 'task_assigned', title: 'Вам назначена задача', body: String(title), link: `#tasks/${data.id}` });
    }

    emitLive({ topic: 'tasks' });
    res.json({ id: data.id });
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
    const seeAll = canSeeAll(session);
    if (!seeAll) {
      const isParticipant = c.created_by === session.id ||
        ((c.assignee_ids as string[]) ?? []).includes(session.id) ||
        ((c.watcher_ids as string[]) ?? []).includes(session.id);
      if (!isParticipant) return res.status(403).json({ error: 'forbidden' });
    }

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
    const { data: card } = await supabase.from('staff_cards').select('created_by,assignee_ids,watcher_ids,due_at,is_archived').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });
    const c = card as Record<string, unknown>;
    const seeAll = canSeeAll(session);
    if (!seeAll) {
      const canEdit = c.created_by === session.id || ((c.assignee_ids as string[]) ?? []).includes(session.id);
      if (!canEdit && session.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
    }

    const sql165 = await checkSQL165();
    const patch = req.body as Record<string, unknown>;
    const baseAllowed = ['title', 'description', 'assignee_ids', 'watcher_ids', 'label_ids', 'due_at', 'is_done', 'done_at', 'client_id', 'lead_id', 'column_id', 'sort', 'files', 'priority', 'is_archived'];
    const sql165Allowed = ['start_at', 'remind_before_min', 'repeat_rule', 'is_template', 'template_name', 'next_run_at', 'archived_at', 'reminded_at'];
    const allowed = sql165 ? [...baseAllowed, ...sql165Allowed] : baseAllowed;
    const safe: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) safe[k] = patch[k];

    if (safe.is_done !== undefined) {
      safe.done_at = safe.is_done ? new Date().toISOString() : null;
      if (safe.is_done) {
        const { data: fullCard } = await supabase.from('staff_cards').select('created_by,title').eq('id', req.params.id).maybeSingle();
        const fc = fullCard as Record<string, unknown>;
        if (fc?.created_by && fc.created_by !== session.id) {
          await notify([String(fc.created_by)], { kind: 'task_done', title: 'Задача выполнена', body: String(fc.title ?? ''), link: `#tasks/${req.params.id}` });
        }
        await supabase.from('staff_card_events').insert({
          card_id: req.params.id, kind: 'done',
          user_id: session.id, user_name: session.display_name ?? session.login, text: null,
        });
        // Close linked service label if any (bidirectional, SQL-208 guard)
        closeDeviceLabelByTaskCard(req.params.id, session.id, session.display_name).catch(() => {});
      }
    }

    // Reset reminder when due_at changes (only if column exists)
    if (sql165 && 'due_at' in safe && safe.due_at !== c.due_at) {
      safe.reminded_at = null;
    }

    // Set archived_at when archiving (only if column exists)
    if (sql165 && safe.is_archived === true && !c.is_archived) {
      safe.archived_at = new Date().toISOString();
      await supabase.from('staff_card_events').insert({
        card_id: req.params.id, kind: 'archived',
        user_id: session.id, user_name: session.display_name ?? session.login, text: null,
      });
    }

    if (safe.assignee_ids) {
      const prevIds = (c.assignee_ids as string[]) ?? [];
      const newIds = safe.assignee_ids as string[];
      const added = newIds.filter(id => !prevIds.includes(id) && id !== session.id);
      if (added.length) {
        const { data: fc2 } = await supabase.from('staff_cards').select('title').eq('id', req.params.id).maybeSingle();
        await notify(added, { kind: 'task_assigned', title: 'Вам назначена задача', body: String((fc2 as Record<string, unknown>)?.title ?? ''), link: `#tasks/${req.params.id}` });
      }
    }

    const { error } = await supabase.from('staff_cards').update(safe).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });

    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.patch('/kviz/api/tasks/cards/:id/move', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const branchId = getActiveBranchId(session);
    const { column_id, sort } = req.body as { column_id: string; sort: number };
    if (!column_id || sort == null) return res.status(400).json({ error: 'column_id and sort required' });

    const { data: before } = await supabase.from('staff_cards').select('column_id,title').eq('id', req.params.id).maybeSingle();
    const { error } = await supabase.from('staff_cards').update({ column_id, sort }).eq('id', req.params.id).eq('branch_id', branchId);
    if (error) return res.status(500).json({ error: error.message });

    if ((before as Record<string, unknown>)?.column_id !== column_id) {
      const { data: col } = await supabase.from('staff_board_columns').select('name').eq('id', column_id).maybeSingle();
      await supabase.from('staff_card_events').insert({
        card_id: req.params.id, kind: 'moved',
        user_id: session.id, user_name: session.display_name ?? session.login,
        text: null, data: { to_column: (col as Record<string, unknown>)?.name ?? column_id },
      });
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
    const { data } = await supabase.from('staff_cards').select('watcher_ids').eq('id', req.params.id).maybeSingle();
    const ids: string[] = Array.from(new Set([...((data as Record<string, unknown>)?.watcher_ids as string[] ?? []), session.id]));
    await supabase.from('staff_cards').update({ watcher_ids: ids }).eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/cards/:id/watch', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data } = await supabase.from('staff_cards').select('watcher_ids').eq('id', req.params.id).maybeSingle();
    const ids = ((data as Record<string, unknown>)?.watcher_ids as string[] ?? []).filter(id => id !== session.id);
    await supabase.from('staff_cards').update({ watcher_ids: ids }).eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Events / comments ────────────────────────────────────────────────────────

  app.post('/kviz/api/tasks/cards/:id/events', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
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
    await supabase.from('staff_card_checklist_items').delete().eq('checklist_id', req.params.id);
    await supabase.from('staff_card_checklists').delete().eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.post('/kviz/api/tasks/checklists/:id/items', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { text: itemText } = req.body as { text: string };
    if (!itemText?.trim()) return res.status(400).json({ error: 'text required' });
    const { data: maxRow } = await supabase.from('staff_card_checklist_items').select('sort').eq('checklist_id', req.params.id).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const { data, error } = await supabase.from('staff_card_checklist_items').insert({
      checklist_id: req.params.id, text: itemText.trim(), done: false, sort,
    }).select('id').single();
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ ok: true, id: data.id });
  });

  app.patch('/kviz/api/tasks/items/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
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
    await supabase.from('staff_card_checklist_items').delete().eq('id', req.params.id);
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  // ── Badge / My-counts ────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/badge', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const branchId = getActiveBranchId(session);
    const today = todayStr();
    const { count } = await supabase.from('staff_cards').select('id', { count: 'exact', head: true })
      .eq('branch_id', branchId).eq('is_archived', false).eq('is_done', false).neq('is_template', true)
      .contains('assignee_ids', [session.id])
      .or(`due_at.lte.${today},due_at.is.null`);
    res.json({ count: count ?? 0 });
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
export async function getTasksBadge(userId: string): Promise<number> {
  const today = almatyNow();
  const todayS = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
  const { count } = await supabase.from('staff_cards').select('id', { count: 'exact', head: true })
    .eq('branch_id', FIRST_BRANCH_ID /* ASTANA-ONLY */).eq('is_archived', false).eq('is_done', false).neq('is_template', true)
    .contains('assignee_ids', [userId])
    .lte('due_at', todayS).not('due_at', 'is', null);
  return count ?? 0;
}
