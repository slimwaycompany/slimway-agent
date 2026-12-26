import { useState, useEffect, useRef, useCallback } from 'react';
import { useLive } from '../../lib/live';
import { useClientSearch, fetchCrmClients } from '../../lib/useClientSearch';
import { useOpenEntity } from '../../lib/useOpenEntity';
import { toast } from '../../lib/toast';
import { itemLabel } from '../../utils/planItemLabel';
import { formatPlanRestriction } from '../../lib/planRestriction';
import { closingDocHtml } from '../../lib/closingDocHtml';
import { receiptHtml } from '../../lib/receiptHtml';
import { usePerm, useCan } from '../../lib/permContext';
import CashDocsJournal from '../finance/CashDocsJournal';
import { Tip } from '../../components/Tip';
import CashCounter from '../../components/CashCounter';
import { useSale, type Plan, type Product, type PM, type ClientSearch, type CartItem, type PayEntry } from '../../lib/useSale';
import SaleViewModal from '../../components/SaleViewModal';

// ── Types ──────────────────────────────────────────────────────────────────────

interface Shift {
  id: string; number: number; opened_by: string; opened_at: string;
  opening_cash: number; status: string; shift_date: string;
  is_past_day?: boolean; server_today?: string;
}
interface Movement {
  id: string; type: 'in' | 'out'; amount: number;
  comment: string; created_by: string; created_at: string;
  source?: 'movement' | 'refund';
}
interface SaleRow {
  id: string; number: number; cashier: string; manager: string | null;
  total: number; paid_amount: number | null; debt_amount: number | null; pay_mode: string | null;
  discount_kind: string; status: string; created_at: string;
  client_id: string | null; client_name?: string | null;
  crm_sale_payments: { payment_method_id: string; amount: number }[];
}
interface ShiftPayment {
  id: string; sale_id: string; amount: number; kind: string; paid_at: string; created_by: string;
  crm_sales: { number: number; client_id: string | null; crm_clients: { full_name: string } | null } | null;
}
interface SaleFull extends SaleRow {
  crm_sale_items: { id: string; item_type: string; price: number; qty: number; plan_id: string | null; product_id: string | null; amount: number }[];
}
interface AppUser { display_name: string }
interface PromoData { id: string; discount_type: 'percent' | 'fixed'; discount_value: number; applies_to_all: boolean }

// ── Helpers ────────────────────────────────────────────────────────────────────

function fmtMoney(n: number) { return n.toLocaleString('ru-RU') + ' ₸'; }

function fmtDT(iso: string) {
  return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function api(method: string, url: string, body?: unknown, kassaToken?: string | null, opKey?: string | null) {
  const opts: RequestInit = { method, credentials: 'include' };
  const headers: Record<string,string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (kassaToken) headers['X-Kassa-Token'] = kassaToken;
  if (opKey) headers['Idempotency-Key'] = opKey;
  if (Object.keys(headers).length) opts.headers = headers;
  if (body !== undefined) opts.body = JSON.stringify(body);
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, data: d };
}

// ── KassaAuthOverlay ───────────────────────────────────────────────────────────

function KassaAuthOverlay({ onAuth }: { onAuth: (token: string, mode: string) => void }) {
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setSaving(true);
    const { ok, data } = await api('POST', '/kviz/api/crm/kassa/auth', { password });
    setSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка'); setPassword(''); return; }
    onAuth(data.token as string, data.mode as string);
  }

  return (
    <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      <form style={{ background: 'var(--surface)', borderRadius: 16, border: '1px solid var(--border)', padding: '32px 40px', textAlign: 'center', maxWidth: 360, width: '90%' }} onSubmit={submit}>
        <div style={{ fontSize: 40, marginBottom: 12 }}>🔐</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Вход в кассу</h2>
        <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 20px' }}>Введите пароль кассы для доступа</p>
        <input style={{ width: '100%', padding: '10px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 16, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box', marginBottom: 12 }}
          type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Пароль кассы" autoFocus required />
        {err && <div style={{ background: 'var(--danger-soft)', color: 'var(--danger)', padding: '7px 10px', borderRadius: 8, fontSize: 13, marginBottom: 12 }}>{err}</div>}
        <button style={{ padding: '12px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit', width: '100%' }}
          type="submit" disabled={saving}>{saving ? '…' : 'Войти'}</button>
      </form>
    </div>
  );
}

function cartItemTotal(item: CartItem): number {
  if (item.type === 'product') return item.price * item.qty;
  return item.price;
}

// ── Kassa card colors ──────────────────────────────────────────────────────────

const GRP_COLORS: Record<string, { bg: string; fg: string }> = {
  abonement: { bg: 'var(--grp-ab-bg)', fg: 'var(--grp-ab-fg)' },
  service:   { bg: 'var(--grp-us-bg)', fg: 'var(--grp-us-fg)' },
  product:   { bg: 'var(--grp-me-bg)', fg: 'var(--grp-me-fg)' },
  deposit:   { bg: 'var(--grp-de-bg)', fg: 'var(--grp-de-fg)' },
  bonus:     { bg: 'var(--grp-bo-bg)', fg: 'var(--grp-bo-fg)' },
};

const KCARD_COLORS: Record<string, { bg: string; fg: string }> = {
  teal:   { bg: 'var(--kcard-teal)',   fg: 'var(--kcard-teal-fg)' },
  blue:   { bg: 'var(--kcard-blue)',   fg: 'var(--kcard-blue-fg)' },
  violet: { bg: 'var(--kcard-violet)', fg: 'var(--kcard-violet-fg)' },
  pink:   { bg: 'var(--kcard-pink)',   fg: 'var(--kcard-pink-fg)' },
  orange: { bg: 'var(--kcard-orange)', fg: 'var(--kcard-orange-fg)' },
  yellow: { bg: 'var(--kcard-yellow)', fg: 'var(--kcard-yellow-fg)' },
  green:  { bg: 'var(--kcard-green)',  fg: 'var(--kcard-green-fg)' },
  gray:   { bg: 'var(--kcard-gray)',   fg: 'var(--kcard-gray-fg)' },
};

interface KassaCardConfig { group_code: string; card_type: string; item_id: string | null; color: string; is_hidden: boolean; sort: number; title: string }
interface PopularItem { item_type: string; item_id: string; cnt: number }

// ── CloseShiftWithDoc ─────────────────────────────────────────────────────────

function CloseShiftWithDoc({ shift, kassaToken, onDone, onClose }: { shift: Shift; kassaToken: string; onDone: () => void; onClose: () => void }) {
  const [closingData, setClosingData] = useState<Record<string,number> | null>(null);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [comment, setComment] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [closedDoc, setClosedDoc] = useState<Record<string,unknown> | null>(null);
  const printRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    api('GET', `/kviz/api/crm/shifts/${shift.id}/closing-data`, undefined, kassaToken)
      .then(({ data }) => { if (data && data.expected_cash !== undefined) setClosingData(data); });
  }, [shift.id, kassaToken]);

  const countedCash = Object.entries(counts).reduce((s, [d, q]) => s + Number(d) * (Number(q) || 0), 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setSaving(true);
    const cashCount: Record<string, number> = {};
    Object.entries(counts).forEach(([d, q]) => { if (Number(q) > 0) cashCount[d] = Number(q); });
    const { ok, data } = await api('PATCH', `/kviz/api/crm/shifts/${shift.id}/close-with-doc`, {
      counted_cash: countedCash, cash_count: cashCount, comment: comment || null,
    }, kassaToken);
    setSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setClosedDoc(data.closing_doc as Record<string,unknown>);
  }

  function handlePrint() {
    if (!closedDoc || !printRef.current) return;
    const iframe = printRef.current;
    iframe.srcdoc = closingDocHtml(closedDoc as Parameters<typeof closingDocHtml>[0]);
    iframe.onload = () => { iframe.contentWindow?.print(); };
  }

  if (closedDoc) {
    return (
      <div style={S.overlay}>
        <div style={{ ...S.modal, textAlign: 'center' }}>
          <div style={{ fontSize: 48, marginBottom: 8 }}>✅</div>
          <h3 style={{ margin: '0 0 12px' }}>Смена закрыта · №{closedDoc.closing_no as number}</h3>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button style={S.saveBtn} onClick={handlePrint}>Печать</button>
            <a href="/kviz/api/cash/closing-template" download style={{ ...S.outlineBtn, textDecoration: 'none' }}>Скачать шаблон</a>
            <button style={S.cancelBtn} onClick={onDone}>Закрыть</button>
          </div>
          <iframe ref={printRef} style={{ display: 'none' }} title="print" />
        </div>
      </div>
    );
  }

  return (
    <div style={S.overlay}>
      <form style={{ ...S.modal, maxWidth: 500 }} onSubmit={submit}>
        <h3 style={S.modalTitle}>Закрытие смены</h3>
        {closingData ? (
          <>
            <div style={S.infoRow}><span style={S.infoKey}>Открыл</span><span>{shift.opened_by}, {fmtDT(shift.opened_at)}</span></div>
            <div style={S.infoRow}><span style={S.infoKey}>Ожидаемые наличные</span><span style={{ fontWeight: 700 }}>{fmtMoney(closingData.expected_cash)}</span></div>
            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 14, marginBottom: 6 }}>Покупюрная ведомость</div>
            <CashCounter counts={counts} onChange={setCounts} expectedCash={closingData ? Number(closingData.expected_cash) : undefined} />
            <label style={S.label}>Комментарий</label>
            <input style={S.inp} value={comment} onChange={e => setComment(e.target.value)} />
          </>
        ) : <div style={{ color: 'var(--text-3)', fontSize: 13, padding: '12px 0' }}>Загрузка…</div>}
        {err && <div style={{ ...S.err, marginTop: 8 }}>{err}</div>}
        <div style={S.modalBtns}>
          <button type="button" style={S.cancelBtn} onClick={onClose}>Отмена</button>
          <button type="submit" style={{ ...S.saveBtn, background: 'var(--danger)' }} disabled={saving || !closingData || countedCash <= 0}>
            {saving ? '…' : 'Закрыть смену'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── PastDayShiftModal ──────────────────────────────────────────────────────────

function PastDayShiftModal({ shift, kassaToken, canClose, onClosed, onRecheck }: {
  shift: Shift; kassaToken: string; canClose: boolean;
  onClosed: () => void; onRecheck: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const d = new Date(shift.shift_date);
  const dateStr = `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${d.getUTCFullYear()}`;
  const timeStr = new Date(shift.opened_at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });

  if (closing) {
    return <CloseShiftWithDoc shift={shift} kassaToken={kassaToken} onDone={onClosed} onClose={() => setClosing(false)} />;
  }

  return (
    <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, border: '1px solid var(--danger)', padding: '32px 40px', textAlign: 'center', maxWidth: 400, width: '90%' }}>
        <div style={{ fontSize: 40, marginBottom: 12 }}>⚠️</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 20, color: 'var(--danger)' }}>Не закрыта смена № {shift.number}</h2>
        <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 6px' }}>
          Открыта: {dateStr}, {timeStr}, {shift.opened_by}
        </p>
        <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 20px' }}>
          Продажи, возвраты и движения денег остановлены, пока смена не закрыта.
        </p>
        {canClose ? (
          <button style={{ ...S.saveBtn, background: 'var(--danger)', width: '100%' }} onClick={() => setClosing(true)}>
            Закрыть смену
          </button>
        ) : (
          <>
            <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 16px' }}>Позовите управляющего — {shift.opened_by}</p>
            <button style={{ ...S.outlineBtn, width: '100%' }} onClick={onRecheck}>Проверить снова</button>
          </>
        )}
      </div>
    </div>
  );
}

// ── Shared cart panel (used by both SaleScreen variants) ───────────────────────

