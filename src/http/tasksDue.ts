import { supabase } from '../db/supabase';
import { almatyNow } from '../core/almatyNow';
import { notify } from '../lib/notify';
import { emitLive } from '../core/liveBus';
import { FIRST_BRANCH_ID } from '../core/branch';

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: cron job, no session context

interface RepeatRule {
  kind: 'daily' | 'weekly' | 'weekdays' | 'monthly' | 'every_n_days';
  days?: number[];       // 0=Sun..6=Sat for weekly
  day_of_month?: number; // for monthly
  interval?: number;     // for every_n_days
  until?: string | null; // ISO date
}

function nextRunAt(rule: RepeatRule, fromDate: Date): Date | null {
  const d = new Date(fromDate);
  if (rule.until) {
    const until = new Date(rule.until);
    if (d >= until) return null;
  }
  let candidate: Date;
  switch (rule.kind) {
    case 'daily':
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      break;
    case 'weekly': {
      const targetDays = rule.days?.length ? rule.days : [1]; // default Monday
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      // Find next occurrence of a target weekday
      for (let i = 0; i < 8; i++) {
        const wd = candidate.getUTCDay();
        if (targetDays.includes(wd)) break;
        candidate.setUTCDate(candidate.getUTCDate() + 1);
      }
      break;
    }
    case 'weekdays':
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      while ([0, 6].includes(candidate.getUTCDay())) {
        candidate.setUTCDate(candidate.getUTCDate() + 1);
      }
      break;
    case 'monthly': {
      const dom = rule.day_of_month ?? d.getUTCDate();
      candidate = new Date(d);
      candidate.setUTCMonth(candidate.getUTCMonth() + 1);
      candidate.setUTCDate(Math.min(dom, new Date(candidate.getUTCFullYear(), candidate.getUTCMonth() + 1, 0).getUTCDate()));
      break;
    }
    case 'every_n_days': {
      const interval = Math.max(1, rule.interval ?? 1);
      candidate = new Date(d);
      candidate.setUTCDate(candidate.getUTCDate() + interval);
      break;
    }
    default:
      return null;
  }
  if (rule.until && candidate >= new Date(rule.until)) return null;
  // Set to 08:00 UTC+5 = 03:00 UTC
  candidate.setUTCHours(3, 0, 0, 0);
  return candidate;
}

