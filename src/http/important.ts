import { Router, Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { almatyNow } from '../core/almatyNow';
import { getActiveBranchId } from '../core/branch';

// 15s per-user cache
const _cache = new Map<string, { ts: number; data: unknown }>();

export function invalidateImportantCache(): void { _cache.clear(); }

function minsAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (diff < 1) return 'только что';
  if (diff < 60) return `${diff} мин назад`;
  const h = Math.floor(diff / 60);
  if (h < 24) return `${h} ч назад`;
  return `${Math.floor(h / 24)} дн назад`;
}

type ImpItem = {
  id: string;
  kind: 'lead' | 'touch' | 'task' | 'booking';
  title: string;
  subtitle: string;
  at: string;
  overdue?: boolean;
  link: { section: string; params: Record<string, unknown> };
};

export function buildImportantRouter(): Router {
  const r = Router();

  r.get('/kviz/api/important', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'shell.important') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    const branchId = getActiveBranchId(session);

    const now = Date.now();
    const cached = _cache.get(session.id);
    if (cached && now - cached.ts < 15_000) { res.json(cached.data); return; }

    const tz = almatyNow();
    const todayStr = `${tz.getUTCFullYear()}-${String(tz.getUTCMonth() + 1).padStart(2, '0')}-${String(tz.getUTCDate()).padStart(2, '0')}`;

    const hasLeads    = can(session, 'funnel.leads')    || session.role === 'admin';
    const hasTasks    = can(session, 'manager.tasks')   || session.role === 'admin';
    const hasSchedule = can(session, 'schedule.main')   || session.role === 'admin';
    const leadsAll    = !hasLeads ? false : (session.role === 'admin' || !!(session.perms?.['funnel.leads']?.see_all));
    const tasksAll    = !hasTasks ? false : (session.role === 'admin' || !!(session.perms?.['manager.tasks']?.see_all));

    const items: ImpItem[] = [];

    try {
      await Promise.all([
        // 1. Leads in inbox stage without touch or open task
        (async () => {
          if (!hasLeads) return;
          const { data: stage } = await supabase.from('crm_funnel_stages')
            .select('id').eq('branch_id', branchId).eq('kind', 'inbox').is('funnel_id', null).maybeSingle();
          const inboxId = (stage as Record<string, unknown> | null)?.id as string | null;
          if (!inboxId) return;

          let q = supabase.from('crm_leads')
            .select('id, title, name, created_at, manager_user_id')
            .eq('branch_id', branchId)
            .eq('is_archived', false)
            .eq('stage_id', inboxId)
            .is('next_touch_at', null)
            .order('created_at', { ascending: false })
            .limit(50);
          if (!leadsAll) q = q.eq('manager_user_id', session.id);

          const { data: leads } = await q;
          for (const l of (leads || []) as Record<string, unknown>[]) {
            items.push({
              id: `lead_${l.id}`,
              kind: 'lead',
              title: String(l.title || l.name || 'Новая заявка'),
              subtitle: minsAgo(l.created_at as string),
              at: l.created_at as string,
              link: { section: 'funnel', params: { lead_id: l.id } },
            });
          }
        })(),

        // 2. Touches due today or overdue
        (async () => {
          if (!hasLeads) return;
          let q = supabase.from('crm_leads')
            .select('id, title, name, next_touch_at, manager_user_id')
            .eq('branch_id', branchId)
            .eq('is_archived', false)
            .lte('next_touch_at', todayStr)
            .not('next_touch_at', 'is', null)
            .order('next_touch_at')
            .limit(50);
          if (!leadsAll) q = q.eq('manager_user_id', session.id);

          const { data: touches } = await q;
          for (const l of (touches || []) as Record<string, unknown>[]) {
            const tDate = l.next_touch_at as string;
            items.push({
              id: `touch_${l.id}`,
              kind: 'touch',
              title: String(l.title || l.name || 'Касание'),
              subtitle: tDate < todayStr ? `Просрочено: ${tDate}` : 'Касание на сегодня',
              at: tDate,
              overdue: tDate < todayStr,
              link: { section: 'funnel', params: { lead_id: l.id } },
            });
          }
        })(),

        // 3a. Legacy open tasks (crm_lead_tasks) due today or overdue
        (async () => {
          if (!hasTasks) return;
          let q = supabase.from('crm_lead_tasks')
            .select('id, lead_id, text, due_date, responsible_user_id')
            .eq('status', 'open')
            .lte('due_date', todayStr)
            .order('due_date')
            .limit(50);
          if (!tasksAll) q = q.eq('responsible_user_id', session.id);

          const { data: tasks } = await q;
          for (const t of (tasks || []) as Record<string, unknown>[]) {
            const dDate = t.due_date as string;
            items.push({
              id: `task_${t.id}`,
              kind: 'task',
              title: String(t.text || 'Задача'),
              subtitle: dDate < todayStr ? `Просрочено: ${dDate}` : 'Срок сегодня',
              at: dDate,
              overdue: dDate < todayStr,
              link: { section: 'manager', params: { task_id: t.id, lead_id: t.lead_id } },
            });
          }
        })(),

        // 3b. Kanban cards (staff_cards) due today or overdue
        (async () => {
          const hasKanban = can(session, 'tasks.cards') || session.role === 'admin';
          if (!hasKanban) return;
          let q = supabase.from('staff_cards')
            .select('id, title, due_at, lead_id, lead_name:crm_leads(title,name)')
            .eq('branch_id', branchId)
            .eq('is_archived', false)
            .eq('is_done', false)
            .not('due_at', 'is', null)
            .lte('due_at', todayStr)
            .order('due_at')
            .limit(50);
          const kanbanAll = session.role === 'admin';
          if (!kanbanAll) q = (q as typeof q).contains('assignee_ids', [session.id]);

          const { data: kcards } = await q;
          for (const k of (kcards || []) as Record<string, unknown>[]) {
            const dDate = (k.due_at as string).slice(0, 10);
            const ln = k.lead_name as { title?: string; name?: string } | null;
            items.push({
              id: `kcard_${k.id}`,
              kind: 'task',
              title: String(k.title || 'Задача'),
              subtitle: dDate < todayStr ? `Просрочено: ${dDate}` : 'Срок сегодня',
              at: dDate,
              overdue: dDate < todayStr,
              link: { section: 'tasks', params: { card_id: k.id } },
            });
          }
        })(),

        // 4. Bookings without status (booked/confirmed) where session has ended
        (async () => {
          if (!hasSchedule) return;
          const { data: bookings } = await supabase.from('crm_bookings')
            .select('id, group_id, date, ends_at')
            .eq('branch_id', branchId)
            .in('status', ['booked', 'confirmed'])
            .eq('date', todayStr)
            .lt('ends_at', new Date().toISOString())
            .order('ends_at')
            .limit(50);

          const seen = new Set<string>();
          for (const b of (bookings || []) as Record<string, unknown>[]) {
            const gid = String(b.group_id ?? b.id);
            if (seen.has(gid)) continue;
            seen.add(gid);
            items.push({
              id: `booking_${b.id}`,
              kind: 'booking',
              title: 'Запись без статуса',
              subtitle: `Сеанс завершён, статус не проставлен`,
              at: b.ends_at as string,
              overdue: true,
              link: { section: 'schedule', params: { date: b.date } },
            });
          }
        })(),
      ]);
    } catch (e) {
      console.error('[important] query error', e);
    }

    // Sort: overdue first, then by recency
    items.sort((a, b) => {
      if (a.overdue && !b.overdue) return -1;
      if (!a.overdue && b.overdue) return 1;
      return new Date(b.at).getTime() - new Date(a.at).getTime();
    });

    const counts = {
      total: items.length,
      lead:    items.filter(i => i.kind === 'lead').length,
      touch:   items.filter(i => i.kind === 'touch').length,
      task:    items.filter(i => i.kind === 'task').length,
      booking: items.filter(i => i.kind === 'booking').length,
    };

    const data = { items: items.slice(0, 200), counts, server_time: new Date().toISOString() };
    _cache.set(session.id, { ts: now, data });
    res.json(data);
  });

  return r;
}
