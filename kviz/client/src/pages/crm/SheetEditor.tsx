/**
 * Custom sheet editor for kind='sheet' forms.
 * Choice: custom HTML table over FortuneSheet — no large external dependency.
 */
import React, { useEffect, useRef, useState } from 'react';
import { cloneSheet, buildCoveredSet, type SheetModel, type SheetCell, type SheetGroup } from '../../lib/sheetModel';
import { showConfirm } from '../../lib/confirm';

interface Props {
  model: SheetModel;
  onChange: (m: SheetModel) => void;
  fields: { key: string; label: string }[];
  readOnly?: boolean;
}

type Sel = { r: number; c: number };

const MIN_COL_W = 20;
const MIN_ROW_H = 14;

/** Convert column index to Excel-style label: A…Z, AA, AB… */
function colLabel(c: number): string {
  let s = ''; let n = c;
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s;
}

function getCell(sheet: SheetModel, r: number, c: number): SheetCell {
  return (sheet.cells[r]?.[c]) ?? {};
}

function setCell(sheet: SheetModel, r: number, c: number, patch: Partial<SheetCell>): SheetModel {
  const next = cloneSheet(sheet);
  if (!next.cells[r]) next.cells[r] = [];
  const existing = (next.cells[r][c] ?? {}) as SheetCell;
  next.cells[r][c] = { ...existing, ...patch } as SheetCell;
  const cell = next.cells[r][c] as Record<string, unknown>;
  for (const k of Object.keys(cell)) { if (cell[k] === undefined || cell[k] === null || cell[k] === '') delete cell[k]; }
  return next;
}

function cleanCell(cell: Record<string, unknown>) {
  for (const k of Object.keys(cell)) { if (cell[k] === undefined || cell[k] === null || cell[k] === '') delete cell[k]; }
}

// ── Color Picker ──────────────────────────────────────────────────────────────
// PALETTE contains user-data color values (cell paint swatches), not CSS UI tokens
const PALETTE = ['#000000','#434343','#666666','#999999','#b7b7b7','#cccccc','#d9d9d9','#ffffff','#ff0000','#ff9900','#ffff00','#00ff00','#00ffff','#4a86e8','#0000ff','#9900ff','#e6b8a2','#f4cccc','#fce5cd','#fff2cc','#d9ead3','#d0e4f7','#c9daf8','#d9d2e9']; // ok-color

function ColorPicker({ value, onChange, label, noColor }: { value?: string; onChange: (c: string | undefined) => void; label: string; noColor?: boolean }) {
  const [open, setOpen] = useState(false);
  const swatchBg = noColor ? 'var(--surface-2)' : (value ?? 'black'); // ok-color (data value)
  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      <button
        onMouseDown={e => { e.preventDefault(); setOpen(o => !o); }}
        style={{ padding: '2px 5px', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', background: 'var(--surface-2)', fontSize: 12, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, minWidth: 24, lineHeight: '20px' }}
        title={label}>
        <span style={{ lineHeight: 1 }}>{label === 'Цвет текста' ? 'A' : '■'}</span>
        <span style={{ display: 'block', width: 16, height: 3, background: swatchBg, border: '1px solid var(--border)', borderRadius: 1 }} />
      </button>
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 6, boxShadow: '0 4px 16px rgba(0,0,0,.12)', width: 142 }} // ok-color (shadow only)
          onMouseDown={e => e.preventDefault()}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 2, marginBottom: 4 }}>
            {PALETTE.map(c => (
              <button key={c} onMouseDown={() => { onChange(c); setOpen(false); }}
                style={{ width: 14, height: 14, background: c, border: value === c ? '2px solid var(--primary)' : '1px solid var(--border)', borderRadius: 2, cursor: 'pointer', padding: 0 }} /> // ok-color (swatch bg)
            ))}
          </div>
          {noColor && (
            <button onMouseDown={() => { onChange(undefined); setOpen(false); }}
              style={{ width: '100%', marginBottom: 4, fontSize: 11, padding: '1px 4px', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', background: 'var(--surface-2)', color: 'var(--text)' }}>
              Без заливки
            </button>
          )}
          <input type="color" value={value ?? '#ffffff'} onChange={e => onChange(e.target.value)} // ok-color (native color input)
            onBlur={() => setOpen(false)}
            style={{ width: '100%', height: 22, cursor: 'pointer', border: '1px solid var(--border)', borderRadius: 4, padding: 0 }} />
        </div>
      )}
    </div>
  );
}

