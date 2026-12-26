# Модуль: Бизнес-процессы (BP)

Чат в claude.ai: «CRM: касса» · Файл: `docs/modules/bp.md`

## Назначение
Вкладка «Бизнес-процессы»: канбан-доска (DnD) с 5 процессами — отметка на смене, Z-отчёт (закрытие кассовой смены), приём смены, заявка на расход (ЗРС), заявление от клиента. Возвраты — отдельный пункт (task 121).

## Где код

### Сервер
- `src/core/bpProcesses.ts` — конфиг всех 5 процессов: стадии, переходы, права, дефолтные периоды, `DENOMINATIONS`
- `src/http/bp.ts` — Express-роутер: `GET /kviz/api/bp/users`, `GET /kviz/api/bp/positions`, `GET /kviz/api/bp/shifts/closed-last`, `GET /kviz/api/bp/shifts/:id/totals`, `GET /kviz/api/bp/badges`, `GET /kviz/api/bp/:process/cards`, `GET /kviz/api/bp/cards/:id`, `POST /kviz/api/bp/cards`, `PATCH /kviz/api/bp/cards/:id`, `POST /kviz/api/bp/cards/:id/move`, `POST /kviz/api/bp/cards/:id/comment`, `POST /kviz/api/bp/cards/:id/files?kind=`, `DELETE /kviz/api/bp/cards/:id/files/:idx`, `GET /kviz/api/bp/reports/:process`; экспортирует `createCheckinCard()` и `updateCheckinCard()` для `shifts.ts`
- `src/http/shifts.ts` — при `POST /shifts/start` вызывает `createCheckinCard()`, при `POST /shifts/end` вызывает `updateCheckinCard()`
- `src/core/permissions.ts` — блок `bp.*`: bp.refunds, bp.checkin, bp.z_report, bp.shift_accept, bp.expense, bp.client_statement + `_approve` варианты; блок `reports.bp_*` для отчётов

### Клиент
- `kviz/client/src/pages/crm/BpPage.tsx` — левая навигация по процессам, выбор доски, BpBoard + раздел «Возвраты»
- `kviz/client/src/pages/crm/bp/BpConfig.ts` — зеркало серверного конфига на клиенте; типы `BpProcessConfig`, `BpStage`, `BpTransition`; `formatMoney()`
- `kviz/client/src/pages/crm/bp/BpBoard.tsx` — канбан-доска: фильтр дат, `@dnd-kit` drag-and-drop, `DroppableCol`, `DraggableCard`, `CardChip`, реалтайм через `useLive(['bp.changed'])`
- `kviz/client/src/pages/crm/bp/BpCardModal.tsx` — правая панель карточки: поля, файлы, история событий, комментарии, кнопки переходов
- `kviz/client/src/pages/crm/bp/BpCreateModal.tsx` — создание карточки с формами под каждый процесс: `ZReportForm` (покупюрный счётчик + выбор смены), `ShiftAcceptForm` (покупюрный счётчик), `ExpenseForm`, `ClientStatementForm`
- `kviz/client/src/pages/crm/bp/CheckinShiftBar.tsx` — панель отметки на смене: статус смены, камера-модалка (фото → роль), «Начать/Закончить смену», только с доверенного устройства
- `kviz/client/src/pages/reports/ReportsPage.tsx` — 5-я колонка «Бизнес-процессы» + компонент `BpReportSection`
- `kviz/client/src/App.tsx` — маршрут `/crm/bp/*` → `BpPage`

## Таблицы
- `bp_cards` — карточки BP: `id`, `process_key`, `stage`, `no` (auto), `title`, `author_user_id`, `subject_user_id`, `subject_name`, `amount`, `denominations jsonb`, `shift_id`, `has_discrepancy`, `fields jsonb`, `files jsonb[]`, `approver_name`, `decided_at`, `comment`, `branch_id`, `created_at`, `updated_at`
- `bp_card_events` — журнал событий карточки: `id`, `card_id`, `event_type` (created/moved/commented/file_added/file_deleted), `from_stage`, `to_stage`, `actor_name`, `comment`, `created_at`
- Supabase Storage: бакет `bp-files` (private) — вложения карточек

## Процессы и стадии

| Ключ | Название | Дефолтный период | Стадии |
|------|----------|-----------------|--------|
| `checkin` | Отметка на смене | today | new → review → success/rejected |
| `z_report` | Z-отчёт | today | new → review → rework → success/rejected |
| `shift_accept` | Приём смены | today | new → review → rework → success/rejected |
| `expense` | ЗРС | week | new → in_work → approved/rejected |
| `client_statement` | Заявление клиента | month | new → considering → clarify → success/rejected |

**Терминальные стадии** (без перетаскивания): `success`, `rejected`

**Правило расхождения**: Z-отчёт и приём смены — `has_discrepancy = true` если покупюрная сумма ≠ ожидаемой (`shift.expected_cash`)

