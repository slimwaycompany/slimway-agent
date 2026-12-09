import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { usePerm, useRole } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { BP_PROCESSES, BP_PROCESS_MAP, type BpProcess } from './bp/BpConfig';
import BpBoard from './bp/BpBoard';
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
  type DragEndEvent, type DragStartEvent, PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core';

// ── Existing refunds code (unchanged) ───────────────────────────────────────

type RqStatus = 'new' | 'approved' | 'rejected' | 'done' | 'cancelled';

interface RefundRequest {
  id: string; number: number; status: RqStatus;
  created_at: string; created_by_name: string;
  decided_by_name?: string; decided_at?: string; decision_comment?: string;
  reason: string;
  paid_amount: number; calc_amount: number; approved_amount: number | null;
  fee_on: boolean; fee_percent: number; fee_amount: number;
  recount_visits: boolean; visits_used: number; visits_amount: number;
  full_refund: boolean;
  minus_allowed_at?: string | null; minus_allowed_by_name?: string | null; minus_amount?: number | null;
  crm_clients: { full_name: string; phone: string } | null;
  crm_sales: { number: number; created_at: string } | null;
}

interface Sale {
  id: string; number: number; total: number; cashier: string;
  created_at: string; client_id: string;
  crm_clients: { full_name: string; phone: string };
}

interface SaleItem {
  id: string; item_type: string; unit_price: number; total: number; client_plan_id: string | null;
  plan_name: string | null; sessions_total: number; sessions_used: number;
  has_pending_request: boolean;
}

