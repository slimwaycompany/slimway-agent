import { useState, useCallback } from 'react';
import React from 'react';

/**
 * Row-selection hook for 1C-style tables.
 * Single click → select; double-click / Enter → open; arrow keys → navigate.
 */
export function useRowSelect() {
  const [selRow,  setSelRow]  = useState<string | null>(null);
  const [selCell, setSelCell] = useState<string | null>(null);

  const reset = useCallback(() => { setSelRow(null); setSelCell(null); }, []);

  /**
   * Handle keyboard navigation.
   * @param e         The keyboard event.
   * @param rowKeys   Ordered list of navigable row keys (data rows only).
   * @param onOpen    Called with the key when Enter is pressed on a selected row.
   */
  const handleKeyDown = useCallback((
    e: React.KeyboardEvent,
    rowKeys: string[],
    onOpen?: (key: string) => void,
  ) => {
    if (e.key === 'Escape') { reset(); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const idx  = selRow != null ? rowKeys.indexOf(selRow) : -1;
      const next = e.key === 'ArrowUp'
        ? Math.max(0, idx < 0 ? rowKeys.length - 1 : idx - 1)
        : Math.min(rowKeys.length - 1, idx + 1);
      const nextKey = rowKeys[next];
      if (nextKey != null) { setSelRow(nextKey); setSelCell(null); }
      return;
    }
    if (e.key === 'Enter' && selRow) onOpen?.(selRow);
  }, [selRow, reset]);

  return { selRow, setSelRow, selCell, setSelCell, reset, handleKeyDown };
}
