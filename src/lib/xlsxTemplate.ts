import ExcelJS from 'exceljs';
import path from 'path';
import JSZip from 'jszip';

type Values = Record<string, string>;

/** Strip xl/drawings and xl/media from an xlsx buffer; warn on return. */
async function stripDrawingsFromBuffer(buf: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  const toRemove: string[] = [];
  zip.forEach(rel => {
    if (rel.startsWith('xl/drawings/') || rel.startsWith('xl/media/')) toRemove.push(rel);
  });
  for (const r of toRemove) zip.remove(r);
  // Patch worksheet .rels files
  for (const relPath of Object.keys(zip.files).filter(p => p.startsWith('xl/worksheets/_rels/') && p.endsWith('.rels'))) {
    let xml = await zip.files[relPath]!.async('text');
    xml = xml.replace(/<Relationship[^>]+(?:drawing|vmlDrawing|image|Drawing)[^/]*\/>/gi, '');
    zip.file(relPath, xml);
  }
  // Patch worksheet XML files
  for (const wsPath of Object.keys(zip.files).filter(p => p.startsWith('xl/worksheets/') && p.endsWith('.xml') && !p.includes('_rels'))) {
    let xml = await zip.files[wsPath]!.async('text');
    xml = xml.replace(/<(?:drawing|legacyDrawing|legacyDrawingHF|picture)[^>]*\/>/gi, '');
    zip.file(wsPath, xml);
  }
  return zip.generateAsync({ type: 'nodebuffer' }) as unknown as Promise<Buffer>;
}

/** Load buffer into ExcelJS workbook; strip drawings and retry if it crashes. Returns warning string if drawings were stripped. */
async function loadXlsx(wb: ExcelJS.Workbook, buf: Buffer): Promise<string | null> {
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    return null;
  } catch {
    const stripped = await stripDrawingsFromBuffer(buf);
    await wb.xlsx.load(stripped as unknown as ArrayBuffer);
    return 'Картинки из файла не перенесены';
  }
}

// Inline copy of amountInWords (client lib not available on server)
const HUNDREDS = ['','сто','двести','триста','четыреста','пятьсот','шестьсот','семьсот','восемьсот','девятьсот'];
const TENS     = ['','','двадцать','тридцать','сорок','пятьдесят','шестьдесят','семьдесят','восемьдесят','девяносто'];
const TEENS    = ['десять','одиннадцать','двенадцать','тринадцать','четырнадцать','пятнадцать','шестнадцать','семнадцать','восемнадцать','девятнадцать'];
const UNITS_M  = ['','один','два','три','четыре','пять','шесть','семь','восемь','девять'];
const UNITS_F  = ['','одна','две','три','четыре','пять','шесть','семь','восемь','девять'];
function plural(n: number, one: string, few: string, many: string): string {
  const r = n % 100, r10 = n % 10;
  if (r >= 11 && r <= 19) return many;
  if (r10 === 1) return one;
  if (r10 >= 2 && r10 <= 4) return few;
  return many;
}
function triads(n: number, fem: boolean): string[] {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  if (h) parts.push(HUNDREDS[h]);
  const rem = n % 100;
  if (rem >= 10 && rem < 20) {
    parts.push(TEENS[rem - 10]);
  } else {
    const t = Math.floor(rem / 10);
    if (t) parts.push(TENS[t]);
    const u = rem % 10;
    if (u) parts.push(fem ? UNITS_F[u] : UNITS_M[u]);
  }
  return parts;
}
function numWords(n: number, fem = false): string {
  if (n === 0) return 'ноль';
  const parts: string[] = [];
  if (n >= 1_000_000_000) { const b = Math.floor(n / 1_000_000_000); parts.push(...triads(b, false)); parts.push(plural(b, 'миллиард', 'миллиарда', 'миллиардов')); n %= 1_000_000_000; }
  if (n >= 1_000_000) { const m = Math.floor(n / 1_000_000); parts.push(...triads(m, false)); parts.push(plural(m, 'миллион', 'миллиона', 'миллионов')); n %= 1_000_000; }
  if (n >= 1_000) { const th = Math.floor(n / 1_000); parts.push(...triads(th, true)); parts.push(plural(th, 'тысяча', 'тысячи', 'тысяч')); n %= 1_000; }
  if (n > 0) parts.push(...triads(n, fem));
  return parts.filter(Boolean).join(' ');
}
export function amountInWords(amount: number): string {
  const intPart = Math.floor(Math.abs(amount));
  const fractPart = Math.round((Math.abs(amount) - intPart) * 100);
  const intWords = numWords(intPart, false);
  const fractWords = numWords(fractPart, false);
  const result = `${intWords} тенге ${fractWords} тиын`;
  return result.charAt(0).toUpperCase() + result.slice(1);
}

