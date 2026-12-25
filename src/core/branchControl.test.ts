import assert from 'assert/strict';
import { getBranchControl } from './branchControl';

// ── Minimal Supabase mock ─────────────────────────────────────────────────────

const _tables: Record<string, unknown[]> = {};
function mockTable(name: string, rows: unknown[]) { _tables[name] = rows; }

// Chainable builder that resolves to { data, error } on await
function makeBuilder(data: unknown[]) {
  const methods = ['select','in','gte','eq','lte','order','limit'] as const;
  const b: Record<string, unknown> = {};
  methods.forEach(m => { b[m] = (..._args: unknown[]) => b; });
  b.then = (resolve: (v: { data: unknown[]; error: null }) => void) =>
    Promise.resolve({ data, error: null }).then(resolve);
  return b as unknown as PromiseLike<{ data: unknown[]; error: null }>;
}

const mockDb = {
  from: (table: string) => makeBuilder(_tables[table] || []),
} as unknown as Parameters<typeof getBranchControl>[2];

// ── Helpers ───────────────────────────────────────────────────────────────────

const BID = '00000000-0000-0000-0000-000000000001';

// hh:mm is actual UTC time; shifts +5h to match almatyNow() used in production
function utc5(dateStr: string, hh: number, mm = 0): Date {
  const t = new Date(`${dateStr}T${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}:00.000Z`);
  return new Date(t.getTime() + 5 * 3600_000);
}

function hours(weekday: number, open: string, close: string) {
  return { branch_id: BID, weekday, is_open: true, open_time: open, close_time: close };
}

function shift(id: string, date: string, status: 'open'|'closed', diff: number|null = null) {
  return { id, branch_id: BID, shift_date: date, number: 1, closing_no: null, opened_by: 'Test', opened_at: null, status, expected_cash: 0, counted_cash: 0, difference: diff };
}

function bpCard(id: string, process: string, date: string, stage = 'new', shiftId: string|null = null) {
  return { id, branch_id: BID, process, stage, card_date: date, has_discrepancy: false, cash_shift_id: shiftId, author_name: 'Test', is_deleted: false };
}

function resetTables() {
  Object.keys(_tables).forEach(k => delete _tables[k]);
  _tables['crm_branch_hours_exceptions'] = [];
  _tables['bp_cards'] = [];
}

// ── Tests ─────────────────────────────────────────────────────────────────────

let pass = 0, fail = 0;
async function test(name: string, fn: () => Promise<void>) {
  resetTables();
  try { await fn(); pass++; } catch (e: unknown) { console.error(`FAIL: ${name}:`, (e as Error).message); fail++; }
}

async function main() {

// shift_not_accepted
await test('no alert before 1h after open', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-23', 4, 30), mockDb);
  assert.equal(r.shift_not_accepted.length, 0);
});

await test('alert exactly 1h after open', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-23', 5, 0), mockDb);
  assert.equal(r.shift_not_accepted.length, 1);
  assert.equal(r.shift_not_accepted[0].kind, 'today');
  assert.equal(r.shift_not_accepted[0].date, '2024-12-23');
});

await test('no alert when shift_accept card exists today', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', []);
  mockTable('bp_cards', [bpCard('c1', 'shift_accept', '2024-12-23')]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 5, 30), mockDb);
  assert.equal(r.shift_not_accepted.length, 0);
});

await test('shows yesterday missing shift_accept', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00'), hours(2, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-24', 8, 0), mockDb);
  assert.ok(r.shift_not_accepted.some(x => x.kind === 'yesterday' && x.date === '2024-12-23'));
});

// cash_not_closed
await test('open shift from past day is always overdue', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-22', 'open')]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 5, 0), mockDb);
  assert.ok(r.cash_not_closed.some(x => x.kind === 'past_day' && x.shift_id === 's1'));
});

await test('no alert for today open shift before close+1h', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'open')]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 16, 30), mockDb);
  assert.equal(r.cash_not_closed.length, 0);
});