function CartPanel({ sale, users, role, payMethods, kassaToken, isMobile }: {
  sale: ReturnType<typeof useSale>;
  users: AppUser[]; role: string; payMethods: PM[];
  kassaToken: string; isMobile: boolean;
}) {
  const [cashReceived, setCashReceived] = useState('');
  const activeMethods = payMethods.filter(m => m.is_active);

  const isCash = (mId: string) => activeMethods.find(m => String(m.id) === mId)?.kind === 'cash';
  const cashMethod = sale.payUi === 'single' ? activeMethods.find(m => String(m.id) === sale.payments[0]?.methodId && m.kind === 'cash') : null;
  const cashChange = cashMethod ? Math.max(0, (Number(cashReceived) || 0) - sale.total) : 0;

  function pickSingleMethod(mId: string) {
    sale.setPayments([{ methodId: mId, amount: String(sale.total) }]);
    sale.setPayUi('single');
    if (activeMethods.find(m => String(m.id) === mId)?.kind === 'cash') setCashReceived(String(sale.total));
    else setCashReceived('');
  }

  function setMixedAmount(i: number, val: string) {
    sale.setPayments(ps => {
      const updated = ps.map((x, j) => j === i ? { ...x, amount: val } : x);
      if (ps.length === 2) {
        const other = sale.total - (Number(val) || 0);
        const otherIdx = i === 0 ? 1 : 0;
        return updated.map((x, j) => j === otherIdx ? { ...x, amount: other > 0 ? String(other) : '' } : x);
      }
      return updated;
    });
  }

  function setRemainder(i: number) {
    const otherSum = sale.payments.reduce((s, x, j) => j !== i ? s + (Number(x.amount) || 0) : s, 0);
    const rem = sale.total - otherSum;
    sale.setPayments(ps => ps.map((x, j) => j === i ? { ...x, amount: rem > 0 ? String(rem) : '' } : x));
  }

  const { payments, payUi, payMode, remaining, paidTotal, total, subtotal, discount, prepayMin, installmentMonths, installmentDay } = sale;

  return (
    <>
      {/* Cart items */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 12px' }}>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Корзина</div>
        {sale.cart.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Добавьте позиции</div>}
        {sale.undoItem && (
          <div style={{ background: 'var(--warning-soft)', border: '1px solid var(--warning)', borderRadius: 8, padding: '6px 10px', marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
            <span>Удалено: {sale.undoItem.type === 'plan' ? sale.undoItem.plan.name : sale.undoItem.type === 'product' ? sale.undoItem.product.name : 'Депозит'}</span>
            <Tip id="kassa.sale.undo"><button style={S.linkBtn} onClick={sale.restoreItem}>Вернуть</button></Tip>
          </div>
        )}
        {sale.cart.map(item => (
          <div key={item.key} style={{ marginBottom: 8, padding: 8, background: 'var(--surface-2)', borderRadius: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>
                {item.type === 'plan' ? item.plan.name : item.type === 'product' ? item.product.name : 'Пополнение депозита'}
              </span>
              <button style={S.removeBtn} onClick={() => sale.removeItem(item.key)}>✕</button>
            </div>
            {item.type === 'product' && (
              <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                <button style={S.qtyBtn} onClick={() => sale.setProductQty(item.key, item.qty - 1)}>−</button>
                <span style={{ fontSize: 13, minWidth: 20, textAlign: 'center' }}>{item.qty}</span>
                <button style={S.qtyBtn} onClick={() => sale.setProductQty(item.key, item.qty + 1)}>+</button>
                <span style={{ fontSize: 13, color: 'var(--text-2)', marginLeft: 4 }}>× {fmtMoney(item.price)}</span>
              </div>
            )}
            {item.type === 'plan' && (
              <div style={{ marginTop: 4 }}>
                <div style={{ display: 'flex', gap: 6, fontSize: 12 }}>
                  <label style={{ display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                    <input type="radio" checked={item.startMode === 'first_visit'} onChange={() => sale.setStartMode(item.key, 'first_visit')} /> С первого визита
                  </label>
                  <label style={{ display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                    <input type="radio" checked={item.startMode === 'date'} onChange={() => sale.setStartMode(item.key, 'date')} /> С даты
                  </label>
                </div>
                {item.startMode === 'date' && (
                  <input style={{ ...S.inp, marginTop: 4, fontSize: 16 }} type="date" value={item.startDate} onChange={e => sale.setStartDate(item.key, e.target.value)} />
                )}
              </div>
            )}
            {role === 'admin' && (
              <input style={{ ...S.inp, marginTop: 4, fontSize: 14, width: 110 }} type="number" min="0" value={item.price}
                onChange={e => sale.setItemPrice(item.key, Number(e.target.value))} />
            )}
            <div style={{ textAlign: 'right', fontSize: 14, fontWeight: 700, color: 'var(--primary)', marginTop: 4 }}>{fmtMoney(cartItemTotal(item))}</div>
          </div>
        ))}
      </div>

      {/* Discount collapsible */}
      <details style={{ padding: '0 12px', borderTop: '1px solid var(--border)' }}>
        <summary style={{ padding: '8px 0', fontSize: 12, fontWeight: 700, cursor: 'pointer', userSelect: 'none' }}>
          Скидка{sale.discount > 0 ? ` · −${fmtMoney(sale.discount)}` : ''}
        </summary>
        <div style={{ paddingBottom: 8 }}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            {(['none', 'promo', ...(role === 'admin' ? ['admin'] : [])] as ('none'|'promo'|'admin')[]).map(k => (
              <button key={k} type="button" style={{ ...S.tabBtn, ...(sale.discountKind === k ? S.tabBtnActive : {}) }}
                onClick={() => sale.setDiscountKind(k)}>
                {k === 'none' ? 'Нет' : k === 'promo' ? 'Промокод' : 'Скидка'}
              </button>
            ))}
          </div>
          {sale.discountKind === 'promo' && (
            <>
              <div style={{ display: 'flex', gap: 4 }}>
                <input style={{ ...S.inp, flex: 1, fontSize: 16 }} placeholder="ПРОМОКОД" value={sale.promoCode}
                  onChange={e => { sale.setPromoCode(e.target.value.toUpperCase()); }} />
                <button type="button" style={S.saveBtn} onClick={sale.validatePromo}>Проверить</button>
              </div>
              {sale.promoErr && <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 2 }}>{sale.promoErr}</div>}
              {sale.promoData && <div style={{ fontSize: 12, color: 'var(--success)', marginTop: 2 }}>✓ {sale.promoData.discount_type === 'percent' ? sale.promoData.discount_value + '%' : fmtMoney(sale.promoData.discount_value)}</div>}
            </>
          )}
          {sale.discountKind === 'admin' && (
            <div style={{ display: 'flex', gap: 4 }}>
              <select style={{ ...S.inp, width: 'auto', flexShrink: 0 }} value={sale.adminDiscType} onChange={e => sale.setAdminDiscType(e.target.value as 'percent' | 'fixed')}>
                <option value="percent">%</option>
                <option value="fixed">₸</option>
              </select>
              <input style={{ ...S.inp, flex: 1, fontSize: 16 }} type="number" min="0" placeholder="Размер" value={sale.adminDiscVal} onChange={e => sale.setAdminDiscVal(e.target.value)} />
            </div>
          )}
        </div>
      </details>

      {/* Pay mode (plans only + client required) */}
      {sale.canSwitchPayMode && (
        <details style={{ padding: '0 12px', borderTop: '1px solid var(--border)' }}>
          <summary style={{ padding: '8px 0', fontSize: 12, fontWeight: 700, cursor: 'pointer', userSelect: 'none' }}>
            {payMode === 'full' ? 'Полная оплата' : payMode === 'prepay' ? 'Предоплата' : 'Рассрочка'}
          </summary>
          <div style={{ paddingBottom: 8 }}>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
              {(['full', 'prepay', 'installment'] as const).map(m => (
                <button key={m} type="button" style={{ ...S.tabBtn, ...(payMode === m ? S.tabBtnActive : {}), fontSize: 11 }} onClick={() => sale.setPayMode(m)}>
                  {m === 'full' ? 'Полная' : m === 'prepay' ? 'Предоплата' : 'Рассрочка'}
                </button>
              ))}
            </div>
            {payMode === 'prepay' && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Мин. первый взнос: <b>{fmtMoney(prepayMin)}</b></div>}
            {payMode === 'installment' && (
              <div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}>
                  <label style={{ fontSize: 12 }}>Срок:
                    <select style={{ ...S.inp, marginLeft: 4, width: 'auto', padding: '2px 6px', fontSize: 12 }} value={installmentMonths} onChange={e => sale.setInstallmentMonths(Number(e.target.value))}>
                      {[3, 6, 12, 24].map(m => <option key={m} value={m}>{m} мес.</option>)}
                    </select>
                  </label>
                  <label style={{ fontSize: 12 }}>День:
                    <input type="number" min="1" max="28" style={{ ...S.inp, marginLeft: 4, width: 60, padding: '2px 6px', fontSize: 12 }} value={installmentDay} onChange={e => sale.setInstallmentDay(Math.min(28, Math.max(1, Number(e.target.value))))} />
                  </label>
                </div>
                {total > 0 && (
                  <Tip id="kassa.installment_schedule">
                    <div style={{ fontSize: 11, color: 'var(--text-2)', lineHeight: 1.6 }}>
                      {Array.from({ length: installmentMonths }, (_, idx) => {
                        const d = new Date(); d.setMonth(d.getMonth() + idx + 1, 1);
                        const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
                        d.setDate(Math.min(installmentDay, dim));
                        const pp = Math.floor(total / installmentMonths);
                        const amt = idx === installmentMonths - 1 ? total - pp * (installmentMonths - 1) : pp;
                        return <div key={idx}>{d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} — {fmtMoney(amt)}</div>;
                      })}
                    </div>
                  </Tip>
                )}
              </div>
            )}
          </div>
        </details>
      )}

      {/* Totals */}
      <div style={{ padding: '6px 12px', borderTop: '1px solid var(--border)', fontSize: 13 }}>
        {subtotal !== total && <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Итого:</span><span style={{ fontWeight: 700 }}>{fmtMoney(subtotal)}</span></div>}
        {discount > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--success)' }}><span>Скидка:</span><span>−{fmtMoney(discount)}</span></div>}
        {sale.hasDeposit && <div style={{ fontSize: 11, color: 'var(--text-2)' }}>* на депозит скидка не применяется</div>}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 15, marginTop: 4 }}><span>К оплате:</span><span style={{ color: 'var(--accent)' }}>{fmtMoney(total)}</span></div>
        {sale.bonusQuote && sale.bonusQuote.accrual > 0 && (
          <Tip id="kassa.bonus-accrual">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--primary)', marginTop: 2 }}>
              <span>{sale.bonusQuote.accrue_when === 'full_paid' ? 'Начислится после полной оплаты:' : 'Начислится бонусов:'}</span>
              <span style={{ fontWeight: 600 }}>{sale.bonusQuote.accrual.toLocaleString('ru-RU')}</span>
            </div>
          </Tip>
        )}
      </div>

      {/* Payment */}
      {payMode !== 'installment' && (
        <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Оплата</div>
          {payUi === 'single' ? (
            <>
              <Tip id="kassa.sale.mixed">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 6, marginBottom: 6 }}>
                  {activeMethods.map(m => (
                    <button key={m.id} type="button"
                      style={{ padding: '10px 6px', borderRadius: 8, border: `1.5px solid ${payments[0]?.methodId === String(m.id) ? 'var(--primary)' : 'var(--border)'}`, background: payments[0]?.methodId === String(m.id) ? 'var(--primary)' : 'var(--surface-2)', color: payments[0]?.methodId === String(m.id) ? 'var(--surface)' : 'var(--text)', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', minHeight: 48 }}
                      onClick={() => pickSingleMethod(String(m.id))}>
                      {m.name}
                    </button>
                  ))}
                  <button type="button"
                    style={{ padding: '10px 6px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text)', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', minHeight: 48, gridColumn: activeMethods.length % 2 === 0 ? '1/-1' : undefined }}
                    onClick={() => { sale.setPayUi('mixed'); sale.setPayments([{ methodId: '', amount: '' }, { methodId: '', amount: '' }]); }}>
                    Смешанная оплата
                  </button>
                </div>
              </Tip>
              {cashMethod && (
                <div style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 13 }}>
                  <span style={{ color: 'var(--text-2)', whiteSpace: 'nowrap' }}>Получено:</span>
                  <input style={{ ...S.inp, flex: 1, fontSize: 16 }} type="number" min="0" value={cashReceived} onChange={e => setCashReceived(e.target.value)} />
                  <span style={{ color: 'var(--text-2)', whiteSpace: 'nowrap' }}>Сдача: <b>{fmtMoney(cashChange)}</b></span>
                </div>
              )}
            </>
          ) : (
            <>
              {payments.map((p, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
                    {activeMethods.map(m => (
                      <button key={m.id} type="button"
                        style={{ padding: '5px 10px', borderRadius: 6, border: `1.5px solid ${p.methodId === String(m.id) ? 'var(--primary)' : 'var(--border)'}`, background: p.methodId === String(m.id) ? 'var(--primary)' : 'var(--surface-2)', color: p.methodId === String(m.id) ? 'var(--surface)' : 'var(--text)', fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                        onClick={() => sale.setPayments(ps => ps.map((x, j) => j === i ? { ...x, methodId: String(m.id) } : x))}>
                        {m.name}
                      </button>
                    ))}
                    {payments.length > 2 && <button style={S.removeBtn} onClick={() => sale.setPayments(ps => ps.filter((_, j) => j !== i))}>✕</button>}
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input style={{ ...S.inp, flex: 1, fontSize: 16 }} type="number" min="0" placeholder="₸" value={p.amount}
                      onChange={e => setMixedAmount(i, e.target.value)} />
                    {payments.length >= 3 && (
                      <button style={{ ...S.outlineBtn, fontSize: 11, whiteSpace: 'nowrap' }} onClick={() => setRemainder(i)}>Остаток</button>
                    )}
                  </div>
                  {isCash(p.methodId) && (
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, marginTop: 4 }}>
                      <span style={{ color: 'var(--text-2)' }}>Получено:</span>
                      <input style={{ ...S.inp, width: 80, fontSize: 16 }} type="number" min="0" value={cashReceived} onChange={e => setCashReceived(e.target.value)} />
                      <span>Сдача: <b>{fmtMoney(Math.max(0, (Number(cashReceived)||0)-(Number(p.amount)||0)))}</b></span>
                    </div>
                  )}
                </div>
              ))}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                <button style={S.linkBtn} onClick={() => sale.setPayments(ps => [...ps, { methodId: '', amount: '' }])}>+ ещё способ</button>
                <button style={S.linkBtn} onClick={() => { sale.setPayUi('single'); sale.setPayments([{ methodId: '', amount: '' }]); }}>← Один способ</button>
              </div>
              {payMode === 'full' && (
                <div style={{ fontSize: 12, color: remaining === 0 ? 'var(--success)' : remaining > 0 ? 'var(--danger)' : 'var(--warning)' }}>
                  {remaining > 0 ? `Осталось: ${fmtMoney(remaining)}` : remaining < 0 ? `Лишнее: ${fmtMoney(-remaining)}` : '✓ Сходится'}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {sale.err && <div style={{ padding: '4px 12px' }}><div style={S.err}>{sale.err}</div></div>}
    </>
  );
}

// ── SaleScreen (new card-based layout) ────────────────────────────────────────

interface KassaCard {
  id: string; group_code: string; card_type: 'folder' | 'plan' | 'product';
  item_id: string | null; parent_id: string | null;
  title: string; color: string; image_path: string | null;
  sort: number; is_hidden: boolean;
}

interface PopularItem { item_type: string; item_id: string; cnt: number }

const GROUP_LABELS: Record<string, string> = {
  abonement: 'Абонементы', service: 'Услуги', product: 'Мерч', deposit: 'Депозит', bonus: 'Бонусы',
};
const COLOR_VAR: Record<string, string> = {
  teal: 'var(--kcard-teal)', blue: 'var(--kcard-blue)', violet: 'var(--kcard-violet)',
  pink: 'var(--kcard-pink)', orange: 'var(--kcard-orange)', yellow: 'var(--kcard-yellow)',
  green: 'var(--kcard-green)', gray: 'var(--kcard-gray)',
};

function SaleScreen({ shift, role, displayName, branchId, payMethods, users, kassaToken, kassaMode, onCancel, onDone, onSwitchLegacy }: {
  shift: Shift; role: string; displayName: string; branchId: string;
  payMethods: PM[]; users: AppUser[]; kassaToken: string; kassaMode: string;
  onCancel: () => void; onSwitchLegacy: () => void;
  onDone: (num: number, receiptHtml: string, saleId: string, clientId: string | null, hasPlan: boolean, payMode: string, bonusQuote?: { accrual: number; accrue_when: string } | null) => void;
}) {
  const sale = useSale({ shift, branchId, displayName, kassaToken, kassaMode, payMethods, role, onDone });
  const [plans, setPlans] = useState<Plan[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<{ code: string; name: string }[]>([]);
  const [cards, setCards] = useState<KassaCard[]>([]);
  const [popular, setPopular] = useState<PopularItem[]>([]);
  // catalog navigation: null=groups, string=group_code, {group,folder}=inside folder
  const [catalogPath, setCatalogPath] = useState<null | string | { group: string; folderId: string }>(null);
  const [search, setSearch] = useState('');
  // selected card for description panel
  const [selected, setSelected] = useState<{ type: 'plan'; plan: Plan } | { type: 'product'; product: Product } | null>(null);
  const [winW, setWinW] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1440);
  const [mobileView, setMobileView] = useState<'catalog' | 'cart'>('catalog');
  const [buyErrors, setBuyErrors] = useState<Record<string, string>>({});
  const isSalesMode = kassaMode === 'sales';

  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isMobile = winW < 640;
  const isTablet = winW >= 640 && winW < 1280;
  const leftPct = winW < 1280 ? '26%' : '30%';
  const rightPct = winW < 1280 ? '34%' : '30%';

  useEffect(() => {
    api('GET', '/kviz/api/crm/plans', undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setPlans(data); });
    api('GET', '/kviz/api/crm/products', undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setProducts(data); });
    api('GET', '/kviz/api/crm/device-types', undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setDeviceTypes(data); });
    api('GET', '/kviz/api/crm/kassa-cards', undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setCards(data); });
    api('GET', '/kviz/api/crm/kassa/popular', undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setPopular(data); });
  }, [kassaToken]);

  useEffect(() => {
    if (!sale.clientId || plans.length === 0) { setBuyErrors({}); return; }
    api('POST', '/kviz/api/crm/plans/buy-check', { client_id: sale.clientId, checks: plans.map(p => ({ plan_id: p.id, qty: 1 })) }, kassaToken)
      .then(({ ok, data }) => { if (ok && data) setBuyErrors(data as Record<string, string>); else setBuyErrors({}); });
  }, [sale.clientId, plans, kassaToken]);

  async function handleSubmit() {
    if (sale.clientId) {
      const cartPlans = sale.cart.filter(it => it.type === 'plan') as { plan: Plan }[];
      if (cartPlans.length > 0) {
        const { ok, data } = await api('POST', '/kviz/api/crm/plans/buy-check', { client_id: sale.clientId, checks: cartPlans.map(it => ({ plan_id: it.plan.id, qty: 1 })) }, kassaToken);
        if (ok && data) {
          const errs = data as Record<string, string>;
          const bad = cartPlans.find(it => errs[it.plan.id]);
          if (bad) { sale.setErr(errs[bad.plan.id]); return; }
        }
      }
    }
    sale.submit();
  }

  // Key press: Esc goes back
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && catalogPath !== null) setCatalogPath(typeof catalogPath === 'string' ? null : catalogPath.group); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [catalogPath]);

  function dtName(code: string | null) {
    if (!code) return '';
    return deviceTypes.find(d => d.code === code)?.name ?? code;
  }

  // Sort items by: popular first, then card sort, then name
  function popularScore(type: string, id: string) {
    return popular.find(p => p.item_type === type && p.item_id === id)?.cnt ?? 0;
  }

  // Get items for the current catalog level
  function getCatalogItems(): { kind: 'group'; code: string }[]
    | { kind: 'folder' | 'plan' | 'product'; card: KassaCard | null; plan?: Plan; product?: Product; id: string; label: string }[] {

    if (search) {
      // Search across all groups
      const q = search.toLowerCase();
      const results: { kind: 'plan' | 'product'; card: KassaCard | null; plan?: Plan; product?: Product; id: string; label: string }[] = [];
      plans.filter(p => p.is_active && p.name.toLowerCase().includes(q)).forEach(p => {
        const c = cards.find(c => c.card_type === 'plan' && c.item_id === p.id && !c.is_hidden);
        results.push({ kind: 'plan', card: c ?? null, plan: p, id: p.id, label: p.name });
      });
      products.filter(p => p.is_active && p.name.toLowerCase().includes(q)).forEach(p => {
        const c = cards.find(c => c.card_type === 'product' && c.item_id === p.id && !c.is_hidden);
        results.push({ kind: 'product', card: c ?? null, product: p, id: p.id, label: p.name });
      });
      return results.sort((a, b) => popularScore(a.kind, a.id) - popularScore(b.kind, b.id));
    }

    if (catalogPath === null) {
      // Top level: group cards
      return [
        { kind: 'group', code: 'abonement' },
        { kind: 'group', code: 'service' },
        { kind: 'group', code: 'product' },
        { kind: 'group', code: 'deposit' },
        ...(!isSalesMode ? [{ kind: 'group' as const, code: 'bonus' }] : []),
      ];
    }

    const groupCode = typeof catalogPath === 'string' ? catalogPath : catalogPath.group;
    const folderId = typeof catalogPath === 'object' ? catalogPath.folderId : null;

    if (groupCode === 'deposit' || groupCode === 'bonus') return [];

    const groupCards = cards.filter(c => c.group_code === groupCode && !c.is_hidden);
    const topFolders = groupCards.filter(c => c.card_type === 'folder' && !c.parent_id);
    const folderItems = folderId ? groupCards.filter(c => c.parent_id === folderId) : groupCards.filter(c => !c.parent_id && c.card_type !== 'folder');
    const folders = folderId ? [] : topFolders;

    // Items from configured cards
    const configuredIds = new Set(groupCards.filter(c => c.card_type !== 'folder').map(c => c.item_id));

    // Items without a card entry (auto-added based on group)
    const unconfiguredPlans = groupCode === 'abonement'
      ? plans.filter(p => p.is_active && p.kind === 'abonement' && !configuredIds.has(p.id))
      : groupCode === 'service'
      ? plans.filter(p => p.is_active && p.kind !== 'abonement' && !configuredIds.has(p.id))
      : [];
    const unconfiguredProducts = groupCode === 'product'
      ? products.filter(p => p.is_active && !configuredIds.has(p.id))
      : [];

    const result: { kind: 'folder' | 'plan' | 'product'; card: KassaCard | null; plan?: Plan; product?: Product; id: string; label: string }[] = [];

    // Folders first (only at top level)
    folders.forEach(f => result.push({ kind: 'folder', card: f, id: f.id, label: f.title }));

    // Configured items in this level
    folderItems.forEach(c => {
      if (c.card_type === 'plan') {
        const p = plans.find(x => x.id === c.item_id && x.is_active);
        if (p) result.push({ kind: 'plan', card: c, plan: p, id: p.id, label: c.title || p.name });
      } else if (c.card_type === 'product') {
        const p = products.find(x => x.id === c.item_id && x.is_active);
        if (p) result.push({ kind: 'product', card: c, product: p, id: p.id, label: c.title || p.name });
      }
    });

    // Unconfigured items (not in a folder, only at root level)
    if (!folderId) {
      unconfiguredPlans.forEach(p => result.push({ kind: 'plan', card: null, plan: p, id: p.id, label: p.name }));
      unconfiguredProducts.forEach(p => result.push({ kind: 'product', card: null, product: p, id: p.id, label: p.name }));
    }

    // Sort by popularity then card.sort then name
    return result.sort((a, b) => {
      const pa = popularScore(a.kind === 'folder' ? 'folder' : a.kind, a.id);
      const pb = popularScore(b.kind === 'folder' ? 'folder' : b.kind, b.id);
      if (pa !== pb) return pb - pa;
      const sa = a.card?.sort ?? 999;
      const sb = b.card?.sort ?? 999;
      if (sa !== sb) return sa - sb;
      return a.label.localeCompare(b.label, 'ru');
    });
  }

  const catalogItems = getCatalogItems();
  const groupCode = catalogPath === null ? null : typeof catalogPath === 'string' ? catalogPath : catalogPath.group;
  const inFolder = catalogPath !== null && typeof catalogPath === 'object';

  // Plan description renderer
  function renderPlanDesc(plan: Plan) {
    const lines: string[] = [];
    plan.items.forEach(it => {
      const codes = it.device_type_codes?.map(c => dtName(c)).filter(Boolean) ?? (it.device_type_code ? [dtName(it.device_type_code)] : []);
      const devStr = codes.join(', ') || 'Любой';
      const sessStr = it.is_unlimited ? 'Безлимит' : `${it.sessions} занятий`;
      lines.push(`${devStr}: ${sessStr}${it.daily_limit ? `, до ${it.daily_limit}/день` : ''}`);
    });
    const days = plan.validity_days != null ? `${plan.validity_days} дней` : null;
    const weekdays = plan.allowed_weekdays?.length ? ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].filter((_,i) => plan.allowed_weekdays!.includes(i+1)).join(', ') : null;
    const hours = plan.time_from && plan.time_to ? `${plan.time_from}–${plan.time_to}` : null;
    return (
      <div style={{ fontSize: 13, color: 'var(--text-2)', lineHeight: 1.7 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>{plan.name}</div>
        <div style={{ fontWeight: 700, color: 'var(--accent)', fontSize: 15, marginBottom: 6 }}>{fmtMoney(plan.price)}</div>
        {lines.map((l, i) => <div key={i}>{l}</div>)}
        {days && <div>Срок: {days}</div>}
        {weekdays && <div>Дни: {weekdays}</div>}
        {hours && <div>Время: {hours}</div>}
        {plan.freeze_days ? <div>Заморозка: {plan.freeze_days} дней</div> : null}
        {plan.extra_days ? <div>+{plan.extra_days} доп. дней</div> : null}
        {plan.guest_visits ? <div>Гостевых: {plan.guest_visits}</div> : null}
        {plan.auto_activate_days ? <div>Автозапуск через {plan.auto_activate_days} дн.</div> : null}
      </div>
    );
  }

  // Client card (shown when nothing selected)
  const clientCard = sale.client && sale.client !== 'guest' && sale.balanceInfo ? (
    <div style={{ padding: '10px 12px', fontSize: 13 }}>
      <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>{(sale.client as { full_name: string }).full_name}</div>
      {sale.balanceInfo.bonus != null && <div style={S.infoRow}><span style={S.infoKey}>Бонусы</span><span>{fmtMoney(sale.balanceInfo.bonus)}</span></div>}
      {sale.balanceInfo.deposit != null && <div style={S.infoRow}><span style={S.infoKey}>Депозит</span><span>{fmtMoney(sale.balanceInfo.deposit)}</span></div>}
      {Number(sale.balanceInfo.debt) > 0 && <div style={{ ...S.infoRow, color: 'var(--danger)' }}><span>Долг</span><span>{fmtMoney(Number(sale.balanceInfo.debt))}</span></div>}
    </div>
  ) : null;

  // ── Deposit / Bonus special screens ──
  const [depositAmt, setDepositAmt] = useState('');
  const QUICK_DEPOSITS = [10000, 20000, 50000];
  const depositPanel = (
    <div style={{ padding: '12px', fontSize: 13 }}>
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>Депозит</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {QUICK_DEPOSITS.map(v => (
          <button key={v} style={{ ...S.outlineBtn, fontWeight: 600 }} onClick={() => { setDepositAmt(String(v)); sale.addDeposit(v); }}>
            {fmtMoney(v)}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <input style={{ ...S.inp, flex: 1, fontSize: 16 }} type="number" min="1" placeholder="Сумма" value={depositAmt}
          onChange={e => setDepositAmt(e.target.value)} />
        <button style={S.saveBtn} onClick={() => { const v = Number(depositAmt); if (v > 0) sale.addDeposit(v); }}>+ Добавить</button>
      </div>
    </div>
  );

  // ── Layout ──
  const isMobileCart = isMobile && mobileView === 'cart';

  // Client + manager row (top of cart panel)
  const clientManagerRow = (
    <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
        <span style={S.infoKey}>Клиент:</span>
        {sale.client && sale.client !== 'guest' ? (
          <span style={{ fontWeight: 600, flex: 1 }}>{sale.clientSearch}</span>
        ) : (
          <div style={{ flex: 1, position: 'relative' }}>
            <input style={{ ...S.inp, fontSize: 14, width: '100%' }} placeholder="Поиск клиента…" value={sale.clientSearch}
              onChange={e => { sale.setClientSearch(e.target.value); sale.setClient(null); }} />
            {sale.clientResults.length > 0 && !sale.client && (
              <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, zIndex: 10, maxHeight: 160, overflowY: 'auto', boxShadow: '0 4px 16px rgba(0,0,0,.12)' }}>
                {sale.clientResults.map(c => (
                  <div key={c.id} style={{ padding: '7px 10px', cursor: 'pointer', fontSize: 13 }}
                    onClick={() => { sale.setClient({ id: c.id as string, full_name: c.name, phone: c.phone, profile_complete: false }); sale.setClientSearch(c.name); }}>
                    {c.name} {c.phone ? `· ${c.phone}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <button style={S.linkBtn} onClick={() => { sale.setClient('guest'); sale.setClientSearch('Гость'); }}>Гость</button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={S.infoKey}>Менеджер:</span>
        <select style={{ ...S.inp, flex: 1, padding: '4px 8px', fontSize: 13 }} value={sale.manager}
          onChange={e => sale.setManager(e.target.value)}>
          {users.map(u => <option key={u.display_name} value={u.display_name}>{u.display_name}</option>)}
        </select>
      </div>
    </div>
  );

  const submitRow = (
    <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
      {sale.err && <div style={{ ...S.err, marginBottom: 6 }}>{sale.err}</div>}
      <button type="button"
        style={{ ...S.saveBtn, width: '100%', padding: '12px', fontSize: 15, background: 'var(--act)', color: 'var(--on-act)', border: 'none', minHeight: 48 }}
        disabled={sale.saving || sale.cart.length === 0 || (sale.payMode === 'full' && !sale.saving && sale.cart.length > 0 && sale.payments[0]?.methodId === '' && sale.payUi === 'single')} onClick={handleSubmit}>
        {sale.saving ? '…' : `Оплатить ${sale.total > 0 ? fmtMoney(sale.total) : ''}`}
      </button>
    </div>
  );

  if (isMobile) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', fontFamily: "'Manrope',system-ui,sans-serif" }}>
        {/* Mobile: catalog or cart fullscreen */}
        <div style={{ flex: 1, overflowY: 'auto', display: isMobileCart ? 'none' : 'flex', flexDirection: 'column' }}>
          {/* Search + back */}
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'center' }}>
            {catalogPath !== null && <button style={S.linkBtn} onClick={() => { setCatalogPath(typeof catalogPath === 'object' ? catalogPath.group : null); setSelected(null); }}>← Назад</button>}
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск…"
              style={{ ...S.inp, flex: 1, fontSize: 16 }} />
          </div>
          {renderCatalogGrid(catalogItems, groupCode, false)}
        </div>
        {isMobileCart && (
          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            {clientManagerRow}
            <CartPanel sale={sale} users={users} role={role} payMethods={payMethods} kassaToken={kassaToken} isMobile={true} />
          </div>
        )}
        {/* Bottom bar */}
        <div style={{ display: 'flex', borderTop: '1px solid var(--border)', background: 'var(--surface)' }}>
          <button style={{ flex: 1, padding: '12px', background: 'none', border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: !isMobileCart ? 'var(--accent)' : 'var(--text-2)' }}
            onClick={() => setMobileView('catalog')}>Каталог</button>
          <button style={{ flex: 1, padding: '12px', background: 'none', border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: isMobileCart ? 'var(--accent)' : 'var(--text-2)' }}
            onClick={() => setMobileView('cart')}>
            Корзина{sale.cart.length > 0 ? ` · ${sale.cart.length} · ${fmtMoney(sale.total)}` : ''}
          </button>
        </div>
        {isMobileCart && submitRow}
      </div>
    );
  }

  // ── Desktop / tablet ──
  return (
    <div style={{ display: 'flex', height: '100vh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      {/* Left: description / client card */}
      {!isTablet && (
        <div style={{ width: leftPct, flexShrink: 0, background: 'var(--surface)', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 6, alignItems: 'center' }}>
            <button style={{ ...S.cancelBtn, fontSize: 12 }} onClick={onCancel}>← Смена</button>
            <Tip id="kassa.sale.legacy">
              <button style={{ ...S.outlineBtn, fontSize: 12 }} onClick={onSwitchLegacy}>Прежний вид</button>
            </Tip>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '10px 0' }}>
            {selected === null ? (
              clientCard ?? <div style={{ padding: '12px', color: 'var(--text-3)', fontSize: 13 }}>Выберите позицию</div>
            ) : selected.type === 'plan' ? (
              <div style={{ padding: '10px 14px' }}>
                {renderPlanDesc(selected.plan)}
                <button style={{ ...S.saveBtn, width: '100%', marginTop: 12, minHeight: 48 }} onClick={() => { sale.addPlan(selected.plan); }}>
                  + Добавить в корзину
                </button>
              </div>
            ) : (
              <div style={{ padding: '10px 14px', fontSize: 13 }}>
                <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>{selected.product.name}</div>
                <div style={{ fontWeight: 700, color: 'var(--accent)', fontSize: 15, marginBottom: 6 }}>{fmtMoney(selected.product.retail_price ?? 0)}</div>
                {selected.product.stock > 0 && <div style={{ color: 'var(--text-2)' }}>Остаток: {selected.product.stock}</div>}
                {selected.product.barcode && <div style={{ color: 'var(--text-2)' }}>Штрихкод: {selected.product.barcode}</div>}
                <button style={{ ...S.saveBtn, width: '100%', marginTop: 12, minHeight: 48 }} onClick={() => { sale.addProduct(selected.product); }}>
                  + Добавить в корзину
                </button>
              </div>
            )}
          </div>
          {/* Deposit special view */}
          {groupCode === 'deposit' && !sale.isGuest && <div style={{ borderTop: '1px solid var(--border)' }}>{depositPanel}</div>}
        </div>
      )}

      {/* Center: catalog */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--surface-2)' }}>
        {/* Toolbar */}
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 8, alignItems: 'center' }}>
          {isTablet && <button style={{ ...S.cancelBtn, fontSize: 12 }} onClick={onCancel}>← Смена</button>}
          {catalogPath !== null && (
            <button style={S.linkBtn} onClick={() => { setCatalogPath(typeof catalogPath === 'object' ? catalogPath.group : null); setSelected(null); }}>
              {inFolder ? `← ${GROUP_LABELS[groupCode ?? ''] ?? ''}` : '← Группы'}
            </button>
          )}
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск позиции…"
            style={{ ...S.inp, flex: 1, maxWidth: 320, fontSize: 14 }} />
          {isTablet && <Tip id="kassa.sale.legacy"><button style={{ ...S.outlineBtn, fontSize: 12 }} onClick={onSwitchLegacy}>Прежний вид</button></Tip>}
        </div>
        {/* Breadcrumb */}
        {catalogPath !== null && (
          <div style={{ padding: '4px 12px', fontSize: 12, color: 'var(--text-3)', borderBottom: '1px solid var(--border)' }}>
            Группы › {GROUP_LABELS[groupCode ?? ''] ?? groupCode}
            {inFolder && ` › ${cards.find(c => c.id === (catalogPath as { folderId: string }).folderId)?.title ?? ''}`}
          </div>
        )}
        <div style={{ flex: 1, overflowY: 'auto', padding: '10px 12px' }}>
          {renderCatalogGrid(catalogItems, groupCode, false)}
          {groupCode === 'deposit' && !sale.isGuest && (
            <div style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', marginTop: 8 }}>{depositPanel}</div>
          )}
        </div>
      </div>

      {/* Right: cart */}
      <div style={{ width: rightPct, flexShrink: 0, background: 'var(--surface)', borderLeft: '1px solid var(--border)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {clientManagerRow}
        <CartPanel sale={sale} users={users} role={role} payMethods={payMethods} kassaToken={kassaToken} isMobile={false} />
        {submitRow}
      </div>
    </div>
  );

  // Helper: render the card grid
  function renderCatalogGrid(
    items: ReturnType<typeof getCatalogItems>,
    currentGroup: string | null,
    _inFolder: boolean,
  ) {
    if (items.length === 0 && catalogPath !== null && groupCode !== 'deposit' && groupCode !== 'bonus') {
      return <div style={{ color: 'var(--text-3)', fontSize: 13, padding: 8 }}>Нет позиций</div>;
    }
    if (groupCode === 'deposit' || groupCode === 'bonus') return null;

    return (
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${isMobile ? 100 : 120}px, 1fr))`, gap: 10 }}>
        {(items as { kind: string; code?: string; card?: KassaCard | null; plan?: Plan; product?: Product; id: string; label: string }[]).map((item, i) => {
          if (item.kind === 'group') {
            const disabled = (item.code === 'bonus' && (role !== 'admin' || sale.isGuest)) ||
              (item.code === 'deposit' && sale.isGuest) ||
              (isSalesMode && item.code !== 'product');
            const col = item.code === 'abonement' ? 'teal' : item.code === 'service' ? 'blue' : item.code === 'product' ? 'orange' : item.code === 'deposit' ? 'green' : 'violet';
            return (
              <Tip key={item.code} id={`kassa.group.${item.code}`}>
                <button
                  onClick={() => !disabled && setCatalogPath(item.code!)}
                  disabled={disabled}
                  style={{ aspectRatio: '1', borderRadius: 12, border: 'none', cursor: disabled ? 'not-allowed' : 'pointer', background: disabled ? 'var(--surface-2)' : (COLOR_VAR[col] ?? 'var(--surface-2)'), color: disabled ? 'var(--text-3)' : 'var(--text)', fontFamily: 'inherit', fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 4, padding: 8 }}>
                  {GROUP_LABELS[item.code!]}
                </button>
              </Tip>
            );
          }
          if (item.kind === 'folder') {
            return (
              <button key={item.id} onClick={() => setCatalogPath({ group: currentGroup!, folderId: item.id })}
                style={{ aspectRatio: '1', borderRadius: 12, border: '2px dashed var(--border)', cursor: 'pointer', background: item.card?.color ? (COLOR_VAR[item.card.color] ?? 'var(--surface-2)') : 'var(--surface-2)', color: 'var(--text)', fontFamily: 'inherit', fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 4, padding: 8 }}>
                📁 {item.label}
              </button>
            );
          }
          // Plan or Product card
          const isSelected = selected !== null && ((selected.type === 'plan' && item.plan?.id === selected.plan.id) || (selected.type === 'product' && item.product?.id === selected.product?.id));
          const col = item.card?.color;
          const price = item.plan ? item.plan.price : (item.product?.retail_price ?? 0);
          const outOfStock = item.product && item.product.stock <= 0;
          const planBuyErr = item.plan ? buyErrors[item.plan.id] : undefined;
          const disabled = !!outOfStock || !!planBuyErr;
          return (
            <div key={i}
              onClick={() => {
                if (disabled) return;
                if (item.plan) setSelected({ type: 'plan', plan: item.plan });
                else if (item.product) setSelected({ type: 'product', product: item.product });
              }}
              style={{ aspectRatio: '1', borderRadius: 12, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border)'}`, cursor: disabled ? 'not-allowed' : 'pointer', background: disabled ? 'var(--surface-2)' : (col ? (COLOR_VAR[col] ?? 'var(--surface)') : 'var(--surface)'), color: disabled ? 'var(--text-3)' : 'var(--text)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, padding: 8, position: 'relative', boxShadow: isSelected ? '0 0 0 2px var(--accent)' : undefined, opacity: disabled ? 0.55 : 1 }}>
              <div style={{ fontSize: 12, fontWeight: 600, textAlign: 'center', lineHeight: 1.3 }}>{item.label}</div>
              <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{fmtMoney(price)}</div>
              {item.product && <div style={{ fontSize: 10, color: 'var(--text-3)' }}>Ост. {item.product.stock}</div>}
              {planBuyErr && <div style={{ fontSize: 10, color: 'var(--danger)', textAlign: 'center' }}>{planBuyErr}</div>}
              {isSelected && (isMobile ? (
                <button style={{ position: 'absolute', bottom: 4, right: 4, background: 'var(--accent)', color: 'var(--surface)', border: 'none', borderRadius: 6, fontSize: 10, padding: '2px 6px', cursor: 'pointer' }}
                  onClick={e => { e.stopPropagation(); if (selected?.type === 'plan' && item.plan) sale.addPlan(item.plan); else if (selected?.type === 'product' && item.product) sale.addProduct(item.product); }}>
                  + Добавить
                </button>
              ) : null)}
            </div>
          );
        })}
      </div>
    );
  }
}

// ── SaleScreenLegacy ───────────────────────────────────────────────────────────

function SaleScreenLegacy({ shift, role, displayName, branchId, payMethods, users, kassaToken, kassaMode, onCancel, onDone, onSwitchNew }: {
  shift: Shift; role: string; displayName: string; branchId: string;
  payMethods: PM[]; users: AppUser[]; kassaToken: string; kassaMode: string;
  onCancel: () => void; onSwitchNew?: () => void;
  onDone: (num: number, receiptHtml: string, saleId: string, clientId: string | null, hasPlan: boolean, payMode: string) => void;
}) {
  const sale = useSale({ shift, branchId, displayName, kassaToken, kassaMode, payMethods, role, onDone });

  const [tab, setTab] = useState<'abonement' | 'service' | 'product' | 'deposit' | 'bonus'>('abonement');
  const [plans, setPlans] = useState<Plan[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<{ code: string; name: string }[]>([]);
  const [planSearch, setPlanSearch] = useState('');
  const [bonusWallet, setBonusWallet] = useState<'bonus' | 'deposit'>('bonus');
  const [bonusDir, setBonusDir] = useState<'in' | 'out'>('in');
  const [bonusAmt, setBonusAmt] = useState('');
  const [bonusReason, setBonusReason] = useState('');
  const [bonusSaving, setBonusSaving] = useState(false);
  const [shiftBalance, setShiftBalance] = useState<{ cash: number; noncash: number } | null>(null);
  const [saleMovements, setSaleMovements] = useState<Movement[]>([]);
  const [leftOpen, setLeftOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth > 1280);
  const [mobileTab, setMobileTab] = useState<'catalog' | 'cart' | 'shift'>('catalog');
  const [winW, setWinW] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1440);
  const [buyErrors, setBuyErrors] = useState<Record<string, string>>({});
  // Load plans, products and device types
  useEffect(() => {
    api('GET', '/kviz/api/crm/plans').then(({ data }) => { if (Array.isArray(data)) setPlans(data); });
    api('GET', '/kviz/api/crm/products').then(({ data }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const list: Product[] = Array.isArray(data) ? data : ((data as any)?.products ?? []);
      setProducts(list.map(p => ({ ...p, stock: (p as any).stock_by_wh?.['0090'] ?? (p.stock ?? 0) })));
    });
    api('GET', '/kviz/api/crm/device-types').then(({ data }) => { if (Array.isArray(data)) setDeviceTypes(data); });
  }, []);

  useEffect(() => {
    api('GET', `/kviz/api/crm/shifts/${shift.id}/balance`, undefined, kassaToken)
      .then(({ data }) => { if (data?.cash !== undefined) setShiftBalance({ cash: Number(data.cash), noncash: Number(data.noncash ?? 0) }); });
    api('GET', `/kviz/api/crm/shifts/${shift.id}/movements`, undefined, kassaToken)
      .then(({ data }) => { if (Array.isArray(data)) setSaleMovements(data); });
  }, [shift.id, kassaToken]);

  useEffect(() => {
    const h = () => setWinW(window.innerWidth);
    window.addEventListener('resize', h);
    return () => window.removeEventListener('resize', h);
  }, []);

  useEffect(() => {
    if (!sale.clientId || plans.length === 0) { setBuyErrors({}); return; }
    api('POST', '/kviz/api/crm/plans/buy-check', { client_id: sale.clientId, checks: plans.map(p => ({ plan_id: p.id, qty: 1 })) }, kassaToken)
      .then(({ ok, data }) => { if (ok && data) setBuyErrors(data as Record<string, string>); else setBuyErrors({}); });
  }, [sale.clientId, plans, kassaToken]);

  async function handleSubmitLegacy() {
    if (sale.clientId) {
      const cartPlans = sale.cart.filter(it => it.type === 'plan') as { plan: Plan }[];
      if (cartPlans.length > 0) {
        const { ok, data } = await api('POST', '/kviz/api/crm/plans/buy-check', { client_id: sale.clientId, checks: cartPlans.map(it => ({ plan_id: it.plan.id, qty: 1 })) }, kassaToken);
        if (ok && data) {
          const errs = data as Record<string, string>;
          const bad = cartPlans.find(it => errs[it.plan.id]);
          if (bad) { sale.setErr(errs[bad.plan.id]); return; }
        }
      }
    }
    sale.submit();
  }

  async function submitBonusOp() {
    if (!sale.clientId) return;
    setBonusSaving(true);
    const { ok, data } = await api('POST', `/kviz/api/crm/clients/${sale.clientId}/balance-ops`, {
      wallet: bonusWallet, direction: bonusDir, amount: Number(bonusAmt), reason: bonusReason,
    }, kassaToken);
    setBonusSaving(false);
    if (!ok) { sale.setErr(data.error || 'Ошибка'); return; }
    setBonusAmt(''); setBonusReason('');
    api('GET', `/kviz/api/crm/clients/${sale.clientId}/balance`).then(({ data: d }) => sale.setBalanceInfo(d));
  }

  const dtNameMap = Object.fromEntries(deviceTypes.map(t => [t.code, t.name]));
  const planSearchLc = planSearch.toLowerCase();
  const activePlans = plans.filter(p => p.is_active && p.kind === (tab === 'abonement' ? 'abonement' : 'service') &&
    (!planSearchLc || p.name.toLowerCase().includes(planSearchLc) || String(p.price).includes(planSearch)));
  const activeProducts = products.filter(p => p.is_active && p.stock > 0);
  const noClient = sale.client === null;
  const showProfileWarn = sale.client !== null && sale.client !== 'guest' && !sale.client.profile_complete;

  const isMobile = winW <= 640;
  const isSalesMode = kassaMode === 'sales';
  const TABS: { key: typeof tab; label: string; disabled: boolean }[] = [
    { key: 'abonement', label: 'Абонементы', disabled: sale.isGuest },
    { key: 'service',   label: 'Услуги',     disabled: sale.isGuest },
    { key: 'product',   label: 'Товары',     disabled: false },
    { key: 'deposit',   label: 'Депозит',    disabled: sale.isGuest },
    ...(!isSalesMode ? [{ key: 'bonus' as typeof tab, label: 'Бонусы', disabled: role !== 'admin' || sale.isGuest || noClient }] : []),
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      {/* Mobile tab bar */}
      {isMobile && (
        <div style={{ display: 'flex', background: 'var(--surface)', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          {(['catalog', 'cart', 'shift'] as const).map(t => (
            <button key={t} type="button"
              style={{ flex: 1, padding: '10px 4px', fontSize: 13, fontWeight: mobileTab === t ? 700 : 400, border: 'none', borderBottom: mobileTab === t ? '2px solid var(--primary)' : '2px solid transparent', background: 'transparent', cursor: 'pointer', color: mobileTab === t ? 'var(--primary)' : 'var(--text-2)', fontFamily: 'inherit' }}
              onClick={() => setMobileTab(t)}>
              {t === 'catalog' ? 'Товары' : t === 'cart' ? 'Корзина' : 'Смена'}
            </button>
          ))}
        </div>
      )}

      <div className="kassa-sale-body" style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* Left: shift panel */}
        {((!isMobile && leftOpen) || (isMobile && mobileTab === 'shift')) && (
          <div style={{ width: isMobile ? '100%' : 240, display: 'flex', flexDirection: 'column', borderRight: isMobile ? 'none' : '1px solid var(--border)', background: 'var(--surface)', overflow: 'hidden', flexShrink: 0 }}>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>Смена #{(shift as any).number ?? (shift.id ?? '').slice(-4)}</div>
              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Открыта: {new Date((shift as any).opened_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</div>
              {(shift as any).opened_by && <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>Кассир: {(shift as any).opened_by}</div>}
              {shiftBalance && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontSize: 13 }}>Нал: <b style={{ color: 'var(--primary)' }}>{fmtMoney(shiftBalance.cash)}</b></div>
                  <div style={{ fontSize: 13 }}>Безнал: <b style={{ color: 'var(--primary)' }}>{fmtMoney(shiftBalance.noncash)}</b></div>
                </div>
              )}
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '8px 14px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 }}>Движения</div>
              {saleMovements.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Нет движений</div>}
              {saleMovements.map(m => (
                <div key={m.id} style={{ marginBottom: 6, fontSize: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: m.type === 'in' ? 'var(--success)' : 'var(--danger)' }}>{m.type === 'in' ? '+' : '−'}{fmtMoney(m.amount)}</span>
                    <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{new Date(m.created_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                  {m.comment && <div style={{ color: 'var(--text-2)', fontSize: 11 }}>{m.comment}</div>}
                </div>
              ))}
            </div>
            <div style={{ padding: '8px 14px', borderTop: '1px solid var(--border)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button style={S.cancelBtn} onClick={onCancel}>← Назад в смену</button>
              {onSwitchNew && <button style={{ ...S.outlineBtn, fontSize: 11 }} onClick={onSwitchNew}>Новый вид</button>}
            </div>
          </div>
        )}

        {/* Collapse toggle (desktop/tablet only) */}
        {!isMobile && (
          <button type="button"
            style={{ width: 20, background: 'var(--surface-2)', border: 'none', borderRight: '1px solid var(--border)', cursor: 'pointer', color: 'var(--text-3)', fontSize: 16, padding: 0, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit' }}
            onClick={() => setLeftOpen(o => !o)}
            title={leftOpen ? 'Скрыть панель смены' : 'Показать панель смены'}>
            {leftOpen ? '‹' : '›'}
          </button>
        )}

        {/* Center: client picker + catalog */}
        {(!isMobile || mobileTab === 'catalog') && (
          <div className="kassa-sale-left" style={{ flex: 1, display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--border)', overflow: 'hidden', minWidth: 0 }}>
            {/* Header */}
            <div style={{ padding: '8px 16px', background: 'var(--surface)', borderBottom: '1px solid var(--border)', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              {!isMobile && <button style={S.cancelBtn} onClick={onCancel}>← Назад</button>}
              <span style={{ fontSize: 14, fontWeight: 700 }}>Новая продажа</span>
              {/* Client picker */}
              <div style={{ position: 'relative', flex: 1, minWidth: 200, maxWidth: 320 }}>
                {sale.client === null || sale.client === 'guest' ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input style={{ ...S.inp, flex: 1, fontSize: 16 }} placeholder="Поиск клиента..." value={sale.clientSearch}
                      onChange={e => { sale.setClientSearch(e.target.value); sale.setClient(null); }}
                    />
                    {sale.client !== 'guest' && <button type="button" style={S.outlineBtn} onClick={() => { sale.setClient('guest'); sale.setClientSearch('Гость'); }}>Гость</button>}
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{sale.client.full_name}</span>
                    <button type="button" style={S.linkBtn} onClick={() => { sale.setClient(null); sale.setClientSearch(''); }}>✕</button>
                  </div>
                )}
                {sale.clientResults.length > 0 && sale.client === null && (
                  <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 12px rgba(0,0,0,.1)', zIndex: 20 }}>
                    {sale.clientResults.map(c => (
                      <div key={c.id} style={{ padding: '7px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--border)' }}
                        onMouseDown={() => { sale.setClient({ id: c.id as string, full_name: c.name, phone: c.phone, profile_complete: false }); sale.setClientSearch(''); }}>
                        {c.name} {c.phone && <span style={{ color: 'var(--text-2)' }}>{c.phone}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {sale.balanceInfo && (
                <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
                  <span style={{ color: 'var(--text-2)' }}>Депозит: <b style={{ color: 'var(--primary)' }}>{fmtMoney(sale.balanceInfo.deposit)}</b></span>
                  <span style={{ color: 'var(--text-2)' }}>Бонусы: <b style={{ color: 'var(--accent)' }}>{sale.balanceInfo.bonus} б</b></span>
                </div>
              )}
              {showProfileWarn && <span style={{ fontSize: 12, color: 'var(--warning)', background: 'var(--warning-soft)', padding: '2px 8px', borderRadius: 4 }}>⚠ Анкета не заполнена</span>}
              <select style={{ ...S.inp, width: 160 }} value={sale.manager} onChange={e => sale.setManager(e.target.value)}>
                <option value="">— Менеджер не выбран —</option>
                {users.map(u => <option key={u.display_name} value={u.display_name}>{u.display_name}</option>)}
              </select>
            </div>
            {/* Tabs */}
            <div style={{ display: 'flex', gap: 4, padding: '8px 12px', background: 'var(--surface)', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', alignItems: 'center' }}>
              {TABS.map(t => (
                <button key={t.key} type="button" disabled={t.disabled}
                  style={{ ...S.tabBtn, ...(tab === t.key ? S.tabBtnActive : {}), opacity: t.disabled ? 0.4 : 1 }}
                  onClick={() => { if (!t.disabled) setTab(t.key); }}>
                  {t.label}
                </button>
              ))}
              {(tab === 'abonement' || tab === 'service') && (
                <input style={{ ...S.inp, marginLeft: 'auto', width: 160 }} placeholder="Поиск…"
                  value={planSearch} onChange={e => setPlanSearch(e.target.value)} />
              )}
            </div>
            {/* Catalog grid */}
            <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: 10, alignContent: 'start' }}>
              {(tab === 'abonement' || tab === 'service') && activePlans.map(p => {
                const zeroPriceBanned = p.price === 0 && !p.is_free_booking;
                const planBuyErr = buyErrors[p.id];
                const planDisabled = zeroPriceBanned || !!planBuyErr;
                return (
                  <div key={p.id} style={{ ...S.catalogCard, marginBottom: 0, opacity: planDisabled ? 0.5 : 1, cursor: planDisabled ? 'not-allowed' : undefined }}
                    onClick={() => { if (!planDisabled && !sale.isGuest && sale.client !== null) sale.addPlan(p); }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{p.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                      {p.validity_days ? `${p.validity_days} дн.` : '∞'} · {p.items.map(i => itemLabel(i, dtNameMap)).join(' · ')}
                    </div>
                    {formatPlanRestriction(p) && <div style={{ fontSize: 11, color: 'var(--warning)', marginTop: 1 }}>{formatPlanRestriction(p)}</div>}
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--primary)', marginTop: 4 }}>{fmtMoney(p.price)}</div>
                    {zeroPriceBanned && <div style={{ fontSize: 11, color: 'var(--danger)', marginTop: 1 }}>Продажа за 0 ₸ запрещена</div>}
                    {planBuyErr && <div style={{ fontSize: 11, color: 'var(--danger)', marginTop: 1 }}>{planBuyErr}</div>}
                    {!planDisabled && (sale.isGuest || sale.client === null) && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Нужен клиент</div>}
                  </div>
                );
              })}
              {tab === 'product' && activeProducts.map(p => (
                <div key={p.id} style={{ ...S.catalogCard, marginBottom: 0, opacity: p.stock <= 0 ? 0.5 : 1 }}
                  onClick={() => { if (p.stock > 0) sale.addProduct(p); }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{p.name}</div>
                  <div style={{ fontSize: 12, color: p.stock <= 0 ? 'var(--danger)' : 'var(--text-2)' }}>На складе: {p.stock}</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--primary)', marginTop: 4 }}>{p.retail_price !== null ? fmtMoney(p.retail_price) : '—'}</div>
                </div>
              ))}
              {tab === 'deposit' && !sale.isGuest && sale.client !== null && (
                <div style={{ ...S.catalogCard, marginBottom: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Пополнение депозита</div>
                  <input style={{ ...S.inp, fontSize: 16 }} type="number" min="1" placeholder="Сумма, ₸"
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        const v = Number((e.target as HTMLInputElement).value);
                        if (v > 0) { sale.addDeposit(v); (e.target as HTMLInputElement).value = ''; }
                      }
                    }}
                  />
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>Нажмите Enter для добавления</div>
                </div>
              )}
              {tab === 'bonus' && role === 'admin' && sale.clientId && (
                <div style={{ ...S.catalogCard, marginBottom: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Бонусы клиента</div>
                  {sale.balanceInfo && <div style={{ fontSize: 13, marginBottom: 8 }}>Остаток: <b>{sale.balanceInfo.bonus} б.</b></div>}
                  <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                    <button type="button" style={{ ...S.tabBtn, ...(bonusWallet === 'bonus' ? S.tabBtnActive : {}) }} onClick={() => setBonusWallet('bonus')}>Бонусы</button>
                    <button type="button" style={{ ...S.tabBtn, ...(bonusWallet === 'deposit' ? S.tabBtnActive : {}) }} onClick={() => setBonusWallet('deposit')}>Депозит</button>
                    <button type="button" style={{ ...S.tabBtn, ...(bonusDir === 'in' ? S.tabBtnActive : {}) }} onClick={() => setBonusDir('in')}>+</button>
                    <button type="button" style={{ ...S.tabBtn, ...(bonusDir === 'out' ? S.tabBtnActive : {}) }} onClick={() => setBonusDir('out')}>−</button>
                  </div>
                  <input style={{ ...S.inp, fontSize: 16 }} type="number" min="1" placeholder="Сумма" value={bonusAmt} onChange={e => setBonusAmt(e.target.value)} />
                  <input style={{ ...S.inp, marginTop: 6, fontSize: 16 }} placeholder="Причина *" value={bonusReason} onChange={e => setBonusReason(e.target.value)} />
                  <button type="button" style={{ ...S.saveBtn, marginTop: 8, width: '100%' }} disabled={bonusSaving || !bonusAmt || !bonusReason} onClick={submitBonusOp}>
                    {bonusSaving ? '…' : 'Сохранить'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {(!isMobile || mobileTab === 'cart') && (
          <div className="kassa-sale-right" style={{ width: isMobile ? '100%' : 460, display: 'flex', flexDirection: 'column', background: 'var(--surface)', overflow: 'hidden', flexShrink: 0 }}>
            <CartPanel sale={sale} users={users} role={role} payMethods={payMethods} kassaToken={kassaToken} isMobile={isMobile} />
            <div className="kassa-sale-submit" style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
              <button type="button"
                style={{ ...S.saveBtn, width: '100%', padding: '12px', fontSize: 15, background: 'var(--act)', color: 'var(--on-act)', border: 'none' }}
                disabled={sale.saving || sale.cart.length === 0} onClick={handleSubmitLegacy}>
                {sale.saving ? '…' : sale.payMode === 'full'
                  ? `Оплатить${sale.total > 0 ? ' · ' + fmtMoney(sale.total) : ''}`
                  : sale.payMode === 'prepay'
                    ? `Предоплата · ${fmtMoney(sale.paidTotal || 0)}`
                    : `Оформить рассрочку · ${fmtMoney(sale.total)} на ${sale.installmentMonths} мес.`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── RefundExecuteModal ─────────────────────────────────────────────────────────

interface RqFull {
  id: string; number: number; status: string; reason: string;
  approved_amount: number | null; calc_amount: number; paid_amount: number;
  payments_plan: Record<string, unknown>[] | null;
  created_by_name: string; created_at: string;
  decided_by_name: string | null; decision_comment: string | null;
  minus_allowed_at: string | null; minus_allowed_by_name: string | null;
  rko_printed_at: string | null; rko_printed_by_name: string | null;
  statement_printed_at: string | null; statement_printed_by_name: string | null;
  receipt_printed_at: string | null; receipt_printed_by_name: string | null;
  crm_clients: { full_name: string; phone: string; iin?: string | null; address?: string | null } | null;
  crm_sales: { number: number; created_at: string } | null;
  crm_sale_items: { name: string } | null;
}

function RefundExecuteModal({ rqId, onClose, onDone }: { rqId: string; onClose: () => void; onDone: () => void }) {
  const canPost    = useCan('kassa.refunds', 'post') || usePerm('kassa.refunds', 'post');
  const canNeg     = useCan('kassa.refund_negative', 'edit') || usePerm('kassa.refund_negative', 'edit');
  const [rq, setRq]       = useState<RqFull | null>(null);
  const [executing, setExecuting] = useState(false);
  const [done, setDone]   = useState(false);
  const [cashNegErr, setCashNegErr] = useState<{ have: number; need: number } | null>(null);
  const printFrame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    api('GET', `/kviz/api/crm/refund-requests/${rqId}`).then(({ data }) => { if (data?.id) setRq(data as RqFull); });
  }, [rqId]);

  async function printDoc(doc: 'rko' | 'statement' | 'receipt') {
    const r = await fetch(`/kviz/api/crm/refund-requests/${rqId}/print/${doc}`, { credentials: 'include' });
    if (!r.ok) { const d = await r.json().catch(() => ({})); toast.error(d.error || 'Ошибка печати'); return; }
    const html = await r.text();
    if (printFrame.current) {
      printFrame.current.srcdoc = html;
      printFrame.current.onload = () => {
        printFrame.current?.contentWindow?.print();
        // Reload rq to get updated printed_at
        setTimeout(() => api('GET', `/kviz/api/crm/refund-requests/${rqId}`).then(({ data }) => { if (data?.id) setRq(data as RqFull); }), 500);
      };
    }
  }

  async function execute(allowNegative = false) {
    setExecuting(true); setCashNegErr(null);
    const body: Record<string, unknown> = {};
    if (allowNegative) body.allow_negative = true;
    const { ok, data } = await api('POST', `/kviz/api/crm/refund-requests/${rqId}/execute`, body);
    setExecuting(false);
    if (!ok) {
      if (data.code === 'CASH_NEGATIVE') { setCashNegErr({ have: Number(data.have), need: Number(data.need) }); return; }
      toast.error(data.error || 'Ошибка при проведении'); return;
    }
    setDone(true); onDone();
  }

  const amount = rq ? Math.round(Number(rq.approved_amount ?? rq.calc_amount)) : 0;
  const rkoOk = !!(rq?.rko_printed_at);
  const rcpOk = !!(rq?.receipt_printed_at);
  // ТЗ 194: statement no longer required before execute
  const allPrinted = rkoOk && rcpOk;

  const fmtPrintedAt = (at: string | null, by: string | null) => at
    ? `✓ ${new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}${by ? `, ${by}` : ''}`
    : null;

  const btnPrint = (label: string, doc: 'rko' | 'statement' | 'receipt', printed: boolean, printedAt: string | null, printedBy: string | null) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
      <button onClick={() => printDoc(doc)}
        style={{ padding: '8px 10px', borderRadius: 8, border: `1.5px solid ${printed ? 'var(--success)' : 'var(--border)'}`, background: printed ? '#d1fae5' : 'var(--surface-2)', color: printed ? '#065F46' : 'var(--text)', fontWeight: 600, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
        {label}
      </button>
      {printed && <div style={{ fontSize: 10, color: 'var(--text-2)', textAlign: 'center' }}>{fmtPrintedAt(printedAt, printedBy)}</div>}
    </div>
  );

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: '100%', maxWidth: 480, maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,.3)' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, fontWeight: 700, fontSize: 16 }}>Проведение возврата</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1 }}>×</button>
        </div>
        {!rq && <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>}
        {rq && (
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px' }}>
              <div><span style={{ color: 'var(--text-2)' }}>Заявка</span><div style={{ fontWeight: 600 }}>#{rq.number}</div></div>
              <div><span style={{ color: 'var(--text-2)' }}>Сумма</span><div style={{ fontWeight: 700, fontSize: 15, color: 'var(--danger)' }}>{fmtMoney(amount)}</div></div>
              <div><span style={{ color: 'var(--text-2)' }}>Клиент</span><div>{rq.crm_clients?.full_name ?? '—'}</div></div>
              <div><span style={{ color: 'var(--text-2)' }}>Телефон</span><div>{rq.crm_clients?.phone ?? '—'}</div></div>
              <div><span style={{ color: 'var(--text-2)' }}>Абонемент</span><div>{rq.crm_sale_items?.name ?? '—'}</div></div>
              <div><span style={{ color: 'var(--text-2)' }}>Продажа</span><div>{rq.crm_sales ? `#${rq.crm_sales.number}` : '—'}</div></div>
              <div style={{ gridColumn: '1/-1' }}><span style={{ color: 'var(--text-2)' }}>Причина</span><div>{rq.reason}</div></div>
              <div><span style={{ color: 'var(--text-2)' }}>Согласовал</span><div>{rq.decided_by_name ?? '—'}</div></div>
              {rq.minus_allowed_by_name && <div><span style={{ color: 'var(--text-2)' }}>Возврат в минус</span><div>✓ {rq.minus_allowed_by_name}</div></div>}
            </div>

            {!done && (
              <>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8, fontWeight: 600 }}>1. НАПЕЧАТАЙТЕ ДОКУМЕНТЫ</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {btnPrint('РКО', 'rko', rkoOk, rq.rko_printed_at, rq.rko_printed_by_name)}
                    {btnPrint('Возвратный чек', 'receipt', rcpOk, rq.receipt_printed_at, rq.receipt_printed_by_name)}
                  </div>
                </div>

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8, fontWeight: 600 }}>2. ПРОВЕДИТЕ ВОЗВРАТ</div>
                  {!allPrinted && (
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>
                      Осталось напечатать: {[!rkoOk && 'РКО', !rcpOk && 'возвратный чек'].filter(Boolean).join(', ')}
                    </div>
                  )}
                  {cashNegErr && (
                    <div style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 8, padding: '10px 12px', marginBottom: 8 }}>
                      <div style={{ fontWeight: 600, color: 'var(--status-bad-text)', marginBottom: 6, fontSize: 13 }}>
                        В кассе {fmtMoney(cashNegErr.have)}, нужно {fmtMoney(cashNegErr.need)}.
                      </div>
                      {canNeg && <button onClick={() => execute(true)} style={{ padding: '6px 14px', background: 'var(--danger)', color: '#fff', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>Провести в минус</button>}
                    </div>
                  )}
                  {canPost && (
                    <button onClick={() => execute()} disabled={!allPrinted || executing}
                      title={!allPrinted ? `Напечатайте все документы перед проведением` : ''}
                      style={{ width: '100%', padding: '10px', borderRadius: 9, border: 'none', background: allPrinted && !executing ? 'var(--success)' : 'var(--border)', color: allPrinted && !executing ? '#fff' : 'var(--text-2)', fontWeight: 700, fontSize: 14, cursor: allPrinted && !executing ? 'pointer' : 'not-allowed', fontFamily: 'inherit', transition: 'background .2s' }}>
                      {executing ? 'Проводим…' : 'Провести'}
                    </button>
                  )}
                </div>
              </>
            )}

            {done && (
              <div style={{ background: 'var(--success-soft)', borderRadius: 10, padding: '12px 16px', textAlign: 'center' }}>
                <div style={{ fontWeight: 700, color: 'var(--status-ok-text)', fontSize: 15, marginBottom: 8 }}>Возврат проведён</div>
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>Повторная печать документов:</div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {btnPrint('РКО', 'rko', true, rq.rko_printed_at, rq.rko_printed_by_name)}
                  {btnPrint('Возвратный чек', 'receipt', true, rq.receipt_printed_at, rq.receipt_printed_by_name)}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <iframe ref={printFrame} style={{ display: 'none' }} title="refund-print" />
    </div>
  );
}

// ── TopupModal ────────────────────────────────────────────────────────────────

function TopupModal({ sale, kassaToken, payMethods, shiftId, onClose, onDone }: {
  sale: SaleRow; kassaToken: string; payMethods: PM[]; shiftId: string;
  onClose: () => void; onDone: () => void;
}) {
  const [payments, setPayments] = useState<PayEntry[]>([{ methodId: '', amount: '' }]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const debt = Number(sale.debt_amount ?? 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setSaving(true);
    const pays = payments.filter(p => p.methodId && Number(p.amount) > 0).map(p => ({ method_id: p.methodId, amount: Number(p.amount) }));
    if (!pays.length) { setErr('Укажите сумму и способ оплаты'); setSaving(false); return; }
    const { ok, data } = await api('POST', '/kviz/api/crm/sale-pay', {
      shift_id: shiftId, sale_id: sale.id, client_id: sale.client_id, payments: pays,
    }, kassaToken);
    setSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    onDone();
  }

  return (
    <div style={S.overlay}>
      <form style={{ ...S.modal, maxWidth: 400 }} onSubmit={submit}>
        <h3 style={S.modalTitle}>Доплата · Продажа #{sale.number}</h3>
        <div style={{ fontSize: 13, marginBottom: 12 }}>
          Итого: <b>{fmtMoney(sale.total)}</b> · Оплачено: <b>{fmtMoney(Number(sale.paid_amount ?? 0))}</b> · Долг: <b style={{ color: 'var(--warning)' }}>{fmtMoney(debt)}</b>
        </div>
        {payments.map((p, i) => (
          <div key={i} style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            <select style={{ ...S.inp, flex: 2 }} value={p.methodId} onChange={e => setPayments(ps => ps.map((x, j) => j === i ? { ...x, methodId: e.target.value } : x))}>
              <option value="">— способ —</option>
              {payMethods.filter(m => m.is_active).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <input style={{ ...S.inp, flex: 1 }} type="number" min="0" max={debt} placeholder="₸" value={p.amount}
              onChange={e => setPayments(ps => ps.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} />
            {payments.length > 1 && <button type="button" style={S.removeBtn} onClick={() => setPayments(ps => ps.filter((_, j) => j !== i))}>✕</button>}
          </div>
        ))}
        <button type="button" style={S.linkBtn} onClick={() => setPayments(ps => [...ps, { methodId: '', amount: '' }])}>+ ещё</button>
        {err && <div style={{ ...S.err, marginTop: 8 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button type="submit" style={{ ...S.saveBtn, flex: 1 }} disabled={saving}>{saving ? '…' : 'Принять'}</button>
          <button type="button" style={S.cancelBtn} onClick={onClose}>Отмена</button>
        </div>
      </form>
    </div>
  );
}

// ── ShiftOpen ──────────────────────────────────────────────────────────────────

type ShiftOpRow =
  | { kind: 'sale'; ts: string; data: SaleRow }
  | { kind: 'payment'; ts: string; data: ShiftPayment }
  | { kind: 'movement'; ts: string; data: Movement }
  | { kind: 'refund'; ts: string; data: Record<string, unknown> };

function shiftOpLabel(op: ShiftOpRow): string {
  if (op.kind === 'sale') return 'Продажа';
  if (op.kind === 'payment') return op.data.kind === 'topup' ? 'Доплата' : 'Рассрочка';
  if (op.kind === 'movement') return op.data.type === 'in' ? (op.data.source === 'refund' ? 'Возврат нал' : 'Внесение') : 'Изъятие';
  return 'Возврат ⚡';
}
function shiftOpAmount(op: ShiftOpRow): number {
  if (op.kind === 'sale') return op.data.total;
  if (op.kind === 'payment') return op.data.amount;
  if (op.kind === 'movement') return op.data.amount;
  return Number(op.data.approved_amount ?? op.data.calc_amount ?? 0);
}
function shiftOpClient(op: ShiftOpRow): string {
  if (op.kind === 'sale') return op.data.client_name ?? '—';
  if (op.kind === 'payment') return op.data.crm_sales?.crm_clients?.full_name ?? '—';
  if (op.kind === 'refund') { const cl = op.data.crm_clients as Record<string, unknown> | null; return cl ? String(cl.full_name) : '—'; }
  return '—';
}
function shiftOpWhat(op: ShiftOpRow): string {
  if (op.kind === 'sale') return `#${op.data.number}`;
  if (op.kind === 'payment') return `Пр.#${op.data.crm_sales?.number ?? '?'}`;
  if (op.kind === 'movement') return op.data.comment || '—';
  return `Заявка #${String(op.data.number ?? '?')}`;
}
function shiftOpCashier(op: ShiftOpRow): string {
  if (op.kind === 'sale') return op.data.cashier;
  if (op.kind === 'payment') return op.data.created_by;
  if (op.kind === 'movement') return op.data.created_by;
  return String(op.data.created_by_name ?? '—');
}

function ShiftOpen({ shift, role, displayName, payMethods, users, kassaToken, kassaMode, onClosed, onNewSale }: {
  shift: Shift; role: string; displayName: string;
  payMethods: PM[]; users: AppUser[]; kassaToken: string; kassaMode: string;
  onClosed: () => void; onNewSale: () => void;
}) {
  const [movements, setMovements] = useState<Movement[]>([]);
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [shiftPayments, setShiftPayments] = useState<ShiftPayment[]>([]);
  const [approvedRequests, setApprovedRequests] = useState<Record<string, unknown>[]>([]);
  const [shiftNow, setShiftNow] = useState<{ cash: number; noncash: number } | null>(null);
  const [showClose, setShowClose] = useState(false);
  const [cashDocKind, setCashDocKind] = useState<'rko' | 'pko' | null>(null);
  const [refundModalId, setRefundModalId] = useState<string | null>(null);
  const [topupSale, setTopupSale] = useState<SaleRow | null>(null);
  const [openSaleId, setOpenSaleId] = useState<string | null>(null);
  const [opsSearch, setOpsSearch] = useState('');
  const [opsFilter, setOpsFilter] = useState('all');
  const [winW, setWinW] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1440);
  const canRko = useCan('finance.rko', 'create') || usePerm('finance.rko', 'edit');
  const canPko = useCan('finance.pko', 'create') || usePerm('finance.pko', 'edit');
  const canCloseShift = useCan('kassa.shift_open_close', 'create') || usePerm('kassa.shift', 'edit');
  const canTopup = useCan('kassa.sale_topup', 'edit') || usePerm('kassa.sale', 'edit');
  const canCloseOverride = usePerm('kassa.shift_close_override', 'edit');
  const canSafe = useCan('kassa.safe', 'view') || usePerm('kassa.safe', 'view');
  const [safeBalance, setSafeBalance] = useState<number | null>(null);

  interface CloseGuardData { enabled: boolean; can_override: boolean; refunds: { id: string; client_name: string; amount: number }[]; bookings: { id: string; group_id: string; starts_at: string; client_name: string; device_type_code: string }[] }
  const [closeGuardData, setCloseGuardData] = useState<CloseGuardData | null>(null);
  const [closeGuardBusy, setCloseGuardBusy] = useState(false);
  const [overrideComment, setOverrideComment] = useState('');

  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  async function handleCloseShiftClick() {
    setCloseGuardBusy(true);
    const { ok, data } = await api('GET', `/kviz/api/crm/shifts/${shift.id}/close-check`, undefined, kassaToken);
    setCloseGuardBusy(false);
    if (!ok) { setShowClose(true); return; }
    const d = data as CloseGuardData;
    if (!d.enabled || (d.refunds.length === 0 && d.bookings.length === 0)) {
      setShowClose(true);
    } else {
      setCloseGuardData(d);
      setOverrideComment('');
    }
  }

  const historyReceiptRef = useRef<HTMLIFrameElement>(null);
  const isSalesMode = kassaMode === 'sales';

  const load = useCallback(() => {
    if (!isSalesMode) {
      api('GET', `/kviz/api/crm/shifts/${shift.id}/movements`, undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setMovements(data); });
      api('GET', `/kviz/api/crm/shifts/${shift.id}/sales`, undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setSales(data); });
      api('GET', `/kviz/api/crm/shifts/${shift.id}/payments`, undefined, kassaToken).then(({ data }) => { if (Array.isArray(data)) setShiftPayments(data); });
    }
    api('GET', `/kviz/api/crm/shifts/${shift.id}/balance`, undefined, kassaToken).then(({ data }) => {
      if (data?.cash !== undefined) setShiftNow({ cash: Number(data.cash), noncash: Number(data.noncash ?? 0) });
    });
    api('GET', '/kviz/api/crm/refund-requests?status=approved&limit=20').then(({ data }) => { if (Array.isArray(data)) setApprovedRequests(data); });
    if (canSafe) {
      api('GET', '/kviz/api/finance/safe').then(({ data }) => { if (data?.balance !== undefined) setSafeBalance(Number(data.balance)); });
    }
  }, [shift.id, kassaToken, isSalesMode, canSafe]);

  useEffect(() => { load(); }, [load]);

  // Unified ops list (sorted newest first)
  const allOps: ShiftOpRow[] = [
    ...sales.map(s => ({ kind: 'sale' as const, ts: s.created_at, data: s })),
    ...shiftPayments.map(p => ({ kind: 'payment' as const, ts: p.paid_at, data: p })),
    ...movements.map(m => ({ kind: 'movement' as const, ts: m.created_at, data: m })),
    ...approvedRequests.map(r => ({ kind: 'refund' as const, ts: String(r.created_at ?? ''), data: r })),
  ].sort((a, b) => b.ts.localeCompare(a.ts));

  const filteredOps = allOps.filter(op => {
    if (opsFilter !== 'all' && op.kind !== opsFilter) return false;
    if (!opsSearch) return true;
    const q = opsSearch.toLowerCase();
    return shiftOpClient(op).toLowerCase().includes(q) ||
      shiftOpWhat(op).toLowerCase().includes(q) ||
      shiftOpCashier(op).toLowerCase().includes(q);
  });

  const movIn = movements.filter(m => m.type === 'in').reduce((s, m) => s + m.amount, 0);
  const movOut = movements.filter(m => m.type === 'out').reduce((s, m) => s + m.amount, 0);

  function handleOpDblClick(op: ShiftOpRow) {
    if (op.kind === 'sale') { setOpenSaleId(op.data.id); return; }
    if (op.kind === 'payment') {
      const s = sales.find(x => x.id === op.data.sale_id);
      if (s && canTopup && Number(s.debt_amount) > 0) setTopupSale(s);
      else if (s) setOpenSaleId(s.id);
      return;
    }
    if (op.kind === 'refund') { setRefundModalId(String(op.data.id)); return; }
  }

  async function printSaleReceipt(sale: SaleRow) {
    if (!historyReceiptRef.current) return;
    const { data } = await api('GET', `/kviz/api/crm/sales/${sale.id}`, undefined, kassaToken);
    if (!data?.crm_sale_items) return;
    const full = data as SaleFull;
    const typeLabel: Record<string, string> = { plan: 'Абонемент', product: 'Товар', deposit: 'Депозит' };
    const html = receiptHtml({
      number: full.number, date: full.created_at, cashier: full.cashier, manager: full.manager,
      items: full.crm_sale_items.map(it => ({ label: typeLabel[it.item_type] ?? it.item_type, amount: it.amount })),
      payments: full.crm_sale_payments.map(p => ({
        methodName: payMethods.find(m => String(m.id) === String(p.payment_method_id))?.name ?? 'Оплата',
        amount: p.amount,
      })),
      total: full.total,
    });
    historyReceiptRef.current.srcdoc = html;
    historyReceiptRef.current.onload = () => historyReceiptRef.current?.contentWindow?.print();
  }

  const isMobile = winW < 1024;
  const bigBtn: React.CSSProperties = { minHeight: 48, fontSize: 14, fontWeight: 600, borderRadius: 10, border: 'none', cursor: 'pointer', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit' };

  return (
    <div className="kassa-shift-open" style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', minHeight: '100vh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>

      {/* Left panel: shift info + action buttons */}
      <div className="kassa-shift-sidebar" style={{
        width: isMobile ? '100%' : '30%', maxWidth: isMobile ? undefined : 400, flexShrink: 0,
        background: 'var(--surface)', borderRight: isMobile ? 'none' : '1px solid var(--border)',
        borderBottom: isMobile ? '1px solid var(--border)' : 'none',
        padding: isMobile ? '10px 14px' : '20px 20px',
        display: 'flex', flexDirection: isMobile ? 'row' : 'column',
        gap: isMobile ? 10 : 0, alignItems: isMobile ? 'flex-start' : 'stretch',
        overflowX: isMobile ? 'auto' : 'hidden', overflowY: isMobile ? 'hidden' : 'auto',
      }}>
        {/* Shift info */}
        <div style={{ flex: isMobile ? 1 : undefined }}>
          <div style={{ fontWeight: 800, fontSize: isMobile ? 14 : 17, color: 'var(--accent)', marginBottom: isMobile ? 2 : 6 }}>
            Смена №{shift.number}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: isMobile ? 0 : 4 }}>
            {shift.opened_by} · {fmtDT(shift.opened_at)}
          </div>
          {!isMobile && shiftNow !== null && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12, marginBottom: 4 }}>
              <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '8px 12px', flex: 1, minWidth: 90 }}>
                <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>Наличные</div>
                <div style={{ fontWeight: 700 }}>{fmtMoney(shiftNow.cash)}</div>
              </div>
              <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '8px 12px', flex: 1, minWidth: 90 }}>
                <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>Безнал</div>
                <div style={{ fontWeight: 700 }}>{fmtMoney(shiftNow.noncash)}</div>
              </div>
              {canSafe && safeBalance !== null && (
                <Tip id="kassa.safe">
                  <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '8px 12px', flex: 1, minWidth: 90 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>Сейф</div>
                    <div style={{ fontWeight: 700 }}>{fmtMoney(safeBalance)}</div>
                  </div>
                </Tip>
              )}
            </div>
          )}
          {!isMobile && !isSalesMode && (movIn > 0 || movOut > 0) && (
            <div style={{ display: 'flex', gap: 10, fontSize: 12, marginTop: 6, marginBottom: 2 }}>
              {movIn > 0 && <span style={{ color: 'var(--success)' }}>+{fmtMoney(movIn)}</span>}
              {movOut > 0 && <span style={{ color: 'var(--danger)' }}>−{fmtMoney(movOut)}</span>}
            </div>
          )}
        </div>

        {/* Action buttons */}
        {isMobile ? (
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button style={{ ...bigBtn, minWidth: 120, flex: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13 }} onClick={onNewSale}>+ Продажа</button>
            {canCloseShift && (
              <Tip id="kassa.shift.close">
                <button style={{ ...bigBtn, minWidth: 100, flex: 'none', background: 'var(--danger-soft)', color: 'var(--danger)', border: '1px solid var(--danger)', fontSize: 13 }} disabled={closeGuardBusy} onClick={handleCloseShiftClick}>
                  {closeGuardBusy ? '…' : 'Закрыть'}
                </button>
              </Tip>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 20 }}>
            <button style={{ ...bigBtn, background: 'var(--accent)', color: '#fff' }} onClick={onNewSale}>+ Новая продажа</button>
            {!isSalesMode && canPko && (
              <Tip id="finance.pko">
                <button style={{ ...bigBtn, background: 'var(--surface-2)', color: 'var(--text)' }} onClick={() => setCashDocKind('pko')}>+ Внести</button>
              </Tip>
            )}
            {!isSalesMode && canRko && (
              <Tip id="finance.rko">
                <button style={{ ...bigBtn, background: 'var(--surface-2)', color: 'var(--text)' }} onClick={() => setCashDocKind('rko')}>− Изъять</button>
              </Tip>
            )}
            {!isSalesMode && canSafe && canRko && (
              <Tip id="kassa.safe.incasso">
                <button style={{ ...bigBtn, background: 'var(--surface-2)', color: 'var(--text)' }} onClick={() => setCashDocKind('rko')}>Инкассация →</button>
              </Tip>
            )}
            {!isSalesMode && canSafe && canPko && (
              <Tip id="kassa.safe.from">
                <button style={{ ...bigBtn, background: 'var(--surface-2)', color: 'var(--text)' }} onClick={() => setCashDocKind('pko')}>← Из сейфа</button>
              </Tip>
            )}
            {canCloseShift && (
              <Tip id="kassa.shift.close">
                <button style={{ ...bigBtn, background: 'var(--danger-soft)', color: 'var(--danger)', border: '1px solid var(--danger)' }} disabled={closeGuardBusy} onClick={handleCloseShiftClick}>
                  {closeGuardBusy ? '…' : 'Закрыть смену'}
                </button>
              </Tip>
            )}
          </div>
        )}
      </div>

      {/* Right panel: unified ops table */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
        {/* Search + filter toolbar */}
        <div style={{ display: 'flex', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--border)', background: 'var(--surface)', flexWrap: 'wrap' }}>
          <input
            value={opsSearch} onChange={e => setOpsSearch(e.target.value)}
            placeholder="Поиск по клиенту, кассиру..."
            style={{ flex: 1, minWidth: 160, padding: '7px 12px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}
          />
          <select value={opsFilter} onChange={e => setOpsFilter(e.target.value)}
            style={{ padding: '7px 12px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}>
            <option value="all">Все виды</option>
            <option value="sale">Продажи</option>
            <option value="payment">Платежи</option>
            <option value="movement">Движения</option>
            <option value="refund">Возвраты</option>
          </select>
        </div>
        {/* Table */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {filteredOps.length === 0 && (
            <div style={{ padding: 24, color: 'var(--text-3)', textAlign: 'center', fontSize: 13 }}>Нет операций</div>
          )}
          {filteredOps.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--surface)', borderBottom: '2px solid var(--border)' }}>
                  {['Время', 'Вид', 'Клиент', 'Что', 'Способ', 'Сумма', 'Кассир'].map(h => (
                    <th key={h} style={{ padding: '8px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--surface)', zIndex: 1 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredOps.map((op, i) => {
                  const label = shiftOpLabel(op);
                  const amount = shiftOpAmount(op);
                  const isRefund = op.kind === 'refund';
                  const isMovOut = op.kind === 'movement' && op.data.type === 'out';
                  const isMovIn = op.kind === 'movement' && op.data.type === 'in';
                  const amtColor = isMovOut ? 'var(--danger)' : isMovIn ? 'var(--success)' : 'var(--text)';
                  const pmStr = op.kind === 'sale'
                    ? op.data.crm_sale_payments.map(p => payMethods.find(m => String(m.id) === String(p.payment_method_id))?.name ?? '').filter(Boolean).join(', ')
                    : '—';
                  const debt = op.kind === 'sale' && Number(op.data.debt_amount) > 0;
                  const canDblClick = op.kind !== 'movement';
                  return (
                    <tr key={i}
                      title={canDblClick ? 'Двойной клик — открыть документ' : undefined}
                      style={{ borderBottom: '1px solid var(--border)', cursor: canDblClick ? 'pointer' : 'default', background: i % 2 === 0 ? 'transparent' : 'var(--surface-2)' }}
                      onDoubleClick={() => handleOpDblClick(op)}>
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap', color: 'var(--text-2)' }}>{fmtDT(op.ts)}</td>
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                        <span style={{ padding: '2px 7px', borderRadius: 5, fontSize: 11, fontWeight: 600, background: isRefund ? 'var(--warning-soft)' : 'var(--surface-2)', color: isRefund ? 'var(--warning)' : 'var(--text-2)' }}>{label}</span>
                      </td>
                      <td style={{ padding: '8px 10px', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shiftOpClient(op)}</td>
                      <td style={{ padding: '8px 10px', color: 'var(--text-2)' }}>
                        {shiftOpWhat(op)}
                        {debt && <span style={{ marginLeft: 5, fontSize: 11, background: 'var(--warning-soft)', color: 'var(--warning)', padding: '1px 5px', borderRadius: 4 }}>Долг</span>}
                      </td>
                      <td style={{ padding: '8px 10px', color: 'var(--text-3)', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pmStr}</td>
                      <td style={{ padding: '8px 10px', fontWeight: 700, color: amtColor, whiteSpace: 'nowrap' }}>{fmtMoney(amount)}</td>
                      <td style={{ padding: '8px 10px', color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{shiftOpCashier(op)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Modals */}
      {cashDocKind && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}
          onClick={e => { if (e.target === e.currentTarget) { setCashDocKind(null); load(); } }}>
          <div style={{ width: '100%', maxWidth: 520, height: '100%', background: 'var(--surface)', display: 'flex', flexDirection: 'column', boxShadow: '-4px 0 24px rgba(0,0,0,.2)' }}>
            <CashDocsJournal kind={cashDocKind} />
          </div>
        </div>
      )}
      {showClose && <CloseShiftWithDoc shift={shift} kassaToken={kassaToken} onDone={() => { setShowClose(false); onClosed(); }} onClose={() => setShowClose(false)} />}
      {closeGuardData && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 20, width: '100%', maxWidth: 480, boxShadow: '0 20px 60px rgba(0,0,0,.2)', fontFamily: "'Manrope',system-ui,sans-serif", maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box' as const }}>
            <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 14 }}>⚠️ Не закрыть смену</div>
            {closeGuardData.refunds.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>ОЖИДАЮТ ВОЗВРАТ ({closeGuardData.refunds.length})</div>
                {closeGuardData.refunds.map(r => (
                  <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, marginBottom: 5, fontSize: 13 }}>
                    <span>{r.client_name}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, color: 'var(--danger)' }}>{r.amount.toLocaleString('ru')} ₸</span>
                      <button style={{ padding: '3px 8px', border: '1px solid var(--border)', borderRadius: 5, fontSize: 11, background: 'var(--surface)', cursor: 'pointer' }}
                        onClick={() => window.parent?.postMessage({ type: 'open-tab', tab: 'bp' }, location.origin)}>Открыть</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {closeGuardData.bookings.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>ЗАПИСИ БЕЗ СТАТУСА ({closeGuardData.bookings.length})</div>
                {closeGuardData.bookings.map(b => {
                  const timeStr = new Date(b.starts_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
                  return (
                    <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, marginBottom: 5, fontSize: 13 }}>
                      <div>
                        <div style={{ fontWeight: 600 }}>{b.client_name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{timeStr} · {b.device_type_code}</div>
                      </div>
                      <button style={{ padding: '3px 8px', border: '1px solid var(--border)', borderRadius: 5, fontSize: 11, background: 'var(--surface)', cursor: 'pointer' }}
                        onClick={() => window.parent?.postMessage({ type: 'open-tab', tab: 'schedule' }, location.origin)}>Открыть</button>
                    </div>
                  );
                })}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' as const, alignItems: 'center' }}>
              <button style={{ padding: '7px 14px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', fontSize: 13, cursor: 'pointer' }} onClick={async () => {
                const { ok, data } = await api('GET', `/kviz/api/crm/shifts/${shift.id}/close-check`, undefined, kassaToken);
                if (ok) setCloseGuardData(data as CloseGuardData);
              }}>Обновить список</button>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }}>
                <button style={{ padding: '7px 14px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', fontSize: 13, cursor: 'pointer' }} onClick={() => setCloseGuardData(null)}>Отмена</button>
                {(canCloseOverride || closeGuardData.can_override) && (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input value={overrideComment} onChange={e => setOverrideComment(e.target.value)} placeholder="Комментарий (мин. 5 симв.)" style={{ padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12, width: 200 }} />
                    <button disabled={overrideComment.trim().length < 5}
                      style={{ padding: '7px 14px', border: 'none', borderRadius: 7, background: overrideComment.trim().length >= 5 ? 'var(--danger)' : 'var(--text-3)', color: 'var(--surface)', fontSize: 13, fontWeight: 700, cursor: overrideComment.trim().length >= 5 ? 'pointer' : 'default' }}
                      onClick={() => { setCloseGuardData(null); setShowClose(true); }}>
                      Закрыть без проверки
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {refundModalId && <RefundExecuteModal rqId={refundModalId} onClose={() => setRefundModalId(null)} onDone={() => { setRefundModalId(null); load(); }} />}
      {topupSale && <TopupModal sale={topupSale} kassaToken={kassaToken} payMethods={payMethods} shiftId={shift.id} onClose={() => setTopupSale(null)} onDone={() => { setTopupSale(null); load(); }} />}
      {openSaleId && <SaleViewModal id={openSaleId} onClose={() => setOpenSaleId(null)} />}
      <iframe ref={historyReceiptRef} style={{ display: 'none' }} title="receipt" />
    </div>
  );
}

// ── ShiftClosed ────────────────────────────────────────────────────────────────

interface LastClosed { counted_cash: number; number: number; closed_at: string }

function ShiftClosed({ kassaToken, lastClosed, onOpened }: { kassaToken: string; lastClosed: LastClosed | null; onOpened: () => void }) {
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const canOpenShift = useCan('kassa.shift_open_close', 'create') || usePerm('kassa.shift', 'edit');

  async function openShift() {
    setErr(''); setSaving(true);
    const { ok, data } = await api('POST', '/kviz/api/crm/shifts', {}, kassaToken);
    setSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    onOpened();
  }

  return (
    <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, border: '1px solid var(--border)', padding: '32px 40px', textAlign: 'center', maxWidth: 360 }}>
        <div style={{ fontSize: 40, marginBottom: 12 }}>🔒</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Смена закрыта</h2>
        <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 20px' }}>Откройте смену, чтобы начать работу с кассой</p>
        {lastClosed && (
          <div style={{ marginBottom: 16, padding: '10px 14px', background: 'var(--surface-2)', borderRadius: 10, fontSize: 13, color: 'var(--text-2)', textAlign: 'left' }}>
            Остаток на начало: <strong style={{ color: 'var(--text)' }}>{lastClosed.counted_cash.toLocaleString('ru-RU')} ₸</strong>
            {` — с закрытия смены №${lastClosed.number} от ${new Date(lastClosed.closed_at).toLocaleDateString('ru-RU')}`}
          </div>
        )}
        {err && <div style={{ ...S.err, marginBottom: 12 }}>{err}</div>}
        {canOpenShift ? (
          <button style={{ ...S.saveBtn, width: '100%', padding: '12px' }} disabled={saving} onClick={openShift}>
            {saving ? '…' : 'Открыть смену'}
          </button>
        ) : (
          <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Нет прав на открытие смены</div>
        )}
      </div>
    </div>
  );
}

// ── KassaPage ──────────────────────────────────────────────────────────────────

type Screen = 'loading' | 'closed' | 'open' | 'sale' | 'done';

const BRANCH_ID = '00000000-0000-0000-0000-000000000001';

export default function KassaPage() {
  useOpenEntity(() => { /* 'sale' opening not yet implemented */ });
  const [screen, setScreen] = useState<Screen>('loading');
  const [shift, setShift] = useState<Shift | null>(null);
  const [lastClosed, setLastClosed] = useState<LastClosed | null>(null);
  const [role, setRole] = useState('manager');
  const [displayName, setDisplayName] = useState('');
  const [payMethods, setPayMethods] = useState<PM[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [lastSaleNum, setLastSaleNum] = useState<number | null>(null);
  const [lastReceiptHtml, setLastReceiptHtml] = useState('');
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [lastClientId, setLastClientId] = useState<string | null>(null);
  const [lastHasPlan, setLastHasPlan] = useState(false);
  const [lastPayMode, setLastPayMode] = useState('full');
  const [lastBonusAccrued, setLastBonusAccrued] = useState<{ accrual: number; accrue_when: string } | null>(null);
  const doneReceiptRef = useRef<HTMLIFrameElement>(null);
  const doneContractRef = useRef<HTMLIFrameElement>(null);
  const [kassaToken, setKassaToken] = useState<string | null>(null);
  const [kassaMode, setKassaMode] = useState('');
  const [pastDayShift, setPastDayShift] = useState<Shift | null>(null);
  const [saleView, setSaleView] = useState<'new' | 'legacy'>('new');
  // Load view preference once displayName is available
  useEffect(() => {
    if (!displayName) return;
    try { const v = localStorage.getItem(`kassa-sale-view-${displayName}`); if (v === 'new' || v === 'legacy') setSaleView(v); } catch { /* noop */ }
  }, [displayName]);
  function toggleSaleView(v: 'new' | 'legacy') {
    setSaleView(v);
    if (displayName) try { localStorage.setItem(`kassa-sale-view-${displayName}`, v); } catch { /* noop */ }
  }
  const canClose = useCan('kassa.shift_open_close', 'create') || usePerm('kassa.shift', 'edit');

  async function loadState(token: string) {
    const [meRes, shiftRes, pmRes, usersRes] = await Promise.all([
      api('GET', '/kviz/api/me'),
      api('GET', '/kviz/api/crm/shifts/current'),
      api('GET', '/kviz/api/crm/payment-methods'),
      api('GET', '/kviz/api/crm/users'),
    ]);
    if (meRes.data.role) setRole(meRes.data.role);
    if (meRes.data.display_name) setDisplayName(meRes.data.display_name);
    if (Array.isArray(pmRes.data)) setPayMethods(pmRes.data);
    if (Array.isArray(usersRes.data)) setUsers(usersRes.data);
    if (shiftRes.data && shiftRes.data.id) {
      if (shiftRes.data.is_past_day) {
        setPastDayShift(shiftRes.data);
        setShift(shiftRes.data);
        setScreen('open');
      } else {
        setPastDayShift(null);
        setShift(shiftRes.data); setScreen('open');
      }
    } else {
      setPastDayShift(null);
      setLastClosed(shiftRes.data?.last_closed ?? null);
      setShift(null); setScreen('closed');
    }
  }

  function handleAuth(token: string, mode: string) {
    setKassaToken(token);
    setKassaMode(mode);
    loadState(token);
  }

  // Reload on tab visibility change and kassa.changed event
  useLive(['kassa.changed'], () => { if (kassaToken) loadState(kassaToken); });
  useEffect(() => {
    if (!kassaToken) return;
    function onVisible() { if (!document.hidden) loadState(kassaToken!); }
    document.addEventListener('visibilitychange', onVisible);
    // Recheck at UTC midnight (= UTC+5 05:00, so 19:00 UTC = UTC+5 midnight)
    const now = Date.now();
    const msToMidnightUtc = 86400000 - (now % 86400000);
    const t = setTimeout(() => { loadState(kassaToken!); }, msToMidnightUtc);
    return () => { document.removeEventListener('visibilitychange', onVisible); clearTimeout(t); };
  }, [kassaToken]); // eslint-disable-line

  if (!kassaToken) return <KassaAuthOverlay onAuth={handleAuth} />;

  if (screen === 'loading') return <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'Manrope',system-ui,sans-serif", color: 'var(--text-3)' }}>Загрузка…</div>;

  if (screen === 'done') return (
    <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, border: '1px solid var(--border)', padding: '32px 40px', textAlign: 'center', maxWidth: 360 }}>
        <div style={{ fontSize: 48, marginBottom: 12 }}>✅</div>
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Продажа оформлена</h2>
        {lastSaleNum && <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 8px' }}>Чек #{lastSaleNum}</p>}
        {lastBonusAccrued && lastBonusAccrued.accrual > 0 && (
          <p style={{ color: 'var(--primary)', fontSize: 14, margin: '0 0 16px', fontWeight: 600 }}>
            {lastBonusAccrued.accrue_when === 'full_paid' ? `Начислится ${lastBonusAccrued.accrual.toLocaleString('ru-RU')} бонусов после полной оплаты` : `Начислено ${lastBonusAccrued.accrual.toLocaleString('ru-RU')} бонусов`}
          </p>
        )}
        <button style={{ ...S.saveBtn, width: '100%', padding: '12px' }} onClick={() => setScreen('open')}>Вернуться в смену</button>
        {lastReceiptHtml && (
          <button style={{ ...S.outlineBtn, width: '100%', marginTop: 8 }} onClick={() => {
            if (!doneReceiptRef.current) return;
            doneReceiptRef.current.srcdoc = lastReceiptHtml;
            doneReceiptRef.current.onload = () => doneReceiptRef.current?.contentWindow?.print();
          }}>Печать квитанции</button>
        )}
        {lastHasPlan && lastClientId && lastSaleId && (
          <button style={{ ...S.outlineBtn, width: '100%', marginTop: 8 }} onClick={async () => {
            const code = (lastPayMode === 'prepay' || lastPayMode === 'installment') ? 'contract_partial' : 'contract';
            const r = await fetch(`/kviz/api/docs/render/${code}?sale_id=${lastSaleId}&client_id=${lastClientId}`, { credentials: 'include' });
            if (!r.ok) { toast.error('Ошибка загрузки договора'); return; }
            const html = await r.text();
            if (!doneContractRef.current) return;
            doneContractRef.current.srcdoc = html;
            doneContractRef.current.onload = () => doneContractRef.current?.contentWindow?.print();
          }}>Договор</button>
        )}
        <button style={{ ...S.cancelBtn, width: '100%', marginTop: 8 }} onClick={() => setScreen('sale')}>Ещё продажа</button>
        <iframe ref={doneReceiptRef} style={{ display: 'none' }} title="receipt" />
        <iframe ref={doneContractRef} style={{ display: 'none' }} title="contract" />
      </div>
    </div>
  );

  // Past-day shift blocks the kassa — show blocking modal over all screens
  if (pastDayShift) return (
    <PastDayShiftModal
      shift={pastDayShift}
      kassaToken={kassaToken}
      canClose={canClose}
      onClosed={() => { setPastDayShift(null); loadState(kassaToken); }}
      onRecheck={() => loadState(kassaToken)}
    />
  );

  if (screen === 'closed') return (
    <ShiftClosed kassaToken={kassaToken} lastClosed={lastClosed} onOpened={() => loadState(kassaToken)} />
  );

  if (screen === 'sale' && shift) {
    const saleDone = (num: number, html: string, saleId: string, clientId: string | null, hasPlan: boolean, payMode: string, bonusQuote?: { accrual: number; accrue_when: string } | null) => {
      setLastSaleNum(num); setLastReceiptHtml(html); setLastSaleId(saleId); setLastClientId(clientId); setLastHasPlan(hasPlan); setLastPayMode(payMode); setLastBonusAccrued(bonusQuote ?? null); setScreen('done');
    };
    if (saleView === 'legacy') return (
      <SaleScreenLegacy shift={shift} role={role} displayName={displayName} branchId={BRANCH_ID} payMethods={payMethods} users={users}
        kassaToken={kassaToken} kassaMode={kassaMode}
        onCancel={() => setScreen('open')}
        onSwitchNew={() => toggleSaleView('new')}
        onDone={saleDone}
      />
    );
    return (
      <SaleScreen shift={shift} role={role} displayName={displayName} branchId={BRANCH_ID} payMethods={payMethods} users={users}
        kassaToken={kassaToken} kassaMode={kassaMode}
        onCancel={() => setScreen('open')}
        onSwitchLegacy={() => toggleSaleView('legacy')}
        onDone={saleDone}
      />
    );
  }

  if (screen === 'open' && shift) return (
    <ShiftOpen shift={shift} role={role} displayName={displayName} payMethods={payMethods} users={users}
      kassaToken={kassaToken} kassaMode={kassaMode}
      onClosed={() => loadState(kassaToken)}
      onNewSale={() => setScreen('sale')}
    />
  );

  return null;
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 },
  modal:   { background: 'var(--surface)', borderRadius: 14, padding: '20px 24px', width: '90%', maxWidth: 420, maxHeight: '90vh', overflowY: 'auto' },
  modalTitle: { margin: '0 0 14px', fontSize: 16, fontWeight: 700 },
  modalBtns: { display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' },
  label:   { display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4, marginTop: 8 },
  inp:     { width: '100%', padding: '8px 10px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const },
  err:     { background: 'var(--danger-soft)', color: 'var(--danger)', padding: '7px 10px', borderRadius: 8, fontSize: 13 },
  saveBtn: { padding: '8px 18px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' },
  cancelBtn: { padding: '8px 14px', background: 'none', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' },
  outlineBtn: { padding: '7px 12px', background: 'none', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' },
  tabBtn:  { padding: '5px 12px', background: 'var(--surface-2)', border: 'none', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)', fontWeight: 500 },
  tabBtnActive: { background: 'var(--primary)', color: 'var(--surface)', fontWeight: 700 },
  linkBtn: { background: 'none', border: 'none', color: 'var(--primary)', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', padding: '2px 4px' },
  removeBtn: { background: 'none', border: 'none', color: 'var(--text-3)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', padding: '2px 4px', flexShrink: 0 },
  qtyBtn:  { padding: '2px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' },
  catalogCard: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 14px', marginBottom: 8, cursor: 'pointer', transition: 'box-shadow 0.1s' },
  infoRow: { display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '3px 0', color: 'var(--text)' },
  infoKey: { color: 'var(--text-3)', marginRight: 8 },
};
