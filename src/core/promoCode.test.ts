import { applyPromoCode, PromoCodeRow, PromoItem } from './promoCode';

function base(overrides: Partial<PromoCodeRow> = {}): PromoCodeRow {
  return {
    id: 'p1', code: 'TEST', is_active: true,
    discount_type: 'percent', discount_value: 10,
    applies_to_all: true, uses_count: 0,
    ...overrides,
  };
}

function item(type: PromoItem['type'], id: string, price: number, qty = 1): PromoItem {
  return {
    type, unit_price: price, qty,
    ...(type === 'plan' ? { plan_id: id, plan_kind: 'abonement', plan_is_promo: false } : {}),
    ...(type === 'product' ? { product_id: id } : {}),
  };
}

const BRANCH = 'b1';

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string) {
  if (cond) { passed++; console.log('  ✓', msg); }
  else { failed++; console.error('  ✗ FAIL:', msg); }
}

// 1. Selected targets only
{
  const result = applyPromoCode({
    promo: base({ applies_to_all: false }),
    targets: [{ target_type: 'plan', target_id: 'plan-a' }],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000), item('plan', 'plan-b', 2000)],
    branchId: BRANCH,
  });
  assert(!result.error, 'selected targets: no error');
  assert(result.discounts[0] === 100, 'selected targets: plan-a gets 10% = 100');
  assert(result.discounts[1] === 0, 'selected targets: plan-b excluded');
}

// 2. Exclude mode
{
  const result = applyPromoCode({
    promo: base({ applies_to_all: false, targets_exclude: true }),
    targets: [{ target_type: 'plan', target_id: 'plan-b' }],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000), item('plan', 'plan-b', 2000)],
    branchId: BRANCH,
  });
  assert(!result.error, 'exclude: no error');
  assert(result.discounts[0] === 100, 'exclude: plan-a gets 10%');
  assert(result.discounts[1] === 0, 'exclude: plan-b excluded');
}

// 3. Empty target list → no discount
{
  const result = applyPromoCode({
    promo: base({ applies_to_all: false }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000)],
    branchId: BRANCH,
  });
  assert(!!result.error, 'empty targets: returns error');
  assert(result.total_discount === 0, 'empty targets: no discount');
}

// 4. max_discount cap
{
  const result = applyPromoCode({
    promo: base({ discount_type: 'percent', discount_value: 50, max_discount: 300 }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000), item('plan', 'plan-b', 1000)],
    branchId: BRANCH,
  });
  assert(!result.error, 'max_discount: no error');
  assert(result.total_discount === 300, 'max_discount: total capped at 300');
}

// 5. expires_at date-only: active during the day
{
  const today = new Date();
  const yyyy = today.getUTCFullYear();
  const mm = String(today.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(today.getUTCDate()).padStart(2, '0');
  const result = applyPromoCode({
    promo: base({ expires_at: `${yyyy}-${mm}-${dd}` }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000)],
    branchId: BRANCH,
    now: new Date(Date.UTC(yyyy, today.getUTCMonth(), today.getUTCDate(), 10, 0, 0)), // 10:00 UTC
  });
  assert(!result.error, 'expires_at today: active at 10:00 UTC');
}

// 6. expires_at date-only: expired the next day
{
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const y = yesterday.getUTCFullYear();
  const m = String(yesterday.getUTCMonth() + 1).padStart(2, '0');
  const d = String(yesterday.getUTCDate()).padStart(2, '0');
  const result = applyPromoCode({
    promo: base({ expires_at: `${y}-${m}-${d}` }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000)],
    branchId: BRANCH,
  });
  assert(result.error === 'Срок действия промокода истёк', 'expires_at yesterday: expired');
}

// 7. only_new client
{
  const result = applyPromoCode({
    promo: base({ only_new: true }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000)],
    branchId: BRANCH,
    clientId: 'c1',
    clientKind: 'new',
  });
  assert(!result.error, 'only_new + new client: no error');
  assert(result.total_discount === 100, 'only_new + new client: discount applied');

  const result2 = applyPromoCode({
    promo: base({ only_new: true }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000)],
    branchId: BRANCH,
    clientId: 'c1',
    clientKind: 'current',
  });
  assert(!!result2.error, 'only_new + current client: error');
}

// 8. only_returning client
{
  const result = applyPromoCode({
    promo: base({ only_returning: true }),
    targets: [],
    usagesCount: 0,
    items: [item('plan', 'plan-a', 1000)],
    branchId: BRANCH,
    clientId: 'c1',
    clientKind: 'returning',
  });
  assert(!result.error, 'only_returning + returning client: no error');
}

console.log(`\npromoCode: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
