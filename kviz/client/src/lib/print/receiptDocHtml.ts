import { amountInWords } from '../amountInWords';

export interface ReceiptDocData {
  number: string;
  doc_date: string;
  created_at?: string;
  created_by: string;
  wh_label: string;
  comment: string | null;
  org_name: string;
  org_address: string;
  org_bin: string;
  supplier_name?: string | null;
  lines: Array<{ barcode: string | null; name: string; nomenclature?: string | null; qty: number; price: number | null; unit: string | null }>;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtDate(d: string): string {
  return d.split('-').reverse().join('.');
}

function fmtDateTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth()+1)}.${d.getUTCFullYear()} ` +
         `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function fmt(n: number): string {
  return n.toLocaleString('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function receiptDocHtml(d: ReceiptDocData): string {
  const dateLabel = d.created_at ? fmtDateTime(d.created_at) : fmtDate(d.doc_date);
  const totalQty = d.lines.reduce((s, l) => s + l.qty, 0);
  const totalAmt = d.lines.reduce((s, l) => s + l.qty * (l.price ?? 0), 0);

  const rows = d.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${esc(l.barcode ?? '—')}</td>
      <td>${esc(l.name)}${l.nomenclature ? ` <span class="meta">(${esc(l.nomenclature)})</span>` : ''}</td>
      <td class="c">${esc(l.unit ?? 'шт')}</td>
      <td class="r">${l.qty.toLocaleString('ru', {maximumFractionDigits: 3})}</td>
      <td class="r">${l.price != null ? fmt(l.price) : '—'}</td>
      <td class="r">${l.price != null ? fmt(l.qty * l.price) : '—'}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<title>Поступление ТМЦ №${esc(d.number)}</title>
<style>
@page{size:A4 portrait;margin:15mm 15mm 20mm 20mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;font-size:10pt}
h2{text-align:left;font-size:12pt;margin:0 0 6px}
.org{font-size:9pt;margin-bottom:8px}
.info{margin-bottom:6px;font-size:9pt}
.info b{display:inline-block;min-width:110px}
table{width:100%;border-collapse:collapse;margin:10px 0;font-size:9pt}
th{background:#eee;border:1px solid #aaa;padding:4px 6px;text-align:center;font-weight:700}
td{border:1px solid #aaa;padding:3px 6px}
.c{text-align:center} .r{text-align:right}
.meta{color:#666;font-size:8pt}
.total{font-weight:700;border-top:2px solid #555}
.sigs{margin-top:16px;display:flex;gap:40px;font-size:9pt}
.sig{flex:1;border-top:1px solid #000;padding-top:4px}
.comment{margin:8px 0;font-size:9pt}
@media screen{body{padding:20px;background:#ddd} body > *{background:#fff;padding:20px;max-width:800px;margin:0 auto}}
</style></head><body>
<h2>Поступление ТМЦ № ${esc(d.number)} от ${esc(dateLabel)}</h2>
<div class="org">${esc(d.org_name)}${d.org_bin ? ` · БИН ${esc(d.org_bin)}` : ''}${d.org_address ? ` · ${esc(d.org_address)}` : ''}</div>
<div class="info"><b>Склад:</b> ${esc(d.wh_label)}</div>
${d.supplier_name ? `<div class="info"><b>Поставщик:</b> ${esc(d.supplier_name)}</div>` : ''}
<table>
  <thead><tr>
    <th style="width:36px">№</th>
    <th style="width:90px">Код</th>
    <th>Номенклатура</th>
    <th style="width:40px">Ед.</th>
    <th style="width:70px">Кол-во</th>
    <th style="width:90px">Цена закупа</th>
    <th style="width:90px">Сумма</th>
  </tr></thead>
  <tbody>
    ${rows}
    <tr class="total">
      <td colspan="4" class="r">Всего наименований: ${d.lines.length}</td>
      <td class="r">${totalQty.toLocaleString('ru', {maximumFractionDigits:3})}</td>
      <td></td>
      <td class="r">${fmt(totalAmt)}</td>
    </tr>
  </tbody>
</table>
<div>Итого на сумму: ${esc(amountInWords(totalAmt))}</div>
${d.comment ? `<div class="comment">Комментарий: ${esc(d.comment)}</div>` : ''}
<div class="sigs">
  <div class="sig">Принял: ${esc(d.created_by)}<br><span style="font-size:8pt;color:#666">(расшифровка)</span></div>
  <div class="sig">Сдал: ______________________________<br><span style="font-size:8pt;color:#666">(расшифровка)</span></div>
  <div class="sig">Товар проверил: ______________________________</div>
</div>
</body></html>`;
}
