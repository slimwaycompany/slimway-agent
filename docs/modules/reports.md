# Модуль: Отчёты

Чат в claude.ai: «Отчёты» · Файл: `docs/modules/reports.md`

## Назначение
Вкладка «Отчёты»: доска колонок (Менеджер, Продажи, Клиенты, Маркетинг) — продажи, задачи, смены, Факт дня, Дневной такт, метрики по дням, ЗП, ТБУ, занятия и т. д. Отчёты по замерам и InBody (замеры тела, карточка клиента) — см. [zamery.md](zamery.md). Результаты студии для ТВ — см. [tv.md](tv.md).

## Где код
- `kviz/client/src/pages/reports/ReportsPage.tsx` — главная страница отчётов (колонки: Менеджер, Продажи, Клиенты, Маркетинг)
- `kviz/client/src/pages/reports/OccupancySection.tsx` — секция «Занятия и загруженность»
- `kviz/client/src/pages/MetricsPage.tsx` — вкладка «Воронка»: метрики лидов/визитов/продаж из `fitbase_leads`/`fitbase_visits`
- `src/http/metrics.ts` — API `/kviz/api/metrics/*`: факт дня, дневной такт, данные по воронке; экспортирует `fetchAll`, `groupOrders`, `classifyPurchase`, `opCid`, `OrderRow`, `ContractRecord`, `crmSaleToOrder`, `asCBC`
- `src/http/payroll.ts` — API `/kviz/api/payroll/*`: расчёт зарплат, настройки сотрудника, закрытие/открытие месяца; экспортирует `computePayroll(month)`
- `src/http/fin.ts` — API `/kviz/api/fin/*`: CRUD fin_staff, fin_expense_groups, fin_expense_items, week-input, tbu-summary, tbu; экспортирует `getStaffMap()` (кэш 60 с)
- **`src/lib/reportData.ts`** — data layer для CRM-ветки отчётов: все функции загрузки данных из `crm_*`, `getReportSource()`, `invalidateReportSourceCache()`

## Таблицы
- `fitbase_operations` — продажи/операции из Fitbase; остаётся источником при `reports.source=fitbase`
- `fitbase_leads`, `fitbase_visits` — для воронки (пока только Fitbase-ветка)
- `crm_sales`, `crm_refunds`, `crm_sale_items` — источник при `reports.source=crm` (default)
- `crm_bookings`, `crm_visit_history` — посещения/пробные в CRM-ветке
- `crm_leads` — заявки в CRM-ветке метрик
- `crm_settings` (`reports.source`) — переключатель источника отчётов; `SourceToggleCard` в Настройки → Синк с FB
- `manager_task_done`, `manager_task_templates` — задачи менеджера (вкладка «Менеджер» в отчётах)
- `cash_closings`, `staff_shifts` — смены (вкладка «Менеджер → Смены»)
- `fitbase_contracts` — абонементы клиентов Fitbase: fitbase_id, client_fitbase_id, name, status, price, payment_date, begin_date, activation_date, end_date, raw. Синхронизируется в `/run/fitbase-crm-sync`.
- `metrics_month_plan` — план месяца: `branch_id uuid`, `month date` (ВСЕГДА первое число месяца `YYYY-MM-01`), `leads_plan integer`, `sales_plan numeric`, `updated_by text`, `updated_at timestamptz`. PK `(branch_id, month)`.
- `metrics_day_input` — настройки дня: `branch_id uuid`, `day date`, `budget numeric`, `leads_plan integer`, `sales_plan numeric`, `is_day_off boolean`, `on_shift text[] NOT NULL DEFAULT '{}'`, `updated_by text`, `updated_at timestamptz`. PK `(branch_id, day)`.
- `sync_state` — метки синхронизации (key=`fitbase_ops_synced_at`).
- `metrics_seller_plan` — план по кассиру на месяц: `branch_id uuid`, `month date` (первое число месяца), `seller text`, `sales_plan numeric`, `updated_by text`, `updated_at timestamptz`. PK `(branch_id, month, seller)`.
- `payroll_month_employee` — настройки расчёта зарплаты сотрудника: `branch_id`, `month date`, `employee text`, `shift_rate numeric`, `shifts_count int|null`, `new_sales_pct numeric`, `renewal_pct numeric default 2`, `goods_pct numeric`, `plan_bonus numeric default 30000`, `premium numeric`, `deduction numeric`, `advance numeric`, `note text|null`. PK `(branch_id, month, employee)`.
- `payroll_month_close` — снэпшот закрытого расчёта: `branch_id`, `month date`, `snapshot jsonb not null`, `closed_by text`, `closed_at timestamptz`. PK `(branch_id, month)`.
- `fin_staff` — сотрудники финансового модуля: `branch_id`, `display_name`, `fitbase_name`, `monthly_salary`, `hidden_in_reports bool`, `in_payroll bool`, `is_active bool`, `sort int`, `note`, `updated_by`, `updated_at`. Кэшируется 60 с в `getStaffMap()`.
- `fin_expense_groups` — группы расходов: `id`, `branch_id`, `name`, `level` (revenue/margin/skd), `sort`, `is_active`, `system_key` (salary — спецгруппа), `updated_*`.
- `fin_expense_items` — статьи расходов: `id`, `group_id`, `branch_id`, `name`, `kind` (fixed/pct/week), `amount_month`, `pct`, `pct_base` (revenue_all/revenue_contracts/margin), `sort`, `is_active`, `note`, `updated_*`. kind=week — вводится понедельно.
- `fin_week_input` — недельный ввод статей kind=week: `branch_id`, `week_start date` (четверг), `item_id uuid`, `amount numeric`. UK `(branch_id,week_start,item_id)`.

## Сделано (верхние записи)

### 27.12.2026 · task 241 · Дашборды

- `src/http/dashboards.ts` (новый): `fetchKpis()` — чистая выручка, средний чек, ROAS, ROI за произвольный период из `crm_sales`/`crm_refunds`/`fin_expense_items`; 60-секундный кэш в Map; `NON_EXPENSE_CODES` исключает `safe_in`/`safe_out`; эндпоинты `GET /kpis`, `GET /tbu-summary` (проксирует `computeTbuSummary` из `fin.ts`), CRUD `/saved` (`app_dashboards`, guard 42P01).
- `src/core/permissions.ts`: блок `dashboards` — `dashboards.main` (view) и `dashboards.money` (view/see_all); пресеты fin_director/rop/branch_manager.
- `src/http/fin.ts`: экспортирована `computeTbuSummary()`.
- `src/http/shell.ts` + `public/shell-app.js`: иконка, плейсхолдеры, `hasDashboards`, полная разводка вкладки (TAB_HOME/FRAME/BLOCK, showTab, onclick, applyPermissions, hash).
- `kviz/client/src/App.tsx`: lazy `DashboardsPage` + маршрут `/dashboards`.
- `kviz/client/src/pages/reports/DashboardsPage.tsx` (новый): период-пикер, 4 KPI-карточки (выручка/ср.чек/ROAS/ROI), ТБУ (месяц/неделя/день), BarChart расходов/затрат, LineChart выручки по дням, прогноз, canMoney-гейт, Excel-экспорт.
- `tips.ts`: 8 подсказок `dash.*`. Ждёт SQL-241 (Сергей).

### 26.12.2026 · task 228 · отчёт «Бонусы»

- `kviz/client/src/pages/reports/ReportsPage.tsx`: тип `Section` расширен `'bonuses'`; в REPORT_COLUMNS группа «Отдел финансов» дополнена пунктом `{id:'bonuses', permKey:'reports.bonuses'}`; добавлена функция `BonusReportSection` — период, таблица (клиент/начислено/оплачено/возврат/сгорело/остаток), итоговая строка, CSV, двойной клик → навигация к последней продаже. Graceful-degradation: при 404/пустом ответе просто пусто.

### 26.12.2026 · task 230-3 · исправлен двойной счёт paid/debt в итогах отчёта «Продажи»

- `kviz/client/src/pages/reports/shell/reportFetchers.ts` `fetchSales`: итоги `gtPaid`/`gtDebt` теперь дедуплицируют по `_entityId` — при многооплатной продаже поля `paid_amount`/`debt_amount` были одинаковы на каждой строке, что приводило к задвоению суммы. Тест: `src/http/salesDedup.test.ts`.

### 25.12.2026 · task 230 · кнопка «Создать» в РКО и ПКО, исправлен fmtRefundDate

- `kviz/client/src/pages/reports/ReportsPage.tsx`: `RkoShellSection` и `PkoShellSection` переписаны — проверяют `useCan('finance.rko'/'finance.pko', 'create')`, при наличии права рендерят кнопку «+ Создать»; клик открывает `CashDocModal` с `docId=null` (новый документ).
- `CashDocModal` из `EntityModalRouter.tsx` теперь экспортирован и принимает `docId: string | null`.
- Добавлен `const fmtRefundDate = fmtDate` перед функцией `RefundsSection` (устранён TS2304).
- `src/http/bp.ts`: доступ к `/kviz/api/bp/expense-items` теперь проверяется через `canDo()` (v3) для `finance.rko/create` и `finance.pko/create` — ранее `can()` не принимал `'create'` (TS2345).
- `src/http/finance.ts`: PATCH cash-docs принимает поля `item_id`, `source`, `branch_id`.

### 25.12.2026 · task 218.1 · доделка принципа 1С, документа продажи и поиска

**Часть 1 — ошибки в сделанном (частично):**
- `kviz/client/src/pages/reports/shell/ReportTable.tsx`: исправлен оператор `??` и `||` без скобок → `(f.displayValue ?? f.value) || '(не заполнено)'` (оба вхождения через `replace_all`).
- `kviz/client/src/pages/reports/shell/reportFetchers.ts`: `fetchRefunds` — `_entityKind: 'bp_card'` → `'refund'` (двойной клик открывал БП вместо `RefundDocByIdModal`).
- `kviz/client/src/pages/crm/SkladPage.tsx`: удалён мёртвый код (`showDoc`/`setShowDoc`, `onNew: () => void` из `Journal`; `activeSection` не использовалась); `Journal` теперь без `onNew`.
- `src/http/crm.ts` → диетолог (`~line 6648`): поиск клиентов через `buildOrParts()` вместо ручного `.ilike`.
- `kviz/client/src/pages/measure/ReportsPage.tsx`: фильтр клиентов через `matchClient()` вместо инлайнового `includes`.

**Часть 3 — документ продажи (полностью):**
- Новый компонент `kviz/client/src/components/SaleViewModal.tsx`: шапка (№, дата+время UTC+5, филиал, статус цветом), клик по клиенту → `open-entity`, состав со скидкой, оплаты с датой, список возвратов (кнопки → `open-entity kind=refund`), кнопка «Чек» (скрытый iframe), «Договор» (если `has_plan + client_id`, код `contract_partial` при prepay/installment), «Оформить возврат» (шлёт `kind=refund, id=new:${id}`), «Копировать ссылку» через `copyDocLink`.
- `src/http/finance.ts` → `GET /kviz/api/reports/sale/:id`: обогащён полями `branch_name`, `has_plan`, `refunds[]` (из `crm_refund_requests`), `payments[]` с именами методов через `crm_payment_methods`.
- `public/shell-app.js`: `KIND_TAB.sale` → `'reports'` (было `'cashier'`), `KIND_TAB.refund` → `'bp'`; поиск по `sale` → `openEntity('sale', id)` вместо `postToFrame`.
- `kviz/client/src/App.tsx`: lazy `SaleViewModal`; обработчик `sw-open` с `kind=sale` показывает оверлей поверх контента; локальный `SaleViewModal` из `ReportsPage.tsx` удалён.
- `kviz/client/src/pages/reports/ReportsPage.tsx`: `EntityModalRouter` для `kind=sale` использует импортированный `SaleViewModal` вместо локального.

**Не сделано:** Part 1 (итоги после отбора, печать/Excel с отбором, server-side filters, values, addFilter additive, mobile кнопки, MobileRow мышь, escapeIlike quoted, partial phone, measure/clients сортировка, scopeCoversDoc, phone mask), Part 2 (useRowSelect хук, CashDocsJournal/SkladPage двойной клик), Part 4 (столбцы отчёта Продажи), Part 5 (подключение useClientSearch в NewMeasurePage/ClientPickerModal/KassaPage/SchedulePage/BpCreateModal/возвраты).

### 25.12.2026 · task 218 · принцип 1С в таблицах, окно продажи, чек, поиск телефона

