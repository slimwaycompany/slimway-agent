import { useState, useEffect, useRef, useCallback } from 'react';
import { useClientSearch, fetchCrmClients } from './useClientSearch';
import { newOpKey } from './api';
import { receiptHtml } from './receiptHtml';
import { computeDiscount, computePaymentStatus } from './saleCalc';
import type { PromoDataCalc, PayEntry } from './saleCalc';

// ── Shared types ────────────────────────────────────────────────────────────────

export interface Plan {
  id: string; name: string; kind: string; price: number; is_active: boolean; is_free_booking: boolean;
  validity_days: number | null; max_deferred_start_days: number; auto_activate_days: number | null;
  allowed_weekdays?: number[] | null; time_from?: string | null; time_to?: string | null;
  freeze_days?: number | null; extra_days?: number | null; guest_visits?: number | null;
  items: { device_type_code: string | null; device_type_codes?: string[] | null; phase: string; sessions: number; is_unlimited?: boolean; daily_limit?: number | null }[];
}
export interface Product { id: string; name: string; stock: number; retail_price: number | null; is_active: boolean; barcode?: string | null }
export interface PM { id: string; name: string; kind: string; is_active: boolean }
export interface ClientSearch { id: string; full_name: string; phone: string | null; profile_complete: boolean }

export type CartItem =
  | { key: string; type: 'plan'; plan: Plan; price: number; startMode: 'first_visit' | 'date'; startDate: string }
  | { key: string; type: 'product'; product: Product; qty: number; price: number }
  | { key: string; type: 'deposit'; price: number };

export { PayEntry };

// ── API helper (identical to KassaPage) ───────────────────────────────────────

async function api(method: string, url: string, body?: unknown, kassaToken?: string | null, opKey?: string | null) {
  const opts: RequestInit = { method, credentials: 'include' };
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (kassaToken) headers['X-Kassa-Token'] = kassaToken;
  if (opKey) headers['Idempotency-Key'] = opKey;
  if (Object.keys(headers).length) opts.headers = headers;
  if (body !== undefined) opts.body = JSON.stringify(body);
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, data: d };
}

function cartItemTotal(item: CartItem): number {
  if (item.type === 'product') return item.price * item.qty;
  return item.price;
}

// ── sessionStorage ─────────────────────────────────────────────────────────────

interface StoredCart {
  cart: CartItem[];
  clientId: string | null;
  clientName: string | null;
  clientPhone: string | null;
  clientGuest: boolean;
  manager: string;
  discountKind: 'none' | 'promo' | 'admin';
  adminDiscType: 'percent' | 'fixed';
  adminDiscVal: string;
  promoCode: string;
  payMode: 'full' | 'prepay' | 'installment';
  installmentMonths: number;
  installmentDay: number;
}

function storageKey(branchId: string, displayName: string) {
  return `kassa-cart-${branchId}-${displayName}`;
}

function saveCart(key: string, data: StoredCart) {
  try { sessionStorage.setItem(key, JSON.stringify(data)); } catch {}
}

function loadCart(key: string): StoredCart | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) as StoredCart : null;
  } catch { return null; }
}

function clearCart(key: string) {
  try { sessionStorage.removeItem(key); } catch {}
}

// ── useSale hook ───────────────────────────────────────────────────────────────

interface UseSaleOpts {
  shift: { id: string };
  branchId: string;
  displayName: string;
  kassaToken: string | null;
  kassaMode: string;
  payMethods: PM[];
  role: string;
  onDone: (num: number, receiptHtml: string, saleId: string, clientId: string | null, hasPlan: boolean, payMode: string, bonusQuote?: { accrual: number; accrue_when: string } | null) => void;
}

