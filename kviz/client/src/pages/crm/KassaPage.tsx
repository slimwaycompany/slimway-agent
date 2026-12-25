import { useState, useEffect, useRef, useCallback } from 'react';
import { useLive } from '../../lib/live';
import { useClientSearch, ClientSearchResult } from '../../lib/useClientSearch';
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
  client_id: string | null;
  crm_sale_payments: { payment_method_id: string; amount: number }[];
}
interface ShiftPayment {
  id: string; sale_id: string; amount: number; kind: string; paid_at: string; created_by: string;
  crm_sales: { number: number; client_id: string | null; crm_clients: { full_name: string } | null } | null;
}
interface SaleFull extends SaleRow {
  crm_sale_items: { id: string; item_type: string; price: number; qty: number; plan_id: string | null; product_id: string | null; amount: number }[];
}
interface PM { id: string; name: string; kind: string; is_active: boolean }
interface Plan {
  id: string; name: string; kind: string; price: number; is_active: boolean; is_free_booking: boolean;
  validity_days: number | null; max_deferred_start_days: number;
  auto_activate_days: number | null;
  allowed_weekdays?: number[] | null; time_from?: string | null; time_to?: string | null;
  items: { device_type_code: string | null; device_type_codes?: string[] | null; phase: string; sessions: number; is_unlimited?: boolean; daily_limit?: number | null }[];
}
interface Product { id: string; name: string; stock: number; retail_price: number | null; is_active: boolean }
interface AppUser { display_name: string }
interface ClientSearch { id: string; full_name: string; phone: string | null; profile_complete: boolean }
interface PromoData { id: string; discount_type: 'percent' | 'fixed'; discount_value: number; applies_to_all: boolean }

type CartItem =
  | { key: string; type: 'plan'; plan: Plan; price: number; startMode: 'first_visit' | 'date'; startDate: string }
  | { key: string; type: 'product'; product: Product; qty: number; price: number }
  | { key: string; type: 'deposit'; price: number };

interface PayEntry { methodId: string; amount: string }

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

// ── SaleScreen ─────────────────────────────────────────────────────────────────

