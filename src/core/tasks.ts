import { supabase } from '../db/supabase';
import { notify } from '../lib/notify';
import { FIRST_BRANCH_ID } from './branch';

type SessionLike = { id: string; role: string; perms?: Record<string, { level?: string; see_all?: boolean }> };

/** True if the user can see the card (is participant, board member, or has see_all perm). */
export function canSeeCard(session: SessionLike, card: { created_by?: string | null; assignee_ids?: string[]; watcher_ids?: string[] }, boardMemberIds?: string[]): boolean {
  if (session.role === 'admin') return true;
  if (session.perms?.['tasks.cards']?.see_all) return true;
  if (card.created_by === session.id) return true;
  if ((card.assignee_ids ?? []).includes(session.id)) return true;
  if ((card.watcher_ids ?? []).includes(session.id)) return true;
  if (boardMemberIds?.includes(session.id)) return true;
  return false;
}

/** True if the user can edit the card (is creator or assignee). */
export function canEditCard(session: SessionLike, card: { created_by?: string | null; assignee_ids?: string[] }): boolean {
  if (session.role === 'admin') return true;
  if (session.perms?.['tasks.cards']?.level === 'edit') return true;
  if (card.created_by === session.id) return true;
  if ((card.assignee_ids ?? []).includes(session.id)) return true;
  return false;
}

export interface CreateCardOpts {
  title: string;
  board_id?: string;
  column_id?: string;
  assignee_ids?: string[];
  watcher_ids?: string[];
  label_ids?: string[];
  due_at?: string | null;
  start_at?: string | null;
  client_id?: string | null;
  booking_id?: string | null;
  lead_id?: string | null;
  description?: string | null;
  source?: 'manual' | 'booking_move' | 'automation' | 'legacy_task' | 'process' | 'feed' | 'template' | 'repeat';
  branch_id?: string;
  created_by: string | null; // null = system
  created_by_name?: string | null;
  priority?: string;
}

/** Returns new card ID; throws on failure. */
export async function createCard(opts: CreateCardOpts): Promise<string> {
  const branchId = opts.branch_id ?? FIRST_BRANCH_ID;

  let column_id = opts.column_id;
  if (!column_id) {
    if (opts.board_id) {
      const { data: col } = await supabase.from('staff_board_columns')
        .select('id').eq('board_id', opts.board_id).eq('is_archived', false).eq('is_done', false)
        .order('sort').limit(1).maybeSingle();
      column_id = col?.id;
    } else {
      const { data: mainBoard } = await supabase.from('staff_boards')
        .select('id').eq('is_default', true).eq('is_archived', false).limit(1).maybeSingle();
      let colQ = supabase.from('staff_board_columns').select('id').eq('is_archived', false).eq('is_done', false).order('sort').limit(1);
      if (mainBoard?.id) colQ = (colQ as any).eq('board_id', mainBoard.id);
      const { data: col } = await colQ.maybeSingle();
      column_id = col?.id;
    }
  }
  if (!column_id) throw new Error('[createCard] нет доступных колонок');

  const { data: maxRow } = await supabase.from('staff_cards').select('sort')
    .eq('column_id', column_id).order('sort', { ascending: false }).limit(1).maybeSingle();
  const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;

  // If no assignees supplied (or empty array) and there is a real creator, auto-assign to creator
  const assignee_ids: string[] = (opts.assignee_ids && opts.assignee_ids.length > 0)
    ? opts.assignee_ids
    : (opts.created_by ? [opts.created_by] : []);

  const insertData: Record<string, unknown> = {
    column_id, title: opts.title, description: opts.description ?? null,
    sort, branch_id: branchId,
    assignee_ids, watcher_ids: opts.watcher_ids ?? [],
    label_ids: opts.label_ids ?? [], due_at: opts.due_at ?? null,
    start_at: opts.start_at ?? null,
    client_id: opts.client_id ?? null, booking_id: opts.booking_id ?? null,
    lead_id: opts.lead_id ?? null, source: opts.source ?? 'manual',
    priority: opts.priority ?? 'low',
    created_by_name: opts.created_by ? (opts.created_by_name ?? null) : (opts.created_by_name ?? 'Система'),
  };
  if (opts.created_by) insertData.created_by = opts.created_by;

  const { data, error } = await supabase.from('staff_cards').insert(insertData).select('id').single();
  if (error || !data) {
    const msg = error?.message ?? 'insert returned no data';
    console.error('[createCard]', msg);
    throw new Error(msg);
  }

  // fire event + notify without blocking the caller
  void supabase.from('staff_card_events').insert({
    card_id: data.id, kind: 'created',
    user_id: opts.created_by ?? null,
    user_name: opts.created_by ? (opts.created_by_name ?? null) : 'Система',
    text: null,
  });

  const toNotify = assignee_ids.filter(id => id !== opts.created_by);
  if (toNotify.length) {
    void notify(toNotify, { kind: 'task_assigned', title: 'Вам назначена задача', body: opts.title, link: `#tasks/${data.id}` });
  }

  return data.id;
}

