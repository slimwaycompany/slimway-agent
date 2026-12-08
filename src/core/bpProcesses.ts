export type BpProcess = 'checkin' | 'z_report' | 'shift_accept' | 'expense' | 'client_statement';
export type BpStage =
  | 'new' | 'review' | 'rework' | 'success'
  | 'considering' | 'approved' | 'wait_docs' | 'clarify'
  | 'in_work' | 'rejected';

export interface BpTransition {
  to: BpStage;
  who: 'author' | 'approver';
  requireComment?: boolean;
  requireFile?: boolean; // must have ≥1 file attached after last approved
  requireResult?: boolean; // must supply result = 'even' | 'uneven' (z_report, shift_accept → success)
}

export interface BpStageConfig {
  key: BpStage;
  label: string;
  color: string;
}

export interface BpProcessConfig {
  key: BpProcess;
  label: string;
  basePerm: string;
  approvePerm: string;
  stages: BpStageConfig[];
  transitions: Partial<Record<BpStage, BpTransition[]>>;
  terminalStages: BpStage[];
  defaultPeriod: 'today' | 'week' | 'month';
}

export const BP_STAGE_COLORS: Record<BpStage, string> = {
  new:         '#02BDB6',
  review:      '#263CD9',
  rework:      '#F59E0B',
  success:     '#10B981',
  considering: '#8B5CF6',
  approved:    '#3B82F6',
  wait_docs:   '#F97316',
  clarify:     '#EC4899',
  in_work:     '#6366F1',
  rejected:    '#EF4444',
};

export const BP_STAGE_LABELS: Record<BpStage, string> = {
  new:         'Новые',
  review:      'На проверке',
  rework:      'На доработке',
  success:     'Успех',
  considering: 'На рассмотрении',
  approved:    'Одобрено',
  wait_docs:   'Ждёт закрывашку',
  clarify:     'Выяснение',
  in_work:     'В работе',
  rejected:    'Отказ',
};

export const BP_PROCESSES: BpProcessConfig[] = [
  {
    key: 'checkin',
    label: 'Отметка на смене',
    basePerm: 'bp.checkin',
    approvePerm: 'bp.checkin_approve',
    stages: [
      { key: 'new',     label: 'Новые',       color: BP_STAGE_COLORS.new },
      { key: 'review',  label: 'На проверке', color: BP_STAGE_COLORS.review },
      { key: 'success', label: 'Успех',       color: BP_STAGE_COLORS.success },
    ],
    transitions: {
      new:    [{ to: 'review', who: 'approver' }, { to: 'success', who: 'approver' }],
      review: [{ to: 'success', who: 'approver' }],
    },
    terminalStages: ['success'],
    defaultPeriod: 'today',
  },
  {
    key: 'z_report',
    label: 'Закрытие смены (Z-отчёт)',
    basePerm: 'bp.z_report',
    approvePerm: 'bp.z_report_approve',
    stages: [
      { key: 'new',    label: 'Новые',         color: BP_STAGE_COLORS.new },
      { key: 'review', label: 'На проверке',   color: BP_STAGE_COLORS.review },
      { key: 'rework', label: 'На доработке',  color: BP_STAGE_COLORS.rework },
      { key: 'success',label: 'Успех',         color: BP_STAGE_COLORS.success },
    ],
    transitions: {
      new:    [{ to: 'review', who: 'author' }],
      review: [{ to: 'success', who: 'approver', requireResult: true }, { to: 'rework', who: 'approver', requireComment: true }],
      rework: [{ to: 'review', who: 'author' }],
    },
    terminalStages: ['success'],
    defaultPeriod: 'week',
  },
  {
    key: 'shift_accept',
    label: 'Приём смены',
    basePerm: 'bp.shift_accept',
    approvePerm: 'bp.shift_accept_approve',
    stages: [
      { key: 'new',    label: 'Новые',        color: BP_STAGE_COLORS.new },
      { key: 'review', label: 'На проверке',  color: BP_STAGE_COLORS.review },
      { key: 'rework', label: 'На доработке', color: BP_STAGE_COLORS.rework },
      { key: 'success',label: 'Успех',        color: BP_STAGE_COLORS.success },
    ],
    transitions: {
      new:    [{ to: 'review', who: 'author' }],
      review: [{ to: 'success', who: 'approver', requireResult: true }, { to: 'rework', who: 'approver', requireComment: true }],
      rework: [{ to: 'review', who: 'author' }],
    },
    terminalStages: ['success'],
    defaultPeriod: 'week',
  },
  {
    key: 'expense',
    label: 'ЗРС — заявка на расход',
    basePerm: 'bp.expense',
    approvePerm: 'bp.expense_approve',
    stages: [
      { key: 'new',         label: 'Новая заявка',      color: BP_STAGE_COLORS.new },
      { key: 'considering', label: 'На рассмотрении',   color: BP_STAGE_COLORS.considering },
      { key: 'approved',    label: 'Одобрено',          color: BP_STAGE_COLORS.approved },
      { key: 'wait_docs',   label: 'Ждёт закрывашку',   color: BP_STAGE_COLORS.wait_docs },
      { key: 'review',      label: 'На проверке',       color: BP_STAGE_COLORS.review },
      { key: 'clarify',     label: 'Выяснение',         color: BP_STAGE_COLORS.clarify },
      { key: 'success',     label: 'Успех',             color: BP_STAGE_COLORS.success },
      { key: 'rejected',    label: 'Отказ',             color: BP_STAGE_COLORS.rejected },
    ],
    transitions: {
      new:        [{ to: 'considering', who: 'approver' }],
      considering:[{ to: 'approved', who: 'approver' }, { to: 'rejected', who: 'approver', requireComment: true }],
      approved:   [{ to: 'wait_docs', who: 'author' }],
      wait_docs:  [{ to: 'review', who: 'author', requireFile: true }],
      review:     [{ to: 'success', who: 'approver' }, { to: 'clarify', who: 'approver', requireComment: true }],
      clarify:    [{ to: 'review', who: 'author' }],
    },
    terminalStages: ['success', 'rejected'],
    defaultPeriod: 'month',
  },
  {
    key: 'client_statement',
    label: 'Заявление от клиента',
    basePerm: 'bp.client_statement',
    approvePerm: 'bp.client_statement_approve',
    stages: [
      { key: 'new',      label: 'Новые',    color: BP_STAGE_COLORS.new },
      { key: 'in_work',  label: 'В работе', color: BP_STAGE_COLORS.in_work },
      { key: 'success',  label: 'Успех',    color: BP_STAGE_COLORS.success },
      { key: 'rejected', label: 'Отказ',    color: BP_STAGE_COLORS.rejected },
    ],
    transitions: {
      new:     [{ to: 'in_work', who: 'approver' }],
      in_work: [
        { to: 'success',  who: 'approver', requireComment: true },
        { to: 'rejected', who: 'approver', requireComment: true },
      ],
    },
    terminalStages: ['success', 'rejected'],
    defaultPeriod: 'month',
  },
];

export const BP_PROCESS_MAP = new Map<BpProcess, BpProcessConfig>(
  BP_PROCESSES.map(p => [p.key, p])
);

export const DENOMINATIONS = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];
