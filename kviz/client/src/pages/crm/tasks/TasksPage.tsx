import { useState, useEffect, useCallback, useRef } from 'react';
import { createContext, useContext } from 'react';
import { useOpenEntity } from '../../../lib/useOpenEntity';
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
  type DragEndEvent, type DragStartEvent, type DragOverEvent,
  PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core';
import { apiGet, apiPost, apiPatch } from '../../../api';
import { useLive } from '../../../lib/live';
import { useCan, useSeeAll } from '../../../lib/permContext';
import { toast } from '../../../lib/toast';
import { PageToolbar } from '../../../components/ui/PageToolbar';
import { Icon } from '../../../components/ui/Icon';
import { Tip } from '../../../components/Tip';
import { CtxMenu } from '../../../components/ui/CtxMenu';
import { StageArrowHeader } from '../BoardShared';
import {
  CheckSquare, MessageSquare, Paperclip, LayoutGrid, Calendar as CalIcon,
  Archive, Copy, Settings,
} from 'lucide-react';
import CardWindow from './CardWindow';
import { TaskCalendar } from './TaskCalendar';
import { TaskArchive } from './TaskArchive';
import { TaskTemplates } from './TaskTemplates';
import BoardsModal, { type Board, bgToColor } from './BoardsModal';
import TasksBoardSettingsPanel from './TasksBoardSettingsPanel';

// Default column colors when none set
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

function priorityColor(p: string) {
  if (p === 'high')   return '#EF4444';
  if (p === 'medium') return '#F59E0B';
  return 'var(--text-3)';
}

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

function CardChip({ card, onClick, onArchive }: { card: Card; onClick: () => void; onArchive?: () => void }) {
  const due = dueBadge(card.due_at);
  const hasDesc = !!(card.description);
  const hasFiles = !!(card.files?.length);
  const ctxItems = [
    { label: 'Открыть', onClick },
    { label: 'В архив', danger: true, confirm: 'Перенести карточку в архив?', onClick: () => onArchive?.(), separator: true },
  ];
  return (
    <CtxMenu items={onArchive ? ctxItems : [ctxItems[0]]}>
      <div
        onClick={onClick}
        style={{
          background: 'var(--card-glass)', border: '1px solid var(--card-edge)', borderRadius: 12,
          padding: '10px 12px', cursor: 'pointer', fontSize: 13, lineHeight: 1.4,
          boxShadow: 'var(--shadow)', transition: 'box-shadow .15s, transform .1s', userSelect: 'none',
          display: 'flex', flexDirection: 'column', gap: 5,
        }}
        onMouseEnter={e => { e.currentTarget.style.boxShadow = '0 0 0 2px var(--act)'; }}
        onMouseLeave={e => { e.currentTarget.style.boxShadow = 'var(--shadow)'; }}
      >
        {/* title */}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: priorityColor(card.priority), flexShrink: 0, marginTop: 4 }} />
          <span style={{ fontWeight: 600, color: card.is_done ? 'var(--text-3)' : 'var(--text)', flex: 1, wordBreak: 'break-word', textDecoration: card.is_done ? 'line-through' : 'none' }}>{card.title}</span>
        </div>
        {/* labels */}
        {card.label_ids?.length > 0 && <LabelDots labelIds={card.label_ids} />}
        {/* meta row */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 11, color: 'var(--text-3)' }}>
          {due && <span style={{ background: due.bg, color: due.color, borderRadius: 4, padding: '1px 5px', fontWeight: 600, fontSize: 11 }}>{due.text}</span>}
          {card.lead_name && <span style={{ color: 'var(--primary)', fontWeight: 500 }}>{card.lead_name}</span>}
          {hasDesc && <Icon icon={MessageSquare} size={11} style={{ opacity: .6 }} />}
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
          {(card.attachment_count > 0 || hasFiles) && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <Icon icon={Paperclip} size={11} />
              {card.attachment_count || (card.files as unknown[])?.length || ''}
            </span>
          )}
        </div>
        {card.is_done && <span style={{ fontSize: 11, color: 'var(--success, #10B981)', fontWeight: 600 }}>✓ Выполнено</span>}
      </div>
    </CtxMenu>
  );
}

