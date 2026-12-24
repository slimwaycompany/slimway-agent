import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, canDo, allow } from './auth';
import { getActiveBranchId } from '../core/branch';
import { resolveBranches, parseReportSettings, REPORT_PERM } from '../core/reportFilter';
import { shiftBalance } from './crm';

type Row = Record<string, unknown>;

function isoToYek5(iso: string): { date: string; time: string } {
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,
  };
}

function utcFrom(d: string) { return `${d}T00:00:00+05:00`; }

function nextDay(d: string): string {
  const dt = new Date(d + 'T00:00:00Z');
  dt.setDate(dt.getDate() + 1);
  return dt.toISOString().slice(0, 10);
}

function todayYek5(): string {
  return isoToYek5(new Date().toISOString()).date;
}

function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function fetchAllRows(q: any): Promise<Row[]> {
  const all: Row[] = [];
  let off = 0;
  for (;;) {
    const { data, error } = await q.range(off, off + 999);
    if (error) throw new Error((error as {message: string}).message);
    const page = (data ?? []) as Row[];
    all.push(...page);
    if (page.length < 1000) break;
    off += 1000;
  }
  return all;
}

// ── 503 guard: SQL-187 ────────────────────────────────────────────────────────

let _sql187: boolean | null = null;

async function checkSql187(res: Parameters<Router>[1]): Promise<boolean> {
  if (_sql187 === null) {
    const { error } = await supabase.from('report_money_lines').select('branch_id').limit(0);
    _sql187 = !error || error.code !== '42P01';
  }
  if (!_sql187) {
    res.status(503).json({ error: 'Не выполнен SQL-187 (view report_money_lines отсутствует)' });
    return false;
  }
  return true;
}

// Keep old 503 guard for crm_cash_opening check
async function checkSql166(res: Parameters<Router>[1]): Promise<boolean> {
  const { error } = await supabase.from('crm_cash_opening').select('id').limit(1);
  if (error && String((error as unknown as Row).message).includes('42P01')) {
    res.status(503).json({ error: 'Не выполнен SQL-166 (таблица crm_cash_opening отсутствует)' });
    return false;
  }
  return true;
}

// ── Client names ──────────────────────────────────────────────────────────────

async function loadClientNames(clientIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(clientIds.filter(Boolean))];
  const map = new Map<string, string>();
  for (const batch of chunks(ids, 200)) {
    const { data } = await supabase.from('crm_clients')
      .select('id, first_name, last_name').in('id', batch);
    for (const c of (data ?? []) as Row[]) {
      map.set(String(c.id), [c.first_name, c.last_name].filter(Boolean).join(' ') || '—');
    }
  }
  return map;
}

// ── Line title builder ────────────────────────────────────────────────────────

function buildTitle(line: Row, clientName: string): string {
  const saleN = line.sale_number ? `№${line.sale_number}` : '';
  const docN  = line.doc_id ? `№${String(line.doc_id).padStart(9, '0')}` : '';
  const withClient  = clientName ? `, ${clientName}` : '';
  const withComment = line.comment ? `, ${line.comment}` : '';
  switch (line.line_kind) {
    case 'sale':        return `Продажа ${saleN}${withClient}`;
    case 'topup':       return `Доплата по продаже ${saleN}${withClient}`;
    case 'installment': return `Рассрочка, продажа ${saleN}${withClient}`;
    case 'refund':      return `Возврат по продаже ${saleN}${withClient}`;
    case 'rko':         return `РКО ${docN}${withComment}`;
    case 'pko':         return `ПКО ${docN}${withComment}`;
    case 'rko_cancel':  return `Отмена РКО ${docN}${withComment}`;
    case 'pko_cancel':  return `Отмена ПКО ${docN}${withComment}`;
    case 'cash_in':     return `Внесение${withComment}`;
    case 'cash_out':    return `Изъятие${withComment}`;
    case 'opening':     return `Начальный остаток`;
    case 'correction':  return `Поправка${withComment}`;
    default:            return String(line.line_kind ?? '');
  }
}

// ── Opening balance computation ───────────────────────────────────────────────

interface OpeningResult {
  amount: number;
  hasOpening: boolean;
  noOpeningFlag?: boolean; // cashless with no entry — show note
}

