import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ColDef } from './reportConfigs';

export type ReportRowKind = 'group' | 'data' | 'grand-total';

export interface ReportRow {
  _key: string;
  _kind: ReportRowKind;
  /** Nesting depth: 0 = root-level group */
  _level: number;
  /** Own collapse ID (group rows only) */
  _groupId?: string;
  /** Ancestor group IDs from root to immediate parent; empty for root-level rows */
  _parents: string[];
  /** Entity ID passed to onEntityClick (data rows) */
  _entityId?: string;
  /** Entity kind: sale | refund | rko | pko | sklad_doc (data rows) */
  _entityKind?: string;
  cells: Record<string, number | string | null>;
  /** Raw values for filtering (optional; falls back to cells if absent) */
  values?: Record<string, number | string | null>;
}

export interface ReportData {
  rows: ReportRow[];
  /** True when >5 000 detail rows were omitted; server sent group totals only */
  truncated?: boolean;
  /** Arbitrary raw response for custom renderers (e.g. stock pivot) */
  raw?: unknown;
}

export interface ColFilter {
  col: ColDef;
  /** Raw filter value (may be an id; used for comparison) */
  value: string;
  /** Display label shown in chip (falls back to value) */
  displayValue?: string;
  mode: 'eq' | 'not_in';
}

/** Apply column filters to rows, recomputing group/total sums from passing data rows */
export function applyReportFilters(rows: ReportRow[], filters: ColFilter[], columns: ColDef[]): ReportRow[] {
  if (filters.length === 0) return rows;
  const sumCols = columns.filter(c => c.sum);
  const passing = new Set<string>();
  const parentGroups = new Set<string>();
  for (const row of rows) {
    if (row._kind !== 'data') continue;
    const ok = filters.every(f => {
      const v = filterVal((row.values ?? row.cells)[f.col.key], f.col.type);
      return f.mode === 'eq' ? v === f.value : v !== f.value;
    });
    if (ok) { passing.add(row._key); row._parents.forEach(p => parentGroups.add(p)); }
  }
  return rows
    .filter(row => {
      if (row._kind === 'data') return passing.has(row._key);
      if (row._kind === 'grand-total') return passing.size > 0;
      return row._groupId ? parentGroups.has(row._groupId) : true;
    })
    .map(row => {
      if (sumCols.length === 0 || row._kind === 'data') return row;
      const totals: Record<string, number> = {};
      for (const c of sumCols) totals[c.key] = 0;
      for (const r of rows) {
        if (!passing.has(r._key)) continue;
        if (row._kind === 'group' && row._groupId && !r._parents.includes(row._groupId)) continue;
        for (const c of sumCols) totals[c.key] += Number(r.cells[c.key] ?? 0);
      }
      return { ...row, cells: { ...row.cells, ...totals } };
    });
}

interface Props {
  columns: ColDef[];
  data: ReportData;
  onEntityClick?: (kind: string, id: string) => void;
  /** Fades the table while parent fetches updated data */
  faded?: boolean;
  /** Controlled filters — when provided, internal filter state is overridden */
  externalFilters?: ColFilter[];
  onFiltersChange?: (filters: ColFilter[]) => void;
}

const FMT = new Intl.NumberFormat('ru-KZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function fmtCell(val: unknown, type: ColDef['type']): string {
  if (val === null || val === undefined || val === '') return '';
  if (type === 'money' || type === 'number') {
    const n = Number(val);
    return isNaN(n) ? '' : FMT.format(n);
  }
  if (type === 'date') {
    const s = String(val);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10).split('-').reverse().join('.') : s;
  }
  if (type === 'time') {
    const s = String(val);
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      // Convert UTC ISO string to UTC+5 display
      const d = new Date(new Date(s).getTime() + 5 * 3600_000);
      const date = d.toISOString().slice(0, 10).split('-').reverse().join('.');
      const time = d.toISOString().slice(11, 16);
      return `${date} ${time}`;
    }
    return s;
  }
  return String(val);
}

/** For date/time columns: filter by day only (DD.MM.YYYY), not full timestamp */
function filterVal(val: unknown, type: ColDef['type']): string {
  const s = fmtCell(val, type);
  if ((type === 'time' || type === 'date') && s.length >= 10) return s.slice(0, 10);
  return s;
}

