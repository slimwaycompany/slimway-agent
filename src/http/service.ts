import { Router } from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, canDo } from './auth';
import { getActiveBranchId } from '../core/branch';
import ExcelJS from 'exceljs';
import { checkSql188, checkSql189, checkSql208, evaluateDevices, closeLabelDone, snoozeLabelUnblock, EvalStats } from '../core/deviceService';
import { emitLive } from '../core/liveBus';
import { writeAuditLog } from '../core/audit';

// Lazy check for SQL-220.1 (crm_device_label_types.emoji column)
let _sql2201: boolean | null = null;
async function checkSql2201(): Promise<boolean> {
  if (_sql2201 !== null) return _sql2201;
  try {
    const { error } = await (supabase as any).from('crm_device_label_types').select('emoji').limit(1);
    _sql2201 = !error;
  } catch { _sql2201 = false; }
  return _sql2201!;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const ALLOWED_MIMES = new Set(['image/jpeg','image/png','image/webp','image/gif','application/pdf','application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);

export function buildServiceRouter(): Router {
  const r = Router();

  // ── Permission helpers ───────────────────────────────────────────────────────

  async function isHeadOfBranch(userId: string, branchId: string): Promise<boolean> {
    const { data } = await (supabase as any).from('app_org_units')
      .select('id').eq('kind', 'branch').eq('branch_id', branchId)
      .eq('head_user_id', userId).eq('is_archived', false).maybeSingle();
    return !!data;
  }

  async function canLabels(session: any, action: 'view' | 'edit' | 'status', branchId: string): Promise<boolean> {
    if (session.role === 'admin') return true;
    if (action === 'view'   && can(session, 'service.labels'))             return true;
    if (action === 'edit'   && can(session, 'service.labels', 'edit'))     return true;
    if (action === 'status' && can(session, 'service.labels.status'))      return true;
    return isHeadOfBranch(session.id, branchId);
  }

  async function canPassport(session: any, action: 'view' | 'edit', branchId: string): Promise<boolean> {
    if (session.role === 'admin') return true;
    if (action === 'view' && can(session, 'service.passport'))             return true;
    if (action === 'edit' && can(session, 'service.passport', 'edit'))     return true;
    return isHeadOfBranch(session.id, branchId);
  }

  function canRules(session: any, action: 'view' | 'edit'): boolean {
    if (session.role === 'admin') return true;
    if (action === 'view') return can(session, 'service.rules') || canDo(session, 'service.rules', 'view');
    return can(session, 'service.rules', 'edit') || canDo(session, 'service.rules', 'edit');
  }

  // Evaluate all active branches; returns allRan=false if any was locked
  async function evaluateAllBranches(): Promise<{ allRan: boolean } & Omit<EvalStats, 'ran'>> {
    const { data: branches } = await (supabase as any).from('crm_branches').select('id').eq('is_active', true);
    const branchIds: string[] = (branches ?? []).map((b: any) => b.id as string);
    if (!branchIds.length) return { allRan: true, burning: 0, blocked: 0, tasks_created: 0 };
    const results = await Promise.all(branchIds.map(bid => evaluateDevices(bid)));
    return {
      allRan: results.every(r => r.ran),
      burning: results.reduce((s, r) => s + r.burning, 0),
      blocked: results.reduce((s, r) => s + r.blocked, 0),
      tasks_created: results.reduce((s, r) => s + r.tasks_created, 0),
    };
  }

  // ── POST /kviz/api/service/evaluate — force check now (admin only) ───────────

  r.post('/kviz/api/service/evaluate', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const result = await evaluateAllBranches();
      res.json({ ok: true, burning: result.burning, blocked: result.blocked, tasks_created: result.tasks_created });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/devices ────────────────────────────────────────────

  r.get('/kviz/api/service/devices', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    if (!(await canLabels(session, 'view', branchId))) { res.status(403).json({ error: 'Нет доступа' }); return; }
    if (!(await checkSql188())) { res.json([]); return; }
    try {
      const { data: devices } = await (supabase as any).from('crm_devices')
        .select('id,type_code,number,status,blocked_at')
        .eq('branch_id', branchId).eq('is_virtual', false).neq('status', 'disabled').order('number');
      if (!devices?.length) { res.json([]); return; }

      const { data: deviceTypes } = await supabase.from('crm_device_types').select('code,name');
      const typeNames = new Map((deviceTypes ?? []).map((t: any) => [t.code, t.name]));

      const deviceIds = devices.map((d: any) => d.id);
      const hasEmoji2 = await checkSql2201();
      const labelSel = hasEmoji2
        ? 'id,device_id,label_type_id,counted_from,due_since,snoozed_until,task_card_id,crm_device_label_types(id,name,color,emoji,by_days,by_sessions,block_after_hours,is_active)'
        : 'id,device_id,label_type_id,counted_from,due_since,snoozed_until,task_card_id,crm_device_label_types(id,name,color,by_days,by_sessions,block_after_hours,is_active)';
      const { data: labels } = await (supabase as any).from('crm_device_labels').select(labelSel).in('device_id', deviceIds);

      const now = Date.now();

      const result = devices.map((d: any) => {
        const devLabels = (labels ?? []).filter((l: any) => l.device_id === d.id);
        const typeName = typeNames.get(d.type_code) ?? d.type_code;
        return {
          id: d.id,
          type_code: d.type_code,
          number: d.number,
          name: `${typeName} ${d.number}`,
          status: d.status,
          blocked_at: d.blocked_at ?? null,
          labels: devLabels
            .filter((l: any) => l.crm_device_label_types?.is_active)
            .map((l: any) => {
              const lt = l.crm_device_label_types as any;
              const countedFrom = l.counted_from ? new Date(l.counted_from).getTime() : now;
              const daysElapsed = Math.floor((now - countedFrom) / 86400000);
              return {
                id: l.id,
                label_type_id: lt?.id,
                type_name: lt?.name ?? '',
                color: lt?.color ?? '#ccc',
                emoji: lt?.emoji ?? null,
                due_since: l.due_since ?? null,
                snoozed_until: l.snoozed_until ?? null,
                counted_from: l.counted_from,
                days_elapsed: daysElapsed,
                days_total: lt?.by_days ?? null,
                sessions_total: lt?.by_sessions ?? null,
                block_after_hours: lt?.block_after_hours ?? 24,
              };
            }),
        };
      });
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/labels/:id/done ───────────────────────────────────

  r.post('/kviz/api/service/labels/:id/done', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { comment } = req.body as { comment?: string };
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const { data: label } = await (supabase as any).from('crm_device_labels')
        .select('id,device_id,crm_devices(branch_id)').eq('id', req.params.id).single();
      if (!label) { res.status(404).json({ error: 'Метка не найдена' }); return; }
      const branchId = (label.crm_devices as any)?.branch_id;
      if (!(await canLabels(session, 'edit', branchId))) { res.status(403).json({ error: 'Нет доступа' }); return; }

      await closeLabelDone(req.params.id, session.id, session.display_name, comment);
      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'done', actor: session.display_name, details: { comment } });
      const ev = await evaluateDevices(branchId);
      if (!ev.ran) { res.status(503).json({ error: 'Расчёт занят, попробуйте через минуту' }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/labels/:id/unblock ────────────────────────────────

  r.post('/kviz/api/service/labels/:id/unblock', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { comment } = req.body as { comment?: string };
    if (!comment?.trim()) { res.status(400).json({ error: 'Комментарий обязателен' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const { data: label } = await (supabase as any).from('crm_device_labels')
        .select('id,device_id,crm_devices(branch_id)').eq('id', req.params.id).single();
      if (!label) { res.status(404).json({ error: 'Метка не найдена' }); return; }
      const branchId = (label.crm_devices as any)?.branch_id;
      if (!(await canLabels(session, 'status', branchId))) { res.status(403).json({ error: 'Нет доступа' }); return; }

      await snoozeLabelUnblock(req.params.id, session.id, session.display_name, comment.trim());
      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'unblock', actor: session.display_name, details: { comment } });
      let ev = await evaluateDevices(branchId);
      for (let attempt = 1; attempt < 3 && !ev.ran; attempt++) {
        await new Promise(r => setTimeout(r, 1000));
        ev = await evaluateDevices(branchId);
      }
      if (!ev.ran) { emitLive({ topic: 'schedule' }); emitLive({ topic: 'service' }); }
      // return remaining active labels for this device so the client can show them
      const { data: remaining } = await (supabase as any).from('crm_device_labels')
        .select('id,crm_device_label_types(name)')
        .eq('device_id', label.device_id).is('done_at', null).is('snoozed_until', null);
      const remainingNames: string[] = (remaining ?? []).map((l: any) => l.crm_device_label_types?.name ?? '').filter(Boolean);
      res.json({ ok: true, remainingNames });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/label-types (admin only) ───────────────────────────

  r.get('/kviz/api/service/label-types', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const canSeeTypes = session.role === 'admin'
      || canDo(session, 'service.labels', 'edit') || can(session, 'service.labels', 'edit')
      || canRules(session, 'view')
      || can(session, 'settings.devices');
    if (!canSeeTypes) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const hasEmoji = await checkSql2201();
      const sel = hasEmoji
        ? 'id,code,name,color,emoji,device_types,by_days,by_sessions,block_after_hours,sort,is_active'
        : 'id,code,name,color,device_types,by_days,by_sessions,block_after_hours,sort,is_active';
      const { data } = await (supabase as any).from('crm_device_label_types').select(sel).order('sort');
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/label-types ──────────────────────────────────────

  r.post('/kviz/api/service/label-types', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.devices', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name || !b.code) { res.status(400).json({ error: 'Укажите код и название' }); return; }
      const byDays      = b.by_days      != null && b.by_days      !== '' ? Number(b.by_days)      : null;
      const bySessions  = b.by_sessions  != null && b.by_sessions  !== '' ? Number(b.by_sessions)  : null;
      const blockHours  = b.block_after_hours != null ? Number(b.block_after_hours) : 24;
      if (byDays     != null && (byDays     < 0 || !Number.isFinite(byDays)))    { res.status(400).json({ error: 'Дней: число от 0' }); return; }
      if (bySessions != null && (bySessions < 1 || !Number.isFinite(bySessions))) { res.status(400).json({ error: 'Сессий: число от 1' }); return; }
      if (blockHours < 0 || !Number.isFinite(blockHours)) { res.status(400).json({ error: 'Часов блокировки: число от 0' }); return; }
      const row: Record<string, unknown> = {
        code: String(b.code), name: String(b.name),
        color: String(b.color || '#888888'),
        device_types: Array.isArray(b.device_types) ? b.device_types : [],
        by_days: byDays, by_sessions: bySessions, block_after_hours: blockHours,
        sort: Number(b.sort ?? 0),
        is_active: b.is_active !== false,
      };
      if ((await checkSql2201()) && 'emoji' in b) row.emoji = b.emoji ? String(b.emoji).trim() || null : null;
      const { data, error } = await (supabase as any).from('crm_device_label_types').insert(row).select().single();
      if (error) { res.status(400).json({ error: 'Не удалось сохранить' }); return; }
      await writeAuditLog({ entity_type: 'device_label_type', entity_id: data.id, action: 'create', actor: session.display_name });
      const ev = await evaluateAllBranches();
      res.json({ ...data, _eval: { burning: ev.burning, blocked: ev.blocked, tasks_created: ev.tasks_created } });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PATCH /kviz/api/service/label-types/:id — appearance only (name/color/emoji/sort/is_active) ──

  r.patch('/kviz/api/service/label-types/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'settings.devices', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name      !== undefined) upd.name      = String(b.name);
      if (b.color     !== undefined) upd.color     = String(b.color);
      if (b.emoji     !== undefined && (await checkSql2201())) upd.emoji = b.emoji ? String(b.emoji).trim() || null : null;
      if (b.sort      !== undefined) upd.sort      = Number(b.sort);
      if (b.is_active !== undefined) {
        upd.is_active = Boolean(b.is_active);
        if (!b.is_active) {
          const { data: affectedLabels } = await (supabase as any).from('crm_device_labels')
            .select('id').eq('label_type_id', req.params.id).not('due_since', 'is', null);
          for (const lbl of (affectedLabels ?? []) as any[]) {
            await (supabase as any).from('crm_device_labels').update({ due_since: null, snoozed_until: null }).eq('id', lbl.id);
          }
        }
      }
      const { data, error } = await (supabase as any).from('crm_device_label_types')
        .update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(400).json({ error: 'Не удалось сохранить' }); return; }
      await writeAuditLog({ entity_type: 'device_label_type', entity_id: req.params.id, action: 'update_appearance', actor: session.display_name, details: upd });
      if ('is_active' in upd) {
        const ev = await evaluateAllBranches();
        res.json({ ...data, _eval: { burning: ev.burning, blocked: ev.blocked, tasks_created: ev.tasks_created } });
      } else {
        res.json(data);
      }
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PATCH /kviz/api/service/label-types/:id/rules — rules only (by_days/by_sessions/block_after_hours/device_types) ──

  r.patch('/kviz/api/service/label-types/:id/rules', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canRules(session, 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const b = req.body as Record<string, unknown>;
      const { data: before } = await (supabase as any).from('crm_device_label_types')
        .select('by_days,by_sessions,block_after_hours,device_types').eq('id', req.params.id).single();
      if (!before) { res.status(404).json({ error: 'Тип не найден' }); return; }
      const upd: Record<string, unknown> = {};
      if (b.device_types !== undefined) upd.device_types = Array.isArray(b.device_types) ? b.device_types : [];
      if (b.by_days !== undefined) {
        const v = b.by_days !== '' && b.by_days != null ? Number(b.by_days) : null;
        if (v != null && (v < 0 || !Number.isFinite(v))) { res.status(400).json({ error: 'Дней: число от 0' }); return; }
        upd.by_days = v;
      }
      if (b.by_sessions !== undefined) {
        const v = b.by_sessions !== '' && b.by_sessions != null ? Number(b.by_sessions) : null;
        if (v != null && (v < 1 || !Number.isFinite(v))) { res.status(400).json({ error: 'Сессий: число от 1' }); return; }
        upd.by_sessions = v;
      }
      if (b.block_after_hours !== undefined) {
        const v = Number(b.block_after_hours);
        if (v < 0 || !Number.isFinite(v)) { res.status(400).json({ error: 'Часов блокировки: число от 0' }); return; }
        upd.block_after_hours = v;
      }
      if (!Object.keys(upd).length) { res.json({ ok: true }); return; }
      const { data, error } = await (supabase as any).from('crm_device_label_types')
        .update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(400).json({ error: 'Не удалось сохранить' }); return; }
      await writeAuditLog({ entity_type: 'device_label_type', entity_id: req.params.id, action: 'update_rules', actor: session.display_name, details: { before, after: upd } });
      const ev = await evaluateAllBranches();
      res.json({ ...data, _eval: { burning: ev.burning, blocked: ev.blocked, tasks_created: ev.tasks_created } });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/label-types/:id/impact — preview effect of rule change ──

  r.get('/kviz/api/service/label-types/:id/impact', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canRules(session, 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!(await checkSql188())) { res.json({ current_overdue: 0, after_overdue: null, would_block_now: 0 }); return; }
    try {
      const byDays = req.query.by_days != null && req.query.by_days !== '' ? Number(req.query.by_days) : null;
      const blockHours = req.query.block_after_hours != null ? Number(req.query.block_after_hours) : 24;
      const { data: labels } = await (supabase as any).from('crm_device_labels')
        .select('counted_from,due_since,snoozed_until,done_at').eq('label_type_id', req.params.id);
      const active = (labels ?? []).filter((l: any) => !l.done_at);
      const current_overdue = active.filter((l: any) => l.due_since).length;
      let after_overdue: number | null = null;
      let would_block_now = 0;
      if (byDays != null && byDays >= 0) {
        const now = Date.now();
        const wouldFire = active.filter((l: any) => {
          if (!l.counted_from) return false;
          return (now - new Date(l.counted_from).getTime()) / 86400000 >= byDays;
        });
        after_overdue = wouldFire.length;
        would_block_now = wouldFire.filter((l: any) => {
          const snoozed = l.snoozed_until && new Date(l.snoozed_until) > new Date();
          if (snoozed) return false;
          const fireAt = new Date(l.counted_from).getTime() + byDays * 86400000;
          return (now - fireAt) / 3600000 >= blockHours;
        }).length;
      }
      res.json({ current_overdue, after_overdue, would_block_now });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/label-types/:id/device-overrides ──

  r.get('/kviz/api/service/label-types/:id/device-overrides', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canRules(session, 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!(await checkSql208())) { res.json([]); return; }
    try {
      const { data } = await (supabase as any).from('crm_device_label_settings')
        .select('device_id,is_enabled,by_days,by_sessions,block_after_hours,crm_devices(type_code,number)')
        .eq('label_type_id', req.params.id);
      res.json((data ?? []).map((s: any) => ({
        device_id: s.device_id,
        is_enabled: s.is_enabled,
        by_days: s.by_days,
        by_sessions: s.by_sessions,
        block_after_hours: s.block_after_hours,
        type_code: s.crm_devices?.type_code,
        number: s.crm_devices?.number,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/labels/:id/manual ─────────────────────────────────
  // Set counted_from manually (Настройки: "Обслуживали…")

  r.post('/kviz/api/service/labels/:id/manual', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const { date } = req.body as { date?: string };
      if (!date) { res.status(400).json({ error: 'Укажите дату' }); return; }
      const { data: label } = await (supabase as any).from('crm_device_labels')
        .select('device_id,label_type_id,crm_devices(branch_id)').eq('id', req.params.id).single();
      if (!label) { res.status(404).json({ error: 'Метка не найдена' }); return; }
      const branchId = (label.crm_devices as any)?.branch_id ?? null;
      await (supabase as any).from('crm_device_labels').update({ counted_from: new Date(date).toISOString(), due_since: null, snoozed_until: null }).eq('id', req.params.id);
      const { error: logErr } = await (supabase as any).from('crm_device_service_log').insert({
        device_id: label.device_id, label_type_id: label.label_type_id, branch_id: branchId,
        kind: 'manual', comment: `Вручную: ${date}`, sessions_count: null,
        done_at: new Date().toISOString(), done_by_user_id: session.id, done_by_name: session.display_name,
      });
      if (logErr) console.error('[service] manual log:', logErr.message);
      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'manual', actor: session.display_name, details: { date } });
      await evaluateDevices((label.crm_devices as any)?.branch_id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/device-types ──────────────────────────────────────

  r.get('/kviz/api/service/device-types', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canRules(session, 'view') && !can(session, 'settings.devices')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const { data } = await supabase.from('crm_device_types').select('code,name').order('name');
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/devices/:id — passport ────────────────────────────

  r.get('/kviz/api/service/devices/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.status(503).json({ error: 'Выполните SQL-189' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices')
        .select('id,type_code,number,status,branch_id,serial_number,model,supplier,purchased_at,installed_at,warranty_until,passport_extra,notes,blocked_at,photo_path')
        .eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'view', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const { data: deviceType } = await supabase.from('crm_device_types').select('code,name').eq('code', device.type_code).maybeSingle();
      let photoUrl: string | null = null;
      if (device.photo_path) {
        const { data: su } = await supabase.storage.from('device-files').createSignedUrl(String(device.photo_path), 3600);
        photoUrl = su?.signedUrl ?? null;
      }
      res.json({ ...device, type_name: (deviceType as any)?.name ?? device.type_code, labels: [], photo_url: photoUrl });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PATCH /kviz/api/service/devices/:id — update passport fields ─────────────

  r.patch('/kviz/api/service/devices/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.status(503).json({ error: 'Выполните SQL-189' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices')
        .select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'edit', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if ('serial_number'  in b) upd.serial_number  = b.serial_number  ? String(b.serial_number)  : null;
      if ('model'          in b) upd.model          = b.model          ? String(b.model)          : null;
      if ('supplier'       in b) upd.supplier       = b.supplier       ? String(b.supplier)       : null;
      if ('purchased_at'   in b) upd.purchased_at   = b.purchased_at   ? String(b.purchased_at)   : null;
      if ('installed_at'   in b) upd.installed_at   = b.installed_at   ? String(b.installed_at)   : null;
      if ('warranty_until' in b) upd.warranty_until = b.warranty_until ? String(b.warranty_until) : null;
      if ('notes'          in b) upd.notes          = b.notes          ? String(b.notes)          : null;
      if ('passport_extra' in b) upd.passport_extra = Array.isArray(b.passport_extra) ? b.passport_extra : [];
      if (!Object.keys(upd).length) { res.json({ ok: true }); return; }
      await (supabase as any).from('crm_devices').update(upd).eq('id', req.params.id);
      await writeAuditLog({ entity_type: 'device', entity_id: req.params.id, action: 'update_passport', actor: session.display_name, details: upd });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/devices/:id/log — service log ─────────────────────

  r.get('/kviz/api/service/devices/:id/log', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.status(503).json({ error: 'Выполните SQL-189' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'view', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const { data: log } = await (supabase as any).from('crm_device_service_log')
        .select('id,device_id,label_type_id,kind,done_by_name,comment,sessions_count,done_at')
        .eq('device_id', req.params.id).order('done_at', { ascending: false }).limit(100);
      // attach signed file URLs
      const logIds = (log ?? []).map((e: any) => e.id);
      let filesByLog: Record<string, any[]> = {};
      if (logIds.length && (await checkSql189())) {
        const { data: files } = await (supabase as any).from('crm_device_files')
          .select('id,service_log_id,name,mime,path,size_bytes').in('service_log_id', logIds).eq('is_deleted', false);
        for (const f of (files ?? [])) {
          const { data: su } = await supabase.storage.from('device-files').createSignedUrl(String(f.path), 600);
          if (!filesByLog[f.service_log_id]) filesByLog[f.service_log_id] = [];
          filesByLog[f.service_log_id].push({ ...f, url: su?.signedUrl ?? '' });
        }
      }
      res.json((log ?? []).map((e: any) => ({ ...e, actor: e.done_by_name, note: e.comment, created_at: e.done_at, files: filesByLog[e.id] ?? [] })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/devices/:id/log — add manual work entry ───────────

  r.post('/kviz/api/service/devices/:id/log', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.status(503).json({ error: 'Выполните SQL-189' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'edit', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const { note } = req.body as { note?: string };
      if (!note?.trim()) { res.status(400).json({ error: 'Комментарий обязателен' }); return; }
      const { data: entry, error } = await (supabase as any).from('crm_device_service_log').insert({
        device_id: req.params.id, branch_id: device.branch_id, kind: 'manual',
        done_by_name: session.display_name, done_by_user_id: session.id,
        comment: note.trim(), sessions_count: null, done_at: new Date().toISOString(),
      }).select().single();
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAuditLog({ entity_type: 'device_log', entity_id: entry.id, action: 'manual_work', actor: session.display_name });
      res.json(entry);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/devices/:id/done-report — done with files ─────────
  // Multipart: comment (text field) + up to 10 files; replaces JSON /labels/:id/done when files are attached

  r.post('/kviz/api/service/labels/:id/done-report', upload.array('files', 10), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const { data: label } = await (supabase as any).from('crm_device_labels')
        .select('id,device_id,crm_devices(branch_id)').eq('id', req.params.id).single();
      if (!label) { res.status(404).json({ error: 'Метка не найдена' }); return; }
      const branchId = (label.crm_devices as any)?.branch_id;
      if (!(await canLabels(session, 'edit', branchId))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';

      // close the label
      await closeLabelDone(req.params.id, session.id, session.display_name, comment || undefined);

      // get the just-created log entry
      const { data: logEntry } = await (supabase as any).from('crm_device_service_log')
        .select('id').eq('device_id', label.device_id).eq('kind', 'done').order('done_at', { ascending: false }).limit(1).single();

      // upload files if sql-189 is ready and files provided
      const files = req.files as Express.Multer.File[] | undefined;
      if (files?.length && logEntry && (await checkSql189())) {
        for (const file of files) {
          if (!ALLOWED_MIMES.has(file.mimetype)) continue;
          const ext = file.originalname.split('.').pop() ?? 'bin';
          const path = `service/${label.device_id}/${logEntry.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
          const { error: upErr } = await supabase.storage.from('device-files').upload(path, file.buffer, { contentType: file.mimetype });
          if (!upErr) {
            await (supabase as any).from('crm_device_files').insert({
              device_id: label.device_id, service_log_id: logEntry.id,
              path, name: file.originalname, mime: file.mimetype, size_bytes: file.size, is_deleted: false,
            });
          }
        }
      }

      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'done', actor: session.display_name, details: { comment } });
      const ev2 = await evaluateDevices(branchId);
      if (!ev2.ran) { res.status(503).json({ error: 'Расчёт занят, попробуйте через минуту' }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/devices/:id/photo — upload device photo ───────────

  r.post('/kviz/api/service/devices/:id/photo', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не передан' }); return; }
    if (!req.file.mimetype.startsWith('image/')) { res.status(400).json({ error: 'Формат не поддерживается' }); return; }
    const MAX_PHOTO_MB = 10;
    if (req.file.size > MAX_PHOTO_MB * 1024 * 1024) { res.status(400).json({ error: `Файл больше ${MAX_PHOTO_MB} МБ` }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id,photo_path').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'edit', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const ext = req.file.originalname.split('.').pop() ?? 'jpg';
      const path = `service/${req.params.id}/photo/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from('device-files').upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: true });
      if (upErr) {
        console.error('[service] photo upload:', upErr.message);
        const msg = /not found|does not exist/i.test(upErr.message)
          ? 'Хранилище не создано, выполните SQL-231'
          : `Ошибка загрузки фото: ${upErr.message}`;
        res.status(500).json({ error: msg }); return;
      }
      const { error: dbErr } = await (supabase as any).from('crm_devices').update({ photo_path: path }).eq('id', req.params.id);
      if (dbErr) { console.error('[service] photo db update:', dbErr.message); res.status(500).json({ error: `Ошибка сохранения пути: ${dbErr.message}` }); return; }
      // delete old photo only after new one is saved
      if (device.photo_path) {
        await supabase.storage.from('device-files').remove([String(device.photo_path)]);
      }
      const { data: su } = await supabase.storage.from('device-files').createSignedUrl(path, 3600);
      await writeAuditLog({ entity_type: 'device', entity_id: req.params.id, action: 'photo_upload', actor: session.display_name });
      res.json({ ok: true, photo_url: su?.signedUrl ?? '' });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── DELETE /kviz/api/service/devices/:id/photo — remove device photo ──────────

  r.delete('/kviz/api/service/devices/:id/photo', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id,photo_path').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'edit', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      if (device.photo_path) {
        await supabase.storage.from('device-files').remove([String(device.photo_path)]);
        await (supabase as any).from('crm_devices').update({ photo_path: null }).eq('id', req.params.id);
      }
      await writeAuditLog({ entity_type: 'device', entity_id: req.params.id, action: 'photo_delete', actor: session.display_name });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/devices/:id/files — upload passport file ──────────

  r.post('/kviz/api/service/devices/:id/files', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.status(503).json({ error: 'Выполните SQL-189' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не передан' }); return; }
    if (!ALLOWED_MIMES.has(req.file.mimetype)) { res.status(400).json({ error: 'Недопустимый тип файла' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'edit', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const { originalname, mimetype, buffer, size } = req.file;
      const ext = originalname.split('.').pop() ?? 'bin';
      const path = `service/${req.params.id}/passport/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const { error: upErr } = await supabase.storage.from('device-files').upload(path, buffer, { contentType: mimetype });
      if (upErr) { res.status(500).json({ error: 'Ошибка загрузки файла' }); return; }
      const { data: row, error: dbErr } = await (supabase as any).from('crm_device_files').insert({
        device_id: req.params.id, service_log_id: null, path, name: originalname, mime: mimetype, size_bytes: size, is_deleted: false,
      }).select().single();
      if (dbErr) { await supabase.storage.from('device-files').remove([path]); res.status(400).json({ error: dbErr.message }); return; }
      const { data: su } = await supabase.storage.from('device-files').createSignedUrl(path, 600);
      await writeAuditLog({ entity_type: 'device_file', entity_id: row.id, action: 'upload', actor: session.display_name });
      res.json({ ...row, url: su?.signedUrl ?? '' });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/devices/:id/files — list passport files ────────────

  r.get('/kviz/api/service/devices/:id/files', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.json([]); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'view', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const { data: files } = await (supabase as any).from('crm_device_files')
        .select('id,name,mime,path,size_bytes,uploaded_at').eq('device_id', req.params.id).is('service_log_id', null).eq('is_deleted', false).order('uploaded_at');
      const result = [];
      for (const f of (files ?? [])) {
        const { data: su } = await supabase.storage.from('device-files').createSignedUrl(String(f.path), 600);
        result.push({ ...f, url: su?.signedUrl ?? '' });
      }
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── DELETE /kviz/api/service/files/:id — soft-delete file ───────────────────

  r.delete('/kviz/api/service/files/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql189())) { res.status(503).json({ error: 'Выполните SQL-189' }); return; }
    try {
      const { data: file } = await (supabase as any).from('crm_device_files')
        .select('id,device_id,crm_devices(branch_id)').eq('id', req.params.id).single();
      if (!file) { res.status(404).json({ error: 'Файл не найден' }); return; }
      const branchId = (file.crm_devices as any)?.branch_id;
      if (session.role !== 'admin' && !(await isHeadOfBranch(session.id, branchId))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      await (supabase as any).from('crm_device_files').update({ is_deleted: true }).eq('id', req.params.id);
      await writeAuditLog({ entity_type: 'device_file', entity_id: req.params.id, action: 'delete', actor: session.display_name });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/devices/:id/sessions — attended bookings by day ────

  r.get('/kviz/api/service/devices/:id/sessions', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices').select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'view', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }
      const days = Number(req.query.days ?? 90);
      const TZ_OFFSET = 5 * 60; // UTC+5 in minutes
      const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
      const { data, count } = await (supabase as any).from('crm_bookings')
        .select('starts_at', { count: 'exact' } as any)
        .eq('device_id', req.params.id).eq('status', 'attended')
        .gte('starts_at', cutoff).order('starts_at');
      const byDay = new Map<string, number>();
      for (const r of data ?? []) {
        const d = new Date(new Date(r.starts_at).getTime() + TZ_OFFSET * 60_000);
        const key = d.toISOString().slice(0, 10);
        byDay.set(key, (byDay.get(key) ?? 0) + 1);
      }
      // zero-fill: generate all calendar days in the range (UTC+5)
      const nowUt5 = new Date(Date.now() + TZ_OFFSET * 60_000);
      const result: { date: string; count: number }[] = [];
      for (let i = days - 1; i >= 0; i--) {
        const key = new Date(nowUt5.getTime() - i * 86400_000).toISOString().slice(0, 10);
        result.push({ date: key, count: byDay.get(key) ?? 0 });
      }
      res.json({ total: count ?? 0, days: result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/devices/:id/label-settings ─────────────────────────
  // Returns all applicable label types for the device, with per-device overrides

  r.get('/kviz/api/service/devices/:id/label-settings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices')
        .select('id,branch_id,type_code').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'view', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }

      const { data: types } = await (supabase as any).from('crm_device_label_types')
        .select('id,name,color,device_types,by_days,by_sessions,block_after_hours').eq('is_active', true);
      const applicable = (types ?? []).filter((t: any) => !t.device_types?.length || t.device_types.includes(device.type_code));

      let overrideMap = new Map<string, any>();
      if (await checkSql208()) {
        const { data: overrides } = await (supabase as any).from('crm_device_label_settings')
          .select('label_type_id,is_enabled,by_days,by_sessions,block_after_hours')
          .eq('device_id', req.params.id);
        for (const o of overrides ?? []) overrideMap.set(o.label_type_id, o);
      }

      const result = applicable.map((t: any) => {
        const ov = overrideMap.get(t.id);
        return {
          label_type_id: t.id, type_name: t.name, type_color: t.color,
          is_enabled: ov ? ov.is_enabled !== false : true,
          by_days: ov?.by_days ?? null,
          by_sessions: ov?.by_sessions ?? null,
          block_after_hours: ov?.block_after_hours ?? null,
          default_by_days: t.by_days, default_by_sessions: t.by_sessions, default_block_hours: t.block_after_hours,
        };
      });
      res.json({ settings: result, sql208: await checkSql208() });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PUT /kviz/api/service/devices/:id/label-settings ─────────────────────────
  // Upsert per-device label settings; body: { label_type_id, is_enabled, by_days?, by_sessions?, block_after_hours? }

  r.put('/kviz/api/service/devices/:id/label-settings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql208())) { res.status(503).json({ error: 'Выполните SQL-208' }); return; }
    try {
      const { data: device } = await (supabase as any).from('crm_devices')
        .select('id,branch_id').eq('id', req.params.id).single();
      if (!device) { res.status(404).json({ error: 'Аппарат не найден' }); return; }
      if (!(await canPassport(session, 'edit', device.branch_id))) { res.status(403).json({ error: 'Нет доступа' }); return; }

      const b = req.body as Record<string, unknown>;
      if (!b.label_type_id) { res.status(400).json({ error: 'label_type_id обязателен' }); return; }

      const row: Record<string, unknown> = {
        device_id: req.params.id, label_type_id: b.label_type_id,
        is_enabled: b.is_enabled !== false,
        by_days: b.by_days != null ? Number(b.by_days) : null,
        by_sessions: b.by_sessions != null ? Number(b.by_sessions) : null,
        block_after_hours: b.block_after_hours != null ? Number(b.block_after_hours) : null,
      };
      const { error } = await (supabase as any).from('crm_device_label_settings')
        .upsert(row, { onConflict: 'device_id,label_type_id' });
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAuditLog({ entity_type: 'device_label_settings', entity_id: req.params.id, action: 'upsert', actor: session.display_name, details: { label_type_id: b.label_type_id } });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/report — service work report ───────────────────────
  // Query: from, to, device_id, label_type_id, done_by_user_id, format (json|xlsx)

  r.get('/kviz/api/service/report', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const branchId = getActiveBranchId(session);
      if (!(await canLabels(session, 'view', branchId))) { res.status(403).json({ error: 'Нет доступа' }); return; }

      const { from, to, device_id, label_type_id, done_by_user_id, format } = req.query as Record<string, string>;

      let q = (supabase as any).from('crm_device_service_log')
        .select(`id,done_at,done_by_name,kind,comment,sessions_count,
          crm_devices!inner(id,number,type_code,crm_device_types(name,short_name)),
          crm_device_label_types(name,color)`)
        .eq('branch_id', branchId)
        .order('done_at', { ascending: false })
        .limit(1000);

      if (from) q = q.gte('done_at', from);
      if (to)   q = q.lte('done_at', to + 'T23:59:59');
      if (device_id) q = q.eq('device_id', device_id);
      if (label_type_id) q = q.eq('label_type_id', label_type_id);
      if (done_by_user_id) q = q.eq('done_by_user_id', done_by_user_id);

      // Add due_since, task_card_id if SQL-208 is done
      const sql208 = await checkSql208();
      if (sql208) q = q.select(`id,done_at,done_by_name,kind,comment,sessions_count,due_since,task_card_id,
        crm_devices!inner(id,number,type_code,crm_device_types(name,short_name)),
        crm_device_label_types(name,color)`);

      const { data: rows, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }

      const mapped = (rows ?? []).map((r: any) => {
        const dev = r.crm_devices;
        const dt = dev?.crm_device_types;
        const lt = r.crm_device_label_types;
        const deviceName = `${dt?.short_name || dt?.name || dev?.type_code || ''} ${dev?.number || ''}`.trim();
        let hoursFromBurning: number | null = null;
        if (sql208 && r.due_since && r.done_at) {
          hoursFromBurning = Math.round((new Date(r.done_at).getTime() - new Date(r.due_since).getTime()) / 36000) / 100;
        }
        return {
          id: r.id, done_at: r.done_at, done_by_name: r.done_by_name, kind: r.kind,
          comment: r.comment, sessions_count: r.sessions_count,
          device_name: deviceName, device_id: dev?.id,
          label_name: lt?.name ?? null, label_color: lt?.color ?? null,
          task_card_id: sql208 ? r.task_card_id : undefined,
          due_since: sql208 ? r.due_since : undefined,
          hours_from_burning: hoursFromBurning,
        };
      });

      if (format === 'xlsx') {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Отчёт сервиса');
        ws.columns = [
          { header: 'Дата', key: 'done_at', width: 20 },
          { header: 'Аппарат', key: 'device_name', width: 20 },
          { header: 'Метка', key: 'label_name', width: 24 },
          { header: 'Вид', key: 'kind', width: 10 },
          { header: 'Кто', key: 'done_by_name', width: 20 },
          { header: 'Часов от загорания', key: 'hours_from_burning', width: 20 },
          { header: 'Сеансов', key: 'sessions_count', width: 10 },
          { header: 'Комментарий', key: 'comment', width: 40 },
        ];
        const KIND_RU: Record<string, string> = { done: 'Выполнено', unblock: 'Снято на сутки', manual: 'Вручную' };
        for (const row of mapped) {
          ws.addRow({
            done_at: row.done_at ? new Date(row.done_at).toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' }) : '',
            device_name: row.device_name, label_name: row.label_name ?? '',
            kind: KIND_RU[row.kind] ?? row.kind, done_by_name: row.done_by_name ?? '',
            hours_from_burning: row.hours_from_burning ?? '',
            sessions_count: row.sessions_count ?? '', comment: row.comment ?? '',
          });
        }
        const buf = await wb.xlsx.writeBuffer();
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="service-report.xlsx"');
        res.send(buf);
        return;
      }

      res.json(mapped);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