function fmtMoney(n: number) { return n.toLocaleString('ru-KZ') + ' ₸'; }
function fmtDT(s: string) {
  return new Date(s).toLocaleString('ru-KZ', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function apiFetch(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include', headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}

function CreateRequestModal({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [step, setStep] = useState<'sales' | 'items' | 'settings'>('sales');
  const [search, setSearch] = useState('');
  const [sales, setSales] = useState<Sale[]>([]);
  const [selSale, setSelSale] = useState<Sale | null>(null);
  const [saleItems, setSaleItems] = useState<SaleItem[]>([]);
  const [selItem, setSelItem] = useState<SaleItem | null>(null);
  const [feeOn, setFeeOn] = useState(false);
  const [feePct, setFeePct] = useState(30);
  const [recountVisits, setRecountVisits] = useState(false);
  const [fullRefund, setFullRefund] = useState(false);
  const [reason, setReason] = useState('');
  const [calc, setCalc] = useState({ fee_amount: 0, visits_amount: 0, calc_amount: 0 });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch('GET', `/kviz/api/crm/bp/sales?q=${encodeURIComponent(search)}`).then(({ data }) => {
      if (Array.isArray(data)) setSales(data);
    });
  }, [search]);

  async function pickSale(sale: Sale) {
    setSelSale(sale);
    const { data } = await apiFetch('GET', `/kviz/api/crm/bp/sale/${sale.id}/items`);
    setSaleItems(Array.isArray(data.items) ? data.items : []);
    setStep('items');
  }

  function pickItem(item: SaleItem) {
    setSelItem(item);
    setStep('settings');
    updateCalc(item, feeOn, feePct, recountVisits, fullRefund);
  }

  function updateCalc(item: SaleItem, _feeOn: boolean, _feePct: number, _recount: boolean, _full: boolean) {
    const paid = item.total;
    const fee = _feeOn ? Math.round(paid * _feePct / 100) : 0;
    const visits = (!_full && _recount && item.sessions_total > 0) ? Math.round(paid * item.sessions_used / item.sessions_total) : 0;
    setCalc({ fee_amount: fee, visits_amount: visits, calc_amount: Math.max(0, paid - fee - visits) });
  }

  function recalc(update: { feeOn?: boolean; feePct?: number; recount?: boolean; full?: boolean }) {
    if (!selItem) return;
    const nFeeOn = update.feeOn ?? feeOn;
    const nFeePct = update.feePct ?? feePct;
    const nRecount = update.recount ?? recountVisits;
    const nFull = update.full ?? fullRefund;
    setFeeOn(nFeeOn); setFeePct(nFeePct); setRecountVisits(nRecount); setFullRefund(nFull);
    updateCalc(selItem, nFeeOn, nFeePct, nRecount, nFull);
  }

  async function submit() {
    if (!selSale || !reason.trim()) { toast.error('Укажите причину возврата'); return; }
    setSaving(true);
    const { ok, data } = await apiFetch('POST', '/kviz/api/crm/refund-requests', {
      sale_id: selSale.id,
      sale_item_id: selItem?.id ?? null,
      reason, fee_on: feeOn, fee_percent: feePct,
      recount_visits: recountVisits, full_refund: fullRefund,
    });
    setSaving(false);
    if (!ok) { toast.error(data.error || 'Ошибка создания заявки'); return; }
    toast.success('Заявка на возврат создана');
    onDone();
  }

  const S = { overlay: { position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }, modal: { background: 'var(--surface)', borderRadius: 16, padding: '20px 24px', width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto' as const }, inp: { width: '100%', padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', background: 'var(--input-bg)', color: 'var(--text)', outline: 'none', boxSizing: 'border-box' as const }, btn: { padding: '9px 18px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600, fontFamily: 'inherit' } };

  return (
    <div style={S.overlay}>
      <div style={S.modal}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3 style={{ fontSize: 16, fontWeight: 700 }}>Новая заявка на возврат</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)' }}>✕</button>
        </div>
        {step === 'sales' && (
          <>
            <input style={{ ...S.inp, marginBottom: 10 }} placeholder="Поиск по имени клиента…" value={search} onChange={e => setSearch(e.target.value)} />
            {sales.map(s => {
              const cl = s.crm_clients as { full_name: string; phone: string } | null;
              return (
                <div key={s.id} onClick={() => pickSale(s)} style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', marginBottom: 6, cursor: 'pointer', background: 'var(--surface-2)' }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>Продажа #{s.number} · {fmtMoney(s.total)}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{cl?.full_name ?? '—'} · {fmtDT(s.created_at)}</div>
                </div>
              );
            })}
          </>
        )}
        {step === 'items' && selSale && (
          <>
            <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Продажа #{selSale.number} — выберите позицию:</div>
            {saleItems.map(it => (
              <div key={it.id} onClick={() => !it.has_pending_request && pickItem(it)}
                style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', marginBottom: 6, cursor: it.has_pending_request ? 'default' : 'pointer', background: 'var(--surface-2)', opacity: it.has_pending_request ? 0.5 : 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{it.item_type}{it.plan_name ? ` · ${it.plan_name}` : ''} — {fmtMoney(it.total)}</div>
                {it.sessions_total > 0 && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Занятий: {it.sessions_used} из {it.sessions_total}</div>}
                {it.has_pending_request && <div style={{ fontSize: 12, color: 'var(--warning)' }}>Есть активная заявка</div>}
              </div>
            ))}
            <button style={{ ...S.btn, background: 'none', border: '1px solid var(--border)', color: 'var(--text-2)', marginTop: 8 }} onClick={() => setStep('sales')}>← Назад</button>
          </>
        )}
        {step === 'settings' && selItem && (
          <>
            <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>{selItem.item_type}{selItem.plan_name ? ` · ${selItem.plan_name}` : ''} · {fmtMoney(selItem.total)}</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer', fontSize: 14 }}>
              <input type="checkbox" checked={fullRefund} onChange={e => recalc({ full: e.target.checked })} /> Полный возврат (без вычетов)
            </label>
            {!fullRefund && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, cursor: 'pointer', fontSize: 14 }}>
                  <input type="checkbox" checked={feeOn} onChange={e => recalc({ feeOn: e.target.checked })} /> Удержать комиссию
                </label>
                {feeOn && (
                  <div style={{ marginBottom: 10 }}>
                    <input type="number" style={{ ...S.inp, width: 100 }} value={feePct} min={0} max={100} onChange={e => recalc({ feePct: Number(e.target.value) })} />
                    <span style={{ marginLeft: 6, fontSize: 13, color: 'var(--text-2)' }}>% = {fmtMoney(calc.fee_amount)}</span>
                  </div>
                )}
                {selItem.sessions_total > 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer', fontSize: 14 }}>
                    <input type="checkbox" checked={recountVisits} onChange={e => recalc({ recount: e.target.checked })} />
                    Вычесть за {selItem.sessions_used} занятий = {fmtMoney(calc.visits_amount)}
                  </label>
                )}
              </>
            )}
            <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '10px 12px', marginBottom: 12, fontSize: 13 }}>
              <div>Оплачено: {fmtMoney(selItem.unit_price)}</div>
              {calc.fee_amount > 0 && <div style={{ color: 'var(--danger)' }}>− Комиссия: {fmtMoney(calc.fee_amount)}</div>}
              {calc.visits_amount > 0 && <div style={{ color: 'var(--danger)' }}>− Занятия: {fmtMoney(calc.visits_amount)}</div>}
              <div style={{ fontWeight: 700, marginTop: 4 }}>К возврату: {fmtMoney(calc.calc_amount)}</div>
            </div>
            <label style={{ fontSize: 13, fontWeight: 600, display: 'block', marginBottom: 4 }}>Причина *</label>
            <textarea style={{ ...S.inp, minHeight: 72, resize: 'vertical' as const }} value={reason} onChange={e => setReason(e.target.value)} />
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button style={{ ...S.btn, background: 'none', border: '1px solid var(--border)', color: 'var(--text-2)' }} onClick={() => setStep('items')}>← Назад</button>
              <button style={{ ...S.btn, background: 'var(--primary)', color: '#fff', flex: 1 }} disabled={saving || !reason.trim()} onClick={submit}>
                {saving ? '…' : 'Создать заявку'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function DecideModal({ rq, onDone, onClose }: { rq: RefundRequest; onDone: () => void; onClose: () => void }) {
  const [action, setAction] = useState<'approved' | 'rejected'>('approved');
  const [amount, setAmount] = useState(String(rq.calc_amount));
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    const { ok, data } = await apiFetch('PATCH', `/kviz/api/crm/refund-requests/${rq.id}`, {
      status: action, comment,
      approved_amount: action === 'approved' ? Number(amount) : undefined,
    });
    setSaving(false);
    if (!ok) { toast.error(data.error || 'Ошибка'); return; }
    toast.success(action === 'approved' ? 'Заявка согласована' : 'Заявка отклонена');
    onDone();
  }

  const S = { inp: { width: '100%', padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', background: 'var(--input-bg)', color: 'var(--text)', outline: 'none', boxSizing: 'border-box' as const }, btn: { padding: '9px 18px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600, fontFamily: 'inherit' } };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, padding: '20px 24px', width: '100%', maxWidth: 440 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Заявка #{rq.number}</h3>
        <div style={{ fontSize: 13, marginBottom: 12 }}>
          <div>Клиент: {rq.crm_clients?.full_name ?? '—'}</div>
          <div>Причина: {rq.reason}</div>
          <div>Расчётная сумма: {fmtMoney(rq.calc_amount)}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <button onClick={() => setAction('approved')} style={{ ...S.btn, flex: 1, background: action === 'approved' ? 'var(--success)' : 'var(--surface-2)', color: action === 'approved' ? '#fff' : 'var(--text)', border: '1px solid var(--border)' }}>Согласовать</button>
          <button onClick={() => setAction('rejected')} style={{ ...S.btn, flex: 1, background: action === 'rejected' ? 'var(--danger)' : 'var(--surface-2)', color: action === 'rejected' ? '#fff' : 'var(--text)', border: '1px solid var(--border)' }}>Отклонить</button>
        </div>
        {action === 'approved' && (
          <div style={{ marginBottom: 10 }}>
            <label style={{ fontSize: 13, fontWeight: 600 }}>Сумма к возврату</label>
            <input type="number" style={{ ...S.inp, marginTop: 4 }} value={amount} min={0} onChange={e => setAmount(e.target.value)} />
          </div>
        )}
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 13, fontWeight: 600 }}>Комментарий</label>
          <input style={{ ...S.inp, marginTop: 4 }} value={comment} onChange={e => setComment(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={{ ...S.btn, flex: 1, background: 'none', border: '1px solid var(--border)', color: 'var(--text-2)' }} onClick={onClose}>Отмена</button>
          <button style={{ ...S.btn, flex: 1, background: action === 'approved' ? 'var(--success)' : 'var(--danger)', color: '#fff' }} disabled={saving} onClick={submit}>
            {saving ? '…' : action === 'approved' ? 'Согласовать' : 'Отклонить'}
          </button>
        </div>
      </div>
    </div>
  );
}

