// SheetModel — JSON model for the sheet editor (mirror of server types in xlsxTemplate.ts)

export interface SheetCell {
  v?: string;
  b?: 1;
  it?: 1;
  u?: 1;
  sz?: number;
  fc?: string;
  bg?: string;
  ha?: 'left' | 'center' | 'right';
  va?: 'top' | 'middle' | 'bottom';
  wrap?: 1;
  bt?: string;
  br?: string;
  bb?: string;
  bl?: string;
  btc?: string;
  brc?: string;
  bbc?: string;
  blc?: string;
}

export interface SheetMerge {
  r: number;
  c: number;
  rs: number;
  cs: number;
}

export interface SheetPageSetup {
  orientation?: 'portrait' | 'landscape';
  ml?: number;
  mr?: number;
  mt?: number;
  mb?: number;
}

export interface SheetGroup {
  s: number;           // start index (0-based, inclusive)
  e: number;           // end index (0-based, inclusive)
  collapsed?: boolean;
}

export interface SheetModel {
  rows: number;
  cols: number;
  colWidths: number[];
  rowHeights: number[];
  cells: (SheetCell | null | undefined)[][];
  merges: SheetMerge[];
  pageSetup?: SheetPageSetup;
  defaultFont?: string;
  defaultFontSize?: number;
  rowGroups?: SheetGroup[];
  colGroups?: SheetGroup[];
}

export function emptySheet(rows = 20, cols = 8): SheetModel {
  return {
    rows, cols,
    colWidths: Array(cols).fill(80) as number[],
    rowHeights: Array(rows).fill(20) as number[],
    cells: [],
    merges: [],
    pageSetup: { orientation: 'portrait', ml: 1.78, mr: 1.78, mt: 1.91, mb: 1.91 },
  };
}

/** Build a Set of 'r,c' keys that are covered (not top-left) of a merge. */
export function buildCoveredSet(merges: SheetMerge[]): Set<string> {
  const s = new Set<string>();
  for (const m of merges) {
    for (let r = m.r; r < m.r + m.rs; r++) {
      for (let c = m.c; c < m.c + m.cs; c++) {
        if (r === m.r && c === m.c) continue;
        s.add(`${r},${c}`);
      }
    }
  }
  return s;
}

/** Find the merge that covers position (r, c), or undefined. */
export function findMerge(merges: SheetMerge[], r: number, c: number): SheetMerge | undefined {
  return merges.find(m => r >= m.r && r < m.r + m.rs && c >= m.c && c < m.c + m.cs);
}

/** Return the top-left corner of whatever merge covers (r, c), or (r, c) itself. */
export function mergeTopLeft(merges: SheetMerge[], r: number, c: number): { r: number; c: number } {
  const m = merges.find(m => r >= m.r && r < m.r + m.rs && c >= m.c && c < m.c + m.cs);
  return m ? { r: m.r, c: m.c } : { r, c };
}

/** Deep clone a SheetModel for undo/redo history. */
export function cloneSheet(s: SheetModel): SheetModel {
  return JSON.parse(JSON.stringify(s)) as SheetModel;
}
