import { Application, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, allow } from './auth';
import { emitLive } from '../core/liveBus';
import { applyPollAnonymity, canSendInTopic, canWriteMsg, canPinMsg } from './teamChatLogic';
import { toChatItem, toMessage, type ChatAction, type UserInfo } from './teamChatDto';
import { getPhotoUrl } from './profile';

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

// Lazy check: SQL-222.1 (team_polls, team_chat_topics, team_scheduled_messages, comment_of, topic_id)
let _sql2221: boolean | null = null;
async function checkSql2221(): Promise<boolean> {
  if (_sql2221 === true) return true;
  const { error } = await supabase.from('team_polls').select('message_id').limit(1);
  if (!error) _sql2221 = true;
  return !error;
}

// Lazy check: SQL-230.1 (is_silent on team_messages, visible_from_id on team_chat_members)
let _sql2301: boolean | null = null;
async function checkSql2301(): Promise<boolean> {
  if (_sql2301 === true) return true;
  const { error } = await supabase.from('team_messages').select('is_silent').limit(1);
  if (!error) _sql2301 = true;
  return !error;
}

// Load UserInfo map for given user IDs (display_name, photo_url)
async function loadUserMap(userIds: string[]): Promise<Map<string, UserInfo>> {
  if (!userIds.length) return new Map();
  const { data: users } = await supabase.from('app_users')
    .select('id, display_name, photo_path').in('id', userIds);
  const result = new Map<string, UserInfo>();
  for (const u of (users ?? []) as Row[]) {
    const uid = u.id as string;
    const photoPath = u.photo_path as string | null;
    let photoUrl: string | null = null;
    if (photoPath) { try { photoUrl = await getPhotoUrl(photoPath); } catch {} }
    result.set(uid, { display_name: u.display_name as string, photo_url: photoUrl, position: null });
  }
  return result;
}

