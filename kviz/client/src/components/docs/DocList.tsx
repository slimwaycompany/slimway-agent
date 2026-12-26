import React, { useState, useRef, useEffect } from 'react';

export interface DocListCol<T> {
  key: string;
  label: string;
  render: (row: T) => React.ReactNode;
  /** Text value for context-menu "Отобрать по" — defaults to cell textContent */
  getValue?: (row: T) => string;
  align?: 'right' | 'center';
  width?: string;
}

export interface DocListProps<T extends { id: string; status: string }> {
  rows: T[];
  cols: DocListCol<T>[];
  loading?: boolean;
  emptyText?: string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onOpen?: (id: string) => void;
  onPrint?: (id: string) => void;
  /** Context-menu "Отобрать по": col=column key, val=display text */
  onFilterBy?: (col: string, val: string) => void;
  onExclude?: (col: string, val: string) => void;
  onClearFilter?: () => void;
  hasActiveFilter?: boolean;
  /** Rendered above the table (filter bar) */
  header?: React.ReactNode;
  /** Rendered below the table (totals) */
  footer?: React.ReactNode;
}

type CtxState = { rowId: string; colKey: string; colValue: string; x: number; y: number };

const STATUS_CFG: Record<string, { icon: string; color: string; title: string }> = {
  draft:      { icon: '○', color: 'var(--warn-fg, #B45309)',  title: 'Черновик' },
  posted:     { icon: '●', color: 'var(--ok-fg, #065F46)',    title: 'Проведён' },
  in_transit: { icon: '◑', color: 'var(--info-fg, #1E40AF)', title: 'В пути' },
  deleted:    { icon: '✗', color: 'var(--text-2)',             title: 'Помечен' },
};

function CtxBtn({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} style={{
      display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px',
      background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
      fontFamily: 'inherit', color: danger ? 'var(--danger, #ef4444)' : 'var(--text)',
    }}>
      {children}
    </button>
  );
}

