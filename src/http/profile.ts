import express from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, getSession, canDo, loadOrgTree } from './auth';
import * as presence from '../core/presence';

import { FIRST_BRANCH_ID } from '../core/branch';

const upload    = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5  * 1024 * 1024 } });
const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
function esc(s: string) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

/** Viewer heads target's unit or any ancestor unit (uses cached org tree). */
export async function isHeadOf(viewerId: string, targetId: string): Promise<boolean> {
  const { data: memberships } = await supabase.from('app_org_unit_members').select('unit_id').eq('user_id', targetId);
  if (!memberships || memberships.length === 0) return false;
  const nodes = await loadOrgTree();
  for (const { unit_id } of memberships as { unit_id: string }[]) {
    let cur: string | null = unit_id;
    while (cur) {
      const n = nodes.get(cur);
      if (!n) break;
      if (n.head_user_id === viewerId) return true;
      cur = n.parent_id;
    }
  }
  return false;
}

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

// 50-min signed URL cache for private staff documents
const docUrlCache = new Map<string, { url: string; expires: number }>();
async function getDocUrl(path: string): Promise<string> {
  const c = docUrlCache.get(path);
  if (c && c.expires > Date.now()) return c.url;
  const { data } = await supabase.storage.from('staff-docs').createSignedUrl(path, 3600);
  const url = data?.signedUrl ?? '';
  if (url) docUrlCache.set(path, { url, expires: Date.now() + 50 * 60 * 1000 });
  return url;
}

type R = Record<string, unknown>;
type SessionT = NonNullable<Awaited<ReturnType<typeof getSessionWithPerms>>>;

async function checkPrivateAccess(session: SessionT, targetId: string): Promise<boolean> {
  if (session.id === targetId) return true;
  if (session.role === 'admin') return true;
  if (canDo(session, 'staff.profile_admin', 'view')) return true;
  return isHeadOf(session.id, targetId);
}

