# Модуль: Задачи (канбан)

Чат в claude.ai: «Спроектировать канбан и базу знаний» · Файл: `docs/modules/tasks.md`

## Назначение
Один общий канбан задач студии. Механика и вид — как в Trello (образец: `templates/канбан/`, сохранённые страницы доски). Каждый сотрудник видит канбан в режиме постановщик / исполнитель / наблюдатель.

## Где код
- **Сервер:** `src/http/tasks.ts` — все `/kviz/api/tasks/*` эндпоинты (колонки, метки, доска, карточки, перемещение, наблюдение, комментарии, чеклисты, бейдж, my-counts, staff).
- **Core:** `src/core/tasks.ts` — `createCard()`, `createTaskForBooking()`.
- **Compat:** `src/core/tasksCompat.ts` — `hasOpenTask()`, `openTasksForLead()` — проверяют оба источника (`staff_cards` + `crm_lead_tasks`).
- **Клиент:** `kviz/client/src/pages/crm/tasks/TasksPage.tsx` — Trello-доска (@dnd-kit/core DnD).
- **Клиент:** `kviz/client/src/pages/crm/tasks/CardWindow.tsx` — окно карточки (детали, чеклисты, комментарии, наблюдение, архивирование).
- **Клиент:** `kviz/client/src/pages/crm/tasks/BoardsModal.tsx` — выбор/создание/удаление досок (SQL-198).
- **Клиент:** `kviz/client/src/pages/crm/tasks/TasksBoardSettingsPanel.tsx` — настройки доски внутри канбана (право tasks.boards).
- **Маршрут:** `/kviz/crm/tasks` → `TasksPage` в `App.tsx`.

## Таблицы
- `staff_boards` — доски: `id, name (1–80 зн.), background (green|blue|purple|orange|red|grey, not null), member_ids uuid[], is_default, is_archived, sort, created_by, created_at` — SQL-198 guard.
- `staff_board_columns` — колонки доски: `id, name, color, sort, is_done, is_collapsed_default, is_archived, board_id, created_at`.
- `staff_card_labels` — метки: `color, sort, is_archived`.
- `staff_cards` — карточки: `id, column_id, title, description, priority (low|medium|high), sort double, assignee_ids uuid[], watcher_ids uuid[], label_ids uuid[], due_at date, is_done, is_archived, source (manual|booking_move|automation|legacy_task|process|feed), branch_id, lead_id, client_id, created_by`. Шаблоны: `is_template = true`, source = `manual`.
- `staff_card_checklists` — чеклисты: `id, card_id, title, sort`.
- `staff_card_checklist_items` — пункты чеклиста: `id, checklist_id, text, done, done_at, assignee_id, due_at, sort`. ⚠️ **Нет `title` и `is_done`** — только `text` и `done`.
- `staff_card_events` — события и комментарии: `id, card_id, kind, user_id, user_name, text, data, created_at`. ⚠️ **Нет `author_id`, `author_name`, `body`, `meta`**. kind: `comment, created, moved, assigned, due, edited, checklist, archived, done, attachment, label`.

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).**
- **Канбан один (04.12.2026, Сергей).** Нет личных и командных досок. Режимы вверху: «Я исполнитель» (по умолчанию) · «Я постановщик» · «Я наблюдатель» · «Все» (право `tasks.all`, admin). Счётчик у каждого режима. Карточку видят только её участники и `tasks.all`.
- **Колонки и метки настраивает Сергей сам (04.12.2026)** — в Настройках (раздел «Задачи»: колонки — название, порядок, цвет, «колонка выполнено»; метки — название + цвет). Захардкоженных статусов и карточек «ℹ️ Как работает» нет. Тексты из Trello не переносим.
- **Из Trello берём механику и визуал целиком, не содержимое (04.12.2026).**
- **Роли в карточке:** постановщик (`created_by`), исполнители (`assignee_ids`), наблюдатели (`watcher_ids`; «Подписаться» = стать наблюдателем).

