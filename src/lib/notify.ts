import { supabase } from '../db/supabase';
import { emitLive } from '../core/liveBus';

export interface NotifyOpts {
  kind: string;
  title: string;
  body?: string;
  link?: string;
  entity_type?: string;
  entity_id?: string;
  /** Dedup key base; per-user key = dedupe_key:userId (SQL-177: unique index on dedupe_key). */
  dedupe_key?: string;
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
    dedupe_key: opts.dedupe_key ? `${opts.dedupe_key}:${uid}` : null,
  }));
  let error: { code: string; message: string } | null = null;
  if (opts.dedupe_key) {
    ({ error } = await supabase.from('app_notifications').upsert(rows, { onConflict: 'dedupe_key', ignoreDuplicates: true }));
  } else {
    ({ error } = await supabase.from('app_notifications').insert(rows));
  }
  if (error) {
    console.error('[notify]', opts.kind, error.code, error.message);
    return;
  }
  emitLive({ topic: 'notify' });
  for (const uid of userIds) emitLive({ topic: 'sound', sound: 'notify', users: [uid] });
}
