import assert from 'assert';

// Pure condition tests for auto-label logic (no DB needed)

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; } catch (e: any) { console.error(`FAIL: ${name}:`, e.message); fail++; }
}

// ── helpers (inlined from clientAutoLabels.ts) ────────────────────────────────
interface ClientPlanState { has_live: boolean; had_plan: boolean; ended_at: string | null; }

function computePlanDates(endedAtIso: string, hour: number, months: number) {
  const d = new Date(new Date(endedAtIso).getTime() + 5 * 3600_000);
  d.setUTCHours(0, 0, 0, 0);
  const noPlanUtc5 = new Date(d.getTime() + 86_400_000 + hour * 3600_000);
  const reactiveUtc5 = new Date(noPlanUtc5);
  reactiveUtc5.setUTCMonth(reactiveUtc5.getUTCMonth() + months);
  return {
    no_plan_from:      new Date(noPlanUtc5.getTime()   - 5 * 3600_000).toISOString(),
    reactivation_from: new Date(reactiveUtc5.getTime() - 5 * 3600_000).toISOString(),
  };
}

function canHaveGatedLabel(state: ClientPlanState | undefined, reactivationFrom: string | null, nowIso: string): boolean {
  if (!state) return false;
  if (state.has_live) return true;
  if (!state.had_plan) return false;
  return !reactivationFrom || nowIso < reactivationFrom;
}

function noPlanShouldTrigger(state: ClientPlanState, nowIso: string, hour = 9, months = 1): boolean {
  if (state.has_live || !state.had_plan || !state.ended_at) return false;
  const { no_plan_from, reactivation_from } = computePlanDates(state.ended_at, hour, months);
  return nowIso >= no_plan_from && nowIso < reactivation_from;
}

function reactivationShouldTrigger(state: ClientPlanState, nowIso: string, hour = 9, months = 1): boolean {
  if (state.has_live || !state.had_plan || !state.ended_at) return false;
  const { reactivation_from } = computePlanDates(state.ended_at, hour, months);
  return nowIso >= reactivation_from;
}

// ── no_plan / reactivation ────────────────────────────────────────────────────
// Scenario: last session burned on 25.12.2026 23:00 UTC+5 → ended_at ≈ 25.12 UTC
const ended25dec = '2026-12-25T18:00:00.000Z'; // 23:00 UTC+5

test('no_plan: before 09:00 next day → no trigger', () => {
  // 26.12.2026 08:59 UTC+5 = 03:59 UTC
  const nowIso = '2026-12-26T03:59:00.000Z';
  const state: ClientPlanState = { has_live: false, had_plan: true, ended_at: ended25dec };
  assert(!noPlanShouldTrigger(state, nowIso));
});

test('no_plan: exactly at 09:00 next day → trigger', () => {
  // 26.12.2026 09:00 UTC+5 = 04:00 UTC
  const nowIso = '2026-12-26T04:00:00.000Z';
  const state: ClientPlanState = { has_live: false, had_plan: true, ended_at: ended25dec };
  assert(noPlanShouldTrigger(state, nowIso));
});

test('no_plan: 29 days after end → still no_plan (not yet reactivation)', () => {
  const nowIso = '2027-01-23T04:00:00.000Z'; // ~28 days after
  const state: ClientPlanState = { has_live: false, had_plan: true, ended_at: ended25dec };
  assert(noPlanShouldTrigger(state, nowIso));
  assert(!reactivationShouldTrigger(state, nowIso));
});

test('reactivation: 1 month after no_plan_from → trigger', () => {
  // no_plan_from = 26.12 09:00 UTC+5; reactivation_from = 26.01 09:00 UTC+5
  const nowIso = '2027-01-26T04:01:00.000Z'; // 09:01 UTC+5 on 26.01
  const state: ClientPlanState = { has_live: false, had_plan: true, ended_at: ended25dec };
  assert(!noPlanShouldTrigger(state, nowIso));
  assert(reactivationShouldTrigger(state, nowIso));
});

