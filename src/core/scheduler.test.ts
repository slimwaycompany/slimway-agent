import { dateSlot, intervalSlot } from './scheduler';
import { effectiveKind } from '../http/docs';

async function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

async function run() {
  console.log('scheduler + effectiveKind tests');

  // UTC+5 day boundary: UTC 23:30 on 2026-12-25 → UTC+5 04:30 on 2026-12-26
  const utc5ShiftedDate = new Date('2026-12-26T04:30:00Z');

  await test('dateSlot: UTC+5 shifted date returns correct day', () => {
    const slot = dateSlot(utc5ShiftedDate);
    if (slot !== '2026-12-26') throw new Error(`expected 2026-12-26, got ${slot}`);
  });

  await test('intervalSlot: floors to 15-min grid', () => {
    // 04:37 UTC → totalMin=277, floor(277/15)*15=270 → h=4, m=30
    const d = new Date('2026-12-26T04:37:00Z');
    const slot = intervalSlot(d, 15);
    if (slot !== '2026-12-26T04:30') throw new Error(`expected 2026-12-26T04:30, got ${slot}`);
  });

  await test('intervalSlot: floors to 30-min grid', () => {
    // 04:47 UTC → totalMin=287, floor(287/30)*30=270 → h=4, m=30
    const d = new Date('2026-12-26T04:47:00Z');
    const slot = intervalSlot(d, 30);
    if (slot !== '2026-12-26T04:30') throw new Error(`expected 2026-12-26T04:30, got ${slot}`);
  });

  await test('effectiveKind: sheet_json present → sheet', () => {
    const k = effectiveKind('contract', { html: '<p>hi</p>', sheet_json: { rows: 1, cols: 1, cells: [] } as any });
    if (k !== 'sheet') throw new Error(`expected sheet, got ${k}`);
  });

  await test('effectiveKind: html present, no sheet_json → html', () => {
    const k = effectiveKind('rko', { html: '<p>hi</p>', sheet_json: null });
    if (k !== 'html') throw new Error(`expected html, got ${k}`);
  });

  await test('effectiveKind: null record falls back to KIND_META (rko=sheet)', () => {
    const k = effectiveKind('rko', null);
    if (k !== 'sheet') throw new Error(`expected sheet, got ${k}`);
  });

  await test('effectiveKind: null record falls back to KIND_META (contract=html)', () => {
    const k = effectiveKind('contract', null);
    if (k !== 'html') throw new Error(`expected html, got ${k}`);
  });

  await test('effectiveKind: unknown code with null record → html default', () => {
    const k = effectiveKind('unknown_code_xyz', null);
    if (k !== 'html') throw new Error(`expected html, got ${k}`);
  });

  console.log('All scheduler tests passed.');
}

run().catch(e => { console.error(e); process.exit(1); });
