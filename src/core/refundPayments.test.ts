import { validateRefundPayments, splitRefundProportional, type RefundMethodAvail } from './refundPayments';

async function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

function run() {
  console.log('refundPayments tests');

  const avail1: RefundMethodAvail[] = [{ method_id: 1, amount: 5000, name: 'Наличные' }];
  const avail3: RefundMethodAvail[] = [
    { method_id: 1, amount: 3000, name: 'Наличные' },
    { method_id: 2, amount: 2000, name: 'Безнал' },
    { method_id: 3, amount: 1000, name: 'Депозит' },
  ];
  // After first partial refund of 1000 наличных
  const availPartial: RefundMethodAvail[] = [{ method_id: 1, amount: 2000, name: 'Наличные' }];

  test('validate: один способ — ок', () => {
    const err = validateRefundPayments(avail1, [{ method_id: 1, amount: 5000 }]);
    if (err !== null) throw new Error(`expected null, got: ${err}`);
  });

  test('validate: один способ — превышение → ошибка с именем', () => {
    const err = validateRefundPayments(avail1, [{ method_id: 1, amount: 5001 }]);
    if (!err?.includes('Наличные')) throw new Error(`expected error with method name, got: ${err}`);
    if (!err?.includes('5') || !err?.includes('000')) throw new Error(`expected amount in error, got: ${err}`);
  });

  test('validate: три способа — ок', () => {
    const err = validateRefundPayments(avail3, [
      { method_id: 1, amount: 1000 },
      { method_id: 2, amount: 500 },
    ]);
    if (err !== null) throw new Error(`expected null, got: ${err}`);
  });

  test('validate: чужой способ → ошибка', () => {
    const err = validateRefundPayments(avail3, [{ method_id: 99, amount: 100 }]);
    if (err === null) throw new Error('expected error for unknown method');
  });

  test('validate: второй частичный возврат — превышение остатка', () => {
    const err = validateRefundPayments(availPartial, [{ method_id: 1, amount: 2500 }]);
    if (err === null) throw new Error('expected error for second partial refund');
    if (!err.includes('Наличные')) throw new Error(`expected method name, got: ${err}`);
  });

  test('validate: пустой список — ок', () => {
    const err = validateRefundPayments(avail1, []);
    if (err !== null) throw new Error(`expected null for empty, got: ${err}`);
  });

  test('split: один способ', () => {
    const result = splitRefundProportional(avail1, 3000);
    if (result.length !== 1) throw new Error(`expected 1 row, got ${result.length}`);
    if (result[0].amount !== 3000) throw new Error(`expected 3000, got ${result[0].amount}`);
    if (result[0].method_id !== 1) throw new Error('wrong method_id');
  });

  test('split: два способа пропорционально', () => {
    const avail2: RefundMethodAvail[] = [
      { method_id: 1, amount: 6000, name: 'Наличные' },
      { method_id: 2, amount: 4000, name: 'Безнал' },
    ];
    const result = splitRefundProportional(avail2, 5000);
    const total = result.reduce((s, r) => s + r.amount, 0);
    if (total !== 5000) throw new Error(`expected total 5000, got ${total}`);
    // 6000/(6000+4000) * 5000 = 3000 наличных, 2000 безнал
    if (result.find(r => r.method_id === 1)?.amount !== 3000) throw new Error(`expected 3000 наличных`);
    if (result.find(r => r.method_id === 2)?.amount !== 2000) throw new Error(`expected 2000 безнал`);
  });

  test('split: второй частичный — не превышает остаток', () => {
    const result = splitRefundProportional(availPartial, 2000);
    if (result.length !== 1) throw new Error(`expected 1, got ${result.length}`);
    if (result[0].amount !== 2000) throw new Error(`expected 2000, got ${result[0].amount}`);
  });

  test('split: округление — остаток в последней строке', () => {
    const avail2: RefundMethodAvail[] = [
      { method_id: 1, amount: 1000, name: 'A' },
      { method_id: 2, amount: 2000, name: 'B' },
    ];
    const result = splitRefundProportional(avail2, 100);
    const total = result.reduce((s, r) => s + r.amount, 0);
    if (total !== 100) throw new Error(`expected total 100, got ${total}`);
  });

  test('split: не превышает доступное по методу', () => {
    const avail2: RefundMethodAvail[] = [
      { method_id: 1, amount: 100, name: 'A' },
      { method_id: 2, amount: 9900, name: 'B' },
    ];
    // ask for all 10000 — method 1 should be capped at 100
    const result = splitRefundProportional(avail2, 10000);
    const r1 = result.find(r => r.method_id === 1);
    if (r1 && r1.amount > 100) throw new Error(`method 1 exceeded available: ${r1.amount}`);
    const total = result.reduce((s, r) => s + r.amount, 0);
    if (total !== 10000) throw new Error(`expected total 10000, got ${total}`);
  });
}

run();
