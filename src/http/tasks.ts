import { Application } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { emitLive } from '../core/liveBus';
import { notify } from '../lib/notify';
import { almatyNow } from '../core/almatyNow';

const BRANCH_ID = '00000000-0000-0000-0000-000000000001';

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
  // ── Columns ─────────────────────────────────────────────────────────────────

  app.get('/kviz/api/tasks/columns', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data, error } = await supabase.from('staff_board_columns')
      .select('id, name, color, sort, is_done, is_collapsed_default, is_archived')
      .eq('is_archived', false)
      .order('sort', { ascending: true });
    if (error) return res.status(500).json({ error: error.message });
    res.json({ columns: data ?? [] });
  });

  app.post('/kviz/api/tasks/columns', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.columns', 'edit'))
      return res.status(403).json({ error: 'forbidden' });
    const { name, color } = req.body as { name: string; color?: string };
    if (!name?.trim()) return res.status(400).json({ error: 'name required' });
    const { data: maxRow } = await supabase.from('staff_board_columns').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const { data, error } = await supabase.from('staff_board_columns').insert({ name: name.trim(), color: color ?? null, sort }).select().single();
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ column: data });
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
    res.json({ labels: data ?? [] });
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
    res.json({ label: data });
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

  // ── Board (columns + cards) ──────────────────────────────────────────────────

  app.get('/kviz/api/tasks/board', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.cards', 'view'))
      return res.status(403).json({ error: 'forbidden' });

    const seeAll = canSeeAll(session);
    const mode = String(req.query.mode ?? 'assigned'); // assigned|created|watching|all
    const q_text = req.query.q ? String(req.query.q) : null;
    const q_label = req.query.label ? String(req.query.label) : null;
    const q_assignee = req.query.assignee ? String(req.query.assignee) : null;
    const q_overdue = req.query.overdue === '1';
    const q_done = req.query.done === '1';

    const [colsRes, labelsRes] = await Promise.all([
      supabase.from('staff_board_columns').select('id,name,color,sort,is_done,is_collapsed_default').eq('is_archived', false).order('sort'),
      supabase.from('staff_card_labels').select('id,name,color,sort').eq('is_archived', false).order('sort'),
    ]);

    let cardQ = supabase.from('staff_cards')
      .select('id,column_id,title,description,sort,created_by,assignee_ids,watcher_ids,label_ids,due_at,is_done,done_at,is_archived,client_id,lead_id,source,files,start_at')
      .eq('branch_id', BRANCH_ID)
      .eq('is_archived', false);

    // Filter by mode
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

    // Additional filters
    if (!q_done) cardQ = cardQ.eq('is_done', false);
    if (q_overdue) cardQ = cardQ.lt('due_at', todayStr()).not('due_at', 'is', null);
    if (q_text) cardQ = cardQ.ilike('title', `%${q_text}%`);
    if (q_label) cardQ = cardQ.contains('label_ids', [q_label]);
    if (q_assignee) cardQ = cardQ.contains('assignee_ids', [q_assignee]);

    const { data: cards, error: cardsErr } = await cardQ.order('sort', { ascending: true });
    if (cardsErr) return res.status(500).json({ error: cardsErr.message });

    // Count per mode (for mode bar)
    const countsQ = seeAll ? {} : { or: participantFilter(session.id) };
    const [assigned, created, watching, all] = await Promise.all([
      supabase.from('staff_cards').select('id', { count: 'exact', head: true })
        .eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
        .contains('assignee_ids', [session.id]),
      supabase.from('staff_cards').select('id', { count: 'exact', head: true })
        .eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
        .eq('created_by', session.id),
      supabase.from('staff_cards').select('id', { count: 'exact', head: true })
        .eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
        .contains('watcher_ids', [session.id]),
      seeAll
        ? supabase.from('staff_cards').select('id', { count: 'exact', head: true }).eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
        : Promise.resolve({ count: null }),
    ]);

    res.json({
      columns: colsRes.data ?? [],
      labels: labelsRes.data ?? [],
      cards: cards ?? [],
      counts: { assigned: assigned.count ?? 0, created: created.count ?? 0, watching: watching.count ?? 0, all: all.count ?? 0 },
    });
  });

  // ── Cards CRUD ───────────────────────────────────────────────────────────────

  app.post('/kviz/api/tasks/cards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (session.role !== 'admin' && !can(session, 'tasks.cards', 'edit'))
      return res.status(403).json({ error: 'forbidden' });

    const { column_id, title, description, assignee_ids, watcher_ids, label_ids, due_at, start_at, client_id, lead_id } =
      req.body as Record<string, unknown>;

    if (!column_id || !title) return res.status(400).json({ error: 'column_id and title required' });

    const { data: maxRow } = await supabase.from('staff_cards').select('sort')
      .eq('column_id', String(column_id)).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;

    const { data, error } = await supabase.from('staff_cards').insert({
      column_id, title: String(title).trim(), description: description ?? null,
      sort, created_by: session.id, branch_id: BRANCH_ID,
      assignee_ids: (assignee_ids as string[]) ?? [], watcher_ids: (watcher_ids as string[]) ?? [],
      label_ids: (label_ids as string[]) ?? [], due_at: due_at ?? null, start_at: start_at ?? null,
      client_id: client_id ?? null, lead_id: lead_id ?? null, source: 'manual',
    }).select('id').single();
    if (error) return res.status(500).json({ error: error.message });

    // Log event
    await supabase.from('staff_card_events').insert({
      card_id: data.id, kind: 'created', author_id: session.id,
      author_name: session.display_name ?? session.login, meta: {},
    });

    // Notify assignees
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

    const { data: card, error } = await supabase.from('staff_cards')
      .select('*')
      .eq('id', req.params.id).eq('branch_id', BRANCH_ID).maybeSingle();
    if (error || !card) return res.status(404).json({ error: 'not found' });

    // Check participant access
    const c = card as Record<string, unknown>;
    const seeAll = canSeeAll(session);
    if (!seeAll) {
      const isParticipant = c.created_by === session.id ||
        ((c.assignee_ids as string[]) ?? []).includes(session.id) ||
        ((c.watcher_ids as string[]) ?? []).includes(session.id);
      if (!isParticipant) return res.status(403).json({ error: 'forbidden' });
    }

    const [{ data: checklists }, { data: items }, { data: events }] = await Promise.all([
      supabase.from('staff_card_checklists').select('id,title,sort').eq('card_id', req.params.id).order('sort'),
      supabase.from('staff_card_checklist_items').select('id,checklist_id,text,done,assignee_id,due_at,sort').in(
        'checklist_id',
        (await supabase.from('staff_card_checklists').select('id').eq('card_id', req.params.id)).data?.map((r: Record<string, unknown>) => r.id as string) ?? []
      ).order('sort'),
      supabase.from('staff_card_events').select('id,kind,text,author_id,author_name,meta,created_at').eq('card_id', req.params.id).order('created_at'),
    ]);

    res.json({ card, checklists: checklists ?? [], items: items ?? [], events: events ?? [] });
  });

  app.patch('/kviz/api/tasks/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const { data: card } = await supabase.from('staff_cards').select('created_by,assignee_ids,watcher_ids').eq('id', req.params.id).eq('branch_id', BRANCH_ID).maybeSingle();
    if (!card) return res.status(404).json({ error: 'not found' });
    const c = card as Record<string, unknown>;
    const seeAll = canSeeAll(session);
    if (!seeAll) {
      const canEdit = c.created_by === session.id || ((c.assignee_ids as string[]) ?? []).includes(session.id);
      if (!canEdit && session.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
    }

    const patch = req.body as Record<string, unknown>;
    const allowed = ['title','description','assignee_ids','watcher_ids','label_ids','due_at','start_at','remind_before_min','is_done','done_at','repeat','client_id','lead_id','column_id','sort','files'];
    const safe: Record<string, unknown> = {};
    for (const k of allowed) if (k in patch) safe[k] = patch[k];

    if (safe.is_done !== undefined) {
      safe.done_at = safe.is_done ? new Date().toISOString() : null;
      if (safe.is_done) {
        // Notify creator
        const { data: fullCard } = await supabase.from('staff_cards').select('created_by,title').eq('id', req.params.id).maybeSingle();
        const fc = fullCard as Record<string, unknown>;
        if (fc?.created_by && fc.created_by !== session.id) {
          await notify([String(fc.created_by)], { kind: 'task_done', title: 'Задача выполнена', body: String(fc.title ?? ''), link: `#tasks/${req.params.id}` });
        }
        await supabase.from('staff_card_events').insert({
          card_id: req.params.id, kind: 'done', author_id: session.id,
          author_name: session.display_name ?? session.login, meta: {},
        });
      }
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

    const { column_id, sort } = req.body as { column_id: string; sort: number };
    if (!column_id || sort == null) return res.status(400).json({ error: 'column_id and sort required' });

    const { data: before } = await supabase.from('staff_cards').select('column_id,title').eq('id', req.params.id).maybeSingle();
    const { error } = await supabase.from('staff_cards').update({ column_id, sort }).eq('id', req.params.id).eq('branch_id', BRANCH_ID);
    if (error) return res.status(500).json({ error: error.message });

    if ((before as Record<string, unknown>)?.column_id !== column_id) {
      const { data: col } = await supabase.from('staff_board_columns').select('name').eq('id', column_id).maybeSingle();
      await supabase.from('staff_card_events').insert({
        card_id: req.params.id, kind: 'moved', author_id: session.id,
        author_name: session.display_name ?? session.login,
        meta: { to_column: (col as Record<string, unknown>)?.name ?? column_id },
      });
    }
    emitLive({ topic: 'tasks' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/tasks/cards/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const canDelete = session.role === 'admin' || can(session, 'tasks.cards.delete', 'edit');
    if (!canDelete) return res.status(403).json({ error: 'forbidden' });

    const { error } = await supabase.from('staff_cards').update({ is_archived: true }).eq('id', req.params.id).eq('branch_id', BRANCH_ID);
    if (error) return res.status(500).json({ error: error.message });

    await supabase.from('staff_card_events').insert({
      card_id: req.params.id, kind: 'archived', author_id: session.id,
      author_name: session.display_name ?? session.login, meta: {},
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
    const { text } = req.body as { text: string };
    if (!text?.trim()) return res.status(400).json({ error: 'text required' });

    const { data, error } = await supabase.from('staff_card_events').insert({
      card_id: req.params.id, kind: 'comment', text: text.trim(),
      author_id: session.id, author_name: session.display_name ?? session.login, meta: {},
    }).select('id,created_at').single();
    if (error) return res.status(500).json({ error: error.message });

    // Notify card participants
    const { data: card } = await supabase.from('staff_cards').select('created_by,assignee_ids,watcher_ids,title').eq('id', req.params.id).maybeSingle();
    if (card) {
      const c = card as Record<string, unknown>;
      const all: string[] = Array.from(new Set([
        ...(c.assignee_ids as string[] ?? []),
        ...(c.watcher_ids as string[] ?? []),
        String(c.created_by ?? ''),
      ])).filter(id => id && id !== session.id);
      if (all.length) {
        await notify(all, { kind: 'task_comment', title: `Комментарий: ${String(c.title ?? '')}`, body: text.trim(), link: `#tasks/${req.params.id}` });
      }
    }

    emitLive({ topic: 'tasks' });
    res.json({ id: data.id, created_at: data.created_at });
  });

  app.delete('/kviz/api/tasks/events/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { data: ev } = await supabase.from('staff_card_events').select('author_id').eq('id', req.params.id).maybeSingle();
    const isOwn = (ev as Record<string, unknown>)?.author_id === session.id;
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
    res.json({ id: data.id });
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
    const { text } = req.body as { text: string };
    if (!text?.trim()) return res.status(400).json({ error: 'text required' });
    const { data: maxRow } = await supabase.from('staff_card_checklist_items').select('sort').eq('checklist_id', req.params.id).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 1000;
    const { data, error } = await supabase.from('staff_card_checklist_items').insert({
      checklist_id: req.params.id, text: text.trim(), done: false, sort,
    }).select('id').single();
    if (error) return res.status(500).json({ error: error.message });
    emitLive({ topic: 'tasks' });
    res.json({ id: data.id });
  });

  app.patch('/kviz/api/tasks/items/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const { text, done, assignee_id, due_at, sort } = req.body as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (text !== undefined) patch.text = text;
    if (done !== undefined) patch.done = done;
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
    const today = todayStr();
    const { count } = await supabase.from('staff_cards').select('id', { count: 'exact', head: true })
      .eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
      .contains('assignee_ids', [session.id])
      .or(`due_at.lte.${today},due_at.is.null`);
    res.json({ count: count ?? 0 });
  });

  app.get('/kviz/api/tasks/my-counts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    const seeAll = canSeeAll(session);
    const today = almatyNow();
    const todayS = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
    const [assigned, created, watching, all, overdue] = await Promise.all([
      supabase.from('staff_cards').select('id', { count: 'exact', head: true }).eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false).contains('assignee_ids', [session.id]),
      supabase.from('staff_cards').select('id', { count: 'exact', head: true }).eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false).eq('created_by', session.id),
      supabase.from('staff_cards').select('id', { count: 'exact', head: true }).eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false).contains('watcher_ids', [session.id]),
      seeAll
        ? supabase.from('staff_cards').select('id', { count: 'exact', head: true }).eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
        : Promise.resolve({ count: 0 }),
      supabase.from('staff_cards').select('id', { count: 'exact', head: true }).eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false).contains('assignee_ids', [session.id]).lt('due_at', todayS),
    ]);
    res.json({ assigned: assigned.count ?? 0, created: created.count ?? 0, watching: watching.count ?? 0, all: (all as { count: number }).count ?? 0, overdue: overdue.count ?? 0 });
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

// ── Badge count for shell (used in shell.ts) ─────────────────────────────────
export async function getTasksBadge(userId: string): Promise<number> {
  const today = almatyNow();
  const todayS = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
  const { count } = await supabase.from('staff_cards').select('id', { count: 'exact', head: true })
    .eq('branch_id', BRANCH_ID).eq('is_archived', false).eq('is_done', false)
    .contains('assignee_ids', [userId])
    .lte('due_at', todayS).not('due_at', 'is', null);
  return count ?? 0;
}
