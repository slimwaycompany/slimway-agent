import { Application, Request, Response } from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, allow } from './auth';
import { emitLive } from '../core/liveBus';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// Lazy check: team_chats table exists (SQL-199 executed) — only caches success
let _sql199: boolean | null = null;
async function checkSql199(): Promise<boolean> {
  if (_sql199 === true) return true;
  const { error } = await supabase.from('team_chats').select('id').limit(1);
  if (!error) _sql199 = true;
  return !error;
}

// Lazy check: SQL-206 audience columns exist
let _sql206: boolean | null = null;
async function checkSql206(): Promise<boolean> {
  if (_sql206 === true) return true;
  const { error } = await supabase.from('team_chats').select('audience').limit(1);
  if (!error) _sql206 = true;
  return !error;
}

// Lazy check: SQL-222 (client_key on team_messages, last_read_id on members)
let _sql222: boolean | null = null;
async function checkSql222(): Promise<boolean> {
  if (_sql222 === true) return true;
  const { error } = await supabase.from('team_messages').select('client_key').limit(1);
  if (!error) _sql222 = true;
  return !error;
}

type SessionT = NonNullable<Awaited<ReturnType<typeof getSessionWithPerms>>>;

// Returns true if session user is a member of chatId
async function isMember(chatId: string, userId: string): Promise<boolean> {
  const { data } = await supabase.from('team_chat_members')
    .select('user_id').eq('chat_id', chatId).eq('user_id', userId).maybeSingle();
  return !!data;
}

// Returns member row (role) or null
async function getMemberRole(chatId: string, userId: string): Promise<string | null> {
  const { data } = await supabase.from('team_chat_members')
    .select('role').eq('chat_id', chatId).eq('user_id', userId).maybeSingle();
  return (data as { role: string } | null)?.role ?? null;
}

// Get chat participants user IDs (for SSE filtering)
async function getChatUserIds(chatId: string): Promise<string[]> {
  const { data } = await supabase.from('team_chat_members').select('user_id').eq('chat_id', chatId);
  return (data ?? []).map((r: { user_id: string }) => r.user_id);
}

// Get all descendant unit IDs (recursive) including the roots
async function getDescendantUnitIds(rootIds: string[]): Promise<string[]> {
  const { data: allUnits } = await supabase.from('app_org_units').select('id, parent_id');
  const result = new Set(rootIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const u of (allUnits ?? []) as { id: string; parent_id: string | null }[]) {
      if (!result.has(u.id) && u.parent_id && result.has(u.parent_id)) {
        result.add(u.id);
        changed = true;
      }
    }
  }
  return [...result];
}

export async function getTeamChatInfo(userId: string): Promise<{ unread: number; available: boolean }> {
  const available = await checkSql199();
  if (!available) return { unread: 0, available: false };

  if (await checkSql222()) {
    const { data, error } = await (supabase as any).rpc('team_chat_unread', { p_user: userId });
    if (!error && data !== null) return { unread: (data as number) ?? 0, available: true };
  }

  // Fallback: count per membership
  const { data: memberships } = await supabase.from('team_chat_members')
    .select('chat_id, last_read_at').eq('user_id', userId);
  if (!memberships?.length) return { unread: 0, available: true };
  let total = 0;
  for (const mb of memberships as { chat_id: string; last_read_at: string | null }[]) {
    let q = supabase.from('team_messages')
      .select('id', { count: 'exact', head: true })
      .eq('chat_id', mb.chat_id)
      .eq('is_deleted', false)
      .neq('sender_id', userId);
    if (mb.last_read_at) q = q.gt('created_at', mb.last_read_at);
    const { count } = await q;
    total += count ?? 0;
  }
  return { unread: total, available: true };
}

type Row = Record<string, unknown>;

// Sync audience-based members: add/remove users based on audience setting.
// On any DB error, returns without removing anyone.
async function syncAudienceMembers(chatId: string, audience: string, unitIds: string[]): Promise<void> {
  let targetUserIds: string[] = [];

  if (audience === 'all') {
    const { data, error } = await supabase.from('app_users').select('id').eq('is_active', true);
    if (error) return;
    targetUserIds = (data ?? []).map((u: Row) => u.id as string);
  } else if (audience === 'units' && unitIds.length) {
    const allUnitIds = await getDescendantUnitIds(unitIds);
    const { data, error } = await supabase.from('app_org_unit_members').select('user_id').in('unit_id', allUnitIds);
    if (error) return;
    const memberUserIds = [...new Set((data ?? []).map((m: Row) => m.user_id as string))];
    if (!memberUserIds.length) return;
    const { data: activeUsers, error: err2 } = await supabase.from('app_users')
      .select('id').eq('is_active', true).in('id', memberUserIds);
    if (err2) return;
    targetUserIds = (activeUsers ?? []).map((u: Row) => u.id as string);
  }

  const { data: currentMembers, error: curErr } = await supabase.from('team_chat_members')
    .select('user_id, role, via').eq('chat_id', chatId);
  if (curErr) return;
  const current = (currentMembers ?? []) as { user_id: string; role: string; via?: string }[];

  const currentIds = new Set(current.map(m => m.user_id));
  const toAdd = targetUserIds.filter(id => !currentIds.has(id));
  if (toAdd.length) {
    const rows = toAdd.map(uid => ({ chat_id: chatId, user_id: uid, role: 'member', via: 'audience' }));
    await supabase.from('team_chat_members').upsert(rows, { onConflict: 'chat_id,user_id', ignoreDuplicates: true });
  }

  const targetSet = new Set(targetUserIds);
  const toRemove = current.filter(m => m.via === 'audience' && m.role === 'member' && !targetSet.has(m.user_id));
  for (const m of toRemove) {
    await supabase.from('team_chat_members').delete().eq('chat_id', chatId).eq('user_id', m.user_id);
  }
}