**Часть 1 — поломки (критично):**
- `src/http/finance.ts` → `GET /kviz/api/reports/sale/:id`: исправлены `cashier_name→cashier`, `total_amount→total`; `crm_sale_payments` через отдельный запрос `crm_payment_methods`; различает 404 (PGRST116) и 500.
- `src/http/docs.ts`: маршрут `GET /docs/render/receipt` перенесён выше `/:code` (Express перехватывал «receipt» как `:code`); добавлены права `reports.sales` или `crm.kassa`; импортирован `allow`.
- `kviz/client/src/pages/reports/ReportsPage.tsx`: `SaleDetail` исправлена (cashier, manager, total, debt_amount, unit_price, `payments[]` вместо crm_sale_payments с embedded FK); `SaleViewModal` обновлена.

**Часть 2+3 — 1С-механика и фильтры в ReportTable.tsx:**
- Одиночный клик выделяет строку (мягкий фон) и ячейку (рамка). Двойной клик открывает документ. Enter открывает выделенный, стрелки двигают, Escape снимает.
- `onMouseDown` предотвращает выделение текста при двойном клике.
- Кнопки «▼ Отобрать» и «✕ Кроме» в тулбаре (активны при выделенной ячейке). Правый клик — контекстное меню с теми же пунктами.
- Чипы активных фильтров: `Колонка: Значение ×` и «Сбросить всё». При `truncated` предупреждение «Показаны не все строки, сузьте период».
- Мобиль: короткое касание открывает, долгое (500мс) выделяет.
- Подсказка «Двойной клик открывает документ» с крестиком, сохраняется в localStorage.
- Добавлено поле `values?` в `ReportRow` для будущей серверной фильтрации.

**Часть 5 — документ продажи:**
- Добавлены поля долга, продавца. Кнопки «Чек» (печать через скрытый iframe) и «Копировать ссылку».

**Часть 7 — поиск телефона:**
- Новый `src/lib/phoneSearch.ts`: `escapeIlike()`, `digitsOnly()`, `normalise8to7()`, `buildOrParts()`, `matchClient()`.
- `src/http/measure.ts` → `/measure/clients`: PostgREST `.or()` теперь через `buildOrParts()`, экранирующий `(`, `)`, `%`, `_`, `,`; проверка ошибок каждой из 3 ветвей; limit 50 вместо 10.
- `src/http/crm.ts` → `schedule/client-bookings`: аналогично через `buildOrParts`.
- `kviz/client/src/lib/useClientSearch.ts` — хук с дебаунсом 250 мс, AbortController, функции `fetchMeasureClients` и `fetchCrmClients`.
- `kviz/client/src/lib/matchClient.ts` — клиентская фильтрация по имени (слова в любом порядке) и телефону (цифры, 8→7).
- `ReportsPage.tsx`: фильтры Замеры и InBody через `matchClient` (находит по +7, 8, скобкам).

**Не сделано:** Part 4 (CashDocsJournal/SkladPage в окне вместо панели), Part 6 (столбцы отчёта Продажи), Part 7 (подключение `useClientSearch` в NewMeasurePage/ClientPickerModal/KassaPage/SchedulePage/BpCreateModal), полный SaleViewModal (возвраты, Оформить возврат, Договор).

### 24.12.2026 · task 214 · клик по строке открывает документ
`ReportsPage.tsx`: `EntityModalRouter` — клик по строке с `_entityKind` открывает `CashDocModal`/`SkladDocModal`/`SaleViewModal`/`RefundDocByIdModal` прямо в отчёте. `ReportShell.tsx`: новый prop `renderEntityModal`.

### 24.12.2026 · ТЗ 187.1 этап 3 · Остальные отчёты на ReportShell

**`src/http/crm.ts`**: `/crm/installments` и `/crm/sales/with-debt` — `s` param + `resolveBranches` + `fetchAll` без лимита. `/crm/refund-requests` — двойной режим: с `s` → resolveBranches + fetchAll; без `s` → старый BP-режим (лимит+offset). Import `resolveBranches, parseReportSettings`.

**`src/http/cash.ts`**: `/reports/sales` — `resolveBranches('sales', settings)` вместо `branchId`. Оба запроса (sales + refunds) фильтруют через `resolved.branches`. Import добавлен.

**`src/http/finance.ts`**: `/finance/cash-docs` — `resolveBranches` для branch-scope; `accessFilter().ownerIds` для owner-scope (сохранено). Пагинация 1000-row pages без cap. Import добавлен.

**`src/http/bp.ts`**: `/bp/reports/:process` — `resolveBranches('bp_'+proc)`, `parseReportSettings`; `s.period` → `dateFrom/dateTo`. Import добавлен.

**`reportConfigs.ts`**: добавлены конфиги `bp_z_report`, `bp_shift_accept`, `bp_expense`.

**`reportFetchers.ts`**: добавлены `fetchSales`, `fetchRefunds`, `fetchPrepayments`, `fetchInstallments`, `fetchRko`, `fetchPko`, `fetchBpReport(proc)`.

**`ReportsPage.tsx`**: секции sales/refunds/prepayments/installments/rko/pko/bp-z-report/bp-shift-accept/bp-expense заменены на Shell-варианты. `SalesSection`, `RefundsSection`, `PrepaymentsSection`, `InstallmentsSection` (старые) остались в коде (не удалены — содержат доп. функциональность, которую можно перенести позже). `BpReportSection` сохранён для `bp-checkin` и `bp-client-statement`.

**`scripts/check-report-filters.ts`**: 52/52 тестов (добавлены round-trip тесты для 9 новых отчётов).

### 24.12.2026 · task 196 · Раздел «Автоматика» в Отчётах

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: тип `Section` расширен `'automations'`; новая колонка «Система» в `REPORT_COLUMNS` с записью `{id:'automations', label:'Автоматика', desc:'...', permKey:undefined}` (видна только admin). Новый компонент `AutomationsSection` — выбор периода, загружает `GET /kviz/api/manager/agent-events?from=&to=`, таблица событий агента (job, тип, клиент, действие, dry).

**`src/http/manager.ts`**: новый `GET /kviz/api/manager/agent-events` (requireAdmin) — фильтр по диапазону дат в UTC+5, `agent_events` до 500 строк.

### 23.12.2026 · task 194 · Колонка «Заявление» в таблице возвратов

**`kviz/client/src/pages/reports/ReportsPage.tsx`:** `RefundsSection` — добавлена колонка «Заявление» (дата + автор из `statement_printed_at / statement_printed_by_name`); в tfoot colspan скорректирован 3→4; в Excel-экспорт добавлен столбец «Заявление».

### 23.12.2026 · ТЗ 187.1 этап 1 · Отбор доходит до сервера; Остатки на ReportShell

**`src/core/reportFilter.ts`** (`resolveBranches`, `parseReportSettings`): город теперь сравнивается по `city_id` (или имени если нет id) — то же значение, что отдаёт `filter-options`. 403 только при явном филиале вне охвата; без отбора — все доступные.

**`src/http/cashReports.ts`** (`filter-options`): к складам добавлено поле `branch_id` (для сужения в окне настроек). Ветки `statement` и `flow` убрали обход `req.query.branch_id` — используют только `resolveBranches`.

**`src/http/sklad.ts`** (`stock-at`, `moves`): убраны `.enabled` на `FilterItem` (сервер видит только включённые фильтры). `stock-at` принимает `s=JSON`, циклит по всем filialам, постранично (1000), возвращает `warehouses[].branch_id/branch_name`. `moves` читает филиалы через `resolveBranches`.

**`kviz/client/src/pages/reports/shell/reportFetchers.ts`**: добавлен `settingsToParam()` — все enabled фильтры без labels в JSON. Все fetcher'ы шлют `s=settingsToParam(settings)`. `fetchStock` возвращает `{ rows:[], raw: StockRaw }`.

**`kviz/client/src/pages/reports/shell/ReportSettings.tsx`**: `ActiveFilter.labels?` — имена для строки «Отбор». `formatFilterSummary` показывает labels вместо ids. `FilterOption.meta?` для `city_id`/`branch_id`. Город сужает список филиалов, филиал сужает склады; устаревшие значения удаляются. «Варианты» открывается и при первом заходе (fallback на `defaultSettings(config)`).

**`kviz/client/src/pages/reports/shell/ReportShell.tsx`**: добавлен `renderData` prop.

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: `StockShellSection` на ReportShell с `renderData=StockPivotTable`; `StockPivotTable` — pivot по штрихкоду/имени, многофилиальный вид, итоги по филиалу, `showPrices` через `sklad.money`; печать через `printViaIframe`; Excel через `buildStockExcel`.

**`scripts/check-report-filters.ts`** (новый): 22 теста без БД. Результат: 22/22 passed.

### 23.12.2026 · ТЗ 187 commit 3 · Печать и Excel из ReportShell, мобильный вид, подсказки

**`kviz/client/src/pages/reports/shell/ReportShell.tsx`**: внутренние `handlePrint` и `handleExcel`; `buildPrintHtml()` — HTML A4 (альбом при ≥7 колонок), экранирование HTML, `thead { display: table-header-group }`, подпись «Напечатано: …»; `exportReportExcel()` — XLSX, числа числами, escape `=+−@`, outline grouping через `!rows`; кнопки Печать/Excel всегда при наличии данных. Исправлен bug: `{settingsOpen && <ReportSettings>}` (ранее Dialog.Root open={true} всегда).

**`kviz/client/src/pages/reports/shell/ReportSettings.tsx`**: убран `open` из Props; кнопки → `Modal actions` prop (sticky снизу на mobile).

**`kviz/client/src/pages/reports/shell/ReportTable.tsx`**: `useMobile()` (matchMedia ≤640px); на мобиле — карточный вид (группа с toggle, данные key-value, grand-total).

**`kviz/client/src/pages/reports/shell/VariantsPanel.tsx`**: исправлены `showConfirm` (строка, не объект).

**`kviz/client/src/tips/tips.ts`**: 12 новых ключей `reports.shell.*`, `reports.settings.*`, `reports.variants.*`, `reports.opening.none`, `reports.discrepancy`.

**Не сделано:** Часть 1 (reportFilter.ts, scope/охват) и Часть 2 (cashReports.ts rewrite на report_money_lines) — отдельная задача.

---

**Как добавить новый отчёт в ReportShell:** 1) конфиг в `reportConfigs.ts`; 2) `fetchXxx(settings): Promise<ReportData>` в `reportFetchers.ts`; 3) добавить в `REPORT_COLUMNS` и `section === 'xxx' && <ReportShellSection>` в `ReportsPage.tsx`; 4) право в `permissions.ts`; 5) URL в `NEVER_CACHE_RE` в `dataCache.ts`.

**`report_variants`** (SQL-187): `id, report, name, owner_id, owner_name, is_shared, settings, created_at, updated_at`. API: `GET/POST /kviz/api/reports/variants`, `PATCH/DELETE /kviz/api/reports/variants/:id` в `src/http/reportVariants.ts`.

**`report_money_lines`** (view, SQL-187): `branch_id, ts, account, account_name, line_kind, income, expense, sale_id, sale_number, refund_id, doc_id, doc_kind, client_id, comment, line_id`. Используется в `branch-compare`. Rewrite `cashReports.ts` на эту view — pending.

### 21.12.2026 · ТЗ 175 · Ведомость: начальный остаток из смен + расхождение

**`src/http/cashReports.ts`:** `computeOpening()` для кассового счёта: если нет ручного снэпшота `crm_cash_opening`, берёт `counted_cash` последней закрытой смены перед `fromDate` (не пересчитывает движения — устраняет двойной счёт). Эндпоинт `GET /statement` добавляет поле `discrepancy: {computed, shift_cash, diff}` — разница расчётного закрывающего остатка и баланса открытой смены через `shiftBalance()`.

### 19.12.2026 · ТЗ 166 · Ведомость по кассе и Движение ДС

**`src/http/cashReports.ts`** (новый) — роутер `/kviz/api/cash-reports/*`. Права: `reports.cash_statement` (view/export/print), `reports.cash_flow` (view/export/print, добавлен print), `reports.cash_opening` (edit). 503-гард на `crm_cash_opening` (SQL-166).

