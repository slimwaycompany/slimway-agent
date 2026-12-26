# Модуль: Задачи (канбан)

Чат в claude.ai: «Спроектировать канбан и базу знаний» · Файл: `docs/modules/tasks.md`

## Назначение
Один общий канбан задач студии. Механика и вид — как в Trello (образец: `templates/канбан/`, сохранённые страницы доски). Каждый сотрудник видит канбан в режиме постановщик / исполнитель / наблюдатель.

## Где код
- **Сервер:** `src/http/tasks.ts` — все `/kviz/api/tasks/*` эндпоинты (колонки, метки, доска, карточки, перемещение, наблюдение, комментарии, чеклисты, файлы, бейдж, my-counts, staff).
- **Сервер:** `src/http/links.ts` — `GET /kviz/api/links/resolve?items=kind:id,...` — метки-чипы документов.
- **Core:** `src/core/tasks.ts` — `createCard()`, `moveCard()`, `createTaskForBooking()`.
- **Compat:** `src/core/tasksCompat.ts` — `hasOpenTask()`, `openTasksForLead()` — проверяют оба источника (`staff_cards` + `crm_lead_tasks`).
- **Клиент:** `kviz/client/src/pages/crm/tasks/TasksPage.tsx` — Trello-доска (@dnd-kit/core DnD) + `CreateTaskModal` + `MyTasksPanel`.
- **Клиент:** `kviz/client/src/pages/crm/tasks/CardWindow.tsx` — окно карточки (детали, чеклисты, вложения, ссылки-чипы, комментарии, наблюдение, архивирование).
- **Клиент:** `kviz/client/src/pages/crm/tasks/BoardsModal.tsx` — выбор/создание/удаление досок (SQL-198).
- **Клиент:** `kviz/client/src/pages/crm/tasks/TasksBoardSettingsPanel.tsx` — настройки доски внутри канбана (право tasks.boards).
- **Клиент:** `kviz/client/src/components/DocLinkChip.tsx` — `DocLinkText` (чипы ссылок в тексте), `copyDocLink` (копировать ссылку).
- **Маршрут:** `/kviz/crm/tasks` → `TasksPage` в `App.tsx`.

## Таблицы
- `staff_boards` — доски: `id, name (1–80 зн.), background (green|blue|purple|orange|red|grey, not null), member_ids uuid[], is_default, is_archived, sort, created_by, created_at` — SQL-198 guard.
- `staff_board_columns` — колонки доски: `id, name, color, sort, is_done, is_collapsed_default, is_archived, board_id, created_at`.
- `staff_card_labels` — метки: `color, sort, is_archived`.
- `staff_cards` — карточки: `id, branch_id, column_id, title, description, priority (low|medium|high), sort double, assignee_ids uuid[], watcher_ids uuid[], label_ids uuid[], due_at **timestamptz**, start_at timestamptz, remind_before_min int, is_done, done_at, done_by, check_result, review_requested_at, review_requested_by, is_archived, archived_at, source (manual|booking_move|automation|legacy_task|process|feed|template|repeat), files jsonb [{path,name,mime,size,by,at}], lead_id, client_id, created_by uuid (nullable=система), created_by_name, is_template, template_name, repeat_rule, repeat_parent_id, next_run_at, reminded_at, overdue_notified_at, updated_at, created_at`.
- `staff_card_checklists` — чеклисты: `id, card_id, title, sort`.
- `staff_card_checklist_items` — пункты чеклиста: `id, checklist_id, text, done, done_at, assignee_id, due_at, sort`. ⚠️ **Нет `title` и `is_done`** — только `text` и `done`.
- `staff_card_events` — события и комментарии: `id, card_id, kind, user_id, user_name, text, data, created_at`. ⚠️ **Нет `author_id`, `author_name`, `body`, `meta`**. kind: `comment, created, moved, assigned, due, edited, checklist, archived, done, attachment, label`.

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).**
- **Несколько досок (04.12.2026).** Есть дефолтная (`is_default`) и дополнительные. Видимость: участник доски/автор видят все задачи на своей; дефолтная доска — только свои задачи (assignee/creator/watcher) без участия.
- **createCard / moveCard (24.12.2026, task 217).** Единая точка создания (`src/core/tasks.ts:createCard`): принимает board_id или column_id, подставляет первую колонку, если не указана. Без исполнителя — ставит автора. Система передаёт `created_by: null`. `moveCard` синхронизирует `is_done/done_at/done_by` при переходе в/из колонки `is_done`.
- **due_at — timestamptz (24.12.2026, task 217).** Сравнивается с текущим UTC-моментом (`new Date()`). Прежний хак `T18:59:00Z` убран из tasksDue.
- **Файлы — бакет task-files (24.12.2026, task 217).** Путь `tasks/<card_id>/<uuid>.<ext>`. Метаданные в `staff_cards.files` jsonb. Доступ: участник задачи; путь проверяется по files, а не от клиента. Удаляет загрузивший, автор задачи или admin.
- **Ссылки-чипы (24.12.2026, task 217).** `GET /kviz/api/links/resolve?items=kind:id,...` — возвращает метку для чипа с проверкой права. Клиент: `DocLinkChip.tsx` заменяет `?open=kind:id` в тексте комментариев на кликабельный чип. Оболочка: KIND_TAB расширен (rko, pko, measure), дублирующий обработчик open-entity удалён, URL-роутинг при загрузке (`?open=` → openEntity).
- **Колонки и метки настраивает Сергей сам (04.12.2026)** — в Настройках.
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