### Механика Trello (что повторяем)
**Доска**
- Шапка: название, «Фильтр карточек», переключатель вида (Доска / Календарь), аватары участников, режим (исп./пост./набл.).
- Колонки горизонтально, у каждой свой вертикальный скролл, вся доска — горизонтальный скролл; в конце — «+ Добавить колонку» (только у права настройки).
- Шапка колонки: название (клик → правка на месте, Enter сохраняет, Esc отменяет), счётчик карточек, кнопка «…».
- Меню «…» колонки: Добавить карточку · Переместить все карточки в… · Сортировать (дата создания, срок, название) · Свернуть колонку (узкая вертикальная полоса с названием и счётчиком) · Архивировать все карточки колонки.
- Низ колонки: «+ Добавить карточку» (инлайн-поле: Enter — создать и сразу поле для следующей, Esc — закрыть) и иконка «Создать по шаблону».

**Перетаскивание**
- Карточка тащится мышью между колонками и внутри; при захвате — лёгкий наклон и тень, на месте вставки — серый плейсхолдер её высоты; у краёв — автоскролл доски и колонки.
- Колонка тащится за шапку.
- Позиция — `sort double` (как Trello `pos`): вставка между соседями = среднее, без пересчёта остальных.
- Тач: долгое нажатие → перетаскивание. Телефон: вместо DnD «Переместить» в меню карточки.
- Оптимистично: карточка встаёт сразу, при ошибке сервера возвращается с тостом.

**Лицевая сторона карточки (сверху вниз)**
1. Метки — цветные полоски; клик по любой — у всех карточек доски полоски раскрываются в плашки с текстом (повторный клик — свернуть, запоминается).
2. Строка названия: слева круглый чек-бокс «Отметить выполненной» (появляется при наведении, у выполненной — всегда, зелёная галочка), справа название.
3. Ряд значков: 👁 вы наблюдатель · срок-кнопка (дата; серый — обычный, жёлтый — скоро <24 ч, красный — просрочен, зелёный — выполнено; иконка 🔁 если повторяется; клик — окно смены даты) · ≡ есть описание · 💬 N комментариев · 📎 N вложений · ☑ N/M чек-лист (зелёный, когда всё отмечено).
4. Справа внизу — аватары исполнителей (инициалы).
5. При наведении — карандаш ✎ «быстрое редактирование».
- Клик по карточке — окно карточки; карточку можно открыть ссылкой (`#tasks/<card>`).

**Быстрое меню (✎)**: название редактируется прямо на месте + кнопки: Открыть карточку · Метки · Исполнители · Даты · Переместить · Копировать · Архивировать.

**Окно карточки**
- Шапка: чек-бокс выполнено + название (правка на месте), «в колонке X» (клик — переместить).
- Под шапкой плашки: Исполнители, Наблюдатели, Метки, Даты (начало, срок, напоминание за N мин/ч/день), повтор.
- Кнопки «Добавить»: Метки · Даты · Чек-лист · Исполнители · Вложение.
- Описание (клик — редактор, ссылки кликабельны).
- Чек-листы — несколько, с названием; прогресс-бар с %; пункты с чек-боксом, правка по клику, перетаскивание пунктов; у пункта — исполнитель и срок; «Скрыть отмеченные»; «+ Добавить элемент» (Enter — следующий); удалить чек-лист.
- Вложения: файлы и ссылки, превью картинок.
- Справа (на телефоне — ниже): «Комментарии и события» одной лентой, переключатель «Показать подробности» (история перемещений).
- Действия: Переместить · Копировать · Сделать шаблоном · Архивировать (из архива — Вернуть / Удалить).

**Ещё из Trello:** шаблоны карточек; повтор карточки (каждый день / неделю / месяц / N-й день недели месяца → копия в выбранную колонку); вид «Календарь» по срокам (перетаскивание по дням меняет срок); фильтр: ключевое слово, исполнитель, метки, срок (просрочено / сегодня / неделя / без срока), «отмеченные выполненными»; архив доски с поиском.

**Режимы поверх механики:** в «Я исполнитель» — карточки, где я исполнитель; «Я постановщик» — созданные мной; «Я наблюдатель» — где я наблюдатель. Двигать и отмечать выполненной может исполнитель и постановщик; наблюдатель — только комментирует.

## Мобильная версия
Телефон: колонки листаются свайпом по одной (как приложение Trello), режим — выпадающий список; окно карточки — на весь экран; перемещение — «Переместить» в меню.

## Сделано
<!-- новые записи сверху -->

### 24.12.2026 · task 215 · Доска: плавающий BottomPanel; CardWindow: стиль Битрикс24

