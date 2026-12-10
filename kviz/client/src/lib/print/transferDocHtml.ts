import { amountInWords } from '../amountInWords';

export interface TransferDocData {
  number: string;
  doc_date: string;
  created_at?: string;
  created_by: string;
  wh_from_label: string;
  wh_to_label: string;
  comment: string | null;
  org_name: string;
  org_address: string;
  org_bin: string;
  branch_name?: string;    // legacy — ignored if org_name provided
  branch_address?: string;
  branch_short?: string;
  lines: Array<{ barcode: string | null; name: string; nomenclature?: string | null; qty: number; price: number | null; unit: string | null }>;
  is_draft?: boolean;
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

export function transferDocHtml(d: TransferDocData): string {
  const orgName = d.org_name || d.branch_name || '';
  const orgAddr = d.org_address || d.branch_address || '';
  const orgBin  = d.org_bin || '';
  const totalQty = d.lines.reduce((s, l) => s + l.qty, 0);
  const totalAmt = d.lines.reduce((s, l) => s + l.qty * (l.price ?? 0), 0);
  const dateLabel = d.created_at ? fmtDateTime(d.created_at) : fmtDate(d.doc_date);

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

  const draftStamp = d.is_draft
    ? `<div class="draft-stamp">ЧЕРНОВИК</div>` : '';

  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<title>Перемещение ТМЦ №${esc(d.number)}</title>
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
.draft-stamp{position:fixed;top:40%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-size:72pt;font-weight:900;color:rgba(200,0,0,0.12);pointer-events:none;white-space:nowrap;z-index:999}
@media screen{body{padding:20px;background:#ddd} body > *:not(.draft-stamp){background:#fff;padding:20px;max-width:800px;margin:0 auto}}
</style></head><body>
${draftStamp}
<h2>Перемещение ТМЦ № ${esc(d.number)} от ${esc(dateLabel)}</h2>
<div class="org">${esc(orgName)}${orgBin ? ` · БИН ${esc(orgBin)}` : ''}${orgAddr ? ` · ${esc(orgAddr)}` : ''}</div>
<div class="info"><b>Отправитель:</b> ${esc(orgName)}, ${esc(orgAddr)}, ${esc(d.wh_from_label)}</div>
<div class="info"><b>Получатель:</b> ${esc(orgName)}, ${esc(orgAddr)}, ${esc(d.wh_to_label)}</div>
<table>
  <thead><tr>
    <th style="width:36px">№</th>
    <th style="width:90px">Код</th>
    <th>Номенклатура</th>
    <th style="width:40px">Ед.</th>
    <th style="width:70px">Кол-во</th>
    <th style="width:90px">Цена</th>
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
  <div class="sig">Отпустил: ${esc(d.created_by)}<br><span style="font-size:8pt;color:#666">(расшифровка)</span></div>
  <div class="sig">Получил: ______________________________<br><span style="font-size:8pt;color:#666">(расшифровка)</span></div>
  <div class="sig">Товар проверил: ______________________________</div>
</div>
</body></html>`;
}
