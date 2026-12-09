import { amountInWords } from '../amountInWords';

export interface WriteoffActData {
  number: string;
  doc_date: string;      // YYYY-MM-DD
  created_by: string;
  wh_label: string;      // e.g. «Б2_0097 К списанию»
  reason: string;
  branch_name: string;
  lines: Array<{ name: string; qty: number; cost_sum: number | null; unit: string | null }>;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtDate(d: string): string {
  return d.split('-').reverse().join('.');
}

function fmt(n: number, dec = 2): string {
  return n.toLocaleString('ru', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

export function writeoffActHtml(d: WriteoffActData): string {
  const totalAmt = d.lines.reduce((s, l) => s + (l.cost_sum ?? 0), 0);
  const rows = d.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${esc(l.name)}</td>
      <td class="c">${fmt(l.qty, 3)}</td>
      <td class="r">${l.cost_sum != null && l.qty > 0 ? fmt(l.cost_sum / l.qty) : '—'}</td>
      <td class="r">${l.cost_sum != null ? fmt(l.cost_sum) : '—'}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<title>Акт списания №${esc(d.number)}</title>
<style>
@page{size:A4 portrait;margin:15mm 15mm 20mm 20mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;font-size:10pt}
h2{text-align:center;font-size:13pt;margin:0 0 4px;font-weight:900}
h3{text-align:center;font-size:11pt;margin:0 0 12px;font-weight:700}
.info{margin-bottom:4px;font-size:9pt}
.info b{display:inline-block;width:120px}
table{width:100%;border-collapse:collapse;margin:10px 0;font-size:9pt}
th{background:#eee;border:1px solid #aaa;padding:4px 6px;text-align:center;font-weight:700}
td{border:1px solid #aaa;padding:3px 6px}
.c{text-align:center} .r{text-align:right}
.total{font-weight:700;border-top:2px solid #555}
.sigs{margin-top:20px;display:flex;gap:60px;font-size:9pt}
.sig{flex:1}
.sig .line{border-bottom:1px solid #000;margin:4px 0;height:20px}
@media screen{body{padding:20px;background:#ddd} body > *{background:#fff;padding:20px;max-width:800px;margin:0 auto}}
</style></head><body>
<h2>Акт списания</h2>
<h3>Списание товаров № ${esc(d.number)} от ${esc(fmtDate(d.doc_date))}</h3>
<div class="info"><b>Организация:</b> ${esc(d.branch_name)}</div>
<div class="info"><b>Склад:</b> ${esc(d.wh_label)}</div>
<div class="info"><b>Причина:</b> ${esc(d.reason)}</div>
<table>
  <thead><tr>
    <th style="width:36px">№</th>
    <th>Наименование товара</th>
    <th style="width:80px">Количество</th>
    <th style="width:90px">Себестоимость</th>
    <th style="width:90px">Сумма выхода</th>
  </tr></thead>
  <tbody>
    ${rows}
    <tr class="total">
      <td colspan="2" class="r">Всего наименований: ${d.lines.length}</td>
      <td></td>
      <td></td>
      <td class="r">${fmt(totalAmt)}</td>
    </tr>
  </tbody>
</table>
<div>Итого на сумму: ${esc(amountInWords(totalAmt))}</div>
<div class="sigs">
  <div class="sig">
    <div>Ответственный:</div>
    <div class="line"></div>
    <div style="font-size:8pt;color:#666">${esc(d.created_by)}</div>
  </div>
  <div class="sig">
    <div>Руководитель:</div>
    <div class="line"></div>
    <div style="font-size:8pt;color:#666">&nbsp;</div>
  </div>
</div>
</body></html>`;
}
