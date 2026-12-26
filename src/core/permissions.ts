import { KVIZ_TAB_VISIBLE } from './featureFlags';

export type PermLevel = 'view' | 'edit';
export type PermScope = 'own' | 'branch' | 'all';
export interface PermEntry { level: PermLevel; see_all: boolean; scope?: PermScope }

export type PermRowKind = 'row' | 'action';
export interface PermRow {
  key: string;
  label: string;
  kind: PermRowKind;
  hasSeeAll?: boolean;
  parent?: string; // action parent row key
}
export interface PermBlock { key: string; label: string; icon: string; rows: PermRow[]; hidden?: boolean }

export const PERM_CATALOG: PermBlock[] = [
  {
    key: 'manager', label: 'Менеджер', icon: '👔', hidden: true,
    rows: [
      { key: 'manager.tasks',        label: 'Задачи',           kind: 'row', hasSeeAll: true },
      { key: 'manager.shift',        label: 'Отметка на смене', kind: 'row' },
      { key: 'manager.cash_closing', label: 'Закрытие смены',   kind: 'row' },
      { key: 'manager.templates',    label: 'Шаблоны задач',    kind: 'row' },
    ],
  },
  {
    key: 'agent', label: 'Агент', icon: '🐕', hidden: true,
    rows: [
      { key: 'agent.window', label: 'Овчарка', kind: 'row' },
    ],
  },
  {
    key: 'schedule', label: 'Расписание', icon: '📅',
    rows: [
      { key: 'schedule.main',              label: 'Расписание',                      kind: 'row' },
      { key: 'schedule.book',              label: 'Записывать и переносить',          kind: 'action', parent: 'schedule.main' },
      { key: 'schedule.reschedule_future', label: 'Переносить на любой день (без задачи)', kind: 'action', parent: 'schedule.main' },
      { key: 'schedule.reschedule_task',   label: 'Переносить на другой день с задачей', kind: 'action', parent: 'schedule.main' },
      { key: 'schedule.attend',            label: 'Отмечать «Пришёл»',               kind: 'action', parent: 'schedule.main' },
      { key: 'schedule.cancel_early',      label: 'Ранняя отмена',                   kind: 'action', parent: 'schedule.main' },
      { key: 'schedule.noshow_popup_minimize', label: 'Сворачивать окно неявки',      kind: 'action', parent: 'schedule.main' },
    ],
  },
  {
    key: 'clients', label: 'Клиенты', icon: '👥',
    rows: [
      { key: 'clients.list',       label: 'Список и анкета',       kind: 'row' },
      { key: 'clients.phone',      label: 'Видит телефон',         kind: 'action', parent: 'clients.list' },
      { key: 'clients.documents',  label: 'Видит ИИН и документы', kind: 'action', parent: 'clients.list' },
      { key: 'clients.export',     label: 'Выгрузка в Excel',      kind: 'action', parent: 'clients.list' },
      { key: 'clients.delete',     label: 'Удаление клиента',      kind: 'action', parent: 'clients.list' },
      { key: 'clients.plans',      label: 'Абонементы клиента',    kind: 'row' },
      { key: 'clients.sales',      label: 'Продажи клиента',       kind: 'row' },
      { key: 'clients.import',     label: 'Импорт из Fitbase',     kind: 'row' },
      { key: 'clients.log',        label: 'Системный журнал',      kind: 'row' },
      { key: 'clients.dietitian',  label: 'Назначать диетолога',   kind: 'action', parent: 'clients.list' },
      { key: 'clients.anketa',    label: 'Отметить анкету',       kind: 'action', parent: 'clients.list' },
      { key: 'crm.clients_other_branches', label: 'Клиенты других филиалов', kind: 'action', parent: 'clients.list' },
    ],
  },
  {
    key: 'funnel', label: 'Воронка', icon: '📈',
    rows: [
      { key: 'funnel.leads', label: 'Заявки', kind: 'row', hasSeeAll: true },
      { key: 'funnel.lost',  label: 'Показывать «Отказ»', kind: 'row' },
    ],
  },
  {
    key: 'chats', label: 'Чаты', icon: '💬',
    rows: [
      { key: 'chats.main', label: 'Чаты', kind: 'row' },
    ],
  },
  {
    key: 'feed', label: 'Лента', icon: '📰',
    rows: [
      { key: 'feed.main',          label: 'Лента',              kind: 'row' },
      { key: 'feed.moderate',      label: 'Модерация',          kind: 'action', parent: 'feed.main' },
      { key: 'feed.event_create',  label: 'Создавать события',  kind: 'action', parent: 'feed.main' },
    ],
  },
  {
    key: 'ideas', label: 'Идеи', icon: '💡',
    rows: [
      { key: 'ideas.main',   label: 'Идеи',             kind: 'row' },
      { key: 'ideas.manage', label: 'Управление идеями', kind: 'action', parent: 'ideas.main' },
    ],
  },
  {
    key: 'tasks', label: 'Задачи (канбан)', icon: '☑️',
    rows: [
      { key: 'tasks.cards',        label: 'Карточки',                       kind: 'row', hasSeeAll: true },
      { key: 'tasks.cards.delete', label: 'Архивировать/удалять карточки',  kind: 'action', parent: 'tasks.cards' },
      { key: 'tasks.boards',        label: 'Доски',                          kind: 'row' },
      { key: 'tasks.columns',      label: 'Настройки: колонки и метки',     kind: 'row' },
      { key: 'tasks.calendar',     label: 'Вид «Календарь»',                kind: 'row' },
      { key: 'tasks.templates',    label: 'Шаблоны карточек',               kind: 'row' },
      { key: 'tasks.repeat',       label: 'Повторяющиеся задачи',           kind: 'action', parent: 'tasks.cards' },
      { key: 'tasks.archive',      label: 'Архив задач',                    kind: 'row' },
    ],
  },
  {
    key: 'kassa', label: 'Касса', icon: '💰',
    rows: [
      { key: 'kassa.sale',      label: 'Продажи',             kind: 'row' },
      { key: 'kassa.shift',     label: 'Смена',               kind: 'row' },
      { key: 'kassa.refunds',   label: 'Возвраты',            kind: 'row' },
      { key: 'kassa.discounts', label: 'Скидки и смена цены', kind: 'row' },
      { key: 'kassa.bonus',     label: 'Бонусы',              kind: 'row' },
      { key: 'kassa.closings',         label: 'Закрытия смены',                 kind: 'row' },
      { key: 'kassa.refund_negative',  label: 'Разрешать возврат в минус кассы', kind: 'row' },
      { key: 'kassa.sale_prepay',      label: 'Продать с предоплатой',           kind: 'row' },
      { key: 'kassa.sale_installment', label: 'Продать в рассрочку',             kind: 'row' },
      { key: 'kassa.sale_topup',          label: 'Принять доплату / платёж рассрочки', kind: 'row' },
      { key: 'kassa.shift_close_override', label: 'Закрывать смену без проверки',       kind: 'action', parent: 'kassa.shift' },
      { key: 'kassa.safe',                  label: 'Сейф',                               kind: 'row' },
      { key: 'kassa.refund_statement',      label: 'Печать заявления на возврат',        kind: 'row' },
      { key: 'kassa.bonus_rules',           label: 'Кешбэк: настройки и правила',        kind: 'row' },
    ],
  },
  {
    key: 'measure', label: 'Замеры', icon: '📏',
    rows: [
      { key: 'measure.new',          label: 'Новый замер',      kind: 'row' },
      { key: 'measure.delete',       label: 'Удалять замер',    kind: 'action', parent: 'measure.new' },
      { key: 'measure.inbody_import', label: 'Импорт InBody',   kind: 'row' },
      { key: 'measure.client',       label: 'Карточка клиента', kind: 'row' },
    ],
  },
  {
    key: 'bp', label: 'Бизнес-процессы', icon: '🔄',
    rows: [
      { key: 'bp.refunds',                  label: 'Возвраты: создать заявку',      kind: 'row' },
      { key: 'bp.refunds_approve',          label: 'Согласование возвратов',        kind: 'row' },
      { key: 'bp.checkin',                  label: 'Отметка на смене',              kind: 'row' },
      { key: 'bp.checkin_approve',          label: 'Проверка отметок',              kind: 'row' },
      { key: 'bp.z_report',                 label: 'Z-отчёт: сдать смену',          kind: 'row' },
      { key: 'bp.z_report_approve',         label: 'Проверка Z-отчётов',            kind: 'row' },
      { key: 'bp.shift_accept',             label: 'Приём смены',                   kind: 'row' },
      { key: 'bp.shift_accept_approve',     label: 'Проверка приёма смены',         kind: 'row' },
      { key: 'bp.expense',                  label: 'ЗРС — заявка на расход',        kind: 'row' },
      { key: 'bp.expense_approve',          label: 'Согласование ЗРС',              kind: 'row' },
      { key: 'bp.client_statement',         label: 'Заявления клиентов: подать',    kind: 'row' },
      { key: 'bp.client_statement_approve', label: 'Разбор заявлений клиентов',     kind: 'row' },
    ],
  },
  {
    key: 'reports', label: 'Отчёты', icon: '📊',
    rows: [
      { key: 'reports.tasks',         label: 'Задачи',                   kind: 'row', hasSeeAll: true },
      { key: 'reports.shifts',        label: 'Смены (устарело → Отметки на смене)', kind: 'row', hasSeeAll: true },
      { key: 'reports.control',            label: 'Контроль 5п',              kind: 'row', hasSeeAll: true },
      { key: 'reports.control_cc',         label: 'Контроль call center',     kind: 'row', hasSeeAll: true },
      { key: 'reports.control_consultant', label: 'Контроль консультант',     kind: 'row', hasSeeAll: true },
      { key: 'reports.sales',         label: 'Отчёт по продажам',        kind: 'row' },
      { key: 'reports.renewals',      label: 'Продления',                kind: 'row' },
      { key: 'reports.refunds',       label: 'Возвраты',                 kind: 'row' },
      { key: 'reports.prepayments',   label: 'Предоплаты',               kind: 'row' },
      { key: 'reports.installments',  label: 'Рассрочки',                kind: 'row' },
      { key: 'reports.payroll',       label: 'Зарплата',                 kind: 'row' },
      { key: 'reports.tbu',           label: 'ТБУ',                      kind: 'row' },
      { key: 'reports.measures',      label: 'Отчёт по замерам тела',    kind: 'row' },
      { key: 'reports.inbody',        label: 'Отчёт по InBody',          kind: 'row' },
      { key: 'reports.studio',        label: 'Результаты студии',         kind: 'row' },
      { key: 'reports.occupancy',     label: 'Занятия и загруженность',  kind: 'row' },
      { key: 'reports.fact_day',      label: 'Факт дня',                 kind: 'row' },
      { key: 'reports.day_rhythm',    label: 'Дневной такт',             kind: 'row' },
      { key: 'reports.daily_metrics', label: 'Метрики по дням',          kind: 'row' },
      { key: 'reports.dietitian',              label: 'Отчёт диетолога',          kind: 'row', hasSeeAll: true },
      { key: 'reports.dietitian_work',         label: 'Работа диетолога',          kind: 'row' },
      { key: 'reports.bp_checkin',             label: 'Отч. «Отметки на смене»',   kind: 'row', hasSeeAll: true },
      { key: 'reports.bp_z_report',            label: 'Отч. «Z-отчёты»',           kind: 'row' },
      { key: 'reports.bp_shift_accept',        label: 'Отч. «Приёмы смены»',       kind: 'row' },
      { key: 'reports.bp_expense',             label: 'Отч. «ЗРС»',                kind: 'row' },
      { key: 'reports.bp_client_statement',    label: 'Отч. «Заявления клиентов»', kind: 'row' },
      { key: 'reports.stock',                   label: 'Отч. Остатки товаров',       kind: 'row' },
      { key: 'reports.shift_plan_fact',         label: 'Отч. «Смены: план-факт»',    kind: 'row' },
      { key: 'reports.branch_compare',          label: 'Сравнение филиалов',          kind: 'row' },
      { key: 'reports.cash_statement',           label: 'Ведомость по кассе',           kind: 'row' },
      { key: 'reports.cash_flow',                label: 'Движение ДС',                  kind: 'row' },
      { key: 'reports.cash_opening',             label: 'Нач. остатки кассы',           kind: 'action', parent: 'reports.cash_statement' },
      { key: 'reports.sklad_moves',              label: 'Движение товаров',             kind: 'row' },
      { key: 'reports.variants_shared',          label: 'Общие варианты отчётов',       kind: 'row' },
      { key: 'reports.bonuses',                   label: 'Бонусы',                       kind: 'row' },
    ],
  },
  {
    key: 'dashboards', label: 'Дашборды', icon: '📈',
    rows: [
      { key: 'dashboards.main',   label: 'Дашборды — просмотр',                           kind: 'row' },
      { key: 'dashboards.money',  label: 'Дашборды — расходы, затраты, ТБУ, ROI и ROAS', kind: 'row' },
      { key: 'dashboards.shared', label: 'Общие дашборды — редактировать',                        kind: 'action', parent: 'dashboards.main' },
    ],
  },
  ...(KVIZ_TAB_VISIBLE ? [{
    key: 'kviz', label: 'Квалификация', icon: '📝',
    rows: [
      { key: 'kviz.new',     label: 'Новая квалификация', kind: 'row' as const },
      { key: 'kviz.history', label: 'История',            kind: 'row' as const, hasSeeAll: true },
    ],
  }] : []),
  {
    key: 'settings', label: 'Настройки', icon: '⚙️',
    rows: [
      { key: 'settings.staff',          label: 'Сотрудники',          kind: 'row' },
      { key: 'settings.org',            label: 'Структура компании',  kind: 'row' },
      { key: 'settings.staff_passwords', label: 'Менять пароли', kind: 'action', parent: 'settings.staff' },
      { key: 'settings.devices',      label: 'Аппараты',            kind: 'row' },
      { key: 'settings.abonements',   label: 'Абонементы',          kind: 'row' },
      { key: 'settings.services',     label: 'Услуги',              kind: 'row' },
      { key: 'settings.products',       label: 'Товары',                    kind: 'row' },
      { key: 'settings.expense_items',  label: 'Статьи РКО и ПКО',          kind: 'row' },
      { key: 'settings.suppliers',         label: 'Поставщики',          kind: 'row' },
      { key: 'settings.sklad_warehouses', label: 'Склады',              kind: 'row' },
      { key: 'settings.promo_plans',  label: 'Акции',               kind: 'row' },
      { key: 'settings.promos',       label: 'Промокоды',           kind: 'row' },
      { key: 'settings.payments',     label: 'Виды оплаты',         kind: 'row' },
      { key: 'settings.sources',      label: 'Рекламные источники', kind: 'row' },
      { key: 'settings.classes',      label: 'Занятия',             kind: 'row' },
      { key: 'settings.branches',     label: 'Филиалы (сеть)',      kind: 'row' },
      { key: 'settings.branch',       label: 'Филиал',              kind: 'row' },
      { key: 'settings.service',      label: 'Данные InBody',       kind: 'row' },
      { key: 'settings.finance',      label: 'Финансы',             kind: 'row' },
      { key: 'settings.funnels',      label: 'Воронки CRM',         kind: 'row' },
      { key: 'settings.lead_tags',    label: 'Теги заявок',         kind: 'row' },
      { key: 'settings.task_types',   label: 'Типы задач',          kind: 'row' },
      { key: 'settings.tasks',        label: 'Задачи (канбан)',      kind: 'row' },
      { key: 'settings.lost_reasons', label: 'Причины отказа',      kind: 'row' },
      { key: 'settings.fb_users',     label: 'Сопоставление FB',    kind: 'row' },
      { key: 'settings.scriptolog',   label: 'Скриптолог',          kind: 'row' },
      { key: 'settings.client_tags',        label: 'Метки',                     kind: 'row' },
      { key: 'settings.kassa_passwords',   label: 'Пароли кассы',              kind: 'row' },
      { key: 'settings.kassa_cards',       label: 'Карточки кассы',            kind: 'row' },
      { key: 'settings.control',          label: 'Контроль менеджеров',       kind: 'row' },
      { key: 'settings.control_schedule',    label: 'График смен (просмотр)',    kind: 'row' },
      { key: 'settings.control_schedule_edit', label: 'График смен (редактирование)', kind: 'action', parent: 'settings.control_schedule' },
      { key: 'settings.control_schedule_past', label: 'Править прошедшие дни',  kind: 'action', parent: 'settings.control_schedule' },
      { key: 'settings.control_schedule_fact', label: 'Править факт смен',      kind: 'action', parent: 'settings.control_schedule' },
      { key: 'settings.control_schedule_flexible', label: 'Ставить «Ненормированный»', kind: 'action', parent: 'settings.control_schedule' },
      { key: 'settings.control_devices',  label: 'Доверенные компьютеры',     kind: 'row' },
      { key: 'settings.pbx',              label: 'АТС',                       kind: 'row' },
      { key: 'control.review',            label: 'Проверки ОКК',              kind: 'action', parent: 'settings.control' },
      { key: 'settings.tv',           label: 'ТВ-экран',            kind: 'row' },
      { key: 'settings.automation',   label: 'Автоматизация воронок', kind: 'row' },
      { key: 'settings.fb_sync',      label: 'Синк с Fitbase',        kind: 'row' },
      { key: 'settings.aggregator',   label: 'Агрегатор',             kind: 'row' },
      { key: 'kb.edit',               label: 'База знаний (редакт.)', kind: 'row' },
      { key: 'settings.docs_templates', label: 'Шаблоны документов', kind: 'row' },
      { key: 'staff.print_acts',        label: 'Печать актов сотрудника', kind: 'row' },
      { key: 'settings.important',      label: 'Важное (что видит отдел)', kind: 'row' },
      { key: 'settings.sounds',         label: 'Звуки по отделам',         kind: 'row' },
      { key: 'staff.profile_view',      label: 'Видеть профили коллег',   kind: 'row' },
      { key: 'staff.profile_admin',     label: 'Изменять должность и город', kind: 'row' },
    ],
  },
  {
    key: 'service', label: 'Сервис', icon: '🔧',
    rows: [
      { key: 'service.labels',        label: 'Метки обслуживания',                      kind: 'row' },
      { key: 'service.labels.status', label: 'Снять блокировку без выполнения',          kind: 'action', parent: 'service.labels' },
      { key: 'service.passport',      label: 'Паспорт аппарата',                        kind: 'row' },
      { key: 'service.rules',         label: 'Правила ТО',                              kind: 'row' },
    ],
  },
  {
    key: 'sklad', label: 'Склад', icon: '📦',
    rows: [
      { key: 'sklad.main',             label: 'Склад',                      kind: 'row' },
      { key: 'sklad.receipt',          label: 'Поступление',                kind: 'row' },
      { key: 'sklad.transfer',         label: 'Перемещение между складами', kind: 'row' },
      { key: 'sklad.writeoff',         label: 'Списание',                   kind: 'row' },
      { key: 'sklad.writeoff_approve', label: 'Подтверждение списания',     kind: 'row' },
      { key: 'sklad.reprice',          label: 'Переоценка',                 kind: 'row' },
      { key: 'sklad.delete',           label: 'Пометить на удаление',       kind: 'row' },
    ],
  },
  {
    key: 'finance', label: 'Финансы', icon: '💵',
    rows: [
      { key: 'finance.rko', label: 'РКО (расходный кассовый ордер)', kind: 'row' },
      { key: 'finance.pko', label: 'ПКО (приходный кассовый ордер)', kind: 'row' },
    ],
  },
  {
    key: 'shell', label: 'Оболочка', icon: '🖥️',
    rows: [
      { key: 'shell.important', label: 'Панель «Важное»', kind: 'row' },
      { key: 'shell.summary',   label: 'Сводка',          kind: 'row' },
    ],
  },
  {
    key: 'team_chat', label: 'Чат сотрудников', icon: '💬', hidden: true,
    rows: [
      { key: 'team_chat.main',    label: 'Пользоваться чатом',     kind: 'row' },
      { key: 'team_chat.create',  label: 'Создавать группы',       kind: 'action', parent: 'team_chat.main' },
      { key: 'team_chat.channel', label: 'Создавать каналы',       kind: 'action', parent: 'team_chat.main' },
    ],
  },
];