async function computeOpening(
  branchId: string, account: string, fromDate: string,
): Promise<OpeningResult> {
  // 1. Recorded opening entry (latest on or before fromDate)
  const { data: openRows, error: openErr } = await supabase.from('crm_cash_opening')
    .select('amount, as_of').eq('branch_id', branchId).eq('account', account)
    .lte('as_of', fromDate).order('as_of', { ascending: false }).limit(1);
  if (openErr) throw new Error(openErr.message);

  const openRow = (openRows as Row[] | null)?.[0];

  if (openRow) {
    const asOf = String(openRow.as_of);
    const baseAmount = Number(openRow.amount ?? 0);
    if (asOf === fromDate) return { amount: baseAmount, hasOpening: true };

    // Add turnover from asOf (inclusive) to fromDate (exclusive)
    const { data: turnRows, error: turnErr } = await supabase
      .rpc('report_money_turnover', {
        p_branches: [branchId],
        p_from: utcFrom(asOf),
        p_to: utcFrom(fromDate),
      });
    if (turnErr) throw new Error(turnErr.message);

    const acc = (turnRows as Row[] | null)?.find(r => r.account === account);
    const delta = acc ? Number(acc.income ?? 0) - Number(acc.expense ?? 0) : 0;
    return { amount: baseAmount + delta, hasOpening: true };
  }

  // 2. Cash without entry: use counted_cash of last closed shift + turnover after it
  if (account === 'cash') {
    const { data: shiftRows, error: shiftErr } = await supabase.from('crm_cash_shifts')
      .select('counted_cash, closed_at').eq('branch_id', branchId).eq('status', 'closed')
      .lt('closed_at', utcFrom(fromDate))
      .order('closed_at', { ascending: false }).limit(1);
    if (shiftErr) throw new Error(shiftErr.message);

    const shift = (shiftRows as Row[] | null)?.[0];
    if (!shift) return { amount: 0, hasOpening: false };

    const { data: turnRows, error: turnErr } = await supabase
      .rpc('report_money_turnover', {
        p_branches: [branchId],
        p_from: String(shift.closed_at),
        p_to: utcFrom(fromDate),
      });
    if (turnErr) throw new Error(turnErr.message);

    const acc = (turnRows as Row[] | null)?.find(r => r.account === 'cash');
    const delta = acc ? Number(acc.income ?? 0) - Number(acc.expense ?? 0) : 0;
    return { amount: Number(shift.counted_cash ?? 0) + delta, hasOpening: true };
  }

  // 3. Safe without entry: sum all movements from the beginning
  if (account === 'safe') {
    const { data: turnRows, error: turnErr } = await supabase
      .rpc('report_money_turnover', {
        p_branches: [branchId],
        p_from: '2000-01-01T00:00:00+05:00',
        p_to: utcFrom(fromDate),
      });
    if (turnErr) throw new Error(turnErr.message);

    const acc = (turnRows as Row[] | null)?.find(r => r.account === 'safe');
    const amount = acc ? Number(acc.income ?? 0) - Number(acc.expense ?? 0) : 0;
    return { amount, hasOpening: true };
  }

  // 4. Cashless without entry: 0 + note
  return { amount: 0, hasOpening: false, noOpeningFlag: true };
}

// ── Print HTML ────────────────────────────────────────────────────────────────

