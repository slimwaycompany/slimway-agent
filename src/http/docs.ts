import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import multer from 'multer';
import mammoth from 'mammoth';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms, canDo, allow, scopeCoversDoc } from './auth';
import { getActiveBranchId, FIRST_BRANCH_ID, checkSql176 } from '../core/branch';
import { fillXlsxTemplate, xlsxToPrintHtml, xlsxToSheetJson, amountInWords, type SheetModel } from '../lib/xlsxTemplate';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });

const DOCS_DIR   = path.resolve(process.cwd(), 'templates', 'docs');
const KASSA_DOCS = path.resolve(process.cwd(), 'templates', 'kassa-docs');
const TEMPLATES2 = path.resolve(process.cwd(), 'templates', '2');

type Row = Record<string, unknown>;

export const CODE_META: Record<string, string> = {
  anketa:           'Анкета клиента',
  contract:         'Договор',
  contract_partial: 'Договор с предоплатой / рассрочкой',
  rko:              'РКО',
  pko:              'ПКО',
  refund_statement: 'Заявление на возврат',
  refund_receipt:   'Возвратный чек',
  refund_buyer:     'Возврат покупателю',
  transfer:         'Перемещение товара',
  writeoff_act:     'Акт списания',
  z_report:         'Z-отчёт',
  stock:            'Остатки товаров',
  absence_act:      'Акт об отсутствии',
  explanatory:      'Объяснительная записка',
};

const KIND_META: Record<string, 'html' | 'sheet'> = {
  anketa: 'html', contract: 'html', contract_partial: 'html',
  refund_statement: 'html', writeoff_act: 'html', transfer: 'html',
  z_report: 'html', stock: 'html', absence_act: 'html', explanatory: 'html',
  rko: 'sheet', pko: 'sheet', refund_receipt: 'sheet', refund_buyer: 'sheet',
};

const GROUP_META: Record<string, string> = {
  anketa: 'Продажа и клиент', contract: 'Продажа и клиент', contract_partial: 'Продажа и клиент',
  rko: 'Касса и финансы', pko: 'Касса и финансы', refund_statement: 'Касса и финансы',
  refund_receipt: 'Касса и финансы', refund_buyer: 'Касса и финансы', z_report: 'Касса и финансы',
  transfer: 'Склад', writeoff_act: 'Склад', stock: 'Склад',
  absence_act: 'Сотрудники', explanatory: 'Сотрудники',
};

// fallback file (without .html)
const FILE_MAP: Record<string, string> = {
  anketa: 'anketa', contract: 'dogovor', contract_partial: 'dogovor',
  refund_statement: 'refund_statement', writeoff_act: 'writeoff_act',
  transfer: 'transfer', z_report: 'z_report', stock: 'stock',
  absence_act: 'absence_act', explanatory: 'explanatory',
};

// xlsx fallback for sheet forms
const XLSX_FALLBACK: Record<string, string> = {
  rko:            path.join(KASSA_DOCS, 'rko.xlsx'),
  pko:            path.join(KASSA_DOCS, 'pko.xlsx'),
  refund_receipt: path.join(KASSA_DOCS, 'refund-receipt.xlsx'),
  refund_buyer:   path.join(TEMPLATES2, 'Возврат покупателю.xlsx'),
};

// FORM_FIELDS: list of available {{vars}} per form for the fields panel
const FORM_FIELDS: Record<string, { key: string; label: string }[]> = {
  rko: [
    { key: 'org_name', label: 'Организация' }, { key: 'bin', label: 'БИН' },
    { key: 'doc_no', label: 'Номер' }, { key: 'doc_date', label: 'Дата' },
    { key: 'doc_date_long', label: 'Дата прописью' }, { key: 'amount', label: 'Сумма' },
    { key: 'amount_words', label: 'Сумма прописью' }, { key: 'person_name', label: 'Получатель' },
    { key: 'basis', label: 'Основание' }, { key: 'director', label: 'Директор' },
    { key: 'chief_accountant', label: 'Гл. бухгалтер' }, { key: 'cashier', label: 'Кассир' },
  ],
  pko: [
    { key: 'org_name', label: 'Организация' }, { key: 'bin', label: 'БИН' },
    { key: 'doc_no', label: 'Номер' }, { key: 'doc_date', label: 'Дата' },
    { key: 'doc_date_long', label: 'Дата прописью' }, { key: 'amount', label: 'Сумма' },
    { key: 'amount_words', label: 'Сумма прописью' }, { key: 'person_name', label: 'Плательщик' },
    { key: 'basis', label: 'Основание' }, { key: 'director', label: 'Директор' },
    { key: 'chief_accountant', label: 'Гл. бухгалтер' }, { key: 'cashier', label: 'Кассир' },
  ],
  refund_statement: [
    { key: 'org_name', label: 'Организация' }, { key: 'client_fio', label: 'ФИО клиента' },
    { key: 'client_iin', label: 'ИИН' }, { key: 'client_address', label: 'Адрес' },
    { key: 'client_phone', label: 'Телефон' }, { key: 'sale_date', label: 'Дата продажи' },
    { key: 'plan_name', label: 'Абонемент' }, { key: 'sale_no', label: 'Номер договора' },
    { key: 'sale_price', label: 'Стоимость' }, { key: 'reason', label: 'Причина' },
    { key: 'refund_amount', label: 'Сумма возврата' }, { key: 'refund_amount_words', label: 'Прописью' },
    { key: 'refund_method', label: 'Метод возврата' }, { key: 'doc_date', label: 'Дата' },
  ],
  refund_receipt: [
    { key: 'request_no', label: 'Номер заявки' }, { key: 'doc_date', label: 'Дата' },
    { key: 'org_name', label: 'Организация' }, { key: 'bin', label: 'БИН' },
    { key: 'client_fio', label: 'ФИО клиента' }, { key: 'client_phone', label: 'Телефон' },
    { key: 'plan_name', label: 'Абонемент' }, { key: 'refund_amount', label: 'Сумма' },
    { key: 'refund_amount_words', label: 'Прописью' }, { key: 'cash_amount', label: 'Наличными' },
    { key: 'card_amount', label: 'Безналично' }, { key: 'cashier', label: 'Кассир' },
  ],
  transfer: [
    { key: 'doc_no', label: 'Номер' }, { key: 'doc_date', label: 'Дата' },
    { key: 'org_name', label: 'Организация' }, { key: 'org_bin', label: 'БИН' },
    { key: 'org_address', label: 'Адрес' }, { key: 'wh_from_label', label: 'Откуда' },
    { key: 'wh_to_label', label: 'Куда' }, { key: 'created_by', label: 'Составил' },
    { key: 'items_table', label: 'Таблица позиций' }, { key: 'comment_block', label: 'Комментарий' },
  ],
  writeoff_act: [
    { key: 'doc_no', label: 'Номер' }, { key: 'doc_date', label: 'Дата' },
    { key: 'org_name', label: 'Организация' }, { key: 'org_bin', label: 'БИН' },
    { key: 'org_address', label: 'Адрес' }, { key: 'wh_label', label: 'Склад' },
    { key: 'reason', label: 'Причина' }, { key: 'created_by', label: 'Составил' },
    { key: 'items_table', label: 'Таблица позиций' },
  ],
  z_report: [
    { key: 'closing_no', label: 'Номер закрытия' }, { key: 'org', label: 'Организация' },
    { key: 'address', label: 'Адрес' }, { key: 'opened_at', label: 'Начало смены' },
    { key: 'closed_at', label: 'Конец смены' }, { key: 'opening_cash', label: 'Остаток на открытие' },
    { key: 'kassa_name', label: 'Касса' }, { key: 'cash_in', label: 'Приход нал.' },
    { key: 'cash_out', label: 'Расход нал.' }, { key: 'cash_left', label: 'Остаток нал.' },
    { key: 'card_in', label: 'Приход безнал.' }, { key: 'card_out', label: 'Расход безнал.' },
    { key: 'counted_cash', label: 'Пересчитано' }, { key: 'handed_sum', label: 'Сдано' },
    { key: 'handed_fio', label: 'Кто сдал' },
  ],
  stock: [
    { key: 'org_name', label: 'Организация' }, { key: 'as_of_date', label: 'Дата' },
    { key: 'wh_name', label: 'Склад' }, { key: 'items_table', label: 'Таблица остатков' },
  ],
  absence_act: [
    { key: 'org_name', label: 'Организация' }, { key: 'act_date', label: 'Дата составления' },
    { key: 'employee_name', label: 'ФИО сотрудника' }, { key: 'position', label: 'Должность' },
    { key: 'absence_date', label: 'Дата отсутствия' }, { key: 'time_from', label: 'Время с' },
    { key: 'time_to', label: 'Время до' }, { key: 'reason', label: 'Причина' },
    { key: 'compiled_by', label: 'Составил' },
  ],
  explanatory: [
    { key: 'org_name', label: 'Организация' }, { key: 'act_date', label: 'Дата' },
    { key: 'employee_name', label: 'ФИО сотрудника' }, { key: 'position', label: 'Должность' },
    { key: 'event_date', label: 'Дата события' }, { key: 'text', label: 'Текст объяснения' },
    { key: 'compiled_by', label: 'Составил' },
  ],
};