export async function runTasksDue(): Promise<{ reminded: number; overdue: number; repeated: number; archived: number }> {
  const now = almatyNow();
  const nowIso = now.toISOString();

  // today string in UTC+5
  const todayStr = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;

  let reminded = 0;
  let overdue = 0;
  let repeated = 0;
  let archived = 0;

  // ── 1. Reminders ─────────────────────────────────────────────────────────────
  const { data: remindCards } = await supabase.from('staff_cards')
    .select('id,title,due_at,remind_before_min,assignee_ids,watcher_ids,created_by')
    .eq('branch_id', BRANCH_ID)
    .eq('is_archived', false)
    .eq('is_done', false)
    .neq('is_template', true)
    .is('reminded_at', null)
    .not('remind_before_min', 'is', null)
    .not('due_at', 'is', null);

  for (const card of remindCards ?? []) {
    const c = card as Record<string, unknown>;
    const dueAt = new Date(`${c.due_at as string}T18:59:00Z`); // end of day UTC+5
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
    .eq('branch_id', BRANCH_ID)
    .eq('is_archived', false)
    .eq('is_done', false)
    .neq('is_template', true)
    .is('overdue_notified_at', null)
    .lt('due_at', todayStr);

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
  const { data: repeatCards } = await supabase.from('staff_cards')
    .select('id,column_id,title,description,assignee_ids,watcher_ids,label_ids,priority,repeat_rule,created_by')
    .eq('branch_id', BRANCH_ID)
    .eq('is_archived', false)
    .neq('is_template', true)
    .not('repeat_rule', 'is', null)
    .lte('next_run_at', nowIso);

  for (const card of repeatCards ?? []) {
    const c = card as Record<string, unknown>;
    const rule = c.repeat_rule as RepeatRule;
    if (!rule?.kind) continue;

    const { data: firstCol } = await supabase.from('staff_board_columns')
      .select('id').eq('is_archived', false).order('sort').limit(1).maybeSingle();
    const targetColId = (firstCol as Record<string, unknown> | null)?.id as string ?? c.column_id as string;

    const { data: maxRow } = await supabase.from('staff_cards').select('sort')
      .eq('column_id', targetColId).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((maxRow?.sort as number | null) ?? 0) + 65536;

    const { data: newCard } = await supabase.from('staff_cards').insert({
      column_id: targetColId,
      title: c.title as string,
      description: c.description as string | null,
      sort, created_by: c.created_by as string, branch_id: BRANCH_ID,
      assignee_ids: c.assignee_ids as string[] ?? [],
      watcher_ids: c.watcher_ids as string[] ?? [],
      label_ids: c.label_ids as string[] ?? [],
      priority: c.priority ?? null,
      source: 'repeat',
      repeat_rule: rule,
      repeat_parent_id: c.id as string,
    }).select('id').single();

    if (newCard) {
      // Copy checklists with items (reset is_done)
      const { data: checklists } = await supabase.from('staff_card_checklists')
        .select('id,title,sort').eq('card_id', c.id as string).order('sort');
      for (const cl of checklists ?? []) {
        const { data: newCl } = await supabase.from('staff_card_checklists')
          .insert({ card_id: newCard.id, title: cl.title, sort: cl.sort }).select('id').single();
        if (!newCl) continue;
        const { data: items } = await supabase.from('staff_card_checklist_items')
          .select('title,sort').eq('checklist_id', cl.id).order('sort');
        for (const item of items ?? []) {
          await supabase.from('staff_card_checklist_items').insert({
            checklist_id: newCl.id, title: item.title, is_done: false, sort: item.sort,
          });
        }
      }

      await supabase.from('staff_card_events').insert({
        card_id: newCard.id, kind: 'created', author_id: c.created_by as string,
        author_name: 'Система', body: 'Создано по расписанию',
      });

      const toNotify = ((c.assignee_ids as string[]) ?? []).filter((id: string) => id !== c.created_by);
      if (toNotify.length) {
        await notify(toNotify, { kind: 'task_assigned', title: 'Вам назначена задача', body: c.title as string, link: `#tasks/${newCard.id}` });
      }
    }

    // Update next_run_at on the original card
    const next = nextRunAt(rule, now);
    await supabase.from('staff_cards').update({ next_run_at: next ? next.toISOString() : null }).eq('id', c.id as string);

    repeated++;
  }

  // ── 4. Auto-archive done cards ────────────────────────────────────────────────
  const { data: flagRow } = await supabase.from('app_system_flags')
    .select('value').eq('key', 'tasks.auto_archive_days').maybeSingle();
  const autoArchiveDays = parseInt((flagRow as Record<string, unknown> | null)?.value as string ?? '0', 10);

  if (autoArchiveDays > 0) {
    const cutoff = new Date(now);
    cutoff.setUTCDate(cutoff.getUTCDate() - autoArchiveDays);
    const cutoffIso = cutoff.toISOString();

    const { data: toArchive } = await supabase.from('staff_cards')
      .select('id')
      .eq('branch_id', BRANCH_ID)
      .eq('is_archived', false)
      .eq('is_done', true)
      .neq('is_template', true)
      .lt('done_at', cutoffIso);

    for (const card of toArchive ?? []) {
      await supabase.from('staff_cards').update({ is_archived: true, archived_at: nowIso }).eq('id', card.id);
      archived++;
    }

    if (archived > 0) emitLive({ topic: 'tasks' });
  }

  if (reminded > 0 || overdue > 0 || repeated > 0) emitLive({ topic: 'tasks' });

  return { reminded, overdue, repeated, archived };
}