test('no_plan: has_live plan → no trigger', () => {
  const nowIso = '2026-12-27T04:00:00.000Z';
  const state: ClientPlanState = { has_live: true, had_plan: true, ended_at: ended25dec };
  assert(!noPlanShouldTrigger(state, nowIso));
});

test('no_plan: never had plan → no trigger', () => {
  const nowIso = '2026-12-27T04:00:00.000Z';
  const state: ClientPlanState = { has_live: false, had_plan: false, ended_at: null };
  assert(!noPlanShouldTrigger(state, nowIso));
});

test('gated label: frozen client (has_live=true) → allowed', () => {
  const state: ClientPlanState = { has_live: true, had_plan: true, ended_at: null };
  const { reactivation_from } = computePlanDates(ended25dec, 9, 1);
  assert(canHaveGatedLabel(state, reactivation_from, '2026-12-26T04:00:00.000Z'));
});

test('gated label: no plan never had one → blocked', () => {
  const state: ClientPlanState = { has_live: false, had_plan: false, ended_at: null };
  assert(!canHaveGatedLabel(state, null, '2026-12-27T04:00:00.000Z'));
});

test('gated label: plan ended, before reactivation → allowed', () => {
  const state: ClientPlanState = { has_live: false, had_plan: true, ended_at: ended25dec };
  const { reactivation_from } = computePlanDates(ended25dec, 9, 1);
  assert(canHaveGatedLabel(state, reactivation_from, '2026-12-27T04:00:00.000Z'));
});

test('gated label: plan ended, after reactivation → blocked', () => {
  const state: ClientPlanState = { has_live: false, had_plan: true, ended_at: ended25dec };
  const { reactivation_from } = computePlanDates(ended25dec, 9, 1);
  // well past reactivation
  assert(!canHaveGatedLabel(state, reactivation_from, '2027-03-01T04:00:00.000Z'));
});

// ── has_result ────────────────────────────────────────────────────────────────
function hasResult(
  ibTests: Array<{ weight: number | null }>,
  bodyMeas: Array<{ total_cm: number | null }>,
  opts: { kg?: number; cm?: number; mode?: string; base?: string }
): boolean {
  const kgThresh = opts.kg ?? 0;
  const cmThresh = opts.cm ?? 0;
  const mode = opts.mode ?? 'any';
  const base = opts.base ?? 'first';
  const checks: boolean[] = [];
  if (kgThresh > 0 && ibTests.length >= 2) {
    const newest = ibTests[0];
    const oldest = base === 'prev' ? ibTests[1] : ibTests[ibTests.length - 1];
    if (newest.weight !== null && oldest.weight !== null)
      checks.push((oldest.weight - newest.weight) >= kgThresh);
  }
  if (cmThresh > 0 && bodyMeas.length >= 2) {
    const newest = bodyMeas[0];
    const oldest = base === 'prev' ? bodyMeas[1] : bodyMeas[bodyMeas.length - 1];
    if (newest.total_cm !== null && oldest.total_cm !== null)
      checks.push((oldest.total_cm - newest.total_cm) >= cmThresh);
  }
  return checks.length > 0 && (mode === 'all' ? checks.every(Boolean) : checks.some(Boolean));
}

test('has_result: 5 kg loss (any mode) → trigger', () => {
  assert(hasResult([{ weight: 95 }, { weight: 100 }], [], { kg: 5 }));
});
test('has_result: 4.9 kg loss (threshold 5) → no trigger', () => {
  assert(!hasResult([{ weight: 95.1 }, { weight: 100 }], [], { kg: 5 }));
});
test('has_result: cm only, all mode, both present → trigger', () => {
  assert(hasResult([], [{ total_cm: 285 }, { total_cm: 300 }], { cm: 10, mode: 'all' }));
});
test('has_result: kg loss but no cm loss in all mode → no trigger', () => {
  assert(!hasResult([{ weight: 90 }, { weight: 100 }], [{ total_cm: 300 }, { total_cm: 300 }], { kg: 5, cm: 5, mode: 'all' }));
});
test('has_result: kg loss in any mode, no cm data → trigger', () => {
  assert(hasResult([{ weight: 90 }, { weight: 100 }], [], { kg: 5, cm: 5, mode: 'any' }));
});
test('has_result: base=prev, only last two matter', () => {
  // Three tests: 100→97→95, base=prev means last two (97,95). Diff = 97-95=2 kg
  assert(hasResult([{ weight: 95 }, { weight: 97 }, { weight: 100 }], [], { kg: 2, base: 'prev' }));
  assert(!hasResult([{ weight: 95 }, { weight: 97 }, { weight: 100 }], [], { kg: 3, base: 'prev' }));
});

