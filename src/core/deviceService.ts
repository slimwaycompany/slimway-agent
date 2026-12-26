import { supabase } from '../db/supabase';
import { acquireLock, releaseLock } from './lock';
import { createCard, moveCard } from './tasks';
import { emitLive } from './liveBus';

// Guard — false until SQL-188 creates crm_device_labels
let _sql188: boolean | null = null;
export async function checkSql188(): Promise<boolean> {
  if (_sql188 !== null) return _sql188;
  const { error } = await supabase.from('crm_device_labels' as any).select('id').limit(1);
  _sql188 = !error;
  return _sql188;
}
export function resetSql188Cache(): void { _sql188 = null; }

// Guard — false until SQL-189 creates crm_device_files
let _sql189: boolean | null = null;
export async function checkSql189(): Promise<boolean> {
  if (_sql189 !== null) return _sql189;
  const { error } = await (supabase as any).from('crm_device_files').select('id').limit(1);
  _sql189 = !error;
  return _sql189;
}
export function resetSql189Cache(): void { _sql189 = null; }

// Guard — false until SQL-208 creates crm_device_label_settings (also adds task_card_id/due_since to log)
let _sql208: boolean | null = null;
export async function checkSql208(): Promise<boolean> {
  if (_sql208 !== null) return _sql208;
  const { error } = await (supabase as any).from('crm_device_label_settings').select('device_id').limit(1);
  _sql208 = !error;
  return _sql208;
}
export function resetSql208Cache(): void { _sql208 = null; }

export interface EvalStats { ran: boolean; burning: number; blocked: number; tasks_created: number }
const _ZERO: EvalStats = { ran: false, burning: 0, blocked: 0, tasks_created: 0 };

// Throttle: at most once per 10 min per branch (fire-and-forget from schedule/day)
const _evalThrottle = new Map<string, number>();
export function triggerEvaluate(branchId: string): void {
  const now = Date.now();
  if (now - (_evalThrottle.get(branchId) ?? 0) < 10 * 60 * 1000) return;
  _evalThrottle.set(branchId, now);
  evaluateDevices(branchId).catch(e => console.error('[deviceService] evaluate:', e));
}

export async function evaluateDevices(branchId: string): Promise<EvalStats> {
  if (!(await checkSql188())) return _ZERO;
  const lockKey = `device_eval_${branchId}`;
  const locked = await acquireLock(lockKey, 60);
  if (!locked) return _ZERO;
  try {
    const stats = await _doEvaluate(branchId);
    emitLive({ topic: 'schedule' });
    emitLive({ topic: 'service' });
    return { ran: true, ...stats };
  } finally {
    await releaseLock(lockKey);
  }
}

