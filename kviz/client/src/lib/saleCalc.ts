// Pure computation helpers for sale logic (used by useSale + tests)

export interface PromoDataCalc {
  id: string;
  discount_type: 'percent' | 'fixed';
  discount_value: number;
  applies_to_all: boolean;
}

export interface PayEntry { methodId: string; amount: string }

export function computeDiscount(
  nonDepositTotal: number,
  discountKind: 'none' | 'promo' | 'admin',
  adminDiscType: 'percent' | 'fixed',
  adminDiscVal: string,
  promoData: PromoDataCalc | null,
): number {
  if (discountKind === 'admin' && adminDiscVal) {
    const v = Number(adminDiscVal);
    if (!v) return 0;
    if (adminDiscType === 'percent') return Math.round(nonDepositTotal * v / 100);
    return Math.min(v, nonDepositTotal);
  }
  if (discountKind === 'promo' && promoData) {
    const v = promoData.discount_value;
    if (promoData.discount_type === 'percent') return Math.round(nonDepositTotal * v / 100);
    return Math.min(v, nonDepositTotal);
  }
  return 0;
}

export interface PaymentStatus {
  paidTotal: number;
  /** positive = need more money, negative = too much, 0 = exact */
  remaining: number;
  exact: boolean;
}

export function computePaymentStatus(
  total: number,
  payments: PayEntry[],
  payMode: 'full' | 'prepay' | 'installment',
): PaymentStatus {
  if (payMode === 'installment') return { paidTotal: 0, remaining: 0, exact: true };
  const paidTotal = payments.reduce((s, p) => s + (p.methodId ? Number(p.amount) || 0 : 0), 0);
  if (payMode === 'prepay') return { paidTotal, remaining: total - paidTotal, exact: true };
  const remaining = total - paidTotal;
  return { paidTotal, remaining, exact: remaining === 0 };
}
