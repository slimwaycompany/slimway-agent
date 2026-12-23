import { supabase } from '../db/supabase';
import { ExtendedSession, accessFilter, isV3User } from '../http/auth';
import { getAllowedBranches } from './branch';

export type FilterOp = 'eq' | 'in' | 'not_in' | 'contains';

export interface FilterItem {
  field: string;
  op: FilterOp;
  values: string[];
}

export interface ReportPeriod {
  from?: string; // YYYY-MM-DD
  to?: string;   // YYYY-MM-DD
  at?: string;   // YYYY-MM-DD (for stock)
  time?: string; // HH:MM (for stock)
}

export interface ReportSettings {
  period?: ReportPeriod;
  filters?: FilterItem[];
  group?: string[];
  detail?: boolean;
  sort?: string;
}

// Map report key → perm key for scope resolution
export const REPORT_PERM: Record<string, string> = {
  cash_statement:  'reports.cash_statement',
  cash_flow:       'reports.cash_flow',
  sales:           'reports.sales',
  refunds:         'reports.refunds',
  prepayments:     'reports.prepayments',
  installments:    'reports.installments',
  rko:             'finance.rko',
  pko:             'finance.pko',
  bp_z_report:     'reports.bp_z_report',
  bp_checkin:      'reports.bp_checkin',
  bp_shift_accept: 'reports.bp_shift_accept',
  bp_expense:      'reports.bp_expense',
  stock:           'reports.stock',
  sklad_moves:     'reports.sklad_moves',
  branch_compare:  'reports.branch_compare',
};

// Reports where 'own' scope doesn't make sense — require branch+ scope
const BRANCH_SCOPE_REQUIRED = new Set([
  'cash_statement', 'cash_flow', 'stock', 'sklad_moves',
]);

// Fields allowed per report (additional validation)
export const REPORT_ALLOWED_FIELDS: Record<string, string[]> = {
  cash_statement:  ['city', 'branch', 'account'],
  cash_flow:       ['city', 'branch', 'account', 'kind'],
  sales:           ['city', 'branch', 'account', 'cashier', 'manager'],
  refunds:         ['city', 'branch', 'status', 'staff', 'client'],
  prepayments:     ['city', 'branch'],
  installments:    ['city', 'branch'],
  rko:             ['city', 'branch', 'status', 'expense_item'],
  pko:             ['city', 'branch', 'status', 'expense_item'],
  bp_z_report:     ['city', 'branch'],
  bp_checkin:      ['city', 'branch'],
  bp_shift_accept: ['city', 'branch'],
  bp_expense:      ['city', 'branch'],
  stock:           ['city', 'branch', 'warehouse', 'product', 'show_zero'],
  sklad_moves:     ['city', 'branch', 'warehouse', 'kind', 'product'],
  branch_compare:  ['city', 'branch'],
};

interface BranchRow { id: string; name: string; city_id: string | null; city: string | null }

type ResolveResult =
  | { branches: string[] | 'all'; error?: undefined }
  | { branches: null; error: string; status: 400 | 403 };

/** Resolve the allowed branch list for a report request.
 *  Returns 403 if a requested branch is outside scope, 400 if settings are invalid. */