### 26.12.2026 · task 235 · createCard async, bulk checklist, paste, optimistic toggle

- `src/core/tasks.ts`: `createCard` — event insert и notify теперь fire-and-forget (`void`), карточка возвращается сразу.
- `src/http/tasks.ts`: `POST /checklists/:id/items` принимает `texts: string[]` (bulk до 100 строк); единичный `text` по-прежнему работает.
- `kviz/client/src/pages/crm/tasks/CardWindow.tsx`: `toggleCheckItem` — оптимистичное обновление чекбокса в `setCard`; `addChecklistItem` принимает массив строк; новый `handleItemPaste` — вставка многострочного текста распадается по строкам; `<Tip id="tasks.checklist_paste">` на поле ввода.

### 26.12.2026 · task 232 · Пункты задач в каталоге доступов, право на вкладку
- `src/core/permissions.ts`: добавлены `tasks.cards` (view/create/edit/status/delete, охваты own–network), `tasks.boards` (view/create/edit/delete), `tasks.columns` (edit), `tasks.calendar` (view), `tasks.templates` (view/edit), `tasks.repeat` (edit), `tasks.archive` (view/edit), `settings.tasks` (view/edit).
- `src/http/shell.ts` `hasTasks`: вкладка «Задачи» показывается при `tasks.cards view`; охват собственных записей зависит от scope (`own` = свои и назначенные, `branch`/`city`/`network` шире); для пользователей без новых прав — прежняя логика.

### 25.12.2026 · task 231 · closeLabelDone переносит карточку в колонку «Готово»
`src/core/deviceService.ts`: `closeLabelDone` ищет `is_done=true`-колонку через `column_id → staff_board_columns.board_id`, затем вызывает `moveCard()` и `emitLive({topic:'tasks'})`. Если доска не имеет done-колонки, делает прямой update (прежнее поведение) и пишет warn в лог.

### 25.12.2026 · task 221 · tasks-due теперь запускает планировщик сервера
`src/core/scheduler.ts`: задача `tasks-due` — интервальный слот каждые 15 мин. `runJob('tasks-due', 'cron')` вызывается из cron-эндпоинта и из планировщика.

### 25.12.2026 · task 217.1 ч.4+6+8 · review UI, файлы в комментарии, copyDocLink замера, тесты

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`**:
- ч.4: добавлены `review_requested_at`, `check_result` в `CardDetail`; badge «Ждёт проверки» в заголовке; кнопки «Принять» / «Вернуть» для автора задачи (`getCurrentUser()`) + диалог с обязательным комментарием; вызов `patch({ review_accept: true })` / `patch({ review_return: true, comment })`.
- ч.6: `compressImage()` — canvas-resize изображений >800 КБ до 1600px JPEG 0.82; `uploadFiles()` — загружает до 10 за раз, сжимает каждый; `type="file" multiple`; Ctrl+V в окне карточки → вставка изображений из буфера; иконка `ImageIcon` для картинок в списке вложений; файл-кнопка 📎 в области комментария, `commentFiles` state; paste в textarea; при отправке комментария сначала загружает файлы, добавляет «📎 filename» в текст.

**`kviz/client/src/pages/measure/NewMeasurePage.tsx`**: кнопка «🔗 Скопировать ссылку» в результате замера — `copyDocLink('measure', result.m.id)`.

**`src/http/tasks.test.ts`** (новый): 7 тестов `nextRunAt` — daily, weekly (UTC+5), weekdays, monthly, every_n_days, until, legacy freq.

**`package.json`**: добавлен `tsx src/http/tasks.test.ts` в `npm test`.

### 25.12.2026 · tasks 223ebdc..10fa48b · task 217.1 · права, режим «Все», вкладки досок, UTC+5

**`src/core/tasks.ts`**: добавлены `canSeeCard()` и `canEditCard()` (SessionLike, card, boardMemberIds). `countMyActiveTasks(userId, branchId)` — единственная функция для бейджа (незавершённые, не шаблон, исполнитель).

**`src/http/tasks.ts`**: добавлен `getCardForAccess(cardId, branchId)` — загружает карточку + member_ids её доски для проверки прав. Права применены на всех маршрутах: watch, events, checklists, items, files. Для `/checklists/:id` и `/items/:id` — поиск card_id через промежуточные таблицы. Файлы GET — `canSeeCard`; POST/DELETE — `canEditCard`. `GET /tasks/boards` — показывает автору, участникам, основную всем. `GET /tasks/board` — 403 на чужую не-основную доску.

**`src/http/kviz.ts`**: бейдж `tasks` через `countMyActiveTasks`.

**`kviz/client/src/pages/crm/tasks/TasksPage.tsx`**: режим `'all'` по умолчанию для всех (убран маппинг `all→assigned` для non-supervisor). Вкладки досок под тулбаром с кнопкой «+ Доска»; последняя доска сохраняется в `localStorage`. Список досок загружается при монтировании и обновляется после закрытия `BoardsModal`.

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`**: при смене срока отправляется `T23:59:00+05:00`; отображение через `Asia/Yekaterinburg`.