function DraggableCard({ card, canDrag, onClick, onArchive }: { card: Card; canDrag: boolean; onClick: () => void; onArchive?: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id, disabled: !canDrag });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} style={{ opacity: isDragging ? 0.3 : 1 }}>
      <CardChip card={card} onClick={onClick} onArchive={onArchive} />
    </div>
  );
}

function DroppableCol({
  col, cards, colIndex, canDrag, canCreate, isOver, onCardClick, onAddCard, onCardArchive,
}: {
  col: Column; cards: Card[]; colIndex: number; canDrag: boolean; canCreate: boolean;
  isOver: boolean; onCardClick: (c: Card) => void; onAddCard: (colId: string) => void;
  onCardArchive?: (cardId: string) => void;
}) {
  const { setNodeRef } = useDroppable({ id: col.id });
  const color = col.color || COL_PALETTE[colIndex % COL_PALETTE.length];
  return (
    <div
      ref={setNodeRef}
      style={{
        flex: '0 0 260px', minWidth: 260, display: 'flex', flexDirection: 'column',
        maxHeight: '100%', overflowY: 'auto',
        outline: isOver ? '2px solid var(--primary)' : 'none',
        borderRadius: 12, transition: 'outline .1s',
      }}
    >
      <StageArrowHeader
        name={col.title}
        color={color}
        count={cards.length}
        onAdd={canCreate ? () => onAddCard(col.id) : undefined}
      />
      {/* cards */}
      <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
        {cards.map(c => (
          <DraggableCard key={c.id} card={c} canDrag={canDrag} onClick={() => onCardClick(c)} onArchive={onCardArchive ? () => onCardArchive(c.id) : undefined} />
        ))}
      </div>
      {/* add from template placeholder */}
      {canCreate && (
        <Tip id="tasks.add_card">
          <button
            onClick={() => onAddCard(col.id)}
            style={{
              margin: '0 10px 10px', padding: '7px 10px', background: 'rgba(255,255,255,.08)',
              border: '1px dashed var(--border)', borderRadius: 8, cursor: 'pointer',
              fontSize: 12, color: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 5,
              fontFamily: 'inherit', transition: 'border-color .15s',
            }}
            onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--primary)')}
            onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)')}
          >
            + Добавить карточку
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
  const canSeeAllVal = useSeeAll('tasks.cards');
  const canCalendar  = useCan('tasks.calendar', 'view');
  const canArchive   = useCan('tasks.archive', 'view');
  const canTemplates = useCan('tasks.templates', 'view');

  const [mode, setMode]   = useState<Mode>('assigned');
  const [bottomView, setBottomView] = useState<BottomView>('board');

  const [archiveOpen, setArchiveOpen]     = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen]   = useState(false);
  const [boardsOpen, setBoardsOpen]       = useState(false);
  const [currentBoard, setCurrentBoard]   = useState<Board | null>(null);

  const [columns, setColumns] = useState<Column[]>([]);
  const [cards, setCards]     = useState<Record<string, Card[]>>({});
  const [labels, setLabels]   = useState<Label[]>([]);
  const [overdueCount, setOverdueCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [overColId, setOverColId]   = useState<string | null>(null);
  const [openCard, setOpenCard]     = useState<Card | null>(null);
  useOpenEntity((kind, id) => { if (kind === 'task') setOpenCard({ id } as Card); });
  const [addColId, setAddColId]   = useState<string | null>(null);
  const [addTitle, setAddTitle]   = useState('');
  const [addSaving, setAddSaving] = useState(false);
  const [filterDue, setFilterDue] = useState('');
  const addInputRef = useRef<HTMLInputElement>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const effectiveMode: Mode = bottomView === 'my'
    ? 'assigned'
    : (canSeeAllVal ? mode : (mode === 'all' ? 'assigned' : mode));

  const load = useCallback(async () => {
    setLoadError(null);
    const params = new URLSearchParams({ mode: effectiveMode });
    if (filterDue === 'overdue') params.set('overdue', '1');
    if (currentBoard && currentBoard.id !== 'default') params.set('board_id', currentBoard.id);

    try {
      const [boardRes, labelsRes] = await Promise.all([
        apiGet<{ columns: Column[]; cards: Record<string, Card[]>; counts: { overdue: number } }>(`/api/tasks/board?${params}`),
        apiGet<Label[]>('/api/tasks/labels'),
      ]);
      if (boardRes) {
        setColumns(boardRes.columns);
        setCards(boardRes.cards);
        setOverdueCount(boardRes.counts?.overdue ?? 0);
      }
      if (labelsRes && Array.isArray(labelsRes)) setLabels(labelsRes);
    } catch (e) {
      setLoadError((e as Error).message || 'Не удалось загрузить задачи');
    } finally {
      setLoading(false);
    }
  }, [effectiveMode, filterDue, currentBoard]);

  useEffect(() => { load(); }, [load]);
  useLive(['tasks'], load);

  async function archiveCardById(cardId: string) {
    const res = await apiPatch<{ ok: boolean }>(`/api/tasks/cards/${cardId}`, { is_archived: true });
    if (res?.ok) load(); else toast.error('Не удалось архивировать');
  }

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

    let srcCol: string | null = null;
    for (const [cid, cs] of Object.entries(cards)) {
      if (cs.find(c => c.id === cardId)) { srcCol = cid; break; }
    }
    if (!srcCol || srcCol === targetColId) return;

    // Optimistic update: move card to end of target column
    let snapshot: typeof cards | null = null;
    setCards(prev => {
      snapshot = prev;
      const src = prev[srcCol!]?.filter(c => c.id !== cardId) ?? [];
      const movedCard = prev[srcCol!]?.find(c => c.id === cardId);
      if (!movedCard) return prev;
      return { ...prev, [srcCol!]: src, [targetColId]: [...(prev[targetColId] ?? []), { ...movedCard, column_id: targetColId }] };
    });

    // Compute sort: after last card in target column
    const targetCards = cards[targetColId] ?? [];
    const maxSort = targetCards.reduce((m, c) => Math.max(m, (c as any).sort ?? 0), 0);
    const sort = maxSort + 65536;

    const res = await apiPatch<{ ok: boolean }>(`/api/tasks/cards/${cardId}/move`, { column_id: targetColId, sort });
    if (!res?.ok) {
      toast.error('Не удалось переместить карточку');
      if (snapshot) setCards(snapshot); // rollback
      else load();
    }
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
    if (res?.id) { setAddColId(null); setAddTitle(''); load(); }
    else toast.error('Не удалось создать задачу');
  }

  useEffect(() => {
    if (addColId && addInputRef.current) addInputRef.current.focus();
  }, [addColId]);

  if (!canView) return (
    <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>Нет доступа к задачам</div>
  );

  if (loadError) return (
    <div style={{ padding: 32, textAlign: 'center' }}>
      <div style={{ color: 'var(--c-danger, #ef4444)', marginBottom: 12 }}>{loadError}</div>
      <button className="btn-primary" onClick={load}>Повторить</button>
    </div>
  );

  const modesAvailable: Mode[] = canSeeAllVal ? ['assigned', 'created', 'watching', 'all'] : ['assigned', 'created', 'watching'];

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
    const firstCol = columns[0];
    if (firstCol) { setAddColId(firstCol.id); setAddTitle(''); }
  };

  return (
    <LabelsCtx.Provider value={{ labels }}>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: boardBg }}>

        {/* Toolbar */}
        <PageToolbar
          title={currentBoard ? currentBoard.name : 'Задачи'}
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

        {/* Main content area */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {bottomView === 'calendar' && canCalendar ? (
            <div style={{ padding: '12px 16px', flex: 1, overflowY: 'auto' }}>
              <TaskCalendar mode={effectiveMode} onCardClick={id => setOpenCard({ id } as Card)} onClose={() => setBottomView('board')} />
            </div>
          ) : (
            loading ? (
              <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>
            ) : (
              <DndContext sensors={sensors} onDragStart={handleDragStart} onDragOver={handleDragOver} onDragEnd={handleDragEnd}>
                <div
                  style={{
                    display: 'flex', gap: 10, padding: '12px 16px 10px', flex: 1,
                    overflowX: 'auto', overflowY: 'hidden', alignItems: 'flex-start',
                    scrollSnapType: 'x mandatory', WebkitOverflowScrolling: 'touch',
                  }}
                >
                  {columns.map((col, i) => {
                    const colCards = cards[col.id] ?? [];
                    return (
                      <div key={col.id} style={{ scrollSnapAlign: 'start', flexShrink: 0, height: '100%', display: 'flex' }}>
                        <DroppableCol
                          col={col} colIndex={i} cards={colCards} canDrag={canEdit} canCreate={canCreate}
                          isOver={overColId === col.id}
                          onCardClick={c => setOpenCard(c)}
                          onAddCard={colId => { setAddColId(colId); setAddTitle(''); }}
                          onCardArchive={canEdit ? archiveCardById : undefined}
                        />
                      </div>
                    );
                  })}
                </div>
                <DragOverlay>
                  {activeCard && (
                    <div style={{ width: 260, opacity: 0.95, transform: 'rotate(2deg)' }}>
                      <CardChip card={activeCard} onClick={() => {}} />
                    </div>
                  )}
                </DragOverlay>
              </DndContext>
            )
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

        {/* Quick-add card */}
        {addColId && (
          <div style={{
            position: 'fixed', bottom: 60, left: '50%', transform: 'translateX(-50%)',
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
              <button onClick={saveNewCard} disabled={addSaving || !addTitle.trim()} style={{ padding: '7px 16px', background: 'var(--act)', color: 'var(--on-act)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: addSaving || !addTitle.trim() ? 0.5 : 1 }}>
                {addSaving ? 'Сохраняю…' : 'Добавить'}
              </button>
            </div>
          </div>
        )}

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
        {boardsOpen && (
          <BoardsModal
            currentBoardId={currentBoard?.id}
            onClose={() => setBoardsOpen(false)}
            onSelect={board => { setCurrentBoard(board); setBoardsOpen(false); }}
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
  const items = [
    { id: 'my', label: 'Мои задачи', icon: CheckSquare, action: onMyTasks },
    ...(canCalendar ? [{ id: 'calendar', label: 'Календарь', icon: CalIcon, action: onCalendar }] : []),
    { id: 'board', label: 'Доска', icon: LayoutGrid, action: onBoard },
  ];
  return (
    <div style={{
      display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 4,
      padding: '6px 12px 8px',
      borderTop: '1px solid var(--border)',
      background: 'var(--surface)',
      flexShrink: 0,
    }}>
      <div style={{ display: 'inline-flex', background: 'var(--bar,rgba(0,0,0,.08))', borderRadius: 11, padding: 3, gap: 2 }}>
        {items.map(item => (
          <Tip key={item.id} id={`tasks.bottom.${item.id}`}>
            <button
              key={item.id}
              onClick={item.action}
              style={{
                background: view === item.id ? '#fff' : 'transparent',
                color: view === item.id ? 'var(--text)' : 'var(--text-2)',
                border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: view === item.id ? 700 : 600,
                fontSize: 13, height: 32, padding: '0 14px', borderRadius: 9,
                display: 'flex', alignItems: 'center', gap: 5,
                transition: 'background .15s, color .15s', whiteSpace: 'nowrap',
                boxShadow: view === item.id ? '0 1px 4px rgba(0,0,0,.12)' : 'none',
              }}
            >
              <Icon icon={item.icon} size={13} />
              {item.label}
            </button>
          </Tip>
        ))}
        <Tip id="tasks.bottom.other_board">
          <button
            onClick={onOtherBoard}
            style={{
              background: 'transparent',
              color: 'var(--text-2)',
              border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600,
              fontSize: 13, height: 32, padding: '0 14px', borderRadius: 9,
              display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
            }}
          >
            <Icon icon={Settings} size={13} />
            Другая доска…
          </button>
        </Tip>
      </div>
    </div>
  );
}
