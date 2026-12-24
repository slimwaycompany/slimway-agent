import { useState, useEffect, useRef } from 'react';
import { apiGet, apiPost, apiPatch, apiDelete } from '../../../api';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import Modal from '../../../components/ui/Modal';
import { Icon } from '../../../components/ui/Icon';
import { Tip } from '../../../components/Tip';
import type { LucideIcon } from 'lucide-react';
import {
  Check, X, Send, Eye, EyeOff, Archive, Copy, Activity,
  MessageSquare, PlusCircle, Move, UserPlus, Calendar,
  Edit2, CheckSquare, CheckCircle, Paperclip, Tag,
  AlignLeft, Plus, ChevronDown,
} from 'lucide-react';

interface CardDetail {
  id: string;
  column_id: string;
  column_title: string;
  title: string;
  description: string | null;
  priority: 'high' | 'medium' | 'low';
  due_at: string | null;
  start_at: string | null;
  remind_before_min: number | null;
  repeat_rule: Record<string, unknown> | null;
  is_done: boolean;
  is_archived: boolean;
  lead_id: string | null;
  lead_name: string | null;
  created_by: string;
  source: string;
  assignees: { id: string; name: string }[];
  labels: { id: string; title: string; color: string }[];
  checklists: Checklist[];
  events: CardEvent[];
  watchers: { id: string; name: string }[];
  watching: boolean;
}

interface Checklist {
  id: string;
  title: string;
  items: ChecklistItem[];
}

interface ChecklistItem {
  id: string;
  title: string;
  is_done: boolean;
  sort: number;
}

