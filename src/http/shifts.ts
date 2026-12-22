import { Router, Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms, requireAdmin, can, canDo } from './auth';
import { env } from '../config';
import { postToControlSheet } from '../jobs/controlSheetSync';
import { getTrustedDevice, uploadPhoto, getPhotoUrl, getTodaySchedule, getGraceMinutes } from './checkin';
import { createCheckinCard, updateCheckinCard } from './bp';
import { FIRST_BRANCH_ID, getActiveBranchId } from '../core/branch';

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: control_shift_marks

// YEK = UTC+5
const YEK_MS = 5 * 3600_000;
function yekNow() { return new Date(Date.now() + YEK_MS); }
function yekHHMM(iso: string) {
  const d = new Date(new Date(iso).getTime() + YEK_MS);
  return `${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}
function yekDateDDMMYYYY(iso: string) {
  const d = new Date(new Date(iso).getTime() + YEK_MS);
  return `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${d.getUTCFullYear()}`;
}
function yekToday() {
  const d = yekNow();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
}
function calcHours(startIso: string, endIso: string): string {
  return ((new Date(endIso).getTime() - new Date(startIso).getTime()) / 3_600_000).toFixed(1);
}

// ── Google Sheets webhook ─────────────────────────────────────────────────────

async function postToSheet(payload: Record<string, unknown>): Promise<void> {
  const url = env.SHIFTS_SHEET_WEBHOOK_URL;
  if (!url) { console.warn('[shifts] SHIFTS_SHEET_WEBHOOK_URL not set, skipping sheet sync'); return; }
  const body = JSON.stringify({ secret: env.SHIFTS_SHEET_SECRET ?? '', ...payload });
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    redirect: 'follow',
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Sheet ${resp.status}: ${text.slice(0, 200)}`);
  }
  let json: Record<string, unknown>;
  try { json = await resp.json(); } catch { return; }
  if (json.ok === false) throw new Error(String(json.error ?? 'sheet error'));
}

// Retry unsynced shifts — called from watch.ts per run
export async function retrySheetSync(): Promise<void> {
  const { data: pending } = await supabase
    .from('staff_shifts')
    .select('*')
    .or('sheet_synced_start.eq.false,sheet_synced_end.eq.false');

  for (const s of (pending ?? []) as Record<string, unknown>[]) {
    const updates: Record<string, unknown> = {};

    if (!s.sheet_synced_start && s.started_at) {
      try {
        await postToSheet({
          action: 'start',
          id: String(s.id),
          date: yekDateDDMMYYYY(String(s.started_at)),
          name: String(s.user_name),
          start: yekHHMM(String(s.started_at)),
          replacing: s.replacing ?? '',
          comment: s.comment ?? '',
        });
        updates.sheet_synced_start = true;
      } catch (e) {
        console.warn('[shifts] retrySheetSync start:', (e as Error).message);
      }
    }

    if (!s.sheet_synced_end && s.ended_at && s.started_at) {
      const statusLabel = s.status === 'auto_closed' ? 'закрыта автоматически' : 'закрыта';
      try {
        await postToSheet({
          action: 'end',
          id: String(s.id),
          end: yekHHMM(String(s.ended_at)),
          hours: calcHours(String(s.started_at), String(s.ended_at)),
          status: statusLabel,
          comment: String(s.comment ?? ''),
        });
        updates.sheet_synced_end = true;
      } catch (e) {
        console.warn('[shifts] retrySheetSync end:', (e as Error).message);
      }
    }

    if (Object.keys(updates).length > 0) {
      await supabase.from('staff_shifts').update(updates).eq('id', s.id);
    }
  }
}

