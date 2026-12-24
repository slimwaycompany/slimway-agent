import { ReportData, ReportRow } from './ReportTable';
import { ReportSettingsValue } from './ReportSettings';

function periodFrom(s: ReportSettingsValue): { from: string; to: string } | null {
  const p = s.period as Record<string, string>;
  if (p.from) return { from: p.from, to: p.to || p.from };
  return null;
}

/** Encode enabled filters as `s` query param for all report endpoints. */
export function settingsToParam(s: ReportSettingsValue): string {
  const filters = s.filters
    .filter(f => f.enabled && f.values.length > 0)
    .map(f => ({ field: f.field, op: f.op, values: f.values }));
  return JSON.stringify({ period: s.period, filters, group: s.group, detail: s.detail });
}

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: 'include' });
  const d = await r.json().catch(() => ({ error: 'parse error' }));
  if (!r.ok) throw new Error((d as Record<string,string>)?.error || 'Ошибка');
  return d;
}

// ── Branch Compare ─────────────────────────────────────────────────────────────

interface BcRow { id: string; name: string; city: string | null; revenue: number; sales: number; attended: number; new_clients: number }

export async function fetchBranchCompare(settings: ReportSettingsValue): Promise<ReportData> {
  const p = periodFrom(settings);
  if (!p) throw new Error('Укажите период');
  const qs = new URLSearchParams({ from: p.from, to: p.to, s: settingsToParam(settings) });
  const data = await getJson(`/kviz/api/metrics/branch-compare?${qs}`) as BcRow[];
  if (!Array.isArray(data)) throw new Error('Неверный формат ответа');

  const rows: ReportRow[] = [];
  const useCity = settings.group.includes('city');

  if (useCity) {
    const byCity = new Map<string, BcRow[]>();
    for (const b of data) { const c = b.city ?? '—'; (byCity.get(c) ?? (byCity.set(c, []), byCity.get(c)))!.push(b); }
    for (const [city, brs] of byCity) {
      const ck = `city:${city}`;
      const tot = brs.reduce((a, b) => ({ revenue: a.revenue + b.revenue, sales: a.sales + b.sales, attended: a.attended + b.attended, new_clients: a.new_clients + b.new_clients }), { revenue: 0, sales: 0, attended: 0, new_clients: 0 });
      rows.push({ _key: ck, _kind: 'group', _level: 0, _groupId: ck, _parents: [], cells: { name: city, ...tot } });
      for (const b of brs) rows.push({ _key: b.id, _kind: 'data', _level: 1, _parents: [ck], cells: { name: b.name, revenue: b.revenue, sales: b.sales, attended: b.attended, new_clients: b.new_clients } });
    }
  } else {
    for (const b of data) rows.push({ _key: b.id, _kind: 'data', _level: 0, _parents: [], cells: { name: b.name, revenue: b.revenue, sales: b.sales, attended: b.attended, new_clients: b.new_clients } });
  }

  const gt = data.reduce((a, b) => ({ revenue: a.revenue + b.revenue, sales: a.sales + b.sales, attended: a.attended + b.attended, new_clients: a.new_clients + b.new_clients }), { revenue: 0, sales: 0, attended: 0, new_clients: 0 });
  rows.push({ _key: '_gt', _kind: 'grand-total', _level: 0, _parents: [], cells: { name: 'Итого', ...gt } });
  return { rows };
}

// ── Cash Statement ─────────────────────────────────────────────────────────────

interface CsDoc { ts: string; date: string; time: string; kind: string; number: string; title: string; comment: string; income: number; expense: number; balance?: number; sale_id?: string; refund_id?: string; doc_id?: string; doc_kind?: string }
interface CsAccount { account: string; name: string; branch_id: string; branch_name: string; city: string | null; city_id: string | null; opening: number; income: number; expense: number; closing: number; docs: CsDoc[] }
interface CsResp { accounts: CsAccount[]; total: { opening: number; income: number; expense: number; closing: number } }

function sumMoney(arr: CsAccount[]) {
  return arr.reduce((a, b) => ({ opening: a.opening + b.opening, income: a.income + b.income, expense: a.expense + b.expense, closing: a.closing + b.closing }), { opening: 0, income: 0, expense: 0, closing: 0 });
}