## Ключевые решения
- **Checkin как BP-карточка**: при `POST /shifts/start` автоматически создаётся `bp_cards` с `process_key='checkin'`; при `POST /shifts/end` — карточка переводится в стадию `success`. Таким образом отметки на смене отражаются в канбан-доске.
- **DnD-переходы**: если переход требует `requireComment` или `requireFile` — открывается модалка карточки вместо прямого перевода.
- **Покупюрный счётчик**: `DENOMINATIONS = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]`; сумма считается клиентом и сервером независимо; расхождение с `shift.expected_cash` → `has_discrepancy: true`.
- **Файлы**: хранятся в Supabase Storage `bp-files/{cardId}/{filename}`; в `bp_cards.files` — массив объектов `{name, orig_name, url, download_url, size, kind, uploaded_at}`.
- **Автоимя файла**: `bpFileName()` в `src/core/bpProcesses.ts` формирует `<Префикс>_<БрanchCode>_<DD.MM.YYYY>[_<Клиент>].<ext>`; ЗРС — оригинальное имя; дубли деduplicируются суффиксами _2, _3.
- **compressImage**: клиентская библиотека `kviz/client/src/lib/compressImage.ts`; mode=photo (≤900 KB, 1600px), mode=scan (≤1 MB, 2200px); применяется во всех upload-точках кроме InBodyScanPage и TvScreenEditor.
- **FileThumbs**: компонент `kviz/client/src/components/FileThumbs.tsx`; grid thumbnails + lightbox (Esc/←/→, скачать, удалить, PDF-iframe); бейджи kind (checkin_in/z_report/terminal).
- **Реалтайм**: мутации шлют `emitLive({ topic: 'bp.changed' })`; доска слушает через `useLive(['bp.changed'])`.
- **Права**: `bp.{process}` — создание и базовые действия; `bp.{process}_approve` — согласование и перевод в терминальные стадии.
- **uuid**: `randomUUID()` из `crypto` (Node.js built-in) — `uuid` пакет не установлен.
- **audit log**: `crm_audit_log` — fire-and-forget (без await), ошибка не блокирует ответ.

## Возвраты (task 121)
Процесс «Возвраты» (`bp.refunds`) управляется из того же `BpPage.tsx` в отдельном пункте навигации. API — в `src/http/crm.ts` (`/kviz/api/crm/refund-requests`). Это отдельный механизм (не через `bp_cards`), использует таблицы `crm_refund_requests`, `crm_refund_request_items`.

Новые поля `crm_refund_requests` (task 233): `extra_amount numeric`, `extra_comment text` — дополнительные удержания/доплаты.
Новые права: `bp.refund_terms` (edit) — изменение условий удержания до одобрения.
Новый эндпоинт: `POST /kviz/api/crm/refund-requests/preview` — расчёт без сохранения; `PATCH /refund-requests/:id/terms` — правка удержания.

## Сделано

### 26.12.2026 · task 235 · refund.changed + BpPage RefundsKanban useLive

- `src/http/kviz.ts`: `/crm/refund` пути возвращают `['refund.changed', 'kassa.changed', 'clients']`.
- `kviz/client/src/pages/crm/BpPage.tsx`: `RefundsKanban` добавлен `useLive(['refund.changed', 'bp.changed'], load)`.

### 26.12.2026 · task 233 · Заморозка всех, передача через RPC, остаток, удержание в возврате

**`src/http/bp.ts`**: «Заморозка» → `freezeClient`, «Передача» → RPC `crm_plan_transfer` с `p_items`, backward-compat для старых карточек. Возврат: `getPlanBalances` + fee/extra из cardData.

**`kviz/client/src/pages/crm/bp/BpCreateModal.tsx`**: форма передачи — toggle «Весь остаток» / «Частично» с отдельными полями по каждой строке состава (`crm_client_plan_items`); форма возврата — удержание %, пересчёт занятий, полный возврат, доп. сумма с направлением (удержать/доплатить), live preview через `/refund-requests/preview`.

**`src/core/permissions.ts`**: добавлен `bp.refund_terms`.

### 25.12.2026 · task 230 · видимые ошибки в BpBoard/BpCardModal/BpCreateModal, доступ к статьям расходов

- `kviz/client/src/pages/crm/bp/BpBoard.tsx`, `BpCardModal.tsx`, `BpCreateModal.tsx`: все вызовы `apiPost`/`apiGet` обёрнуты в `try/catch(ApiError)`, ошибки показываются через `toast.error()`.
- `src/http/bp.ts`: `GET /kviz/api/bp/expense-items` — проверка доступа расширена: принимает `canDo(session, 'finance.rko', 'create')` и `canDo(session, 'finance.pko', 'create')`; исправлен TS2345 (`can()` не принимал `'create'` — заменено на `canDo()`).

### 24.12.2026 · task 204 · Визуал колонок воронки и досок БП по макету

**`kviz/client/src/pages/crm/BoardShared.tsx`** — `StageArrowHeader` переписан: убран SVG-полигон стрелки, заменён прямым `<div>` с `borderRadius: 'var(--r-sm) var(--r-sm) 0 0'`, высота 38px; цвет текста через `textColorForBg()`.

**`kviz/client/src/pages/crm/BpPage.tsx`** — `DroppableRqCol`: фон `var(--col)`, `borderRadius: 'var(--r-lg)'`, drop-highlight через `outline`; вкладки типов процессов: контейнер `var(--surface-muted)`, активная `var(--seg-on-bg)/var(--seg-on-text)`.

**`kviz/client/src/pages/crm/bp/BpBoard.tsx`** — `DroppableCol`: фон `var(--col)`, `borderRadius: 'var(--r-lg)'`, drop-highlight через `outline`, кнопка «+ Создать» без фона.

**`kviz/client/src/pages/crm/FunnelPage.tsx`** — `StageColumn`: фон `var(--col)`, `borderRadius: 'var(--r-lg)'`, drop-highlight через `outline`; бюджет 13px bold; кнопки «Просрочено»/«Без задачи» используют `var(--on-primary)`.

**`kviz/client/src/pages/crm/SkladPage.tsx`**, **`ServicePage.tsx`**, **`tasks/TasksPage.tsx`**, **`IdeasPage.tsx`** — сегментные вкладки: `var(--surface-muted)` контейнер, `var(--seg-on-bg)/var(--seg-on-text)` активная, убраны белые и прочие hardcoded цвета.

**`kviz/client/src/tips/tips.ts`** — добавлены `funnel.col.budget`, `funnel.col.overdue`.

### 24.12.2026 · task 202 · Убрана полоса отметки с доски «Checkin»
**`kviz/client/src/pages/crm/bp/BpBoard.tsx`**: убран импорт `CheckinShiftBar` и условный рендер `{cfg.key === 'checkin' && <CheckinShiftBar />}`. Доска с карточками отметок остаётся; кнопка «Отметиться» — только в профиле сотрудника через `CheckinModal`.