/** Move card to column; syncs is_done/done_at/done_by; logs moved+done events. */
export async function moveCard(
  cardId: string,
  targetColumnId: string,
  sort: number,
  userId: string | null,
  userName: string | null,
): Promise<void> {
  const [cardRes, targetColRes] = await Promise.all([
    supabase.from('staff_cards').select('column_id,title,is_done,assignee_ids,created_by').eq('id', cardId).maybeSingle(),
    supabase.from('staff_board_columns').select('id,name,is_done').eq('id', targetColumnId).maybeSingle(),
  ]);

  const card = cardRes.data as Record<string, unknown> | null;
  const targetCol = targetColRes.data as Record<string, unknown> | null;
  if (!card || !targetCol) return;

  const prevColumnId = card.column_id as string;
  const targetIsDone = !!(targetCol.is_done);
  const wasInDoneCol = !!(card.is_done);

  const patch: Record<string, unknown> = { column_id: targetColumnId, sort };

  if (targetIsDone && !wasInDoneCol) {
    patch.is_done = true;
    patch.done_at = new Date().toISOString();
    patch.done_by = userId ?? null;
    if (card.created_by && card.created_by !== userId) {
      await notify([String(card.created_by)], {
        kind: 'task_done', title: 'Задача выполнена',
        body: String(card.title ?? ''), link: `#tasks/${cardId}`,
      });
    }
  } else if (!targetIsDone && wasInDoneCol) {
    patch.is_done = false;
    patch.done_at = null;
    patch.done_by = null;
  }

  const { error: updErr } = await supabase.from('staff_cards').update(patch).eq('id', cardId);
  if (updErr) throw new Error(updErr.message);

  if (prevColumnId !== targetColumnId) {
    await supabase.from('staff_card_events').insert({
      card_id: cardId, kind: targetIsDone && !wasInDoneCol ? 'done' : 'moved',
      user_id: userId ?? null, user_name: userName ?? null,
      text: null, data: { from_column: prevColumnId, to_column: targetCol.name ?? targetColumnId },
    });
  }
}

/** Count all incomplete tasks where userId is an assignee, by active branch. */
export async function countMyActiveTasks(userId: string, branchId: string): Promise<number> {
  const { count } = await supabase.from('staff_cards')
    .select('id', { count: 'exact', head: true })
    .eq('branch_id', branchId)
    .eq('is_archived', false)
    .eq('is_done', false)
    .neq('is_template', true)
    .contains('assignee_ids', [userId]);
  return count ?? 0;
}

export async function createTaskForBooking(args: {
  booking_id: string;
  client_id: string;
  user_id: string;
  due_date: string;
  reason: string;
  comment?: string;
}): Promise<string | null> {
  try {
    return await createCard({
      title: args.reason, description: args.comment ?? null,
      assignee_ids: [args.user_id], due_at: args.due_date,
      client_id: args.client_id, source: 'booking_move', created_by: args.user_id,
    });
  } catch (e) { console.error('[createTaskForBooking]', e); return null; }
}
