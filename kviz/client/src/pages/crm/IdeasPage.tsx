import { useState, useEffect } from 'react';
import { useLive } from '../../lib/live';
import { usePerm } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { PageFrame } from '../../components/ui/PageFrame';
import { PageToolbar } from '../../components/ui/PageToolbar';
import { Card } from '../../components/ui/Card';

type IdeaStatus = 'new' | 'accepted' | 'in_progress' | 'implemented' | 'rejected';
type Idea = {
  id: string; author_id: string | null; author_name: string | null;
  is_anonymous: boolean; title: string; text: string;
  status: IdeaStatus; status_comment: string | null; reward: string | null;
  status_changed_at: string | null; created_at: string;
  likes: number; liked_by_me: boolean; is_mine: boolean;
};

const STATUS_LABEL: Record<IdeaStatus, string> = {
  new: 'Новая', accepted: 'Принята', in_progress: 'В работе',
  implemented: 'Внедрена', rejected: 'Отклонена',
};
const STATUS_COLOR: Record<IdeaStatus, string> = {
  new: 'var(--text-3)', accepted: 'var(--brand)', in_progress: 'var(--accent)',
  implemented: 'var(--success)', rejected: 'var(--danger)',
};
const STATUS_BG: Record<IdeaStatus, string> = {
  new: 'var(--surface-2)', accepted: 'rgba(2,189,182,.12)', in_progress: 'rgba(38,61,217,.12)',
  implemented: 'var(--success-soft)', rejected: 'var(--danger-soft)',
};
const ALL_STATUSES = ['all', 'new', 'accepted', 'in_progress', 'implemented', 'rejected'] as const;

function fmtDate(s: string) {
  const d = new Date(s);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

// ── Idea card ─────────────────────────────────────────────────────────────────

function IdeaCard({ idea, canManage, onLike, onDelete, onManage }: {
  idea: Idea; canManage: boolean;
  onLike: (id: string) => void;
  onDelete: (id: string) => void;
  onManage: (idea: Idea) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <Card style={{
      marginBottom: 10,
      border: idea.status === 'implemented' ? '2px solid var(--success)' : '1px solid var(--card-edge)',
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <span style={{
              fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6,
              background: STATUS_BG[idea.status], color: STATUS_COLOR[idea.status],
            }}>{STATUS_LABEL[idea.status]}</span>
            {idea.reward && <span style={{ fontSize: 11, background: 'var(--warning-soft)', color: 'var(--warning)', borderRadius: 6, padding: '2px 8px', fontWeight: 600 }}>🎁 {idea.reward}</span>}
          </div>
          <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', marginBottom: 4 }}>{idea.title}</div>
          {idea.text && (
            <div style={{ fontSize: 13, color: 'var(--text-2)', lineHeight: 1.5 }}>
              {expanded || idea.text.length <= 150 ? idea.text : idea.text.slice(0, 150) + '…'}
              {idea.text.length > 150 && (
                <button onClick={() => setExpanded(e => !e)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 12, padding: '0 4px', fontFamily: 'inherit' }}>
                  {expanded ? 'Свернуть' : 'Читать'}
                </button>
              )}
            </div>
          )}
          {idea.status_comment && (
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-2)', background: 'var(--bg)', borderRadius: 7, padding: '6px 10px', borderLeft: `3px solid ${STATUS_COLOR[idea.status]}` }}>
              {idea.status_comment}
            </div>
          )}
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-2)', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <span>👤 {idea.author_name || 'Аноним'}</span>
            <span>{fmtDate(idea.created_at)}</span>
          </div>
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8, flexShrink: 0 }}>
          <button onClick={() => onLike(idea.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: 5, padding: '5px 11px', borderRadius: 20,
              border: `1px solid ${idea.liked_by_me ? 'var(--primary)' : 'var(--border)'}`,
              background: idea.liked_by_me ? 'var(--primary-soft)' : 'var(--bg)',
              cursor: 'pointer', fontSize: 15, fontFamily: 'inherit',
            }}>
            👍 <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-2)' }}>{idea.likes || ''}</span>
          </button>
          {canManage && (
            <button onClick={() => onManage(idea)}
              style={{ padding: '4px 10px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 12, color: 'var(--text)', fontFamily: 'inherit' }}>
              Управление
            </button>
          )}
          {idea.is_mine && idea.status === 'new' && (
            <button onClick={() => onDelete(idea.id)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18, padding: '0 2px' }} title="Удалить">×</button>
          )}
        </div>
      </div>
    </Card>
  );
}