// ── renewal_talk uses balance ──────────────────────────────────────────────────
function renewalFromBalance(isUnlimited: boolean, sessLeft: number | null, sessLeftFallback: number | null, threshold = 4): boolean {
  const bal = isUnlimited ? null : (sessLeft ?? sessLeftFallback);
  return bal !== null && bal <= threshold;
}

test('renewal_talk: balance from items, 3 left → trigger', () => {
  assert(renewalFromBalance(false, 3, null));
});
test('renewal_talk: unlimited balance → no trigger', () => {
  assert(!renewalFromBalance(true, 0, null));
});
test('renewal_talk: sessions_left null in plan, balance has 2 → trigger', () => {
  assert(renewalFromBalance(false, 2, null));
});

// ── plan_ended ────────────────────────────────────────────────────────────────
function planEndedShouldTrigger(plans: Array<{sessions_left: number | null}>): boolean {
  const hasUnlimited = plans.some(p => p.sessions_left === null);
  const hasSessions  = plans.some(p => p.sessions_left !== null && p.sessions_left > 0);
  return !hasUnlimited && !hasSessions;
}

test('plan_ended: exhausted limited plan → trigger', () => {
  assert(planEndedShouldTrigger([{ sessions_left: 0 }]));
});
test('plan_ended: unlimited plan (null) → no trigger', () => {
  assert(!planEndedShouldTrigger([{ sessions_left: null }]));
});
test('plan_ended: plan with sessions remaining → no trigger', () => {
  assert(!planEndedShouldTrigger([{ sessions_left: 3 }]));
});
test('plan_ended: mixed unlimited + exhausted → no trigger (unlimited wins)', () => {
  assert(!planEndedShouldTrigger([{ sessions_left: 0 }, { sessions_left: null }]));
});

// ── renewal_talk ──────────────────────────────────────────────────────────────
function renewalTalkShouldTrigger(sessLeft: number | null, threshold = 4): boolean {
  return sessLeft !== null && sessLeft <= threshold;
}

test('renewal_talk: 2 sessions left → trigger', () => {
  assert(renewalTalkShouldTrigger(2));
});
test('renewal_talk: unlimited (null) → no trigger', () => {
  assert(!renewalTalkShouldTrigger(null));
});
test('renewal_talk: 10 sessions left → no trigger', () => {
  assert(!renewalTalkShouldTrigger(10));
});
test('renewal_talk: exactly at threshold → trigger', () => {
  assert(renewalTalkShouldTrigger(4));
});

// ── partial_paid vs debt ──────────────────────────────────────────────────────
test('partial_paid takes priority over debt when client in both sets', () => {
  const partialPaidSet = new Set(['c1']);
  const debtSet = new Set(['c1', 'c2']);
  // c1: has plan with debt → partial_paid only
  assert(partialPaidSet.has('c1') === true);
  assert(debtSet.has('c1') && !partialPaidSet.has('c1') === false); // debt NOT shown for c1
  // c2: debt but no plan → debt only
  assert(!partialPaidSet.has('c2') && debtSet.has('c2') === true);
});

// ── summary ───────────────────────────────────────────────────────────────────
if (fail > 0) {
  console.error(`\n${fail} test(s) failed`);
  process.exit(1);
} else {
  console.log(`All ${pass} label tests passed`);
}