### 24.12.2026 · task 201 · Выпадашки BP во всех режимах меню
`public/shell-app.js`: `getSbMenuItems` для `bp` теперь читает `window.SW_TAB_ITEMS.bp` (экспортировано из IIFE) и фильтрует по правам — выпадающий список процессов работает в режимах «Панель» и «Группы».

### 24.12.2026 · task 195 · Новый вид досок, контекстное меню

**`kviz/client/src/pages/crm/bp/BpBoard.tsx`**: `CardChip` на `--card-glass`; `DroppableCol` использует `StageArrowHeader` из `BoardShared`; `DraggableCard` обёрнут в `CtxMenu` с пунктами «Открыть» и «Дальше по этапу»; функция `nextStageFor(card)` вычисляет первый доступный переход.

**`kviz/client/src/pages/crm/BpPage.tsx`**: `StageArrowHeader` в `DroppableRqCol`; вкладки типов процессов; `DraggableRq` обёрнут в `CtxMenu` с «Открыть».

### 23.12.2026 · task 193 · CheckinShiftBar embedded-режим, CheckinModal
`CheckinShiftBar` принял проп `embedded?: boolean` — при `true` убирает `background` и `borderBottom` внешнего контейнера. Создан `CheckinModal.tsx` — диалог 440px с заголовком «Отметка на смене» и `<CheckinShiftBar embedded />` внутри. Открывается через `App.tsx` при получении `sw-checkin-open` postMessage от оболочки.

### 23.12.2026 · task 190 · Кнопка «Изменить» в BpCardModal; «Пересчёт купюр»; BP_STAGE_EDITABLE

**`kviz/client/src/pages/crm/bp/BpCardModal.tsx`:** кнопка «Изменить» (показывается при `rights.can_edit_fields`), открывает форму с полями из `editable_fields`; поля вне списка — показаны как readonly; сохранение через PATCH `/kviz/api/bp/cards/:id` с `expected_updated_at`; каждая правка фиксируется в событиях карточки. Кнопка «Исправить суммы» переименована в «Пересчёт купюр».

**`src/core/bpProcesses.ts`:** `BP_STAGE_EDITABLE` — для `z_report.new` и `z_report.rework` добавлен `data.comment`.

### 23.12.2026 · task 184 · Правка карточки по этапам и правам, z-fix, is_deleted, branch_id из смены

**`src/core/bpProcesses.ts`:** экспортирован `BP_STAGE_EDITABLE` — map `${proc}.${stage}` → `{editableFields, canFilesAdd, approverFilesAdd?}`; добавлены конфиги для всех этапов 5 процессов.

**`src/http/bp.ts`:**
- `bpCardRights(session, card)` → `{can_view, can_edit_fields, can_files_add, can_files_delete, moves, editable_fields}` — единое место расчёта прав на карточку; возвращается в `GET /cards/:id` как `card.rights`.
- `bpIsWorkerOnStage(session, card, cfg)` — проверяет, является ли пользователь «рабочим» этапа (автор/субъект карточки ИЛИ право `bp.proc.stage.edit` с охватом `branch_id`).
- Upload/delete файлов: `bpCardRights().can_files_add / .can_files_delete` вместо хардкоженных условий; branch_id для имени файла берётся из `card.branch_id` (не из сессии).
- Move: `bpIsWorkerOnStage` вместо `isAuthor`; developer добавлен в исключение «нельзя одобрить свою карточку»; проверка `last_fix.by` (кто последним фиксил Z, не может сам одобрить); анти-дубль: `.eq('stage', fromStage).select('id')` → 409 если пусто.
- Новый эндпоинт `POST /kviz/api/bp/cards/:id/z-fix` (idempotent 'bp.z_fix'): вызывает RPC `bp_z_fix`, переводит коды ошибок в русский текст.
- `createZReportCard`: `branch_id` теперь из `crm_cash_shifts.branch_id` (не хардкод `FIRST_BRANCH_ID`).
- `createCheckinCard`: `branch_id` и `photo_in_path` из одного запроса `staff_shifts`.

**`src/http/feed.ts`, `src/http/important.ts`:** `is_archived` → `is_deleted` на фильтрах `bp_cards` (баг — в таблице только `is_deleted`); добавлен `.eq('is_deleted', false)` в счётчик mine.

**`kviz/client/src/pages/crm/bp/BpCreateModal.tsx`:** `kind: 'z_report'` → `kind: 'z'` в двух местах (file upload).

**`kviz/client/src/components/CashCounter.tsx`** (новый): покупюрный счётчик с diff-строкой «Излишек/Недостача»; используется в KassaPage и BpCardModal.

**`kviz/client/src/pages/crm/KassaPage.tsx`:** `CloseShiftWithDoc` использует `<CashCounter>` вместо инлайн-таблицы.

**`kviz/client/src/pages/crm/bp/BpCardModal.tsx`:** права из `card.rights`; баннер «Возвращено на доработку» (last rework comment); кнопка «Исправить суммы» для z_report; z-fix модал с `CashCounter` + терминал + комментарий; `canFilesAdd/Delete` из прав; min-height 44 на кнопках переходов.

**`kviz/client/src/tips/tips.ts`:** 5 новых ключей (`bp.z_fix.btn`, `bp.z_fix.counter`, `bp.rework.banner`, `bp.files.kind`, `bp.card.rights`).

**`src/core/permissions.ts`:** описание действия `edit` → «Работать в этапе: файлы, поля, отправка дальше».

**`src/core/bpCardRights.test.ts`** (новый): 13 тестов на `BP_STAGE_EDITABLE` и `BP_PROCESS_MAP`, все проходят.

**⚠️ Ожидает SQL-184:** функция `bp_z_fix` (исправляет суммы Z-отчёта в `bp_cards.data` и `crm_cash_shifts.counted_cash/difference`).

