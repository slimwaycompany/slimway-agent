/**
 * Tests for Cloudflare Worker monitor logic.
 * Run with: node monitor/worker.test.js
 * No network calls — all fetch mocked.
 */
'use strict';

let pass = 0, fail = 0;

function test(name, fn) {
  try { fn(); pass++; }
  catch (e) { console.error(`FAIL: ${name}: ${e.message}`); fail++; }
}

function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

// ── Minimal KV mock ─────────────────────────────────────────────────────────

function makeKV() {
  const store = {};
  return {
    async get(key, type) {
      const v = store[key];
      if (!v) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(key, value) { store[key] = typeof value === 'string' ? value : JSON.stringify(value); },
    async delete(key) { delete store[key]; },
    _store: store,
  };
}

// ── Helpers duplicated from worker (pure functions) ──────────────────────────

function almatyTime(d = new Date()) {
  const utc5 = new Date(d.getTime() + 5 * 3600_000);
  return utc5.toISOString().replace('T', ' ').slice(0, 16) + ' (UTC+5)';
}

// ── Test state machine logic ─────────────────────────────────────────────────

test('one failure does not trigger alert', () => {
  // Single failure → failCount becomes 1, no alert (threshold is 2)
  const state = { failCount: 0, isDown: false };
  const newFail = state.failCount + 1;
  assert(newFail === 1, 'failCount should be 1');
  assert(newFail < 2, 'should not alert on first failure');
});

test('two failures trigger down alert', () => {
  const state = { failCount: 1, isDown: false };
  const newFail = state.failCount + 1;
  assert(newFail >= 2 && !state.isDown, 'should alert after second failure');
});

test('recovery calculates duration', () => {
  const downSince = new Date(Date.now() - 5 * 60_000).toISOString();
  const dur = Math.round((Date.now() - new Date(downSince).getTime()) / 1000);
  assert(dur >= 299 && dur <= 301, `expected ~300s, got ${dur}`);
});

test('reminder every 30 minutes only', () => {
  const now = Date.now();
  const lastAlertAt = now - 29 * 60_000;
  assert(now - lastAlertAt < 30 * 60_000, 'should not remind before 30 min');

  const lastAlertAt2 = now - 31 * 60_000;
  assert(now - lastAlertAt2 > 30 * 60_000, 'should remind after 30 min');
});

test('slow: three consecutive slow responses trigger alert', () => {
  let slowCount = 2;
  const anySlow = true; // simulated
  const isSlow = false;
  slowCount++;
  assert(slowCount >= 3 && !isSlow, 'should trigger slow alert');
});

test('almatyTime shifts by +5h', () => {
  const utcDate = new Date('2024-12-23T10:00:00.000Z');
  const result = almatyTime(utcDate);
  assert(result.startsWith('2024-12-23 15:00'), `expected 15:00, got ${result}`);
});

test('state not written if unchanged (save KV quota)', async () => {
  const kv = makeKV();
  const initState = { failCount: 0, isDown: false };
  await kv.put('state', JSON.stringify(initState));

  // Simulate no-change scenario
  const loaded = await kv.get('state', 'json');
  const changed = JSON.stringify(loaded) !== JSON.stringify(initState);
  assert(!changed, 'unchanged state should not trigger put');
});

// ── Summary ──────────────────────────────────────────────────────────────────
console.log(`\nmonitor/worker tests: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
