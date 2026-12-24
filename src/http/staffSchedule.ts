import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms, requireAdmin, canDo } from './auth';
import { effectiveDay, materialize } from '../core/staffSchedule';
import { getActiveBranchId } from '../core/branch';
import { isHeadOf } from './profile';

const TZ_MS = 5 * 3600_000;
const MAX_RANGE_DAYS = 92;

function isValidDate(s: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(s); }

type CycleCode = '5_2' | '6_1' | '2_2' | '1_2' | '3_1';
const VALID_CYCLES = new Set<CycleCode>(['5_2', '6_1', '2_2', '1_2', '3_1']);

function yekToday(): string {
  const d = new Date(Date.now() + TZ_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function limitRange(from: string, to: string): { from: string; to: string } {
  const diff = (new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / 86400_000;
  if (diff > MAX_RANGE_DAYS) return { from, to: addDays(from, MAX_RANGE_DAYS) };
  return { from, to };
}

function audit(_branchId: string, action: string, userId: string, by: string, details: unknown) {
  supabase.from('crm_audit_log').insert({
    entity_type: 'staff_schedule', entity_id: userId,
    action, actor: by, details,
  }).then(null, () => {});
}

export function buildStaffScheduleRouter(): Router {
  const r = Router();

  // ── GET /staff/:id/schedule — cycle rule + manual days calendar ──────────────

  r.get('/kviz/api/staff/:id/schedule', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const userId = req.params.id;
    const isSelf = session.id === userId;
    const hasRight = session.role === 'admin' || canDo(session, 'settings.control_schedule', 'view');
    if (!isSelf && !hasRight && !(await isHeadOf(session.id, userId))) {
      res.status(403).json({ error: 'Нет доступа к графику сотрудника' }); return;
    }

    const rawFrom = String(req.query.from || yekToday());
    const rawTo   = String(req.query.to   || addDays(rawFrom, 27));
    if (!isValidDate(rawFrom) || !isValidDate(rawTo)) { res.status(400).json({ error: 'Неверный формат даты (ГГГГ-ММ-ДД)' }); return; }
    const { from, to } = limitRange(rawFrom, rawTo);

    try {
      const [rulesRes, daysRes, userRes] = await Promise.all([
        supabase.from('staff_work_schedules').select('*').eq('user_id', userId).order('valid_from'),
        supabase.from('staff_schedule_days').select('*')
          .eq('user_id', userId).gte('shift_date', from).lte('shift_date', to),
        supabase.from('app_users').select('id,display_name,flexible_schedule').eq('id', userId).maybeSingle(),
      ]);

      res.json({
        user: userRes.data,
        rules: rulesRes.data ?? [],
        days:  daysRes.data  ?? [],
        from, to,
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PUT /staff/:id/schedule/rule — set or update cycle rule ─────────────────

  r.put('/kviz/api/staff/:id/schedule/rule', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'settings.control_schedule_edit', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const userId = req.params.id;
    const branchId = getActiveBranchId(session);
    const body = req.body as Record<string, unknown>;

    const mode = String(body.mode ?? 'cycle');
    const cycleCode = String(body.cycle_code ?? '');
    const cycleStart = String(body.cycle_start ?? '');
    const timeFrom   = String(body.time_from ?? '');
    const timeTo     = String(body.time_to   ?? '');
    const role       = String(body.role ?? '').trim() || null;
    const validFrom  = String(body.valid_from || yekToday());
    const validTo    = body.valid_to ? String(body.valid_to) : null;

    if (mode === 'cycle') {
      if (!VALID_CYCLES.has(cycleCode as CycleCode)) {
        res.status(400).json({ error: 'Неверный код цикла' }); return;
      }
      if (!cycleStart.match(/^\d{4}-\d{2}-\d{2}$/)) {
        res.status(400).json({ error: 'Неверная дата начала цикла' }); return;
      }
      if (!timeFrom.match(/^\d{2}:\d{2}$/) || !timeTo.match(/^\d{2}:\d{2}$/)) {
        res.status(400).json({ error: 'Неверный формат времени (ЧЧ:ММ)' }); return;
      }
    }

    try {
      const { data: user } = await supabase.from('app_users').select('display_name').eq('id', userId).maybeSingle();
      if (!user) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }

      // Always close any active rule (set valid_to = validFrom - 1 day)
      const closeDate = addDays(validFrom, -1);
      await supabase.from('staff_work_schedules')
        .update({ valid_to: closeDate })
        .eq('user_id', userId)
        .is('valid_to', null);

      const { data: inserted, error } = await supabase
        .from('staff_work_schedules')
        .insert({ user_id: userId, mode, cycle_code: cycleCode || null, cycle_start: cycleStart || null, time_from: timeFrom || null, time_to: timeTo || null, role, valid_from: validFrom, valid_to: validTo })
        .select('id').single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      audit(branchId, 'schedule.rule_set', userId, session.display_name, { rule_id: inserted.id, mode, cycle_code: cycleCode, cycle_start: cycleStart, time_from: timeFrom, time_to: timeTo });

      // Materialize forward (awaited — failure returns warn but save succeeded)
      const today = yekToday();
      const matFrom = validFrom > today ? validFrom : today;
      let matResult = { written: 0, deleted: 0 };
      let matWarn: string | undefined;
      try {
        matResult = await materialize({ userId, userName: String(user.display_name), fromDate: matFrom, toDate: addDays(today, 59) });
      } catch (e) {
        console.warn('[staffSchedule] materialize after rule:', e);
        matWarn = 'Сохранено, но график не пересчитался, нажмите «Пересчитать»';
      }

      res.json({ ok: true, id: inserted.id, ...matResult, ...(matWarn ? { warn: matWarn } : {}) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── DELETE /staff/:id/schedule/rule/:ruleId ──────────────────────────────────

  r.delete('/kviz/api/staff/:id/schedule/rule/:ruleId', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'settings.control_schedule_edit', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { id: userId, ruleId } = req.params;
    const branchId = getActiveBranchId(session);

    try {
      const { error } = await supabase.from('staff_work_schedules').delete()
        .eq('id', ruleId).eq('user_id', userId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      audit(branchId, 'schedule.rule_deleted', userId, session.display_name, { rule_id: ruleId });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PUT /staff/:id/schedule/day — set manual day ─────────────────────────────

  r.put('/kviz/api/staff/:id/schedule/day', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const userId = req.params.id;
    const branchId = getActiveBranchId(session);
    const body = req.body as Record<string, unknown>;

    const shiftDate = String(body.shift_date ?? '');
    const isDayOff  = !!body.is_day_off;
    const timeFrom  = String(body.time_from ?? '').trim() || null;
    const timeTo    = String(body.time_to   ?? '').trim() || null;
    const role      = String(body.role ?? '').trim() || null;

    if (!shiftDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
      res.status(400).json({ error: 'Неверная дата' }); return;
    }
    const isPast = shiftDate < yekToday();
    const right = isPast ? 'settings.control_schedule_past' : 'settings.control_schedule_edit';
    if (!canDo(session, right, 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    try {
      const { data: user } = await supabase.from('app_users').select('display_name').eq('id', userId).maybeSingle();
      if (!user) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }

      const { error } = await supabase.from('staff_schedule_days')
        .upsert({ user_id: userId, shift_date: shiftDate, is_day_off: isDayOff, time_from: timeFrom, time_to: timeTo, role, edited_by: session.display_name, edited_at: new Date().toISOString() }, { onConflict: 'user_id,shift_date' });
      if (error) { res.status(500).json({ error: error.message }); return; }

      audit(branchId, 'schedule.day_set', userId, session.display_name, { shift_date: shiftDate, is_day_off: isDayOff, time_from: timeFrom, time_to: timeTo });

      let matResult = { written: 0, deleted: 0 };
      let matWarn: string | undefined;
      try {
        matResult = await materialize({ userId, userName: String(user.display_name), fromDate: shiftDate, toDate: shiftDate });
      } catch (e) {
        console.warn('[staffSchedule] materialize after day:', e);
        matWarn = 'Сохранено, но график не пересчитался, нажмите «Пересчитать»';
      }

      res.json({ ok: true, ...matResult, ...(matWarn ? { warn: matWarn } : {}) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── DELETE /staff/:id/schedule/day/:date — remove manual override ────────────

  r.delete('/kviz/api/staff/:id/schedule/day/:date', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { id: userId, date: shiftDate } = req.params;
    const isPastDay = shiftDate < yekToday();
    const rightDay = isPastDay ? 'settings.control_schedule_past' : 'settings.control_schedule_edit';
    if (!canDo(session, rightDay, 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const branchId = getActiveBranchId(session);

    try {
      const { data: user } = await supabase.from('app_users').select('display_name').eq('id', userId).maybeSingle();
      await supabase.from('staff_schedule_days').delete()
        .eq('user_id', userId).eq('shift_date', shiftDate);

      audit(branchId, 'schedule.day_deleted', userId, session.display_name, { shift_date: shiftDate });

      // Re-materialize from cycle rule
      let matWarn2: string | undefined;
      if (user?.display_name) {
        try {
          await materialize({ userId, userName: String(user.display_name), fromDate: shiftDate, toDate: shiftDate });
        } catch (e) {
          console.warn('[staffSchedule] re-materialize after day delete:', e);
          matWarn2 = 'Удалено, но график не пересчитался, нажмите «Пересчитать»';
        }
      }

      res.json({ ok: true, ...(matWarn2 ? { warn: matWarn2 } : {}) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PUT /staff/:id/schedule/fact — set fact for a day (flexible or manual) ──

  r.put('/kviz/api/staff/:id/schedule/fact', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'settings.control_schedule_fact', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const userId = req.params.id;
    const branchId = getActiveBranchId(session);
    const body = req.body as Record<string, unknown>;

    const shiftDate  = String(body.shift_date ?? '');
    const factStart  = String(body.fact_start ?? '').trim() || null;
    const factEnd    = String(body.fact_end   ?? '').trim() || null;
    const role       = String(body.role ?? '').trim() || null;

    if (!shiftDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
      res.status(400).json({ error: 'Неверная дата' }); return;
    }

    try {
      const { data: user } = await supabase.from('app_users').select('display_name').eq('id', userId).maybeSingle();
      if (!user) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }

      const { error } = await supabase.from('control_shift_schedule')
        .upsert({
          branch_id: branchId, shift_date: shiftDate,
          user_name: user.display_name, user_id: userId,
          fact_start: factStart, fact_end: factEnd,
          role: role ?? undefined,
          is_fact: true, source: 'manual',
        }, { onConflict: 'branch_id,shift_date,user_name', ignoreDuplicates: false });
      if (error) { res.status(500).json({ error: error.message }); return; }

      audit(branchId, 'schedule.fact_set', userId, session.display_name, { shift_date: shiftDate, fact_start: factStart, fact_end: factEnd });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /staff/:id/schedule/materialize — manual re-materialize ─────────────

  r.post('/kviz/api/staff/:id/schedule/materialize', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const userId = req.params.id;
    const today = yekToday();
    const from = String((req.body as Record<string, unknown>).from ?? today);
    const to   = String((req.body as Record<string, unknown>).to   ?? addDays(today, 59));

    try {
      const { data: user } = await supabase.from('app_users').select('display_name').eq('id', userId).maybeSingle();
      if (!user) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }

      const result = await materialize({ userId, userName: String(user.display_name), fromDate: from, toDate: to });
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /staff-schedule/plan-fact — plan-fact report ─────────────────────────

  r.get('/kviz/api/staff-schedule/plan-fact', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);

    const rawFrom = String(req.query.from || yekToday());
    const rawTo   = String(req.query.to   || yekToday());
    if (!isValidDate(rawFrom) || !isValidDate(rawTo)) { res.status(400).json({ error: 'Неверный формат даты (ГГГГ-ММ-ДД)' }); return; }
    const { from, to } = limitRange(rawFrom, rawTo);

    // Access control: admin OR reports.shift_plan_fact view OR own scope (force self user_id)
    const isAdmin = session.role === 'admin';
    const canViewAll = isAdmin || canDo(session, 'reports.shift_plan_fact', 'view', 'branch');
    const canViewOwn = canViewAll || canDo(session, 'reports.shift_plan_fact', 'view', 'own');
    if (!canViewOwn) { res.status(403).json({ error: 'Нет прав на просмотр план-факта смен' }); return; }

    // 'own' scope: force user_id to self; without 'branch'/'network' scope can't see others
    let userId = req.query.user_id ? String(req.query.user_id) : null;
    if (userId && userId !== session.id && !canViewAll) {
      if (!(await isHeadOf(session.id, userId))) {
        res.status(403).json({ error: 'Нет доступа к данным этого сотрудника' }); return;
      }
    }
    if (!canViewAll && !userId) userId = session.id;

    try {
      let q = supabase
        .from('control_shift_schedule')
        .select('shift_date,user_name,user_id,plan_start,plan_end,fact_start,fact_end,role,is_fact,source')
        .eq('branch_id', branchId)
        .gte('shift_date', from)
        .lte('shift_date', to)
        .order('shift_date')
        .order('user_name');

      if (userId) q = q.eq('user_id', userId);

      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Also get staff with flexible flag
      const { data: flexUsers } = await supabase
        .from('app_users')
        .select('id,display_name')
        .eq('flexible_schedule', true);

      const flexSet = new Set((flexUsers ?? []).map(u => String(u.id)));

      const rows = (data ?? []).map(row => {
        const isFlexible = flexSet.has(String(row.user_id));
        let status: string;
        if (isFlexible) {
          status = 'flexible';
        } else if (!row.plan_start) {
          status = 'off_shift';
        } else if (!row.fact_start) {
          status = 'no_show';
        } else {
          // Calculate late minutes
          const planMs  = timeToMs(String(row.plan_start));
          const factMs  = timeToMs(String(row.fact_start));
          const graceMs = 15 * 60_000;
          if (factMs > planMs + graceMs) {
            status = 'late';
          } else if (row.fact_end && row.plan_end) {
            const planEndMs = timeToMs(String(row.plan_end));
            const factEndMs = timeToMs(String(row.fact_end));
            status = factEndMs < planEndMs - 60_000 ? 'left_early' : 'ok';
          } else {
            status = 'ok';
          }
        }

        const lateMin = (status === 'late' && row.plan_start && row.fact_start)
          ? Math.round((timeToMs(String(row.fact_start)) - timeToMs(String(row.plan_start))) / 60_000)
          : null;
        const earlyMin = (status === 'left_early' && row.plan_end && row.fact_end)
          ? Math.round((timeToMs(String(row.plan_end)) - timeToMs(String(row.fact_end))) / 60_000)
          : null;

        return { ...row, status, late_minutes: lateMin, left_early_minutes: earlyMin };
      });

      res.json(rows);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /staff-schedule/users — list staff with schedule info ─────────────────

  r.get('/kviz/api/staff-schedule/users', async (req, res) => {
    const s = getSession(req);
    if (!s) { res.status(401).json({ error: 'Unauthorized' }); return; }

    try {
      const { data, error } = await supabase
        .from('app_users')
        .select('id,display_name,flexible_schedule,position_id,app_positions(name)')
        .eq('is_active', true)
        .order('display_name');
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Get active rules per user
      const today = yekToday();
      const { data: rules } = await supabase
        .from('staff_work_schedules')
        .select('user_id,mode,cycle_code,time_from,time_to,valid_from,valid_to')
        .or(`valid_to.is.null,valid_to.gte.${today}`)
        .lte('valid_from', today);

      const ruleMap = new Map<string, Record<string, unknown>>();
      for (const rule of (rules ?? [])) {
        ruleMap.set(String(rule.user_id), rule as Record<string, unknown>);
      }

      res.json((data ?? []).map(u => ({
        ...u,
        active_rule: ruleMap.get(String(u.id)) ?? null,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /staff/:id/schedule/preview — preview effective days for calendar ────

  r.get('/kviz/api/staff/:id/schedule/preview', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const userId = req.params.id;
    const isSelf = session.id === userId;
    const hasRight = session.role === 'admin' || canDo(session, 'settings.control_schedule', 'view');
    if (!isSelf && !hasRight && !(await isHeadOf(session.id, userId))) {
      res.status(403).json({ error: 'Нет доступа к графику сотрудника' }); return;
    }

    const rawFrom = String(req.query.from || yekToday());
    const rawTo   = String(req.query.to   || addDays(rawFrom, 27));
    if (!isValidDate(rawFrom) || !isValidDate(rawTo)) { res.status(400).json({ error: 'Неверный формат даты (ГГГГ-ММ-ДД)' }); return; }
    const { from, to } = limitRange(rawFrom, rawTo);

    try {
      const days: Record<string, unknown>[] = [];
      let cur = from;
      while (cur <= to) {
        const day = await effectiveDay(userId, cur);
        days.push({ date: cur, ...day });
        cur = addDays(cur, 1);
      }
      res.json(days);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /staff-schedule/import-legacy — one-time import from non-crm rows ──

  r.post('/kviz/api/staff-schedule/import-legacy', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
    const branchId = getActiveBranchId(session);

    try {
      const today = yekToday();
      const daysAgo60 = addDays(today, -60);

      // Get non-crm plan rows from the past 60 days
      const { data: legacyRows, error: le } = await supabase
        .from('control_shift_schedule')
        .select('shift_date,user_name,plan_start,plan_end,role,user_id')
        .eq('branch_id', branchId)
        .neq('source', 'crm')
        .gte('shift_date', daysAgo60)
        .lte('shift_date', today);

      if (le) { res.status(500).json({ error: le.message }); return; }

      let imported = 0;
      for (const row of (legacyRows ?? [])) {
        if (!row.user_id) continue;
        const { error } = await supabase.from('staff_schedule_days')
          .upsert({
            user_id: row.user_id,
            shift_date: row.shift_date,
            is_day_off: false,
            time_from: row.plan_start,
            time_to:   row.plan_end,
            role:      row.role,
            edited_by: 'import-legacy',
            edited_at: new Date().toISOString(),
          }, { onConflict: 'user_id,shift_date', ignoreDuplicates: true });
        if (!error) imported++;
      }

      res.json({ ok: true, imported });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}

function timeToMs(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h * 60 + m) * 60_000;
}
