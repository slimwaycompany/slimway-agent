/**
 * Canonical types and pure transformations for team-chat.
 * No DB or Express imports — only plain data processing.
 */

export type ChatAction =
  | 'message' | 'edited' | 'deleted' | 'pinned' | 'reaction'
  | 'read' | 'typing' | 'poll' | 'comment' | 'chat' | 'members' | 'removed';

export interface ChatItem {
  id: string;
  kind: 'dm' | 'group' | 'channel' | 'notes';
  display_name: string;
  description: string | null;
  photo_url: string | null;
  partner_id: string | null;
  role: 'owner' | 'admin' | 'member';
  rights: Record<string, boolean>;
  settings: Record<string, unknown>;
  audience: 'all' | 'units' | 'members';
  is_pinned: boolean;
  is_archived: boolean;
  is_muted: boolean;
  muted_until: string | null;
  unread: number;
  marked_unread: boolean;
  mentions: number;
  member_count: number;
  last_read_id: number;
  others_read_id: number;
  updated_at: string;
  last_message: {
    id: number;
    kind: string;
    body: string | null;
    file_name: string | null;
    sender_id: string | null;
    sender_name: string;
    created_at: string;
  } | null;
}

export interface Message {
  id: number;
  chat_id: string;
  sender_id: string;
  sender_name: string;
  sender_photo_url: string | null;
  sender_position: string | null;
  kind: string;
  body: string | null;
  reply_to: number | null;
  reply_to_body?: string | null;
  reply_to_sender?: string | null;
  fwd_chat_id: string | null;
  fwd_message_id: number | null;
  fwd_sender_name: string | null;
  file_path: string | null;
  file_name: string | null;
  file_size: number | null;
  file_mime: string | null;
  duration_sec: number | null;
  is_edited: boolean;
  is_deleted: boolean;
  is_pinned: boolean;
  is_silent: boolean;
  created_at: string;
  edited_at: string | null;
  client_key: string | null;
  mentions: string[];
  reactions: Record<string, { count: number; mine: boolean; names: string[] }>;
  poll?: unknown;
  comment_of?: number | null;
  topic_id?: string | null;
  comment_count?: number;
}

export type UserInfo = {
  display_name: string;
  photo_url: string | null;
  position: string | null;
};

type Row = Record<string, unknown>;

export function toChatItem(row: Row, userMap: Map<string, UserInfo>): ChatItem {
  const kind = row.kind as ChatItem['kind'];
  const partnerId = (row.partner_id as string | null) ?? null;

  let display_name: string;
  if (kind === 'notes') {
    display_name = 'Заметки';
  } else if (kind === 'dm' && partnerId) {
    display_name = userMap.get(partnerId)?.display_name ?? (row.name as string | null) ?? 'Собеседник';
  } else {
    display_name = (row.name as string | null) || 'Без названия';
  }

  const photo_url = kind === 'dm' && partnerId
    ? (userMap.get(partnerId)?.photo_url ?? null)
    : null;

  const rawUnread = (row.unread as number) ?? 0;
  const marked_unread = !!(row.marked_unread);
  const unread = marked_unread && rawUnread === 0 ? 1 : rawUnread;

  const lastId = row.last_id != null ? Number(row.last_id) : null;
  const lastSenderId = (row.last_sender_id as string | null) ?? null;
  const last_message = lastId != null ? {
    id: lastId,
    kind: (row.last_kind as string) || 'text',
    body: (row.last_body as string | null) ?? null,
    file_name: (row.last_file_name as string | null) ?? null,
    sender_id: lastSenderId,
    sender_name: lastSenderId
      ? (userMap.get(lastSenderId)?.display_name ?? 'Неизвестно')
      : 'Неизвестно',
    created_at: (row.last_at as string) || new Date().toISOString(),
  } : null;

  return {
    id: row.chat_id as string,
    kind,
    display_name,
    description: (row.description as string | null) ?? null,
    photo_url,
    partner_id: partnerId,
    role: (row.role as ChatItem['role']) ?? 'member',
    rights: (row.rights as Record<string, boolean>) ?? {},
    settings: (row.settings as Record<string, unknown>) ?? {},
    audience: (row.audience as ChatItem['audience']) ?? 'members',
    is_pinned: !!(row.is_pinned),
    is_archived: !!(row.is_archived),
    is_muted: !!(row.is_muted),
    muted_until: (row.muted_until as string | null) ?? null,
    unread,
    marked_unread,
    mentions: (row.mentions as number) ?? 0,
    member_count: (row.member_count as number) ?? 0,
    last_read_id: (row.last_read_id as number) ?? 0,
    others_read_id: (row.others_read_id as number) ?? 0,
    updated_at: (row.last_at as string) || (row.updated_at as string) || new Date().toISOString(),
    last_message,
  };
}

export function toMessage(
  row: Row,
  userMap: Map<string, UserInfo>,
  reactionsMap: Map<number | string, Record<string, { count: number; mine: boolean; names: string[] }>>,
  myUserId: string,
): Message {
  const msgId = Number(row.id);
  const senderId = (row.sender_id as string) ?? '';
  const senderInfo = userMap.get(senderId);
  const isDeleted = !!(row.is_deleted);

  return {
    id: msgId,
    chat_id: row.chat_id as string,
    sender_id: senderId,
    sender_name: senderInfo?.display_name ?? (row.sender_name as string | null) ?? 'Неизвестно',
    sender_photo_url: senderInfo?.photo_url ?? null,
    sender_position: senderInfo?.position ?? null,
    kind: row.kind as string,
    body: isDeleted ? null : (row.body as string | null) ?? null,
    reply_to: row.reply_to != null ? Number(row.reply_to) : null,
    reply_to_body: (row.reply_to_body as string | null | undefined),
    reply_to_sender: (row.reply_to_sender as string | null | undefined),
    fwd_chat_id: (row.fwd_chat_id as string | null) ?? null,
    fwd_message_id: row.fwd_message_id != null ? Number(row.fwd_message_id) : null,
    fwd_sender_name: (row.fwd_sender_name as string | null) ?? null,
    file_path: isDeleted ? null : (row.file_path as string | null) ?? null,
    file_name: isDeleted ? null : (row.file_name as string | null) ?? null,
    file_size: (row.file_size as number | null) ?? null,
    file_mime: (row.file_mime as string | null) ?? null,
    duration_sec: (row.duration_sec as number | null) ?? null,
    is_edited: !!(row.is_edited),
    is_deleted: isDeleted,
    is_pinned: !!(row.is_pinned),
    is_silent: !!(row.is_silent),
    created_at: row.created_at as string,
    edited_at: (row.edited_at as string | null) ?? null,
    client_key: (row.client_key as string | null) ?? null,
    mentions: (row.mentions as string[] | null) ?? [],
    reactions: reactionsMap.get(msgId) ?? {},
    poll: row.poll as unknown,
    comment_of: row.comment_of != null ? Number(row.comment_of) : null,
    topic_id: (row.topic_id as string | null) ?? null,
    comment_count: (row.comment_count as number | null) ?? undefined,
  };
}
