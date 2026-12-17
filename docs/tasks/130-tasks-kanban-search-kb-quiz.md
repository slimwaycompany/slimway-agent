Модуль: tasks, infra, logins, feed

ТЗ 130 — Канбан задач (личные и командные доски), глобальный поиск, База знаний: обязательные статьи, «прочитал», тест после статьи

Прочитай: CLAUDE.md, docs/STATE.md, docs/QUEUE.md, docs/modules/infra.md (оболочка, База знаний ТЗ 121/125), logins.md (PERM_CATALOG), feed.md (ТЗ 129: колокольчик, `notify()`), crm-leads.md (задачи по заявкам `crm_lead_tasks`), manager.md (чек-лист `manager_task_templates`). Создай docs/modules/tasks.md по шаблону _TEMPLATE.md и строку в docs/STATE.md.
Делать ПОСЛЕ ТЗ 129 (нужны колокольчик и `notify()`). Сначала `git pull --rebase origin main`.

SQL уже выполнен Сергеем (в конце ТЗ, для сверки). Если в базе чего-то нет — остановись и напиши, какой SQL нужен.

═══════════════════════════════════════
ЧАСТЬ 0 — Правила
═══════════════════════════════════════
- Перед работой с таблицей — проверь реальные колонки и check-ограничения (CLAUDE.md, раздел 2).
- ErrorBoundary на каждую новую вкладку/окно, защита от undefined, консоль без ошибок. Мобильная вёрстка 375/1024/1440, input 16px.
- Допустимые значения: `staff_boards.kind` in ('personal','team'); `staff_cards.priority` in ('low','normal','high','urgent'); `staff_card_events.kind` in ('comment','created','moved','assigned','due','edited','checklist','archived'); `app_notifications.kind` += 'task_assigned','task_comment','task_due','kb_required'.
- Задачи по заявкам (`crm_lead_tasks`) и чек-лист менеджера (`manager_task_templates`) НЕ переносить и не ломать — это отдельные сущности.
- Коммить и пушь после каждой части (`npm run build` без ошибок).

═══════════════════════════════════════
ЧАСТЬ 1 — Права
═══════════════════════════════════════
- Блок `tasks` в `PERM_CATALOG` и TAB_BLOCK (вкладка «Задачи»): по умолчанию всем.
- Особые действия: `tasks.boards_manage` — создавать/архивировать командные доски и менять участников (по умолчанию admin); `kb.required` — назначать обязательные статьи и тесты, видеть, кто прочитал/сдал (по умолчанию admin; у кого `kb.edit` — тоже).

═══════════════════════════════════════
ЧАСТЬ 2 — Канбан задач (новая вкладка «Задачи»)
═══════════════════════════════════════
- Вкладка «Задачи» в оболочке после «Ленты». Слева (на мобиле — выпадающий список) список досок: «Мои задачи» (личная доска, создаётся автоматически при первом входе: колонки «Сделать», «В работе», «Готово» с `is_done=true`), командные доски, к которым у меня доступ (участник или `member_ids` пусто), «Мне назначено» (сводный вид: все карточки со мной в исполнителях по всем доскам, группировка по сроку: просрочено / сегодня / неделя / позже).
- Доска: колонки слева направо, у каждой свой вертикальный скролл и счётчик; перетаскивание карточек между колонками и внутри (`@dnd-kit` или нативный DnD; на тач — долгое нажатие), перетаскивание колонок; «+ Карточка» внизу колонки (быстрый ввод названия), «+ Колонка»; переименовать/удалить колонку (с переносом карточек), лимит WIP — подсветка при превышении. Порядок карточек — `sort` (double, вставка между соседями без пересчёта всех).
- Карточка (окно): название, описание (простой текст с переносами и ссылками), исполнители (несколько), срок (дата+время), приоритет, метки (цвет+текст), чек-лист с прогрессом, файлы (Storage `staff-feed`, папка `cards/`, до 10 МБ), комментарии и история в одной ленте (кто, когда, что: создал, переместил «A → B», назначил, сменил срок, отметил пункт), архивировать. В превью на доске: название, метки, исполнители (аватар-инициалы), срок (красный — просрочено), прогресс чек-листа, счётчик комментариев.
- Фильтры доски: исполнитель, метка, срок (просрочено/сегодня/неделя), поиск по названию; «Скрыть выполненные».
- Перенос в колонку с `is_done=true` ставит `done_at`, обратно — снимает.
- Уведомления через `notify()` (ТЗ 129): `task_assigned` — меня назначили; `task_comment` — комментарий в карточке, где я исполнитель или автор (кроме своих); `task_due` — за 1 ч до срока и в момент просрочки (крон `/run/tasks-due` каждые 15 мин с CRON_SECRET, `due_notified_at` от дублей). Ссылка ведёт на карточку (`#tasks/<board>/<card>`).
- Realtime: изменения доски — через liveBus (`tasks.changed` с board_id), у всех открывших доску обновляется без перезагрузки.
- Из «Ленты» (ТЗ 129) у поста — пункт меню «Сделать задачей» → карточка в «Моих задачах» со ссылкой на пост.