**`kviz/client/src/pages/crm/tasks/TasksPage.tsx`** — BottomPanel (переключатель видов) вынесен в `position:fixed, bottom:12, zIndex:50` по центру экрана; inner capsule получил `pointerEvents:auto` и `var(--sh-2)`; основной контент получил `paddingBottom:56` против перекрытия.

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`** — полный рерайт в стиле Б24: левая часть содержит название (только) + описание + чеклисты с прогресс-барами + кнопки «Начать» / «Завершить» / «Ещё» (меню: Переместить/Следить/В архив/Шаблон) + вкладки «Комментарии/История» + лента событий + поле ввода комментария; правая колонка (330px) — все свойства как PropRow (Статус, Срок, Приоритет, Постановщик, Исполнители, Наблюдатели, Метки, Создано). `startCard()` ищет колонку `/в\s*работ/i` и перемещает туда; `finishCard()` ищет `is_done`-колонку. Добавлены `tabView`, `moreOpen`, `moreRef`, `inProgressCol`, `doneCol`.

### 24.12.2026 · task 208 · Двунаправленное закрытие метки и задачи

**`src/http/tasks.ts`**: после установки `is_done=true` вызывает `closeDeviceLabelByTaskCard(cardId, userId, actorName)` из `src/core/deviceService.ts` — закрывает метку обслуживания, связанную с этой карточкой (через `crm_device_labels.task_card_id`). Вызов `fire-and-forget` (`.catch(()=>{})`), не блокирует ответ. Работает только если SQL-208 выполнен (guard внутри `closeDeviceLabelByTaskCard`).

### 24.12.2026 · task 205 · Канбан задач и окно задачи по макету, колонки на доске

**`src/http/tasks.ts`**: `GET /cards/:id` теперь возвращает `board_id` (из колонки через `select('name, board_id')`). Позволяет CardWindow загружать колонки того же борда для пикера «Переместить».

**`kviz/client/src/pages/crm/tasks/TasksPage.tsx`** (полный рерайт): нет `StageArrowHeader`; колонки на `--col` фоне, `r:16`, без стрелок, цветной квадрат в шапке; `CardChip` — нет точки приоритета, чип «Важно» при high, метки-чипы, аватары исполнителей; новый `ColOptionsMenu` (Переименовать/Удалить); drag-and-drop колонок (`col:${id}` префикс id у draggable-колонки, `handleColReorder` midpoint-sort); инлайн добавление карточки (Enter — сохранить + следующая, Esc — закрыть); инлайн переименование колонки; блокировка первой и `is_done` колонки; поиск по карточкам в тулбаре; «+Колонка» кнопка справа доски.

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`** (полный рерайт): `@radix-ui/react-dialog` вместо `Modal`; размер `min(1040px,96vw)×min(780px,92dvh)`, `r:20`, `shadow-modal`; новый заголовок — чекбокс + редактируемый h2 + «Готово»/«Переместить ▾»/«×»; слева — строка пропертей (Исполнители/Наблюдатели/Метки/Срок/Приоритет) с работающими inline-пикерами (`pickerType` state); загрузка стаффа (`/api/tasks/staff`) и меток (`/api/tasks/labels`) при открытии; справа — `className="card-window-right"` с «Обсуждение» вверху, скролл-лента событий, comment-input внизу; исправлен баг `ev.author_name` → `ev.user_name`.

**`kviz/client/src/pages/crm/tasks/TasksBoardSettingsPanel.tsx`**: добавлена секция «Автоматизация» с LeadRules — загрузка из `/kviz/api/crm/lead-rules`, toggle enable/disable, редактирование параметров; `RULE_LABELS`, `RULE_PARAM_FIELDS`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: удалены пункты навигации `task-types` и `lead-rules` (перенесены в `TasksBoardSettingsPanel`), удалены их рендер-блоки.

**`kviz/client/src/index.css`**: `.card-window-body` (flex, overflow hidden), `.card-window-right` (330px, flex column, --col bg, border-left), мобайл-адаптация (column, 260px max-height).

**`kviz/client/src/tips/tips.ts`**: добавлены `tasks.col.rename`, `tasks.col.add`, `tasks.board.search`, `tasks.card.move`, `tasks.settings.lead_rules`.