// In-memory rate limit: 20 messages per 10s per user
const msgRateMap = new Map<string, number[]>();
function checkMsgRate(userId: string): boolean {
  const now = Date.now();
  const times = (msgRateMap.get(userId) ?? []).filter(t => now - t < 10_000);
  if (times.length >= 20) return false;
  msgRateMap.set(userId, [...times, now]);
  if (msgRateMap.size > 500) {
    for (const [k, v] of msgRateMap) { if (v.every(t => now - t >= 10_000)) msgRateMap.delete(k); }
  }
  return true;
}

export function mountTeamChatRoutes(app: Application): void {

  // ── Active staff list (for member picker) ────────────────────────────────────
  app.get('/kviz/api/team-chat/users', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.json({ users: [] });
    const { data, error: usersErr } = await supabase.from('app_users')
      .select('id, display_name').eq('is_active', true).order('display_name');
    if (usersErr) return res.status(500).json({ error: 'Ошибка загрузки сотрудников' });
    res.json({ users: data ?? [] });
  });

  // ── Org units for audience picker ────────────────────────────────────────────
  app.get('/kviz/api/team-chat/org-units', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.json({ units: [] });
    const { data } = await supabase.from('app_org_units').select('id, name, parent_id').order('name');
    res.json({ units: data ?? [] });
  });

  // ── Chat list ────────────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.json({ chats: [], sql: false });

    if (await checkSql222()) {
      const { data, error } = await (supabase as any).rpc('team_chat_list', { p_user: session.id });
      if (!error) return res.json({ chats: data ?? [] });
      // fall through to old method on RPC error
    }

    // Old method (pre-SQL-222 fallback)
    const { data: memberships } = await supabase.from('team_chat_members')
      .select('chat_id, role, is_pinned, last_read_at')
      .eq('user_id', session.id);
    if (!memberships?.length) return res.json({ chats: [] });

    const chatIds = (memberships as Row[]).map(m => m.chat_id as string);
    const { data: chats } = await supabase.from('team_chats')
      .select('id, kind, name, created_by, updated_at, is_archived')
      .in('id', chatIds)
      .eq('is_archived', false)
      .order('updated_at', { ascending: false });

    const { data: allMembers } = await supabase.from('team_chat_members')
      .select('chat_id, user_id').in('chat_id', chatIds);
    const { data: users, error: usersErr } = await supabase.from('app_users')
      .select('id, display_name');
    if (usersErr) return res.status(500).json({ error: 'Ошибка загрузки пользователей' });

    const userMap = new Map<string, string>();
    for (const u of (users ?? []) as { id: string; display_name: string }[]) {
      userMap.set(u.id, u.display_name);
    }

    const { data: lastMsgs } = await supabase.from('team_messages')
      .select('id, chat_id, body, kind, sender_id, created_at, is_deleted')
      .in('chat_id', chatIds)
      .eq('is_deleted', false)
      .order('created_at', { ascending: false })
      .limit(1000);

    const lastMsgMap = new Map<string, Row>();
    for (const m of (lastMsgs ?? []) as Row[]) {
      if (!lastMsgMap.has(m.chat_id as string)) lastMsgMap.set(m.chat_id as string, m);
    }

    const membershipMap = new Map<string, Row>();
    for (const m of (memberships as Row[])) membershipMap.set(m.chat_id as string, m);

    const result = [];
    for (const chat of (chats ?? []) as Row[]) {
      const chatId = chat.id as string;
      const mb = membershipMap.get(chatId);
      const chatMembers = (allMembers ?? []).filter((m: Row) => m.chat_id === chatId);

      let displayName = chat.name as string | null;
      if (chat.kind === 'dm') {
        const partner = chatMembers.find((m: Row) => m.user_id !== session.id);
        if (partner) displayName = userMap.get(partner.user_id as string) ?? displayName;
      }
      if (chat.kind === 'notes') displayName = 'Заметки';

      const lastMsg = lastMsgMap.get(chatId);
      // Simple unread count using last_read_at
      let unread = 0;
      if (mb) {
        const lastRead = (mb as { last_read_at: string | null }).last_read_at;
        let q = supabase.from('team_messages')
          .select('id', { count: 'exact', head: true })
          .eq('chat_id', chatId).eq('is_deleted', false).neq('sender_id', session.id);
        if (lastRead) q = q.gt('created_at', lastRead);
        const { count } = await q;
        unread = count ?? 0;
      }

      result.push({
        ...chat,
        display_name: displayName,
        role: mb?.role,
        is_pinned: mb?.is_pinned ?? false,
        last_read_at: mb?.last_read_at,
        unread,
        last_message: lastMsg ? {
          id: lastMsg.id,
          body: lastMsg.body,
          kind: lastMsg.kind,
          sender_name: userMap.get(lastMsg.sender_id as string) ?? 'Неизвестно',
          created_at: lastMsg.created_at,
        } : null,
        member_count: chatMembers.length,
      });
    }

    result.sort((a, b) => {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
      const ar = a as unknown as Row; const br = b as unknown as Row;
      const ta = ((ar.last_message as Row | null)?.created_at ?? ar.updated_at) as string;
      const tb = ((br.last_message as Row | null)?.created_at ?? br.updated_at) as string;
      return ta > tb ? -1 : 1;
    });

    res.json({ chats: result });
  });

  // ── Create chat ──────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const { kind, name, member_ids = [] } = req.body as {
      kind: string; name?: string; member_ids?: string[];
    };

    if (!['dm', 'group', 'channel', 'notes'].includes(kind)) {
      return res.status(400).json({ error: 'Неверный тип чата' });
    }

    if (kind === 'dm') {
      const partnerId = (member_ids as string[])[0];
      if (!partnerId || partnerId === session.id) {
        return res.status(400).json({ error: 'Укажите получателя' });
      }
      const { data: existing } = await supabase.from('team_chat_members').select('chat_id').eq('user_id', session.id);
      const myChats = (existing ?? []).map((r: Row) => r.chat_id as string);
      if (myChats.length) {
        const { data: partnerChats } = await supabase.from('team_chat_members')
          .select('chat_id').eq('user_id', partnerId).in('chat_id', myChats);
        for (const pc of (partnerChats ?? []) as Row[]) {
          const { data: c } = await supabase.from('team_chats')
            .select('id,kind').eq('id', pc.chat_id as string).eq('kind', 'dm').maybeSingle();
          if (c) return res.json({ chat: c, existing: true });
        }
      }
    }

    if (kind === 'notes') {
      const { data: existing } = await supabase.from('team_chat_members').select('chat_id').eq('user_id', session.id);
      const myChats = (existing ?? []).map((r: Row) => r.chat_id as string);
      if (myChats.length) {
        const { data: nc } = await supabase.from('team_chats')
          .select('id,kind').eq('kind', 'notes').in('id', myChats).maybeSingle();
        if (nc) return res.json({ chat: nc, existing: true });
      }
    }

    if (kind === 'group' && !allow(session, 'team_chat.create', 'create', 'team_chat.create')) {
      return res.status(403).json({ error: 'Нет права создавать группы' });
    }
    if (kind === 'channel' && !allow(session, 'team_chat.channel', 'create', 'team_chat.edit')) {
      return res.status(403).json({ error: 'Нет права создавать каналы' });
    }

    const { data: chat, error } = await supabase.from('team_chats')
      .insert({ kind, name: name || null, created_by: session.id })
      .select().single();
    if (error || !chat) return res.status(500).json({ error: 'Не удалось создать чат' });

    const chatId = (chat as Row).id as string;
    const memberRows = [{ chat_id: chatId, user_id: session.id, role: 'owner' }];
    const otherIds = kind === 'dm' ? [(member_ids as string[])[0]] :
                     kind === 'notes' ? [] :
                     (member_ids as string[]).filter(id => id !== session.id);
    for (const uid of otherIds) {
      memberRows.push({ chat_id: chatId, user_id: uid, role: 'member' });
    }
    const { error: membErr } = await supabase.from('team_chat_members').insert(memberRows);
    if (membErr) {
      await supabase.from('team_chats').delete().eq('id', chatId);
      return res.status(500).json({ error: 'Не удалось добавить участников, чат не создан' });
    }
    emitLive({ topic: 'team-chat', action: 'chat.new', users: memberRows.map(m => m.user_id) });
    res.json({ chat });
  });

  // ── Get chat info + members ──────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    if (!(await isMember(req.params.id, session.id))) {
      return res.status(403).json({ error: 'Нет доступа' });
    }
    const { data: chat, error: chatErr } = await supabase.from('team_chats')
      .select('*').eq('id', req.params.id).single();
    if (chatErr || !chat) return res.status(404).json({ error: 'Чат не найден' });
    const { data: members, error: membersErr } = await supabase.from('team_chat_members')
      .select('user_id, role, joined_at, is_pinned, last_read_id, last_read_at')
      .eq('chat_id', req.params.id);
    if (membersErr) return res.status(500).json({ error: 'Ошибка загрузки участников' });
    const memberIds = (members ?? []).map((m: Row) => m.user_id as string);
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name').in('id', memberIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    const membersWithName = (members ?? []).map((m: Row) => ({
      ...m, display_name: userMap.get(m.user_id as string) ?? 'Неизвестно',
    }));
    const { data: statuses } = await supabase.from('team_user_status')
      .select('user_id, status_text').in('user_id', memberIds);
    const statusMap = new Map((statuses ?? []).map((s: Row) => [s.user_id as string, s.status_text as string | null]));
    const membersOut = membersWithName.map((m: Row) => ({ ...m, status_text: statusMap.get(m.user_id as string) ?? null }));
    res.json({ chat, members: membersOut });
  });

  // ── Update chat (name, pin) ──────────────────────────────────────────────────
  app.patch('/kviz/api/team-chat/chats/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const memberRole = await getMemberRole(chatId, session.id);
    if (!memberRole) return res.status(403).json({ error: 'Нет доступа' });

    const { name, is_pinned, is_archived, is_muted, marked_unread, muted_until, is_hidden, clear_history } = req.body as {
      name?: string; is_pinned?: boolean; is_archived?: boolean; is_muted?: boolean; marked_unread?: boolean;
      muted_until?: string | null; is_hidden?: boolean; clear_history?: boolean;
    };
    // Personal settings for this user
    const memberUpd: Record<string, unknown> = {};
    if (typeof is_pinned === 'boolean') memberUpd.is_pinned = is_pinned;
    if (typeof is_archived === 'boolean') memberUpd.is_archived = is_archived;
    if (typeof is_muted === 'boolean') { memberUpd.is_muted = is_muted; if (!is_muted) memberUpd.muted_until = null; }
    if (typeof marked_unread === 'boolean') memberUpd.marked_unread = marked_unread;
    if (typeof is_hidden === 'boolean') memberUpd.is_hidden = is_hidden;
    if ('muted_until' in req.body) { memberUpd.muted_until = muted_until ?? null; memberUpd.is_muted = !!muted_until; }
    if (clear_history) {
      const { data: maxMsg } = await supabase.from('team_messages')
        .select('id').eq('chat_id', chatId).order('id', { ascending: false }).limit(1).maybeSingle();
      if (maxMsg) memberUpd.cleared_id = (maxMsg as Row).id;
      if (is_hidden) memberUpd.is_hidden = true;
    }
    if (Object.keys(memberUpd).length) {
      await supabase.from('team_chat_members')
        .update(memberUpd).eq('chat_id', chatId).eq('user_id', session.id);
    }
    if (name !== undefined && ['owner', 'admin'].includes(memberRole)) {
      await supabase.from('team_chats').update({ name }).eq('id', chatId);
    }
    res.json({ ok: true });
  });

  // ── Members ──────────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/members', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const memberRole = await getMemberRole(chatId, session.id);
    if (!memberRole) return res.status(403).json({ error: 'Нет доступа' });
    if (!['owner', 'admin'].includes(memberRole)) {
      return res.status(403).json({ error: 'Только владелец или администратор может добавлять участников' });
    }

    const { user_ids } = req.body as { user_ids: string[] };
    if (!user_ids?.length) return res.status(400).json({ error: 'Укажите пользователей' });

    const rows = user_ids.map(uid => ({ chat_id: chatId, user_id: uid, role: 'member', via: 'manual' }));
    const { error } = await supabase.from('team_chat_members').upsert(rows, { onConflict: 'chat_id,user_id', ignoreDuplicates: true });
    if (error) return res.status(500).json({ error: 'Не удалось добавить участников' });

    const { data: addedUsers } = await supabase.from('app_users')
      .select('display_name').in('id', user_ids);
    const names = (addedUsers ?? []).map((u: Row) => u.display_name as string).join(', ');
    await supabase.from('team_messages').insert({
      chat_id: chatId, sender_id: session.id, kind: 'system',
      body: `${session.display_name} добавил(а): ${names}`,
    });
    await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);

    const participants = await getChatUserIds(chatId);
    emitLive({ topic: 'team-chat', action: 'members.changed', users: [...new Set([...participants, ...user_ids])] });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/team-chat/chats/:id/members/:userId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const targetId = req.params.userId;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole) return res.status(403).json({ error: 'Нет доступа' });

    const isSelf = targetId === session.id;
    if (!isSelf && !['owner', 'admin'].includes(myRole)) {
      return res.status(403).json({ error: 'Только владелец или администратор' });
    }

    const participants = await getChatUserIds(chatId);
    await supabase.from('team_chat_members').delete().eq('chat_id', chatId).eq('user_id', targetId);

    const { data: targetUser } = await supabase.from('app_users')
      .select('display_name').eq('id', targetId).single();
    const targetName = (targetUser as Row | null)?.display_name as string ?? 'Пользователь';
    const sysBody = isSelf
      ? `${targetName} покинул(а) чат`
      : `${session.display_name} удалил(а) участника: ${targetName}`;
    await supabase.from('team_messages').insert({
      chat_id: chatId, sender_id: session.id, kind: 'system', body: sysBody,
    });
    await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);

    emitLive({ topic: 'team-chat', action: 'members.changed', users: participants });
    res.json({ ok: true });
  });

  // ── Transfer ownership ───────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/transfer', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    if ((await getMemberRole(chatId, session.id)) !== 'owner') {
      return res.status(403).json({ error: 'Только владелец может передать чат' });
    }
    const { new_owner_id } = req.body as { new_owner_id: string };
    if (!(await isMember(chatId, new_owner_id))) {
      return res.status(400).json({ error: 'Новый владелец не является участником' });
    }
    await supabase.from('team_chat_members')
      .update({ role: 'member' }).eq('chat_id', chatId).eq('user_id', session.id);
    await supabase.from('team_chat_members')
      .update({ role: 'owner' }).eq('chat_id', chatId).eq('user_id', new_owner_id);
    res.json({ ok: true });
  });

  // ── Messages ─────────────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/messages', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const before = req.query.before as string | undefined;
    const after  = req.query.after  as string | undefined; // for catching up after reconnect
    const sql222 = await checkSql222();

    const selectFields: string = sql222
      ? 'id, chat_id, sender_id, kind, body, reply_to, fwd_chat_id, fwd_message_id, file_path, file_name, file_size, file_mime, is_edited, is_deleted, is_pinned, created_at, edited_at, client_key'
      : 'id, chat_id, sender_id, kind, body, reply_to, forwarded_from, file_path, file_name, file_size, file_mime, is_edited, is_deleted, is_pinned, created_at, edited_at';

    let q = supabase.from('team_messages')
      .select(selectFields)
      .eq('chat_id', req.params.id)
      .order('created_at', { ascending: after ? true : false })
      .limit(50);
    if (before) q = q.lt('created_at', before);
    if (after)  q = q.gt('id', after);
    const { data: rawMessages, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    const messages = rawMessages as unknown as Row[] | null;

    const senderIds = [...new Set((messages ?? []).map((m: Row) => m.sender_id as string).filter(Boolean))];
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));

    // Fetch cited messages for inline reply previews
    const replyIds = [...new Set(
      (messages ?? []).filter((m: Row) => m.reply_to).map((m: Row) => m.reply_to as string | number)
    )];
    const replyMap = new Map<string | number, { body: string | null; sender_name: string }>();
    if (replyIds.length) {
      const { data: replies } = await supabase.from('team_messages')
        .select('id, body, sender_id, is_deleted').in('id', replyIds as (string | number)[]);
      for (const r of (replies ?? []) as Row[]) {
        replyMap.set(r.id as string | number, {
          body: r.is_deleted ? null : r.body as string | null,
          sender_name: userMap.get(r.sender_id as string) ?? 'Неизвестно',
        });
      }
    }

    const enriched = (messages ?? []).map((m: Row) => ({
      ...m,
      body: m.is_deleted ? null : m.body,  // Don't expose deleted body to clients
      sender_name: userMap.get(m.sender_id as string) ?? 'Неизвестно',
      reply_to_body: m.reply_to ? (replyMap.get(m.reply_to as string | number)?.body ?? null) : null,
      reply_to_sender: m.reply_to ? (replyMap.get(m.reply_to as string | number)?.sender_name ?? null) : null,
    }));

    if (after) {
      res.json({ messages: enriched }); // already ascending
    } else {
      res.json({ messages: enriched.reverse() }); // oldest first
    }
  });

  // ── Send message ─────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/messages', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: chatRow } = await supabase.from('team_chats').select('kind, settings').eq('id', chatId).single();
    const chatKind = (chatRow as Row | null)?.kind as string | undefined;
    if (chatKind === 'channel') {
      const role = await getMemberRole(chatId, session.id);
      if (!['owner', 'admin'].includes(role ?? '')) {
        return res.status(403).json({ error: 'В канале могут писать только владелец и администраторы' });
      }
    }

    if (!checkMsgRate(session.id)) {
      return res.status(429).json({ error: 'Слишком много сообщений. Подождите немного.' });
    }

    const sql222 = await checkSql222();
    const { body, kind = 'text', reply_to, fwd_chat_id, fwd_message_id, forwarded_from,
            file_path, file_name, file_size, file_mime, client_key } =
      req.body as {
        body?: string; kind?: string; reply_to?: string | number; fwd_chat_id?: string; fwd_message_id?: string | number;
        forwarded_from?: string; file_path?: string; file_name?: string; file_size?: number; file_mime?: string;
        client_key?: string;
      };
    if (kind === 'text' && !body?.trim()) return res.status(400).json({ error: 'Пустое сообщение' });
    if (reply_to) {
      const { data: replyMsg } = await supabase.from('team_messages')
        .select('id').eq('id', reply_to).eq('chat_id', chatId).maybeSingle();
      if (!replyMsg) return res.status(400).json({ error: 'Сообщение для ответа не найдено в этом чате' });
    }

    // Idempotency by client_key (SQL-222 only)
    if (sql222 && client_key) {
      const { data: existing } = await supabase.from('team_messages')
        .select('*').eq('chat_id', chatId).eq('client_key', client_key).maybeSingle();
      if (existing) {
        const senderData = await supabase.from('app_users').select('display_name').eq('id', (existing as Row).sender_id as string).single();
        return res.json({ message: { ...existing as Row, sender_name: (senderData.data as Row | null)?.display_name ?? 'Неизвестно' } });
      }
    }

    const insertRow: Record<string, unknown> = {
      chat_id: chatId, sender_id: session.id, kind,
      body: body ?? null,
      file_path: file_path ?? null, file_name: file_name ?? null,
      file_size: file_size ?? null, file_mime: file_mime ?? null,
    };
    if (reply_to) insertRow.reply_to = reply_to;
    if (sql222) {
      if (fwd_chat_id) insertRow.fwd_chat_id = fwd_chat_id;
      if (fwd_message_id) insertRow.fwd_message_id = fwd_message_id;
      if (client_key) insertRow.client_key = client_key;
    } else if (forwarded_from) {
      (insertRow as Record<string, unknown>).forwarded_from = forwarded_from;
    }

    const { data: msg, error } = await supabase.from('team_messages').insert(insertRow).select().single();
    if (error || !msg) return res.status(500).json({ error: error?.message ?? 'Ошибка' });

    const participants = await getChatUserIds(chatId);
    const msgWithSender = { ...(msg as Row), sender_name: session.display_name };
    emitLive({ topic: 'team-chat', action: 'message', by: session.id, users: participants, data: msgWithSender });
    res.json({ message: msgWithSender });
  });

  // ── Edit message ─────────────────────────────────────────────────────────────
  app.patch('/kviz/api/team-chat/chats/:id/messages/:msgId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: msg } = await supabase.from('team_messages')
      .select('sender_id, kind').eq('id', req.params.msgId).eq('chat_id', req.params.id).single();
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
    if ((msg as Row).sender_id !== session.id) return res.status(403).json({ error: 'Можно редактировать только свои сообщения' });
    if ((msg as Row).kind !== 'text') return res.status(400).json({ error: 'Редактировать можно только текстовые сообщения' });

    const { body } = req.body as { body: string };
    if (!body?.trim()) return res.status(400).json({ error: 'Пустое сообщение' });

    await supabase.from('team_messages')
      .update({ body, is_edited: true, edited_at: new Date().toISOString() })
      .eq('id', req.params.msgId);

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'message.edited', users: participants,
      data: { id: req.params.msgId, chat_id: req.params.id, body } });
    res.json({ ok: true });
  });

  // ── Delete message ───────────────────────────────────────────────────────────
  app.delete('/kviz/api/team-chat/chats/:id/messages/:msgId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: msg } = await supabase.from('team_messages')
      .select('sender_id').eq('id', req.params.msgId).eq('chat_id', req.params.id).single();
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });

    // Check chat role, not global admin role
    const myRole = await getMemberRole(req.params.id, session.id);
    const isMsgMine = (msg as Row).sender_id === session.id;
    const canDelete = isMsgMine || ['owner', 'admin'].includes(myRole ?? '');
    if (!canDelete) {
      return res.status(403).json({ error: 'Можно удалять только свои сообщения' });
    }

    // Soft delete: keep body in DB, only flag is_deleted
    const { error: delErr } = await supabase.from('team_messages')
      .update({ is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: session.id })
      .eq('id', req.params.msgId);
    if (delErr) return res.status(500).json({ error: 'Не удалось удалить сообщение' });

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'message.deleted', users: participants,
      data: { id: req.params.msgId, chat_id: req.params.id } });
    res.json({ ok: true });
  });

  // ── Hide message for self only (Удалить у себя) ───────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/messages/:msgId/hide', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql222())) return res.status(503).json({ error: 'SQL-222 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: msg } = await supabase.from('team_messages')
      .select('id').eq('id', req.params.msgId).eq('chat_id', req.params.id).maybeSingle();
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });

    const { error } = await supabase.from('team_message_hidden')
      .upsert({ message_id: req.params.msgId, user_id: session.id }, { onConflict: 'message_id,user_id' });
    if (error) return res.status(500).json({ error: 'Не удалось скрыть сообщение' });
    res.json({ ok: true });
  });

  // ── Pin message ───────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/messages/:msgId/pin', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: msg } = await supabase.from('team_messages')
      .select('is_pinned').eq('id', req.params.msgId).eq('chat_id', req.params.id).single();
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
    const newPinned = !((msg as Row).is_pinned as boolean);
    await supabase.from('team_messages')
      .update({ is_pinned: newPinned, pinned_at: newPinned ? new Date().toISOString() : null, pinned_by: newPinned ? session.id : null })
      .eq('id', req.params.msgId);

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'message.pinned', users: participants,
      data: { id: req.params.msgId, chat_id: req.params.id, is_pinned: newPinned } });
    res.json({ ok: true, is_pinned: newPinned });
  });

  // ── Reactions ────────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/messages/:msgId/reactions', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql222())) return res.status(503).json({ error: 'SQL-222 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { emoji } = req.body as { emoji: string };
    if (!emoji || emoji.length > 16) return res.status(400).json({ error: 'Неверный эмодзи' });
    const msgId = req.params.msgId;

    // Toggle: delete if exists, insert if not
    const { data: existing } = await supabase.from('team_message_reactions')
      .select('message_id').eq('message_id', msgId).eq('user_id', session.id).eq('emoji', emoji).maybeSingle();
    if (existing) {
      await supabase.from('team_message_reactions')
        .delete().eq('message_id', msgId).eq('user_id', session.id).eq('emoji', emoji);
    } else {
      const { error } = await supabase.from('team_message_reactions')
        .insert({ message_id: msgId, user_id: session.id, emoji });
      if (error) return res.status(500).json({ error: 'Не удалось добавить реакцию' });
    }

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'reaction', users: participants,
      data: { message_id: msgId, chat_id: req.params.id, user_id: session.id, emoji, removed: !!existing } });
    res.json({ ok: true, removed: !!existing });
  });

  // ── Mark read ────────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/read', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { last_read_id } = req.body as { last_read_id?: number };
    if ((await checkSql222()) && last_read_id) {
      // Only advance, never go back
      await supabase.from('team_chat_members')
        .update({ last_read_id, last_read_at: new Date().toISOString() })
        .eq('chat_id', req.params.id).eq('user_id', session.id)
        .or(`last_read_id.is.null,last_read_id.lt.${last_read_id}`);
    } else {
      await supabase.from('team_chat_members')
        .update({ last_read_at: new Date().toISOString() })
        .eq('chat_id', req.params.id).eq('user_id', session.id);
    }

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'read', by: session.id, users: participants,
      data: { chat_id: req.params.id, user_id: session.id, last_read_id: last_read_id ?? null } });
    res.json({ ok: true });
  });

  // ── Typing indicator (no DB) ─────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/typing', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) { res.json({ ok: true }); return; }
    if (!(await isMember(req.params.id, session.id))) { res.json({ ok: true }); return; }

    const { kind: typingKind = 'text' } = req.body as { kind?: string };
    const participants = await getChatUserIds(req.params.id);
    const others = participants.filter(id => id !== session.id);
    if (others.length) {
      emitLive({ topic: 'team-chat', action: 'typing', id: req.params.id, by: session.id, users: others,
        data: { chat_id: req.params.id, user_id: session.id, name: session.display_name, kind: typingKind } });
    }
    res.json({ ok: true });
  });

  // ── File upload ───────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/upload', upload.single('file'), async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!req.file) return res.status(400).json({ error: 'Файл не получен' });

    const { chatId } = req.body as { chatId: string };
    if (!chatId || !(await isMember(chatId, session.id))) {
      return res.status(403).json({ error: 'Нет доступа' });
    }

    const { buffer, originalname, mimetype, size } = req.file;

    // Block dangerous file types by extension and MIME
    const dangerousExts = ['exe','bat','cmd','js','mjs','cjs','html','htm','svg','msi','ps1','sh','jar','app','dmg','vbs','scr','pif','com'];
    const ext = (originalname.split('.').pop() ?? '').toLowerCase();
    if (dangerousExts.includes(ext)) return res.status(400).json({ error: 'Этот тип файла не разрешён' });
    const blockedMime = ['application/x-msdownload','application/x-executable','text/html','application/x-sh',
      'application/javascript','image/svg+xml','application/vnd.microsoft.portable-executable'];
    if (blockedMime.some(t => mimetype.startsWith(t))) {
      return res.status(400).json({ error: 'Этот тип файла не разрешён' });
    }

    const path = `${chatId}/${session.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const { error: upErr } = await supabase.storage.from('team-chat').upload(path, buffer, {
      contentType: mimetype, upsert: false,
    });
    if (upErr) {
      const friendly = /bucket/i.test(upErr.message)
        ? 'Хранилище файлов не настроено — обратитесь к администратору'
        : 'Ошибка загрузки файла';
      return res.status(500).json({ error: friendly });
    }

    const kind = mimetype.startsWith('image/') ? 'image' : mimetype.startsWith('audio/') ? 'voice' : 'file';
    res.json({ path, kind, file_name: originalname, file_size: size, file_mime: mimetype });
  });

  // ── Chat settings ─────────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/settings', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: chat } = await supabase.from('team_chats')
      .select('id, name, kind, created_by, audience, audience_unit_ids, settings').eq('id', req.params.id).single();
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });

    const { data: members } = await supabase.from('team_chat_members')
      .select('user_id, role, via').eq('chat_id', req.params.id);
    const memberIds = (members ?? []).map((m: Row) => m.user_id as string);
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name').in('id', memberIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    const membersWithName = (members ?? []).map((m: Row) => ({
      ...m, display_name: userMap.get(m.user_id as string) ?? 'Неизвестно',
    }));
    const sql206 = await checkSql206();
    const sql222 = await checkSql222();
    res.json({ chat, members: membersWithName, sql206, sql222 });
  });

  app.patch('/kviz/api/team-chat/chats/:id/settings', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole) return res.status(403).json({ error: 'Нет доступа' });
    if (!['owner', 'admin'].includes(myRole)) {
      return res.status(403).json({ error: 'Только владелец или администратор чата' });
    }

    const { name, audience, audience_unit_ids, settings } = req.body as {
      name?: string; audience?: string; audience_unit_ids?: string[]; settings?: Record<string, unknown>;
    };

    const upd: Record<string, unknown> = {};
    if (name !== undefined) upd.name = name || null;

    const sql206 = await checkSql206();
    if (sql206 && audience !== undefined) {
      if (!['all', 'units', 'members'].includes(audience)) {
        return res.status(400).json({ error: 'audience: all | units | members' });
      }
      upd.audience = audience;
      upd.audience_unit_ids = audience === 'units' ? (audience_unit_ids ?? []) : null;
    }
    if (settings !== undefined) upd.settings = settings;

    if (Object.keys(upd).length) {
      const { error } = await supabase.from('team_chats').update(upd).eq('id', chatId);
      if (error) return res.status(500).json({ error: 'Ошибка обновления настроек' });
    }

    if (sql206 && audience !== undefined && audience !== 'members') {
      await syncAudienceMembers(chatId, audience, audience_unit_ids ?? []);
    }

    const participants = await getChatUserIds(chatId);
    emitLive({ topic: 'team-chat', action: 'chat', users: participants, data: { id: chatId } });
    res.json({ ok: true });
  });

  // Change member role
  app.patch('/kviz/api/team-chat/chats/:id/members/:userId/role', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const targetId = req.params.userId;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole || !['owner', 'admin'].includes(myRole)) {
      return res.status(403).json({ error: 'Только владелец или администратор' });
    }

    const targetRole = await getMemberRole(chatId, targetId);
    if (targetRole === 'owner') return res.status(400).json({ error: 'Нельзя изменить роль владельца' });

    const { role } = req.body as { role: string };
    if (!['admin', 'member'].includes(role)) return res.status(400).json({ error: 'role: admin | member' });

    await supabase.from('team_chat_members').update({ role }).eq('chat_id', chatId).eq('user_id', targetId);
    res.json({ ok: true });
  });

  // ── File signed URL ───────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/files/*', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const filePath = req.params[0] as string;
    if (!filePath.startsWith(req.params.id + '/')) return res.status(403).json({ error: 'Нет доступа' });
    const { data, error } = await supabase.storage.from('team-chat').createSignedUrl(filePath, 600);
    if (error || !data?.signedUrl) return res.status(404).json({ error: 'Файл не найден' });
    res.json({ url: data.signedUrl });
  });

  // ── Pinned messages ───────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/pinned', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: pinned } = await supabase.from('team_messages')
      .select('id, body, kind, sender_id, created_at, pinned_at')
      .eq('chat_id', req.params.id)
      .eq('is_pinned', true)
      .eq('is_deleted', false)
      .order('pinned_at', { ascending: false });

    const senderIds = [...new Set((pinned ?? []).map((m: Row) => m.sender_id as string))];
    const { data: users } = await supabase.from('app_users').select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    const result = (pinned ?? []).map((m: Row) => ({ ...m, sender_name: userMap.get(m.sender_id as string) ?? 'Неизвестно' }));
    res.json({ messages: result });
  });

  // ── Media / files / voice for InfoPanel tabs ─────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/media', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const kind = req.query.kind as string;
    if (!['image', 'file', 'voice'].includes(kind)) return res.status(400).json({ error: 'kind: image|file|voice' });

    const before = req.query.before as string | undefined;
    let q = supabase.from('team_messages')
      .select('id, kind, file_path, file_name, file_size, file_mime, body, sender_id, created_at')
      .eq('chat_id', req.params.id).eq('kind', kind).eq('is_deleted', false)
      .order('created_at', { ascending: false }).limit(50);
    if (before) q = q.lt('created_at', before);
    const { data: messages, error } = await q;
    if (error) return res.status(500).json({ error: error.message });

    const senderIds = [...new Set((messages ?? []).map((m: Row) => m.sender_id as string))];
    const { data: users } = await supabase.from('app_users').select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    res.json({ messages: (messages ?? []).map((m: Row) => ({ ...m, sender_name: userMap.get(m.sender_id as string) ?? 'Неизвестно' })) });
  });

  // ── SQL check status (for admin info) ─────────────────────────────────────────
  app.get('/kviz/api/team-chat/sql-status', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    res.json({
      sql199: await checkSql199(),
      sql206: await checkSql206(),
      sql222: await checkSql222(),
    });
  });
}