// Add contract fields to FORM_FIELDS
['anketa', 'contract', 'contract_partial'].forEach(c => {
  FORM_FIELDS[c] = [
    { key: 'fio', label: 'ФИО клиента' }, { key: 'phone', label: 'Телефон' },
    { key: 'birth_day', label: 'Дата рождения' }, { key: 'passport_address', label: 'Адрес' },
    { key: 'client_iin', label: 'ИИН' }, { key: 'contract_today_date', label: 'Дата договора' },
    { key: 'contract_price', label: 'Сумма продажи' }, { key: 'contract_template_name', label: 'Абонементы' },
    { key: 'contract_end_date', label: 'Дата окончания' }, { key: 'contract_plans_table', label: 'Таблица абонементов' },
    { key: 'contract_legal_name', label: 'Юрлицо' }, { key: 'contract_legal_bin', label: 'БИН' },
    { key: 'branch_address', label: 'Адрес филиала' }, { key: 'branch_hours', label: 'Часы работы' },
    { key: 'paid_amount', label: 'Оплачено' }, { key: 'debt_amount', label: 'Остаток долга' },
    { key: 'pay_mode_label', label: 'Вид оплаты' }, { key: 'installments_table', label: 'График рассрочки' },
  ];
});

/** Merge {{var}} tokens that Word splits across HTML tags (e.g. {{<span>var</span>}}). */
function fixSplitVars(html: string): string {
  // Remove tags between {{ and }} that Word injects
  return html.replace(/\{\{([^}]*?)<[^>]+>([^}]*?)\}\}/g, '{{$1$2}}')
    .replace(/\{\{([^}]*?)<[^>]+>([^}]*?)\}\}/g, '{{$1$2}}'); // second pass for deeply nested splits
}

/** Render stored SheetModel to print-ready HTML with variable substitution. */
function sheetJsonToPrintHtml(sheet: SheetModel, vars: Record<string, string>): string {
  // Collapsed groups are excluded from print output
  const collapsedRows = new Set<number>();
  for (const g of sheet.rowGroups ?? []) {
    if (g.collapsed) for (let r = g.s; r <= g.e; r++) collapsedRows.add(r);
  }
  const collapsedCols = new Set<number>();
  for (const g of sheet.colGroups ?? []) {
    if (g.collapsed) for (let c = g.s; c <= g.e; c++) collapsedCols.add(c);
  }

  const covered = new Set<string>();
  const mergeMap = new Map<string, { rs: number; cs: number }>();
  for (const m of sheet.merges) {
    mergeMap.set(`${m.r},${m.c}`, { rs: m.rs, cs: m.cs });
    for (let r = m.r; r < m.r + m.rs; r++) {
      for (let c = m.c; c < m.c + m.cs; c++) {
        if (r === m.r && c === m.c) continue;
        covered.add(`${r},${c}`);
      }
    }
  }

  let colGroup = '<colgroup>';
  for (let c = 0; c < sheet.cols; c++) {
    if (!collapsedCols.has(c)) colGroup += `<col style="width:${sheet.colWidths[c] ?? 56}px">`;
  }
  colGroup += '</colgroup>';

  function bStyle(s?: string, color?: string): string {
    if (!s) return 'none';
    const col = color ?? '#000';
    if (s === 'thin') return `1px solid ${col}`;
    if (s === 'medium') return `2px solid ${col}`;
    if (s === 'thick') return `3px solid ${col}`;
    if (s === 'dashed') return `1px dashed ${col}`;
    return `1px solid ${col}`;
  }

  const tableRows: string[] = [];
  for (let r = 0; r < sheet.rows; r++) {
    if (collapsedRows.has(r)) continue;
    const h = sheet.rowHeights[r] ?? 20;
    let cells = '';
    for (let c = 0; c < sheet.cols; c++) {
      if (collapsedCols.has(c)) continue;
      if (covered.has(`${r},${c}`)) continue;
      const cell = sheet.cells[r]?.[c];
      const merge = mergeMap.get(`${r},${c}`);
      const rawVal = cell?.v ?? '';
      const val = rawVal.replace(/\{([^}]+)\}/g, (_, k) => htmlEsc(vars[k] ?? ''));
      let style = `height:${h}px;overflow:hidden;padding:1px 3px;box-sizing:border-box;`;
      if (cell?.b) style += 'font-weight:700;';
      if (cell?.it) style += 'font-style:italic;';
      if (cell?.u) style += 'text-decoration:underline;';
      if (cell?.sz) style += `font-size:${cell.sz}pt;`;
      if (cell?.fc) style += `color:${cell.fc};`;
      if (cell?.bg) style += `background:${cell.bg};`;
      style += `text-align:${cell?.ha ?? 'left'};vertical-align:${cell?.va ?? 'top'};`;
      if (cell?.wrap) style += 'white-space:pre-wrap;word-break:break-word;';
      else style += 'white-space:nowrap;';
      style += `border-top:${bStyle(cell?.bt,cell?.btc)};border-right:${bStyle(cell?.br,cell?.brc)};border-bottom:${bStyle(cell?.bb,cell?.bbc)};border-left:${bStyle(cell?.bl,cell?.blc)};`;
      const attrs = [`style="${style}"`];
      if (merge?.rs && merge.rs > 1) attrs.push(`rowspan="${merge.rs}"`);
      if (merge?.cs && merge.cs > 1) attrs.push(`colspan="${merge.cs}"`);
      cells += `<td ${attrs.join(' ')}>${val.replace(/\n/g, '<br>')}</td>`;
    }
    tableRows.push(`<tr style="height:${h}px">${cells}</tr>`);
  }

  let totalW = 0;
  for (let c = 0; c < sheet.cols; c++) totalW += sheet.colWidths[c] ?? 56;
  const ps = sheet.pageSetup ?? {};
  const orientation = ps.orientation ?? 'portrait';
  const ml = ps.ml ?? 1.78; const mr = ps.mr ?? 1.78; const mt = ps.mt ?? 1.91; const mb = ps.mb ?? 1.91;
  const pageW = orientation === 'landscape' ? 1123 : 794;
  const usable = pageW - Math.round((ml + mr) * 37.8);
  const scale = totalW > usable ? (usable / totalW).toFixed(4) : '1';

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
  @page { size: A4 ${orientation}; margin: ${mt}cm ${mr}cm ${mb}cm ${ml}cm; }
  * { font-family: ${sheet.defaultFont ?? 'Arial'}, sans-serif; font-size: ${sheet.defaultFontSize ?? 10}pt; }
  body { margin: 0; padding: 0; background: #fff; color: #000; }
  .wrap { zoom: ${scale}; transform-origin: top left; }
  table { border-collapse: collapse; table-layout: fixed; }
</style>
</head><body>
<div class="wrap">
<table>${colGroup}${tableRows.join('')}</table>
</div>
</body></html>`;
}

function htmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function subst(html: string, vars: Record<string, string>): string {
  return html.replace(/\{\{(\w+)\}\}/g, (_, k) => k in vars ? vars[k] : '________');
}
function fmtPhone(raw: string): string {
  const d = raw.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '7') return `+7 ${d.slice(1,4)} ${d.slice(4,7)} ${d.slice(7,9)} ${d.slice(9,11)}`;
  return raw;
}
function fmtRu(d: Date): string {
  const dd = String(d.getUTCDate()).padStart(2,'0');
  const mm = String(d.getUTCMonth()+1).padStart(2,'0');
  return `${dd}.${mm}.${d.getUTCFullYear()}`;
}
function ymd2ru(iso: string): string {
  const [y,mo,d] = iso.slice(0,10).split('-');
  return `${d}.${mo}.${y}`;
}
function addDays(isoDate: string, n: number): string {
  return fmtRu(new Date(new Date(isoDate + 'T00:00:00Z').getTime() + n * 86400_000));
}
function iinToDob(iin: string): string | null {
  if (!/^\d{12}$/.test(iin)) return null;
  const yy = iin.slice(0,2), mm = iin.slice(2,4), dd = iin.slice(4,6), c = parseInt(iin[6]);
  const century = c <= 2 ? '19' : c <= 4 ? '20' : '18';
  if (+mm < 1 || +mm > 12 || +dd < 1 || +dd > 31) return null;
  return `${century}${yy}-${mm}-${dd}`;
}
function isFullDoc(html: string): boolean {
  const s = html.trimStart();
  return s.startsWith('<!DOCTYPE') || s.startsWith('<html');
}

function wrapPrint(body: string, title: string): string {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>${htmlEsc(title)}</title><style>@page{size:A4;margin:10mm}body{margin:0;font-family:Arial,sans-serif}@media print{body{margin:0}}</style></head><body>${body}</body></html>`;
}