await test('alert for today open shift after close+1h', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'open')]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 17, 1), mockDb);
  assert.ok(r.cash_not_closed.some(x => x.kind === 'open' && x.shift_id === 's1'));
});

await test('no_shift kind when branch was open but no shift exists', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-23', 17, 1), mockDb);
  assert.ok(r.cash_not_closed.some(x => x.kind === 'no_shift'));
});

await test('cross-midnight close: no alert at 01:30 for close_time=02:00', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '02:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'open')]);
  const r = await getBranchControl([BID], new Date('2024-12-23T20:30:00.000Z'), mockDb);
  assert.equal(r.cash_not_closed.length, 0);
});

await test('cross-midnight close: no overdue at 03:30 for today (past_day next day)', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '02:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'open')]);
  const r = await getBranchControl([BID], new Date('2024-12-23T22:30:00.000Z'), mockDb);
  assert.equal(r.cash_not_closed.length, 0);
});

// cash_diff
await test('no cash_diff for closed shift with zero difference', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'closed', 0)]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 17, 0), mockDb);
  assert.equal(r.cash_diff.length, 0);
});

await test('cash_diff for closed shift with non-zero difference', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'closed', -500)]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 17, 0), mockDb);
  assert.ok(r.cash_diff.some(x => x.shift_id === 's1' && x.difference === -500));
});

await test('no cash_diff when z_report success card exists', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', [shift('s1', '2024-12-23', 'closed', -500)]);
  mockTable('bp_cards', [bpCard('c1', 'z_report', '2024-12-23', 'success', 's1')]);
  const r = await getBranchControl([BID], utc5('2024-12-23', 17, 0), mockDb);
  assert.equal(r.cash_diff.length, 0);
});

// no_schedule
await test('reports no_schedule when no hours configured', async () => {
  mockTable('crm_branch_hours', []);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-23', 10, 0), mockDb);
  assert.ok(r.no_schedule.includes(BID));
});

await test('no no_schedule when hours exist', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-23', 10, 0), mockDb);
  assert.equal(r.no_schedule.length, 0);
});

// exception day
await test('exception closed: no shift_not_accepted on day-off', async () => {
  mockTable('crm_branch_hours', [hours(1, '09:00', '21:00')]);
  mockTable('crm_branch_hours_exceptions', [{ branch_id: BID, day: '2024-12-23', is_open: false, note: 'Выходной' }]);
  mockTable('crm_cash_shifts', []);
  const r = await getBranchControl([BID], utc5('2024-12-23', 12, 0), mockDb);
  assert.equal(r.shift_not_accepted.length, 0);
  assert.equal(r.cash_not_closed.length, 0);
});

// two branches
await test('two branches: independent results', async () => {
  const BID2 = '00000000-0000-0000-0000-000000000002';
  mockTable('crm_branch_hours', [
    hours(1, '09:00', '21:00'),
    { branch_id: BID2, weekday: 1, is_open: true, open_time: '10:00', close_time: '20:00' },
  ]);
  mockTable('crm_cash_shifts', [
    shift('s1', '2024-12-23', 'open'),
    { id: 's2', branch_id: BID2, shift_date: '2024-12-23', number: 1, closing_no: null, opened_by: 'Test2', opened_at: null, status: 'closed', expected_cash: 0, counted_cash: 0, difference: 0 },
  ]);
  const r = await getBranchControl([BID, BID2], utc5('2024-12-23', 17, 1), mockDb);
  assert.ok(r.cash_not_closed.some(x => x.branch_id === BID));
  assert.ok(!r.cash_not_closed.some(x => x.branch_id === BID2));
});

await test('empty branchIds returns empty result', async () => {
  const r = await getBranchControl([], new Date(), mockDb);
  assert.equal(r.cash_not_closed.length, 0);
  assert.equal(r.shift_not_accepted.length, 0);
  assert.equal(r.cash_diff.length, 0);
  assert.equal(r.no_schedule.length, 0);
});

// ── Summary ───────────────────────────────────────────────────────────────────
console.log(`\nbranchControl tests: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

} // end main
main().catch(e => { console.error(e); process.exit(1); });
