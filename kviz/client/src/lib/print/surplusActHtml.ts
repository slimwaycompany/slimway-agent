import { amountInWords } from '../amountInWords';

export interface SurplusActData {
  number: string;
  doc_date: string;      // YYYY-MM-DD
  created_by: string;
  wh_label: string;
  reason: string;
  org_name: string;
  org_address: string;
  org_bin: string;
  lines: Array<{ name: string; barcode?: string | null; nomenclature?: string | null; qty: number; price: number | null; unit: string | null }>;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function fmtDate(d: string): string { return d.split('-').reverse().join('.'); }
function fmt(n: number, dec = 2): string { return n.toLocaleString('ru', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }

export function surplusActHtml(d: SurplusActData): string {
  const totalAmt = d.lines.reduce((s, l) => s + (l.price ?? 0) * l.qty, 0);
  const rows = d.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${esc(l.barcode ?? '—')}</td>
      <td>${esc(l.name)}${l.nomenclature ? ` <span class="meta">(${esc(l.nomenclature)})</span>` : ''}</td>
      <td class="c">${esc(l.unit ?? 'шт')}</td>
      <td class="c">${fmt(l.qty, 3)}</td>
      <td class="r">${l.price != null ? fmt(l.price) : '—'}</td>
      <td class="r">${l.price != null ? fmt(l.price * l.qty) : '—'}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<title>Акт оприходования №${esc(d.number)}</title>
<style>
@page{size:A4 portrait;margin:15mm 15mm 20mm 20mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;font-size:10pt}
h2{text-align:left;font-size:12pt;margin:0 0 6px}
.org{font-size:9pt;margin-bottom:8px}
.info{margin-bottom:4px;font-size:9pt}
.info b{display:inline-block;width:120px}
.meta{color:#666;font-size:8pt}
table{width:100%;border-collapse:collapse;margin:10px 0;font-size:9pt}
th{background:#eee;border:1px solid #aaa;padding:4px 6px;text-align:center;font-weight:700}
td{border:1px solid #aaa;padding:3px 6px}
.c{text-align:center} .r{text-align:right}
.total{font-weight:700;border-top:2px solid #555}
.sigs{margin-top:20px;display:grid;grid-template-columns:1fr 1fr;gap:16px;font-size:9pt}
.sig .line{border-bottom:1px solid #000;margin:4px 0;height:20px}
@media screen{body{padding:20px;background:#ddd} body > *{background:#fff;padding:20px;max-width:800px;margin:0 auto}}
</style></head><body>
<h2>Акт оприходования ТМЦ № ${esc(d.number)} от ${esc(fmtDate(d.doc_date))}</h2>
<div class="org">${esc(d.org_name)}${d.org_bin ? ` · БИН ${esc(d.org_bin)}` : ''}${d.org_address ? ` · ${esc(d.org_address)}` : ''}</div>
<div class="info"><b>Склад:</b> ${esc(d.wh_label)}</div>
<div class="info"><b>Основание:</b> ${esc(d.reason)}</div>
<table>
  <thead><tr>
    <th style="width:36px">№</th>
    <th style="width:90px">Код</th>
    <th>Наименование товара</th>
    <th style="width:40px">Ед.</th>
    <th style="width:70px">Кол-во</th>
    <th style="width:90px">Цена</th>
    <th style="width:90px">Сумма</th>
  </tr></thead>
  <tbody>
    ${rows}
    <tr class="total">
      <td colspan="4" class="r">Всего наименований: ${d.lines.length}</td>
      <td></td>
      <td></td>
      <td class="r">${fmt(totalAmt)}</td>
    </tr>
  </tbody>
</table>
<div>Итого на сумму: ${esc(amountInWords(totalAmt))}</div>
<div class="sigs">
  <div class="sig"><div>Председатель комиссии:</div><div class="line"></div><div style="font-size:8pt;color:#666">&nbsp;</div></div>
  <div class="sig"><div>Член комиссии:</div><div class="line"></div><div style="font-size:8pt;color:#666">&nbsp;</div></div>
  <div class="sig"><div>Член комиссии:</div><div class="line"></div><div style="font-size:8pt;color:#666">&nbsp;</div></div>
  <div class="sig"><div>МОЛ:</div><div class="line"></div><div style="font-size:8pt;color:#666">${esc(d.created_by)}</div></div>
</div>
</body></html>`;
}