### 23.12.2026 · task 183 · Звук shift_start при создании checkin-карточки

**`src/http/bp.ts`:** после успешного `idempotent('bp.card')` для процесса `checkin` — `emitLive({ topic: 'sound', sound: 'shift_start', users: [session.id] })`. Звук получает только создавший карточку сотрудник (targeted SSE по `users`).

### 21.12.2026 · ТЗ 175 · Статьи РКО/ПКО: kind, code, is_system (ожидает SQL-175)

**`src/http/bp.ts`:** `GET /expense-items` — добавлены `kind,code,is_system` в select; параметр `?kind=expense|income`; fallback на базовые колонки при ошибке PGRST204 (SQL-175 ещё не выполнен). `POST /expense-items` — принимает `kind` (default 'expense'). `PATCH /expense-items/:id` — блокирует rename для `is_system=true` статей. **Ожидает SQL-175:** колонки `kind,code,is_system` в `bp_expense_items`.

### 19.12.2026 · ТЗ 174 · Бейджи опоздания/«Вовремя» в БП-отметке, фильтр «Все/Опоздали/Вовремя»

**`kviz/client/src/pages/crm/bp/BpBoard.tsx`:**
- `CardChip`: читает `card.staff_shifts.late_minutes` и `left_early_minutes`; показывает цветные бейджи «Опоздал Nмин» (красный), «Ушёл раньше Nмин» (жёлтый), «Вовремя» (зелёный) — только если `staff_shifts` присутствует в карточке.
- Фильтр «Все / Опоздали / Вовремя» — кнопки в тулбаре, только для `cfg.key === 'checkin'`; клиентская фильтрация `filteredCards` по `late_minutes`.

**`src/http/bp.ts`:** `GET /bp/:process/cards` для `checkin` теперь делает `.select('*,...,staff_shifts(started_at,ended_at,...,late_minutes,left_early_minutes)')` — данные о пунктуальности приходят вместе с карточкой.

### 19.12.2026 · ТЗ 168 · Серверная печать Z-отчёта; BpCardModal переключён на эндпоинт

**`src/http/bp.ts`:** новый `GET /kviz/api/bp/cards/:id/print/z_report` — загружает `bp_card` (process=z_report, закрытый), считает `cashIn/cashOut/cashLeft` из `data`, строит `vars` с `kassa_name` и `cnt()` по купюрам; вызывает `renderDoc('z_report', vars)`. Импорт `renderDoc` из `./docs`.

**`kviz/client/src/pages/crm/bp/BpCardModal.tsx`:** `ZReportAutoFields` теперь принимает `cardId` и делает `GET .../print/z_report`; клиентский `closingDocHtml` убран из этого файла. Для этого `BpDataFields` прокидывает `cardId` в `ZReportAutoFields`.

### 16.12.2026 · ТЗ 156 · Новые фильтры на доске БП; убран дубль заголовка

**`BpBoard.tsx`:** добавлены быстрые кнопки периода «Сег.» / «Нед.» / «Мес.» (считают даты UTC+5); текстовый поиск `f_q` по имени субъекта и автора; multi-select стадии `f_stage` (чекбоксы по `cfg.stages`); все новые параметры передаются в URL и включены в `activeFilters` / `clearFilters`.

**`bp.ts`** (GET /bp/:process/cards): `stage` теперь поддерживает comma-separated → `.in()` при нескольких, `.eq()` при одном; `f_q` → `.or('subject_name.ilike.%...%,author_name.ilike.%...%')` с экранированием `%_`.

**`BpPage.tsx`:** удалён дублирующий `<div>` с `{active.label}` над `<BpBoard>` (строка уже рендерится в тулбаре доски).

### 16.12.2026 · task 155 · БП: убрать «Провести возврат», добавить хинт «Одобрено. Возврат проводит касса.»

**`kviz/client/src/pages/crm/BpPage.tsx`**: удалён метод `executeRefund` и состояния `executing`/`cashNegErr`. В `handleDragEnd` убран переход `approved → done` (теперь просто `toast.info`). В панели детали заявки: убран блок CASH_NEGATIVE-ошибки, убрана кнопка «Провести возврат»; для `status==='approved'` добавлен зелёный хинт «Одобрено. Возврат проводит касса.» Кнопка «Разрешить в минус» осталась.

### 14.12.2026 · task 140.4.3 · Заявление «Возврат средств» — абонемент в форме, сумма по правилам кассы

**`kviz/client/src/pages/crm/bp/BpCreateModal.tsx`** (`ClientStatementForm`):
- useEffect для загрузки планов теперь срабатывает и для «Возврат средств», не только для «Передача абонемента».
- Добавлено поле `refundAmount` (необязательная «Сумма к возврату, ₸»).
- Добавлен выпадающий список абонемента — тот же `GET /api/crm/clients/:id/plans`, активные статусы.
- Валидация: если у клиента есть планы — абонемент обязателен; если планов нет и суммы нет — ошибка.
- В `data`: `client_plan_id`, `client_plan_name`, `refund_amount` (nullable).

**`src/http/bp.ts`** (триггер «Возврат средств», переход «В работе»):
- Читает `cardData.client_plan_id` (фоллбек `cardData.plan_id`); если нет ни абонемента, ни суммы — 400.
- По абонементу: `crm_client_plans.sale_id/sale_item_id/sessions_total/sessions_left`; `paid_amount` из `crm_sale_items.total` по `sale_item_id`.
- Расчёт инлайном (`calcRefund`): `fee_on=true, fee_percent=30, recount_visits=true, full_refund=false`.
- Insert включает все calc-поля (`fee_amount, visits_used, visits_amount, calc_amount`), `sale_item_id`; убрано лишнее `refund_amount`.

### 14.12.2026 · task 140.4.2 · Охваты BP; Z-карточка с автором; заявление → правильный insert возврата

