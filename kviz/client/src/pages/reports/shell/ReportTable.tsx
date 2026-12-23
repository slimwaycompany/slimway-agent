import React, { useState, useEffect, useMemo, useCallback, useRef, Fragment } from 'react';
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
}

export interface ReportData {
  rows: ReportRow[];
  /** True when >5 000 detail rows were omitted; server sent group totals only */
  truncated?: boolean;
  /** Arbitrary raw response for custom renderers (e.g. stock pivot) */
  raw?: unknown;
}

interface Props {
  columns: ColDef[];
  data: ReportData;
  onEntityClick?: (kind: string, id: string) => void;
  /** Fades the table while parent fetches updated data */
  faded?: boolean;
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

const ROW_H = 36; // estimated row height for virtual scroll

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

export function ReportTable({ columns, data, onEntityClick, faded }: Props) {
  const isMobile = useMobile();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    setCollapsed(new Set());
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [data]);

  const visible = useMemo(
    () => data.rows.filter(r => r._parents.every(p => !collapsed.has(p))),
    [data.rows, collapsed],
  );

  const total = visible.length;
  const isVirtual = total > 500;
  // shortcut: clientHeight from ref; accurate enough — updates on next scroll event
  const viewH = scrollRef.current?.clientHeight ?? 500;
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
  const slice     = visible.slice(firstVis, lastVis + 1);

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
        {visible.map(row => (
          <MobileRow
            key={row._key}
            row={row}
            columns={columns}
            sumCols={sumCols}
            isCollapsed={row._kind === 'group' && !!row._groupId && collapsed.has(row._groupId)}
            onToggle={row._kind === 'group' && row._groupId ? () => toggleGroup(row._groupId!) : undefined}
            onEntityClick={onEntityClick}
          />
        ))}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <style>{`
        .rpt-row-data:hover td { background: var(--row-hover) !important; }
        .rpt-row-clickable { cursor: pointer !important; }
      `}</style>

      {/* Toolbar */}
      {(hasGroups || data.truncated) && (
        <div style={{ display: 'flex', gap: 8, padding: '6px 12px', borderBottom: '1px solid var(--border)', alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
          {hasGroups && (
            <>
              <button onClick={collapseAll} style={tbBtn}>Свернуть всё</button>
              <button onClick={expandAll}   style={tbBtn}>Развернуть всё</button>
            </>
          )}
          {data.truncated && (
            <span style={{ marginLeft: hasGroups ? 'auto' : 0, fontSize: 12, color: 'var(--warning)' }}>
              Слишком много строк — сузьте период
            </span>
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
    </div>
  );
}

const tbBtn: React.CSSProperties = {
  fontSize: 12, padding: '3px 10px',
  background: 'var(--surface-2)', border: '1px solid var(--border)',
  borderRadius: 'var(--r-sm)', cursor: 'pointer', color: 'var(--text-2)',
};

// ── ReportTableRow ────────────────────────────────────────────────────────────

interface RowProps {
  row: ReportRow;
  columns: ColDef[];
  isCollapsed: boolean;
  onToggle?: () => void;
  onEntityClick?: (kind: string, id: string) => void;
}

// ── MobileRow ──────────────────────────────────────────────────────────────

interface MobileRowProps {
  row: ReportRow;
  columns: ColDef[];
  sumCols: ColDef[];
  isCollapsed: boolean;
  onToggle?: () => void;
  onEntityClick?: (kind: string, id: string) => void;
}

function MobileRow({ row, columns, sumCols, isCollapsed, onToggle, onEntityClick }: MobileRowProps) {
  const isGroup  = row._kind === 'group';
  const isTotal  = row._kind === 'grand-total';
  const isData   = row._kind === 'data';
  const nameCol  = columns[0];
  const name     = fmtCell(row.cells[nameCol.key], nameCol.type);
  const indent   = row._level * 12;
  const isClickable = isData && !!row._entityId && !!onEntityClick;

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
      onClick={isClickable ? () => onEntityClick!(row._entityKind!, row._entityId!) : undefined}
      style={{ padding: `8px 16px 8px ${indent + 24}px`, borderBottom: '1px solid var(--border)',
        cursor: isClickable ? 'pointer' : undefined, background: 'var(--surface)' }}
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

// ── ReportTableRow ────────────────────────────────────────────────────────────

function ReportTableRow({ row, columns, isCollapsed, onToggle, onEntityClick }: RowProps) {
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

  const cls = isData
    ? (isClickable ? 'rpt-row-data rpt-row-clickable' : 'rpt-row-data')
    : undefined;

  return (
    <tr
      className={cls}
      onClick={isClickable ? () => onEntityClick!(row._entityKind!, row._entityId!) : undefined}
    >
      {columns.map((col, ci) => {
        const isFirst = ci === 0;
        const val     = row.cells[col.key];
        const cell    = fmtCell(val, col.type);
        const align   = col.align ?? (col.type === 'money' || col.type === 'number' ? 'right' : 'left');

        return (
          <td key={col.key} style={{
            ...tdBase,
            textAlign: align,
            background: (isFirst || isGroup || isTotal) ? rowBg : undefined,
            position: isFirst ? 'sticky' : undefined,
            left: isFirst ? 0 : undefined,
            zIndex: isFirst ? 1 : undefined,
          }}>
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
