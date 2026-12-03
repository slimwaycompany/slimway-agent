import { useState, useEffect, useCallback } from 'react';
import { usePerm } from '../../lib/permContext';
import PageHeader from '../../components/ui/PageHeader';
import { toast } from '../../lib/toast';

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

function fmtMoney(n: number) {
  return n.toLocaleString('ru-KZ') + ' ₸';
}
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

// ── CreateRequestModal ──────────────────────────────────────────────────────────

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
                style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${it.has_pending_request ? 'var(--border)' : 'var(--border)'}`, marginBottom: 6, cursor: it.has_pending_request ? 'default' : 'pointer', background: 'var(--surface-2)', opacity: it.has_pending_request ? 0.5 : 1 }}>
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
            <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
              {selItem.item_type}{selItem.plan_name ? ` · ${selItem.plan_name}` : ''} · {fmtMoney(selItem.total)}
            </div>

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
                    <input type="number" style={{ ...S.inp, width: 100 }} value={feePct} min={0} max={100}
                      onChange={e => recalc({ feePct: Number(e.target.value) })} />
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

// ── DecideModal ─────────────────────────────────────────────────────────────────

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

// ── BpPage ──────────────────────────────────────────────────────────────────────

type TabKey = 'new' | 'approved_done' | 'rejected';
const TAB_LABELS: Record<TabKey, string> = { new: 'Новые', approved_done: 'Выполненные', rejected: 'Отклонённые' };
const STATUS_COLORS: Record<RqStatus, string> = { new: 'var(--warning)', approved: 'var(--success)', done: 'var(--brand)', rejected: 'var(--danger)', cancelled: 'var(--text-3)' };
const STATUS_LABELS: Record<RqStatus, string> = { new: 'Новая', approved: 'Согласована', done: 'Выполнен', rejected: 'Отклонена', cancelled: 'Отменена' };

export default function BpPage() {
  const canCreate  = usePerm('bp.refunds', 'edit');
  const canApprove = usePerm('bp.refunds_approve', 'edit');

  const [tab, setTab] = useState<TabKey>('new');
  const [requests, setRequests] = useState<RefundRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [decideRq, setDecideRq] = useState<RefundRequest | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const statuses: Record<TabKey, string[]> = { new: ['new'], approved_done: ['approved', 'done'], rejected: ['rejected', 'cancelled'] };
    const sts = statuses[tab];
    const rows: RefundRequest[] = [];
    for (const st of sts) {
      const { data } = await apiFetch('GET', `/kviz/api/crm/refund-requests?status=${st}&limit=50`);
      if (Array.isArray(data)) rows.push(...data);
    }
    rows.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    setRequests(rows);
    setLoading(false);
  }, [tab]);

  useEffect(() => { load(); }, [load]);

  const S = {
    card: { background: 'var(--surface)', borderRadius: 12, border: '1px solid var(--border)', padding: '12px 16px', marginBottom: 10 } as React.CSSProperties,
    badge: (status: RqStatus) => ({ display: 'inline-block', padding: '2px 8px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: STATUS_COLORS[status] + '22', color: STATUS_COLORS[status] }) as React.CSSProperties,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)' }}>
      <PageHeader title="Бизнес-процессы" actions={canCreate ? (
        <button onClick={() => setShowCreate(true)} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--primary)', color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>
          + Заявка на возврат
        </button>
      ) : undefined} />

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 2, padding: '0 16px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
        {(Object.keys(TAB_LABELS) as TabKey[]).map(k => (
          <button key={k} onClick={() => setTab(k)} style={{ padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', color: tab === k ? 'var(--primary)' : 'var(--text-2)', borderBottom: tab === k ? '2px solid var(--primary)' : '2px solid transparent', transition: 'color .15s' }}>
            {TAB_LABELS[k]}
          </button>
        ))}
      </div>

      {/* Content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
        {loading && <div style={{ color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>}
        {!loading && requests.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Заявок нет</div>}
        {requests.map(rq => (
          <div key={rq.id} style={S.card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
                  Заявка #{rq.number} &nbsp;<span style={S.badge(rq.status)}>{STATUS_LABELS[rq.status]}</span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 2 }}>
                  {rq.crm_clients?.full_name ?? '—'}
                  {rq.crm_sales && ` · Продажа #${rq.crm_sales.number}`}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  Оплачено: {fmtMoney(rq.paid_amount)} · К возврату: {fmtMoney(rq.calc_amount)}
                  {rq.approved_amount !== null && rq.approved_amount !== rq.calc_amount && ` · Согласовано: ${fmtMoney(rq.approved_amount)}`}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
                  {rq.reason} · {fmtDT(rq.created_at)} · {rq.created_by_name}
                </div>
                {rq.decided_by_name && (
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    {rq.status === 'rejected' ? 'Отклонил' : 'Согласовал'}: {rq.decided_by_name}
                    {rq.decision_comment && ` · ${rq.decision_comment}`}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                {rq.status === 'new' && canApprove && (
                  <button onClick={() => setDecideRq(rq)} style={{ padding: '6px 14px', borderRadius: 7, border: 'none', background: 'var(--primary)', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                    Рассмотреть
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {showCreate && <CreateRequestModal onDone={() => { setShowCreate(false); load(); }} onClose={() => setShowCreate(false)} />}
      {decideRq && <DecideModal rq={decideRq} onDone={() => { setDecideRq(null); load(); }} onClose={() => setDecideRq(null)} />}
    </div>
  );
}