**`src/http/bp.ts`**:
- `GET /bp/:process/cards`: доступ проверяется через `bpViewOfProcess` (процесс ИЛИ любой этап); собственный фильтр — `bpMaxViewScope === 'own'` (ранее некорректно проверял `approvePerm + seeAll`).
- `GET /bp/cards/:id`: тот же `bpViewOfProcess`.
- `createZReportCard`: принимает `closedByUserId?` (4-й аргумент), пишет `author_user_id`/`subject_user_id` при создании Z-карточки. Вызов в crm.ts передаёт `session.id`.
- Переход «Возврат средств» → «В работе»: insert в `crm_refund_requests` исправлен — правильные колонки (`status:'new'`, `created_by: session.id` UUID, `created_by_name`, `bp_card_id`, `paid_amount`, `calc_amount`, `approved_amount`, `refund_amount`), `sale_id` берётся из `crm_client_plans` (nullable после SQL-140.4.2).

### 14.12.2026 · task 140.4.1 · Применены права v3 на доске и в /move

**`src/http/bp.ts`** — `GET /kviz/api/bp/:process/cards`: не-approver без `see_all(cfg.basePerm)` теперь получает `.or('author_user_id.eq.<id>,subject_user_id.eq.<id>')` — доска показывает только свои карточки (раньше «Видеть: Личное» игнорировалось). `POST /kviz/api/bp/cards/:id/move`: `isApprover = canDo('bp.<proc>.<toStage>','status') || can(cfg.approvePerm,'edit')` — сотрудник с правом «Переводить в этот этап» для конкретной стадии может двигать карты, не имея общего `approve`.

### 11.12.2026 · task 139.2.1 · Хотфикс: transferred_to_plan_id 'pending'

**`src/http/bp.ts`**: первый update при передаче абонемента писал `transferred_to_plan_id: 'pending'` в uuid-поле → update падал, передача не проходила. Убрано; `transferred_to_plan_id` по-прежнему выставляется вторым update после создания нового плана.

### 10.12.2026 · task 139.2 · Триггеры заявлений при переходе в «Успех»

**`src/http/bp.ts`** (`PATCH /kviz/api/bp/cards/:id/move`): при переводе `client_statement` → `success` выполняется действие по `statement_type` ровно один раз (guard `!cardData.applied_at`). Требуется право `bp.client_statement_approve`. При ошибке карточка НЕ переводится в `success` (возвращается 400).

| `statement_type` | Действие |
|---|---|
| `freeze` | RPC `crm_plan_freeze` для всех планов клиента в статусах `active`/`not_activated`; обновляет `crm_clients.freeze_until` |
| `transfer` | Списывает `sessionsToTransfer` с исходного плана, создаёт новый `crm_client_plans` (source='manual') для получателя; заполняет `transferred_from_plan_id`/`transferred_to_plan_id` |
| `refund` | Создаёт запись в `crm_refund_requests`, сохраняет `refund_request_id` в `data` карточки |
| `complaint`, `other` | Без действий |

После успешного действия в `card.data` добавляются `applied_at`, `applied_by`, `apply_result='ok'`.

**Таблицы:** `crm_client_plans` — `transferred_from_plan_id uuid`, `transferred_to_plan_id uuid` (SQL-139.2).

**Также:** `GET /kviz/api/crm/clients/:id/bp` — список `bp_cards` и `crm_refund_requests` по клиенту (JSONB-поиск по `data->>'client_id'` и `data->>'recipient_client_id'`); право `crm.view_client`.

### 10.12.2026 · task 139 · Кнопка «Создать РКО» в карточке ЗРС

**`kviz/client/src/pages/crm/bp/BpCardModal.tsx`**: в разделе `expense` при стадии `approved` и `pay_kind === 'cash'` и наличии права `finance.rko` (edit) появляется кнопка «Создать РКО». Открывает `CashDocsJournal` в боковом оверлее с предзаполненными: сумма из карточки, получатель = `subject_name` ЗРС, основание = «Расход по ЗРС № N: цель», `expense_card_id`.

### 09.12.2026 · task 137 · Слияние Смены→Отметки, авто-карточка Z при закрытии кассы, канбан возвратов, возврат в минус, Передача абонемента, выпадашка навигации

**Сервер (`src/http/bp.ts`):**
- Экспортирует `createZReportCard(cashShiftId, closingDoc, session)` — создаётся при `/close-with-doc`; дубль по `cash_shift_id` отсекается.
- Новый фильтр `stmt_type` для `/bp/:process/cards` и `/bp/reports/:process` — по `data->>'statement_type'`.
- `POST /kviz/api/bp/z-report/backfill` — создаёт Z-карточки для старых закрытий без карточки (в стадии `success`).
- `GET /kviz/api/bp/:process/cards`: для `checkin` и отчётов — `see_all` фильтрует своих vs всех; смена включает `status`, `sheet_synced_end`.
- `GET /kviz/api/bp/reports/:process`: новый фильтр `stmt_type`.

**Сервер (`src/http/shifts.ts`):**
- `PATCH /kviz/api/shifts/:id` — право `bp.checkin_approve` или admin; пишет событие в `bp_card_events` («Смена изменена») и `crm_audit_log`.

**Сервер (`src/http/crm.ts`):**
- `cashInShift(shiftId)` — общая функция подсчёта наличных в открытой смене.
- 409 `CASH_NEGATIVE` в `/refund` и `/refund-requests/:id/execute` при недостатке наличных.
- `POST /kviz/api/crm/refund-requests/:id/allow-negative` — право `kassa.refund_negative`.
- `POST /kviz/api/crm/clients/:id/plans` — возвращает активные абонементы клиента.

**Сервер (`src/core/permissions.ts`):**
- Новое право `kassa.refund_negative`; `reports.bp_checkin` имеет `hasSeeAll: true`; `reports.shifts` помечен устаревшим.

