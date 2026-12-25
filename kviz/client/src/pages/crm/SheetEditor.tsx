/**
 * Custom sheet editor for kind='sheet' forms.
 * Choice: custom HTML table over FortuneSheet — no large external dependency,
 * full control over data model, easier serialization to sheetJsonToPrintHtml.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cloneSheet, buildCoveredSet, type SheetModel, type SheetCell } from '../../lib/sheetModel';

interface Props {
  model: SheetModel;
  onChange: (m: SheetModel) => void;
  fields: { key: string; label: string }[];
  readOnly?: boolean;
}

type Sel = { r: number; c: number };

const MIN_COL_W = 20;
const MIN_ROW_H = 14;

function getCell(sheet: SheetModel, r: number, c: number): SheetCell {
  return (sheet.cells[r]?.[c]) ?? {};
}

function setCell(sheet: SheetModel, r: number, c: number, patch: Partial<SheetCell>): SheetModel {
  const next = cloneSheet(sheet);
  if (!next.cells[r]) next.cells[r] = [];
  const existing = (next.cells[r][c] ?? {}) as SheetCell;
  next.cells[r][c] = { ...existing, ...patch } as SheetCell;
  // Remove nullish keys to keep JSON lean
  const cell = next.cells[r][c] as Record<string, unknown>;
  for (const k of Object.keys(cell)) { if (cell[k] === undefined || cell[k] === null || cell[k] === '') delete cell[k]; }
  return next;
}

export default function SheetEditor({ model, onChange, fields, readOnly }: Props) {
  const [sel, setSel] = useState<Sel | null>(null);
  const [selEnd, setSelEnd] = useState<Sel | null>(null);
  const [editing, setEditing] = useState<Sel | null>(null);
  const [editVal, setEditVal] = useState('');
  const [history, setHistory] = useState<SheetModel[]>([model]);
  const [histIdx, setHistIdx] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const dragResizeCol = useRef<{ c: number; startX: number; startW: number } | null>(null);
  const dragResizeRow = useRef<{ r: number; startY: number; startH: number } | null>(null);

  const covered = buildCoveredSet(model.merges);
  const mergeMap = new Map(model.merges.map(m => [`${m.r},${m.c}`, m]));

  // ── history helpers ──────────────────────────────────────────────────────
  function pushHistory(next: SheetModel) {
    setHistory(h => { const cut = h.slice(0, histIdx + 1); return [...cut, next]; });
    setHistIdx(i => i + 1);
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

  // ── toolbar helpers ──────────────────────────────────────────────────────
  function selRange(): { r1: number; c1: number; r2: number; c2: number } {
    const s = sel ?? { r: 0, c: 0 };
    const e = selEnd ?? s;
    return { r1: Math.min(s.r, e.r), c1: Math.min(s.c, e.c), r2: Math.max(s.r, e.r), c2: Math.max(s.c, e.c) };
  }

  function applyToRange(patch: Partial<SheetCell>) {
    if (!sel) return;
    const { r1, c1, r2, c2 } = selRange();
    let next = cloneSheet(model);
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (!next.cells[r]) next.cells[r] = [];
        const existing = (next.cells[r][c] ?? {}) as SheetCell;
        next.cells[r][c] = { ...existing, ...patch } as SheetCell;
        const cell = next.cells[r][c] as Record<string, unknown>;
        for (const k of Object.keys(cell)) { if (cell[k] === undefined || cell[k] === null || cell[k] === '') delete cell[k]; }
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

  // ── merge / unmerge ──────────────────────────────────────────────────────
  function mergeCells() {
    if (!sel || !selEnd) return;
    const { r1, c1, r2, c2 } = selRange();
    if (r1 === r2 && c1 === c2) return;
    const next = cloneSheet(model);
    // Remove any existing merges that overlap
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

  // ── insert / delete ──────────────────────────────────────────────────────
  function insertRow() {
    if (!sel) return;
    const r = sel.r;
    const next = cloneSheet(model);
    next.cells.splice(r, 0, []);
    next.rowHeights.splice(r, 0, next.rowHeights[r] ?? 20);
    next.rows += 1;
    next.merges = next.merges.map(m => m.r >= r ? { ...m, r: m.r + 1 } : m);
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
    if (sel.c >= next.cols) setSel({ r: sel.r, c: next.cols - 1 });
    pushHistory(next);
  }

  // ── editing ──────────────────────────────────────────────────────────────
  function startEdit(r: number, c: number) {
    if (readOnly) return;
    setSel({ r, c }); setSelEnd(null); setEditing({ r, c });
    setEditVal(getCell(model, r, c).v ?? '');
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function commitEdit() {
    if (!editing) return;
    const { r, c } = editing;
    const next = setCell(model, r, c, { v: editVal });
    setEditing(null);
    pushHistory(next);
  }

  function handleEditKey(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
    if (e.key === 'Escape') { setEditing(null); }
    if (e.key === 'Tab') { e.preventDefault(); commitEdit(); if (sel && sel.c < model.cols - 1) setSel({ r: sel.r, c: sel.c + 1 }); }
  }

  // ── insert variable ───────────────────────────────────────────────────────
  function insertField(key: string) {
    if (!sel) return;
    const { r, c } = sel;
    const existing = getCell(model, r, c).v ?? '';
    const next = setCell(model, r, c, { v: existing + `{${key}}` });
    pushHistory(next);
  }

  // ── keyboard shortcuts ───────────────────────────────────────────────────
  function handleTableKey(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'z') { e.preventDefault(); undo(); return; }
      if (e.key === 'y') { e.preventDefault(); redo(); return; }
      if (e.key === 'b') { e.preventDefault(); toggleProp('b', 1); return; }
      if (e.key === 'i') { e.preventDefault(); toggleProp('it', 1); return; }
    }
    if (!sel) return;
    if (e.key === 'F2' || (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      startEdit(sel.r, sel.c);
      if (e.key.length === 1) { setEditVal(e.key); }
      e.preventDefault();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const { r1, c1, r2, c2 } = selRange();
      let next = cloneSheet(model);
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
        if (!next.cells[r]) next.cells[r] = [];
        const cell = (next.cells[r][c] ?? {}) as SheetCell;
        next.cells[r][c] = { ...cell, v: undefined };
      }
      pushHistory(next);
      e.preventDefault();
      return;
    }
    // Arrow navigation
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const mv = moves[e.key];
    if (mv) {
      const nr = Math.max(0, Math.min(model.rows - 1, sel.r + mv[0]));
      const nc = Math.max(0, Math.min(model.cols - 1, sel.c + mv[1]));
      setSel({ r: nr, c: nc }); setSelEnd(null);
      e.preventDefault();
    }
  }

  // ── column resize ────────────────────────────────────────────────────────
  function onColResizeStart(e: React.MouseEvent, c: number) {
    e.preventDefault();
    dragResizeCol.current = { c, startX: e.clientX, startW: model.colWidths[c] ?? 80 };
    function onMove(ev: MouseEvent) {
      if (!dragResizeCol.current) return;
      const { c: col, startX, startW } = dragResizeCol.current;
      const newW = Math.max(MIN_COL_W, startW + (ev.clientX - startX));
      const next = cloneSheet(model);
      next.colWidths[col] = Math.round(newW);
      onChange(next); // live update without history
    }
    function onUp() {
      if (!dragResizeCol.current) return;
      const { c: col, startX, startW } = dragResizeCol.current;
      dragResizeCol.current = null;
      const latestW = model.colWidths[col]; // already updated via onChange
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      // Now push to history
      const next = cloneSheet(model);
      next.colWidths[col] = latestW;
      pushHistory(next);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  function onRowResizeStart(e: React.MouseEvent, r: number) {
    e.preventDefault();
    dragResizeRow.current = { r, startY: e.clientY, startH: model.rowHeights[r] ?? 20 };
    function onMove(ev: MouseEvent) {
      if (!dragResizeRow.current) return;
      const { r: row, startY, startH } = dragResizeRow.current;
      const newH = Math.max(MIN_ROW_H, startH + (ev.clientY - startY));
      const next = cloneSheet(model);
      next.rowHeights[row] = Math.round(newH);
      onChange(next);
    }
    function onUp() {
      dragResizeRow.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // ── selection helpers ────────────────────────────────────────────────────
  function isSelected(r: number, c: number): boolean {
    if (!sel) return false;
    const { r1, c1, r2, c2 } = selRange();
    return r >= r1 && r <= r2 && c >= c1 && c <= c2;
  }

  // ── cell CSS style ───────────────────────────────────────────────────────
  function cellStyle(cell: SheetCell | undefined, h: number): React.CSSProperties {
    function bs(s?: string, col?: string): string {
      if (!s) return 'none';
      const c = col ?? '#000';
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
      background: cell?.bg ?? undefined,
      textAlign: cell?.ha ?? 'left',
      verticalAlign: cell?.va ?? 'top',
      whiteSpace: cell?.wrap ? 'pre-wrap' : 'nowrap',
      wordBreak: cell?.wrap ? 'break-word' : undefined,
      borderTop: bs(cell?.bt, cell?.btc),
      borderRight: bs(cell?.br, cell?.brc),
      borderBottom: bs(cell?.bb, cell?.bbc),
      borderLeft: bs(cell?.bl, cell?.blc),
      cursor: readOnly ? 'default' : 'cell',
      userSelect: 'none',
    };
  }

  // ── toolbar state ────────────────────────────────────────────────────────
  const selCell = sel ? getCell(model, sel.r, sel.c) : {};
  const btnStyle = (active?: boolean): React.CSSProperties => ({
    padding: '2px 7px', background: active ? 'var(--primary)' : 'var(--surface-2)',
    color: active ? '#fff' : 'var(--text)', border: '1px solid var(--border)', borderRadius: 4,
    cursor: 'pointer', fontSize: 12, fontWeight: active ? 700 : 400, minWidth: 24, lineHeight: '20px',
  });
  const sepStyle: React.CSSProperties = { width: 1, height: 20, background: 'var(--border)', margin: '0 4px', flexShrink: 0 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      {/* Toolbar */}
      {!readOnly && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'center', padding: '4px 6px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}>
          <button style={btnStyle(!!selCell.b)} title="Жирный (Ctrl+B)" onMouseDown={e => { e.preventDefault(); toggleProp('b', 1); }}>Ж</button>
          <button style={btnStyle(!!selCell.it)} title="Курсив (Ctrl+I)" onMouseDown={e => { e.preventDefault(); toggleProp('it', 1); }}><i>К</i></button>
          <button style={btnStyle(!!selCell.u)} title="Подчёркнутый" onMouseDown={e => { e.preventDefault(); toggleProp('u', 1); }}><u>Ч</u></button>
          <div style={sepStyle} />
          <select value={selCell.sz ?? ''} onChange={e => setCellProp('sz', e.target.value ? Number(e.target.value) : undefined)} style={{ padding: '1px 4px', fontSize: 12, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface-2)' }} title="Размер шрифта">
            <option value="">—</option>
            {[7,8,9,10,11,12,14,16,18,20].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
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
          <span style={{ fontSize: 11, color: 'var(--text-2)' }}>Граница:</span>
          <button style={btnStyle()} title="Все границы thin" onMouseDown={e => { e.preventDefault(); applyToRange({ bt: 'thin', br: 'thin', bb: 'thin', bl: 'thin' }); }}>⊞</button>
          <button style={btnStyle()} title="Внешняя thin" onMouseDown={e => { e.preventDefault(); applyToRange({ bt: 'thin', bb: 'thin', bl: 'thin', br: 'thin' }); }}>□</button>
          <button style={btnStyle()} title="Нижняя thin" onMouseDown={e => { e.preventDefault(); applyToRange({ bb: 'thin' }); }}>⊥</button>
          <button style={btnStyle()} title="Убрать все" onMouseDown={e => { e.preventDefault(); applyToRange({ bt: undefined, br: undefined, bb: undefined, bl: undefined }); }}>✕</button>
          <div style={sepStyle} />
          <button style={btnStyle()} title="Объединить ячейки" onMouseDown={e => { e.preventDefault(); mergeCells(); }}>⊕</button>
          <button style={btnStyle()} title="Разъединить" onMouseDown={e => { e.preventDefault(); unmergeCells(); }}>⊗</button>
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

      <div style={{ display: 'flex', gap: 12, minWidth: 0 }}>
        {/* Table */}
        <div
          tabIndex={0}
          onKeyDown={handleTableKey}
          style={{ flex: 1, overflowX: 'auto', overflowY: 'auto', maxHeight: 480, border: '1px solid var(--border)', borderRadius: 8, background: '#fff', outline: 'none' }}>
          <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', minWidth: '100%' }}>
            <colgroup>
              <col style={{ width: 32 }} />
              {Array.from({ length: model.cols }, (_, c) => (
                <col key={c} style={{ width: model.colWidths[c] ?? 80 }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th style={{ width: 32, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)' }} />
                {Array.from({ length: model.cols }, (_, c) => (
                  <th key={c}
                    style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)', position: 'relative', padding: '2px 4px', userSelect: 'none', textAlign: 'center' }}>
                    {String.fromCharCode(65 + c % 26)}
                    {!readOnly && (
                      <span
                        onMouseDown={e => onColResizeStart(e, c)}
                        style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 4, cursor: 'col-resize', background: 'transparent', zIndex: 1 }} />
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: model.rows }, (_, r) => (
                <tr key={r} style={{ height: model.rowHeights[r] ?? 20 }}>
                  <td
                    style={{ width: 32, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)', textAlign: 'center', userSelect: 'none', position: 'relative', cursor: readOnly ? 'default' : 'row-resize' }}
                    onMouseDown={e => !readOnly && onRowResizeStart(e, r)}>
                    {r + 1}
                  </td>
                  {Array.from({ length: model.cols }, (_, c) => {
                    const key = `${r},${c}`;
                    if (covered.has(key)) return null;
                    const merge = mergeMap.get(key);
                    const cell = model.cells[r]?.[c] as SheetCell | undefined;
                    const h = model.rowHeights[r] ?? 20;
                    const isEdit = editing?.r === r && editing.c === c;
                    const isSel = isSelected(r, c);
                    return (
                      <td key={c}
                        rowSpan={merge?.rs}
                        colSpan={merge?.cs}
                        style={{
                          ...cellStyle(cell, h),
                          outline: isSel ? '2px solid var(--primary)' : undefined,
                          outlineOffset: isSel ? '-1px' : undefined,
                          position: 'relative',
                        }}
                        onMouseDown={e => {
                          if (!e.shiftKey) { setSel({ r, c }); setSelEnd(null); }
                          else { setSelEnd({ r, c }); }
                        }}
                        onMouseOver={e => { if (e.buttons === 1) setSelEnd({ r, c }); }}
                        onDoubleClick={() => startEdit(r, c)}>
                        {isEdit ? (
                          <input
                            ref={inputRef}
                            value={editVal}
                            onChange={e => setEditVal(e.target.value)}
                            onBlur={commitEdit}
                            onKeyDown={handleEditKey}
                            style={{ width: '100%', border: 'none', outline: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 'inherit', fontWeight: 'inherit', textAlign: (cell?.ha ?? 'left') as 'left' | 'center' | 'right', color: '#000' }}
                          />
                        ) : (cell?.v ?? '')}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Fields panel */}
        {!readOnly && fields.length > 0 && (
          <div style={{ width: 160, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: 0.5 }}>Переменные</div>
            {fields.map(f => (
              <button key={f.key}
                onClick={() => insertField(f.key)}
                title={`Вставить {${f.key}}`}
                style={{ fontSize: 11, padding: '3px 6px', background: 'var(--accent-soft, #ede9fe)', color: 'var(--accent)', border: '1px solid var(--accent, #7c3aed)44', borderRadius: 6, cursor: 'pointer', textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {sel && (
        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
          {`${String.fromCharCode(65 + sel.c % 26)}${sel.r + 1}`}
          {selEnd && selEnd.r !== sel.r && selEnd.c !== sel.c ? ` : ${String.fromCharCode(65 + selEnd.c % 26)}${selEnd.r + 1}` : ''}
          {selCell.v ? ` — ${selCell.v.length > 60 ? selCell.v.slice(0, 60) + '…' : selCell.v}` : ''}
        </div>
      )}
    </div>
  );
}
