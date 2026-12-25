import { useState, useEffect, useRef, useCallback, useContext } from 'react';
import { PermContext } from '../../lib/permContext';
import { getCurrentUser } from '../../lib/currentUser';
import { showConfirm } from '../../lib/confirm';
import { toast } from '../../lib/toast';
import { Tip } from '../../components/Tip';
import { DocLinkText } from '../../components/DocLinkChip';

// ── Types ─────────────────────────────────────────────────────────────────────

type ChatKind = 'dm' | 'group' | 'channel' | 'notes';
type MsgKind  = 'text' | 'image' | 'file' | 'voice' | 'system';
type MemberRole = 'owner' | 'admin' | 'member';

interface ChatItem {
  id: string;
  kind: ChatKind;
  display_name: string | null;
  is_pinned: boolean;
  unread: number;
  last_message: { body: string | null; kind: MsgKind; sender_name: string; created_at: string } | null;
  updated_at: string;
  role: MemberRole;
  member_count: number;
}

interface Message {
  id: string;
  chat_id: string;
  sender_id: string;
  sender_name: string;
  kind: MsgKind;
  body: string | null;
  reply_to: string | null;
  reply_to_body?: string | null;
  reply_to_sender?: string | null;
  forwarded_from: string | null;
  file_path: string | null;
  file_name: string | null;
  file_size: number | null;
  file_mime: string | null;
  is_edited: boolean;
  is_deleted: boolean;
  is_pinned: boolean;
  created_at: string;
  edited_at: string | null;
}

interface Member { user_id: string; display_name: string; role: MemberRole; }
interface AppUser { id: string; display_name: string; }

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return 'только что';
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + ' мин';
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  if (diff < 7 * 86_400_000) return d.toLocaleDateString('ru', { weekday: 'short' });
  return d.toLocaleDateString('ru', { day: '2-digit', month: '2-digit' });
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('ru', { day: '2-digit', month: 'long', year: 'numeric' });
}

const AVATAR_COLORS = ['#087078','#263cd9','#9b59b6','#e67e22','#2980b9','#27ae60','#c0392b','#16a085'];

function nameToColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function nameInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function ChatAvatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <div style={{ width: size, height: size, borderRadius: '50%', background: nameToColor(name),
      flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: size * 0.38, fontWeight: 700, color: '#fff', userSelect: 'none' }}>
      {nameInitials(name)}
    </div>
  );
}

async function apiFetch(url: string, opts?: RequestInit) {
  const r = await fetch(url, { credentials: 'include', ...opts });
  const data = await r.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: r.ok, status: r.status, data };
}

// ── Signed URL cache ──────────────────────────────────────────────────────────

const urlCache = new Map<string, { url: string; exp: number }>();
async function getSignedUrl(chatId: string, filePath: string): Promise<string | null> {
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

// ── SignedMedia component ─────────────────────────────────────────────────────

function SignedMedia({ chatId, filePath, mime, fileName, onImageClick }: {
  chatId: string; filePath: string; mime: string | null;
  fileName: string | null; onImageClick?: (url: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const isImg = mime?.startsWith('image/') ?? false;
  const isAudio = mime?.startsWith('audio/') ?? false;

  useEffect(() => {
    getSignedUrl(chatId, filePath).then(u => { if (u) setUrl(u); else setErr(true); });
  }, [chatId, filePath]);

  if (err) return <span style={{ color: 'var(--text-2)', fontSize: 13 }}>Файл недоступен</span>;
  if (!url) return <span style={{ color: 'var(--text-2)', fontSize: 12 }}>Загрузка…</span>;
  if (isAudio) return <audio controls src={url} style={{ display: 'block', maxWidth: 260, marginTop: 4 }} />;
  if (isImg) return (
    <img src={url} alt={fileName ?? 'фото'}
      style={{ maxWidth: '100%', maxHeight: 300, borderRadius: 8, cursor: 'zoom-in', display: 'block', marginTop: 4 }}
      onClick={() => onImageClick?.(url)} />
  );
  return (
    <a href={url} download={fileName ?? true as unknown as string} target="_blank" rel="noreferrer"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--accent)',
        textDecoration: 'none', fontSize: 13, marginTop: 4 }}>
      📎 {fileName ?? 'Файл'}
    </a>
  );
}

// ── Voice recorder hook ───────────────────────────────────────────────────────

function useVoiceRecorder(onDone: (blob: Blob) => void) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const mrRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval>>();

  const stopRec = useCallback(() => {
    clearInterval(timerRef.current);
    if (mrRef.current && mrRef.current.state !== 'inactive') mrRef.current.stop();
    setRecording(false);
  }, []);

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const supported = MediaRecorder.isTypeSupported('audio/webm;codecs=opus');
      const mr = new MediaRecorder(stream, supported ? { mimeType: 'audio/webm;codecs=opus' } : {});
      chunksRef.current = [];
      mr.ondataavailable = e => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      mr.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        onDone(new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' }));
      };
      mr.start(200);
      mrRef.current = mr;
      startRef.current = Date.now();
      setRecording(true);
      setSeconds(0);
      timerRef.current = setInterval(() => {
        const s = Math.round((Date.now() - startRef.current) / 1000);
        setSeconds(s);
        if (s >= 180) stopRec();
      }, 1000);
    } catch {
      void showConfirm('Нет доступа к микрофону', { okText: 'ОК' });
    }
  }, [onDone, stopRec]);

  const cancel = useCallback(() => {
    clearInterval(timerRef.current);
    if (mrRef.current && mrRef.current.state !== 'inactive') {
      mrRef.current.ondataavailable = null;
      mrRef.current.onstop = null;
      mrRef.current.stop();
    }
    setRecording(false);
  }, []);

  return { recording, seconds, start, stop: stopRec, cancel };
}