function printHtml(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<title>${title}</title>
<style>
  @page { size: A4; margin: 15mm 10mm; }
  body { font: 11px Arial, sans-serif; color: #000; }
  h2 { font-size: 13px; margin: 0 0 8px; }
  p.sub { margin: 0 0 12px; color: #555; font-size: 10px; }
  table { border-collapse: collapse; width: 100%; font-size: 10px; }
  th, td { border: 1px solid #000; padding: 2px 4px; }
  th { background: #eee; text-align: center; font-weight: bold; }
  td { vertical-align: top; }
  td.r { text-align: right; }
  tr.total td { font-weight: bold; background: #f8f8f8; }
  .income { color: #166534; }
  .expense { color: #991b1b; }
  @media print { body { -webkit-print-color-adjust: exact; } }
</style></head><body>${body}</body></html>`;
}

// ── Router ────────────────────────────────────────────────────────────────────

export function buildCashReportsRouter(): Router {
  const r = Router();

  // ── GET /filter-options ────────────────────────────────────────────────────

  r.get('/kviz/api/reports/filter-options', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const report = String(req.query.report || '');
    const permKey = REPORT_PERM[report];
    if (!permKey) { res.status(400).json({ error: 'Неизвестный отчёт' }); return; }
    if (!allow(session, permKey, 'view', permKey, 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }

    try {
      const resolved = await resolveBranches(session, report, {});
      if (resolved.branches === null) {
        res.status(resolved.status).json({ error: resolved.error }); return;
      }

      const branchIds: string[] | 'all' = resolved.branches;

      // Load branches
      let branchQuery = supabase.from('crm_branches')
        .select('id, name, city_id, city, sort, is_active').eq('is_active', true).order('sort');
      if (branchIds !== 'all' && branchIds.length > 0) {
        branchQuery = branchQuery.in('id', branchIds as string[]);
      } else if (branchIds !== 'all' && branchIds.length === 0) {
        res.json({ branches: [], cities: [], accounts: [], warehouses: [] }); return;
      }
      const { data: branches } = await branchQuery;

      // Cities from branches
      const cityMap = new Map<string, string>();
      for (const b of (branches ?? []) as Row[]) {
        if (b.city && b.city_id) cityMap.set(String(b.city_id), String(b.city));
        else if (b.city) cityMap.set(String(b.city), String(b.city));
      }

      // Accounts (payment methods) for these branches
      const brIds = (branches ?? []).map((b: unknown) => (b as Row).id as string);
      // Accounts: id = name (deduplicated), 'cash'/'safe' kept as named IDs
      let accounts: Row[] = [
        { id: 'Наличная касса', name: 'Наличная касса', kind: 'cash' },
        { id: 'Сейф', name: 'Сейф', kind: 'safe' },
      ];
      if (brIds.length > 0) {
        for (const batch of chunks(brIds, 200)) {
          const { data: methods } = await supabase.from('crm_payment_methods')
            .select('id, name, kind').in('branch_id', batch)
            .neq('kind', 'deposit').neq('kind', 'bonus');
          for (const m of (methods ?? []) as Row[]) {
            const accName = String(m.name);
            if (m.kind !== 'cash' && !accounts.find(a => a.id === accName)) {
              accounts.push({ id: accName, name: accName, kind: String(m.kind) });
            }
          }
        }
      }

      // Warehouses (for sklad reports): label includes branch short_code
      let warehouses: Row[] = [];
      if (['stock', 'sklad_moves'].includes(report) && brIds.length > 0) {
        const { data: brData } = await supabase.from('crm_branches').select('id, short_code').in('id', brIds);
        const brShort = new Map<string, string>();
        for (const b of (brData ?? []) as Row[]) brShort.set(String(b.id), String(b.short_code ?? ''));
        for (const batch of chunks(brIds, 200)) {
          const { data: wh } = await supabase.from('sklad_warehouses')
            .select('id, name, code, branch_id').in('branch_id', batch).eq('is_deleted', false);
          for (const w of (wh ?? []) as Row[]) {
            const sc = brShort.get(String(w.branch_id)) ?? '';
            const prefix = sc ? `${sc}_` : '';
            warehouses.push({ id: String(w.id), name: `${prefix}${w.code ?? ''} · ${w.name}`, branch_id: String(w.branch_id) });
          }
        }
      }

      res.json({
        branches: branches ?? [],
        cities: [...cityMap.entries()].map(([id, name]) => ({ id, name })),
        accounts,
        warehouses,
      });
    } catch (e) { res.status(500).json({ error: String((e as Error).message ?? e) }); }
  });

  // ── GET /statement ─────────────────────────────────────────────────────────

  r.get('/kviz/api/cash-reports/statement', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'reports.cash_statement', 'view', 'reports.cash_statement', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    if (!await checkSql166(res)) return;
    if (!await checkSql187(res)) return;

    const yek = isoToYek5(new Date().toISOString());

    // Parse s param (new unified settings) or fall back to legacy query params
    const sParam = req.query.s as string | undefined;
    const settings = sParam ? parseReportSettings(sParam, 'cash_statement') : {};
    if ('error' in settings) { res.status((settings as any).status).json({ error: (settings as any).error }); return; }

    const resolved = await resolveBranches(session, 'cash_statement', settings);
    if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }

    let effectiveBranches: string[];
    if (resolved.branches === 'all') {
      const { data: allBr } = await supabase.from('crm_branches').select('id').eq('is_active', true);
      effectiveBranches = (allBr ?? []).map((b: unknown) => String((b as Row).id));
    } else {
      effectiveBranches = resolved.branches as string[];
    }
    if (effectiveBranches.length === 0) {
      res.json({ accounts: [], total: { opening: 0, income: 0, expense: 0, closing: 0 } }); return;
    }

    const p = settings.period as Record<string, string> | undefined;
    const fromDate = p?.from || String(req.query.from || `${yek.date.slice(0, 7)}-01`);
    const toDate   = p?.to   || String(req.query.to   || yek.date);

    // Account filter by display name (account_name in view)
    const accFilterItem = settings.filters?.find(f => f.field === 'account');
    const accFilterNames: string[] | null = accFilterItem && accFilterItem.values.length > 0 ? accFilterItem.values : null;
    const accFilterOp: string = accFilterItem?.op ?? 'in';

    try {
      // Load branch metadata
      const { data: branchData } = await supabase.from('crm_branches')
        .select('id, name, city, city_id').in('id', effectiveBranches);
      const branchInfo = new Map<string, { name: string; city: string | null; city_id: string | null }>();
      for (const b of (branchData ?? []) as Row[]) {
        branchInfo.set(String(b.id), { name: String(b.name ?? ''), city: b.city ? String(b.city) : null, city_id: b.city_id ? String(b.city_id) : null });
      }

      // Payment methods per branch (to include configured accounts even with no lines)
      const pmByBranch = new Map<string, Row[]>();
      for (const batch of chunks(effectiveBranches, 200)) {
        const { data: methods } = await supabase.from('crm_payment_methods')
          .select('id, name, kind, branch_id').in('branch_id', batch);
        for (const m of (methods ?? []) as Row[]) {
          const bid = String(m.branch_id);
          if (!pmByBranch.has(bid)) pmByBranch.set(bid, []);
          pmByBranch.get(bid)!.push(m);
        }
      }

      // Load all lines paginated, all branches at once
      let linesQ = supabase.from('report_money_lines')
        .select('*').in('branch_id', effectiveBranches)
        .gte('ts', utcFrom(fromDate)).lt('ts', utcFrom(nextDay(toDate)))
        .order('ts').order('line_id');
      if (accFilterNames && accFilterOp === 'in') {
        linesQ = linesQ.in('account_name', accFilterNames);
      }
      const allLines = await fetchAllRows(linesQ);
      const lines = accFilterNames && accFilterOp === 'not_in'
        ? allLines.filter(l => !accFilterNames!.includes(String(l.account_name ?? '')))
        : allLines;

      // Build set of (branch_id, account) pairs
      type Pair = { branch_id: string; account: string; name: string };
      const pairMap = new Map<string, Pair>();

      if (!accFilterNames) {
        // Always include all configured accounts per branch
        for (const bid of effectiveBranches) {
          pairMap.set(`${bid}:cash`, { branch_id: bid, account: 'cash', name: 'Наличная касса' });
          pairMap.set(`${bid}:safe`, { branch_id: bid, account: 'safe', name: 'Сейф' });
          for (const m of (pmByBranch.get(bid) ?? [])) {
            if (m.kind === 'deposit' || m.kind === 'bonus' || m.kind === 'cash') continue;
            const acct = String(m.id);
            pairMap.set(`${bid}:${acct}`, { branch_id: bid, account: acct, name: String(m.name) });
          }
        }
      }
      // Also add from actual lines (covers any unlisted accounts in filter)
      for (const l of lines) {
        const pk = `${l.branch_id}:${l.account}`;
        if (!pairMap.has(pk)) {
          pairMap.set(pk, { branch_id: String(l.branch_id), account: String(l.account), name: String(l.account_name ?? l.account) });
        }
      }
      const pairList = [...pairMap.values()];

      // Client names
      const clientIds = [...new Set(lines.filter(l => l.client_id).map(l => String(l.client_id)))];
      const clientNames = await loadClientNames(clientIds);

      // Per-pair: opening + build docs
      const results = await Promise.all(pairList.map(async (pair) => {
        const { amount: opening, hasOpening, noOpeningFlag } = await computeOpening(pair.branch_id, pair.account, fromDate);
        const br = branchInfo.get(pair.branch_id);

        const acctLines = lines.filter(l => l.branch_id === pair.branch_id && l.account === pair.account);
        let income = 0, expense = 0;
        const docs: Row[] = [];

        for (const l of acctLines) {
          const inc = Number(l.income ?? 0);
          const exp = Number(l.expense ?? 0);
          income += inc; expense += exp;
          const clientName = l.client_id ? (clientNames.get(String(l.client_id)) ?? '') : '';
          const { date, time } = isoToYek5(String(l.ts));
          docs.push({
            ts: l.ts, date, time,
            kind: l.line_kind,
            number: l.sale_number ?? l.doc_id ?? '',
            title: buildTitle(l, clientName),
            comment: l.comment ?? '',
            income: inc, expense: exp,
            sale_id: l.sale_id, refund_id: l.refund_id, doc_id: l.doc_id, doc_kind: l.doc_kind,
          });
        }

        return {
          account: pair.account, name: pair.name,
          branch_id: pair.branch_id,
          branch_name: br?.name ?? pair.branch_id,
          city: br?.city ?? null,
          city_id: br?.city_id ?? null,
          opening, income, expense, closing: opening + income - expense,
          hasOpening: hasOpening && !noOpeningFlag,
          noOpening: !!noOpeningFlag,
          docs,
        };
      }));

      // Drop accounts with no movement and no balance (unless filtered)
      const nonEmpty = accFilterNames
        ? results
        : results.filter(r =>
            r.income > 0 || r.expense > 0 ||
            Math.abs(r.opening) > 0.001 || Math.abs(r.closing) > 0.001);

      const total = nonEmpty.reduce(
        (t, a) => ({ opening: t.opening + a.opening, income: t.income + a.income,
                     expense: t.expense + a.expense, closing: t.closing + a.closing }),
        { opening: 0, income: 0, expense: 0, closing: 0 },
      );

      const cashAcc = nonEmpty.find(a => a.account === 'cash');
      const split = {
        cash:    cashAcc?.closing ?? 0,
        noncash: nonEmpty.filter(a => a.account !== 'cash' && a.account !== 'safe')
                         .reduce((s, a) => s + a.closing, 0),
      };

      // Discrepancy per branch (cash only, today only)
      const discrepancyByBranch: Record<string, { computed: number; shift_cash: number; diff: number }> = {};
      if (toDate === todayYek5()) {
        await Promise.all(
          nonEmpty.filter(a => a.account === 'cash').map(async ca => {
            const { data: shiftRows } = await supabase.from('crm_cash_shifts')
              .select('id').eq('branch_id', ca.branch_id).eq('status', 'open')
              .order('opened_at', { ascending: false }).limit(1);
            const shift = (shiftRows as Row[] | null)?.[0];
            if (shift) {
              const bal = await shiftBalance(String(shift.id));
              if (bal.cash !== undefined) {
                discrepancyByBranch[ca.branch_id] = { computed: ca.closing, shift_cash: bal.cash, diff: ca.closing - bal.cash };
              }
            }
          }),
        );
      }

      res.json({
        accounts: nonEmpty, total, split,
        discrepancy_by_branch: Object.keys(discrepancyByBranch).length ? discrepancyByBranch : null,
      });
    } catch (e) { res.status(500).json({ error: String((e as Error).message ?? e) }); }
  });

  // ── GET /flow ──────────────────────────────────────────────────────────────

  r.get('/kviz/api/cash-reports/flow', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'reports.cash_flow', 'view', 'reports.cash_flow', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    if (!await checkSql166(res)) return;
    if (!await checkSql187(res)) return;

    const yek = isoToYek5(new Date().toISOString());

    const sParam = req.query.s as string | undefined;
    const settings = sParam ? parseReportSettings(sParam, 'cash_flow') : {};
    if ('error' in settings) { res.status((settings as any).status).json({ error: (settings as any).error }); return; }

    const resolved = await resolveBranches(session, 'cash_flow', settings);
    if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }

    let effectiveBranchesCf: string[];
    if (resolved.branches === 'all') {
      const { data: allBr } = await supabase.from('crm_branches').select('id').eq('is_active', true);
      effectiveBranchesCf = (allBr ?? []).map((b: unknown) => String((b as Row).id));
    } else {
      effectiveBranchesCf = resolved.branches as string[];
    }
    if (effectiveBranchesCf.length === 0) {
      res.json({ opening: null, rows: [], closing: null, totals: { income: 0, expense: 0 } }); return;
    }

    const p = settings.period as Record<string, string> | undefined;
    const fromDate = p?.from || String(req.query.from || `${yek.date.slice(0, 7)}-01`);
    const toDate   = p?.to   || String(req.query.to   || yek.date);

    // Account filter by display name
    const accFilterItemCf = settings.filters?.find(f => f.field === 'account');
    const accFilterNamesCf: string[] | null = accFilterItemCf && accFilterItemCf.values.length > 0 ? accFilterItemCf.values : null;
    const accFilterOpCf: string = accFilterItemCf?.op ?? 'in';

    const kindFilterItem = settings.filters?.find(f => f.field === 'kind');
    const kindFilter = kindFilterItem && kindFilterItem.values.length > 0 ? kindFilterItem.values[0] : null;

    // Text search: from settings or legacy q param
    const searchFilterItem = settings.filters?.find(f => f.field === 'search');
    const q = searchFilterItem && searchFilterItem.values.length > 0
      ? searchFilterItem.values[0].toLowerCase()
      : (req.query.q ? String(req.query.q).toLowerCase() : null);
    const hasKindOrSearch = !!(kindFilter || q);

    try {
      let linesQ = supabase.from('report_money_lines')
        .select('*').in('branch_id', effectiveBranchesCf)
        .gte('ts', utcFrom(fromDate)).lt('ts', utcFrom(nextDay(toDate)))
        .order('ts').order('line_id');
      if (accFilterNamesCf && accFilterOpCf === 'in') {
        linesQ = linesQ.in('account_name', accFilterNamesCf);
      }
      if (kindFilter) linesQ = linesQ.eq('line_kind', kindFilter);
      const allLinesCf = await fetchAllRows(linesQ);
      const lines = accFilterNamesCf && accFilterOpCf === 'not_in'
        ? allLinesCf.filter(l => !accFilterNamesCf!.includes(String(l.account_name ?? '')))
        : allLinesCf;

      // Client names
      const clientIds = [...new Set(lines.filter(l => l.client_id).map(l => String(l.client_id)))];
      const clientNames = await loadClientNames(clientIds);

      const flat = lines
        .map(l => {
          const clientName = l.client_id ? (clientNames.get(String(l.client_id)) ?? '') : '';
          return {
            ts: l.ts, date: isoToYek5(String(l.ts)).date, time: isoToYek5(String(l.ts)).time,
            account: l.account, accountName: l.account_name ?? l.account,
            kind: l.line_kind, number: l.sale_number ?? l.doc_id ?? '',
            title: buildTitle(l, ''), client: clientName, comment: l.comment ?? '',
            income: Number(l.income ?? 0), expense: Number(l.expense ?? 0),
            sale_id: l.sale_id, refund_id: l.refund_id, doc_id: l.doc_id, doc_kind: l.doc_kind,
          };
        })
        .filter(r => !q || r.title.toLowerCase().includes(q) ||
          r.client.toLowerCase().includes(q) || String(r.number).includes(q));

      // Opening: sum across all (branch, account) pairs
      let opening = 0;
      if (!hasKindOrSearch) {
        type P2 = { bid: string; acct: string; name: string };
        const pairsForOpen: P2[] = [];
        for (const bid of effectiveBranchesCf) {
          pairsForOpen.push({ bid, acct: 'cash', name: 'Наличная касса' });
          pairsForOpen.push({ bid, acct: 'safe', name: 'Сейф' });
        }
        for (const batch of chunks(effectiveBranchesCf, 200)) {
          const { data: m2 } = await supabase.from('crm_payment_methods')
            .select('id, name, kind, branch_id').in('branch_id', batch);
          for (const m of (m2 ?? []) as Row[]) {
            if (m.kind !== 'deposit' && m.kind !== 'bonus' && m.kind !== 'cash') {
              pairsForOpen.push({ bid: String(m.branch_id), acct: String(m.id), name: String(m.name) });
            }
          }
        }
        const relevantPairs = accFilterNamesCf
          ? pairsForOpen.filter(pp => accFilterOpCf === 'in'
              ? accFilterNamesCf.includes(pp.name)
              : !accFilterNamesCf.includes(pp.name))
          : pairsForOpen;
        const openings = await Promise.all(
          relevantPairs.map(pp => computeOpening(pp.bid, pp.acct, fromDate).then(r => r.amount)),
        );
        opening = openings.reduce((s, v) => s + v, 0);
      }

      let runBalance = opening;
      const rows = flat.map(f => {
        if (!hasKindOrSearch) runBalance += f.income - f.expense;
        return { ...f, balance: hasKindOrSearch ? null : runBalance };
      });

      const totals = {
        income:  flat.reduce((s, f) => s + f.income, 0),
        expense: flat.reduce((s, f) => s + f.expense, 0),
      };
      const closing = hasKindOrSearch ? null : opening + totals.income - totals.expense;

      res.json({ opening: hasKindOrSearch ? null : opening, rows, closing, totals });
    } catch (e) { res.status(500).json({ error: String((e as Error).message ?? e) }); }
  });

  // ── GET /opening ───────────────────────────────────────────────────────────

  r.get('/kviz/api/cash-reports/opening', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'reports.cash_opening', 'edit', 'reports.cash_opening', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    if (!await checkSql166(res)) return;

    const branchId = (req.query.branch_id as string) || getActiveBranchId(session);
    try {
      const { data: methodsData } = await supabase.from('crm_payment_methods')
        .select('id, name, kind').eq('branch_id', branchId);
      const methods = (methodsData ?? []) as Row[];

      const accounts: Row[] = [
        { account: 'cash', name: 'Наличная касса', kind: 'cash' },
        { account: 'safe', name: 'Сейф', kind: 'safe' },
      ];
      for (const m of methods) {
        if (m.kind === 'deposit' || m.kind === 'bonus' || m.kind === 'cash') continue;
        accounts.push({ account: String(m.id), name: String(m.name), kind: String(m.kind) });
      }

      const { data: rows } = await supabase.from('crm_cash_opening')
        .select('id, account, as_of, amount, set_by, updated_at')
        .eq('branch_id', branchId)
        .order('as_of', { ascending: false });

      const result = (rows ?? []).map((r: unknown) => {
        const row = r as Row;
        const acct = accounts.find(a => a.account === row.account);
        return { ...row, name: acct?.name ?? String(row.account) };
      });

      res.json({ accounts, rows: result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── PUT /opening ───────────────────────────────────────────────────────────

  r.put('/kviz/api/cash-reports/opening', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'reports.cash_opening', 'edit')) {
      res.status(403).json({ error: 'Нет прав «Изменить начальные остатки»' }); return;
    }
    if (!await checkSql166(res)) return;

    const branchId = getActiveBranchId(session);
    const b = req.body as Row;

    if (!b.account || !b.as_of || b.amount === undefined) {
      res.status(400).json({ error: 'Укажите account, as_of и amount' }); return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.as_of))) {
      res.status(400).json({ error: 'as_of должен быть YYYY-MM-DD' }); return;
    }

    try {
      const { data, error } = await supabase.from('crm_cash_opening').upsert({
        branch_id:  branchId,
        account:    String(b.account),
        as_of:      String(b.as_of),
        amount:     Number(b.amount),
        set_by:     session.display_name,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'branch_id,account,as_of' }).select().single();

      if (error) { res.status(500).json({ error: error.message }); return; }
      _sql187 = null; // reset cache in case SQL-187 was just run
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