// Auto-close open shifts at 23:30 YEK — called from /run/shifts-autoclose
export async function autoCloseShifts(): Promise<{ closed: number }> {
  const { data: open } = await supabase
    .from('staff_shifts').select('*').eq('status', 'open');
  if (!open?.length) return { closed: 0 };

  const endedAt = new Date().toISOString();
  let closed = 0;

  for (const s of open as Record<string, unknown>[]) {
    const updates: Record<string, unknown> = {
      ended_at: endedAt,
      status: 'auto_closed',
    };
    try {
      await postToSheet({
        action: 'end',
        id: String(s.id),
        end: yekHHMM(endedAt),
        hours: calcHours(String(s.started_at), endedAt),
        status: 'закрыта автоматически',
        comment: String(s.comment ?? ''),
      });
      updates.sheet_synced_end = true;
    } catch {
      updates.sheet_synced_end = false;
    }
    await supabase.from('staff_shifts').update(updates).eq('id', s.id);
    closed++;
  }
  console.log(`[shifts-autoclose] closed ${closed} shifts`);
  return { closed };
}

// ── Autoclose cron router ─────────────────────────────────────────────────────

export function buildShiftsAutocloseRoute(): Router {
  const r = Router();
  r.get('/run/shifts-autoclose', handleAutoclose);
  r.post('/run/shifts-autoclose', handleAutoclose);
  r.get('/run/shift-auto-close', handleScheduleAutoclose);
  r.post('/run/shift-auto-close', handleScheduleAutoclose);
  return r;

  async function handleAutoclose(req: Request, res: Response) {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers['x-cron-secret'] !== secret && req.query.key !== secret) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    try {
      const result = await autoCloseShifts();
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  }

  async function handleScheduleAutoclose(req: Request, res: Response) {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers['x-cron-secret'] !== secret && req.query.key !== secret) {
      res.status(401).json({ error: 'Unauthorized' }); return;
    }
    try {
      const result = await autoCloseShiftsBySchedule();
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  }
}

// Close open shifts whose scheduled end time has passed (per control_shift_schedule)
async function autoCloseShiftsBySchedule(): Promise<{ closed: number; skipped: number }> {
  const now = yekNow();
  const today = yekToday();

  const { data: open } = await supabase
    .from('staff_shifts').select('*').eq('status', 'open');
  if (!open?.length) return { closed: 0, skipped: 0 };

  let closed = 0, skipped = 0;

  for (const s of open as Record<string, unknown>[]) {
    const shiftDate = String(s.shift_date ?? today);
    const userName  = String(s.user_name ?? '');

    // Look up schedule for this user/date
    const { data: sched } = await supabase
      .from('control_shift_schedule')
      .select('plan_end,fact_end')
      .eq('branch_id', '00000000-0000-0000-0000-000000000001')
      .eq('shift_date', shiftDate)
      .eq('user_name', userName)
      .maybeSingle();

    // No schedule → skip (don't auto-close without a schedule end time)
    if (!sched) { skipped++; continue; }

    const endStr = (sched.fact_end || sched.plan_end) as string | null;
    if (!endStr) { skipped++; continue; }

    // Parse scheduled end as UTC+5
    const scheduledEndMs = new Date(`${shiftDate}T${endStr}:00+05:00`).getTime();
    if (now.getTime() < scheduledEndMs) { skipped++; continue; } // not past end yet

    const endedAt = new Date(scheduledEndMs).toISOString();

    const updates: Record<string, unknown> = {
      ended_at:          endedAt,
      auto_closed:       true,
      left_early_minutes: 0,
      status:            'closed',
    };

    // Post to Google Sheet (same as normal departure via postToControlSheet)
    try {
      await postToControlSheet({
        action: 'mark',
        date:   yekDateDDMMYYYY(endedAt),
        time:   yekHHMM(endedAt),
        branch: 'Казына',
        name:   userName,
        photo:  '',
        type:   'Уход (авто)',
        role:   '',
        shift_id: String(s.id),
      });
      updates.sheet_synced_end = true;
    } catch {
      updates.sheet_synced_end = false;
    }

    await supabase.from('staff_shifts').update(updates).eq('id', s.id);
    closed++;
  }

  console.log(`[shift-auto-close] closed=${closed} skipped=${skipped}`);
  return { closed, skipped };
}

