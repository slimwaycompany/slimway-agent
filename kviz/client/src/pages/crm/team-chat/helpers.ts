// Shared types, helpers and small components for team-chat

export type ChatKind = 'dm' | 'group' | 'channel' | 'notes';
export type MsgKind  = 'text' | 'image' | 'file' | 'voice' | 'system' | 'poll';
export type MemberRole = 'owner' | 'admin' | 'member';

export interface ChatItem {
  id: string;
  kind: ChatKind;
  display_name: string;
  description: string | null;
  photo_url: string | null;
  partner_id: string | null;
  role: MemberRole;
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

export interface PollVoteCount { option_no: number; count: number; voters: string[]; }

export interface Poll {
  question: string;
  options: string[];
  is_multiple: boolean;
  is_anonymous: boolean;
  closed_at: string | null;
  my_votes: number[];
  vote_counts: PollVoteCount[];
  total_votes: number;
}

export interface Topic {
  id: string; chat_id?: string; name: string; sort: number; is_closed: boolean; unread?: number;
}

export interface ScheduledMsg {
  id: string; chat_id: string; sender_id: string;
  payload: { body?: string; kind: string; file_path?: string; file_name?: string; file_size?: number; file_mime?: string; reply_to?: string | number };
  send_at: string; status: 'waiting' | 'sending' | 'sent' | 'failed' | 'cancelled'; error: string | null;
}

export interface Message {
  id: number;
  chat_id: string;
  sender_id: string;
  sender_name: string;
  sender_photo_url: string | null;
  sender_position: string | null;
  kind: MsgKind;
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
  poll?: Poll;
  comment_of?: number | null;
  topic_id?: string | null;
  comment_count?: number;
}

export interface Member { user_id: string; display_name: string; role: MemberRole; status_text?: string | null; last_seen_at?: string | null; }

export async function apiFetch(url: string, opts?: RequestInit) {
  const r = await fetch(url, { credentials: 'include', ...opts });
  const data = await r.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: r.ok, status: r.status, data };
}

export function fmtTime(iso: string): string {
  const d = new Date(iso), now = new Date(), diff = now.getTime() - d.getTime();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера';
  if (diff < 7 * 86_400_000) return d.toLocaleDateString('ru', { weekday: 'short' });
  return d.toLocaleDateString('ru', { day: '2-digit', month: '2-digit' });
}

/** Всегда возвращает ЧЧ:ММ — для времени внутри сообщения */
export function fmtMsgTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(iso: string): string {
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Сегодня';
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера';
  return d.toLocaleDateString('ru', { day: 'numeric', month: 'long' });
}

const AVATAR_COLORS = ['#087078','#263cd9','#9b59b6','#e67e22','#2980b9','#27ae60','#c0392b','#16a085'];

export function nameToColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function nameInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

const ONLINE_MS = 5 * 60 * 1000;

export function isOnlineAt(lastSeenAt: string | null | undefined): boolean {
  if (!lastSeenAt) return false;
  return Date.now() - new Date(lastSeenAt).getTime() < ONLINE_MS;
}

export function presenceText(lastSeenAt: string | null | undefined): string {
  if (!lastSeenAt) return '';
  if (isOnlineAt(lastSeenAt)) return 'в сети';
  const d = new Date(lastSeenAt);
  return 'был в ' + d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
}

// Signed URL cache for file/image/voice messages
const urlCache = new Map<string, { url: string; exp: number }>();

export async function getSignedUrl(chatId: string, filePath: string): Promise<string | null> {
  const key = `${chatId}/${filePath}`;
  const cached = urlCache.get(key);
  if (cached && cached.exp > Date.now()) return cached.url;
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const r = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/files/${encodedPath}`);
  if (!r.ok) return null;
  const url = r.data.url as string;
  urlCache.set(key, { url, exp: Date.now() + 550_000 });
  return url;
}