// Shell tab name → PERM_CATALOG block key (cashier tab → kassa block)
export const TAB_BLOCK: Record<string, string> = {
  manager:  'manager',
  agent:    'agent',
  schedule: 'schedule',
  clients:  'clients',
  funnel:   'funnel',
  chats:    'chats',
  tasks:    'tasks',
  cashier:  'kassa',
  bp:       'bp',
  kviz:     'kviz',
  measure:  'measure',
  reports:  'reports',
  settings: 'settings',
  sklad:    'sklad',
  service:  'service',
  feed:     'feed',
  ideas:    'ideas',
};

export type PresetPerm = { perm_key: string; level: 'view' | 'edit'; see_all: boolean; scope?: PermScope };

function e(k: string, sa = false, sc?: PermScope): PresetPerm { return { perm_key: k, level: 'edit', see_all: sa, ...(sc ? { scope: sc } : {}) }; }
function v(k: string, sa = false, sc?: PermScope): PresetPerm { return { perm_key: k, level: 'view', see_all: sa, ...(sc ? { scope: sc } : {}) }; }

export const POSITION_PRESETS: Record<string, PresetPerm[]> = {
  hall_admin: [
    e('manager.tasks'), e('manager.shift'), e('manager.cash_closing'),
    e('schedule.main'), e('schedule.book'), e('schedule.attend'), e('schedule.cancel_early'),
    e('clients.list'), e('clients.phone'), e('clients.plans'), e('clients.sales'),
    e('funnel.leads'), e('kassa.sale'), e('kassa.shift'), e('kassa.refund_statement'),
    e('bp.refunds'), e('bp.checkin'), e('bp.z_report'), e('bp.shift_accept'), e('bp.expense'), e('bp.client_statement'),
    e('kviz.new'), e('kviz.history'), e('measure.new'), e('measure.inbody_import'), e('measure.client'),
    v('agent.window'),
    v('reports.tasks'), v('reports.shifts'), v('reports.measures'), v('reports.inbody'), v('reports.studio'),
    e('chats.main'),
    e('feed.main'), e('ideas.main'),
    e('tasks.cards'),
    v('service.labels'), v('service.passport'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  trainer: [
    e('manager.tasks'), e('manager.shift'), e('bp.checkin'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  cleaner: [
    e('manager.tasks'), e('manager.shift'), e('bp.checkin'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  accountant: [
    e('manager.tasks'), e('manager.shift'), e('settings.finance'), e('settings.payments'),
    v('kassa.sale'), v('kassa.shift'), v('kassa.refunds'),
    v('reports.sales'), v('reports.renewals'), v('reports.payroll'), v('reports.tbu'),
    v('reports.shifts', true),
    v('settings.suppliers'), v('settings.products'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  qa: [
    e('manager.tasks'), e('manager.shift'), e('reports.control', true),
    v('reports.tasks', true), v('reports.shifts', true), v('funnel.leads', true), v('kviz.history', true),
    v('clients.list'), e('clients.phone'),
    v('settings.scriptolog'), v('settings.control'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  okk: [
    e('manager.tasks'), e('manager.shift'),
    v('reports.control', true), v('reports.control_cc', true), v('reports.control_consultant', true),
    v('reports.shifts', true), v('reports.tasks', true),
    v('reports.shift_plan_fact'),
    e('control.review'),
    v('settings.control_schedule'),
    e('settings.control_schedule_edit'), e('settings.control_schedule_past'), e('settings.control_schedule_fact'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  dietitian: [
    e('reports.dietitian'),
    v('reports.measures'), v('reports.inbody'),
    v('schedule.main'), v('schedule.book'), v('schedule.attend'),
    v('clients.list'), v('clients.phone'), v('clients.plans'),
    e('chats.main'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('tasks.calendar'), v('tasks.archive'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  branch_manager: [
    e('manager.tasks', true), e('manager.shift'), e('manager.cash_closing'), e('manager.templates'),
    e('schedule.main'), e('schedule.book'), e('schedule.reschedule_future'), e('schedule.reschedule_task'), e('schedule.reschedule'), e('schedule.attend'), e('schedule.cancel_early'), e('schedule.noshow_popup_minimize'),
    e('clients.list'), e('clients.phone'), e('clients.documents'), e('clients.export'),
    e('clients.plans'), e('clients.sales'), e('clients.import'),
    e('funnel.leads', true), e('funnel.lost'),
    e('kassa.sale'), e('kassa.shift'), e('kassa.refunds'), e('kassa.discounts'), e('kassa.bonus'), e('kassa.closings'), e('kassa.refund_negative'), e('kassa.refund_statement'),
    e('kassa.sale_prepay'), e('kassa.sale_installment'), e('kassa.sale_topup'), e('kassa.shift_close_override'), v('kassa.safe'),
    e('bp.refunds'), e('bp.refunds_approve'),
    e('bp.checkin'), e('bp.checkin_approve'), e('bp.z_report'), e('bp.z_report_approve'),
    e('bp.shift_accept'), e('bp.shift_accept_approve'), e('bp.expense'), e('bp.expense_approve'),
    e('bp.client_statement'), e('bp.client_statement_approve'),
    e('reports.bp_checkin'), e('reports.bp_z_report'), e('reports.bp_shift_accept'),
    e('reports.bp_expense'), e('reports.bp_client_statement'),
    e('kviz.new'), e('kviz.history', true),
    e('measure.new'), e('measure.delete'), e('measure.inbody_import'), e('measure.client'),
    v('agent.window'),
    v('reports.tasks', true), v('reports.shifts', true), v('reports.control', true),
    v('reports.sales'), v('reports.renewals'), v('reports.refunds'), v('reports.payroll'), v('reports.tbu'),
    v('reports.measures'), v('reports.inbody'), v('reports.studio'), v('reports.occupancy'),
    v('reports.fact_day'), v('reports.day_rhythm'), v('reports.daily_metrics'),
    e('settings.devices'), e('settings.abonements'), e('settings.promo_plans'), e('settings.services'),
    e('settings.products'), e('settings.promos'), e('settings.classes'), e('settings.branch'),
    e('settings.client_tags'), e('settings.kassa_passwords'), e('settings.kassa_cards'), e('settings.tv'),
    e('reports.dietitian', true), v('reports.dietitian_work'), e('clients.dietitian'),
    e('chats.main'),
    e('feed.main'), e('feed.moderate'), e('feed.event_create'), e('ideas.main'), e('ideas.manage'),
    e('tasks.cards', true), e('tasks.cards.delete'), e('tasks.boards'), e('tasks.columns'), e('settings.tasks'),
    e('tasks.calendar'), e('tasks.archive'), e('tasks.templates'), e('tasks.repeat'),
    e('service.labels'), e('service.labels.status'),
    v('service.passport'), e('service.passport'),
    v('service.rules'), e('service.rules'),
    v('shell.important'), v('shell.summary'), e('team_chat.main'), e('team_chat.create'), e('team_chat.channel'),
  ],
  company_manager: [
    v('manager.tasks', true), v('manager.shift'), v('manager.cash_closing'), v('manager.templates'),
    v('agent.window'),
    v('schedule.main'), v('schedule.book'), v('schedule.reschedule_future'), v('schedule.reschedule_task'), v('schedule.attend'),
    v('clients.list'), v('clients.phone'), v('clients.documents'), v('clients.export'),
    v('clients.plans'), v('clients.sales'), v('clients.import'),
    v('funnel.leads', true), v('funnel.lost'),
    v('kassa.sale'), v('kassa.shift'), v('kassa.refunds'), v('kassa.discounts'), v('kassa.bonus'), v('kassa.closings'),
    v('bp.refunds'), v('bp.refunds_approve'),
    v('bp.checkin'), v('bp.checkin_approve'), v('bp.z_report'), v('bp.z_report_approve'),
    v('bp.shift_accept'), v('bp.shift_accept_approve'), v('bp.expense'), v('bp.expense_approve'),
    v('bp.client_statement'), v('bp.client_statement_approve'),
    v('reports.bp_checkin'), v('reports.bp_z_report'), v('reports.bp_shift_accept'),
    v('reports.bp_expense'), v('reports.bp_client_statement'),
    v('kviz.new'), v('kviz.history', true),
    v('measure.new'), v('measure.delete'), v('measure.inbody_import'), v('measure.client'),
    v('reports.tasks', true), v('reports.shifts', true), e('reports.control', true),
    v('reports.sales'), v('reports.renewals'), v('reports.refunds'), v('reports.payroll'), v('reports.tbu'),
    v('reports.measures'), v('reports.inbody'), v('reports.studio'), v('reports.occupancy'),
    v('reports.fact_day'), v('reports.day_rhythm'), v('reports.daily_metrics'),
    e('settings.devices'), e('settings.abonements'), e('settings.services'),
    e('settings.products'), e('settings.suppliers'), e('settings.promos'), e('settings.payments'),
    e('settings.sources'), e('settings.classes'), e('settings.branch'), e('settings.service'), e('settings.finance'),
    e('settings.client_tags'), e('settings.funnels'), e('settings.lead_tags'), e('settings.task_types'), e('settings.lost_reasons'),
    e('settings.fb_users'), e('settings.scriptolog'), e('settings.control'), e('settings.tv'),
    e('settings.automation'), e('settings.fb_sync'), e('settings.aggregator'),
    e('reports.dietitian', true), v('reports.dietitian_work'), e('clients.dietitian'),
    e('chats.main'),
    e('feed.main'), e('feed.moderate'), e('feed.event_create'), e('ideas.main'), e('ideas.manage'),
    e('tasks.cards', true), e('tasks.cards.delete'), e('tasks.boards'), e('tasks.columns'), e('settings.tasks'),
    e('tasks.calendar'), e('tasks.archive'), e('tasks.templates'), e('tasks.repeat'),
    v('service.passport'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  // ── New positions (ТЗ 140) ──────────────────────────────────────────────────
  ceo: (() => {
    const all: PresetPerm[] = [];
    for (const block of PERM_CATALOG) {
      for (const row of block.rows) {
        all.push({ perm_key: row.key, level: 'edit', see_all: Boolean(row.hasSeeAll), scope: 'all' });
      }
    }
    return all;
  })(),
  rop: [
    e('manager.tasks', true, 'all'), e('manager.shift'), e('manager.cash_closing'), e('manager.templates'),
    e('schedule.main'), e('schedule.book'), e('schedule.reschedule_future'), e('schedule.reschedule_task'), e('schedule.reschedule'), e('schedule.attend'), e('schedule.cancel_early'), e('schedule.noshow_popup_minimize'),
    e('clients.list', false, 'all'), e('clients.phone'), e('clients.documents'), e('clients.export'),
    e('clients.plans'), e('clients.sales'), e('clients.import'),
    e('funnel.leads', true, 'all'), e('funnel.lost'),
    e('kassa.sale', false, 'all'), e('kassa.shift'), e('kassa.refunds', false, 'all'), e('kassa.discounts'), e('kassa.bonus'), e('kassa.closings', false, 'all'), e('kassa.refund_negative'), e('kassa.shift_close_override'), e('kassa.refund_statement'),
    e('bp.refunds'), e('bp.refunds_approve'),
    e('bp.checkin'), e('bp.checkin_approve'), e('bp.z_report'), e('bp.z_report_approve'),
    e('bp.shift_accept'), e('bp.shift_accept_approve'), e('bp.expense'), e('bp.expense_approve'),
    e('bp.client_statement'), e('bp.client_statement_approve'),
    e('reports.bp_checkin'), e('reports.bp_z_report'), e('reports.bp_shift_accept'),
    e('reports.bp_expense'), e('reports.bp_client_statement'),
    e('kviz.new'), e('kviz.history', true, 'all'),
    e('measure.new'), e('measure.delete'), e('measure.inbody_import'), e('measure.client'),
    v('agent.window'),
    v('reports.tasks', true, 'all'), v('reports.shifts', true, 'all'), v('reports.control', true, 'all'),
    v('reports.sales', false, 'all'), v('reports.renewals', false, 'all'), v('reports.refunds', false, 'all'), v('reports.payroll', false, 'all'), v('reports.tbu'),
    v('reports.measures'), v('reports.inbody'), v('reports.studio'), v('reports.occupancy', false, 'all'),
    v('reports.fact_day', false, 'all'), v('reports.day_rhythm', false, 'all'), v('reports.daily_metrics', false, 'all'),
    e('settings.devices'), e('settings.abonements'), e('settings.services'),
    e('settings.products'), e('settings.promos'), e('settings.classes'), e('settings.branch'),
    e('settings.client_tags'), e('settings.kassa_passwords'), e('settings.kassa_cards'), e('settings.tv'),
    e('reports.dietitian', true, 'all'), v('reports.dietitian_work'), e('clients.dietitian'),
    e('chats.main'),
    e('feed.main'), e('feed.moderate'), e('feed.event_create'), e('ideas.main'), e('ideas.manage'),
    e('tasks.cards', true), e('tasks.cards.delete'), e('tasks.boards'), e('tasks.columns'), e('settings.tasks'),
    e('tasks.calendar'), e('tasks.archive'), e('tasks.templates'), e('tasks.repeat'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  rom: [
    e('manager.tasks'), e('manager.shift'),
    v('reports.fact_day', false, 'all'), v('reports.day_rhythm', false, 'all'), v('reports.daily_metrics', false, 'all'), v('reports.occupancy', false, 'all'),
    v('funnel.leads', true, 'all'),
    e('settings.sources'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  fin_director: [
    e('manager.tasks'), e('manager.shift'), e('settings.finance'), e('settings.payments'),
    v('kassa.sale', false, 'all'), v('kassa.shift'), v('kassa.refunds', false, 'all'), e('kassa.refund_negative'),
    v('reports.sales', false, 'all'), v('reports.renewals', false, 'all'), v('reports.payroll', false, 'all'), v('reports.tbu', false, 'all'),
    v('reports.cash_statement', false, 'all'), v('reports.cash_flow', false, 'all'), e('reports.cash_opening', false, 'all'),
    v('reports.sklad_moves', false, 'all'), e('reports.variants_shared', false, 'all'),
    v('reports.shifts', true, 'all'),
    v('settings.suppliers'), v('settings.products'),
    e('finance.rko', false, 'all'), e('finance.rko_post', false, 'all'), e('finance.pko', false, 'all'), e('finance.pko_post', false, 'all'),
    v('kassa.safe', false, 'all'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  senior_accountant: [
    e('manager.tasks'), e('manager.shift'), e('settings.finance'), e('settings.payments'),
    v('kassa.sale', false, 'all'), v('kassa.shift'), v('kassa.refunds', false, 'all'),
    v('reports.sales', false, 'all'), v('reports.renewals', false, 'all'), v('reports.payroll', false, 'all'), v('reports.tbu', false, 'all'),
    v('reports.cash_statement', false, 'all'), v('reports.cash_flow', false, 'all'), e('reports.cash_opening', false, 'all'),
    v('reports.sklad_moves', false, 'all'),
    v('reports.shifts', true, 'all'),
    v('settings.suppliers'), v('settings.products'),
    e('finance.rko', false, 'all'), e('finance.rko_post', false, 'all'), e('finance.pko', false, 'all'), e('finance.pko_post', false, 'all'),
    v('kassa.safe', false, 'all'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  sb_head: [
    e('manager.tasks'), e('manager.shift'),
    v('reports.control', true, 'all'),
    v('bp.refunds', false, 'all'), v('bp.refunds_approve', false, 'all'),
    v('bp.checkin', false, 'all'), v('bp.z_report', false, 'all'), v('bp.shift_accept', false, 'all'),
    v('bp.expense', false, 'all'), v('bp.expense_approve', false, 'all'),
    v('bp.client_statement', false, 'all'), v('bp.client_statement_approve', false, 'all'),
    v('kassa.sale', false, 'all'), v('kassa.shift', false, 'all'), v('kassa.refunds', false, 'all'), v('kassa.closings', false, 'all'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  senior_auditor: [
    e('manager.tasks'), e('manager.shift'),
    v('sklad.main', false, 'all'),
    v('reports.stock', false, 'all'),
    v('bp.z_report', false, 'all'), v('bp.shift_accept', false, 'all'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  sysadmin: [
    e('manager.tasks'), e('manager.shift'),
    e('settings.staff'), e('settings.departments'), e('settings.devices'), e('settings.abonements'), e('settings.services'),
    e('settings.products'), e('settings.expense_items'), e('settings.suppliers'), e('settings.promos'),
    e('settings.sources'), e('settings.classes'), e('settings.branch'), e('settings.service'),
    e('settings.funnels'), e('settings.lead_tags'), e('settings.task_types'), e('settings.lost_reasons'),
    e('settings.fb_users'), e('settings.scriptolog'), e('settings.client_tags'),
    e('settings.control'), e('settings.control_schedule'), e('settings.control_devices'),
    e('settings.pbx'), e('settings.tv'), e('settings.automation'), e('settings.fb_sync'), e('settings.aggregator'),
    e('settings.tasks'), e('tasks.boards'), e('tasks.columns'),
    e('kb.edit'),
    e('feed.main'), e('ideas.main'), e('tasks.cards', true), e('tasks.cards.delete'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  assistant: [
    e('manager.tasks'), e('manager.shift'), e('manager.cash_closing'),
    e('schedule.main'), e('schedule.book'), e('schedule.attend'),
    e('clients.list'), e('clients.phone'), e('clients.plans'), e('clients.sales'),
    e('funnel.leads'), e('bp.refunds'), e('bp.checkin'), e('bp.z_report'), e('bp.shift_accept'), e('bp.expense'), e('bp.client_statement'),
    e('kviz.new'), e('kviz.history'), e('measure.new'), e('measure.inbody_import'), e('measure.client'),
    v('agent.window'),
    v('reports.tasks'), v('reports.shifts'), v('reports.measures'), v('reports.inbody'), v('reports.studio'),
    e('chats.main'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  consultant: [
    e('manager.tasks', false, 'own'), e('manager.shift'), e('manager.cash_closing'),
    e('schedule.main', false, 'own'), e('schedule.book', false, 'own'), e('schedule.attend', false, 'own'),
    e('clients.list', false, 'own'), e('clients.phone'), e('clients.plans', false, 'own'), e('clients.sales', false, 'own'),
    e('funnel.leads', false, 'own'), e('kassa.sale', false, 'own'), e('kassa.shift'),
    e('bp.refunds'), e('bp.checkin'), e('bp.z_report'), e('bp.shift_accept'), e('bp.expense'), e('bp.client_statement'),
    e('kviz.new'), e('kviz.history', false, 'own'), e('measure.new'), e('measure.inbody_import'), e('measure.client'),
    v('agent.window'),
    v('reports.tasks', false, 'own'), v('reports.shifts', false, 'own'), v('reports.measures'), v('reports.inbody'), v('reports.studio'),
    e('chats.main'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  tech_staff: [
    e('manager.tasks'), e('manager.shift'), e('bp.checkin'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  call_center: [
    e('funnel.leads', false, 'own'), e('chats.main'),
    e('clients.list'), e('clients.phone'),
    e('schedule.main'), e('schedule.book'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  marketer: [
    e('manager.tasks'), e('manager.shift'),
    v('reports.fact_day', false, 'all'), v('reports.day_rhythm', false, 'all'), v('reports.daily_metrics', false, 'all'), v('reports.occupancy', false, 'all'),
    v('funnel.leads', true, 'all'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  merchandiser: [
    e('manager.tasks'), e('manager.shift'),
    e('sklad.main'), v('reports.stock'), e('settings.products'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  aho: [
    e('manager.tasks'), e('manager.shift'),
    v('sklad.main'), e('bp.expense'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
  company_staff: [
    e('manager.tasks'), e('manager.shift'), e('bp.checkin'),
    e('feed.main'), e('ideas.main'), e('tasks.cards'),
    v('shell.important'), v('shell.summary'), v('team_chat.main'),
  ],
};

// ═══════════════════════════════════════════════════════════════════════════════
// ACCESS_CATALOG v3 — пункт × действие × охват (ТЗ 140.4)
// ═══════════════════════════════════════════════════════════════════════════════

export type AccessAction = 'view' | 'create' | 'edit' | 'post' | 'unpost' | 'delete' | 'status' | 'print' | 'export';

export type AccessScope = 'none' | 'own' | 'branch' | 'city' | 'network';

export interface AccessItemDef {
  label: string;
  block: string;
  actions: Partial<Record<AccessAction, string>>;
  owner?: string; // DB column for 'own' scope (table.column)
  parent?: string; // parent item key (for sub-items in UI)
  hidden?: boolean; // true = feature not yet implemented, hide in org structure UI
}

export interface AccessBlockDef { key: string; label: string; icon: string }

export const ACCESS_BLOCKS: AccessBlockDef[] = [
  { key: 'schedule',  label: 'Расписание',          icon: '📅' },
  { key: 'clients',   label: 'Клиенты',             icon: '👥' },
  { key: 'funnel',    label: 'Воронка',             icon: '📈' },
  { key: 'kassa',     label: 'Касса',               icon: '💰' },
  { key: 'finance',   label: 'Финансы',             icon: '💵' },
  { key: 'bp',        label: 'Бизнес-процессы',     icon: '🔄' },
  { key: 'sklad',     label: 'Склад',               icon: '📦' },
  { key: 'measure',   label: 'Замеры',              icon: '📏' },
  { key: 'tasks',     label: 'Задачи',              icon: '☑️' },
  { key: 'reports',   label: 'Отчёты',              icon: '📊' },
  { key: 'feed',      label: 'Лента и идеи',        icon: '📰' },
  { key: 'team_chat', label: 'Чат сотрудников',     icon: '💬' },
  { key: 'service',   label: 'Сервис',              icon: '🔧' },
  { key: 'documents', label: 'Документы и печать',  icon: '📄' },
  { key: 'security',  label: 'Сейф и безопасность', icon: '🔒' },
  { key: 'manager',   label: 'Менеджер',            icon: '👔' },
  { key: 'settings',  label: 'Настройки',           icon: '⚙️' },
  { key: 'system',    label: 'Система',             icon: '🖥️' },
  { key: 'other',     label: 'Остальное',           icon: '🔧' },
];

// BP stage definitions (source of truth for server + client)
export const BP_STAGES: Record<string, Array<[string, string]>> = {
  refunds:          [['new','Новая'],['approved','Согласовано'],['rejected','Отклонено'],['done','Выплачено'],['cancelled','Отменено']],
  checkin:          [['new','Новые'],['review','На проверке'],['success','Успех']],
  z_report:         [['new','Новые'],['review','На проверке'],['rework','На доработке'],['success','Успех']],
  shift_accept:     [['new','Новые'],['review','На проверке'],['rework','На доработке'],['success','Успех']],
  expense:          [['new','Новая заявка'],['considering','На рассмотрении'],['approved','Одобрено'],['wait_docs','Ждёт закрывашку'],['review','На проверке'],['clarify','Выяснение'],['success','Успех'],['rejected','Отказ']],
  client_statement: [['new','Новые'],['in_work','В работе'],['success','Успех'],['rejected','Отказ']],
};

export const ACCESS_CATALOG: Record<string, AccessItemDef> = {
  // ── Касса ─────────────────────────────────────────────────────────────────
  'kassa.window':          { label: 'Окно кассы',                   block: 'kassa',    actions: { view: 'Видеть кассу' } },
  'kassa.sale_abonement':  { label: 'Продажа абонементов',          block: 'kassa',    owner: 'crm_sales.cashier_user_id', actions: { view: 'Видеть', create: 'Провести продажу', print: 'Печать чека' } },
  'kassa.sale_service':    { label: 'Продажа услуг',                block: 'kassa',    owner: 'crm_sales.cashier_user_id', actions: { view: 'Видеть', create: 'Провести продажу', print: 'Печать чека' } },
  'kassa.sale_product':    { label: 'Продажа товаров',              block: 'kassa',    owner: 'crm_sales.cashier_user_id', actions: { view: 'Видеть', create: 'Провести продажу', print: 'Печать чека' } },
  'kassa.sale_deposit':    { label: 'Пополнение депозита',          block: 'kassa',    owner: 'crm_sales.cashier_user_id', actions: { view: 'Видеть', create: 'Провести', print: 'Печать чека' } },
  'kassa.bonus':           { label: 'Бонусы: начислить / списать',  block: 'kassa',    actions: { create: 'Начислить или списать бонусы' } },
  'kassa.discount':        { label: 'Скидка и смена цены',          block: 'kassa',    actions: { create: 'Применить скидку или изменить цену' } },
  'kassa.backdate':        { label: 'Продажа задним числом',        block: 'kassa',    actions: { create: 'Провести задним числом' } },
  'kassa.receipt_reprint': { label: 'Повторная печать чека',        block: 'kassa',    actions: { print: 'Перепечатать чек' } },
  'kassa.shift':           { label: 'Смена кассы',                  block: 'kassa',    actions: { view: 'Видеть журнал смены' } },
  'kassa.shift_open_close':{ label: 'Открыть и закрыть смену',      block: 'kassa',    actions: { create: 'Открыть или закрыть смену' } },
  'kassa.refunds':         { label: 'Возвраты к выплате',           block: 'kassa',    owner: 'crm_refund_requests.created_by_user_id', actions: { view: 'Видеть', print: 'Печать бланков возврата', post: 'Выплатить согласованный возврат' } },
  'kassa.refund_minus':    { label: 'Разрешить возврат в минус',    block: 'kassa',    actions: { create: 'Нажать «Разрешить в минус»' } },
  'kassa.sale_prepay':          { label: 'Предоплата',                  block: 'kassa',    actions: { create: 'Провести продажу с предоплатой' } },
  'kassa.sale_installment':     { label: 'Рассрочка',                   block: 'kassa',    actions: { create: 'Провести продажу в рассрочку' } },
  'kassa.sale_topup':           { label: 'Доплата',                     block: 'kassa',    actions: { create: 'Принять доплату или платёж рассрочки' } },
  'kassa.shift_close_override': { label: 'Закрыть чужую смену',         block: 'kassa',    parent: 'kassa.shift', actions: { edit: 'Закрыть смену без проверки' } },
  'kassa.refund_statement':     { label: 'Печать заявления на возврат', block: 'kassa',    actions: { print: 'Напечатать бланк заявления' } },
  'kassa.closings':        { label: 'Закрытия смены',               block: 'kassa',    actions: { view: 'Видеть', export: 'Выгрузка' } },
  'kassa.safe':            { label: 'Сейф',                         block: 'kassa',    actions: { view: 'Видеть остаток и движения', edit: 'Ручная корректировка' } },
  'kassa.bonus_rules':     { label: 'Кешбэк: настройки и правила', block: 'kassa',    actions: { view: 'Видеть настройки кешбэка', edit: 'Изменять настройки и правила' } },
  // ── Финансы ───────────────────────────────────────────────────────────────
  'finance.pko': { label: 'ПКО', block: 'finance', owner: 'finance_cash_docs.created_by_user_id', actions: { view: 'Видеть', create: 'Записать', edit: 'Изменить непроведённый', post: 'Провести', unpost: 'Отменить проведение', delete: 'Удалить', print: 'Печать', export: 'Экспорт в Excel' } },
  'finance.rko': { label: 'РКО', block: 'finance', owner: 'finance_cash_docs.created_by_user_id', actions: { view: 'Видеть', create: 'Записать', edit: 'Изменить непроведённый', post: 'Провести', unpost: 'Отменить проведение', delete: 'Удалить', print: 'Печать', export: 'Экспорт в Excel' } },
  // ── Сервис ────────────────────────────────────────────────────────────────
  'service.labels':   { label: 'Метки обслуживания', block: 'service', actions: { view: 'Видеть метки и статус аппаратов', edit: 'Отметить выполнение обслуживания', status: 'Снять блокировку без выполнения' } },
  'service.passport': { label: 'Паспорт аппарата',   block: 'service', actions: { view: 'Видеть паспорт', edit: 'Заполнять паспорт и добавлять работы' } },
  'service.rules':    { label: 'Правила ТО',          block: 'service', actions: { view: 'Видеть правила обслуживания', edit: 'Редактировать правила обслуживания' } },
  // ── Склад ─────────────────────────────────────────────────────────────────
  'sklad.main':             { label: 'Остатки',                      block: 'sklad', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'sklad.money':            { label: 'Себестоимость и суммы',        block: 'sklad', actions: { view: 'Видеть суммы и себестоимость' } },
  'sklad.receipt':          { label: 'Поступление',                  block: 'sklad', owner: 'sklad_docs.created_by_id', actions: { view: 'Видеть', create: 'Записать', edit: 'Изменить черновик', post: 'Провести', unpost: 'Отменить проведение', delete: 'Пометить на удаление', print: 'Печать', export: 'Экспорт' } },
  'sklad.transfer':         { label: 'Перемещение',                  block: 'sklad', owner: 'sklad_docs.created_by_id', actions: { view: 'Видеть', create: 'Записать', edit: 'Изменить черновик', post: 'Провести', unpost: 'Отменить проведение', delete: 'Пометить на удаление', print: 'Печать', export: 'Экспорт' } },
  'sklad.writeoff':         { label: 'Списание',                     block: 'sklad', owner: 'sklad_docs.created_by_id', actions: { view: 'Видеть', create: 'Записать', edit: 'Изменить черновик', post: 'Провести', unpost: 'Отменить проведение', delete: 'Пометить на удаление', print: 'Печать', export: 'Экспорт' } },
  'sklad.reprice':          { label: 'Переоценка',                   block: 'sklad', owner: 'sklad_docs.created_by_id', actions: { view: 'Видеть', create: 'Записать', edit: 'Изменить черновик', post: 'Провести', unpost: 'Отменить проведение', delete: 'Пометить на удаление', print: 'Печать', export: 'Экспорт' } },
  'sklad.writeoff_confirm': { label: 'Подтверждение списания',       block: 'sklad', actions: { create: 'Подтвердить списание' } },
  'sklad.interbranch':      { label: 'Межфилиальное перемещение',    block: 'sklad', actions: { view: 'Видеть' } },
  // ── Клиенты ───────────────────────────────────────────────────────────────
  'clients.list':          { label: 'Список клиентов',    block: 'clients', owner: 'crm_clients.manager_user_id', actions: { view: 'Видеть список', create: 'Добавить клиента', edit: 'Изменить анкету', delete: 'Удалить клиента', export: 'Выгрузка в Excel' } },
  'clients.phone':         { label: 'Телефон',            block: 'clients', parent: 'clients.list', actions: { view: 'Видеть телефон' } },
  'clients.documents':     { label: 'ИИН и документы',   block: 'clients', parent: 'clients.list', actions: { view: 'Видеть ИИН и документы' } },
  'clients.manager':       { label: 'Ответственный',      block: 'clients', parent: 'clients.list', actions: { edit: 'Назначить ответственного' } },
  'clients.dietitian':     { label: 'Диетолог',           block: 'clients', parent: 'clients.list', actions: { edit: 'Назначить диетолога' } },
  'clients.tab_purchases': { label: 'Карточка: Покупки',  block: 'clients', parent: 'clients.list', actions: { view: 'Видеть вкладку' } },
  'clients.tab_visits':    { label: 'Карточка: Посещения', block: 'clients', parent: 'clients.list', actions: { view: 'Видеть вкладку' } },
  'clients.tab_bookings':  { label: 'Карточка: Записи',   block: 'clients', parent: 'clients.list', actions: { view: 'Видеть вкладку' } },
  'clients.tab_bp':        { label: 'Карточка: БП',       block: 'clients', parent: 'clients.list', actions: { view: 'Видеть вкладку' } },
  'clients.tab_feed':      { label: 'Карточка: Лента и комментарии', block: 'clients', parent: 'clients.list', actions: { view: 'Видеть', create: 'Добавить комментарий или задачу' } },
  'clients.anketa':        { label: 'Анкета клиента',      block: 'clients', parent: 'clients.list', actions: { view: 'Видеть', edit: 'Заполнить анкету', print: 'Печать анкеты' } },
  'clients.plans':         { label: 'Абонементы',         block: 'clients', actions: { view: 'Видеть абонементы клиента' } },
  'clients.freeze':        { label: 'Заморозка',          block: 'clients', parent: 'clients.plans', actions: { create: 'Заморозить', delete: 'Разморозить' } },
  'clients.extend':        { label: 'Продление срока',    block: 'clients', parent: 'clients.plans', actions: { create: 'Продлить или добавить срок' } },
  'clients.transfer':      { label: 'Передача абонемента', block: 'clients', parent: 'clients.plans', actions: { create: 'Передать абонемент' } },
  'clients.main_plan':     { label: 'Основной абонемент', block: 'clients', parent: 'clients.plans', actions: { edit: 'Сделать абонемент основным' } },
  'clients.sales':         { label: 'Продажи клиента',    block: 'clients', actions: { view: 'Видеть' } },
  'clients.import':        { label: 'Импорт из Fitbase',  block: 'clients', actions: { create: 'Импортировать клиентов' } },
  'clients.log':           { label: 'Системный журнал',   block: 'clients', actions: { view: 'Видеть' } },
  'crm.clients_other_branches': { label: 'Клиенты других филиалов', block: 'clients', parent: 'clients.list', actions: { view: 'Видеть клиентов других филиалов' } },
  // ── Воронка ───────────────────────────────────────────────────────────────
  'funnel.leads':       { label: 'Заявки',                     block: 'funnel', owner: 'crm_leads.manager_user_id', actions: { view: 'Видеть', create: 'Создать заявку', edit: 'Изменить', delete: 'Удалить', export: 'Выгрузка' } },
  'funnel.stage_move':  { label: 'Перевод по этапам',          block: 'funnel', parent: 'funnel.leads', actions: { status: 'Перевести заявку по этапам' } },
  'funnel.lost':        { label: 'Потерянные: Отказ и Архив',  block: 'funnel', parent: 'funnel.leads', actions: { view: 'Видеть Отказ и Архив', status: 'Вернуть в работу / отправить в Отказ' } },
  'funnel.assign':      { label: 'Назначить ответственного',   block: 'funnel', parent: 'funnel.leads', actions: { edit: 'Назначить ответственного' } },
  // ── Расписание ────────────────────────────────────────────────────────────
  'schedule.main':                  { label: 'Расписание',              block: 'schedule', owner: 'crm_bookings.created_by_user_id', actions: { view: 'Видеть расписание', create: 'Записать', edit: 'Перенести в пределах дня', delete: 'Отменить запись' } },
  'schedule.reschedule':            { label: 'Перенос на другой день',  block: 'schedule', parent: 'schedule.main', actions: { edit: 'Перенести на другой день' } },
  'schedule.attend':                { label: 'Отметка «Пришёл»',        block: 'schedule', parent: 'schedule.main', actions: { create: 'Отметить посещение' } },
  'schedule.cancel_early':          { label: 'Ранняя отмена',           block: 'schedule', parent: 'schedule.main', actions: { edit: 'Отменить до начала сеанса' } },
  'schedule.noshow_popup_minimize': { label: 'Свернуть окно неявки',    block: 'schedule', parent: 'schedule.main', actions: { create: 'Свернуть без исхода' } },
  'schedule.reschedule_task':       { label: 'Задача при переносе',     block: 'schedule', parent: 'schedule.main', actions: { create: 'Создать задачу при переносе' } },
  // ── Замеры ────────────────────────────────────────────────────────────────
  'measure.new':          { label: 'Замеры',           block: 'measure', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', delete: 'Удалить', print: 'Печать' } },
  'measure.inbody_import':{ label: 'Импорт InBody',    block: 'measure', actions: { create: 'Импортировать данные InBody' } },
  'measure.client':       { label: 'Карточка клиента', block: 'measure', actions: { view: 'Видеть' } },
  // ── Менеджер ──────────────────────────────────────────────────────────────
  'manager.tasks':     { label: 'Старые задачи менеджера',   block: 'manager', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', delete: 'Удалить' } },
  'manager.templates': { label: 'Старые шаблоны задач',       block: 'manager', actions: { view: 'Видеть', edit: 'Редактировать' } },
  // ── Задачи ────────────────────────────────────────────────────────────────
  'tasks.cards':        { label: 'Карточки задач',          block: 'tasks', owner: 'staff_cards.author_user_id', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', status: 'Перевести в колонку', delete: 'Удалить' } },
  'tasks.boards':       { label: 'Доски задач',             block: 'tasks', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', delete: 'Удалить' } },
  'tasks.columns':      { label: 'Колонки досок',           block: 'tasks', parent: 'tasks.boards', actions: { edit: 'Добавить, переименовать или удалить колонку' } },
  'tasks.calendar':     { label: 'Вид «Календарь»',         block: 'tasks', parent: 'tasks.cards', actions: { view: 'Видеть' } },
  'tasks.templates':    { label: 'Шаблоны задач',           block: 'tasks', actions: { view: 'Видеть', edit: 'Редактировать' } },
  'tasks.archive':      { label: 'Архив задач',             block: 'tasks', parent: 'tasks.cards', actions: { view: 'Видеть', edit: 'Восстановить из архива' } },
  'tasks.repeat':       { label: 'Повторяющиеся задачи',    block: 'tasks', parent: 'tasks.cards', actions: { edit: 'Настроить повторение' } },
  // ── Отчёты ────────────────────────────────────────────────────────────────
  'reports.tasks':              { label: 'Задачи',                   block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.shifts':             { label: 'Смены',                    block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.control':            { label: 'Контроль 5п',              block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.control_cc':         { label: 'Контроль call center',     block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.control_consultant': { label: 'Контроль консультант',     block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.sales':              { label: 'Продажи',                  block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.sales_cashier':      { label: 'Продажи: сменить кассира', block: 'reports', actions: { edit: 'Сменить кассира у продажи' } },
  'reports.renewals':           { label: 'Продления',                block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.refunds':            { label: 'Возвраты',                 block: 'reports', actions: { view: 'Видеть', print: 'Повторная печать бланков', export: 'Выгрузка' } },
  'reports.payroll':            { label: 'Зарплата',                 block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.tbu':                { label: 'ТБУ',                      block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.measures':           { label: 'Замеры тела',              block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.inbody':             { label: 'InBody',                   block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.studio':             { label: 'Результаты студии',        block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.occupancy':          { label: 'Загруженность',            block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.fact_day':           { label: 'Факт дня',                 block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.day_rhythm':         { label: 'Дневной такт',             block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.daily_metrics':      { label: 'Метрики по дням',          block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.dietitian':          { label: 'Отчёт диетолога',          block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.dietitian_work':     { label: 'Работа диетолога',         block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.bp_checkin':         { label: 'Отч. «Отметки на смене»',  block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.bp_z_report':        { label: 'Отч. «Z-отчёты»',         block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.bp_shift_accept':    { label: 'Отч. «Приёмы смены»',     block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.bp_expense':         { label: 'Отч. «ЗРС»',              block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.bp_client_statement':{ label: 'Отч. «Заявления»',         block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.stock':              { label: 'Остатки товаров',          block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.branch_compare':    { label: 'Сравнение филиалов',        block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.cash_ledger':        { label: 'Кассовая книга',           block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.cash_flow':          { label: 'Движение денег',           block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка', print: 'Печать' } },
  'reports.cash_docs':          { label: 'Документы кассы',          block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.cash_statement':     { label: 'Ведомость по кассе',        block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка', print: 'Печать' } },
  'reports.cash_opening':       { label: 'Нач. остатки кассы',        block: 'reports', parent: 'reports.cash_statement', actions: { edit: 'Изменить' } },
  'reports.sklad_moves':        { label: 'Движение товаров',          block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка', print: 'Печать' } },
  'reports.prepayments':          { label: 'Предоплаты',               block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.installments':         { label: 'Рассрочки',                block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.shift_plan_fact':      { label: 'Смены: план-факт',         block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  'reports.variants_shared':    { label: 'Общие варианты отчётов',    block: 'reports', actions: { edit: 'Создавать и менять общие варианты' } },
  'reports.bonuses':            { label: 'Бонусы',                    block: 'reports', actions: { view: 'Видеть', export: 'Выгрузка' } },
  // ── Настройки ─────────────────────────────────────────────────────────────
  'settings.staff':              { label: 'Сотрудники',              block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.staff_passwords':    { label: 'Пароли сотрудников',      block: 'settings', parent: 'settings.staff', actions: { view: 'Видеть пароли' } },
  'settings.org':                { label: 'Структура компании',      block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.cities':             { label: 'Города',                  block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.devices':            { label: 'Аппараты',                block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.abonements':         { label: 'Абонементы',              block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.services':           { label: 'Услуги',                  block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.products':           { label: 'Товары',                  block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.expense_items':      { label: 'Статьи РКО и ПКО',        block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.suppliers':          { label: 'Поставщики',              block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.sklad_warehouses':  { label: 'Склады',                  block: 'settings', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', delete: 'Удалить' } },
  'settings.promo_plans':        { label: 'Акции',                   block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.promos':             { label: 'Промокоды',               block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.payments':           { label: 'Виды оплаты',             block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.sources':            { label: 'Рекламные источники',     block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.classes':            { label: 'Занятия',                 block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.branches':           { label: 'Филиалы (сеть)',           block: 'settings', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить' } },
  'settings.branch':             { label: 'Филиал',                  block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.service':            { label: 'Данные InBody',           block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.finance':            { label: 'Финансы',                 block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.funnels':            { label: 'Воронки CRM',             block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.lead_tags':          { label: 'Теги заявок',             block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.task_types':         { label: 'Типы задач',              block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.lost_reasons':       { label: 'Причины отказа',          block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.fb_users':           { label: 'Сопоставление FB',        block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.scriptolog':         { label: 'Скриптолог',              block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.client_tags':        { label: 'Метки',                   block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.kassa_passwords':    { label: 'Пароли кассы',            block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.kassa_cards':        { label: 'Карточки кассы',          block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.control':            { label: 'Контроль менеджеров',     block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.control_review':     { label: 'Проверки ОКК',            block: 'settings', parent: 'settings.control', actions: { create: 'Проводить проверки ОКК' } },
  'settings.control_schedule':   { label: 'График смен',             block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.control_schedule_edit':     { label: 'Редактировать график',      block: 'settings', parent: 'settings.control_schedule', actions: { edit: 'Изменить смену' } },
  'settings.control_schedule_past':     { label: 'Править прошедшие дни',     block: 'settings', parent: 'settings.control_schedule', actions: { edit: 'Изменить прошедшую смену' } },
  'settings.control_schedule_fact':     { label: 'Править факт смен',         block: 'settings', parent: 'settings.control_schedule', actions: { edit: 'Изменить фактические смены' } },
  'settings.control_schedule_flexible': { label: 'Ставить «Ненормированный»', block: 'settings', parent: 'settings.control_schedule', actions: { edit: 'Назначить тип «Ненормированный»' } },
  'settings.control_devices':    { label: 'Доверенные компьютеры',   block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.pbx':                { label: 'АТС',                     block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.tv':                 { label: 'ТВ-экран',                block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.automation':         { label: 'Автоматизация воронок',   block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.fb_sync':            { label: 'Синк с Fitbase',          block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.aggregator':         { label: 'Агрегатор',               block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.departments':        { label: 'Отделы',                  block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'kb.edit':                     { label: 'База знаний (редакт.)',   block: 'documents', actions: { view: 'Видеть', edit: 'Редактировать' } },
  'docs.templates':              { label: 'Шаблоны документов',     block: 'documents', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', delete: 'Удалить', print: 'Печатать' } },
  'staff.print_acts':            { label: 'Печать актов сотрудника', block: 'documents', actions: { view: 'Видеть', print: 'Печать' } },
  'staff.profile_view':          { label: 'Видеть профили коллег',   block: 'settings', actions: { view: 'Видеть профиль коллеги' } },
  'staff.profile_admin':         { label: 'Изменять должность и город', block: 'settings', actions: { edit: 'Изменить должность, город, дату приёма' } },
  'settings.tasks':              { label: 'Доски и автозадачи',      block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.docs':               { label: 'Печатные формы',           block: 'documents', actions: { view: 'Видеть', create: 'Создать', edit: 'Изменить', delete: 'Удалить', print: 'Печатать' } },
  'settings.vault':              { label: 'Сейф',                     block: 'security',  actions: { view: 'Видеть' } },
  'settings.important':          { label: 'Важное (что видит отдел)', block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  'settings.sounds':             { label: 'Звуки по отделам',         block: 'settings', actions: { view: 'Видеть', edit: 'Изменить' } },
  // ── Система ───────────────────────────────────────────────────────────────
  'infra.monitoring': { label: 'Мониторинг',               block: 'system', actions: { view: 'Видеть экран мониторинга' } },
  // ── Остальное ─────────────────────────────────────────────────────────────
  // ── Лента и идеи ─────────────────────────────────────────────────────────
  'feed.main':         { label: 'Лента',                       block: 'feed', actions: { view: 'Видеть', create: 'Публиковать' } },
  'feed.moderate':     { label: 'Модерация ленты',             block: 'feed', parent: 'feed.main', actions: { edit: 'Модерировать посты' } },
  'feed.event_create': { label: 'Создавать события',           block: 'feed', parent: 'feed.main', actions: { create: 'Создать событие в ленте' } },
  'feed.achievements': { label: 'Справочник достижений',       block: 'feed', actions: { view: 'Видеть справочник', edit: 'Редактировать' } },
  'ideas.main':        { label: 'Идеи',                        block: 'feed', actions: { view: 'Видеть', create: 'Создавать идеи' } },
  'ideas.manage':      { label: 'Управление идеями',           block: 'feed', parent: 'ideas.main', actions: { edit: 'Управлять идеями' } },
  // ── Чат сотрудников ───────────────────────────────────────────────────────
  'team_chat.main':    { label: 'Пользоваться чатом',          block: 'team_chat', actions: { view: 'Видеть чат сотрудников' } },
  'team_chat.create':  { label: 'Создавать группы в чате',     block: 'team_chat', parent: 'team_chat.main', actions: { create: 'Создать группу' } },
  'team_chat.channel': { label: 'Создавать каналы в чате',     block: 'team_chat', parent: 'team_chat.main', actions: { create: 'Создать канал' } },
  // ── Остальное ─────────────────────────────────────────────────────────────
  'agent.window':      { label: 'Агент',                       block: 'other', actions: { view: 'Видеть', edit: 'Управлять' } },
  'chats.main':        { label: 'Чаты',                        block: 'other', actions: { view: 'Видеть', create: 'Писать' } },
  'kviz.new':          { label: 'Квалификация (новая)',         block: 'other', actions: { view: 'Видеть', create: 'Создать' } },
  'kviz.history':      { label: 'Квалификация (история)',      block: 'other', actions: { view: 'Видеть' } },
  'shell.important':   { label: 'Панель «Важное»',             block: 'other', actions: { view: 'Видеть' } },
  'shell.summary':     { label: 'Сводка',                      block: 'other', actions: { view: 'Видеть' } },
  'bp.refund_terms':   { label: 'Менять удержание в возврате',  block: 'bp',    actions: { edit: 'Изменить условия до одобрения' } },
};

// Generate BP process items + stage sub-items
(function buildBpItems() {
  const BP_PROCESSES: Array<[string, string, string]> = [
    ['refunds',          'Возвраты',           'Создать заявку на возврат'],
    ['checkin',          'Отметка на смене',   'Отметиться'],
    ['z_report',         'Z-отчёт',            'Сдать смену'],
    ['shift_accept',     'Приём смены',        'Принять смену'],
    ['expense',          'ЗРС',               'Подать ЗРС'],
    ['client_statement', 'Заявления клиентов', 'Подать заявление'],
  ];
  for (const [proc, label, createLabel] of BP_PROCESSES) {
    ACCESS_CATALOG[`bp.${proc}`] = {
      label, block: 'bp', owner: 'bp_cards.author_user_id',
      actions: { view: 'Видеть вкладку', create: createLabel, delete: 'Отменить или удалить' },
    };
    for (const [stage, stageName] of (BP_STAGES[proc] ?? [])) {
      ACCESS_CATALOG[`bp.${proc}.${stage}`] = {
        label: `Этап «${stageName}»`, block: 'bp', parent: `bp.${proc}`,
        actions: { view: 'Видеть колонку', edit: 'Работать в этапе: файлы, поля, отправка дальше', status: 'Переводить в этот этап' },
      };
    }
  }
})();

// Maps old PERM_CATALOG keys to new (item, action) pairs for backward compat in can()
export interface LegacyV3Map { item: string; viewActions: string[]; editActions: string[] }
export const LEGACY_TO_V3: Record<string, LegacyV3Map> = {
  'schedule.book':               { item: 'schedule.main',           viewActions: ['create'],   editActions: ['create'] },
  'schedule.reschedule_future':  { item: 'schedule.reschedule',     viewActions: ['edit'],     editActions: ['edit'] },
  'schedule.attend':             { item: 'schedule.attend',         viewActions: ['create'],   editActions: ['create'] },
  'clients.phone':               { item: 'clients.phone',           viewActions: ['view'],     editActions: ['view'] },
  'clients.documents':           { item: 'clients.documents',       viewActions: ['view'],     editActions: ['view'] },
  'clients.export':              { item: 'clients.list',            viewActions: ['export'],   editActions: ['export'] },
  'clients.delete':              { item: 'clients.list',            viewActions: ['delete'],   editActions: ['delete'] },
  'clients.dietitian':           { item: 'clients.dietitian',       viewActions: ['edit'],     editActions: ['edit'] },
  'funnel.lost':                 { item: 'funnel.lost',             viewActions: ['view'],     editActions: ['status'] },
  'kassa.sale':                  { item: 'kassa.sale_abonement',    viewActions: ['view'],     editActions: ['create'] },
  'kassa.discounts':             { item: 'kassa.discount',          viewActions: ['create'],   editActions: ['create'] },
  'kassa.bonus':                 { item: 'kassa.bonus',             viewActions: ['create'],   editActions: ['create'] },
  'kassa.refund_negative':       { item: 'kassa.refund_minus',      viewActions: ['create'],   editActions: ['create'] },
  'measure.delete':              { item: 'measure.new',             viewActions: ['delete'],   editActions: ['delete'] },
  'bp.refunds_approve':          { item: 'bp.refunds.approved',     viewActions: ['status'],   editActions: ['status'] },
  'bp.checkin_approve':          { item: 'bp.checkin.review',       viewActions: ['status'],   editActions: ['status'] },
  'bp.z_report_approve':         { item: 'bp.z_report.review',      viewActions: ['status'],   editActions: ['status'] },
  'bp.shift_accept_approve':     { item: 'bp.shift_accept.review',  viewActions: ['status'],   editActions: ['status'] },
  'bp.expense_approve':          { item: 'bp.expense.approved',     viewActions: ['status'],   editActions: ['status'] },
  'bp.client_statement_approve': { item: 'bp.client_statement.in_work', viewActions: ['status'], editActions: ['status'] },
  'sklad.delete':                { item: 'sklad.receipt',           viewActions: ['delete'],   editActions: ['delete'] },
  'sklad.writeoff_approve':      { item: 'sklad.writeoff_confirm',  viewActions: ['create'],   editActions: ['create'] },
  'finance.rko_post':            { item: 'finance.rko',             viewActions: ['post'],     editActions: ['post'] },
  'finance.pko_post':            { item: 'finance.pko',             viewActions: ['post'],     editActions: ['post'] },
  'manager.shift':               { item: 'bp.checkin',              viewActions: ['create'],   editActions: ['create'] },
  'manager.cash_closing':        { item: 'bp.z_report',             viewActions: ['create'],   editActions: ['create'] },
  'feed.moderate':               { item: 'feed.moderate',           viewActions: ['edit'],     editActions: ['edit'] },
  'ideas.manage':                { item: 'ideas.manage',            viewActions: ['edit'],     editActions: ['edit'] },
  'control.review':              { item: 'settings.control_review', viewActions: ['create'],   editActions: ['create'] },
  'settings.staff_passwords':    { item: 'settings.staff_passwords', viewActions: ['view'],    editActions: ['view'] },
  'shell.important':             { item: 'shell.important',         viewActions: ['view'],     editActions: [] },
  'shell.summary':               { item: 'shell.summary',           viewActions: ['view'],     editActions: [] },
  'team_chat.main':              { item: 'team_chat.main',          viewActions: ['view'],     editActions: ['view'] },
  'team_chat.create':            { item: 'team_chat.create',        viewActions: ['create'],   editActions: ['create'] },
  'team_chat.edit':              { item: 'team_chat.channel',       viewActions: ['create'],   editActions: ['create'] },
  'feed.event_create':           { item: 'feed.event_create',       viewActions: ['create'],   editActions: ['create'] },
  'service.labels.status':       { item: 'service.labels',          viewActions: ['status'],   editActions: ['status'] },
  'settings.docs_templates':     { item: 'settings.docs',           viewActions: ['view'],     editActions: ['edit'] },
  'tasks.cards.delete':          { item: 'tasks.cards',             viewActions: ['delete'],   editActions: ['delete'] },
};

/** Converts v3 access map to legacy perms map so old canTab/can/usePerm paths work for tree users. */
export function legacyPermsFromAccess(
  access: Record<string, Record<string, { scope: AccessScope }>>
): Record<string, PermEntry> {
  const r: Record<AccessScope, number> = { none: 0, own: 1, branch: 2, city: 3, network: 4 };
  const rank = (s: AccessScope) => r[s];
  const result: Record<string, PermEntry> = {};
  // Only these actions count as "edit" — print/export must not grant write access
  const EDIT_ACTIONS = new Set(['create', 'edit', 'post', 'unpost', 'delete', 'status']);

  const apply = (key: string, viewScope: AccessScope, editScope: AccessScope) => {
    if (viewScope === 'none' && editScope === 'none') return;
    const dataScope = viewScope !== 'none' ? viewScope : editScope;
    result[key] = {
      level: editScope !== 'none' ? 'edit' : 'view',
      see_all: dataScope !== 'own',
      scope: dataScope === 'own' ? 'own' : dataScope === 'branch' ? 'branch' : 'all',
    };
  };

  for (const item of Object.keys(ACCESS_CATALOG)) {
    const ia = access[item];
    if (!ia) continue;
    const viewScope: AccessScope = ia['view']?.scope ?? 'none';
    let editScope: AccessScope = 'none';
    for (const [action, entry] of Object.entries(ia)) {
      if (EDIT_ACTIONS.has(action) && rank(entry.scope) > rank(editScope)) editScope = entry.scope;
    }
    apply(item, viewScope, editScope);
  }

  for (const [legacyKey, map] of Object.entries(LEGACY_TO_V3)) {
    if (result[legacyKey]) continue;
    const ia = access[map.item];
    if (!ia) continue;
    let viewScope: AccessScope = 'none';
    let editScope: AccessScope = 'none';
    for (const action of map.viewActions) {
      const s = ia[action]?.scope ?? 'none';
      if (rank(s) > rank(viewScope)) viewScope = s;
    }
    for (const action of map.editActions) {
      const s = ia[action]?.scope ?? 'none';
      if (rank(s) > rank(editScope)) editScope = s;
    }
    apply(legacyKey, viewScope, editScope);
  }

  return result;
}
