import { useState, useEffect, useCallback, useRef } from 'react';
import { createContext, useContext } from 'react';
import { useOpenEntity } from '../../../lib/useOpenEntity';
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
  type DragEndEvent, type DragStartEvent, type DragOverEvent,
  PointerSensor, TouchSensor, useSensor, useSensors,
} from '@dnd-kit/core';
import { apiGet, apiPost, apiPatch } from '../../../api';
import { useLive } from '../../../lib/live';
import { useCan, useSeeAll } from '../../../lib/permContext';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import { PageToolbar } from '../../../components/ui/PageToolbar';
import { Icon } from '../../../components/ui/Icon';
import { Tip } from '../../../components/Tip';
import {
  CheckSquare, MessageSquare, Paperclip, LayoutGrid, Calendar as CalIcon,
  Search,
} from 'lucide-react';
import CardWindow from './CardWindow';
import { TaskCalendar } from './TaskCalendar';
import { TaskArchive } from './TaskArchive';
import { TaskTemplates } from './TaskTemplates';
import BoardsModal, { type Board, bgToColor } from './BoardsModal';
import TasksBoardSettingsPanel from './TasksBoardSettingsPanel';

const COL_PALETTE = ['#2563eb', '#7c3aed', '#d97706', '#16a34a', '#dc2626', '#0891b2', '#6b7280', '#db2777'];

interface Column {
  id: string;
  title: string;
  color: string;
  sort: number;
  wip_limit: number | null;
  is_done?: boolean;
}

interface Label {
  id: string;
  title: string;
  color: string;
}

interface Card {
  id: string;
  column_id: string;
  title: string;
  sort: number;
  due_at: string | null;
  priority: string;
  assignee_ids: string[];
  label_ids: string[];
  checklist_total: number;
  checklist_done: number;
  comment_count: number;
  attachment_count: number;
  is_done: boolean;
  lead_id: string | null;
  lead_name: string | null;
  created_by: string;
  files?: unknown[];
  description?: string | null;
}

type BottomView = 'my' | 'calendar' | 'board';
type Mode = 'assigned' | 'created' | 'watching' | 'all';

const MODE_LABELS: Record<Mode, string> = {
  assigned: 'Мои',
  created:  'Создал',
  watching: 'Слежу',
  all:      'Все',
};

function yekNow() { return Date.now() + 5 * 3600_000; }

function dueBadge(due: string | null) {
  if (!due) return null;
  const ms = new Date(due).getTime() - yekNow();
  const days = Math.ceil(ms / 86400_000);
  if (days < 0)   return { text: 'Просрочено', color: '#EF4444', bg: '#FEE2E2' };
  if (days === 0) return { text: 'Сегодня',    color: '#D97706', bg: '#FEF3C7' };
  if (days === 1) return { text: 'Завтра',     color: '#D97706', bg: '#FEF3C7' };
  return null;
}

const LabelsCtx = createContext<{ labels: Label[] }>({ labels: [] });
function useLabelsCtx() { return useContext(LabelsCtx); }

function initials(name: string) {
  return name.split(' ').map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase();
}

function CardChip({ card, staffMap, onClick, onArchive }: { card: Card; staffMap: Record<string, string>; onClick: () => void; onArchive?: () => void }) {
  const { labels } = useLabelsCtx();
  const due = dueBadge(card.due_at);
  const cardLabels = (card.label_ids ?? []).map(id => labels.find(l => l.id === id)).filter(Boolean) as Label[];
  const assigneeNames = (card.assignee_ids ?? []).slice(0, 3).map(id => staffMap[id]).filter(Boolean);

  return (
    <div
      onClick={onClick}
      onContextMenu={e => e.preventDefault()}
      style={{
        background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 12,
        padding: '11px 12px', cursor: 'pointer', fontSize: 14, lineHeight: 1.4,
        boxShadow: 'var(--shadow-card)', display: 'flex', flexDirection: 'column', gap: 6,
        userSelect: 'none', transition: 'border-color .15s',
      }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--primary)'; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--line)'; }}
    >
      {card.priority === 'high' && (
        <span style={{ background: 'var(--danger)', color: '#fff', borderRadius: 7, padding: '2px 8px', fontSize: 11, fontWeight: 700, alignSelf: 'flex-start' }}>Важно</span>
      )}
      <div style={{ fontWeight: 700, color: card.is_done ? 'var(--text-3)' : 'var(--text)', wordBreak: 'break-word', textDecoration: card.is_done ? 'line-through' : 'none' }}>
        {card.title}
      </div>
      {cardLabels.length > 0 && (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {cardLabels.map(l => (
            <span key={l.id} style={{ background: l.color, borderRadius: 7, padding: '3px 8px', fontSize: 12, fontWeight: 700, color: '#fff' }}>{l.title}</span>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center', fontSize: 12, color: 'var(--text-3)' }}>
        {due && <span style={{ background: due.bg, color: due.color, borderRadius: 4, padding: '1px 5px', fontWeight: 600, fontSize: 11 }}>{due.text}</span>}
        {card.lead_name && <span style={{ color: 'var(--primary)', fontWeight: 500, fontSize: 12 }}>{card.lead_name}</span>}
        {card.checklist_total > 0 && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <Icon icon={CheckSquare} size={11} /> {card.checklist_done}/{card.checklist_total}
          </span>
        )}
        {(card.comment_count ?? 0) > 0 && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <Icon icon={MessageSquare} size={11} /> {card.comment_count}
          </span>
        )}
        {((card.attachment_count ?? 0) > 0 || (card.files as unknown[])?.length > 0) && (
          <Icon icon={Paperclip} size={11} />
        )}
        {assigneeNames.length > 0 && (
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 2 }}>
            {assigneeNames.map((name, i) => (
              <div key={i} title={name} style={{ width: 20, height: 20, borderRadius: '50%', background: 'color-mix(in srgb,var(--primary) 18%,var(--bg))', color: 'var(--primary)', fontSize: 9, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                {initials(name)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function DraggableCard({ card, staffMap, canDrag, onClick, onArchive }: { card: Card; staffMap: Record<string, string>; canDrag: boolean; onClick: () => void; onArchive?: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id, disabled: !canDrag });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} style={{ opacity: isDragging ? 0.3 : 1 }}>
      <CardChip card={card} staffMap={staffMap} onClick={onClick} onArchive={onArchive} />
    </div>
  );
}

function ColOptionsMenu({ col, colIndex, onRename, onArchive }: { col: Column; colIndex: number; onRename: () => void; onArchive: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const isLocked = colIndex === 0 || col.is_done;
  if (isLocked) return null;

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 0 }}>
      <Tip id="tasks.col.rename">
        <button
          onMouseDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); setOpen(v => !v); }}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: '2px 5px', borderRadius: 4, fontSize: 15, lineHeight: 1, fontFamily: 'inherit' }}
        >⋯</button>
      </Tip>
      {open && (
        <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 200, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,.14)', minWidth: 160, padding: '4px 0' }}>
          <button onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onRename(); setOpen(false); }}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--text)' }}>
            Переименовать
          </button>
          <div style={{ height: 1, background: 'var(--border)', margin: '3px 0' }} />
          <button onMouseDown={e => e.stopPropagation()} onClick={async e => { e.stopPropagation(); setOpen(false); if (await showConfirm(`Удалить колонку «${col.title}»?`)) onArchive(); }}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--danger,#ef4444)' }}>
            Удалить
          </button>
        </div>
      )}
    </div>
  );
}

