import crypto from 'crypto';
import express, { Application } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, requireAdmin, invalidateUserCache, invalidatePositionCache, invalidateOrgCache, invalidateUnitCache, can, loadOrgTree, buildUnitPath, PermEntry, scopeRank } from './auth';
import { PERM_CATALOG, POSITION_PRESETS, ACCESS_CATALOG, ACCESS_BLOCKS, AccessScope, AccessAction } from '../core/permissions';
import { env } from '../config';
import type { ExtendedSession, OrgNode } from './auth';
import { getPhotoUrl } from './profile';
import { checkSql224A, createResetToken, markCodeSent, maskEmail } from '../core/authCodes';
import { sendAuthMail } from '../core/mail';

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
    res.json(PERM_CATALOG.filter(b => !b.hidden));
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
    const sql154 = r.session.can_change_passwords !== undefined;
    let q = (supabase.from('app_users') as any)
      .select(`id, login, display_name, full_name, role, phone, iin, is_active, fired_at, last_login_at, created_at, position_id, custom_permissions, branch_id, all_branches, is_dietitian, photo_path, email, email_verified_at${r.isAdmin && sql154 ? ', can_change_passwords' : ''}`)
      .order('display_name', { ascending: true });
    // Non-admin: only own branch, no admins
    if (!r.isAdmin) {
      if (!r.session.all_branches && r.session.branch_id) q = q.eq('branch_id', r.session.branch_id);
      q = q.eq('role', 'manager');
    }
    const { data: rawData, error } = await q;
    if (error) { res.status(500).json({ error: (error as any).message }); return; }
    const data = (rawData || []) as any[];
    // Enrich with position names, departments
    const posIds = [...new Set(data.map((u: any) => u.position_id).filter(Boolean))] as string[];
    let posMap: Record<string, string> = {};
    if (posIds.length > 0) {
      const { data: positions } = await supabase.from('app_positions').select('id, name').in('id', posIds);
      for (const p of positions || []) posMap[p.id as string] = p.name as string;
    }
    const userIds = data.map((u: any) => u.id as string);
    // Load org units and branch access for all users
    let unitsByUser: Record<string, Array<{ id: string; path: string }>> = {};
    let branchIdsByUser: Record<string, string[]> = {};
    if (userIds.length > 0) {
      const [{ data: memberRows }, orgNodes, { data: userBranchRows }] = await Promise.all([
        supabase.from('app_org_unit_members').select('user_id, unit_id').in('user_id', userIds),
        loadOrgTree(),
        (supabase.from('app_user_branches') as any).select('user_id, branch_id').in('user_id', userIds),
      ]);
      for (const row of (memberRows || []) as Array<{ user_id: string; unit_id: string }>) {
        if (!unitsByUser[row.user_id]) unitsByUser[row.user_id] = [];
        unitsByUser[row.user_id].push({ id: row.unit_id, path: buildUnitPath(row.unit_id, orgNodes) });
      }
      for (const row of (userBranchRows || []) as Array<{ user_id: string; branch_id: string }>) {
        if (!branchIdsByUser[row.user_id]) branchIdsByUser[row.user_id] = [];
        branchIdsByUser[row.user_id].push(row.branch_id);
      }
    }
    // Mask IIN: show only first 4 and last 2 digits
    function maskIin(iin: string | null): string | null {
      if (!iin || iin.length < 6) return iin;
      return iin.slice(0, 4) + '••••••' + iin.slice(-2);
    }
    // Generate signed photo URLs for all users who have one
    const photoPaths = data.map((u: any) => u.photo_path as string | null);
    const photoUrls = await Promise.all(photoPaths.map(p => p ? getPhotoUrl(p) : Promise.resolve(null)));
    res.json(data.map((u: any, i: number) => ({
      ...u,
      iin: maskIin(u.iin as string | null),
      position_name: u.position_id ? (posMap[u.position_id as string] || null) : null,
      departments: [],  // legacy field kept for compat
      units: unitsByUser[u.id as string] || [],
      branch_ids: branchIdsByUser[u.id as string] || [],
      photo_url: photoUrls[i] || null,
      can_change_passwords: r.isAdmin && sql154 ? Boolean(u.can_change_passwords) : undefined,
    })));
  });

  app.post('/api/staff', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { login, display_name, full_name, role, phone, iin, email, send_invite, position_id, branch_id, all_branches } = req.body as Record<string, unknown>;
    if (!login || !display_name) {
      res.status(400).json({ error: 'login, display_name обязательны' }); return;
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
    // Random initial password — nobody knows it; staff will login via invite link
    const initPwd = crypto.randomBytes(24).toString('base64url');
    const { data, error } = await supabase.rpc('app_create_user', {
      p_login: String(login).trim().toLowerCase(),
      p_display_name: String(display_name).trim(),
      p_role: finalRole,
      p_phone: phone ? String(phone).trim() : null,
      p_password: initPwd,
    });
    if (error) {
      const msg = error.message;
      if (msg.includes('login_taken') || msg.includes('duplicate') || msg.includes('unique')) {
        res.status(409).json({ error: 'Такой логин уже есть' }); return;
      }
      if (msg.includes('bad_login')) { res.status(400).json({ error: 'Логин: латиница, цифры, . _ -, от 3 до 32 символов' }); return; }
      res.status(500).json({ error: 'Не удалось создать сотрудника' }); return;
    }
    const newId = data as string;
    // Update additional fields
    const patch: Record<string, unknown> = {};
    if (position_id) patch.position_id = position_id;
    if (full_name) patch.full_name = String(full_name).trim() || null;
    if (iin) patch.iin = String(iin).replace(/\D/g, '');
    const emailStr = email ? String(email).trim().toLowerCase() : null;
    if (emailStr) patch.email = emailStr;
    if (r.isAdmin) {
      if (branch_id !== undefined) patch.branch_id = branch_id || null;
      if (all_branches !== undefined) patch.all_branches = Boolean(all_branches);
    } else if (r.session.branch_id) {
      patch.branch_id = r.session.branch_id;
    }
    if (Object.keys(patch).length > 0) {
      await supabase.from('app_users').update(patch).eq('id', newId);
    }
    // Branches
    if (r.isAdmin && Array.isArray(req.body.branch_ids) && (req.body.branch_ids as string[]).length > 0) {
      await supabase.from('app_user_branches').insert((req.body.branch_ids as string[]).map(bid => ({ user_id: newId, branch_id: bid })));
    }
    await auditLog(r.session.display_name, 'create', newId, { login: String(login).trim().toLowerCase() });
    res.status(201).json({ id: newId });
    // Send invite link if email given and requested
    if (emailStr && send_invite) {
      const sql224 = await checkSql224A();
      if (sql224) {
        const result = await createResetToken(newId, emailStr, 'invite', r.session.id, r.session.display_name, String(req.ip || ''));
        if (!('error' in result)) {
          const link = `${env.PUBLIC_BASE_URL}/reset#${result.token}`;
          const mailResult = await sendAuthMail(emailStr, 'Приглашение в SlimWay',
            `<p>${r.session.display_name} пригласил вас в SlimWay.</p><p><a href="${link}">Задать пароль и войти</a></p><p>Ссылка действует 72 часа.</p>`,
            `Вас пригласили в SlimWay. Перейдите по ссылке для создания пароля. Ссылка действует 72 часа.`);
          await markCodeSent(result.id, 'ok' in mailResult, 'error' in mailResult ? mailResult.error : undefined);
          await auditLog(r.session.display_name, 'invite_sent', newId, { email: maskEmail(emailStr), sent: 'ok' in mailResult });
        }
      }
    }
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
    const { display_name, full_name, phone, login, role, position_id, branch_id, all_branches, is_dietitian, iin, is_active, branch_ids, can_change_passwords } = req.body as Record<string, unknown>;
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
    if (can_change_passwords !== undefined && r.isAdmin && r.session.can_change_passwords !== undefined) {
      patch.can_change_passwords = Boolean(can_change_passwords);
      const auditAction = Boolean(can_change_passwords) ? 'grant_change_passwords' : 'revoke_change_passwords';
      await auditLog(r.session.display_name, auditAction, id, {});
    }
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

  // POST /api/staff/:id/password-reset — send password reset/invite link
  app.post('/api/staff/:id/password-reset', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    // Admin can only reset themselves or non-admin users; they cannot reset other admins
    const { data: target } = await supabase.from('app_users')
      .select('id, login, display_name, role, email, email_verified_at, is_active, fired_at')
      .eq('id', id).maybeSingle();
    if (!target) { res.status(404).json({ error: 'Сотрудник не найден' }); return; }
    if (!target.is_active || target.fired_at) { res.status(409).json({ error: 'Нельзя сбросить пароль уволенному или деактивированному' }); return; }
    if (r.isAdmin && id !== r.session.id && target.role === 'admin') {
      res.status(403).json({ error: 'Разработчик сбрасывает только свой пароль' }); return;
    }
    if (!await checkSql224A()) { res.status(503).json({ error: 'Выполните SQL-224-A' }); return; }

    const { email: bodyEmail } = req.body as Record<string, string>;
    // Determine email to send to
    let emailTo: string | null = target.email as string | null;
    let emailIsVerified = Boolean(target.email_verified_at);
    if (bodyEmail?.trim()) {
      emailTo = bodyEmail.trim().toLowerCase();
      emailIsVerified = false; // admin-provided email is unconfirmed
    }
    if (!emailTo) { res.status(400).json({ error: 'Укажите почту' }); return; }

    const result = await createResetToken(id, emailTo, 'password_reset', r.session.id, r.session.display_name, String(req.ip || ''));
    if ('error' in result) { res.status(400).json({ error: result.error }); return; }

    // Save email if admin provided a new one (unverified)
    if (bodyEmail?.trim() && emailTo !== (target.email as string)) {
      await supabase.from('app_users').update({ email: emailTo }).eq('id', id);
    }

    const link = `${env.PUBLIC_BASE_URL}/reset#${result.token}`;
    const timeStr = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const mailResult = await sendAuthMail(emailTo,
      'Сброс пароля — SlimWay',
      `<p>${r.session.display_name} запросил сброс пароля для аккаунта <b>${target.login}</b>.</p><p><a href="${link}">Задать новый пароль</a></p><p>Ссылка действует 30 минут. Если это не вы, сообщите руководителю.</p>`,
      `${r.session.display_name} запросил сброс пароля. Перейдите по ссылке для изменения пароля. Ссылка действует 30 минут.`);
    await markCodeSent(result.id, 'ok' in mailResult, 'error' in mailResult ? mailResult.error : undefined);
    await auditLog(r.session.display_name, 'password_reset_sent', id, { email: maskEmail(emailTo), time: timeStr, sent: 'ok' in mailResult });

    if (!('ok' in mailResult)) {
      res.status(500).json({ error: `Письмо не ушло: ${mailResult.error}`, sent_at: null });
    } else {
      res.json({ ok: true, email_masked: maskEmail(emailTo), sent_at: timeStr });
    }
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

  // GET /api/org/access/:userId — v3: effective access with sources for staff card + access-check UI
  app.get('/api/org/access/:userId', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { userId } = req.params;
    const { data: user } = await supabase.from('app_users')
      .select('position_id, custom_permissions, is_dietitian, branch_id, all_branches, is_active, role, display_name, full_name')
      .eq('id', userId).maybeSingle();
    if (!user || !user.is_active) { res.status(404).json({ error: 'Сотрудник не найден или неактивен' }); return; }

    // Load org membership
    const orgNodes = await loadOrgTree();
    const [memberRes2, headRes2] = await Promise.all([
      supabase.from('app_org_unit_members').select('unit_id').eq('user_id', userId),
      supabase.from('app_org_units').select('id').eq('head_user_id', userId).eq('is_archived', false),
    ]);
    const memberUnitIds2 = (memberRes2.data || []).map((m: any) => m.unit_id as string);
    const headUnitIds2   = (headRes2.data   || []).map((h: any) => h.id as string);
    const allUnitIds2 = [...new Set([...memberUnitIds2, ...headUnitIds2])];
    if (allUnitIds2.length === 0) {
      res.json({ user: { id: userId, display_name: user.full_name || (user as any).display_name, role: user.role }, in_structure: false, items: {} });
      return;
    }
    const { data: rules2, error: rulesErr2 } = await supabase
      .from('app_org_unit_access').select('unit_id, item_key, action, scope').in('unit_id', allUnitIds2);
    if (rulesErr2?.code === '42P01') {
      res.json({ user: { id: userId, display_name: user.full_name || (user as any).display_name, role: user.role }, in_structure: true, items: {} });
      return;
    }
    const { data: personal2 } = await supabase.from('app_user_access')
      .select('item_key, action, scope').eq('user_id', userId);
    // Build result: item → action → { structure: {scope, sources}, own: scope|null, effective: scope }
    const structureMap2: Record<string, Record<string, { scope: AccessScope; sources: string[] }>> = {};
    for (const rule of (rules2 || []) as any[]) {
      const src2 = buildUnitPath(rule.unit_id as string, orgNodes) + (headUnitIds2.includes(rule.unit_id as string) ? ' (руководитель)' : '');
      if (!structureMap2[rule.item_key]) structureMap2[rule.item_key] = {};
      const ex2 = structureMap2[rule.item_key][rule.action as string];
      if (!ex2) {
        structureMap2[rule.item_key][rule.action as string] = { scope: rule.scope as AccessScope, sources: [src2] };
      } else {
        const maxScope2: AccessScope = scopeRank(rule.scope as AccessScope) > scopeRank(ex2.scope) ? rule.scope as AccessScope : ex2.scope;
        structureMap2[rule.item_key][rule.action as string] = { scope: maxScope2, sources: [...ex2.sources, src2] };
      }
    }
    const personalMap2: Record<string, Record<string, AccessScope>> = {};
    for (const p of (personal2 || []) as any[]) {
      if (!personalMap2[p.item_key]) personalMap2[p.item_key] = {};
      personalMap2[p.item_key][p.action as string] = p.scope as AccessScope;
    }
    const allItemKeys = new Set([...Object.keys(structureMap2), ...Object.keys(personalMap2)]);
    const items2: Record<string, Record<string, { structure: { scope: AccessScope; sources: string[] } | null; own: AccessScope | null; effective: AccessScope }>> = {};
    for (const ik of allItemKeys) {
      items2[ik] = {};
      const allActions2 = new Set([...Object.keys(structureMap2[ik] ?? {}), ...Object.keys(personalMap2[ik] ?? {})]);
      for (const action of allActions2) {
        const structure2 = structureMap2[ik]?.[action] ?? null;
        const own2 = personalMap2[ik]?.[action] ?? null;
        const effective2: AccessScope = own2 !== null ? own2 : (structure2?.scope ?? 'none');
        items2[ik][action] = { structure: structure2, own: own2, effective: effective2 };
      }
    }
    res.json({ user: { id: userId, display_name: user.full_name || (user as any).display_name, role: user.role }, in_structure: true, items: items2 });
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

  // ── Access v3 API ──────────────────────────────────────────────────────────────

  // GET /api/access/catalog — full ACCESS_CATALOG with blocks
  app.get('/api/access/catalog', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    res.json({ blocks: ACCESS_BLOCKS, items: ACCESS_CATALOG });
  });

  // GET /api/org/units/:id/access?block=<key> — load unit's v3 rules for one block
  app.get('/api/org/units/:id/access', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { id } = req.params;
    const block = req.query.block as string | undefined;
    let query = supabase.from('app_org_unit_access').select('item_key, action, scope').eq('unit_id', id);
    if (block) {
      const itemKeys = Object.keys(ACCESS_CATALOG).filter(k => ACCESS_CATALOG[k].block === block);
      if (itemKeys.length > 0) query = query.in('item_key', itemKeys);
    }
    const { data, error } = await query;
    if (error?.code === '42P01') { res.json([]); return; } // SQL not executed yet
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // PUT /api/org/units/:id/access — replace unit's v3 rules for one block
  app.put('/api/org/units/:id/access', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { block, rules } = req.body as { block?: string; rules?: Array<{ item_key: string; action: string; scope: AccessScope }> };
    if (!block || !Array.isArray(rules)) { res.status(400).json({ error: 'block и rules обязательны' }); return; }
    const blockItems = Object.keys(ACCESS_CATALOG).filter(k => ACCESS_CATALOG[k].block === block);
    // Validate and filter to only known items/actions in this block; enforce not-wider-than-view
    const byItem: Record<string, Record<string, AccessScope>> = {};
    for (const rule of rules) {
      const item = ACCESS_CATALOG[rule.item_key];
      if (!item || item.block !== block) continue;
      if (!item.actions[rule.action as AccessAction]) continue;
      const sc = rule.scope as AccessScope;
      if (!['own', 'branch', 'city', 'network'].includes(sc)) continue;
      if (!byItem[rule.item_key]) byItem[rule.item_key] = {};
      byItem[rule.item_key][rule.action] = sc;
    }
    // Enforce not-wider-than-view per item
    for (const itemKey of Object.keys(byItem)) {
      const viewScope = byItem[itemKey]['view'];
      if (!viewScope) continue;
      for (const action of Object.keys(byItem[itemKey])) {
        if (action === 'view') continue;
        if (scopeRank(byItem[itemKey][action as AccessAction]) > scopeRank(viewScope)) {
          byItem[itemKey][action as AccessAction] = viewScope;
        }
      }
    }
    // Delete existing rules for this block's items
    const { error: delErr } = await supabase.from('app_org_unit_access')
      .delete().eq('unit_id', id).in('item_key', blockItems);
    if (delErr?.code === '42P01') { res.status(503).json({ error: 'SQL-140.3 не выполнен' }); return; }
    if (delErr) { res.status(500).json({ error: delErr.message }); return; }
    // Insert new rules (only scope != absent)
    const toInsert = [];
    for (const [ik, actions] of Object.entries(byItem)) {
      for (const [action, scope] of Object.entries(actions)) {
        toInsert.push({ unit_id: id, item_key: ik, action, scope });
      }
    }
    if (toInsert.length > 0) {
      const { error: insErr } = await supabase.from('app_org_unit_access').insert(toInsert);
      if (insErr) { res.status(500).json({ error: insErr.message }); return; }
    }
    await invalidateUnitCache(id);
    await auditLog(r.session.display_name, 'set_unit_access', id, { block, rules_count: toInsert.length });
    res.json({ ok: true });
  });

  // PUT /api/org/units/:id/permissions (write) → 410 Gone
  // Note: GET remains functional for backward compat (see existing handler above)

  // PUT /api/staff/:id/access — set personal access override
  app.put('/api/staff/:id/access', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { item_key, action, scope } = req.body as { item_key?: string; action?: string; scope?: string };
    if (!item_key || !action || !scope) { res.status(400).json({ error: 'item_key, action, scope обязательны' }); return; }
    if (!ACCESS_CATALOG[item_key]) { res.status(400).json({ error: 'Неизвестный item_key' }); return; }
    const validScopes: AccessScope[] = ['none', 'own', 'branch', 'city', 'network'];
    if (!validScopes.includes(scope as AccessScope)) { res.status(400).json({ error: 'Неверный scope' }); return; }
    const { error } = await supabase.from('app_user_access')
      .upsert({ user_id: id, item_key, action, scope }, { onConflict: 'user_id,item_key,action' });
    if (error?.code === '42P01') { res.status(503).json({ error: 'SQL-140.3 не выполнен' }); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    invalidateUserCache(id);
    await auditLog(r.session.display_name, 'set_user_access', id, { item_key, action, scope });
    res.json({ ok: true });
  });

  // DELETE /api/staff/:id/access — rollback personal overrides (item+action, item, or all)
  app.delete('/api/staff/:id/access', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { item_key, action } = req.body ?? {} as { item_key?: string; action?: string };
    let query = supabase.from('app_user_access').delete().eq('user_id', id);
    if (item_key && action) query = query.eq('item_key', item_key).eq('action', action);
    else if (item_key) query = query.eq('item_key', item_key);
    const { error } = await query;
    if (error?.code === '42P01') { res.status(503).json({ error: 'SQL-140.3 не выполнен' }); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    invalidateUserCache(id);
    await auditLog(r.session.display_name, 'rollback_user_access', id, { item_key, action });
    res.json({ ok: true });
  });

  // ── Access templates ───────────────────────────────────────────────────────────

  // GET /api/access/templates
  app.get('/api/access/templates', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase.from('app_access_templates').select('id, name, description').order('name');
    if (error?.code === '42P01') { res.json([]); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // POST /api/access/templates
  app.post('/api/access/templates', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { name, description } = req.body as { name?: string; description?: string };
    if (!name?.trim()) { res.status(400).json({ error: 'name обязателен' }); return; }
    const { data, error } = await supabase.from('app_access_templates').insert({ name: name.trim(), description: description ?? null }).select('id').single();
    if (error?.code === '42P01') { res.status(503).json({ error: 'SQL-140.3 не выполнен' }); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ id: (data as any).id });
  });

  // GET /api/access/templates/:id — with rules
  app.get('/api/access/templates/:id', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { id } = req.params;
    const [tplRes, rulesRes] = await Promise.all([
      supabase.from('app_access_templates').select('id, name, description').eq('id', id).single(),
      supabase.from('app_access_template_rules').select('item_key, action, scope').eq('template_id', id),
    ]);
    if (tplRes.error) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    res.json({ ...tplRes.data, rules: rulesRes.data || [] });
  });

  // PUT /api/access/templates/:id — replace rules
  app.put('/api/access/templates/:id', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { name, description, rules } = req.body as { name?: string; description?: string; rules?: Array<{ item_key: string; action: string; scope: AccessScope }> };
    if (name !== undefined) {
      await supabase.from('app_access_templates').update({ name: name.trim(), description: description ?? null }).eq('id', id);
    }
    if (Array.isArray(rules)) {
      await supabase.from('app_access_template_rules').delete().eq('template_id', id);
      const toInsert = rules
        .filter(r => ACCESS_CATALOG[r.item_key] && ['own','branch','city','network'].includes(r.scope))
        .map(r => ({ template_id: id, item_key: r.item_key, action: r.action, scope: r.scope }));
      if (toInsert.length > 0) await supabase.from('app_access_template_rules').insert(toInsert);
    }
    res.json({ ok: true });
  });

  // DELETE /api/access/templates/:id
  app.delete('/api/access/templates/:id', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { error } = await supabase.from('app_access_templates').delete().eq('id', id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  });

  // POST /api/access/templates/:id/apply — apply template rules to unit or user (one-time copy)
  app.post('/api/access/templates/:id/apply', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'edit');
    if (!r) return;
    const { id } = req.params;
    const { unit_id, user_id } = req.body as { unit_id?: string; user_id?: string };
    if (!unit_id && !user_id) { res.status(400).json({ error: 'unit_id или user_id обязателен' }); return; }
    const { data: rules } = await supabase.from('app_access_template_rules')
      .select('item_key, action, scope').eq('template_id', id);
    if (!rules || rules.length === 0) { res.json({ ok: true, applied: 0 }); return; }
    if (unit_id) {
      // Group by block and replace each block's rules
      const byBlock = new Map<string, typeof rules>();
      for (const rule of rules as any[]) {
        const block = ACCESS_CATALOG[rule.item_key as string]?.block;
        if (!block) continue;
        if (!byBlock.has(block)) byBlock.set(block, []);
        byBlock.get(block)!.push(rule);
      }
      for (const [block, blockRules] of byBlock) {
        const blockItems = Object.keys(ACCESS_CATALOG).filter(k => ACCESS_CATALOG[k].block === block);
        await supabase.from('app_org_unit_access').delete().eq('unit_id', unit_id).in('item_key', blockItems);
        await supabase.from('app_org_unit_access').insert(blockRules.map((r: any) => ({ unit_id, item_key: r.item_key, action: r.action, scope: r.scope })));
      }
      await invalidateUnitCache(unit_id);
    } else if (user_id) {
      await supabase.from('app_user_access').delete().eq('user_id', user_id);
      await supabase.from('app_user_access').insert((rules as any[]).map(r => ({ user_id, item_key: r.item_key, action: r.action, scope: r.scope })));
      invalidateUserCache(user_id);
    }
    res.json({ ok: true, applied: rules.length });
  });

  // GET /api/access/granted-items — item keys that have at least one rule in any unit
  app.get('/api/access/granted-items', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { data, error } = await supabase.from('app_org_unit_access').select('item_key');
    if (error?.code === '42P01') { res.json([]); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    const keys = [...new Set((data || []).map((row: any) => row.item_key as string))];
    res.json(keys);
  });

  // GET /api/access/preview/:userId — user's effective access for preview
  app.get('/api/access/preview/:userId', async (req, res) => {
    const r = await requireOrgAccess(req, res, 'view');
    if (!r) return;
    const { userId } = req.params;
    const [memberRes, headRes] = await Promise.all([
      supabase.from('app_org_unit_members').select('unit_id').eq('user_id', userId),
      supabase.from('app_org_units').select('id, name').eq('head_user_id', userId).eq('is_archived', false),
    ]);
    const memberUnitIds = (memberRes.data || []).map((row: any) => row.unit_id as string);
    const headUnits = (headRes.data || []) as any[];
    const headUnitIds = headUnits.map((u: any) => u.id as string);
    const allUnitIds = [...new Set([...memberUnitIds, ...headUnitIds])];
    const unitNames: Record<string, string> = {};
    if (allUnitIds.length > 0) {
      const { data: unitRows } = await supabase.from('app_org_units').select('id, name').in('id', allUnitIds);
      for (const u of (unitRows || []) as any[]) unitNames[u.id] = u.name;
    }
    const unitRuleRows = allUnitIds.length > 0
      ? ((await supabase.from('app_org_unit_access').select('item_key, action, scope, unit_id').in('unit_id', allUnitIds)).data || []) as any[]
      : [];
    const { data: personalData } = await supabase.from('app_user_access').select('item_key, action, scope').eq('user_id', userId);
    const personalRules = (personalData || []) as any[];
    // Merge unit rules (max scope wins per item+action)
    const unitMerged: Record<string, { scope: AccessScope; unit_name: string }> = {};
    for (const rule of unitRuleRows) {
      const key = `${rule.item_key}:${rule.action}`;
      const ex = unitMerged[key];
      if (!ex || scopeRank(rule.scope as AccessScope) > scopeRank(ex.scope)) {
        unitMerged[key] = { scope: rule.scope as AccessScope, unit_name: unitNames[rule.unit_id] || rule.unit_id };
      }
    }
    const personalKeys = new Set(personalRules.map((row: any) => `${row.item_key}:${row.action}`));
    const result: Array<{ item_key: string; action: string; scope: AccessScope; source: string; unit_name?: string }> = [];
    for (const [key, v] of Object.entries(unitMerged)) {
      if (!personalKeys.has(key) && v.scope !== 'none') {
        const [item_key, action] = key.split(':');
        result.push({ item_key, action, scope: v.scope, source: 'unit', unit_name: v.unit_name });
      }
    }
    for (const rule of personalRules) {
      if (rule.scope !== 'none') result.push({ item_key: rule.item_key, action: rule.action, scope: rule.scope as AccessScope, source: 'personal' });
    }
    res.json(result);
  });

  // ── Cities ─────────────────────────────────────────────────────────────────────

  // GET /api/settings/cities
  app.get('/api/settings/cities', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data, error } = await supabase.from('crm_cities').select('id, name, is_archived').order('name');
    if (error?.code === '42P01') { res.json([]); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  // POST /api/settings/cities
  app.post('/api/settings/cities', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    if (!can(r.session, 'settings.cities', 'edit')) { res.status(403).json({ error: 'Нет доступа' }); return; }
    const { name } = req.body as { name?: string };
    if (!name?.trim()) { res.status(400).json({ error: 'name обязателен' }); return; }
    const { data, error } = await supabase.from('crm_cities').insert({ name: name.trim() }).select('id').single();
    if (error?.code === '42P01') { res.status(503).json({ error: 'SQL-140.3 не выполнен' }); return; }
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ id: (data as any).id });
  });

  // PUT /api/settings/cities/:id
  app.put('/api/settings/cities/:id', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    if (!can(r.session, 'settings.cities', 'edit')) { res.status(403).json({ error: 'Нет доступа' }); return; }
    const { id } = req.params;
    const { name, is_archived } = req.body as { name?: string; is_archived?: boolean };
    const upd: Record<string, unknown> = {};
    if (name !== undefined) upd.name = name.trim();
    if (is_archived !== undefined) upd.is_archived = is_archived;
    if (Object.keys(upd).length === 0) { res.status(400).json({ error: 'Нечего обновлять' }); return; }
    const { error } = await supabase.from('crm_cities').update(upd).eq('id', id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  });

  // DELETE /api/settings/cities/:id — only if no branch references it
  app.delete('/api/settings/cities/:id', async (req, res) => {
    const r = await requireStaffAccess(req, res, 'edit');
    if (!r) return;
    if (!can(r.session, 'settings.cities', 'edit')) { res.status(403).json({ error: 'Нет доступа' }); return; }
    const { id } = req.params;
    const { count } = await supabase.from('crm_branches').select('*', { count: 'exact', head: true }).eq('city_id', id);
    if ((count ?? 0) > 0) { res.status(409).json({ error: 'На этот город ссылаются филиалы — сначала смените город в каждом' }); return; }
    const { error } = await supabase.from('crm_cities').delete().eq('id', id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  });

  // GET /api/access/migration-report — 140.4 before/after diff (admin only)
  app.get('/api/access/migration-report', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }
    try {
      // Check if backup table exists
      const { error: tableCheck } = await supabase.from('bak140_4_app_user_permissions').select('user_id').limit(1);
      if (tableCheck?.code === '42P01') {
        return res.json({ status: 'not_run', message: 'SQL-140.4 ещё не выполнен — таблица bak140_4_app_user_permissions не найдена' });
      }
      // Load backup (old perms per user)
      const { data: bakRows } = await supabase.from('bak140_4_app_user_permissions')
        .select('user_id,perm_key,level,see_all').order('user_id').order('perm_key');
      // Load current v3 access
      const { data: newRows } = await supabase.from('app_org_access')
        .select('unit_id,item_key,action,scope').order('unit_id').order('item_key');
      // Load users for name lookup
      const { data: users } = await supabase.from('app_users').select('id,display_name').eq('is_active', true);
      const userMap: Record<string, string> = {};
      for (const u of (users ?? []) as Array<{ id: string; display_name: string }>) userMap[u.id] = u.display_name;
      // Group backup by user
      const bakByUser: Record<string, Array<{ perm_key: string; level: string; see_all: boolean }>> = {};
      for (const row of (bakRows ?? []) as Array<{ user_id: string; perm_key: string; level: string; see_all: boolean }>) {
        (bakByUser[row.user_id] ??= []).push({ perm_key: row.perm_key, level: row.level, see_all: row.see_all });
      }
      // Group new by unit (org node)
      const newByUnit: Record<string, Array<{ item_key: string; action: string; scope: string }>> = {};
      for (const row of (newRows ?? []) as Array<{ unit_id: string; item_key: string; action: string; scope: string }>) {
        (newByUnit[row.unit_id] ??= []).push({ item_key: row.item_key, action: row.action, scope: row.scope });
      }
      res.json({
        status: 'ok',
        old_perms: Object.entries(bakByUser).map(([userId, perms]) => ({
          user_id: userId, name: userMap[userId] ?? userId, perms,
        })),
        new_access_by_unit: Object.entries(newByUnit).map(([unitId, access]) => ({
          unit_id: unitId, access,
        })),
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });
}