═══════════════════════════════════════
ЧАСТЬ 3 — Глобальный поиск
═══════════════════════════════════════
- В шапке оболочки — поле/иконка поиска (Lucide `search`), горячая клавиша Ctrl+K / Cmd+K; на мобиле — иконка, поиск на весь экран.
- `GET /kviz/api/search?q=` (от 2 символов, debounce 250 мс, до 5 результатов на группу, «Показать все» в группе): клиенты (ФИО, телефон по последним цифрам, ИИН), заявки, сотрудники, статьи Базы знаний (название и текст), задачи (название), посты Ленты, идеи. Каждая группа — только если у пользователя есть право на соответствующий блок.
- Клик по результату открывает нужное место через оболочку (карточка клиента, заявка в воронке, статья БЗ, карточка задачи, пост, идея) — по образцу `open-funnel/open-reports`.
- Навигация стрелками и Enter, последние 5 запросов (localStorage, try/catch).
- Быстро: запросы по группам параллельно, `ilike` с ограничением, телефон — по `phone_digits`. Цель < 500 мс.

═══════════════════════════════════════
ЧАСТЬ 4 — База знаний: обязательные статьи, «прочитал», тест
═══════════════════════════════════════
- В редакторе статьи (ТЗ 125) у `kb.required`: галочка «Обязательная», выбор должностей (`app_positions`; пусто = всем), конструктор теста: вопросы, варианты, правильные (один/несколько), проходной % (по умолчанию 80).
- Сотрудник: внизу статьи кнопка «Прочитал» (пишет `kb_article_reads` с версией `updated_at`); если есть тест — «Пройти тест» → вопросы по одному, результат сразу (% и прошёл/нет, правильные ответы показывать только после прохождения), пересдача без ограничений. Обязательная статья считается выполненной: прочитана актуальная версия + тест сдан (если есть).
- Изменили обязательную статью → у всех она снова «не прочитана» (по `updated_at`), уведомление `kb_required`.
- Новое обязательное назначение → уведомление `kb_required` всем, кому назначено. В окне Базы знаний — счётчик «Обязательно к прочтению: N» и значок у статей.
- У `kb.required` в статье — «Кто прочитал / сдал»: таблица сотрудников (прочитал — дата, тест — лучший %, попыток), фильтр «не выполнили», кнопка «Напомнить» (уведомление).
- Задел для онбординга: функция «обязательные для должности» — переиспользуемая.

═══════════════════════════════════════
ЧАСТЬ 5 — Сборка, документация, коммит
═══════════════════════════════════════
```
git pull --rebase origin main
npm run build
```
- Проверка (две учётки): личная доска создаётся сама; командная доска — участник видит, не участник нет; перетаскивание мышью и на телефоне; назначение → колокольчик у исполнителя; комментарий → колокольчик; срок через 1 ч → уведомление (повторный крон не дублирует); «Мне назначено»; изменение у одного видно у другого без перезагрузки. Поиск: клиент по 4 последним цифрам телефона, статья БЗ, задача — переход работает, нет доступа к блоку — нет группы. БЗ: обязательная статья → уведомление → «Прочитал» → тест → таблица у админа; правка статьи сбрасывает «прочитано». Консоль чистая, мобильная.
- Обнови docs/modules/tasks.md (новый), infra.md, logins.md, feed.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md. Крон `/run/tasks-due` (каждые 15 мин) — напомнить Сергею добавить в cron-job.
```
git add -A
git commit -m "task 130: канбан задач, глобальный поиск, база знаний — обязательные статьи, прочитал, тесты"
git push origin main
```

