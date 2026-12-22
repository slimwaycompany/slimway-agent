/** Flat list of settings sections — no Lucide icons, safe to import on client and server. */
export interface SectionDef {
  id: string;
  label: string;
  permKey?: string;
  group: string;
  groupLabel: string;
  tip?: string;
}

export const SETTINGS_SECTIONS: SectionDef[] = [
  // Моё
  { id: 'profile',    label: 'Профиль',          group: 'mine', groupLabel: 'Моё' },
  { id: 'appearance', label: 'Оформление',        group: 'mine', groupLabel: 'Моё' },
  { id: 'sounds',     label: 'Звуки',             group: 'mine', groupLabel: 'Моё' },
  { id: 'summary',    label: 'Сводка',            group: 'mine', groupLabel: 'Моё' },
  { id: 'security',   label: 'Безопасность',      group: 'mine', groupLabel: 'Моё' },
  { id: 'vault',      label: 'Сейф',              group: 'mine', groupLabel: 'Моё', permKey: 'settings.vault' },
  { id: 'monitoring', label: 'Мониторинг',        group: 'mine', groupLabel: 'Моё', permKey: 'infra.monitoring', tip: 'Производительность сервера: p50/p95/p99, RPS, память, медленные запросы, ошибки.' },
  // Студия
  { id: 'branch',    label: 'Филиал',                  group: 'studio', groupLabel: 'Студия', permKey: 'settings.branch' },
  { id: 'branches',  label: 'Филиалы (сеть)',           group: 'studio', groupLabel: 'Студия', permKey: 'settings.branches' },
  { id: 'cities',    label: 'Города',                   group: 'studio', groupLabel: 'Студия', permKey: 'settings.cities' },
  { id: 'devices',   label: 'Аппараты',                 group: 'studio', groupLabel: 'Студия', permKey: 'settings.devices' },
  { id: 'classes',   label: 'Занятия и расписание',     group: 'studio', groupLabel: 'Студия', permKey: 'settings.classes', tip: 'Типы оборудования, аппараты, временная сетка и шаблоны расписания.' },
  { id: 'tv',        label: 'ТВ-экран',                 group: 'studio', groupLabel: 'Студия', permKey: 'settings.tv' },
  { id: 'docs',      label: 'Документы',                group: 'studio', groupLabel: 'Студия', permKey: 'settings.docs', tip: 'Шаблоны договоров, анкет и актов; настройка полей и подписей.' },
  // Что продаём
  { id: 'abonements',    label: 'Абонементы',        group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.abonements' },
  { id: 'services',      label: 'Услуги',             group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.services' },
  { id: 'promos',        label: 'Промокоды',          group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.promos' },
  { id: 'products',      label: 'Товары',             group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.products' },
  { id: 'expense-items', label: 'Статьи РКО и ПКО',  group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.expense_items', tip: 'Справочник категорий для расходных и приходных ордеров.' },
  { id: 'suppliers',     label: 'Поставщики',         group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.suppliers' },
  { id: 'warehouses',    label: 'Склады',             group: 'sell', groupLabel: 'Что продаём', permKey: 'settings.sklad_warehouses' },
  // Деньги
  { id: 'payments',        label: 'Виды оплаты',  group: 'money', groupLabel: 'Деньги', permKey: 'settings.payments' },
  { id: 'finance',         label: 'Финансы',       group: 'money', groupLabel: 'Деньги', permKey: 'settings.finance' },
  { id: 'kassa-passwords', label: 'Пароли кассы',  group: 'money', groupLabel: 'Деньги', permKey: 'settings.kassa_passwords' },
  // Заявки
  { id: 'funnels',      label: 'Воронки CRM',         group: 'leads', groupLabel: 'Заявки', permKey: 'settings.funnels' },
  { id: 'sources',      label: 'Рекламные источники', group: 'leads', groupLabel: 'Заявки', permKey: 'settings.sources' },
  { id: 'lost-reasons', label: 'Причины отказа',      group: 'leads', groupLabel: 'Заявки', permKey: 'settings.lost_reasons' },
  { id: 'lead-tags',    label: 'Теги заявок',         group: 'leads', groupLabel: 'Заявки', permKey: 'settings.lead_tags' },
  { id: 'client-tags',  label: 'Метки',               group: 'leads', groupLabel: 'Заявки', permKey: 'settings.client_tags', tip: 'Управление ярлыками для сегментации и фильтрации базы клиентов.' },
  { id: 'task-types',   label: 'Типы задач',          group: 'leads', groupLabel: 'Заявки', permKey: 'settings.task_types' },
  { id: 'tasks',        label: 'Задачи (Канбан)',      group: 'leads', groupLabel: 'Заявки', permKey: 'settings.tasks', tip: 'Колонки и метки канбан-доски, автоархив выполненных карточек.' },
  { id: 'lead-rules',   label: 'Задачи по заявкам',   group: 'leads', groupLabel: 'Заявки', permKey: 'settings.funnels' },
  { id: 'scriptolog',   label: 'Скриптолог',          group: 'leads', groupLabel: 'Заявки', permKey: 'settings.scriptolog' },
  // Автоматизация
  { id: 'automation', label: 'Правила воронок',      group: 'automate', groupLabel: 'Автоматизация', permKey: 'settings.automation' },
  { id: 'important',  label: 'Важное по отделам',    group: 'automate', groupLabel: 'Автоматизация', permKey: 'settings.important', tip: 'Настройте, какие типы событий отображаются в панели «Важное» для каждого отдела.' },
  // Команда
  { id: 'staff',            label: 'Сотрудники',           group: 'team', groupLabel: 'Команда', permKey: 'settings.staff' },
  { id: 'org',              label: 'Структура компании',   group: 'team', groupLabel: 'Команда', permKey: 'settings.org', tip: 'Подразделения, должности и оргчарт студии.' },
  { id: 'control-schedule', label: 'График смен',          group: 'team', groupLabel: 'Команда', permKey: 'settings.control_schedule', tip: 'Рабочие смены сотрудников, допуски опоздания и план-факт.' },
  { id: 'control',          label: 'Контроль менеджеров',  group: 'team', groupLabel: 'Команда', permKey: 'settings.control' },
  { id: 'control-lines',    label: 'Линейки ролей',        group: 'team', groupLabel: 'Команда', permKey: 'settings.control' },
  { id: 'control-devices',  label: 'Дов. компьютеры',      group: 'team', groupLabel: 'Команда', permKey: 'settings.control_devices' },
  // Связи и данные
  { id: 'fb-users',   label: 'Сопоставление FB',   group: 'data', groupLabel: 'Связи и данные', permKey: 'settings.fb_users' },
  { id: 'fb-sync',    label: 'Синк с Fitbase',      group: 'data', groupLabel: 'Связи и данные', permKey: 'settings.fb_sync' },
  { id: 'pbx',        label: 'АТС',                 group: 'data', groupLabel: 'Связи и данные', permKey: 'settings.pbx' },
  { id: 'service',    label: 'Данные InBody',        group: 'data', groupLabel: 'Связи и данные', permKey: 'settings.service' },
  { id: 'aggregator', label: 'Агрегатор WhatsApp',  group: 'data', groupLabel: 'Связи и данные', permKey: 'settings.aggregator' },
  { id: 'bp-tools',   label: 'Инструменты БП',      group: 'data', groupLabel: 'Связи и данные', permKey: 'settings.fb_sync' },
];

export const SETTINGS_SYNONYMS: [string, string][] = [
  ['профиль',     'profile'],      ['выйти',     'profile'],
  ['inbody',      'service'],      ['пароль',    'staff'],
  ['логин',       'staff'],        ['easychat',  'scriptolog'],
  ['скрипт',      'scriptolog'],   ['звонки',    'pbx'],
  ['телефония',   'pbx'],          ['onlinepbx', 'pbx'],
  ['тема',        'appearance'],   ['тёмная',    'appearance'],
  ['темная',      'appearance'],   ['fitbase',   'fb-users'],
  ['смены',       'control-schedule'],
  ['занятия',     'classes'],      ['расписание','classes'],
  ['филиал',      'branch'],       ['реквизиты', 'branch'],
  ['метки',       'client-tags'],  ['ярлыки',    'client-tags'],
  ['теги клиентов', 'client-tags'],
  ['автоматизация', 'automation'], ['правила', 'automation'],
  ['сейф',          'vault'],      ['экстренный', 'vault'],
  ['безопасность',  'security'],   ['2fa',        'security'],
  ['totp',          'security'],   ['аутентификация', 'security'],
  ['структура',     'org'],        ['узлы',       'org'],
  ['отделы',        'org'],        ['дерево',     'org'],
  ['документы',     'docs'],       ['договор',    'docs'],
  ['анкета',        'docs'],       ['шаблоны',    'docs'],
  ['мониторинг',     'monitoring'], ['метрики',    'monitoring'],
  ['звуки',         'sounds'],     ['уведомления','sounds'],
  ['сводка',        'summary'],    ['погода',     'summary'],
];
