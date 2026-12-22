import express from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, getSession, canDo } from './auth';
import * as presence from '../core/presence';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// 50-min signed URL cache for staff avatars
const urlCache = new Map<string, { url: string; expires: number }>();
export async function getPhotoUrl(path: string): Promise<string> {
  const c = urlCache.get(path);
  if (c && c.expires > Date.now()) return c.url;
  const { data } = await supabase.storage.from('staff-feed').createSignedUrl(path, 3600);
  const url = data?.signedUrl ?? '';
  if (url) urlCache.set(path, { url, expires: Date.now() + 50 * 60 * 1000 });
  return url;
}

type R = Record<string, unknown>;

async function buildProfile(viewerId: string, viewerRole: string, viewerUnitIds: string[], canAdmin: boolean, targetId: string, isSelf: boolean) {
  const { data: u } = await supabase.from('app_users')
    .select('id, display_name, full_name, phone, photo_path, about, preferences, birth_date, hired_on, city_id, position_id, branch_id, is_active')
    .eq('id', targetId).maybeSingle();
  if (!u) return null;

  const [posRes, cityRes, branchRes, unitMembersRes, lastSeenRes, shiftsRes, thanksRes] = await Promise.all([
    u.position_id ? supabase.from('app_positions').select('name').eq('id', u.position_id as string).maybeSingle() : Promise.resolve({ data: null }),
    u.city_id ? supabase.from('crm_cities').select('name').eq('id', u.city_id as string).maybeSingle() : Promise.resolve({ data: null }),
    u.branch_id ? supabase.from('crm_branches').select('name').eq('id', u.branch_id as string).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('app_org_unit_members').select('unit_id, app_org_units(id, name, path)').eq('user_id', targetId),
    supabase.from('app_sessions').select('last_seen_at').eq('user_id', targetId).order('last_seen_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('staff_shifts').select('shift_date, started_at, late_minutes')
      .eq('user_id', targetId)
      .gte('shift_date', new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10))
      .order('shift_date', { ascending: false }).limit(30),
    supabase.from('staff_feed_posts').select('id, text, created_at, author_name').eq('kind', 'thanks').eq('thanks_to', targetId).order('created_at', { ascending: false }).limit(20),
  ]);

  const units = ((unitMembersRes.data || []) as R[]).map(r => ({
    id: r.unit_id as string,
    name: ((r.app_org_units as R)?.name as string) ?? '',
    path: ((r.app_org_units as R)?.path as string) ?? '',
  }));

  // Check if viewer can see private contacts
  let canSeePrivate = isSelf || viewerRole === 'admin';
  if (!canSeePrivate && units.length > 0) {
    const unitIds = units.map(u => u.id);
    const { data: headRows } = await supabase.from('app_org_units')
      .select('id').eq('head_user_id', viewerId).in('id', unitIds);
    if (headRows && headRows.length > 0) canSeePrivate = true;
  }

  const { data: allContacts } = await supabase.from('app_user_contacts')
    .select('id, kind, value, label, is_public, sort').eq('user_id', targetId).order('sort');
  const contacts = ((allContacts || []) as R[]).filter(c => canSeePrivate || c.is_public);

  const photoUrl = u.photo_path ? await getPhotoUrl(u.photo_path as string) : null;

  // Birth date: show without year for other users
  let birthDate: string | null = u.birth_date as string | null;
  if (birthDate && !isSelf) {
    const d = new Date(birthDate);
    const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
    birthDate = `${d.getDate()} ${months[d.getMonth()]}`;
  }

  const shifts = ((shiftsRes.data || []) as R[]).map(s => ({
    date: s.shift_date as string,
    started_at: s.started_at as string | null,
    late_minutes: s.late_minutes !== null && s.late_minutes !== undefined ? Number(s.late_minutes) : null,
  }));

  // Check canEditAdmin for this target
  let canEditAdmin = canAdmin;
  if (!canEditAdmin) {
    const targetUnitIds = units.map(u => u.id);
    if (targetUnitIds.length > 0) {
      const { data: headRows } = await supabase.from('app_org_units')
        .select('id').eq('head_user_id', viewerId).in('id', targetUnitIds);
      if (headRows && headRows.length > 0) canEditAdmin = true;
    }
  }

  return {
    id: targetId,
    display_name: u.display_name as string,
    full_name: u.full_name as string | null,
    phone: u.phone as string | null,
    photo_url: photoUrl,
    about: u.about as string | null,
    preferences: u.preferences as string | null,
    birth_date: birthDate,
    hired_on: u.hired_on as string | null,
    position_id: u.position_id as string | null,
    position_name: (posRes.data?.name as string) ?? null,
    city_id: u.city_id as string | null,
    city_name: (cityRes.data?.name as string) ?? null,
    branch_id: u.branch_id as string | null,
    branch_name: (branchRes.data?.name as string) ?? null,
    is_active: u.is_active as boolean,
    units,
    contacts,
    online: presence.online(targetId),
    last_seen_at: (lastSeenRes.data?.last_seen_at as string) ?? null,
    shifts,
    thanks: ((thanksRes.data || []) as R[]).map(t => ({
      id: t.id as string, text: t.text as string, created_at: t.created_at as string, author_name: t.author_name as string | null,
    })),
    thanks_count: (thanksRes.data || []).length,
    canEditSelf: isSelf,
    canEditAdmin,
  };
}