/** Determine effective kind from DB content; falls back to KIND_META. */
export function effectiveKind(code: string, rec: { html: string | null; sheet_json: SheetModel | null } | null): 'html' | 'sheet' {
  if (rec?.sheet_json) return 'sheet';
  if (rec?.html) return 'html';
  return KIND_META[code] ?? 'html';
}

/** Detect OLE2 vs ZIP (docx/xlsx) from magic bytes. */
function detectOfficeType(buf: Buffer): 'docx' | 'xlsx' | 'ole2' | 'unknown' {
  if (buf.length < 4) return 'unknown';
  if (buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0) return 'ole2';
  if (!(buf[0] === 0x50 && buf[1] === 0x4B)) return 'unknown';
  // Scan first 8 KB for ZIP local file headers to find word/ or xl/ entries
  const scanLen = Math.min(buf.length, 8192);
  for (let pos = 0; pos + 30 < scanLen; pos++) {
    if (buf[pos] === 0x50 && buf[pos+1] === 0x4B && buf[pos+2] === 0x03 && buf[pos+3] === 0x04) {
      const fnLen = buf.readUInt16LE(pos + 26);
      if (fnLen > 0 && pos + 30 + fnLen <= scanLen) {
        const fn = buf.slice(pos + 30, pos + 30 + fnLen).toString('ascii');
        if (fn.startsWith('word/')) return 'docx';
        if (fn.startsWith('xl/')) return 'xlsx';
      }
    }
  }
  return 'unknown';
}

/** Get DB record (html + sheet_json). */
async function getDbRecord(code: string): Promise<{ html: string | null; sheet_json: SheetModel | null } | null> {
  try {
    const { data } = await supabase.from('crm_doc_templates').select('html,sheet_json').eq('code', code).maybeSingle();
    if (!data) return null;
    const r = data as Row;
    return {
      html: r.html ? String(r.html) : null,
      sheet_json: r.sheet_json ? (r.sheet_json as unknown as SheetModel) : null,
    };
  } catch { return null; }
}

async function getTpl(code: string): Promise<string | null> {
  const rec = await getDbRecord(code);
  if (rec?.html) return rec.html;
  const fp = path.join(DOCS_DIR, `${FILE_MAP[code] ?? code}.html`);
  if (fs.existsSync(fp)) return fs.readFileSync(fp, 'utf-8');
  return null;
}

/** Unified render: sheet_json → DB html → html file → xlsx fallback */
export async function renderDoc(code: string, vars: Record<string, string>): Promise<string> {
  const rec = await getDbRecord(code);
  const kind = effectiveKind(code, rec);

  // 1. sheet_json
  if (rec?.sheet_json) {
    return sheetJsonToPrintHtml(rec.sheet_json, vars);
  }
  // 2. DB HTML override
  if (rec?.html) {
    const rendered = subst(rec.html, vars);
    return isFullDoc(rendered) ? rendered : wrapPrint(rendered, CODE_META[code] ?? code);
  }
  // 3. HTML file fallback
  const fp = path.join(DOCS_DIR, `${FILE_MAP[code] ?? code}.html`);
  if (fs.existsSync(fp)) {
    const html = fs.readFileSync(fp, 'utf-8');
    const rendered = subst(html, vars);
    return isFullDoc(rendered) ? rendered : wrapPrint(rendered, CODE_META[code] ?? code);
  }
  // 4. xlsx fallback for sheet forms
  const xlsxPath = XLSX_FALLBACK[code];
  if (xlsxPath && fs.existsSync(xlsxPath)) {
    const buffer = await fillXlsxTemplate(xlsxPath, vars);
    return xlsxToPrintHtml(buffer);
  }
  throw new Error(`Шаблон не найден: ${code}`);
}

