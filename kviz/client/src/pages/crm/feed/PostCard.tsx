import { useState, useEffect, useRef, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { PermContext } from '../../../lib/permContext';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import { Tip } from '../../../components/Tip';

const EMOJIS = ['👍', '❤️', '🎉', '😂', '🔥'] as const;

const KIND_LABEL: Record<string, string> = {
  birthday: '🎂 День рождения',
  anniversary: '🎉 Годовщина',
  thanks: '🙏 Благодарность',
  poll: '📊 Опрос',
  event: '📅 Событие',
};

function avatarColor(id: string | null): string {
  if (!id) return '#64748b';
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
  return `hsl(${h % 360}, 50%, 52%)`;
}

function initials(name: string | null): string {
  if (!name) return '?';
  return name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase();
}

function fmtDate(s: string): string {
  const d = new Date(s);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = today - 86400000;
  const dDate = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (dDate === today) return `Сегодня, ${time}`;
  if (dDate === yesterday) return `Вчера, ${time}`;
  const months = ['янв','фев','мар','апр','май','июн','июл','авг','сен','окт','ноя','дек'];
  return `${d.getDate()} ${months[d.getMonth()]}, ${time}`;
}

function fmtEventTime(starts: string | null, ends: string | null): string {
  if (!starts) return '';
  const s = new Date(starts);
  const months = ['янв','фев','мар','апр','май','июн','июл','авг','сен','окт','ноя','дек'];
  const days = ['вс','пн','вт','ср','чт','пт','сб'];
  const pad = (n: number) => String(n).padStart(2, '0');
  let str = `${days[s.getDay()]}, ${s.getDate()} ${months[s.getMonth()]} ${pad(s.getHours())}:${pad(s.getMinutes())}`;
  if (ends) {
    const e = new Date(ends);
    str += ` – ${pad(e.getHours())}:${pad(e.getMinutes())}`;
  }
  return str;
}

export type FeedFile = { path: string; name: string; type: string; size: number; url: string };
export type PollResult = {
  question: string;
  options: { text: string; count: number; pct: number }[];
  multi: boolean;
  closes_at: string | null;
  voted: boolean;
  my_votes: number[];
  total_votes: number;
};
export type FeedPost = {
  id: string;
  author_id: string | null;
  author_name: string | null;
  kind: string;
  text: string;
  links: { url: string; title: string }[];
  files: FeedFile[];
  thanks_to: string | null;
  poll: PollResult | null;
  is_important: boolean;
  is_pinned: boolean;
  created_at: string;
  edited_at: string | null;
  reactions: Record<string, { count: number; me: boolean }>;
  comments_count: number;
  read_by_me: boolean;
  muted: boolean;
  my_reaction: string | null;
  audience_label: string;
  view_count: number;
};

type Comment = { id: string; user_id: string; user_name: string; text: string; created_at: string };

function CommentSection({ postId, canEdit, myName }: { postId: string; canEdit: boolean; myName: string }) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const { role } = useContext(PermContext);

  useEffect(() => {
    setLoading(true);
    fetch(`/kviz/api/feed/posts/${postId}/comments`, { credentials: 'include' })
      .then(r => r.json())
      .then(d => { setComments(Array.isArray(d) ? d : []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [postId]);

  const submit = async () => {
    if (!text.trim()) return;
    setSending(true);
    const r = await fetch(`/kviz/api/feed/posts/${postId}/comments`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); setSending(false); return; }
    setComments(cs => [...cs, { id: d.id, user_id: '', user_name: myName, text: text.trim(), created_at: new Date().toISOString() }]);
    setText('');
    setSending(false);
  };

  const del = async (id: string) => {
    const r = await fetch(`/kviz/api/feed/comments/${id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) setComments(cs => cs.filter(c => c.id !== id));
    else toast.error('Ошибка удаления');
  };

  if (loading) return <div style={{ padding: '8px 0', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>;

  return (
    <div style={{ marginTop: 8 }}>
      {comments.map(c => (
        <div key={c.id} style={{ display: 'flex', gap: 8, padding: '5px 0', borderTop: '1px solid var(--border)' }}>
          <div style={{ width: 28, height: 28, borderRadius: '50%', background: avatarColor(c.user_id), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff', fontWeight: 700, flexShrink: 0 }}>
            {initials(c.user_name)}
          </div>
          <div style={{ flex: 1, fontSize: 13, color: 'var(--text)' }}>
            <span style={{ fontWeight: 600, color: 'var(--primary)' }}>{c.user_name}</span>
            {' '}<span style={{ color: 'var(--text-2)', fontSize: 11 }}>{fmtDate(c.created_at)}</span>
            <div style={{ marginTop: 2, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{c.text}</div>
          </div>
          {(c.user_name === myName || role === 'admin') && (
            <button onClick={() => del(c.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16, padding: '0 4px', flexShrink: 0 }} title="Удалить">×</button>
          )}
        </div>
      ))}
      {canEdit && (
        <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
          <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--border)', flexShrink: 0 }} />
          <input value={text} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
            placeholder="Добавить комментарий…"
            style={{ flex: 1, padding: '7px 12px', borderRadius: 'var(--r-full)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
          {text.trim() && (
            <button onClick={submit} disabled={sending}
              style={{ padding: '6px 12px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', opacity: sending ? 0.6 : 1 }}>
              {sending ? '…' : 'Ок'}
            </button>
          )}
        </div>
      )}
      <style>{`
        @media (max-width: 640px) { input { font-size: 16px !important; } }
      `}</style>
    </div>
  );
}

function ReadsModal({ postId, onClose }: { postId: string; onClose: () => void }) {
  const [data, setData] = useState<{ reads: { name: string; read_at: string }[]; total_users: number } | null>(null);
  useEffect(() => {
    fetch(`/kviz/api/feed/posts/${postId}/reads`, { credentials: 'include' })
      .then(r => r.json()).then(setData).catch(() => {});
  }, [postId]);

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 9000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={onClose}>
      <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', padding: 20, maxWidth: 320, width: '90vw', maxHeight: '70vh', overflow: 'auto', boxShadow: 'var(--sh-2)' }}
        onClick={e => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10, color: 'var(--text)' }}>
          Прочитали {data ? `${data.reads.length} из ${data.total_users}` : '…'}
        </div>
        {(data?.reads || []).map((r, i) => (
          <div key={i} style={{ fontSize: 13, padding: '4px 0', color: 'var(--text)', borderTop: '1px solid var(--border)' }}>
            {r.name} <span style={{ color: 'var(--text-2)', fontSize: 11 }}>{fmtDate(r.read_at)}</span>
          </div>
        ))}
        <button onClick={onClose} style={{ marginTop: 12, width: '100%', padding: '8px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--text)' }}>
          Закрыть
        </button>
      </div>
    </div>
  );
}

export function PostCard({ post, canEdit, isMod, myName, myId, onReact, onRead, onVote, onDelete, onMuteToggle, onScrolledIntoView }: {
  post: FeedPost;
  canEdit: boolean;
  isMod: boolean;
  myName: string;
  myId: string | null;
  onReact: (id: string, emoji: string) => void;
  onRead: (id: string) => void;
  onVote: (id: string, indexes: number[]) => void;
  onDelete: (id: string) => void;
  onMuteToggle: (id: string, muted: boolean) => void;
  onScrolledIntoView: (id: string) => void;
}) {
  const navigate = useNavigate();
  const [showComments, setShowComments] = useState(false);
  const [pendingVotes, setPendingVotes] = useState<number[]>([]);
  const [voting, setVoting] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showReads, setShowReads] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const viewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewFiredRef = useRef(false);

  const isAuto = !!post.kind && post.kind !== 'post';
  const isOwn = post.author_id && myId && post.author_id === myId;
  const ageH = (Date.now() - new Date(post.created_at).getTime()) / 3600000;
  const canDelete = isMod || (isOwn && ageH < 24);
  const canPin = isMod;
  const canEditPost = isMod || (isOwn && ageH < 24);

  // Close menu on outside click
  useEffect(() => {
    if (!showMenu) return;
    const h = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setShowMenu(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [showMenu]);

  // IntersectionObserver for view tracking
  useEffect(() => {
    if (viewFiredRef.current || !cardRef.current) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          viewTimerRef.current = setTimeout(() => {
            if (!viewFiredRef.current) {
              viewFiredRef.current = true;
              onScrolledIntoView(post.id);
            }
          }, 1000);
        } else {
          if (viewTimerRef.current) clearTimeout(viewTimerRef.current);
        }
      },
      { threshold: 0.5 }
    );
    obs.observe(cardRef.current);
    return () => { obs.disconnect(); if (viewTimerRef.current) clearTimeout(viewTimerRef.current); };
  }, [post.id]);

  const submitVote = async () => {
    if (!pendingVotes.length) return;
    setVoting(true);
    await onVote(post.id, pendingVotes);
    setVoting(false);
    setPendingVotes([]);
  };

  const hasVoted = post.poll?.voted;
  const showResults = hasVoted || !canEdit;

  const toggleMute = async () => {
    const willMute = !post.muted;
    const method = willMute ? 'POST' : 'DELETE';
    await fetch(`/kviz/api/feed/posts/${post.id}/mute`, { method, credentials: 'include' });
    onMuteToggle(post.id, willMute);
    toast.info(willMute ? 'Уведомления отключены для этого поста' : 'Уведомления включены');
    setShowMenu(false);
  };

  const togglePin = async () => {
    await fetch(`/kviz/api/feed/posts/${post.id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_pinned: !post.is_pinned }),
    });
    setShowMenu(false);
  };

  const handleDelete = async () => {
    setShowMenu(false);
    if (!await showConfirm('Удалить пост?', { danger: true })) return;
    onDelete(post.id);
  };

  const totalReactionCount = Object.values(post.reactions).reduce((s, r) => s + r.count, 0);

  return (
    <div ref={cardRef} style={{
      background: 'var(--surface)', borderRadius: 'var(--r-lg)', padding: '14px 16px', marginBottom: 10,
      border: post.is_pinned ? '1.5px solid var(--primary)' : '1px solid var(--border)',
      boxShadow: 'var(--sh-1)',
    }}>
      {/* Header */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
        {/* Avatar */}
        <div style={{ width: 40, height: 40, borderRadius: '50%', background: avatarColor(post.author_id), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: '#fff', fontWeight: 700, flexShrink: 0, marginTop: 2, cursor: post.author_id ? 'pointer' : undefined }}
          onClick={() => post.author_id && navigate(`/crm/profile/${post.author_id}`)}>
          {initials(post.author_name)}
        </div>
        {/* Meta */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {post.is_pinned && <span style={{ fontSize: 13, color: 'var(--primary)' }}>📌</span>}
            {isAuto && <span style={{ fontSize: 11, background: 'var(--primary-soft)', color: 'var(--primary)', borderRadius: 'var(--r-sm)', padding: '1px 7px', fontWeight: 600 }}>{KIND_LABEL[post.kind] || post.kind}</span>}
            <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--primary)', cursor: post.author_id ? 'pointer' : undefined }}
              onClick={() => post.author_id && navigate(`/crm/profile/${post.author_id}`)}>{post.author_name || 'Система'}</span>
            {post.audience_label && (
              <>
                <span style={{ color: 'var(--text-3)', fontSize: 13 }}>›</span>
                <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{post.audience_label}</span>
              </>
            )}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 1 }}>
            {fmtDate(post.created_at)}
            {post.edited_at && <span style={{ marginLeft: 4 }}>(ред.)</span>}
          </div>
        </div>
        {/* Menu */}
        <div ref={menuRef} style={{ position: 'relative', flexShrink: 0 }}>
          <button onClick={() => setShowMenu(o => !o)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18, padding: '0 4px', lineHeight: 1 }} title="Действия">•••</button>
          {showMenu && (
            <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 4, minWidth: 160, boxShadow: 'var(--sh-2)', marginTop: 4 }}>
              <Tip id="feed.post.mute">
                <button onClick={toggleMute} style={menuItemStyle}>{post.muted ? '🔔 Следить' : '🔕 Не следить'}</button>
              </Tip>
              {canPin && (
                <button onClick={togglePin} style={menuItemStyle}>{post.is_pinned ? '📌 Открепить' : '📌 Закрепить'}</button>
              )}
              {canDelete && (
                <button onClick={handleDelete} style={{ ...menuItemStyle, color: 'var(--danger)' }}>🗑 Удалить</button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Important inner card */}
      {post.is_important && (
        <div style={{ position: 'relative', background: 'var(--success-soft)', borderRadius: 'var(--r-md)', padding: '14px 16px', marginBottom: 10, overflow: 'hidden' }}>
          {/* watermark */}
          <div style={{ position: 'absolute', right: 8, bottom: -10, fontSize: 100, fontWeight: 900, opacity: 0.07, lineHeight: 1, userSelect: 'none', color: 'var(--success)', pointerEvents: 'none' }}>i</div>
          {/* icon */}
          <div style={{ position: 'absolute', top: 10, right: 10, width: 28, height: 28, borderRadius: '50%', background: 'var(--success)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 900, fontSize: 15 }}>i</div>
          {post.text && (
            <div style={{ fontSize: 14, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.6, paddingRight: 36, fontWeight: 700 }}>
              {post.text}
            </div>
          )}
          {/* Read confirmation */}
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {!post.read_by_me && canEdit ? (
              <Tip id="feed.post.read">
                <button onClick={() => onRead(post.id)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'var(--success)', color: '#fff', border: 'none', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
                  ✓ С сообщением ознакомлен
                </button>
              </Tip>
            ) : (
              <span style={{ fontSize: 12, color: 'var(--success)', fontWeight: 600 }}>✓ Вы ознакомлены</span>
            )}
            {isMod && (
              <button onClick={() => setShowReads(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--text-2)', textDecoration: 'underline', fontFamily: 'inherit' }}>
                уже подтвердили прочтение
              </button>
            )}
          </div>
        </div>
      )}

      {/* Text (non-important) */}
      {!post.is_important && post.text && (
        <div style={{ fontSize: 14, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 10, lineHeight: 1.6 }}>
          {post.text}
        </div>
      )}

      {/* Files (images grid + file links) */}
      {post.files?.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {post.files.map((f, i) =>
              f.type.startsWith('image/') ? (
                <a key={i} href={f.url} target="_blank" rel="noopener noreferrer">
                  <img src={f.url} alt={f.name} style={{ maxHeight: 180, maxWidth: 260, borderRadius: 'var(--r-sm)', objectFit: 'cover', border: '1px solid var(--border)' }} />
                </a>
              ) : (
                <a key={i} href={f.url} download={f.name} rel="noopener noreferrer"
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', textDecoration: 'none', color: 'var(--text)', fontSize: 13 }}>
                  📎 {f.name}
                </a>
              )
            )}
          </div>
        </div>
      )}

      {/* Links */}
      {post.links?.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
          {post.links.map((l, i) => (
            <a key={i} href={l.url} target="_blank" rel="noopener noreferrer"
              style={{ fontSize: 13, color: 'var(--primary)', wordBreak: 'break-all' }}>
              🔗 {l.title || l.url}
            </a>
          ))}
        </div>
      )}

      {/* Poll */}
      {post.poll && (
        <div style={{ background: 'var(--bg)', borderRadius: 'var(--r-sm)', padding: '12px 14px', marginBottom: 10, border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10, color: 'var(--text)' }}>{post.poll.question}</div>
          {post.poll.options.map((opt, i) => (
            <div key={i} style={{ marginBottom: 8 }}>
              {showResults ? (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 3 }}>
                    <span style={{ color: post.poll!.my_votes.includes(i) ? 'var(--primary)' : 'var(--text)', fontWeight: post.poll!.my_votes.includes(i) ? 600 : 400 }}>
                      {post.poll!.my_votes.includes(i) ? '✓ ' : ''}{opt.text}
                    </span>
                    <span style={{ color: 'var(--text-2)', fontWeight: 600 }}>{opt.pct}%</span>
                  </div>
                  <div style={{ height: 5, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${opt.pct}%`, background: post.poll!.my_votes.includes(i) ? 'var(--primary)' : 'var(--text-2)', borderRadius: 3, transition: 'width 0.3s' }} />
                  </div>
                </div>
              ) : (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
                  <input type={post.poll!.multi ? 'checkbox' : 'radio'} name={`poll-${post.id}`}
                    checked={pendingVotes.includes(i)}
                    onChange={e => {
                      if (post.poll!.multi) setPendingVotes(vs => e.target.checked ? [...vs, i] : vs.filter(v => v !== i));
                      else setPendingVotes(e.target.checked ? [i] : []);
                    }}
                    style={{ accentColor: 'var(--primary)', width: 16, height: 16 }} />
                  {opt.text}
                </label>
              )}
            </div>
          ))}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{post.poll.total_votes} голос{post.poll.total_votes === 1 ? '' : post.poll.total_votes < 5 ? 'а' : 'ов'}</span>
            {!showResults && canEdit && (
              <button onClick={submitVote} disabled={voting || !pendingVotes.length}
                style={{ padding: '5px 12px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'inherit', opacity: voting || !pendingVotes.length ? 0.5 : 1 }}>
                {voting ? '…' : 'Проголосовать'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Reactions row */}
      {Object.keys(post.reactions).length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
          {EMOJIS.filter(e => post.reactions[e]?.count).map(e => {
            const r = post.reactions[e];
            return (
              <button key={e} onClick={() => canEdit && onReact(post.id, e)}
                style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '3px 9px', borderRadius: 'var(--r-full)',
                  border: `1px solid ${r?.me ? 'var(--primary)' : 'var(--border)'}`,
                  background: r?.me ? 'var(--primary-soft)' : 'var(--bg)',
                  cursor: canEdit ? 'pointer' : 'default', fontSize: 14, fontFamily: 'inherit' }}>
                {e}<span style={{ fontSize: 12, fontWeight: 600, color: r?.me ? 'var(--primary)' : 'var(--text-2)' }}>{r.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Action bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: 8, position: 'relative' }}>
        {/* Like with emoji picker */}
        <div style={{ position: 'relative' }}>
          <button onClick={() => { if (canEdit) { if (!post.my_reaction) { onReact(post.id, '👍'); } else setShowEmojiPicker(o => !o); } }}
            onContextMenu={e => { e.preventDefault(); if (canEdit) setShowEmojiPicker(o => !o); }}
            style={actionBtnStyle(!!post.my_reaction)}>
            {post.my_reaction || '👍'} Нравится
          </button>
          {showEmojiPicker && (
            <div style={{ position: 'absolute', bottom: '100%', left: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 6, display: 'flex', gap: 6, zIndex: 100, boxShadow: 'var(--sh-2)', marginBottom: 4 }}>
              {EMOJIS.map(e => (
                <button key={e} onClick={() => { onReact(post.id, e); setShowEmojiPicker(false); }}
                  style={{ border: 'none', cursor: 'pointer', fontSize: 20, padding: '2px 4px', borderRadius: 'var(--r-sm)', background: post.reactions[e]?.me ? 'var(--primary-soft)' : 'transparent' } as React.CSSProperties}>
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>

        <button onClick={() => setShowComments(o => !o)} style={actionBtnStyle(showComments)}>
          💬 Комментировать{post.comments_count > 0 ? ` (${post.comments_count})` : ''}
        </button>

        <Tip id="feed.post.mute_btn">
          <button onClick={toggleMute} style={actionBtnStyle(post.muted)}>
            {post.muted ? '🔔 Следить' : '🔕 Не следить'}
          </button>
        </Tip>

        <button style={actionBtnStyle(false)} onClick={() => {
          navigator.clipboard?.writeText(post.text || '').then(() => toast.info('Текст скопирован'));
        }}>
          Ещё
        </button>

        {/* View count */}
        {(post.view_count ?? 0) > 0 && (
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--text-2)' }}>
            👁 {post.view_count}
          </div>
        )}
      </div>

      {/* Comments */}
      {showComments && (
        <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <CommentSection postId={post.id} canEdit={canEdit} myName={myName} />
        </div>
      )}

      {showReads && <ReadsModal postId={post.id} onClose={() => setShowReads(false)} />}

      <style>{`
        @media (max-width: 640px) {
          input { font-size: 16px !important; }
        }
      `}</style>
    </div>
  );
}

function actionBtnStyle(active: boolean): React.CSSProperties {
  return {
    background: 'none', border: 'none', cursor: 'pointer', padding: '4px 10px',
    fontSize: 13, color: active ? 'var(--primary)' : 'var(--text-2)',
    fontFamily: 'inherit', fontWeight: active ? 600 : 400,
    borderRadius: 'var(--r-sm)',
    ':hover': { background: 'var(--row-hover)' },
  } as React.CSSProperties;
}

const menuItemStyle: React.CSSProperties = {
  display: 'block', width: '100%', padding: '7px 12px', background: 'none', border: 'none',
  textAlign: 'left' as const, cursor: 'pointer', fontSize: 13, color: 'var(--text)',
  fontFamily: 'inherit', borderRadius: 'var(--r-sm)',
};