// Emit a team-chat live event to all chat participants (or explicit users)
async function emitChat(
  chatId: string,
  action: ChatAction,
  data: Record<string, unknown>,
  opts?: { by?: string; users?: string[] }
): Promise<void> {
  const users = opts?.users ?? await getChatUserIds(chatId);
  emitLive({ topic: 'team-chat', action, id: chatId, by: opts?.by, users, data });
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

/** Called by the scheduler every minute to send due scheduled messages. */
export async function runScheduledTeamChat(): Promise<{ sent: number; failed: number }> {
  if (!(await checkSql2221())) return { sent: 0, failed: 0 };

  // Recover stuck rows (sending > 5 min) back to waiting
  const stuckCutoff = new Date(Date.now() - 5 * 60_000).toISOString();
  await supabase.from('team_scheduled_messages')
    .update({ status: 'waiting' }).eq('status', 'sending').lt('updated_at', stuckCutoff);

  // Atomically claim all due messages (waiting → sending)
  const { data: claimed, error: claimErr } = await supabase.from('team_scheduled_messages')
    .update({ status: 'sending', updated_at: new Date().toISOString() })
    .eq('status', 'waiting').lte('send_at', new Date().toISOString())
    .select('id, chat_id, sender_id, payload');

  if (claimErr || !claimed?.length) return { sent: 0, failed: 0 };

  let sent = 0; let failed = 0;
  for (const row of claimed as Row[]) {
    try {
      const chatId = row.chat_id as string;
      const senderId = row.sender_id as string;
      const payload = row.payload as Record<string, unknown>;
      const schedId = row.id as string | number;

      // Verify sender is still active and member of this chat
      const { data: user } = await supabase.from('app_users').select('id, display_name, is_active').eq('id', senderId).maybeSingle();
      if (!user || !(user as Row).is_active) throw new Error('Пользователь неактивен');
      const { data: member } = await supabase.from('team_chat_members').select('role').eq('chat_id', chatId).eq('user_id', senderId).maybeSingle();
      if (!member) throw new Error('Пользователь не состоит в чате');

      // Check if already sent (idempotency by client_key = schedId)
      const { data: existing } = await supabase.from('team_messages')
        .select('id').eq('chat_id', chatId).eq('client_key', String(schedId)).maybeSingle();
      if (existing) {
        await supabase.from('team_scheduled_messages').update({ status: 'sent' }).eq('id', schedId);
        sent++; continue;
      }

      // Build message row from payload
      const chatKind = payload.kind as string || 'text';
      const insertRow: Record<string, unknown> = {
        chat_id: chatId, sender_id: senderId, kind: chatKind,
        body: payload.body ?? null,
        file_path: payload.file_path ?? null, file_name: payload.file_name ?? null,
        file_size: payload.file_size ?? null, file_mime: payload.file_mime ?? null,
        client_key: String(schedId),
      };
      if (payload.reply_to) insertRow.reply_to = payload.reply_to;
      if (payload.topic_id) insertRow.topic_id = payload.topic_id;

      const { data: msg, error: msgErr } = await supabase.from('team_messages').insert(insertRow).select('id').single();
      if (msgErr || !msg) throw new Error(msgErr?.message ?? 'insert failed');

      await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);
      await supabase.from('team_scheduled_messages').update({ status: 'sent' }).eq('id', schedId);

      const schedUserMap = await loadUserMap([senderId]);
      const schedRxMap = new Map<number | string, Record<string, { count: number; mine: boolean; names: string[] }>>();
      const schedMsgOut = toMessage(msg as Row, schedUserMap, schedRxMap, senderId);
      await emitChat(chatId, 'message', schedMsgOut as unknown as Record<string, unknown>, { by: senderId });
      sent++;
    } catch (e) {
      await supabase.from('team_scheduled_messages')
        .update({ status: 'failed', error: String(e) }).eq('id', row.id as string);
      console.error('[team-chat-scheduled] failed for', row.id, e);
      failed++;
    }
  }
  return { sent, failed };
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
    if (!(await checkSql222())) return res.json({ chats: [], sql: false });

    const { data, error } = await (supabase as any).rpc('team_chat_list', { p_user: session.id });
    if (error) return res.status(500).json({ error: 'Ошибка загрузки чатов' });

    const rows = (data ?? []) as Row[];
    const userIds = [...new Set(rows.flatMap(r => [r.partner_id, r.last_sender_id].filter(Boolean) as string[]))];
    const userMap = await loadUserMap(userIds);

    res.json({ chats: rows.map(r => toChatItem(r, userMap)) });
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
          .select('id,kind').eq('kind', 'notes').in('id', myChats).limit(1).maybeSingle();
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
    await emitChat(chatId, 'chat', { id: chatId }, { users: memberRows.map(m => m.user_id) });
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
    // last_seen_at from app_sessions — no FK join; query separately
    const { data: sessions } = await supabase.from('app_sessions')
      .select('user_id, last_seen_at')
      .in('user_id', memberIds)
      .order('last_seen_at', { ascending: false });
    const seenMap = new Map<string, string>();
    for (const s of (sessions ?? []) as Row[]) {
      if (!seenMap.has(s.user_id as string)) seenMap.set(s.user_id as string, s.last_seen_at as string);
    }
    const membersOut = membersWithName.map((m: Row) => ({
      ...m,
      status_text: statusMap.get(m.user_id as string) ?? null,
      last_seen_at: seenMap.get(m.user_id as string) ?? null,
    }));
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
    await emitChat(chatId, 'members', { chat_id: chatId }, { users: [...new Set([...participants, ...user_ids])] });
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

    await emitChat(chatId, 'members', { chat_id: chatId }, { users: participants });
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

    const before   = req.query.before   as string | undefined; // numeric message id
    const after    = req.query.after    as string | undefined; // numeric message id
    const around   = req.query.around   as string | undefined; // load ±25 around this id
    const topicId  = req.query.topic_id as string | undefined;
    const sql222   = await checkSql222();
    const sql2221  = await checkSql2221();
    const sql2301  = await checkSql2301();

    const selectFields = [
      'id, chat_id, sender_id, kind, body, reply_to, file_path, file_name, file_size, file_mime',
      'is_edited, is_deleted, is_pinned, created_at, edited_at',
      sql222 ? 'fwd_chat_id, fwd_message_id, fwd_sender_name, client_key' : null,
      sql2221 ? 'comment_of, topic_id' : null,
      sql2301 ? 'is_silent' : null,
    ].filter(Boolean).join(', ');

    let rawMessages: Row[] = [];
    if (around) {
      const aroundId = Number(around);
      const baseQ = supabase.from('team_messages').select(selectFields).eq('chat_id', req.params.id);
      const addFilters = (q: any) => {
        if (sql2221) q = q.is('comment_of', null);
        if (sql2221 && topicId) q = q.eq('topic_id', topicId);
        return q;
      };
      const [{ data: before25 }, { data: after25 }] = await Promise.all([
        addFilters(baseQ.lt('id', aroundId).order('id', { ascending: false }).limit(25)),
        addFilters(baseQ.gte('id', aroundId).order('id', { ascending: true }).limit(26)),
      ]);
      const combined = [...(before25 ?? []).reverse(), ...(after25 ?? [])];
      rawMessages = combined as unknown as Row[];
    } else {
      let q = supabase.from('team_messages')
        .select(selectFields)
        .eq('chat_id', req.params.id)
        .order('id', { ascending: after ? true : false })
        .limit(50);
      if (before) q = (q as any).lt('id', Number(before));
      if (after)  q = (q as any).gt('id', Number(after));
      if (sql2221) q = (q as any).is('comment_of', null);
      if (sql2221 && topicId) q = (q as any).eq('topic_id', topicId);
      const { data, error } = await q;
      if (error) return res.status(500).json({ error: error.message });
      rawMessages = (data ?? []) as unknown as Row[];
    }
    const messages = rawMessages;

    // Collect all user IDs (senders + reaction users)
    const senderIdSet = new Set(messages.map((m: Row) => m.sender_id as string).filter(Boolean));

    // Load reactions (SQL-222)
    const rxnsByMsgId = new Map<number, Array<{ user_id: string; emoji: string }>>();
    if (sql222 && messages.length) {
      const msgIds = messages.map(m => Number(m.id));
      const { data: rxns } = await supabase.from('team_message_reactions')
        .select('message_id, user_id, emoji').in('message_id', msgIds);
      for (const r of (rxns ?? []) as Row[]) {
        const mid = Number(r.message_id);
        const list = rxnsByMsgId.get(mid) ?? [];
        list.push({ user_id: r.user_id as string, emoji: r.emoji as string });
        rxnsByMsgId.set(mid, list);
        senderIdSet.add(r.user_id as string);
      }
    }

    // Load user map once for all relevant users
    const userMap = await loadUserMap([...senderIdSet]);

    // Build reactions map
    const reactionsMap = new Map<number, Record<string, { count: number; mine: boolean; names: string[] }>>();
    for (const [mid, rxns] of rxnsByMsgId) {
      const emap: Record<string, { count: number; mine: boolean; names: string[] }> = {};
      for (const r of rxns) {
        if (!emap[r.emoji]) emap[r.emoji] = { count: 0, mine: false, names: [] };
        emap[r.emoji].count++;
        if (r.user_id === session.id) emap[r.emoji].mine = true;
        const name = userMap.get(r.user_id)?.display_name;
        if (name) emap[r.emoji].names.push(name);
      }
      reactionsMap.set(mid, emap);
    }

    // Fetch cited messages for reply previews
    const replyIds = [...new Set(
      messages.filter((m: Row) => m.reply_to).map((m: Row) => m.reply_to as number)
    )];
    const replyMap = new Map<number, { body: string | null; sender_name: string }>();
    if (replyIds.length) {
      const { data: replies } = await supabase.from('team_messages')
        .select('id, body, sender_id, is_deleted').in('id', replyIds);
      for (const r of (replies ?? []) as Row[]) {
        replyMap.set(Number(r.id), {
          body: r.is_deleted ? null : r.body as string | null,
          sender_name: userMap.get(r.sender_id as string)?.display_name ?? 'Неизвестно',
        });
      }
    }

    // Build enriched rows with reply info, then convert to Message
    let enriched: Row[] = messages.map((m: Row) => {
      const replyTo = m.reply_to != null ? Number(m.reply_to) : null;
      return {
        ...m,
        reply_to_body: replyTo != null ? (replyMap.get(replyTo)?.body ?? null) : null,
        reply_to_sender: replyTo != null ? (replyMap.get(replyTo)?.sender_name ?? null) : null,
      };
    });

    // Attach poll data
    if (sql2221) {
      const pollIds = enriched.filter(m => m.kind === 'poll').map(m => m.id as string);
      const commentParentIds = enriched.map(m => m.id as string | number);
      const pollMap = new Map<string, Row>();

      if (pollIds.length) {
        const { data: polls } = await supabase.from('team_polls')
          .select('message_id, question, options, is_multiple, is_anonymous, closed_at')
          .in('message_id', pollIds);
        const { data: allVotes } = await supabase.from('team_poll_votes')
          .select('message_id, user_id, option_no').in('message_id', pollIds);
        const { data: voteUsers } = allVotes?.length
          ? await supabase.from('app_users').select('id, display_name')
              .in('id', [...new Set((allVotes ?? []).map((v: Row) => v.user_id as string))])
          : { data: null };
        const voteUserMap = new Map((voteUsers ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
        for (const poll of (polls ?? []) as Row[]) {
          const msgId = poll.message_id as string;
          const votes = (allVotes ?? []).filter((v: Row) => String(v.message_id) === String(msgId)) as Row[];
          const optionCount = (poll.options as string[]).length;
          const voteCounts = Array.from({ length: optionCount }, (_, i) => {
            const forOption = votes.filter(v => Number(v.option_no) === i);
            return {
              option_no: i,
              count: forOption.length,
              voters: poll.is_anonymous ? [] : forOption.map(v => voteUserMap.get(v.user_id as string) ?? ''),
            };
          });
          pollMap.set(msgId, {
            question: poll.question, options: poll.options,
            is_multiple: poll.is_multiple, is_anonymous: poll.is_anonymous, closed_at: poll.closed_at,
            my_votes: votes.filter(v => v.user_id === session.id).map(v => Number(v.option_no)),
            vote_counts: applyPollAnonymity(voteCounts, poll.is_anonymous as boolean),
            total_votes: new Set(votes.map(v => v.user_id as string)).size,
          });
        }
      }

      const { data: commentCounts } = commentParentIds.length
        ? await supabase.from('team_messages')
            .select('comment_of', { count: 'exact', head: false })
            .in('comment_of', commentParentIds).eq('is_deleted', false)
        : { data: null };
      const ccMap = new Map<string, number>();
      for (const c of (commentCounts ?? []) as Row[]) {
        const key = String(c.comment_of);
        ccMap.set(key, (ccMap.get(key) ?? 0) + 1);
      }

      enriched = enriched.map(m => ({
        ...m,
        poll: pollMap.get(m.id as string) ?? undefined,
        comment_count: ccMap.get(String(m.id)) ?? 0,
      }));
    }

    const result = enriched.map(m => toMessage(m, userMap, reactionsMap, session.id));
    res.json({ messages: after ? result : result.reverse() });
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
    const chatSettings = ((chatRow as Row | null)?.settings as Record<string, unknown>) ?? {};
    const msgRole = await getMemberRole(chatId, session.id);
    if (chatKind === 'channel') {
      if (!['owner', 'admin'].includes(msgRole ?? '')) {
        return res.status(403).json({ error: 'В канале могут писать только владелец и администраторы' });
      }
    } else if (!canWriteMsg(msgRole ?? 'member', chatSettings)) {
      return res.status(403).json({ error: 'В этом чате нельзя писать' });
    }

    if (!checkMsgRate(session.id)) {
      return res.status(429).json({ error: 'Слишком много сообщений. Подождите немного.' });
    }

    const sql222  = await checkSql222();
    const sql2221 = await checkSql2221();
    const { body, kind = 'text', reply_to, fwd_chat_id, fwd_message_id, forwarded_from,
            file_path, file_name, file_size, file_mime, client_key, topic_id, is_silent } =
      req.body as {
        body?: string; kind?: string; reply_to?: string | number; fwd_chat_id?: string; fwd_message_id?: string | number;
        forwarded_from?: string; file_path?: string; file_name?: string; file_size?: number; file_mime?: string;
        client_key?: string; topic_id?: string; is_silent?: boolean;
      };

    // If a topic is active, check the user can write to it
    if (sql2221 && topic_id) {
      const { data: topic } = await supabase.from('team_chat_topics')
        .select('is_closed').eq('id', topic_id).eq('chat_id', chatId).maybeSingle();
      if (topic && !canSendInTopic(msgRole ?? 'member', (topic as Row).is_closed as boolean)) {
        return res.status(403).json({ error: 'Тема закрыта: только администраторы могут писать' });
      }
    }
    if (kind === 'text' && !body?.trim()) return res.status(400).json({ error: 'Пустое сообщение' });
    if (body && body.length > 8000) return res.status(400).json({ error: 'Сообщение слишком длинное (до 8000 символов)' });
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
    if (sql2221) {
      if (topic_id) insertRow.topic_id = topic_id;
      if (is_silent) insertRow.is_silent = true;
    }

    const { data: msg, error } = await supabase.from('team_messages').insert(insertRow).select().single();
    if (error || !msg) return res.status(500).json({ error: error?.message ?? 'Ошибка' });

    await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);
    const userMap = await loadUserMap([session.id]);
    const reactionsMap = new Map<number | string, Record<string, { count: number; mine: boolean; names: string[] }>>();
    const msgOut = toMessage(msg as Row, userMap, reactionsMap, session.id);
    await emitChat(chatId, 'message', msgOut as unknown as Record<string, unknown>, { by: session.id });
    res.json({ message: msgOut });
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
    if (body.length > 8000) return res.status(400).json({ error: 'Сообщение слишком длинное (до 8000 символов)' });

    await supabase.from('team_messages')
      .update({ body, is_edited: true, edited_at: new Date().toISOString() })
      .eq('id', req.params.msgId);

    await emitChat(req.params.id, 'edited', { id: Number(req.params.msgId), chat_id: req.params.id, body });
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

    await emitChat(req.params.id, 'deleted', { id: Number(req.params.msgId), chat_id: req.params.id });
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

    const { data: chatForPin } = await supabase.from('team_chats').select('kind, settings').eq('id', req.params.id).single();
    const pinRole = await getMemberRole(req.params.id, session.id);
    if (!canPinMsg(pinRole ?? 'member', (chatForPin as Row | null)?.kind as string ?? 'group', ((chatForPin as Row | null)?.settings as Record<string, unknown>) ?? {})) {
      return res.status(403).json({ error: 'Нет прав закрепить сообщение' });
    }

    const { data: msg } = await supabase.from('team_messages')
      .select('is_pinned').eq('id', req.params.msgId).eq('chat_id', req.params.id).single();
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
    const newPinned = !((msg as Row).is_pinned as boolean);
    await supabase.from('team_messages')
      .update({ is_pinned: newPinned, pinned_at: newPinned ? new Date().toISOString() : null, pinned_by: newPinned ? session.id : null })
      .eq('id', req.params.msgId);

    await emitChat(req.params.id, 'pinned', { id: Number(req.params.msgId), chat_id: req.params.id, is_pinned: newPinned });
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

    await emitChat(req.params.id, 'reaction', { message_id: Number(msgId), chat_id: req.params.id, user_id: session.id, emoji, removed: !!existing }, { by: session.id });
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

    await emitChat(req.params.id, 'read', { chat_id: req.params.id, user_id: session.id, last_read_id: last_read_id ?? null }, { by: session.id });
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
      upd.audience_unit_ids = audience === 'units' ? (audience_unit_ids ?? []) : [];
    }
    if (settings !== undefined) {
      const { data: existing } = await supabase.from('team_chats').select('settings').eq('id', chatId).single();
      const existingSettings = ((existing as Row | null)?.settings as Record<string, unknown>) ?? {};
      upd.settings = { ...existingSettings, ...settings };
    }

    if (Object.keys(upd).length) {
      const { error } = await supabase.from('team_chats').update(upd).eq('id', chatId);
      if (error) return res.status(500).json({ error: 'Ошибка обновления настроек' });
    }

    if (sql206 && audience !== undefined && audience !== 'members') {
      await syncAudienceMembers(chatId, audience, audience_unit_ids ?? []);
    }

    await emitChat(chatId, 'chat', { id: chatId });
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
      sql2221: await checkSql2221(),
    });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 1 — POLLS
  // ══════════════════════════════════════════════════════════════════════════════

  // Create poll (creates message + poll row atomically)
  app.post('/kviz/api/team-chat/chats/:id/polls', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { question, options, is_multiple = false, is_anonymous = false } =
      req.body as { question?: string; options?: string[]; is_multiple?: boolean; is_anonymous?: boolean };
    if (!question?.trim()) return res.status(400).json({ error: 'Укажите вопрос' });
    if (!Array.isArray(options) || options.length < 2 || options.length > 12) {
      return res.status(400).json({ error: 'Нужно от 2 до 12 вариантов ответа' });
    }

    const { data: msg, error: msgErr } = await supabase.from('team_messages')
      .insert({ chat_id: chatId, sender_id: session.id, kind: 'poll', body: question })
      .select('id').single();
    if (msgErr || !msg) return res.status(500).json({ error: 'Не удалось создать опрос' });

    const msgId = (msg as Row).id;
    const { error: pollErr } = await supabase.from('team_polls').insert({
      message_id: msgId, question, options, is_multiple, is_anonymous, closed_at: null,
    });
    if (pollErr) {
      await supabase.from('team_messages').delete().eq('id', msgId);
      return res.status(500).json({ error: 'Не удалось сохранить опрос' });
    }

    await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', chatId);
    const pollUserMap = await loadUserMap([session.id]);
    const pollRxMap = new Map<number | string, Record<string, { count: number; mine: boolean; names: string[] }>>();
    const pollMsgRow: Row = { id: msgId, chat_id: chatId, sender_id: session.id, kind: 'poll', body: question,
      created_at: new Date().toISOString(), is_deleted: false, is_pinned: false, is_edited: false, is_silent: false,
      reply_to: null, fwd_chat_id: null, fwd_message_id: null, fwd_sender_name: null,
      file_path: null, file_name: null, file_size: null, file_mime: null, file_mime_null: null, edited_at: null, client_key: null,
      poll: { question, options, is_multiple, is_anonymous, closed_at: null, my_votes: [], vote_counts: [], total_votes: 0 } };
    const msgOut = toMessage(pollMsgRow, pollUserMap, pollRxMap, session.id);
    await emitChat(chatId, 'message', msgOut as unknown as Record<string, unknown>, { by: session.id });
    res.json({ message: msgOut });
  });

  // Vote on poll
  app.post('/kviz/api/team-chat/chats/:id/polls/:pollId/vote', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id; const pollId = req.params.pollId;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { option_nos } = req.body as { option_nos?: number[] };
    if (!Array.isArray(option_nos) || option_nos.length === 0) {
      return res.status(400).json({ error: 'Укажите варианты ответа' });
    }

    const { data: poll } = await supabase.from('team_polls')
      .select('options, is_multiple, is_anonymous, closed_at').eq('message_id', pollId).maybeSingle();
    if (!poll) return res.status(404).json({ error: 'Опрос не найден' });
    if ((poll as Row).closed_at) return res.status(400).json({ error: 'Опрос закрыт' });
    const optCount = ((poll as Row).options as string[]).length;
    if (option_nos.some(n => n < 0 || n >= optCount)) {
      return res.status(400).json({ error: 'Неверный номер варианта' });
    }
    const toVote = (poll as Row).is_multiple ? option_nos : [option_nos[0]];

    // Delete existing votes then insert new
    await supabase.from('team_poll_votes').delete().eq('message_id', pollId).eq('user_id', session.id);
    if (toVote.length) {
      await supabase.from('team_poll_votes').insert(toVote.map(n => ({ message_id: pollId, user_id: session.id, option_no: n })));
    }
    await emitChat(chatId, 'poll', { chat_id: chatId, message_id: Number(pollId) });
    res.json({ ok: true });
  });

  // Retract vote
  app.delete('/kviz/api/team-chat/chats/:id/polls/:pollId/vote', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id; const pollId = req.params.pollId;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: poll } = await supabase.from('team_polls').select('closed_at').eq('message_id', pollId).maybeSingle();
    if (!poll) return res.status(404).json({ error: 'Опрос не найден' });
    if ((poll as Row).closed_at) return res.status(400).json({ error: 'Опрос закрыт' });

    await supabase.from('team_poll_votes').delete().eq('message_id', pollId).eq('user_id', session.id);
    await emitChat(chatId, 'poll', { chat_id: chatId, message_id: Number(pollId) });
    res.json({ ok: true });
  });

  // Close poll (author or admin/owner)
  app.post('/kviz/api/team-chat/chats/:id/polls/:pollId/close', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id; const pollId = req.params.pollId;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: msg } = await supabase.from('team_messages').select('sender_id').eq('id', pollId).eq('chat_id', chatId).maybeSingle();
    if (!msg) return res.status(404).json({ error: 'Опрос не найден' });
    const myRole = await getMemberRole(chatId, session.id);
    const isAuthor = (msg as Row).sender_id === session.id;
    if (!isAuthor && !['owner', 'admin'].includes(myRole ?? '')) {
      return res.status(403).json({ error: 'Только автор или администратор может закрыть опрос' });
    }

    await supabase.from('team_polls').update({ closed_at: new Date().toISOString() }).eq('message_id', pollId);
    await emitChat(chatId, 'poll', { chat_id: chatId, message_id: Number(pollId) });
    res.json({ ok: true });
  });

  // Get voters for a specific option (non-anonymous polls only)
  app.get('/kviz/api/team-chat/chats/:id/polls/:pollId/voters/:optionNo', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id; const pollId = req.params.pollId;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: poll } = await supabase.from('team_polls').select('is_anonymous').eq('message_id', pollId).maybeSingle();
    if (!poll) return res.status(404).json({ error: 'Опрос не найден' });
    if ((poll as Row).is_anonymous) return res.status(403).json({ error: 'Анонимный опрос — имена скрыты' });

    const optionNo = parseInt(req.params.optionNo, 10);
    const { data: votes } = await supabase.from('team_poll_votes')
      .select('user_id').eq('message_id', pollId).eq('option_no', optionNo);
    const userIds = (votes ?? []).map((v: Row) => v.user_id as string);
    const { data: users } = userIds.length
      ? await supabase.from('app_users').select('id, display_name').in('id', userIds)
      : { data: [] };
    res.json({ voters: (users ?? []).map((u: Row) => ({ id: u.id, display_name: u.display_name })) });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 2 — TOPICS
  // ══════════════════════════════════════════════════════════════════════════════

  app.get('/kviz/api/team-chat/chats/:id/topics', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.json({ topics: [] });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data: topics } = await supabase.from('team_chat_topics')
      .select('id, name, sort, is_closed').eq('chat_id', req.params.id).order('sort');
    res.json({ topics: topics ?? [] });
  });

  app.post('/kviz/api/team-chat/chats/:id/topics', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole) return res.status(403).json({ error: 'Нет доступа' });
    if (!['owner', 'admin'].includes(myRole)) return res.status(403).json({ error: 'Только администратор' });

    const { name } = req.body as { name?: string };
    if (!name?.trim()) return res.status(400).json({ error: 'Укажите название темы' });
    if (name.length > 60) return res.status(400).json({ error: 'Название до 60 символов' });

    const { data: last } = await supabase.from('team_chat_topics').select('sort').eq('chat_id', chatId).order('sort', { ascending: false }).limit(1).maybeSingle();
    const sort = ((last as Row | null)?.sort as number ?? 0) + 10;

    const { data: topic, error } = await supabase.from('team_chat_topics')
      .insert({ chat_id: chatId, name: name.trim(), sort, is_closed: false }).select().single();
    if (error || !topic) return res.status(500).json({ error: 'Не удалось создать тему' });
    res.json({ topic });
  });

  app.patch('/kviz/api/team-chat/chats/:id/topics/:topicId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole || !['owner', 'admin'].includes(myRole)) return res.status(403).json({ error: 'Только администратор' });

    const { name, sort, is_closed } = req.body as { name?: string; sort?: number; is_closed?: boolean };
    const upd: Record<string, unknown> = {};
    if (name !== undefined) { if (name.length > 60) return res.status(400).json({ error: 'Название до 60 символов' }); upd.name = name; }
    if (sort !== undefined) upd.sort = sort;
    if (typeof is_closed === 'boolean') upd.is_closed = is_closed;
    if (!Object.keys(upd).length) return res.status(400).json({ error: 'Нечего обновлять' });

    await supabase.from('team_chat_topics').update(upd).eq('id', req.params.topicId).eq('chat_id', chatId);
    res.json({ ok: true });
  });

  app.delete('/kviz/api/team-chat/chats/:id/topics/:topicId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole || !['owner', 'admin'].includes(myRole)) return res.status(403).json({ error: 'Только администратор' });

    await supabase.from('team_chat_topics').delete().eq('id', req.params.topicId).eq('chat_id', chatId);
    res.json({ ok: true });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 3 — COMMENTS IN CHANNEL
  // ══════════════════════════════════════════════════════════════════════════════

  // Get comments for a post
  app.get('/kviz/api/team-chat/chats/:id/messages/:msgId/comments', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    // Verify the parent post belongs to this chat
    const { data: parent } = await supabase.from('team_messages').select('id, body, sender_id, kind, created_at')
      .eq('id', req.params.msgId).eq('chat_id', req.params.id).maybeSingle();
    if (!parent) return res.status(404).json({ error: 'Сообщение не найдено' });

    const { data: comments, error } = await supabase.from('team_messages')
      .select('id, sender_id, kind, body, file_path, file_name, file_size, file_mime, is_deleted, is_edited, created_at, edited_at, reply_to')
      .eq('chat_id', req.params.id)
      .eq('comment_of', req.params.msgId)
      .eq('is_deleted', false)
      .order('created_at', { ascending: true });
    if (error) return res.status(500).json({ error: error.message });

    const senderIds = [...new Set((comments ?? []).map((c: Row) => c.sender_id as string))];
    const { data: users } = await supabase.from('app_users').select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));

    const { data: parentUser } = await supabase.from('app_users').select('display_name').eq('id', (parent as Row).sender_id as string).single();

    res.json({
      post: { ...parent, sender_name: (parentUser as Row | null)?.display_name ?? 'Неизвестно' },
      comments: (comments ?? []).map((c: Row) => ({ ...c, sender_name: userMap.get(c.sender_id as string) ?? 'Неизвестно' })),
    });
  });

  // Add comment to a post (comment_of = post message id)
  app.post('/kviz/api/team-chat/chats/:id/messages/:msgId/comments', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id; const postId = req.params.msgId;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });
    if (!checkMsgRate(session.id)) return res.status(429).json({ error: 'Слишком много сообщений. Подождите немного.' });

    // Verify post exists in this chat
    const { data: parent } = await supabase.from('team_messages').select('id, sender_id').eq('id', postId).eq('chat_id', chatId).is('comment_of', null).maybeSingle();
    if (!parent) return res.status(404).json({ error: 'Пост не найден' });

    const { body, file_path, file_name, file_size, file_mime, kind = 'text' } =
      req.body as { body?: string; file_path?: string; file_name?: string; file_size?: number; file_mime?: string; kind?: string };
    if (kind === 'text' && !body?.trim()) return res.status(400).json({ error: 'Пустой комментарий' });

    const { data: comment, error } = await supabase.from('team_messages').insert({
      chat_id: chatId, sender_id: session.id, kind, body: body ?? null,
      comment_of: postId, file_path: file_path ?? null, file_name: file_name ?? null,
      file_size: file_size ?? null, file_mime: file_mime ?? null,
    }).select().single();
    if (error || !comment) return res.status(500).json({ error: 'Не удалось добавить комментарий' });

    // Notify: post author + previous commenters get a live event
    const { data: prevCommenters } = await supabase.from('team_messages')
      .select('sender_id').eq('comment_of', postId).eq('is_deleted', false).neq('sender_id', session.id);
    const notifyUsers = [...new Set([
      (parent as Row).sender_id as string,
      ...(prevCommenters ?? []).map((c: Row) => c.sender_id as string),
      session.id,
    ])].filter(id => id !== session.id);

    const commentWithSender = { ...(comment as Row), sender_name: session.display_name };
    await emitChat(chatId, 'comment', { chat_id: chatId, post_id: Number(postId), comment: commentWithSender });
    res.json({ comment: commentWithSender });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 4 — SCHEDULED MESSAGES
  // ══════════════════════════════════════════════════════════════════════════════

  app.get('/kviz/api/team-chat/chats/:id/scheduled', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.json({ scheduled: [] });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { data } = await supabase.from('team_scheduled_messages')
      .select('id, chat_id, sender_id, payload, send_at, status, error')
      .eq('chat_id', req.params.id).eq('sender_id', session.id)
      .in('status', ['waiting', 'failed']).order('send_at');
    res.json({ scheduled: data ?? [] });
  });

  app.post('/kviz/api/team-chat/chats/:id/scheduled', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id;
    if (!(await isMember(chatId, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const { payload, send_at } = req.body as { payload?: Record<string, unknown>; send_at?: string };
    if (!payload || !send_at) return res.status(400).json({ error: 'payload и send_at обязательны' });
    const sendDate = new Date(send_at);
    if (isNaN(sendDate.getTime()) || sendDate <= new Date()) {
      return res.status(400).json({ error: 'send_at должен быть в будущем' });
    }

    const { data, error } = await supabase.from('team_scheduled_messages')
      .insert({ chat_id: chatId, sender_id: session.id, payload, send_at, status: 'waiting' }).select().single();
    if (error || !data) return res.status(500).json({ error: 'Не удалось сохранить' });
    res.json({ scheduled: data });
  });

  app.patch('/kviz/api/team-chat/chats/:id/scheduled/:schedId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });
    const chatId = req.params.id; const schedId = req.params.schedId;

    const { data: sched } = await supabase.from('team_scheduled_messages')
      .select('id, sender_id, payload').eq('id', schedId).eq('chat_id', chatId).maybeSingle();
    if (!sched) return res.status(404).json({ error: 'Не найдено' });
    if ((sched as Row).sender_id !== session.id) return res.status(403).json({ error: 'Нет прав' });

    const { send_at, send_now } = req.body as { send_at?: string; send_now?: boolean };
    if (send_now) {
      // Send immediately: change status to waiting with past time
      await supabase.from('team_scheduled_messages')
        .update({ send_at: new Date(Date.now() - 1000).toISOString(), status: 'waiting' }).eq('id', schedId);
      return res.json({ ok: true });
    }
    if (send_at) {
      const d = new Date(send_at);
      if (isNaN(d.getTime()) || d <= new Date()) return res.status(400).json({ error: 'send_at должен быть в будущем' });
      await supabase.from('team_scheduled_messages').update({ send_at, status: 'waiting' }).eq('id', schedId);
    }
    res.json({ ok: true });
  });

  app.delete('/kviz/api/team-chat/chats/:id/scheduled/:schedId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql2221())) return res.status(503).json({ error: 'SQL-222.1 не выполнен' });

    const { data: sched } = await supabase.from('team_scheduled_messages')
      .select('sender_id').eq('id', req.params.schedId).eq('chat_id', req.params.id).maybeSingle();
    if (!sched) return res.status(404).json({ error: 'Не найдено' });
    if ((sched as Row).sender_id !== session.id) return res.status(403).json({ error: 'Нет прав' });

    await supabase.from('team_scheduled_messages').update({ status: 'cancelled' }).eq('id', req.params.schedId);
    res.json({ ok: true });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 5 — STATS, REMIND, OPEN/INVITE, EXPORT
  // ══════════════════════════════════════════════════════════════════════════════

  // Channel statistics: post read counts for the last 100 posts
  app.get('/kviz/api/team-chat/chats/:id/stats', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql222())) return res.status(503).json({ error: 'SQL-222 не выполнен' });
    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole) return res.status(403).json({ error: 'Нет доступа' });
    if (!['owner', 'admin'].includes(myRole)) return res.status(403).json({ error: 'Только администраторы видят статистику' });

    const { data: chat } = await supabase.from('team_chats').select('kind').eq('id', chatId).single();
    if (!chat || (chat as Row).kind !== 'channel') return res.status(400).json({ error: 'Статистика только для каналов' });

    // Last 100 posts
    const { data: posts } = await supabase.from('team_messages')
      .select('id, body, kind, created_at').eq('chat_id', chatId).eq('is_deleted', false)
      .order('created_at', { ascending: false }).limit(100);

    const { data: members } = await supabase.from('team_chat_members')
      .select('user_id, last_read_id').eq('chat_id', chatId);
    const memberCount = (members ?? []).length;

    const { data: users } = await supabase.from('app_users').select('id, display_name')
      .in('id', (members ?? []).map((m: Row) => m.user_id as string));
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));

    const stats = (posts ?? []).map((p: Row) => {
      const postId = p.id as number;
      const readers = (members ?? []).filter((m: Row) => m.last_read_id != null && (m.last_read_id as number) >= postId);
      const unread = (members ?? []).filter((m: Row) => !m.last_read_id || (m.last_read_id as number) < postId);
      return {
        id: p.id,
        body: p.body,
        kind: p.kind,
        created_at: p.created_at,
        read_count: readers.length,
        member_count: memberCount,
        unread_members: unread.map((m: Row) => ({ user_id: m.user_id, display_name: userMap.get(m.user_id as string) ?? 'Неизвестно' })),
      };
    });

    res.json({ stats, member_count: memberCount });
  });

  // Remind unread members about a post (channel only, no more than once per day)
  const remindThrottle = new Map<string, string>(); // "chatId:msgId" → ISO date YYYY-MM-DD
  app.post('/kviz/api/team-chat/chats/:id/messages/:msgId/remind', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql222())) return res.status(503).json({ error: 'SQL-222 не выполнен' });
    const chatId = req.params.id; const msgId = req.params.msgId;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole || !['owner', 'admin'].includes(myRole)) return res.status(403).json({ error: 'Только администраторы' });

    const today = new Date().toISOString().slice(0, 10);
    const key = `${chatId}:${msgId}`;
    if (remindThrottle.get(key) === today) return res.status(429).json({ error: 'Уже отправили напоминание сегодня' });
    remindThrottle.set(key, today);

    // Find unread members
    const { data: msg } = await supabase.from('team_messages').select('id, body').eq('id', msgId).eq('chat_id', chatId).maybeSingle();
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });

    const { data: members } = await supabase.from('team_chat_members').select('user_id, last_read_id').eq('chat_id', chatId);
    const unread = (members ?? []).filter((m: Row) => !m.last_read_id || (m.last_read_id as number) < ((msg as Row).id as number)).map((m: Row) => m.user_id as string);
    if (!unread.length) return res.json({ ok: true, reminded: 0 });

    emitLive({ topic: 'team-chat', action: 'remind', users: unread, data: { chat_id: chatId, message_id: msgId } });
    res.json({ ok: true, reminded: unread.length });
  });

  // Generate or get existing invite link for a chat
  app.post('/kviz/api/team-chat/chats/:id/invite', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (!myRole || !['owner', 'admin'].includes(myRole)) return res.status(403).json({ error: 'Только администраторы' });

    const { data: chat } = await supabase.from('team_chats').select('settings, name, kind').eq('id', chatId).single();
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });
    const settings = ((chat as Row).settings as Record<string, unknown>) ?? {};
    let token = settings.invite_token as string | undefined;
    if (!token) {
      token = crypto.randomBytes(16).toString('hex');
      await supabase.from('team_chats').update({ settings: { ...settings, invite_token: token } }).eq('id', chatId);
    }
    res.json({ token, link: `/kviz/team-chat/join/${token}` });
  });

  // Join via invite link
  app.get('/kviz/api/team-chat/join/:token', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });

    const token = req.params.token;
    // Find chat by settings.invite_token — Supabase JSONB contains
    const { data: chats } = await supabase.from('team_chats').select('id, name, kind, settings').filter('settings->>invite_token', 'eq', token);
    const chat = (chats ?? [])[0] as Row | undefined;
    if (!chat) return res.status(404).json({ error: 'Ссылка недействительна' });

    const chatId = chat.id as string;
    const settings = (chat.settings as Record<string, unknown>) ?? {};
    const isOpen = !!settings.open;
    const alreadyMember = await isMember(chatId, session.id);

    if (alreadyMember) return res.json({ chat: { id: chatId, name: chat.name, kind: chat.kind }, joined: true, existing: true });

    if (isOpen) {
      await supabase.from('team_chat_members').upsert({ chat_id: chatId, user_id: session.id, role: 'member', via: 'invite' }, { onConflict: 'chat_id,user_id', ignoreDuplicates: true });
      return res.json({ chat: { id: chatId, name: chat.name, kind: chat.kind }, joined: true });
    }

    // Closed: return chat info so client can show "request" UI
    res.json({ chat: { id: chatId, name: chat.name, kind: chat.kind }, joined: false, can_request: true });
  });

  // Export chat history as HTML (owner only, text messages only, no attachments)
  app.post('/kviz/api/team-chat/chats/:id/export', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    const chatId = req.params.id;
    const myRole = await getMemberRole(chatId, session.id);
    if (myRole !== 'owner') return res.status(403).json({ error: 'Только владелец может экспортировать переписку' });

    const { data: chat } = await supabase.from('team_chats').select('name, kind').eq('id', chatId).single();
    const { data: messages } = await supabase.from('team_messages')
      .select('id, sender_id, body, kind, created_at').eq('chat_id', chatId).eq('is_deleted', false)
      .order('created_at', { ascending: true }).limit(5000);

    const senderIds = [...new Set((messages ?? []).map((m: Row) => m.sender_id as string))];
    const { data: users } = await supabase.from('app_users').select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));

    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const rows = (messages ?? []).map((m: Row) => {
      const name = esc(userMap.get(m.sender_id as string) ?? 'Неизвестно');
      const time = new Date(m.created_at as string).toLocaleString('ru');
      const body = m.kind === 'text' ? esc((m.body as string) ?? '') : `[${m.kind}]`;
      return `<tr><td style="color:#888;white-space:nowrap;padding-right:12px">${time}</td><td style="font-weight:600;padding-right:12px">${name}</td><td>${body}</td></tr>`;
    }).join('');
    const html = `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${esc((chat as Row | null)?.name as string ?? chatId)}</title><style>body{font-family:sans-serif;font-size:13px}table{border-collapse:collapse;width:100%}td{padding:3px 8px;vertical-align:top}</style></head><body><h2>${esc((chat as Row | null)?.name as string ?? chatId)}</h2><p>Экспорт: ${new Date().toLocaleString('ru')}, пользователь: ${esc(session.display_name)}</p><table>${rows}</table></body></html>`;

    // Write to audit log
    try {
      const { writeAuditLog } = await import('../core/audit');
      await writeAuditLog({ actor: session.display_name, action: 'chat_export', entity_type: 'team_chats', entity_id: chatId, details: { chat_name: (chat as Row | null)?.name } });
    } catch {}

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="chat-${chatId}.html"`);
    res.send(html);
  });

  // ── Forward message to other chats ───────────────────────────────────────────
  app.post('/kviz/api/team-chat/forward', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql222())) return res.status(503).json({ error: 'SQL-222 не выполнен' });

    const { source_chat_id, message_id, target_chat_ids } = req.body as {
      source_chat_id?: string; message_id?: number; target_chat_ids?: string[];
    };
    if (!source_chat_id || !message_id || !Array.isArray(target_chat_ids) || !target_chat_ids.length) {
      return res.status(400).json({ error: 'source_chat_id, message_id, target_chat_ids обязательны' });
    }
    if (!(await isMember(source_chat_id, session.id))) return res.status(403).json({ error: 'Нет доступа к источнику' });

    const { data: srcMsg } = await supabase.from('team_messages')
      .select('id, kind, body, file_path, file_name, file_size, file_mime, is_deleted')
      .eq('id', message_id).eq('chat_id', source_chat_id).single();
    if (!srcMsg || (srcMsg as Row).is_deleted) return res.status(404).json({ error: 'Сообщение не найдено' });

    const sent: string[] = [];
    const userMap = await loadUserMap([session.id]);
    const rxMap = new Map<number | string, Record<string, { count: number; mine: boolean; names: string[] }>>();
    for (const targetId of target_chat_ids) {
      if (!(await isMember(targetId, session.id))) continue;
      const { data: fwdMsg } = await supabase.from('team_messages').insert({
        chat_id: targetId, sender_id: session.id,
        kind: (srcMsg as Row).kind as string, body: (srcMsg as Row).body ?? null,
        file_path: (srcMsg as Row).file_path ?? null, file_name: (srcMsg as Row).file_name ?? null,
        file_size: (srcMsg as Row).file_size ?? null, file_mime: (srcMsg as Row).file_mime ?? null,
        fwd_chat_id: source_chat_id, fwd_message_id: message_id, fwd_sender_name: session.display_name,
      }).select().single();
      if (!fwdMsg) continue;
      await supabase.from('team_chats').update({ updated_at: new Date().toISOString() }).eq('id', targetId);
      const msgOut = toMessage(fwdMsg as Row, userMap, rxMap, session.id);
      await emitChat(targetId, 'message', msgOut as unknown as Record<string, unknown>, { by: session.id });
      sent.push(targetId);
    }
    res.json({ ok: true, sent });
  });

  // ── Message readers ───────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/messages/:msgId/readers', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql222())) return res.status(503).json({ error: 'SQL-222 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const msgId = Number(req.params.msgId);
    const { data: members } = await supabase.from('team_chat_members')
      .select('user_id, last_read_id').eq('chat_id', req.params.id);
    const readerIds = (members ?? [])
      .filter((m: Row) => m.last_read_id != null && Number(m.last_read_id) >= msgId)
      .map((m: Row) => m.user_id as string);

    const { data: users } = readerIds.length
      ? await supabase.from('app_users').select('id, display_name').in('id', readerIds)
      : { data: [] };
    res.json({ readers: (users ?? []).map((u: Row) => ({ user_id: u.id, display_name: u.display_name })) });
  });

  // ── Message search ────────────────────────────────────────────────────────────
  app.get('/kviz/api/team-chat/chats/:id/search', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'auth' });
    if (!(await checkSql199())) return res.status(503).json({ error: 'SQL-199 не выполнен' });
    if (!(await isMember(req.params.id, session.id))) return res.status(403).json({ error: 'Нет доступа' });

    const q = (req.query.q as string | undefined)?.trim();
    if (!q || q.length < 2) return res.status(400).json({ error: 'Запрос слишком короткий' });

    const { data: found } = await supabase.from('team_messages')
      .select('id, sender_id, kind, body, created_at, is_deleted')
      .eq('chat_id', req.params.id).eq('is_deleted', false)
      .ilike('body', `%${q}%`)
      .order('id', { ascending: false }).limit(50);

    const senderIds = [...new Set((found ?? []).map((m: Row) => m.sender_id as string))];
    const { data: users } = await supabase.from('app_users').select('id, display_name').in('id', senderIds);
    const userMap = new Map((users ?? []).map((u: Row) => [u.id as string, u.display_name as string]));
    res.json({ messages: (found ?? []).map((m: Row) => ({ ...m, sender_name: userMap.get(m.sender_id as string) ?? 'Неизвестно' })) });
  });
}
