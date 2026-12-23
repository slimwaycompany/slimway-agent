import { useState, useEffect, useCallback, useRef } from 'react';
import { useOpenEntity } from '../../../lib/useOpenEntity';
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
  type DragEndEvent, type DragStartEvent, type DragOverEvent,
  PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core';
import { apiGet, apiPost } from '../../../api';
import { useLive } from '../../../lib/live';
import { useCan, useSeeAll } from '../../../lib/permContext';
import { toast } from '../../../lib/toast';
import PageHeader from '../../../components/ui/PageHeader';
import { Icon } from '../../../components/ui/Icon';
import { Tip } from '../../../components/Tip';
import {
  CheckSquare, MessageSquare, Paperclip, Plus,
  LayoutGrid, Calendar, Archive, Copy,
} from 'lucide-react';
import CardWindow from './CardWindow';
import { TaskCalendar } from './TaskCalendar';
import { TaskArchive } from './TaskArchive';
import { TaskTemplates } from './TaskTemplates';

interface Column {
  id: string;
  title: string;
  color: string;
  sort: number;
  wip_limit: number | null;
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
  created_by_name: string;
}

type Mode = 'assigned' | 'created' | 'watching' | 'all';

const MODE_LABELS: Record<Mode, string> = {
  assigned: 'Мои',
  created:  'Создал',
  watching: 'Слежу',
  all:      'Все',
};

function yekNow() {
  return Date.now() + 5 * 3600_000;
}

function priorityColor(p: string) {
  if (p === 'high')   return '#EF4444';
  if (p === 'medium') return '#F59E0B';
  return 'var(--text-3)';
}

function dueBadge(due: string | null) {
  if (!due) return null;
  const ms = new Date(due).getTime() - yekNow();
  const days = Math.ceil(ms / 86400_000);
  if (days < 0)  return { text: 'Просрочено', color: '#EF4444', bg: '#FEE2E2' };
  if (days === 0) return { text: 'Сегодня',   color: '#D97706', bg: '#FEF3C7' };
  if (days === 1) return { text: 'Завтра',    color: '#D97706', bg: '#FEF3C7' };
  return null;
}

function CardChip({ card, onClick }: { card: Card; onClick: () => void }) {
  const due = dueBadge(card.due_at);
  return (
    <div
      onClick={onClick}
      style={{
        background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10,
        padding: '10px 12px', cursor: 'pointer', fontSize: 13, lineHeight: 1.4,
        boxShadow: 'var(--shadow)', transition: 'transform .1s', userSelect: 'none',
        display: 'flex', flexDirection: 'column', gap: 5,
      }}
      onMouseEnter={e => (e.currentTarget.style.transform = 'translateY(-1px)')}
      onMouseLeave={e => (e.currentTarget.style.transform = '')}
    >
      {/* title + priority dot */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: priorityColor(card.priority), flexShrink: 0, marginTop: 4 }} />
        <span style={{ fontWeight: 600, color: 'var(--text)', flex: 1, wordBreak: 'break-word' }}>{card.title}</span>
      </div>
      {/* labels */}
      {card.label_ids?.length > 0 && <LabelDots labelIds={card.label_ids} />}
      {/* meta row */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 11, color: 'var(--text-3)' }}>
        {due && <span style={{ background: due.bg, color: due.color, borderRadius: 4, padding: '1px 5px', fontWeight: 600, fontSize: 11 }}>{due.text}</span>}
        {card.lead_name && <span style={{ color: 'var(--primary)', fontWeight: 500 }}>{card.lead_name}</span>}
        {card.checklist_total > 0 && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <Icon icon={CheckSquare} size={11} />
            {card.checklist_done}/{card.checklist_total}
          </span>
        )}
        {card.comment_count > 0 && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <Icon icon={MessageSquare} size={11} />
            {card.comment_count}
          </span>
        )}
        {card.attachment_count > 0 && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <Icon icon={Paperclip} size={11} />
            {card.attachment_count}
          </span>
        )}
      </div>
      {card.is_done && (
        <span style={{ fontSize: 11, color: 'var(--success, #10B981)', fontWeight: 600 }}>✓ Выполнено</span>
      )}
    </div>
  );
}

