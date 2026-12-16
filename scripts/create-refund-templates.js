/**
 * One-time script: generates templates/kassa-docs/refund-statement.xlsx
 * and templates/kassa-docs/refund-receipt.xlsx
 * Run: node scripts/create-refund-templates.js
 */
const ExcelJS = require('exceljs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'templates', 'kassa-docs');

// ── helpers ───────────────────────────────────────────────────────────────────
function thin() { return { style: 'thin', color: { argb: 'FF000000' } }; }
function allBorders(ws, r, c) {
  ws.getCell(r, c).border = { top: thin(), bottom: thin(), left: thin(), right: thin() };
}
function setCell(ws, r, c, v, opts = {}) {
  const cell = ws.getCell(r, c);
  cell.value = v;
  if (opts.bold) cell.font = { ...(cell.font || {}), bold: true, size: opts.size || 11, name: 'Arial' };
  else cell.font = { size: opts.size || 11, name: 'Arial' };
  if (opts.align) cell.alignment = { horizontal: opts.align, vertical: 'middle', wrapText: true };
  if (opts.border) allBorders(ws, r, c);
}
function merge(ws, r1, c1, r2, c2) {
  ws.mergeCells(r1, c1, r2, c2);
}

// ── 1. Заявление на возврат ───────────────────────────────────────────────────
async function makeStatement() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Лист1');
  ws.pageSetup = { paperSize: 9, orientation: 'portrait', margins: { left: 2.5/2.54, right: 1.5/2.54, top: 2/2.54, bottom: 2/2.54 } };

  // Column widths (A=1..G=7, in chars)
  ws.getColumn(1).width = 5;   // A — left margin
  ws.getColumn(2).width = 25;  // B — left content
  ws.getColumn(3).width = 10;
  ws.getColumn(4).width = 10;
  ws.getColumn(5).width = 25;  // E — right block start
  ws.getColumn(6).width = 2;
  ws.getColumn(7).width = 2;

  let row = 1;

  // ── Right-side header block (адресат) ──────────────────────────────────────
  // Rows 1-10: right column contains header info
  const hdrLines = [
    'Директору ТОО «{org_name}»',
    'от {client_fio}',
    'ИИН: {client_iin}',
    'проживающего по адресу: {client_address}',
    'телефон: {client_phone}',
  ];
  for (let i = 0; i < hdrLines.length; i++) {
    ws.getRow(row + i).height = 18;
    merge(ws, row + i, 5, row + i, 7);
    setCell(ws, row + i, 5, hdrLines[i], { align: 'left', size: 11 });
  }
  row += hdrLines.length + 2; // blank rows

  // ── Title ──────────────────────────────────────────────────────────────────
  ws.getRow(row).height = 22;
  merge(ws, row, 1, row, 7);
  setCell(ws, row, 1, 'Заявление на возврат денежных средств', { bold: true, align: 'center', size: 13 });
  row += 2;

  // ── Body paragraph ─────────────────────────────────────────────────────────
  ws.getRow(row).height = 55;
  merge(ws, row, 1, row, 7);
  setCell(ws, row, 1,
    '{sale_date} мною был приобретён абонемент «{plan_name}» по цене {sale_price} тенге, что подтверждается кассовым чеком № {sale_no}.',
    { align: 'left', size: 11 });
  row += 1;

  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 7);
  setCell(ws, row, 1, 'Причина возврата: {reason}.', { align: 'left', size: 11 });
  row += 1;

  ws.getRow(row).height = 32;
  merge(ws, row, 1, row, 7);
  setCell(ws, row, 1,
    'Прошу вернуть мне денежную сумму в размере {refund_amount} ({refund_amount_words}) {refund_method}.',
    { align: 'left', size: 11 });
  row += 2;

  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 7);
  setCell(ws, row, 1, 'Чек № {sale_no} от {sale_date}.', { align: 'left', size: 11 });
  row += 1;

  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 7);
  setCell(ws, row, 1, 'Прилагаю: ____', { align: 'left', size: 11 });
  row += 2;

  // ── Footer: date and signature ─────────────────────────────────────────────
  ws.getRow(row).height = 18;
  setCell(ws, row, 1, '{doc_date}', { align: 'left', size: 11 });
  merge(ws, row, 4, row, 7);
  setCell(ws, row, 4, '/{client_fio}/ (расшифровка)', { align: 'left', size: 11 });

  await wb.xlsx.writeFile(path.join(OUT, 'refund-statement.xlsx'));
  console.log('refund-statement.xlsx created');
}

// ── 2. Возвратный чек ─────────────────────────────────────────────────────────
async function makeReceipt() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Лист1');
  ws.pageSetup = { paperSize: 9, orientation: 'portrait', margins: { left: 2/2.54, right: 1.5/2.54, top: 2/2.54, bottom: 2/2.54 } };

  ws.getColumn(1).width = 4;   // №
  ws.getColumn(2).width = 36;  // Номенклатура
  ws.getColumn(3).width = 10;  // Количество
  ws.getColumn(4).width = 14;  // Цена
  ws.getColumn(5).width = 14;  // Сумма

  let row = 1;

  // Header
  ws.getRow(row).height = 22;
  merge(ws, row, 1, row, 5);
  setCell(ws, row, 1, 'Возврат от покупателя № {request_no} от {doc_date}', { bold: true, align: 'center', size: 13 });
  row += 1;

  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 5);
  setCell(ws, row, 1, 'Продавец: ТОО «{org_name}», БИН {bin}', { align: 'left', size: 11 });
  row += 1;

  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 5);
  setCell(ws, row, 1, 'Покупатель: {client_fio}, тел.: {client_phone}', { align: 'left', size: 11 });
  row += 1;

  // Table header
  ws.getRow(row).height = 20;
  const thStyle = { bold: true, align: 'center', border: true, size: 11 };
  ['№', 'Номенклатура', 'Количество', 'Цена', 'Сумма'].forEach((h, i) => {
    setCell(ws, row, i + 1, h, thStyle);
  });
  row += 1;

  // Data row
  ws.getRow(row).height = 20;
  ['1', '{plan_name}', '1', '{refund_amount}', '{refund_amount}'].forEach((v, i) => {
    setCell(ws, row, i + 1, v, { align: i === 0 ? 'center' : (i >= 2 ? 'right' : 'left'), border: true, size: 11 });
  });
  row += 2;

  // Payment summary
  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 5);
  setCell(ws, row, 1, 'Выдано: Наличными {cash_amount} ₸ / Безнал {card_amount} ₸', { align: 'left', size: 11 });
  row += 1;

  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 5);
  setCell(ws, row, 1, 'Итого: {refund_amount} тенге ({refund_amount_words})', { align: 'left', size: 11 });
  row += 2;

  // Signatures
  ws.getRow(row).height = 18;
  merge(ws, row, 1, row, 2);
  setCell(ws, row, 1, 'Отпустил ____ {cashier}', { align: 'left', size: 11 });
  merge(ws, row, 4, row, 5);
  setCell(ws, row, 4, 'Получил ____ {client_fio}', { align: 'left', size: 11 });

  await wb.xlsx.writeFile(path.join(OUT, 'refund-receipt.xlsx'));
  console.log('refund-receipt.xlsx created');
}

(async () => {
  await makeStatement();
  await makeReceipt();
  console.log('Done');
})();