Эндпоинты:
- `GET /statement` — ведомость: за период по каждому счёту (opening/income/expense/closing + список документов). `computeOpening()` берёт последний снэпшот `crm_cash_opening` и досчитывает движения от даты снэпшота.
- `GET /flow` — движение ДС: хронологический список с бегущим балансом; discrepancy vs `shiftBalance()`.
- `GET /print?report=statement|flow` — HTML A4 для печати (stub — возвращает заготовку).
- `GET /opening` / `PUT /opening` — CRUD начальных остатков в `crm_cash_opening`.

**`kviz/client/src/pages/reports/ReportsPage.tsx`** — добавлены секции `CashStatementSection`, `CashFlowSection`, `CashOpeningModal`. Права на кнопки через `useAllow`/`useCan`. Mobile-карточки для ≤640px. Excel через SheetJS.

**`src/core/permissions.ts`** — добавлены `reports.cash_statement` и `reports.cash_opening` в PERM_CATALOG и ACCESS_CATALOG; `reports.cash_flow` получил действие `print`; пресеты `fin_director` и `senior_accountant` получили все три права.

**Shortcut:** print HTML — заготовка (возвращает базовый HTML без реальных данных). Полная реализация — отдельная задача.

### 17.12.2026 · ТЗ 160 · Отчёт «Смены: план-факт»

**`ReportsPage.tsx`** (`ShiftPlanFactSection`, новая): секция в колонке «ОКК». Фильтры: период + сотрудник. Загружает `GET /kviz/api/staff-schedule/plan-fact`. Таблица: дата, сотрудник, роль, план нач/кон, факт нач/кон, статус (ok/late/left_early/no_show/off_shift/flexible), минуты опоздания. Итоговая строка: кол-во опозданий, минут, неявок, ранних уходов. Экспорт Excel. Право `reports.shift_plan_fact`. Добавлена в `Section` тип и `REPORT_COLUMNS`.

### 17.12.2026 · ТЗ 157 · Повторная печать в отчёте «Продажи»

**`ReportsPage.tsx` `SalesSection`:** `SalesOp` расширен полями `sale_id`, `client_id`, `pay_mode`, `has_plan`. Добавлена колонка «Печать» в таблицу операций: кнопка «Квитанция» (для не-возвратов, загружает `/kviz/api/docs/render/receipt?sale_id=`), кнопка «Договор» (если `has_plan && client_id`, загружает `contract` или `contract_partial` по `pay_mode`). Общий `salesPrintRef` iframe для печати.

### 16.12.2026 · task 106 · Отчёты «Предоплаты» и «Рассрочки»

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: два новых раздела в отделе «Финансов». `PrepaymentsSection` — загружает `GET /kviz/api/crm/sales/with-debt`, показывает таблицу предоплат (клиент, сумма, оплачено, долг, дата). `InstallmentsSection` — загружает `GET /kviz/api/crm/installments`, показывает платёжный график рассрочек с подсветкой просроченных строк; статусы через `INSTALL_STATUS_LABEL`/`INSTALL_STATUS_COLOR`. Права: `reports.prepayments` и `reports.installments`.

### 16.12.2026 · task 155 · Журнал возвратов как в 1С

**`kviz/client/src/pages/reports/ReportsPage.tsx`** (`RefundsSection`): переписан на журнал в стиле 1С. Единая таблица всех 5 статусов (new/approved/rejected/done/cancelled) с мультиселект-фильтрацией (цветные кнопки-таблетки). Колонки: №, Дата, Клиент, Абонемент, Сумма, Статус, Согласовал, Провёл. Поиск по клиенту и сотруднику. Строка итого в tfoot. Экспорт в Excel по `reports.refunds export`. Двойной клик → `RefundDocModal`: полные данные + 3 кнопки повторной печати (по `reports.refunds print`). Новый тип `RefundRq` добавлены поля `*_printed_at`, `*_printed_by_name`.

### 14.12.2026 · task 145 · Все отчёты на crm_* (слой reportData + source switch)

**`src/lib/reportData.ts`** (новый) — data layer: `getReportSource()` (кэш 30 с, `crm_settings.reports.source`), `invalidateReportSourceCache()`, `salesInRange`, `refundsInRange`, `visitsInRange`, `leadsInRange`, `clientLeadMap`, `crmAllTrialVisits`, `crmContractsByFbClient`, `crmRevByDate`, `classifyCrmSale`, `loadPlanEnds`, `loadStaffKeyMap`.

**`src/http/metrics.ts`** — экспортированы `crmSaleToOrder`, `asCBC`, `fetchAll`, `crmContractsByFbClient`; 7 эндпоинтов `/kviz/api/metrics/*` получили CRM-ветку (fact-day, daybeat, by-day, trials-today, occupancy, sales-timeline, manager-month).

**`src/http/payroll.ts`** — `computePayroll` CRM-ветка: `salesInRange` + `refundsInRange`; тест-продажи через same-day refund по `sale_id`; исторические продажи возвратов загружаются чанками 150.

**`src/http/fin.ts`** — `loadRevByDate` CRM-ветка через `crmRevByDate`; `/fin/fitbase-names` добавляет CRM-имена при `src=crm`.

**`src/http/cash.ts`** — `/cash/today` CRM-ветка: `crm_cash_movements` + `crm_sales` → ops; `/reports/occupancy` CRM-ветка через `visitsInRange`.

**`src/http/manager.ts`** — `/manager/trials-today` CRM-ветка: `crm_bookings (kind=free)` + `crm_visit_history (is_trial=true)`, дедуп по `fitbase_reg_id`, маппинг статусов.

**`src/http/crm.ts`** — 5 новых эндпоинтов:
- `GET/POST /kviz/api/crm/mirror-history` — статус/запуск зеркалирования (Part 2)
- `GET /kviz/api/crm/fb-reconcile?month=YYYY-MM` — сверка fitbase_operations vs crm_sales по датам (Part 5)
- `GET/POST /kviz/api/crm/reports-source` — чтение/запись `crm_settings.reports.source` + flush кэша (Part 6)

**`src/jobs/fitbaseSalesMirror.ts`** — исправлен баг: `job_name` → `job` в `job_runs` insert; добавлены `started_at`/`finished_at`.

**`kviz/client/src/pages/crm/settings/FbSyncSettings.tsx`** — 3 новых карточки: `SourceToggleCard` (переключатель источника отчётов), `MirrorHistoryCard` (статус и запуск зеркалирования), `ReconcileCard` (сверка по месяцу с таблицей по датам).

Источник по умолчанию — `crm`; Fitbase-ветки сохранены за переключателем.

### 10.12.2026 · task 140 · Колонки отчётов по permKey вместо adminOnly

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: убраны флаги `adminOnly` из `REPORT_COLUMNS`; добавлены `permKey` на каждый элемент (например `reports.sales`, `reports.fact_day`, `finance.rko`); фильтр элементов: `isAdmin || (it.permKey && perms[it.permKey])`; `perms` берётся из `PermContext`. Элементы без `permKey` (plan-fact, trial-peak, control2) видны только admin.

### 10.12.2026 · task 139.2 · Провал в сотрудника в «Работе диетолога»; попап заметок клиента

**`src/http/crm.ts`**:
- `GET /kviz/api/crm/reports/dietitian/work` — исправлены фильтры заметок: добавлены `branch_id` и `is_deleted=false`; добавлена колонка `clients_with_work` в сводку.
- `GET /kviz/api/crm/reports/dietitian/work/:userId?from&to` — детальный список клиентов с заметками: `client_id`, `client_name`, `client_phone`, `notes_count`, `last_note_at`, `last_note_text` (120 символов), `notes[]`. Права: `reports.dietitian_work`; без edit-права — только своя строка.

**`kviz/client/src/pages/reports/ReportsPage.tsx`** (`DietitianWorkSection`):
- 3 состояния: сводная таблица → провал в сотрудника (per-client) → детальные заметки клиента.
- Клик по строке сотрудника → `GET /dietitian/work/:userId` → таблица с клиентами и числом заметок.
- Клик по клиенту → все заметки за период.

### 10.12.2026 · task 139 · РКО и ПКО в «Отделе финансов»

**`kviz/client/src/pages/finance/CashDocsJournal.tsx`** (новый): компонент подключён в ReportsPage вместо заглушек ТЗ 139. Секции `rko` и `pko` в «Отделе финансов» теперь показывают полный журнал с формой документа.

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: заглушки `rko`/`pko` заменены на `<CashDocsJournal kind="rko|pko" />`.

### 10.12.2026 · task 139.1 · Остатки товаров по образцу 1С

**`kviz/client/src/pages/reports/ReportsPage.tsx`** — `StockSection` перестроена: 3-строчная шапка (Организация / Филиал / Номенклатура, Код), колонки per-склад — кол./Закуп/%/Розница + Итого; строки-группировки (org + branch с суммами); инфо-блок «Параметры/Отбор» над таблицей; `%` = (Розница − Закуп) / Закуп × 100; горизонтальный скролл на мобильных. Excel с `!merges` (3-строчная шапка). «Документ для пересчёта» — Учёт/Факт/Разница.

**`src/http/sklad.ts`** — `GET /kviz/api/sklad/stock-at` теперь отдаёт `org` (legal_name, bin, address, city).

### 09.12.2026 · task 138 · 4 отдела, Остатки товаров, amountInWords

**`kviz/client/src/pages/reports/ReportsPage.tsx`:**
- `REPORT_COLUMNS` переработан с 5 на 4 колонки: «Отдел продаж», «Отдел маркетинга» (adminOnly), «Отдел контроля качества», «Отдел финансов» (adminOnly). Порядок и состав строго по ТЗ.
- `ALL_SECTIONS_FLAT` — `Set` всех id; при инициализации `section` из URL/sessionStorage id не из множества сбрасывается в `null` → показывается доска (старые id `shifts`, `kassa-closings` больше не ломают страницу).
- `openGroups`: стали localStorage; при наличии старых имён (ни одно из NEW_NAMES) — сбрасывается к дефолту `{Отдел продаж, Отдел контроля качества}`.
- Добавлен `StockSection` (~150 строк) — Остатки на дату и время: фильтры (дата+время, склады-флажки, поиск, переключатель нулей), пивот-таблица с колонками складов, итого qty, суммы закупа и розницы; карточки для мобильных; две кнопки Excel («Документ для пересчёта» с пустыми Факт/Разница, «Excel как на экране»); жёлтый баннер расхождения.
- Добавлены заглушки `rko` и `pko` («Раздел появится в ТЗ 139»).
- Право: `reports.stock` (view) ИЛИ `sklad.main`.

**`kviz/client/src/lib/amountInWords.ts`** (новый): `amountInWords(n)` — сумма прописью на русском. Корректный род: тысяча (ж.р. — одна/две), миллион (м.р. — один/два). Поддерживает миллиарды. Используется в `writeoffActHtml.ts` и `transferDocHtml.ts`.

**`src/http/sklad.ts`:** новый эндпоинт `GET /kviz/api/sklad/stock-at` — вызывает RPC `sklad_stock_at(p_branch, p_at)` (SQL-138), обогащает `crm_products` + `sklad_warehouses`, фильтры warehouse_ids/product_q/with_zero; если RPC не найдена — 503 «Не выполнен SQL-138»; при `at ≈ now (±1 мин)` — проверяет расхождение с `crm_product_supplies.remaining`, пишет `console.warn`.

**`src/core/permissions.ts`:** добавлено право `reports.stock` (Отч. Остатки товаров, view) в блок `reports`.

### 08.12.2026 · task 133.1 · Кнопка «Сменить кассира» в отчёте по продажам

Отчёт «Продажи» (`SalesSection` в `ReportsPage.tsx`): у строки продажи кнопка ✎ рядом с кассиром → `Modal` со списком сотрудников. Сервер (`src/http/cash.ts`, только admin): `GET /kviz/api/reports/cashier-options` — имена Fitbase из `fin_staff.fitbase_name` (`getStaffMap`); `PATCH /kviz/api/reports/sales/:id/cashier` — проверяет имя по этому списку, меняет `crm_sales.cashier` и, если продажа из Fitbase, `fitbase_operations.cashier` + `cashier_manual=true` по `raw->>order_id`; пишет `crm_audit_log` (`action=cashier_change`). Отчёты «По кассирам», ЗП, план-факт подхватывают правку сразу.

### 08.12.2026 · task 133 · Ручная правка кассира не затирается синком

