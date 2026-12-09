import { useState, useEffect, useRef, useCallback, useContext } from 'react';
import { useLive } from '../../lib/live';
import { usePerm } from '../../lib/permContext';
import { PermContext } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { compressImage } from '../../lib/compressImage';

const EMOJIS = ['👍', '❤️', '🎉', '😂', '🔥'] as const;
const KIND_LABEL: Record<string, string> = {
  birthday: '🎂 День рождения',
  anniversary: '🎉 Годовщина',
  thanks: '🙏 Благодарность',
  poll: '📊 Опрос',
};

type FeedFile = { path: string; name: string; type: string; size: number; url: string };
type PollResult = { question: string; options: { text: string; count: number; pct: number }[]; multi: boolean; closes_at: string | null; voted: boolean; my_votes: number[]; total_votes: number };
type FeedPost = {
  id: string; author_id: string | null; author_name: string | null; kind: string;
  text: string; links: { url: string; title: string }[]; files: FeedFile[];
  thanks_to: string | null; poll: PollResult | null;
  is_important: boolean; is_pinned: boolean; created_at: string; edited_at: string | null;
  reactions: Record<string, { count: number; me: boolean }>; comments_count: number; read_by_me: boolean;
};
type Comment = { id: string; user_id: string; user_name: string; text: string; created_at: string };
type StaffUser = { id: string; display_name: string };

