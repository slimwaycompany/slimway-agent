import { supabase } from '../db/supabase';
import { emitLive } from '../core/liveBus';

export interface NotifyOpts {
  kind: string;
  title: string;
  body?: string;
  link?: string;
  entity_type?: string;
  entity_id?: string;
}

export async function notify(userIds: string[], opts: NotifyOpts): Promise<void> {
  if (!userIds.length) return;
  const rows = userIds.map(uid => ({
    user_id: uid,
    kind: opts.kind,
    title: opts.title,
    body: opts.body ?? null,
    link: opts.link ?? null,
    entity_type: opts.entity_type ?? null,
    entity_id: opts.entity_id ?? null,
  }));
  await supabase.from('app_notifications').insert(rows);
  emitLive({ topic: 'notify' });
}
