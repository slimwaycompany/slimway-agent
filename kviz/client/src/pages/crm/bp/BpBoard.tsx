import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
  type DragEndEvent, type DragStartEvent, PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core';
import { apiGet, apiPost } from '../../../api';
import { useLive } from '../../../lib/live';
import { usePerm, useRole } from '../../../lib/permContext';
import { toast } from '../../../lib/toast';
import { type BpProcessConfig, type BpStage, type BpTransition, BP_STAGE_LABELS, formatMoney } from './BpConfig';
import BpCardModal from './BpCardModal';
import BpCreateModal from './BpCreateModal';
import CheckinShiftBar from './CheckinShiftBar';

type Card = Record<string, unknown>;

function yekToday() {
  const d = new Date(Date.now() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}
function weekAgo() {
  const d = new Date(Date.now() + 5 * 3600_000 - 7 * 86400_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}
function monthAgo() {
  const d = new Date(Date.now() + 5 * 3600_000 - 30 * 86400_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function CardChip({ card, onClick }: { card: Card; onClick: () => void }) {
  const title = String(card.title ?? card.subject_name ?? '—');
  const amount = card.amount ? formatMoney(Number(card.amount)) : null;
  const disc = card.has_discrepancy as boolean | undefined;
  return (
    <div onClick={onClick} style={{
      background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10,
      padding: '10px 12px', cursor: 'pointer', fontSize: 13, lineHeight: 1.4,
      boxShadow: 'var(--shadow)', transition: 'transform .1s', userSelect: 'none',
    }}
      onMouseEnter={e => (e.currentTarget.style.transform = 'translateY(-1px)')}
      onMouseLeave={e => (e.currentTarget.style.transform = '')}>
      <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>
        №{String(card.no)}
        {disc && <span style={{ marginLeft: 6, background: '#FEF3C7', color: '#92400E', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Расхождение</span>}
      </div>
      <div style={{ color: 'var(--text-2)', fontSize: 12 }}>{title}</div>
      {amount && <div style={{ color: 'var(--primary)', fontWeight: 600, marginTop: 4, fontSize: 12 }}>{amount}</div>}
      <div style={{ color: 'var(--text-3)', fontSize: 11, marginTop: 4 }}>{String(card.author_name ?? '')}</div>
    </div>
  );
}

function DraggableCard({ card, canDrag, onClick }: { card: Card; canDrag: boolean; onClick: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: String(card.id), disabled: !canDrag });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} style={{ opacity: isDragging ? 0.3 : 1 }}>
      <CardChip card={card} onClick={onClick} />
    </div>
  );
}

function DroppableCol({ stage, color, label, cards, canDrag, onCardClick, isOver }: {
  stage: BpStage; color: string; label: string;
  cards: Card[]; canDrag: boolean; onCardClick: (c: Card) => void; isOver: boolean;
}) {
  const { setNodeRef } = useDroppable({ id: stage });
  return (
    <div ref={setNodeRef} style={{
      flex: '0 0 240px', background: isOver ? 'var(--primary-soft)' : 'var(--bg)',
      borderRadius: 12, padding: '0 0 16px', display: 'flex', flexDirection: 'column',
      border: isOver ? '2px dashed var(--primary)' : '2px solid transparent', transition: 'background .15s, border .15s',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 12px 10px', position: 'sticky', top: 0, background: 'inherit', zIndex: 1 }}>
        <div style={{ width: 10, height: 10, borderRadius: '50%', background: color, flexShrink: 0 }} />
        <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{label}</span>
        <span style={{ marginLeft: 'auto', background: 'var(--border)', borderRadius: 999, padding: '1px 7px', fontSize: 12, color: 'var(--text-2)', fontWeight: 600 }}>{cards.length}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 10px', flex: 1, minHeight: 60 }}>
        {cards.map(c => (
          <DraggableCard key={String(c.id)} card={c} canDrag={canDrag} onClick={() => onCardClick(c)} />
        ))}
      </div>
    </div>
  );
}

export default function BpBoard({ cfg }: { cfg: BpProcessConfig }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const role = useRole();
  const canBase = usePerm(cfg.basePerm, 'edit');
  const canApprove = usePerm(cfg.approvePerm, 'edit');
  const canView = usePerm(cfg.basePerm, 'view') || usePerm(cfg.approvePerm, 'view') || role === 'admin';

  const defFrom = cfg.defaultPeriod === 'today' ? yekToday() : cfg.defaultPeriod === 'week' ? weekAgo() : monthAgo();
  const [from, setFrom] = useState(defFrom);
  const [to, setTo] = useState(yekToday());
  const [cards, setCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(false);
  const [sqlError, setSqlError] = useState('');
  const [openCardId, setOpenCardId] = useState<string | null>(searchParams.get('card'));
  const [showCreate, setShowCreate] = useState(false);
  const [draggingCard, setDraggingCard] = useState<Card | null>(null);
  const [overStage, setOverStage] = useState<BpStage | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const load = useCallback(async () => {
    setLoading(true); setSqlError('');
    try {
      const data = await apiGet(`/api/bp/${cfg.key}/cards?from=${from}&to=${to}`);
      if (data?.error) {
        if (String(data.error).includes('SQL-131')) { setSqlError(data.error); setCards([]); }
        else toast.error(data.error);
      } else setCards(data ?? []);
    } catch { toast.error('Ошибка загрузки'); }
    setLoading(false);
  }, [cfg.key, from, to]);

  useEffect(() => { if (canView) load(); }, [canView, load]);
  useLive(['bp.changed'], () => { load(); });

  // Open card from URL param
  useEffect(() => {
    const id = searchParams.get('card');
    if (id) setOpenCardId(id);
  }, [searchParams]);

  function openCard(c: Card) {
    setOpenCardId(String(c.id));
    setSearchParams(p => { p.set('card', String(c.id)); return p; });
  }
  function closeCard() {
    setOpenCardId(null);
    setSearchParams(p => { p.delete('card'); return p; });
  }

  function canDragCard(card: Card): boolean {
    if (cfg.terminalStages.includes(String(card.stage) as BpStage)) return false;
    const isAuthorSubject = card.author_user_id === undefined || card.subject_user_id === undefined
      ? false : true; // will be checked server-side
    return canApprove || canBase;
    void isAuthorSubject;
  }

  function handleDragStart(e: DragStartEvent) {
    const card = cards.find(c => String(c.id) === e.active.id);
    if (card) setDraggingCard(card);
  }
  function handleDragOver(e: { over: { id: string } | null }) {
    setOverStage(e.over ? e.over.id as BpStage : null);
  }

  async function handleDragEnd(e: DragEndEvent) {
    setDraggingCard(null); setOverStage(null);
    if (!e.over) return;
    const card = cards.find(c => String(c.id) === e.active.id);
    if (!card) return;
    const toStage = e.over.id as BpStage;
    if (card.stage === toStage) return;
    const fromStage = String(card.stage) as BpStage;
    const txList = cfg.transitions[fromStage] ?? [];
    const tx: BpTransition | undefined = txList.find(t => t.to === toStage);
    if (!tx) { toast.error(`Переход недопустим`); return; }

    if (tx.requireComment) {
      // Open card modal to handle — user must type comment there
      openCard(card);
      toast.info('Укажите комментарий для этого перехода');
      return;
    }
    if (tx.requireFile) {
      openCard(card);
      toast.info('Прикрепите документ перед переводом');
      return;
    }

    const r = await apiPost(`/api/bp/cards/${card.id}/move`, { to_stage: toStage });
    if (r?.error) { toast.error(r.error); return; }
    toast.success('Стадия обновлена');
    load();
  }

  if (!canView) return <div style={{ padding: 32, color: 'var(--text-2)' }}>Нет доступа к этому процессу</div>;

  const colGroups: Record<BpStage, Card[]> = {} as Record<BpStage, Card[]>;
  for (const s of cfg.stages) colGroups[s.key] = [];
  for (const c of cards) {
    const st = String(c.stage) as BpStage;
    if (colGroups[st]) colGroups[st].push(c);
  }

  const openCardObj = openCardId ? (cards.find(c => String(c.id) === openCardId) ?? null) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg)', fontFamily: "'Manrope',system-ui,sans-serif" }}>
      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>{cfg.label}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12, color: 'var(--text-2)' }}>с</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }} />
          <label style={{ fontSize: 12, color: 'var(--text-2)' }}>по</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)}
            style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }} />
          {(canBase || canApprove || role === 'admin') && cfg.key !== 'checkin' && (
            <button onClick={() => setShowCreate(true)} style={{
              background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8,
              padding: '7px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
            }}>+ Новая</button>
          )}
        </div>
      </div>

      {sqlError && (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>⚠️</div>
          <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>Не выполнен SQL-131</div>
          <div>Таблицы бизнес-процессов не созданы. Выполните SQL-131 в Supabase.</div>
        </div>
      )}

      {cfg.key === 'checkin' && <CheckinShiftBar onRefresh={load} />}

      {!sqlError && (
        <div style={{ flex: 1, overflowX: 'auto', overflowY: 'hidden', padding: '16px 12px' }}>
          {loading && !cards.length
            ? <div style={{ color: 'var(--text-2)', textAlign: 'center', padding: 40 }}>Загрузка…</div>
            : (
              <DndContext sensors={sensors} onDragStart={handleDragStart} onDragOver={e => handleDragOver({ over: e.over as { id: string } | null })} onDragEnd={handleDragEnd}>
                <div style={{ display: 'flex', gap: 12, height: '100%', alignItems: 'flex-start' }}>
                  {cfg.stages.map(s => (
                    <DroppableCol
                      key={s.key}
                      stage={s.key}
                      color={s.color}
                      label={s.label}
                      cards={colGroups[s.key] ?? []}
                      canDrag={canApprove || canBase}
                      onCardClick={openCard}
                      isOver={overStage === s.key}
                    />
                  ))}
                </div>
                <DragOverlay>
                  {draggingCard && <div style={{ opacity: 0.9, transform: 'rotate(2deg)' }}><CardChip card={draggingCard} onClick={() => {}} /></div>}
                </DragOverlay>
              </DndContext>
            )}
        </div>
      )}

      {openCardId && (
        <BpCardModal
          cardId={openCardId}
          initialCard={openCardObj}
          cfg={cfg}
          onClose={closeCard}
          onRefresh={load}
        />
      )}
      {showCreate && (
        <BpCreateModal cfg={cfg} onClose={() => setShowCreate(false)} onCreated={id => { setShowCreate(false); setOpenCardId(id); load(); }} />
      )}

      <style>{`
        @media (max-width: 640px) {
          .bp-board-col { flex: 0 0 220px !important; }
        }
      `}</style>
    </div>
  );
}
