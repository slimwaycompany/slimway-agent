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

// Counts unread messages for a user in a specific chat
async function countUnread(chatId: string, userId: string): Promise<number> {
  const { data: mb } = await supabase.from('team_chat_members')
    .select('last_read_at').eq('chat_id', chatId).eq('user_id', userId).maybeSingle();
  if (!mb) return 0;
  const lastRead = (mb as { last_read_at: string | null }).last_read_at;
  let q = supabase.from('team_messages')
    .select('id', { count: 'exact', head: true })
    .eq('chat_id', chatId)
    .eq('is_deleted', false)
    .neq('sender_id', userId);
  if (lastRead) q = q.gt('created_at', lastRead);
  const { count } = await q;
  return count ?? 0;
}

export async function getTeamChatInfo(userId: string): Promise<{ unread: number; available: boolean }> {
  const available = await checkSql199();
  if (!available) return { unread: 0, available: false };
  // Count unread across all chats where user is member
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

// Sync audience-based members: add/remove users based on audience setting
async function syncAudienceMembers(chatId: string, audience: string, unitIds: string[]): Promise<void> {
  // Get all active users
  const { data: activeUsers } = await supabase.from('app_users')
    .select('id').eq('is_active', true);
  let targetUserIds: string[] = (activeUsers ?? []).map((u: Row) => u.id as string);

  if (audience === 'units' && unitIds.length) {
    // Get users belonging to those org units (or descendant units)
    const { data: unitMembers } = await supabase.from('app_users')
      .select('id').eq('is_active', true).in('unit_id', unitIds);
    targetUserIds = (unitMembers ?? []).map((u: Row) => u.id as string);
  }

  // Get current members
  const { data: currentMembers } = await supabase.from('team_chat_members')
    .select('user_id, role, via').eq('chat_id', chatId);
  const current = (currentMembers ?? []) as { user_id: string; role: string; via?: string }[];

  // Add new audience members (not already in chat)
  const currentIds = new Set(current.map(m => m.user_id));
  const toAdd = targetUserIds.filter(id => !currentIds.has(id));
  if (toAdd.length) {
    const rows = toAdd.map(uid => ({ chat_id: chatId, user_id: uid, role: 'member', via: 'audience' }));
    await supabase.from('team_chat_members').upsert(rows, { onConflict: 'chat_id,user_id', ignoreDuplicates: true });
  }

  // Remove audience members who are no longer in target (don't remove manual/owner/admin)
  const targetSet = new Set(targetUserIds);
  const toRemove = current.filter(m =>
    m.via === 'audience' && m.role === 'member' && !targetSet.has(m.user_id)
  );
  for (const m of toRemove) {
    await supabase.from('team_chat_members').delete().eq('chat_id', chatId).eq('user_id', m.user_id);
  }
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

  // ── Chat list ────────────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.json({ chats: [], sql: false });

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

    // Get all members for name resolution (dm chats need partner name)
    const { data: allMembers } = await supabase.from('team_chat_members')
      .select('chat_id, user_id').in('chat_id', chatIds);
    const { data: users, error: usersErr } = await supabase.from('app_users')
      .select('id, display_name');
    if (usersErr) return res.status(500).json({ error: 'Ошибка загрузки пользователей' });

    const userMap = new Map<string, string>();
    for (const u of (users ?? []) as { id: string; display_name: string }[]) {
      userMap.set(u.id, u.display_name);
    }

    // Last message per chat
    const { data: lastMsgs } = await supabase.from('team_messages')
      .select('id, chat_id, body, kind, sender_id, created_at, is_deleted')
      .in('chat_id', chatIds)
      .eq('is_deleted', false)
      .order('created_at', { ascending: false });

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

      // For DM chats, resolve name as partner's display_name
      let displayName = chat.name as string | null;
      if (chat.kind === 'dm') {
        const partner = chatMembers.find((m: Row) => m.user_id !== session.id);
        if (partner) displayName = userMap.get(partner.user_id as string) ?? displayName;
      }
      if (chat.kind === 'notes') displayName = 'Заметки';

      const lastMsg = lastMsgMap.get(chatId);
      const unread = mb ? await countUnread(chatId, session.id) : 0;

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

    // Sort: pinned first, then by last message time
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

    // DM: check if already exists between these two users
    if (kind === 'dm') {
      const partnerId = (member_ids as string[])[0];
      if (!partnerId || partnerId === session.id) {
        return res.status(400).json({ error: 'Укажите получателя' });
      }
      // Find existing DM chat
      const { data: existing } = await supabase
        .from('team_chat_members')
        .select('chat_id')
        .eq('user_id', session.id);
      const myChats = (existing ?? []).map((r: Row) => r.chat_id as string);
      if (myChats.length) {
        const { data: partnerChats } = await supabase
          .from('team_chat_members')
          .select('chat_id')
          .eq('user_id', partnerId)
          .in('chat_id', myChats);
        for (const pc of (partnerChats ?? []) as Row[]) {
          const { data: c } = await supabase.from('team_chats')
            .select('id,kind').eq('id', pc.chat_id as string).eq('kind', 'dm').maybeSingle();
          if (c) return res.json({ chat: c, existing: true });
        }
      }
    }

    // Notes: each user has exactly one notes chat
    if (kind === 'notes') {
      const { data: existing } = await supabase
        .from('team_chat_members').select('chat_id').eq('user_id', session.id);
      const myChats = (existing ?? []).map((r: Row) => r.chat_id as string);
      if (myChats.length) {
        const { data: nc } = await supabase.from('team_chats')
          .select('id,kind').eq('kind', 'notes').in('id', myChats).maybeSingle();
        if (nc) return res.json({ chat: nc, existing: true });
      }
    }

    // group/channel: need create permission (v3: team_chat.create/channel; legacy: team_chat.create/edit)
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

    // Add creator as owner + other members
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
      .select('user_id, role, joined_at, is_pinned')
      .eq('chat_id', req.params.id);
    if (membersErr) return res.status(500).json({ error: 'Ошибка загрузки участников' });
    const memberIds = (members ?? []).map((m: Row) => m.user_id as string);
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name').in('id', memberIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    const membersWithName = (members ?? []).map((m: Row) => ({
      ...m, display_name: userMap.get(m.user_id as string) ?? 'Неизвестно',
    }));
    res.json({ chat, members: membersWithName });
  });

  // ── Update chat (name, pin) ──────────────────────────────────────────────────
  app.patch('/kviz/api/team-chat/chats/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const memberRole = await getMemberRole(chatId, session.id);
    if (!memberRole) return res.status(403).json({ error: 'Нет доступа' });

    const { name, is_pinned } = req.body as { name?: string; is_pinned?: boolean };
    if (typeof is_pinned === 'boolean') {
      await supabase.from('team_chat_members')
        .update({ is_pinned }).eq('chat_id', chatId).eq('user_id', session.id);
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

    const rows = user_ids.map(uid => ({ chat_id: chatId, user_id: uid, role: 'member' }));
    const { error } = await supabase.from('team_chat_members').upsert(rows, { onConflict: 'chat_id,user_id', ignoreDuplicates: true });
    if (error) return res.status(500).json({ error: 'Не удалось добавить участников' });

    // System message: кто добавлен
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
    let q = supabase.from('team_messages')
      .select('id, chat_id, sender_id, kind, body, reply_to, forwarded_from, file_path, file_name, file_size, file_mime, is_edited, is_deleted, is_pinned, created_at, edited_at')
      .eq('chat_id', req.params.id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (before) q = q.lt('created_at', before);
    const { data: messages, error } = await q;
    if (error) return res.status(500).json({ error: error.message });

    // Resolve sender names
    const senderIds = [...new Set((messages ?? []).map((m: Row) => m.sender_id as string).filter(Boolean))];
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));

    const enriched = (messages ?? []).map((m: Row) => ({
      ...m,
      sender_name: userMap.get(m.sender_id as string) ?? 'Неизвестно',
    }));

    res.json({ messages: enriched.reverse() }); // oldest first
  });

  // ── Send message ─────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/messages', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    // Channels: only owner/admin can send
    const { data: chatRow } = await supabase.from('team_chats').select('kind').eq('id', chatId).single();
    if ((chatRow as Row | null)?.kind === 'channel') {
      const role = await getMemberRole(chatId, session.id);
      if (!['owner', 'admin'].includes(role ?? '')) {
        return res.status(403).json({ error: 'В канале могут писать только владелец и администраторы' });
      }
    }

    const { body, kind = 'text', reply_to, forwarded_from, file_path, file_name, file_size, file_mime } =
      req.body as {
        body?: string; kind?: string; reply_to?: string; forwarded_from?: string;
        file_path?: string; file_name?: string; file_size?: number; file_mime?: string;
      };
    if (kind === 'text' && !body?.trim()) return res.status(400).json({ error: 'Пустое сообщение' });

    const { data: msg, error } = await supabase.from('team_messages')
      .insert({
        chat_id: chatId, sender_id: session.id, kind,
        body: body ?? null, reply_to: reply_to ?? null, forwarded_from: forwarded_from ?? null,
        file_path: file_path ?? null, file_name: file_name ?? null,
        file_size: file_size ?? null, file_mime: file_mime ?? null,
      })
      .select().single();
    if (error || !msg) return res.status(500).json({ error: error?.message ?? 'Ошибка' });

    await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);

    const participants = await getChatUserIds(chatId);
    emitLive({ topic: 'team-chat', action: 'message', by: session.id, users: participants });
    res.json({ message: msg });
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
    emitLive({ topic: 'team-chat', action: 'message.edited', users: participants });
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
    if ((msg as Row).sender_id !== session.id && session.role !== 'admin') {
      return res.status(403).json({ error: 'Можно удалять только свои сообщения' });
    }

    // Soft delete: keep record, blank body
    await supabase.from('team_messages')
      .update({ is_deleted: true, body: null })
      .eq('id', req.params.msgId);

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'message.deleted', users: participants });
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
    await supabase.from('team_messages').update({ is_pinned: newPinned }).eq('id', req.params.msgId);

    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'message.pinned', users: participants });
    res.json({ ok: true, is_pinned: newPinned });
  });

  // ── Mark read ────────────────────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/read', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    await supabase.from('team_chat_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('chat_id', req.params.id).eq('user_id', session.id);

    // Notify others that this user read the chat (optional live event)
    const participants = await getChatUserIds(req.params.id);
    emitLive({ topic: 'team-chat', action: 'read', by: session.id, users: participants });
    res.json({ ok: true });
  });

  // ── Typing indicator (no DB) ─────────────────────────────────────────────────
  app.post('/kviz/api/team-chat/chats/:id/typing', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) { res.json({ ok: true }); return; }
    if (!(await isMember(req.params.id, session.id))) { res.json({ ok: true }); return; }

    const participants = await getChatUserIds(req.params.id);
    // Send to everyone in chat except sender
    const others = participants.filter(id => id !== session.id);
    if (others.length) {
      emitLive({ topic: 'team-chat', action: 'typing', id: req.params.id, by: session.id, users: others });
    }
    res.json({ ok: true });
  });

  // ── File upload ───────────────────────────────────────────────────────────────
  // POST /kviz/api/team-chat/upload  — MUST come before /chats/:id routes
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
    // Block dangerous types
    const blocked = ['application/x-msdownload', 'application/x-executable',
      'text/html', 'application/x-sh', 'application/javascript'];
    if (blocked.some(t => mimetype.startsWith(t))) {
      return res.status(400).json({ error: 'Этот тип файла не разрешён' });
    }

    const ext = originalname.split('.').pop() ?? '';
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

  // ── Chat settings (SQL-206: audience, role) ───────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/settings', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: chat } = await supabase.from('team_chats')
      .select('id, name, kind, created_by').eq('id', req.params.id).single();
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });

    const sql206 = await checkSql206();
    if (sql206) {
      const { data: fullChat } = await supabase.from('team_chats')
        .select('id, name, kind, created_by, audience, audience_unit_ids').eq('id', req.params.id).single();
      const { data: members } = await supabase.from('team_chat_members')
        .select('user_id, role').eq('chat_id', req.params.id);
      const memberIds = (members ?? []).map((m: Row) => m.user_id as string);
      const { data: users } = await supabase.from('app_users')
        .select('id, display_name').in('id', memberIds);
      const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
      const membersWithName = (members ?? []).map((m: Row) => ({
        ...m, display_name: userMap.get(m.user_id as string) ?? 'Неизвестно',
      }));
      return res.json({ chat: fullChat, members: membersWithName, sql206: true });
    }
    const { data: members } = await supabase.from('team_chat_members')
      .select('user_id, role').eq('chat_id', req.params.id);
    const memberIds = (members ?? []).map((m: Row) => m.user_id as string);
    const { data: users } = await supabase.from('app_users')
      .select('id, display_name').in('id', memberIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    const membersWithName = (members ?? []).map((m: Row) => ({
      ...m, display_name: userMap.get(m.user_id as string) ?? 'Неизвестно',
    }));
    res.json({ chat, members: membersWithName, sql206: false });
  });

  app.patch('/kviz/api/team-chat/chats/:id/settings', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole) return res.status(403).json({ error: 'Нет доступа' });
    if (!['owner', 'admin'].includes(myRole) && session.role !== 'admin') {
      return res.status(403).json({ error: 'Только владелец или администратор чата' });
    }

    const { name, audience, audience_unit_ids } = req.body as {
      name?: string; audience?: string; audience_unit_ids?: string[];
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

    if (Object.keys(upd).length) {
      const { error } = await supabase.from('team_chats').update(upd).eq('id', chatId);
      if (error) return res.status(500).json({ error: 'Ошибка обновления настроек' });
    }

    // Sync audience members if audience changed and SQL-206 is available
    if (sql206 && audience !== undefined && audience !== 'members') {
      await syncAudienceMembers(chatId, audience, audience_unit_ids ?? []);
    }

    res.json({ ok: true });
  });

  // Change member role (owner can't be changed this way)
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
    // Security: file path starts with chatId — prevents cross-chat access
    if (!filePath.startsWith(req.params.id + '/')) return res.status(403).json({ error: 'Нет доступа' });
    const { data, error } = await supabase.storage.from('team-chat').createSignedUrl(filePath, 600);
    if (error || !data?.signedUrl) return res.status(404).json({ error: 'Файл не найден' });
    res.json({ url: data.signedUrl });
  });
}