const STATUS_COLORS: Record<RqStatus, string> = { new: '#F59E0B', approved: '#10B981', done: '#6366F1', rejected: '#EF4444', cancelled: '#9CA3AF' };
const STATUS_LABELS: Record<RqStatus, string> = { new: 'Новая', approved: 'Согласована', done: 'Выполнен', rejected: 'Отклонена', cancelled: 'Отменена' };

type KanbanCol = { status: RqStatus[]; label: string; color: string };
const KANBAN_COLS: KanbanCol[] = [
  { status: ['new'],                label: 'Новые',              color: '#F59E0B' },
  { status: ['approved'],           label: 'Согласованные',      color: '#10B981' },
  { status: ['done'],               label: 'Выполненные',        color: '#6366F1' },
  { status: ['rejected','cancelled'], label: 'Отклонённые',      color: '#EF4444' },
];

function staleDaysCount(created_at: string): number {
  return Math.floor((Date.now() - new Date(created_at).getTime()) / 86400_000);
}

function RqChip({ rq, onClick, isDragging }: { rq: RefundRequest; onClick: () => void; isDragging?: boolean }) {
  const days = staleDaysCount(rq.created_at);
  const amount = rq.approved_amount !== null ? rq.approved_amount : rq.calc_amount;
  return (
    <div onClick={onClick} style={{
      background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10,
      padding: '10px 12px', cursor: 'pointer', fontSize: 13, lineHeight: 1.4,
      boxShadow: isDragging ? 'var(--shadow-lg,0 4px 20px rgba(0,0,0,0.15))' : 'var(--shadow)',
      opacity: isDragging ? 0.8 : 1, userSelect: 'none',
    }}>
      <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>
        #{rq.number}
        {days >= 3 && rq.status === 'new' && <span style={{ background: '#FEF3C7', color: '#92400E', borderRadius: 4, fontSize: 10, padding: '1px 5px', fontWeight: 600, marginLeft: 6 }}>{days} дн.</span>}
      </div>
      <div style={{ color: 'var(--text-2)', fontSize: 12 }}>{rq.crm_clients?.full_name ?? '—'}</div>
      <div style={{ color: 'var(--primary)', fontWeight: 600, marginTop: 3, fontSize: 12 }}>{fmtMoney(amount)}</div>
      {rq.crm_sales && <div style={{ color: 'var(--text-3)', fontSize: 11, marginTop: 2 }}>Продажа #{rq.crm_sales.number}</div>}
      <div style={{ color: 'var(--text-3)', fontSize: 11, marginTop: 1 }}>{rq.created_by_name}</div>
    </div>
  );
}

function DraggableRq({ rq, canDrag, onClick }: { rq: RefundRequest; canDrag: boolean; onClick: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: rq.id, disabled: !canDrag });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} style={{ opacity: isDragging ? 0.3 : 1 }}>
      <RqChip rq={rq} onClick={onClick} />
    </div>
  );
}

