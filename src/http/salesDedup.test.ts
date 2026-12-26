/**
 * Tests for sales grand total deduplication logic.
 * Mirrors the dedup pattern in reportFetchers.ts fetchSales().
 */
import assert from 'assert';

interface Row { _key: string; _entityId?: string; cells: { paid?: number | null; debt?: number | null } }

function calcGt(rows: Row[]): { paid: number; debt: number } {
  const seenP = new Set<string>();
  const paid = rows.reduce((s, r) => {
    const k = r._entityId ?? r._key;
    if (seenP.has(k)) return s;
    seenP.add(k);
    return s + Number(r.cells.paid ?? 0);
  }, 0);
  const seenD = new Set<string>();
  const debt = rows.reduce((s, r) => {
    const k = r._entityId ?? r._key;
    if (seenD.has(k)) return s;
    seenD.add(k);
    return s + Number(r.cells.debt ?? 0);
  }, 0);
  return { paid, debt };
}

// single-payment sale — no dedup needed
const single = [
  { _key: 'op:0', _entityId: 'sale-1', cells: { paid: 10000, debt: 0 } },
];
assert.deepStrictEqual(calcGt(single), { paid: 10000, debt: 0 });

// multi-payment sale — same entityId, same paid/debt on each row
const multi = [
  { _key: 'op:0', _entityId: 'sale-2', cells: { paid: 20000, debt: 5000 } },
  { _key: 'op:1', _entityId: 'sale-2', cells: { paid: 20000, debt: 5000 } }, // second payment row
];
assert.deepStrictEqual(calcGt(multi), { paid: 20000, debt: 5000 }); // not 40000/10000

// two different sales
const two = [
  { _key: 'op:0', _entityId: 'sale-3', cells: { paid: 10000, debt: 0 } },
  { _key: 'op:1', _entityId: 'sale-4', cells: { paid: 5000, debt: 2000 } },
];
assert.deepStrictEqual(calcGt(two), { paid: 15000, debt: 2000 });

console.log('salesDedup: OK');