// ── MessageBubble ─────────────────────────────────────────────────────────────

function MessageBubble({ msg, isMine, chatId, myRole, showName, onReply, onEdit, onDelete, onPin, onForward, onImageClick }: {
  msg: Message; isMine: boolean; chatId: string; myRole: MemberRole; showName: boolean;
  onReply: (m: Message) => void;
  onEdit: (m: Message) => void;
  onDelete: (id: string) => void;
  onPin: (m: Message) => void;
  onForward: (m: Message) => void;
  onImageClick: (url: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const canDelete = isMine || myRole === 'admin' || myRole === 'owner';
  const canEdit = isMine && msg.kind === 'text' && !msg.is_deleted;

  useEffect(() => {
    if (!menuOpen) return;
    function close(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  if (msg.kind === 'system') return (
    <div style={{ textAlign: 'center', margin: '6px 0' }}>
      <span style={{ background: 'var(--border)', color: 'var(--text-2)', borderRadius: 12, padding: '3px 12px', fontSize: 12 }}>
        {msg.body}
      </span>
    </div>
  );

  return (
    <div style={{ display: 'flex', justifyContent: isMine ? 'flex-end' : 'flex-start', marginBottom: 2, padding: '1px 12px', gap: 6, alignItems: 'flex-end' }}>
      {!isMine && <ChatAvatar name={msg.sender_name} size={28} />}
      <div style={{ position: 'relative', maxWidth: '70%' }}>
        <div
          onContextMenu={e => { e.preventDefault(); setMenuOpen(true); }}
          style={{
            background: isMine ? 'var(--accent)' : 'var(--surface)',
            border: isMine ? 'none' : '1px solid var(--border)',
            borderRadius: isMine ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
            padding: '8px 12px',
          }}>
          {!isMine && showName && <div style={{ fontSize: 11, fontWeight: 700, color: nameToColor(msg.sender_name), marginBottom: 3 }}>{msg.sender_name}</div>}
          {msg.is_deleted
            ? <span style={{ fontStyle: 'italic', color: 'var(--text-2)', fontSize: 13 }}>Сообщение удалено</span>
            : <>
                {msg.reply_to_body != null && (
                  <div style={{ borderLeft: '2px solid var(--accent)', paddingLeft: 8, marginBottom: 6, opacity: .75, overflow: 'hidden' }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: isMine ? 'rgba(255,255,255,.85)' : 'var(--accent)', marginBottom: 1 }}>{msg.reply_to_sender}</div>
                    <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: isMine ? 'rgba(255,255,255,.75)' : 'var(--text-2)' }}>{msg.reply_to_body}</div>
                  </div>
                )}
                {msg.kind === 'text' && (
                  <div style={{ fontSize: 14, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: isMine ? '#fff' : 'var(--text)' }}>
                    <DocLinkText text={msg.body ?? ''} />
                  </div>
                )}
                {(msg.kind === 'image' || msg.kind === 'file' || msg.kind === 'voice') && msg.file_path && (
                  <SignedMedia chatId={chatId} filePath={msg.file_path} mime={msg.file_mime} fileName={msg.file_name} onImageClick={onImageClick} />
                )}
                {msg.body && msg.kind !== 'text' && (
                  <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 4 }}>{msg.body}</div>
                )}
              </>
          }
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3, justifyContent: 'flex-end' }}>
            {msg.is_edited && <span style={{ fontSize: 10, color: isMine ? 'rgba(255,255,255,.7)' : 'var(--text-2)' }}>изм.</span>}
            {msg.is_pinned && <span style={{ fontSize: 10 }}>📌</span>}
            <span style={{ fontSize: 10, color: isMine ? 'rgba(255,255,255,.7)' : 'var(--text-2)' }}>{fmtTime(msg.created_at)}</span>
          </div>
        </div>
        {menuOpen && (
          <div ref={menuRef} style={{
            position: 'absolute', [isMine ? 'right' : 'left']: 0, bottom: '100%',
            background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10,
            boxShadow: '0 4px 20px rgba(0,0,0,.18)', zIndex: 10, minWidth: 160, overflow: 'hidden',
          }}>
            {!msg.is_deleted && <>
              <CtxBtn onClick={() => { setMenuOpen(false); onReply(msg); }}>Ответить</CtxBtn>
              <CtxBtn onClick={() => { setMenuOpen(false); onForward(msg); }}>Переслать</CtxBtn>
              <Tip id="team-chat.pin-msg">
                <CtxBtn onClick={() => { setMenuOpen(false); onPin(msg); }}>{msg.is_pinned ? 'Открепить' : 'Закрепить'}</CtxBtn>
              </Tip>
              {canEdit && <CtxBtn onClick={() => { setMenuOpen(false); onEdit(msg); }}>Редактировать</CtxBtn>}
              {canDelete && <CtxBtn onClick={() => { setMenuOpen(false); onDelete(msg.id); }} danger>Удалить</CtxBtn>}
            </>}
            {(msg.is_deleted || !canDelete) && <CtxBtn onClick={() => setMenuOpen(false)}>Закрыть</CtxBtn>}
          </div>
        )}
      </div>
    </div>
  );
}

function CtxBtn({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} style={{
      display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px',
      background: 'none', border: 'none', borderBottom: '1px solid var(--border)',
      cursor: 'pointer', fontSize: 13, color: danger ? 'var(--error, #ef4444)' : 'var(--text)',
    }}>{children}</button>
  );
}