**Клиент (`BpPage.tsx`):**
- Убрана левая панель (`bp-sidebar`); навигация — выпадающий список в заголовке страницы (desktop+mobile).
- `RefundsSection` заменён `RefundsKanban` — 4-колонный DnD (@dnd-kit), чипы, правая панель, `allow_negative`, CASH_NEGATIVE обработка.

**Клиент (`BpCreateModal.tsx`):**
- `ClientStatementForm` полностью переписан: поиск клиента из `crm_clients` или свободный текст; тип «Передача абонемента» (список абонементов, получатель, кол-во); «Заморозка» (дата + дни); «Возврат средств» (подсказка).
- Типы: `Возврат средств`, `Передача абонемента`, `Заморозка`, `Жалоба`, `Другое` («Перенос занятий» больше не создаётся, только показывается в старых карточках).

**Клиент (`BpBoard.tsx`):**
- Новый фильтр `f_stmt_type` для `client_statement` доски.

**Клиент (`BpCardModal.tsx`):**
- Автоматически созданные Z-карточки (есть `data.closing_no`) показывают покупюрник, все суммы, кнопку «Печать».

**Клиент (`ReportsPage.tsx`, `BpReportSection`):**
- В checkin: колонки «Начало/Конец/Часов», пометка «! не в таблице», кнопка редактирования смены, итого по месяцам.
- В z_report: колонки «№ закрытия», «Открыл», «Закрыл», «Ожидаемые», «Фактически», «Разница», кнопка «Печать».
- Удалены `ShiftsSection` и `KassaClosingsSection`; `shifts` и `kassa-closings` убраны из `REPORT_COLUMNS`.

**Клиент (`SettingsPage.tsx`):**
- Раздел «Инструменты БП» (кнопка backfill Z-карточек).

**Клиент (`SkladPage.tsx`):**
- Убрана левая панель; навигация — выпадающий список в заголовке.

**Оболочка (`public/shell-app.js`):**
- Выпадающие меню на вкладках BP, Склад, Замеры; hover 150/250 мс на десктопе, tap на мобиле.
- `sw-navigate` postMessage → iframe navigate via React Router.

**`kviz/client/src/App.tsx`:** обработчик `sw-navigate` → `navigate(path)`.

**SQL-137 (выполнен Сергеем):** поля `minus_allowed_by`, `minus_allowed_by_name`, `minus_allowed_at`, `minus_amount` в `crm_refund_requests`; перенос прав `kassa.closings → reports.bp_z_report`, `reports.shifts → (устарело)`.

### 09.12.2026 · task 136 · Фото отметки в карточке, FileThumbs, compressImage, автоимя файла, фикс дублей напоминаний

**Сервер (`src/http/bp.ts`):**
- `GET /api/bp/cards/:id` для process=checkin: бакет исправлен `staff-photos` → `shift-photos`.
- `createCheckinCard()`: копирует фото смены из `shift-photos` в `bp-files/checkin/{cardId}/`, создаёт запись в `files[]` с `kind='checkin_in'` и авто-именем.
- `POST /api/bp/cards/:id/files`: сохраняет `name` (авто) и `orig_name` (оригинальное); лимит поднят до 1,5 МБ.
- `signFiles()`: возвращает `url` (inline) и `download_url` (с `{ download: name }`).
- Лимит upload в `src/http/checkin.ts`: 500 KB → 1,5 MB.

**Сервер (`src/core/bpProcesses.ts`):**
- `bpFileName({ process, cardDate, subjectName, statementType, clientName, branchCode, ext, existingNames })` — чистая функция авто-именования файлов; ЗРС возвращает пустую строку (original).

**Клиент:**
- `kviz/client/src/lib/compressImage.ts` — новая библиотека; `compressImage(input, mode)` + `fmtBytes()`.
- `kviz/client/src/components/FileThumbs.tsx` — новый компонент grid+lightbox.
- `BpCardModal.tsx` — compress в `uploadFile()`, файлы через `<FileThumbs>`, фото отметки через `<FileThumbs>`.
- `BpCreateModal.tsx` — compress перед upload.
- `CheckinShiftBar.tsx` — compress в `capturePhoto()`.
- `FeedPage.tsx`, `ChatsPage.tsx`, `ClientsPage.tsx`, `measure/ClientPage.tsx` — compress перед upload.

### 08.12.2026 · task 134 · Итог ровно/не ровно, фильтры, поля ЗРС, статьи расходов

**Сервер (`src/http/bp.ts`):**
- Переход `review→success` для `z_report` и `shift_accept` требует `result` = `'even' | 'uneven'` в теле; при `'uneven'` комментарий обязателен. Результат сохраняется в `bp_cards.data` (ключи `result`, `result_by_name`, `result_at`), текст события дополняется «Итог: ровно/не ровно».
- `GET /kviz/api/bp/:process/cards` и `GET /kviz/api/bp/reports/:process`: новые фильтры `subject_id`, `author_id`, `decided_by`, `result`, `pay_kind`, `expense_item_id`, `amount_min/max`, `discrepancy`, `overdue_days`.
- `GET /kviz/api/crm/refund-requests`: фильтры `q`, `amount_min/max`, `stale_days`.
- `GET/POST/PATCH /kviz/api/bp/expense-items` — CRUD справочника статей расходов (таблица `bp_expense_items` SQL-134); 503 если SQL не выполнен.
- `src/core/permissions.ts` — добавлены `settings.expense_items`; расширен блок `sklad` (8 прав).

