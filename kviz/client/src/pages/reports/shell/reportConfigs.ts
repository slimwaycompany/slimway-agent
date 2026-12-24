export type FilterOp = 'eq' | 'in' | 'not_in' | 'contains';
export type GroupField = 'city' | 'branch' | 'account' | 'warehouse' | 'day' | 'doc' | 'product';
export type PeriodType = 'range' | 'at';
export type ColType = 'text' | 'money' | 'number' | 'date' | 'time';

export interface FilterDef {
  field: string;
  label: string;
  /** Type of value picker */
  kind: 'city' | 'branch' | 'account' | 'warehouse' | 'product' | 'kind' | 'status' | 'staff' | 'client' | 'search' | 'boolean';
  ops: FilterOp[];
  defaultOp?: FilterOp;
}

export interface GroupDef {
  field: GroupField;
  label: string;
}

export interface ColDef {
  key: string;
  label: string;
  type: ColType;
  align?: 'right' | 'left' | 'center';
  sum?: boolean; // show sum in group totals
}

export interface ReportConfig {
  id: string;
  label: string;
  /** Permission key to view this report */
  perm: string;
  periodType: PeriodType;
  hasTime?: boolean; // for 'at' period — include time picker
  filters: FilterDef[];
  groups: GroupDef[];
  defaultGroup: GroupField[];
  columns: ColDef[];
  hasDetail?: boolean; // supports "Показывать документы" toggle
}

const CITY_FILTER: FilterDef   = { field: 'city',   label: 'Город',         kind: 'city',    ops: ['eq', 'in', 'not_in'] };
const BRANCH_FILTER: FilterDef = { field: 'branch', label: 'Филиал',        kind: 'branch',  ops: ['eq', 'in', 'not_in'] };
const ACCOUNT_FILTER: FilterDef = { field: 'account', label: 'Касса/счёт', kind: 'account', ops: ['eq', 'in', 'not_in'] };
const WAREHOUSE_FILTER: FilterDef = { field: 'warehouse', label: 'Склад',  kind: 'warehouse', ops: ['eq', 'in', 'not_in'] };

const MONEY_COLS = (opening = true): ColDef[] => [
  ...(opening ? [{ key: 'opening', label: 'Нач. остаток', type: 'money' as ColType, align: 'right' as const, sum: true }] : []),
  { key: 'income',  label: 'Приход',      type: 'money', align: 'right', sum: true },
  { key: 'expense', label: 'Расход',      type: 'money', align: 'right', sum: true },
  { key: 'closing', label: 'Кон. остаток', type: 'money', align: 'right', sum: true },
];