interface BoardColumnProps {
  col: Column;
  colIndex: number;
  cards: Card[];
  staffMap: Record<string, string>;
  canDrag: boolean;
  canEdit: boolean;
  canCreate: boolean;
  isOver: boolean;
  addColId: string | null;
  addTitle: string;
  addSaving: boolean;
  addInputRef: React.RefObject<HTMLInputElement | null>;
  editColId: string | null;
  editColName: string;
  onCardClick: (c: Card) => void;
  onAddCard: (colId: string) => void;
  onAddSave: (keepOpen: boolean) => void;
  onAddChange: (val: string) => void;
  onAddClose: () => void;
  onDetailCreate: (colId: string, title: string) => void;
  onCardArchive?: (cardId: string) => void;
  onEditStart: (colId: string, name: string) => void;
  onEditChange: (name: string) => void;
  onEditSave: () => void;
  onEditCancel: () => void;
  onColArchive: (colId: string) => void;
}

function BoardColumn(p: BoardColumnProps) {
  const { col, colIndex, cards: colCards, staffMap, canDrag, canEdit, canCreate, isOver,
    addColId, addTitle, addSaving, addInputRef, editColId, editColName,
    onCardClick, onAddCard, onAddSave, onAddChange, onAddClose, onDetailCreate,
    onCardArchive, onEditStart, onEditChange, onEditSave, onEditCancel, onColArchive } = p;

  const isLocked = colIndex === 0 || col.is_done;
  const color = col.color || COL_PALETTE[colIndex % COL_PALETTE.length];
  const isEditing = editColId === col.id;

  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: `col:${col.id}`,
    disabled: isLocked,
  });
  const { setNodeRef: setDropRef } = useDroppable({ id: col.id });

  const setRef = useCallback((node: HTMLDivElement | null) => {
    setDragRef(node);
    setDropRef(node);
  }, [setDragRef, setDropRef]);

  const isAddingHere = addColId === col.id;

  return (
    <div
      ref={setRef}
      style={{
        flex: '1 1 260px', minWidth: 260, maxWidth: 260,
        background: 'var(--col)', borderRadius: 16,
        display: 'flex', flexDirection: 'column',
        maxHeight: '100%',
        opacity: isDragging ? 0 : 1,
        outline: isOver && !isDragging ? '2px solid var(--primary)' : 'none',
        transition: 'outline .1s',
      }}
    >
      {/* Header */}
      <div
        {...(!isLocked ? { ...attributes, ...listeners } : {})}
        style={{ padding: '10px 12px 8px', display: 'flex', alignItems: 'center', gap: 8, cursor: isLocked ? 'default' : 'grab', userSelect: 'none', flexShrink: 0 }}
      >
        <span style={{ width: 10, height: 10, borderRadius: 3, background: color, flexShrink: 0 }} />
        {isEditing ? (
          <input
            autoFocus
            value={editColName}
            onChange={e => onEditChange(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') onEditSave(); if (e.key === 'Escape') onEditCancel(); }}
            onBlur={onEditSave}
            onMouseDown={e => e.stopPropagation()}
            style={{ flex: 1, fontSize: 15, fontWeight: 800, border: 'none', outline: 'none', background: 'transparent', fontFamily: 'inherit', color: 'var(--text)', padding: 0 }}
          />
        ) : (
          <span
            onClick={e => { e.stopPropagation(); if (!isLocked && canEdit) onEditStart(col.id, col.title); }}
            style={{ fontWeight: 800, fontSize: 15, flex: 1, color: 'var(--text)', cursor: isLocked ? 'default' : 'text', lineHeight: 1.2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {col.title}
          </span>
        )}
        <span style={{ fontSize: 13, color: 'var(--text-2)', fontWeight: 500, flexShrink: 0 }}>{colCards.length}</span>
        <ColOptionsMenu col={col} colIndex={colIndex} onRename={() => onEditStart(col.id, col.title)} onArchive={() => onColArchive(col.id)} />
      </div>

      {/* Cards */}
      <div style={{ padding: '0 8px', flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {colCards.map(c => (
          <DraggableCard key={c.id} card={c} staffMap={staffMap} canDrag={canDrag} onClick={() => onCardClick(c)} onArchive={canEdit && onCardArchive ? () => onCardArchive(c.id) : undefined} />
        ))}
      </div>

      {/* Inline add card */}
      <div style={{ padding: '6px 8px 10px', flexShrink: 0 }}>
        {isAddingHere ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <input
              ref={addInputRef as React.RefObject<HTMLInputElement>}
              value={addTitle}
              onChange={e => onAddChange(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') onAddSave(true);
                if (e.key === 'Escape') onAddClose();
              }}
              placeholder="Название задачи…"
              style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
            />
            <div style={{ display: 'flex', gap: 5 }}>
              <button onClick={() => onAddSave(false)} disabled={addSaving || !addTitle.trim()}
                style={{ padding: '5px 12px', background: 'var(--act)', color: 'var(--on-act)', border: 'none', borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: addSaving || !addTitle.trim() ? 0.5 : 1 }}>
                {addSaving ? '…' : 'Добавить'}
              </button>
              <Tip id="tasks.add_card_detail">
                <button onClick={() => { onAddClose(); onDetailCreate(col.id, addTitle); }}
                  style={{ padding: '5px 10px', background: 'none', border: '1px solid var(--primary)', borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--primary)', fontWeight: 600 }}>
                  Подробно
                </button>
              </Tip>
              <button onClick={onAddClose}
                style={{ padding: '5px 10px', background: 'none', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
                ✕
              </button>
            </div>
          </div>
        ) : canCreate && (
          <Tip id="tasks.add_card">
            <button
              onClick={() => onAddCard(col.id)}
              style={{ width: '100%', padding: '6px 10px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--text-3)', textAlign: 'left', fontFamily: 'inherit', borderRadius: 7 }}
              onMouseEnter={e => (e.currentTarget.style.color = 'var(--text)')}
              onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-3)')}
            >
              + Добавить карточку
            </button>
          </Tip>
        )}
      </div>
    </div>
  );
}

interface StaffMemberSimple { id: string; display_name: string | null; login: string; }

function CreateTaskModal({ columns, labels, staff, initialTitle, initialColId, onCreated, onClose }: {
  columns: Column[];
  labels: Label[];
  staff: StaffMemberSimple[];
  initialTitle?: string;
  initialColId?: string;
  onCreated: () => void;
  onClose: () => void;
}) {
  const sortedCols = [...columns].sort((a, b) => a.sort - b.sort);
  const firstColId = sortedCols[0]?.id ?? '';

  const [title, setTitle] = useState(initialTitle ?? '');
  const [important, setImportant] = useState(false);
  const [desc, setDesc] = useState('');
  const [colId, setColId] = useState(initialColId ?? firstColId);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [watcherIds, setWatcherIds] = useState<string[]>([]);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [remindBefore, setRemindBefore] = useState<number | null>(null);
  const [checkResult, setCheckResult] = useState(false);
  const [saving, setSaving] = useState(false);
  const [createMore, setCreateMore] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => { titleRef.current?.focus(); }, []);
  useEffect(() => { if (!initialColId && firstColId) setColId(firstColId); }, [firstColId, initialColId]);

  const isDirty = title.trim() || desc || dueDate || assigneeIds.length > 0;

  async function handleClose() {
    if (isDirty && !(await showConfirm('Данные будут потеряны. Закрыть?'))) return;
    onClose();
  }

  async function submit(keepOpen: boolean) {
    if (!title.trim()) return;
    setSaving(true);
    const dueAt = dueDate ? (dueTime ? `${dueDate}T${dueTime}:00+05:00` : `${dueDate}T23:59:00+05:00`) : null;
    try {
      const res = await apiPost<{ id: string }>('/api/tasks/cards', {
        column_id: colId || undefined,
        title: title.trim(),
        description: desc || null,
        assignee_ids: assigneeIds.length > 0 ? assigneeIds : undefined,
        watcher_ids: watcherIds,
        label_ids: labelIds,
        due_at: dueAt,
        remind_before_min: remindBefore,
        priority: important ? 'high' : 'low',
        check_result: checkResult || undefined,
      });
      if (res?.id) {
        onCreated();
        if (keepOpen) {
          setTitle(''); setDesc(''); setDueDate(''); setDueTime('');
          setAssigneeIds([]); setWatcherIds([]); setLabelIds([]);
          setImportant(false); setCheckResult(false); setRemindBefore(null);
          setColId(initialColId ?? firstColId);
          titleRef.current?.focus();
        } else {
          onClose();
        }
      } else { toast.error('Не удалось создать задачу'); }
    } catch (e) { toast.error((e as Error).message || 'Ошибка'); }
    finally { setSaving(false); }
  }

  const toggleAssignee = (id: string) => setAssigneeIds(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);
  const toggleLabel = (id: string) => setLabelIds(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const REMIND_OPTIONS = [
    { value: null, label: 'Не напоминать' },
    { value: 0, label: 'В срок' },
    { value: 60, label: 'За 1 час' },
    { value: 180, label: 'За 3 часа' },
    { value: 1440, label: 'За 1 день' },
  ];

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={e => { if (e.target === e.currentTarget) handleClose(); }}>
      <div
        onKeyDown={e => { if (e.key === 'Escape') handleClose(); if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (!saving && title.trim()) submit(createMore); } }}
        style={window.innerWidth <= 640
          ? { width: '100%', height: '100dvh', background: 'var(--surface)', borderRadius: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', zIndex: 1000 }
          : { width: 'min(900px, 96vw)', height: 'min(760px, 92dvh)', background: 'var(--surface)', borderRadius: 20, boxShadow: 'var(--shadow-modal)', display: 'flex', flexDirection: 'column', overflow: 'hidden', zIndex: 1000 }}
      >
        {/* Title row */}
        <div style={{ padding: '20px 24px 12px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <input ref={titleRef} value={title} onChange={e => setTitle(e.target.value)}
              placeholder="Что сделать…"
              style={{ flex: 1, fontSize: 20, fontWeight: 700, border: 'none', outline: 'none', background: 'transparent', color: 'var(--text)', fontFamily: 'inherit' }} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 13, color: important ? 'var(--danger,#ef4444)' : 'var(--text-3)', fontWeight: important ? 700 : 400, whiteSpace: 'nowrap' }}>
              <input type="checkbox" checked={important} onChange={e => setImportant(e.target.checked)} style={{ cursor: 'pointer' }} />
              Важная
            </label>
          </div>
          <textarea value={desc} onChange={e => setDesc(e.target.value)} placeholder="Описание…"
            style={{ width: '100%', height: 60, resize: 'vertical', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }} />
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 24px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Column */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <span style={{ color: 'var(--text-3)', width: 120, flexShrink: 0 }}>Колонка</span>
            <select value={colId} onChange={e => setColId(e.target.value)}
              style={{ flex: 1, padding: '5px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }}>
              {sortedCols.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>

          {/* Assignees */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
            <span style={{ color: 'var(--text-3)', width: 120, flexShrink: 0, paddingTop: 4 }}>Исполнители</span>
            <div style={{ flex: 1, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {staff.map(s => {
                const name = s.display_name ?? s.login;
                const on = assigneeIds.includes(s.id);
                return (
                  <button key={s.id} onClick={() => toggleAssignee(s.id)}
                    style={{ padding: '3px 10px', borderRadius: 20, border: `1.5px solid ${on ? 'var(--primary)' : 'var(--border)'}`, background: on ? 'color-mix(in srgb,var(--primary) 12%,var(--surface))' : 'transparent', color: on ? 'var(--primary)' : 'var(--text-2)', fontSize: 12, fontWeight: on ? 700 : 400, cursor: 'pointer', fontFamily: 'inherit' }}>
                    {name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Due date + time */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <span style={{ color: 'var(--text-3)', width: 120, flexShrink: 0 }}>Срок</span>
            <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}
              style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
            <input type="time" value={dueTime} onChange={e => setDueTime(e.target.value)}
              style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', width: 100 }} />
          </div>

          {/* Remind before */}
          {dueDate && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <span style={{ color: 'var(--text-3)', width: 120, flexShrink: 0 }}>Напомнить</span>
              <select value={remindBefore ?? ''} onChange={e => setRemindBefore(e.target.value === '' ? null : Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }}>
                {REMIND_OPTIONS.map(o => <option key={String(o.value)} value={o.value ?? ''}>{o.label}</option>)}
              </select>
            </div>
          )}

          {/* Labels */}
          {labels.length > 0 && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
              <span style={{ color: 'var(--text-3)', width: 120, flexShrink: 0, paddingTop: 4 }}>Метки</span>
              <div style={{ flex: 1, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {labels.map(l => {
                  const on = labelIds.includes(l.id);
                  return (
                    <button key={l.id} onClick={() => toggleLabel(l.id)}
                      style={{ padding: '3px 10px', borderRadius: 20, border: `1.5px solid ${on ? l.color : 'var(--border)'}`, background: on ? l.color : 'transparent', color: on ? '#fff' : 'var(--text-2)', fontSize: 12, fontWeight: on ? 700 : 400, cursor: 'pointer', fontFamily: 'inherit' }}>
                      {l.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Check result */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <span style={{ color: 'var(--text-3)', width: 120, flexShrink: 0 }} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--text-2)' }}>
              <input type="checkbox" checked={checkResult} onChange={e => setCheckResult(e.target.checked)} />
              Проверить результат
            </label>
          </div>
        </div>

        {/* Footer */}
        <div style={{ padding: '12px 24px', borderTop: '1px solid var(--line)', display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 13, color: 'var(--text-2)', marginRight: 'auto' }}>
            <input type="checkbox" checked={createMore} onChange={e => setCreateMore(e.target.checked)} />
            Создать ещё
          </label>
          <button onClick={() => submit(createMore)} disabled={saving || !title.trim()}
            style={{ padding: '8px 20px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: saving || !title.trim() ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: saving || !title.trim() ? 0.6 : 1 }}>
            {saving ? '…' : createMore ? 'Поставить и создать ещё' : 'Поставить задачу'}
            {!saving && <span style={{ fontSize: 11, fontWeight: 400, marginLeft: 6, opacity: 0.7 }}>Ctrl+Enter</span>}
          </button>
          <button onClick={handleClose} style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 10, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
            Отмена
          </button>
        </div>
      </div>
    </div>
  );
}

interface MyCard {
  id: string; title: string; due_at: string | null; is_done: boolean;
  priority: string; assignee_ids: string[]; created_by: string; created_by_name?: string | null;
  board_name?: string | null; label_ids?: string[];
}
const GROUP_LABELS: Record<string, string> = {
  overdue: 'Просрочено', today: 'Сегодня', tomorrow: 'Завтра',
  week: 'На этой неделе', later: 'Позже', no_due: 'Без срока', done: 'Готовые за 7 дней',
};
const GROUP_ORDER = ['overdue', 'today', 'tomorrow', 'week', 'later', 'no_due', 'done'];

function MyTasksPanel({ staffMap, onCardClick }: { staffMap: Record<string, string>; onCardClick: (id: string) => void }) {
  const [role, setRole] = useState<'assignee' | 'creator' | 'watcher'>('assignee');
  const [groups, setGroups] = useState<Record<string, MyCard[]> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);

  useEffect(() => {
    setGroups(null); setErr(null);
    apiGet<{ groups: Record<string, MyCard[]> }>(`/api/tasks/my?role=${role}`)
      .then(r => setGroups(r?.groups ?? {}))
      .catch(e => setErr((e as Error).message || 'Ошибка'));
  }, [role]);

  const ROLE_LABELS: Record<string, string> = { assignee: 'Мне', creator: 'Поставил я', watcher: 'Наблюдаю' };

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '8px 16px 60px' }}>
      {/* Role switcher */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 12, flexWrap: 'wrap' }}>
        {(['assignee', 'creator', 'watcher'] as const).map(r => (
          <button key={r} onClick={() => setRole(r)}
            style={{ padding: '5px 14px', borderRadius: 20, border: '1.5px solid', fontFamily: 'inherit', fontSize: 13, fontWeight: role === r ? 700 : 500, cursor: 'pointer', transition: 'all .15s',
              borderColor: role === r ? 'var(--primary)' : 'var(--border)',
              background: role === r ? 'var(--primary)' : 'transparent',
              color: role === r ? '#fff' : 'var(--text-2)' }}>
            {ROLE_LABELS[r]}
          </button>
        ))}
      </div>

      {!groups && !err && <div style={{ color: 'var(--text-3)', textAlign: 'center', paddingTop: 32 }}>Загрузка…</div>}
      {err && <div style={{ color: 'var(--danger,#ef4444)', textAlign: 'center', paddingTop: 32 }}>{err}</div>}

      {groups && GROUP_ORDER.filter(k => k !== 'done').map(key => {
        const items = groups[key];
        if (!items?.length) return null;
        return (
          <div key={key} style={{ marginBottom: 20 }}>
            <div style={{ fontWeight: 700, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.5, color: key === 'overdue' ? 'var(--danger,#ef4444)' : 'var(--text-3)', marginBottom: 6 }}>
              {GROUP_LABELS[key]} · {items.length}
            </div>
            {items.map(c => <MyTaskRow key={c.id} card={c} staffMap={staffMap} onClick={() => onCardClick(c.id)} />)}
          </div>
        );
      })}

      {groups?.done?.length ? (
        <div style={{ marginTop: 8 }}>
          <button onClick={() => setDoneOpen(v => !v)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 700, color: 'var(--text-3)', padding: '4px 0', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            <span style={{ transform: doneOpen ? 'rotate(90deg)' : '', display: 'inline-block', transition: 'transform .15s', fontSize: 10 }}>▶</span>
            Готовые за 7 дней · {groups.done.length}
          </button>
          {doneOpen && groups.done.map(c => <MyTaskRow key={c.id} card={c} staffMap={staffMap} onClick={() => onCardClick(c.id)} />)}
        </div>
      ) : null}

      {groups && !Object.keys(groups).length && (
        <div style={{ color: 'var(--text-3)', textAlign: 'center', paddingTop: 32, fontSize: 14 }}>Нет задач</div>
      )}
    </div>
  );
}

function MyTaskRow({ card, staffMap, onClick }: { card: MyCard; staffMap: Record<string, string>; onClick: () => void }) {
  const creatorName = card.created_by_name ?? staffMap[card.created_by] ?? '';
  const dueDate = card.due_at ? new Date(card.due_at).toLocaleDateString('ru-RU', { timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null;
  const isOverdue = card.due_at && !card.is_done && new Date(card.due_at).getTime() < yekNow();
  return (
    <div onClick={onClick} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 10px', borderRadius: 10, cursor: 'pointer', border: '1px solid var(--line)', background: 'var(--surface)', marginBottom: 4, opacity: card.is_done ? 0.6 : 1 }}
      onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--primary)')}
      onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--line)')}>
      <div style={{ width: 18, height: 18, borderRadius: '50%', border: `2px solid ${card.is_done ? 'var(--primary)' : 'var(--border)'}`, background: card.is_done ? 'var(--primary)' : 'transparent', flexShrink: 0, marginTop: 1 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', textDecoration: card.is_done ? 'line-through' : 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{card.title}</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
          {card.board_name && <span style={{ color: 'var(--primary)' }}>{card.board_name}</span>}
          {dueDate && <span style={{ color: isOverdue ? 'var(--danger,#ef4444)' : 'var(--text-3)' }}>{dueDate}</span>}
          {card.priority === 'high' && <span style={{ color: 'var(--danger,#ef4444)', fontWeight: 700 }}>Важная</span>}
          {creatorName && <span>от {creatorName}</span>}
        </div>
      </div>
    </div>
  );
}

export default function TasksPage() {
  const canView      = useCan('tasks.cards', 'view');
  const canCreate    = useCan('tasks.cards', 'create');
  const canEdit      = useCan('tasks.cards', 'edit');
  const canEditCols  = useCan('tasks.columns', 'edit');
  const canStatus    = useCan('tasks.cards', 'status');
  const canSeeAllVal = useSeeAll('tasks.cards');
  const canCalendar  = useCan('tasks.calendar', 'view');
  const canArchive   = useCan('tasks.archive', 'view');
  const canTemplates = useCan('tasks.templates', 'view');

  const [mode, setMode]   = useState<Mode>('all');
  const [bottomView, setBottomView] = useState<BottomView>('board');

  const [archiveOpen, setArchiveOpen]     = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen]   = useState(false);
  const [boardsOpen, setBoardsOpen]       = useState(false);
  const [currentBoard, setCurrentBoard]   = useState<Board | null>(null);
  const [boardsList, setBoardsList]       = useState<Board[]>([]);

  const [columns, setColumns] = useState<Column[]>([]);
  const [cards, setCards]     = useState<Record<string, Card[]>>({});
  const [labels, setLabels]   = useState<Label[]>([]);
  const [staffMap, setStaffMap] = useState<Record<string, string>>({});
  const [staffList, setStaffList] = useState<StaffMemberSimple[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createInitTitle, setCreateInitTitle] = useState('');
  const [overdueCount, setOverdueCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Drag state
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [activeColId, setActiveColId] = useState<string | null>(null);
  const [overColId, setOverColId]   = useState<string | null>(null);

  const [openCard, setOpenCard]     = useState<Card | null>(null);
  useOpenEntity((kind, id) => { if (kind === 'task') setOpenCard({ id } as Card); });

  // Add card inline
  const [addColId, setAddColId]   = useState<string | null>(null);
  const [addTitle, setAddTitle]   = useState('');
  const [addSaving, setAddSaving] = useState(false);
  const addInputRef = useRef<HTMLInputElement | null>(null);

  // Filter
  const [filterText, setFilterText] = useState('');
  const [filterDue, setFilterDue] = useState('');

  // Column edit
  const [editColId, setEditColId]   = useState<string | null>(null);
  const [editColName, setEditColName] = useState('');

  // Add column
  const [addingCol, setAddingCol]   = useState(false);
  const [newColName, setNewColName] = useState('');
  const [addColSaving, setAddColSaving] = useState(false);
  const newColInputRef = useRef<HTMLInputElement | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 5 } }),
  );

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  const effectiveMode: Mode = bottomView === 'my' ? 'assigned' : mode;

  const load = useCallback(async () => {
    setLoadError(null);
    const params = new URLSearchParams({ mode: effectiveMode });
    if (filterDue === 'overdue') params.set('overdue', '1');
    if (currentBoard && currentBoard.id !== 'default') params.set('board_id', currentBoard.id);

    try {
      const [boardRes, labelsRes, staffRes] = await Promise.all([
        apiGet<{ columns: Column[]; cards: Record<string, Card[]>; counts: { overdue: number } }>(`/api/tasks/board?${params}`),
        apiGet<Label[]>('/api/tasks/labels'),
        apiGet<{ staff: { id: string; display_name: string | null; login: string }[] }>('/api/tasks/staff').catch(() => ({ staff: [] })),
      ]);
      if (boardRes) {
        setColumns(boardRes.columns);
        setCards(boardRes.cards);
        setOverdueCount(boardRes.counts?.overdue ?? 0);
      }
      if (labelsRes && Array.isArray(labelsRes)) setLabels(labelsRes);
      if (staffRes?.staff) {
        const map: Record<string, string> = {};
        for (const s of staffRes.staff) map[s.id] = s.display_name ?? s.login;
        setStaffMap(map);
        setStaffList(staffRes.staff);
      }
    } catch (e) {
      setLoadError((e as Error).message || 'Не удалось загрузить задачи');
    } finally {
      setLoading(false);
    }
  }, [effectiveMode, filterDue, currentBoard]);

  useEffect(() => { load(); }, [load]);
  useLive(['tasks'], load);

  // Load boards list; restore last board from localStorage
  useEffect(() => {
    apiGet<{ boards: Board[] }>('/api/tasks/boards').then(res => {
      if (!res?.boards?.length) return;
      setBoardsList(res.boards);
      setCurrentBoard(prev => {
        if (prev) return prev; // already selected (e.g. from live reload)
        const saved = localStorage.getItem('tasks_last_board_id');
        return res.boards.find(b => b.id === saved) ?? res.boards[0];
      });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function selectBoard(board: Board | null) {
    setCurrentBoard(board);
    if (board) localStorage.setItem('tasks_last_board_id', board.id);
    else localStorage.removeItem('tasks_last_board_id');
  }

  useEffect(() => {
    if (addColId && addInputRef.current) addInputRef.current.focus();
  }, [addColId]);

  useEffect(() => {
    if (addingCol && newColInputRef.current) newColInputRef.current.focus();
  }, [addingCol]);

  async function archiveCardById(cardId: string) {
    try {
      await apiPatch(`/api/tasks/cards/${cardId}`, { is_archived: true });
      load();
    } catch (e) { toast.error((e as Error).message || 'Не удалось архивировать'); }
  }

  async function saveNewCard(keepOpen: boolean) {
    if (!addTitle.trim() || !addColId) return;
    setAddSaving(true);
    try {
      const res = await apiPost<{ id: string }>('/api/tasks/cards', { column_id: addColId, title: addTitle.trim() });
      if (res?.id) {
        setAddTitle('');
        if (!keepOpen) setAddColId(null);
        load();
        if (keepOpen) addInputRef.current?.focus();
      }
    } catch (e) {
      toast.error((e as Error).message || 'Не удалось создать задачу');
    } finally {
      setAddSaving(false);
    }
  }

  async function handleColReorder(srcId: string, tgtId: string) {
    const sortedCols = [...columns].sort((a, b) => a.sort - b.sort);
    const srcIdx = sortedCols.findIndex(c => c.id === srcId);
    const tgtIdx = sortedCols.findIndex(c => c.id === tgtId);
    if (srcIdx === -1 || tgtIdx === -1 || srcIdx === tgtIdx) return;
    if (srcIdx === 0 || sortedCols[srcIdx].is_done) return;

    const withoutSrc = sortedCols.filter(c => c.id !== srcId);
    const tgtInWithout = withoutSrc.findIndex(c => c.id === tgtId);
    const insertIdx = srcIdx < tgtIdx ? tgtInWithout + 1 : tgtInWithout;

    const prevSort = insertIdx > 0 ? withoutSrc[insertIdx - 1].sort : 0;
    const nextSort = insertIdx < withoutSrc.length ? withoutSrc[insertIdx].sort : (withoutSrc[withoutSrc.length - 1]?.sort ?? 0) + 65536;
    const newSort = prevSort === 0 ? nextSort / 2 : (prevSort + nextSort) / 2;

    setColumns(prev => prev.map(c => c.id === srcId ? { ...c, sort: newSort } : c));
    try {
      await apiPatch(`/api/tasks/columns/${srcId}`, { sort: newSort });
    } catch (e) { toast.error((e as Error).message || 'Не удалось переместить колонку'); load(); }
  }

  async function archiveColumn(colId: string) {
    try {
      await apiPatch(`/api/tasks/columns/${colId}`, { is_archived: true });
      load();
    } catch (e) { toast.error((e as Error).message || 'Не удалось удалить колонку'); }
  }

  async function saveColName() {
    if (!editColId) return;
    if (!editColName.trim()) { setEditColId(null); return; }
    try {
      await apiPatch(`/api/tasks/columns/${editColId}`, { name: editColName.trim() });
      setColumns(prev => prev.map(c => c.id === editColId ? { ...c, title: editColName.trim() } : c));
    } catch (e) { toast.error((e as Error).message || 'Не удалось переименовать'); }
    setEditColId(null);
  }

  async function createColumn() {
    if (!newColName.trim()) return;
    setAddColSaving(true);
    try {
      const res = await apiPost<{ column: { id: string; title: string } }>('/api/tasks/columns', {
        name: newColName.trim(),
        ...(currentBoard && currentBoard.id !== 'default' ? { board_id: currentBoard.id } : {}),
      });
      if (res?.column) { setAddingCol(false); setNewColName(''); load(); }
      else toast.error('Не удалось создать колонку');
    } catch (e) {
      toast.error((e as Error).message || 'Не удалось создать колонку');
    } finally {
      setAddColSaving(false);
    }
  }

  function handleDragOver(e: DragOverEvent) {
    if (!String(e.active.id).startsWith('col:'))
      setOverColId(e.over ? String(e.over.id) : null);
  }

  function handleDragStart(e: DragStartEvent) {
    const id = String(e.active.id);
    if (id.startsWith('col:')) {
      setActiveColId(id.slice(4));
      return;
    }
    for (const cs of Object.values(cards)) {
      const c = cs.find(x => x.id === id);
      if (c) { setActiveCard(c); return; }
    }
  }

  async function handleDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    setActiveCard(null);
    setActiveColId(null);
    setOverColId(null);
    if (!over) return;

    const activeId = String(active.id);

    if (activeId.startsWith('col:')) {
      const srcColId = activeId.slice(4);
      const tgtColId = String(over.id);
      if (srcColId !== tgtColId) await handleColReorder(srcColId, tgtColId);
      return;
    }

    if (activeId === String(over.id)) return;
    const targetColId = String(over.id);

    let srcCol: string | null = null;
    for (const [cid, cs] of Object.entries(cards)) {
      if (cs.find(c => c.id === activeId)) { srcCol = cid; break; }
    }
    if (!srcCol || srcCol === targetColId) return;

    let snapshot: typeof cards | null = null;
    setCards(prev => {
      snapshot = prev;
      const src = prev[srcCol!]?.filter(c => c.id !== activeId) ?? [];
      const movedCard = prev[srcCol!]?.find(c => c.id === activeId);
      if (!movedCard) return prev;
      return { ...prev, [srcCol!]: src, [targetColId]: [...(prev[targetColId] ?? []), { ...movedCard, column_id: targetColId }] };
    });

    const targetCards = cards[targetColId] ?? [];
    const maxSort = targetCards.reduce((m, c) => Math.max(m, (c as unknown as Record<string,number>).sort ?? 0), 0);
    const sort = maxSort + 65536;

    try {
      await apiPatch(`/api/tasks/cards/${activeId}/move`, { column_id: targetColId, sort });
    } catch (e) {
      toast.error((e as Error).message || 'Не удалось переместить карточку');
      if (snapshot) setCards(snapshot); else load();
    }
  }

  if (!canView) return (
    <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>Нет доступа к задачам</div>
  );

  if (loadError) return (
    <div style={{ padding: 32, textAlign: 'center' }}>
      <div style={{ color: 'var(--danger,#ef4444)', marginBottom: 12 }}>{loadError}</div>
      <button className="btn-primary" onClick={load}>Повторить</button>
    </div>
  );

  const modesAvailable: Mode[] = ['assigned', 'created', 'watching', 'all'];

  const modePills = bottomView === 'board' ? modesAvailable.map(m => ({
    id: m, label: MODE_LABELS[m],
    active: effectiveMode === m,
    onClick: () => setMode(m),
  })) : [];

  const overduePill = overdueCount > 0 ? [{
    id: 'overdue',
    label: 'Просрочено',
    count: overdueCount,
    active: filterDue === 'overdue',
    onClick: () => setFilterDue(f => f === 'overdue' ? '' : 'overdue'),
  }] : [];

  const boardBg = currentBoard?.background ? `linear-gradient(135deg, ${bgToColor(currentBoard.background)}22 0%, transparent 60%)` : undefined;

  const addFirstCard = () => {
    setCreateInitTitle('');
    setCreateOpen(true);
  };

  const sortedColumns = [...columns].sort((a, b) => a.sort - b.sort);

  // Client-side text filter
  const filteredCards = filterText.trim()
    ? Object.fromEntries(Object.entries(cards).map(([colId, colCards]) => [
        colId,
        colCards.filter(c => c.title.toLowerCase().includes(filterText.toLowerCase())),
      ]))
    : cards;

  return (
    <LabelsCtx.Provider value={{ labels }}>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: boardBg }}>

        {/* Toolbar */}
        <PageToolbar
          title="Задачи"
          action={{
            label: '+ Задача',
            onClick: addFirstCard,
            more: [
              { label: '⚙ Настройки доски', onClick: () => setSettingsOpen(true) },
              ...(canArchive  ? [{ label: '📦 Архив',    onClick: () => setArchiveOpen(true) }]   : []),
              ...(canTemplates ? [{ label: '📋 Шаблоны', onClick: () => setTemplatesOpen(true) }] : []),
            ],
          }}
          pills={[...modePills, ...overduePill]}
        />

        {/* Board tabs */}
        {boardsList.length > 1 && bottomView === 'board' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 12px 4px', overflowX: 'auto', flexShrink: 0, borderBottom: '1px solid var(--border)' }}>
            {boardsList.map(b => (
              <button
                key={b.id}
                onClick={() => selectBoard(b)}
                style={{
                  padding: '4px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', whiteSpace: 'nowrap', fontSize: 13,
                  background: currentBoard?.id === b.id ? 'var(--primary)' : 'transparent',
                  color: currentBoard?.id === b.id ? '#fff' : 'var(--text-2)',
                  fontFamily: 'inherit',
                }}
              >{b.name}</button>
            ))}
            <Tip id="tasks.board.add">
              <button
                onClick={() => setBoardsOpen(true)}
                style={{ padding: '4px 10px', borderRadius: 20, border: '1.5px dashed var(--border)', cursor: 'pointer', background: 'transparent', color: 'var(--text-3)', fontSize: 13, whiteSpace: 'nowrap', fontFamily: 'inherit' }}
              >+ Доска</button>
            </Tip>
          </div>
        )}

        {/* Search */}
        {bottomView === 'board' && (
          <div style={{ padding: '4px 16px 6px', flexShrink: 0 }}>
            <Tip id="tasks.board.search">
              <div style={{ position: 'relative', maxWidth: 280 }}>
                <Icon icon={Search} size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-3)', pointerEvents: 'none' }} />
                <input
                  value={filterText}
                  onChange={e => setFilterText(e.target.value)}
                  placeholder="Поиск по задачам…"
                  style={{ width: '100%', paddingLeft: 28, paddingRight: 10, paddingTop: 5, paddingBottom: 5, borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                />
              </div>
            </Tip>
          </div>
        )}

        {/* Main content area — padding-bottom reserves space for the fixed BottomPanel capsule */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', paddingBottom: 56 }}>
          {bottomView === 'my' ? (
            <MyTasksPanel staffMap={staffMap} onCardClick={id => setOpenCard({ id } as Card)} />
          ) : bottomView === 'calendar' && canCalendar ? (
            <div style={{ padding: '12px 16px', flex: 1, overflowY: 'auto' }}>
              <TaskCalendar mode={effectiveMode} onCardClick={id => setOpenCard({ id } as Card)} onClose={() => setBottomView('board')} />
            </div>
          ) : loading ? (
            <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>
          ) : (
            <DndContext sensors={sensors} onDragStart={handleDragStart} onDragOver={handleDragOver} onDragEnd={handleDragEnd}>
              <div
                style={{
                  display: 'flex', gap: 10, padding: '8px 16px 10px', flex: 1,
                  overflowX: 'auto', overflowY: 'hidden', alignItems: 'flex-start',
                  scrollSnapType: 'x mandatory', WebkitOverflowScrolling: 'touch',
                }}
              >
                {sortedColumns.map((col, i) => {
                  const colCards = filteredCards[col.id] ?? [];
                  return (
                    <div key={col.id} style={{ scrollSnapAlign: 'start', flexShrink: 0, height: '100%', display: 'flex', width: isMobile ? 'calc(100vw - 32px)' : undefined }}>
                      <BoardColumn
                        col={col} colIndex={i} cards={colCards} staffMap={staffMap}
                        canDrag={canEdit} canEdit={canEdit} canCreate={canCreate}
                        isOver={overColId === col.id}
                        addColId={addColId} addTitle={addTitle} addSaving={addSaving} addInputRef={addInputRef}
                        editColId={editColId} editColName={editColName}
                        onCardClick={c => setOpenCard(c)}
                        onAddCard={colId => { setAddColId(colId); setAddTitle(''); }}
                        onAddSave={saveNewCard}
                        onAddChange={v => setAddTitle(v)}
                        onAddClose={() => setAddColId(null)}
                        onDetailCreate={(colId, title) => { setAddColId(null); setCreateInitTitle(title); setCreateOpen(true); }}
                        onCardArchive={canEdit ? archiveCardById : undefined}
                        onEditStart={(colId, name) => { setEditColId(colId); setEditColName(name); }}
                        onEditChange={n => setEditColName(n)}
                        onEditSave={saveColName}
                        onEditCancel={() => setEditColId(null)}
                        onColArchive={archiveColumn}
                      />
                    </div>
                  );
                })}

                {/* + Колонка */}
                {canEditCols && (
                  addingCol ? (
                    <div style={{ flex: '0 0 220px', minWidth: 220, flexShrink: 0, scrollSnapAlign: 'start', display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', background: 'var(--col)', borderRadius: 16, border: '2px dashed var(--primary)' }}>
                      <input
                        ref={newColInputRef as React.RefObject<HTMLInputElement>}
                        value={newColName}
                        onChange={e => setNewColName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') createColumn(); if (e.key === 'Escape') { setAddingCol(false); setNewColName(''); } }}
                        placeholder="Название колонки…"
                        style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                      />
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button onClick={createColumn} disabled={addColSaving || !newColName.trim()}
                          style={{ padding: '5px 12px', background: 'var(--act)', color: 'var(--on-act)', border: 'none', borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: addColSaving || !newColName.trim() ? 0.5 : 1 }}>
                          {addColSaving ? '…' : 'Создать'}
                        </button>
                        <button onClick={() => { setAddingCol(false); setNewColName(''); }}
                          style={{ padding: '5px 10px', background: 'none', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
                          ✕
                        </button>
                      </div>
                    </div>
                  ) : (
                    <Tip id="tasks.col.add">
                      <button
                        onClick={() => setAddingCol(true)}
                        style={{ flex: '0 0 180px', minWidth: 180, flexShrink: 0, scrollSnapAlign: 'start', height: 80, border: '2px dashed var(--line)', borderRadius: 16, background: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 700, color: 'var(--text-3)', fontFamily: 'inherit', transition: 'border-color .15s, color .15s' }}
                        onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--primary)'; e.currentTarget.style.color = 'var(--primary)'; }}
                        onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--line)'; e.currentTarget.style.color = 'var(--text-3)'; }}
                      >
                        + Колонка
                      </button>
                    </Tip>
                  )
                )}
              </div>
              <DragOverlay>
                {activeCard && (
                  <div style={{ width: 260, opacity: 0.95, transform: 'rotate(2deg)' }}>
                    <CardChip card={activeCard} staffMap={staffMap} onClick={() => {}} />
                  </div>
                )}
                {activeColId && (
                  <div style={{ width: 260, opacity: 0.9, transform: 'rotate(1deg)', background: 'var(--col)', borderRadius: 16, padding: '10px 12px', color: 'var(--text)', fontWeight: 800, fontSize: 15, boxShadow: 'var(--shadow-card)' }}>
                    {columns.find(c => c.id === activeColId)?.title ?? ''}
                  </div>
                )}
              </DragOverlay>
            </DndContext>
          )}
        </div>

        {/* Bottom nav panel */}
        <BottomPanel
          view={bottomView}
          canCalendar={canCalendar}
          onMyTasks={() => setBottomView('my')}
          onCalendar={() => setBottomView('calendar')}
          onBoard={() => setBottomView('board')}
          onOtherBoard={() => setBoardsOpen(true)}
        />

        {/* Modals */}
        {openCard && (
          <CardWindow
            cardId={openCard.id}
            canEdit={canEdit}
            canStatus={canStatus}
            canTemplates={canTemplates}
            onClose={() => { setOpenCard(null); load(); }}
          />
        )}
        {archiveOpen && (
          <TaskArchive onClose={() => setArchiveOpen(false)} onCardClick={id => { setArchiveOpen(false); setOpenCard({ id } as Card); }} />
        )}
        {templatesOpen && (
          <TaskTemplates onClose={() => setTemplatesOpen(false)} onCreated={id => { setTemplatesOpen(false); setOpenCard({ id } as Card); }} />
        )}
        {settingsOpen && <TasksBoardSettingsPanel onClose={() => setSettingsOpen(false)} />}
        {createOpen && (
          <CreateTaskModal
            columns={columns} labels={labels} staff={staffList}
            initialTitle={createInitTitle}
            onCreated={() => load()}
            onClose={() => setCreateOpen(false)}
          />
        )}
        {boardsOpen && (
          <BoardsModal
            currentBoardId={currentBoard?.id}
            onClose={() => {
              setBoardsOpen(false);
              // Refresh boards list after modal closes (board may have been created/deleted)
              apiGet<{ boards: Board[] }>('/api/tasks/boards').then(res => { if (res?.boards) setBoardsList(res.boards); });
            }}
            onSelect={board => { selectBoard(board); setBoardsOpen(false); }}
          />
        )}
      </div>
    </LabelsCtx.Provider>
  );
}

function BottomPanel({ view, canCalendar, onMyTasks, onCalendar, onBoard, onOtherBoard }: {
  view: BottomView; canCalendar: boolean;
  onMyTasks: () => void; onCalendar: () => void; onBoard: () => void; onOtherBoard: () => void;
}) {
  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 400;
  const items = [
    { id: 'my', label: 'Мои задачи', icon: CheckSquare, action: onMyTasks },
    ...(canCalendar ? [{ id: 'calendar', label: 'Календарь', icon: CalIcon, action: onCalendar }] : []),
    { id: 'board', label: 'Доска', icon: LayoutGrid, action: onBoard },
  ];
  return (
    <div style={{
      position: 'fixed', bottom: 12, left: 0, right: 0, zIndex: 50,
      display: 'flex', justifyContent: 'center', alignItems: 'center',
      pointerEvents: 'none',
    }}>
      <div style={{ display: 'inline-flex', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 11, padding: 3, gap: 2, pointerEvents: 'auto', boxShadow: 'var(--sh-2)' }}>
        {items.map(item => (
          <Tip key={item.id} id={`tasks.bottom.${item.id}`}>
            <button
              onClick={item.action}
              style={{
                background: view === item.id ? 'var(--seg-on-bg)' : 'transparent',
                color: view === item.id ? 'var(--seg-on-text)' : 'var(--text-2)',
                border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: view === item.id ? 700 : 600,
                fontSize: 13, height: 32, padding: isNarrow ? '0 10px' : '0 14px', borderRadius: 9,
                display: 'flex', alignItems: 'center', gap: 5,
                transition: 'background .15s, color .15s', whiteSpace: 'nowrap',
              }}
            >
              <Icon icon={item.icon} size={13} />
              {!isNarrow && item.label}
            </button>
          </Tip>
        ))}
        <Tip id="tasks.bottom.other_board">
          <button
            onClick={onOtherBoard}
            style={{
              background: 'transparent', color: 'var(--text-2)',
              border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600,
              fontSize: 13, height: 32, padding: '0 14px', borderRadius: 9,
              display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
            }}
          >
            <Icon icon={LayoutGrid} size={13} />
            Другая доска…
          </button>
        </Tip>
      </div>
    </div>
  );
}
