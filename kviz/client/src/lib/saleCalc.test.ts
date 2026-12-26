import assert from 'assert';
import { computeDiscount, computePaymentStatus, PayEntry } from './saleCalc.js';

// computeDiscount
{
  assert.strictEqual(computeDiscount(100000, 'none', 'percent', '', null), 0, 'no discount');
  assert.strictEqual(computeDiscount(100000, 'admin', 'percent', '10', null), 10000, 'admin 10%');
  assert.strictEqual(computeDiscount(100000, 'admin', 'fixed', '5000', null), 5000, 'admin fixed 5000');
  assert.strictEqual(computeDiscount(3000, 'admin', 'fixed', '5000', null), 3000, 'admin fixed capped at total');
  assert.strictEqual(computeDiscount(100000, 'promo', 'percent', '', { id: '1', discount_type: 'percent', discount_value: 15, applies_to_all: true }), 15000, 'promo 15%');
  assert.strictEqual(computeDiscount(100000, 'promo', 'percent', '', { id: '1', discount_type: 'fixed', discount_value: 7000, applies_to_all: true }), 7000, 'promo fixed 7000');
  assert.strictEqual(computeDiscount(100000, 'admin', 'percent', '0', null), 0, 'admin zero val');
  console.log('computeDiscount: OK');
}

// computePaymentStatus
{
  const pay = (id: string, amt: string): PayEntry => ({ methodId: id, amount: amt });

  // full — exact
  let s = computePaymentStatus(50000, [pay('cash', '50000')], 'full');
  assert.strictEqual(s.paidTotal, 50000, 'full exact paidTotal');
  assert.strictEqual(s.remaining, 0, 'full exact remaining');
  assert.ok(s.exact, 'full exact');

  // full — not enough (1 method)
  s = computePaymentStatus(50000, [pay('cash', '30000')], 'full');
  assert.strictEqual(s.remaining, 20000, 'full short remaining');
  assert.ok(!s.exact, 'full short not exact');

  // full — too much
  s = computePaymentStatus(50000, [pay('cash', '60000')], 'full');
  assert.strictEqual(s.remaining, -10000, 'full excess negative');

  // full — 2 methods, exact
  s = computePaymentStatus(50000, [pay('cash', '30000'), pay('card', '20000')], 'full');
  assert.strictEqual(s.paidTotal, 50000, '2 methods exact');
  assert.ok(s.exact, '2 methods exact flag');

  // full — 2 same method ID (two cards)
  s = computePaymentStatus(50000, [pay('card', '25000'), pay('card', '25000')], 'full');
  assert.strictEqual(s.paidTotal, 50000, '2 same method exact');
  assert.ok(s.exact, '2 same method exact flag');

  // full — 3 methods, остаток (not enough)
  s = computePaymentStatus(50000, [pay('cash', '10000'), pay('card', '10000'), pay('dep', '10000')], 'full');
  assert.strictEqual(s.remaining, 20000, '3 methods short remaining');
  assert.ok(!s.exact, '3 methods short not exact');

  // full — 4 methods, лишнее (too much)
  s = computePaymentStatus(50000, [pay('a', '20000'), pay('b', '20000'), pay('c', '10000'), pay('d', '5000')], 'full');
  assert.strictEqual(s.remaining, -5000, '4 methods excess');

  // prepay — doesn't require exact
  s = computePaymentStatus(50000, [pay('cash', '10000')], 'prepay');
  assert.ok(s.exact, 'prepay always exact');

  // installment — no payment
  s = computePaymentStatus(50000, [], 'installment');
  assert.strictEqual(s.paidTotal, 0, 'installment paidTotal 0');
  assert.ok(s.exact, 'installment exact');

  // empty amount string not counted
  s = computePaymentStatus(50000, [pay('cash', ''), pay('card', '50000')], 'full');
  assert.strictEqual(s.paidTotal, 50000, 'empty amount not counted');

  console.log('computePaymentStatus: OK');
}

console.log('All saleCalc tests passed.');