function fmtDate(s: string) {
  const d = new Date(s);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtSize(n: number) { return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} МБ` : `${Math.round(n / 1024)} КБ`; }

// ── Comment section ───────────────────────────────────────────────────────────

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
        <div key={c.id} style={{ display: 'flex', gap: 8, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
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
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input
            value={text} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
            placeholder="Написать комментарий…"
            style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }}
          />
          <button onClick={submit} disabled={sending || !text.trim()}
            style={{ padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', opacity: sending ? 0.6 : 1 }}>
            {sending ? '…' : 'Ок'}
          </button>
        </div>
      )}
    </div>
  );
}

// ── Post card ─────────────────────────────────────────────────────────────────

function PostCard({ post, canEdit, isMod, myName, myId, onReact, onRead, onVote, onDelete }: {
  post: FeedPost; canEdit: boolean; isMod: boolean; myName: string; myId: string | null;
  onReact: (id: string, emoji: string) => void;
  onRead: (id: string) => void;
  onVote: (id: string, indexes: number[]) => void;
  onDelete: (id: string) => void;
}) {
  const [showComments, setShowComments] = useState(false);
  const [pendingVotes, setPendingVotes] = useState<number[]>([]);
  const [voting, setVoting] = useState(false);

  const isAuto = !!post.kind && post.kind !== 'post';
  const isOwn = post.author_id && myId && post.author_id === myId;
  const ageH = (Date.now() - new Date(post.created_at).getTime()) / 3600000;
  const canDelete = isMod || (isOwn && ageH < 24);

  const submitVote = async () => {
    if (!pendingVotes.length) return;
    setVoting(true);
    await onVote(post.id, pendingVotes);
    setVoting(false);
    setPendingVotes([]);
  };

  const hasVoted = post.poll?.voted;
  const showResults = hasVoted || !canEdit;

  return (
    <div style={{
      background: 'var(--surface)', borderRadius: 14, padding: '16px 18px', marginBottom: 12,
      border: post.is_pinned ? '2px solid var(--primary)' : '1px solid var(--border)',
      boxShadow: 'var(--shadow)',
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {post.is_pinned && <span style={{ fontSize: 11, background: 'var(--primary)', color: '#fff', borderRadius: 6, padding: '1px 7px', fontWeight: 700 }}>📌 Закреплён</span>}
            {post.is_important && <span style={{ fontSize: 11, background: '#f59e0b', color: '#fff', borderRadius: 6, padding: '1px 7px', fontWeight: 700 }}>❗ Важный</span>}
            {isAuto && <span style={{ fontSize: 11, background: 'var(--primary-soft)', color: 'var(--primary)', borderRadius: 6, padding: '1px 7px', fontWeight: 600 }}>{KIND_LABEL[post.kind] || post.kind}</span>}
            <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{post.author_name || 'Система'}</span>
            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{fmtDate(post.created_at)}</span>
            {post.edited_at && <span style={{ fontSize: 11, color: 'var(--text-2)' }}>(ред.)</span>}
          </div>
        </div>
        {canDelete && (
          <button onClick={() => onDelete(post.id)} title="Удалить"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18, padding: '0 2px', flexShrink: 0 }}>×</button>
        )}
      </div>

      {/* Text */}
      {post.text && (
        <div style={{ fontSize: 14, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 10, lineHeight: 1.6 }}>
          {post.text}
        </div>
      )}

      {/* Files */}
      {post.files?.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          {post.files.map((f, i) =>
            f.type.startsWith('image/') ? (
              <a key={i} href={f.url} target="_blank" rel="noopener noreferrer">
                <img src={f.url} alt={f.name} style={{ maxHeight: 180, maxWidth: 260, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--border)' }} />
              </a>
            ) : (
              <a key={i} href={f.url} download={f.name} rel="noopener noreferrer"
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, textDecoration: 'none', color: 'var(--text)', fontSize: 13 }}>
                📎 {f.name} <span style={{ color: 'var(--text-2)', fontSize: 11 }}>({fmtSize(f.size)})</span>
              </a>
            )
          )}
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
        <div style={{ background: 'var(--bg)', borderRadius: 10, padding: '12px 14px', marginBottom: 10, border: '1px solid var(--border)' }}>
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
                  <div style={{ height: 6, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${opt.pct}%`, background: post.poll!.my_votes.includes(i) ? 'var(--primary)' : 'var(--text-2)', borderRadius: 3, transition: 'width 0.3s' }} />
                  </div>
                </div>
              ) : (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
                  <input
                    type={post.poll!.multi ? 'checkbox' : 'radio'}
                    name={`poll-${post.id}`}
                    checked={pendingVotes.includes(i)}
                    onChange={e => {
                      if (post.poll!.multi) {
                        setPendingVotes(vs => e.target.checked ? [...vs, i] : vs.filter(v => v !== i));
                      } else {
                        setPendingVotes(e.target.checked ? [i] : []);
                      }
                    }}
                    style={{ accentColor: 'var(--primary)', width: 16, height: 16 }}
                  />
                  {opt.text}
                </label>
              )}
            </div>
          ))}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{post.poll.total_votes} голос{post.poll.total_votes === 1 ? '' : post.poll.total_votes < 5 ? 'а' : 'ов'}</span>
            {!showResults && canEdit && (
              <button onClick={submitVote} disabled={voting || !pendingVotes.length}
                style={{ padding: '5px 12px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'inherit', opacity: voting || !pendingVotes.length ? 0.5 : 1 }}>
                {voting ? '…' : 'Проголосовать'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Important — read button */}
      {post.is_important && !post.read_by_me && canEdit && (
        <button onClick={() => onRead(post.id)}
          style={{ marginBottom: 10, padding: '7px 16px', background: '#f59e0b', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
          ✓ Прочитал
        </button>
      )}
      {post.is_important && post.read_by_me && (
        <div style={{ marginBottom: 10, fontSize: 12, color: '#22c55e', fontWeight: 600 }}>✓ Вы прочитали</div>
      )}

      {/* Reactions */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
        {EMOJIS.map(e => {
          const r = post.reactions[e];
          return (
            <button key={e} onClick={() => canEdit && onReact(post.id, e)}
              style={{
                display: 'flex', alignItems: 'center', gap: 4, padding: '3px 9px', borderRadius: 20,
                border: `1px solid ${r?.me ? 'var(--primary)' : 'var(--border)'}`,
                background: r?.me ? 'var(--primary-soft)' : 'var(--bg)',
                cursor: canEdit ? 'pointer' : 'default', fontSize: 15, fontFamily: 'inherit',
              }}>
              {e}
              {r?.count ? <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>{r.count}</span> : null}
            </button>
          );
        })}
        <button onClick={() => setShowComments(c => !c)}
          style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 20, border: '1px solid var(--border)', background: 'var(--bg)', cursor: 'pointer', fontSize: 13, color: 'var(--text-2)', fontFamily: 'inherit' }}>
          💬 {post.comments_count || ''}
        </button>
      </div>

      {/* Comments */}
      {showComments && (
        <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
          <CommentSection postId={post.id} canEdit={canEdit} myName={myName} />
        </div>
      )}
    </div>
  );
}

// ── Post form ─────────────────────────────────────────────────────────────────

function PostForm({ onCreated, isMod }: { onCreated: () => void; isMod: boolean }) {
  const [kind, setKind] = useState<'post' | 'thanks' | 'poll'>('post');
  const [text, setText] = useState('');
  const [links, setLinks] = useState<{ url: string; title: string }[]>([]);
  const [linkUrl, setLinkUrl] = useState('');
  const [files, setFiles] = useState<{ path: string; name: string; type: string; size: number }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [staff, setStaff] = useState<StaffUser[]>([]);
  const [thanksTo, setThanksTo] = useState('');
  const [pollQ, setPollQ] = useState('');
  const [pollOpts, setPollOpts] = useState(['', '']);
  const [pollMulti, setPollMulti] = useState(false);
  const [isImportant, setIsImportant] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [sending, setSending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (kind === 'thanks' && !staff.length) {
      fetch('/kviz/api/feed/staff', { credentials: 'include' })
        .then(r => r.json()).then(d => setStaff(Array.isArray(d) ? d : []));
    }
  }, [kind]);

  const uploadFiles = async (fileList: FileList) => {
    setUploading(true);
    for (const f of Array.from(fileList)) {
      const compressed = await compressImage(f, 'photo');
      const fd = new FormData();
      fd.append('file', compressed);
      const r = await fetch('/kviz/api/feed/upload', { method: 'POST', credentials: 'include', body: fd });
      const d = await r.json();
      if (r.ok) setFiles(fs => [...fs, { path: d.path, name: d.name, type: d.type, size: d.size }]);
      else toast.error(`Ошибка загрузки ${f.name}`);
    }
    setUploading(false);
  };

  const addLink = () => {
    const url = linkUrl.trim();
    if (!url) return;
    setLinks(ls => [...ls, { url, title: url }]);
    setLinkUrl('');
  };

  const submit = async () => {
    if (kind === 'post' && !text.trim() && !files.length && !links.length) { toast.error('Введите текст или прикрепите файл'); return; }
    if (kind === 'thanks' && !thanksTo) { toast.error('Выберите получателя'); return; }
    if (kind === 'poll' && (!pollQ.trim() || pollOpts.filter(o => o.trim()).length < 2)) { toast.error('Введите вопрос и минимум 2 варианта'); return; }

    setSending(true);
    const body: Record<string, unknown> = { kind, text, links, files, is_important: isImportant, is_pinned: isPinned };
    if (kind === 'thanks') body.thanks_to = thanksTo;
    if (kind === 'poll') body.poll = { question: pollQ, options: pollOpts.filter(o => o.trim()), multi: pollMulti };

    const r = await fetch('/kviz/api/feed/posts', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); setSending(false); return; }

    setText(''); setLinks([]); setFiles([]); setLinkUrl(''); setThanksTo('');
    setPollQ(''); setPollOpts(['', '']); setPollMulti(false); setIsImportant(false); setIsPinned(false);
    setKind('post'); setExpanded(false);
    setSending(false);
    onCreated();
    toast.success('Опубликовано');
  };

  if (!expanded) {
    return (
      <div style={{ background: 'var(--surface)', borderRadius: 14, padding: '12px 16px', marginBottom: 16, border: '1px solid var(--border)', boxShadow: 'var(--shadow)', cursor: 'text' }}
        onClick={() => setExpanded(true)}>
        <span style={{ color: 'var(--text-2)', fontSize: 14 }}>Написать в ленту…</span>
      </div>
    );
  }

  return (
    <div style={{ background: 'var(--surface)', borderRadius: 14, padding: '16px 18px', marginBottom: 16, border: '1px solid var(--border)', boxShadow: 'var(--shadow)' }}>
      {/* Kind tabs */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        {(['post', 'thanks', 'poll'] as const).map(k => (
          <button key={k} onClick={() => setKind(k)}
            style={{ padding: '5px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600,
              background: kind === k ? 'var(--primary)' : 'var(--bg)', color: kind === k ? '#fff' : 'var(--text-2)' }}>
            {k === 'post' ? '📝 Пост' : k === 'thanks' ? '🙏 Благодарность' : '📊 Опрос'}
          </button>
        ))}
      </div>

      {/* Text */}
      {kind !== 'poll' && (
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder={kind === 'thanks' ? 'Слова благодарности…' : 'Что хотите сообщить коллегам?'}
          rows={3} style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
      )}

      {/* Thanks recipient */}
      {kind === 'thanks' && (
        <select value={thanksTo} onChange={e => setThanksTo(e.target.value)}
          style={{ width: '100%', marginTop: 8, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg)', color: thanksTo ? 'var(--text)' : 'var(--text-2)', fontSize: 14, fontFamily: 'inherit' }}>
          <option value="">Кому говорим спасибо…</option>
          {staff.map(s => <option key={s.id} value={s.id}>{s.display_name}</option>)}
        </select>
      )}

      {/* Poll builder */}
      {kind === 'poll' && (
        <div>
          <input value={pollQ} onChange={e => setPollQ(e.target.value)} placeholder="Вопрос опроса"
            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box', marginBottom: 8 }} />
          {pollOpts.map((o, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <input value={o} onChange={e => { const a = [...pollOpts]; a[i] = e.target.value; setPollOpts(a); }}
                placeholder={`Вариант ${i + 1}`}
                style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
              {pollOpts.length > 2 && (
                <button onClick={() => setPollOpts(ps => ps.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18 }}>×</button>
              )}
            </div>
          ))}
          {pollOpts.length < 10 && (
            <button onClick={() => setPollOpts(ps => [...ps, ''])}
              style={{ marginBottom: 8, background: 'none', border: '1px dashed var(--border)', borderRadius: 8, padding: '5px 12px', cursor: 'pointer', color: 'var(--text-2)', fontSize: 13, fontFamily: 'inherit' }}>
              + Добавить вариант
            </button>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
            <input type="checkbox" checked={pollMulti} onChange={e => setPollMulti(e.target.checked)} style={{ accentColor: 'var(--primary)', width: 15, height: 15 }} />
            Несколько вариантов
          </label>
        </div>
      )}

      {/* File upload */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
        {files.map((f, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, color: 'var(--text)' }}>
            {f.name}
            <button onClick={() => setFiles(fs => fs.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 15 }}>×</button>
          </div>
        ))}
      </div>

      {/* Links */}
      {links.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {links.map((l, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--primary)', marginBottom: 4 }}>
              🔗 {l.url}
              <button onClick={() => setLinks(ls => ls.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14 }}>×</button>
            </div>
          ))}
        </div>
      )}

      {/* Add link */}
      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
        <input value={linkUrl} onChange={e => setLinkUrl(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && addLink()}
          placeholder="Добавить ссылку (Enter)"
          style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
        <button onClick={() => fileRef.current?.click()} disabled={uploading}
          style={{ padding: '7px 12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit' }}>
          {uploading ? '…' : '📎'}
        </button>
        <input ref={fileRef} type="file" multiple style={{ display: 'none' }} onChange={e => e.target.files && uploadFiles(e.target.files)} />
      </div>

      {/* Moderation options */}
      {isMod && (
        <div style={{ display: 'flex', gap: 16, marginTop: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
            <input type="checkbox" checked={isImportant} onChange={e => setIsImportant(e.target.checked)} style={{ accentColor: '#f59e0b', width: 15, height: 15 }} />
            ❗ Важный
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
            <input type="checkbox" checked={isPinned} onChange={e => setIsPinned(e.target.checked)} style={{ accentColor: 'var(--primary)', width: 15, height: 15 }} />
            📌 Закрепить
          </label>
        </div>
      )}

      {/* Actions */}
      <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
        <button onClick={() => setExpanded(false)}
          style={{ padding: '8px 16px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 9, cursor: 'pointer', fontSize: 14, color: 'var(--text)', fontFamily: 'inherit' }}>
          Отмена
        </button>
        <button onClick={submit} disabled={sending}
          style={{ padding: '8px 20px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 9, cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', opacity: sending ? 0.6 : 1 }}>
          {sending ? '…' : 'Опубликовать'}
        </button>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function FeedPage() {
  const canView = usePerm('feed.main', 'view');
  const canEdit = usePerm('feed.main', 'edit');
  const isMod   = usePerm('feed.moderate', 'edit');
  const { display_name, role } = useContext(PermContext);
  // Need the user's own id — get it from /kviz/api/me lazily
  const [myId, setMyId] = useState<string | null>(null);

  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPosts = useCallback(async (before?: string) => {
    const url = '/kviz/api/feed/posts?limit=20' + (before ? `&before=${encodeURIComponent(before)}` : '');
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) return [];
    return (await r.json()) as FeedPost[];
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const data = await fetchPosts();
    setPosts(data);
    setHasMore(data.length === 20);
    setLoading(false);
  }, [fetchPosts]);

  const loadMore = async () => {
    if (!posts.length) return;
    setLoadingMore(true);
    const last = posts[posts.length - 1].created_at;
    const data = await fetchPosts(last);
    setPosts(ps => [...ps, ...data]);
    setHasMore(data.length === 20);
    setLoadingMore(false);
  };

  useEffect(() => {
    if (!myId) {
      fetch('/kviz/api/me', { credentials: 'include' }).then(r => r.json())
        .then((d: { id?: string }) => d.id && setMyId(d.id)).catch(() => {});
    }
    load();
  }, []);

  useLive(['feed.changed'], () => load());

  const handleReact = async (id: string, emoji: string) => {
    await fetch(`/kviz/api/feed/posts/${id}/reactions`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji }),
    });
    load();
  };

  const handleRead = async (id: string) => {
    await fetch(`/kviz/api/feed/posts/${id}/read`, { method: 'POST', credentials: 'include' });
    setPosts(ps => ps.map(p => p.id === id ? { ...p, read_by_me: true } : p));
  };

  const handleVote = async (id: string, indexes: number[]) => {
    const r = await fetch(`/kviz/api/feed/posts/${id}/vote`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ options: indexes }),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
    load();
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Удалить пост?')) return;
    const r = await fetch(`/kviz/api/feed/posts/${id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) setPosts(ps => ps.filter(p => p.id !== id));
    else toast.error('Ошибка удаления');
  };

  if (!canView) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", color: 'var(--text-2)' }}>
      Нет доступа к ленте
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)', color: 'var(--text)' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
        <div style={{ maxWidth: 680, margin: '0 auto' }}>
          <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 16, color: 'var(--text)' }}>Лента</div>

          {canEdit && <PostForm onCreated={load} isMod={isMod} />}

          {loading ? (
            <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>Загрузка…</div>
          ) : posts.length === 0 ? (
            <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>📰</div>
              <div>Лента пуста. Напишите первым!</div>
            </div>
          ) : (
            <>
              {posts.map(p => (
                <PostCard key={p.id} post={p} canEdit={canEdit} isMod={isMod}
                  myName={display_name} myId={myId}
                  onReact={handleReact} onRead={handleRead} onVote={handleVote} onDelete={handleDelete} />
              ))}
              {hasMore && (
                <div style={{ textAlign: 'center', marginTop: 8, marginBottom: 20 }}>
                  <button onClick={loadMore} disabled={loadingMore}
                    style={{ padding: '10px 24px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, cursor: 'pointer', fontSize: 14, fontFamily: 'inherit', color: 'var(--text)', fontWeight: 600 }}>
                    {loadingMore ? 'Загрузка…' : 'Загрузить ещё'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <style>{`
        @media (max-width: 640px) {
          input, textarea, select { font-size: 16px !important; }
        }
      `}</style>
    </div>
  );
}