Продажа order 1041 (50 550 ₸) проведена кассиром под чужой учёткой — в Fitbase имени фактического кассира в операции нет (`created_by_user`/`initiator` = владелец учётки, `manager` = другой сотрудник), поэтому код не мог знать правильного кассира. Добавлен флаг `fitbase_operations.cashier_manual` (SQL): `runFitbaseOps` (`src/jobs/fitbaseOps.ts`) перед upsert подставляет кассира из базы для строк с флагом, иначе синк перекачки последних 2 дней вернул бы старое имя. Правка данных — SQL в `fitbase_operations` и `crm_sales`. Если колонки ещё нет — синк пишет warning и работает как раньше.

### 05.12.2026 · task 131 · Колонка «Бизнес-процессы» в Отчётах

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: добавлена 5-я колонка «Бизнес-процессы» в `REPORT_COLUMNS`; новый компонент `BpReportSection` (~120 строк) — фильтры (период, стадия, расхождение), таблица (№, Дата, Сотрудник, специфичные поля по процессу, Стадия, Решение принял), клик строки → переход в `/crm/bp/{process}?card={id}`, XLSX-экспорт. Секции: `bp-checkin`, `bp-z-report`, `bp-shift-accept`, `bp-expense` (с суммарным футером), `bp-client-statement`. Права: `reports.bp_{process}` view/edit.

### 04.12.2026 · 736f568 · task 128 · 1-е число не выходной в isDayOff

**`src/http/metrics.ts`** (`isDayOff`, ~773) — дефолт при отсутствии записи в `metrics_day_input` изменён с `date === from` (1-е число → выходной) на `false`. `plan-fact` эндпоинт не затронут (там `dayOffSet.has(d)` — правильно).

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер; задача без мобильной вёрстки не считается выполненной. Проверка `npm run check:mobile`, скриншоты 375 и 1440 в отчёте.
- Колонки: **Менеджер** (Задачи — менеджер свои, админ свои + все; Смены; Контроль 5п — только admin), **Продажи** (отчёт по продажам), **Клиенты** (замеры тела и InBody — см. [zamery.md](zamery.md); результаты студии — см. [tv.md](tv.md)), **Маркетинг** (Факт дня, Дневной такт). «Настройки» из отчётов перенесены во вкладку Настройки (28.10).
- Отчёт по продажам: фильтры кассир, менеджер, товар, тип оплаты; период день/неделя/месяц/свой; кнопка «Обновить FB».
- Маркетинг: «Факт дня» (лиды дня → **квал** → записи → пришли → продажи) и «Дневной такт» (лиды → квал → записи → пришли → купили). **Квал** = лид с `client_fitbase_id != null` (заведена карточка клиента). **Живые** = текущий `funnel IN ('Новые заявки','Новички','Постоянные') && stage != 'Отказ'` — показывается под карточкой Квал. Фильтр источника и менеджера работает на всех шагах: шаги 1,2 по lead.source/manager; шаги 3,4,trial_sold — по источнику/менеджеру последней карточки клиента (clientLeadMap); шаг 5 — по источнику лида / по op.manager. Рекламные источники Fitbase: Рекомендация клиента клуба, Сайт, Instagram, Проходящий трафик, Входящий звонок, WhatsApp, Блогер бартер, Блогер Зарина, Блогер Хадия, Блогер Ната, 2гис, Таргет, Таргет тикток.
- `fitbase_visits.status` — целое число (0=записан, 1=подтверждён, 2=отказ, 3=пришла, 4=не пришла); колонка переведена в integer SQL'ем 29.10.2026.
- `fitbase_operations.raw` — полный ответ Fitbase API; `raw.client.id` = Fitbase client ID операции (для связки с лидом).
- Отчёт по замерам и по InBody ведут на одну страницу результатов клиента внутри «Отчётов» (фигура слева).
- Боковая панель — слева (переехала с правой стороны).

- **Кассира можно исправить вручную:** `update fitbase_operations set cashier=..., cashier_manual=true` (+ `crm_sales.cashier` по `fitbase_order_id`) — синк такую строку не перезапишет. Нужно, когда кассир провёл продажу под чужой учёткой. **Кассир из формы продажи Fitbase (колонка «Кассир» в «Движении денежных средств») в API v2 не отдаётся** — `/till-order-steps` даёт только `created_by_user`/`initiator` (учётка) и `manager`; `expand=` и другие эндпоинты (till/orders/shifts) — 404/пусто (проверено 08.12.2026). 07.12 расходились order 1041 и 1048. Править вручную — кнопкой ✎ в отчёте «Продажи» (task 133.1). Сотрудника нет в списке → добавить его в `fin_staff` с `fitbase_name`.
- **План-факт (срез) — строки по продавцу = кассир Fitbase (created_by_user), возврат — у продавца исходной продажи.** Ключ для плана = `fitbase_operations.cashier`; `display_name` из `fin_staff.fitbase_name`; продажи без кассира — только в ОТДЕЛ.

### Структура `/lead` и `/finance-operation`
- `/lead`: `id`, `name`, `surname`, `phone`, `client_id` (Fitbase client id, null для новых), `manager.full_name` (менеджер лида), `advertising_source.name` (источник), `funnel_step.*`, `created_at` (unix-строка)
- `/finance-operation` (через `/till-order-steps`): `id`, `order_id` (все строки одного заказа — один order_id), `item_id` (id абонемента клиента для item_type='contract'), `item_type`, `item.name`, `amount` (отрицательный у возврата), `manager.full_name`, `created_by_user.full_name` (кассир), `client.id`, `payment_type`

### Продажи, возвраты, заказы
- Продажа = один заказ (`order_id`): все строки заказа суммируются. Считаем count distinct order_id.
- Возврат (`op_type='refund'`): учитывается в день возврата (вариант Б). Связь с продажей: для абонементов — по `item_id`; для товаров — `client_id + item_type + item_id`.
- Кассир = `created_by_user.full_name`, менеджер = `manager.full_name`.
- `fitbase_operations.amount` всегда хранится как абсолютное значение (Math.abs).

### Типы покупки абонемента (renewals)
- **Новая** — нет предыдущего платного (price>0, название без «пробн», status≠deleted) контракта строго до даты покупки
- **Продление** — есть такой контракт, и end_date предыдущего >= даты покупки или ≤30 дней после; если end_date null — renewal
- **Вернулась** — >30 дней после end_date предыдущего
- ~~Сразу несколько~~ — **не используется с task 27**: все покупки одного дня классифицируются одинаково (все смотрят на контракты строго до этого дня). Предыдущий = только платный, не пробный, не удалённый, **строго раньше** текущей даты (`< date`).

### Структура записи `/schedule-registration` (Fitbase)
- `id`, `status` (число), `client_id` (верхний уровень — Fitbase client ID), `created_at` (unix)
- `event.date` ("YYYY-MM-DD"), `event.time_start` ("HH:MM:SS" — срезать до HH:MM), `event.time_end`
- `event.place.name` — аппарат (resource), `event.trainers[0].full_name` — тренер/ведущий (manager)
- `event.training.id` / `event.training.name` — вид занятия (service)
- `client_service`, `client_contract` — абонемент клиента (объект `{id, name}` или null); `name` → abonement
- Объекта `client` в записи НЕТ. Полей `manager`, `resource`, `abonement` на верхнем уровне НЕТ.

### Таблица статусов `fitbase_visits.status`
| Код | Значение | Константа |
|-----|----------|-----------|
| 0 | Записан | `VISIT_STATUS_BOOKED` |
| 1 | Подтверждён | `VISIT_STATUS_CONFIRMED` |
| 2 | Отказ/отмена | `VISIT_STATUS_REFUSED` |
| 3 | Пришла | `VISIT_STATUS_VISITED` |
| 4 | Не пришла | `VISIT_STATUS_NOSHOW` |
Источник: из записей Fitbase, `REG_STATUS_*` в `src/config.ts`. `VISIT_CANCELLED_STATUSES = Set([2])`.

### Связка клиент → лид (buildClientLeadMap)
- Ключ Map — `Number(client_fitbase_id)`. Supabase возвращает bigint-колонки как строки; без `Number()` Map.get не находит запись — было 0 по Записям и Пришли в «По источникам» / «По менеджерам».
- `clSrc(id, clm)` и `clMgr(id, clm)` делают `clm.get(Number(id))`.
- Запасной ключ — телефон: если `client_fitbase_id` клиента не находится в map, ищем его телефон через `fitbase_clients_cache` → сравниваем с `fitbase_leads.client_phone` через `digitsOnly` (последние 10 цифр).
- Все запросы Supabase, где строк > 1000, идут через `fetchAll()` (постраничный perебор по 1000). Критичные: `buildClientLeadMap` (все лиды), `visitsAll` в day-rhythm, visits в funnel/fact-day, operации в syncContracts.
- Лок синка `fitbase-crm-sync` снимается в `finally`, каждый шаг синка в своём try/catch.

### Определение пробного занятия
`is_trial = true` если: `event.training.id === 16` ИЛИ `isTrialServiceName(training.name)` ИЛИ `isTrialServiceName(abonement)`.
`TRIAL_SERVICE_NAMES = ['Бесплатное пробное занятие', 'Абонемент: Пробное занятие']` (сравнение без учёта регистра).

## Мобильная версия
Задача 34 (04.11.2026):
- `ReportsPage` — доска отчётов: колонки стекаются вертикально на ≤640px (`reports-board`, `reports-board-col`).
- Модалка редактирования смены: `width: 'min(440px,96vw)'` — уже адаптивна.
- Таблицы внутри разделов обёрнуты в `overflowX:'auto'` — горизонтальный скрол есть.
- Фильтры с `flexWrap:'wrap'` — переносятся на мобиле.

## Сделано
### 02.12.2026 · task 121 · Отчёт «Возвраты» в группе «Продажи»

**`ReportsPage.tsx`**: добавлен тип `'refunds'` в `Section`, запись в `REPORT_COLUMNS["Продажи"]` (`adminOnly: false`), рендер `<RefundsSection />`. Компонент `RefundsSection` — фильтры по дате + вкладки «Выполненные» / «Отклонённые», загружает `GET /kviz/api/crm/refund-requests?status=done|rejected&from=&to=&limit=200`. Право `reports.refunds` (или `bp.refunds`) на сервере.

### 01.12.2026 · task 119 · Отчёт по продажам переключён на crm_sales

**`src/http/cash.ts`** — `GET /kviz/api/reports/sales` полностью переписан:
- Читает `crm_sales` (join `crm_sale_items`, `crm_sale_payments`) + `crm_refunds`; дата фильтрации — `paid_at` в поясе `+05:00`.
- Имена сотрудников сводятся через `fin_staff.fitbase_name → display_name` (как в план-факте).
- Формат ответа прежний (`totals, by_manager, by_cashier, by_pay_method, by_op_type, ops`) — `SalesSection` работает без правок.
- Продажа идёт по кассиру (`crm_sales.cashier`), менеджер — отдельная колонка без подмены.
- Депозит и бонусы (`payment_methods.kind` = deposit/bonus) в выручку не входят.
- Кнопка «Обновить FB» скрывается при `fitbase.disabled = true`.
- Добавлено поле `source` в каждую запись `ops` — импортированные из Fitbase помечены.

Остальные отчёты (Факт дня, метрики, ЗП, ТБУ, загрузка) по-прежнему читают `fitbase_*` — переводить после дня Х.

### 30.11.2026 · task 116.1 · Фильтр see_all в «Отчёте диетолога»

**`src/http/crm.ts`**: `GET /reports/dietitian/clients` — если у пользователя нет `see_all` по `reports.dietitian`, запрос фильтрует `.eq('dietitian_user_id', session.id)` (только свои клиенты). `GET /crm/users/dietitians` теперь возвращает `is_active_dietitian: boolean` — false для назначенных, утративших роль диетолога.

### 30.11.2026 · task 116 · Фикс author_name в отчёте диетолога

**`kviz/client/src/pages/reports/ReportsPage.tsx`**:
- Интерфейс `DietNote`: поле `author` → `author_name` (соответствует реальному столбцу `crm_dietitian_notes.author_name`).
- Отображение имени автора: `n.author` → `n.author_name`.

**`src/http/crm.ts`**: запрос отчёта работы диетолога выбирает `client_id,author_name,created_at` (было `author`).

### 26.11.2026 · task 107 · План-факт (срез) по продавцу вместо менеджера лида

