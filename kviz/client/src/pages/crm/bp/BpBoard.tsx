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
import { StageArrowHeader, textColorForBg } from '../BoardShared';
import { CtxMenu } from '../../../components/ui/CtxMenu';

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
  const result = (card.data as Record<string, unknown>)?.result as string | undefined;
  const shift = card.staff_shifts as Record<string, unknown> | null | undefined;
  const lateMin = shift ? Number(shift.late_minutes ?? 0) : 0;
  const leftEarlyMin = shift ? Number(shift.left_early_minutes ?? 0) : 0;
  return (
    <div onClick={onClick} style={{
      background: 'var(--card-glass)', border: '1px solid var(--card-edge, var(--border))', borderRadius: 'var(--r-card, 10px)',
      padding: '10px 12px', cursor: 'pointer', fontSize: 13, lineHeight: 1.4,
      boxShadow: 'var(--shadow)', transition: 'transform .1s', userSelect: 'none',
    }}
      onMouseEnter={e => (e.currentTarget.style.transform = 'translateY(-1px)')}
      onMouseLeave={e => (e.currentTarget.style.transform = '')}>
      <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
        №{String(card.no)}
        {disc && <span style={{ background: 'var(--warning-soft)', color: 'var(--warning)', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Расхождение</span>}
        {result && <span style={{ background: result === 'even' ? 'var(--success-soft)' : 'var(--danger-soft)', color: result === 'even' ? 'var(--status-ok-text)' : 'var(--status-bad-text)', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>{result === 'even' ? 'Ровно' : 'Не ровно'}</span>}
        {shift && lateMin > 0 && <span style={{ background: 'var(--danger-soft)', color: 'var(--status-bad-text)', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Опоздал {lateMin}мин</span>}
        {shift && leftEarlyMin > 0 && <span style={{ background: 'var(--warning-soft)', color: 'var(--warning)', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Ушёл раньше {leftEarlyMin}мин</span>}
        {shift && lateMin === 0 && leftEarlyMin === 0 && <span style={{ background: 'var(--success-soft)', color: 'var(--status-ok-text)', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Вовремя</span>}
      </div>
      <div style={{ color: 'var(--text-2)', fontSize: 12 }}>{title}</div>
      {amount && <div style={{ color: 'var(--primary)', fontWeight: 600, marginTop: 4, fontSize: 12 }}>{amount}</div>}
      <div style={{ color: 'var(--text-3)', fontSize: 11, marginTop: 4 }}>{String(card.author_name ?? '')}</div>
    </div>
  );
}

function DraggableCard({ card, canDrag, onClick, onNextStage }: { card: Card; canDrag: boolean; onClick: () => void; onNextStage?: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: String(card.id), disabled: !canDrag });
  return (
    <CtxMenu items={[
      { label: 'Открыть', onClick },
      ...(onNextStage ? [{ label: 'Дальше по этапу', onClick: onNextStage }] : []),
    ]}>
      <div ref={setNodeRef} {...attributes} {...listeners} style={{ opacity: isDragging ? 0.3 : 1 }}>
        <CardChip card={card} onClick={onClick} />
      </div>
    </CtxMenu>
  );
}

function DroppableCol({ stage, color, label, cards, canDrag, onCardClick, isOver, onAdd, canAdd, onNextStage }: {
  stage: BpStage; color: string; label: string;
  cards: Card[]; canDrag: boolean; onCardClick: (c: Card) => void; isOver: boolean;
  onAdd?: () => void; canAdd?: boolean; onNextStage?: (c: Card) => void;
}) {
  const { setNodeRef } = useDroppable({ id: stage });
  void textColorForBg; // used via StageArrowHeader
  return (
    <div ref={setNodeRef} style={{
      flex: '0 0 240px', background: isOver ? 'var(--primary-soft)' : 'transparent',
      borderRadius: 12, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      border: isOver ? '2px dashed var(--primary)' : '2px solid transparent', transition: 'background .15s, border .15s',
    }}>
      <StageArrowHeader name={label} color={color} count={cards.length} />
      {canAdd && onAdd && (
        <button onClick={onAdd} style={{ width: '100%', padding: '4px 0', border: 'none', background: 'var(--bar, var(--surface-2))', color: 'var(--text-2)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', borderBottom: '1px solid var(--border)' }}>
          + Создать
        </button>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px 16px', flex: 1, minHeight: 60, overflowY: 'auto', background: 'var(--bar, var(--surface-2))' }}>
        {cards.map(c => (
          <DraggableCard key={String(c.id)} card={c} canDrag={canDrag} onClick={() => onCardClick(c)} onNextStage={onNextStage ? () => onNextStage(c) : undefined} />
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
  const [showFilters, setShowFilters] = useState(false);
  const [filterUsers, setFilterUsers] = useState<{ id: string; display_name: string }[]>([]);
  const [filterItems, setFilterItems] = useState<{ id: string; name: string }[]>([]);
  const [resultDlg, setResultDlg] = useState<{ card: Card; toStage: BpStage; tx: BpTransition } | null>(null);
  const [lateFilter, setLateFilter] = useState<'all' | 'late' | 'ok'>('all');

  // Filter params from URL
  const fSubjectId = searchParams.get('f_subject_id') ?? '';
  const fAuthorId  = searchParams.get('f_author_id')  ?? '';
  const fDecidedBy = searchParams.get('f_decided_by') ?? '';
  const fResult    = searchParams.get('f_result')    ?? '';
  const fPayKind   = searchParams.get('f_pay_kind')   ?? '';
  const fItemId    = searchParams.get('f_item_id')    ?? '';
  const fAmtMin    = searchParams.get('f_amt_min')    ?? '';
  const fAmtMax    = searchParams.get('f_amt_max')    ?? '';
  const fStmtType  = searchParams.get('f_stmt_type')  ?? '';
  const fStage     = searchParams.get('f_stage')      ?? '';
  const fQ         = searchParams.get('f_q')          ?? '';
  const activeFilters = [fSubjectId, fAuthorId, fDecidedBy, fResult, fPayKind, fItemId, fAmtMin, fAmtMax, fStmtType, fStage, fQ].filter(Boolean).length;

  function setFilter(key: string, value: string) {
    setSearchParams(p => { if (value) p.set(key, value); else p.delete(key); return p; }, { replace: true });
  }
  function clearFilters() {
    setSearchParams(p => {
      ['f_subject_id','f_author_id','f_decided_by','f_result','f_pay_kind','f_item_id','f_amt_min','f_amt_max','f_stmt_type','f_stage','f_q'].forEach(k => p.delete(k));
      return p;
    }, { replace: true });
  }

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const load = useCallback(async () => {
    setLoading(true); setSqlError('');
    try {
      let url = `/api/bp/${cfg.key}/cards?from=${from}&to=${to}`;
      if (fSubjectId) url += `&subject_id=${encodeURIComponent(fSubjectId)}`;
      if (fAuthorId)  url += `&author_id=${encodeURIComponent(fAuthorId)}`;
      if (fDecidedBy) url += `&decided_by=${encodeURIComponent(fDecidedBy)}`;
      if (fResult)    url += `&result=${encodeURIComponent(fResult)}`;
      if (fPayKind)   url += `&pay_kind=${encodeURIComponent(fPayKind)}`;
      if (fItemId)    url += `&expense_item_id=${encodeURIComponent(fItemId)}`;
      if (fAmtMin)    url += `&amount_min=${encodeURIComponent(fAmtMin)}`;
      if (fAmtMax)    url += `&amount_max=${encodeURIComponent(fAmtMax)}`;
      if (fStmtType)  url += `&stmt_type=${encodeURIComponent(fStmtType)}`;
      if (fStage)     url += `&stage=${encodeURIComponent(fStage)}`;
      if (fQ)         url += `&f_q=${encodeURIComponent(fQ)}`;
      const data = await apiGet(url);
      if (data?.error) {
        if (String(data.error).includes('SQL-131')) { setSqlError(data.error); setCards([]); }
        else toast.error(data.error);
      } else setCards(data ?? []);
    } catch { toast.error('Ошибка загрузки'); }
    setLoading(false);
  }, [cfg.key, from, to, fSubjectId, fAuthorId, fDecidedBy, fResult, fPayKind, fItemId, fAmtMin, fAmtMax, fStmtType, fStage, fQ]);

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

    if (tx.requireResult) {
      setResultDlg({ card, toStage, tx });
      return;
    }
    if (tx.requireComment) {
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

  function nextStageFor(card: Card): (() => void) | undefined {
    if (!canDragCard(card)) return undefined;
    const fromStage = String(card.stage) as BpStage;
    const tx = (cfg.transitions[fromStage] ?? [])[0];
    if (!tx) return undefined;
    if (tx.requireResult || tx.requireComment || tx.requireFile) {
      return () => { openCard(card); toast.info('Укажите данные для перехода на следующий этап'); };
    }
    return async () => {
      const r = await apiPost(`/api/bp/cards/${card.id}/move`, { to_stage: tx.to });
      if (r?.error) toast.error(r.error);
      else { toast.success('Стадия обновлена'); load(); }
    };
  }

  async function openFilters() {
    setShowFilters(v => !v);
    if (!filterUsers.length) {
      const users = await apiGet('/api/bp/users');
      if (Array.isArray(users)) setFilterUsers(users as { id: string; display_name: string }[]);
    }
    if (cfg.key === 'expense' && !filterItems.length) {
      const items = await apiGet('/api/bp/expense-items');
      if (Array.isArray(items)) setFilterItems(items as { id: string; name: string }[]);
    }
  }

  if (!canView) return <div style={{ padding: 32, color: 'var(--text-2)' }}>Нет доступа к этому процессу</div>;

  const filteredCards = cfg.key === 'checkin' && lateFilter !== 'all'
    ? cards.filter(c => {
        const sh = c.staff_shifts as Record<string, unknown> | null | undefined;
        const lateMin = sh ? Number(sh.late_minutes ?? 0) : 0;
        return lateFilter === 'late' ? lateMin > 0 : lateMin === 0;
      })
    : cards;

  const colGroups: Record<BpStage, Card[]> = {} as Record<BpStage, Card[]>;
  for (const s of cfg.stages) colGroups[s.key] = [];
  for (const c of filteredCards) {
    const st = String(c.stage) as BpStage;
    if (colGroups[st]) colGroups[st].push(c);
  }

  const openCardObj = openCardId ? (cards.find(c => String(c.id) === openCardId) ?? null) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', fontFamily: "'Manrope',system-ui,sans-serif" }}>
      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: showFilters ? 'none' : '1px solid var(--border)', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>{cfg.label}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12, color: 'var(--text-2)' }}>с</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }} />
          <label style={{ fontSize: 12, color: 'var(--text-2)' }}>по</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)}
            style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }} />
          {[{ l: 'Сег.', f: () => { const d = yekToday(); setFrom(d); setTo(d); } }, { l: 'Нед.', f: () => { setFrom(weekAgo()); setTo(yekToday()); } }, { l: 'Мес.', f: () => { setFrom(monthAgo()); setTo(yekToday()); } }].map(({ l, f }) => (
            <button key={l} onClick={f} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 12, background: 'var(--surface)', color: 'var(--text-2)', cursor: 'pointer', fontFamily: 'inherit' }}>{l}</button>
          ))}
          {cfg.key === 'checkin' && (
            <div style={{ display: 'flex', gap: 4 }}>
              {(['all', 'late', 'ok'] as const).map(f => (
                <button key={f} onClick={() => setLateFilter(f)} style={{
                  border: '1px solid var(--border)', borderRadius: 8, padding: '5px 10px', fontSize: 12,
                  background: lateFilter === f ? 'var(--primary)' : 'var(--surface)',
                  color: lateFilter === f ? '#fff' : 'var(--text-2)',
                  cursor: 'pointer', fontFamily: 'inherit',
                }}>
                  {f === 'all' ? 'Все' : f === 'late' ? 'Опоздали' : 'Вовремя'}
                </button>
              ))}
            </div>
          )}
          {cfg.key !== 'checkin' && (
            <button onClick={openFilters} style={{
              background: activeFilters > 0 ? 'var(--primary)' : 'var(--border)', color: activeFilters > 0 ? '#fff' : 'var(--text)',
              border: 'none', borderRadius: 8, padding: '7px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
            }}>
              Фильтры{activeFilters > 0 ? ` (${activeFilters})` : ''}
            </button>
          )}
          {(canBase || canApprove || role === 'admin') && cfg.key !== 'checkin' && (
            <button onClick={() => setShowCreate(true)} style={{
              background: 'var(--act)', color: 'var(--on-act)', border: 'none', borderRadius: 8,
              padding: '7px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
            }}>+ Процесс</button>
          )}
        </div>
      </div>

      {showFilters && cfg.key !== 'checkin' && (
        <div style={{ display: 'flex', gap: 10, padding: '10px 16px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', alignItems: 'flex-end', background: 'var(--surface)' }}>
          <FilterInput label="Поиск" value={fQ} onChange={v => setFilter('f_q', v)} />
          {cfg.stages.length > 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <label style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>Стадии</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {cfg.stages.map(s => {
                  const sel = fStage.split(',').filter(Boolean).includes(s.key);
                  return (
                    <label key={s.key} style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, cursor: 'pointer', userSelect: 'none' }}>
                      <input type="checkbox" checked={sel} onChange={() => {
                        const cur = fStage.split(',').filter(Boolean);
                        setFilter('f_stage', (sel ? cur.filter(x => x !== s.key) : [...cur, s.key]).join(','));
                      }} />
                      {s.label}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          <FilterSelect label="Сотрудник" value={fSubjectId} onChange={v => setFilter('f_subject_id', v)} options={filterUsers} />
          <FilterSelect label="Автор" value={fAuthorId} onChange={v => setFilter('f_author_id', v)} options={filterUsers} />
          <FilterSelect label="Решение принял" value={fDecidedBy} onChange={v => setFilter('f_decided_by', v)} options={filterUsers} />
          {(cfg.key === 'z_report' || cfg.key === 'shift_accept') && (
            <FilterSelectStatic label="Итог" value={fResult} onChange={v => setFilter('f_result', v)} options={[['', 'Все'], ['even', 'Ровно'], ['uneven', 'Не ровно']]} />
          )}
          {cfg.key === 'expense' && (<>
            <FilterSelectStatic label="Вид оплаты" value={fPayKind} onChange={v => setFilter('f_pay_kind', v)} options={[['', 'Все'], ['cash', 'Наличные'], ['cashless', 'Безнал'], ['accountant', 'Бухгалтер']]} />
            <FilterSelect label="Статья расходов" value={fItemId} onChange={v => setFilter('f_item_id', v)} options={filterItems} />
            <FilterInput label="Сумма от" value={fAmtMin} onChange={v => setFilter('f_amt_min', v)} type="number" />
            <FilterInput label="Сумма до" value={fAmtMax} onChange={v => setFilter('f_amt_max', v)} type="number" />
          </>)}
          {cfg.key === 'client_statement' && (
            <FilterSelectStatic label="Тип" value={fStmtType} onChange={v => setFilter('f_stmt_type', v)} options={[['', 'Все типы'], ['Возврат средств', 'Возврат средств'], ['Передача абонемента', 'Передача абонемента'], ['Заморозка', 'Заморозка'], ['Жалоба', 'Жалоба'], ['Другое', 'Другое']]} />
          )}
          {activeFilters > 0 && (
            <button onClick={clearFilters} style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 10px', fontSize: 12, cursor: 'pointer', color: 'var(--text-2)', fontFamily: 'inherit', alignSelf: 'flex-end', marginBottom: 2 }}>Сбросить</button>
          )}
        </div>
      )}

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
                      canAdd={cfg.key !== 'checkin' && (canBase || canApprove || role === 'admin') && !cfg.terminalStages.includes(s.key)}
                      onAdd={() => setShowCreate(true)}
                      onNextStage={nextStageFor}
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
      {resultDlg && (
        <ResultDialog
          card={resultDlg.card}
          toStage={resultDlg.toStage}
          onDone={() => { setResultDlg(null); load(); }}
          onCancel={() => setResultDlg(null)}
        />
      )}

      <style>{`
        @media (max-width: 640px) {
          .bp-board-col { flex: 0 0 220px !important; }
        }
      `}</style>
    </div>
  );
}

function ResultDialog({ card, toStage, onDone, onCancel }: { card: Card; toStage: BpStage; onDone: () => void; onCancel: () => void }) {
  const defaultResult = card.has_discrepancy ? 'uneven' : null;
  const [result, setResult] = useState<'even' | 'uneven' | null>(defaultResult as 'even' | 'uneven' | null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);

  async function submit() {
    if (!result) { toast.error('Выберите итог: ровно или не ровно'); return; }
    if (result === 'uneven' && !comment.trim()) { toast.error('Опишите, что не сошлось'); return; }
    setSending(true);
    const r = await apiPost(`/api/bp/cards/${card.id}/move`, { to_stage: toStage, result, comment: comment.trim() || undefined });
    setSending(false);
    if (r?.error) { toast.error(r.error); return; }
    toast.success('Стадия обновлена');
    onDone();
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }} onClick={onCancel}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 24, width: 340, maxWidth: '95vw', boxShadow: '0 8px 32px rgba(0,0,0,.18)' }} onClick={e => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', marginBottom: 16 }}>Итог смены №{String(card.no)}</div>
        <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
          <button onClick={() => setResult('even')} style={{ flex: 1, padding: '14px 0', borderRadius: 12, border: `2px solid ${result === 'even' ? 'var(--success)' : 'var(--border)'}`, background: result === 'even' ? 'var(--success-soft)' : 'var(--bg)', color: result === 'even' ? 'var(--status-ok-text)' : 'var(--text)', fontWeight: 700, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit', transition: 'all .15s' }}>
            Ровно
          </button>
          <button onClick={() => setResult('uneven')} style={{ flex: 1, padding: '14px 0', borderRadius: 12, border: `2px solid ${result === 'uneven' ? 'var(--danger)' : 'var(--border)'}`, background: result === 'uneven' ? 'var(--danger-soft)' : 'var(--bg)', color: result === 'uneven' ? 'var(--status-bad-text)' : 'var(--text)', fontWeight: 700, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit', transition: 'all .15s' }}>
            Не ровно
          </button>
        </div>
        {result === 'uneven' && (
          <textarea
            placeholder="Что не сошлось?"
            value={comment}
            onChange={e => setComment(e.target.value)}
            rows={3}
            style={{ width: '100%', boxSizing: 'border-box', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 10px', fontSize: 13, fontFamily: 'inherit', background: 'var(--bg)', color: 'var(--text)', resize: 'none', marginBottom: 14 }}
          />
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button onClick={onCancel} style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid var(--border)', background: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--text-2)', fontFamily: 'inherit' }}>Отмена</button>
          <button onClick={submit} disabled={sending} style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: 'var(--primary)', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
            {sending ? '…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; display_name?: string; name?: string }[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <label style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}>
        <option value="">Все</option>
        {options.map(o => <option key={o.id} value={o.id}>{o.display_name ?? o.name}</option>)}
      </select>
    </div>
  );
}

function FilterSelectStatic({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <label style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

function FilterInput({ label, value, onChange, type = 'text' }: { label: string; value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <label style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>{label}</label>
      <input type={type} value={value} onChange={e => onChange(e.target.value)} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', width: 90 }} />
    </div>
  );
}
