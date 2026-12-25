import { todayUtc5, validateShift, ShiftError, type ShiftRow } from './cashShift';

const BRANCH = '00000000-0000-0000-0000-000000000001';
const OTHER  = '00000000-0000-0000-0000-000000000002';

async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

async function run() {
  console.log('cashShift tests');
  const today = todayUtc5();
  const yesterday = new Date(Date.now() + 5 * 3600_000 - 86400_000);
  const yd = `${yesterday.getUTCFullYear()}-${String(yesterday.getUTCMonth()+1).padStart(2,'0')}-${String(yesterday.getUTCDate()).padStart(2,'0')}`;

  await test('todayUtc5: returns YYYY-MM-DD', () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`Bad format: ${today}`);
  });

  const base: ShiftRow = { id: 's1', number: 1, opened_by: 'X', opened_at: new Date().toISOString(), shift_date: today, branch_id: BRANCH, status: 'open' };

  await test('validateShift: today open shift passes', () => {
    const s = validateShift(base, BRANCH, today);
    if (s.id !== 's1') throw new Error('wrong id');
  });

  await test('validateShift: null → NO_SHIFT', () => {
    try { validateShift(null, BRANCH, today); throw new Error('should throw'); }
    catch (e) { if (!(e instanceof ShiftError) || (e.body as any).code !== 'NO_SHIFT') throw e; }
  });

  await test('validateShift: closed → NO_SHIFT', () => {
    try { validateShift({ ...base, status: 'closed' }, BRANCH, today); throw new Error('should throw'); }
    catch (e) { if (!(e instanceof ShiftError) || (e.body as any).code !== 'NO_SHIFT') throw e; }
  });

  await test('validateShift: yesterday → SHIFT_PAST_DAY with shift info', () => {
    try { validateShift({ ...base, number: 7, shift_date: yd }, BRANCH, today); throw new Error('should throw'); }
    catch (e) {
      if (!(e instanceof ShiftError)) throw e;
      if ((e.body as any).code !== 'SHIFT_PAST_DAY') throw new Error(`expected SHIFT_PAST_DAY, got ${(e.body as any).code}`);
      if (!(e.body as any).shift?.number) throw new Error('shift info missing in body');
    }
  });

  await test('validateShift: other branch → SHIFT_OTHER_BRANCH', () => {
    try { validateShift({ ...base, branch_id: OTHER }, BRANCH, today); throw new Error('should throw'); }
    catch (e) { if (!(e instanceof ShiftError) || (e.body as any).code !== 'SHIFT_OTHER_BRANCH') throw e; }
  });

  console.log('All cashShift tests passed.');
}

run().catch(e => { console.error(e); process.exit(1); });