- `src/http/metrics.ts` `GET /kviz/api/metrics/plan-fact`: убран вызов `buildClientLeadMap()`; строка среза = `o.cashier` (кассир Fitbase); возврат атрибутируется продавцу исходной продажи через `itemToOriginal` (сначала из cleanSale текущего месяца, при отсутствии — dogрузка исторических ops за 2 года без текущего месяца); продавец без cashier — только в ОТДЕЛ; скрытые — только в ОТДЕЛ; продавцы с планом без продаж — строка с факт 0; `display_name` из `getStaffMap()` в каждой строке; ответ переименован `managers` → `sellers`; `has_hidden_sellers` = скрытые среди активных OR продажи без кассира.
- `kviz/client/src/pages/reports/ReportsPage.tsx`: `PlanFactMgr` → `PlanFactSeller` (добавлено поле `display_name`); `PlanFactData.managers` → `sellers`; заголовки таблиц «Менеджер» → «Продавец»; подпись «на менеджера» → «на продавца»; сноска обновлена; ячейки имён показывают `display_name`.

### 25.11.2026 · task 98 · Пик пробных (отчёт Маркетинг)

- `src/http/metrics.ts`: `GET /kviz/api/metrics/trial-peak` — загружает `fitbase_visits` (is_trial=true), расширяет диапазон +30 дней для когортной метрики, фильтрует по source/manager через `buildClientLeadMap`. Группировка `day/week/month` (неделя = чт–ср как в ТБУ). Метрики: `booked` (записали по дню записи), `scheduled` (стоят в расписании), `pr_by_visit` / `pr_by_booked` (пришли). Ответ: `periods[]`, `by_hour[]` (18 ключей UTC+5), `heatmap[]` (день × час), `peaks`, `availableSources`, `availableManagers`.
- `kviz/client/src/pages/reports/ReportsPage.tsx`: тип Section расширен `'trial-peak'`; раздел «Пик пробных» в колонке «Маркетинг» (adminOnly); `TrialPeakSection` — `useFunnelFilters`, переключатели группировки (день/неделя/месяц), режима (По дню пробного / По дню записи / Все три), вида (Столбцы / Линия / По часам); тайлы (Всего за период, Пик, Пиковый час, Дошли %); recharts BarChart/LineChart с `var(--chart-1/2/3)`; тепловая карта день × час (color-mix градиент); мобильный toggle «▼ Фильтры».

### 25.11.2026 · task 96 · Раздел «Закрытия кассы» в Продажах
- `ReportsPage.tsx`: тип Section расширен `'kassa-closings'`; раздел «Закрытия кассы» добавлен в колонку «Продажи» (`adminOnly: false`, право `kassa.closings`); `KassaClosingsSection` — таблица закрытых смен с датой/номером/суммой, кнопка печати PDF, детальный модал с покупюрной ведомостью.
- Колонка «Продажи» стала доступна не только admin (`adminOnly: false`) — благодаря правам `kassa.closings`.

### 19.11.2026 · 60825f6 · task 72 — фикс ReferenceError Fragment в PlanFactSection

- `ReportsPage.tsx`: добавлен `Fragment` в импорт из 'react'; `React.Fragment` → `Fragment` в двух местах (строки map внутри таблицы шагов). Причина: `React` не импортировался, `React.Fragment` при рантайме давал ReferenceError.

### 19.11.2026 · c4593f3 · task 69 — диаграммы ChartsPanel, план-факт (срез)

- `src/http/metrics.ts`: в `by_cashier` добавлены поля `new_count`, `renewal_count`, `new_amount`, `renewal_amount` (через `classify()` + `isTest` фильтр, аналогично by_manager). Новый эндпоинт `GET /kviz/api/metrics/plan-fact?date=YYYY-MM-DD` (admin): план+факт+шаги на выбранную дату; `computeFact(filterFn)` → {fact, stepFacts[10]}; `buildRow(plan, stepPlan, factData)` → все производные метрики; ответ включает managers[], dept{}, seller_plans, has_hidden_sellers.
- `kviz/client/src/pages/reports/ReportsPage.tsx`: (1) LabelList добавлен в recharts-импорт; (2) `'plan-fact'` в тип Section; (3) пункт «План-факт (срез)» в колонку «Продажи» (adminOnly); (4) FdCshRow + новые интерфейсы PlanFactMgr/PlanFactDept/PlanFactData; (5) ChartsPanel «Менеджеры» и «Кассиры» — dual-axis BarChart (`dualBarChart` хелпер): ₸ слева, шт справа, цвета #1A1A1A/#1E7B34/#6B4F1D, LabelList; (6) рендер `<PlanFactSection />`; (7) вспомогательные функции и компонент PlanFactSection: date picker, загрузка с API, preview-режим (client-side, без сохранения), таблицы КТО В ПЛАНЕ + ФАКТ ПО ШАГАМ, Excel-стиль подсветки статуса, кнопка печати.

### 04.11.2026 · 1c6654d · task 35 — аккордеон Отчётов на мобиле (ч.3)

- `ReportsPage.tsx`: `openGroups` стейт (Set<string>, localStorage `reports-open-groups`); `toggleGroup(title)`; каждый `.reports-board-col` получает класс `rb-open` и `rb-col-header` toggle.
- `index.css`: ≤640px `.rb-items` скрыты, `rb-open .rb-items` показаны; `.rb-chevron` ▸/▾; `.rb-col-header` cursor:pointer.
- По умолчанию открыты «Менеджер» и «Клиенты».

### 04.11.2026 · (task 33) · Автозагрузка отчётов замеров/InBody + фильтр периода + server-side пагинация
- `ReportsPage.tsx` `MeasuresSection` и `InBodySection`: кнопка «Загрузить» убрана, загрузка происходит автоматически при монтировании (`useEffect(() => { load(); }, [load])`); добавлен выпадающий фильтр периода (`PeriodFilter`): Всё время / Этот месяц / Прошлый месяц / Свой период (два date-input); `type ReportPeriod` + хелпер `periodDates(p, customFrom, customTo)` → `{from?, to?}`.
- `src/http/measure.ts` GET `/kviz/api/measure/measurements`: заменён `.limit(500)` на `fetchAll()` с постраничным перебором по 1000 — снимает ограничение на 500 записей.
- `src/http/manager.ts` GET `/kviz/api/reports/inbody`: аналогичная замена на `fetchAll()` с `.range(off, off+lim-1)`.
- `kviz/client/src/lib/qrFromImage.ts`: `fetchAll` импортируется из `src/http/metrics.ts` (там уже был экспорт).

### 03.11.2026 · (task 32) · Финансы: fin.ts, SettingsPage, PayrollSection plan_bonus_on, TbuSection
- `src/http/fin.ts` (новый): `getStaffMap()` (кэш 60 с), `buildFinRouter()` — все эндпоинты `/kviz/api/fin/*`: CRUD сотрудников (`fin_staff`), fitbase-names, CRUD групп (`fin_expense_groups` с nested items), CRUD статей (`fin_expense_items`), week-input (upsert/delete), tbu-summary, tbu (вычисление каскада по неделям/месяцам).
- `src/http/kviz.ts`: подключён `buildFinRouter()`.
- `src/http/metrics.ts`: в GET `/daily` добавлен 5-й параллельный запрос `getStaffMap()` → поле `staff: [{fitbase_name, display_name, hidden}]` в ответе.
- `src/http/payroll.ts`: двухфазный расчёт. Фаза 1 — факты каждого сотрудника. Фаза 2 — `overall_plan_achieved` (сумма всех fact_sales >= metrics_month_plan.sales_plan). Фаза 3 — `plan_bonus_amt = plan_bonus_on && overall_plan_achieved ? plan_bonus : 0`. Список сотрудников = union(fin_staff in_payroll, кассиры с операциями, с настройками). `plan_bonus_on` из предыдущего месяца не переносится. Каждая строка включает `display_name`, `hidden`, `plan_bonus_on`. Ответ: `overall_plan_fact`, `overall_plan_amount`, `overall_plan_achieved`.
- `kviz/client/src/pages/crm/SettingsPage.tsx`: секция «Финансы» (иконка 💰) с TBU-панелью сверху (из tbu-summary) и 3 табами: Сотрудники (CRUD fin_staff, fitbase_name dropdown из .all), Статьи расходов (группы с nested items, level/note), Нормативы (заглушка).
- `kviz/client/src/pages/reports/ReportsPage.tsx`:
  - `PayrollSection`: поля `display_name`, `hidden`, `plan_bonus_on` в интерфейсах; `overall_plan_*` в PayrollData; банер плана над таблицей; `showHidden` toggle (localStorage `payroll-show-hidden`); план-бонус — чекбокс с немедленным сохранением через PUT; display_name в строках и карточках.
  - `TbuSection` (новый): mode week/month, salary max/current; tiles (выручка/маржа/СКД/итог/ТБУ/выполнение); waterfall recharts stacked BarChart (base transparent + delta colored); trend LineChart (выручка/ТБУ/итог); таблица с sticky первой колонкой, indent, is_milestone; inline-редактирование ячеек kind=week через PUT week-input.

### 03.11.2026 · (task 31) · Зарплата: план по кассирам в DailyMetrics, линейные графики, PayrollSection
- `src/http/metrics.ts`: экспортированы `fetchAll`, `OrderRow`, `ContractRecord`, `groupOrders`, `classifyPurchase`, `opCid` — нужны в payroll.ts. GET `/daily` — добавлен `seller_plans` в ответ (`metrics_seller_plan` за месяц). Новые эндпоинты: `GET /kviz/api/metrics/seller-plan` и `PUT /kviz/api/metrics/seller-plan` (admin-only, upsert по `branch_id,month,seller`).
- `src/http/payroll.ts` (новый): `computePayroll(month)` — классифицирует продажи/возвраты, атрибутирует возвраты оригинальному кассиру (история 2 года), читает смены из `metrics_day_input.on_shift`, берёт черновик настроек из предыдущего месяца. `buildPayrollRouter()` — 4 эндпоинта: `GET /kviz/api/payroll`, `PUT /kviz/api/payroll/employee`, `POST /kviz/api/payroll/close`, `POST /kviz/api/payroll/reopen`.
- `src/http/kviz.ts`: подключён `buildPayrollRouter()`.
- `kviz/client/src/pages/reports/ReportsPage.tsx`:
  - `DailyMetricsSection`: план по кассирам (seller_plans), блок ввода планов продавцов в шапке; строки кассиров подсвечены зелёным/красным по факт≥план; план/день = план_месяца / рабочих_дней; список «На смене» берётся из `availableCashiers` (fitbase). Grafika заменена на два `LineChart` с чекбоксами (деньги ₸ / штуки), ReferenceArea для выходных, dual Y-axis (бюджет/стоимость лида), состояние чекбоксов в localStorage.
  - `PayrollSection` (новый): шапка с навигацией по месяцам, статус Открыт/Закрыт, кнопки «Закрыть месяц» / «Открыть заново» с подтверждением; широкая таблица с двойным заголовком (Смены/Новые/Продления/Товары/План/Итого/К выплате); inline-редактирование ячеек (клик→инпут, Enter/Esc); drill-попап на базовые суммы; карточки на мобильных (375px через CSS-медиа); Скачать xlsx.

### 30.10.2026 · (task 30) · Фикс схемы metrics таблиц, строки по кассирам, admin-check API продаж
- `src/http/metrics.ts` GET `/daily`: чтение из `metrics_day_input` по колонке `day` (не `date`); план месяца запрашивается по `from` (= `YYYY-MM-01`); ошибки планRes/dayInputRes логируются в `console.error`.
- `src/http/metrics.ts` PUT `/month-plan`: `month` сохраняется как `YYYY-MM-01` (DATE тип в БД); добавлены `updated_by`/`updated_at`; `onConflict: 'branch_id,month'` (правильный порядок PK).
- `src/http/metrics.ts` PUT `/day-input`: поле сохраняется как `day` (не `date`); добавлены `updated_by`/`updated_at`; `on_shift` всегда пишется (`[]` если не передан, т. к. NOT NULL); `onConflict: 'branch_id,day'`; ошибки Postgres → лог, пользователю — русский текст.
- `src/http/cash.ts`: добавлена проверка `admin` в `GET /kviz/api/cash/sync-time` (было без проверки роли).
- `kviz/client/src/pages/reports/ReportsPage.tsx` `DailyMetricsSection`: строки кассиров под «Выручка факт ₸» (мелкий шрифт, отступ, итого); хелпер `row` получил 6-й параметр `totOverride`; исправлены итоги для Накопл./Прогноз/Бюджет.