async function _doEvaluate(branchId: string): Promise<{ burning: number; blocked: number; tasks_created: number }> {
  const { data: devices } = await (supabase as any).from('crm_devices')
    .select('id,type_code,number,branch_id,status,blocked_at,blocked_prev_status')
    .eq('branch_id', branchId).eq('is_virtual', false).neq('status', 'disabled');
  if (!devices?.length) return { burning: 0, blocked: 0, tasks_created: 0 };

  const { data: labelTypes } = await (supabase as any).from('crm_device_label_types')
    .select('id,name,color,device_types,by_days,by_sessions,block_after_hours').eq('is_active', true);
  if (!labelTypes?.length) {
    await clearAllBlocks(devices);
    return { burning: 0, blocked: 0, tasks_created: 0 };
  }

  const deviceIds = devices.map((d: any) => d.id);
  const { data: existing } = await (supabase as any).from('crm_device_labels')
    .select('id,device_id,label_type_id,counted_from,due_since,snoozed_until,task_card_id')
    .in('device_id', deviceIds);
  const labelMap = new Map<string, any>(
    (existing ?? []).map((l: any) => [`${l.device_id}:${l.label_type_id}`, l])
  );

  // Per-device settings override (SQL-208)
  const devLabelSettingsMap = new Map<string, any>();
  if (await checkSql208()) {
    const { data: devSettings } = await (supabase as any).from('crm_device_label_settings')
      .select('device_id,label_type_id,is_enabled,by_days,by_sessions,block_after_hours')
      .in('device_id', deviceIds);
    for (const s of devSettings ?? []) devLabelSettingsMap.set(`${s.device_id}:${s.label_type_id}`, s);
  }

  const headUserId = await getBranchHeadUserId(branchId);
  const now = new Date().toISOString();
  let burning = 0, blocked = 0, tasks_created = 0;

  for (const device of devices) {
    const matchTypes = labelTypes.filter((lt: any) => {
      const dt = lt.device_types as string[] | null;
      return !dt?.length || dt.includes(device.type_code);
    });

    let anyBlocking = false;

    for (const lt of matchTypes) {
      const mapKey = `${device.id}:${lt.id}`;
      const devSetting = devLabelSettingsMap.get(mapKey);
      if (devSetting && devSetting.is_enabled === false) continue; // disabled for this device
      const effectiveLt = devSetting ? {
        ...lt,
        by_days: devSetting.by_days ?? lt.by_days,
        by_sessions: devSetting.by_sessions ?? lt.by_sessions,
        block_after_hours: devSetting.block_after_hours ?? lt.block_after_hours,
      } : lt;
      let label = labelMap.get(mapKey);

      if (!label) {
        const { data: nl } = await (supabase as any).from('crm_device_labels')
          .insert({ device_id: device.id, label_type_id: lt.id, counted_from: now })
          .select().single();
        if (!nl) continue;
        label = nl;
        labelMap.set(mapKey, label);
      }

      const fires = await checkFires(device.id, effectiveLt, label);

      if (fires && !label.due_since) {
        const taskId = await maybeCreateTask(device, effectiveLt, label, headUserId, branchId, now);
        if (taskId) tasks_created++;
        const upd: Record<string, unknown> = { due_since: now };
        if (taskId) upd.task_card_id = taskId;
        await (supabase as any).from('crm_device_labels').update(upd).eq('id', label.id);
        label = { ...label, due_since: now, task_card_id: taskId ?? label.task_card_id };
      } else if (!fires && label.due_since) {
        await (supabase as any).from('crm_device_labels').update({ due_since: null }).eq('id', label.id);
        label = { ...label, due_since: null };
      }

      if (label.due_since) {
        burning++;
        const blockHours = effectiveLt.block_after_hours != null ? Number(effectiveLt.block_after_hours) : 24;
        const blockAt = new Date(new Date(label.due_since).getTime() + blockHours * 3600000);
        const snoozed = label.snoozed_until && new Date(label.snoozed_until) > new Date();
        if (new Date() >= blockAt && !snoozed) anyBlocking = true;
      }
    }

    if (anyBlocking && !device.blocked_at) {
      blocked++;
      const upd: Record<string, unknown> = { blocked_at: now };
      if (device.status === 'working') { upd.blocked_prev_status = 'working'; upd.status = 'repair'; }
      await (supabase as any).from('crm_devices').update(upd).eq('id', device.id);
    } else if (!anyBlocking && device.blocked_at) {
      const upd: Record<string, unknown> = { blocked_at: null };
      if (device.blocked_prev_status === 'working' && device.status === 'repair') {
        upd.status = 'working'; upd.blocked_prev_status = null;
      }
      await (supabase as any).from('crm_devices').update(upd).eq('id', device.id);
    } else if (anyBlocking) {
      blocked++;
    }
  }
  return { burning, blocked, tasks_created };
}

async function checkFires(deviceId: string, lt: any, label: any): Promise<boolean> {
  if (!label.counted_from) return false;
  // by_days=0 means fires immediately; null/undefined means disabled
  const hasDays     = lt.by_days     != null && Number(lt.by_days)     >= 0;
  const hasSessions = lt.by_sessions != null && Number(lt.by_sessions) >= 1;
  if (!hasDays && !hasSessions) return false;
  if (hasDays && (Date.now() - new Date(label.counted_from).getTime()) / 86400000 >= Number(lt.by_days)) return true;
  if (hasSessions) {
    const { count } = await supabase.from('crm_bookings')
      .select('*', { count: 'exact', head: true })
      .eq('device_id', deviceId).eq('status', 'attended').gt('starts_at', label.counted_from);
    if ((count ?? 0) >= Number(lt.by_sessions)) return true;
  }
  return false;
}

async function maybeCreateTask(device: any, lt: any, label: any, headUserId: string | null, branchId: string, dueBase: string): Promise<string | null> {
  if (label.task_card_id) return null;
  const blockHours = lt.block_after_hours != null ? Number(lt.block_after_hours) : 24;
  const dueAt = new Date(new Date(dueBase).getTime() + blockHours * 3600000).toISOString();
  const assigneeIds = headUserId ? [headUserId] : await getAdminIds(branchId);
  if (!assigneeIds.length) return null;
  return createCard({
    title: `Обслуживание: ${lt.name}, ${device.type_code} ${device.number}`,
    due_at: dueAt, assignee_ids: assigneeIds, source: 'automation',
    branch_id: branchId, created_by: assigneeIds[0],
  });
}

async function getBranchHeadUserId(branchId: string): Promise<string | null> {
  const { data } = await (supabase as any).from('app_org_units')
    .select('head_user_id').eq('kind', 'branch').eq('branch_id', branchId)
    .eq('is_archived', false).not('head_user_id', 'is', null).maybeSingle();
  return data?.head_user_id ?? null;
}

async function getAdminIds(branchId: string): Promise<string[]> {
  const { data } = await (supabase as any).from('app_users')
    .select('id').eq('role', 'admin').eq('is_active', true).eq('branch_id', branchId);
  return (data ?? []).map((u: any) => u.id as string);
}

async function clearAllBlocks(devices: any[]): Promise<void> {
  for (const d of devices.filter((d: any) => d.blocked_at)) {
    const upd: Record<string, unknown> = { blocked_at: null };
    if (d.blocked_prev_status === 'working' && d.status === 'repair') {
      upd.status = 'working'; upd.blocked_prev_status = null;
    }
    await (supabase as any).from('crm_devices').update(upd).eq('id', d.id);
  }
}