### 24.12.2026 · task 202 · Верные имена колонок в tasks.ts
**`src/http/tasks.ts`**: исправлены все упоминания несуществующих колонок — `title→text`, `is_done→done`, `author_id→user_id`, `author_name→user_name`, `body→text`, `meta→data` в чек-листах, пунктах, событиях. Перемещение карточки: `POST→PATCH`, передаётся `sort` между соседями; при ошибке карточка возвращается. Новая доска сразу создаёт колонки «Новые» и «Готово» (`is_done=true`). `GET/POST columns` принимают `board_id`. Шаблоны используют `source='manual'`. Все записи проверяют `.error`. **`src/http/manager.ts`**: исправлены `title→text`, `is_done→done` в чек-листах задач менеджера.

### 24.12.2026 · task 198 · Канбан 2: вид по образцу, несколько досок

**`src/http/tasks.ts`**: `checkSQL198()` — ленивый probe (`staff_boards` exists), кэш на время процесса. CRUD досок: `GET /kviz/api/tasks/boards` (без SQL — синтетический «Основная»), `POST/PATCH/DELETE` с guard. `GET /kviz/api/tasks/board` принимает `?board_id=`. Счётчик `overdue` добавлен в `counts` ответа.

**`kviz/client/src/pages/crm/tasks/BoardsModal.tsx`** (новый): список/поиск/создание/удаление досок; `BG_OPTIONS` (green/blue/purple/orange/red/grey); экспортирует `Board`, `bgToColor`.

**`kviz/client/src/pages/crm/tasks/TasksBoardSettingsPanel.tsx`** (новый): настройки доски (колонки, метки, автоархив, миграция чек-листов) в модалке внутри канбана; право `tasks.boards`. Удалена навигационная ссылка из `SettingsPage` (код `TasksBoardSection` остался).