### 30.10.2026 · (task 29) · Метрики по дням: экран, таблица по дням, план, редактор дня, chart
- `src/http/metrics.ts`: добавлены три эндпоинта:
  - `GET /kviz/api/metrics/daily?month=YYYY-MM&buy=all|new` — все дни месяца одним ответом; поля: leads/qual/booked/visited/bought/funnel_sales_amt (с buy-фильтром), sales_fact (студийный итог), by_cashier, orders_count, sales_cumulative, sales_forecast (накопительная / прошедшие рабочие дни × рабочих дней); план распределяется пропорционально на рабочие дни (1-е число = выходной по умолчанию) с учётом переопределений.
  - `PUT /kviz/api/metrics/month-plan` — сохранить/обновить общий план месяца (leads_plan, sales_plan).
  - `PUT /kviz/api/metrics/day-input` — сохранить настройки дня (is_day_off, budget, on_shift, leads_plan override, sales_plan override).
- `ReportsPage.tsx`:
  - `Section` type расширен: добавлен `'daily-metrics'`.
  - `REPORT_COLUMNS` Маркетинг: добавлен пункт «Метрики по дням» (adminOnly).
  - `FactDaySection` получает prop `onOpenDailyMetrics(month: string)` — кнопка «📅 Метрики по дням» в шапке (только если prop передан); переход сохраняет месяц в sessionStorage и открывает секцию.
  - Новый компонент `DailyMetricsSection`: навигация по месяцам, чипы buy=all|new, форма плана месяца, транспонированная таблица (строки = метрики, колонки = дни), клик на заголовок дня → модал настройки дня (выходной, бюджет, на смене, переопределения плана), BarChart план vs факт.

### 30.10.2026 · (task 28) · Квал = client_fitbase_id != null; Живые; по источникам/менеджерам
- `metrics.ts` `Lead` interface: добавлено поле `funnel: string | null` (из `fitbase_leads.funnel`).
- `metrics.ts` `buildFunnel`: `in_work` считается как `client_fitbase_id != null` (раньше `status != null && status !== '0'`).
- `metrics.ts` fact-day: SELECT добавлен `funnel`; вместо `inWork` — `qual` (`client_fitbase_id != null`) и `alive` (funnel IN Новые заявки/Новички/Постоянные && stage != Отказ); ответ `in_work` содержит `alive_count` + `alive_items`; `by_source`/`by_manager` дополнены `alive_count`.
- `metrics.ts` day-rhythm: `qualified` = `client_fitbase_id != null`; `by_source`/`by_manager` — тот же фикс.
- `ReportsPage.tsx`: `FD_LABELS.in_work` = 'Квал'; `CONV_LABELS` — тоже; карточка «Квал» — строка «Живые: N» (кликабельная, открывает дрилл-модал клиент/воронка/этап/менеджер); таблицы «По источникам» и «По менеджерам» — колонка «Живые» после «Лидов».

### 30.10.2026 · (task 27) · classifyPurchase: same_day убран, «Вернулась» в карточке Продления, проценты 100%
- `metrics.ts` `classifyPurchase`: фильтр изменён с `<= date` на `< date` — теперь контракты того же дня не учитываются как «предыдущие», тип `same_day` удалён из возвращаемых значений. Все покупки одного клиента в один день получают одну категорию (new или renewal).
- `metrics.ts` renewals endpoint: аналогичный фикс — `prevContracts` фильтруется строго `< purchaseDate`, тип `PType` без `same_day`, cards без `same_day`.
- `metrics.ts` fact-day: удалены `sameDayOrders`/`sameDayAmt`/`same_day` из ответа; `totalSalesAmt` = new + renewal + returned + goods.
- `ReportsPage.tsx` `FactDayCards`: карточка «Продления» показывает `renewal.amount + returned.amount` как сумму, подстрочник «из них вернулись: N / X ₸» если returned > 0; строка «Сразу несколько / Вернулись» под карточками убрана. Проценты теперь в сумме 100% (Новые + Продления-с-вернулась + Товары = totalSalesAmt).
- `ReportsPage.tsx` `RenewalsSection`: `same_day` убран из `RENEWAL_LABELS`, `RenCards`, `CARD_COLORS`, списка карточек и фильтра типа.

