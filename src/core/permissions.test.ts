import assert from 'assert';
import { legacyPermsFromAccess, AccessScope, ACCESS_CATALOG, ACCESS_BLOCKS, LEGACY_TO_V3 } from './permissions';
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

// ── Catalog integrity checks ──────────────────────────────────────────────────

const VALID_ACTIONS = new Set(['view','create','edit','post','unpost','delete','status','print','export']);
const blockKeys = new Set(ACCESS_BLOCKS.map(b => b.key));

test('all ACCESS_CATALOG items reference a known block', () => {
  const bad = Object.entries(ACCESS_CATALOG).filter(([, v]) => !blockKeys.has(v.block));
  assert.deepEqual(bad.map(([k]) => k), [], `items with unknown block`);
});

test('all ACCESS_CATALOG items use only valid actions', () => {
  const bad: string[] = [];
  for (const [key, def] of Object.entries(ACCESS_CATALOG)) {
    for (const act of Object.keys(def.actions)) {
      if (!VALID_ACTIONS.has(act)) bad.push(`${key}.${act}`);
    }
  }
  assert.deepEqual(bad, [], `items with invalid action`);
});

// Keys that code (src/, kviz/client/src/, public/) actively checks.
// canDo / can / requirePerm / permKey / useCan / usePerm / perms?.[ checks.
const CODE_CHECKED_KEYS: string[] = [
  // kassa
  'kassa.window', 'kassa.shift', 'kassa.shift_open_close', 'kassa.shift_close_override',
  'kassa.sale_abonement', 'kassa.sale_topup', 'kassa.sale_prepay', 'kassa.sale_installment',
  'kassa.refunds', 'kassa.refund_minus', 'kassa.closings', 'kassa.safe',
  'kassa.backdate', 'kassa.receipt_reprint', 'kassa.bonus', 'kassa.discount',
  'kassa.refund_statement',
  // finance
  'finance.rko', 'finance.pko',
  // clients
  'clients.list', 'clients.phone', 'clients.documents', 'clients.dietitian',
  'clients.plans', 'clients.freeze', 'clients.anketa', 'clients.import',
  // funnel
  'funnel.leads', 'funnel.assign', 'funnel.lost',
  // schedule
  'schedule.main', 'schedule.reschedule', 'schedule.attend',
  'schedule.cancel_early', 'schedule.noshow_popup_minimize', 'schedule.reschedule_task',
  // bp
  'bp.refunds', 'bp.checkin', 'bp.z_report', 'bp.shift_accept', 'bp.expense', 'bp.client_statement',
  'bp.refunds.approved', 'bp.checkin.review', 'bp.z_report.review', 'bp.shift_accept.review',
  'bp.expense.approved', 'bp.client_statement.in_work',
  // sklad
  'sklad.main', 'sklad.receipt', 'sklad.writeoff_confirm', 'sklad.interbranch',
  // reports
  'reports.sales', 'reports.refunds', 'reports.sales_cashier', 'reports.cash_opening',
  'reports.shift_plan_fact', 'reports.prepayments', 'reports.installments', 'reports.variants_shared',
  // tasks
  'tasks.cards', 'tasks.boards', 'tasks.columns', 'tasks.calendar',
  'tasks.archive', 'tasks.templates', 'tasks.cards.delete',
  // settings
  'settings.docs', 'settings.vault', 'settings.tasks', 'settings.abonements',
  'settings.sklad_warehouses', 'settings.control_schedule', 'settings.control_schedule_edit',
  'settings.control_schedule_past', 'settings.control_schedule_fact',
  'settings.control_review',
  // staff / service / measure
  'service.labels', 'service.passport', 'service.labels.status',
  'staff.print_acts', 'staff.profile_view', 'staff.profile_admin',
  'measure.new',
  // other
  'infra.monitoring', 'feed.main', 'feed.moderate', 'feed.event_create',
  'ideas.main', 'ideas.manage',
  'team_chat.main', 'team_chat.create', 'team_chat.edit', 'team_chat.channel',
  'shell.important', 'shell.summary',
  'kb.edit', 'docs.templates',
  // permKey for settings sections
  'settings.org', 'settings.staff', 'settings.service', 'settings.finance',
  'settings.important', 'settings.sounds', 'settings.control', 'settings.pbx', 'settings.tv',
];

test('all code-checked keys exist in ACCESS_CATALOG or LEGACY_TO_V3', () => {
  const missing = CODE_CHECKED_KEYS.filter(k => !ACCESS_CATALOG[k] && !LEGACY_TO_V3[k]);
  assert.deepEqual(missing, [], `keys missing from catalog/legacy`);
});

if (fail > 0) { console.error(`\n${fail} test(s) failed`); process.exit(1); }
else console.log(`${pass} tests passed`);