async function buildProfile(viewerId: string, viewerRole: string, viewerUnitIds: string[], canAdmin: boolean, targetId: string, isSelf: boolean) {
  const { data: u } = await supabase.from('app_users')
    .select('id, display_name, full_name, phone, photo_path, about, preferences, birth_date, hired_on, city_id, position_id, branch_id, is_active')
    .eq('id', targetId).maybeSingle();
  if (!u) return null;

  const todayUTC5 = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);

  const [posRes, cityRes, branchRes, unitMembersRes, lastSeenRes, shiftsRes, thanksRes, todayShiftRes] = await Promise.all([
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
    supabase.from('staff_shifts').select('shift_date, started_at').eq('user_id', targetId).eq('shift_date', todayUTC5).maybeSingle(),
  ]);

  const units = ((unitMembersRes.data || []) as R[]).map(r => ({
    id: r.unit_id as string,
    name: ((r.app_org_units as R)?.name as string) ?? '',
    path: ((r.app_org_units as R)?.path as string) ?? '',
  }));

  const canSeePrivate = canAdmin || isSelf || await isHeadOf(viewerId, targetId);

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

  const canEditAdmin = canSeePrivate;

  // Supervisor: head of target's first unit (not self)
  let supervisor: { id: string; display_name: string; photo_url: string | null } | null = null;
  if (units.length > 0) {
    const { data: headRow } = await supabase.from('app_org_units')
      .select('head_user_id').in('id', units.map(u2 => u2.id))
      .not('head_user_id', 'is', null).neq('head_user_id', targetId).limit(1).maybeSingle();
    if (headRow?.head_user_id) {
      const { data: su } = await supabase.from('app_users')
        .select('id, display_name, photo_path').eq('id', headRow.head_user_id as string).maybeSingle();
      if (su) supervisor = {
        id: su.id as string, display_name: su.display_name as string,
        photo_url: su.photo_path ? await getPhotoUrl(su.photo_path as string) : null,
      };
    }
  }

  // Subordinates: users in units where target is head
  let subordinates: { id: string; display_name: string; photo_url: string | null }[] = [];
  const { data: headedUnits } = await supabase.from('app_org_units').select('id').eq('head_user_id', targetId);
  if (headedUnits && headedUnits.length > 0) {
    const hIds = (headedUnits as R[]).map(r => r.id as string);
    const { data: subMembers } = await supabase.from('app_org_unit_members')
      .select('user_id').in('unit_id', hIds).neq('user_id', targetId);
    if (subMembers && subMembers.length > 0) {
      const sIds = [...new Set((subMembers as R[]).map(r => r.user_id as string))];
      const { data: subUsers } = await supabase.from('app_users')
        .select('id, display_name, photo_path').in('id', sIds).limit(10);
      subordinates = await Promise.all(((subUsers || []) as R[]).map(async su => ({
        id: su.id as string, display_name: su.display_name as string,
        photo_url: su.photo_path ? await getPhotoUrl(su.photo_path as string) : null,
      })));
    }
  }

  const todayShift = (todayShiftRes as { data: R | null }).data;

  return {
    id: targetId,
    display_name: u.display_name as string,
    full_name: u.full_name as string | null,
    phone: canSeePrivate ? (u.phone as string | null) : null,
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
    shifts: canSeePrivate ? shifts : [],
    thanks: ((thanksRes.data || []) as R[]).map(t => ({
      id: t.id as string, text: t.text as string, created_at: t.created_at as string, author_name: t.author_name as string | null,
    })),
    thanks_count: (thanksRes.data || []).length,
    canEditSelf: isSelf,
    canEditAdmin,
    canViewPrivate: canSeePrivate,
    can_see_private: canSeePrivate,
    supervisor,
    subordinates,
    current_shift: todayShift ? {
      shift_date: todayShift.shift_date as string,
      started_at: todayShift.started_at as string | null,
    } : null,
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
      const ALLOWED_KINDS = ['phone','email','telegram','whatsapp','instagram','vk','facebook','tiktok','site','other'];
      if (contacts.length > 20) { res.status(400).json({ error: 'Не более 20 контактов' }); return; }
      for (const c of contacts as R[]) {
        if (!ALLOWED_KINDS.includes(String(c.kind))) { res.status(400).json({ error: `Недопустимый вид контакта: ${c.kind}` }); return; }
        if (!c.value || String(c.value).trim() === '') { res.status(400).json({ error: 'Значение контакта не может быть пустым' }); return; }
        if (String(c.value).length > 200) { res.status(400).json({ error: 'Значение контакта не более 200 символов' }); return; }
      }
      // Fetch existing ids, insert new, then delete old — no data loss on insert error
      const { data: existing } = await supabase.from('app_user_contacts').select('id').eq('user_id', session.id);
      const oldIds = ((existing || []) as R[]).map(r => r.id as string);
      if (contacts.length > 0) {
        const rows = (contacts as R[]).map((c, i) => ({
          user_id: session.id, kind: c.kind, value: c.value,
          label: c.label || null, is_public: c.is_public !== false, sort: i,
        }));
        const { error } = await supabase.from('app_user_contacts').insert(rows);
        if (error) { res.status(500).json({ error: error.message }); return; }
      }
      if (oldIds.length > 0) await supabase.from('app_user_contacts').delete().in('id', oldIds);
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
        : /size|too large/i.test(msg) ? 'Файл слишком большой (максимум 5 МБ)'
        : `Не удалось загрузить фото: ${msg}`;
      res.status(500).json({ error: friendly }); return;
    }
    const { error } = await supabase.from('app_users').update({ photo_path: path }).eq('id', session.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    if (oldPath) {
      await supabase.storage.from('staff-feed').remove([oldPath]);
      urlCache.delete(oldPath);
    }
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
    const oldPath = (oldUser as R | null)?.photo_path as string | null;
    // Clear DB first so a failed storage delete doesn't leave a broken reference
    await supabase.from('app_users').update({ photo_path: null }).eq('id', session.id);
    if (oldPath) {
      await supabase.storage.from('staff-feed').remove([oldPath]);
      urlCache.delete(oldPath);
    }
    shellPhotoCache.delete(session.id);
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_user_profile', entity_id: session.id, action: 'photo_delete',
      actor: session.display_name, details: {},
    });
    res.json({ ok: true });
  });

  // ── Profile tabs API ────────────────────────────────────────────────────────

  // GET /kviz/api/profile/:userId/tasks
  router.get('/kviz/api/profile/:userId/tasks', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const canSeeAll = session.role === 'admin' || !!(session.perms?.['tasks.cards']?.see_all);
    if (!canSeeAll) {
      const ok = await checkPrivateAccess(session, targetId);
      if (!ok) { res.status(403).json({ error: 'Нет доступа' }); return; }
    }
    const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
    const { data } = await supabase.from('staff_cards')
      .select('id, title, column_id, due_at, is_done, priority, created_by, assignee_ids, watcher_ids')
      .eq('is_archived', false)
      .or(`assignee_ids.cs.{"${targetId}"},watcher_ids.cs.{"${targetId}"},created_by.eq.${targetId}`)
      .limit(200);
    const sorted = ((data || []) as R[]).sort((a, b) => {
      const aOver = !a.is_done && a.due_at && (a.due_at as string).slice(0, 10) < today;
      const bOver = !b.is_done && b.due_at && (b.due_at as string).slice(0, 10) < today;
      if (aOver && !bOver) return -1;
      if (!aOver && bOver) return 1;
      if (!a.due_at && !b.due_at) return 0;
      if (!a.due_at) return 1;
      if (!b.due_at) return -1;
      return (a.due_at as string).localeCompare(b.due_at as string);
    });
    res.json(sorted.map(t => ({
      id: t.id, title: t.title, column_id: t.column_id,
      due_at: t.due_at, is_done: t.is_done, priority: t.priority,
      is_assignee: ((t.assignee_ids as string[]) || []).includes(targetId),
      is_creator: t.created_by === targetId,
      is_watcher: ((t.watcher_ids as string[]) || []).includes(targetId),
    })));
  });

  // GET /kviz/api/profile/:userId/feed
  router.get('/kviz/api/profile/:userId/feed', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const mode = String(req.query.mode || 'posts');
    let q = supabase.from('staff_feed_posts')
      .select('id, kind, text, files, created_at, author_name, thanks_to')
      .is('deleted_at', null).order('created_at', { ascending: false }).limit(50);
    if (mode === 'mentions') {
      q = q.eq('kind', 'thanks').eq('thanks_to', targetId);
    } else {
      q = q.eq('author_id', targetId);
    }
    const { data } = await q;
    res.json(data || []);
  });

  // GET /kviz/api/profile/:userId/my-month
  router.get('/kviz/api/profile/:userId/my-month', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const ok = await checkPrivateAccess(session, targetId);
    if (!ok) { res.status(403).json({ error: 'Нет доступа' }); return; }

    const monthRaw = String(req.query.month || new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 7));
    const [yr, mo] = monthRaw.split('-').map(Number);
    const dim   = new Date(yr, mo, 0).getDate();
    const mFrom = `${monthRaw}-01`;
    const mTo   = `${monthRaw}-${String(dim).padStart(2, '0')}`;
    const fromUtc = new Date(`${mFrom}T00:00:00+05:00`).toISOString();
    const toUtc   = new Date(`${mTo}T23:59:59+05:00`).toISOString();

    const prevMo  = mo === 1 ? 12 : mo - 1;
    const prevYr  = mo === 1 ? yr - 1 : yr;
    const prevDim = new Date(prevYr, prevMo, 0).getDate();
    const pFrom   = `${prevYr}-${String(prevMo).padStart(2, '0')}-01`;
    const pTo     = `${prevYr}-${String(prevMo).padStart(2, '0')}-${String(prevDim).padStart(2, '0')}`;
    const pFromUtc = new Date(`${pFrom}T00:00:00+05:00`).toISOString();
    const pToUtc   = new Date(`${pTo}T23:59:59+05:00`).toISOString();

    const { data: user } = await supabase.from('app_users')
      .select('display_name, branch_id').eq('id', targetId).maybeSingle();
    if (!user) { res.json({}); return; }
    const displayName = (user as R).display_name as string;
    const branchId    = ((user as R).branch_id as string) || FIRST_BRANCH_ID;

    const baseSales = (f: string, t: string) =>
      supabase.from('crm_sales').select('id, crm_sale_items(total, item_type)')
        .eq('branch_id', branchId).eq('status', 'completed').gte('paid_at', f).lte('paid_at', t);

    const [mgr, cash, pMgr, pCash, taskRes] = await Promise.all([
      baseSales(fromUtc, toUtc).eq('manager', displayName),
      baseSales(fromUtc, toUtc).eq('cashier', displayName),
      baseSales(pFromUtc, pToUtc).eq('manager', displayName),
      baseSales(pFromUtc, pToUtc).eq('cashier', displayName),
      supabase.from('staff_cards').select('id, is_done')
        .eq('branch_id', branchId).eq('is_archived', false)
        .contains('assignee_ids', [targetId])
        .gte('due_at', `${mFrom}T00:00:00`).lte('due_at', `${mTo}T23:59:59`),
    ]);

    function dedup(a: R[], b: R[]): R[] {
      const seen = new Set<string>();
      const out: R[] = [];
      for (const s of [...a, ...b]) {
        if (!seen.has(s.id as string)) { seen.add(s.id as string); out.push(s); }
      }
      return out;
    }
    function salSum(rows: R[]): number {
      let n = 0;
      for (const s of rows) for (const it of ((s.crm_sale_items as R[]) ?? []))
        if (it.item_type !== 'plan') n += Number(it.total) || 0;
      return n;
    }

    const tasks = (taskRes.data || []) as R[];
    res.json({
      fact_sales:      salSum(dedup((mgr.data || []) as R[], (cash.data || []) as R[])),
      prev_fact_sales: salSum(dedup((pMgr.data || []) as R[], (pCash.data || []) as R[])),
      task_total: tasks.length,
      task_done:  tasks.filter(t => t.is_done).length,
    });
  });

  // GET /kviz/api/profile/:userId/shifts
  router.get('/kviz/api/profile/:userId/shifts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const ok = await checkPrivateAccess(session, targetId);
    if (!ok) { res.status(403).json({ error: 'Нет доступа' }); return; }
    const from = String(req.query.from || new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10));
    const to   = String(req.query.to   || new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10));
    const { data } = await supabase.from('staff_shifts')
      .select('shift_date, started_at, ended_at, late_minutes, status')
      .eq('user_id', targetId).gte('shift_date', from).lte('shift_date', to)
      .order('shift_date', { ascending: false });
    res.json(data || []);
  });

  // GET /kviz/api/profile/:userId/documents
  router.get('/kviz/api/profile/:userId/documents', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const ok = await checkPrivateAccess(session, targetId);
    const isSelf = session.id === targetId;
    if (!ok) { res.status(403).json({ error: 'Нет доступа' }); return; }
    try {
      let q = supabase.from('app_user_documents')
        .select('id, kind, title, file_path, file_name, doc_date, created_at, created_by_name, visible_to_employee')
        .eq('user_id', targetId).eq('is_deleted', false).order('created_at', { ascending: false });
      if (isSelf) q = q.eq('visible_to_employee', true);
      const { data, error } = await q;
      if (error?.code === '42P01') { res.json({ sql_pending: true }); return; }
      if (error) { res.status(500).json({ error: error.message }); return; }
      const docs = await Promise.all(((data || []) as R[]).map(async d => ({
        id: d.id, kind: d.kind,
        title: (d.title || d.file_name) as string,
        file_name: d.file_name, doc_date: d.doc_date,
        created_at: d.created_at, created_by_name: d.created_by_name,
        visible_to_employee: d.visible_to_employee,
        url: d.file_path ? await getDocUrl(d.file_path as string) : null,
      })));
      res.json(docs);
    } catch {
      res.json({ sql_pending: true });
    }
  });

  // POST /kviz/api/profile/:userId/documents
  router.post('/kviz/api/profile/:userId/documents', docUpload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const canEdit = session.role === 'admin' || canDo(session, 'staff.profile_admin', 'edit') || await checkPrivateAccess(session, targetId);
    // only admin/head/profile_admin can upload
    const isPrivileged = session.role === 'admin' || canDo(session, 'staff.profile_admin', 'edit');
    let canUpload = isPrivileged;
    if (!canUpload) {
      const { data: targetUnits } = await supabase.from('app_org_unit_members').select('unit_id').eq('user_id', targetId);
      const unitIds = ((targetUnits || []) as R[]).map(r => r.unit_id as string);
      if (unitIds.length > 0) {
        const { data: headRows } = await supabase.from('app_org_units').select('id').eq('head_user_id', session.id).in('id', unitIds);
        if (headRows && headRows.length > 0) canUpload = true;
      }
    }
    if (!canUpload) { res.status(403).json({ error: 'Нет прав на загрузку документов' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не прикреплён' }); return; }
    const { kind, visible_to_employee, title: bodyTitle, doc_date } = req.body;
    const allowedKinds = ['contract', 'id_card', 'statement', 'order', 'absence_act', 'explanatory', 'certificate', 'other'];
    if (!allowedKinds.includes(kind)) { res.status(400).json({ error: 'Недопустимый тип документа' }); return; }
    const { mimetype, buffer, originalname, size } = req.file;
    const allowedMimes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/msword', 'application/vnd.ms-excel'];
    if (!allowedMimes.includes(mimetype)) { res.status(400).json({ error: 'Недопустимый формат файла (PDF, изображения, DOCX, XLSX)' }); return; }
    const ext = originalname.split('.').pop() || 'bin';
    const filePath = `${targetId}/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
    const { error: upErr } = await supabase.storage.from('staff-docs').upload(filePath, buffer, { contentType: mimetype, upsert: false });
    if (upErr) { res.status(500).json({ error: `Ошибка загрузки: ${upErr.message}` }); return; }
    try {
      const { data: doc, error: dbErr } = await supabase.from('app_user_documents').insert({
        user_id: targetId, kind,
        title: bodyTitle ? String(bodyTitle).trim() || originalname : originalname,
        file_path: filePath, file_name: originalname, mime: mimetype, size_bytes: size,
        doc_date: doc_date || null,
        created_by_id: session.id, created_by_name: session.display_name,
        visible_to_employee: visible_to_employee !== 'false' && visible_to_employee !== false,
        is_deleted: false,
      }).select('id').single();
      if (dbErr?.code === '42P01') {
        await supabase.storage.from('staff-docs').remove([filePath]);
        res.json({ sql_pending: true }); return;
      }
      if (dbErr) { res.status(500).json({ error: dbErr.message }); return; }
      await supabase.from('crm_audit_log').insert({
        entity_type: 'app_user_document', entity_id: doc.id, action: 'upload',
        actor: session.display_name, details: { kind, file_name: originalname, target: targetId },
      });
      res.json({ ok: true, id: doc.id });
    } catch {
      await supabase.storage.from('staff-docs').remove([filePath]);
      res.json({ sql_pending: true });
    }
  });

  // DELETE /kviz/api/profile/:userId/documents/:docId
  router.delete('/kviz/api/profile/:userId/documents/:docId', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const ok = await checkPrivateAccess(session, targetId);
    if (!ok) { res.status(403).json({ error: 'Нет доступа' }); return; }
    const { error } = await supabase.from('app_user_documents')
      .update({ is_deleted: true, deleted_by_name: session.display_name, deleted_at: new Date().toISOString() })
      .eq('id', req.params.docId).eq('user_id', targetId);
    if (error?.code === '42P01') { res.json({ ok: true }); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_user_document', entity_id: req.params.docId, action: 'delete',
      actor: session.display_name, details: { target: targetId },
    });
    res.json({ ok: true });
  });

  // GET /kviz/api/profile/:userId/bp-cards
  router.get('/kviz/api/profile/:userId/bp-cards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const ok = session.role === 'admin' || await checkPrivateAccess(session, targetId);
    if (!ok) { res.status(403).json({ error: 'Нет доступа' }); return; }
    try {
      const { data, error } = await supabase.from('bp_cards')
        .select('id, process, no, card_date, stage, data')
        .in('process', ['z_report', 'shift_accept', 'expense', 'client_statement'])
        .or(`author_user_id.eq.${targetId},subject_user_id.eq.${targetId}`)
        .eq('is_deleted', false)
        .order('card_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(100);
      if (error?.code === '42P01') { res.json([]); return; }
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch { res.json([]); }
  });

  // GET /kviz/api/achievements — справочник активных достижений
  router.get('/kviz/api/achievements', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data, error } = await supabase.from('app_achievements')
      .select('id, code, name, description, emoji, color, sort, is_active')
      .order('sort').order('name');
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // POST /kviz/api/achievements — создать достижение
  router.post('/kviz/api/achievements', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'feed.achievements', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const b = req.body as R;
    const code = esc(String(b.code || '')).trim();
    const name = esc(String(b.name || '')).trim();
    if (!code || !name) { res.status(400).json({ error: 'Укажите code и name' }); return; }
    const { data, error } = await supabase.from('app_achievements').insert({
      code, name,
      description: b.description ? esc(String(b.description)).trim() : null,
      emoji: esc(String(b.emoji || '🏆')).slice(0, 4),
      color: b.color ? String(b.color) : null,
      sort: Number(b.sort || 0),
      is_active: b.is_active !== false,
    }).select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  // PATCH /kviz/api/achievements/:id — обновить достижение
  router.patch('/kviz/api/achievements/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'feed.achievements', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const b = req.body as R;
    const patch: R = {};
    if (b.name !== undefined) patch.name = esc(String(b.name)).trim();
    if (b.description !== undefined) patch.description = b.description ? esc(String(b.description)).trim() : null;
    if (b.emoji !== undefined) patch.emoji = esc(String(b.emoji)).slice(0, 4);
    if (b.color !== undefined) patch.color = b.color ? String(b.color) : null;
    if (b.sort !== undefined) patch.sort = Number(b.sort);
    if (b.is_active !== undefined) patch.is_active = Boolean(b.is_active);
    const { error } = await supabase.from('app_achievements').update(patch).eq('id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  });

  // GET /kviz/api/profile/:userId/achievements
  router.get('/kviz/api/profile/:userId/achievements', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const targetId = req.params.userId;
    const { data, error } = await supabase.from('app_user_achievements')
      .select('id, created_at, revoked_at, comment, given_by_name, achievement:achievement_id(code, name, emoji, color)')
      .eq('user_id', targetId)
      .order('created_at', { ascending: false });
    if (error?.code === '42P01') { res.json([]); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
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
