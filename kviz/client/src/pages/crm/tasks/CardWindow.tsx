import { useState, useEffect, useRef, useCallback } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { apiGet, apiPost, apiPatch, apiDelete } from '../../../api';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import { Icon } from '../../../components/ui/Icon';
import { Tip } from '../../../components/Tip';
import type { LucideIcon } from 'lucide-react';
import {
  Check, X, Send, Eye, EyeOff, Archive, Copy, Activity,
  MessageSquare, PlusCircle, Move, UserPlus, Calendar,
  Edit2, CheckSquare, CheckCircle, Paperclip, Tag,
  AlignLeft, ChevronDown, ChevronRight,
} from 'lucide-react';

interface CardDetail {
  id: string;
  column_id: string;
  column_title: string;
  board_id: string | null;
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
  created_by_name?: string;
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
  text: string;
  done: boolean;
  sort: number;
}

interface CardEvent {
  id: string;
  kind: string;
  text: string | null;
  created_at: string;
  user_name: string;
}

interface StaffMember {
  id: string;
  display_name: string | null;
  login: string;
}

interface ColItem {
  id: string;
  name: string;
  is_done?: boolean;
}

interface LabelItem {
  id: string;
  title: string;
  color: string;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const PRIORITY_COLORS = { high: '#EF4444', medium: '#F59E0B', low: 'var(--text-3)' };
const PRIORITY_LABELS = { high: 'Высокий', medium: 'Средний', low: 'Низкий' };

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
type PickerType = 'assignee' | 'watcher' | 'label' | 'due' | 'move' | null;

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
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [allColumns, setAllColumns] = useState<ColItem[]>([]);
  const [allLabels, setAllLabels] = useState<LabelItem[]>([]);
  const [pickerType, setPickerType] = useState<PickerType>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const descRef  = useRef<HTMLTextAreaElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  async function load() {
    const data = await apiGet<CardDetail>(`/api/tasks/cards/${cardId}`);
    if (data) {
      setCard(data);
      setTitleVal(data.title);
      setDescVal(data.description ?? '');
      // load columns for move picker once we have board_id
      if (data.board_id) {
        apiGet<ColItem[]>(`/api/tasks/columns?board_id=${data.board_id}`)
          .then(cols => { if (Array.isArray(cols)) setAllColumns(cols); })
          .catch(() => {});
      }
    }
    setLoading(false);
  }

  useEffect(() => {
    load();
    apiGet<{ staff: StaffMember[] }>('/api/tasks/staff')
      .then(r => { if (r?.staff) setStaff(r.staff); })
      .catch(() => {});
    apiGet<LabelItem[]>('/api/tasks/labels')
      .then(r => { if (Array.isArray(r)) setAllLabels(r); })
      .catch(() => {});
  }, [cardId]);

  useEffect(() => { if (editTitle && titleRef.current) titleRef.current.focus(); }, [editTitle]);
  useEffect(() => { if (editDesc && descRef.current) descRef.current.focus(); }, [editDesc]);

  // close picker on outside click
  useEffect(() => {
    if (!pickerType) return;
    function handler(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerType(null);
      }
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [pickerType]);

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
    await apiPatch(`/api/tasks/items/${itemId}`, { done });
    load();
  }