function SaleScreen({ shift, role, displayName, payMethods, users, kassaToken, kassaMode, onCancel, onDone }: {
  shift: Shift; role: string; displayName: string;
  payMethods: PM[]; users: AppUser[]; kassaToken: string; kassaMode: string;
  onCancel: () => void; onDone: (num: number, receiptHtml: string, saleId: string, clientId: string | null, hasPlan: boolean, payMode: string) => void;
}) {
  const [tab, setTab] = useState<'abonement' | 'service' | 'product' | 'deposit' | 'bonus'>('abonement');
  const [plans, setPlans] = useState<Plan[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<{ code: string; name: string }[]>([]);
  const [planSearch, setPlanSearch] = useState('');
  const [client, setClient] = useState<ClientSearch | null | 'guest'>(null);
  const [clientSearch, setClientSearch] = useState('');
  const [clientResults, setClientResults] = useState<ClientSearch[]>([]);
  const clientFetchFn = useCallback(async (q: string, signal: AbortSignal): Promise<ClientSearchResult[]> => {
    const res = await fetch(`/kviz/api/crm/clients?search=${encodeURIComponent(q)}&limit=8`, { credentials: 'include', signal });
    if (!res.ok) throw new Error('http ' + res.status);
    const d = await res.json() as { items?: ClientSearch[] };
    const items = d.items ?? [];
    setClientResults(items);
    return items as unknown as ClientSearchResult[];
  }, []);
  const { setQuery: setClientSearchQ } = useClientSearch(clientFetchFn);
  const [manager, setManager] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [discountKind, setDiscountKind] = useState<'none' | 'promo' | 'admin'>('none');
  const [promoCode, setPromoCode] = useState('');
  const [promoData, setPromoData] = useState<PromoData | null>(null);
  const [promoErr, setPromoErr] = useState('');
  const [adminDiscType, setAdminDiscType] = useState<'percent' | 'fixed'>('percent');
  const [adminDiscVal, setAdminDiscVal] = useState('');
  const [payments, setPayments] = useState<PayEntry[]>([{ methodId: '', amount: '' }]);
  const [payMode, setPayMode] = useState<'full' | 'prepay' | 'installment'>('full');
  const [installmentMonths, setInstallmentMonths] = useState(3);
  const [installmentDay, setInstallmentDay] = useState(1);
  const [prepayMin, setPrepayMin] = useState(5000);
  const [bonusWallet, setBonusWallet] = useState<'bonus' | 'deposit'>('bonus');
  const [bonusDir, setBonusDir] = useState<'in' | 'out'>('in');
  const [bonusAmt, setBonusAmt] = useState('');
  const [bonusReason, setBonusReason] = useState('');
  const [balanceInfo, setBalanceInfo] = useState<{ deposit: number; bonus: number } | null>(null);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [bonusSaving, setBonusSaving] = useState(false);
  const [shiftBalance, setShiftBalance] = useState<{ cash: number; noncash: number } | null>(null);
  const [saleMovements, setSaleMovements] = useState<Movement[]>([]);
  const [leftOpen, setLeftOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth > 1280);
  const [mobileTab, setMobileTab] = useState<'catalog' | 'cart' | 'shift'>('catalog');
  const [winW, setWinW] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 1440);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkoutKeyRef = useRef<string>(crypto.randomUUID());

  const clientId = client !== null && client !== 'guest' ? client.id : null;

  // Load kassa settings for prepay
  useEffect(() => {
    api('GET', '/kviz/api/crm/settings/classes').then(({ data }) => {
      if (data?.['kassa.prepay_min_first']) setPrepayMin(Number(data['kassa.prepay_min_first']));
    });
  }, []);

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

  // Load balance and manager when client selected
  useEffect(() => {
    if (!clientId) { setBalanceInfo(null); return; }
    api('GET', `/kviz/api/crm/clients/${clientId}/balance`).then(({ data }) => setBalanceInfo(data));
    api('GET', `/kviz/api/crm/clients/${clientId}/manager`).then(({ data }) => {
      const name = (data as Record<string, unknown>)?.manager_name as string | null;
      if (name) setManager(name);
    });
  }, [clientId]);

  const doClientSearch = useCallback((q: string) => {
    if (q.length < 2) { setClientResults([]); return; }
    fetch(`/kviz/api/crm/clients?search=${encodeURIComponent(q)}&limit=8`, { credentials: 'include' })
      .then(r => r.json()).then(d => { if (d?.items) setClientResults(d.items); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => doClientSearch(clientSearch), 250);
  }, [clientSearch, doClientSearch]);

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

  // Cart totals
  const subtotal = cart.reduce((s, it) => s + cartItemTotal(it), 0);
  const depositItems = cart.filter(it => it.type === 'deposit');
  const nonDepositTotal = cart.filter(it => it.type !== 'deposit').reduce((s, it) => s + cartItemTotal(it), 0);

  let discount = 0;
  if (discountKind === 'admin' && adminDiscVal) {
    const v = Number(adminDiscVal);
    if (adminDiscType === 'percent') discount = Math.round(nonDepositTotal * v / 100);
    else discount = Math.min(v, nonDepositTotal);
  } else if (discountKind === 'promo' && promoData) {
    const v = promoData.discount_value;
    if (promoData.discount_type === 'percent') discount = Math.round(nonDepositTotal * v / 100);
    else discount = Math.min(v, nonDepositTotal);
  }
  const total = subtotal - discount;
  const paidTotal = payments.reduce((s, p) => s + (p.methodId ? Number(p.amount) || 0 : 0), 0);
  // For prepay/installment: remaining can be positive (debt)
  const remaining = payMode === 'full' ? total - paidTotal : Math.max(0, paidTotal) - total;

  // Pay mode is available only when cart has only plans and client is selected
  const allArePlans = cart.length > 0 && cart.every(it => it.type === 'plan');
  const canSwitchPayMode = allArePlans && clientId !== null;

  function addPlan(plan: Plan) {
    if (cart.some(it => it.type === 'plan' && it.plan.id === plan.id)) return;
    setCart(c => [...c, { key: plan.id, type: 'plan', plan, price: plan.price, startMode: 'first_visit', startDate: '' }]);
  }

  function addProduct(product: Product) {
    const existing = cart.find(it => it.type === 'product' && it.product.id === product.id);
    if (existing) {
      setCart(c => c.map(it => it.key === existing.key && it.type === 'product' ? { ...it, qty: it.qty + 1 } : it));
    } else {
      setCart(c => [...c, { key: product.id, type: 'product', product, qty: 1, price: product.retail_price ?? 0 }]);
    }
  }

  function removeItem(key: string) { setCart(c => c.filter(it => it.key !== key)); }

  function setItemPrice(key: string, price: number) {
    if (role !== 'admin') return;
    setCart(c => c.map(it => it.key === key ? { ...it, price } as CartItem : it));
  }

  function setProductQty(key: string, qty: number) {
    if (qty < 1) { removeItem(key); return; }
    setCart(c => c.map(it => it.key === key && it.type === 'product' ? { ...it, qty } : it));
  }

  function setStartMode(key: string, startMode: 'first_visit' | 'date') {
    setCart(c => c.map(it => it.key === key && it.type === 'plan' ? { ...it, startMode, startDate: '' } as CartItem : it));
  }

  function setStartDate(key: string, startDate: string) {
    setCart(c => c.map(it => it.key === key && it.type === 'plan' ? { ...it, startDate } as CartItem : it));
  }

  async function validatePromo() {
    setPromoErr(''); setPromoData(null);
    const { ok, data } = await api('POST', '/kviz/api/crm/promo-codes/validate', { code: promoCode, client_id: clientId });
    if (!ok) { setPromoErr(data.error || 'Ошибка'); return; }
    setPromoData(data);
  }

  async function submitBonusOp() {
    if (!clientId) return;
    setBonusSaving(true);
    const { ok, data } = await api('POST', `/kviz/api/crm/clients/${clientId}/balance-ops`, {
      wallet: bonusWallet, direction: bonusDir, amount: Number(bonusAmt), reason: bonusReason,
    }, kassaToken);
    setBonusSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setBonusAmt(''); setBonusReason('');
    api('GET', `/kviz/api/crm/clients/${clientId}/balance`).then(({ data: d }) => setBalanceInfo(d));
  }

  async function submit() {
    setErr(''); setSaving(true);
    if (cart.length === 0) { setErr('Корзина пуста'); setSaving(false); return; }
    const noMethod = payments.some(p => Number(p.amount) > 0 && !p.methodId);
    if (noMethod) { setErr('Выберите способ оплаты для каждой строки'); setSaving(false); return; }
    if (payMode === 'full') {
      if (Math.abs(remaining) > 1) { setErr(`Сумма оплат (${fmtMoney(paidTotal)}) не совпадает с итогом (${fmtMoney(total)})`); setSaving(false); return; }
    } else if (payMode === 'prepay') {
      if (paidTotal <= 0) { setErr('Укажите сумму первого взноса'); setSaving(false); return; }
      if (paidTotal >= total) { setErr('Первый взнос должен быть меньше суммы (иначе выберите «Полная оплата»)'); setSaving(false); return; }
      if (paidTotal < prepayMin) { setErr(`Минимальный первый взнос: ${fmtMoney(prepayMin)}`); setSaving(false); return; }
    }
    // installment: no payment amount required — full amount becomes debt schedule

    const items = cart.map(it => {
      if (it.type === 'plan') {
        return { item_type: 'plan', plan_id: it.plan.id, qty: 1, price: it.price, start_mode: it.startMode, start_date: it.startDate || null };
      } else if (it.type === 'product') {
        return { item_type: 'product', product_id: it.product.id, qty: it.qty, price: it.price };
      } else {
        return { item_type: 'deposit', qty: 1, price: it.price };
      }
    });
    const pays = payMode === 'installment'
      ? []
      : payments.filter(p => p.methodId && Number(p.amount) > 0).map(p => ({ method_id: p.methodId, amount: Number(p.amount) }));

    const payload: Record<string, unknown> = {
      shift_id: shift.id, client_id: clientId, manager, items, payments: pays,
      discount_kind: discountKind, pay_mode: payMode,
    };
    if (discountKind === 'promo' && promoData) { payload.promo_code_id = promoData.id; }
    if (discountKind === 'admin') { payload.admin_discount_type = adminDiscType; payload.admin_discount_value = Number(adminDiscVal); }
    if (payMode === 'installment') { payload.installment_months = installmentMonths; payload.installment_day = installmentDay; }

    const { ok, data } = await api('POST', '/kviz/api/crm/checkout', payload, kassaToken, checkoutKeyRef.current);
    setSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка оформления'); return; }
    checkoutKeyRef.current = crypto.randomUUID();
    const receiptItems = cart.map(it => {
      if (it.type === 'plan') return { label: it.plan.name, amount: it.price };
      if (it.type === 'product') return { label: it.product.name, amount: it.price * it.qty };
      return { label: 'Депозит', amount: it.price };
    });
    const receiptPays = pays.map(p => ({
      methodName: payMethods.find(m => String(m.id) === String(p.method_id))?.name ?? 'Оплата',
      amount: p.amount,
    }));
    const html = receiptHtml({ number: data.number as number, date: new Date().toISOString(), cashier: displayName, manager: manager !== displayName ? manager : null, items: receiptItems, payments: receiptPays, total: data.total as number });
    onDone(data.number as number, html, data.sale_id as string, (payload.client_id as string | null) ?? null, items.some(it => it.type === 'plan'), payMode);
  }

  const dtNameMap = Object.fromEntries(deviceTypes.map(t => [t.code, t.name]));
  const planSearchLc = planSearch.toLowerCase();
  const activePlans = plans.filter(p => p.is_active && p.kind === (tab === 'abonement' ? 'abonement' : 'service') &&
    (!planSearchLc || p.name.toLowerCase().includes(planSearchLc) || String(p.price).includes(planSearch)));
  const activeProducts = products.filter(p => p.is_active && p.stock > 0);
  const isGuest = client === 'guest';
  const noClient = client === null;
  const showProfileWarn = client !== null && client !== 'guest' && !client.profile_complete;

  const isMobile = winW <= 640;
  const isTablet = winW <= 1280;
  const isSalesMode = kassaMode === 'sales';
  const TABS: { key: typeof tab; label: string; disabled: boolean }[] = [
    { key: 'abonement', label: 'Абонементы', disabled: isGuest },
    { key: 'service',   label: 'Услуги',     disabled: isGuest },
    { key: 'product',   label: 'Товары',     disabled: false },
    { key: 'deposit',   label: 'Депозит',    disabled: isGuest },
    ...(!isSalesMode ? [{ key: 'bonus' as typeof tab, label: 'Бонусы', disabled: role !== 'admin' || isGuest || noClient }] : []),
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
            <div style={{ padding: '8px 14px', borderTop: '1px solid var(--border)' }}>
              <button style={S.cancelBtn} onClick={onCancel}>← Назад в смену</button>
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
                {client === null || client === 'guest' ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input style={{ ...S.inp, flex: 1, fontSize: 16 }} placeholder="Поиск клиента..." value={clientSearch}
                      onChange={e => { setClientSearch(e.target.value); setClient(null); }}
                    />
                    {client !== 'guest' && <button type="button" style={S.outlineBtn} onClick={() => { setClient('guest'); setClientSearch('Гость'); setClientResults([]); }}>Гость</button>}
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{client.full_name}</span>
                    <button type="button" style={S.linkBtn} onClick={() => { setClient(null); setClientSearch(''); }}>✕</button>
                  </div>
                )}
                {clientResults.length > 0 && client === null && (
                  <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 12px rgba(0,0,0,.1)', zIndex: 20 }}>
                    {clientResults.map(c => (
                      <div key={c.id} style={{ padding: '7px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--border)' }}
                        onMouseDown={() => { setClient(c); setClientSearch(''); setClientResults([]); }}>
                        {c.full_name} {c.phone && <span style={{ color: 'var(--text-2)' }}>{c.phone}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {/* Balance */}
              {balanceInfo && (
                <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
                  <span style={{ color: 'var(--text-2)' }}>Депозит: <b style={{ color: 'var(--primary)' }}>{fmtMoney(balanceInfo.deposit)}</b></span>
                  <span style={{ color: 'var(--text-2)' }}>Бонусы: <b style={{ color: 'var(--accent)' }}>{balanceInfo.bonus} б</b></span>
                </div>
              )}
              {showProfileWarn && <span style={{ fontSize: 12, color: 'var(--warning)', background: 'var(--warning-soft)', padding: '2px 8px', borderRadius: 4 }}>⚠ Анкета не заполнена</span>}
              {/* Manager */}
              <select style={{ ...S.inp, width: 160 }} value={manager} onChange={e => setManager(e.target.value)}>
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
                return (
                  <div key={p.id} style={{ ...S.catalogCard, marginBottom: 0, opacity: zeroPriceBanned ? 0.45 : 1, cursor: zeroPriceBanned ? 'not-allowed' : undefined }}
                    onClick={() => { if (!zeroPriceBanned && !isGuest && client !== null) addPlan(p); }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{p.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                      {p.validity_days ? `${p.validity_days} дн.` : '∞'} · {p.items.map(i => itemLabel(i, dtNameMap)).join(' · ')}
                    </div>
                    {formatPlanRestriction(p) && <div style={{ fontSize: 11, color: 'var(--warning)', marginTop: 1 }}>{formatPlanRestriction(p)}</div>}
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--primary)', marginTop: 4 }}>{fmtMoney(p.price)}</div>
                    {zeroPriceBanned && <div style={{ fontSize: 11, color: 'var(--danger)', marginTop: 1 }}>Продажа за 0 ₸ запрещена</div>}
                    {!zeroPriceBanned && (isGuest || client === null) && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Нужен клиент</div>}
                  </div>
                );
              })}
              {tab === 'product' && activeProducts.map(p => (
                <div key={p.id} style={{ ...S.catalogCard, marginBottom: 0, opacity: p.stock <= 0 ? 0.5 : 1 }}
                  onClick={() => { if (p.stock > 0) addProduct(p); }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{p.name}</div>
                  <div style={{ fontSize: 12, color: p.stock <= 0 ? 'var(--danger)' : 'var(--text-2)' }}>На складе: {p.stock}</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--primary)', marginTop: 4 }}>{p.retail_price !== null ? fmtMoney(p.retail_price) : '—'}</div>
                </div>
              ))}
              {tab === 'deposit' && !isGuest && client !== null && (
                <div style={{ ...S.catalogCard, marginBottom: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Пополнение депозита</div>
                  <input style={{ ...S.inp, fontSize: 16 }} type="number" min="1" placeholder="Сумма, ₸"
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        const v = Number((e.target as HTMLInputElement).value);
                        if (v > 0) { setCart(c => [...c.filter(it => it.type !== 'deposit'), { key: 'deposit', type: 'deposit', price: v }]); (e.target as HTMLInputElement).value = ''; }
                      }
                    }}
                  />
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>Нажмите Enter для добавления</div>
                </div>
              )}
              {tab === 'bonus' && role === 'admin' && clientId && (
                <div style={{ ...S.catalogCard, marginBottom: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Бонусы клиента</div>
                  {balanceInfo && <div style={{ fontSize: 13, marginBottom: 8 }}>Остаток: <b>{balanceInfo.bonus} б.</b></div>}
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

        {/* Right: cart + payments */}
        {(!isMobile || mobileTab === 'cart') && (
          <div className="kassa-sale-right" style={{ width: isMobile ? '100%' : 460, display: 'flex', flexDirection: 'column', background: 'var(--surface)', overflow: 'hidden', flexShrink: 0 }}>
            <div style={{ flex: 1, overflowY: 'auto', padding: '10px 12px' }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Корзина</div>
              {cart.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Добавьте товары или абонементы</div>}
              {cart.map(item => (
                <div key={item.key} style={{ marginBottom: 8, padding: 8, background: 'var(--surface-2)', borderRadius: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>
                      {item.type === 'plan' ? item.plan.name : item.type === 'product' ? item.product.name : 'Пополнение депозита'}
                    </span>
                    <button style={S.removeBtn} onClick={() => removeItem(item.key)}>✕</button>
                  </div>
                  {item.type === 'product' && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                      <button style={S.qtyBtn} onClick={() => setProductQty(item.key, item.qty - 1)}>−</button>
                      <span style={{ fontSize: 13, minWidth: 20, textAlign: 'center' }}>{item.qty}</span>
                      <button style={S.qtyBtn} onClick={() => setProductQty(item.key, item.qty + 1)}>+</button>
                      <span style={{ fontSize: 13, color: 'var(--text-2)', marginLeft: 4 }}>× {fmtMoney(item.price)}</span>
                    </div>
                  )}
                  {item.type === 'plan' && (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ display: 'flex', gap: 6, fontSize: 12 }}>
                        <label style={{ display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                          <input type="radio" checked={item.startMode === 'first_visit'} onChange={() => setStartMode(item.key, 'first_visit')} />
                          С первого визита
                        </label>
                        <label style={{ display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
                          <input type="radio" checked={item.startMode === 'date'} onChange={() => setStartMode(item.key, 'date')} />
                          С даты
                        </label>
                      </div>
                      {item.startMode === 'date' && (
                        <input style={{ ...S.inp, marginTop: 4, fontSize: 16 }} type="date" value={item.startDate} onChange={e => setStartDate(item.key, e.target.value)} />
                      )}
                    </div>
                  )}
                  <div style={{ textAlign: 'right', fontSize: 14, fontWeight: 700, color: 'var(--primary)', marginTop: 4 }}>
                    {fmtMoney(cartItemTotal(item))}
                  </div>
                </div>
              ))}
            </div>

            {/* Discount */}
            <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Скидка</div>
              <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                {(['none', 'promo', ...(role === 'admin' ? ['admin'] : [])] as typeof discountKind[]).map(k => (
                  <button key={k} type="button" style={{ ...S.tabBtn, ...(discountKind === k ? S.tabBtnActive : {}) }}
                    onClick={() => { setDiscountKind(k); setPromoData(null); setPromoErr(''); }}>
                    {k === 'none' ? 'Нет' : k === 'promo' ? 'Промокод' : 'Скидка адм.'}
                  </button>
                ))}
              </div>
              {discountKind === 'promo' && (
                <div style={{ display: 'flex', gap: 4 }}>
                  <input style={{ ...S.inp, flex: 1, fontSize: 16 }} placeholder="ПРОМОКОД" value={promoCode}
                    onChange={e => { setPromoCode(e.target.value.toUpperCase()); setPromoData(null); setPromoErr(''); }} />
                  <button type="button" style={S.saveBtn} onClick={validatePromo}>Проверить</button>
                </div>
              )}
              {promoErr && <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 2 }}>{promoErr}</div>}
              {promoData && <div style={{ fontSize: 12, color: 'var(--success)', marginTop: 2 }}>✓ {promoData.discount_type === 'percent' ? promoData.discount_value + '%' : fmtMoney(promoData.discount_value)}</div>}
              {discountKind === 'admin' && (
                <div style={{ display: 'flex', gap: 4 }}>
                  <select style={{ ...S.inp, width: 'auto', flexShrink: 0, minWidth: 68 }} value={adminDiscType} onChange={e => setAdminDiscType(e.target.value as 'percent' | 'fixed')}>
                    <option value="percent">%</option>
                    <option value="fixed">₸</option>
                  </select>
                  <input style={{ ...S.inp, flex: 1, minWidth: 60, fontSize: 16 }} type="number" min="0" placeholder="Размер" value={adminDiscVal} onChange={e => setAdminDiscVal(e.target.value)} />
                </div>
              )}
            </div>

            {/* Totals */}
            <div style={{ padding: '6px 12px', borderTop: '1px solid var(--border)', fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Итого:</span><span style={{ fontWeight: 700 }}>{fmtMoney(subtotal)}</span></div>
              {discount > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--success)' }}><span>Скидка:</span><span>−{fmtMoney(discount)}</span></div>}
              {depositItems.length > 0 && <div style={{ fontSize: 11, color: 'var(--text-2)' }}>* на депозит скидка не применяется</div>}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 15, marginTop: 4 }}><span>К оплате:</span><span style={{ color: 'var(--accent)' }}>{fmtMoney(total)}</span></div>
            </div>

            {/* Pay mode switcher (plans only + client required) */}
            {canSwitchPayMode && (
              <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Способ оплаты</div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {(['full', 'prepay', 'installment'] as const).map(m => (
                    <button key={m} type="button"
                      style={{ ...S.tabBtn, ...(payMode === m ? S.tabBtnActive : {}), fontSize: 11 }}
                      onClick={() => setPayMode(m)}>
                      {m === 'full' ? 'Полная' : m === 'prepay' ? 'Предоплата' : 'Рассрочка'}
                    </button>
                  ))}
                </div>
                {payMode === 'prepay' && (
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-2)' }}>
                    Мин. первый взнос: <b>{fmtMoney(prepayMin)}</b>. Остаток — долг клиента.
                  </div>
                )}
                {payMode === 'installment' && (
                  <div style={{ marginTop: 6 }}>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <label style={{ fontSize: 12 }}>Срок:
                        <select style={{ ...S.inp, marginLeft: 4, width: 'auto', padding: '2px 6px', fontSize: 12 }} value={installmentMonths} onChange={e => setInstallmentMonths(Number(e.target.value))}>
                          {[3, 6, 12, 24].map(m => <option key={m} value={m}>{m} мес.</option>)}
                        </select>
                      </label>
                      <label style={{ fontSize: 12 }}>День платежа:
                        <input type="number" min="1" max="28" style={{ ...S.inp, marginLeft: 4, width: 60, padding: '2px 6px', fontSize: 12 }} value={installmentDay} onChange={e => setInstallmentDay(Math.min(28, Math.max(1, Number(e.target.value))))} />
                      </label>
                    </div>
                    {total > 0 && (
                      <Tip id="kassa.installment_schedule">
                        <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-2)', lineHeight: 1.6 }}>
                          {Array.from({ length: installmentMonths }, (_, i) => {
                            const d = new Date();
                            d.setMonth(d.getMonth() + i + 1, 1);
                            const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
                            d.setDate(Math.min(installmentDay, daysInMonth));
                            const perPay = Math.floor(total / installmentMonths);
                            const amt = i === installmentMonths - 1 ? total - perPay * (installmentMonths - 1) : perPay;
                            return (
                              <div key={i}>{d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} — {fmtMoney(amt)}</div>
                            );
                          })}
                        </div>
                      </Tip>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Payments — hidden for installment (full amount goes to debt schedule) */}
            {payMode !== 'installment' && <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Оплата</div>
              {payments.map((p, i) => (
                <div key={i} style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                  <select style={{ ...S.inp, flex: 2 }} value={p.methodId}
                    onChange={e => setPayments(ps => ps.map((x, j) => j === i ? { ...x, methodId: e.target.value } : x))}>
                    <option value="">— способ —</option>
                    {payMethods.filter(m => m.is_active).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                  <input style={{ ...S.inp, flex: 1, fontSize: 16 }} type="number" min="0" placeholder="₸"
                    value={p.amount}
                    onChange={e => setPayments(ps => ps.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} />
                  {payments.length > 1 && <button style={S.removeBtn} onClick={() => setPayments(ps => ps.filter((_, j) => j !== i))}>✕</button>}
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <button type="button" style={S.linkBtn} onClick={() => setPayments(ps => [...ps, { methodId: '', amount: '' }])}>+ ещё</button>
                {payMode === 'full' ? (
                  <span style={{ fontSize: 12, color: remaining === 0 ? 'var(--success)' : remaining > 0 ? 'var(--danger)' : 'var(--warning)' }}>
                    {remaining > 0 ? `Осталось: ${fmtMoney(remaining)}` : remaining < 0 ? `Лишнее: ${fmtMoney(-remaining)}` : '✓ Сходится'}
                  </span>
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    Долг: <b style={{ color: paidTotal > 0 && paidTotal < total ? 'var(--warning)' : 'var(--danger)' }}>{fmtMoney(total - paidTotal)}</b>
                  </span>
                )}
              </div>
            </div>}

            {err && <div style={{ padding: '4px 12px' }}><div style={S.err}>{err}</div></div>}
            <div className="kassa-sale-submit" style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
              <button type="button"
                style={{ ...S.saveBtn, width: '100%', padding: '12px', fontSize: 15, background: 'var(--act)', color: 'var(--on-act)', border: 'none' }}
                disabled={saving || cart.length === 0} onClick={submit}>
                {saving ? '…' : payMode === 'full'
                  ? `Оплатить${total > 0 ? ' · ' + fmtMoney(total) : ''}`
                  : payMode === 'prepay'
                    ? `Предоплата · ${fmtMoney(paidTotal || 0)}`
                    : `Оформить рассрочку · ${fmtMoney(total)} на ${installmentMonths} мес.`}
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
  const stmOk = !!(rq?.statement_printed_at);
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
                    {btnPrint('Заявление', 'statement', stmOk, rq.statement_printed_at, rq.statement_printed_by_name)}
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
                  {btnPrint('Заявление', 'statement', true, rq.statement_printed_at, rq.statement_printed_by_name)}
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

  return (
    <div className="kassa-shift-open" style={{ display: 'flex', height: '100vh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)' }}>
      {/* Left: shift info */}
      <div className="kassa-shift-sidebar" style={{ width: 280, background: 'var(--surface)', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>Смена открыта</div>
          <div style={S.infoRow}><span style={S.infoKey}>Дата</span><span>{shift.shift_date}</span></div>
          <div style={S.infoRow}><span style={S.infoKey}>Открыл</span><span>{shift.opened_by}</span></div>
          <div style={S.infoRow}><span style={S.infoKey}>Время</span><span>{fmtDT(shift.opened_at)}</span></div>
          <div style={S.infoRow}><span style={S.infoKey}>Открытие</span><span>{fmtMoney(shift.opening_cash)}</span></div>
          {shiftNow !== null && (
            <div style={{ ...S.infoRow, alignItems: 'flex-start' }}>
              <span style={S.infoKey}>Сейчас</span>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 6px', lineHeight: 1.5 }}>
                <span>Нал <b style={{ color: 'var(--text)' }}>{fmtMoney(shiftNow.cash)}</b></span>
                <span style={{ color: 'var(--text-3)' }}>·</span>
                <span>Безнал <b style={{ color: 'var(--text)' }}>{fmtMoney(shiftNow.noncash)}</b></span>
              </span>
            </div>
          )}
          {canSafe && safeBalance !== null && (
            <Tip id="kassa.safe">
              <div style={S.infoRow}>
                <span style={S.infoKey}>Сейф</span>
                <b style={{ color: 'var(--text)' }}>{fmtMoney(safeBalance)}</b>
              </div>
            </Tip>
          )}
        </div>
        <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button style={{ ...S.saveBtn, width: '100%' }} onClick={onNewSale}>+ Новая продажа</button>
          {!isSalesMode && (canRko || canPko) && (
            <div style={{ display: 'flex', gap: 6 }}>
              {canPko && <Tip id="kassa.pko" pos="top"><button style={{ ...S.outlineBtn, flex: 1, fontSize: 12 }} onClick={() => setCashDocKind('pko')}>+ ПКО</button></Tip>}
              {canRko && <Tip id="kassa.rko" pos="top"><button style={{ ...S.outlineBtn, flex: 1, fontSize: 12 }} onClick={() => setCashDocKind('rko')}>− РКО</button></Tip>}
            </div>
          )}
          {!isSalesMode && canSafe && canRko && (
            <Tip id="kassa.safe.incasso" pos="top">
              <button style={{ ...S.outlineBtn, width: '100%', fontSize: 12 }} onClick={() => setCashDocKind('rko')}>
                Инкассация →
              </button>
            </Tip>
          )}
          {!isSalesMode && canSafe && canPko && (
            <Tip id="kassa.safe.from" pos="top">
              <button style={{ ...S.outlineBtn, width: '100%', fontSize: 12 }} onClick={() => setCashDocKind('pko')}>
                ← Из сейфа
              </button>
            </Tip>
          )}
          {canCloseShift && (
            <Tip id="kassa.shift.close">
              <button style={{ ...S.outlineBtn, width: '100%', color: 'var(--danger)', borderColor: 'var(--danger)' }} disabled={closeGuardBusy} onClick={handleCloseShiftClick}>{closeGuardBusy ? '…' : 'Закрыть смену'}</button>
            </Tip>
          )}
        </div>
        {!isSalesMode && (
        <div className="kassa-shift-sidebar-movements" style={{ flex: 1, overflowY: 'auto', padding: '10px 12px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>ДВИЖЕНИЯ НАЛИЧНЫХ</div>
          {movements.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Нет движений</div>}
          {movements.map(m => (
            <div key={m.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: m.type === 'in' ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                  {m.type === 'in' ? '+' : '−'}{fmtMoney(m.amount)}
                </span>
                <span style={{ color: 'var(--text-3)' }}>{fmtDT(m.created_at)}</span>
              </div>
              <div style={{ color: 'var(--text-2)' }}>{m.comment} · {m.created_by}</div>
            </div>
          ))}
        </div>
        )}
      </div>

      {/* Right: sales list */}
      <div className="kassa-shift-sales" style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12 }}>Продажи в смене</div>
        {sales.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Продажи не найдены</div>}
        {sales.map(sale => (
          <div key={sale.id} style={{ background: 'var(--surface)', borderRadius: 10, border: `1px solid ${Number(sale.debt_amount) > 0 ? 'var(--warning)' : 'var(--border)'}`, padding: '10px 14px', marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                #{sale.number} · {fmtMoney(sale.total)}
                {Number(sale.debt_amount) > 0 && <span style={{ marginLeft: 6, fontSize: 11, background: 'var(--warning-soft)', color: 'var(--warning)', padding: '1px 5px', borderRadius: 4 }}>Долг {fmtMoney(Number(sale.debt_amount))}</span>}
                {sale.status !== 'completed' && <span style={{ marginLeft: 6, fontSize: 11, background: 'var(--danger-soft)', color: 'var(--danger)', padding: '1px 5px', borderRadius: 4 }}>{sale.status}</span>}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                {sale.cashier}{sale.manager && sale.manager !== sale.cashier ? ` · Менеджер: ${sale.manager}` : ''} · {fmtDT(sale.created_at)}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {sale.crm_sale_payments.map(p => fmtMoney(p.amount)).join(' + ')}
                {sale.discount_kind !== 'none' && ` · скидка (${sale.discount_kind})`}
                {sale.pay_mode && sale.pay_mode !== 'full' && ` · ${sale.pay_mode === 'prepay' ? 'предоплата' : 'рассрочка'}`}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {Number(sale.debt_amount) > 0 && canTopup && (
                <button style={{ ...S.outlineBtn, fontSize: 12, borderColor: 'var(--warning)', color: 'var(--warning)' }} onClick={() => setTopupSale(sale)}>Доплата</button>
              )}
              {!isSalesMode && (
                <button style={{ ...S.outlineBtn, fontSize: 12 }} onClick={() => printSaleReceipt(sale)}>Квитанция</button>
              )}
            </div>
          </div>
        ))}

        {shiftPayments.length > 0 && (
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Доплаты и платежи рассрочки</div>
            {shiftPayments.map(sp => {
              const client = sp.crm_sales?.crm_clients;
              const kindLabel = sp.kind === 'topup' ? 'Доплата' : 'Платёж рассрочки';
              return (
                <div key={sp.id} style={{ background: 'var(--surface)', borderRadius: 8, border: '1px solid var(--border)', padding: '8px 12px', marginBottom: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {kindLabel} · {fmtMoney(sp.amount)}
                      {sp.crm_sales && <span style={{ color: 'var(--text-2)', fontWeight: 400 }}> · Пр.#{sp.crm_sales.number}</span>}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                      {client?.full_name ?? '—'} · {sp.created_by} · {fmtDT(sp.paid_at)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {approvedRequests.length > 0 && (
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, color: 'var(--warning)' }}>Возвраты к проведению</div>
            {approvedRequests.map(rq => {
              const r = rq as Record<string, unknown>;
              const client = r.crm_clients as Record<string, unknown> | null;
              return (
                <div key={String(r.id)} style={{ background: 'var(--surface)', borderRadius: 10, border: '1.5px solid var(--warning)', padding: '10px 14px', marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                  onClick={() => setRefundModalId(String(r.id))}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>
                      Заявка #{String(r.number)} · {fmtMoney(Number(r.approved_amount ?? r.calc_amount))}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                      {client ? String(client.full_name) : 'Клиент'} · {String(r.reason || '')}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                      Согласовал: {String(r.decided_by_name || '')}
                    </div>
                  </div>
                  <button style={{ ...S.saveBtn, background: 'var(--warning)', fontSize: 13, padding: '6px 14px', flexShrink: 0 }}
                    onClick={e => { e.stopPropagation(); setRefundModalId(String(r.id)); }}>
                    Открыть
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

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
          <div style={{ background: 'var(--surface,#fff)', borderRadius: 12, padding: 20, width: '100%', maxWidth: 480, boxShadow: '0 20px 60px rgba(0,0,0,.2)', fontFamily: "'Manrope',system-ui,sans-serif", maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box' as const }}>
            <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 14 }}>⚠️ Не закрыть смену</div>
            {closeGuardData.refunds.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2,#64748b)', marginBottom: 6 }}>ОЖИДАЮТ ВОЗВРАТ ({closeGuardData.refunds.length})</div>
                {closeGuardData.refunds.map(r => (
                  <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 7, marginBottom: 5, fontSize: 13 }}>
                    <span>{r.client_name}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, color: 'var(--danger,#ef4444)' }}>{r.amount.toLocaleString('ru')} ₸</span>
                      <button style={{ padding: '3px 8px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 5, fontSize: 11, background: 'var(--surface,#fff)', cursor: 'pointer' }}
                        onClick={() => window.parent?.postMessage({ type: 'open-tab', tab: 'bp' }, location.origin)}>Открыть</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {closeGuardData.bookings.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2,#64748b)', marginBottom: 6 }}>ЗАПИСИ БЕЗ СТАТУСА ({closeGuardData.bookings.length})</div>
                {closeGuardData.bookings.map(b => {
                  const timeStr = new Date(b.starts_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
                  return (
                    <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 7, marginBottom: 5, fontSize: 13 }}>
                      <div>
                        <div style={{ fontWeight: 600 }}>{b.client_name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-2,#64748b)' }}>{timeStr} · {b.device_type_code}</div>
                      </div>
                      <button style={{ padding: '3px 8px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 5, fontSize: 11, background: 'var(--surface,#fff)', cursor: 'pointer' }}
                        onClick={() => window.parent?.postMessage({ type: 'open-tab', tab: 'schedule' }, location.origin)}>Открыть</button>
                    </div>
                  );
                })}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' as const, alignItems: 'center' }}>
              <button style={{ padding: '7px 14px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 7, background: 'var(--surface,#fff)', fontSize: 13, cursor: 'pointer' }} onClick={async () => {
                const { ok, data } = await api('GET', `/kviz/api/crm/shifts/${shift.id}/close-check`, undefined, kassaToken);
                if (ok) setCloseGuardData(data as CloseGuardData);
              }}>Обновить список</button>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }}>
                <button style={{ padding: '7px 14px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 7, background: 'var(--surface,#fff)', fontSize: 13, cursor: 'pointer' }} onClick={() => setCloseGuardData(null)}>Отмена</button>
                {(canCloseOverride || closeGuardData.can_override) && (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input value={overrideComment} onChange={e => setOverrideComment(e.target.value)} placeholder="Комментарий (мин. 5 симв.)" style={{ padding: '6px 10px', border: '1px solid var(--border,#e2e8f0)', borderRadius: 7, fontSize: 12, width: 200 }} />
                    <button disabled={overrideComment.trim().length < 5} style={{ padding: '7px 14px', border: 'none', borderRadius: 7, background: overrideComment.trim().length >= 5 ? 'var(--danger,#ef4444)' : '#ccc', color: '#fff', fontSize: 13, fontWeight: 700, cursor: overrideComment.trim().length >= 5 ? 'pointer' : 'default' }}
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
  const doneReceiptRef = useRef<HTMLIFrameElement>(null);
  const doneContractRef = useRef<HTMLIFrameElement>(null);
  const [kassaToken, setKassaToken] = useState<string | null>(null);
  const [kassaMode, setKassaMode] = useState('');
  const [pastDayShift, setPastDayShift] = useState<Shift | null>(null);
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
        {lastSaleNum && <p style={{ color: 'var(--text-2)', fontSize: 14, margin: '0 0 20px' }}>Чек #{lastSaleNum}</p>}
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

  if (screen === 'sale' && shift) return (
    <SaleScreen shift={shift} role={role} displayName={displayName} payMethods={payMethods} users={users}
      kassaToken={kassaToken} kassaMode={kassaMode}
      onCancel={() => setScreen('open')}
      onDone={(num, html, saleId, clientId, hasPlan, payMode) => { setLastSaleNum(num); setLastReceiptHtml(html); setLastSaleId(saleId); setLastClientId(clientId); setLastHasPlan(hasPlan); setLastPayMode(payMode); setScreen('done'); }}
    />
  );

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