function fillText(text: string, values: Values): string {
  return text.replace(/\{([^}]+)\}/g, (match, key) => {
    if (key in values) return values[key];
    console.warn(`[xlsxTemplate] unknown placeholder: {${key}}`);
    return '';
  });
}

/** Safely extract string value from ExcelJS cell (handles richText, formulas, dates). */
function cellText(cell: ExcelJS.Cell): string {
  const cv = cell.value;
  if (cv === null || cv === undefined) return '';
  if (typeof cv === 'string' || typeof cv === 'number' || typeof cv === 'boolean') return String(cv);
  if (cv instanceof Date) {
    return `${String(cv.getUTCDate()).padStart(2,'0')}.${String(cv.getUTCMonth()+1).padStart(2,'0')}.${cv.getUTCFullYear()}`;
  }
  const o = cv as unknown as Record<string, unknown>;
  if (Array.isArray(o.richText)) {
    return (o.richText as Array<{ text?: string }>).map(r => r.text ?? '').join('');
  }
  if ('result' in o) return o.result !== undefined && o.result !== null ? String(o.result) : '';
  if ('text' in o) return String(o.text ?? '');
  return String(cv);
}

/** Fill {placeholders} in every cell of the workbook, return xlsx Buffer. */
export async function fillXlsxTemplate(templatePath: string, values: Values): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const fileBuf = await require('fs').promises.readFile(path.resolve(templatePath));
  const warn = await loadXlsx(wb, fileBuf);
  if (warn) console.warn('[xlsxTemplate] fillXlsxTemplate:', warn);

  wb.eachSheet(ws => {
    ws.eachRow({ includeEmpty: false }, row => {
      row.eachCell({ includeEmpty: false }, cell => {
        if (cell.type === ExcelJS.ValueType.String || cell.type === ExcelJS.ValueType.SharedString) {
          const v = String(cell.value ?? '');
          if (v.includes('{')) {
            cell.value = fillText(v, values);
          }
        } else if (cell.type === ExcelJS.ValueType.RichText) {
          const rt = cell.value as ExcelJS.CellRichTextValue;
          const filled: ExcelJS.CellRichTextValue = {
            richText: rt.richText.map(r => ({
              ...r,
              text: r.text.includes('{') ? fillText(r.text, values) : r.text,
            })),
          };
          cell.value = filled;
        }
      });
    });
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/** Convert first sheet of xlsx buffer to print-ready HTML (one page). */
export async function xlsxToPrintHtml(buffer: Buffer): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const warn = await loadXlsx(wb, buffer);
  if (warn) console.warn('[xlsxTemplate] xlsxToPrintHtml:', warn);
  const ws = wb.worksheets[0];
  if (!ws) return '<p>Нет листа</p>';

  // Page setup
  const pageSetup = ws.pageSetup ?? {};
  const orientation = (pageSetup.orientation === 'landscape') ? 'landscape' : 'portrait';
  const marginLeft   = Number(pageSetup.margins?.left   ?? 0.7) * 2.54;  // cm
  const marginRight  = Number(pageSetup.margins?.right  ?? 0.7) * 2.54;
  const marginTop    = Number(pageSetup.margins?.top    ?? 0.75) * 2.54;
  const marginBottom = Number(pageSetup.margins?.bottom ?? 0.75) * 2.54;

  // Build merge map: each merge cell maps (row,col) → {r:rowspan,c:colspan}
  // then covered cells → null
  const mergeMap = new Map<string, { rowspan: number; colspan: number } | null>();
  try {
    const merges: { top: number; left: number; bottom: number; right: number }[] =
      Object.values((ws as unknown as Record<string, unknown>)._merges ?? {});
    for (const m of merges) {
      mergeMap.set(`${m.top},${m.left}`, { rowspan: m.bottom - m.top + 1, colspan: m.right - m.left + 1 });
      for (let r = m.top; r <= m.bottom; r++) {
        for (let c = m.left; c <= m.right; c++) {
          if (r === m.top && c === m.left) continue;
          mergeMap.set(`${r},${c}`, null);
        }
      }
    }
  } catch { /* merges unavailable */ }

  // Column widths — Excel formula: width × 7 + 5 px at 96 dpi
  const colWidths: number[] = [];
  ws.columns.forEach((col, i) => {
    colWidths[i + 1] = Math.round((Number(col.width ?? 8)) * 7 + 5);
  });

  // Determine used range
  const dim = ws.dimensions;
  if (!dim) return '<p>Пустой лист</p>';
  const rowMin = dim.top, rowMax = dim.bottom;
  const colMin = dim.left, colMax = dim.right;

  // Build table rows
  const rows: string[] = [];
  for (let r = rowMin; r <= rowMax; r++) {
    const wsRow = ws.getRow(r);
    const heightPx = Math.round((Number(wsRow.height ?? 15)) * 1.33); // pt → px
    let cells = '';
    for (let c = colMin; c <= colMax; c++) {
      const key = `${r},${c}`;
      if (mergeMap.get(key) === null) continue; // covered

      const merge = mergeMap.get(key);
      const cell = wsRow.getCell(c);
      const val = cellText(cell);

      // Style extraction
      const font = cell.font ?? {};
      const align = cell.alignment ?? {};
      const fill = cell.fill as ExcelJS.FillPattern | undefined;
      const border = cell.border ?? {};

      let style = `overflow:hidden;`;
      if (heightPx) style += `height:${heightPx}px;`;
      if (font.bold) style += 'font-weight:700;';
      if (font.italic) style += 'font-style:italic;';
      if (font.size) style += `font-size:${font.size}pt;`;
      if (fill?.type === 'pattern' && fill.fgColor?.argb) {
        const argb = String(fill.fgColor.argb);
        style += `background:#${argb.length === 8 ? argb.slice(2) : argb};`;
      }

      const hAlign = align.horizontal === 'center' ? 'center' : align.horizontal === 'right' ? 'right' : 'left';
      const vAlign = align.vertical === 'middle' ? 'middle' : align.vertical === 'bottom' ? 'bottom' : 'top';
      style += `text-align:${hAlign};vertical-align:${vAlign};`;
      if (align.wrapText) style += 'white-space:pre-wrap;word-break:break-word;';
      else style += 'white-space:nowrap;';

      // Borders
      function bord(b: ExcelJS.Border | Partial<ExcelJS.Border> | undefined): string {
        if (!b?.style) return 'none';
        const color = b.color?.argb ? `#${String(b.color.argb).slice(-6)}` : '#000';
        if (b.style === 'thin') return `1px solid ${color}`;
        if (b.style === 'medium') return `2px solid ${color}`;
        if (b.style === 'thick') return `3px solid ${color}`;
        if (b.style === 'dotted') return `1px dotted ${color}`;
        if (b.style === 'dashed' || b.style === 'dashDot') return `1px dashed ${color}`;
        return `1px solid ${color}`;
      }
      style += `border-top:${bord(border.top)};border-right:${bord(border.right)};border-bottom:${bord(border.bottom)};border-left:${bord(border.left)};`;
      style += 'padding:1px 2px;box-sizing:border-box;';

      const attrs = [`style="${style}"`];
      if (merge) {
        if (merge.colspan > 1) attrs.push(`colspan="${merge.colspan}"`);
        if (merge.rowspan > 1) attrs.push(`rowspan="${merge.rowspan}"`);
      }
      const escaped = val.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>');
      cells += `<td ${attrs.join(' ')}>${escaped}</td>`;
    }
    rows.push(`<tr style="height:${heightPx}px">${cells}</tr>`);
  }

  // Col group for widths
  let colGroup = '<colgroup>';
  for (let c = colMin; c <= colMax; c++) {
    colGroup += `<col style="width:${colWidths[c] ?? 56}px">`;
  }
  colGroup += '</colgroup>';

  // Total table width in px
  let tableWidthPx = 0;
  for (let c = colMin; c <= colMax; c++) tableWidthPx += colWidths[c] ?? 56;
  // A4: portrait ~794px, landscape ~1123px (96dpi)
  const pageWidthPx = orientation === 'landscape' ? 1123 : 794;
  const usableWidthPx = pageWidthPx - Math.round((marginLeft + marginRight) * 37.8); // cm → px (96dpi)
  const scale = tableWidthPx > usableWidthPx ? usableWidthPx / tableWidthPx : 1;

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
  @page { size: A4 ${orientation}; margin: ${marginTop}cm ${marginRight}cm ${marginBottom}cm ${marginLeft}cm; }
  * { font-family: Arial, sans-serif; }
  body { margin: 0; padding: 0; background: #fff; color: #000; }
  .wrap { zoom: ${scale.toFixed(4)}; transform-origin: top left; }
  table { border-collapse: collapse; table-layout: fixed; }
</style>
</head><body>
<div class="wrap">
<table>${colGroup}${rows.join('')}</table>
</div>
</body></html>`;
}

// ── SheetModel — JSON model for the sheet editor ──────────────────────────────

export interface SheetCell {
  v?: string;        // cell text value (may contain {placeholder})
  b?: 1;             // bold
  it?: 1;            // italic
  u?: 1;             // underline
  sz?: number;       // font size in pt
  fc?: string;       // font color (#rrggbb)
  bg?: string;       // background color (#rrggbb)
  ha?: 'left' | 'center' | 'right';
  va?: 'top' | 'middle' | 'bottom';
  wrap?: 1;
  bt?: string;       // border-top style (thin/medium/thick/dashed)
  br?: string;       // border-right
  bb?: string;       // border-bottom
  bl?: string;       // border-left
  btc?: string;      // border-top color
  brc?: string;
  bbc?: string;
  blc?: string;
}

export interface SheetMerge {
  r: number;  // 0-based row of top-left corner
  c: number;  // 0-based col of top-left corner
  rs: number; // rowspan (≥2)
  cs: number; // colspan (≥2)
}

export interface SheetPageSetup {
  orientation?: 'portrait' | 'landscape';
  ml?: number;  // margin-left cm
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
  colWidths: number[];   // pixels, length = cols
  rowHeights: number[];  // pixels, length = rows
  // cells[r][c]: undefined/null = empty; SheetCell = formatted content
  // coverage is determined from merges list, not from null values
  cells: (SheetCell | null | undefined)[][];
  merges: SheetMerge[];
  pageSetup?: SheetPageSetup;
  defaultFont?: string;
  defaultFontSize?: number;
  rowGroups?: SheetGroup[];
  colGroups?: SheetGroup[];
}

// Default Office theme hex colors (index 0–9) for resolving theme-based cell colors
const THEME_COLORS = ['FFFFFF','000000','EEECE1','1F497D','4F81BD','C0504D','9BBB59','8064A2','4BACC6','F79646'];

function resolveArgb(color: { argb?: string; theme?: number; tint?: number } | undefined): string | undefined {
  if (!color) return undefined;
  if (color.argb) return String(color.argb);
  if (color.theme !== undefined) {
    const base = THEME_COLORS[color.theme] ?? '000000';
    if (!color.tint) return `FF${base}`;
    const r = parseInt(base.slice(0, 2), 16), g = parseInt(base.slice(2, 4), 16), b = parseInt(base.slice(4, 6), 16);
    const t = color.tint;
    const ap = (ch: number) => Math.max(0, Math.min(255, t > 0 ? Math.round(ch + t * (255 - ch)) : Math.round(ch * (1 + t))));
    return `FF${[ap(r), ap(g), ap(b)].map(x => x.toString(16).padStart(2, '0')).join('')}`;
  }
  return undefined;
}

/** Convert first sheet of xlsx buffer to SheetModel (for the sheet editor). */
export async function xlsxToSheetJson(buffer: Buffer): Promise<{ model: SheetModel; warning?: string }> {
  const wb = new ExcelJS.Workbook();
  const warning = await loadXlsx(wb, buffer) ?? undefined;
  const ws = wb.worksheets[0];
  if (!ws || !ws.dimensions) {
    return { model: { rows: 10, cols: 5, colWidths: Array(5).fill(56) as number[], rowHeights: Array(10).fill(20) as number[], cells: [], merges: [] }, warning };
  }

  const dim = ws.dimensions;
  const rows = dim.bottom - dim.top + 1;
  const cols = dim.right - dim.left + 1;

  // Merges
  const merges: SheetMerge[] = [];
  const coveredAbs = new Set<string>(); // absolute (1-based) keys
  try {
    const rawMerges: { top: number; left: number; bottom: number; right: number }[] =
      Object.values((ws as unknown as Record<string, unknown>)._merges ?? {});
    for (const m of rawMerges) {
      const r0 = m.top - dim.top;
      const c0 = m.left - dim.left;
      const rs = m.bottom - m.top + 1;
      const cs = m.right - m.left + 1;
      if (rs > 1 || cs > 1) {
        merges.push({ r: r0, c: c0, rs, cs });
      }
      for (let rr = m.top; rr <= m.bottom; rr++) {
        for (let cc = m.left; cc <= m.right; cc++) {
          if (rr === m.top && cc === m.left) continue;
          coveredAbs.add(`${rr},${cc}`);
        }
      }
    }
  } catch { /* merges unavailable */ }

  // Column widths
  const colWidths = Array.from({ length: cols }, (_, i) => {
    const col = ws.getColumn(dim.left + i);
    return Math.round((Number(col.width ?? 8)) * 7 + 5);
  });

  // Row heights and cells
  const rowHeights: number[] = [];
  const cells: (SheetCell | null | undefined)[][] = [];

  for (let r = 0; r < rows; r++) {
    const wsRow = ws.getRow(r + dim.top);
    rowHeights[r] = Math.round((Number(wsRow.height ?? 15)) * 1.33);
    cells[r] = [];
    for (let c = 0; c < cols; c++) {
      const absR = r + dim.top;
      const absC = c + dim.left;
      if (coveredAbs.has(`${absR},${absC}`)) {
        cells[r][c] = undefined; // covered — excluded from cells, tracked via merges
        continue;
      }

      const cell = wsRow.getCell(absC);
      const v = cellText(cell);
      const font = cell.font ?? {};
      const align = cell.alignment ?? {};
      const fill = cell.fill as ExcelJS.FillPattern | undefined;
      const border = cell.border ?? {};

      // Skip fully empty cells
      const hasStyle = font.bold || font.italic || (font as Record<string,unknown>).underline
        || font.size || font.color?.argb
        || align.horizontal || align.vertical || align.wrapText
        || fill?.fgColor?.argb
        || border.top?.style || border.right?.style || border.bottom?.style || border.left?.style;
      if (!v && !hasStyle) {
        cells[r][c] = undefined;
        continue;
      }

      const sc: SheetCell = {};
      if (v) sc.v = v;
      if (font.bold) sc.b = 1;
      if (font.italic) sc.it = 1;
      if ((font as Record<string,unknown>).underline) sc.u = 1;
      if (font.size) sc.sz = font.size;
      const fontArgb = resolveArgb(font.color as { argb?: string; theme?: number; tint?: number } | undefined);
      if (fontArgb) {
        const fc = fontArgb.slice(-6);
        if (fc !== '000000') sc.fc = `#${fc}`;
      }
      if (align.horizontal === 'center' || align.horizontal === 'right') sc.ha = align.horizontal;
      if (align.vertical === 'middle' || align.vertical === 'bottom') sc.va = align.vertical;
      if (align.wrapText) sc.wrap = 1;
      if (fill?.type === 'pattern') {
        const fillArgb = resolveArgb(fill.fgColor as { argb?: string; theme?: number; tint?: number } | undefined);
        if (fillArgb && fillArgb !== '00000000' && fillArgb.toLowerCase() !== 'ffffffff') {
          sc.bg = `#${fillArgb.slice(-6)}`;
        }
      }

      function bsBorder(b: Partial<ExcelJS.Border> | undefined): string | undefined {
        return b?.style as string | undefined;
      }
      function bcBorder(b: Partial<ExcelJS.Border> | undefined): string | undefined {
        const argb = resolveArgb(b?.color as { argb?: string; theme?: number; tint?: number } | undefined);
        if (!argb) return undefined;
        const s = argb.slice(-6);
        return s !== '000000' ? `#${s}` : undefined;
      }
      if (border.top?.style) { sc.bt = bsBorder(border.top); const bc = bcBorder(border.top); if (bc) sc.btc = bc; }
      if (border.right?.style) { sc.br = bsBorder(border.right); const bc = bcBorder(border.right); if (bc) sc.brc = bc; }
      if (border.bottom?.style) { sc.bb = bsBorder(border.bottom); const bc = bcBorder(border.bottom); if (bc) sc.bbc = bc; }
      if (border.left?.style) { sc.bl = bsBorder(border.left); const bc = bcBorder(border.left); if (bc) sc.blc = bc; }

      cells[r][c] = sc;
    }
  }

  // Page setup
  const ps = ws.pageSetup ?? {};
  const orientation: 'portrait' | 'landscape' = ps.orientation === 'landscape' ? 'landscape' : 'portrait';
  const ml = Number(ps.margins?.left ?? 0.7) * 2.54;
  const mr = Number(ps.margins?.right ?? 0.7) * 2.54;
  const mt = Number(ps.margins?.top ?? 0.75) * 2.54;
  const mb = Number(ps.margins?.bottom ?? 0.75) * 2.54;

  // Default font from workbook
  const defFont = wb.model?.creator ? undefined : undefined; // ExcelJS doesn't expose defaultFont easily
  const defaultFontName = 'Arial';
  const defaultFontSize = 10;

  return {
    model: {
      rows, cols, colWidths, rowHeights, cells, merges,
      pageSetup: { orientation, ml, mr, mt, mb },
      defaultFont: defaultFontName,
      defaultFontSize,
    },
    warning,
  };
}