const ROW_H = 36;

function useMobile() {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const h = (e: MediaQueryListEvent) => setMobile(e.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  return mobile;
}

export function ReportTable({ columns, data, onEntityClick, faded, externalFilters, onFiltersChange }: Props) {
  const isMobile = useMobile();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);

  // 1C-style selection
  const [selRow, setSelRow] = useState<string | null>(null);
  const [selCell, setSelCell] = useState<string | null>(null);

  // Column filters — controlled if externalFilters prop provided
  const [internalFilters, setInternalFilters] = useState<ColFilter[]>([]);
  const filters = externalFilters ?? internalFilters;
  const setFilters = (updater: ColFilter[] | ((prev: ColFilter[]) => ColFilter[])) => {
    const next = typeof updater === 'function' ? updater(filters) : updater;
    if (onFiltersChange) onFiltersChange(next); else setInternalFilters(next);
  };

  // Hint banner: "Двойной клик открывает документ"
  const [hintDismissed, setHintDismissed] = useState(() => {
    try { return !!localStorage.getItem('rpt_dblclick_hint'); } catch { return false; }
  });

  // Right-click context menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; rowKey: string; cellKey: string } | null>(null);

  useEffect(() => {
    setCollapsed(new Set());
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [data]);

  // Keep selection when data refreshes after entity modal onChanged
  useEffect(() => {
    if (selRow && !data.rows.some(r => r._key === selRow)) {
      setSelRow(null); setSelCell(null);
    }
  }, [data, selRow]);

  const visible = useMemo(
    () => data.rows.filter(r => r._parents.every(p => !collapsed.has(p))),
    [data.rows, collapsed],
  );

  const filteredVisible = useMemo(
    () => applyReportFilters(visible, filters, columns),
    [visible, filters, columns],
  );

  const dataRowKeys = useMemo(
    () => filteredVisible.filter(r => r._kind === 'data').map(r => r._key),
    [filteredVisible],
  );

  const total    = filteredVisible.length;
  const isVirtual = total > 500;
  const viewH    = scrollRef.current?.clientHeight ?? 500;
  const firstVis = isVirtual ? Math.max(0, Math.floor(scrollTop / ROW_H) - 20) : 0;
  const lastVis  = isVirtual ? Math.min(total - 1, firstVis + Math.ceil(viewH / ROW_H) + 40) : total - 1;
  const topPad   = firstVis * ROW_H;
  const botPad   = Math.max(0, (total - 1 - lastVis) * ROW_H);

  const toggleGroup = useCallback((id: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const collapseAll = useCallback(() => {
    const ids = new Set<string>();
    data.rows.forEach(r => { if (r._kind === 'group' && r._groupId) ids.add(r._groupId); });
    setCollapsed(ids);
  }, [data.rows]);

  const expandAll = useCallback(() => setCollapsed(new Set()), []);

  const hasGroups = data.rows.some(r => r._kind === 'group');
  const slice     = filteredVisible.slice(firstVis, lastVis + 1);

  // ── Selection & filter helpers ────────────────────────────────────────────

  const selRowData = selRow ? filteredVisible.find(r => r._key === selRow) : null;
  const selColDef  = selCell ? columns.find(c => c.key === selCell) : null;
  const selCellVal = selRowData && selColDef
    ? filterVal((selRowData.values ?? selRowData.cells)[selCell!], selColDef.type)
    : null;
  // Display name shown in chips (from cells, not values)
  const selCellDisplay = selRowData && selColDef
    ? fmtCell(selRowData.cells[selCell!], selColDef.type)
    : null;

  const addFilter = useCallback((col: ColDef, value: string, mode: 'eq' | 'not_in', displayValue?: string) => {
    setFilters(prev => {
      if (mode === 'eq') {
        // Replace existing eq for same column
        return [...prev.filter(f => !(f.col.key === col.key && f.mode === 'eq')), { col, value, mode, displayValue }];
      }
      // not_in: append; skip exact duplicate
      if (prev.some(f => f.col.key === col.key && f.mode === 'not_in' && f.value === value)) return prev;
      return [...prev, { col, value, mode, displayValue }];
    });
  }, []);

  const removeFilter = useCallback((idx: number) => {
    setFilters(prev => prev.filter((_, i) => i !== idx));
  }, []);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setSelRow(null); setSelCell(null); setCtxMenu(null); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const idx  = selRow ? dataRowKeys.indexOf(selRow) : -1;
      const next = e.key === 'ArrowUp'
        ? Math.max(0, idx < 0 ? dataRowKeys.length - 1 : idx - 1)
        : Math.min(dataRowKeys.length - 1, idx + 1);
      const nextKey = dataRowKeys[next];
      if (nextKey != null) { setSelRow(nextKey); setSelCell(null); }
      return;
    }
    if (e.key === 'Enter' && selRow) {
      const row = data.rows.find(r => r._key === selRow);
      if (row?._entityId && row?._entityKind && onEntityClick) onEntityClick(row._entityKind, row._entityId);
    }
  }, [selRow, dataRowKeys, data.rows, onEntityClick]);

  const handleSelectCell = useCallback((rowKey: string, cellKey: string) => {
    setSelRow(rowKey); setSelCell(cellKey); setCtxMenu(null);
  }, []);

  const handleContextMenu = useCallback((e: React.MouseEvent, rowKey: string, cellKey: string) => {
    e.preventDefault();
    setSelRow(rowKey); setSelCell(cellKey);
    setCtxMenu({ x: e.clientX, y: e.clientY, rowKey, cellKey });
  }, []);

  const dismissHint = () => {
    setHintDismissed(true);
    try { localStorage.setItem('rpt_dblclick_hint', '1'); } catch {}
  };

  // ── Mobile card view ──────────────────────────────────────────────────────
  if (isMobile) {
    const sumCols = columns.filter(c => c.sum);
    return (
      <div style={{ flex: 1, overflow: 'auto', opacity: faded ? 0.4 : 1, transition: 'opacity var(--dur)', padding: '8px 0' }}>
        {(hasGroups || data.truncated) && (
          <div style={{ display: 'flex', gap: 8, padding: '4px 12px 8px', flexWrap: 'wrap' }}>
            {hasGroups && <>
              <button onClick={collapseAll} style={tbBtn}>Свернуть всё</button>
              <button onClick={expandAll} style={tbBtn}>Развернуть всё</button>
            </>}
            {data.truncated && <span style={{ fontSize: 12, color: 'var(--warning)' }}>Слишком много строк — сузьте период</span>}
          </div>
        )}
        {filters.length > 0 && (
          <div style={{ padding: '4px 12px 8px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {filters.map((f, i) => (
              <span key={i} style={chipStyle}>
                {f.mode === 'not_in' ? 'Кроме: ' : ''}{f.col.label}: {(f.displayValue ?? f.value) || '(не заполнено)'}
                <button onClick={() => removeFilter(i)} style={chipX}>×</button>
              </span>
            ))}
            <button onClick={() => setFilters([])} style={tbBtn}>Сбросить всё</button>
          </div>
        )}
        {/* Mobile action bar: shown after long-press selects a row */}
        {selRow && onEntityClick && (() => {
          const mSelRow = filteredVisible.find(r => r._key === selRow);
          const mSelCell = selCell ?? columns[0]?.key ?? null;
          const mSelColDef = mSelCell ? columns.find(c => c.key === mSelCell) : null;
          const mSelVal = mSelRow && mSelColDef ? filterVal((mSelRow.values ?? mSelRow.cells)[mSelCell!], mSelColDef.type) : null;
          const mSelDisp = mSelRow && mSelColDef ? fmtCell(mSelRow.cells[mSelCell!], mSelColDef.type) : null;
          return (
            <div style={{ padding: '6px 12px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <select value={mSelCell ?? ''} onChange={e => setSelCell(e.target.value)}
                style={{ fontSize: 12, padding: '3px 6px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', flex: 1, minWidth: 0 }}>
                {columns.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <button disabled={mSelVal == null}
                onClick={() => mSelColDef && mSelVal != null && addFilter(mSelColDef, mSelVal, 'eq', mSelDisp ?? undefined)}
                style={{ ...tbBtn, opacity: mSelVal != null ? 1 : 0.4 }}>▼ Отобрать</button>
              <button disabled={mSelVal == null}
                onClick={() => mSelColDef && mSelVal != null && addFilter(mSelColDef, mSelVal, 'not_in', mSelDisp ?? undefined)}
                style={{ ...tbBtn, opacity: mSelVal != null ? 1 : 0.4 }}>✕ Кроме</button>
              <button onClick={() => { setSelRow(null); setSelCell(null); }} style={tbBtn}>✕</button>
            </div>
          );
        })()}
        {filteredVisible.map(row => (
          <MobileRow
            key={row._key}
            row={row}
            columns={columns}
            sumCols={sumCols}
            isCollapsed={row._kind === 'group' && !!row._groupId && collapsed.has(row._groupId)}
            onToggle={row._kind === 'group' && row._groupId ? () => toggleGroup(row._groupId!) : undefined}
            onEntityClick={onEntityClick}
            isSelected={row._key === selRow}
            onSelect={handleSelectCell}
          />
        ))}
      </div>
    );
  }

  // ── Desktop table view ────────────────────────────────────────────────────

  const ctxMenuRow = ctxMenu ? filteredVisible.find(r => r._key === ctxMenu.rowKey) : null;
  const ctxMenuCol = ctxMenu ? columns.find(c => c.key === ctxMenu.cellKey) : null;
  const ctxMenuVal = ctxMenuRow && ctxMenuCol
    ? filterVal((ctxMenuRow.values ?? ctxMenuRow.cells)[ctxMenu.cellKey], ctxMenuCol.type)
    : null;

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, outline: 'none' }}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onClick={ctxMenu ? () => setCtxMenu(null) : undefined}
    >
      <style>{`
        .rpt-row-data:hover td { background: var(--row-hover) !important; }
        .rpt-row-clickable { cursor: pointer !important; }
        .rpt-row-selected td { background: color-mix(in srgb, var(--primary) 10%, var(--surface)) !important; }
        .rpt-cell-selected { box-shadow: inset 0 0 0 2px var(--primary) !important; }
        .rpt-row-clickable td { user-select: none; }
      `}</style>

      {/* Hint banner — shown first time there are clickable rows */}
      {!hintDismissed && onEntityClick && (
        <div style={{ padding: '5px 14px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', fontSize: 12, color: 'var(--text-2)', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          Двойной клик открывает документ
          <button onClick={dismissHint} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 16, lineHeight: 1, padding: '0 4px' }}>×</button>
        </div>
      )}

      {/* Active filter chips */}
      {filters.length > 0 && (
        <div style={{ padding: '5px 12px', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          {filters.map((f, i) => (
            <span key={i} style={chipStyle}>
              {f.mode === 'not_in' ? 'Кроме: ' : ''}{f.col.label}: {(f.displayValue ?? f.value) || '(не заполнено)'}
              <button onClick={() => removeFilter(i)} style={chipX}>×</button>
            </span>
          ))}
          {data.truncated && (
            <span style={{ fontSize: 11, color: 'var(--warning)', marginLeft: 4 }}>Показаны не все строки, сузьте период</span>
          )}
          <button onClick={() => setFilters([])} style={{ ...tbBtn, marginLeft: 4 }}>Сбросить всё</button>
        </div>
      )}

      {/* Toolbar: groups + Отобрать/Кроме */}
      {(hasGroups || data.truncated || onEntityClick) && (
        <div style={{ display: 'flex', gap: 8, padding: '6px 12px', borderBottom: '1px solid var(--border)', alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
          {hasGroups && (
            <>
              <button onClick={collapseAll} style={tbBtn}>Свернуть всё</button>
              <button onClick={expandAll}   style={tbBtn}>Развернуть всё</button>
            </>
          )}
          {data.truncated && !filters.length && (
            <span style={{ fontSize: 12, color: 'var(--warning)' }}>Слишком много строк — сузьте период</span>
          )}
          {onEntityClick && (
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button
                disabled={selCellVal == null}
                onClick={() => selColDef && selCellVal != null && addFilter(selColDef, selCellVal, 'eq', selCellDisplay ?? undefined)}
                style={{ ...tbBtn, opacity: selCellVal != null ? 1 : 0.4 }}
                title="Показать только строки с этим значением"
              >▼ Отобрать</button>
              <button
                disabled={selCellVal == null}
                onClick={() => selColDef && selCellVal != null && addFilter(selColDef, selCellVal, 'not_in', selCellDisplay ?? undefined)}
                style={{ ...tbBtn, opacity: selCellVal != null ? 1 : 0.4 }}
                title="Скрыть строки с этим значением"
              >✕ Кроме</button>
            </div>
          )}
        </div>
      )}

      {/* Scroll area */}
      <div
        ref={scrollRef}
        onScroll={isVirtual ? e => setScrollTop(e.currentTarget.scrollTop) : undefined}
        style={{ flex: 1, overflow: 'auto', opacity: faded ? 0.4 : 1, transition: 'opacity var(--dur)', minHeight: 0 }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, tableLayout: 'auto', minWidth: 480 }}>
          <thead>
            <tr>
              {columns.map((col, ci) => (
                <th key={col.key} style={{
                  padding: '8px 10px',
                  textAlign: col.align ?? (col.type === 'money' || col.type === 'number' ? 'right' : 'left'),
                  whiteSpace: 'nowrap',
                  background: 'var(--surface)',
                  borderBottom: '2px solid var(--border)',
                  fontWeight: 600, fontSize: 12, color: 'var(--text-2)',
                  position: 'sticky', top: 0,
                  zIndex: ci === 0 ? 3 : 2,
                  left: ci === 0 ? 0 : undefined,
                }}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {topPad > 0 && (
              <tr style={{ height: topPad }}>
                <td colSpan={columns.length} style={{ padding: 0, border: 'none' }} />
              </tr>
            )}
            {slice.map(row => (
              <ReportTableRow
                key={row._key}
                row={row}
                columns={columns}
                isCollapsed={row._kind === 'group' && !!row._groupId && collapsed.has(row._groupId)}
                onToggle={row._kind === 'group' && row._groupId ? () => toggleGroup(row._groupId!) : undefined}
                onEntityClick={onEntityClick}
                isSelected={row._key === selRow}
                selCell={row._key === selRow ? selCell : null}
                onSelectCell={handleSelectCell}
                onContextMenu={handleContextMenu}
              />
            ))}
            {botPad > 0 && (
              <tr style={{ height: botPad }}>
                <td colSpan={columns.length} style={{ padding: 0, border: 'none' }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Right-click context menu */}
      {ctxMenu && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 999 }} onClick={() => setCtxMenu(null)} />
          <div
            style={{
              position: 'fixed', top: ctxMenu.y, left: ctxMenu.x,
              background: 'var(--surface)', border: '1px solid var(--border)',
              borderRadius: 8, padding: '4px 0', zIndex: 1000,
              boxShadow: '0 4px 16px rgba(0,0,0,.18)', minWidth: 140,
            }}
            onClick={e => e.stopPropagation()}
          >
            <button
              onClick={() => {
                if (ctxMenuCol && ctxMenuVal != null) {
                  const dispVal = ctxMenuRow ? fmtCell(ctxMenuRow.cells[ctxMenu!.cellKey], ctxMenuCol.type) : undefined;
                  addFilter(ctxMenuCol, ctxMenuVal, 'eq', dispVal || undefined);
                }
                setCtxMenu(null);
              }}
              style={ctxItemStyle}
            >▼ Отобрать</button>
            <button
              onClick={() => {
                if (ctxMenuCol && ctxMenuVal != null) {
                  const dispVal = ctxMenuRow ? fmtCell(ctxMenuRow.cells[ctxMenu!.cellKey], ctxMenuCol.type) : undefined;
                  addFilter(ctxMenuCol, ctxMenuVal, 'not_in', dispVal || undefined);
                }
                setCtxMenu(null);
              }}
              style={ctxItemStyle}
            >✕ Кроме</button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Shared styles ─────────────────────────────────────────────────────────────

const tbBtn: React.CSSProperties = {
  fontSize: 12, padding: '3px 10px',
  background: 'var(--surface-2)', border: '1px solid var(--border)',
  borderRadius: 'var(--r-sm)', cursor: 'pointer', color: 'var(--text-2)',
};

const chipStyle: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4,
  fontSize: 12, padding: '2px 8px', borderRadius: 20,
  background: 'color-mix(in srgb, var(--primary) 12%, var(--surface-2))',
  color: 'var(--primary)', border: '1px solid color-mix(in srgb, var(--primary) 25%, transparent)',
};

const chipX: React.CSSProperties = {
  background: 'none', border: 'none', cursor: 'pointer',
  color: 'var(--primary)', fontSize: 14, lineHeight: 1, padding: 0,
};

const ctxItemStyle: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left',
  padding: '7px 14px', background: 'none', border: 'none',
  cursor: 'pointer', fontSize: 13, color: 'var(--text)',
  fontFamily: 'inherit',
};

// ── ReportTableRow (desktop) ──────────────────────────────────────────────────

interface RowProps {
  row: ReportRow;
  columns: ColDef[];
  isCollapsed: boolean;
  onToggle?: () => void;
  onEntityClick?: (kind: string, id: string) => void;
  isSelected: boolean;
  selCell: string | null;
  onSelectCell?: (rowKey: string, cellKey: string) => void;
  onContextMenu?: (e: React.MouseEvent, rowKey: string, cellKey: string) => void;
}

function ReportTableRow({ row, columns, isCollapsed, onToggle, onEntityClick, isSelected, selCell, onSelectCell, onContextMenu }: RowProps) {
  const isGroup  = row._kind === 'group';
  const isTotal  = row._kind === 'grand-total';
  const isData   = row._kind === 'data';
  const isClickable = isData && !!row._entityId && !!onEntityClick;
  const indent   = row._level * 16;
  const rowBg    = isGroup || isTotal ? 'var(--surface-2)' : 'var(--surface)';
  const fw       = isGroup || isTotal ? 600 : 400;

  const tdBase: React.CSSProperties = {
    padding: '7px 10px',
    borderBottom: '1px solid var(--border)',
    whiteSpace: 'nowrap',
    fontWeight: fw,
  };

  const cls = [
    isData ? 'rpt-row-data' : '',
    isClickable ? 'rpt-row-clickable' : '',
    isSelected ? 'rpt-row-selected' : '',
  ].filter(Boolean).join(' ') || undefined;

  return (
    <tr
      className={cls}
      onDoubleClick={isClickable ? () => onEntityClick!(row._entityKind!, row._entityId!) : undefined}
      onMouseDown={isData ? e => { if (e.detail > 1) e.preventDefault(); } : undefined}
    >
      {columns.map((col, ci) => {
        const isFirst = ci === 0;
        const val     = row.cells[col.key];
        const cell    = fmtCell(val, col.type);
        const align   = col.align ?? (col.type === 'money' || col.type === 'number' ? 'right' : 'left');
        const isSel   = isData && isSelected && selCell === col.key;

        return (
          <td
            key={col.key}
            onClick={isData && onSelectCell ? () => onSelectCell(row._key, col.key) : undefined}
            onContextMenu={isData && onContextMenu ? e => onContextMenu(e, row._key, col.key) : undefined}
            className={isSel ? 'rpt-cell-selected' : undefined}
            style={{
              ...tdBase,
              textAlign: align,
              background: (isFirst || isGroup || isTotal) ? rowBg : undefined,
              position: isFirst ? 'sticky' : undefined,
              left: isFirst ? 0 : undefined,
              zIndex: isFirst ? 1 : undefined,
            }}
          >
            {isFirst ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                {indent > 0 && <span style={{ display: 'inline-block', width: indent, flexShrink: 0 }} />}
                {isGroup && onToggle && (
                  <button
                    onClick={e => { e.stopPropagation(); onToggle(); }}
                    style={{
                      flexShrink: 0, width: 16, height: 16, fontSize: 11, lineHeight: '14px',
                      background: 'none', border: '1px solid var(--border)', borderRadius: 3,
                      cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      color: 'var(--text-2)', padding: 0,
                    }}
                  >{isCollapsed ? '+' : '−'}</button>
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>{cell}</span>
              </div>
            ) : cell}
          </td>
        );
      })}
    </tr>
  );
}

// ── MobileRow ─────────────────────────────────────────────────────────────────

interface MobileRowProps {
  row: ReportRow;
  columns: ColDef[];
  sumCols: ColDef[];
  isCollapsed: boolean;
  onToggle?: () => void;
  onEntityClick?: (kind: string, id: string) => void;
  isSelected: boolean;
  onSelect?: (rowKey: string, cellKey: string) => void;
}

function MobileRow({ row, columns, sumCols, isCollapsed, onToggle, onEntityClick, isSelected, onSelect }: MobileRowProps) {
  const isGroup     = row._kind === 'group';
  const isTotal     = row._kind === 'grand-total';
  const isData      = row._kind === 'data';
  const nameCol     = columns[0];
  const name        = fmtCell(row.cells[nameCol.key], nameCol.type);
  const indent      = row._level * 12;
  const isClickable = isData && !!row._entityId && !!onEntityClick;
  const longRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchDidFire = useRef(false);

  const handleTouchStart = useCallback(() => {
    if (!isClickable) return;
    touchDidFire.current = false;
    longRef.current = setTimeout(() => {
      longRef.current = null;
      touchDidFire.current = true;
      if (onSelect) onSelect(row._key, nameCol.key);
    }, 500);
  }, [isClickable, row._key, nameCol.key, onSelect]);

  const handleTouchEnd = useCallback(() => {
    if (longRef.current) {
      clearTimeout(longRef.current);
      longRef.current = null;
      touchDidFire.current = true;
      if (onEntityClick && row._entityId && row._entityKind) onEntityClick(row._entityKind, row._entityId);
    }
    // reset touch flag after click event fires (~300ms)
    setTimeout(() => { touchDidFire.current = false; }, 400);
  }, [onEntityClick, row._entityId, row._entityKind]);

  const handleTouchMove = useCallback(() => {
    if (longRef.current) { clearTimeout(longRef.current); longRef.current = null; }
  }, []);

  const handleClick = useCallback(() => {
    if (touchDidFire.current || !isClickable) return;
    if (onEntityClick && row._entityId && row._entityKind) onEntityClick(row._entityKind, row._entityId);
  }, [isClickable, onEntityClick, row._entityId, row._entityKind]);

  const selBg = isSelected ? 'color-mix(in srgb, var(--primary) 10%, var(--surface))' : undefined;

  if (isGroup) {
    return (
      <div
        onClick={onToggle}
        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: `10px 16px 10px ${indent + 16}px`,
          background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', cursor: 'pointer' }}
      >
        <span style={{ fontSize: 11, color: 'var(--text-2)', width: 16, textAlign: 'center', flexShrink: 0 }}>
          {isCollapsed ? '+' : '−'}
        </span>
        <span style={{ flex: 1, fontWeight: 600, fontSize: 13 }}>{name}</span>
        {sumCols.slice(0, 2).map(c => (
          <span key={c.key} style={{ fontSize: 12, color: 'var(--text-2)' }}>
            {fmtCell(row.cells[c.key], c.type)}
          </span>
        ))}
      </div>
    );
  }

  if (isTotal) {
    return (
      <div style={{ padding: '10px 16px', background: 'var(--surface-2)', borderTop: '2px solid var(--border)', borderBottom: '1px solid var(--border)', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <span style={{ flex: 1, fontWeight: 700, fontSize: 13 }}>{name || 'Итого'}</span>
        {sumCols.map(c => (
          <span key={c.key} style={{ fontWeight: 700, fontSize: 13 }}>
            {c.label}: {fmtCell(row.cells[c.key], c.type)}
          </span>
        ))}
      </div>
    );
  }

  // Data row
  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchMove={handleTouchMove}
      onClick={handleClick}
      style={{
        padding: `8px 16px 8px ${indent + 24}px`,
        borderBottom: '1px solid var(--border)',
        cursor: isClickable ? 'pointer' : undefined,
        background: selBg ?? 'var(--surface)',
      }}
    >
      <div style={{ fontWeight: 500, fontSize: 13, marginBottom: 4 }}>{name}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
        {columns.slice(1).map(c => {
          const v = fmtCell(row.cells[c.key], c.type);
          if (!v) return null;
          return (
            <span key={c.key} style={{ fontSize: 12, color: 'var(--text-2)' }}>
              {c.label}: <span style={{ color: 'var(--text)', fontWeight: c.sum ? 600 : 400 }}>{v}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