interface CardEvent {
  id: string;
  kind: string;
  body: string | null;
  created_at: string;
  author_name: string;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const PRIORITY_COLORS = { high: '#EF4444', medium: '#F59E0B', low: 'var(--text-3)' };

const EVENT_KIND_ICONS: Record<string, LucideIcon> = {
  comment:    MessageSquare,
  created:    PlusCircle,
  moved:      Move,
  assigned:   UserPlus,
  due:        Calendar,
  edited:     Edit2,
  checklist:  CheckSquare,
  archived:   Archive,
  done:       CheckCircle,
  attachment: Paperclip,
  label:      Tag,
};

const DESC_COLLAPSE_LEN = 400;

export default function CardWindow({ cardId, canEdit, canStatus, canTemplates, onClose }: {
  cardId: string;
  canEdit: boolean;
  canStatus: boolean;
  canTemplates?: boolean;
  onClose: () => void;
}) {
  const [card, setCard] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [comment, setComment] = useState('');
  const [commenting, setCommenting] = useState(false);
  const [editTitle, setEditTitle] = useState(false);
  const [titleVal, setTitleVal] = useState('');
  const [editDesc, setEditDesc] = useState(false);
  const [descVal, setDescVal] = useState('');
  const [descExpanded, setDescExpanded] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [newChecklistTitle, setNewChecklistTitle] = useState('');
  const [addingChecklist, setAddingChecklist] = useState(false);
  const [showChecklistInput, setShowChecklistInput] = useState(false);
  const [newItemTexts, setNewItemTexts] = useState<Record<string, string>>({});
  const titleRef = useRef<HTMLInputElement>(null);
  const descRef  = useRef<HTMLTextAreaElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  async function load() {
    const data = await apiGet<CardDetail>(`/api/tasks/cards/${cardId}`);
    if (data) { setCard(data); setTitleVal(data.title); setDescVal(data.description ?? ''); }
    setLoading(false);
  }

  useEffect(() => { load(); }, [cardId]);
  useEffect(() => { if (editTitle && titleRef.current) titleRef.current.focus(); }, [editTitle]);
  useEffect(() => { if (editDesc && descRef.current) descRef.current.focus(); }, [editDesc]);

  async function patch(body: Record<string, unknown>) {
    const res = await apiPatch<{ ok: boolean }>(`/api/tasks/cards/${cardId}`, body);
    if (!res?.ok) { toast.error('Не удалось сохранить'); return false; }
    await load();
    return true;
  }

  async function saveTitle() {
    if (!titleVal.trim()) return;
    await patch({ title: titleVal.trim() });
    setEditTitle(false);
  }

  async function saveDesc() {
    await patch({ description: descVal || null });
    setEditDesc(false);
  }

  async function toggleDone() {
    if (!canStatus) return;
    await patch({ is_done: !card!.is_done });
  }

  async function postComment() {
    if (!comment.trim()) return;
    setCommenting(true);
    const res = await apiPost<{ ok: boolean }>(`/api/tasks/cards/${cardId}/events`, { kind: 'comment', body: comment.trim() });
    setCommenting(false);
    if (res?.ok) { setComment(''); load(); } else toast.error('Не удалось отправить');
  }

  async function deleteComment(eventId: string) {
    const ok = await showConfirm('Удалить комментарий?');
    if (!ok) return;
    const res = await apiDelete<{ ok: boolean }>(`/api/tasks/events/${eventId}`);
    if (res?.ok) load(); else toast.error('Не удалось удалить');
  }

  async function toggleWatch() {
    if (!card) return;
    if (card.watching) {
      await apiDelete(`/api/tasks/cards/${cardId}/watch`);
    } else {
      await apiPost(`/api/tasks/cards/${cardId}/watch`, {});
    }
    load();
  }

  async function toggleCheckItem(_clId: string, itemId: string, done: boolean) {
    await apiPatch(`/api/tasks/items/${itemId}`, { is_done: done });
    load();
  }

  async function addChecklistItem(clId: string) {
    const text = (newItemTexts[clId] ?? '').trim();
    if (!text) return;
    await apiPost<{ ok: boolean }>(`/api/tasks/checklists/${clId}/items`, { title: text });
    setNewItemTexts(p => ({ ...p, [clId]: '' }));
    load();
  }

  async function addChecklist() {
    if (!newChecklistTitle.trim()) return;
    setAddingChecklist(true);
    const res = await apiPost<{ ok: boolean }>(`/api/tasks/cards/${cardId}/checklists`, { title: newChecklistTitle.trim() });
    setAddingChecklist(false);
    if (res?.ok) { setNewChecklistTitle(''); setShowChecklistInput(false); load(); }
    else toast.error('Не удалось создать чеклист');
  }

  async function archiveCard() {
    const ok = await showConfirm('Перенести карточку в архив?');
    if (!ok) return;
    const res = await apiPatch<{ ok: boolean }>(`/api/tasks/cards/${cardId}`, { is_archived: true });
    if (res?.ok) { onClose(); } else toast.error('Не удалось архивировать');
  }

  async function saveAsTemplate() {
    await apiPost(`/api/tasks/cards/${cardId}/save-as-template`, { template_name: card!.title })
      .then(() => toast.success('Шаблон сохранён'))
      .catch(() => toast.error('Не удалось сохранить шаблон'));
  }

  if (loading || !card) return (
    <Modal title="" onClose={onClose}>
      <div style={{ padding: 32, color: 'var(--text-2)' }}>Загрузка…</div>
    </Modal>
  );

  const doneChk = card.checklists.flatMap(c => c.items).filter(i => i.is_done).length;
  const totalChk = card.checklists.flatMap(c => c.items).length;
  const comments = card.events.filter(e => e.kind === 'comment');
  const events = card.events.filter(e => e.kind !== 'comment');
  const descLong = (card.description?.length ?? 0) > DESC_COLLAPSE_LEN;
  const descDisplay = descLong && !descExpanded
    ? (card.description ?? '').slice(0, DESC_COLLAPSE_LEN) + '…'
    : (card.description ?? '');

  return (
    <Modal title="" onClose={onClose} wide>
      <div style={{
        display: 'flex', flexDirection: 'column', width: '100%',
        maxWidth: 1080, maxHeight: '90vh', overflow: 'hidden',
      }}>
        {/* Top bar: column selector + title + close */}
        <div style={{ padding: '16px 20px 12px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Row 1: column dropdown + meta + close */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Tip id="tasks.card.column">
              <select
                defaultValue={card.column_id}
                onChange={e => canEdit && patch({ column_id: e.target.value })}
                disabled={!canEdit}
                style={{ padding: '4px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: canEdit ? 'pointer' : 'default' }}
              >
                <option value={card.column_id}>{card.column_title}</option>
              </select>
            </Tip>
            {card.lead_name && <span style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 500 }}>{card.lead_name}</span>}
            {card.source !== 'manual' && <span style={{ fontSize: 11, background: 'var(--border)', borderRadius: 4, padding: '1px 5px', color: 'var(--text-3)' }}>{card.source}</span>}
            {card.repeat_rule && (
              <Tip id="tasks.card.repeat">
                <span style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 600 }}>↻ Повтор</span>
              </Tip>
            )}
            <div style={{ flex: 1 }} />
            <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 4, borderRadius: 6 }}>
              <Icon icon={X} size={18} />
            </button>
          </div>