═══════════════════════════════════════
SQL (выполнен Сергеем, для сверки)
═══════════════════════════════════════
```sql
-- ТЗ 130 · Канбан задач, база знаний: обязательные статьи, «прочитал», тесты
begin;

-- Канбан: доски, колонки, карточки
create table if not exists staff_boards (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid,
  name text not null,
  kind text not null default 'team' check (kind in ('personal','team')),
  owner_id uuid,                        -- personal: владелец; team: создатель
  member_ids jsonb not null default '[]',   -- team: участники (uuid[]); пусто = все сотрудники
  color text,
  sort int not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists staff_boards_personal_uq on staff_boards (owner_id) where kind = 'personal';

create table if not exists staff_board_columns (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references staff_boards(id) on delete cascade,
  name text not null,
  sort int not null default 0,
  is_done boolean not null default false,  -- карточки здесь считаются выполненными
  wip_limit int,
  created_at timestamptz not null default now()
);
create index if not exists staff_board_columns_board_idx on staff_board_columns (board_id, sort);

create table if not exists staff_cards (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references staff_boards(id) on delete cascade,
  column_id uuid not null references staff_board_columns(id) on delete cascade,
  title text not null,
  description text not null default '',
  sort double precision not null default 0,
  assignee_ids jsonb not null default '[]',
  due_at timestamptz,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  labels jsonb not null default '[]',      -- [{text,color}]
  checklist jsonb not null default '[]',   -- [{id,text,done}]
  files jsonb not null default '[]',       -- Storage staff-feed, папка cards/
  created_by uuid,
  created_by_name text,
  done_at timestamptz,
  due_notified_at timestamptz,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists staff_cards_board_idx on staff_cards (board_id, column_id, sort) where is_archived = false;
create index if not exists staff_cards_due_idx on staff_cards (due_at) where is_archived = false and done_at is null;

create table if not exists staff_card_events (   -- комментарии и история
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references staff_cards(id) on delete cascade,
  user_id uuid,
  user_name text,
  kind text not null check (kind in ('comment','created','moved','assigned','due','edited','checklist','archived')),
  text text,
  data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists staff_card_events_card_idx on staff_card_events (card_id, created_at);

-- Новые виды уведомлений для колокольчика (ТЗ 129)
alter table app_notifications drop constraint if exists app_notifications_kind_check;
alter table app_notifications add constraint app_notifications_kind_check check (kind in (
  'refund_new','refund_decided','idea_status','post_important','post_comment','thanks','birthday','system',
  'task_assigned','task_comment','task_due','kb_required'));

-- База знаний: обязательные статьи, «прочитал», тест
alter table kb_articles
  add column if not exists is_required boolean not null default false,
  add column if not exists required_position_ids jsonb not null default '[]',  -- пусто = всем
  add column if not exists quiz jsonb;   -- {pass_pct, questions:[{q, options:[text], correct:[idx], multi}]}

create table if not exists kb_article_reads (
  article_id uuid not null references kb_articles(id) on delete cascade,
  user_id uuid not null,
  read_at timestamptz not null default now(),
  article_updated_at timestamptz,        -- версия статьи на момент «прочитал»
  primary key (article_id, user_id)
);

create table if not exists kb_quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references kb_articles(id) on delete cascade,
  user_id uuid not null,
  user_name text,
  answers jsonb not null,
  score_pct int not null check (score_pct between 0 and 100),
  passed boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists kb_quiz_attempts_idx on kb_quiz_attempts (article_id, user_id, created_at desc);

alter table staff_boards        enable row level security;
alter table staff_board_columns enable row level security;
alter table staff_cards         enable row level security;
alter table staff_card_events   enable row level security;
alter table kb_article_reads    enable row level security;
alter table kb_quiz_attempts    enable row level security;

commit;
notify pgrst, 'reload schema';
```