### 25.12.2026 · tasks a9b6dfd..68d93ec · task 217.1 ч.6–7 · EntityModalRouter, copyDocLink везде, мобильная доска

**`kviz/client/src/components/EntityModalRouter.tsx`** (новый) — выделен из ReportsPage: `RefundDocModal`, `CashDocModal`, `RefundDocByIdModal`, `EntityModalRouter`. `EntityModalRouter` обрабатывает `rko/pko/sklad_doc/refund/sale` инлайн; неизвестные виды → `window.parent.postMessage` и `onClose()`.

**`kviz/client/src/components/DocLinkChip.tsx`** — `postOpenEntity` теперь диспатчит `CustomEvent('app:open-entity')` на `window` вместо `postMessage` родителю → чипы открывают модалку прямо внутри вкладки.

**`kviz/client/src/App.tsx`** — слушает `app:open-entity`, рендерит `EntityModalRouter` через `<Suspense>` (ленивый импорт).

**`kviz/client/src/pages/reports/ReportsPage.tsx`** — удалены локальные `RefundDocModal`, `CashDocModal`, `RefundDocByIdModal`, `EntityModalRouter` (~120 строк), импортируются из `EntityModalRouter.tsx`.

**copyDocLink добавлен:** `CashDocsJournal.tsx` (кнопка 🔗 у РКО/ПКО), `SchedulePage.tsx` (BookingDetailModal), `SkladPage.tsx` (SkladDocModal), `BpCardModal.tsx`, `LeadDrawer.tsx`, `ClientsPage.tsx`.

**DocLinkText добавлен:** `BpCardModal.tsx` (комментарии), `LeadDrawer.tsx` (активность), `PostCard.tsx` (тело/комментарии), `TeamChatWindow.tsx` (сообщения).

**`kviz/client/src/pages/crm/tasks/TasksPage.tsx`** — `TouchSensor` с `delay:300, tolerance:5` (long-press drag); колонки `flex:'1 1 260px'`; на мобильном обёртка колонки `width: calc(100vw - 32px)`; `CreateTaskModal` полноэкранный при ≤640px; `BottomPanel` скрывает подписи кнопок при ≤400px.

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`** — полноэкранный (`position:fixed; inset:0`) при `window.innerWidth ≤ 640`.

### 25.12.2026 · task 217.0 · хотфикс: доска задач не открывается, убрана подпись меток

**`src/http/tasks.ts`** — `GET /tasks/board`: убрано `.eq('board_id', boardId)` у `staff_cards` (такой колонки нет). Вместо этого: `colIds` из `colsRes.data`, фильтр `.in('column_id', colIds)`. Нет колонок → ранний возврат `{columns:[], cards:{}, counts:{0}}`. `crm_clients.select('id,name')` → `select('id,full_name')` и `c.name` → `c.full_name` при наполнении `clientNames`.

**`src/http/tasksDue.ts`** — повторяющиеся карточки: убран `board_id` из `.select(...)`. Ветка `if (c.board_id)` удалена — доска теперь всегда ищется через `column_id → board_id` из `staff_board_columns`. Добавлена проверка ошибки запроса с логом `colErr.message`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`** — убрана обёртка `<div flexDirection=column>` вокруг фильтра «Все метки» и подпись `Метки на ЧЧ:ММ`. Выпадающий список теперь прямой потомок фильтр-бара, на одной линии с соседними.