export function useSale(opts: UseSaleOpts) {
  const { shift, branchId, displayName, kassaToken, kassaMode, payMethods, role, onDone } = opts;
  const sKey = storageKey(branchId, displayName);

  // ── Cart ───────────────────────────────────────────────────────────────────
  const [cart, setCart] = useState<CartItem[]>([]);
  const [undoItem, setUndoItem] = useState<CartItem | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Client / manager ───────────────────────────────────────────────────────
  const [client, setClientRaw] = useState<ClientSearch | null | 'guest'>(null);
  const { query: clientSearch, setQuery: setClientSearch, results: clientResults } = useClientSearch(fetchCrmClients);
  const [manager, setManager] = useState('');
  const [balanceInfo, setBalanceInfo] = useState<{ deposit: number; bonus: number } | null>(null);

  // ── Discount ───────────────────────────────────────────────────────────────
  const [discountKind, setDiscountKindRaw] = useState<'none' | 'promo' | 'admin'>('none');
  const [promoCode, setPromoCode] = useState('');
  const [promoData, setPromoData] = useState<PromoDataCalc | null>(null);
  const [promoErr, setPromoErr] = useState('');
  const [adminDiscType, setAdminDiscType] = useState<'percent' | 'fixed'>('percent');
  const [adminDiscVal, setAdminDiscVal] = useState('');

  // ── Payment ────────────────────────────────────────────────────────────────
  const [payments, setPayments] = useState<PayEntry[]>([{ methodId: '', amount: '' }]);
  const [payUi, setPayUi] = useState<'single' | 'mixed'>('single');
  const [payMode, setPayMode] = useState<'full' | 'prepay' | 'installment'>('full');
  const [installmentMonths, setInstallmentMonths] = useState(3);
  const [installmentDay, setInstallmentDay] = useState(1);
  const [prepayMin, setPrepayMin] = useState(5000);

  // ── Bonus quote ───────────────────────────────────────────────────────────
  const [bonusQuote, setBonusQuote] = useState<{ accrual: number; accrue_when: string } | null>(null);
  const bonusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Submit state ─────────────────────────────────────────────────────────────
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const checkoutKeyRef = useRef<string>(newOpKey());

  const clientId = client !== null && client !== 'guest' ? client.id : null;
  const isGuest = client === 'guest';

  // ── Load prepayMin ─────────────────────────────────────────────────────────
  useEffect(() => {
    api('GET', '/kviz/api/crm/settings/classes').then(({ data }) => {
      if (data?.['kassa.prepay_min_first']) setPrepayMin(Number(data['kassa.prepay_min_first']));
    });
  }, []);

  // ── Load balance when client changes ──────────────────────────────────────
  useEffect(() => {
    if (!clientId) { setBalanceInfo(null); return; }
    api('GET', `/kviz/api/crm/clients/${clientId}/balance`).then(({ data }) => setBalanceInfo(data));
    api('GET', `/kviz/api/crm/clients/${clientId}/manager`).then(({ data }) => {
      const name = (data as Record<string, unknown>)?.manager_name as string | null;
      if (name) setManager(name);
    });
  }, [clientId]);

  // ── Bonus quote (debounced) ────────────────────────────────────────────────
  useEffect(() => {
    if (bonusTimerRef.current) clearTimeout(bonusTimerRef.current);
    if (cart.length === 0 || isGuest) { setBonusQuote(null); return; }
    bonusTimerRef.current = setTimeout(async () => {
      const items = cart.map(it => {
        if (it.type === 'plan') return { type: 'plan', plan_id: it.plan.id, product_id: null, total: it.price };
        if (it.type === 'product') return { type: 'product', plan_id: null, product_id: it.product.id, total: it.price * it.qty };
        return { type: 'deposit', plan_id: null, product_id: null, total: it.price };
      });
      const bonusPaid = payments.filter(p => p.methodId).reduce((s, p) => {
        return s; // server resolves bonus methods by kind
      }, 0);
      const { ok, data } = await api('POST', '/kviz/api/crm/bonus-quote', {
        items, bonus_paid: bonusPaid, discount_kind: discountKind, promo_code: promoData?.code ?? null,
      });
      if (ok && data?.accrual != null) setBonusQuote({ accrual: Number(data.accrual), accrue_when: String(data.accrue_when ?? 'sale') });
      else setBonusQuote(null);
    }, 600);
  }, [cart, clientId, isGuest, discountKind, promoData]); // eslint-disable-line

  // ── Restore from sessionStorage on mount ──────────────────────────────────
  useEffect(() => {
    const saved = loadCart(sKey);
    if (!saved) return;
    setCart(saved.cart);
    if (saved.clientGuest) {
      setClientRaw('guest');
      setClientSearch('Гость');
    } else if (saved.clientId && saved.clientName) {
      setClientRaw({ id: saved.clientId, full_name: saved.clientName, phone: saved.clientPhone, profile_complete: false });
    }
    setManager(saved.manager);
    setDiscountKindRaw(saved.discountKind);
    setAdminDiscType(saved.adminDiscType);
    setAdminDiscVal(saved.adminDiscVal);
    setPromoCode(saved.promoCode);
    setPayMode(saved.payMode);
    setInstallmentMonths(saved.installmentMonths);
    setInstallmentDay(saved.installmentDay);
  }, []); // eslint-disable-line

  // ── Persist cart to sessionStorage on change ──────────────────────────────
  useEffect(() => {
    const data: StoredCart = {
      cart,
      clientId: client !== null && client !== 'guest' ? client.id : null,
      clientName: client !== null && client !== 'guest' ? client.full_name : null,
      clientPhone: client !== null && client !== 'guest' ? client.phone : null,
      clientGuest: client === 'guest',
      manager,
      discountKind, adminDiscType, adminDiscVal, promoCode,
      payMode, installmentMonths, installmentDay,
    };
    saveCart(sKey, data);
  }, [cart, client, manager, discountKind, adminDiscType, adminDiscVal, promoCode, payMode, installmentMonths, installmentDay]); // eslint-disable-line

  // ── Computed totals ───────────────────────────────────────────────────────
  const subtotal = cart.reduce((s, it) => s + cartItemTotal(it), 0);
  const nonDepositTotal = cart.filter(it => it.type !== 'deposit').reduce((s, it) => s + cartItemTotal(it), 0);
  const discount = computeDiscount(nonDepositTotal, discountKind, adminDiscType, adminDiscVal, promoData);
  const total = subtotal - discount;
  const { paidTotal, remaining } = computePaymentStatus(total, payments, payMode);
  const allArePlans = cart.length > 0 && cart.every(it => it.type === 'plan');
  const canSwitchPayMode = allArePlans && clientId !== null;
  const hasDeposit = cart.some(it => it.type === 'deposit');

  // ── Cart actions ──────────────────────────────────────────────────────────
  const addPlan = useCallback((plan: Plan) => {
    // Each plan gets its own row (can be added multiple times with different dates)
    const key = `plan-${plan.id}-${Date.now()}`;
    setCart(c => [...c, { key, type: 'plan', plan, price: plan.price, startMode: 'first_visit', startDate: '' }]);
  }, []);

  const addProduct = useCallback((product: Product) => {
    setCart(c => {
      const existing = c.find(it => it.type === 'product' && it.product.id === product.id);
      if (existing && existing.type === 'product') {
        const newQty = existing.qty + 1;
        if (newQty > product.stock) return c; // respect stock limit
        return c.map(it => it.key === existing.key && it.type === 'product' ? { ...it, qty: newQty } : it);
      }
      return [...c, { key: `product-${product.id}`, type: 'product', product, qty: 1, price: product.retail_price ?? 0 }];
    });
  }, []);

  const addDeposit = useCallback((amount: number) => {
    setCart(c => [...c.filter(it => it.type !== 'deposit'), { key: 'deposit', type: 'deposit', price: amount }]);
  }, []);

  const removeItem = useCallback((key: string) => {
    setCart(c => {
      const item = c.find(it => it.key === key);
      if (!item) return c;
      // 5-second undo
      if (undoTimer.current) clearTimeout(undoTimer.current);
      setUndoItem(item);
      undoTimer.current = setTimeout(() => setUndoItem(null), 5000);
      return c.filter(it => it.key !== key);
    });
  }, []);

  const restoreItem = useCallback(() => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    if (undoItem) setCart(c => [...c, undoItem]);
    setUndoItem(null);
  }, [undoItem]);

  const setItemPrice = useCallback((key: string, price: number) => {
    if (role !== 'admin') return;
    setCart(c => c.map(it => it.key === key ? { ...it, price } as CartItem : it));
  }, [role]);

  const setProductQty = useCallback((key: string, qty: number) => {
    if (qty < 1) { removeItem(key); return; }
    setCart(c => c.map(it => it.key === key && it.type === 'product' ? { ...it, qty } : it));
  }, [removeItem]);

  const setStartMode = useCallback((key: string, startMode: 'first_visit' | 'date') => {
    setCart(c => c.map(it => it.key === key && it.type === 'plan' ? { ...it, startMode, startDate: '' } as CartItem : it));
  }, []);

  const setStartDate = useCallback((key: string, startDate: string) => {
    setCart(c => c.map(it => it.key === key && it.type === 'plan' ? { ...it, startDate } as CartItem : it));
  }, []);

  // ── Client actions ────────────────────────────────────────────────────────
  const setClient = useCallback((v: ClientSearch | null | 'guest') => {
    setClientRaw(v);
    if (v === null) setClientSearch('');
    if (v === 'guest') setClientSearch('Гость');
  }, [setClientSearch]);

  // ── Discount actions ──────────────────────────────────────────────────────
  const setDiscountKind = useCallback((k: 'none' | 'promo' | 'admin') => {
    setDiscountKindRaw(k);
    setPromoData(null);
    setPromoErr('');
  }, []);

  const validatePromo = useCallback(async () => {
    setPromoErr(''); setPromoData(null);
    const { ok, data } = await api('POST', '/kviz/api/crm/promo-codes/validate', { code: promoCode, client_id: clientId });
    if (!ok) { setPromoErr(data.error || 'Ошибка'); return; }
    setPromoData(data as PromoDataCalc);
  }, [promoCode, clientId]);

  // ── Clear cart ────────────────────────────────────────────────────────────
  const doClearCart = useCallback(() => {
    setCart([]); setClientRaw(null); setClientSearch(''); setManager('');
    setDiscountKindRaw('none'); setPromoCode(''); setPromoData(null); setPromoErr('');
    setAdminDiscType('percent'); setAdminDiscVal('');
    setPayments([{ methodId: '', amount: '' }]); setPayUi('single');
    setPayMode('full'); setInstallmentMonths(3); setInstallmentDay(1);
    setUndoItem(null);
    clearCart(sKey);
  }, [sKey, setClientSearch]);

  // ── Submit ────────────────────────────────────────────────────────────────
  const submit = useCallback(async () => {
    setErr(''); setSaving(true);
    if (cart.length === 0) { setErr('Корзина пуста'); setSaving(false); return; }

    if (payMode === 'full') {
      if (Math.abs(remaining) > 0) {
        setErr(`Сумма оплат (${paidTotal.toLocaleString('ru-RU')} ₸) не совпадает с итогом (${total.toLocaleString('ru-RU')} ₸)`);
        setSaving(false); return;
      }
    } else if (payMode === 'prepay') {
      if (paidTotal <= 0) { setErr('Укажите сумму первого взноса'); setSaving(false); return; }
      if (paidTotal >= total) { setErr('Первый взнос должен быть меньше суммы'); setSaving(false); return; }
      if (paidTotal < prepayMin) { setErr(`Минимальный первый взнос: ${prepayMin.toLocaleString('ru-RU')} ₸`); setSaving(false); return; }
    }

    const items = cart.map(it => {
      if (it.type === 'plan') return { item_type: 'plan', plan_id: it.plan.id, qty: 1, price: it.price, start_mode: it.startMode, start_date: it.startDate || null };
      if (it.type === 'product') return { item_type: 'product', product_id: it.product.id, qty: it.qty, price: it.price };
      return { item_type: 'deposit', qty: 1, price: it.price };
    });

    const pays = payMode === 'installment'
      ? []
      : payments.filter(p => p.methodId && Number(p.amount) > 0).map(p => ({ method_id: p.methodId, amount: Number(p.amount) }));

    const payload: Record<string, unknown> = {
      shift_id: shift.id, client_id: clientId, manager, items, payments: pays,
      discount_kind: discountKind, pay_mode: payMode,
    };
    if (discountKind === 'promo' && promoData) payload.promo_code_id = promoData.id;
    if (discountKind === 'admin') { payload.admin_discount_type = adminDiscType; payload.admin_discount_value = Number(adminDiscVal); }
    if (payMode === 'installment') { payload.installment_months = installmentMonths; payload.installment_day = installmentDay; }

    const { ok, data } = await api('POST', '/kviz/api/crm/checkout', payload, kassaToken, checkoutKeyRef.current);
    setSaving(false);
    if (!ok) { setErr(data.error || 'Ошибка оформления'); return; }
    checkoutKeyRef.current = newOpKey();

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
    const capturedBonus = bonusQuote;
    clearCart(sKey);
    onDone(data.number as number, html, data.sale_id as string, (payload.client_id as string | null) ?? null, items.some(it => it.item_type === 'plan'), payMode, capturedBonus);
  }, [cart, payMode, remaining, paidTotal, total, prepayMin, payments, shift.id, clientId, manager, discountKind, promoData, adminDiscType, adminDiscVal, installmentMonths, installmentDay, kassaToken, payMethods, displayName, sKey, onDone]);

  return {
    // cart
    cart, undoItem, addPlan, addProduct, addDeposit,
    removeItem, restoreItem, setItemPrice, setProductQty, setStartMode, setStartDate,
    // client
    client, setClient, manager, setManager, balanceInfo, setBalanceInfo,
    clientSearch, setClientSearch, clientResults,
    isGuest, clientId,
    // discount
    discountKind, setDiscountKind,
    promoCode, setPromoCode, promoData, promoErr,
    adminDiscType, setAdminDiscType, adminDiscVal, setAdminDiscVal,
    validatePromo,
    // payment
    payments, setPayments, payUi, setPayUi,
    payMode, setPayMode, installmentMonths, setInstallmentMonths,
    installmentDay, setInstallmentDay, prepayMin,
    // computed
    subtotal, nonDepositTotal, discount, total, paidTotal, remaining,
    allArePlans, canSwitchPayMode, hasDeposit,
    // bonus
    bonusQuote,
    // actions
    submit, clearCart: doClearCart,
    err, setErr, saving,
  };
}