          {/* Row 2: circle checkbox + big title */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <Tip id="tasks.card.done">
              <button
                onClick={toggleDone}
                disabled={!canStatus}
                style={{
                  marginTop: 2, flexShrink: 0, width: 24, height: 24, borderRadius: '50%',
                  border: `2px solid ${card.is_done ? 'var(--primary)' : 'var(--border)'}`,
                  background: card.is_done ? 'var(--primary)' : 'transparent',
                  cursor: canStatus ? 'pointer' : 'default',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  transition: 'background .15s, border-color .15s',
                }}
              >
                {card.is_done && <Icon icon={Check} size={13} style={{ color: '#fff' }} />}
              </button>
            </Tip>
            <div style={{ flex: 1 }}>
              {editTitle ? (
                <input
                  ref={titleRef}
                  value={titleVal}
                  onChange={e => setTitleVal(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveTitle(); if (e.key === 'Escape') { setEditTitle(false); setTitleVal(card.title); } }}
                  onBlur={saveTitle}
                  style={{ width: '100%', fontSize: 20, fontWeight: 700, padding: '4px 8px', border: '1.5px solid var(--primary)', borderRadius: 7, background: 'var(--input-bg)', color: 'var(--text)', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                />
              ) : (
                <h2
                  onClick={() => canEdit && setEditTitle(true)}
                  style={{ margin: 0, fontSize: 20, fontWeight: 700, color: card.is_done ? 'var(--text-3)' : 'var(--text)', cursor: canEdit ? 'pointer' : 'default', textDecoration: card.is_done ? 'line-through' : 'none', lineHeight: 1.3 }}
                >
                  {card.title}
                </h2>
              )}
            </div>
          </div>

          {/* Row 3: action buttons */}
          {canEdit && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingLeft: 36 }}>
              <ActionBtn icon={Plus} label="Добавить" onClick={() => setShowChecklistInput(v => !v)} tip="tasks.card.action.add" />
              <ActionBtn icon={Tag} label="Метки" onClick={() => {/* labels editor TODO */}} tip="tasks.card.action.labels" />
              <ActionBtn icon={Calendar} label="Даты" onClick={() => {/* date editor TODO */}} tip="tasks.card.action.dates" />
              <ActionBtn icon={CheckSquare} label="Чек-лист" onClick={() => setShowChecklistInput(v => !v)} tip="tasks.card.action.checklist" />
              <ActionBtn icon={UserPlus} label="Участники" onClick={() => {/* assignees editor TODO */}} tip="tasks.card.action.assignees" />
            </div>
          )}
        </div>

