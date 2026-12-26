// UTC+5 offset in ms
const UTC5_MS = 5 * 60 * 60 * 1000;

export interface PromoItem {
  type: 'plan' | 'product' | 'deposit';
  plan_id?: string;
  product_id?: string;
  plan_kind?: string;         // 'abonement' | 'service'
  plan_is_promo?: boolean;
  unit_price: number;
  qty: number;
}

export interface PromoCodeRow {
  id: string;
  code: string;
  is_active: boolean;
  discount_type: string;      // 'percent' | 'fixed'
  discount_value: number;
  applies_to_all: boolean;
  starts_at?: string | null;
  expires_at?: string | null;
  max_uses?: number | null;
  uses_count: number;
  max_uses_per_client?: number | null;
  targets_exclude?: boolean | null;
  item_kinds?: string[] | null;
  only_new?: boolean | null;
  only_returning?: boolean | null;
  min_total?: number | null;
  max_discount?: number | null;
  weekdays?: number[] | null;
  branch_ids?: string[] | null;
  allow_promo_plans?: boolean | null;
}

export interface ApplyPromoParams {
  promo: PromoCodeRow;
  targets: { target_type: string; target_id: string }[];
  usagesCount: number;         // times this client used this promo
  items: PromoItem[];
  clientId?: string | null;
  clientKind?: 'new' | 'returning' | 'current' | null;
  branchId: string;
  now?: Date;
}

export interface ApplyPromoResult {
  error?: string;
  discounts: number[];         // per item, same length as items
  total_discount: number;
}

export function applyPromoCode({
  promo, targets, usagesCount, items, clientId, clientKind, branchId, now,
}: ApplyPromoParams): ApplyPromoResult {
  const ts = now ?? new Date();
  const none = (error: string): ApplyPromoResult => ({ error, discounts: items.map(() => 0), total_discount: 0 });

  if (!promo.is_active) return none('Промокод неактивен');

  if (promo.starts_at && new Date(promo.starts_at) > ts) {
    return none('Промокод ещё не начал действовать');
  }

  if (promo.expires_at) {
    // Date-only string "YYYY-MM-DD" → expires at 23:59:59 UTC+5 = 18:59:59 UTC
    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(promo.expires_at);
    const expMs = isDateOnly
      ? new Date(promo.expires_at).getTime() + (19 * 3600 - 1) * 1000
      : new Date(promo.expires_at).getTime();
    if (ts.getTime() > expMs) return none('Срок действия промокода истёк');
  }

  if (promo.max_uses != null && promo.uses_count >= promo.max_uses) {
    return none('Лимит использований промокода исчерпан');
  }

  const hasClientRestriction =
    promo.only_new || promo.only_returning || (promo.max_uses_per_client != null);
  if (hasClientRestriction && !clientId) {
    return none('Для этого промокода нужен клиент');
  }

  if (promo.max_uses_per_client != null && usagesCount >= promo.max_uses_per_client) {
    return none('Вы уже использовали этот промокод');
  }

  if (promo.only_new || promo.only_returning) {
    if (!clientId) return none('Для этого промокода нужен клиент');
    const qualifies =
      (promo.only_new && clientKind === 'new') ||
      (promo.only_returning && clientKind === 'returning');
    if (!qualifies) {
      if (promo.only_new && promo.only_returning) return none('Промокод только для новых и вернувшихся клиентов');
      if (promo.only_new) return none('Промокод только для новых клиентов');
      return none('Промокод только для вернувшихся клиентов');
    }
  }

  if (promo.weekdays && promo.weekdays.length > 0) {
    const localDay = new Date(ts.getTime() + UTC5_MS).getUTCDay(); // 0=Sun
    const isoDay = localDay === 0 ? 7 : localDay;                  // 1=Mon…7=Sun
    if (!promo.weekdays.includes(isoDay)) {
      return none('Промокод не действует в этот день недели');
    }
  }

  if (promo.branch_ids && promo.branch_ids.length > 0) {
    if (!promo.branch_ids.includes(branchId)) {
      return none('Промокод не действует в этом филиале');
    }
  }

  // Build applicable item list
  let applicable = items.filter(it => it.type !== 'deposit');

  if (promo.item_kinds && promo.item_kinds.length > 0) {
    applicable = applicable.filter(it => {
      if (it.type === 'plan') return promo.item_kinds!.includes(it.plan_kind ?? 'abonement');
      if (it.type === 'product') return promo.item_kinds!.includes('product');
      return false;
    });
  }

  if (!promo.applies_to_all) {
    const targetSet = new Set(targets.map(t => t.target_id));
    if (!promo.targets_exclude) {
      // include only selected — empty target set means nothing applies
      applicable = applicable.filter(it => {
        const id = it.type === 'plan' ? it.plan_id : it.product_id;
        return id != null && targetSet.has(id);
      });
    } else {
      // exclude selected
      applicable = applicable.filter(it => {
        const id = it.type === 'plan' ? it.plan_id : it.product_id;
        return id == null || !targetSet.has(id);
      });
    }
  }

  if (!promo.allow_promo_plans) {
    applicable = applicable.filter(it => !(it.type === 'plan' && it.plan_is_promo));
  }

  if (applicable.length === 0) {
    return none('Промокод не распространяется на выбранные позиции');
  }

  const applicableTotal = applicable.reduce((s, it) => s + it.unit_price * it.qty, 0);

  if (promo.min_total != null && applicableTotal < promo.min_total) {
    return none(`Сумма корзины должна быть от ${promo.min_total.toLocaleString('ru-RU')} ₸`);
  }

  let totalDiscount = promo.discount_type === 'percent'
    ? Math.round(applicableTotal * promo.discount_value / 100)
    : promo.discount_value;

  if (promo.max_discount != null) totalDiscount = Math.min(totalDiscount, promo.max_discount);
  totalDiscount = Math.min(totalDiscount, applicableTotal);

  if (totalDiscount <= 0) {
    return { discounts: items.map(() => 0), total_discount: 0 };
  }

  const rawDiscounts = items.map(() => 0);
  const discountItems = applicable.map(it => ({
    total: it.unit_price * it.qty,
    idx: items.indexOf(it),
  }));

  let distributed = 0;
  for (let i = 0; i < discountItems.length; i++) {
    const { total, idx } = discountItems[i];
    const isLast = i === discountItems.length - 1;
    const share = isLast
      ? totalDiscount - distributed
      : Math.round(totalDiscount * total / applicableTotal);
    rawDiscounts[idx] = Math.min(share, total);
    distributed += rawDiscounts[idx];
  }

  return { discounts: rawDiscounts, total_discount: rawDiscounts.reduce((s, d) => s + d, 0) };
}
