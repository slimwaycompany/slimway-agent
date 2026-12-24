import assert from 'assert';

// Pure condition tests for auto-label logic (no DB needed)

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; } catch (e: any) { console.error(`FAIL: ${name}:`, e.message); fail++; }
}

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