  async function addChecklistItem(clId: string) {
    const text = (newItemTexts[clId] ?? '').trim();
    if (!text) return;
    await apiPost<{ ok: boolean }>(`/api/tasks/checklists/${clId}/items`, { text });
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

  async function toggleAssignee(staffId: string) {
    if (!card) return;
    const ids = card.assignees.map(a => a.id);
    const next = ids.includes(staffId) ? ids.filter(id => id !== staffId) : [...ids, staffId];
    await patch({ assignee_ids: next });
  }

  async function toggleWatcher(staffId: string) {
    if (!card) return;
    const ids = card.watchers.map(w => w.id);
    const next = ids.includes(staffId) ? ids.filter(id => id !== staffId) : [...ids, staffId];
    await patch({ watcher_ids: next });
  }

  async function toggleLabel(labelId: string) {
    if (!card) return;
    const ids = card.labels.map(l => l.id);
    const next = ids.includes(labelId) ? ids.filter(id => id !== labelId) : [...ids, labelId];
    await patch({ label_ids: next });
  }

  async function moveToColumn(colId: string) {
    if (!card || colId === card.column_id) { setPickerType(null); return; }
    setPickerType(null);
    await patch({ column_id: colId });
  }

  const togglePicker = useCallback((type: PickerType) => {
    setPickerType(prev => prev === type ? null : type);
  }, []);

  if (loading || !card) return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 999 }} />
        <Dialog.Content style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', zIndex: 1000, padding: 32, background: 'var(--surface)', borderRadius: 20, boxShadow: 'var(--shadow-modal)', color: 'var(--text-2)' }}>
          Загрузка…
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );

  const doneChk = card.checklists.flatMap(c => c.items).filter(i => i.done).length;
  const totalChk = card.checklists.flatMap(c => c.items).length;
  const comments = card.events.filter(e => e.kind === 'comment');
  const events = card.events.filter(e => e.kind !== 'comment');
  const descLong = (card.description?.length ?? 0) > DESC_COLLAPSE_LEN;
  const descDisplay = descLong && !descExpanded
    ? (card.description ?? '').slice(0, DESC_COLLAPSE_LEN) + '…'
    : (card.description ?? '');

  const staffName = (s: StaffMember) => s.display_name ?? s.login;

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 999 }} />
        <Dialog.Content
          aria-label={card.title}
          style={{
            position: 'fixed', top: '50%', left: '50%',
            transform: 'translate(-50%,-50%)',
            width: 'min(1040px, 96vw)',
            height: 'min(780px, 92dvh)',
            borderRadius: 20,
            boxShadow: 'var(--shadow-modal)',
            background: 'var(--surface)',
            display: 'flex', flexDirection: 'column',
            overflow: 'hidden',
            zIndex: 1000,
          }}
        >
          {/* ── Header ── */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 20px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
            {/* Done toggle */}
            <Tip id="tasks.card.done">
              <button
                onClick={toggleDone}
                disabled={!canStatus}
                style={{
                  marginTop: 2, flexShrink: 0, width: 24, height: 24, borderRadius: '50%',
                  border: `2px solid ${card.is_done ? 'var(--primary)' : 'var(--line)'}`,
                  background: card.is_done ? 'var(--primary)' : 'transparent',
                  cursor: canStatus ? 'pointer' : 'default',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  transition: 'background .15s, border-color .15s', flexGrow: 0,
                }}
              >
                {card.is_done && <Icon icon={Check} size={13} style={{ color: '#fff' }} />}
              </button>
            </Tip>

            {/* Title */}
            <div style={{ flex: 1, minWidth: 0 }}>
              {editTitle ? (
                <input
                  ref={titleRef}
                  value={titleVal}
                  onChange={e => setTitleVal(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveTitle(); if (e.key === 'Escape') { setEditTitle(false); setTitleVal(card.title); } }}
                  onBlur={saveTitle}
                  style={{ width: '100%', fontSize: 19, fontWeight: 800, padding: '2px 6px', border: '1.5px solid var(--primary)', borderRadius: 7, background: 'var(--input-bg)', color: 'var(--text)', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                />
              ) : (
                <h2
                  onClick={() => canEdit && setEditTitle(true)}
                  style={{ margin: 0, fontSize: 19, fontWeight: 800, color: card.is_done ? 'var(--text-3)' : 'var(--text)', cursor: canEdit ? 'pointer' : 'default', textDecoration: card.is_done ? 'line-through' : 'none', lineHeight: 1.3, wordBreak: 'break-word' }}
                >
                  {card.title}
                </h2>
              )}
              {card.lead_name && <div style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 500, marginTop: 3 }}>{card.lead_name}</div>}
              {card.created_by_name && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>Создал: {card.created_by_name}</div>}
            </div>

            {/* Actions */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, marginTop: 1 }}>
              {canStatus && (
                <button
                  onClick={toggleDone}
                  style={{ ...btnPrimary, fontSize: 13, padding: '6px 14px', opacity: card.is_done ? 0.7 : 1 }}
                >
                  {card.is_done ? 'Снять' : 'Готово'}
                </button>
              )}
              {canEdit && (
                <div style={{ position: 'relative' }} ref={pickerType === 'move' ? pickerRef : undefined}>
                  <Tip id="tasks.card.move">
                    <button
                      onClick={() => togglePicker('move')}
                      style={{ ...btnSecondary, fontSize: 13, padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 4 }}
                    >
                      <Icon icon={Move} size={13} />
                      Переместить
                      <Icon icon={ChevronDown} size={12} style={{ transform: pickerType === 'move' ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
                    </button>
                  </Tip>
                  {pickerType === 'move' && (
                    <div style={pickerPanel}>
                      {allColumns.filter(c => c.id !== card.column_id).map(c => (
                        <button key={c.id} onClick={() => moveToColumn(c.id)} style={pickerItemStyle}>
                          {c.name}
                          {c.is_done && <span style={{ fontSize: 10, color: 'var(--primary)', marginLeft: 4 }}>✓</span>}
                        </button>
                      ))}
                      {allColumns.filter(c => c.id !== card.column_id).length === 0 && (
                        <div style={{ fontSize: 12, color: 'var(--text-3)', padding: '6px 10px' }}>Нет других колонок</div>
                      )}
                    </div>
                  )}
                </div>
              )}
              <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 4, borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Icon icon={X} size={18} />
              </button>
            </div>
          </div>

          {/* ── Body ── */}
          <div className="card-window-body">
            {/* Left main column */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>

              {/* Props row */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1, border: '1px solid var(--line)', borderRadius: 10, overflow: 'visible' }}>
                <PropRow
                  label="Исполнители"
                  active={pickerType === 'assignee'}
                  onClick={() => canEdit && togglePicker('assignee')}
                  pickerRef={pickerType === 'assignee' ? pickerRef : undefined}
                  picker={pickerType === 'assignee' ? (
                    <div style={pickerPanel}>
                      {staff.map(s => {
                        const sel = card.assignees.some(a => a.id === s.id);
                        return (
                          <button key={s.id} onClick={() => toggleAssignee(s.id)} style={{ ...pickerItemStyle, fontWeight: sel ? 700 : 400, color: sel ? 'var(--primary)' : 'var(--text)' }}>
                            {sel && <Icon icon={Check} size={12} style={{ marginRight: 4, flexShrink: 0 }} />}
                            {staffName(s)}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                >
                  {card.assignees.length > 0
                    ? card.assignees.map(a => a.name).join(', ')
                    : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                <PropRow
                  label="Наблюдатели"
                  active={pickerType === 'watcher'}
                  onClick={() => togglePicker('watcher')}
                  pickerRef={pickerType === 'watcher' ? pickerRef : undefined}
                  picker={pickerType === 'watcher' ? (
                    <div style={pickerPanel}>
                      {staff.map(s => {
                        const sel = card.watchers.some(w => w.id === s.id);
                        return (
                          <button key={s.id} onClick={() => toggleWatcher(s.id)} style={{ ...pickerItemStyle, fontWeight: sel ? 700 : 400, color: sel ? 'var(--primary)' : 'var(--text)' }}>
                            {sel && <Icon icon={Check} size={12} style={{ marginRight: 4, flexShrink: 0 }} />}
                            {staffName(s)}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                >
                  {card.watchers.length > 0
                    ? card.watchers.map(w => w.name).join(', ')
                    : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                <PropRow
                  label="Метки"
                  active={pickerType === 'label'}
                  onClick={() => canEdit && togglePicker('label')}
                  pickerRef={pickerType === 'label' ? pickerRef : undefined}
                  picker={pickerType === 'label' ? (
                    <div style={pickerPanel}>
                      {allLabels.map(l => {
                        const sel = card.labels.some(cl => cl.id === l.id);
                        return (
                          <button key={l.id} onClick={() => toggleLabel(l.id)} style={{ ...pickerItemStyle, display: 'flex', alignItems: 'center', gap: 7, fontWeight: sel ? 700 : 400 }}>
                            <span style={{ width: 12, height: 12, borderRadius: 3, background: l.color, flexShrink: 0, display: 'inline-block' }} />
                            {l.title}
                            {sel && <Icon icon={Check} size={12} style={{ marginLeft: 'auto', color: 'var(--primary)' }} />}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                >
                  {card.labels.length > 0 ? (
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {card.labels.map(l => (
                        <span key={l.id} style={{ background: l.color, color: '#fff', borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700 }}>{l.title}</span>
                      ))}
                    </div>
                  ) : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                <PropRow
                  label="Срок"
                  active={pickerType === 'due'}
                  onClick={() => canEdit && togglePicker('due')}
                  pickerRef={pickerType === 'due' ? pickerRef : undefined}
                  picker={pickerType === 'due' ? (
                    <div style={{ ...pickerPanel, padding: 10, minWidth: 220 }}>
                      <input
                        type="date"
                        autoFocus
                        defaultValue={card.due_at ? card.due_at.slice(0, 10) : ''}
                        onChange={e => { patch({ due_at: e.target.value || null }); setPickerType(null); }}
                        style={{ width: '100%', padding: '6px 10px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                      />
                      {card.due_at && (
                        <button onClick={() => { patch({ due_at: null }); setPickerType(null); }} style={{ marginTop: 6, ...btnSecondary, width: '100%', fontSize: 12, padding: '5px 0' }}>Убрать срок</button>
                      )}
                    </div>
                  ) : null}
                >
                  {card.due_at
                    ? <span>{new Date(card.due_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
                    : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                <PropRow label="Приоритет" onClick={() => {}} active={false}>
                  <Tip id="tasks.card.priority">
                    <select
                      value={card.priority}
                      onChange={e => canEdit && patch({ priority: e.target.value })}
                      disabled={!canEdit}
                      style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid var(--line)', background: 'transparent', color: PRIORITY_COLORS[card.priority] ?? 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: canEdit ? 'pointer' : 'default', fontWeight: 700, outline: 'none' }}
                    >
                      <option value="low">Низкий</option>
                      <option value="medium">Средний</option>
                      <option value="high">Высокий</option>
                    </select>
                  </Tip>
                </PropRow>
              </div>

              {/* Description */}
              <section>
                <SectionHead icon={AlignLeft} label="Описание" extra={
                  canEdit ? (
                    <button onClick={() => setEditDesc(true)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 12, padding: '2px 6px', borderRadius: 5, fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4 }}>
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
                      onMouseEnter={e => canEdit && (e.currentTarget.style.borderColor = 'var(--line)')}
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
              {canEdit && (
                <div>
                  <button
                    onClick={() => setShowChecklistInput(v => !v)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 12, fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 5, padding: '4px 0' }}
                  >
                    <Icon icon={CheckSquare} size={13} />
                    + Добавить чек-лист
                  </button>
                  {showChecklistInput && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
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
                  )}
                </div>
              )}

              {/* Checklists */}
              {card.checklists.map(cl => (
                <section key={cl.id}>
                  <SectionHead icon={CheckSquare} label={cl.title} extra={cl.items.length > 0 ? `${cl.items.filter(i => i.done).length}/${cl.items.length}` : undefined} />
                  {cl.items.length > 0 && (
                    <div style={{ marginBottom: 8, height: 4, borderRadius: 4, background: 'var(--line)', overflow: 'hidden' }}>
                      <div style={{ width: `${Math.round(cl.items.filter(i => i.done).length / cl.items.length * 100)}%`, height: '100%', background: 'var(--primary)', transition: 'width .3s' }} />
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {cl.items.map(item => (
                      <div key={item.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0' }}>
                        <input type="checkbox" checked={item.done} onChange={e => toggleCheckItem(cl.id, item.id, e.target.checked)} disabled={!canEdit} style={{ marginTop: 2, flexShrink: 0, accentColor: 'var(--primary)', cursor: canEdit ? 'pointer' : 'default' }} />
                        <span style={{ fontSize: 13, color: item.done ? 'var(--text-3)' : 'var(--text)', textDecoration: item.done ? 'line-through' : 'none' }}>{item.text}</span>
                      </div>
                    ))}
                    {canEdit && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                        <input
                          value={newItemTexts[cl.id] ?? ''}
                          onChange={e => setNewItemTexts(p => ({ ...p, [cl.id]: e.target.value }))}
                          onKeyDown={e => { if (e.key === 'Enter') addChecklistItem(cl.id); }}
                          placeholder="Новый пункт…"
                          style={{ flex: 1, padding: '5px 10px', borderRadius: 7, border: '1px solid var(--line)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', outline: 'none' }}
                        />
                        <button onClick={() => addChecklistItem(cl.id)} style={btnSmall}>+</button>
                      </div>
                    )}
                  </div>
                </section>
              ))}

              {/* Archive / template */}
              {canEdit && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
                  <button onClick={toggleWatch}
                    style={{ ...btnSecondary, padding: '5px 10px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 5, borderColor: card.watching ? 'var(--primary)' : undefined, color: card.watching ? 'var(--primary)' : undefined }}>
                    <Icon icon={card.watching ? EyeOff : Eye} size={13} />
                    {card.watching ? 'Отписаться' : 'Следить'}
                  </button>
                  <button onClick={archiveCard} style={{ ...btnSecondary, padding: '5px 10px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Icon icon={Archive} size={13} /> В архив
                  </button>
                  {canTemplates && (
                    <Tip id="tasks.template.save">
                      <button onClick={saveAsTemplate} style={{ ...btnSecondary, padding: '5px 10px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
                        <Icon icon={Copy} size={13} /> Сохранить как шаблон
                      </button>
                    </Tip>
                  )}
                </div>
              )}
            </div>

            {/* Right column: discussion */}
            <div className="card-window-right">
              <div style={{ padding: '14px 16px 10px', fontWeight: 800, fontSize: 15, color: 'var(--text)', flexShrink: 0, borderBottom: '1px solid var(--line)' }}>
                Обсуждение
                {events.length > 0 && (
                  <button onClick={() => setShowDetails(v => !v)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 11, fontFamily: 'inherit', marginLeft: 10, fontWeight: 400 }}>
                    {showDetails ? 'Скрыть детали' : 'История'}
                  </button>
                )}
              </div>

              {/* Scrollable events */}
              <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {comments.map(ev => (
                  <div key={ev.id} style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
                    <div style={{ width: 26, height: 26, borderRadius: '50%', background: 'color-mix(in srgb, var(--primary) 15%, var(--bg))', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <Icon icon={MessageSquare} size={12} style={{ color: 'var(--primary)' }} />
                    </div>
                    <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 8, padding: '7px 10px' }}>
                      <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3, display: 'flex', justifyContent: 'space-between' }}>
                        <b style={{ color: 'var(--text-2)' }}>{ev.user_name}</b>
                        <span>{formatDate(ev.created_at)}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text)', whiteSpace: 'pre-wrap' }}>{ev.text}</div>
                      <button onClick={() => deleteComment(ev.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 11, padding: 0, fontFamily: 'inherit', marginTop: 4 }}>удалить</button>
                    </div>
                  </div>
                ))}
                {showDetails && events.map(ev => (
                  <div key={ev.id} style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 11, color: 'var(--text-3)' }}>
                    <Icon icon={EVENT_KIND_ICONS[ev.kind] ?? Activity} size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                    <span><b style={{ color: 'var(--text-2)' }}>{ev.user_name}</b> · {ev.kind} · {formatDate(ev.created_at)}</span>
                  </div>
                ))}
                {comments.length === 0 && !showDetails && (
                  <div style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'center', paddingTop: 20 }}>Нет комментариев</div>
                )}
              </div>

              {/* Comment input at bottom */}
              <Tip id="tasks.card.comment">
                <div style={{ padding: '10px 14px', borderTop: '1px solid var(--line)', flexShrink: 0, display: 'flex', gap: 6 }}>
                  <textarea
                    ref={commentRef}
                    value={comment}
                    onChange={e => setComment(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) postComment(); }}
                    placeholder="Комментарий… (Ctrl+Enter)"
                    rows={2}
                    style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--line)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', resize: 'none', outline: 'none' }}
                  />
                  <button onClick={postComment} disabled={commenting || !comment.trim()} style={{ ...btnSmall, alignSelf: 'flex-end', opacity: commenting || !comment.trim() ? 0.5 : 1 }}>
                    <Icon icon={Send} size={13} />
                  </button>
                </div>
              </Tip>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PropRow({ label, children, onClick, active, picker, pickerRef }: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  active: boolean;
  picker?: React.ReactNode;
  pickerRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div style={{ position: 'relative' }} ref={pickerRef as React.RefObject<HTMLDivElement>}>
      <div
        onClick={onClick}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', cursor: 'pointer', borderRadius: 4, background: active ? 'color-mix(in srgb, var(--primary) 6%, transparent)' : 'transparent', transition: 'background .1s' }}
        onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'color-mix(in srgb, var(--text) 4%, transparent)'; }}
        onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
      >
        <span style={{ width: 100, flexShrink: 0, fontSize: 11, fontWeight: 600, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</span>
        <span style={{ flex: 1, fontSize: 13, color: 'var(--text)', minWidth: 0 }}>{children}</span>
        <Icon icon={ChevronRight} size={12} style={{ color: 'var(--text-3)', flexShrink: 0, opacity: active ? 1 : 0.5 }} />
      </div>
      {picker}
    </div>
  );
}

function SectionHead({ icon, label, extra }: { icon: LucideIcon; label: string; extra?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 8 }}>
      <Icon icon={icon} size={15} style={{ color: 'var(--text-2)' }} />
      <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-2)' }}>{label}</span>
      {extra && <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-3)' }}>{extra}</span>}
    </div>
  );
}

const pickerPanel: React.CSSProperties = {
  position: 'absolute', top: '100%', left: 0, zIndex: 50,
  background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 10,
  boxShadow: 'var(--shadow-card)', minWidth: 200, maxHeight: 240, overflowY: 'auto',
  padding: 4,
};

const pickerItemStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', width: '100%', padding: '7px 10px',
  background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
  borderRadius: 7, fontFamily: 'inherit', color: 'var(--text)', textAlign: 'left',
};

const btnPrimary: React.CSSProperties = {
  padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none',
  borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  display: 'flex', alignItems: 'center', gap: 4,
};
const btnSecondary: React.CSSProperties = {
  padding: '7px 14px', background: 'none', border: '1px solid var(--line)', borderRadius: 8,
  fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)',
};
const btnSmall: React.CSSProperties = {
  padding: '5px 10px', background: 'var(--primary)', color: '#fff', border: 'none',
  borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  display: 'flex', alignItems: 'center', gap: 4,
};
