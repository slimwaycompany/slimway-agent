import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms } from './auth';
import { getActiveBranchId, FIRST_BRANCH_ID } from '../core/branch';
const DOCS_DIR  = path.resolve(process.cwd(), 'templates', 'docs');
type Row = Record<string, unknown>;

const CODE_META: Record<string, string> = {
  anketa:           'Анкета клиента',
  contract:         'Договор',
  contract_partial: 'Договор с предоплатой / рассрочкой',
};
// fallback file (without .html)
const FILE_MAP: Record<string, string> = {
  anketa: 'anketa', contract: 'dogovor', contract_partial: 'dogovor',
};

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

async function getTpl(code: string): Promise<string | null> {
  const { data } = await supabase.from('crm_doc_templates').select('html').eq('code', code).maybeSingle();
  if (data && (data as Row).html) return (data as Row).html as string;
  const fp = path.join(DOCS_DIR, `${FILE_MAP[code] ?? code}.html`);
  if (fs.existsSync(fp)) return fs.readFileSync(fp, 'utf-8');
  return null;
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

function wrapPrint(body: string, title: string): string {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>${htmlEsc(title)}</title><style>@page{size:A4;margin:10mm}body{margin:0;font-family:Arial,sans-serif}@media print{body{margin:0}}</style></head><body>${body}</body></html>`;
}

// receipt render (server-side, same layout as receiptHtml.ts)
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
    paid_amount: '10 000 ₸', debt_amount: '35 000 ₸', pay_mode_label: 'Предоплата',
    installments_table: '<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr><th style="border:1px solid #000;padding:3px 6px">№</th><th style="border:1px solid #000;padding:3px 6px">Дата</th><th style="border:1px solid #000;padding:3px 6px">Сумма</th><th style="border:1px solid #000;padding:3px 6px">Статус</th></tr></thead><tbody><tr><td style="border:1px solid #000;padding:3px 6px;text-align:center">1</td><td style="border:1px solid #000;padding:3px 6px">01.02.2027</td><td style="border:1px solid #000;padding:3px 6px;text-align:right">11 667 ₸</td><td style="border:1px solid #000;padding:3px 6px">Оплачен</td></tr></tbody></table>',
  };
}

export function buildDocsRouter(): Router {
  const r = Router();

  // List templates
  r.get('/kviz/api/docs/templates', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data } = await supabase.from('crm_doc_templates').select('code,name,version,updated_by,updated_at');
      const byCode = new Map((data ?? []).map((d: Row) => [d.code as string, d]));
      res.json(Object.keys(CODE_META).map(code => ({
        code, name: CODE_META[code],
        ...(byCode.get(code) ?? {}),
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Get template html
  r.get('/kviz/api/docs/templates/:code', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    try {
      const html = await getTpl(code);
      res.json({ code, name: CODE_META[code], html: html ?? '' });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Save template (admin only)
  r.put('/kviz/api/docs/templates/:code', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Документы может менять только Разработчик' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    const { html } = req.body as { html?: string };
    if (typeof html !== 'string') { res.status(400).json({ error: 'html обязателен' }); return; }
    try {
      const { data: cur } = await supabase.from('crm_doc_templates').select('version').eq('code', code).maybeSingle();
      const nextVer = Number((cur as Row | null)?.version ?? 0) + 1;
      await supabase.from('crm_doc_template_versions').insert({ template_id: code, version: nextVer, html, created_by: session.display_name });
      const { error } = await supabase.from('crm_doc_templates').upsert(
        { code, name: CODE_META[code], html, version: nextVer, updated_by: session.display_name, updated_at: new Date().toISOString() },
        { onConflict: 'code' }
      );
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true, version: nextVer });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // List versions (admin only)
  r.get('/kviz/api/docs/templates/:code/versions', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только Разработчик' }); return; }
    const { code } = req.params;
    try {
      const { data } = await supabase.from('crm_doc_template_versions')
        .select('id,version,created_by,created_at').eq('template_id', code).order('version', { ascending: false }).limit(30);
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Restore version (admin only)
  r.post('/kviz/api/docs/templates/:code/restore/:version', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только Разработчик' }); return; }
    const { code, version } = req.params;
    try {
      const { data: ver } = await supabase.from('crm_doc_template_versions').select('html,version').eq('version', Number(version)).eq('template_id', code).maybeSingle();
      if (!ver) { res.status(404).json({ error: 'Версия не найдена' }); return; }
      const { data: cur } = await supabase.from('crm_doc_templates').select('version').eq('code', code).maybeSingle();
      const nextVer = Number((cur as Row | null)?.version ?? 0) + 1;
      await supabase.from('crm_doc_template_versions').insert({ template_id: code, version: nextVer, html: (ver as Row).html, created_by: session.display_name });
      await supabase.from('crm_doc_templates').upsert({ code, name: CODE_META[code], html: (ver as Row).html, version: nextVer, updated_by: session.display_name, updated_at: new Date().toISOString() }, { onConflict: 'code' });
      res.json({ ok: true, version: nextVer });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Reset to file (admin only) — sets html = '' so getTpl falls back to file
  r.post('/kviz/api/docs/templates/:code/reset', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только Разработчик' }); return; }
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    try {
      await supabase.from('crm_doc_templates').upsert({ code, name: CODE_META[code], html: '', version: 0, updated_by: session.display_name, updated_at: new Date().toISOString() }, { onConflict: 'code' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Render (returns full A4 HTML for printing)
  r.get('/kviz/api/docs/render/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const branchId = getActiveBranchId(session);
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).send('Шаблон не найден'); return; }
    const clientId = req.query.client_id ? String(req.query.client_id) : undefined;
    const saleId   = req.query.sale_id   ? String(req.query.sale_id)   : undefined;
    try {
      const [tpl, vars] = await Promise.all([getTpl(code), buildVars(clientId, saleId, branchId)]);
      if (!tpl) { res.status(404).send('Шаблон не найден'); return; }
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(wrapPrint(subst(tpl, vars), CODE_META[code]));
    } catch (e) { res.status(500).send(String(e)); }
  });

  // Receipt render
  r.get('/kviz/api/docs/render/receipt', async (req, res) => {
    const session = getSession(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const saleId = req.query.sale_id ? String(req.query.sale_id) : '';
    if (!saleId) { res.status(400).send('sale_id required'); return; }
    try {
      const html = await buildReceiptHtml(saleId);
      if (!html) { res.status(404).send('Продажа не найдена'); return; }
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
      const tpl = await getTpl(code);
      if (!tpl) { res.status(404).send('Шаблон не найден'); return; }
      const { data: branchRaw } = await supabase.from('crm_branches').select('legal_name,bin,address,city,work_hours').eq('id', branchId).single();
      const vars = sampleVars((branchRaw ?? null) as Row | null);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(wrapPrint(subst(tpl, vars), `Образец: ${CODE_META[code]}`));
    } catch (e) { res.status(500).send(String(e)); }
  });

  // Live preview: POST with custom html body, renders with sample vars
  r.post('/kviz/api/docs/sample/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).send('Unauthorized'); return; }
    const branchId = getActiveBranchId(session);
    const { code } = req.params;
    if (!CODE_META[code]) { res.status(404).send('Шаблон не найден'); return; }
    const { html } = req.body as { html?: string };
    if (typeof html !== 'string') { res.status(400).send('html required'); return; }
    try {
      const { data: branchRaw } = await supabase.from('crm_branches').select('legal_name,bin,address,city,work_hours').eq('id', branchId).single();
      const vars = sampleVars((branchRaw ?? null) as Row | null);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.send(wrapPrint(subst(html, vars), `Образец: ${CODE_META[code]}`));
    } catch (e) { res.status(500).send(String(e)); }
  });

  return r;
}
