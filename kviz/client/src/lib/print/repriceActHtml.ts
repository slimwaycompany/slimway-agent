export interface RepriceActData {
  number: string;
  doc_date: string;      // YYYY-MM-DD
  created_by: string;
  wh_label: string;
  director_name?: string | null;
  org_name: string;
  org_address: string;
  org_bin: string;
  lines: Array<{
    name: string; barcode?: string | null; nomenclature?: string | null;
    qty: number; unit: string | null;
    price_old: number | null; price_new: number | null;
  }>;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function fmtDate(d: string): string { return d.split('-').reverse().join('.'); }
function fmt(n: number, dec = 2): string { return n.toLocaleString('ru', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }

export function repriceActHtml(d: RepriceActData): string {
  const rows = d.lines.map((l, i) => {
    const diff = l.price_new != null && l.price_old != null ? l.price_new - l.price_old : null;
    const sumBefore = l.price_old != null ? l.price_old * l.qty : null;
    const sumAfter  = l.price_new != null ? l.price_new * l.qty : null;
    const sumDiff   = diff != null ? diff * l.qty : null;
    return `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${esc(l.barcode ?? '—')}</td>
      <td>${esc(l.name)}${l.nomenclature ? ` <span class="meta">(${esc(l.nomenclature)})</span>` : ''}</td>
      <td class="c">${esc(l.unit ?? 'шт')}</td>
      <td class="c">${fmt(l.qty, 3)}</td>
      <td class="r">${l.price_old != null ? fmt(l.price_old) : '—'}</td>
      <td class="r">${l.price_new != null ? fmt(l.price_new) : '—'}</td>
      <td class="r">${diff != null ? fmt(diff) : '—'}</td>
      <td class="r">${sumBefore != null ? fmt(sumBefore) : '—'}</td>
      <td class="r">${sumAfter  != null ? fmt(sumAfter)  : '—'}</td>
      <td class="r">${sumDiff   != null ? fmt(sumDiff)   : '—'}</td>
    </tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<title>Акт переоценки №${esc(d.number)}</title>
<style>
@page{size:A4 landscape;margin:12mm 12mm 15mm 15mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;font-size:9pt}
h2{text-align:left;font-size:11pt;margin:0 0 6px}
.org{font-size:8.5pt;margin-bottom:6px}
.info{margin-bottom:4px;font-size:8.5pt}
.info b{display:inline-block;width:100px}
.meta{color:#666;font-size:7.5pt}
table{width:100%;border-collapse:collapse;margin:8px 0;font-size:8pt}
th{background:#eee;border:1px solid #aaa;padding:3px 4px;text-align:center;font-weight:700}
td{border:1px solid #aaa;padding:2px 4px}
.c{text-align:center} .r{text-align:right}
.sigs{margin-top:16px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px;font-size:8.5pt}
.sig .line{border-bottom:1px solid #000;margin:4px 0;height:18px}
@media screen{body{padding:20px;background:#ddd} body > *{background:#fff;padding:20px;max-width:1100px;margin:0 auto}}
</style></head><body>
<h2>Акт переоценки № ${esc(d.number)} от ${esc(fmtDate(d.doc_date))}</h2>
<div class="org">${esc(d.org_name)}${d.org_bin ? ` · БИН ${esc(d.org_bin)}` : ''}${d.org_address ? ` · ${esc(d.org_address)}` : ''}</div>
<div class="info"><b>Склад:</b> ${esc(d.wh_label)}</div>
<table>
  <thead><tr>
    <th style="width:28px">№</th>
    <th style="width:70px">Код</th>
    <th>Наименование</th>
    <th style="width:35px">Ед.</th>
    <th style="width:55px">Кол-во остатка</th>
    <th style="width:70px">Старая цена</th>
    <th style="width:70px">Новая цена</th>
    <th style="width:70px">Разница</th>
    <th style="width:70px">Сумма до</th>
    <th style="width:70px">Сумма после</th>
    <th style="width:75px">Сумма переоценки</th>
  </tr></thead>
  <tbody>
    ${rows}
  </tbody>
</table>
<div class="sigs">
  <div class="sig"><div>Утвердил:</div><div class="line"></div><div style="font-size:7.5pt;color:#666">${esc(d.director_name ?? '')}</div></div>
  <div class="sig"><div>Составил:</div><div class="line"></div><div style="font-size:7.5pt;color:#666">${esc(d.created_by)}</div></div>
  <div class="sig"><div>МОЛ:</div><div class="line"></div><div style="font-size:7.5pt;color:#666">&nbsp;</div></div>
</div>
</body></html>`;
}
