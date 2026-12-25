import { useState, useEffect, useRef } from 'react';
import { apiFetch, getSignedUrl } from './helpers';
import { ChatAvatar } from './ui';
import type { Message, MemberRole } from './helpers';

interface CommentRow {
  id: string; sender_id: string; sender_name: string; kind: string;
  body: string | null; file_path: string | null; file_name: string | null;
  file_size: number | null; file_mime: string | null;
  is_deleted: boolean; created_at: string;
}

interface Props {
  post: Message;
  chatId: string;
  userId: string;
  myRole: MemberRole;
  isPhone: boolean;
  onClose(): void;
}

export function CommentThread({ post, chatId, userId, myRole, isPhone, onClose }: Props) {
  const [comments, setComments] = useState<CommentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  async function load() {
    setLoading(true);
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/messages/${post.id}/comments`);
    if (ok) setComments((data.comments as CommentRow[]) ?? []);
    setLoading(false);
    setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
  }

  useEffect(() => { void load(); }, [post.id]);

  async function send() {
    if (!text.trim() || sending) return;
    setSending(true);
    const { ok } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/messages/${post.id}/comments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: text.trim(), kind: 'text' }),
    });
    setSending(false);
    if (ok) { setText(''); void load(); }
  }

  const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%',
      background: 'var(--surface)', borderLeft: isPhone ? 'none' : '1px solid var(--border)',
    }}>
      {/* Header */}
      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        {isPhone && (
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: '2px 6px 2px 0' }}>←</button>
        )}
        <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Комментарии</span>
        {!isPhone && (
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--text-2)', padding: '2px 6px' }}>✕</button>
        )}
      </div>

      {/* Original post */}
      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', background: 'color-mix(in srgb, var(--accent) 6%, var(--surface))', flexShrink: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <ChatAvatar name={post.sender_name} size={28} />
          <div style={{ minWidth: 0 }}>
            <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)' }}>{post.sender_name}</span>
            <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-2)' }}>{fmtTime(post.created_at)}</span>
            <div style={{ fontSize: 13, color: 'var(--text)', marginTop: 2, wordBreak: 'break-word' }}>{post.body ?? '(файл)'}</div>
          </div>
        </div>
      </div>

      {/* Comments list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }}>
        {loading && <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}
        {!loading && comments.length === 0 && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Комментариев пока нет</div>
        )}
        {comments.map(c => (
          <div key={c.id} style={{ padding: '6px 14px', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <ChatAvatar name={c.sender_name} size={26} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <span style={{ fontWeight: 600, fontSize: 12, color: 'var(--text)' }}>{c.sender_name}</span>
              <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-2)' }}>{fmtTime(c.created_at)}</span>
              {c.kind === 'text' && (
                <div style={{ fontSize: 13, color: 'var(--text)', marginTop: 2, wordBreak: 'break-word' }}>{c.body}</div>
              )}
              {c.kind !== 'text' && (
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>[{c.kind === 'image' ? 'фото' : c.kind === 'voice' ? 'голосовое' : 'файл'}]</div>
              )}
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <div style={{ borderTop: '1px solid var(--border)', padding: '8px 10px', display: 'flex', gap: 6, alignItems: 'flex-end', flexShrink: 0 }}>
        <textarea ref={textareaRef} value={text} onChange={e => setText(e.target.value)} placeholder="Комментарий…" rows={1}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
          style={{ flex: 1, resize: 'none', padding: '8px 12px', borderRadius: 20, border: '1.5px solid var(--border)',
            background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none', fontFamily: 'inherit',
            lineHeight: 1.5, maxHeight: 100, overflowY: 'auto' }}
          onInput={e => { const t = e.currentTarget; t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 100) + 'px'; }} />
        <button onClick={() => void send()} disabled={sending || !text.trim()}
          style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: '50%',
            width: 36, height: 36, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0, opacity: (sending || !text.trim()) ? .4 : 1 }}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
        </button>
      </div>
    </div>
  );
}