/** Mark label as done: reset counter, complete task, write log.
 *  skipTaskClose=true when called from task completion to avoid circular update. */
export async function closeLabelDone(
  labelId: string, userId: string, actorName: string,
  comment?: string, skipTaskClose = false,
): Promise<void> {
  const now = new Date().toISOString();
  const { data: label } = await (supabase as any).from('crm_device_labels')
    .select('device_id,task_card_id,label_type_id,counted_from,due_since').eq('id', labelId).single();
  if (!label) return;

  const { data: dev } = await (supabase as any).from('crm_devices').select('branch_id').eq('id', label.device_id).single();
  const branchId = dev?.branch_id ?? null;

  let sessCount = 0;
  if (label.counted_from) {
    const { count } = await supabase.from('crm_bookings')
      .select('*', { count: 'exact', head: true })
      .eq('device_id', label.device_id).eq('status', 'attended').gt('starts_at', label.counted_from);
    sessCount = count ?? 0;
  }

  await (supabase as any).from('crm_device_labels').update({
    counted_from: now, due_since: null, snoozed_until: null, task_card_id: null,
  }).eq('id', labelId);

  if (!skipTaskClose && label.task_card_id) {
    // Find the done column on the card's board and move card there
    const { data: card } = await (supabase as any).from('staff_cards').select('column_id').eq('id', label.task_card_id).single();
    if (card?.column_id) {
      const { data: col } = await (supabase as any).from('staff_board_columns').select('board_id').eq('id', card.column_id).single();
      if (col?.board_id) {
        const { data: doneCol } = await (supabase as any).from('staff_board_columns')
          .select('id').eq('board_id', col.board_id).eq('is_done', true).limit(1).single();
        if (doneCol?.id) {
          try { await moveCard(label.task_card_id, doneCol.id, 999999, userId, actorName); emitLive({ topic: 'tasks' }); } catch (e) { console.warn('[deviceService] moveCard failed:', e); }
        } else {
          console.warn('[deviceService] closeLabelDone: no done column on board', col.board_id);
          await supabase.from('staff_cards').update({ is_done: true, done_at: now } as any).eq('id', label.task_card_id);
        }
      } else {
        await supabase.from('staff_cards').update({ is_done: true, done_at: now } as any).eq('id', label.task_card_id);
      }
    } else {
      await supabase.from('staff_cards').update({ is_done: true, done_at: now } as any).eq('id', label.task_card_id);
    }
  }

  const logRow: Record<string, unknown> = {
    device_id: label.device_id, label_type_id: label.label_type_id, branch_id: branchId,
    kind: 'done', comment: comment ?? null, sessions_count: sessCount,
    done_at: now, done_by_user_id: userId, done_by_name: actorName,
  };
  if (await checkSql208()) {
    logRow.task_card_id = label.task_card_id ?? null;
    logRow.due_since = label.due_since ?? null;
  }
  const { error: logErr } = await (supabase as any).from('crm_device_service_log').insert(logRow);
  if (logErr) console.error('[deviceService] closeLabelDone log:', logErr.message);
}

/** Close label linked to a task card (called when task is marked done). */
export async function closeDeviceLabelByTaskCard(cardId: string, userId: string, actorName: string): Promise<void> {
  if (!(await checkSql208())) return;
  if (!(await checkSql188())) return;
  const { data: label } = await (supabase as any).from('crm_device_labels')
    .select('id').eq('task_card_id', cardId).maybeSingle();
  if (!label) return;
  await closeLabelDone(label.id, userId, actorName, 'Закрыто из задачи', true);
}

/** Snooze label block for 24 hours without closing. */
export async function snoozeLabelUnblock(labelId: string, userId: string, actorName: string, comment: string): Promise<void> {
  const until = new Date(Date.now() + 24 * 3600000).toISOString();
  const { data: label } = await (supabase as any).from('crm_device_labels')
    .select('device_id,label_type_id,task_card_id,due_since').eq('id', labelId).single();
  if (!label) return;

  const { data: dev } = await (supabase as any).from('crm_devices').select('branch_id').eq('id', label.device_id).single();
  const branchId = dev?.branch_id ?? null;

  const { error: updErr } = await (supabase as any).from('crm_device_labels').update({ snoozed_until: until }).eq('id', labelId);
  if (updErr) { console.error('[deviceService] snoozeLabelUnblock update:', updErr.message); throw new Error(updErr.message); }

  const logRow: Record<string, unknown> = {
    device_id: label.device_id, label_type_id: label.label_type_id, branch_id: branchId,
    kind: 'unblock', comment, sessions_count: null,
    done_at: new Date().toISOString(), done_by_user_id: userId, done_by_name: actorName,
  };
  if (await checkSql208()) {
    logRow.task_card_id = label.task_card_id ?? null;
    logRow.due_since = label.due_since ?? null;
  }
  const { error: logErr } = await (supabase as any).from('crm_device_service_log').insert(logRow);
  if (logErr) console.error('[deviceService] snoozeLabelUnblock log:', logErr.message);
}