**`kviz/client/src/pages/crm/tasks/TasksPage.tsx`**: `StageArrowHeader` вместо кастомной шапки колонок; карточки на `--card-glass`/`--card-edge`; `CtxMenu` на карточках (В архив через `apiPatch`); нижняя панель `BottomPanel` («Мои задачи | Календарь | Доска | Другая доска…»); `PageToolbar` с жёлтой «+ Задача»; `boardBg` — градиент фона по цвету текущей доски; `COL_PALETTE` для колонок без цвета в БД.

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`**: два столбца (`Modal wide`); левый — круглый чекбокс (50%), крупный заголовок (20px), ряд кнопок «+ Добавить / Метки / Даты / Чек-лист / Участники», описание с collapse > 400 симв. Правый 300 px — мета + комментарии; на мобиле скрыт — мета показывается в `SidebarSummary` (класс `card-sidebar-mobile`). Комментарии отделены от событий истории.

**`kviz/client/src/index.css`**: `.card-sidebar-meta { display:none }` и `.card-sidebar-mobile { display:flex }` при ≤640px.

**`kviz/client/src/tips/tips.ts`**: 11 новых ключей (bottom.my/calendar/board/other_board, card.column, card.action.*, card.comment).

### 24.12.2026 · task 196 · «Перенести чек-листы» в Настройках → Задачи

**`src/http/manager.ts`**: новый `POST /kviz/api/manager/migrate-checklists` (admin) — читает активные шаблоны из `manager_task_templates`, проверяет существующие `staff_cards` с `source='manager_checklist'`, добавляет новые с `is_template=true` и `repeat_rule={freq:'weekly',day_of_week:N}` / `{freq:'daily'}`. Повторный запуск не создаёт дублей; возвращает `{ok, added, already}`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`TasksBoardSection`): кнопка «Перенести чек-листы» (только admin) + результат переноса. `<Tip id="tasks.migrate_checklists">`.

**`kviz/client/src/tips/tips.ts`**: ключ `'tasks.migrate_checklists'`.

### 18.12.2026 · task 165.3 · Хотфикс: пути API (/tasks → /api/tasks), обработка ошибок
- **Пути:** все `/tasks/...` → `/api/tasks/...` в CardWindow, TasksPage, TaskCalendar, TaskArchive, TaskTemplates. Клиент вызывал `/tasks/*` без `/kviz` и без `/api` — сервер слушает `/kviz/api/tasks/*`, а `api.ts` добавляет `/kviz` только к путям `/api/...`.
- **api.ts:** `parseJson()` — проверяет `Content-Type: application/json`; при non-JSON бросает понятную ошибку вместо «Unexpected token»; при `!r.ok` читает `json.error`.
- **TasksPage:** try/catch в `load()`, состояние `loadError`, рендер «Не удалось загрузить» + кнопка «Повторить» вместо вечной «Загрузка…».
- **kviz.ts:** try-catch в GET `/me/prefs/sounds` и `/me/prefs/summary` — при отсутствии таблицы `app_user_prefs` возвращает дефолты, не падает 500.
- **Favicon:** `public/favicon.svg` (тёмно-бирюзовый `#02BDB6`, буква S), ссылка в LOGIN_HTML, SHELL_HTML и `kviz/client/index.html`.

### 18.12.2026 · task 165.2 · Хотфикс: иконки, SQL-165.1 graceful fallback
- **Icon fix:** все `<Icon name="...">` → `<Icon icon={LucideComponent}>` во всех files tasks/ (CardWindow, TaskCalendar, TaskArchive, TaskTemplates, TasksPage). `SectionHead` переведён с `icon: string` → `icon: LucideIcon`. Исправлены `showConfirm({...})` → строка, `Modal` без `title`.
- **SQL-165.1 graceful fallback:** `checkSQL165()` — ленивый probe (`select is_template limit 1`), кэш на время процесса. Доска открывается без SQL-165.1 (условный select `start_at`, условный `.neq('is_template', true)`). Новые эндпоинты (calendar/archive/templates/save-as-template/restore) → 503 до выполнения SQL. PATCH карточки — новые поля добавляются в `allowed` только если SQL выполнен; `archived_at`/`reminded_at` ставятся server-side тоже условно.

### 18.12.2026 · task 165.1 · Канбан: Настройки, календарь, шаблоны, архив, крон
- **Права:** `tasks.calendar`, `tasks.templates`, `tasks.repeat`, `tasks.archive` в PERM_CATALOG. Пресеты: hall_admin += v(calendar/archive); branch_manager/company_manager/rop += e(calendar/archive/templates/repeat).
- **SQL-165.1 уже выполнен Сергеем:** поля `repeat_rule`, `reminded_at`, `overdue_notified_at`, `template_name`, `is_template`, `archived_at`, `repeat_parent_id`, `next_run_at` добавлены на `staff_cards`.
- **API (src/http/tasks.ts полный рерайт):** исправлены баги task 165 (grouped cards, name→title, body/text, title/is_done, priority, is_template фильтр, populated GET /cards/:id, POST checklist returns {ok,id}). Добавлены: `GET /tasks/calendar`, `GET/POST/PATCH/DELETE /tasks/templates`, `POST /tasks/templates/:id/create`, `POST /tasks/cards/:id/save-as-template`, `POST /tasks/cards/:id/restore`, `GET/PATCH /tasks/settings` (auto_archive_days в app_system_flags).
- **Крон (src/http/tasksDue.ts):** `runTasksDue()` — напоминания (reminded_at), просрочка (overdue_notified_at), создание копий по repeat_rule, автоархив. Эндпоинты `/run/tasks-due` в `src/index.ts`.
- **TaskCalendar.tsx:** месячная сетка (пн–вс), чипы по дате, быстрое создание кликом по дню, агенда на мобиле.
- **TaskArchive.tsx:** модал с поиском, фильтром по колонке, пагинацией и кнопкой «Вернуть».
- **TaskTemplates.tsx:** список шаблонов, «Создать из шаблона» с выбором исполнителей, удаление.
- **TasksPage.tsx:** импорты новых компонентов; права `canCalendar`, `canArchive`, `canTemplates`; переключатель вид «Доска/Календарь»; кнопки «Архив», «Шаблоны» в шапке; рендер при archiveOpen/templatesOpen.
- **CardWindow.tsx:** исправлен баг toggleCheckItem (путь `/tasks/items/:id` вместо `/tasks/checklists/:cl/items/:id`); `repeat_rule`/`remind_before_min` в интерфейсе; ↻ Повтор-индикатор; кнопка «Сохранить как шаблон» при наличии права.
- **SettingsPage.tsx:** раздел «Задачи (Канбан)» в группе Заявки → `TasksBoardSection` (CRUD колонок, меток, автоархив). Добавлен импорт `Tip`.
- **tips.ts:** 12 новых записей (calendar/archive/template/repeat/settings).

### 18.12.2026 · task 165 · Канбан задач (полная реализация)
- **Права:** `tasks.cards` (view/create/edit/status/delete, hasSeeAll), `tasks.cards.delete` (action), `tasks.columns` (настройки), `settings.tasks`. Добавлены в `src/core/permissions.ts`.
- **API:** `src/http/tasks.ts` — CRUD колонок, меток, карточек, перемещение, наблюдение, комментарии, чеклисты, бейдж, `my-counts` (assigned/created/watching/overdue/all).
- **Core:** `src/core/tasks.ts` — `createCard()` (вставка, sort = max+65536, уведомления); `createTaskForBooking()`.
- **Compat:** `src/core/tasksCompat.ts` — `hasOpenTask()` / `openTasksForLead()` проверяют оба источника.
- **Shell:** вкладка «Задачи» между Касса и БП. Оболочка: `src/http/shell.ts`, `public/shell-app.js` (badge + SSE обновление).
- **Клиент:** `TasksPage.tsx` — DnD (@dnd-kit/core), 4 режима (assigned/created/watching/all), фильтры по метке/приоритету/сроку, мобильный scroll-snap. `CardWindow.tsx` — детали, чеклисты, комментарии (Ctrl+Enter), наблюдение, приоритет, срок, архивирование.
- **Маршрут:** `/crm/tasks` в `App.tsx`.
- **Compat-замена:** `leadRules.ts` и `engine.ts` теперь создают задачи через `createCard()` в `staff_cards`. `loadLeadTasks` в `conditions.ts` читает оба источника. `important.ts` добавляет просроченные kanban-карты в «Важное».
- **Manager:** `manager.ts` читает `staff_cards` вместе с `crm_lead_tasks`.
- **Crm:** `move-with-task` вызывает `createTaskForBooking()`.
- **Feed:** Widgets «Мои задачи» — реальные данные из `/tasks/my-counts`.
- **Tips:** `tips.ts` — 13 новых записей для канбана.

## Открытые баги
- Перетаскивание колонок не реализовано (только карточки).
- Быстрое меню (✎) на карточке — не реализовано.

## Следующее
- **24.12.2026:** собрано ТЗ 205 (канбан и окно задачи по макету `docs/reference/maket-visual-2026-12-24/`).
- **24.12.2026, список Сергея (42 пункта).** ТЗ 202 (имена колонок, перемещение, новая доска; собрано), ТЗ 205 (вид, окно задачи, перетаскивание колонок, закреплённые названия, Типы задач). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - п.22 Канбан 2: визуал доски и модалки задачи сильно отличаются от образца; нет создания других досок; все настройки канбана — внутри канбана (видят уполномоченные); ПКМ для модалки. Сергей пришлёт скриншоты — ТЗ после них. п.31 цикличные задачи (дейлики, виклики, месячные) — из чек-листа Менеджера, создаются только в окне задачи, без настроек в Настройках.
- Перетаскивание порядка колонок.
- Крон `/run/tasks-due` добавить в cron-job.org (каждые 5 мин, POST).
- Полный перенос `crm_lead_tasks` → удаление legacy-таблицы (после того как старые правила мигрируют).
- **Старые черновики (не актуальны после 165):**
- **ТЗ 130 переписать под эту механику (04.12.2026)** — после «собирай». Схема (черновик):
  - `staff_board_columns` (без board_id): name, color, sort, is_done, is_collapsed_default, is_archived — настраивает admin.
  - `staff_card_labels`: name, color, sort, is_archived — в Настройках.
  - `staff_cards`: column_id, title, description, sort double, created_by, assignee_ids, watcher_ids, label_ids, start_at, due_at, remind_before_min, is_done, done_at, repeat jsonb, repeat_parent_id, next_run_at, is_template, files, is_archived.
  - `staff_card_checklists` (card_id, title, sort) и `staff_card_checklist_items` (checklist_id, text, done, assignee_id, due_at, sort double).
  - `staff_card_events` (comment / created / moved / assigned / due / edited / checklist / archived / done).
  - Права: `tasks` (всем), `tasks.all` (admin), `settings.tasks` — колонки, метки, шаблоны (admin).
  - Крон `/run/tasks-due` (15 мин): напоминания, просрочка, создание повторяющихся.
  - Уведомления (колокольчик ТЗ 129): назначили, комментарий, напоминание/просрочка, отметили выполненной (постановщику).