export const REPORT_CONFIGS: ReportConfig[] = [
  {
    id: 'cash_statement',
    label: 'Ведомость по кассе',
    perm: 'reports.cash_statement',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER, ACCOUNT_FILTER],
    groups: [
      { field: 'city',    label: 'Город' },
      { field: 'branch',  label: 'Филиал' },
      { field: 'account', label: 'Касса/счёт' },
      { field: 'doc',     label: 'Документ' },
    ],
    defaultGroup: ['city', 'branch', 'account', 'doc'],
    hasDetail: true,
    columns: [
      { key: 'name',    label: 'Наименование', type: 'text' },
      ...MONEY_COLS(),
      { key: 'balance', label: 'Остаток', type: 'money', align: 'right' },
    ],
  },
  {
    id: 'cash_flow',
    label: 'Движение ДС',
    perm: 'reports.cash_flow',
    periodType: 'range',
    filters: [
      CITY_FILTER, BRANCH_FILTER, ACCOUNT_FILTER,
      { field: 'kind', label: 'Вид операции', kind: 'kind', ops: ['eq', 'in', 'not_in'] },
      { field: 'search', label: 'Поиск', kind: 'search', ops: ['contains'] },
    ],
    groups: [
      { field: 'account', label: 'Касса/счёт' },
    ],
    defaultGroup: ['account'],
    hasDetail: true,
    columns: [
      { key: 'ts',      label: 'Дата и время', type: 'time' },
      { key: 'name',    label: 'Документ',     type: 'text' },
      { key: 'client',  label: 'Клиент',       type: 'text' },
      { key: 'income',  label: 'Приход',  type: 'money', align: 'right', sum: true },
      { key: 'expense', label: 'Расход',  type: 'money', align: 'right', sum: true },
      { key: 'balance', label: 'Остаток', type: 'money', align: 'right' },
    ],
  },
  {
    id: 'sales',
    label: 'Продажи',
    perm: 'reports.sales',
    periodType: 'range',
    filters: [
      CITY_FILTER, BRANCH_FILTER, ACCOUNT_FILTER,
      { field: 'cashier',  label: 'Кассир',   kind: 'staff', ops: ['eq', 'in', 'not_in'] },
      { field: 'manager',  label: 'Менеджер', kind: 'staff', ops: ['eq', 'in', 'not_in'] },
    ],
    groups: [
      { field: 'city',   label: 'Город' },
      { field: 'branch', label: 'Филиал' },
      { field: 'doc',    label: 'Документ' },
    ],
    defaultGroup: ['city', 'branch', 'doc'],
    hasDetail: true,
    columns: [
      { key: 'number',     label: '№',           type: 'text' },
      { key: 'ts',         label: 'Дата и время', type: 'time' },
      { key: 'client',     label: 'Клиент',       type: 'text' },
      { key: 'items',      label: 'Состав',       type: 'text' },
      { key: 'manager',    label: 'Продавец',     type: 'text' },
      { key: 'cashier',    label: 'Кассир',       type: 'text' },
      { key: 'branch',     label: 'Филиал',       type: 'text' },
      { key: 'pay_method', label: 'Способ оплаты', type: 'text' },
      { key: 'total',      label: 'Сумма',        type: 'money', align: 'right', sum: true },
      { key: 'paid',       label: 'Оплачено',     type: 'money', align: 'right', sum: true },
      { key: 'debt',       label: 'Долг',         type: 'money', align: 'right', sum: true },
      { key: 'status',     label: 'Статус',       type: 'text' },
    ],
  },
  {
    id: 'refunds',
    label: 'Возвраты',
    perm: 'reports.refunds',
    periodType: 'range',
    filters: [
      CITY_FILTER, BRANCH_FILTER,
      { field: 'status', label: 'Статус',     kind: 'status', ops: ['eq', 'in', 'not_in'] },
      { field: 'staff',  label: 'Сотрудник',  kind: 'staff',  ops: ['eq', 'in', 'not_in'] },
      { field: 'client', label: 'Клиент',     kind: 'client', ops: ['eq', 'in', 'not_in', 'contains'] },
    ],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    hasDetail: true,
    columns: [
      { key: 'ts',       label: 'Дата',         type: 'date' },
      { key: 'client',   label: 'Клиент',       type: 'text' },
      { key: 'sale_no',  label: 'Продажа №',    type: 'text' },
      { key: 'paid',     label: 'Сумма прод.',  type: 'money', align: 'right', sum: true },
      { key: 'proposed', label: 'Предложено',   type: 'money', align: 'right', sum: true },
      { key: 'returned', label: 'Возвращено',   type: 'money', align: 'right', sum: true },
      { key: 'payment',  label: 'Способ',       type: 'text' },
      { key: 'reason',   label: 'Причина',      type: 'text' },
      { key: 'author',   label: 'Оформил',      type: 'text' },
      { key: 'status',   label: 'Статус',       type: 'text' },
    ],
  },
  {
    id: 'prepayments',
    label: 'Предоплаты',
    perm: 'reports.prepayments',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    hasDetail: true,
    columns: [
      { key: 'ts',      label: 'Дата',      type: 'date' },
      { key: 'client',  label: 'Клиент',    type: 'text' },
      { key: 'product', label: 'Абонемент', type: 'text' },
      { key: 'total',   label: 'Цена',      type: 'money', align: 'right', sum: true },
      { key: 'paid',    label: 'Оплачено',  type: 'money', align: 'right', sum: true },
      { key: 'debt',    label: 'Долг',      type: 'money', align: 'right', sum: true },
      { key: 'blocked', label: 'Заблок.',   type: 'text' },
    ],
  },
  {
    id: 'installments',
    label: 'Рассрочки',
    perm: 'reports.installments',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    hasDetail: true,
    columns: [
      { key: 'ts',       label: 'Дата',       type: 'date' },
      { key: 'client',   label: 'Клиент',     type: 'text' },
      { key: 'product',  label: 'Абонемент',  type: 'text' },
      { key: 'total',    label: 'Сумма',      type: 'money', align: 'right', sum: true },
      { key: 'paid',     label: 'Оплачено',   type: 'money', align: 'right', sum: true },
      { key: 'left',     label: 'Осталось',   type: 'money', align: 'right', sum: true },
      { key: 'next_at',  label: 'Плат. платёж', type: 'date' },
      { key: 'overdue',  label: 'Просрочка',  type: 'number', align: 'right' },
      { key: 'blocked',  label: 'Заблок.',    type: 'text' },
    ],
  },
  {
    id: 'rko',
    label: 'РКО',
    perm: 'finance.rko',
    periodType: 'range',
    filters: [
      CITY_FILTER, BRANCH_FILTER,
      { field: 'status',       label: 'Статус',  kind: 'status',      ops: ['eq', 'in', 'not_in'] },
      { field: 'expense_item', label: 'Статья',  kind: 'kind',        ops: ['eq', 'in', 'not_in'] },
    ],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    hasDetail: true,
    columns: [
      { key: 'ts',     label: 'Дата',    type: 'date' },
      { key: 'number', label: '№',       type: 'text' },
      { key: 'basis',  label: 'Основание', type: 'text' },
      { key: 'amount', label: 'Сумма',   type: 'money', align: 'right', sum: true },
      { key: 'status', label: 'Статус',  type: 'text' },
      { key: 'author', label: 'Автор',   type: 'text' },
    ],
  },
  {
    id: 'pko',
    label: 'ПКО',
    perm: 'finance.pko',
    periodType: 'range',
    filters: [
      CITY_FILTER, BRANCH_FILTER,
      { field: 'status',       label: 'Статус', kind: 'status', ops: ['eq', 'in', 'not_in'] },
      { field: 'expense_item', label: 'Статья', kind: 'kind',   ops: ['eq', 'in', 'not_in'] },
    ],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    hasDetail: true,
    columns: [
      { key: 'ts',     label: 'Дата',      type: 'date' },
      { key: 'number', label: '№',         type: 'text' },
      { key: 'basis',  label: 'Основание', type: 'text' },
      { key: 'amount', label: 'Сумма',     type: 'money', align: 'right', sum: true },
      { key: 'status', label: 'Статус',    type: 'text' },
      { key: 'author', label: 'Автор',     type: 'text' },
    ],
  },
  {
    id: 'stock',
    label: 'Остатки товаров',
    perm: 'reports.stock',
    periodType: 'at',
    hasTime: true,
    filters: [
      CITY_FILTER, BRANCH_FILTER, WAREHOUSE_FILTER,
      { field: 'product',   label: 'Номенклатура', kind: 'product', ops: ['eq', 'in', 'not_in', 'contains'] },
      { field: 'show_zero', label: 'Нулевые остатки', kind: 'boolean', ops: ['eq'] },
    ],
    groups: [
      { field: 'branch',    label: 'Филиал' },
      { field: 'warehouse', label: 'Склад' },
      { field: 'product',   label: 'Товар' },
    ],
    defaultGroup: ['branch', 'product'],
    columns: [
      { key: 'product',   label: 'Товар',     type: 'text' },
      { key: 'barcode',   label: 'Штрих-код', type: 'text' },
      { key: 'qty',       label: 'Кол-во',    type: 'number', align: 'right', sum: true },
      { key: 'cost',      label: 'Закуп',     type: 'money',  align: 'right', sum: true },
      { key: 'cost_sum',  label: 'Сумма закупа', type: 'money', align: 'right', sum: true },
      { key: 'price',     label: 'Розница',   type: 'money',  align: 'right' },
    ],
  },
  {
    id: 'sklad_moves',
    label: 'Движение товаров',
    perm: 'reports.sklad_moves',
    periodType: 'range',
    filters: [
      CITY_FILTER, BRANCH_FILTER, WAREHOUSE_FILTER,
      { field: 'kind',    label: 'Вид документа', kind: 'kind',    ops: ['eq', 'in', 'not_in'] },
      { field: 'product', label: 'Номенклатура',  kind: 'product', ops: ['eq', 'in', 'not_in', 'contains'] },
    ],
    groups: [
      { field: 'branch',    label: 'Филиал' },
      { field: 'warehouse', label: 'Склад' },
      { field: 'doc',       label: 'Документ' },
    ],
    defaultGroup: ['branch', 'warehouse', 'doc'],
    hasDetail: true,
    columns: [
      { key: 'ts',       label: 'Дата',      type: 'date' },
      { key: 'kind',     label: 'Вид',       type: 'text' },
      { key: 'number',   label: '№',         type: 'text' },
      { key: 'product',  label: 'Товар',     type: 'text' },
      { key: 'from',     label: 'Откуда',    type: 'text' },
      { key: 'to',       label: 'Куда',      type: 'text' },
      { key: 'qty_in',   label: 'Пришло',    type: 'number', align: 'right', sum: true },
      { key: 'qty_out',  label: 'Ушло',      type: 'number', align: 'right', sum: true },
      { key: 'amount',   label: 'Сумма',     type: 'money',  align: 'right', sum: true },
      { key: 'status',   label: 'Статус',    type: 'text' },
    ],
  },
  {
    id: 'bp_z_report',
    label: 'Z-отчёты',
    perm: 'reports.bp_z_report',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    columns: [
      { key: 'ts',          label: 'Дата',         type: 'date' },
      { key: 'no',          label: '№',            type: 'text' },
      { key: 'subject',     label: 'Сотрудник',    type: 'text' },
      { key: 'stage',       label: 'Статус',       type: 'text' },
      { key: 'amount',      label: 'Сумма',        type: 'money', align: 'right', sum: true },
      { key: 'discrepancy', label: 'Расхождение',  type: 'text' },
    ],
  },
  {
    id: 'bp_shift_accept',
    label: 'Приём смены',
    perm: 'reports.bp_shift_accept',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    columns: [
      { key: 'ts',          label: 'Дата',        type: 'date' },
      { key: 'no',          label: '№',           type: 'text' },
      { key: 'subject',     label: 'Сотрудник',   type: 'text' },
      { key: 'stage',       label: 'Статус',      type: 'text' },
      { key: 'amount',      label: 'Сумма',       type: 'money', align: 'right', sum: true },
      { key: 'discrepancy', label: 'Расхождение', type: 'text' },
    ],
  },
  {
    id: 'bp_expense',
    label: 'ЗРС',
    perm: 'reports.bp_expense',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER],
    groups: [{ field: 'branch', label: 'Филиал' }],
    defaultGroup: ['branch'],
    columns: [
      { key: 'ts',          label: 'Дата',        type: 'date' },
      { key: 'no',          label: '№',           type: 'text' },
      { key: 'subject',     label: 'Автор',       type: 'text' },
      { key: 'stage',       label: 'Статус',      type: 'text' },
      { key: 'amount',      label: 'Сумма',       type: 'money', align: 'right', sum: true },
      { key: 'expense_item', label: 'Статья',     type: 'text' },
      { key: 'pay_kind',    label: 'Вид оплаты',  type: 'text' },
    ],
  },
  {
    id: 'branch_compare',
    label: 'Сравнение филиалов',
    perm: 'reports.branch_compare',
    periodType: 'range',
    filters: [CITY_FILTER, BRANCH_FILTER],
    groups: [{ field: 'city', label: 'Город' }],
    defaultGroup: ['city'],
    columns: [
      { key: 'name',      label: 'Филиал',         type: 'text' },
      { key: 'revenue',   label: 'Выручка',        type: 'money', align: 'right', sum: true },
      { key: 'sales',     label: 'Продажи, шт',   type: 'number', align: 'right', sum: true },
      { key: 'attended',  label: 'Посещения',      type: 'number', align: 'right', sum: true },
      { key: 'new_clients', label: 'Новые клиенты', type: 'number', align: 'right', sum: true },
    ],
  },
];

