import { supabase } from '../db/supabase';
import { notify } from '../lib/notify';
import { emitLive } from '../core/liveBus';

export interface RepeatRule {
  kind: 'daily' | 'weekly' | 'weekdays' | 'monthly' | 'every_n_days';
  days?: number[];       // 0=Sun..6=Sat for weekly
  day_of_month?: number; // for monthly
  interval?: number;     // for every_n_days
  until?: string | null; // ISO date
  // legacy format support
  freq?: string;
}

function utc5Day(d: Date): number { return new Date(d.getTime() + 5 * 3600_000).getUTCDay(); }
function utc5Date(d: Date): number { return new Date(d.getTime() + 5 * 3600_000).getUTCDate(); }

function normalizeRule(raw: RepeatRule): RepeatRule {
  // convert old {freq:'daily'|'weekly'|...} to new {kind:...}
  if (!raw.kind && raw.freq) {
    const freq = raw.freq.toLowerCase();
    if (freq === 'daily') return { ...raw, kind: 'daily' };
    if (freq === 'weekly') return { ...raw, kind: 'weekly' };
    if (freq === 'weekdays') return { ...raw, kind: 'weekdays' };
    if (freq === 'monthly') return { ...raw, kind: 'monthly' };
    if (freq.startsWith('every')) return { ...raw, kind: 'every_n_days' };
  }
  return raw;
}

export function nextRunAt(rule: RepeatRule, fromDate: Date): Date | null {
  const r = normalizeRule(rule);
  if (!r.kind) return null;
  const d = new Date(fromDate);
  if (r.until) {
    const until = new Date(r.until);
    if (d >= until) return null;
  }
  let candidate: Date;
  switch (r.kind) {
    case 'daily':
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      break;
    case 'weekly': {
      const targetDays = r.days?.length ? r.days : [1];
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      for (let i = 0; i < 8; i++) {
        if (targetDays.includes(utc5Day(candidate))) break;
        candidate.setUTCDate(candidate.getUTCDate() + 1);
      }
      break;
    }
    case 'weekdays':
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      while ([0, 6].includes(utc5Day(candidate))) candidate.setUTCDate(candidate.getUTCDate() + 1);
      break;
    case 'monthly': {
      const dom = r.day_of_month ?? utc5Date(d);
      candidate = new Date(d);
      candidate.setUTCMonth(candidate.getUTCMonth() + 1);
      candidate.setUTCDate(Math.min(dom, new Date(candidate.getUTCFullYear(), candidate.getUTCMonth() + 1, 0).getUTCDate()));
      break;
    }
    case 'every_n_days': {
      const interval = Math.max(1, r.interval ?? 1);
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + interval);
      break;
    }
    default:
      return null;
  }
  if (r.until && candidate >= new Date(r.until)) return null;
  // Set to 08:00 UTC+5 = 03:00 UTC
  candidate.setUTCHours(3, 0, 0, 0);
  return candidate;
}