**Клиент:**
- `BpConfig.ts` / `bpProcesses.ts` — флаг `requireResult: true` на переходе `review→success` для `z_report` и `shift_accept`.
- `BpBoard.tsx` — drag-end с `requireResult` открывает inline `ResultDialog` (две крупные кнопки, комментарий, по умолчанию «Не ровно» если `has_discrepancy`). Плашка Ровно/Не ровно на чипе карточки. Фильтры в URL (`f_subject_id`, `f_result`, `f_pay_kind`, `f_item_id`, и др.).
- `BpCardModal.tsx` — выбор итога перед кнопкой «Успех»; плашка в заголовке; поля `subject_name`, `expense_item_name`, `pay_kind` в `BpDataFields`.
- `BpCreateModal.tsx` — `ExpenseForm`: поля «Кто заполняет», «На кого», «Цель», «Статья расходов», «Вид оплаты» (3 кнопки), Сумма, Примечание.
- `SettingsPage.tsx` — раздел «Статьи расходов (ЗРС)» в группе «Продажи» (право `settings.expense_items`); `branchSection` + поле «Сокращение» (short_code).
- `BpPage.tsx (RefundsSection)` — фильтры q, amount_min/max, stale_days.
- `ReportsPage.tsx (BpReportSection)` — колонка «Итог» (z_report, shift_accept) + итоги «Ровно N / Не ровно N / Сумма расхождений»; колонки «Статья», «Вид оплаты» для expense; фильтр по итогу.

**SQL-134 (выполнен Сергеем):** таблица `bp_expense_items`; индексы `bp_cards_proc_date_idx`, `bp_cards_result_idx`.

### 08.12.2026 · task 131.1 · Хотфикс: фото отметки, новые формы Z-отчёта и приёма смены

**Серверные изменения:**
- `src/http/shifts.ts` + `src/http/checkin.ts` — снята жёсткая проверка роли `call_center`/`consultant`; теперь принимается любая строка; добавлен фоллбэк: если роль не в расписании — берётся из `app_positions` пользователя; `roleLabel` теперь передаёт имя должности как есть; в insert смены добавлен `position_id`
- `src/http/bp.ts` — три новых эндпоинта: `GET /kviz/api/bp/positions` (активные должности), `GET /kviz/api/bp/shifts/:id/totals` (сумма наличных + безнала для закрытой смены); `POST .../files` принимает `?kind=...`; `GET /api/bp/cards/:id` для process=checkin обогащает карточку фото URL из `staff-photos` + `shift_started_at`, `shift_ended_at`, `shift_role`

**Клиентские изменения:**
- `CheckinShiftBar.tsx` — загружает должности из `/api/bp/positions`; роль сменена с `'call_center'|'consultant'|''` на `string`; пикер-кнопки заменены на `<select>` из реальных должностей
- `BpCreateModal.tsx` — `ZReportForm` полностью переписана (13 полей: кто сдаёт, дата, смена, наличные по отчёту (авто), в кассе, по терминалу, расхождения, безнал аналогично, руководитель, 2 обязательных файла); `ShiftAcceptForm` переписана (кто принимает, дата, смена, купюрник, разница с подсветкой, комментарий при расхождении, Z-отчёт файл); `submitWithFiles()` создаёт карточку и загружает файлы через `?kind=`
- `BpCardModal.tsx` — `BpDataFields` обновлён: checkin показывает фото/роль/время; z_report и shift_accept распознают новый (`cash_report`) и старый (`expected_cash`) форматы; старый формат — блок «Данные старого формата»; `deleteFile` заменён с `confirm()` на `showConfirm()`

**SQL-131.1 (выполнен Сергеем):** снят check-constraint на `staff_shifts.role`, добавлена колонка `staff_shifts.position_id UUID`.

### 05.12.2026 · task 131 · Бизнес-процессы: checkin, Z-отчёт, приём смены, ЗРС, заявление + отчёты

**Сервер:**
- `src/core/bpProcesses.ts` (новый) — конфиг 5 процессов, стадии, переходы, `DENOMINATIONS`
- `src/http/bp.ts` (новый, ~550 строк) — полный REST API BP; `createCheckinCard()`/`updateCheckinCard()` экспортируются
- `src/http/shifts.ts` — интеграция: `createCheckinCard()` при старте смены, `updateCheckinCard()` при завершении
- `src/core/permissions.ts` — добавлены `bp.*` (5 процессов × edit/view + approve), `reports.bp_*` (5 процессов)

**Клиент:**
- `kviz/client/src/pages/crm/bp/BpConfig.ts` (новый) — зеркало серверного конфига + `formatMoney()`
- `kviz/client/src/pages/crm/bp/BpBoard.tsx` (новый) — DnD-канбан + `CheckinShiftBar` для процесса checkin
- `kviz/client/src/pages/crm/bp/BpCardModal.tsx` (новый) — детальная карточка
- `kviz/client/src/pages/crm/bp/BpCreateModal.tsx` (новый) — формы создания для каждого процесса
- `kviz/client/src/pages/crm/bp/CheckinShiftBar.tsx` (новый) — вынесен из `ManagerPage`, камера-модалка, доверенное устройство
- `kviz/client/src/pages/crm/BpPage.tsx` — полная перезапись под новый BP-фреймворк (ранее только возвраты)
- `kviz/client/src/pages/reports/ReportsPage.tsx` — 5-я колонка «Бизнес-процессы», `BpReportSection` (фильтры, таблица, XLSX)
- `kviz/client/src/pages/manager/ManagerPage.tsx` — удалены кнопки «Начать/Закончить смену», добавлена ссылка на `/crm/bp/checkin`
- `kviz/client/src/App.tsx` — маршрут `/crm/bp/*` → `BpPage` с `ErrorBoundary`