        {/* Body: left + right columns */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
          {/* Left main column */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>

            {/* Quick sidebar on mobile (≤640) */}
            <SidebarSummary card={card} totalChk={totalChk} doneChk={doneChk} canEdit={canEdit} onPatch={patch} onToggleWatch={toggleWatch} onArchive={archiveCard} onSaveTemplate={canTemplates ? saveAsTemplate : undefined} />

            {/* Description */}
            <section>
              <SectionHead icon={AlignLeft} label="Описание" extra={
                canEdit ? (
                  <button onClick={() => setEditDesc(true)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 12, padding: '2px 6px', borderRadius: 5, fontFamily: 'inherit' }}>
                    <Icon icon={Edit2} size={12} /> Изменить
                  </button>
                ) : undefined
              } />
              {editDesc ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <textarea
                    ref={descRef}
                    value={descVal}
                    onChange={e => setDescVal(e.target.value)}
                    rows={5}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', resize: 'vertical', outline: 'none', boxSizing: 'border-box' }}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={saveDesc} style={btnPrimary}>Сохранить</button>
                    <button onClick={() => { setEditDesc(false); setDescVal(card.description ?? ''); }} style={btnSecondary}>Отмена</button>
                  </div>
                </div>
              ) : (
                <div>
                  <div
                    onClick={() => canEdit && setEditDesc(true)}
                    style={{ fontSize: 13, color: card.description ? 'var(--text)' : 'var(--text-3)', cursor: canEdit ? 'pointer' : 'default', padding: '8px 10px', borderRadius: 8, border: '1px solid transparent', transition: 'border-color .15s', lineHeight: 1.6, whiteSpace: 'pre-wrap', minHeight: 36 }}
                    onMouseEnter={e => canEdit && (e.currentTarget.style.borderColor = 'var(--border)')}
                    onMouseLeave={e => (e.currentTarget.style.borderColor = 'transparent')}
                  >
                    {descDisplay || (canEdit ? 'Нажмите, чтобы добавить описание…' : '—')}
                  </div>
                  {descLong && (
                    <button onClick={() => setDescExpanded(v => !v)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 12, padding: '4px 10px', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Icon icon={ChevronDown} size={12} style={{ transform: descExpanded ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} />
                      {descExpanded ? 'Скрыть' : 'Показать больше'}
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Add checklist input */}
            {canEdit && showChecklistInput && (
              <section>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    autoFocus
                    value={newChecklistTitle}
                    onChange={e => setNewChecklistTitle(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') addChecklist(); if (e.key === 'Escape') setShowChecklistInput(false); }}
                    placeholder="Название чек-листа…"
                    style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none' }}
                  />
                  <button onClick={addChecklist} disabled={addingChecklist || !newChecklistTitle.trim()} style={{ ...btnSmall, opacity: addingChecklist || !newChecklistTitle.trim() ? 0.5 : 1 }}>Создать</button>
                </div>
              </section>
            )}

            {/* Checklists */}
            {card.checklists.map(cl => (
              <section key={cl.id}>
                <SectionHead icon={CheckSquare} label={cl.title} extra={cl.items.length > 0 ? `${cl.items.filter(i => i.is_done).length}/${cl.items.length}` : undefined} />
                {cl.items.length > 0 && (
                  <div style={{ marginBottom: 8, height: 4, borderRadius: 4, background: 'var(--border)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.round(cl.items.filter(i => i.is_done).length / cl.items.length * 100)}%`, height: '100%', background: 'var(--primary)', transition: 'width .3s' }} />
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {cl.items.map(item => (
                    <div key={item.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0' }}>
                      <input type="checkbox" checked={item.is_done} onChange={e => toggleCheckItem(cl.id, item.id, e.target.checked)} disabled={!canEdit} style={{ marginTop: 2, flexShrink: 0, accentColor: 'var(--primary)', cursor: canEdit ? 'pointer' : 'default' }} />
                      <span style={{ fontSize: 13, color: item.is_done ? 'var(--text-3)' : 'var(--text)', textDecoration: item.is_done ? 'line-through' : 'none' }}>{item.title}</span>
                    </div>
                  ))}
                  {canEdit && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <input
                        value={newItemTexts[cl.id] ?? ''}
                        onChange={e => setNewItemTexts(p => ({ ...p, [cl.id]: e.target.value }))}
                        onKeyDown={e => { if (e.key === 'Enter') addChecklistItem(cl.id); }}
                        placeholder="Новый пункт…"
                        style={{ flex: 1, padding: '5px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', outline: 'none' }}
                      />
                      <button onClick={() => addChecklistItem(cl.id)} style={btnSmall}>+</button>
                    </div>
                  )}
                </div>
              </section>
            ))}
          </div>

          {/* Right column: comments + events */}
          <div style={{ width: 300, flexShrink: 0, borderLeft: '1px solid var(--border)', overflowY: 'auto', padding: '16px 14px', display: 'flex', flexDirection: 'column', gap: 16 }}>

            {/* Priority + due in sidebar on desktop */}
            <div className="card-sidebar-meta" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <SidebarBlock label="Приоритет">
                <Tip id="tasks.card.priority">
                  <select value={card.priority} onChange={e => canEdit && patch({ priority: e.target.value })} disabled={!canEdit}
                    style={{ width: '100%', padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: PRIORITY_COLORS[card.priority] ?? 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: canEdit ? 'pointer' : 'default', fontWeight: 600 }}>
                    <option value="low">Низкий</option>
                    <option value="medium">Средний</option>
                    <option value="high">Высокий</option>
                  </select>
                </Tip>
              </SidebarBlock>

              <SidebarBlock label="Срок">
                <Tip id="tasks.card.due">
                  <input type="date" value={card.due_at ? card.due_at.slice(0, 10) : ''} onChange={e => canEdit && patch({ due_at: e.target.value || null })} disabled={!canEdit}
                    style={{ width: '100%', padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: canEdit ? 'pointer' : 'default', boxSizing: 'border-box' }} />
                </Tip>
              </SidebarBlock>

              {card.labels.length > 0 && (
                <SidebarBlock label="Метки">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {card.labels.map(l => (
                      <span key={l.id} style={{ background: l.color, color: '#fff', borderRadius: 4, padding: '2px 7px', fontSize: 11, fontWeight: 600 }}>{l.title}</span>
                    ))}
                  </div>
                </SidebarBlock>
              )}

              <SidebarBlock label="Исполнители">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {card.assignees.length === 0 && <span style={{ fontSize: 12, color: 'var(--text-3)' }}>—</span>}
                  {card.assignees.map(a => (
                    <span key={a.id} style={{ fontSize: 12, color: 'var(--text)', background: 'var(--bg)', borderRadius: 6, padding: '3px 7px' }}>{a.name}</span>
                  ))}
                </div>
              </SidebarBlock>

              <SidebarBlock label="">
                <Tip id="tasks.card.watch">
                  <button onClick={toggleWatch}
                    style={{ width: '100%', padding: '5px 8px', borderRadius: 7, border: `1.5px solid ${card.watching ? 'var(--primary)' : 'var(--border)'}`, background: card.watching ? 'color-mix(in srgb, var(--primary) 10%, var(--bg))' : 'var(--bg)', color: card.watching ? 'var(--primary)' : 'var(--text-2)', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontFamily: 'inherit' }}>
                    <Icon icon={card.watching ? EyeOff : Eye} size={13} />
                    {card.watching ? 'Отписаться' : 'Следить'}
                  </button>
                </Tip>
              </SidebarBlock>

              {canEdit && (
                <SidebarBlock label="">
                  <button onClick={archiveCard} style={{ width: '100%', padding: '5px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'none', color: 'var(--text-3)', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontFamily: 'inherit' }}>
                    <Icon icon={Archive} size={13} /> В архив
                  </button>
                  {canTemplates && (
                    <Tip id="tasks.template.save">
                      <button onClick={saveAsTemplate} style={{ width: '100%', marginTop: 4, padding: '5px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'none', color: 'var(--text-3)', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontFamily: 'inherit' }}>
                        <Icon icon={Copy} size={13} /> Сохранить как шаблон
                      </button>
                    </Tip>
                  )}
                </SidebarBlock>
              )}
            </div>

            {/* Separator */}
            <div style={{ height: 1, background: 'var(--border)' }} />

            {/* Comments section */}
            <div>
              <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Комментарии и события</span>
                {events.length > 0 && (
                  <button onClick={() => setShowDetails(v => !v)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 11, fontFamily: 'inherit' }}>
                    {showDetails ? 'Скрыть детали' : 'Показать подробности'}
                  </button>
                )}
              </div>

              {/* Comment input */}
              <Tip id="tasks.card.comment">
                <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                  <textarea
                    ref={commentRef}
                    value={comment}
                    onChange={e => setComment(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) postComment(); }}
                    placeholder="Комментарий… (Ctrl+Enter)"
                    rows={2}
                    style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', resize: 'none', outline: 'none' }}
                  />
                  <button onClick={postComment} disabled={commenting || !comment.trim()} style={{ ...btnSmall, alignSelf: 'flex-end', opacity: commenting || !comment.trim() ? 0.5 : 1 }}>
                    <Icon icon={Send} size={13} />
                  </button>
                </div>
              </Tip>

              {/* Event feed */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {comments.map(ev => (
                  <div key={ev.id} style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
                    <div style={{ width: 26, height: 26, borderRadius: '50%', background: 'color-mix(in srgb, var(--primary) 15%, var(--bg))', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <Icon icon={MessageSquare} size={12} style={{ color: 'var(--primary)' }} />
                    </div>
                    <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 8, padding: '7px 10px' }}>
                      <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3, display: 'flex', justifyContent: 'space-between' }}>
                        <b style={{ color: 'var(--text-2)' }}>{ev.author_name}</b>
                        <span>{formatDate(ev.created_at)}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text)', whiteSpace: 'pre-wrap' }}>{ev.body}</div>
                      <button onClick={() => deleteComment(ev.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 11, padding: 0, fontFamily: 'inherit', marginTop: 4 }}>удалить</button>
                    </div>
                  </div>
                ))}
                {showDetails && events.map(ev => (
                  <div key={ev.id} style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 11, color: 'var(--text-3)' }}>
                    <Icon icon={EVENT_KIND_ICONS[ev.kind] ?? Activity} size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                    <span><b style={{ color: 'var(--text-2)' }}>{ev.author_name}</b> · {ev.kind} · {formatDate(ev.created_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function ActionBtn({ icon, label, onClick, tip }: { icon: LucideIcon; label: string; onClick: () => void; tip: string }) {
  return (
    <Tip id={tip}>
      <button onClick={onClick}
        style={{ padding: '5px 10px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--bg)', color: 'var(--text-2)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, transition: 'border-color .15s, color .15s' }}
        onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--primary)'; e.currentTarget.style.color = 'var(--primary)'; }}
        onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.color = 'var(--text-2)'; }}
      >
        <Icon icon={icon} size={12} />
        {label}
      </button>
    </Tip>
  );
}

function SectionHead({ icon, label, extra }: { icon: LucideIcon; label: string; extra?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 8 }}>
      <Icon icon={icon} size={15} style={{ color: 'var(--text-2)' }} />
      <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-2)' }}>{label}</span>
      {extra && <span style={{ marginLeft: 'auto' }}>{extra}</span>}
    </div>
  );
}

function SidebarBlock({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      {label && <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 5 }}>{label}</div>}
      {children}
    </div>
  );
}

// Summary shown on mobile only (≤640px) in left column before description
function SidebarSummary({ card, totalChk, doneChk, canEdit, onPatch, onToggleWatch, onArchive, onSaveTemplate }: {
  card: CardDetail; totalChk: number; doneChk: number; canEdit: boolean;
  onPatch: (body: Record<string, unknown>) => Promise<boolean>;
  onToggleWatch: () => void;
  onArchive: () => void;
  onSaveTemplate?: () => void;
}) {
  return (
    <div className="card-sidebar-mobile" style={{ display: 'none', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <select value={card.priority} onChange={e => canEdit && onPatch({ priority: e.target.value })} disabled={!canEdit}
          style={{ padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: PRIORITY_COLORS[card.priority], fontSize: 12, fontFamily: 'inherit', fontWeight: 600 }}>
          <option value="low">Низкий</option>
          <option value="medium">Средний</option>
          <option value="high">Высокий</option>
        </select>
        <input type="date" value={card.due_at ? card.due_at.slice(0, 10) : ''} onChange={e => canEdit && onPatch({ due_at: e.target.value || null })} disabled={!canEdit}
          style={{ padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit' }} />
      </div>
      {totalChk > 0 && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Прогресс: {doneChk}/{totalChk}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button onClick={onToggleWatch} style={{ padding: '5px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'none', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
          <Icon icon={card.watching ? EyeOff : Eye} size={12} /> {card.watching ? 'Отписаться' : 'Следить'}
        </button>
        {canEdit && (
          <button onClick={onArchive} style={{ padding: '5px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'none', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
            <Icon icon={Archive} size={12} /> В архив
          </button>
        )}
        {onSaveTemplate && (
          <button onClick={onSaveTemplate} style={{ padding: '5px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'none', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
            <Icon icon={Copy} size={12} /> Шаблон
          </button>
        )}
      </div>
    </div>
  );
}

const btnPrimary: React.CSSProperties = {
  padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none',
  borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  display: 'flex', alignItems: 'center', gap: 4,
};
const btnSecondary: React.CSSProperties = {
  padding: '7px 14px', background: 'none', border: '1px solid var(--border)', borderRadius: 8,
  fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)',
};
const btnSmall: React.CSSProperties = {
  padding: '5px 10px', background: 'var(--primary)', color: '#fff', border: 'none',
  borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  display: 'flex', alignItems: 'center', gap: 4,
};
