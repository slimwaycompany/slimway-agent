import assert from 'assert';
import { BP_PROCESS_MAP, BP_STAGE_EDITABLE, type BpProcess, type BpStage } from './bpProcesses';

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; } catch (e: any) { console.error(`FAIL: ${name}:`, e.message); fail++; }
}

// ── BP_STAGE_EDITABLE coverage ────────────────────────────────────────────────

test('z_report.new: no editable fields, can add files', () => {
  const p = BP_STAGE_EDITABLE['z_report.new']!;
  assert.deepEqual(p.editableFields, []);
  assert.equal(p.canFilesAdd, true);
});

test('z_report.review: no worker files, approver can add', () => {
  const p = BP_STAGE_EDITABLE['z_report.review']!;
  assert.equal(p.canFilesAdd, false);
  assert.equal(p.approverFilesAdd, true);
});

test('shift_accept.new: has denomination + comment fields', () => {
  const p = BP_STAGE_EDITABLE['shift_accept.new']!;
  assert.ok(p.editableFields.includes('data.denominations'));
  assert.ok(p.editableFields.includes('data.comment'));
  assert.equal(p.canFilesAdd, true);
});

test('expense.new: amount and core fields editable', () => {
  const p = BP_STAGE_EDITABLE['expense.new']!;
  assert.ok(p.editableFields.includes('amount'));
  assert.ok(p.editableFields.includes('title'));
  assert.ok(p.editableFields.includes('data.purpose'));
  assert.equal(p.canFilesAdd, true);
});

test('expense.considering: worker cannot add files, approver can', () => {
  const p = BP_STAGE_EDITABLE['expense.considering']!;
  assert.equal(p.canFilesAdd, false);
  assert.equal(p.approverFilesAdd, true);
  assert.deepEqual(p.editableFields, []);
});

test('client_statement.new: note, freeze_from, freeze_days editable', () => {
  const p = BP_STAGE_EDITABLE['client_statement.new']!;
  assert.ok(p.editableFields.includes('data.note'));
  assert.ok(p.editableFields.includes('data.freeze_from'));
  assert.ok(p.editableFields.includes('data.freeze_days'));
});

// ── BP_PROCESS_MAP transitions ─────────────────────────────────────────────────

test('z_report transitions: new→review is author', () => {
  const cfg = BP_PROCESS_MAP.get('z_report' as BpProcess)!;
  const tx = (cfg.transitions['new' as BpStage] ?? []).find(t => t.to === 'review');
  assert.ok(tx, 'transition new→review exists');
  assert.equal(tx!.who, 'author');
});

test('z_report transitions: review→success requires result', () => {
  const cfg = BP_PROCESS_MAP.get('z_report' as BpProcess)!;
  const tx = (cfg.transitions['review' as BpStage] ?? []).find(t => t.to === 'success');
  assert.ok(tx, 'transition review→success exists');
  assert.equal(tx!.who, 'approver');
  assert.equal(tx!.requireResult, true);
});

test('expense: wait_docs→review requires file', () => {
  const cfg = BP_PROCESS_MAP.get('expense' as BpProcess)!;
  const tx = (cfg.transitions['wait_docs' as BpStage] ?? []).find(t => t.to === 'review');
  assert.ok(tx, 'transition wait_docs→review exists');
  assert.equal(tx!.requireFile, true);
});

test('expense: terminal stages include success and rejected', () => {
  const cfg = BP_PROCESS_MAP.get('expense' as BpProcess)!;
  assert.ok(cfg.terminalStages.includes('success'));
  assert.ok(cfg.terminalStages.includes('rejected'));
});

test('checkin: terminal stage is success only', () => {
  const cfg = BP_PROCESS_MAP.get('checkin' as BpProcess)!;
  assert.deepEqual(cfg.terminalStages, ['success']);
});

test('client_statement: in_work→rejected requires comment', () => {
  const cfg = BP_PROCESS_MAP.get('client_statement' as BpProcess)!;
  const tx = (cfg.transitions['in_work' as BpStage] ?? []).find(t => t.to === 'rejected');
  assert.ok(tx);
  assert.equal(tx!.requireComment, true);
});

test('no stage perm for terminal stages', () => {
  // success and rejected should NOT be in BP_STAGE_EDITABLE (they are terminal)
  for (const proc of ['z_report', 'expense', 'client_statement'] as BpProcess[]) {
    const cfg = BP_PROCESS_MAP.get(proc)!;
    for (const stage of cfg.terminalStages) {
      const key = `${proc}.${stage}`;
      assert.equal(BP_STAGE_EDITABLE[key], undefined, `${key} should not have editable perm`);
    }
  }
});

// ── Summary ───────────────────────────────────────────────────────────────────
console.log(`\nbpCardRights tests: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