export default function SheetEditor({ model, onChange, fields, readOnly }: Props) {
  const [sel, setSel]         = useState<Sel | null>(null);
  const [selEnd, setSelEnd]   = useState<Sel | null>(null);
  const [editing, setEditing] = useState<Sel | null>(null);
  const [editVal, setEditVal] = useState('');
  const [history, setHistory] = useState<SheetModel[]>([model]);
  const [histIdx, setHistIdx] = useState(0);
  const [fieldSearch, setFieldSearch] = useState('');
  const [formatPainter, setFormatPainter] = useState<Partial<SheetCell> | null>(null);

  const inputRef        = useRef<HTMLInputElement>(null);
  const dragResizeCol   = useRef<{ c: number; startX: number; startW: number; currentW: number } | null>(null);
  const dragResizeRow   = useRef<{ r: number; startY: number; startH: number; currentH: number } | null>(null);
  const clipboardRef    = useRef<{ cells: (SheetCell | null | undefined)[][] } | null>(null);
  const commitGuard     = useRef(false);

  const covered  = buildCoveredSet(model.merges);
  const mergeMap = new Map(model.merges.map(m => [`${m.r},${m.c}`, m]));
  const knownKeys = new Set(fields.map(f => f.key));

  function hasUnknownKey(v?: string): boolean {
    if (!v || knownKeys.size === 0) return false;
    for (const m of v.matchAll(/\{([^}]+)\}/g)) {
      if (!knownKeys.has(m[1])) return true;
    }
    return false;
  }

  // ── history ──────────────────────────────────────────────────────────────────
  function pushHistory(next: SheetModel) {
    setHistory(h => {
      const cut = [...h.slice(0, histIdx + 1), next];
      return cut.length > 100 ? cut.slice(cut.length - 100) : cut;
    });
    setHistIdx(i => Math.min(i + 1, 99));
    onChange(next);
  }

  function undo() {
    if (histIdx <= 0) return;
    setHistIdx(i => i - 1);
    onChange(history[histIdx - 1]);
  }
  function redo() {
    if (histIdx >= history.length - 1) return;
    setHistIdx(i => i + 1);
    onChange(history[histIdx + 1]);
  }

  // ── selection helpers ────────────────────────────────────────────────────────
  function selRange(): { r1: number; c1: number; r2: number; c2: number } {
    const s = sel ?? { r: 0, c: 0 };
    const e = selEnd ?? s;
    return { r1: Math.min(s.r, e.r), c1: Math.min(s.c, e.c), r2: Math.max(s.r, e.r), c2: Math.max(s.c, e.c) };
  }

  function applyToRange(patch: Partial<SheetCell>) {
    if (!sel) return;
    const { r1, c1, r2, c2 } = selRange();
    const next = cloneSheet(model);
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (!next.cells[r]) next.cells[r] = [];
        const existing = (next.cells[r][c] ?? {}) as SheetCell;
        next.cells[r][c] = { ...existing, ...patch } as SheetCell;
        cleanCell(next.cells[r][c] as Record<string, unknown>);
      }
    }
    pushHistory(next);
  }

  function toggleProp(prop: keyof SheetCell, onVal: 1) {
    if (!sel) return;
    const { r1, c1 } = selRange();
    const cell = getCell(model, r1, c1);
    const patch: Partial<SheetCell> = {};
    (patch as Record<string, unknown>)[prop] = cell[prop] === onVal ? undefined : onVal;
    applyToRange(patch);
  }

  function setCellProp(prop: keyof SheetCell, value: unknown) {
    const patch: Partial<SheetCell> = {};
    (patch as Record<string, unknown>)[prop] = value || undefined;
    applyToRange(patch);
  }

  // ── merge / unmerge ──────────────────────────────────────────────────────────
  async function mergeCells() {
    if (!sel || !selEnd) return;
    const { r1, c1, r2, c2 } = selRange();
    if (r1 === r2 && c1 === c2) return;
    const withText: string[] = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (r === r1 && c === c1) continue;
        if (getCell(model, r, c).v) withText.push(`${colLabel(c)}${r + 1}`);
      }
    }
    if (withText.length > 0) {
      const confirmed = await showConfirm({
        title: 'Объединить ячейки?',
        message: `Текст в ${withText.slice(0, 5).join(', ')}${withText.length > 5 ? ` и ещё ${withText.length - 5}` : ''} будет потерян — останется только левая верхняя.`,
      });
      if (!confirmed) return;
    }
    const next = cloneSheet(model);
    next.merges = next.merges.filter(m => !(m.r >= r1 && m.r <= r2 && m.c >= c1 && m.c <= c2));
    next.merges.push({ r: r1, c: c1, rs: r2 - r1 + 1, cs: c2 - c1 + 1 });
    pushHistory(next);
    setSelEnd(null);
  }

  function unmergeCells() {
    if (!sel) return;
    const { r1, c1, r2, c2 } = selRange();
    const next = cloneSheet(model);
    next.merges = next.merges.filter(m => !(m.r >= r1 && m.r <= r2 && m.c >= c1 && m.c <= c2));
    pushHistory(next);
  }

  // ── insert / delete rows/cols ────────────────────────────────────────────────
  function shiftGroups(groups: SheetGroup[], idx: number, delta: number): SheetGroup[] {
    return groups.map(g => ({
      ...g,
      s: g.s >= idx ? g.s + delta : g.s,
      e: g.e >= idx ? g.e + delta : g.e,
    }));
  }

  function insertRow() {
    if (!sel) return;
    const r = sel.r;
    const next = cloneSheet(model);
    next.cells.splice(r, 0, []);
    next.rowHeights.splice(r, 0, next.rowHeights[r] ?? 20);
    next.rows += 1;
    next.merges = next.merges.map(m => m.r >= r ? { ...m, r: m.r + 1 } : m);
    next.rowGroups = shiftGroups(next.rowGroups ?? [], r, 1);
    pushHistory(next);
  }

  function deleteRow() {
    if (!sel || model.rows <= 1) return;
    const r = sel.r;
    const next = cloneSheet(model);
    next.cells.splice(r, 1);
    next.rowHeights.splice(r, 1);
    next.rows -= 1;
    next.merges = next.merges.filter(m => m.r !== r).map(m => m.r > r ? { ...m, r: m.r - 1 } : m);
    next.rowGroups = (next.rowGroups ?? [])
      .filter(g => !(g.s === r && g.e === r))
      .map(g => ({ ...g, s: g.s > r ? g.s - 1 : g.s, e: g.e >= r ? Math.max(g.s, g.e - 1) : g.e }))
      .filter(g => g.s <= g.e);
    if (sel.r >= next.rows) setSel({ r: next.rows - 1, c: sel.c });
    pushHistory(next);
  }

  function insertCol() {
    if (!sel) return;
    const c = sel.c;
    const next = cloneSheet(model);
    next.colWidths.splice(c, 0, next.colWidths[c] ?? 80);
    next.cols += 1;
    next.cells = next.cells.map(row => { if (!row) return row; const r = [...row]; r.splice(c, 0, undefined); return r; });
    next.merges = next.merges.map(m => m.c >= c ? { ...m, c: m.c + 1 } : m);
    next.colGroups = shiftGroups(next.colGroups ?? [], c, 1);
    pushHistory(next);
  }

  function deleteCol() {
    if (!sel || model.cols <= 1) return;
    const c = sel.c;
    const next = cloneSheet(model);
    next.colWidths.splice(c, 1);
    next.cols -= 1;
    next.cells = next.cells.map(row => { if (!row) return row; const r = [...row]; r.splice(c, 1); return r; });
    next.merges = next.merges.filter(m => m.c !== c).map(m => m.c > c ? { ...m, c: m.c - 1 } : m);
    next.colGroups = (next.colGroups ?? [])
      .filter(g => !(g.s === c && g.e === c))
      .map(g => ({ ...g, s: g.s > c ? g.s - 1 : g.s, e: g.e >= c ? Math.max(g.s, g.e - 1) : g.e }))
      .filter(g => g.s <= g.e);
    if (sel.c >= next.cols) setSel({ r: sel.r, c: next.cols - 1 });
    pushHistory(next);
  }

  // ── groups ───────────────────────────────────────────────────────────────────
  function groupRows() {
    if (!sel) return;
    const { r1, r2 } = selRange();
    const next = cloneSheet(model);
    next.rowGroups = [...(next.rowGroups ?? []).filter(g => !(g.s === r1 && g.e === r2)), { s: r1, e: r2 }];
    pushHistory(next);
  }

  function ungroupRows() {
    if (!sel) return;
    const { r1, r2 } = selRange();
    const next = cloneSheet(model);
    next.rowGroups = (next.rowGroups ?? []).filter(g => !(g.s <= r2 && g.e >= r1));
    pushHistory(next);
  }

  function toggleRowGroup(g: SheetGroup) {
    const next = cloneSheet(model);
    next.rowGroups = (next.rowGroups ?? []).map(x => x.s === g.s && x.e === g.e ? { ...x, collapsed: !x.collapsed } : x);
    pushHistory(next);
  }

  function groupCols() {
    if (!sel) return;
    const { c1, c2 } = selRange();
    const next = cloneSheet(model);
    next.colGroups = [...(next.colGroups ?? []).filter(g => !(g.s === c1 && g.e === c2)), { s: c1, e: c2 }];
    pushHistory(next);
  }

  function ungroupCols() {
    if (!sel) return;
    const { c1, c2 } = selRange();
    const next = cloneSheet(model);
    next.colGroups = (next.colGroups ?? []).filter(g => !(g.s <= c2 && g.e >= c1));
    pushHistory(next);
  }

  function toggleColGroup(g: SheetGroup) {
    const next = cloneSheet(model);
    next.colGroups = (next.colGroups ?? []).map(x => x.s === g.s && x.e === g.e ? { ...x, collapsed: !x.collapsed } : x);
    pushHistory(next);
  }

  function isRowCollapsed(r: number): boolean {
    return (model.rowGroups ?? []).some(g => g.collapsed && r >= g.s && r <= g.e);
  }

  function isColCollapsed(c: number): boolean {
    return (model.colGroups ?? []).some(g => g.collapsed && c >= g.s && c <= g.e);
  }

  // ── editing ──────────────────────────────────────────────────────────────────
  function startEdit(r: number, c: number) {
    if (readOnly) return;
    setSel({ r, c }); setSelEnd(null); setEditing({ r, c });
    setEditVal(getCell(model, r, c).v ?? '');
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function commitEdit() {
    if (!editing || commitGuard.current) return;
    commitGuard.current = true;
    const { r, c } = editing;
    const normalized = editVal.replace(/\{\{([^}]+)\}\}/g, '{$1}');
    const next = setCell(model, r, c, { v: normalized });
    setEditing(null);
    pushHistory(next);
    // Enter nav: move down
    setSel(prev => prev ? { r: Math.min(model.rows - 1, prev.r + 1), c: prev.c } : prev);
    setTimeout(() => { commitGuard.current = false; }, 0);
  }

  function handleEditKey(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit();
    } else if (e.key === 'Escape') {
      setEditing(null);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (!editing || commitGuard.current) return;
      commitGuard.current = true;
      const { r, c } = editing;
      const normalized = editVal.replace(/\{\{([^}]+)\}\}/g, '{$1}');
      const next = setCell(model, r, c, { v: normalized });
      setEditing(null);
      pushHistory(next);
      // Tab nav: move right
      setSel(prev => prev && prev.c < model.cols - 1 ? { r: prev.r, c: prev.c + 1 } : prev);
      setTimeout(() => { commitGuard.current = false; }, 0);
    }
  }

  // ── insert variable ───────────────────────────────────────────────────────────
  function insertField(key: string) {
    if (!sel) return;
    const { r, c } = sel;
    const existing = getCell(model, r, c).v ?? '';
    const next = setCell(model, r, c, { v: existing + `{${key}}` });
    pushHistory(next);
  }

  // ── clipboard (Ctrl+C/X/V + Excel TSV interop) ───────────────────────────────
  function copyRange(cut = false) {
    if (!sel) return;
    const { r1, c1, r2, c2 } = selRange();
    const cells: (SheetCell | null | undefined)[][] = [];
    for (let r = r1; r <= r2; r++) {
      cells.push([]);
      for (let c = c1; c <= c2; c++) {
        const cell = model.cells[r]?.[c];
        cells[r - r1].push(cell ? { ...cell } : null);
      }
    }
    clipboardRef.current = { cells };
    const tsv = cells.map(row => row.map(cell => cell?.v ?? '').join('\t')).join('\n');
    navigator.clipboard.writeText(tsv).catch(() => {});
    if (cut) {
      const next = cloneSheet(model);
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
        if (!next.cells[r]) next.cells[r] = [];
        const existing = (next.cells[r][c] ?? {}) as SheetCell;
        next.cells[r][c] = { ...existing, v: undefined };
        cleanCell(next.cells[r][c] as Record<string, unknown>);
      }
      pushHistory(next);
    }
  }

  async function pasteRange() {
    if (!sel) return;
    const { r, c } = sel;
    let cells: (SheetCell | null | undefined)[][] | null = null;
    let isTsv = false;

    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const rows = text.split('\n').filter(row => row !== '');
        if (rows.some(row => row.includes('\t'))) {
          cells = rows.map(row => row.split('\t').map(v => v ? ({ v } as SheetCell) : null));
          isTsv = true;
        } else {
          cells = [[rows[0] ? ({ v: rows[0] } as SheetCell) : null]];
          isTsv = true;
        }
      }
    } catch { /* clipboard inaccessible */ }

    if (!cells && clipboardRef.current) {
      cells = clipboardRef.current.cells;
    }
    if (!cells) return;

    const next = cloneSheet(model);
    for (let dr = 0; dr < cells.length; dr++) {
      for (let dc = 0; dc < (cells[dr]?.length ?? 0); dc++) {
        const tr = r + dr, tc = c + dc;
        if (tr >= model.rows || tc >= model.cols) continue;
        if (!next.cells[tr]) next.cells[tr] = [];
        const src = cells[dr]?.[dc];
        if (src == null) continue;
        const existing = (next.cells[tr][tc] ?? {}) as SheetCell;
        next.cells[tr][tc] = isTsv
          ? { ...existing, v: src.v } as SheetCell
          : { ...existing, ...src } as SheetCell;
        cleanCell(next.cells[tr][tc] as Record<string, unknown>);
      }
    }
    pushHistory(next);
  }

  // ── borders ──────────────────────────────────────────────────────────────────
  function applyOuterBorder(style = 'thin') {
    if (!sel) return;
    const { r1, c1, r2, c2 } = selRange();
    const next = cloneSheet(model);
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (!next.cells[r]) next.cells[r] = [];
        const existing = (next.cells[r][c] ?? {}) as SheetCell;
        const patch = { ...existing } as SheetCell;
        if (r === r1) patch.bt = style;
        if (r === r2) patch.bb = style;
        if (c === c1) patch.bl = style;
        if (c === c2) patch.br = style;
        next.cells[r][c] = patch;
        cleanCell(next.cells[r][c] as Record<string, unknown>);
      }
    }
    pushHistory(next);
  }

  // ── keyboard shortcuts ───────────────────────────────────────────────────────
  function handleTableKey(e: React.KeyboardEvent<HTMLDivElement>) {
    if (editing) return;
    if (e.ctrlKey || e.metaKey) {
      // Use event.code so shortcuts work on Russian keyboard layout
      if (e.code === 'KeyZ') { e.preventDefault(); undo(); return; }
      if (e.code === 'KeyY') { e.preventDefault(); redo(); return; }
      if (e.code === 'KeyB') { e.preventDefault(); toggleProp('b', 1); return; }
      if (e.code === 'KeyI') { e.preventDefault(); toggleProp('it', 1); return; }
      if (e.code === 'KeyU') { e.preventDefault(); toggleProp('u', 1); return; }
      if (e.code === 'KeyC') { e.preventDefault(); copyRange(false); return; }
      if (e.code === 'KeyX') { e.preventDefault(); copyRange(true); return; }
      if (e.code === 'KeyV') { e.preventDefault(); pasteRange(); return; }
      return;
    }
    if (!sel) return;
    if (e.key === 'F2') {
      startEdit(sel.r, sel.c);
      e.preventDefault(); return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const { r1, c1, r2, c2 } = selRange();
      const next = cloneSheet(model);
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
        if (!next.cells[r]) next.cells[r] = [];
        const cell = (next.cells[r][c] ?? {}) as SheetCell;
        next.cells[r][c] = { ...cell, v: undefined };
        cleanCell(next.cells[r][c] as Record<string, unknown>);
      }
      pushHistory(next);
      e.preventDefault(); return;
    }
    // Arrow navigation — Shift extends the selection range
    const moves: Record<string, [number, number]> = { ArrowUp: [-1,0], ArrowDown: [1,0], ArrowLeft: [0,-1], ArrowRight: [0,1] };
    const mv = moves[e.key];
    if (mv) {
      if (e.shiftKey) {
        const base = selEnd ?? sel;
        const nr = Math.max(0, Math.min(model.rows - 1, base.r + mv[0]));
        const nc = Math.max(0, Math.min(model.cols - 1, base.c + mv[1]));
        setSelEnd({ r: nr, c: nc });
      } else {
        const nr = Math.max(0, Math.min(model.rows - 1, sel.r + mv[0]));
        const nc = Math.max(0, Math.min(model.cols - 1, sel.c + mv[1]));
        setSel({ r: nr, c: nc }); setSelEnd(null);
      }
      e.preventDefault(); return;
    }
    // Printable character → open inline editor
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      startEdit(sel.r, sel.c);
      setEditVal(e.key);
      e.preventDefault();
    }
  }

  // ── column resize ────────────────────────────────────────────────────────────
  function onColResizeStart(e: React.MouseEvent, c: number) {
    e.preventDefault();
    const startW = model.colWidths[c] ?? 80;
    dragResizeCol.current = { c, startX: e.clientX, startW, currentW: startW };
    function onMove(ev: MouseEvent) {
      if (!dragResizeCol.current) return;
      const { c: col, startX, startW: sw } = dragResizeCol.current;
      const newW = Math.max(MIN_COL_W, sw + (ev.clientX - startX));
      dragResizeCol.current.currentW = Math.round(newW);
      const next = cloneSheet(model);
      next.colWidths[col] = Math.round(newW);
      onChange(next);
    }
    function onUp() {
      if (!dragResizeCol.current) return;
      const { c: col, currentW } = dragResizeCol.current;
      dragResizeCol.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      const next = cloneSheet(model);
      next.colWidths[col] = currentW;
      pushHistory(next);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  function onRowResizeStart(e: React.MouseEvent, r: number) {
    e.preventDefault();
    const startH = model.rowHeights[r] ?? 20;
    dragResizeRow.current = { r, startY: e.clientY, startH, currentH: startH };
    function onMove(ev: MouseEvent) {
      if (!dragResizeRow.current) return;
      const { r: row, startY, startH: sh } = dragResizeRow.current;
      const newH = Math.max(MIN_ROW_H, sh + (ev.clientY - startY));
      dragResizeRow.current.currentH = Math.round(newH);
      const next = cloneSheet(model);
      next.rowHeights[row] = Math.round(newH);
      onChange(next);
    }
    function onUp() {
      if (!dragResizeRow.current) return;
      const { r: row, currentH } = dragResizeRow.current;
      dragResizeRow.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      const next = cloneSheet(model);
      next.rowHeights[row] = currentH;
      pushHistory(next);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // ── selection check ──────────────────────────────────────────────────────────
  function isSelected(r: number, c: number): boolean {
    if (!sel) return false;
    const { r1, c1, r2, c2 } = selRange();
    return r >= r1 && r <= r2 && c >= c1 && c <= c2;
  }

  // ── cell CSS style ───────────────────────────────────────────────────────────
  function cellStyle(cell: SheetCell | undefined, h: number, unknownKey: boolean): React.CSSProperties {
    function bs(s?: string, col?: string): string {
      if (!s) return 'none';
      const c = col ?? 'black'; // ok-color (default border color fallback)
      if (s === 'thin') return `1px solid ${c}`;
      if (s === 'medium') return `2px solid ${c}`;
      if (s === 'thick') return `3px solid ${c}`;
      if (s === 'dashed') return `1px dashed ${c}`;
      return `1px solid ${c}`;
    }
    return {
      height: h,
      overflow: 'hidden',
      padding: '1px 3px',
      boxSizing: 'border-box',
      fontWeight: cell?.b ? 700 : undefined,
      fontStyle: cell?.it ? 'italic' : undefined,
      textDecoration: cell?.u ? 'underline' : undefined,
      fontSize: cell?.sz ? `${cell.sz}pt` : undefined,
      color: cell?.fc ?? undefined,
      background: unknownKey ? 'var(--warn-soft)' : (cell?.bg ?? undefined),
      textAlign: cell?.ha ?? 'left',
      verticalAlign: cell?.va ?? 'top',
      whiteSpace: cell?.wrap ? 'pre-wrap' : 'nowrap',
      wordBreak: cell?.wrap ? 'break-word' : undefined,
      borderTop: bs(cell?.bt, cell?.btc),
      borderRight: bs(cell?.br, cell?.brc),
      borderBottom: bs(cell?.bb, cell?.bbc),
      borderLeft: bs(cell?.bl, cell?.blc),
      cursor: formatPainter ? 'copy' : (readOnly ? 'default' : 'cell'),
      userSelect: 'none',
    };
  }

  // ── toolbar state ────────────────────────────────────────────────────────────
  const selCell = sel ? getCell(model, sel.r, sel.c) : {};
  const btnStyle = (active?: boolean): React.CSSProperties => ({
    padding: '2px 7px', background: active ? 'var(--primary)' : 'var(--surface-2)',
    color: active ? 'white' : 'var(--text)', border: '1px solid var(--border)', borderRadius: 4, // ok-color (white = CSS keyword)
    cursor: 'pointer', fontSize: 12, fontWeight: active ? 700 : 400, minWidth: 24, lineHeight: '20px',
  });
  const sepStyle: React.CSSProperties = { width: 1, height: 20, background: 'var(--border)', margin: '0 4px', flexShrink: 0 };

  const hasRowGroups = (model.rowGroups ?? []).length > 0;
  const hasColGroups = (model.colGroups ?? []).length > 0;
  const filteredFields = fieldSearch
    ? fields.filter(f => f.key.includes(fieldSearch.toLowerCase()) || f.label.toLowerCase().includes(fieldSearch.toLowerCase()))
    : fields;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      {/* Toolbar */}
      {!readOnly && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'center', padding: '4px 6px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}>
          <button style={btnStyle(!!selCell.b)} title="Жирный (Ctrl+B)" onMouseDown={e => { e.preventDefault(); toggleProp('b', 1); }}>Ж</button>
          <button style={btnStyle(!!selCell.it)} title="Курсив (Ctrl+I)" onMouseDown={e => { e.preventDefault(); toggleProp('it', 1); }}><i>К</i></button>
          <button style={btnStyle(!!selCell.u)} title="Подчёркнутый (Ctrl+U)" onMouseDown={e => { e.preventDefault(); toggleProp('u', 1); }}><u>Ч</u></button>
          <div style={sepStyle} />
          <select value={selCell.sz ?? ''} onChange={e => setCellProp('sz', e.target.value ? Number(e.target.value) : undefined)} style={{ padding: '1px 4px', fontSize: 12, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface-2)', color: 'var(--text)' }} title="Размер шрифта">
            <option value="">—</option>
            {[7,8,9,10,11,12,14,16,18,20].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <div style={sepStyle} />
          <ColorPicker value={selCell.fc} label="Цвет текста" onChange={v => applyToRange({ fc: v || undefined })} />
          <ColorPicker value={selCell.bg} label="Заливка" noColor onChange={v => applyToRange({ bg: v || undefined })} />
          <div style={sepStyle} />
          <button style={btnStyle(selCell.ha === 'left')} title="По левому" onMouseDown={e => { e.preventDefault(); setCellProp('ha', selCell.ha === 'left' ? undefined : 'left'); }}>≡←</button>
          <button style={btnStyle(selCell.ha === 'center')} title="По центру" onMouseDown={e => { e.preventDefault(); setCellProp('ha', selCell.ha === 'center' ? undefined : 'center'); }}>≡↔</button>
          <button style={btnStyle(selCell.ha === 'right')} title="По правому" onMouseDown={e => { e.preventDefault(); setCellProp('ha', selCell.ha === 'right' ? undefined : 'right'); }}>≡→</button>
          <div style={sepStyle} />
          <button style={btnStyle(selCell.va === 'top')} title="Сверху" onMouseDown={e => { e.preventDefault(); setCellProp('va', 'top'); }}>↑</button>
          <button style={btnStyle(selCell.va === 'middle')} title="По середине" onMouseDown={e => { e.preventDefault(); setCellProp('va', selCell.va === 'middle' ? undefined : 'middle'); }}>↕</button>
          <button style={btnStyle(selCell.va === 'bottom')} title="Снизу" onMouseDown={e => { e.preventDefault(); setCellProp('va', selCell.va === 'bottom' ? undefined : 'bottom'); }}>↓</button>
          <div style={sepStyle} />
          <button style={btnStyle(!!selCell.wrap)} title="Перенос текста" onMouseDown={e => { e.preventDefault(); toggleProp('wrap', 1); }}>↵</button>
          <div style={sepStyle} />
          <button style={btnStyle(!!formatPainter)} title="Формат по образцу" onMouseDown={e => {
            e.preventDefault();
            if (formatPainter) { setFormatPainter(null); return; }
            if (!sel) return;
            const { v: _v, ...fmt } = getCell(model, sel.r, sel.c);
            setFormatPainter(Object.keys(fmt).length > 0 ? (fmt as Partial<SheetCell>) : null);
          }}>🖌</button>
          <div style={sepStyle} />
          <span style={{ fontSize: 11, color: 'var(--text-2)' }}>Граница:</span>
          <button style={btnStyle()} title="Все границы" onMouseDown={e => { e.preventDefault(); applyToRange({ bt: 'thin', br: 'thin', bb: 'thin', bl: 'thin' }); }}>⊞</button>
          <button style={btnStyle()} title="Внешняя рамка" onMouseDown={e => { e.preventDefault(); applyOuterBorder('thin'); }}>□</button>
          <button style={btnStyle()} title="Нижняя" onMouseDown={e => { e.preventDefault(); applyToRange({ bb: 'thin' }); }}>⊥</button>
          <button style={btnStyle()} title="Убрать все" onMouseDown={e => { e.preventDefault(); applyToRange({ bt: undefined, br: undefined, bb: undefined, bl: undefined, btc: undefined, brc: undefined, bbc: undefined, blc: undefined }); }}>✕</button>
          <div style={sepStyle} />
          <button style={btnStyle()} title="Объединить ячейки" onMouseDown={e => { e.preventDefault(); mergeCells(); }}>⊕</button>
          <button style={btnStyle()} title="Разъединить" onMouseDown={e => { e.preventDefault(); unmergeCells(); }}>⊗</button>
          <div style={sepStyle} />
          <span style={{ fontSize: 11, color: 'var(--text-2)' }}>Группа:</span>
          <button style={btnStyle()} title="Группировать строки (выделите диапазон строк)" onMouseDown={e => { e.preventDefault(); groupRows(); }}>▤+</button>
          <button style={btnStyle()} title="Разгруппировать строки" onMouseDown={e => { e.preventDefault(); ungroupRows(); }} disabled={!hasRowGroups}>▤−</button>
          <button style={btnStyle()} title="Группировать столбцы (выделите диапазон)" onMouseDown={e => { e.preventDefault(); groupCols(); }}>▥+</button>
          <button style={btnStyle()} title="Разгруппировать столбцы" onMouseDown={e => { e.preventDefault(); ungroupCols(); }} disabled={!hasColGroups}>▥−</button>
          <div style={sepStyle} />
          <button style={btnStyle()} title="Добавить строку" onMouseDown={e => { e.preventDefault(); insertRow(); }}>+▤</button>
          <button style={btnStyle()} title="Удалить строку" onMouseDown={e => { e.preventDefault(); deleteRow(); }}>−▤</button>
          <button style={btnStyle()} title="Добавить колонку" onMouseDown={e => { e.preventDefault(); insertCol(); }}>+▥</button>
          <button style={btnStyle()} title="Удалить колонку" onMouseDown={e => { e.preventDefault(); deleteCol(); }}>−▥</button>
          <div style={sepStyle} />
          <button style={btnStyle()} title="Отмена (Ctrl+Z)" onMouseDown={e => { e.preventDefault(); undo(); }} disabled={histIdx <= 0}>↩</button>
          <button style={btnStyle()} title="Повтор (Ctrl+Y)" onMouseDown={e => { e.preventDefault(); redo(); }} disabled={histIdx >= history.length - 1}>↪</button>
        </div>
      )}

      {!readOnly && (hasRowGroups || hasColGroups) && (
        <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '2px 6px' }}>
          Свёрнутые строки/столбцы не выводятся на печать. Кнопка «−»/«+» в заголовке строки/столбца.
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, minWidth: 0 }}>
        {/* Table */}
        <div
          tabIndex={0}
          onKeyDown={handleTableKey}
          style={{ flex: 1, overflowX: 'auto', overflowY: 'auto', maxHeight: 480, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--sheet-bg, white)', outline: 'none' }}>
          <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', minWidth: '100%' }}>
            <colgroup>
              <col style={{ width: 32 }} />
              {Array.from({ length: model.cols }, (_, c) => (
                <col key={c} style={{ width: isColCollapsed(c) ? 0 : (model.colWidths[c] ?? 80) }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th style={{ width: 32, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)' }} />
                {Array.from({ length: model.cols }, (_, c) => {
                  const colGroupHere = (model.colGroups ?? []).find(g => g.e === c);
                  if (isColCollapsed(c)) return null;
                  return (
                    <th key={c}
                      style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)', position: 'relative', padding: '2px 4px', userSelect: 'none', textAlign: 'center' }}>
                      {colLabel(c)}
                      {colGroupHere && !readOnly && (
                        <span
                          onMouseDown={e => { e.preventDefault(); toggleColGroup(colGroupHere); }}
                          style={{ position: 'absolute', left: 1, top: 1, fontSize: 8, lineHeight: '10px', cursor: 'pointer', border: '1px solid var(--border)', borderRadius: 2, padding: '0 2px', background: 'var(--surface)', zIndex: 1 }}>
                          {colGroupHere.collapsed ? '+' : '−'}
                        </span>
                      )}
                      {!readOnly && (
                        <span
                          onMouseDown={e => onColResizeStart(e, c)}
                          style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 4, cursor: 'col-resize', background: 'transparent', zIndex: 2 }} />
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: model.rows }, (_, r) => {
                const rowCollapsed = isRowCollapsed(r);
                const rowGroupHere = (model.rowGroups ?? []).find(g => g.e === r);
                return (
                  <tr key={r} style={{ height: rowCollapsed ? 0 : (model.rowHeights[r] ?? 20), visibility: rowCollapsed ? 'collapse' : undefined }}>
                    {!rowCollapsed && (
                      <td
                        style={{ width: 32, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)', textAlign: 'center', userSelect: 'none', position: 'relative', cursor: readOnly ? 'default' : 'row-resize' }}
                        onMouseDown={e => !readOnly && onRowResizeStart(e, r)}>
                        {r + 1}
                        {rowGroupHere && !readOnly && (
                          <span
                            onMouseDown={e => { e.preventDefault(); toggleRowGroup(rowGroupHere); }}
                            style={{ position: 'absolute', right: 1, top: '50%', transform: 'translateY(-50%)', fontSize: 8, lineHeight: '10px', cursor: 'pointer', border: '1px solid var(--border)', borderRadius: 2, padding: '0 2px', background: 'var(--surface)', zIndex: 1 }}>
                            {rowGroupHere.collapsed ? '+' : '−'}
                          </span>
                        )}
                      </td>
                    )}
                    {rowCollapsed && <td style={{ padding: 0, border: 'none' }} />}
                    {Array.from({ length: model.cols }, (_, c) => {
                      if (rowCollapsed || isColCollapsed(c)) return null;
                      const key = `${r},${c}`;
                      if (covered.has(key)) return null;
                      const merge = mergeMap.get(key);
                      const cell = model.cells[r]?.[c] as SheetCell | undefined;
                      const h = model.rowHeights[r] ?? 20;
                      const isEdit = editing?.r === r && editing.c === c;
                      const isSel = isSelected(r, c);
                      const unknownKey = !readOnly && hasUnknownKey(cell?.v);
                      return (
                        <td key={c}
                          rowSpan={merge?.rs}
                          colSpan={merge?.cs}
                          style={{
                            ...cellStyle(cell, h, unknownKey),
                            outline: isSel ? '2px solid var(--primary)' : undefined,
                            outlineOffset: isSel ? '-1px' : undefined,
                            position: 'relative',
                          }}
                          onMouseDown={e => {
                            if (formatPainter) {
                              e.preventDefault();
                              setSel({ r, c }); setSelEnd(null);
                              const next = cloneSheet(model);
                              if (!next.cells[r]) next.cells[r] = [];
                              const existing = (next.cells[r][c] ?? {}) as SheetCell;
                              next.cells[r][c] = { ...existing, ...formatPainter } as SheetCell;
                              cleanCell(next.cells[r][c] as Record<string, unknown>);
                              pushHistory(next);
                              setFormatPainter(null);
                              return;
                            }
                            if (!e.shiftKey) { setSel({ r, c }); setSelEnd(null); }
                            else { setSelEnd({ r, c }); }
                          }}
                          onMouseOver={e => { if (e.buttons === 1 && !formatPainter) setSelEnd({ r, c }); }}
                          onDoubleClick={() => !formatPainter && startEdit(r, c)}>
                          {isEdit ? (
                            <input
                              ref={inputRef}
                              value={editVal}
                              onChange={e => setEditVal(e.target.value)}
                              onBlur={commitEdit}
                              onKeyDown={handleEditKey}
                              style={{ width: '100%', border: 'none', outline: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 'inherit', fontWeight: 'inherit', textAlign: (cell?.ha ?? 'left') as 'left' | 'center' | 'right', color: 'inherit' }}
                            />
                          ) : (cell?.v ?? '')}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Fields panel */}
        {!readOnly && fields.length > 0 && (
          <div style={{ width: 160, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: 0.5 }}>Переменные</div>
            <input
              value={fieldSearch}
              onChange={e => setFieldSearch(e.target.value)}
              placeholder="Поиск…"
              style={{ fontSize: 11, padding: '3px 6px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-2)', color: 'var(--text)', outline: 'none' }}
            />
            {filteredFields.map(f => (
              <button key={f.key}
                onClick={() => insertField(f.key)}
                title={`Вставить {${f.key}}`}
                style={{ fontSize: 11, padding: '3px 6px', background: 'var(--accent-soft)', color: 'var(--accent)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {f.label}
              </button>
            ))}
            {filteredFields.length === 0 && fieldSearch && (
              <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Не найдено</div>
            )}
          </div>
        )}
      </div>

      {sel && (
        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
          {`${colLabel(sel.c)}${sel.r + 1}`}
          {selEnd && (selEnd.r !== sel.r || selEnd.c !== sel.c) ? ` : ${colLabel(selEnd.c)}${selEnd.r + 1}` : ''}
          {selCell.v ? ` — ${selCell.v.length > 60 ? selCell.v.slice(0, 60) + '…' : selCell.v}` : ''}
          {hasUnknownKey(selCell.v) ? ' ⚠ неизвестное поле' : ''}
        </div>
      )}
    </div>
  );
}