export const CONFIG_BY_ID: Record<string, ReportConfig> = Object.fromEntries(
  REPORT_CONFIGS.map(c => [c.id, c]),
);

/** Relative period keys that expand to date ranges at render time */
export type RelativePeriod = 'today' | 'yesterday' | 'week' | 'month' | 'prev_month';

export function expandRelativePeriod(key: RelativePeriod): { from: string; to: string } {
  const yek5 = () => {
    const d = new Date(Date.now() + 5 * 3600_000);
    return d.toISOString().slice(0, 10);
  };
  const today = yek5();
  const pad = (n: number) => String(n).padStart(2, '0');

  switch (key) {
    case 'today':     return { from: today, to: today };
    case 'yesterday': {
      const d = new Date(today + 'T00:00:00Z');
      d.setDate(d.getDate() - 1);
      const y = d.toISOString().slice(0, 10);
      return { from: y, to: y };
    }
    case 'week': {
      const d = new Date(today + 'T00:00:00Z');
      const mon = new Date(d); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      return { from: mon.toISOString().slice(0, 10), to: today };
    }
    case 'month': {
      return { from: today.slice(0, 7) + '-01', to: today };
    }
    case 'prev_month': {
      const d = new Date(today.slice(0, 7) + '-01T00:00:00Z');
      d.setMonth(d.getMonth() - 1);
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth() + 1;
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}` };
    }
  }
}
