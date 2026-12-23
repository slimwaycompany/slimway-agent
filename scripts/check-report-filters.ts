#!/usr/bin/env npx tsx
// Run: npx tsx scripts/check-report-filters.ts
// Tests filter logic without a live DB (pure function tests).

// ── Types (mirrored from production) ──────────────────────────────────────────

type FilterOp = 'eq' | 'in' | 'not_in' | 'contains';
interface ActiveFilter { field: string; enabled: boolean; op: FilterOp; values: string[]; labels?: string[] }
interface Period { from?: string; to?: string; at?: string; time?: string }
interface Settings { period: Period; filters: ActiveFilter[]; group: string[]; detail: boolean }

// ── settingsToParam: mirrors production reportFetchers.ts ─────────────────────

function settingsToParam(s: Settings): string {
  const filters = s.filters
    .filter(f => f.enabled && f.values.length > 0)
    .map(f => ({ field: f.field, op: f.op, values: f.values }));
  return JSON.stringify({ period: s.period, filters, group: s.group, detail: s.detail });
}

// ── filterBranches: mirrors production resolveBranches branch-filter logic ────

interface Branch { id: string; name: string; city_id: string | null; city: string | null }

function filterBranches(branches: Branch[], cityFilter: ActiveFilter | null, branchFilter: ActiveFilter | null): string[] {
  let result = [...branches];
  if (cityFilter && cityFilter.values.length > 0) {
    const vals = cityFilter.values.map(v => v.toLowerCase());
    if (cityFilter.op === 'in') {
      result = result.filter(b =>
        (b.city_id != null && vals.includes(String(b.city_id).toLowerCase())) ||
        (b.city != null && vals.includes(b.city.toLowerCase())));
    } else if (cityFilter.op === 'not_in') {
      result = result.filter(b =>
        !(b.city_id != null && vals.includes(String(b.city_id).toLowerCase())) &&
        !(b.city != null && vals.includes(b.city.toLowerCase())));
    }
  }
  if (branchFilter && branchFilter.values.length > 0) {
    const vals = branchFilter.values.map(v => v.toLowerCase());
    if (branchFilter.op === 'in') {
      result = result.filter(b => vals.includes(b.id.toLowerCase()) || (b.name && vals.includes(b.name.toLowerCase())));
    } else if (branchFilter.op === 'not_in') {
      result = result.filter(b => !vals.includes(b.id.toLowerCase()) && (!b.name || !vals.includes(b.name.toLowerCase())));
    }
  }
  return result.map(b => b.id);
}

// ── Test harness ──────────────────────────────────────────────────────────────

let pass = 0, fail = 0;
function ok(label: string, cond: boolean) {
  const icon = cond ? '✅' : '❌';
  console.log(`${icon} ${label}`);
  cond ? pass++ : fail++;
}

// ── Mock data ─────────────────────────────────────────────────────────────────

const BRANCHES: Branch[] = [
  { id: 'br1', name: 'Филиал Алматы',  city_id: 'city1', city: 'Алматы' },
  { id: 'br2', name: 'Филиал Астана',  city_id: 'city2', city: 'Астана' },
];

// ── 1. settingsToParam encodes all enabled filter values ──────────────────────

console.log('\n--- settingsToParam ---');

const settings: Settings = {
  period: { from: '2026-12-01', to: '2026-12-23' },
  filters: [
    { field: 'branch',  enabled: true,  op: 'in', values: ['br1', 'br2'] },
    { field: 'account', enabled: false, op: 'eq', values: ['cash'] },
    { field: 'city',    enabled: true,  op: 'not_in', values: ['city1'] },
  ],
  group: ['branch'],
  detail: false,
};

const paramStr = settingsToParam(settings);
const parsed = JSON.parse(paramStr);

ok('period preserved',           parsed.period?.from === '2026-12-01');
ok('enabled filter included',    parsed.filters.length === 2);
ok('disabled filter excluded',   !parsed.filters.find((f: any) => f.field === 'account'));
ok('all values included (br)',   parsed.filters.find((f: any) => f.field === 'branch')?.values?.length === 2);
ok('op preserved (not_in)',      parsed.filters.find((f: any) => f.field === 'city')?.op === 'not_in');
ok('labels NOT in param',        !JSON.stringify(parsed).includes('"labels"'));