export async function fetchCashStatement(settings: ReportSettingsValue): Promise<ReportData> {
  const p = periodFrom(settings);
  if (!p) throw new Error('Укажите период');
  const qs = new URLSearchParams({ from: p.from, to: p.to, s: settingsToParam(settings) });
  const data = await getJson(`/kviz/api/cash-reports/statement?${qs}`) as CsResp;

  const rows: ReportRow[] = [];
  const accounts = data.accounts ?? [];
  const useCity   = settings.group.includes('city');
  const useBranch = settings.group.includes('branch');
  const useDoc    = settings.group.includes('doc') || (settings.detail ?? true);
  let n = 0;

  function pushDocs(a: CsAccount, level: number, parents: string[]) {
    const ak = `acc:${a.branch_id}:${a.account}`;
    rows.push({ _key: ak, _kind: 'group', _level: level, _groupId: ak, _parents: parents, cells: { name: a.name, opening: a.opening, income: a.income, expense: a.expense, closing: a.closing } });
    if (!useDoc) return;
    for (const d of a.docs) {
      rows.push({
        _key: `${ak}:${n++}`, _kind: 'data', _level: level + 1, _parents: [...parents, ak],
        _entityId: d.sale_id ?? d.refund_id ?? d.doc_id,
        _entityKind: d.sale_id ? 'sale' : d.refund_id ? 'refund' : (d.doc_kind ?? undefined),
        cells: { name: `${d.title}${d.comment ? ', ' + d.comment : ''}`, opening: null, income: d.income || null, expense: d.expense || null, closing: d.balance ?? null },
      });
    }
  }

  if (useCity && useBranch) {
    const byCity = new Map<string, CsAccount[]>();
    for (const a of accounts) { const c = a.city ?? '—'; (byCity.get(c) ?? (byCity.set(c, []), byCity.get(c)))!.push(a); }
    for (const [city, cAccs] of byCity) {
      const ck = `city:${city}`;
      const cs = sumMoney(cAccs);
      rows.push({ _key: ck, _kind: 'group', _level: 0, _groupId: ck, _parents: [], cells: { name: city, ...cs } });
      const byBranch = new Map<string, CsAccount[]>();
      for (const a of cAccs) { (byBranch.get(a.branch_id) ?? (byBranch.set(a.branch_id, []), byBranch.get(a.branch_id)))!.push(a); }
      for (const [, bAccs] of byBranch) {
        const bk = `branch:${bAccs[0].branch_id}`;
        const bs = sumMoney(bAccs);
        rows.push({ _key: bk, _kind: 'group', _level: 1, _groupId: bk, _parents: [ck], cells: { name: bAccs[0].branch_name, ...bs } });
        for (const a of bAccs) pushDocs(a, 2, [ck, bk]);
      }
    }
  } else if (useBranch) {
    const byBranch = new Map<string, CsAccount[]>();
    for (const a of accounts) { (byBranch.get(a.branch_id) ?? (byBranch.set(a.branch_id, []), byBranch.get(a.branch_id)))!.push(a); }
    for (const [, bAccs] of byBranch) {
      const bk = `branch:${bAccs[0].branch_id}`;
      const bs = sumMoney(bAccs);
      rows.push({ _key: bk, _kind: 'group', _level: 0, _groupId: bk, _parents: [], cells: { name: bAccs[0].branch_name, ...bs } });
      for (const a of bAccs) pushDocs(a, 1, [bk]);
    }
  } else {
    for (const a of accounts) pushDocs(a, 0, []);
  }

  const { total } = data;
  rows.push({ _key: '_gt', _kind: 'grand-total', _level: 0, _parents: [], cells: { name: 'Итого', opening: total?.opening ?? 0, income: total?.income ?? 0, expense: total?.expense ?? 0, closing: total?.closing ?? 0 } });
  return { rows };
}

// ── Cash Flow ──────────────────────────────────────────────────────────────────

interface CfRow { ts: string; account: string; accountName: string; title: string; client: string; income: number; expense: number; balance: number; sale_id?: string; refund_id?: string; doc_id?: string; doc_kind?: string }
interface CfResp { opening: number; closing: number; totals: { income: number; expense: number }; rows: CfRow[] }

export async function fetchCashFlow(settings: ReportSettingsValue): Promise<ReportData> {
  const p = periodFrom(settings);
  if (!p) throw new Error('Укажите период');
  const qs = new URLSearchParams({ from: p.from, to: p.to, s: settingsToParam(settings) });
  const data = await getJson(`/kviz/api/cash-reports/flow?${qs}`) as CfResp;

  const rows: ReportRow[] = [];
  const useAcc = settings.group.includes('account');
  let n = 0;

  if (useAcc) {
    const byAcc = new Map<string, CfRow[]>();
    for (const r of data.rows ?? []) { (byAcc.get(r.account) ?? (byAcc.set(r.account, []), byAcc.get(r.account)))!.push(r); }
    for (const [acct, aRows] of byAcc) {
      const ak = `acc:${acct}`;
      const name = aRows[0]?.accountName ?? acct;
      const inc = aRows.reduce((s, r) => s + r.income, 0);
      const exp = aRows.reduce((s, r) => s + r.expense, 0);
      rows.push({ _key: ak, _kind: 'group', _level: 0, _groupId: ak, _parents: [], cells: { ts: '', name, client: '', income: inc, expense: exp, balance: null } });
      for (const r of aRows) {
        rows.push({ _key: `${ak}:${n++}`, _kind: 'data', _level: 1, _parents: [ak], _entityId: r.sale_id ?? r.refund_id ?? r.doc_id, _entityKind: r.sale_id ? 'sale' : r.refund_id ? 'refund' : (r.doc_kind ?? undefined), cells: { ts: r.ts, name: r.title, client: r.client, income: r.income || null, expense: r.expense || null, balance: r.balance } });
      }
    }
  } else {
    for (const r of data.rows ?? []) {
      rows.push({ _key: `r:${n++}`, _kind: 'data', _level: 0, _parents: [], _entityId: r.sale_id ?? r.refund_id ?? r.doc_id, _entityKind: r.sale_id ? 'sale' : r.refund_id ? 'refund' : (r.doc_kind ?? undefined), cells: { ts: r.ts, name: r.title, client: r.client, income: r.income || null, expense: r.expense || null, balance: r.balance } });
    }
  }

  const t = data.totals;
  rows.push({ _key: '_gt', _kind: 'grand-total', _level: 0, _parents: [], cells: { ts: '', name: 'Итого', client: '', income: t?.income ?? 0, expense: t?.expense ?? 0, balance: null } });
  return { rows };
}