function DroppableRqCol({ colId, label, color, rqs, canDrag, onRqClick, isOver }: {
  colId: string; label: string; color: string; rqs: RefundRequest[]; canDrag: boolean; onRqClick: (rq: RefundRequest) => void; isOver: boolean;
}) {
  const { setNodeRef } = useDroppable({ id: colId });
  return (
    <div ref={setNodeRef} style={{
      flex: '0 0 220px', background: isOver ? 'var(--primary-soft)' : 'var(--bg)',
      borderRadius: 12, padding: '0 0 16px', display: 'flex', flexDirection: 'column',
      border: isOver ? '2px dashed var(--primary)' : '2px solid transparent', transition: 'background .15s, border .15s',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 12px 10px', position: 'sticky', top: 0, background: 'inherit', zIndex: 1 }}>
        <div style={{ width: 10, height: 10, borderRadius: '50%', background: color, flexShrink: 0 }} />
        <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{label}</span>
        <span style={{ marginLeft: 'auto', background: 'var(--border)', borderRadius: 999, padding: '1px 7px', fontSize: 12, color: 'var(--text-2)', fontWeight: 600 }}>{rqs.length}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '0 10px', flex: 1, minHeight: 60 }}>
        {rqs.map(rq => <DraggableRq key={rq.id} rq={rq} canDrag={canDrag} onClick={() => onRqClick(rq)} />)}
      </div>
    </div>
  );
}