export function DocList<T extends { id: string; status: string }>(props: DocListProps<T>) {
  const {
    rows, cols, loading, emptyText = 'Нет документов',
    selectedId, onSelect, onOpen, onPrint,
    onFilterBy, onExclude, onClearFilter, hasActiveFilter,
    header, footer,
  } = props;

  const [ctx, setCtx] = useState<CtxState | null>(null);
  const [selIdx, setSelIdx] = useState(-1);
  const longTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchMovedRef = useRef(false);
  const touchDataRef = useRef<CtxState | null>(null);

  // Sync keyboard selection index when selectedId changes
  useEffect(() => {
    setSelIdx(rows.findIndex(r => r.id === selectedId));
  }, [selectedId, rows]);

  function handleContextMenu(e: React.MouseEvent<HTMLTableRowElement>, row: T, idx: number) {
    e.preventDefault();
    const td = (e.target as HTMLElement).closest('td') as HTMLElement | null;
    const colKey = td?.dataset.col ?? '';
    const colObj = cols.find(c => c.key === colKey);
    const colValue = colObj?.getValue ? colObj.getValue(row) : (td?.textContent?.trim() ?? '');
    setSelIdx(idx);
    onSelect?.(row.id);
    setCtx({ rowId: row.id, colKey, colValue, x: e.clientX, y: e.clientY });
  }

  function handleTouchStart(e: React.TouchEvent<HTMLTableRowElement>, row: T, idx: number) {
    if (e.touches.length !== 1) return;
    touchMovedRef.current = false;
    const t = e.touches[0];
    const td = (e.target as HTMLElement).closest('td') as HTMLElement | null;
    const colKey = td?.dataset.col ?? '';
    const colObj = cols.find(c => c.key === colKey);
    const colValue = colObj?.getValue ? colObj.getValue(row) : (td?.textContent?.trim() ?? '');
    touchDataRef.current = { rowId: row.id, colKey, colValue, x: t.clientX, y: t.clientY };
    longTimerRef.current = setTimeout(() => {
      if (!touchMovedRef.current && touchDataRef.current) {
        setSelIdx(idx);
        onSelect?.(row.id);
        setCtx({ ...touchDataRef.current });
      }
    }, 500);
  }

  function handleTouchMove() {
    touchMovedRef.current = true;
    if (longTimerRef.current) { clearTimeout(longTimerRef.current); longTimerRef.current = null; }
  }

  function handleTouchEnd() {
    if (longTimerRef.current) { clearTimeout(longTimerRef.current); longTimerRef.current = null; }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(selIdx + 1, rows.length - 1);
      setSelIdx(next);
      if (rows[next]) onSelect?.(rows[next].id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = Math.max(selIdx - 1, 0);
      setSelIdx(prev);
      if (rows[prev]) onSelect?.(rows[prev].id);
    } else if (e.key === 'Enter' && selIdx >= 0 && rows[selIdx]) {
      onOpen?.(rows[selIdx].id);
    }
  }

  const TH: React.CSSProperties = {
    padding: '7px 10px', textAlign: 'left', fontSize: 12, fontWeight: 600,
    color: 'var(--text-2)', background: 'var(--surface)',
    borderBottom: '2px solid var(--border)', whiteSpace: 'nowrap',
    position: 'sticky', top: 0, zIndex: 1,
  };
  const TD: React.CSSProperties = {
    padding: '7px 10px', fontSize: 13, borderBottom: '1px solid var(--border)',
    whiteSpace: 'nowrap', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis',
  };

  // Find the clicked row to get getValue() for context menu label
  const ctxRow = ctx ? rows.find(r => r.id === ctx.rowId) : null;
  const ctxCol = ctx ? cols.find(c => c.key === ctx.colKey) : null;
  const ctxVal = ctxRow && ctxCol?.getValue ? ctxCol.getValue(ctxRow) : (ctx?.colValue ?? '');

  return (
    <div
      className="doc-list-wrap"
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, fontFamily: "'Manrope',system-ui,sans-serif" }}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onClick={() => ctx && setCtx(null)}
    >
      {/* Header slot (filter bar) */}
      {header && (
        <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          {header}
        </div>
      )}

      {/* Table */}
      <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
        {loading && (
          <div style={{ padding: 20, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>
        )}
        {!loading && rows.length === 0 && (
          <div style={{ padding: 20, color: 'var(--text-2)', textAlign: 'center' }}>{emptyText}</div>
        )}
        {!loading && rows.length > 0 && (
          <table className="doc-list-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ ...TH, width: 32, padding: '7px 4px 7px 10px' }} />
                {cols.map(c => (
                  <th key={c.key} style={{ ...TH, textAlign: c.align, width: c.width }}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => {
                const isSel = row.id === selectedId;
                const cfg = STATUS_CFG[row.status] ?? STATUS_CFG.draft;
                return (
                  <tr key={row.id}
                    onClick={() => { onSelect?.(row.id); setSelIdx(idx); }}
                    onDoubleClick={() => onOpen?.(row.id)}
                    onMouseDown={e => { if (e.detail > 1) e.preventDefault(); }}
                    onContextMenu={e => handleContextMenu(e, row, idx)}
                    onTouchStart={e => handleTouchStart(e, row, idx)}
                    onTouchMove={handleTouchMove}
                    onTouchEnd={handleTouchEnd}
                    style={{
                      background: isSel
                        ? 'color-mix(in srgb, var(--primary) 10%, var(--surface))'
                        : 'var(--surface)',
                      cursor: 'pointer',
                      opacity: row.status === 'deleted' ? 0.5 : 1,
                      textDecoration: row.status === 'deleted' ? 'line-through' : 'none',
                    }}
                  >
                    <td style={{ ...TD, width: 32, padding: '7px 4px 7px 10px', textAlign: 'center' }}>
                      <span style={{ color: cfg.color, fontSize: 14, lineHeight: 1 }} title={cfg.title}>
                        {cfg.icon}
                      </span>
                    </td>
                    {cols.map(c => (
                      <td key={c.key} data-col={c.key}
                        style={{ ...TD, textAlign: c.align }}>
                        {c.render(row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer slot (totals) */}
      {footer && (
        <div style={{ padding: '10px 12px', borderTop: '1px solid var(--border)', flexShrink: 0 }}>
          {footer}
        </div>
      )}

      {/* Context menu */}
      {ctx && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 998 }} onClick={() => setCtx(null)} />
          <div style={{
            position: 'fixed', top: ctx.y, left: ctx.x, zIndex: 999,
            background: 'var(--surface)', border: '1px solid var(--border)',
            borderRadius: 8, boxShadow: '0 4px 16px var(--shadow, rgba(0,0,0,.12))',
            minWidth: 200, padding: '4px 0',
          }} onClick={e => e.stopPropagation()}>
            {onOpen && (
              <CtxBtn onClick={() => { onOpen(ctx.rowId); setCtx(null); }}>Открыть</CtxBtn>
            )}
            {ctxVal && (onFilterBy || onExclude) && (
              <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
            )}
            {ctxVal && onFilterBy && (
              <CtxBtn onClick={() => { onFilterBy(ctx.colKey, ctxVal); setCtx(null); }}>
                Отобрать по «{ctxVal.length > 20 ? ctxVal.slice(0, 20) + '…' : ctxVal}»
              </CtxBtn>
            )}
            {ctxVal && onExclude && (
              <CtxBtn onClick={() => { onExclude(ctx.colKey, ctxVal); setCtx(null); }}>
                Кроме «{ctxVal.length > 20 ? ctxVal.slice(0, 20) + '…' : ctxVal}»
              </CtxBtn>
            )}
            {hasActiveFilter && onClearFilter && (
              <CtxBtn onClick={() => { onClearFilter(); setCtx(null); }}>Снять отбор</CtxBtn>
            )}
            {onPrint && (
              <>
                <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
                <CtxBtn onClick={() => { onPrint(ctx.rowId); setCtx(null); }}>Печать</CtxBtn>
              </>
            )}
          </div>
        </>
      )}

      <style>{`
        .doc-list-wrap:focus { outline: none; }
        .doc-list-table tbody tr:hover td { background: var(--row-hover, rgba(0,0,0,.03)); }
        @media (max-width: 640px) {
          .doc-list-table thead { display: none; }
          .doc-list-table tbody tr { display: flex; flex-wrap: wrap; padding: 10px 4px; border-bottom: 1px solid var(--border) !important; }
          .doc-list-table tbody td { border: none !important; padding: 1px 6px !important; white-space: normal !important; }
        }
      `}</style>
    </div>
  );
}

export default DocList;