// ── Shifts API router ─────────────────────────────────────────────────────────

export function buildShiftsRouter(): Router {
  const r = Router();

  r.use('/kviz/api/shifts', (req: Request, res: Response, next) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
    next();
  });

  // GET /users — for replacement picker
  r.get('/kviz/api/shifts/users', async (req, res) => {
    const session = getSession(req)!;
    try {
      const { data, error } = await supabase
        .from('app_users').select('id, login, display_name').order('display_name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json((data ?? []).filter((u: Record<string, unknown>) => String(u.id) !== session.id));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /current — my open shift + who's currently on shift
  r.get('/kviz/api/shifts/current', async (req, res) => {
    const session = getSession(req)!;
    try {
      const [myRes, allRes] = await Promise.all([
        supabase.from('staff_shifts').select('*').eq('user_id', session.id)
          .order('started_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('staff_shifts').select('user_id, user_name, started_at').eq('status', 'open'),
      ]);
      res.json({
        my_shift: myRes.data ?? null,
        on_shift: (allRes.data ?? [])
          .filter((s: Record<string, unknown>) => String(s.user_id) !== session.id)
          .map((s: Record<string, unknown>) => ({ name: String(s.user_name), started_at: String(s.started_at) })),
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /start
  r.post('/kviz/api/shifts/start', async (req, res) => {
    const session = getSession(req)!;
    try {
      const { data: existing } = await supabase.from('staff_shifts')
        .select('id').eq('user_id', session.id).eq('status', 'open').maybeSingle();
      if (existing) { res.status(409).json({ error: 'Смена уже открыта — закройте предыдущую смену' }); return; }

      const b = req.body as Record<string, unknown>;
      const photoBase64 = typeof b.photo === 'string' ? b.photo : null;
      const now   = new Date().toISOString();
      const today = yekToday();

      // Extra checkin fields when photo is provided (trusted device start)
      let photoPath: string | null = null;
      let role: string | null = null;
      let positionId: string | null = null;
      let lateMinutes: number | null = null;
      let deviceId: string | null = null;

      if (photoBase64) {
        const device = await getTrustedDevice(req as unknown as import('express').Request);
        if (!device) { res.status(403).json({ error: 'Фото можно отправить только с компьютера студии' }); return; }
        deviceId = String(device.id);
        try { photoPath = await uploadPhoto(photoBase64, String(session.id), 'in'); } catch (e) { res.status(400).json({ error: String(e) }); return; }
        const schedule = await getTodaySchedule(session.display_name);
        const graceMin = await getGraceMinutes();
        role = schedule?.role ?? null;
        if (!role && b.role) role = String(b.role).trim() || null;
        // Fallback: default position of the user
        if (!role) {
          const { data: uPos } = await supabase.from('app_users')
            .select('app_positions(id,name)').eq('id', session.id).maybeSingle();
          const pos = (uPos as Record<string,unknown> | null)?.app_positions as Record<string,unknown> | null;
          if (pos?.name) { role = String(pos.name); positionId = String(pos.id); }
        }
        if (!role) { res.status(400).json({ error: 'Укажите должность для смены', require_role: true }); return; }
        // Resolve position_id by name if not yet set
        if (!positionId) {
          const { data: pd } = await supabase.from('app_positions').select('id').eq('name', role).maybeSingle();
          positionId = pd?.id ?? null;
        }
        if (schedule?.start) {
          const planStart = new Date(`${today}T${schedule.start}:00+05:00`).getTime();
          const arrivedAt = new Date(now).getTime();
          lateMinutes = arrivedAt > planStart + graceMin * 60_000
            ? Math.round((arrivedAt - planStart) / 60_000) : 0;
        }
      }

      const { data: shift, error } = await supabase.from('staff_shifts')
        .insert({
          user_id:    session.id,
          user_name:  session.display_name,
          shift_date: today,
          started_at: now,
          status:     'open',
          replacing:  b.replacing || null,
          comment:    b.comment   || null,
          branch_id:  getActiveBranchId(session as unknown as import('../http/auth').ExtendedSession),
          ...(photoPath ? { photo_in_path: photoPath, role, position_id: positionId, device_id: deviceId, late_minutes: lateMinutes, ip: req.ip ?? null } : {}),
          sheet_synced_start: false,
          sheet_synced_end:   false,
        })
        .select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Auto-mark «Открыть смену» task if present and not yet done
      try {
        const { data: tpl } = await supabase.from('manager_task_templates')
          .select('id').ilike('title', '%открыт%смен%').eq('is_active', true).maybeSingle();
        if (tpl) {
          const { data: done } = await supabase.from('manager_task_done')
            .select('id').eq('template_id', tpl.id).eq('task_date', today).maybeSingle();
          if (!done) {
            await supabase.from('manager_task_done').insert({
              template_id:   tpl.id,
              task_date:     today,
              done_by:       session.id,
              done_by_name:  session.display_name,
              done_at:       now,
            });
          }
        }
      } catch { /* non-fatal */ }

      // If photo was provided, do checkin tracking (control_shift_marks + control sheet)
      if (photoPath && deviceId) {
        try {
          await supabase.from('control_trusted_devices').update({ last_seen_at: now }).eq('id', deviceId);
          await supabase.from('control_shift_marks').upsert({
            branch_id: BRANCH_ID, shift_date: today, user_name: session.display_name,
            marked_at: now, source: 'staff_shifts',
          }, { onConflict: 'branch_id,shift_date,user_name', ignoreDuplicates: false });
          let photoUrl = '';
          try { photoUrl = await getPhotoUrl(photoPath); } catch {}
          const { data: nameMapCfg } = await supabase.from('control_settings').select('value').eq('branch_id', BRANCH_ID).eq('key', 'staff_name_map').maybeSingle();
          const nameMap = ((nameMapCfg as any)?.value ?? {}) as Record<string, string>;
          const fullName = Object.entries(nameMap).find(([, v]) => v === session.display_name)?.[0] ?? session.display_name;
          const roleLabel = role ?? '';
          await postToControlSheet({ action: 'mark', date: yekDateDDMMYYYY(now), time: yekHHMM(now), branch: 'Казына', name: fullName, photo: photoUrl, type: 'Приход', role: roleLabel, shift_id: String(shift.id) });
        } catch (e) { console.warn('[shifts/start] checkin tracking failed:', (e as Error).message); }
      }

      let sheetOk = false;
      try {
        await postToSheet({
          action: 'start', id: String(shift.id),
          date: yekDateDDMMYYYY(now),
          name: session.display_name,
          start: yekHHMM(now),
          replacing: b.replacing ?? '',
          comment:   b.comment   ?? '',
        });
        sheetOk = true;
        await supabase.from('staff_shifts').update({ sheet_synced_start: true }).eq('id', shift.id);
      } catch { /* retry later */ }

      createCheckinCard(String(shift.id), String(session.id), session.display_name, today).catch(e => console.warn('[bp] createCheckinCard:', (e as Error).message));
      res.json({ ...shift, sheet_synced_start: sheetOk });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /end
  r.post('/kviz/api/shifts/end', async (req, res) => {
    const session = getSession(req)!;
    try {
      const { data: shift } = await supabase.from('staff_shifts')
        .select('*').eq('user_id', session.id).eq('status', 'open').maybeSingle();
      if (!shift) { res.status(404).json({ error: 'Нет открытой смены' }); return; }

      const b   = req.body as Record<string, unknown>;
      const now = new Date().toISOString();
      // If user provided an end comment, overwrite comment field (single comment column)
      const updates: Record<string, unknown> = { ended_at: now, status: 'closed' };
      if (b.comment) updates.comment = b.comment;

      const { data: updated, error } = await supabase.from('staff_shifts')
        .update(updates).eq('id', shift.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      let sheetOk = false;
      try {
        await postToSheet({
          action: 'end', id: String(shift.id),
          end: yekHHMM(now),
          hours: calcHours(String(shift.started_at), now),
          status: 'закрыта',
          comment: String(b.comment ?? shift.comment ?? ''),
        });
        sheetOk = true;
        await supabase.from('staff_shifts').update({ sheet_synced_end: true }).eq('id', shift.id);
      } catch { /* retry later */ }

      updateCheckinCard(String(shift.id), now, false).catch(e => console.warn('[bp] updateCheckinCard:', (e as Error).message));
      res.json({ ...updated, sheet_synced_end: sheetOk });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /shifts?from=&to= — admin only
  r.get('/kviz/api/shifts', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      let q = supabase.from('staff_shifts').select('*').order('started_at', { ascending: false }).limit(1000);
      if (req.query.from) q = q.gte('shift_date', String(req.query.from));
      if (req.query.to)   q = q.lte('shift_date', String(req.query.to));
      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // PATCH /shifts/:id — admin or bp.checkin_approve
  r.patch('/kviz/api/shifts/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'bp.checkin.review', 'status') && !can(session, 'bp.checkin_approve', 'edit')) {
      res.status(403).json({ error: 'Нет права редактировать смены' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const shiftId = req.params.id;
      const b = req.body as Record<string, unknown>;
      const allowed: Record<string, unknown> = {};
      const timeEdited = b.started_at !== undefined || b.ended_at !== undefined;
      if (b.started_at !== undefined) allowed.started_at = b.started_at;
      if (b.ended_at   !== undefined) allowed.ended_at   = b.ended_at;
      if (b.status     !== undefined) allowed.status     = b.status;
      if (b.replacing  !== undefined) allowed.replacing  = b.replacing;
      if (b.comment    !== undefined) allowed.comment    = b.comment;
      if (timeEdited) allowed.sheet_synced_end = false;

      const { data, error } = await supabase.from('staff_shifts')
        .update(allowed).eq('id', shiftId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Write event to bp_card and crm_audit_log
      try {
        const { data: card } = await supabase.from('bp_cards')
          .select('id').eq('process', 'checkin').eq('staff_shift_id', shiftId).maybeSingle();
        const changeDesc = Object.entries(b).filter(([k]) => ['started_at','ended_at','status','replacing','comment'].includes(k))
          .map(([k, v]) => `${k}: ${String(v ?? '')}`).join('; ');
        if (card) {
          await supabase.from('bp_card_events').insert({
            card_id: (card as Record<string, unknown>).id,
            kind: 'edited', text: `Смена изменена: ${changeDesc}`,
            user_name: session.display_name,
          });
        }
        await supabase.from('crm_audit_log').insert({
          entity_type: 'staff_shifts', entity_id: shiftId,
          action: 'update', actor: session.display_name,
          details: { changed: changeDesc },
        });
      } catch { /* non-fatal */ }

      if (data?.ended_at && data?.started_at) {
        const statusLabel = data.status === 'auto_closed' ? 'закрыта автоматически' : 'закрыта';
        try {
          await postToSheet({
            action: 'end', id: String(data.id),
            end:    yekHHMM(String(data.ended_at)),
            hours:  calcHours(String(data.started_at), String(data.ended_at)),
            status: statusLabel,
            comment: String(data.comment ?? ''),
          });
          await supabase.from('staff_shifts').update({ sheet_synced_end: true }).eq('id', data.id);
          (data as Record<string, unknown>).sheet_synced_end = true;
        } catch { /* non-fatal — will retry via watch */ }
      }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