async function buildVars(clientId?: string, saleId?: string, branchId: string = FIRST_BRANCH_ID): Promise<Record<string, string>> {
  const nowUTC5 = new Date(Date.now() + 5 * 3600_000);
  const v: Record<string,string> = {
    fio: '', phone: '', birth_day: '', passport_address: '', client_iin: '',
    contract_today_date: fmtRu(nowUTC5),
    contract_end_date: '', contract_price: '',
    contract_template_name: '', contract_plans_table: '',
    contract_legal_name: '', contract_legal_bin: '',
    branch_address: '', branch_hours: '',
    paid_amount: '', debt_amount: '', pay_mode_label: '', installments_table: '',
    branch_phone: '', branch_whatsapp: '', branch_instagram: '', branch_contacts: '',
  };

  const { data: branchRaw } = await supabase.from('crm_branches')
    .select('legal_name,bin,address,city,work_hours').eq('id', branchId).single();
  if (branchRaw) {
    const b = branchRaw as Row;
    v.contract_legal_name = htmlEsc(String(b.legal_name ?? ''));
    v.contract_legal_bin  = htmlEsc(String(b.bin ?? ''));
    v.branch_address      = htmlEsc(`г. ${b.city ?? ''}, ${b.address ?? ''}`);
    v.branch_hours        = htmlEsc(String(b.work_hours ?? ''));
  }
  if (await checkSql176()) {
    const { data: contacts } = await (supabase.from('crm_branch_contacts') as any)
      .select('kind,value,label').eq('branch_id', branchId).order('sort').order('created_at');
    if (contacts) {
      const rows = contacts as Row[];
      const byKind = (k: string) => rows.filter(c => c.kind === k).map(c => String(c.value ?? '')).filter(Boolean);
      v.branch_phone     = byKind('phone')[0] ?? '';
      v.branch_whatsapp  = byKind('whatsapp')[0] ?? '';
      v.branch_instagram = byKind('instagram')[0] ?? '';
      v.branch_contacts  = rows.map(c => {
        const lbl = String(c.label ?? c.kind ?? '');
        const val = String(c.value ?? '');
        return lbl ? `${lbl}: ${val}` : val;
      }).join('; ');
    }
  }

  if (clientId) {
    const { data: c } = await supabase.from('crm_clients')
      .select('full_name,phone,iin,birth_date,address').eq('id', clientId).maybeSingle();
    if (c) {
      const cl = c as Row;
      v.fio              = htmlEsc(String(cl.full_name ?? ''));
      v.phone            = cl.phone ? htmlEsc(fmtPhone(String(cl.phone))) : '';
      v.client_iin       = htmlEsc(String(cl.iin ?? ''));
      v.passport_address = htmlEsc(String(cl.address ?? ''));
      let dob = '';
      if (cl.iin) dob = iinToDob(String(cl.iin)) ?? '';
      if (!dob && cl.birth_date) dob = String(cl.birth_date).slice(0,10);
      if (dob) v.birth_day = ymd2ru(dob);
    }
  }

  if (saleId) {
    const { data: s } = await supabase.from('crm_sales')
      .select('total,paid_at,paid_amount,debt_amount,pay_mode,installment_months,crm_sale_items(item_type,name,plan_id,unit_price,qty)')
      .eq('id', saleId).maybeSingle();
    if (s) {
      const sale = s as Row;
      const paidAt = String(sale.paid_at ?? '').slice(0,10) || nowUTC5.toISOString().slice(0,10);
      v.contract_today_date = ymd2ru(paidAt);
      v.contract_price = Number(sale.total ?? 0).toLocaleString('ru-RU') + ' ₸';
      v.paid_amount    = Number(sale.paid_amount ?? 0).toLocaleString('ru-RU') + ' ₸';
      v.debt_amount    = Number(sale.debt_amount ?? 0).toLocaleString('ru-RU') + ' ₸';
      const payMode  = String(sale.pay_mode ?? 'full');
      const months   = Number(sale.installment_months ?? 0);
      v.pay_mode_label = payMode === 'prepay' ? 'Предоплата' : payMode === 'installment' ? `Рассрочка на ${months} мес.` : 'Полная оплата';

      const items = (sale.crm_sale_items as Row[]) ?? [];
      const planItems = items.filter(i => i.item_type === 'plan');
      v.contract_template_name = planItems.map(i => String(i.name ?? '')).join(', ');

      let maxEnd = '';
      const tableRows: string[] = [];
      for (const pi of planItems) {
        let vd = 30, ed = 0;
        if (pi.plan_id) {
          const { data: plan } = await supabase.from('crm_plans').select('validity_days,extra_days').eq('id', pi.plan_id).maybeSingle();
          if (plan) { vd = Number((plan as Row).validity_days ?? 30); ed = Number((plan as Row).extra_days ?? 0); }
        }
        const endDate = addDays(paidAt, 14 + vd + ed);
        if (!maxEnd || endDate > maxEnd) maxEnd = endDate;
        const price = Number(pi.unit_price ?? 0) * Number(pi.qty ?? 1);
        tableRows.push(`<tr><td style="border:1px solid #000;padding:3px 6px">${htmlEsc(String(pi.name ?? ''))}</td><td style="border:1px solid #000;padding:3px 6px;text-align:center">${vd}</td><td style="border:1px solid #000;padding:3px 6px;text-align:center">${endDate}</td><td style="border:1px solid #000;padding:3px 6px;text-align:right">${price.toLocaleString('ru-RU')} ₸</td></tr>`);
      }
      v.contract_end_date     = maxEnd || addDays(paidAt, 44);
      v.contract_plans_table  = planItems.length
        ? `<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:#f5f5f5"><th style="border:1px solid #000;padding:3px 6px;text-align:left">Абонемент</th><th style="border:1px solid #000;padding:3px 6px">Дней</th><th style="border:1px solid #000;padding:3px 6px">До</th><th style="border:1px solid #000;padding:3px 6px">Сумма</th></tr></thead><tbody>${tableRows.join('')}</tbody></table>`
        : '';

      if (payMode === 'installment') {
        const { data: insts } = await supabase.from('crm_installments')
          .select('installment_no,due_date,amount,status').eq('sale_id', saleId).order('installment_no');
        if (insts && (insts as Row[]).length > 0) {
          const STATUS_RU: Record<string,string> = { paid: 'Оплачен', pending: 'Ожидает', partial: 'Частично', overdue: 'Просрочен' };
          const rows = (insts as Row[]).map(ins =>
            `<tr><td style="border:1px solid #000;padding:3px 6px;text-align:center">${ins.installment_no}</td><td style="border:1px solid #000;padding:3px 6px;text-align:center">${String(ins.due_date ?? '').slice(0,10)}</td><td style="border:1px solid #000;padding:3px 6px;text-align:right">${Number(ins.amount ?? 0).toLocaleString('ru-RU')} ₸</td><td style="border:1px solid #000;padding:3px 6px;text-align:center">${STATUS_RU[String(ins.status ?? '')] ?? String(ins.status ?? '')}</td></tr>`
          );
          v.installments_table = `<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:#f5f5f5"><th style="border:1px solid #000;padding:3px 6px">№</th><th style="border:1px solid #000;padding:3px 6px">Дата</th><th style="border:1px solid #000;padding:3px 6px">Сумма</th><th style="border:1px solid #000;padding:3px 6px">Статус</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
        }
      }
    }
  }
  return v;
}

function sampleVars(branch: Row | null): Record<string,string> {
  const b = branch ?? {};
  const today = fmtRu(new Date(Date.now() + 5*3600_000));
  return {
    fio: 'Тестова Анна Ивановна', phone: '+7 777 123 45 67',
    birth_day: '01.01.1990', passport_address: 'г. Астана, ул. Кабанбай батыра, 1', client_iin: '900101300001',
    contract_today_date: today, contract_end_date: addDays(new Date(Date.now()+5*3600_000).toISOString().slice(0,10), 44),
    contract_price: '45 000 ₸', contract_template_name: 'Результат 10 сеансов',
    contract_plans_table: '<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr><th style="border:1px solid #000;padding:3px 6px;text-align:left">Абонемент</th><th style="border:1px solid #000;padding:3px 6px">Дней</th><th style="border:1px solid #000;padding:3px 6px">До</th><th style="border:1px solid #000;padding:3px 6px">Сумма</th></tr></thead><tbody><tr><td style="border:1px solid #000;padding:3px 6px">Результат 10 сеансов</td><td style="border:1px solid #000;padding:3px 6px;text-align:center">30</td><td style="border:1px solid #000;padding:3px 6px;text-align:center">01.03.2027</td><td style="border:1px solid #000;padding:3px 6px;text-align:right">45 000 ₸</td></tr></tbody></table>',
    contract_legal_name: htmlEsc(String(b.legal_name ?? 'SlimWay')),
    contract_legal_bin:  htmlEsc(String(b.bin ?? '260240005545')),
    branch_address:      htmlEsc(`г. ${b.city ?? 'Астана'}, ${b.address ?? 'ул. Байтурсынова, 2'}`),
    branch_hours:        htmlEsc(String(b.work_hours ?? 'ПН-СБ 08:00-22:00, ВС выходной')),
    branch_phone: '+7 700 000 00 00', branch_whatsapp: '+7 700 000 00 00',
    branch_instagram: '@slimway', branch_contacts: 'Телефон: +7 700 000 00 00',
    paid_amount: '10 000 ₸', debt_amount: '35 000 ₸', pay_mode_label: 'Предоплата',
    installments_table: '<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr><th style="border:1px solid #000;padding:3px 6px">№</th><th style="border:1px solid #000;padding:3px 6px">Дата</th><th style="border:1px solid #000;padding:3px 6px">Сумма</th><th style="border:1px solid #000;padding:3px 6px">Статус</th></tr></thead><tbody><tr><td style="border:1px solid #000;padding:3px 6px;text-align:center">1</td><td style="border:1px solid #000;padding:3px 6px">01.02.2027</td><td style="border:1px solid #000;padding:3px 6px;text-align:right">11 667 ₸</td><td style="border:1px solid #000;padding:3px 6px">Оплачен</td></tr></tbody></table>',
    // Sheet form samples
    org_name: htmlEsc(String(b.legal_name ?? 'ТОО «SlimWay Astana»')),
    bin: htmlEsc(String(b.bin ?? '260240005545')),
    branch_address_short: htmlEsc(String(b.address ?? 'ул. Байтурсынова, 2')),
    doc_no: '123', doc_date: today, doc_date_long: today,
    amount: '10 000', amount_words: 'Десять тысяч тенге 00 тиын',
    person_name: 'Тестова Анна Ивановна', basis: 'Возврат по договору',
    director: htmlEsc(String(b.director_name ?? 'Директор')),
    chief_accountant: htmlEsc(String(b.chief_accountant_name ?? 'Гл. бухгалтер')),
    cashier: 'Кассир Иванова',
    client_fio: 'Тестова Анна Ивановна',
    client_address: 'г. Астана, ул. Кабанбай батыра, 1', client_phone: '+7 777 123 45 67',
    sale_date: today, plan_name: 'Результат 10 сеансов', sale_no: '456', sale_price: '45 000 ₸',
    reason: 'По состоянию здоровья', refund_amount: '45 000', refund_amount_words: 'Сорок пять тысяч тенге',
    refund_method: 'наличными', request_no: '78', cash_amount: '45 000', card_amount: '0',
    org_bin: htmlEsc(String(b.bin ?? '260240005545')), org_address: htmlEsc(String(b.address ?? 'ул. Байтурсынова, 2')),
    wh_from_label: 'Основной склад', wh_to_label: 'Аптечный склад',
    wh_label: 'К списанию', created_by: 'Менеджер Сидорова',
    items_table: '<table style="width:100%;border-collapse:collapse;font-size:9pt"><thead><tr><th style="border:1px solid #aaa;padding:4px">№</th><th style="border:1px solid #aaa;padding:4px">Наименование</th><th style="border:1px solid #aaa;padding:4px;text-align:center">Кол-во</th><th style="border:1px solid #aaa;padding:4px;text-align:right">Сумма</th></tr></thead><tbody><tr><td style="border:1px solid #aaa;padding:4px;text-align:center">1</td><td style="border:1px solid #aaa;padding:4px">Товар 1</td><td style="border:1px solid #aaa;padding:4px;text-align:center">5</td><td style="border:1px solid #aaa;padding:4px;text-align:right">5 000</td></tr></tbody></table>',
    comment_block: '', total_amount_words: 'Пять тысяч тенге',
    as_of_date: today, wh_name: 'Основной склад',
    act_date: today, employee_name: 'Иванов Иван Иванович', position: 'Менеджер',
    absence_date: today, time_from: '09:00', time_to: '18:00',
    compiled_by: 'Директор Петрова А.А.', event_date: today, text: 'Объяснение…',
    // z_report
    closing_no: '42', org: 'ТОО «SlimWay» БИН:260240005545',
    address: 'г. Астана, ул. Байтурсынова, 2',
    opened_at: today + ' 09:00', closed_at: today + ' 21:00',
    opening_cash: '50 000', kassa_name: 'Касса 1',
    cash_in: '120 000', cash_out: '5 000', cash_left: '165 000',
    card_in: '80 000', card_out: '0',
    n500: '10', n1000: '50', n2000: '20', n5000: '10', n10000: '5', n20000: '0',
    c200: '5', c100: '10', c50: '20', c20: '5', c10: '10', c5: '5', c2: '3', c1: '10',
    counted_cash: '165 000', handed_sum: '165 000', handed_fio: 'Иванова А.А.',
  };
}

// receipt render (server-side)
async function buildReceiptHtml(saleId: string): Promise<string | null> {
  const { data: s } = await supabase.from('crm_sales')
    .select('number,paid_at,cashier,manager,total,crm_sale_items(item_type,name,qty,unit_price),crm_sale_payments(payment_method_id,amount)')
    .eq('id', saleId).maybeSingle();
  if (!s) return null;
  const sale = s as Row;
  const { data: pmRows } = await supabase.from('crm_payment_methods').select('id,name');
  const pmName = new Map((pmRows ?? []).map((p: Row) => [p.id as number, p.name as string]));
  const items = (sale.crm_sale_items as Row[]) ?? [];
  const pays  = (sale.crm_sale_payments as Row[]) ?? [];
  function fmt(n: number) { return Number(n).toLocaleString('ru-RU') + ' ₸'; }
  const dt = new Date(String(sale.paid_at ?? '')).toLocaleString('ru-RU', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit', timeZone:'Asia/Yekaterinburg' });
  const itemRows = items.map(it => `<tr><td>${htmlEsc(String(it.name ?? ''))}</td><td class="r">${fmt(Number(it.unit_price ?? 0) * Number(it.qty ?? 1))}</td></tr>`).join('');
  const payRows  = pays.map(p => `<tr><td>${htmlEsc(pmName.get(p.payment_method_id as number) ?? 'Оплата')}</td><td class="r">${fmt(Number(p.amount ?? 0))}</td></tr>`).join('');
  const cashier  = htmlEsc(String(sale.cashier ?? ''));
  const manager  = htmlEsc(String(sale.manager ?? ''));
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Квитанция №${sale.number}</title><style>@page{size:80mm auto;margin:4mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:10pt;color:#000;background:#fff;margin:0;width:72mm}h3{font-size:11pt;text-align:center;margin:0 0 4pt}p{text-align:center;font-size:9pt;margin:0 0 4pt;color:#333}hr{border:none;border-top:1px dashed #000;margin:6pt 0}table{width:100%;border-collapse:collapse}td{font-size:9.5pt;padding:2pt 0;vertical-align:top}td.r{text-align:right;white-space:nowrap;padding-left:4pt}.total td{font-size:11pt;font-weight:bold;border-top:1px solid #000;padding-top:3pt}.thanks{text-align:center;font-size:9pt;margin-top:8pt;color:#333}</style></head><body><h3>SlimWay</h3><p>Квитанция №${sale.number}</p><p>${dt}</p><p>Кассир: ${cashier}${manager && manager !== cashier ? ` · Менеджер: ${manager}` : ''}</p><hr><table><tbody>${itemRows}</tbody></table><hr><table><tbody>${payRows}</tbody><tbody class="total"><tr><td>ИТОГО</td><td class="r">${fmt(Number(sale.total ?? 0))}</td></tr></tbody></table><p class="thanks">Спасибо за покупку!</p></body></html>`;
}

function tableCheck503(err: unknown): string | null {
  const msg = String((err as Row).message ?? (err as Row).code ?? err);
  if (msg.includes('42P01') || msg.includes('does not exist')) return 'Не выполнен SQL-168';
  if (msg.includes('PGRST204') || msg.includes('42703') || msg.includes('Could not find the')) return 'Не выполнен SQL-168 (обратитесь к администратору)';
  return null;
}

export function buildDocsRouter(): Router {
  const r = Router();

  // List templates with kind/group
  r.get('/kviz/api/docs/templates', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data, error } = await supabase.from('crm_doc_templates').select('code,name,version,updated_by,updated_at,html,sheet_json');
      if (error) { const tce = tableCheck503(error); if (tce) { res.status(503).json({ error: tce }); return; } }
      const byCode = new Map((data ?? []).map((d: Row) => [d.code as string, d]));
      res.json(Object.keys(CODE_META).map(code => {
        const row = byCode.get(code);
        const rec = row ? { html: row.html ? String(row.html) : null, sheet_json: row.sheet_json as SheetModel | null } : null;
        return {
          code, name: CODE_META[code],
          kind: effectiveKind(code, rec),
          group: GROUP_META[code] ?? 'Прочее',
          version: row?.version, updated_by: row?.updated_by, updated_at: row?.updated_at,
        };
      }));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Get template html + sheet_json
  r.get('/kviz/api/docs/templates/:code', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    try {
      const rec = await getDbRecord(code);
      const kind = effectiveKind(code, rec);
      const html = rec?.html ?? (kind === 'html' ? (await (async () => {
        const fp = path.join(DOCS_DIR, `${FILE_MAP[code] ?? code}.html`);
        return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf-8') : '';
      })()) : '');
      res.json({ code, name: CODE_META[code], kind, html, sheet_json: rec?.sheet_json ?? null });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Get fields list for the fields panel
  r.get('/kviz/api/docs/fields/:code', (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    res.json(FORM_FIELDS[code] ?? []);
  });

  // Save template — accepts html or sheet_json; kind determined by what is provided
  r.put('/kviz/api/docs/templates/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав на изменение шаблонов документов' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    const { html, sheet_json } = req.body as { html?: string; sheet_json?: unknown };
    let saveHtml: string | null = null;
    let saveSheetJson: unknown = null;
    if (sheet_json) {
      saveSheetJson = sheet_json;
    } else if (typeof html === 'string' && html.trim()) {
      saveHtml = html;
    } else {
      res.status(400).json({ error: 'Форма пустая' }); return;
    }
    try {
      const { data: cur } = await supabase.from('crm_doc_templates').select('version').eq('code', code).maybeSingle();
      const nextVer = Number((cur as Row | null)?.version ?? 0) + 1;
      try {
        await supabase.from('crm_doc_template_versions').insert({ template_id: code, version: nextVer, html: saveHtml, sheet_json: saveSheetJson, created_by: session.display_name });
      } catch {
        const fallbackHtml = saveSheetJson ? JSON.stringify(saveSheetJson) : (saveHtml ?? '');
        await supabase.from('crm_doc_template_versions').insert({ template_id: code, version: nextVer, html: fallbackHtml, created_by: session.display_name });
      }
      const { error } = await supabase.from('crm_doc_templates').upsert({
        code, name: CODE_META[code],
        html: saveHtml, sheet_json: saveSheetJson,
        version: nextVer, updated_by: session.display_name, updated_at: new Date().toISOString(),
      } as Row, { onConflict: 'code' });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true, version: nextVer });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // List versions
  r.get('/kviz/api/docs/templates/:code/versions', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { code } = req.params;
    try {
      const { data } = await supabase.from('crm_doc_template_versions')
        .select('id,version,created_by,created_at').eq('template_id', code).order('version', { ascending: false }).limit(30);
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Restore version — restores whichever kind the version had
  r.post('/kviz/api/docs/templates/:code/restore/:version', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { code, version } = req.params;
    try {
      const { data: ver } = await supabase.from('crm_doc_template_versions').select('html,sheet_json,version').eq('version', Number(version)).eq('template_id', code).maybeSingle();
      if (!ver) { res.status(404).json({ error: 'Версия не найдена' }); return; }
      const verRow = ver as Row;
      const { data: cur } = await supabase.from('crm_doc_templates').select('version').eq('code', code).maybeSingle();
      const nextVer = Number((cur as Row | null)?.version ?? 0) + 1;
      // Restore the version's own kind (sheet_json or html)
      let restoreHtml: string | null = null;
      let restoreSheetJson: unknown = null;
      if (verRow.sheet_json) {
        restoreSheetJson = verRow.sheet_json;
      } else if (typeof verRow.html === 'string' && verRow.html.startsWith('{')) {
        // Legacy: JSON stored in html fallback column
        try { restoreSheetJson = JSON.parse(verRow.html); } catch { restoreHtml = verRow.html; }
      } else {
        restoreHtml = typeof verRow.html === 'string' ? verRow.html : null;
      }
      await supabase.from('crm_doc_template_versions').insert({ template_id: code, version: nextVer, html: restoreHtml, sheet_json: restoreSheetJson, created_by: session.display_name });
      await supabase.from('crm_doc_templates').upsert({
        code, name: CODE_META[code],
        html: restoreHtml, sheet_json: restoreSheetJson,
        version: nextVer, updated_by: session.display_name, updated_at: new Date().toISOString(),
      }, { onConflict: 'code' });
      res.json({ ok: true, version: nextVer });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Reset to file
  r.post('/kviz/api/docs/templates/:code/reset', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    try {
      await supabase.from('crm_doc_templates').upsert({ code, name: CODE_META[code], html: null, sheet_json: null, version: 0, updated_by: session.display_name, updated_at: new Date().toISOString() }, { onConflict: 'code' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Unified import: accepts .docx or .xlsx for any form
  r.post('/kviz/api/docs/templates/:code/import', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не передан' }); return; }

    const buf = req.file.buffer;
    const name = (req.file.originalname ?? '').toLowerCase();
    const magic = detectOfficeType(buf);

    if (magic === 'ole2') {
      if (name.endsWith('.doc')) { res.status(400).json({ error: 'Формат .doc не поддерживается. Сохраните файл как .docx в Word.' }); return; }
      if (name.endsWith('.xls')) { res.status(400).json({ error: 'Формат .xls не поддерживается. Сохраните файл как .xlsx в Excel.' }); return; }
      res.status(400).json({ error: 'Старый формат Office не поддерживается. Сохраните файл как .docx или .xlsx.' }); return;
    }

    // Determine file type: prefer magic bytes, fall back to extension
    let fileType: 'docx' | 'xlsx';
    if (magic === 'docx') fileType = 'docx';
    else if (magic === 'xlsx') fileType = 'xlsx';
    else if (name.endsWith('.docx')) fileType = 'docx';
    else if (name.endsWith('.xlsx')) fileType = 'xlsx';
    else { res.status(400).json({ error: 'Принимаются только файлы .docx и .xlsx' }); return; }

    const rec = await getDbRecord(code);
    const currentKind = effectiveKind(code, rec);
    const newKind: 'html' | 'sheet' = fileType === 'docx' ? 'html' : 'sheet';
    const knownFields = FORM_FIELDS[code] ?? [];
    const knownKeys = new Set(knownFields.map(f => f.key));

    const warnings: string[] = [];
    if (newKind !== currentKind) {
      warnings.push(newKind === 'html' ? 'Форма станет текстовой' : 'Форма станет табличной');
    }
    if (fileType === 'docx' && ['rko', 'pko', 'refund_receipt'].includes(code)) {
      warnings.push('Бланк по клеточкам лучше держать в Excel: в Word могут сместиться отступы и колонтитулы');
    }

    if (fileType === 'xlsx') {
      try {
        const { model, warning: xlsxWarn } = await xlsxToSheetJson(buf);
        if (xlsxWarn) warnings.push(xlsxWarn);
        if (!model || !model.rows) { res.status(400).json({ error: 'Файл пустой или защищён' }); return; }
        const foundVars = new Set<string>();
        for (const rowCells of model.cells ?? []) {
          for (const cell of rowCells ?? []) {
            if (!cell) continue;
            const m = String((cell as { v?: unknown }).v ?? '').match(/\{\{(\w+)\}\}/g);
            if (m) m.forEach(t => foundVars.add(t.slice(2, -2)));
          }
        }
        const fields_found   = [...foundVars].filter(k => knownKeys.has(k));
        const fields_unknown = [...foundVars].filter(k => !knownKeys.has(k));
        const fields_missing = knownFields.map(f => f.key).filter(k => !foundVars.has(k));
        res.json({ ok: true, kind: 'sheet', model, fields_found, fields_missing, fields_unknown, warnings });
      } catch (e) { res.status(500).json({ error: 'Не удалось прочитать xlsx: ' + String(e) }); }
    } else {
      try {
        const result = await mammoth.convertToHtml(
          { buffer: buf },
          { convertImage: mammoth.images.imgElement(img => img.read('base64').then(d => ({ src: `data:${img.contentType};base64,${d}` }))) }
        );
        let html = result.value;
        html = fixSplitVars(html);
        html = html.replace(/<script[\s\S]*?<\/script>/gi, '');
        html = html.replace(/<link\b[^>]*>/gi, '');
        html = html.replace(/(<img\b[^>]*\ssrc=["'])(?!data:)([^"']*)(["'][^>]*>)/gi, '$1$3');
        const foundVars = new Set([...html.matchAll(/\{\{(\w+)\}\}/g)].map(m => m[1]));
        const fields_found   = [...foundVars].filter(k => knownKeys.has(k));
        const fields_unknown = [...foundVars].filter(k => !knownKeys.has(k));
        const fields_missing = knownFields.map(f => f.key).filter(k => !foundVars.has(k));
        res.json({ ok: true, kind: 'html', html, fields_found, fields_missing, fields_unknown, warnings });
      } catch (e) { res.status(500).json({ error: 'Не удалось прочитать docx: ' + String(e) }); }
    }
  });

  // Import xlsx from user upload → SheetModel JSON (sheet forms only)
  r.post('/kviz/api/docs/templates/:code/import-xlsx', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { code } = req.params;
    if (!CODE_META[code] || (KIND_META[code] ?? 'html') !== 'sheet') {
      res.status(400).json({ error: 'Не табличная форма' }); return;
    }
    let buffer: Buffer;
    if (req.file) {
      const name = req.file.originalname ?? '';
      if (name.toLowerCase().endsWith('.xls') && !name.toLowerCase().endsWith('.xlsx')) {
        res.status(400).json({ error: 'Формат .xls не поддерживается. Сохраните файл как .xlsx в Excel.' }); return;
      }
      if (!name.toLowerCase().endsWith('.xlsx')) {
        res.status(400).json({ error: 'Принимаются только файлы .xlsx' }); return;
      }
      buffer = req.file.buffer;
    } else {
      // Restore from disk fallback (original source)
      const xlsxPath = XLSX_FALLBACK[code];
      if (!xlsxPath || !fs.existsSync(xlsxPath)) {
        res.status(404).json({ error: 'Исходный xlsx-файл не найден' }); return;
      }
      buffer = fs.readFileSync(xlsxPath);
    }
    try {
      const { model, warning: xlsxWarn } = await xlsxToSheetJson(buffer);
      if (!model || !model.rows) { res.status(400).json({ error: 'Файл пустой или защищён' }); return; }
      res.json({ ok: true, model, ...(xlsxWarn ? { warnings: [xlsxWarn] } : {}) });
    } catch (e) { res.status(500).json({ error: 'Не удалось прочитать xlsx: ' + String(e) }); }
  });

  // Import docx → HTML (html forms only)
  r.post('/kviz/api/docs/templates/:code/import-docx', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.docs', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const { code } = req.params;
    if (!CODE_META[code] || (KIND_META[code] ?? 'html') !== 'html') {
      res.status(400).json({ error: 'Не текстовая форма' }); return;
    }
    if (!req.file) { res.status(400).json({ error: 'Файл не передан' }); return; }
    const name = req.file.originalname ?? '';
    if (name.toLowerCase().endsWith('.doc') && !name.toLowerCase().endsWith('.docx')) {
      res.status(400).json({ error: 'Формат .doc не поддерживается. Сохраните файл как .docx в Word.' }); return;
    }
    if (!name.toLowerCase().endsWith('.docx')) {
      res.status(400).json({ error: 'Принимаются только файлы .docx' }); return;
    }
    try {
      const result = await mammoth.convertToHtml(
        { buffer: req.file.buffer },
        { convertImage: mammoth.images.imgElement(img => img.read('base64').then(d => ({ src: `data:${img.contentType};base64,${d}` }))) }
      );
      let html = result.value;
      // Fix split {{var}} tokens that Word may break across XML runs
      html = fixSplitVars(html);
      // Sanitize: strip scripts and external links
      html = html.replace(/<script[\s\S]*?<\/script>/gi, '');
      html = html.replace(/<link\b[^>]*>/gi, '');
      // Remove external image srcs (keep data: URIs from mammoth)
      html = html.replace(/(<img\b[^>]*\ssrc=["'])(?!data:)([^"']*)(["'][^>]*>)/gi, '$1$3');
      res.json({ ok: true, html });
    } catch (e) { res.status(500).json({ error: 'Не удалось прочитать docx: ' + String(e) }); }
  });

  // Render receipt — must be before /:code or Express catches it as code="receipt"
  r.get('/kviz/api/docs/render/receipt', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    if (!allow(session, 'reports.sales', 'view', 'reports.sales', 'view') && !allow(session, 'crm.kassa', 'view', 'crm.kassa', 'view')) {
      res.status(403).send('Нет прав'); return;
    }
    const saleId = req.query.sale_id ? String(req.query.sale_id) : '';
    if (!saleId) { res.status(400).send('sale_id required'); return; }
    try {
      const { data: saleRow } = await supabase.from('crm_sales').select('branch_id').eq('id', saleId).maybeSingle();
      if (!saleRow) { res.status(404).send('Продажа не найдена'); return; }
      if (!scopeCoversDoc(session, 'reports.sales', 'view', saleRow as Record<string, unknown>)) {
        res.status(403).send('Нет доступа к этой записи'); return;
      }
      const html = await buildReceiptHtml(saleId);
      if (!html) { res.status(404).send('Продажа не найдена'); return; }
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).send(String(e)); }
  });

  // Render by ID (anketa/contract — keep legacy; absence_act/explanatory use POST body)
  r.get('/kviz/api/docs/render/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const branchId = getActiveBranchId(session);
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).send('Шаблон не найден'); return; }
    const clientId = req.query.client_id ? String(req.query.client_id) : undefined;
    const saleId   = req.query.sale_id   ? String(req.query.sale_id)   : undefined;
    try {
      if (saleId) {
        const { data: saleRow } = await supabase.from('crm_sales').select('branch_id').eq('id', saleId).maybeSingle();
        if (!saleRow) { res.status(404).send('Продажа не найдена'); return; }
        if (!scopeCoversDoc(session, 'reports.sales', 'view', saleRow as Record<string, unknown>)) {
          res.status(403).send('Нет доступа к этой записи'); return;
        }
      }
      const vars = await buildVars(clientId, saleId, branchId);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(await renderDoc(code, vars));
    } catch (e) { res.status(500).send(String(e)); }
  });

  // Render with custom vars from body (for absence_act, explanatory, etc.)
  r.post('/kviz/api/docs/render/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const branchId = getActiveBranchId(session);
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).send('Шаблон не найден'); return; }
    if (['absence_act', 'explanatory'].includes(code)) {
      if (session.role !== 'admin' && !canDo(session, 'staff.print_acts', 'print')) {
        res.status(403).send('Нет прав на печать актов сотрудника'); return;
      }
    }
    const bodyVars = (req.body as { vars?: Record<string, string> }).vars ?? {};
    try {
      const { data: branchRaw } = await supabase.from('crm_branches').select('legal_name,bin,address,city').eq('id', branchId).single();
      const br = (branchRaw as Row) ?? {};
      const vars: Record<string, string> = {
        org_name: htmlEsc(String(br.legal_name ?? '')),
        branch_address: htmlEsc(`г. ${br.city ?? ''}, ${br.address ?? ''}`),
        ...Object.fromEntries(Object.entries(bodyVars).map(([k, v]) => [k, htmlEsc(String(v))])),
      };
      const html = await renderDoc(code, vars);
      try { await supabase.from('crm_audit_log').insert({ entity_type: 'doc_print', entity_id: code, action: 'print', actor: session.display_name, details: bodyVars }); } catch { /* ignore */ }
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).send(String(e)); }
  });

  // Sample (renders template with test data; optionally accepts html body for live preview)
  r.get('/kviz/api/docs/sample/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const branchId = getActiveBranchId(session);
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).send('Шаблон не найден'); return; }
    try {
      const { data: branchRaw } = await supabase.from('crm_branches').select('legal_name,bin,address,city,work_hours,director_name,chief_accountant_name').eq('id', branchId).single();
      const vars = sampleVars((branchRaw ?? null) as Row | null);
      const rec = await getDbRecord(code);
      const kind = effectiveKind(code, rec);
      // Sheet: sheet_json > xlsx fallback
      if (kind === 'sheet') {
        if (rec?.sheet_json) {
          res.set('Content-Type', 'text/html; charset=utf-8');
          res.send(sheetJsonToPrintHtml(rec.sheet_json, vars));
          return;
        }
        const xlsxPath = XLSX_FALLBACK[code];
        if (xlsxPath && fs.existsSync(xlsxPath)) {
          const buffer = await fillXlsxTemplate(xlsxPath, vars);
          res.set('Content-Type', 'text/html; charset=utf-8');
          res.send(await xlsxToPrintHtml(buffer));
          return;
        }
        res.status(404).send('Шаблон не найден');
        return;
      }
      // HTML: DB html > file
      const tpl = await getTpl(code);
      if (tpl) {
        const rendered = subst(tpl, vars);
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.send(isFullDoc(rendered) ? rendered : wrapPrint(rendered, `Образец: ${CODE_META[code]}`));
        return;
      }
      res.status(404).send('Шаблон не найден');
    } catch (e) { res.status(500).send(String(e)); }
  });

  // ── Document history (from crm_audit_log) ────────────────────────────────────
  // type: cash_doc | sklad_doc | sale | refund
  r.get('/kviz/api/docs/:type/:id/history', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const ENTITY_MAP: Record<string, string[]> = {
      cash_doc:  ['finance_cash_doc'],
      sklad_doc: ['sklad_doc'],
      sale:      ['sale'],
      refund:    ['crm_refund_requests', 'refund'],
    };
    const entityTypes = ENTITY_MAP[req.params.type];
    if (!entityTypes) { res.status(400).json({ error: 'Неверный тип документа' }); return; }
    try {
      const { data, error } = await supabase.from('crm_audit_log')
        .select('id,action,actor,details,created_at')
        .in('entity_type', entityTypes)
        .eq('entity_id', req.params.id)
        .order('created_at', { ascending: true });
      if (error) { res.status(500).json({ error: error.message }); return; }
      const ACTION_LABEL: Record<string, string> = {
        create: 'Создан', created: 'Создан', update: 'Изменён', updated: 'Изменён',
        post: 'Проведён', posted: 'Проведён', unpost: 'Проведение отменено', unposted: 'Проведение отменено',
        accept: 'Принят', delete: 'Помечен на удаление', hard_deleted: 'Удалён', print: 'Напечатан',
      };
      res.json(((data as Row[]) ?? []).map(r => ({
        id: r.id, action: r.action,
        label: ACTION_LABEL[String(r.action)] ?? String(r.action),
        actor: r.actor, details: r.details, created_at: r.created_at,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Live preview: POST with { html } for html forms or { sheet_json } for sheet forms
  r.post('/kviz/api/docs/sample/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const branchId = getActiveBranchId(session);
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).send('Шаблон не найден'); return; }
    const { html, sheet_json } = req.body as { html?: string; sheet_json?: unknown };
    try {
      const { data: branchRaw } = await supabase.from('crm_branches').select('legal_name,bin,address,city,work_hours,director_name,chief_accountant_name').eq('id', branchId).single();
      const vars = sampleVars((branchRaw ?? null) as Row | null);
      if (sheet_json) {
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.send(sheetJsonToPrintHtml(sheet_json as SheetModel, vars));
        return;
      }
      if (typeof html !== 'string') { res.status(400).send('html or sheet_json required'); return; }
      const rendered = subst(html, vars);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(isFullDoc(rendered) ? rendered : wrapPrint(rendered, `Образец: ${CODE_META[code]}`));
    } catch (e) { res.status(500).send(String(e)); }
  });

  return r;
}
