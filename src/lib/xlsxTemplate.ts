import ExcelJS from 'exceljs';
import path from 'path';

type Values = Record<string, string>;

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

/** Fill {placeholders} in every cell of the workbook, return xlsx Buffer. */
export async function fillXlsxTemplate(templatePath: string, values: Values): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.resolve(templatePath));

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
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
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

  // Column widths (ExcelJS uses characters ~7px each)
  const colWidths: number[] = [];
  ws.columns.forEach((col, i) => {
    colWidths[i + 1] = Math.round((Number(col.width ?? 8)) * 7);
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
      const val = String(cell.value ?? '');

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
  body { margin: 0; padding: 0; }
  .wrap { zoom: ${scale.toFixed(4)}; transform-origin: top left; }
  table { border-collapse: collapse; table-layout: fixed; }
</style>
</head><body>
<div class="wrap">
<table>${colGroup}${rows.join('')}</table>
</div>
</body></html>`;
}