function RefundsKanban() {
  const canCreate  = usePerm('bp.refunds', 'edit');
  const canApprove = usePerm('bp.refunds_approve', 'edit');
  const canNegative = usePerm('kassa.refund_negative', 'edit');
  const [colData, setColData] = useState<Record<string, RefundRequest[]>>({ new: [], approved: [], done: [], rejected: [] });
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<RefundRequest | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [decideRq, setDecideRq] = useState<RefundRequest | null>(null);
  const [executing, setExecuting] = useState<string | null>(null);
  const [cashNegErr, setCashNegErr] = useState<{ rqId: string; have: number; need: number } | null>(null);
  const [draggingRq, setDraggingRq] = useState<RefundRequest | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const load = useCallback(async () => {
    setLoading(true);
    const results = await Promise.all([
      apiFetch('GET', '/kviz/api/crm/refund-requests?status=new&limit=100'),
      apiFetch('GET', '/kviz/api/crm/refund-requests?status=approved&limit=100'),
      apiFetch('GET', '/kviz/api/crm/refund-requests?status=done&limit=50'),
      apiFetch('GET', '/kviz/api/crm/refund-requests?status=rejected&limit=50&status2=cancelled'),
    ]);
    const [n, a, d, r] = results.map(res => Array.isArray(res.data) ? res.data as RefundRequest[] : []);
    // Also fetch cancelled separately since API doesn't support multiple statuses
    const { data: cancelled } = await apiFetch('GET', '/kviz/api/crm/refund-requests?status=cancelled&limit=50');
    setColData({
      new: n,
      approved: a,
      done: d,
      rejected: [...r, ...(Array.isArray(cancelled) ? cancelled as RefundRequest[] : [])].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
    });
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  function findRq(id: string): RefundRequest | null {
    for (const col of Object.values(colData)) {
      const found = col.find(r => r.id === id);
      if (found) return found;
    }
    return null;
  }

  async function executeRefund(rq: RefundRequest, allowNegative = false) {
    setExecuting(rq.id); setCashNegErr(null);
    const body: Record<string, unknown> = {};
    if (allowNegative) body.allow_negative = true;
    const { ok, data } = await apiFetch('POST', `/kviz/api/crm/refund-requests/${rq.id}/execute`, body);
    setExecuting(null);
    if (!ok) {
      if (data.code === 'CASH_NEGATIVE') {
        setCashNegErr({ rqId: rq.id, have: Number(data.have), need: Number(data.need) });
        return;
      }
      toast.error(data.error || 'Ошибка при проведении');
      return;
    }
    toast.success('Возврат проведён');
    if (selected?.id === rq.id) setSelected(null);
    await load();
  }

  async function allowNegative(rqId: string) {
    const { ok, data } = await apiFetch('POST', `/kviz/api/crm/refund-requests/${rqId}/allow-negative`);
    if (!ok) { toast.error(data.error || 'Ошибка'); return; }
    toast.success('Разрешение выдано');
    await load();
  }

  function handleDragStart(e: DragStartEvent) {
    const rq = findRq(String(e.active.id));
    if (rq) setDraggingRq(rq);
  }
  function handleDragOver(e: { over: { id: string } | null }) {
    setOverCol(e.over ? String(e.over.id) : null);
  }
  async function handleDragEnd(e: DragEndEvent) {
    setDraggingRq(null); setOverCol(null);
    if (!e.over) return;
    const rq = findRq(String(e.active.id));
    if (!rq) return;
    const toColId = String(e.over.id);
    const fromColId = rq.status === 'cancelled' ? 'rejected' : rq.status;
    if (fromColId === toColId) return;
    // new → approved or new → rejected: open DecideModal
    if (rq.status === 'new' && (toColId === 'approved' || toColId === 'rejected')) {
      setDecideRq(rq); return;
    }
    // approved → done: execute
    if (rq.status === 'approved' && toColId === 'done') {
      await executeRefund(rq); return;
    }
    toast.info('Этот переход не поддерживается');
  }

  const colRqs = (statuses: RqStatus[]): RefundRequest[] => {
    const colKey = statuses[0] === 'rejected' || statuses.includes('cancelled') ? 'rejected' : statuses[0];
    return colData[colKey] ?? [];
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', padding: '10px 16px', borderBottom: '1px solid var(--border)', gap: 10, flexShrink: 0 }}>
        <span style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', flex: 1 }}>Возвраты</span>
        {canCreate && (
          <button onClick={() => setShowCreate(true)} style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: 'var(--primary)', color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
            + Заявка
          </button>
        )}
      </div>
      {/* Kanban */}
      {loading && <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>}
      {!loading && (
        <DndContext sensors={sensors} onDragStart={handleDragStart} onDragOver={handleDragOver as never} onDragEnd={handleDragEnd}>
          <div style={{ flex: 1, overflowX: 'auto', overflowY: 'hidden', padding: '12px 12px 0' }}>
            <div style={{ display: 'flex', gap: 12, height: '100%', minWidth: 'max-content' }}>
              {KANBAN_COLS.map(col => (
                <DroppableRqCol
                  key={col.status[0]}
                  colId={col.status[0]}
                  label={col.label}
                  color={col.color}
                  rqs={colRqs(col.status)}
                  canDrag={canApprove}
                  onRqClick={rq => setSelected(rq)}
                  isOver={overCol === col.status[0]}
                />
              ))}
            </div>
          </div>
          <DragOverlay>
            {draggingRq && <RqChip rq={draggingRq} onClick={() => {}} isDragging />}
          </DragOverlay>
        </DndContext>
      )}

      {/* Detail panel */}
      {selected && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 300, display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}
          onClick={e => { if (e.target === e.currentTarget) setSelected(null); }}>
          <div style={{ width: '100%', maxWidth: 480, height: '100%', background: 'var(--surface)', display: 'flex', flexDirection: 'column', boxShadow: '-4px 0 24px rgba(0,0,0,.2)', overflowY: 'auto' }}>
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 16 }}>Заявка #{selected.number}</div>
                <span style={{ background: STATUS_COLORS[selected.status] + '22', color: STATUS_COLORS[selected.status], borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>{STATUS_LABELS[selected.status]}</span>
              </div>
              <button onClick={() => setSelected(null)} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1 }}>×</button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              <RqField label="Клиент"       value={selected.crm_clients?.full_name ?? '—'} />
              <RqField label="Телефон"      value={selected.crm_clients?.phone ?? '—'} />
              <RqField label="Продажа"      value={selected.crm_sales ? `#${selected.crm_sales.number}` : '—'} />
              <RqField label="Причина"      value={selected.reason} />
              <RqField label="Оплачено"     value={fmtMoney(selected.paid_amount)} />
              <RqField label="К возврату"   value={fmtMoney(selected.calc_amount)} />
              {selected.approved_amount !== null && <RqField label="Согласовано" value={fmtMoney(selected.approved_amount)} />}
              {selected.fee_on && <RqField label="Комиссия" value={`${selected.fee_percent}% = ${fmtMoney(selected.fee_amount)}`} />}
              {selected.recount_visits && <RqField label="Занятия" value={`${selected.visits_used} = ${fmtMoney(selected.visits_amount)}`} />}
              <RqField label="Автор"        value={`${selected.created_by_name} · ${fmtDT(selected.created_at)}`} />
              {selected.decided_by_name && <RqField label="Решение" value={`${selected.decided_by_name}${selected.decision_comment ? ` — ${selected.decision_comment}` : ''}`} />}
              {selected.minus_allowed_by_name && <RqField label="Возврат в минус" value={`Разрешил ${selected.minus_allowed_by_name}`} />}
              {cashNegErr?.rqId === selected.id && (
                <div style={{ background: '#FEE2E2', border: '1px solid #EF4444', borderRadius: 8, padding: '10px 12px', marginTop: 8 }}>
                  <div style={{ fontWeight: 600, color: '#991B1B', marginBottom: 6 }}>
                    В кассе {fmtMoney(cashNegErr.have)}, нужно {fmtMoney(cashNegErr.need)}. Нужно разрешение на возврат в минус.
                  </div>
                  {canNegative && (
                    <button onClick={() => executeRefund(selected, true)}
                      style={{ padding: '6px 14px', background: '#EF4444', color: '#fff', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
                      Провести в минус
                    </button>
                  )}
                </div>
              )}
            </div>
            {/* Actions */}
            <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {selected.status === 'new' && canApprove && (
                <button onClick={() => { setDecideRq(selected); setSelected(null); }}
                  style={{ padding: '8px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
                  Рассмотреть
                </button>
              )}
              {selected.status === 'approved' && (
                <button disabled={executing === selected.id} onClick={() => executeRefund(selected)}
                  style={{ padding: '8px 16px', background: 'var(--success)', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', opacity: executing === selected.id ? 0.6 : 1 }}>
                  {executing === selected.id ? '…' : 'Провести возврат'}
                </button>
              )}
              {selected.status === 'approved' && canNegative && !selected.minus_allowed_at && (
                <button onClick={() => allowNegative(selected.id)}
                  style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--danger)', color: 'var(--danger)', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
                  Разрешить в минус
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {showCreate && <CreateRequestModal onDone={() => { setShowCreate(false); load(); }} onClose={() => setShowCreate(false)} />}
      {decideRq && <DecideModal rq={decideRq} onDone={() => { setDecideRq(null); load(); }} onClose={() => setDecideRq(null)} />}
    </div>
  );
}

function RqField({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
      <span style={{ color: 'var(--text-2)', minWidth: 100, flexShrink: 0 }}>{label}</span>
      <span style={{ color: 'var(--text)', fontWeight: 500 }}>{value}</span>
    </div>
  );
}

// ── Nav items ────────────────────────────────────────────────────────────────

type NavItem = { key: string; label: string; path: string };

const NAV_ITEMS: NavItem[] = [
  ...BP_PROCESSES.map(p => ({ key: p.key, label: p.label, path: `/crm/bp/${p.key}` })),
  { key: 'refunds', label: 'Возвраты', path: '/crm/bp/refunds' },
];

// ── Main page ────────────────────────────────────────────────────────────────

export default function BpPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const role = useRole();
  const [mobileOpen, setMobileOpen] = useState(false);

  // Find active section from URL
  const active = NAV_ITEMS.find(n => pathname.startsWith(n.path)) ?? null;

  // On first load with no sub-path, pick the first visible nav item
  useEffect(() => {
    if (!pathname.endsWith('/bp') && !pathname.endsWith('/bp/')) return;
    // navigate to first accessible item
    const first = NAV_ITEMS[0];
    if (first) navigate(first.path, { replace: true });
  }, [pathname, navigate]);

  const activeCfg = active && active.key !== 'refunds' ? BP_PROCESS_MAP.get(active.key as BpProcess) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)', color: 'var(--text)' }}>
      {/* Header with dropdown nav */}
      <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, position: 'relative' }}>
        <button onClick={() => setMobileOpen(o => !o)}
          style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 6 }}>
          {active?.label ?? 'Выберите раздел'} <span style={{ opacity: 0.6 }}>▾</span>
        </button>
        {mobileOpen && (
          <div style={{ position: 'absolute', top: '100%', left: 16, zIndex: 200, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 0', boxShadow: 'var(--shadow)', minWidth: 200 }}>
            {NAV_ITEMS.map(n => (
              <button key={n.key} onClick={() => { navigate(n.path); setMobileOpen(false); }}
                style={{ width: '100%', background: active?.key === n.key ? 'var(--primary-soft)' : 'none', border: 'none', padding: '10px 16px', textAlign: 'left', fontSize: 14, fontWeight: 600, cursor: 'pointer', color: active?.key === n.key ? 'var(--primary)' : 'var(--text)', fontFamily: 'inherit' }}>
                {n.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Content */}
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {active?.key === 'refunds' && <ErrorBoundary name="bp-refunds"><RefundsKanban /></ErrorBoundary>}
        {activeCfg && (
          <ErrorBoundary name={`bp-${activeCfg.key}`}>
            <BpBoard key={activeCfg.key} cfg={activeCfg} />
          </ErrorBoundary>
        )}
        {!active && (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-2)', fontSize: 14 }}>
            Выберите раздел
          </div>
        )}
      </div>
    </div>
  );
}
