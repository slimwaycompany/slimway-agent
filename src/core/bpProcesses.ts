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

/** What a "worker" may do on a given process+stage.
 *  editableFields: top-level columns or 'data.<key>'.
 *  canFilesAdd: workers may add files.
 *  approverFilesAdd: approvers may add files even when workers cannot. */
export type StagePerm = {
  editableFields: string[];
  canFilesAdd: boolean;
  approverFilesAdd?: boolean;
};

export const BP_STAGE_EDITABLE: Partial<Record<string, StagePerm>> = {
  'z_report.new':              { editableFields: ['data.comment'], canFilesAdd: true },
  'z_report.rework':           { editableFields: ['data.comment'], canFilesAdd: true },
  'z_report.review':           { editableFields: [], canFilesAdd: false, approverFilesAdd: true },
  'shift_accept.new':          { editableFields: ['data.denominations', 'data.comment'], canFilesAdd: true },
  'shift_accept.rework':       { editableFields: ['data.denominations', 'data.comment'], canFilesAdd: true },
  'shift_accept.review':       { editableFields: [], canFilesAdd: false, approverFilesAdd: true },
  'expense.new':               { editableFields: ['amount', 'subject_user_id', 'subject_name', 'title', 'data.purpose', 'data.expense_item_id', 'data.pay_kind', 'data.note'], canFilesAdd: true },
  'expense.wait_docs':         { editableFields: ['data.note'], canFilesAdd: true },
  'expense.clarify':           { editableFields: ['data.note'], canFilesAdd: true },
  'expense.considering':       { editableFields: [], canFilesAdd: false, approverFilesAdd: true },
  'expense.approved':          { editableFields: [], canFilesAdd: false, approverFilesAdd: true },
  'expense.review':            { editableFields: [], canFilesAdd: false, approverFilesAdd: true },
  'client_statement.new':      { editableFields: ['data.note', 'data.freeze_from', 'data.freeze_days'], canFilesAdd: true },
  'client_statement.in_work':  { editableFields: ['data.note'], canFilesAdd: true },
};

const STATEMENT_PREFIXES: Record<string, string> = {
  'Возврат средств': 'Возврат',
  'Перенос занятий': 'Передача',
  'Заморозка': 'Заморозка',
  'Жалоба': 'Жалоба',
  'Другое': 'Другое',
};

export function bpFileName(params: {
  process: string;
  cardDate: string;       // YYYY-MM-DD
  subjectName?: string;
  statementType?: string;
  clientName?: string;
  branchCode: string;
  ext: string;
  existingNames: string[];
  kind?: string;          // for z_report: 'z' | 'terminal'
}): string {
  const { process, cardDate, subjectName, statementType, clientName, branchCode, ext, existingNames, kind } = params;
  if (process === 'expense') return ''; // ЗРС keeps original name

  const [yyyy, mm, dd] = cardDate.split('-');
  const dateStr = `${dd}.${mm}.${yyyy}`;
  let prefix: string;

  if (process === 'checkin') {
    prefix = `Отметка_${(subjectName ?? '').trim().replace(/\s+/g, '_')}_${branchCode}_${dateStr}`;
  } else if (process === 'z_report') {
    prefix = kind === 'terminal' ? `Терминал_${branchCode}_${dateStr}` : `Z_${branchCode}_${dateStr}`;
  } else if (process === 'shift_accept') {
    prefix = `Приём_${branchCode}_${dateStr}`;
  } else if (process === 'client_statement') {
    const p = statementType ? (STATEMENT_PREFIXES[statementType] ?? 'Другое') : 'Другое';
    prefix = `${p}_${branchCode}_${dateStr}`;
    if (clientName) {
      prefix += `_${clientName.trim().split(/\s+/).slice(0, 2).join('_')}`;
    }
  } else {
    return '';
  }

  prefix = prefix.replace(/\s+/g, '_').replace(/[/\\:*?"<>|]/g, '');
  const lo = ext.toLowerCase();
  const base = `${prefix}.${lo}`;
  if (!existingNames.includes(base)) return base;
  for (let n = 2; n <= 99; n++) {
    const c = `${prefix}_${n}.${lo}`;
    if (!existingNames.includes(c)) return c;
  }
  return base;
}