### 30.10.2026 · (task 26) · Классификация покупок: goods/new/same_day/renewal/returned, тест-возвраты, редизайн карточек
- `metrics.ts`: `OrderRow` + `groupOrders` — добавлены `itemType` (из `raw.item_type`) и `itemId` (из `raw.item_id`).
- `metrics.ts`: новая функция `classifyPurchase(o, contractsByClient)` — единая классификация для fact-day и renewals. `goods` = item_type != 'contract'. Предыдущий «валидный» абонемент = price>0 + name не содержит 'пробн' + status!='deleted' + fitbase_id!=текущему. `new` = нет валидных предыдущих. `same_day` = предыдущий куплен в тот же день. `renewal` = предыдущий active (end_date≥дата покупки) или ≤30 дней после end_date. `returned` = >30 дней. Исправлена корневая причина ошибки: пробные/бесплатные абонементы теперь не считаются «предыдущими».
- `metrics.ts` fact-day: тест-детекция — продажа+возврат одного (cid, itemId, date) исключаются из всех счётчиков и сумм (`testKeys`). `cleanSaleOrders`/`cleanRefundOrders`/`testSaleOrders`. В ответе добавлены `steps.same_day`, `steps.returned`, `steps.goods`, `steps.total_net` (с `test_count`, `test_amount`). `steps.sales`/`steps.renewals` содержат `test_items`, `refund_items`.
- `metrics.ts` fact-day: `by_source`/`by_manager` — Л→П% теперь считается как `unique buyers (клиенты с заказами) ∩ period leads / leads count`, а не по `lead.status='-1'`. Тест-заказы исключены.
- `metrics.ts` renewals: фильтр предыдущих контрактов теперь тоже применяет price>0 и not 'пробн'.
- `ReportsPage.tsx`: `FdTotalNet` тип. Новый компонент `FactDayCards` — двухрядный макет (Воронка: Лиды/В работе/Записи/Пришли; Деньги: Новые/Продления/Товары/Итог). Деньги-карточки кликабельны (Новые, Продления → `SalesDrillModal`). Строка «Сразу несколько / Вернулись» под Деньги-рядом.
- `ReportsPage.tsx`: `SalesDrillModal` — 3-колоночный попап (Покупки / Чистые возвраты / Тест) с вкладками на 375px. Итог-строка: покупки − возвраты = итог. Кнопки переключения колонок.
- `ReportsPage.tsx`: `CrossConvPanel` расширен — второй селект теперь включает «Продления» и «Купили (всего)». Типы `ConvStageFrom`/`ConvStageTo`.
- `ReportsPage.tsx`: таблицы — числа выравнены вправо, нули → '—', строки через строку (#f8fafc), строка «Итого» в конце каждой таблицы. Charts: менеджеры показываются по первым двум словам (не только имя), добавлена Legend.

### 30.10.2026 · 3711ac3 · Факт дня: продления, сквозная конверсия, фильтры, графики (задача 25)
- `metrics.ts` fact-day: разделение продаж на новые/продления через `fitbase_contracts` (isRenew = client_fitbase_id имеет предыдущий payment_date). Карточка `steps.renewals` (новая). `steps.sales` = только новые, поля `from_period_leads`/`from_old_leads`.
- `metrics.ts` fact-day: фильтр `manager` на продажах теперь по lead-map (clMgr), не op.manager. Фильтр `cashier` распространяется на лиды/визиты через `cashierCids` (client_id всех продаж кассира). `by_manager` теперь keyed по clMgr (не op.manager). Перемещён fetch ops перед filter leads/visits.
- `metrics.ts` fact-day: `by_source`/`by_manager` добавлены `new_count`, `renewal_count`, `new_amount`, `renewal_amount`, `lead_to_buy_pct` (% лидов со статусом '-1' / всего лидов).
- `ReportsPage.tsx`: FunnelView показывает 6 карточек (порядок `FD_STEP_ORDER`). Панель «Сквозная конверсия» — два селекта, норма (В работе→Записи 60-70%, Записи→Пришли 85%+, Пришли→Купили 50-80%), цветовой бар. Двухколоночный макет: таблицы 44% + графики recharts 55%. Сворачиваемые таблицы (CollapsibleTable, localStorage, «Свернуть всё»). Новые колонки: Новые ₸, Продл. ₸, Итог ₸, Л→П%. Панель ChartsPanel 4 вкладки: Менеджеры (stacked bar новые/продления), Источники (лидов/продажи), Где проседаем (horizontal bar), Кассиры.
- Установлен `recharts@3.10.1`.

### 30.10.2026 · (задача 24) · clSrc/clMgr Number(), fetchAll лимит 1000, лок finally, phone fallback
- `metrics.ts`: `clSrc()`/`clMgr()` исправлены: `clm.get(Number(id))` вместо `clm.get(id)` — bigint из Supabase приходит как строка, Map имеет числовые ключи → записи и приходы уходили в «(без источника)».
- `metrics.ts`: добавлен хелпер `fetchAll(build)` — постраничный перебор по 1000 строк до конца. Применён к: `buildClientLeadMap` (все лиды), visits в fact-day/funnel, visitsAll в day-rhythm, srcRows/mgrRows (all-time), operации и контракты в renewals. `syncContracts` в fitbaseCrmSync.ts — тоже `fetchAll` для all operations.
- `buildClientLeadMap`: phone fallback — для клиентов без лида по client_fitbase_id ищет телефон в `fitbase_clients_cache` → сравнивает с `fitbase_leads.client_phone` через `digitsOnly`. Возвращает тот же `Map<number, {source,manager}>`, callers не меняются.
- Лок синка снимается в `finally` (не зависит от ошибки). Каждый шаг (`syncLeads`/`syncVisits`/`syncContracts`) в своём try/catch — ошибка одного шага не отменяет остальные. При `!locked` — «Обновление уже идёт, подождите». Фронт показывает count + ошибки шагов.

### 30.10.2026 · 55dc7a4 · продажи=заказы+возвраты, кассир, абонементы, продления
- `fitbaseCrmSync`: `syncLeads` — исправлен маппинг (`l.manager`, `l.client_id`, `l.phone` вместо `responsible`/`client`). Добавлен `syncContracts` — `GET /client-contract?client_id=…` для клиентов с операциями item_type='contract', upsert в `fitbase_contracts`.
- `metrics.ts`: `fact-day` — запрос sale+refund-операций, группировка по `raw.order_id`; карточка «5. Продажи» возвращает `net_amount`/`refund_count`/`refund_amount`; фильтр `cashier`; `by_source`/`by_manager` содержат `sales_count`/`net_amount`; `by_cashier` таблица; `availableManagers`/`availableCashiers` фильтруются по выбранному периоду.
- `metrics.ts`: новый `GET /kviz/api/metrics/renewals` — классифицирует покупки абонементов (new/renewal/same_day/returned) по данным `fitbase_contracts`; карточки, таблица, by_manager.
- `ReportsPage.tsx`: FunnelView — продажи показывают нетто + «Продажи N шт / X ₸ · Возвраты M шт / Y ₸» с кнопкой дрилла; кассир-dropdown в FactDay; таблица по кассирам; by_source с «Продаж / Итог ₸»; новая секция «Продления» в колонке Продажи.

### 29.10.2026 · (предыдущий) · фильтр источника и менеджера на всех шагах, by_source/by_manager таблицы
- `metrics.ts`: добавлен `buildClientLeadMap()` — все лиды без фильтра по дате, группировка по `client_fitbase_id`, последняя запись (по created_at ascending). Хелперы `clSrc`, `clMgr`, `opCid` (из `raw.client.id`). Лиды в period теперь загружаются без SQL фильтра по source/manager — фильтрация в JS, чтобы `by_source`/`by_manager` всегда показывали полный разрез. Шаги 3,4 (визиты) и trial_sold фильтруются через `clientLeadMap`. Шаг 5 (продажи): source через clientLeadMap, manager через `op.manager`. `by_source` расширен до 6 колонок (source, leads, in_work, trial_booked, visited, trial_sold_count, sales_amount). Добавлен `by_manager` 8 колонок с `items[]` для дрилла. `availableManagers` объединяет `fitbase_leads.manager` + `fitbase_operations.manager`. Аналогично для `day-rhythm` (by_source и by_manager с 5 шагами воронки).
- `ReportsPage.tsx`: исправлен `chipActive` (border вместо borderColor). Dropdown менеджера показывается всегда. Таблицы by_source и by_manager с прокруткой; by_manager — клик открывает DrillModal.

### 29.10.2026 · (предыдущий) · syncVisits fix, TRIAL_SERVICE_NAMES, статусы визитов, fact-day trial_sold
- `src/config.ts`: `TRIAL_SERVICE_NAME` → массив `TRIAL_SERVICE_NAMES` + хелпер `isTrialServiceName()`. Добавлены `VISIT_STATUS_*` числовые константы и `VISIT_CANCELLED_STATUSES = Set([2])`.
- `fitbaseCrmSync.ts` `syncVisits()`: исправлен главный баг — `time_start "08:00:00"` → срезается до `"08:00"` (был `RangeError: Invalid time value`); `client_fitbase_id` = `v.client_id` (верхний уровень, не `v.client.id`); batch-fetch имени/телефона из `fitbase_clients_cache`; `resource` = `event.place.name`; `manager` = `event.trainers[0].full_name`; `abonement` из `client_service`/`client_contract`; `is_trial` через `isTrialServiceName()`.
- `metrics.ts`: `buildFunnel` и `day-rhythm` — заменены хардкодные `[0,1,3]`/`=== 3` на `notCancelled()` + `VISIT_STATUS_VISITED`. `fact-day` — шаг 3 исключает `VISIT_CANCELLED_STATUSES`; добавлен запрос `trialSalesData` по `item IN TRIAL_SERVICE_NAMES` (фильтр по item, не op_type/amount); в ответе `trial_sold_count`, `visit_at` и `resource` у шага `trial_booked`.
- `ReportsPage.tsx`: `DrillItem` + `resource`; `FunnelStep` + `trial_sold_count`; DrillModal и карточка воронки показывают аппарат и «Продано услуг: N».

### 29.10.2026 · da948c1 · is_trial fix, async sync, auto-load
- `src/config.ts`: добавлен `TRIAL_SERVICE_NAME = 'Бесплатное пробное занятие'`.
- `fitbaseCrmSync.ts`: `is_trial` теперь проверяет и `training?.name === TRIAL_SERVICE_NAME` — исправляет нулевые «Записи на пробное».
- `metrics.ts`: `POST /metrics/sync` стал асинхронным (мгновенный ответ, фоновая задача); добавлен `GET /metrics/sync` для опроса статуса.
- `ReportsPage.tsx`: FactDay и DayRhythm автоматически загружаются при монтировании (убрана кнопка «Показать»); кнопка «↺ Обновить Fitbase» опрашивает GET /metrics/sync каждые 2 сек; общий хук `useSyncButton`.

### до 28.10.2026 · c7cb5ae · факт дня, дневной такт, скрытый отчёт
- FactDay / DayRhythm завершены; скрытая страница клиента с фигурой.

### до 28.10.2026 · 443e6bd · доска отчётов, замеры, InBody, студия
- Колонки отчётов (Менеджер / Продажи / Клиенты / Маркетинг), секции замеров и InBody.

### до 28.10.2026 · 04aa468 · доска отчётов для всех пользователей
- Отчёты доступны всем (не только admin), синхронизация авторизации.

### Квал и Живые (task 28)
- **Квал** = лид периода, у которого `client_fitbase_id IS NOT NULL` в `fitbase_leads` — по лиду заведена карточка клиента. Это событие: цифра не меняется при последующем изменении этапа.
- **Живые** = лиды периода, у которых `funnel IN ('Новые заявки','Новички','Постоянные') AND stage != 'Отказ'` на момент запроса. Сверка: Новые заявки 171 + Новички 17 = 188 за октябрь 2026.
- В «Метриках по дням» строка Квал в воронке лидов — то же правило `client_fitbase_id != null`.
- `fitbase_leads.funnel` = `funnel_step.purchase_funnel.name` из Fitbase API (синкается в `fitbaseCrmSync.ts`).

## Открытые баги
- 24.12.2026 (по коду): окно продажи в отчётах отвечает «Продажа не найдена»: `finance.ts` читает `cashier_name` и `total_amount`, в `crm_sales` колонки `cashier` и `total`. Исправляет ТЗ 218.
- 24.12.2026 (по коду): печать чека из «Продаж» отвечает «Шаблон не найден»: в `docs.ts` маршрут `/docs/render/:code` стоит раньше `/docs/render/receipt` → ТЗ 218.
- ЗП (задача 31): бонус 30 000 ₸ (plan_bonus) начисляется за выполнение ОБЩЕГО плана продаж студии за месяц (metrics_month_plan.sales_plan, факт = Итог касса за месяц), а не личного плана кассира. Сейчас сделано по личному — исправить; личный план оставить только для показа % выполнения (записано 03.11)
- Метрики по дням / ЗП / Факт дня — немного подтормаживают: ускорить загрузку (кэш расчёта за месяц, параллельные запросы, меньше повторных выборок fitbase_*). Работает, не срочно (записано 03.11)
- «Занятия и загруженность» — пусто (0 за 21–23.10); причина: visit_date был null (баг syncVisits исправлен — нужен прогон синка).
- Renewals: `type='returned'` — «вопрос открытый», показывается как отдельный тип.

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 230 (кнопка «Создать» у РКО и ПКО), 235 (списки обновляются сами). 241 (дашборды: продажи, лиды, продления, план, ТБУ, расходы, ROI, ROAS).
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 218: п.7 тот же принцип во всех отчётах; «Продажи» открывают документ продажи, без перехода в кассу. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- 23.12, Сергей, к доделке 187 (ТЗ 187.1, не собрано):
  - «Остатки товаров» — одно из самых главных: то же окно настроек, что в остальных отчётах. Делать первым этапом.
  - В каждом поле можно выбрать несколько значений: два вида оплаты, два склада, 2 города из 5. Сервер должен получать все выбранные значения, а не первое.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - 22.12 новое (ТЗ 187): окно «Настройки» как в 1С во всех отчётах по кассе, деньгам, остаткам и перемещениям: город, филиал, касса, склад; Равно / В списке / Кроме; группировка город → филиал → касса; варианты. План: §7.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** сейф отдельным счётом в ведомости; начальный остаток наличных из смен (ТЗ 175).
  - п.24 Ведомость по кассе показывает 0: нет записи в crm_cash_opening; предложено брать начальный остаток наличных из смен, ручной — для безнала/поправки → ТЗ 175.
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 145 сделан (20767a1). ТЗ 155: отчёт по возвратам как журнал 1С с повторной печатью 3 документов. ТЗ 157: повторная печать договора в «Продажах». ТЗ 160: план-факт смен. ТЗ 166: Ведомость по кассе и Движение ДС. ТЗ 167: отчёты по филиалу, по компании, сравнение.
- **14.12.2026 — собрано ТЗ 145 (заменяет 127):** все отчёты на crm_* через `src/lib/reportData.ts`, синк Fitbase дописывает в crm_* (`src/jobs/fitbaseToCrm.ts`), перенос истории кнопкой, сверка Fitbase ↔ CRM, аварийный `reports.source`. SQL-145 (crm_visit_history: starts_at, device_name, trainer_name, is_trial, booked_at, abonement, client_name, source, branch_id; crm_sales.fitbase_client_id) — выдан в чат. Дашборд с цифрами — отдельно, позже. `docs/tasks/145-reports-on-crm-data.md`.
- **10.12.2026 — Сергей, новая пачка (записано, ТЗ по «собирай»).**
  - **Отчёт по продажам:** показывать, что продали и кому (позиции и клиент в строке), кнопка повторной печати чека.
  - **Отдел финансов → «Ведомость по кассе»** (новый): настройки — одна дата (не период), город, филиал, касса. Результат — конечный остаток денег на кассе на эту дату: наличные и безналичные. Референс 1С `templates/2/pokasse.png`: группировка Организация → Филиал (магазин) → Касса/счёт (Касса №1, Kaspi, Halyk, Терминал) → документы, колонки Начальный остаток · Приход · Расход · Конечный остаток.
  - **Отдел финансов → «Движение денежных средств»** (новый): период, город, филиал, касса. Все движения: продажи, возвраты, РКО, ПКО — всё, что связано с деньгами; сумма на начало и на конец периода. Вид — как pokasse.png (документ-регистратор построчно с нарастающим остатком).
  - Предложение Claude: «касса» в фильтре = наличная касса филиала + безналичные счета по видам оплаты (Kaspi, Halyk, терминал) — как «Касса/счёт» в 1С. Город — новое поле филиала (мультифилиальность).
  - **Дашборд** (новая вкладка после «Ленты»): аналитика, метрики, важные цифры. Решение Сергея 10.12: в ТЗ 142 — заглушка, реальные виджеты — в ТЗ 145 (после перевода отчётов на crm_* и филиалы).
- **10.12.2026 — Сергей, ТЗ 139.1/139.2.** 139.1: «Остатки товаров» — экран и Excel строго в форме `templates/2/примеростатки товаров.xls` (Параметры/Отбор, группировка Организация → Филиал → товары, по складам кол./Закуп/%/Розница + Итого). 139.2: «Диетолог — работа» — клик по диетологу → список клиентов за период (клиент, дата, последняя заметка), клик → попап со всеми заметками.
- **09.12.2026 — решения Сергея (тред «Собрать полный список задач и ТЗ»), ТЗ не собирать до «собирай».**
  - **Новая раскладка Отчётов — 4 столбца-отдела вместо 5:**
    - **Отдел продаж:** Отчёт по продажам · Отчёт по продлениям (было «Продления») · План-факт (срез) · Пик пробных · Отчёт по замерам тела · Отчёт по InBody · Результаты студии · Диетолог — клиенты.
    - **Отдел маркетинга:** Факт дня · Дневной такт · Метрики по дням · Занятия и загруженность.
    - **Отдел контроля качества:** Отметки на смене · Z-отчёты (было «Закрытия смен (Z)») · Приём смены · Заявления клиентов · Возвраты · Задачи · Диетолог — работа · Контроль 5п · Контроль 2.0 (тест) · Остатки товаров. («Сотрудники» убираем — переехали в Настройки, ответ Сергея 09.12.)
    - **Отдел финансов:** Зарплата · ТБУ · ЗРС — расходы (отчёт переезжает сюда; сам процесс ЗРС в БП остаётся без изменений) · РКО · ПКО (журналы документов, см. crm-kassa.md 09.12).
    - Убираются: «Смены» (→ Отметки на смене), «Закрытия кассы» (→ Z-отчёт), «Возвраты» в Продажах (дубль).
  - **Остатки товаров (новый):** фильтр филиал + склад (можно несколько) + **на дату и время** — остаток на момент (продали вчера в 12:00 → отчёт за вчера 11:00 показывает на 1 больше). Кнопка «Сформировать документ» → выгрузка в Excel для печати и пересчёта (дата, наименование, код, склад, кол-во по учёту, пустая графа «Факт»). Образцы 1С: templates/2/variantnastroiek.png, «примеростатки товаров.xls».
  - **Мультифилиальность:** почти все отчёты переделать на нашу логику (crm_*), с фильтром по филиалу; из Fitbase пока только подтягиваем цифры и добавляем. Это возвращает в работу ТЗ 127.
  - Доступ к отчётам — через отделы и должности (logins.md 09.12).
- **04.12.2026 — в следующее ТЗ (127), Сергей: «Метрики по дням» — 1-е число сделать рабочим днём и учитывать в метриках.** Причина по коду: `src/http/metrics.ts` ~773 `isDayOff` — если в `metrics_day_input` нет строки на день, по умолчанию выходным считается первый день месяца (`date === from`). Нужно: по умолчанию все дни рабочие (`false`), выходной — только если явно отмечен `is_day_off=true`. Проверить, что 1-е участвует в распределении плана, «прошедших рабочих днях», факте и в срезе план-факт (~1033 уже без этого правила); проверить клиент (`ReportsPage.tsx`), не помечает ли 1-е выходным сам. Если 1-е уже сохранено в базе как `is_day_off=true` — дать Сергею SQL в отчёте (или снять флаг одной кнопкой в UI).
- **02.12.2026 — тред «Фиксы: метки, отметки, аварийное меню» (обсуждаем, ТЗ не собирать до «собирай»; план ТЗ 120–125, вопросы Сергею заданы 02.12).**
  - **Отчёт по возвратам (ТЗ 123)**: все возвраты и заявки на возврат из «Бизнес-процессов» (см. crm-kassa.md 02.12 и запись 24.11 ниже, п.3).
- **(01.12.2026, task 119 ч.10) После дня Х перевести на crm_* (сейчас читают fitbase_*):**
  - Факт дня, Дневной такт, метрики по дням — `fitbase_leads`, `fitbase_visits`, `fitbase_operations`
  - Зарплата (PayrollSection) — кассиры из `fitbase_operations.created_by_user`
  - ТБУ — суммы выручки из `fitbase_operations`
  - Загрузка занятий — `fitbase_visits`
- **30.11.2026 — отчёты диетолога (обсуждаем, ТЗ не собирать до «собирай»).** Сергей:
  - **Отчёт диетолога** (новый): список всех клиентов, фильтр по ответственному диетологу (новое поле клиента, см. crm-core.md 30.11), дата последней работы с клиентом. Клик по клиенту → сводка по замерам, краткая информация о клиенте и пакете, блок «Работа диетолога» (пока свободный ввод), быстрые переходы: карточка клиента, отчёт по замерам, заявка в воронке, Расписание. Только здесь ставятся метки «Смена меню» и «Требует внимания». Из ПКМ в Расписании открывается сразу на этом клиенте.
  - **Отчёт по работе диетолога** (новый): у каждого диетолога — сколько активных клиентов, сколько обработал, какие результаты по замерам у его клиентов, когда последний раз работал с клиентом.
  - **Решения Сергея 30.11 (пока):**
    - «Работа с клиентом» = запись диетолога в журнале клиента (дата, автор, текст; лентой как комментарии). Дата последней работы — по последней записи.
    - «Активные клиенты» — закреплены за диетологом и есть активный абонемент; «Обработал» — клиенты с ≥1 записью за выбранный период; результаты — минус кг и минус % жира (InBody), минус см по сумме обхватов, со старта абонемента.
    - Права: новые ключи в PERM_CATALOG на оба отчёта; диетолог видит только своих клиентов (без see_all), управляющий — всех.
- **(записано 25.11.2026) Новый отчёт «Пик пробных» — обсуждаем, ТЗ не собирать до команды «собирай».** Цель: видеть, в какой день, неделю, месяц и в произвольный период было больше всего пробных **записано** и **пришло**.
  - Визуал: столбчатая диаграмма + линейная кривая на одном графике (палитра как в план-факте: #1A1A1A / #1E7B34 / #6B4F1D, подписи значений на столбцах).
  - Группировка: День / Неделя / Месяц / Свой период (выбор дат). Пик (максимум) подсвечивается.
  - Данные сейчас: `fitbase_visits` где `is_trial = true`; отмены (status 2) не считаются; «Пришли» = status 3. Есть `booked_at` (когда записали) и `visit_date` (на какой день пробное). После переезда — `crm_bookings` (kind=free, пробное) через слой-адаптер, как в отчёте «Товары».
  - **Решения Сергея 25.11.2026:**
    - Место — колонка «Маркетинг», рядом с Факт дня / Дневной такт; доступ как у Факта дня.
    - Вид графика переключается: «Линия» (по линии на каждую метрику, ось X — даты) и «Столбцы» (на каждую дату — столбцы по метрикам рядом, с подписями чисел).
    - Три режима метрик:
      1. «По дню пробного»: **Записаны** (сколько пробных стоит на этот день, по `visit_date`, без отмен) и **Пришли** (из них status 3).
      2. «По дню записи»: **Записали** (сколько записей сделали в этот день, по `booked_at`, без отмен) и **Пришли** (сколько из записанных в этот день потом пришли — когорта: на какую бы дату ни было их пробное; подтверждено Сергеем 25.11).
      3. «Все три»: Записали (booked_at) + Записаны (visit_date) + Пришли (visit_date, status 3).
    - Неделя — как в ТБУ, четверг…среда.
    - Фильтры: источник и менеджер, как в Факте дня.
    - **Часовой разрез (Сергей 25.11.2026):** отдельный вид «По часам». Ось X — часы 08:00…23:00, значения — сумма за все дни выбранного периода (по тем же трём метрикам и режимам). Час: Записали — по времени `booked_at`; Записаны и Пришли — по времени начала пробного `visit_at`. Время — Asia/Almaty (UTC+5). Ниже — таблица-тепловая карта «день × час» (строки — даты периода, колонки — часы 08–23, цифра в ячейке, чем больше — тем насыщеннее цвет), чтобы видеть, в какой день и в какой час больше всего. Записи вне 08–23 — в крайние колонки «до 08» / «после 23».
    - Разрез по дням недели (Пн…Вс) — Сергей не просил, не делаем.
- **(записано 25.11.2026, сводка незакрытых задач, решения Сергея)** Покупка «вернулась» — **отдельный тип** (не продление). Отчёты по кассе — вместе с ТЗ предоплаты/рассрочки.
- **(записано 24.11.2026) Отчёты по Кассе CRM (crm-kassa) — ТЗ не собирать до команды «собирай».** Данные — из таблиц кассы CRM (crm_cash_shifts, crm_sales, crm_sale_payments, crm_refunds, crm_cash_movements и будущие таблицы предоплат/рассрочек/заявок на возврат), не из Fitbase.
  1. **Отчёт по смене** — все операции смены (продажи, доплаты, платежи по рассрочке, возвраты, заявки на возврат, внесения/изъятия) с фильтрами: вид операции, способ оплаты, сотрудник (кассир/менеджер), клиент, период/смена.
  2. **Отчёт по кассе (закрытия по дням)** — список смен по датам; клик по смене → сводка: сколько продаж и на какую сумму, по способам оплаты, возвраты, внесения/изъятия, остаток на начало и на конец дня, ожидаемые / фактические / разница, кто открыл и закрыл. Состав сводки — вся информация, которая сейчас есть в закрытии смены модуля «Менеджер» (CashClosing, шаблон zakrytie-smeny.xlsx: купюры, монеты, безнал, «сдал» + ФИО, номер закрытия).
  3. **Отчёт по возвратам** — все возвраты и заявки: дата, клиент, продажа, сумма оплаты / предложено системой (70%) / возвращено, способ, причина, кто оформил, кто подтвердил или отказал, статус заявки.
  4. **Отчёт по рассрочкам** — клиенты в рассрочке: сумма, срок, оплачено, осталось, ближайший платёж, просрочка (дни), заблокирован ли.
  5. **Отчёт по предоплатам** — продажи с неполной оплатой: клиент, абонемент, цена, оплачено, долг, дата продажи, заблокирован ли абонемент.
- **Мобильная версия — доска отчётов (записано 04.11, ТЗ не собирать до команды):** на телефоне группы (Менеджер, Продажи, Клиенты, Маркетинг, Настройки) — аккордеон: заголовок группы → раскрывается список отчётов; открытые группы запоминаются; отчёт открывается на весь экран с «← Отчёты», фильтры свёрнуты в «Фильтры (N)». Отчёты по замерам и InBody — см. zamery.md (отчёт клиента на телефоне).
- Скрытые продавцы и подписи (записано 03.11, решения Сергея, ТЗ не собирать до команды):
  - Бонус 30 000 ₸ в ЗП — галочка у сотрудника на месяц, по умолчанию ВЫКЛ, на следующий месяц НЕ переносится (нужна колонка plan_bonus_on boolean default false в payroll_month_employee). Начисляется, если галочка включена И выполнен общий план студии
  - Скрытые продавцы (сейчас Сергей и Назира — Иман Назира, она продаёт, но не консультант): их продажи ВХОДЯТ в общий факт, кассу, общий план. Скрываются только личные строки/линии/рейтинги (строки кассиров, графики по продавцам, «По кассирам», «По менеджерам»). В ЗП — скрыты
  - Решение Claude: список скрытых — в Настройках (таблица сотрудников отчётов: имя для подписи, «скрыт в рейтингах»), одна общая кнопка-переключатель «👁 Скрытые» в фильтрах Факта дня, Метрик и ЗП; включена — скрытые показываются серым с пометкой «скрыт»; выбор запоминается (localStorage)
  - Подписи на графиках и в таблицах: «Факт · Назерке», «План · Назерке» — имя (поле name сотрудника Fitbase), не фамилия; при совпадении имён — имя + первая буква фамилии
  - Все кассиры с операциями в периоде должны появляться (Назира тоже)
- ТБУ и недельные/месячные метрики (записано 03.11, обсуждаем): образец — файл Сергея «SWQ» (листы «ТБУ», «Статьи расходов», «Лиды | week», «Метрики | week», «Метрики | month», «Таргет | week»). Нужны: страница «Статьи расходов» (нормативы %, постоянные расходы по фондам и статьям, расчёт ТБУ = постоянные ÷ (1 − доля процентов)), отчёт «ТБУ неделя / месяц» (фонды выручки → маржинальный доход → фонды → СКД → фонды СКД → итог, выполнение ТБУ %, нарастающий итог), «Лиды · неделя», «Продажи · неделя» (план, факт, кол-во, средний чек, по продавцам), «Метрики · месяц» (июл–дек + год, план/факт/кол-во/средний чек/динамика). Решения Сергея 03.11:
  - Неделя — четверг…среда (как в файле: 24.09, 01.10, 08.10…)
  - Постоянные расходы вводятся ЗА МЕСЯЦ; неделя = месяц × 7 ÷ дней в месяце (месяц сходится точно)
  - Оклады и бонусы в ТБУ — переключатель «Максимум / Текущий»: Максимум = норматив из «Статей расходов» (фонд окладов + % бонусов), Текущий = фактическая ЗП из отчёта «Зарплата» (смены, % новых/продлений/товаров, бонусы) за период
  - Переменные строки недели (банк удержал, непредвиденные, подарки, строительство, себестоимость мерча и т. п.): по умолчанию норматив; если введена сумма вручную — берётся она, норматив не считается
  - Выручка ТБУ = чистые продажи из Fitbase: абонементы + мерч (мерч = все товары), за вычетом возвратов, без тестов
  - Затраты и просмотры по каналам (TikTok, Instagram и др.) в недельной метрике — ручной ввод
  - «Статьи расходов» и ТБУ — только админ
  - Визуализация (предложено, Сергей не возражал): «Статьи расходов» в Настройках; отчёт «ТБУ» Неделя/Месяц — плитки (цель ТБУ, выручка, % выполнения, итог, нарастающий), водопад фондов, столбики выручка vs ТБУ + линия нарастающего итога, таблица как в листе; «Метрики» — вкладки День / Неделя / Месяц
- «Метрики по дням» — график динамики (записано 03.11, ТЗ не собирать до команды): ниже текущей таблицы метрик линейный график по дням месяца (образец — график «План и Факт» из листа Сергея: дни по оси X с днями недели, линии план и факт), чтобы видеть пики и просадки по дням. Вид переключается галочками (можно включать несколько линий сразу):
  - продажи: общий факт, общий план, факт по каждому продавцу (кассиру), план одного продавца (план продавца — продумать, откуда берётся: доля общего плана или отдельный ввод)
  - лиды: факт и план по лидам
  - стоимость лида, бюджет
  - разные единицы (₸ и шт) — две оси Y или отдельные режимы, продумать
- Одним ТЗ: автозагрузка отчётов Замеры / InBody / Продажи + крон Fitbase (/run/fitbase-ops 15 мин, /run/fitbase-crm-sync 30 мин, 08–23) + отчёт «Товары»
- После деплоя: запустить «Обновить Fitbase» → синк лидов/визитов/абонементов → проверить Факт дня 01.10–30.10 (итог = 4 920 000 ₸, возвраты = 642 000 ₸).
- Проверить select count(*), count(manager), count(client_fitbase_id) from fitbase_leads where created_date >= '2026-10-01'.
- Проверить select count(*), count(end_date) from fitbase_contracts.
- Новый отчёт для админа: Менеджер → «Работа с клиентами» (по `script_events`).
- «Занятия и загруженность»: по аппаратам, абонементам, фильтры.
- Отчёты из своей Кассы (`crm_sales`).
- Отчёт «Товары» (записано 30.10, обсуждаем, ТЗ не собирать): в колонке отчётов между «Факт дня» и «Дневной такт». Сколько продано товаров (шт, ₸) за период. Сразу проектировать под будущий переезд на свою CRM: источник данных — слой-адаптер (сейчас fitbase_operations item_type = 'product', потом crm_sales / sale_items / product_supplies), расчёт и интерфейс от источника не зависят. Детали — обсудить.
