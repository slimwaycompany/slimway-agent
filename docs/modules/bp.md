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
- **Файлы**: хранятся в Supabase Storage `bp-files/{cardId}/{filename}`; в `bp_cards.files` — массив объектов `{name, url, size, uploaded_at}`.
- **Реалтайм**: мутации шлют `emitLive({ topic: 'bp.changed' })`; доска слушает через `useLive(['bp.changed'])`.
- **Права**: `bp.{process}` — создание и базовые действия; `bp.{process}_approve` — согласование и перевод в терминальные стадии.
- **uuid**: `randomUUID()` из `crypto` (Node.js built-in) — `uuid` пакет не установлен.
- **audit log**: `crm_audit_log` — fire-and-forget (без await), ошибка не блокирует ответ.

## Возвраты (task 121)
Процесс «Возвраты» (`bp.refunds`) управляется из того же `BpPage.tsx` в отдельном пункте навигации. API — в `src/http/crm.ts` (`/kviz/api/crm/refund-requests`). Это отдельный механизм (не через `bp_cards`), использует таблицы `crm_refund_requests`, `crm_refund_request_items`.

## Сделано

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
- Нет

## Следующее

### 08.12.2026 · Правки Сергея: итог «ровно / не ровно» и фильтры → собрано в **ТЗ 134** (`docs/tasks/134-bp-result-filters-expense-fields.md`, SQL-134 там же), ⏳ ждёт выполнения

**1. Итог «ровно / не ровно» для Z-отчёта и приёма смены** (слова Сергея: «вдруг касса кривая и её уже не исправишь — надо, чтобы было разделение»)
- При переводе карточки `z_report` или `shift_accept` в «Успех» (кнопкой или перетаскиванием) — обязательный выбор: «Ровно» / «Не ровно». Без выбора перевод не проходит (DnD открывает модалку, как для `requireComment`).
- «Не ровно» — комментарий обязателен (что не сошлось и почему закрыли так).
- Хранить в `bp_cards.data.result` = `'even' | 'uneven'` (+ `data.result_by`, `data.result_at`) — SQL не нужен. Если для отчётов/фильтров понадобится колонка — `result text check (result in ('even','uneven'))`, SQL выдаёт чат.
- Отличие от `has_discrepancy`: тот считается автоматически по цифрам (покупюрник ≠ ожидаемой сумме), а `result` — решение проверяющего, итоговое. Автофлаг показывать подсказкой в окне выбора («по цифрам расхождение N ₸») и по умолчанию предлагать «Не ровно», если расхождение есть.
- Карточка в «Успехе»: плашка зелёная «Ровно» или красная «Не ровно» (на доске и в окне карточки). Старые карточки без `result` — без плашки.
- В отчётах «Закрытия смен (Z)» и «Приёмы смен» — колонка «Итог» и итоги: сколько ровно / не ровно, сумма расхождений по «не ровно».

**2. Фильтры на досках БП** — панель над канбаном (период уже есть), фильтры хранить в URL, кнопка «Сбросить», те же фильтры в разделе «Бизнес-процессы» в Отчётах. Выбор сотрудника — список из `/api/bp/users`.
- **Отметка на смене** (просьба Сергея: «по времени есть, по имени нету»): сотрудник (кто отметился), должность, стадия.
- **Закрытие смены (Z)** (просьба Сергея): итог ровно / не ровно / без итога, кто закрывал (сдаёт), стадия. Предложение: + кто проверял, «есть автоматическое расхождение» да/нет.
- **Приём смены** (просьба Сергея): итог ровно / не ровно / без итога, кто принимал, стадия. Предложение: + кто проверял, есть расхождение да/нет.
- **ЗРС** (предложение, ждёт ответа Сергея): вид оплаты, статья расходов, кто берёт деньги, автор (кто создал, если не он же), стадия, сумма от–до, закрывашка есть / нет, «долг по закрывашке» (одобрено больше N дней назад, файла нет — по умолчанию 3 дня), кто одобрил/отказал, поиск по тексту причины.
- **Заявления клиентов** (предложение): стадия, клиент (поиск как в Кассе) / «без клиента», от кого (поиск по тексту), кто принял (автор), кто разобрал, «в работе дольше N дней» (просрочка, по умолчанию 3), поиск по причине и тексту.
- **Возвраты** (`crm_refund_requests`, предложение): статус (`new`, `approved`, `rejected`, `done`, `cancelled` — значения из check-ограничения), клиент, кто оформил заявку, кто согласовал/отказал, сумма от–до, способ выплаты (наличные / безнал — по `crm_payment_methods.kind`), с удержанием или без, «одобрено, но не проведено в Кассе» (approved дольше N дней).
**3. Новые поля в окне создания ЗРС** (просьба Сергея 08.12)
- **Вид оплаты** (обязательно): «Наличные» / «Безнал» / «На усмотрение бухгалтера» → `data.pay_kind` = `'cash' | 'cashless' | 'accountant'`.
- **Кто заполняет** — автор, подставляется сам (`author_user_id`/`author_name`), менять нельзя.
- **На кого заполняется** — сотрудник, который получает деньги и отчитывается закрывашкой (`subject_user_id`/`subject_name`); по умолчанию «я», можно выбрать другого из `/api/bp/users`.
- **Цель** (обязательно) — зачем расход, текст → `title` (бывшая «Причина»).
- **Статья расходов** (обязательно) — выбор из списка → `data.expense_item`. Предложение: справочник статей в Настройках (добавить/переименовать/скрыть), стартовый список: Хозтовары и уборка; Канцелярия; Ремонт и обслуживание оборудования; Расходники для процедур; Продукты/вода/чай; Реклама и маркетинг; Курьер и доставка; Связь и интернет; Аренда и коммунальные; Обучение; Прочее. Хранение справочника (своя таблица или настройка) — решить при сборке ТЗ, SQL пишет чат.
- На доске и в карточке показывать статью и вид оплаты; в отчёте ЗРС — колонки и итоги по статьям.

- Допустимые стадии `bp_cards.stage` (check): `new, review, rework, success, considering, approved, wait_docs, clarify, in_work, rejected`; процессы `bp_cards.process`: `checkin, z_report, shift_accept, expense, client_statement`.

### Ранее
- База знаний (task 132): KB-статьи для BP-процессов
- Уведомления при переводе карточки (notify → `app_notifications` через liveBus)