export function buildProfileRouter() {
  const router = express.Router();

  // GET /kviz/api/presence?ids=...
  router.get('/kviz/api/presence', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const ids = String(req.query.ids || '').split(',').filter(Boolean);
    res.json(ids.length > 0 ? ids.filter(id => presence.online(id)) : presence.onlineIds());
  });

  // GET /kviz/api/profile/me
  router.get('/kviz/api/profile/me', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const canAdmin = session.role === 'admin' || canDo(session, 'staff.profile_admin', 'edit');
    const viewerUnitIds = (session.units || []).map(u => u.id);
    const data = await buildProfile(session.id, session.role, viewerUnitIds, canAdmin, session.id, true);
    if (!data) { res.status(404).json({ error: 'Не найдено' }); return; }
    res.json(data);
  });

  // GET /kviz/api/profile/:userId
  router.get('/kviz/api/profile/:userId', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const isSelf = session.id === targetId;
    const canAdmin = session.role === 'admin' || canDo(session, 'staff.profile_admin', 'edit');
    const viewerUnitIds = (session.units || []).map(u => u.id);
    const data = await buildProfile(session.id, session.role, viewerUnitIds, canAdmin, targetId, isSelf);
    if (!data) { res.status(404).json({ error: 'Не найдено' }); return; }
    res.json(data);
  });

  // PATCH /kviz/api/profile/me
  router.patch('/kviz/api/profile/me', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { about, preferences, birth_date, contacts, position_id, city_id, branch_id, hired_on } = req.body;
    // Reject admin-only fields
    if (position_id !== undefined || city_id !== undefined || branch_id !== undefined || hired_on !== undefined) {
      res.status(403).json({ error: 'Должность, город, филиал и дата начала работы изменяются только администратором' }); return;
    }
    const update: Record<string, unknown> = {};
    if (about !== undefined) {
      if (typeof about === 'string' && about.length > 1000) { res.status(400).json({ error: '«О себе» не более 1000 символов' }); return; }
      update.about = about || null;
    }
    if (preferences !== undefined) {
      if (typeof preferences === 'string' && preferences.length > 500) { res.status(400).json({ error: '«Предпочтения» не более 500 символов' }); return; }
      update.preferences = preferences || null;
    }
    if (birth_date !== undefined) update.birth_date = birth_date || null;

    if (Object.keys(update).length > 0) {
      const { error } = await supabase.from('app_users').update(update).eq('id', session.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
    }
    if (Array.isArray(contacts)) {
      await supabase.from('app_user_contacts').delete().eq('user_id', session.id);
      if (contacts.length > 0) {
        const rows = contacts.map((c: R, i: number) => ({
          user_id: session.id, kind: c.kind, value: c.value,
          label: c.label || null, is_public: c.is_public !== false, sort: i,
        }));
        const { error } = await supabase.from('app_user_contacts').insert(rows);
        if (error) { res.status(500).json({ error: error.message }); return; }
      }
    }
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_user_profile', entity_id: session.id, action: 'update',
      actor: session.display_name, details: { fields: Object.keys(update), contacts: contacts !== undefined },
    });
    res.json({ ok: true });
  });

  // PATCH /kviz/api/profile/:userId/admin
  router.patch('/kviz/api/profile/:userId/admin', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const isAdmin = session.role === 'admin';
    const hasRight = canDo(session, 'staff.profile_admin', 'edit');
    let canEdit = isAdmin || hasRight;
    if (!canEdit) {
      const { data: targetUnits } = await supabase.from('app_org_unit_members').select('unit_id').eq('user_id', targetId);
      const unitIds = ((targetUnits || []) as R[]).map(r => r.unit_id as string);
      if (unitIds.length > 0) {
        const { data: headRows } = await supabase.from('app_org_units').select('id').eq('head_user_id', session.id).in('id', unitIds);
        if (headRows && headRows.length > 0) canEdit = true;
      }
    }
    if (!canEdit) { res.status(403).json({ error: 'Нет прав на изменение данных сотрудника' }); return; }

    const { position_id, city_id, hired_on } = req.body;
    const update: Record<string, unknown> = {};
    if (position_id !== undefined) update.position_id = position_id || null;
    if (city_id !== undefined) update.city_id = city_id || null;
    if (hired_on !== undefined) update.hired_on = hired_on || null;
    if (Object.keys(update).length === 0) { res.json({ ok: true }); return; }

    const { error } = await supabase.from('app_users').update(update).eq('id', targetId);
    if (error) { res.status(500).json({ error: error.message }); return; }
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_user_profile', entity_id: targetId, action: 'admin_update',
      actor: session.display_name, details: update,
    });
    res.json({ ok: true });
  });

  // POST /kviz/api/profile/me/photo
  router.post('/kviz/api/profile/me/photo', upload.single('photo'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не прикреплён' }); return; }
    const { mimetype, buffer } = req.file;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimetype)) {
      res.status(400).json({ error: 'Допустимые форматы: JPEG, PNG, WebP' }); return;
    }
    const { data: oldUser } = await supabase.from('app_users').select('photo_path').eq('id', session.id).maybeSingle();
    const oldPath = (oldUser as Record<string,unknown> | null)?.photo_path as string | null;
    const ext = mimetype === 'image/png' ? 'png' : mimetype === 'image/webp' ? 'webp' : 'jpg';
    const path = `avatars/${session.id}/${Date.now()}.${ext}`;
    const { error: uploadErr } = await supabase.storage.from('staff-feed').upload(path, buffer, { contentType: mimetype, upsert: false });
    if (uploadErr) {
      const msg = uploadErr.message;
      const friendly = /bucket/i.test(msg) ? 'Хранилище фото не настроено — обратитесь к администратору'
        : /size|too large/i.test(msg) ? 'Файл слишком большой (максимум 10 МБ)'
        : `Не удалось загрузить фото: ${msg}`;
      res.status(500).json({ error: friendly }); return;
    }
    const { error } = await supabase.from('app_users').update({ photo_path: path }).eq('id', session.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (oldPath) {
      await supabase.storage.from('staff-feed').remove([oldPath]);
      urlCache.delete(oldPath);
    }
    // Invalidate shell photo cache when user changes own photo
    shellPhotoCache.delete(session.id);
    const url = await getPhotoUrl(path);
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_user_profile', entity_id: session.id, action: 'photo_upload',
      actor: session.display_name, details: { path },
    });
    res.json({ ok: true, photo_url: url });
  });

  // DELETE /kviz/api/profile/me/photo
  router.delete('/kviz/api/profile/me/photo', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data: oldUser } = await supabase.from('app_users').select('photo_path').eq('id', session.id).maybeSingle();
    if (oldUser?.photo_path) {
      await supabase.storage.from('staff-feed').remove([oldUser.photo_path as string]);
      urlCache.delete(oldUser.photo_path as string);
    }
    await supabase.from('app_users').update({ photo_path: null }).eq('id', session.id);
    shellPhotoCache.delete(session.id);
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_user_profile', entity_id: session.id, action: 'photo_delete',
      actor: session.display_name, details: {},
    });
    res.json({ ok: true });
  });

  return router;
}

// Shell uses this to get photo URL for the header avatar (independent 50-min cache)
const shellPhotoCache = new Map<string, { url: string; expires: number }>();
export async function getShellPhotoUrl(userId: string, knownPath?: string | null): Promise<string | null> {
  const c = shellPhotoCache.get(userId);
  if (c && c.expires > Date.now()) return c.url || null;
  const photoPath = knownPath !== undefined ? knownPath
    : ((await supabase.from('app_users').select('photo_path').eq('id', userId).maybeSingle()).data as any)?.photo_path ?? null;
  if (!photoPath) { shellPhotoCache.set(userId, { url: '', expires: Date.now() + 50 * 60_000 }); return null; }
  const url = await getPhotoUrl(photoPath as string);
  shellPhotoCache.set(userId, { url, expires: Date.now() + 50 * 60_000 });
  return url || null;
}
