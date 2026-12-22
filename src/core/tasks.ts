import { supabase } from '../db/supabase';
import { notify } from '../lib/notify';
import { FIRST_BRANCH_ID } from './branch';

export interface CreateCardOpts {
  title: string;
  column_id?: string;
  assignee_ids?: string[];
  watcher_ids?: string[];
  label_ids?: string[];
  due_at?: string | null;
  client_id?: string | null;
  booking_id?: string | null;
  lead_id?: string | null;
  description?: string | null;
  source?: 'manual' | 'booking_move' | 'automation' | 'legacy_task' | 'process' | 'feed';
  branch_id?: string;
  created_by: string;
}

export async function createCard(opts: CreateCardOpts): Promise<string | null> {
  let column_id = opts.column_id;
  if (!column_id) {
    const { data: col } = await supabase
      .from('staff_board_columns')
      .select('id')
      .eq('is_archived', false)
      .order('sort', { ascending: true })
      .limit(1)
      .maybeSingle();
    column_id = col?.id;
  }
  if (!column_id) return null;

  const { data: maxRow } = await supabase
    .from('staff_cards')
    .select('sort')
    .eq('column_id', column_id)
    .order('sort', { ascending: false })
    .limit(1)
    .maybeSingle();
  const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;

  const { data, error } = await supabase.from('staff_cards').insert({
    column_id, title: opts.title, description: opts.description ?? null,
    sort, created_by: opts.created_by,
    assignee_ids: opts.assignee_ids ?? [], watcher_ids: opts.watcher_ids ?? [],
    label_ids: opts.label_ids ?? [], due_at: opts.due_at ?? null,
    client_id: opts.client_id ?? null, booking_id: opts.booking_id ?? null, lead_id: opts.lead_id ?? null,
    source: opts.source ?? 'manual', branch_id: opts.branch_id ?? FIRST_BRANCH_ID,
  }).select('id').single();
  if (error || !data) return null;

  const toNotify = (opts.assignee_ids ?? []).filter(id => id !== opts.created_by);
  if (toNotify.length) {
    await notify(toNotify, { kind: 'task_assigned', title: 'Вам назначена задача', body: opts.title, link: `#tasks/${data.id}` });
  }
  return data.id;
}

export async function createTaskForBooking(args: {
  booking_id: string;
  client_id: string;
  user_id: string;
  due_date: string;
  reason: string;
  comment?: string;
}): Promise<string | null> {
  return createCard({
    title: args.reason, description: args.comment ?? null,
    assignee_ids: [args.user_id], due_at: args.due_date,
    client_id: args.client_id, source: 'booking_move', created_by: args.user_id,
  });
}