### 24.12.2026 · tasks 9402f17..3d99cc9 · task 217: механика, постановка, Мои задачи, файлы, ссылки

**`src/core/tasks.ts`**: `createCard(opts)` — единая функция создания (board_id или column_id, нет исполнителя → автор, система → created_by:null); `moveCard(cardId, targetColumnId, sort, userId, userName)` — синхронизирует is_done/done_at/done_by по is_done колонки, пишет событие moved/done.

**`src/http/tasks.ts`**: `GET /tasks/my` — группировка по UTC+5: Просрочено/Сегодня/Завтра/На неделе/Позже/Без срока; `POST /tasks/cards` — через createCard(); `PATCH /tasks/cards/:id` — серверные поля (is_template, done_at, done_by, reminded_at, review_*, archived_at) не принимает от клиента; column_id/is_done → moveCard(); файловые маршруты: `POST/GET/DELETE /tasks/cards/:id/files` через multer + bucket task-files.

**`src/http/links.ts`** (новый): `GET /kviz/api/links/resolve?items=kind:id,...` — до 20 пар, проверка прав, метки для чипов. Поддерживаемые виды: task, bp, lead, client, sklad_doc, rko, pko, sale, refund, measure, booking.

**`src/http/tasksDue.ts`**: due_at как timestamptz (убран хак T18:59:00Z); overdue сравнивается с new Date(); правильные поля event (user_id, user_name, text) и checklist items (text, done); пагинация страницами (page_size 100); repeat-копии не наследуют repeat_rule; notify() проверяет error; emitLive только после успеха.

**`src/core/permissions.ts`**: добавлен tasks.boards в каталог прав, все наборы с tasks.columns получают tasks.boards.

**`src/core/automation/engine.ts`, `src/core/leadRules.ts`**: created_by: null вместо строки 'system'.

**`kviz/client/src/pages/crm/tasks/TasksPage.tsx`**: `CreateTaskModal` — большое окно постановки (название, Важная, описание, колонка, исполнители, срок+время, напоминание, метки, check_result, Ctrl+Enter, dirty-check); `MyTasksPanel` — переключатель Мне/Поставил/Наблюдаю, группы с подписями, свёрнутый блок «Готовые».

**`kviz/client/src/pages/crm/tasks/CardWindow.tsx`**: исправлено чтение колонок (`{columns:[]}` вместо массива); startCard — вторая незаконченная колонка; finishCard → `patch({is_done})`, moveCard на сервере; вложения (секция «Вложения», upload/download/delete, drag-drop); DocLinkText в комментариях; «Копировать ссылку» в меню «Ещё».

**`kviz/client/src/components/DocLinkChip.tsx`** (новый): `DocLinkText` заменяет `?open=kind:id` в тексте на кликабельный чип; `copyDocLink` — копирование ссылки.

**`public/shell-app.js`**: KIND_TAB расширен (rko, pko, measure); дублирующий обработчик open-entity удалён; URL-роутинг при загрузке — `?open=kind:id` → openEntity + history.replaceState.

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

## Сделано (хвосты)

### 27.12.2026 · task 242 · перенос карточки — ошибка видна

- **`src/http/tasks.ts` PATCH /tasks/cards/:id/move:** `moveCard()` писал `staff_cards.done_by` (SQL-242 добавляет колонку). До выполнения SQL — 500 без сообщения. Теперь try-catch с `console.error` и ответом 500 `{ error: 'Не удалось переместить карточку: ...' }`.
- **SQL-242 (Сергей добавляет колонку `done_by` в `staff_cards`)** — после этого перенос в «Готово» начнёт работать штатно.

## Открытые баги
- 24.12.2026 (по коду): напоминания и просрочки не доходят: `notify()` делает upsert по `dedupe_key`, а индекс из SQL-177 частичный, база отклоняет, ошибка не проверяется. Исправляют SQL-217 и ТЗ 217.
- 24.12.2026 (по коду e4416f8, на сайте не проверено): новая задача пропадает с «Моих», завершённая исчезает, перенос в «Готово» не завершает, «Начать» и «Переместить» пустые, колонки всех досок смешаны, ошибки молчат, шаблоны, повтор и автоматизации отклоняет база. Список: `docs/plan-2026-12-24-4-tz.md`, п.6 → ТЗ 217.
- Перетаскивание колонок не реализовано (только карточки).
- Быстрое меню (✎) на карточке — не реализовано.

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 231 (автозакрытие переводит в «Готово»), 232 (вкладка «Задачи» выдаётся правом), 235 (чек-листы и создание без ожидания).
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 217: починить механику доски и окна, большое окно постановки и ссылки (долг 215). Обсуждается первым. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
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