// ── Create chat modal ─────────────────────────────────────────────────────────

function CreateChatModal({ onClose, onCreated }: { onClose: () => void; onCreated: (chat: ChatItem) => void }) {
  const [kind, setKind] = useState<ChatKind>('dm');
  const [name, setName] = useState('');
  const [users, setUsers] = useState<AppUser[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [userSearch, setUserSearch] = useState('');

  useEffect(() => {
    apiFetch('/kviz/api/team-chat/users')
      .then(({ data }) => setUsers((data.users as AppUser[]) ?? []))
      .catch(() => {});
  }, []);

  const filtered = users.filter(u => !userSearch || u.display_name.toLowerCase().includes(userSearch.toLowerCase()));

  async function create() {
    setError('');
    if (kind === 'dm' && selected.length !== 1) { setError('Выберите одного человека'); return; }
    if ((kind === 'group' || kind === 'channel') && !name.trim()) { setError('Укажите название'); return; }
    setLoading(true);
    const { ok, data } = await apiFetch('/kviz/api/team-chat/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, name: name.trim() || undefined, member_ids: selected }),
    });
    setLoading(false);
    if (!ok) { setError((data.error as string) ?? 'Ошибка'); return; }
    onCreated(data.chat as ChatItem);
    onClose();
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9300,
      display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: 'min(440px,96vw)',
        maxHeight: '80dvh', overflow: 'auto', boxShadow: '0 8px 40px rgba(0,0,0,.3)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '14px 16px 10px',
          borderBottom: '1px solid var(--border)', gap: 8, flexShrink: 0 }}>
          <span style={{ flex: 1, fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>Новый чат</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: '2px 6px' }}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['dm', 'group', 'channel', 'notes'] as ChatKind[]).map(k => (
              <button key={k} onClick={() => setKind(k)}
                style={{ padding: '5px 12px', borderRadius: 20, border: '1px solid var(--border)',
                  background: kind === k ? 'var(--accent)' : 'var(--surface)',
                  color: kind === k ? '#fff' : 'var(--text)', cursor: 'pointer', fontSize: 13 }}>
                {k === 'dm' ? 'Личное' : k === 'group' ? 'Группа' : k === 'channel' ? 'Канал' : 'Заметки'}
              </button>
            ))}
          </div>
          {kind === 'notes' && (
            <p style={{ fontSize: 14, color: 'var(--text-2)', margin: 0 }}>Личные заметки — только вы видите эти записи.</p>
          )}
          {(kind === 'group' || kind === 'channel') && (
            <input value={name} onChange={e => setName(e.target.value)} placeholder="Название"
              style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)',
                background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none' }} />
          )}
          {kind !== 'notes' && (
            <>
              <input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="Поиск сотрудников"
                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)',
                  background: 'var(--surface)', color: 'var(--text)', fontSize: 16, outline: 'none' }} />
              <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {filtered.map(u => {
                  const sel = selected.includes(u.id);
                  return (
                    <button key={u.id} onClick={() => {
                      if (kind === 'dm') { setSelected([u.id]); return; }
                      setSelected(s => sel ? s.filter(x => x !== u.id) : [...s, u.id]);
                    }}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
                        background: sel ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'none',
                        border: '1px solid ' + (sel ? 'var(--accent)' : 'transparent'),
                        borderRadius: 8, cursor: 'pointer', textAlign: 'left', color: 'var(--text)', fontSize: 14 }}>
                      <span style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--border)',
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 14, flexShrink: 0 }}>
                        {u.display_name[0]?.toUpperCase()}
                      </span>
                      {u.display_name}
                      {sel && <span style={{ marginLeft: 'auto', color: 'var(--accent)' }}>✓</span>}
                    </button>
                  );
                })}
                {!filtered.length && <p style={{ color: 'var(--text-2)', fontSize: 13, padding: '8px 10px' }}>Нет сотрудников</p>}
              </div>
            </>
          )}
          {error && <p style={{ color: 'var(--error, #ef4444)', fontSize: 13, margin: 0 }}>{error}</p>}
          <button onClick={create} disabled={loading}
            style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
              padding: '10px 0', fontSize: 15, fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? .6 : 1 }}>
            {loading ? 'Создаём…' : 'Создать'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Members panel ─────────────────────────────────────────────────────────────

function MembersPanel({ chatId, myRole, onClose }: { chatId: string; myRole: MemberRole; onClose: () => void }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [addIds, setAddIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chatId}`).then(({ data }) => {
      setMembers((data.members as Member[]) ?? []);
    });
  }, [chatId]);

  useEffect(() => {
    reload();
    apiFetch('/kviz/api/team-chat/users').then(({ data }) => setUsers((data.users as AppUser[]) ?? []));
  }, [reload]);

  const memberIds = members.map(m => m.user_id);
  const nonMembers = users.filter(u => !memberIds.includes(u.id));
  const canManage = myRole === 'owner' || myRole === 'admin';

  async function addMembers() {
    if (!addIds.length) return;
    setLoading(true);
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_ids: addIds }),
    });
    setAddIds([]);
    reload();
    setLoading(false);
  }

  async function removeMember(userId: string) {
    const ok = await showConfirm('Удалить участника из чата?', { okText: 'Удалить', danger: true });
    if (!ok) return;
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/members/${userId}`, { method: 'DELETE' });
    reload();
  }

  return (
    <div style={{ position: 'absolute', inset: 0, background: 'var(--surface)', zIndex: 5,
      display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: 2 }}>←</button>
        <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Участники ({members.length})</span>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {members.map(m => (
          <div key={m.user_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8 }}>
            <span style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--border)',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700 }}>
              {m.display_name[0]?.toUpperCase()}
            </span>
            <span style={{ flex: 1, fontSize: 14, color: 'var(--text)' }}>{m.display_name}</span>
            <span style={{ fontSize: 11, color: 'var(--text-2)' }}>
              {m.role === 'owner' ? 'Владелец' : m.role === 'admin' ? 'Адм.' : 'Участник'}
            </span>
            {canManage && m.role !== 'owner' && (
              <button onClick={() => removeMember(m.user_id)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--error, #ef4444)', fontSize: 13, padding: '2px 6px' }}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>
      {canManage && nonMembers.length > 0 && (
        <div style={{ padding: 12, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Добавить участников</div>
          <div style={{ maxHeight: 120, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
            {nonMembers.map(u => {
              const sel = addIds.includes(u.id);
              return (
                <button key={u.id} onClick={() => setAddIds(s => sel ? s.filter(x => x !== u.id) : [...s, u.id])}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px',
                    background: sel ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'none',
                    border: 'none', borderRadius: 6, cursor: 'pointer', textAlign: 'left', color: 'var(--text)', fontSize: 13 }}>
                  {sel && <span style={{ color: 'var(--accent)' }}>✓</span>}
                  {u.display_name}
                </button>
              );
            })}
          </div>
          <button onClick={addMembers} disabled={!addIds.length || loading}
            style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8,
              padding: '7px 0', fontSize: 13, cursor: 'pointer', opacity: loading ? .6 : 1 }}>
            Добавить
          </button>
        </div>
      )}
    </div>
  );
}

// ── Chat settings panel ───────────────────────────────────────────────────────

type Audience = 'all' | 'units' | 'members';

function SettingsPanel({ chatId, myRole, onClose, onUpdated }: {
  chatId: string; myRole: MemberRole; onClose: () => void; onUpdated: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [audience, setAudience] = useState<Audience>('all');
  const [hasSql206, setHasSql206] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chatId}/settings`).then(({ ok, data }) => {
      if (ok) {
        const chat = data.chat as Record<string, unknown>;
        setName((chat.name as string) ?? '');
        if (data.sql206 && chat.audience != null) { setAudience(chat.audience as Audience); setHasSql206(true); }
      }
      setLoading(false);
    });
  }, [chatId]);

  async function save() {
    setSaving(true); setError('');
    const body: Record<string, unknown> = { name: name.trim() };
    if (hasSql206) body.audience = audience;
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    setSaving(false);
    if (!ok) { setError((data.error as string) ?? 'Ошибка'); return; }
    onUpdated(name.trim());
    onClose();
  }

  const canEdit = myRole === 'owner' || myRole === 'admin';

  return (
    <div style={{ position: 'absolute', inset: 0, background: 'var(--surface)', zIndex: 5,
      display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: 2 }}>←</button>
        <Tip id="team-chat.settings"><span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Настройки чата</span></Tip>
      </div>
      {loading ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Название</div>
            <input value={name} onChange={e => setName(e.target.value)} disabled={!canEdit}
              style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)',
                background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none',
                boxSizing: 'border-box', opacity: canEdit ? 1 : .6 }} />
          </div>
          {hasSql206 && (
            <div>
              <Tip id="team-chat.audience">
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Кто видит чат</div>
              </Tip>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {(['all', 'units', 'members'] as Audience[]).map(a => (
                  <label key={a} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: canEdit ? 'pointer' : 'default',
                    padding: '8px 10px', borderRadius: 8, border: '1px solid ' + (audience === a ? 'var(--accent)' : 'var(--border)'),
                    background: audience === a ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent' }}>
                    <input type="radio" name="audience" value={a} checked={audience === a}
                      disabled={!canEdit} onChange={() => setAudience(a)}
                      style={{ accentColor: 'var(--accent)' }} />
                    <span style={{ fontSize: 14, color: 'var(--text)' }}>
                      {a === 'all' ? 'Все сотрудники' : a === 'units' ? 'По подразделениям' : 'Только участники'}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
          {error && <p style={{ color: 'var(--error, #ef4444)', fontSize: 13, margin: 0 }}>{error}</p>}
          {canEdit && (
            <button onClick={save} disabled={saving}
              style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
                padding: '10px 0', fontSize: 14, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? .6 : 1 }}>
              {saving ? 'Сохраняем…' : 'Сохранить'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Main TeamChatWindow component ─────────────────────────────────────────────

interface Props { open: boolean; onClose: () => void; initialPartnerId?: string | null; page?: boolean; }

export default function TeamChatWindow({ open, onClose, initialPartnerId, page }: Props) {
  const { userId: ctxUserId } = useContext(PermContext);
  const userId = ctxUserId || getCurrentUser();
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [sqlMissing, setSqlMissing] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [inputText, setInputText] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editMsg, setEditMsg] = useState<Message | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [typingText, setTypingText] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingVoice, setPendingVoice] = useState<Blob | null>(null);
  const [pendingVoiceUrl, setPendingVoiceUrl] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'list' | 'chat'>('list');

  const msgsEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const typingSignalRef = useRef<ReturnType<typeof setTimeout>>();
  const typingDisplayRef = useRef<ReturnType<typeof setTimeout>>();

  const selectedChat = chats.find(c => c.id === selectedId) ?? null;
  const myRole: MemberRole = selectedChat?.role ?? 'member';

  const isPhone = typeof window !== 'undefined' && window.innerWidth <= 640;
  const showList = !isPhone || mobileView === 'list';
  const showChat = !isPhone || mobileView === 'chat';
  const canSend = myRole === 'owner' || myRole === 'admin' || selectedChat?.kind !== 'channel';

  // ── Load chats ──────────────────────────────────────────────────────────────

  const loadChats = useCallback(async () => {
    setLoadingChats(true);
    const { ok, data } = await apiFetch('/kviz/api/team-chat/chats');
    setLoadingChats(false);
    if (!ok) {
      if ((data as { sql?: boolean }).sql === false) setSqlMissing(true);
      return;
    }
    setChats((data.chats as ChatItem[]) ?? []);
  }, []);

  useEffect(() => { if (open || page) loadChats(); }, [open, page, loadChats]);

  // Create or open existing DM with a partner
  async function createDm(pid: string) {
    const { ok, data } = await apiFetch('/kviz/api/team-chat/chats', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'dm', member_ids: [pid] }),
    });
    if (ok && data.chat) {
      const chat = data.chat as ChatItem;
      setChats(cs => cs.find(c => c.id === chat.id) ? cs : [chat, ...cs]);
      setSelectedId(chat.id);
      if (isPhone) setMobileView('chat');
    }
  }

  // Auto-open DM from initialPartnerId prop (modal mode)
  useEffect(() => {
    if (!open || !initialPartnerId || loadingChats) return;
    void createDm(initialPartnerId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialPartnerId, loadingChats]);

  // Auto-open DM from sw-chat-open postMessage (page mode)
  useEffect(() => {
    if (!page) return;
    function onMsg(e: MessageEvent) {
      if (e.data?.type === 'sw-chat-open' && e.data.partner_id) void createDm(e.data.partner_id as string);
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // ── Load messages ───────────────────────────────────────────────────────────

  const loadMessages = useCallback(async (chatId: string, before?: string) => {
    setLoadingMsgs(true);
    const url = before
      ? `/kviz/api/team-chat/chats/${chatId}/messages?before=${encodeURIComponent(before)}`
      : `/kviz/api/team-chat/chats/${chatId}/messages`;
    const { ok, data } = await apiFetch(url);
    setLoadingMsgs(false);
    if (!ok) return;
    const msgs = (data.messages as Message[]) ?? [];
    if (before) {
      setMessages(prev => [...msgs, ...prev]);
    } else {
      setMessages(msgs);
      setHasMore(msgs.length >= 50);
      setTimeout(() => msgsEndRef.current?.scrollIntoView({ behavior: 'instant' as ScrollBehavior }), 50);
    }
    setHasMore(msgs.length >= 50);
  }, []);

  useEffect(() => {
    if (selectedId) {
      setMessages([]);
      setReplyTo(null);
      setEditMsg(null);
      loadMessages(selectedId);
      markRead(selectedId);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, loadMessages]);

  async function markRead(chatId: string) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/read`, { method: 'POST' });
    setChats(cs => cs.map(c => c.id === chatId ? { ...c, unread: 0 } : c));
  }

  // ── SSE live updates ────────────────────────────────────────────────────────

  useEffect(() => {
    if (!open && !page) return;
    function onMsg(e: MessageEvent) {
      if (!e.data || e.data.type !== 'live' || e.data.topic !== 'team-chat') return;
      const action = e.data.action as string | undefined;
      const chatId = e.data.id as string | undefined;
      const data = e.data.data as Record<string, unknown> | undefined;
      if (action === 'typing') {
        if (chatId === selectedId) {
          const name = (data?.name as string) || '';
          setTypingText(name ? name + ' печатает…' : 'печатает…');
          clearTimeout(typingDisplayRef.current);
          typingDisplayRef.current = setTimeout(() => setTypingText(''), 5000);
        }
      } else if (action === 'message' && data) {
        if (chatId === selectedId && data.id) {
          setMessages(prev => prev.find(m => String(m.id) === String(data.id)) ? prev : [...prev, data as unknown as Message]);
          setTimeout(() => msgsEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
          markRead(chatId);
        }
        loadChats();
      } else if (action === 'edit' && data && chatId === selectedId) {
        setMessages(prev => prev.map(m => String(m.id) === String(data.id) ? { ...m, ...(data as Partial<Message>) } : m));
      } else if (action === 'delete' && data && chatId === selectedId) {
        setMessages(prev => prev.map(m => String(m.id) === String(data.id) ? { ...m, is_deleted: true, body: null } : m));
      } else {
        loadChats();
        if (selectedId) loadMessages(selectedId);
      }
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [open, page, selectedId, loadChats, loadMessages]);

  // ── Typing signal ───────────────────────────────────────────────────────────

  function onInputChange(val: string) {
    setInputText(val);
    if (!selectedId || editMsg) return;
    clearTimeout(typingSignalRef.current);
    typingSignalRef.current = setTimeout(() => {
      apiFetch(`/kviz/api/team-chat/chats/${selectedId}/typing`, { method: 'POST' }).catch(() => {});
    }, 400);
  }

  // ── Send ────────────────────────────────────────────────────────────────────

  async function sendMessage() {
    if (!selectedId || sending) return;
    const text = inputText.trim();
    if (editMsg) {
      if (!text) return;
      setSending(true);
      await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${editMsg.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: text }),
      });
      setSending(false);
      setEditMsg(null);
      setInputText('');
      loadMessages(selectedId);
      return;
    }
    if (!text && !pendingVoice) return;
    setSending(true);
    if (pendingVoice) {
      await uploadAndSend(selectedId, pendingVoice, 'voice.webm', pendingVoice.type || 'audio/webm');
      if (pendingVoiceUrl) URL.revokeObjectURL(pendingVoiceUrl);
      setPendingVoice(null);
      setPendingVoiceUrl(null);
    }
    if (text) {
      await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: text, kind: 'text', reply_to: replyTo?.id ?? undefined }),
      });
    }
    setSending(false);
    setInputText('');
    setReplyTo(null);
    if (textareaRef.current) { textareaRef.current.style.height = 'auto'; }
    loadMessages(selectedId);
    markRead(selectedId);
  }

  async function uploadAndSend(chatId: string, file: Blob | File, name: string, mime: string) {
    const fd = new FormData();
    fd.append('file', new File([file], name, { type: mime }), name);
    fd.append('chatId', chatId);
    const r = await fetch('/kviz/api/team-chat/upload', { method: 'POST', credentials: 'include', body: fd });
    if (!r.ok) { toast.error('Не удалось загрузить файл'); return; }
    const up = await r.json() as { path: string; kind: string; file_name: string; file_size: number; file_mime: string };
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: up.kind, file_path: up.path, file_name: up.file_name, file_size: up.file_size, file_mime: up.file_mime }),
    });
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length || !selectedId) return;
    setSending(true);
    for (const f of Array.from(files)) {
      await uploadAndSend(selectedId, f, f.name, f.type || 'application/octet-stream');
    }
    setSending(false);
    loadMessages(selectedId);
    markRead(selectedId);
  }

  function onPaste(e: React.ClipboardEvent) {
    const files = e.clipboardData?.files;
    if (files?.length) { e.preventDefault(); void handleFiles(files); }
  }
  function onDrop(e: React.DragEvent) {
    e.preventDefault(); void handleFiles(e.dataTransfer.files);
  }

  // ── Voice ────────────────────────────────────────────────────────────────────

  const voiceRecorder = useVoiceRecorder(blob => {
    setPendingVoice(blob);
    setPendingVoiceUrl(URL.createObjectURL(blob));
  });

  // ── Message actions ─────────────────────────────────────────────────────────

  async function deleteMessage(id: string) {
    if (!selectedId) return;
    const ok = await showConfirm('Удалить сообщение у всех?', { okText: 'Удалить', danger: true });
    if (!ok) return;
    await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${id}`, { method: 'DELETE' });
    loadMessages(selectedId);
  }

  async function pinMessage(msg: Message) {
    if (!selectedId) return;
    await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${msg.id}/pin`, { method: 'POST' });
    loadMessages(selectedId);
  }

  function forwardMessage(msg: Message) {
    // Puts text in input field for now; full forward UI is a future improvement
    setInputText('[Переслано] ' + (msg.body ?? ''));
    textareaRef.current?.focus();
  }

  async function pinChat(chat: ChatItem) {
    await apiFetch(`/kviz/api/team-chat/chats/${chat.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_pinned: !chat.is_pinned }),
    });
    loadChats();
  }

  async function leaveChat(chatId: string) {
    const ok = await showConfirm('Выйти из этого чата?', { okText: 'Выйти', danger: true });
    if (!ok) return;
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/members/${userId}`, { method: 'DELETE' });
    setSelectedId(null);
    setMobileView('list');
    loadChats();
  }

  // ── Scroll-to-load-more ─────────────────────────────────────────────────────

  function onScrollMessages(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (el.scrollTop < 80 && hasMore && !loadingMsgs && selectedId && messages.length) {
      loadMessages(selectedId, messages[0].created_at);
    }
  }

  // ── Chat list filter ────────────────────────────────────────────────────────

  const filteredChats = chats.filter(c => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (c.display_name ?? '').toLowerCase().includes(q) || (c.last_message?.body ?? '').toLowerCase().includes(q);
  });

  if (!open && !page) return null;

  return (
    <>
      {!page && <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9200 }} onClick={onClose} />}

      {/* Window */}
      <div
        style={page
          ? { position: 'fixed', inset: 0, background: 'var(--surface)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }
          : { position: 'fixed', top: '2.5%', left: '2.5%', width: '95%', height: '95%',
              background: 'var(--surface)', borderRadius: 12, zIndex: 9201, display: 'flex',
              flexDirection: 'column', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,.35)' }}
        onDrop={onDrop} onDragOver={e => e.preventDefault()}>

        {/* Top bar */}
        <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px',
          borderBottom: '1px solid var(--border)', gap: 8, flexShrink: 0 }}>
          {isPhone && mobileView === 'chat' && (
            <button onClick={() => setMobileView('list')}
              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: '2px 6px 2px 0' }}>
              ←
            </button>
          )}
          <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)', flex: 1 }}>
            {(!isPhone || mobileView === 'chat') && selectedChat ? (selectedChat.display_name ?? 'Чат') : 'Чат сотрудников'}
          </span>
          {selectedChat && mobileView === 'chat' && <>
            <Tip id="team-chat.pin-chat">
              <button onClick={() => pinChat(selectedChat)}
                style={{ background: 'none', border: 'none', cursor: 'pointer',
                  color: selectedChat.is_pinned ? 'var(--accent)' : 'var(--text-2)', fontSize: 16, padding: '4px 6px' }}>
                📌
              </button>
            </Tip>
            {(selectedChat.kind === 'group' || selectedChat.kind === 'channel') && (
              <button onClick={() => setShowMembers(true)}
                style={{ background: 'none', border: '1px solid var(--border)', cursor: 'pointer',
                  color: 'var(--text-2)', fontSize: 13, padding: '4px 8px', borderRadius: 6 }}>
                👥 {selectedChat.member_count}
              </button>
            )}
            {(myRole === 'owner' || myRole === 'admin') && (selectedChat.kind === 'group' || selectedChat.kind === 'channel') && (
              <Tip id="team-chat.settings-btn">
                <button onClick={() => setShowSettings(true)}
                  style={{ background: 'none', border: '1px solid var(--border)', cursor: 'pointer',
                    color: 'var(--text-2)', fontSize: 13, padding: '4px 8px', borderRadius: 6 }}>
                  ⚙
                </button>
              </Tip>
            )}
            {selectedChat.kind !== 'notes' && (
              <button onClick={() => leaveChat(selectedChat.id)}
                style={{ background: 'none', border: '1px solid var(--border)', cursor: 'pointer',
                  color: 'var(--text-2)', fontSize: 12, padding: '4px 8px', borderRadius: 6 }}>
                Выйти
              </button>
            )}
          </>}
          <Tip id="team-chat.create">
            <button onClick={() => setShowCreate(true)}
              style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8,
                padding: '6px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              + Новый
            </button>
          </Tip>
          <button onClick={onClose}
            style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: '2px 6px' }}>
            ✕
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

          {/* Left: chat list */}
          {showList && (
            <div style={{
              width: isPhone ? '100%' : 'clamp(280px, 30%, 360px)',
              borderRight: isPhone ? 'none' : '1px solid var(--border)',
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
            }}>
              <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск по чатам"
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)',
                    background: 'var(--surface)', color: 'var(--text)', fontSize: 16, outline: 'none', boxSizing: 'border-box' }} />
              </div>
              <div style={{ flex: 1, overflowY: 'auto' }}>
                {sqlMissing && (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>
                    SQL-199 не выполнен — чат недоступен
                  </div>
                )}
                {loadingChats && !chats.length && (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>
                )}
                {!loadingChats && !chats.length && !sqlMissing && (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>
                    Нет чатов.<br />Нажмите «+ Новый», чтобы начать.
                  </div>
                )}
                {filteredChats.map(chat => {
                  const active = chat.id === selectedId;
                  const lm = chat.last_message;
                  const preview = lm
                    ? (lm.kind !== 'text' ? (lm.kind === 'image' ? '📷 Фото' : lm.kind === 'file' ? '📎 Файл' : '🎤 Голосовое')
                        : (lm.sender_name ? lm.sender_name + ': ' : '') + (lm.body ?? ''))
                    : '';
                  return (
                    <button key={chat.id}
                      onClick={() => { setSelectedId(chat.id); if (isPhone) setMobileView('chat'); }}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
                        padding: '10px 12px', border: 'none',
                        background: active ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                        borderLeft: '3px solid ' + (active ? 'var(--accent)' : 'transparent'),
                        cursor: 'pointer', borderBottom: '1px solid var(--border)' }}>
                      <ChatAvatar name={chat.display_name ?? (chat.kind === 'notes' ? 'Заметки' : chat.kind)} size={38} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {chat.is_pinned ? '📌 ' : ''}{chat.display_name ?? '—'}
                          </span>
                          {lm && <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>{fmtTime(lm.created_at)}</span>}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginTop: 2 }}>
                          <span style={{ fontSize: 12, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            {preview}
                          </span>
                          {chat.unread > 0 && (
                            <span style={{ background: 'var(--accent)', color: '#fff', borderRadius: 10,
                              padding: '1px 7px', fontSize: 11, fontWeight: 700, flexShrink: 0 }}>
                              {chat.unread > 99 ? '99+' : chat.unread}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Right: conversation */}
          {showChat && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
              {!selectedId ? (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  flexDirection: 'column', gap: 12, color: 'var(--text-2)' }}>
                  <span style={{ fontSize: 40 }}>💬</span>
                  <span style={{ fontSize: 15 }}>Выберите чат слева</span>
                </div>
              ) : (
                <>
                  {/* Messages */}
                  <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0', background: 'var(--surface-muted,var(--surface))' }} onScroll={onScrollMessages}>
                    {loadingMsgs && !messages.length && (
                      <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>
                    )}
                    {hasMore && (
                      <div style={{ textAlign: 'center', padding: '8px 0' }}>
                        <button onClick={() => { if (messages.length) loadMessages(selectedId, messages[0].created_at); }}
                          style={{ background: 'var(--border)', border: 'none', borderRadius: 20, padding: '5px 16px',
                            fontSize: 12, cursor: 'pointer', color: 'var(--text-2)' }}>
                          Загрузить ранее
                        </button>
                      </div>
                    )}
                    {(() => {
                      const result: React.ReactNode[] = [];
                      let lastDate = '';
                      for (const msg of messages) {
                        const d = fmtDate(msg.created_at);
                        if (d !== lastDate) {
                          lastDate = d;
                          result.push(
                            <div key={'sep-' + d + msg.id} style={{ textAlign: 'center', margin: '10px 0' }}>
                              <span style={{ background: 'var(--border)', color: 'var(--text-2)', borderRadius: 12, padding: '3px 12px', fontSize: 11 }}>{d}</span>
                            </div>,
                          );
                        }
                        result.push(
                          <MessageBubble key={msg.id} msg={msg} isMine={msg.sender_id === userId}
                            chatId={selectedId} myRole={myRole}
                            showName={selectedChat?.kind === 'group' || selectedChat?.kind === 'channel'}
                            onReply={setReplyTo}
                            onEdit={m => { setEditMsg(m); setInputText(m.body ?? ''); textareaRef.current?.focus(); }}
                            onDelete={deleteMessage}
                            onPin={pinMessage}
                            onForward={forwardMessage}
                            onImageClick={url => setLightboxUrl(url)} />,
                        );
                      }
                      return result;
                    })()}
                    <div ref={msgsEndRef} />
                  </div>

                  {typingText && (
                    <div style={{ padding: '2px 16px', fontSize: 12, color: 'var(--text-2)', fontStyle: 'italic', flexShrink: 0 }}>
                      {typingText}
                    </div>
                  )}

                  {/* Reply-to bar */}
                  {replyTo && !editMsg && (
                    <div style={{ background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                      borderLeft: '3px solid var(--accent)', padding: '6px 12px 6px 10px',
                      display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <div style={{ flex: 1, fontSize: 13, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        ↩ {replyTo.sender_name}: {replyTo.body ?? '(файл)'}
                      </div>
                      <button onClick={() => setReplyTo(null)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16 }}>✕</button>
                    </div>
                  )}

                  {/* Edit bar */}
                  {editMsg && (
                    <div style={{ background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                      borderLeft: '3px solid var(--accent)', padding: '6px 12px 6px 10px',
                      display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <span style={{ flex: 1, fontSize: 13, color: 'var(--text-2)' }}>Редактирование</span>
                      <button onClick={() => { setEditMsg(null); setInputText(''); }}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16 }}>✕</button>
                    </div>
                  )}

                  {/* Pending voice */}
                  {pendingVoiceUrl && (
                    <div style={{ padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 8,
                      borderTop: '1px solid var(--border)', flexShrink: 0 }}>
                      <audio controls src={pendingVoiceUrl} style={{ flex: 1, maxHeight: 36 }} />
                      <button onClick={() => { setPendingVoice(null); if (pendingVoiceUrl) URL.revokeObjectURL(pendingVoiceUrl); setPendingVoiceUrl(null); }}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16 }}>✕</button>
                    </div>
                  )}

                  {/* Input */}
                  {canSend && (
                    <div style={{ padding: '8px 10px', display: 'flex', alignItems: 'flex-end', gap: 6, flexShrink: 0 }}>
                      <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }}
                        accept="image/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip,.rar"
                        onChange={e => { void handleFiles(e.target.files); e.target.value = ''; }} />
                      <button onClick={() => fileInputRef.current?.click()} title="Прикрепить файл"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', padding: '6px 4px', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                        <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L9.41 17.41a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
                      </button>
                      <Tip id="team-chat.voice">
                        {voiceRecorder.recording ? (
                          <button onClick={voiceRecorder.stop}
                            style={{ background: 'var(--error, #ef4444)', border: 'none', borderRadius: 8,
                              padding: '6px 10px', cursor: 'pointer', color: '#fff', fontSize: 13, flexShrink: 0 }}>
                            ⏹ {voiceRecorder.seconds}с
                          </button>
                        ) : (
                          <button onClick={voiceRecorder.start} disabled={!!pendingVoice} title="Голосовое сообщение"
                            style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center',
                              color: 'var(--text-2)', padding: '6px 4px', flexShrink: 0,
                              opacity: pendingVoice ? .4 : 1 }}>
                            <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 1 3 3v7a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /></svg>
                          </button>
                        )}
                      </Tip>
                      <textarea ref={textareaRef} value={inputText}
                        onChange={e => onInputChange(e.target.value)} onPaste={onPaste}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendMessage(); } }}
                        placeholder="Сообщение…" rows={1}
                        style={{ flex: 1, resize: 'none', padding: '9px 14px', borderRadius: 20,
                          border: '1.5px solid var(--border)', background: 'var(--surface)',
                          color: 'var(--text)', fontSize: isPhone ? '16px' : '14px', outline: 'none',
                          fontFamily: 'inherit', lineHeight: 1.5, maxHeight: 120, overflowY: 'auto' }}
                        onInput={e => {
                          const t = e.currentTarget;
                          t.style.height = 'auto';
                          t.style.height = Math.min(t.scrollHeight, 120) + 'px';
                        }} />
                      <button onClick={() => void sendMessage()}
                        disabled={sending || (!inputText.trim() && !pendingVoice)}
                        title={editMsg ? 'Сохранить' : 'Отправить'}
                        style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: '50%',
                          width: 38, height: 38, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                          flexShrink: 0, opacity: (sending || (!inputText.trim() && !pendingVoice)) ? .4 : 1, transition: 'opacity .15s' }}>
                        {editMsg
                          ? <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                          : <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                        }
                      </button>
                    </div>
                  )}

                  {!canSend && (
                    <div style={{ borderTop: '1px solid var(--border)', padding: '10px 16px',
                      textAlign: 'center', color: 'var(--text-2)', fontSize: 13, flexShrink: 0 }}>
                      Только владелец и администраторы могут писать в этот канал
                    </div>
                  )}

                  {showMembers && selectedId && (
                    <MembersPanel chatId={selectedId} myRole={myRole} onClose={() => setShowMembers(false)} />
                  )}
                  {showSettings && selectedId && (
                    <SettingsPanel chatId={selectedId} myRole={myRole} onClose={() => setShowSettings(false)}
                      onUpdated={newName => setChats(cs => cs.map(c => c.id === selectedId ? { ...c, display_name: newName || c.display_name } : c))} />
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Lightbox */}
      {lightboxUrl && (
        <div onClick={() => setLightboxUrl(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', zIndex: 9400,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={lightboxUrl} alt="фото" style={{ maxWidth: '95vw', maxHeight: '95dvh', borderRadius: 8, objectFit: 'contain' }} />
        </div>
      )}

      {showCreate && (
        <CreateChatModal onClose={() => setShowCreate(false)}
          onCreated={chat => { setChats(cs => [chat, ...cs]); setSelectedId(chat.id); if (isPhone) setMobileView('chat'); }} />
      )}
    </>
  );
}
