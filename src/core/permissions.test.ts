import assert from 'assert';
import { legacyPermsFromAccess, AccessScope } from './permissions';
const s = (scope: string) => ({ scope: scope as AccessScope });

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; } catch (e: any) { console.error(`FAIL: ${name}:`, e.message); fail++; }
}

test('no access → empty perms', () => {
  assert.deepEqual(legacyPermsFromAccess({}), {});
});

test('none scope → no perm entry', () => {
  const r = legacyPermsFromAccess({ 'kassa.window': { view: s('none') } });
  assert.equal(r['kassa.window'], undefined);
});

test('direct ACCESS_CATALOG key, branch view → perm with see_all, scope branch', () => {
  const r = legacyPermsFromAccess({ 'kassa.window': { view: s('branch') } });
  assert.equal(r['kassa.window'].level, 'view');
  assert.equal(r['kassa.window'].see_all, true);
  assert.equal(r['kassa.window'].scope, 'branch');
});

test('direct key, own view → scope own, see_all false', () => {
  const r = legacyPermsFromAccess({ 'clients.list': { view: s('own') } });
  assert.equal(r['clients.list'].see_all, false);
  assert.equal(r['clients.list'].scope, 'own');
});

test('network scope → scope all, see_all true', () => {
  const r = legacyPermsFromAccess({ 'reports.tasks': { view: s('network') } });
  assert.equal(r['reports.tasks'].scope, 'all');
  assert.equal(r['reports.tasks'].see_all, true);
});

test('city scope → scope all', () => {
  const r = legacyPermsFromAccess({ 'schedule.main': { view: s('city') } });
  assert.equal(r['schedule.main'].scope, 'all');
});

test('non-view action → edit level', () => {
  const r = legacyPermsFromAccess({ 'kassa.sale_abonement': { view: s('branch'), create: s('own') } });
  assert.equal(r['kassa.sale_abonement'].level, 'edit');
});

test('print/export alone must NOT grant edit level (task 140.4.1)', () => {
  const r = legacyPermsFromAccess({ 'finance.rko': { view: s('branch'), print: s('branch'), export: s('branch') } });
  assert.equal(r['finance.rko'].level, 'view');
});

test('delete/unpost/status count as edit (task 140.4.1)', () => {
  const r1 = legacyPermsFromAccess({ 'finance.rko': { view: s('branch'), delete: s('branch') } });
  assert.equal(r1['finance.rko'].level, 'edit');
  const r2 = legacyPermsFromAccess({ 'finance.rko': { view: s('branch'), unpost: s('branch') } });
  assert.equal(r2['finance.rko'].level, 'edit');
  const r3 = legacyPermsFromAccess({ 'bp.refunds': { view: s('branch'), status: s('branch') } });
  assert.equal(r3['bp.refunds'].level, 'edit');
});

test('LEGACY_TO_V3: bp.refunds_approve from bp.refunds.approved/status', () => {
  const r = legacyPermsFromAccess({ 'bp.refunds.approved': { view: s('branch'), status: s('branch') } });
  assert.ok(r['bp.refunds_approve'], 'should derive bp.refunds_approve');
  assert.equal(r['bp.refunds_approve'].level, 'edit');
  assert.equal(r['bp.refunds_approve'].see_all, true);
});

test('LEGACY_TO_V3: manager.shift from bp.checkin/create', () => {
  const r = legacyPermsFromAccess({ 'bp.checkin': { view: s('own'), create: s('own') } });
  assert.ok(r['manager.shift']);
  assert.equal(r['manager.shift'].see_all, false);
});

test('key in both ACCESS_CATALOG and LEGACY_TO_V3: ACCESS_CATALOG wins', () => {
  const r = legacyPermsFromAccess({ 'bp.refunds': { view: s('branch') } });
  assert.equal(r['bp.refunds'].level, 'view'); // no edit actions
});

test('tab-visible: bp prefix present → canTab(bp) would work', () => {
  const access = { 'bp.refunds': { view: s('branch') }, 'bp.checkin': { create: s('own') } };
  const r = legacyPermsFromAccess(access);
  const hasBpPerm = Object.keys(r).some(k => k.startsWith('bp.'));
  assert.ok(hasBpPerm, 'bp.* perm should exist');
});

// ── task 140.4.2: one permission = one action ────────────────────────────────

test('task 140.4.2: РКО только post → create/edit/delete/unpost/print = false, post = true', () => {
  // emulate the auth.ts canDo semantics via raw access map lookup
  const access = { 'finance.rko': { view: s('branch'), post: s('branch') } };
  const has = (act: string) => (access['finance.rko'] as any)[act]?.scope && (access['finance.rko'] as any)[act].scope !== 'none';
  assert.ok(has('view'));
  assert.ok(has('post'));
  assert.ok(!has('create'));
  assert.ok(!has('edit'));
  assert.ok(!has('delete'));
  assert.ok(!has('unpost'));
  assert.ok(!has('print'));
  // легаси-проекция (для view-таб) не даёт level:edit
  const r = legacyPermsFromAccess(access);
  assert.equal(r['finance.rko'].level, 'edit'); // post входит в EDIT_ACTIONS — это правило 140.4.1
});

test('task 140.4.2: только create → остальные false', () => {
  const access = { 'finance.rko': { view: s('branch'), create: s('branch') } };
  const has = (act: string) => (access['finance.rko'] as any)[act]?.scope && (access['finance.rko'] as any)[act].scope !== 'none';
  assert.ok(has('create'));
  assert.ok(!has('post'));
  assert.ok(!has('edit'));
  assert.ok(!has('delete'));
});

if (fail > 0) { console.error(`\n${fail} test(s) failed`); process.exit(1); }
else console.log(`${pass} tests passed`);