## Открытые баги
- 26.12.2026 (Сергей, «запиши»): при перетаскивании на досках БП POST /kviz/api/bp/cards/:id/move отвечает 400 (консоль прода, 15:31). Неизвестно, это ожидаемый запрет или ошибка; проверить, что экран показывает причину.
- Нет

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 230 (статьи расходов при праве на РКО), 233 (заявления: заморозка, передача, возврат с удержанием).
- **24.12.2026, список Сергея (42 пункта).** ТЗ 201 (выпадающий список), ТЗ 202 (убрать отметку из доски), ТЗ 204 (цвета доски). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 190: п.44 «Изменить» должно открывать форму со всеми полями создания: сервер отдаёт `can_edit_fields`/`editable_fields`, `BpCardModal` их не читает.
  - ТЗ 193: п.10 отметка переезжает в окно профиля, в БП остаётся только канбан отметок.
  - п.45 ответ: «Изменить» = работать с карточкой на этапе, «Статус» = принимать карточку в этот этап.
  - п.41 как редактировать документы: посмотреть вместе после 190.
- 22.12.2026: Сергей очистил SQL-запросом тестовые заявления, Z-закрытия, приёмы смены и непроведённый возврат #3 (бэкапы `bak_1222_*`). На переезд та же чистка плюс «Отметка на смене» — `docs/PEREEZD.md`, шаг 12а. После неё не запускать backfill Z-карточек.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - Ответы 22.12 (ТЗ 184): Z правится на «Новые» и «На доработке»; на доработке фото и цифры; сошлось → пометка расхождения снимается; исправленная сумма пишется и в crm_cash_shifts.counted_cash.
  - п.10 настройка «процесс × этап → кто работает с карточкой (файлы, поля, перевод)» вместо жёсткого canEdit в BpCardModal.tsx; сценарий Z: закрыли кассу → фото в БП → на проверку → доработка → ТЗ 184.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** опоздание: план из графика 160, факт из отметки, допуск 15 мин (ТЗ 174).
  - п.4 «Отметка на смене»: метка «Опоздал N мин» / «Вовремя» на карточке → ТЗ 174. п.43 опоздание считается дважды (checkin.ts и staffSchedule.ts, разные допуски и источники) → один расчёт в src/core/staffSchedule.ts.
  - п.14 SQL удаления ошибочной карточки БП (мягко is_deleted / полностью с бэкапом bak_bp_deleted_*) выдан в треде 19.12.
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 155: ✅ сделано.
  - ТЗ 156: ✅ сделано (фильтры БП + убран дубль заголовка).
  - ТЗ 160: опоздания по новому графику смен (5/2, 6/1, 2/2, 1/2, 3/1, ручной), план-факт смен.
- **10.12.2026 — Сергей, ТЗ 139.1/139.2.** 139.1: Z-отчёт — при прикреплении выбор «Z-отчёт»/«Терминал» (Z_Б2_дата / Терминал_Б2_дата), оба обязательны, терминал можно не грузить только если безналичных операций в смене не было; меню БП/Склад/Замеры при наведении в шапке оболочки (выпадашку внутри вкладки убрать); заявления не находили клиентов (`/crm/clients` отдаёт `{items,total}`). 139.2: при одобрении заявления — заморозка всех абонементов (и активного), передача абонемента реально переносит сеансы получателю (меняет решение 09.12 «только запись»), возврат создаёт заявку в «Возвраты» с историей; жалоба — только связь с клиентом; в карточке клиента вкладка «Бизнес-процессы».
- task 138: Отчёты — 4 отдела, Остатки товаров, печать перемещения/акта списания, сумма прописью.
  - **«Смены» убираем** — дублирует «Отметки на смене». Перед удалением сверить логику (отчёт «Смены» в Отчётах, /kviz/api/shifts: правка смены, часы, Google-таблица смен) и перенести в «Отметки на смене» всё, чего там нет. Ничего не сломать.
  - **Возвраты — один.** Возвраты есть и в «Продажах» (Отчёты), и в БП — оставить один (в БП / отчёт в «Отделе контроля качества»).
  - **Закрытие кассы → Z-отчёт.** Логику из «Закрытия кассы» (Продажи: покупюрные ведомости, итоги, печать по шаблону) влить в Z-отчёт БП; отчёт «Закрытия кассы» убрать. Сергей пришлёт скрин закрытия смены для подгонки.
  - **Навигация — выпадающим списком** (как будет у Склада и Замеров): наведение/клик по «Бизнес-процессы» → список процессов → клик → доска процесса на всю ширину. Левую панель процессов убрать.
  - **Фото во всех процессах:** в карточке миниатюра ~400×600 (не строка «имя.формат»), клик — просмотр поверх, не в новом окне. Фото отметки на смене должно сохраняться в карточке процесса (сейчас подгружается отдельно).
  - **Сжатие всех вложений:** фото на смене ≈500 КБ–1 МБ, сканы ≈1 МБ; если исходник меньше — не трогать.
  - **Автопереименование файлов:** <процесс>_<филиал>_<дата>[_клиент]. Отметка_<Имя>_Б2_09.12.2026 · Z_Б2_09.12.2026 · Приём_Б2_09.12.2026 · ЗРС — исходное имя · заявления: Возврат_/Передача_/Заморозка_/Жалоба_/Другое_<филиал>_<дата>, при выбранном клиенте — _<клиент> в конце (Возврат_Б2_09.12.2026_Иванова).
  - **Заявление клиента:** тип «Перенос занятий» → «Передача абонемента» (рабочее название), логику переделать.
  - **Канбан возвратов** сделать как остальные доски БП (DnD, чипы, фильтры).
  - **Возврат в минус кассы:** если в кассе меньше суммы возврата — уполномоченное лицо (право) разрешает провести возврат в минус.
  - **Будущие процессы (ответ Сергея 09.12):** «Опоздание» — к нему бланк «Акт об отсутствии на рабочем месте» (templates/2); «Объяснительная» — тоже отдельный процесс (бланк templates/2/Объяснительная записка.docx).
  - Процессы «чуть доработать»; всё — с учётом мультифилиальности (crm-core.md).
- Уведомления при переводе карточки (notify → `app_notifications` через liveBus)
- Фильтры по должности на доске checkin (position_id через staff_shift_id)