export async function runTasksDue(): Promise<{ reminded: number; overdue: number; repeated: number; archived: number }> {
  const now = new Date(); // real UTC for timestamptz comparisons and writes
  const nowIso = now.toISOString();

  // today string in UTC+5 for date-only comparisons
  const utc5 = new Date(now.getTime() + 5 * 3600_000);
  const todayStr = `${utc5.getUTCFullYear()}-${String(utc5.getUTCMonth() + 1).padStart(2, '0')}-${String(utc5.getUTCDate()).padStart(2, '0')}`;

  let reminded = 0;
  let overdue = 0;
  let repeated = 0;
  let archived = 0;

  // ── 1. Reminders ─────────────────────────────────────────────────────────────
  const { data: remindCards } = await supabase.from('staff_cards')
    .select('id,title,due_at,remind_before_min,assignee_ids,watcher_ids,created_by')
    .eq('is_archived', false)
    .eq('is_done', false)
    .neq('is_template', true)
    .is('reminded_at', null)
    .not('remind_before_min', 'is', null)
    .not('due_at', 'is', null);

  for (const card of remindCards ?? []) {
    const c = card as Record<string, unknown>;
    const dueAt = new Date(c.due_at as string);
    const remindBeforeMin = (c.remind_before_min as number) ?? 0;
    const remindAt = new Date(dueAt.getTime() - remindBeforeMin * 60 * 1000);
    if (now >= remindAt) {
      const recipients: string[] = Array.from(new Set([
        ...((c.assignee_ids as string[]) ?? []),
        ...((c.watcher_ids as string[]) ?? []),
        String(c.created_by ?? ''),
      ])).filter(Boolean);
      if (recipients.length) {
        await notify(recipients, {
          kind: 'task_reminder',
          title: 'Напоминание о задаче',
          body: c.title as string,
          link: `#tasks/${c.id as string}`,
          dedupe_key: `task_reminder:${c.id as string}:${todayStr}`,
        });
      }
      await supabase.from('staff_cards').update({ reminded_at: nowIso }).eq('id', c.id as string);
      reminded++;
    }
  }

  // ── 2. Overdue notifications ──────────────────────────────────────────────────
  const { data: overdueCards } = await supabase.from('staff_cards')
    .select('id,title,assignee_ids,created_by')
    .eq('is_archived', false)
    .eq('is_done', false)
    .neq('is_template', true)
    .is('overdue_notified_at', null)
    .lt('due_at', nowIso); // compare with current moment (timestamptz)

  for (const card of overdueCards ?? []) {
    const c = card as Record<string, unknown>;
    const recipients: string[] = Array.from(new Set([
      ...((c.assignee_ids as string[]) ?? []),
      String(c.created_by ?? ''),
    ])).filter(Boolean);
    if (recipients.length) {
      await notify(recipients, {
        kind: 'task_overdue',
        title: 'Задача просрочена',
        body: c.title as string,
        link: `#tasks/${c.id as string}`,
        dedupe_key: `task_overdue:${c.id as string}:${todayStr}`,
      });
    }
    await supabase.from('staff_cards').update({ overdue_notified_at: nowIso }).eq('id', c.id as string);
    overdue++;
  }

  // ── 3. Repeat card creation ───────────────────────────────────────────────────
  // Always read from offset 0: successfully processed cards get next_run_at pushed
  // forward and drop out of the query. Cap at 20 iterations to prevent an infinite
  // loop if copy consistently fails (failed cards stay in the queue for next cron run).
  for (let _iter = 0; _iter < 20; _iter++) {
    const { data: repeatCards } = await supabase.from('staff_cards')
      .select('id,column_id,title,description,assignee_ids,watcher_ids,label_ids,priority,repeat_rule,created_by,branch_id,due_at,created_at')
      .eq('is_archived', false)
      .neq('is_template', true)
      .not('repeat_rule', 'is', null)
      .lte('next_run_at', nowIso)
      .range(0, 99);

    if (!repeatCards?.length) break;

    for (const card of repeatCards) {
      const c = card as Record<string, unknown>;
      const ruleRaw = c.repeat_rule as RepeatRule;
      const rule = normalizeRule(ruleRaw);
      if (!rule?.kind) continue;

      const branchId = (c.branch_id as string | null) ?? null;

      // Find first column of card's board (via column_id → board_id; staff_cards has no board_id)
      let colQ = supabase.from('staff_board_columns').select('id').eq('is_archived', false).eq('is_done', false).order('sort').limit(1);
      if (c.column_id) {
        const { data: col, error: colErr } = await supabase.from('staff_board_columns')
          .select('board_id').eq('id', c.column_id as string).maybeSingle();
        if (colErr) console.error('[tasksDue] board lookup error', colErr.message);
        if ((col as Record<string, unknown> | null)?.board_id) colQ = (colQ as any).eq('board_id', (col as Record<string, unknown>).board_id);
      }
      const { data: firstColData } = await colQ.maybeSingle();
      const targetColId = (firstColData as Record<string, unknown> | null)?.id as string ?? c.column_id as string;

      const { data: maxRow } = await supabase.from('staff_cards').select('sort')
        .eq('column_id', targetColId).order('sort', { ascending: false }).limit(1).maybeSingle();
      const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;

      // Compute due_at for copy: same relative offset from creation
      let newDueAt: string | null = null;
      if (c.due_at && c.created_at) {
        const offset = new Date(c.due_at as string).getTime() - new Date(c.created_at as string).getTime();
        newDueAt = new Date(now.getTime() + offset).toISOString();
      }

      const insertData: Record<string, unknown> = {
        column_id: targetColId,
        title: c.title as string,
        description: c.description as string | null,
        sort, created_by: c.created_by as string | null,
        assignee_ids: (c.assignee_ids as string[]) ?? [],
        watcher_ids: (c.watcher_ids as string[]) ?? [],
        label_ids: (c.label_ids as string[]) ?? [],
        priority: (c.priority as string | null) ?? 'low',
        source: 'repeat',
        repeat_parent_id: c.id as string,
        due_at: newDueAt,
        // repeat_rule NOT copied: each copy is standalone
      };
      if (branchId) insertData.branch_id = branchId;

      const { data: newCard, error: newCardErr } = await supabase.from('staff_cards').insert(insertData).select('id').single();
      if (!newCard || newCardErr) {
        console.error('[tasksDue] repeat insert failed:', newCardErr?.message);
      } else {
        // Copy checklists with items (fields: text, done — NOT title/is_done)
        const { data: checklists } = await supabase.from('staff_card_checklists')
          .select('id,title,sort').eq('card_id', c.id as string).order('sort');
        for (const cl of checklists ?? []) {
          const { data: newCl } = await supabase.from('staff_card_checklists')
            .insert({ card_id: newCard.id, title: cl.title, sort: cl.sort }).select('id').single();
          if (!newCl) continue;
          const { data: items } = await supabase.from('staff_card_checklist_items')
            .select('text,sort').eq('checklist_id', cl.id).order('sort');
          for (const item of items ?? []) {
            await supabase.from('staff_card_checklist_items').insert({
              checklist_id: newCl.id,
              text: (item as Record<string, unknown>).text,
              done: false,
              sort: item.sort,
            });
          }
        }

        // Log event (fields: user_id, user_name — NOT author_id/author_name)
        await supabase.from('staff_card_events').insert({
          card_id: newCard.id, kind: 'created',
          user_id: null, user_name: 'Система', text: 'Создано по расписанию',
        });

        const toNotify = ((c.assignee_ids as string[]) ?? []).filter((id: string) => id !== c.created_by);
        if (toNotify.length) {
          await notify(toNotify, { kind: 'task_assigned', title: 'Вам назначена задача', body: c.title as string, link: `#tasks/${newCard.id}` });
        }

        // Advance next_run_at only after successful copy so the repeat isn't lost on error
        const next = nextRunAt(rule, now);
        await supabase.from('staff_cards').update({ next_run_at: next ? next.toISOString() : null }).eq('id', c.id as string);
        repeated++;
      }
    }

    if (repeatCards.length < 100) break;
  } // end repeat loop

  // ── 4. Auto-archive done cards ────────────────────────────────────────────────
  const { data: flagRow } = await supabase.from('app_system_flags')
    .select('value').eq('key', 'tasks.auto_archive_days').maybeSingle();
  const autoArchiveDays = parseInt((flagRow as Record<string, unknown> | null)?.value as string ?? '0', 10);
  const effectiveArchiveDays = autoArchiveDays > 0 ? autoArchiveDays : 7;

  const archiveCutoff = new Date(now.getTime() - effectiveArchiveDays * 86400_000).toISOString();

  const { data: toArchive } = await supabase.from('staff_cards')
    .select('id')
    .eq('is_archived', false)
    .eq('is_done', true)
    .neq('is_template', true)
    .lt('done_at', archiveCutoff);

  for (const card of toArchive ?? []) {
    await supabase.from('staff_cards').update({ is_archived: true, archived_at: nowIso }).eq('id', card.id);
    archived++;
  }

  if (reminded > 0 || overdue > 0 || repeated > 0 || archived > 0) emitLive({ topic: 'tasks' });

  return { reminded, overdue, repeated, archived };
}
