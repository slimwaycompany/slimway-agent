import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { getActiveBranchId } from '../core/branch';
import { checkSql188, evaluateDevices, closeLabelDone, snoozeLabelUnblock } from '../core/deviceService';
import { writeAuditLog } from '../core/audit';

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
      const { data: labels } = await (supabase as any).from('crm_device_labels')
        .select('id,device_id,label_type_id,counted_from,due_since,snoozed_until,task_card_id,crm_device_label_types(id,name,color,by_days,by_sessions,block_after_hours,is_active)')
        .in('device_id', deviceIds);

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

      await closeLabelDone(req.params.id, session.display_name, comment);
      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'done', actor: session.display_name, details: { comment } });
      await evaluateDevices(branchId);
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

      await snoozeLabelUnblock(req.params.id, session.display_name, comment.trim());
      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'unblock', actor: session.display_name, details: { comment } });
      await evaluateDevices(branchId);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /kviz/api/service/label-types (admin only) ───────────────────────────

  r.get('/kviz/api/service/label-types', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const { data } = await (supabase as any).from('crm_device_label_types')
        .select('id,code,name,color,device_types,by_days,by_sessions,block_after_hours,sort,is_active')
        .order('sort');
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /kviz/api/service/label-types ──────────────────────────────────────

  r.post('/kviz/api/service/label-types', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name || !b.code) { res.status(400).json({ error: 'Укажите код и название' }); return; }
      const row: Record<string, unknown> = {
        code: String(b.code), name: String(b.name),
        color: String(b.color || '#888888'),
        device_types: Array.isArray(b.device_types) ? b.device_types : [],
        by_days: b.by_days != null && b.by_days !== '' ? Number(b.by_days) : null,
        by_sessions: b.by_sessions != null && b.by_sessions !== '' ? Number(b.by_sessions) : null,
        block_after_hours: Number(b.block_after_hours ?? 24),
        sort: Number(b.sort ?? 0),
        is_active: b.is_active !== false,
      };
      const { data, error } = await (supabase as any).from('crm_device_label_types').insert(row).select().single();
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAuditLog({ entity_type: 'device_label_type', entity_id: data.id, action: 'create', actor: session.display_name });
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PATCH /kviz/api/service/label-types/:id ──────────────────────────────────

  r.patch('/kviz/api/service/label-types/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    if (!(await checkSql188())) { res.status(503).json({ error: 'Выполните SQL-188' }); return; }
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name         !== undefined) upd.name           = String(b.name);
      if (b.color        !== undefined) upd.color          = String(b.color);
      if (b.device_types !== undefined) upd.device_types   = Array.isArray(b.device_types) ? b.device_types : [];
      if (b.by_days      !== undefined) upd.by_days        = b.by_days !== '' && b.by_days != null ? Number(b.by_days) : null;
      if (b.by_sessions  !== undefined) upd.by_sessions    = b.by_sessions !== '' && b.by_sessions != null ? Number(b.by_sessions) : null;
      if (b.block_after_hours !== undefined) upd.block_after_hours = Number(b.block_after_hours);
      if (b.sort         !== undefined) upd.sort           = Number(b.sort);
      if (b.is_active    !== undefined) {
        upd.is_active = Boolean(b.is_active);
        // When disabling: unblock all devices blocked by this label type
        if (!b.is_active) {
          const { data: affectedLabels } = await (supabase as any).from('crm_device_labels')
            .select('id,device_id').eq('label_type_id', req.params.id).not('due_since', 'is', null);
          for (const lbl of (affectedLabels ?? []) as any[]) {
            await (supabase as any).from('crm_device_labels').update({ due_since: null, snoozed_until: null }).eq('id', lbl.id);
          }
        }
      }
      const { data, error } = await (supabase as any).from('crm_device_label_types')
        .update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAuditLog({ entity_type: 'device_label_type', entity_id: req.params.id, action: 'update', actor: session.display_name, details: upd });
      res.json(data);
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
        .select('device_id,crm_devices(branch_id)').eq('id', req.params.id).single();
      if (!label) { res.status(404).json({ error: 'Метка не найдена' }); return; }
      await (supabase as any).from('crm_device_labels').update({ counted_from: new Date(date).toISOString(), due_since: null, snoozed_until: null }).eq('id', req.params.id);
      await (supabase as any).from('crm_device_service_log').insert({
        device_id: label.device_id, label_id: req.params.id, kind: 'manual', actor: session.display_name, note: `Вручную: ${date}`, sessions_count: null,
      }).select();
      await writeAuditLog({ entity_type: 'device_label', entity_id: req.params.id, action: 'manual', actor: session.display_name, details: { date } });
      await evaluateDevices((label.crm_devices as any)?.branch_id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