export async function resolveBranches(
  session: ExtendedSession,
  report: string,
  settings: ReportSettings,
): Promise<ResolveResult> {
  // Validate fields
  const allowedFields = REPORT_ALLOWED_FIELDS[report];
  if (allowedFields && settings.filters) {
    for (const f of settings.filters) {
      if (!allowedFields.includes(f.field)) {
        return { branches: null, error: `Поле «${f.field}» не поддерживается в этом отчёте`, status: 400 };
      }
      if (f.values.length > 200) {
        return { branches: null, error: 'Слишком много значений в условии (максимум 200)', status: 400 };
      }
    }
  }

  // Determine session-level branch scope
  let sessionBranches: string[] | 'all';

  if (session.role === 'admin') {
    sessionBranches = 'all';
  } else if (isV3User(session)) {
    const item = REPORT_PERM[report] ?? report;
    const f = accessFilter(session, item, 'view');
    if ('all' in f) {
      sessionBranches = 'all';
    } else if (f.branchIds.length === 0) {
      return { branches: [], error: undefined };
    } else if (f.ownerIds !== null && BRANCH_SCOPE_REQUIRED.has(report)) {
      return { branches: null, error: 'Отчёт доступен с охватом «Филиал» и выше', status: 403 };
    } else {
      sessionBranches = f.branchIds;
    }
  } else {
    sessionBranches = getAllowedBranches(session);
  }

  // Apply city/branch filters from settings
  const cityFilter  = settings.filters?.find(f => f.field === 'city');
  const branchFilter = settings.filters?.find(f => f.field === 'branch');

  if (!cityFilter && !branchFilter) {
    return { branches: sessionBranches, error: undefined };
  }

  // Load active branches with city info
  const { data: allBranches, error: brErr } = await supabase.from('crm_branches')
    .select('id, name, city_id, city').eq('is_active', true);
  if (brErr) throw new Error(brErr.message);

  let filtered = (allBranches ?? []) as BranchRow[];

  if (cityFilter && cityFilter.values.length > 0) {
    const vals = cityFilter.values.map(v => v.toLowerCase());
    if (cityFilter.op === 'eq' || cityFilter.op === 'in') {
      filtered = filtered.filter(b =>
        (b.city_id != null && vals.includes(String(b.city_id).toLowerCase())) ||
        (b.city != null && vals.includes(b.city.toLowerCase())));
    } else if (cityFilter.op === 'not_in') {
      filtered = filtered.filter(b =>
        !(b.city_id != null && vals.includes(String(b.city_id).toLowerCase())) &&
        !(b.city != null && vals.includes(b.city.toLowerCase())));
    }
  }

  if (branchFilter && branchFilter.values.length > 0) {
    const vals = branchFilter.values.map(v => v.toLowerCase());
    if (branchFilter.op === 'eq' || branchFilter.op === 'in') {
      filtered = filtered.filter(b =>
        vals.includes(b.id.toLowerCase()) || (b.name && vals.includes(b.name.toLowerCase())));
    } else if (branchFilter.op === 'not_in') {
      filtered = filtered.filter(b =>
        !vals.includes(b.id.toLowerCase()) && (!b.name || !vals.includes(b.name.toLowerCase())));
    }
  }

  const requestedIds = new Set(filtered.map(b => b.id));

  if (sessionBranches === 'all') {
    return { branches: [...requestedIds], error: undefined };
  }

  // Check for out-of-scope branches
  const outOfScope = [...requestedIds].filter(id => !(sessionBranches as string[]).includes(id));
  if (outOfScope.length > 0) {
    return { branches: null, error: 'Нет доступа к запрошенным филиалам', status: 403 };
  }

  const result = [...requestedIds].filter(id => (sessionBranches as string[]).includes(id));
  return { branches: result, error: undefined };
}

/** Parse and validate the `s` query param (JSON-encoded ReportSettings).
 *  Returns parsed settings or an error object with status 400. */
export function parseReportSettings(sParam: string | undefined, report: string): ReportSettings | { error: string; status: 400 } {
  if (!sParam) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(sParam); }
  catch { return { error: 'Неверный JSON в параметре s', status: 400 }; }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { error: 'Неверный формат параметра s', status: 400 };
  }
  const obj = parsed as Record<string, unknown>;
  const settings: ReportSettings = {};
  if (obj.period !== undefined) settings.period = obj.period as ReportPeriod;
  if (Array.isArray(obj.filters)) settings.filters = obj.filters as FilterItem[];
  if (Array.isArray(obj.group))   settings.group   = obj.group as string[];
  if (obj.detail !== undefined)   settings.detail  = Boolean(obj.detail);

  const allowedFields = REPORT_ALLOWED_FIELDS[report];
  if (allowedFields && settings.filters) {
    for (const f of settings.filters) {
      if (!allowedFields.includes(f.field)) {
        return { error: `Поле «${f.field}» не поддерживается в этом отчёте`, status: 400 };
      }
      if (!Array.isArray(f.values) || f.values.length > 200) {
        return { error: 'Слишком много значений в условии (максимум 200)', status: 400 };
      }
    }
  }
  return settings;
}

/** Validate and parse period from request query. Returns null if invalid. */
export function parsePeriod(
  from: string, to: string,
): { from: string; to: string } | null {
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRe.test(from) || !dateRe.test(to)) return null;
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (ms < 0 || ms > 366 * 86400_000) return null;
  return { from, to };
}