// ── Manage panel ──────────────────────────────────────────────────────────────

function ManagePanel({ idea, onClose, onSaved }: { idea: Idea; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState<IdeaStatus>(idea.status);
  const [comment, setComment] = useState(idea.status_comment || '');
  const [reward, setReward] = useState(idea.reward || '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const r = await fetch(`/kviz/api/ideas/${idea.id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, status_comment: comment, reward: status === 'implemented' ? reward : '' }),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); setSaving(false); return; }
    toast.success('Сохранено');
    setSaving(false);
    onSaved();
    onClose();
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={onClose} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.3)' }} />
      <div style={{ position: 'relative', background: 'var(--surface)', borderRadius: '16px 16px 0 0', padding: 24, width: '100%', maxWidth: 520, zIndex: 1 }} className="ideas-manage-panel">
        <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 16, color: 'var(--text)' }}>{idea.title}</div>

        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Статус</div>
          <select value={status} onChange={e => setStatus(e.target.value as IdeaStatus)}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit' }}>
            {(['new','accepted','in_progress','implemented','rejected'] as IdeaStatus[]).map(s => (
              <option key={s} value={s}>{STATUS_LABEL[s]}</option>
            ))}
          </select>
        </div>

        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Комментарий для автора</div>
          <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3}
            placeholder="Объяснение решения…"
            style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
        </div>

        {status === 'implemented' && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Награда автору</div>
            <input value={reward} onChange={e => setReward(e.target.value)} placeholder="Опционально: бонус, слова и т.п."
              style={{ width: '100%', padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box' }} />
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
          <button onClick={onClose}
            style={{ flex: 1, padding: '11px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, cursor: 'pointer', fontSize: 14, color: 'var(--text)', fontFamily: 'inherit', fontWeight: 600 }}>
            Отмена
          </button>
          <button onClick={save} disabled={saving}
            style={{ flex: 1, padding: '11px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', opacity: saving ? 0.6 : 1 }}>
            {saving ? '…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function IdeasPage() {
  const canView   = usePerm('ideas.main', 'view');
  const canEdit   = usePerm('ideas.main', 'edit');
  const canManage = usePerm('ideas.manage', 'edit');

  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sort, setSort] = useState<'new' | 'popular'>('new');
  const [managingIdea, setManagingIdea] = useState<Idea | null>(null);

  // Submit form state
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [isAnon, setIsAnon] = useState(false);
  const [sending, setSending] = useState(false);
  const [formOpen, setFormOpen] = useState(false);

  const load = async () => {
    setLoading(true);
    const params = new URLSearchParams({ sort });
    if (statusFilter !== 'all') params.set('status', statusFilter);
    const r = await fetch('/kviz/api/ideas?' + params, { credentials: 'include' });
    const d = await r.json();
    setIdeas(Array.isArray(d) ? d : []);
    setLoading(false);
  };

  useEffect(() => { load(); }, [statusFilter, sort]);
  useLive(['feed.changed'], () => load());

  const handleLike = async (id: string) => {
    const r = await fetch(`/kviz/api/ideas/${id}/like`, { method: 'POST', credentials: 'include' });
    if (r.ok) {
      setIdeas(is => is.map(idea =>
        idea.id !== id ? idea : {
          ...idea,
          liked_by_me: !idea.liked_by_me,
          likes: idea.liked_by_me ? idea.likes - 1 : idea.likes + 1,
        }
      ));
    }
  };

  const handleDelete = async (id: string) => {
    if (!await showConfirm('Удалить идею?')) return;
    const r = await fetch(`/kviz/api/ideas/${id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) setIdeas(is => is.filter(i => i.id !== id));
    else toast.error('Ошибка удаления');
  };

  const submit = async () => {
    if (!title.trim()) { toast.error('Укажите суть идеи'); return; }
    setSending(true);
    const r = await fetch('/kviz/api/ideas', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, text, is_anonymous: isAnon }),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); setSending(false); return; }
    setTitle(''); setText(''); setIsAnon(false); setFormOpen(false);
    setSending(false);
    toast.success('Идея отправлена');
    load();
  };

  if (!canView) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", color: 'var(--text-2)' }}>
      Нет доступа к идеям
    </div>
  );

  const statusCounts: Record<string, number> = { all: ideas.length };
  for (const idea of ideas) statusCounts[idea.status] = (statusCounts[idea.status] || 0) + 1;

  const statusPills = ALL_STATUSES.map(s => ({
    id: s,
    label: s === 'all' ? `Все ${ideas.length > 0 ? '' : ''}` : STATUS_LABEL[s as IdeaStatus],
    count: s === 'all' ? undefined : (statusCounts[s] || undefined),
    active: statusFilter === s,
    onClick: () => setStatusFilter(s),
  }));

  return (
    <PageFrame tone="open" style={{ height: '100dvh' as React.CSSProperties['height'], flexDirection: 'column' }}>
      <PageToolbar
        title="Идеи"
        titleCount={ideas.length}
        action={canEdit ? { label: '+ Идея', onClick: () => setFormOpen(o => !o) } : undefined}
        pills={statusPills}
      >
        <div style={{ display: 'inline-flex', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 11, padding: 3, gap: 2, marginLeft: 'auto' }}>
          {(['new', 'popular'] as const).map(s => (
            <button key={s} onClick={() => setSort(s)}
              style={{ background: sort === s ? 'var(--seg-on-bg)' : 'transparent', color: sort === s ? 'var(--seg-on-text)' : 'var(--text-2)', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: sort === s ? 700 : 600, fontSize: 12, height: 32, padding: '0 12px', borderRadius: 9, whiteSpace: 'nowrap' as const }}>
              {s === 'new' ? '🕐 Новые' : '🔥 Популярные'}
            </button>
          ))}
        </div>
      </PageToolbar>

      {/* Add idea modal */}
      {formOpen && canEdit && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={e => { if (e.target === e.currentTarget) setFormOpen(false); }}>
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.35)' }} onClick={() => setFormOpen(false)} />
          <div style={{ position: 'relative', background: 'var(--surface)', borderRadius: 16, padding: 24, width: 'min(480px,96vw)', boxShadow: '0 8px 40px rgba(0,0,0,.25)', zIndex: 1 }}>
            <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 16, color: 'var(--text)' }}>Новая идея</div>
            <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Суть идеи (кратко)"
              style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box' as const, marginBottom: 10 }} />
            <textarea value={text} onChange={e => setText(e.target.value)} placeholder="Подробности, обоснование…" rows={4}
              style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' as const, marginBottom: 12 }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' as const, gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
                <input type="checkbox" checked={isAnon} onChange={e => setIsAnon(e.target.checked)} style={{ accentColor: 'var(--primary)', width: 15, height: 15 }} />
                Анонимно
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => setFormOpen(false)}
                  style={{ padding: '9px 16px', background: 'var(--border)', border: 'none', borderRadius: 10, cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit' }}>
                  Отмена
                </button>
                <button onClick={submit} disabled={sending}
                  style={{ padding: '9px 20px', background: 'var(--act)', color: 'var(--on-act)', border: 'none', borderRadius: 10, cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
                  {sending ? '…' : 'Отправить'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 16px 24px' }}>
        <div style={{ maxWidth: 680, margin: '0 auto' }}>

          {/* List */}
          {loading ? (
            <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>Загрузка…</div>
          ) : ideas.length === 0 ? (
            <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>💡</div>
              <div>Пока нет идей. Предложите первым!</div>
            </div>
          ) : (
            ideas.map(idea => (
              <IdeaCard key={idea.id} idea={idea} canManage={canManage}
                onLike={handleLike} onDelete={handleDelete} onManage={setManagingIdea} />
            ))
          )}
        </div>
      </div>

      {managingIdea && (
        <ManagePanel idea={managingIdea} onClose={() => setManagingIdea(null)} onSaved={load} />
      )}

      <style>{`
        @media (max-width: 640px) {
          input, textarea, select { font-size: 16px !important; }
        }
        @media (min-width: 641px) {
          .ideas-manage-panel {
            border-radius: 14px !important;
            bottom: auto !important;
            top: 50% !important;
            transform: translateY(-50%);
            position: fixed !important;
            left: 50% !important;
            transform: translate(-50%, -50%) !important;
          }
        }
      `}</style>
    </PageFrame>
  );
}