function LabelDots({ labelIds }: { labelIds: string[] }) {
  const { labels } = useLabelsCtx();
  const dots = labelIds.map(id => labels.find(l => l.id === id)).filter(Boolean) as Label[];
  if (!dots.length) return null;
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
      {dots.map(l => (
        <span key={l.id} style={{ background: l.color, borderRadius: 4, padding: '2px 7px', fontSize: 10, color: '#fff', fontWeight: 600 }}>{l.title}</span>
      ))}
    </div>
  );
}

// Simple context to avoid prop-drilling labels into deep components
import { createContext, useContext } from 'react';
const LabelsCtx = createContext<{ labels: Label[] }>({ labels: [] });
function useLabelsCtx() { return useContext(LabelsCtx); }

function DraggableCard({ card, canDrag, onClick }: { card: Card; canDrag: boolean; onClick: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id, disabled: !canDrag });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} style={{ opacity: isDragging ? 0.3 : 1 }}>
      <CardChip card={card} onClick={onClick} />
    </div>
  );
}

function DroppableCol({
  col, cards, canDrag, canCreate, isOver, onCardClick, onAddCard,
}: {
  col: Column; cards: Card[]; canDrag: boolean; canCreate: boolean;
  isOver: boolean; onCardClick: (c: Card) => void; onAddCard: (colId: string) => void;
}) {
  const { setNodeRef } = useDroppable({ id: col.id });
  const over = col.wip_limit != null && cards.length >= col.wip_limit;
  return (
    <div
      ref={setNodeRef}
      style={{
        flex: '0 0 240px', background: isOver ? 'color-mix(in srgb, var(--primary) 8%, var(--bg))' : 'var(--bg)',
        borderRadius: 12, padding: '0 0 12px', display: 'flex', flexDirection: 'column',
        border: isOver ? '2px dashed var(--primary)' : '2px solid transparent',
        transition: 'background .15s, border .15s', minWidth: 240,
      }}
    >
      {/* column header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 12px 10px', position: 'sticky', top: 0, background: 'inherit', borderRadius: '12px 12px 0 0', zIndex: 1 }}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: col.color || 'var(--primary)', flexShrink: 0 }} />
        <span style={{ fontWeight: 700, color: 'var(--text)', fontSize: 13, flex: 1 }}>{col.title}</span>
        <span style={{ fontSize: 11, color: over ? '#EF4444' : 'var(--text-3)', fontWeight: 600, background: over ? '#FEE2E2' : 'var(--border)', borderRadius: 10, padding: '1px 7px' }}>
          {cards.length}{col.wip_limit != null ? `/${col.wip_limit}` : ''}
        </span>
      </div>
      {/* cards */}
      <div style={{ padding: '0 10px', display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 40 }}>
        {cards.map(c => (
          <DraggableCard key={c.id} card={c} canDrag={canDrag} onClick={() => onCardClick(c)} />
        ))}
      </div>
      {/* add card button */}
      {canCreate && (
        <Tip id="tasks.add_card">
          <button
            onClick={() => onAddCard(col.id)}
            style={{
              margin: '10px 10px 0', padding: '7px 10px', background: 'none',
              border: '1px dashed var(--border)', borderRadius: 8, cursor: 'pointer',
              fontSize: 12, color: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 5,
              fontFamily: 'inherit', transition: 'border-color .15s',
            }}
            onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--primary)')}
            onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)')}
          >
            <Icon icon={Plus} size={13} />
            Добавить карточку
          </button>
        </Tip>
      )}
    </div>
  );
}