// ── 2. City filter with 'in' ──────────────────────────────────────────────────

console.log('\n--- city filter: in ---');

const cityIn: ActiveFilter = { field: 'city', enabled: true, op: 'in', values: ['city1', 'city2'] };
const r1 = filterBranches(BRANCHES, cityIn, null);
ok("'in' city1+city2: both branches",   r1.length === 2);
ok("'in' city1+city2: br1 included",    r1.includes('br1'));
ok("'in' city1+city2: br2 included",    r1.includes('br2'));

const cityInOne: ActiveFilter = { field: 'city', enabled: true, op: 'in', values: ['city1'] };
const r2 = filterBranches(BRANCHES, cityInOne, null);
ok("'in' city1 only: 1 branch",         r2.length === 1 && r2[0] === 'br1');

// ── 3. City filter with 'not_in' ──────────────────────────────────────────────

console.log('\n--- city filter: not_in ---');

const cityNotIn: ActiveFilter = { field: 'city', enabled: true, op: 'not_in', values: ['city1'] };
const r3 = filterBranches(BRANCHES, cityNotIn, null);
ok("'not_in' city1: excludes br1",      !r3.includes('br1'));
ok("'not_in' city1: keeps br2",         r3.includes('br2'));

// ── 4. Branch filter with 'in' ────────────────────────────────────────────────

console.log('\n--- branch filter: in ---');

const brIn: ActiveFilter = { field: 'branch', enabled: true, op: 'in', values: ['br1'] };
const r4 = filterBranches(BRANCHES, null, brIn);
ok("branch 'in' br1: only br1",         r4.length === 1 && r4[0] === 'br1');

const brInBoth: ActiveFilter = { field: 'branch', enabled: true, op: 'in', values: ['br1', 'br2'] };
const r5 = filterBranches(BRANCHES, null, brInBoth);
ok("branch 'in' br1+br2: both",         r5.length === 2);

// ── 5. Branch filter with 'not_in' ────────────────────────────────────────────

console.log('\n--- branch filter: not_in ---');

const brNotIn: ActiveFilter = { field: 'branch', enabled: true, op: 'not_in', values: ['br1'] };
const r6 = filterBranches(BRANCHES, null, brNotIn);
ok("branch 'not_in' br1: excludes br1", !r6.includes('br1'));
ok("branch 'not_in' br1: keeps br2",    r6.includes('br2'));

// ── 6. Out-of-scope 403 logic ─────────────────────────────────────────────────

console.log('\n--- out-of-scope 403 ---');

function checkOutOfScope(sessionBranches: string[], requestedBranches: string[]): boolean {
  return requestedBranches.some(id => !sessionBranches.includes(id));
}
ok("out-of-scope → 403 (session=br1, request=br2)", checkOutOfScope(['br1'], ['br2']));
ok("in-scope → allowed (session=br1,br2, request=br1)", !checkOutOfScope(['br1', 'br2'], ['br1']));
ok("empty request → no 403",                           !checkOutOfScope(['br1'], []));

// ── 7. All filter values reach the JSON param ─────────────────────────────────

console.log('\n--- all values in s param ---');

const multiValSettings: Settings = {
  period: { from: '2026-12-01', to: '2026-12-23' },
  filters: [
    { field: 'branch',    enabled: true, op: 'in',     values: ['br1', 'br2'] },
    { field: 'warehouse', enabled: true, op: 'in',     values: ['wh1', 'wh2'] },
    { field: 'account',   enabled: true, op: 'not_in', values: ['Kaspi', 'Kaspi Gold'] },
  ],
  group: [],
  detail: false,
};
const ms = JSON.parse(settingsToParam(multiValSettings));
ok('branch: 2 values in s',    ms.filters.find((f: any) => f.field === 'branch')?.values?.length === 2);
ok('warehouse: 2 values in s', ms.filters.find((f: any) => f.field === 'warehouse')?.values?.length === 2);
ok('account not_in: 2 values', ms.filters.find((f: any) => f.field === 'account')?.values?.length === 2);

// ── Summary ───────────────────────────────────────────────────────────────────

console.log(`\nResult: ${pass}/${pass + fail} passed`);
if (fail > 0) process.exit(1);
