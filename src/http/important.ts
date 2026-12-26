import { Router, Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, scopeOfAction, isV3User } from './auth';
import { almatyNow } from '../core/almatyNow';
import { getActiveBranchId, FIRST_BRANCH_ID } from '../core/branch';
import { checkSql188 } from '../core/deviceService';
import { getPlanBalances } from '../core/planBalance';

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

type ImpKind = 'lead' | 'touch' | 'task' | 'booking' | 'no_show' | 'plan_ending' | 'bp_waiting' | 'refund_waiting' | 'device_blocked' | 'watch_alert';

type ImpItem = {
  id: string;
  kind: ImpKind;
  title: string;
  subtitle: string;
  at: string;
  overdue?: boolean;
  link: { section: string; params: Record<string, unknown> };
  actions?: { label: string; api: string }[];
};

const DEFAULT_KINDS_BY_DEPT: Record<string, ImpKind[]> = {}; // empty → all defaults apply

const KIND_DEFAULTS: ImpKind[] = ['lead', 'touch', 'task', 'booking', 'device_blocked', 'watch_alert'];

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

    // Load department-based kinds config
    let kindsByDept: Record<string, ImpKind[]> = DEFAULT_KINDS_BY_DEPT;
    try {
      const { data: setting } = await supabase.from('crm_settings')
        .select('value').eq('branch_id', FIRST_BRANCH_ID).eq('key', 'important.kinds_by_department').maybeSingle();
      if (setting?.value) kindsByDept = setting.value as Record<string, ImpKind[]>;
    } catch {}

    // Determine which kinds this user can see based on their departments
    const userDeptIds: string[] = ((session as unknown as Record<string, unknown>).units as Array<{ id: string }> | null)?.map(u => u.id) ?? [];
    let enabledKinds: ImpKind[];
    if (session.role === 'admin' || userDeptIds.length === 0) {
      // Admin or no-dept: use defaults + any configured
      const allConfigured = new Set<ImpKind>(
        Object.values(kindsByDept).flat()
      );
      enabledKinds = allConfigured.size > 0 ? [...allConfigured] : KIND_DEFAULTS;
    } else {
      // Union of kinds from user's departments + 'none' fallback
      const kinds = new Set<ImpKind>();
      let hasDeptConfig = false;
      for (const deptId of userDeptIds) {
        if (kindsByDept[deptId]) {
          hasDeptConfig = true;
          kindsByDept[deptId].forEach(k => kinds.add(k));
        }
      }
      // If no config, check 'none' fallback
      if (!hasDeptConfig && kindsByDept['none']) {
        kindsByDept['none'].forEach(k => kinds.add(k));
      }
      enabledKinds = kinds.size > 0 ? [...kinds] : KIND_DEFAULTS;
    }

    // v3 scopes
    const hasLeads    = can(session, 'funnel.leads')    || session.role === 'admin';
    const hasTasks    = can(session, 'manager.tasks')   || session.role === 'admin';
    const hasKanban   = can(session, 'tasks.cards')     || session.role === 'admin';
    const hasSchedule = can(session, 'schedule.main')   || session.role === 'admin';
    const hasClients  = can(session, 'clients.list')    || session.role === 'admin';
    const hasBp       = can(session, 'bp.refunds')      || can(session, 'bp.client_statement') || session.role === 'admin';
    const hasRefunds  = can(session, 'kassa.refunds')   || session.role === 'admin';
    const hasService  = can(session, 'service.labels')  || session.role === 'admin';

    // v3 scope: 'own'→self only, 'branch'/'city'/'network'→all allowed
    function leadsOwnOnly(): boolean {
      if (!session) return true;
      if (session.role === 'admin') return false;
      if (isV3User(session)) return scopeOfAction(session, 'funnel.leads', 'view') === 'own';
      return !((session.perms?.['funnel.leads'] as unknown as Record<string,unknown> | undefined)?.see_all);
    }
    function tasksOwnOnly(): boolean {
      if (!session) return true;
      if (session.role === 'admin') return false;
      if (isV3User(session)) return scopeOfAction(session, 'tasks.cards', 'view') === 'own';
      return !((session.perms?.['manager.tasks'] as unknown as Record<string,unknown> | undefined)?.see_all);
    }
    const leadsAll = hasLeads && !leadsOwnOnly();
    const tasksAll = hasTasks && !tasksOwnOnly();

    const items: ImpItem[] = [];

    try {
      await Promise.all([
        // 1. Leads in inbox stage without touch or open task
        (async () => {
          if (!hasLeads) return;
          if (!enabledKinds.includes('lead')) return;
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
          if (!enabledKinds.includes('touch')) return;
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
          if (!enabledKinds.includes('task')) return;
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
          if (!hasKanban) return;
          if (!enabledKinds.includes('task')) return;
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
          if (!enabledKinds.includes('booking')) return;
          const { data: bookings } = await supabase.from('crm_bookings')
            .select('id, group_id, booking_date, ends_at')
            .eq('branch_id', branchId)
            .in('status', ['booked', 'confirmed'])
            .eq('booking_date', todayStr)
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
              link: { section: 'schedule', params: { date: b.booking_date } },
            });
          }
        })(),

        // 5. No-show: bookings with status=no_show today
        (async () => {
          if (!hasSchedule) return;
          if (!enabledKinds.includes('no_show')) return;
          const { data: ns } = await supabase.from('crm_bookings')
            .select('id, booking_date, starts_at, crm_clients(full_name)')
            .eq('branch_id', branchId).eq('status', 'no_show').eq('booking_date', todayStr)
            .order('starts_at').limit(50);
          for (const b of (ns || []) as Record<string, unknown>[]) {
            const clientName = (b.crm_clients as Record<string,unknown> | null)?.full_name ?? 'Клиент';
            items.push({
              id: `noshow_${b.id}`,
              kind: 'no_show',
              title: String(clientName),
              subtitle: 'Не пришёл на занятие',
              at: b.starts_at as string,
              overdue: true,
              link: { section: 'schedule', params: { date: b.booking_date } },
            });
          }
        })(),

        // 6. Plans expiring in 7 days
        (async () => {
          if (!hasClients) return;
          if (!enabledKinds.includes('plan_ending')) return;
          const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
          const { data: plans } = await supabase.from('crm_client_plans')
            .select('id, client_id, valid_until, sessions_left, crm_clients(full_name)')
            .eq('branch_id', branchId).eq('status', 'active')
            .gte('valid_until', todayStr).lte('valid_until', in7)
            .order('valid_until').limit(50);
          const planRows = (plans || []) as Record<string, unknown>[];
          const impBalMap = planRows.length ? await getPlanBalances(planRows.map(p => p.id as string)) : new Map();
          for (const p of planRows) {
            const clientName = (p.crm_clients as Record<string,unknown> | null)?.full_name ?? 'Клиент';
            const bal = impBalMap.get(p.id as string);
            const sessLeft = bal ? bal.sessions_left : (p.sessions_left as number | null);
            items.push({
              id: `plan_${p.id}`,
              kind: 'plan_ending',
              title: String(clientName),
              subtitle: `Абонемент истекает ${p.valid_until}${sessLeft ? `, осталось ${sessLeft} сес.` : ''}`,
              at: p.valid_until as string,
              overdue: false,
              link: { section: 'clients', params: { client_id: p.client_id } },
            });
          }
        })(),

        // 7. BP cards waiting for user action (review/considering stages)
        (async () => {
          if (!hasBp) return;
          if (!enabledKinds.includes('bp_waiting')) return;
          const { data: cards } = await supabase.from('bp_cards')
            .select('id, title, process, stage, created_at')
            .eq('branch_id', branchId).eq('is_deleted', false)
            .in('stage', ['review', 'considering'])
            .order('created_at').limit(50);
          for (const c of (cards || []) as Record<string, unknown>[]) {
            items.push({
              id: `bp_${c.id}`,
              kind: 'bp_waiting',
              title: String(c.title || 'Заявка'),
              subtitle: 'Ожидает решения',
              at: c.created_at as string,
              overdue: false,
              link: { section: 'bp', params: { card_id: c.id } },
            });
          }
        })(),

        // 8. Refund requests waiting approval
        (async () => {
          if (!hasRefunds) return;
          if (!enabledKinds.includes('refund_waiting')) return;
          const { data: refunds } = await supabase.from('crm_refund_requests')
            .select('id, client_name, amount, created_at')
            .eq('branch_id', branchId).in('status', ['new', 'approved'])
            .order('created_at').limit(50);
          for (const rf of (refunds || []) as Record<string, unknown>[]) {
            items.push({
              id: `refund_${rf.id}`,
              kind: 'refund_waiting',
              title: String(rf.client_name || 'Клиент'),
              subtitle: `Возврат ${rf.amount ? Number(rf.amount).toLocaleString('ru') + ' ₸' : ''}`,
              at: rf.created_at as string,
              overdue: false,
              link: { section: 'cashier', params: { refund_id: rf.id } },
            });
          }
        })(),

        // 9. Blocked devices (need maintenance)
        (async () => {
          if (!hasService) return;
          if (!enabledKinds.includes('device_blocked')) return;
          if (!(await checkSql188())) return;
          const { data: blocked } = await (supabase as any).from('crm_devices')
            .select('id,type_code,number,blocked_at,crm_device_types(name)')
            .eq('branch_id', branchId).eq('is_virtual', false)
            .not('blocked_at', 'is', null).neq('status', 'disabled')
            .order('blocked_at').limit(20);
          for (const d of (blocked || []) as Record<string, unknown>[]) {
            const typeName = (d.crm_device_types as Record<string,unknown> | null)?.name ?? d.type_code;
            items.push({
              id: `device_${d.id}`,
              kind: 'device_blocked',
              title: `${typeName} ${d.number}`,
              subtitle: 'Аппарат заблокирован — требуется обслуживание',
              at: d.blocked_at as string,
              overdue: true,
              link: { section: 'schedule', params: {} },
            });
          }
        })(),

        // 10. Watch alerts (тревоги) — unacked
        (async () => {
          if (!enabledKinds.includes('watch_alert')) return;
          if (session.role !== 'admin' && !can(session, 'shell.important')) return;
          const { data: alerts } = await supabase.from('watch_alerts')
            .select('id, rule, level, body, created_at')
            .is('acked_at', null)
            .order('created_at', { ascending: false }).limit(50);
          for (const a of (alerts || []) as Record<string, unknown>[]) {
            items.push({
              id: `watch_${a.id}`,
              kind: 'watch_alert',
              title: String((a.body as Record<string, unknown>)?.title ?? a.rule ?? 'Тревога'),
              subtitle: String((a.body as Record<string, unknown>)?.message ?? ''),
              at: a.created_at as string,
              overdue: true,
              link: { section: 'feed', params: {} },
              actions: [
                { label: 'Принял', api: `/kviz/api/watch/ack/${a.id}` },
              ],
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

    const keys = items.map(i => i.id);
    const sliced = items.slice(0, 200);
    const counts: Record<string, number> = { total: sliced.length };
    for (const kind of enabledKinds) counts[kind] = sliced.filter(i => i.kind === kind).length;

    const data = { items: sliced, counts, available_kinds: enabledKinds, keys, server_time: new Date().toISOString() };
    _cache.set(session.id, { ts: now, data });
    res.json(data);
  });

  // POST /kviz/api/watch/ack/:id — принял (set acked_at)
  r.post('/kviz/api/watch/ack/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { error } = await supabase.from('watch_alerts')
      .update({ acked_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    _cache.delete(session.id);
    res.json({ ok: true });
  });

  // POST /kviz/api/watch/unack/:id — вернуть (clear acked_at)
  r.post('/kviz/api/watch/unack/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { error } = await supabase.from('watch_alerts')
      .update({ acked_at: null })
      .eq('id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    _cache.delete(session.id);
    res.json({ ok: true });
  });

  return r;
}