export default function TasksPage() {
  const canView      = useCan('tasks.cards', 'view');
  const canCreate    = useCan('tasks.cards', 'create');
  const canEdit      = useCan('tasks.cards', 'edit');
  const canStatus    = useCan('tasks.cards', 'status');
  const canSeeAll    = useSeeAll('tasks.cards');
  const canCalendar  = useCan('tasks.calendar', 'view');
  const canArchive   = useCan('tasks.archive', 'view');
  const canTemplates = useCan('tasks.templates', 'view');

  const [mode, setMode]       = useState<Mode>('assigned');
  const [view, setView]       = useState<'board' | 'calendar'>('board');
  const [archiveOpen, setArchiveOpen]     = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [columns, setColumns] = useState<Column[]>([]);
  const [cards, setCards]     = useState<Record<string, Card[]>>({});
  const [labels, setLabels] = useState<Label[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeCard, setActiveCard]   = useState<Card | null>(null);
  const [overColId, setOverColId]     = useState<string | null>(null);
  const [openCard, setOpenCard]     = useState<Card | null>(null);
  useOpenEntity((kind, id) => { if (kind === 'task') setOpenCard({ id } as Card); });
  const [addColId, setAddColId]     = useState<string | null>(null);
  const [addTitle, setAddTitle]     = useState('');
  const [addSaving, setAddSaving]   = useState(false);
  const addInputRef = useRef<HTMLInputElement>(null);

  const [filterLabel, setFilterLabel] = useState('');
  const [filterPriority, setFilterPriority] = useState('');
  const [filterDue, setFilterDue]     = useState('');

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const effectiveMode: Mode = canSeeAll ? mode : (mode === 'all' ? 'assigned' : mode);

  const load = useCallback(async () => {
    setLoadError(null);
    const params = new URLSearchParams({ mode: effectiveMode });
    if (filterLabel)    params.set('label_id', filterLabel);
    if (filterPriority) params.set('priority', filterPriority);
    if (filterDue)      params.set('due', filterDue);

    try {
      const [boardRes, labelsRes] = await Promise.all([
        apiGet<{ columns: Column[]; cards: Record<string, Card[]> }>(`/api/tasks/board?${params}`),
        apiGet<Label[]>('/api/tasks/labels'),
      ]);
      if (boardRes) {
        setColumns(boardRes.columns);
        setCards(boardRes.cards);
      }
      if (labelsRes && Array.isArray(labelsRes)) setLabels(labelsRes);
    } catch (e) {
      setLoadError((e as Error).message || 'Не удалось загрузить задачи');
    } finally {
      setLoading(false);
    }
  }, [effectiveMode, filterLabel, filterPriority, filterDue]);

  useEffect(() => { load(); }, [load]);
  useLive(['tasks'], load);

  function handleDragOver(e: DragOverEvent) {
    setOverColId(e.over ? String(e.over.id) : null);
  }

  async function handleDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    setActiveCard(null);
    setOverColId(null);
    if (!over || active.id === over.id) return;

    const cardId = String(active.id);
    const targetColId = String(over.id);

    // find source column
    let srcCol: string | null = null;
    for (const [cid, cs] of Object.entries(cards)) {
      if (cs.find(c => c.id === cardId)) { srcCol = cid; break; }
    }
    if (!srcCol || srcCol === targetColId) return;

    // optimistic update
    setCards(prev => {
      const src = prev[srcCol!]?.filter(c => c.id !== cardId) ?? [];
      const movedCard = prev[srcCol!]?.find(c => c.id === cardId);
      if (!movedCard) return prev;
      return { ...prev, [srcCol!]: src, [targetColId]: [...(prev[targetColId] ?? []), { ...movedCard, column_id: targetColId }] };
    });

    const res = await apiPost<{ ok: boolean }>(`/api/tasks/cards/${cardId}/move`, { column_id: targetColId });
    if (!res?.ok) { toast.error('Не удалось переместить карточку'); load(); }
  }

  function handleDragStart(e: DragStartEvent) {
    for (const cs of Object.values(cards)) {
      const c = cs.find(x => x.id === String(e.active.id));
      if (c) { setActiveCard(c); return; }
    }
  }

  async function saveNewCard() {
    if (!addTitle.trim() || !addColId) return;
    setAddSaving(true);
    const res = await apiPost<{ id: string }>('/api/tasks/cards', { column_id: addColId, title: addTitle.trim() });
    setAddSaving(false);
    if (res?.id) {
      setAddColId(null); setAddTitle('');
      load();
    } else {
      toast.error('Не удалось создать задачу');
    }
  }

  useEffect(() => {
    if (addColId && addInputRef.current) addInputRef.current.focus();
  }, [addColId]);

  if (!canView) return (
    <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>
      Нет доступа к задачам
    </div>
  );

  if (loadError) return (
    <div style={{ padding: 32, textAlign: 'center' }}>
      <div style={{ color: 'var(--c-danger, #ef4444)', marginBottom: 12 }}>{loadError}</div>
      <button className="btn-primary" onClick={load}>Повторить</button>
    </div>
  );

  const modesAvailable: Mode[] = canSeeAll ? ['assigned', 'created', 'watching', 'all'] : ['assigned', 'created', 'watching'];

  return (
    <LabelsCtx.Provider value={{ labels }}>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {/* Header */}
        <PageHeader title="Задачи" actions={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {/* Mode tabs */}
            <div style={{ display: 'flex', gap: 4, background: 'var(--border)', borderRadius: 8, padding: 3 }}>
              {modesAvailable.map(m => (
                <Tip key={m} id={`tasks.mode.${m}`}>
                  <button
                    onClick={() => setMode(m)}
                    style={{
                      padding: '4px 12px', borderRadius: 6, border: 'none', cursor: 'pointer',
                      fontSize: 12, fontWeight: 600, fontFamily: 'inherit',
                      background: effectiveMode === m ? 'var(--surface)' : 'transparent',
                      color: effectiveMode === m ? 'var(--primary)' : 'var(--text-2)',
                      boxShadow: effectiveMode === m ? 'var(--shadow)' : 'none',
                      transition: 'all .15s',
                    }}
                  >
                    {MODE_LABELS[m]}
                  </button>
                </Tip>
              ))}
            </div>
            {/* Filters */}
            <Tip id="tasks.filter.label">
              <select value={filterLabel} onChange={e => setFilterLabel(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer' }}>
                <option value="">Все метки</option>
                {labels.map(l => <option key={l.id} value={l.id}>{l.title}</option>)}
              </select>
            </Tip>
            <Tip id="tasks.filter.priority">
              <select value={filterPriority} onChange={e => setFilterPriority(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer' }}>
                <option value="">Любой приоритет</option>
                <option value="high">Высокий</option>
                <option value="medium">Средний</option>
                <option value="low">Низкий</option>
              </select>
            </Tip>
            <Tip id="tasks.filter.due">
              <select value={filterDue} onChange={e => setFilterDue(e.target.value)}
                style={{ padding: '4px 8px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer' }}>
                <option value="">Любой срок</option>
                <option value="overdue">Просрочено</option>
                <option value="today">Сегодня</option>
                <option value="week">На неделю</option>
              </select>
            </Tip>
            {/* View switcher */}
            {canCalendar && (
              <div style={{ display: 'flex', gap: 2, background: 'var(--border)', borderRadius: 8, padding: 3 }}>
                <Tip id="tasks.board.view">
                  <button onClick={() => setView('board')} title="Доска"
                    style={{ padding: '4px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12, background: view === 'board' ? 'var(--surface)' : 'transparent', color: view === 'board' ? 'var(--primary)' : 'var(--text-2)', fontFamily: 'inherit' }}>
                    <Icon icon={LayoutGrid} size={14} />
                  </button>
                </Tip>
                <Tip id="tasks.calendar.view">
                  <button onClick={() => setView('calendar')} title="Календарь"
                    style={{ padding: '4px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12, background: view === 'calendar' ? 'var(--surface)' : 'transparent', color: view === 'calendar' ? 'var(--primary)' : 'var(--text-2)', fontFamily: 'inherit' }}>
                    <Icon icon={Calendar} size={14} />
                  </button>
                </Tip>
              </div>
            )}
            {canArchive && (
              <Tip id="tasks.archive.btn">
                <button onClick={() => setArchiveOpen(true)}
                  style={{ padding: '4px 10px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-2)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Icon icon={Archive} size={13} /> Архив
                </button>
              </Tip>
            )}
            {canTemplates && (
              <Tip id="tasks.template.create">
                <button onClick={() => setTemplatesOpen(true)}
                  style={{ padding: '4px 10px', borderRadius: 7, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-2)', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Icon icon={Copy} size={13} /> Шаблоны
                </button>
              </Tip>
            )}
          </div>
        } />

        {/* Calendar view */}
        {view === 'calendar' && canCalendar && (
          <div style={{ padding: '12px 16px', flex: 1, overflowY: 'auto' }}>
            <TaskCalendar mode={effectiveMode} onCardClick={id => setOpenCard({ id } as Card)} onClose={() => setView('board')} />
          </div>
        )}

        {/* Board */}
        {view === 'board' && (loading ? (
          <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>
        ) : (
          <DndContext sensors={sensors} onDragStart={handleDragStart} onDragOver={handleDragOver} onDragEnd={handleDragEnd}>
            <div
              style={{
                display: 'flex', gap: 12, padding: '12px 16px 20px', flex: 1,
                overflowX: 'auto', overflowY: 'hidden', alignItems: 'flex-start',
                // Mobile scroll-snap
                scrollSnapType: 'x mandatory',
                WebkitOverflowScrolling: 'touch',
              }}
            >
              {columns.map(col => {
                const colCards = cards[col.id] ?? [];
                return (
                  <div key={col.id} style={{ scrollSnapAlign: 'start', flexShrink: 0, maxHeight: 'calc(100vh - 120px)', overflowY: 'auto', borderRadius: 12 }}>
                    <DroppableCol
                      col={col} cards={colCards} canDrag={canEdit} canCreate={canCreate}
                      isOver={overColId === col.id}
                      onCardClick={c => setOpenCard(c)}
                      onAddCard={colId => { setAddColId(colId); setAddTitle(''); }}
                    />
                  </div>
                );
              })}
            </div>
            <DragOverlay>
              {activeCard && <div style={{ width: 240, opacity: 0.95, transform: 'rotate(2deg)' }}><CardChip card={activeCard} onClick={() => {}} /></div>}
            </DragOverlay>
          </DndContext>
        ))}

        {/* Quick-add card input */}
        {addColId && (
          <div style={{
            position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)',
            background: 'var(--surface)', border: '1.5px solid var(--primary)', borderRadius: 12,
            padding: '14px 16px', boxShadow: '0 8px 24px rgba(0,0,0,.18)', width: 'min(380px, 90vw)',
            display: 'flex', flexDirection: 'column', gap: 10, zIndex: 400,
          }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>
              Новая задача: {columns.find(c => c.id === addColId)?.title}
            </div>
            <input
              ref={addInputRef}
              value={addTitle}
              onChange={e => setAddTitle(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveNewCard(); if (e.key === 'Escape') setAddColId(null); }}
              placeholder="Название задачи…"
              style={{ padding: '8px 12px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', outline: 'none' }}
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setAddColId(null)} style={{ padding: '7px 14px', background: 'none', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>Отмена</button>
              <button onClick={saveNewCard} disabled={addSaving || !addTitle.trim()} style={{ padding: '7px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: addSaving || !addTitle.trim() ? 0.5 : 1 }}>
                {addSaving ? 'Сохраняю…' : 'Добавить'}
              </button>
            </div>
          </div>
        )}

        {/* Card window */}
        {openCard && (
          <CardWindow
            cardId={openCard.id}
            canEdit={canEdit}
            canStatus={canStatus}
            canTemplates={canTemplates}
            onClose={() => { setOpenCard(null); load(); }}
          />
        )}

        {/* Archive modal */}
        {archiveOpen && (
          <TaskArchive onClose={() => setArchiveOpen(false)} onCardClick={id => { setArchiveOpen(false); setOpenCard({ id } as Card); }} />
        )}

        {/* Templates modal */}
        {templatesOpen && (
          <TaskTemplates onClose={() => setTemplatesOpen(false)} onCreated={id => { setTemplatesOpen(false); setOpenCard({ id } as Card); }} />
        )}
      </div>
    </LabelsCtx.Provider>
  );
}

