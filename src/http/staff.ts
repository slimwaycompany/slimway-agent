import crypto from 'crypto';
import express, { Application } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, requireAdmin, invalidateUserCache, invalidatePositionCache, invalidateOrgCache, invalidateUnitCache, can, loadOrgTree, buildUnitPath, PermEntry } from './auth';
import { PERM_CATALOG, POSITION_PRESETS } from '../core/permissions';
import { env } from '../config';
import type { ExtendedSession, OrgNode } from './auth';

// AES-256-GCM helpers for staff password copy
function encryptStaffPwd(plaintext: string): string | null {
  if (!env.STAFF_PWD_KEY) return null;
  try {
    const key = Buffer.from(env.STAFF_PWD_KEY, 'base64');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  } catch { return null; }
}

function decryptStaffPwd(enc: string): string | null {
  if (!env.STAFF_PWD_KEY) return null;
  try {
    const [ivB64, tagB64, dataB64] = enc.split(':');
    if (!ivB64 || !tagB64 || !dataB64) return null;
    const key = Buffer.from(env.STAFF_PWD_KEY, 'base64');
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const data = Buffer.from(dataB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(data).toString('utf8') + decipher.final('utf8');
  } catch { return null; }
}

type Perms = Record<string, PermEntry>;

function permsNotWider(actorPerms: Perms, candidates: Array<{perm_key: string; level: string; see_all: boolean}>): boolean {
  for (const pp of candidates) {
    const ap = actorPerms[pp.perm_key];
    if (!ap) return false;
    if (pp.level === 'edit' && ap.level !== 'edit') return false;
    if (pp.see_all && !ap.see_all) return false;
  }
  return true;
}

async function requireStaffAccess(
  req: express.Request,
  res: express.Response,
  level: 'view' | 'edit' = 'view',
): Promise<{ session: ExtendedSession; isAdmin: boolean } | null> {
  const session = await getSessionWithPerms(req);
  if (!session) { res.status(401).json({ error: 'Unauthorized' }); return null; }
  if (session.role === 'admin') return { session, isAdmin: true };
  if (!can(session, 'settings.staff', level)) { res.status(403).json({ error: 'Нет доступа' }); return null; }
  return { session, isAdmin: false };
}

async function auditLog(actor: string, action: string, entityId: string, details: Record<string, unknown> = {}): Promise<void> {
  try {
    await supabase.from('crm_audit_log').insert({
      entity_type: 'app_users', entity_id: entityId, action, actor, details,
    });
  } catch {}
}

export function mountStaffRoutes(app: Application): void {

  // GET /api/permissions/catalog — authed staff management users
  app.get('/api/permissions/catalog', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'view');
    if (!r) return;
    res.json(PERM_CATALOG);
  });

  // ── Departments ───────────────────────────────────────────────────────────────

  app.get('/api/departments', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase
      .from('app_departments')
      .select('code, name, short_name, report_column, perm_blocks, head_user_id, sort, is_archived')
      .order('sort', { ascending: true });
    if (error) { res.status(500).json({ error: error.message }); return; }
    // Enrich with employee counts and head user names
    const { data: userDepts } = await supabase.from('app_user_departments').select('dept_code');
    const countMap: Record<string, number> = {};
    for (const ud of userDepts || []) countMap[ud.dept_code as string] = (countMap[ud.dept_code as string] || 0) + 1;
    const headIds = [...new Set((data || []).map(d => d.head_user_id).filter(Boolean))];
    let headMap: Record<string, string> = {};
    if (headIds.length > 0) {
      const { data: heads } = await supabase.from('app_users').select('id, display_name, full_name').in('id', headIds);
      for (const h of heads || []) headMap[h.id as string] = (h.full_name || h.display_name) as string;
    }
    res.json((data || []).map(d => ({
      ...d,
      employee_count: countMap[d.code] || 0,
      head_name: d.head_user_id ? (headMap[d.head_user_id as string] || null) : null,
    })));
  });

  app.patch('/api/departments/:code', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    if (!r.isAdmin && !can(r.session, 'settings.departments', 'edit')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    const { code } = req.params;
    const { name, short_name, report_column, perm_blocks, head_user_id, sort, is_archived } = req.body as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = String(name).trim();
    if (short_name !== undefined) patch.short_name = String(short_name).trim();
    if (report_column !== undefined) patch.report_column = report_column || null;
    if (perm_blocks !== undefined) patch.perm_blocks = perm_blocks;
    if (head_user_id !== undefined) patch.head_user_id = head_user_id || null;
    if (sort !== undefined) patch.sort = Number(sort);
    if (is_archived !== undefined) patch.is_archived = Boolean(is_archived);
    if (Object.keys(patch).length === 0) { res.status(400).json({ error: 'Нет полей' }); return; }
    const { error } = await supabase.from('app_departments').update(patch).eq('code', code);
    if (error) { res.status(500).json({ error: 'Не удалось обновить отдел' }); return; }
    // Invalidate caches for all users in this dept
    const { data: affected } = await supabase.from('app_user_departments').select('user_id').eq('dept_code', code);
    for (const u of affected || []) invalidateUserCache(u.user_id as string);
    // Also invalidate head user (scope boost)
    if (head_user_id) invalidateUserCache(String(head_user_id));
    await auditLog(r.session.display_name, 'update_department', code, patch);
    res.json({ ok: true });
  });

  // GET /api/departments/grid — stub (replaced by org structure in 140.2)
  app.get('/api/departments/grid', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'view');
    if (!r) return;
    res.json([]);
  });

  // PUT /api/departments/grid — stub (replaced by org structure in 140.2)
  app.put('/api/departments/grid', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    res.json({ ok: true });
  });

  // ── Positions (admin-only) ───────────────────────────────────────────────────

  app.get('/api/positions', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { data, error } = await supabase
      .from('app_positions')
      .select('id, code, name, description, sort, is_archived, created_at')
      .order('sort', { ascending: true });
    if (error) { res.status(500).json({ error: error.message }); return; }
    // Add employee count per position
    const { data: counts } = await supabase
      .from('app_users')
      .select('position_id')
      .not('position_id', 'is', null)
      .eq('is_active', true);
    const countMap: Record<string, number> = {};
    for (const u of counts || []) countMap[u.position_id as string] = (countMap[u.position_id as string] || 0) + 1;
    res.json((data || []).map(p => ({ ...p, employee_count: countMap[p.id] || 0 })));
  });

  app.post('/api/positions', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { name, description } = req.body as Record<string, string>;
    if (!name?.trim()) { res.status(400).json({ error: 'Название обязательно' }); return; }
    if (name.trim().length < 2 || name.trim().length > 60) {
      res.status(400).json({ error: 'Название: от 2 до 60 символов' }); return;
    }
    const { data, error } = await supabase.from('app_positions').insert({
      name: name.trim(), description: description?.trim() || null,
    }).select('id').single();
    if (error) {
      if (error.message.includes('unique') || error.message.includes('duplicate')) {
        res.status(409).json({ error: 'Такая должность уже есть' }); return;
      }
      res.status(500).json({ error: 'Не удалось создать должность' }); return;
    }
    res.status(201).json({ id: (data as any).id });
  });

  app.patch('/api/positions/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { name, description, is_archived } = req.body as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (name !== undefined) {
      const n = String(name).trim();
      if (n.length < 2 || n.length > 60) { res.status(400).json({ error: 'Название: от 2 до 60 символов' }); return; }
      patch.name = n;
    }
    if (description !== undefined) patch.description = description ? String(description).trim() : null;
    if (is_archived !== undefined) patch.is_archived = Boolean(is_archived);
    if (Object.keys(patch).length === 0) { res.status(400).json({ error: 'Нет полей' }); return; }
    patch.updated_at = new Date().toISOString();
    const { error } = await supabase.from('app_positions').update(patch).eq('id', req.params.id);
    if (error) {
      if (error.message.includes('unique') || error.message.includes('duplicate')) {
        res.status(409).json({ error: 'Такая должность уже есть' }); return;
      }
      res.status(500).json({ error: 'Не удалось обновить должность' }); return;
    }
    res.json({ ok: true });
  });

  app.delete('/api/positions/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { count } = await supabase
      .from('app_users')
      .select('*', { count: 'exact', head: true })
      .eq('position_id', req.params.id);
    if ((count ?? 0) > 0) {
      res.status(409).json({ error: `Нельзя удалить: у должности ${count} сотрудников` }); return;
    }
    // Only allow deleting custom positions (code is null)
    const { data: pos } = await supabase.from('app_positions').select('code').eq('id', req.params.id).maybeSingle();
    if (pos?.code) { res.status(409).json({ error: 'Готовую должность удалить нельзя, только архивировать' }); return; }
    await supabase.from('app_position_permissions').delete().eq('position_id', req.params.id);
    const { error } = await supabase.from('app_positions').delete().eq('id', req.params.id);
    if (error) { res.status(500).json({ error: 'Не удалось удалить должность' }); return; }
    res.json({ ok: true });
  });

  app.get('/api/positions/:id/permissions', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { data, error } = await supabase
      .from('app_position_permissions')
      .select('perm_key, level, see_all, scope')
      .eq('position_id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  app.put('/api/positions/:id/permissions', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { id } = req.params;
    const rows = req.body as Array<{ perm_key: string; level: string; see_all?: boolean; scope?: string }>;
    if (!Array.isArray(rows)) { res.status(400).json({ error: 'Ожидается массив' }); return; }
    await supabase.from('app_position_permissions').delete().eq('position_id', id);
    const insert = rows
      .filter(r => r.perm_key && ['view', 'edit'].includes(r.level))
      .map(r => ({ position_id: id, perm_key: r.perm_key, level: r.level, see_all: Boolean(r.see_all), scope: r.scope || 'branch' }));
    if (insert.length > 0) {
      const { error } = await supabase.from('app_position_permissions').insert(insert);
      if (error) { res.status(500).json({ error: 'Не удалось сохранить права' }); return; }
    }
    await invalidatePositionCache(id);
    res.json({ ok: true });
  });

  // POST /api/positions/:id/reset — reset to preset
  app.post('/api/positions/:id/reset', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { data: pos } = await supabase.from('app_positions').select('code').eq('id', req.params.id).maybeSingle();
    if (!pos?.code || !POSITION_PRESETS[pos.code as string]) {
      res.status(400).json({ error: 'У этой должности нет стандартного набора' }); return;
    }
    const id = req.params.id;
    await supabase.from('app_position_permissions').delete().eq('position_id', id);
    const rows = POSITION_PRESETS[pos.code as string].map(p => ({
      position_id: id,
      perm_key: p.perm_key,
      level: p.level,
      see_all: p.see_all,
      scope: p.scope || (p.see_all ? 'all' : 'branch'),
    }));
    await supabase.from('app_position_permissions').insert(rows);
    await invalidatePositionCache(id);
    res.json({ ok: true });
  });

  // POST /api/positions/:id/copy-perms — copy perms from another position
  app.post('/api/positions/:id/copy-perms', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { from_position_id } = req.body as Record<string, string>;
    if (!from_position_id) { res.status(400).json({ error: 'from_position_id обязателен' }); return; }
    const { data: src } = await supabase
      .from('app_position_permissions')
      .select('perm_key, level, see_all')
      .eq('position_id', from_position_id);
    const id = req.params.id;
    await supabase.from('app_position_permissions').delete().eq('position_id', id);
    if ((src || []).length > 0) {
      await supabase.from('app_position_permissions').insert(
        (src || []).map(r => ({ position_id: id, perm_key: r.perm_key, level: r.level, see_all: r.see_all })),
      );
    }
    await invalidatePositionCache(id);
    res.json({ ok: true });
  });

  // ── Staff CRUD ────────────────────────────────────────────────────────────────

  app.get('/api/staff', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'view');
    if (!r) return;
    let q = supabase
      .from('app_users')
      .select('id, login, display_name, full_name, role, phone, iin, is_active, fired_at, last_login_at, created_at, position_id, custom_permissions, branch_id, all_branches, is_dietitian, password_enc')
      .order('display_name', { ascending: true });
    // Non-admin: only own branch, no admins
    if (!r.isAdmin) {
      if (!r.session.all_branches && r.session.branch_id) q = q.eq('branch_id', r.session.branch_id);
      q = q.eq('role', 'manager');
    }
    const { data, error } = await q;
    if (error) { res.status(500).json({ error: error.message }); return; }
    // Enrich with position names, departments
    const posIds = [...new Set((data || []).map(u => u.position_id).filter(Boolean))] as string[];
    let posMap: Record<string, string> = {};
    if (posIds.length > 0) {
      const { data: positions } = await supabase.from('app_positions').select('id, name').in('id', posIds);
      for (const p of positions || []) posMap[p.id as string] = p.name as string;
    }
    const userIds = (data || []).map(u => u.id as string);
    // Load org units for all users
    let unitsByUser: Record<string, Array<{ id: string; path: string }>> = {};
    if (userIds.length > 0) {
      const [{ data: memberRows }, orgNodes] = await Promise.all([
        supabase.from('app_org_unit_members').select('user_id, unit_id').in('user_id', userIds),
        loadOrgTree(),
      ]);
      for (const row of (memberRows || []) as Array<{ user_id: string; unit_id: string }>) {
        if (!unitsByUser[row.user_id]) unitsByUser[row.user_id] = [];
        unitsByUser[row.user_id].push({ id: row.unit_id, path: buildUnitPath(row.unit_id, orgNodes) });
      }
    }
    // Mask IIN: show only first 4 and last 2 digits
    function maskIin(iin: string | null): string | null {
      if (!iin || iin.length < 6) return iin;
      return iin.slice(0, 4) + '••••••' + iin.slice(-2);
    }
    res.json((data || []).map(u => ({
      ...u,
      iin: maskIin(u.iin as string | null),
      position_name: u.position_id ? (posMap[u.position_id as string] || null) : null,
      departments: [],  // legacy field kept for compat
      units: unitsByUser[u.id as string] || [],
      has_password_enc: Boolean(u.password_enc),
      password_enc: undefined, // never expose the encrypted value in list
    })));
  });

  app.post('/api/staff', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { login, display_name, full_name, role, phone, iin, password, position_id, branch_id, all_branches } = req.body as Record<string, unknown>;
    if (!login || !display_name || !password) {
      res.status(400).json({ error: 'login, display_name, password обязательны' }); return;
    }
    const finalRole = String(role || 'manager');
    if (!['admin', 'manager'].includes(finalRole)) {
      res.status(400).json({ error: 'role должен быть admin или manager' }); return;
    }
    if (!r.isAdmin && finalRole === 'admin') {
      res.status(403).json({ error: 'Нельзя назначить роль Разработчик' }); return;
    }
    if (!r.isAdmin && finalRole === 'manager' && !position_id) {
      res.status(400).json({ error: 'Должность обязательна' }); return;
    }
    if (iin && String(iin).length !== 12) {
      res.status(400).json({ error: 'ИИН должен содержать 12 цифр' }); return;
    }
    // Non-admin: check position perms are not wider
    if (!r.isAdmin && position_id) {
      const { data: posPerms } = await supabase
        .from('app_position_permissions').select('perm_key, level, see_all').eq('position_id', position_id);
      if (!permsNotWider(r.session.perms, posPerms || [])) {
        res.status(403).json({ error: 'Нельзя выдать права шире своих' }); return;
      }
    }
    const { data, error } = await supabase.rpc('app_create_user', {
      p_login: String(login).trim().toLowerCase(),
      p_display_name: String(display_name).trim(),
      p_role: finalRole,
      p_phone: phone ? String(phone).trim() : null,
      p_password: String(password),
    });
    if (error) {
      const msg = error.message;
      if (msg.includes('login_taken') || msg.includes('duplicate') || msg.includes('unique')) {
        res.status(409).json({ error: 'Такой логин уже есть' }); return;
      }
      if (msg.includes('bad_login')) { res.status(400).json({ error: 'Логин: латиница, цифры, . _ -, от 3 до 32 символов' }); return; }
      if (msg.includes('password_too_short')) { res.status(400).json({ error: 'Пароль минимум 6 символов' }); return; }
      res.status(500).json({ error: 'Не удалось создать сотрудника' }); return;
    }
    const newId = data as string;
    // Update additional fields
    const patch: Record<string, unknown> = {};
    if (position_id) patch.position_id = position_id;
    if (full_name) patch.full_name = String(full_name).trim() || null;
    if (iin) patch.iin = String(iin).replace(/\D/g, '');
    if (r.isAdmin) {
      if (branch_id !== undefined) patch.branch_id = branch_id || null;
      if (all_branches !== undefined) patch.all_branches = Boolean(all_branches);
    } else if (r.session.branch_id) {
      patch.branch_id = r.session.branch_id;
    }
    // Store password copy
    const pwdEnc = encryptStaffPwd(String(password));
    if (pwdEnc) patch.password_enc = pwdEnc;
    if (Object.keys(patch).length > 0) {
      await supabase.from('app_users').update(patch).eq('id', newId);
    }
    // Branches
    if (r.isAdmin && Array.isArray(req.body.branch_ids) && (req.body.branch_ids as string[]).length > 0) {
      await supabase.from('app_user_branches').insert((req.body.branch_ids as string[]).map(bid => ({ user_id: newId, branch_id: bid })));
    }
    await auditLog(r.session.display_name, 'create', newId, { login: String(login).trim().toLowerCase() });
    res.status(201).json({ id: newId });
  });

  app.patch('/api/staff/:id', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    // Non-admin can't modify themselves
    if (!r.isAdmin && id === r.session.id) {
      res.status(403).json({ error: 'Нельзя изменить свою учётную запись' }); return;
    }
    // Load target user
    const { data: target } = await supabase
      .from('app_users')
      .select('role, branch_id, position_id')
      .eq('id', id)
      .maybeSingle();
    if (!target) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }
    if (!r.isAdmin && target.role === 'admin') {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    if (!r.isAdmin && !r.session.all_branches && target.branch_id !== r.session.branch_id) {
      res.status(403).json({ error: 'Сотрудник другого филиала' }); return;
    }
    const { display_name, full_name, phone, login, role, position_id, branch_id, all_branches, is_dietitian, iin, is_active, branch_ids } = req.body as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (display_name !== undefined) patch.display_name = String(display_name).trim();
    if (full_name !== undefined) patch.full_name = full_name ? String(full_name).trim() : null;
    if (phone !== undefined) patch.phone = phone ? String(phone).trim() : null;
    if (login !== undefined) patch.login = String(login).trim().toLowerCase();
    if (iin !== undefined) {
      if (iin && String(iin).replace(/\D/g, '').length !== 12) {
        res.status(400).json({ error: 'ИИН должен содержать 12 цифр' }); return;
      }
      patch.iin = iin ? String(iin).replace(/\D/g, '') : null;
    }
    if (role !== undefined) {
      if (!['admin', 'manager'].includes(String(role))) {
        res.status(400).json({ error: 'role должен быть admin или manager' }); return;
      }
      if (!r.isAdmin && String(role) === 'admin') {
        res.status(403).json({ error: 'Нельзя назначить роль Разработчик' }); return;
      }
      patch.role = role;
    }
    if (is_active !== undefined) {
      // Can't deactivate yourself or last admin
      if (id === r.session.id) { res.status(403).json({ error: 'Нельзя деактивировать себя' }); return; }
      if (!Boolean(is_active)) {
        const { data: tgt } = await supabase.from('app_users').select('role, auth_version').eq('id', id).maybeSingle();
        if (tgt?.role === 'admin') {
          const { count } = await supabase.from('app_users').select('*', { count: 'exact', head: true }).eq('role', 'admin').eq('is_active', true);
          if ((count ?? 0) <= 1) { res.status(409).json({ error: 'Нельзя деактивировать последнего Разработчика' }); return; }
        }
        patch.is_active = false;
        // Revoke all sessions by bumping auth_version
        const { data: tgtV } = await supabase.from('app_users').select('auth_version').eq('id', id).maybeSingle();
        patch.auth_version = ((tgtV?.auth_version as number) || 1) + 1;
        patch.fired_at = null; // is_active=false doesn't mean fired
      } else {
        patch.is_active = true;
      }
    }
    if (position_id !== undefined) {
      // Non-admin: check new position perms are not wider
      if (!r.isAdmin && position_id) {
        const { data: posPerms } = await supabase
          .from('app_position_permissions').select('perm_key, level, see_all').eq('position_id', position_id);
        if (!permsNotWider(r.session.perms, posPerms || [])) {
          res.status(403).json({ error: 'Нельзя выдать права шире своих' }); return;
        }
      }
      patch.position_id = position_id || null;
    }
    if (branch_id !== undefined && r.isAdmin) patch.branch_id = branch_id || null;
    if (all_branches !== undefined && r.isAdmin) patch.all_branches = Boolean(all_branches);
    if (is_dietitian !== undefined) patch.is_dietitian = Boolean(is_dietitian);
    if (Object.keys(patch).length > 0) {
      patch.updated_at = new Date().toISOString();
      const { error } = await supabase.from('app_users').update(patch).eq('id', id);
      if (error) {
        if (error.message.includes('duplicate') || error.message.includes('unique')) {
          res.status(409).json({ error: 'Такой логин уже есть' }); return;
        }
        res.status(500).json({ error: 'Не удалось обновить сотрудника' }); return;
      }
    }
    // Handle branch_ids update (admin only)
    if (r.isAdmin && branch_ids !== undefined && Array.isArray(branch_ids)) {
      await supabase.from('app_user_branches').delete().eq('user_id', id);
      if (branch_ids.length > 0) {
        await supabase.from('app_user_branches').insert(branch_ids.map(bid => ({ user_id: id, branch_id: bid })));
      }
    }
    invalidateUserCache(id);
    await auditLog(r.session.display_name, 'update', id, { ...patch, branch_ids });
    res.json({ ok: true });
  });

  app.post('/api/staff/:id/password', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    if (!r.isAdmin && id === r.session.id) {
      res.status(403).json({ error: 'Нельзя изменить свою учётную запись' }); return;
    }
    const { password } = req.body as Record<string, string>;
    if (!password || password.length < 6) {
      res.status(400).json({ error: 'Пароль минимум 6 символов' }); return;
    }
    const { error } = await supabase.rpc('app_set_password', { p_user_id: id, p_password: password });
    if (error) {
      if (error.message.includes('password_too_short')) { res.status(400).json({ error: 'Пароль минимум 6 символов' }); return; }
      res.status(500).json({ error: 'Не удалось сменить пароль' }); return;
    }
    // Store encrypted copy
    const pwdEnc = encryptStaffPwd(password);
    if (pwdEnc) {
      await supabase.from('app_users').update({ password_enc: pwdEnc }).eq('id', id);
    }
    invalidateUserCache(id);
    await auditLog(r.session.display_name, 'set_password', id, {});
    res.json({ ok: true });
  });

  // GET /api/staff/:id/password — admin only: decrypt and return staff password
  app.get('/api/staff/:id/password', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для Разработчика' }); return; }
    const { id } = req.params;
    const { data: user } = await supabase.from('app_users').select('password_enc').eq('id', id).maybeSingle();
    if (!user) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }
    if (!user.password_enc) {
      res.json({ password: null, note: 'Пароль задан до 10.12, смените, чтобы видеть' }); return;
    }
    if (!env.STAFF_PWD_KEY) {
      res.json({ password: null, note: 'Не задан ключ STAFF_PWD_KEY' }); return;
    }
    const pwd = decryptStaffPwd(user.password_enc as string);
    if (!pwd) { res.json({ password: null, note: 'Не удалось расшифровать пароль' }); return; }
    await auditLog(session.display_name, 'view_password', id, {});
    res.json({ password: pwd });
  });

  // GET /api/staff/:id/permissions
  app.get('/api/staff/:id/permissions', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase
      .from('app_user_permissions')
      .select('perm_key, level, see_all, scope')
      .eq('user_id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // PUT /api/staff/:id/permissions — replace custom permissions
  app.put('/api/staff/:id/permissions', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    if (!r.isAdmin && id === r.session.id) {
      res.status(403).json({ error: 'Нельзя изменить свою учётную запись' }); return;
    }
    const rows = req.body as Array<{ perm_key: string; level: string; see_all?: boolean; scope?: string }>;
    if (!Array.isArray(rows)) { res.status(400).json({ error: 'Ожидается массив' }); return; }
    // Non-admin: check new perms are not wider
    if (!r.isAdmin && !permsNotWider(r.session.perms, rows as any)) {
      res.status(403).json({ error: 'Нельзя выдать права шире своих' }); return;
    }
    await supabase.from('app_user_permissions').delete().eq('user_id', id);
    const insert = rows
      .filter(rr => rr.perm_key && ['view', 'edit'].includes(rr.level))
      .map(rr => ({ user_id: id, perm_key: rr.perm_key, level: rr.level, see_all: Boolean(rr.see_all), scope: rr.scope || 'branch' }));
    if (insert.length > 0) {
      const { error } = await supabase.from('app_user_permissions').insert(insert);
      if (error) { res.status(500).json({ error: 'Не удалось сохранить права' }); return; }
    }
    // Enable custom_permissions
    await supabase.from('app_users').update({ custom_permissions: true, updated_at: new Date().toISOString() }).eq('id', id);
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // DELETE /api/staff/:id/permissions — remove custom perms (revert to position)
  app.delete('/api/staff/:id/permissions', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    if (!r.isAdmin && id === r.session.id) {
      res.status(403).json({ error: 'Нельзя изменить свою учётную запись' }); return;
    }
    await supabase.from('app_user_permissions').delete().eq('user_id', id);
    await supabase.from('app_users').update({ custom_permissions: false, updated_at: new Date().toISOString() }).eq('id', id);
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // POST /api/staff/:id/permissions/copy-from-position — copy position perms to user
  app.post('/api/staff/:id/permissions/copy-from-position', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { data: user } = await supabase.from('app_users').select('position_id').eq('id', id).maybeSingle();
    if (!user?.position_id) { res.status(400).json({ error: 'У сотрудника нет должности' }); return; }
    const { data: posPerms } = await supabase
      .from('app_position_permissions').select('perm_key, level, see_all').eq('position_id', user.position_id);
    await supabase.from('app_user_permissions').delete().eq('user_id', id);
    if ((posPerms || []).length > 0) {
      await supabase.from('app_user_permissions').insert(
        (posPerms || []).map(p => ({ user_id: id, perm_key: p.perm_key, level: p.level, see_all: p.see_all })),
      );
    }
    await supabase.from('app_users').update({ custom_permissions: true, updated_at: new Date().toISOString() }).eq('id', id);
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // POST /api/staff/:id/permissions/copy — copy from another user
  app.post('/api/staff/:id/permissions/copy', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { from_user_id } = req.body as Record<string, string>;
    if (!from_user_id) { res.status(400).json({ error: 'from_user_id обязателен' }); return; }
    const { data: srcPerms } = await supabase
      .from('app_user_permissions').select('perm_key, level, see_all').eq('user_id', from_user_id);
    if (!r.isAdmin && !permsNotWider(r.session.perms, srcPerms as any || [])) {
      res.status(403).json({ error: 'Нельзя выдать права шире своих' }); return;
    }
    await supabase.from('app_user_permissions').delete().eq('user_id', id);
    if ((srcPerms || []).length > 0) {
      await supabase.from('app_user_permissions').insert(
        (srcPerms || []).map(p => ({ user_id: id, perm_key: p.perm_key, level: p.level, see_all: p.see_all })),
      );
    }
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // POST /api/staff/:id/fire
  app.post('/api/staff/:id/fire', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    if (!r.isAdmin && id === r.session.id) {
      res.status(403).json({ error: 'Нельзя изменить свою учётную запись' }); return;
    }
    // Can't remove last admin
    const { data: target } = await supabase.from('app_users').select('role, auth_version').eq('id', id).maybeSingle();
    if (!target) { res.status(404).json({ error: 'Не найден' }); return; }
    if (target.role === 'admin') {
      const { count } = await supabase.from('app_users')
        .select('*', { count: 'exact', head: true }).eq('role', 'admin').eq('is_active', true);
      if ((count ?? 0) <= 1) { res.status(409).json({ error: 'Нельзя уволить последнего администратора' }); return; }
    }
    const { error } = await supabase.from('app_users').update({
      is_active: false, fired_at: new Date().toISOString(),
      auth_version: (target.auth_version as number) + 1,
      updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось уволить сотрудника' }); return; }
    invalidateUserCache(id);
    await auditLog(r.session.display_name, 'fire', id, {});
    res.json({ ok: true });
  });

  // DELETE /api/staff/:id/fire — restore
  app.delete('/api/staff/:id/fire', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { error } = await supabase.from('app_users').update({
      is_active: true, fired_at: null, updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось восстановить сотрудника' }); return; }
    await auditLog(r.session.display_name, 'restore', id, {});
    res.json({ ok: true });
  });

  // DELETE /api/staff/:id — physical delete
  app.delete('/api/staff/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { id } = req.params;
    // Check records across all relevant tables
    const checks = [
      supabase.from('app_login_log').select('*', { count: 'exact', head: true }).eq('user_id', id),
    ];
    // Also check by display_name in author tables
    const { data: user } = await supabase.from('app_users').select('display_name').eq('id', id).maybeSingle();
    const name = user?.display_name as string | undefined;
    let totalRecords = 0;
    for (const q of checks) {
      const { count } = await q;
      totalRecords += count ?? 0;
    }
    if (name) {
      // Check tables where display_name is author
      const nameTables = [
        supabase.from('crm_sales').select('*', { count: 'exact', head: true }).eq('cashier', name),
        supabase.from('cash_shifts').select('*', { count: 'exact', head: true }).eq('opened_by', name),
        supabase.from('qualify_sessions').select('*', { count: 'exact', head: true }).eq('consultant', name),
      ];
      for (const q of nameTables) {
        const { count } = await q;
        totalRecords += count ?? 0;
      }
    }
    if (totalRecords > 0) {
      res.status(409).json({ error: `Удалить нельзя: за сотрудником ${totalRecords} записей. Можно уволить.` }); return;
    }
    await supabase.from('app_user_permissions').delete().eq('user_id', id);
    const { error } = await supabase.from('app_users').delete().eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось удалить сотрудника' }); return; }
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // POST /api/staff/:id/logout-all
  app.post('/api/staff/:id/logout-all', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    if (!r.isAdmin && id === r.session.id) {
      res.status(403).json({ error: 'Нельзя изменить свою учётную запись' }); return;
    }
    const { data: user } = await supabase.from('app_users').select('auth_version').eq('id', id).maybeSingle();
    if (!user) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }
    const { error } = await supabase.from('app_users').update({
      auth_version: (user.auth_version as number) + 1,
      updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось завершить сессии' }); return; }
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // GET /api/staff/:id/login-log — admin only
  app.get('/api/staff/:id/login-log', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { data, error } = await supabase
      .from('app_login_log')
      .select('id, ok, reason, ip, user_agent, created_at')
      .eq('user_id', req.params.id)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // ── Org Structure ─────────────────────────────────────────────────────────────

  async function requireOrgAccess(
    req: express.Request, res: express.Response, level: 'view' | 'edit' = 'view',
  ): Promise<{ session: ExtendedSession; isAdmin: boolean } | null> {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return null; }
    if (session.role === 'admin') return { session, isAdmin: true };
    if (!can(session, 'settings.org', level)) { res.status(403).json({ error: 'Нет доступа' }); return null; }
    return { session, isAdmin: false };
  }

  // GET /api/org/tree — full tree with member counts
  app.get('/api/org/tree', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase
      .from('app_org_units')
      .select('id, parent_id, name, short_name, kind, branch_id, head_user_id, report_column, sort, is_archived')
      .order('sort', { ascending: true });
    if (error) { res.status(500).json({ error: error.message }); return; }
    // Enrich with member counts and head names
    const { data: members } = await supabase.from('app_org_unit_members').select('unit_id');
    const countMap: Record<string, number> = {};
    for (const m of members || []) countMap[m.unit_id as string] = (countMap[m.unit_id as string] || 0) + 1;
    const headIds = [...new Set((data || []).map((n: any) => n.head_user_id).filter(Boolean))];
    let headMap: Record<string, string> = {};
    if (headIds.length > 0) {
      const { data: heads } = await supabase.from('app_users').select('id, display_name, full_name').in('id', headIds).neq('role', 'admin');
      for (const h of heads || []) headMap[h.id as string] = ((h.full_name || h.display_name) as string);
    }
    // Load branch names
    const { data: branchRows } = await supabase.from('crm_branches').select('id, name, short_code');
    const branchMap: Record<string, string> = {};
    for (const b of branchRows || []) branchMap[b.id as string] = ((b.name || b.short_code) as string) || '';
    // Build tree: id → node with children
    const nodeMap: Record<string, any> = {};
    const rows = (data || []) as any[];
    for (const n of rows) {
      nodeMap[n.id] = {
        ...n,
        member_count: countMap[n.id] || 0,
        head_name: n.head_user_id ? (headMap[n.head_user_id] || null) : null,
        branch_name: n.branch_id ? (branchMap[n.branch_id] || null) : null,
        children: [],
      };
    }
    const roots: any[] = [];
    for (const n of rows) {
      if (n.parent_id && nodeMap[n.parent_id]) {
        nodeMap[n.parent_id].children.push(nodeMap[n.id]);
      } else {
        if (n.parent_id) console.warn('[org/tree] orphan node', n.id, 'parent', n.parent_id);
        roots.push(nodeMap[n.id]);
      }
    }
    res.json(roots);
  });

  // POST /api/org/units — create node
  app.post('/api/org/units', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { parent_id, name, short_name, kind, branch_id, report_column, sort } = req.body as Record<string, unknown>;
    if (!name || !kind) { res.status(400).json({ error: 'name и kind обязательны' }); return; }
    const validKinds = ['root', 'department', 'branch', 'group'];
    if (!validKinds.includes(String(kind))) { res.status(400).json({ error: 'kind: root/department/branch/group' }); return; }
    if (String(kind) === 'branch') {
      if (!branch_id) { res.status(400).json({ error: 'Для узла типа «Филиал» необходимо выбрать филиал CRM' }); return; }
      if (parent_id) {
        const { count } = await supabase.from('app_org_units').select('*', { count: 'exact', head: true })
          .eq('parent_id', String(parent_id)).eq('branch_id', String(branch_id)).eq('kind', 'branch');
        if ((count ?? 0) > 0) {
          const { data: brRow } = await supabase.from('crm_branches').select('short_code, name').eq('id', String(branch_id)).maybeSingle();
          const bn = ((brRow as any)?.short_code || (brRow as any)?.name || 'Этот филиал') as string;
          res.status(409).json({ error: `${bn} уже есть в этом отделе` }); return;
        }
      }
    }
    // Only one root allowed
    if (kind === 'root') {
      const { count } = await supabase.from('app_org_units').select('*', { count: 'exact', head: true }).eq('kind', 'root');
      if ((count ?? 0) > 0) { res.status(409).json({ error: 'Корневой узел уже существует' }); return; }
    }
    const { data, error } = await supabase.from('app_org_units').insert({
      parent_id: parent_id || null, name: String(name).trim(),
      short_name: short_name ? String(short_name).trim() : null,
      kind, branch_id: branch_id || null,
      report_column: report_column || null, sort: Number(sort ?? 0),
    }).select('id').single();
    if (error) { res.status(500).json({ error: 'Не удалось создать узел' }); return; }
    invalidateOrgCache();
    await auditLog(r.session.display_name, 'create_org_unit', (data as any).id, { name, kind });
    res.status(201).json({ id: (data as any).id });
  });

  // PATCH /api/org/units/:id — update node
  app.patch('/api/org/units/:id', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { name, short_name, branch_id, head_user_id, kind, report_column, sort } = req.body as Record<string, unknown>;
    // Branch uniqueness check when setting branch_id on a branch-type node
    if (branch_id !== undefined && branch_id) {
      const { data: cur } = await supabase.from('app_org_units').select('kind, parent_id').eq('id', id).maybeSingle();
      const effectiveKind = kind ? String(kind) : ((cur as any)?.kind ?? '');
      if (effectiveKind === 'branch' && (cur as any)?.parent_id) {
        const { count } = await supabase.from('app_org_units').select('*', { count: 'exact', head: true })
          .eq('parent_id', (cur as any).parent_id).eq('branch_id', String(branch_id)).eq('kind', 'branch').neq('id', id);
        if ((count ?? 0) > 0) {
          const { data: brRow } = await supabase.from('crm_branches').select('short_code, name').eq('id', String(branch_id)).maybeSingle();
          const bn = ((brRow as any)?.short_code || (brRow as any)?.name || 'Этот филиал') as string;
          res.status(409).json({ error: `${bn} уже есть в этом отделе` }); return;
        }
      }
    }
    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = String(name).trim();
    if (short_name !== undefined) patch.short_name = short_name ? String(short_name).trim() : null;
    if (branch_id !== undefined) patch.branch_id = branch_id || null;
    if (head_user_id !== undefined) patch.head_user_id = head_user_id || null;
    if (kind !== undefined && ['department', 'branch', 'group'].includes(String(kind))) patch.kind = String(kind);
    if (report_column !== undefined) patch.report_column = report_column || null;
    if (sort !== undefined) patch.sort = Number(sort);
    if (Object.keys(patch).length === 0) { res.status(400).json({ error: 'Нет полей' }); return; }
    const { error } = await supabase.from('app_org_units').update(patch).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось обновить узел' }); return; }
    await invalidateUnitCache(id);
    await auditLog(r.session.display_name, 'update_org_unit', id, patch);
    res.json({ ok: true });
  });

  // POST /api/org/units/:id/move — change parent (no cycles allowed)
  app.post('/api/org/units/:id/move', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { parent_id } = req.body as { parent_id: string | null };
    // Check no cycle: parent_id must not be a descendant of id
    if (parent_id) {
      const { data: all } = await supabase.from('app_org_units').select('id, parent_id');
      const nodes: Record<string, string | null> = {};
      for (const n of all || []) nodes[n.id as string] = n.parent_id as string | null;
      let cur: string | null = parent_id;
      while (cur) {
        if (cur === id) { res.status(400).json({ error: 'Нельзя переместить узел под его потомка' }); return; }
        cur = nodes[cur] ?? null;
      }
    }
    const { error } = await supabase.from('app_org_units').update({ parent_id: parent_id || null }).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось переместить узел' }); return; }
    invalidateOrgCache();
    await auditLog(r.session.display_name, 'move_org_unit', id, { parent_id });
    res.json({ ok: true });
  });

  // POST /api/org/units/:id/archive — archive node (only if no active members or children)
  app.post('/api/org/units/:id/archive', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const [{ count: memberCount }, { count: childCount }] = await Promise.all([
      supabase.from('app_org_unit_members').select('*', { count: 'exact', head: true }).eq('unit_id', id),
      supabase.from('app_org_units').select('*', { count: 'exact', head: true }).eq('parent_id', id).eq('is_archived', false),
    ]);
    if ((memberCount ?? 0) > 0) {
      res.status(409).json({ error: `Нельзя архивировать: в узле ${memberCount} сотрудников. Убери их сначала.` }); return;
    }
    if ((childCount ?? 0) > 0) {
      res.status(409).json({ error: `Нельзя архивировать: есть ${childCount} активных подузлов.` }); return;
    }
    const { error } = await supabase.from('app_org_units').update({ is_archived: true }).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось архивировать узел' }); return; }
    await invalidateUnitCache(id);
    await auditLog(r.session.display_name, 'archive_org_unit', id, {});
    res.json({ ok: true });
  });

  // PUT /api/org/units/:id/members — replace member list
  app.put('/api/org/units/:id/members', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { user_ids } = req.body as { user_ids: string[] };
    if (!Array.isArray(user_ids)) { res.status(400).json({ error: 'user_ids обязателен' }); return; }
    await supabase.from('app_org_unit_members').delete().eq('unit_id', id);
    if (user_ids.length > 0) {
      const { error } = await supabase.from('app_org_unit_members')
        .insert(user_ids.map(uid => ({ unit_id: id, user_id: uid })));
      if (error) { res.status(500).json({ error: 'Не удалось обновить список сотрудников' }); return; }
    }
    // Invalidate cache for all affected users
    const { data: prevMembers } = await supabase.from('app_org_unit_members').select('user_id').eq('unit_id', id);
    for (const m of prevMembers || []) invalidateUserCache(m.user_id as string);
    for (const uid of user_ids) invalidateUserCache(uid);
    invalidateOrgCache();
    await auditLog(r.session.display_name, 'update_org_unit_members', id, { count: user_ids.length });
    res.json({ ok: true });
  });

  // GET /api/org/units/:id/members — list members of a node
  app.get('/api/org/units/:id/members', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { id } = req.params;
    const { data, error } = await supabase.from('app_org_unit_members').select('user_id').eq('unit_id', id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    const userIds = (data || []).map((m: any) => m.user_id as string);
    if (userIds.length === 0) { res.json([]); return; }
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name, full_name, position_id')
      .in('id', userIds).eq('is_active', true);
    res.json(users || []);
  });

  // GET /api/org/units/:id/permissions — get permissions for a node
  app.get('/api/org/units/:id/permissions', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase
      .from('app_org_unit_permissions').select('for_role, perm_key, level, scope').eq('unit_id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // PUT /api/org/units/:id/permissions — replace permissions for a node+role
  app.put('/api/org/units/:id/permissions', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { for_role, perms: permRows } = req.body as {
      for_role: 'head' | 'member';
      perms: Array<{ perm_key: string; level: string; scope: string }>;
    };
    if (!['head', 'member'].includes(for_role)) { res.status(400).json({ error: 'for_role: head/member' }); return; }
    if (!Array.isArray(permRows)) { res.status(400).json({ error: 'perms обязателен' }); return; }
    await supabase.from('app_org_unit_permissions').delete().eq('unit_id', id).eq('for_role', for_role);
    const insert = permRows
      .filter(p => p.perm_key && ['view', 'edit'].includes(p.level))
      .map(p => ({
        unit_id: id, for_role,
        perm_key: p.perm_key, level: p.level,
        scope: for_role === 'head' ? 'unit' : (p.scope === 'unit' ? 'unit' : 'own'),
      }));
    if (insert.length > 0) {
      const { error } = await supabase.from('app_org_unit_permissions').insert(insert);
      if (error) { res.status(500).json({ error: 'Не удалось сохранить права' }); return; }
    }
    await invalidateUnitCache(id);
    await auditLog(r.session.display_name, 'update_org_unit_permissions', id, { for_role, count: insert.length });
    res.json({ ok: true });
  });

  // GET /api/org/access/:userId — compute permissions with sources for access check UI
  app.get('/api/org/access/:userId', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { userId } = req.params;
    // Reuse logic from getSessionWithPerms but return sources
    const { data: user } = await supabase.from('app_users')
      .select('position_id, custom_permissions, is_dietitian, branch_id, all_branches, is_active, role, display_name, full_name')
      .eq('id', userId).maybeSingle();
    if (!user || !user.is_active) { res.status(404).json({ error: 'Сотрудник не найден или неактивен' }); return; }

    // Load org membership
    const { data: memberRows } = await supabase.from('app_org_unit_members').select('unit_id').eq('user_id', userId);
    const { data: headRows }   = await supabase.from('app_org_units').select('id').eq('head_user_id', userId).eq('is_archived', false);
    const memberUnitIds = (memberRows || []).map((m: any) => m.unit_id as string);
    const headUnitIds   = (headRows   || []).map((h: any) => h.id as string);
    const allUnitIds = [...new Set([...memberUnitIds, ...headUnitIds])];

    interface AccessRow {
      perm_key: string; level: string; scope: string; branches: string[] | 'all';
      sources: string[];
    }
    const result: Record<string, AccessRow> = {};

    function addSource(key: string, level: string, scope: string, branches: string[] | 'all', source: string) {
      const ex = result[key];
      if (!ex) {
        result[key] = { perm_key: key, level, scope, branches, sources: [source] };
      } else {
        const newLevel = (ex.level === 'edit' || level === 'edit') ? 'edit' : 'view';
        const newScope = (ex.scope === 'unit' || scope === 'unit') ? 'unit' : scope;
        let newBranches: string[] | 'all';
        if (ex.branches === 'all' || branches === 'all') newBranches = 'all';
        else newBranches = [...new Set([...ex.branches, ...branches])];
        result[key] = { perm_key: key, level: newLevel, scope: newScope, branches: newBranches, sources: [...ex.sources, source] };
      }
    }

    if (allUnitIds.length > 0) {
      // Tree-based
      const { data: orgAll } = await supabase.from('app_org_units')
        .select('id, parent_id, branch_id, head_user_id, kind, is_archived, name, short_name');
      const orgNodes = new Map<string, any>();
      for (const n of orgAll || []) orgNodes.set(n.id, { ...n, children: [] });
      for (const [, n] of orgNodes) {
        if (n.parent_id && orgNodes.has(n.parent_id)) orgNodes.get(n.parent_id).children.push(n.id);
      }
      const getPath = (unitId: string): string => {
        const parts: string[] = [];
        let cur: string | null = unitId;
        while (cur) { const n = orgNodes.get(cur); if (!n) break; if (n.kind !== 'root') parts.unshift(n.short_name || n.name); cur = n.parent_id; }
        return parts.join(' › ');
      };
      const getBranches = (unitId: string): string[] | 'all' => {
        const set = new Set<string>();
        const dfs = (id: string) => { const n = orgNodes.get(id); if (!n || n.is_archived) return; if (n.branch_id) set.add(n.branch_id); for (const c of n.children) dfs(c); };
        dfs(unitId);
        if (set.size > 0) return [...set];
        let cur = orgNodes.get(unitId)?.parent_id ?? null;
        while (cur) { const p = orgNodes.get(cur); if (!p) break; if (p.branch_id) return [p.branch_id]; cur = p.parent_id; }
        return 'all';
      };
      const { data: unitPerms } = await supabase.from('app_org_unit_permissions')
        .select('unit_id, for_role, perm_key, level, scope').in('unit_id', allUnitIds);
      for (const uid of allUnitIds) {
        const isHead = headUnitIds.includes(uid);
        const isMember = memberUnitIds.includes(uid);
        const path = getPath(uid);
        const ub = getBranches(uid);
        for (const perm of (unitPerms || []) as any[]) {
          if (perm.unit_id !== uid) continue;
          if (perm.for_role === 'head' && !isHead) continue;
          if (perm.for_role === 'member' && !isMember) continue;
          const scope = (perm.for_role === 'head' || perm.scope === 'unit') ? 'unit' : 'own';
          const sourceLabel = `${path} — ${perm.for_role === 'head' ? 'руководитель' : 'сотрудник'}`;
          addSource(perm.perm_key, perm.level, scope, ub, sourceLabel);
        }
      }
      // Personal exceptions
      if (user.custom_permissions) {
        const { data: custom } = await supabase.from('app_user_permissions').select('perm_key, level, see_all, scope').eq('user_id', userId);
        for (const p of (custom || []) as any[]) addSource(p.perm_key, p.level, p.scope === 'unit' ? 'unit' : p.scope, 'all', 'личное исключение');
      }
    } else if (user.role !== 'admin') {
      // Legacy: position-based
      const src = user.custom_permissions ? 'личные права' : 'должность (не в структуре)';
      let rows: any[] = [];
      if (user.custom_permissions) {
        const { data } = await supabase.from('app_user_permissions').select('perm_key, level, see_all, scope').eq('user_id', userId);
        rows = data || [];
      } else if (user.position_id) {
        const { data } = await supabase.from('app_position_permissions').select('perm_key, level, see_all, scope').eq('position_id', user.position_id);
        rows = data || [];
      }
      for (const r of rows) addSource(r.perm_key, r.level, r.scope || 'branch', 'all', src);
    }

    res.json({
      user: { id: userId, display_name: user.full_name || user.display_name, role: user.role },
      in_tree: allUnitIds.length > 0,
      perms: Object.values(result).sort((a, b) => a.perm_key.localeCompare(b.perm_key)),
    });
  });

  // GET /api/org/staff — list staff excluding admins (for member picker)
  app.get('/api/org/staff', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase.from('app_users')
      .select('id, display_name, full_name, position_id')
      .eq('is_active', true).eq('role', 'manager')
      .order('display_name', { ascending: true });
    if (error) { res.status(500).json({ error: error.message }); return; }
    // Enrich with position names
    const posIds = [...new Set((data || []).map((u: any) => u.position_id).filter(Boolean))] as string[];
    let posMap: Record<string, string> = {};
    if (posIds.length > 0) {
      const { data: positions } = await supabase.from('app_positions').select('id, name').in('id', posIds);
      for (const p of positions || []) posMap[p.id as string] = p.name as string;
    }
    res.json((data || []).map((u: any) => ({
      ...u, position_name: u.position_id ? (posMap[u.position_id] || null) : null,
    })));
  });

  // GET /api/org/units/:id/perm-presets — load from position preset or another unit
  app.get('/api/org/units/:id/perm-presets', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { from_position_code, from_unit_id, for_role } = req.query as Record<string, string>;
    if (!['head', 'member'].includes(for_role || '')) { res.status(400).json({ error: 'for_role обязателен' }); return; }
    if (from_position_code) {
      const preset = POSITION_PRESETS[from_position_code] ?? [];
      res.json(preset.map(p => ({
        perm_key: p.perm_key, level: p.level,
        scope: for_role === 'head' ? 'unit' : (p.scope === 'all' || p.see_all ? 'unit' : 'own'),
      })));
    } else if (from_unit_id) {
      const { data } = await supabase.from('app_org_unit_permissions')
        .select('perm_key, level, scope').eq('unit_id', from_unit_id).eq('for_role', for_role);
      res.json(data || []);
    } else {
      res.status(400).json({ error: 'from_position_code или from_unit_id обязателен' });
    }
  });

  // GET /api/org/branches — list CRM branches for org-unit branch picker
  app.get('/api/org/branches', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase.from('crm_branches').select('id, name, short_code, city').order('name');
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // GET /api/org/units/:id/delete-info — counts for delete confirmation dialog
  app.get('/api/org/units/:id/delete-info', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { data: unit } = await supabase.from('app_org_units').select('id, name, report_column').eq('id', id).maybeSingle();
    if (!unit) { res.status(404).json({ error: 'Узел не найден' }); return; }
    const { data: all } = await supabase.from('app_org_units').select('id, parent_id');
    const inSubtree = new Set<string>([id]);
    const queue = [id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const n of (all || []) as any[]) {
        if (n.parent_id === cur && !inSubtree.has(n.id)) { inSubtree.add(n.id); queue.push(n.id); }
      }
    }
    const subtreeArr = [...inSubtree];
    const [{ count: memberCount }, { count: permCount }] = await Promise.all([
      supabase.from('app_org_unit_members').select('*', { count: 'exact', head: true }).in('unit_id', subtreeArr),
      supabase.from('app_org_unit_permissions').select('*', { count: 'exact', head: true }).in('unit_id', subtreeArr),
    ]);
    res.json({
      name: (unit as any).name,
      child_count: inSubtree.size - 1,
      member_count: memberCount ?? 0,
      perm_count: permCount ?? 0,
      has_department_code: !!((unit as any).report_column),
    });
  });

  // DELETE /api/org/units/:id — delete node and subtree bottom-up (parent_id ON DELETE RESTRICT)
  app.delete('/api/org/units/:id', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { data: unit } = await supabase.from('app_org_units').select('id, name, kind').eq('id', id).maybeSingle();
    if (!unit) { res.status(404).json({ error: 'Узел не найден' }); return; }
    if ((unit as any).kind === 'root') { res.status(400).json({ error: 'Корневой узел нельзя удалить' }); return; }
    const { data: all } = await supabase.from('app_org_units').select('id, parent_id, head_user_id');
    // Build child map, then collect subtree and affected users
    const childMap: Record<string, string[]> = {};
    for (const n of (all || []) as any[]) {
      if (!childMap[n.id]) childMap[n.id] = [];
      if (n.parent_id) { if (!childMap[n.parent_id]) childMap[n.parent_id] = []; childMap[n.parent_id].push(n.id); }
    }
    const inSubtree = new Set<string>();
    const bfsQ = [id];
    while (bfsQ.length > 0) { const cur = bfsQ.shift()!; inSubtree.add(cur); for (const c of childMap[cur] || []) bfsQ.push(c); }
    const subtreeArr = [...inSubtree];
    const { data: members } = await supabase.from('app_org_unit_members').select('user_id').in('unit_id', subtreeArr);
    const affectedUsers = new Set<string>();
    for (const m of members || []) affectedUsers.add((m as any).user_id);
    for (const n of (all || []) as any[]) { if (inSubtree.has(n.id) && n.head_user_id) affectedUsers.add(n.head_user_id); }
    // Post-order DFS: children before parent
    const postOrder: string[] = [];
    function dfs(nid: string) {
      for (const c of (childMap[nid] || []).filter(c => inSubtree.has(c))) dfs(c);
      postOrder.push(nid);
    }
    dfs(id);
    for (const nid of postOrder) {
      const { error } = await supabase.from('app_org_units').delete().eq('id', nid);
      if (error) { res.status(500).json({ error: `Не удалось удалить узел: ${error.message}` }); return; }
    }
    for (const uid of affectedUsers) invalidateUserCache(uid);
    invalidateOrgCache();
    await auditLog(r.session.display_name, 'delete_org_unit', id, { name: (unit as any).name, subtree_count: postOrder.length });
    res.json({ ok: true });
  });

  // POST /api/org/units/:id/restore — restore archived node (parent must not be archived)
  app.post('/api/org/units/:id/restore', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { data: unit } = await supabase.from('app_org_units').select('id, name, parent_id, is_archived').eq('id', id).maybeSingle();
    if (!unit) { res.status(404).json({ error: 'Узел не найден' }); return; }
    if (!(unit as any).is_archived) { res.status(400).json({ error: 'Узел не в архиве' }); return; }
    if ((unit as any).parent_id) {
      const { data: parent } = await supabase.from('app_org_units').select('is_archived').eq('id', (unit as any).parent_id).maybeSingle();
      if ((parent as any)?.is_archived) { res.status(409).json({ error: 'Сначала верните родительский узел' }); return; }
    }
    const { error } = await supabase.from('app_org_units').update({ is_archived: false }).eq('id', id);
    if (error) { res.status(500).json({ error: 'Не удалось восстановить узел' }); return; }
    await invalidateUnitCache(id);
    await auditLog(r.session.display_name, 'restore_org_unit', id, {});
    res.json({ ok: true });
  });
}