// ── Sklad Moves ────────────────────────────────────────────────────────────────

interface SmRow { line_id: string; doc_id: string; doc_kind: string; kind_label: string; number: string; doc_date: string; status: string; wh_from: string; wh_to: string; product: string; qty_in: number; qty_out: number; amount: number }

export async function fetchSkladMoves(settings: ReportSettingsValue): Promise<ReportData> {
  const p = periodFrom(settings);
  if (!p) throw new Error('Укажите период');
  const qs = new URLSearchParams({ from: p.from, to: p.to, s: settingsToParam(settings) });
  const resp = await getJson(`/kviz/api/sklad/moves?${qs}`) as { rows: SmRow[]; truncated: boolean };
  const { rows: flat, truncated } = resp;

  const rows: ReportRow[] = [];
  const useDoc = settings.group.includes('doc');

  if (useDoc) {
    const byDoc = new Map<string, SmRow[]>();
    for (const r of flat) { (byDoc.get(r.doc_id) ?? (byDoc.set(r.doc_id, []), byDoc.get(r.doc_id)))!.push(r); }
    for (const [docId, dRows] of byDoc) {
      const dk = `doc:${docId}`;
      const f = dRows[0];
      const qIn = dRows.reduce((s, r) => s + r.qty_in, 0), qOut = dRows.reduce((s, r) => s + r.qty_out, 0), amt = dRows.reduce((s, r) => s + r.amount, 0);
      rows.push({ _key: dk, _kind: 'group', _level: 0, _groupId: dk, _parents: [], cells: { ts: f.doc_date, kind: f.kind_label, number: f.number, product: '', from: f.wh_from, to: f.wh_to, qty_in: qIn, qty_out: qOut, amount: amt, status: f.status } });
      for (const r of dRows) {
        rows.push({ _key: r.line_id, _kind: 'data', _level: 1, _parents: [dk], _entityId: r.doc_id, _entityKind: 'sklad_doc', cells: { ts: r.doc_date, kind: r.kind_label, number: r.number, product: r.product, from: r.wh_from, to: r.wh_to, qty_in: r.qty_in, qty_out: r.qty_out, amount: r.amount, status: r.status } });
      }
    }
  } else {
    for (const r of flat) {
      rows.push({ _key: r.line_id, _kind: 'data', _level: 0, _parents: [], _entityId: r.doc_id, _entityKind: 'sklad_doc', cells: { ts: r.doc_date, kind: r.kind_label, number: r.number, product: r.product, from: r.wh_from, to: r.wh_to, qty_in: r.qty_in, qty_out: r.qty_out, amount: r.amount, status: r.status } });
    }
  }

  const gt_in = flat.reduce((s, r) => s + r.qty_in, 0), gt_out = flat.reduce((s, r) => s + r.qty_out, 0), gt_amt = flat.reduce((s, r) => s + r.amount, 0);
  rows.push({ _key: '_gt', _kind: 'grand-total', _level: 0, _parents: [], cells: { ts: '', kind: '', number: '', product: 'Итого', from: '', to: '', qty_in: gt_in, qty_out: gt_out, amount: gt_amt, status: '' } });
  return { rows, truncated };
}

// ── Stock ──────────────────────────────────────────────────────────────────────

export interface StockRaw {
  rows: StockRawRow[];
  warehouses: StockRawWh[];
  discrepancy: { count: number } | null;
  org: { legal_name: string | null; bin: string | null; address: string | null; city: string | null; short_code: string | null } | null;
}

export interface StockRawRow {
  product_id: string; branch_id: string; warehouse_id: string;
  wh_code: string; wh_name: string; wh_label: string;
  name: string; barcode: string | null; nomenclature: string | null; unit: string | null;
  purchase_price: number | null; retail_price: number; qty: number;
}

export interface StockRawWh {
  id: string; code: string; name: string; label: string;
  branch_id: string; branch_name: string;
}

export async function fetchStock(settings: ReportSettingsValue): Promise<ReportData> {
  const qs = new URLSearchParams({ s: settingsToParam(settings) });
  const resp = await getJson(`/kviz/api/sklad/stock-at?${qs}`) as StockRaw;
  // Store raw response for custom renderData; rows array is unused by ReportTable
  return { rows: [], raw: resp };
}
