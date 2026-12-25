import { nextRunAt, type RepeatRule } from './tasksDue';

async function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

function isoDate(d: Date) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

// Convert UTC Date to UTC+5 date string for assertion
function utc5DateStr(d: Date) {
  const shifted = new Date(d.getTime() + 5 * 3600_000);
  return isoDate(shifted);
}

async function run() {
  console.log('tasks.test: nextRunAt (UTC+5)');

  await test('daily: next day', () => {
    // 2026-12-25 23:00 UTC = 2026-12-26 04:00 UTC+5
    const from = new Date('2026-12-25T23:00:00Z');
    const r = nextRunAt({ kind: 'daily' }, from)!;
    if (!r) throw new Error('null result');
    // next run should be 2026-12-26 03:00 UTC (= 08:00 UTC+5)
    if (utc5DateStr(r) !== '2026-12-26') throw new Error(`expected 12-26, got ${utc5DateStr(r)}`);
    if (r.getUTCHours() !== 3 || r.getUTCMinutes() !== 0) throw new Error(`expected 03:00 UTC, got ${r.toISOString()}`);
  });

  await test('weekly: finds next matching weekday (UTC+5)', () => {
    // 2026-12-25 is Friday (UTC+5). Rule: weekly on Monday (1).
    const from = new Date('2026-12-25T10:00:00Z');
    const r = nextRunAt({ kind: 'weekly', days: [1] }, from)!;
    if (!r) throw new Error('null');
    // Next Monday UTC+5: 2026-12-28
    if (utc5DateStr(r) !== '2026-12-28') throw new Error(`expected 12-28, got ${utc5DateStr(r)}`);
  });

  await test('weekdays: skips weekend', () => {
    // Friday UTC+5 → next is Monday
    const from = new Date('2026-12-25T10:00:00Z');
    const r = nextRunAt({ kind: 'weekdays' }, from)!;
    if (!r) throw new Error('null');
    if (utc5DateStr(r) !== '2026-12-28') throw new Error(`expected 12-28 (Mon), got ${utc5DateStr(r)}`);
  });

  await test('monthly: same day next month', () => {
    const from = new Date('2026-12-15T10:00:00Z');
    const r = nextRunAt({ kind: 'monthly', day_of_month: 15 }, from)!;
    if (!r) throw new Error('null');
    if (utc5DateStr(r) !== '2027-01-15') throw new Error(`expected 2027-01-15, got ${utc5DateStr(r)}`);
  });

  await test('every_n_days: adds interval days', () => {
    const from = new Date('2026-12-20T10:00:00Z');
    const r = nextRunAt({ kind: 'every_n_days', interval: 7 }, from)!;
    if (!r) throw new Error('null');
    if (utc5DateStr(r) !== '2026-12-27') throw new Error(`expected 12-27, got ${utc5DateStr(r)}`);
  });

  await test('until: returns null if past until date', () => {
    const from = new Date('2026-12-20T10:00:00Z');
    const r = nextRunAt({ kind: 'daily', until: '2026-12-15' }, from);
    if (r !== null) throw new Error(`expected null, got ${r}`);
  });

  await test('legacy freq format: freq daily maps to daily', () => {
    const from = new Date('2026-12-25T10:00:00Z');
    const r = nextRunAt({ freq: 'daily' } as unknown as RepeatRule, from)!;
    if (!r) throw new Error('null');
    if (utc5DateStr(r) !== '2026-12-26') throw new Error(`expected 12-26, got ${utc5DateStr(r)}`);
  });

  console.log('All tasks tests passed.');
}

run().catch(e => { console.error(e); process.exit(1); });
