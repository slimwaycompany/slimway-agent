# Модуль: CRM — Касса

Чат в claude.ai: «CRM: касса» · Файл: `docs/modules/crm-kassa.md`

## Назначение
Вкладка «Касса»: смены, продажа абонементов/услуг/товаров/депозита, смешанная оплата, бонусы, промокоды, возвраты. Касса не фискальная (фискальный чек пробивают в своей онлайн-кассе).

## Где код
- Сервер: `src/http/crm.ts` — все API `/kviz/api/crm/shifts/*`, `/kviz/api/crm/sales`, `/kviz/api/crm/checkout`, `/kviz/api/crm/refund`, `/kviz/api/crm/clients/:id/balance`, `/kviz/api/crm/clients/:id/plans`, `/kviz/api/crm/clients/:id/balance-ops`, `/kviz/api/crm/lifecycle`, `/kviz/api/crm/promo-codes/validate`
- Сервер lifecycle: `src/index.ts` — `GET/POST /run/crm-lifecycle` (CRON_SECRET)
- Клиент: `kviz/client/src/pages/crm/KassaPage.tsx` — полный UI кассы
- Клиент (карточка клиента): `kviz/client/src/pages/crm/ClientsPage.tsx` — баланс в шапке, вкладки «Абонементы» и «Продажи»
- Роутинг: `kviz/client/src/App.tsx` — маршрут `/crm/cashier` → `KassaPage`

## Таблицы
- `crm_cash_shifts` — одна открытая смена на студию; opening_cash (= counted_cash прошлой закрытой), expected/counted/difference при закрытии
- `crm_cash_movements` — внесение (in) / изъятие-расход (out) с комментарием
- `crm_sales` (number, client_id null = гость, cashier, manager, discount_kind none/promo/admin, status completed/partially_refunded/refunded) + `pay_mode` (full/prepay/installment), `paid_amount`, `debt_amount`, `installment_months`, `installment_day`
- `crm_sale_items` (plan/product/deposit), `crm_sale_payments` (kind: sale/topup/installment, shift_id, installment_id, created_by, paid_at)
- `crm_installments` — платёжный график рассрочки: sale_id, client_id, n, due_date, amount, paid_amount, paid_at, status (pending/partial/paid/cancelled)
- `crm_supply_writeoffs` — списание товара по партиям
- `crm_client_plans` + `crm_client_plan_items` — купленные абонементы/услуги и остаток сеансов по аппаратам; статусы not_activated / active / frozen / expired / refunded / cancelled
- `crm_balance_ops` (wallet deposit/bonus, + / −) + вью `crm_client_balances`
- `crm_promo_usages`, `crm_refunds`, `crm_refund_items`, `crm_refund_payments`
- `crm_settings`: `kassa.prepay_min_first` = 5000, `kassa.installment_block_days` = 3
- Функции: `crm_checkout(jsonb)` (расширена pay_mode/installment), `crm_sale_pay(jsonb)` (доплата/рассрочка), `crm_refund(jsonb)` — одна транзакция; `crm_shift_expected_cash(uuid)`. Execute только у сервера.

## Сделано

### 27.12.2026 · b660213 · task 242 · касса открывает продажу, находит клиента, долг в карточке

- **`KassaPage.tsx` строки 707–708 (catalogPath):** `typeof null === 'object'` → краш при открытии продажи. Исправлено: `catalogPath === null ? null : typeof === 'string' ? ... : catalogPath.group`. Теперь «Новая продажа» открывается.
- **`useSale.ts` setClient:** убрана строка `if (v === null) setClientSearch('')` — она сбрасывала поисковый запрос при каждом нажатии клавиши. Поиск клиента снова работает.
- **`KassaPage.tsx` clientManagerRow:** результаты поиска (`ClientSearchResult`) имеют поле `name`, а не `full_name`. Исправлено: в список `c.name`, при выборе `setClient({ id, full_name: c.name, ... })`.
- **`KassaPage.tsx` clientCard:** читались несуществующие `balanceInfo.full_name/bonus_balance/deposit_balance/debt_amount` → теперь `sale.client.full_name`, `balanceInfo.bonus/deposit/debt`.
- **`src/http/crm.ts` GET /clients/:id/balance:** добавлено поле `debt` = сумма `crm_sales.debt_amount > 0` по клиенту (параллельный запрос). Строка «Долг» видна если > 0.
- **`useSale.ts` тип balanceInfo:** добавлен `debt?: number`.

### 26.12.2026 · task 239 · акции, ограничения покупки, промокоды

- **`src/core/promoCode.ts`** (новый) — `applyPromoCode()`: чистая функция валидации и применения промокода. Проверяет is_active, starts_at, expires_at (date-only → 23:59:59 UTC+5 = 18:59:59 UTC), max_uses, клиентские ограничения, weekdays, branch_ids, item_kinds, targets include/exclude, allow_promo_plans, min_total; распределяет скидку пропорционально с ограничением max_discount.
- **`src/core/promoCode.test.ts`** (новый) — 8 тестов, подключены к `npm test`.
- **`src/http/crm.ts`**: новый эндпоинт `POST /kviz/api/crm/plans/buy-check` — вызывает `crm_plan_buy_error` RPC для каждого плана, возвращает `{plan_id: errorMsg}`. Graceful-degradation если функция не существует. Эндпоинт checkout переведён на `applyPromoCode`. Эндпоинт validate возвращает расширенный результат (`needs_client`, `item_kinds`, `max_discount`, `min_total`, `allow_promo_plans`). RPC_ERROR_MAP добавлены 7 новых кодов (`PLAN_ONLY_NEW`, `PLAN_ONLY_RETURNING`, `PLAN_LIMIT_CLIENT`, `PLAN_LIMIT_TOTAL`, `PLAN_SALE_NOT_STARTED`, `PLAN_SALE_ENDED`, `PLAN_ONLY_NEW_OR_RETURNING`). Планы POST/PATCH: добавлены поля `max_per_client`, `max_total`, `rebuy_after_refund`, `only_new`, `only_returning`, `sale_from`, `sale_to`; права — `settings.promo_plans` или `settings.abonements`.
- **`kviz/client/src/pages/crm/KassaPage.tsx`**: `buyErrors` state в `SaleScreen` и `SaleScreenLegacy`. При изменении `sale.clientId` — POST /plans/buy-check по всем планам; план с ошибкой приглушён, причина на карточке. Перед оплатой (`handleSubmit`/`handleSubmitLegacy`) — повторная проверка только плана из корзины.
- **Исправлены 3 бага**: пустой список целей промокода теперь возвращает ошибку; expires_at date-only учитывает UTC+5 (не UTC); per-client лимит проверяется при checkout.

### 26.12.2026 · task 228 · кешбэк и возврат тем же способом оплаты

- **`src/core/refundPayments.ts`** — `getRefundAvailable(saleId)` из `crm_sale_payments − crm_refund_payments` по методу; `validateRefundPayments(available, proposed)` — проверка «не превышает доступное по каждому методу»; `splitRefundProportional(available, amount)` — пропорциональное разбиение суммы возврата.
- **`src/core/refundPayments.test.ts`** — 11 тестов, подключены к `npm test`.
- **`src/core/permissions.ts`** — добавлены `kassa.bonus_rules` (настройки кешбэка) и `reports.bonuses` в каталоги; не включены в `branch_manager` (admin-only).
- **`src/core/scheduler.ts`** — два новых задания: `bonus-sync-recent` (каждые 10 мин, вызывает `crm_bonus_sync_recent({p_hours:72})`), `bonus-expire` (ежедневно в 00:10 UTC+5, вызывает `crm_bonus_expire`). Оба с graceful-degradation если SQL-228 не применён.
- **`src/http/crm.ts`** — `bonusSyncFire(saleId, by)` fire-and-forget после checkout / sale-pay / refund. Проверка лимита бонусов (до `prepayMin`) при checkout: 409 `{code:'BONUS_LIMIT', allowed, error}`. Возврат тем же способом: без `payments` → `splitRefundProportional`; с `payments` → `validateRefundPayments` перед вызовом `crm_refund`. То же в `refund-requests/:id/execute`. Новые эндпоинты: `GET /clients/:id/bonus-lots`, `POST /bonus-quote`, `GET/PUT /bonus-settings`, `GET/POST/PATCH/DELETE /bonus-rules`, `GET /bonus-report`.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `BonusSection` (настройки + правила кешбэка) + `BonusRuleDialog` в группе «Деньги» Настроек.
- **`kviz/client/src/lib/useSale.ts`** — `bonusQuote` state (debounce 600ms POST /bonus-quote), передаётся в `onDone` 7-м аргументом.
- **`kviz/client/src/pages/crm/KassaPage.tsx`** — показ «Начислится N бонусов» в CartPanel и «Начислено / Начислится» на экране успешной продажи.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`** — `BonusLotsSummary` в карточке клиента: баланс, ближайшее сгорание, таблица лотов.
- **`kviz/client/src/pages/reports/ReportsPage.tsx`** — `BonusReportSection` (начислено/оплачено/возврат/сгорело/остаток по клиентам, CSV, двойной клик → продажа) в группе «Отдел финансов».
- **`kviz/client/src/tips/tips.ts`** — 5 новых подсказок (`kassa.bonus-*`, `settings.bonus-*`).
- Всё с graceful-degradation: если SQL-228 не выполнен — касса продаёт как раньше, бонусы молча не показываются.

### 26.12.2026 · task 227 · касса карточками R-Keeper (части 1–5, 7–8)

- **useSale.ts** (новый) — хук с полной логикой корзины, оплаты, промокодов, рассрочки, sessionStorage (`kassa-cart-${branchId}-${displayName}`). Экспортирует `addPlan`, `addProduct`, `addDeposit`, `undoItem`, `restoreItem` и всё состояние.
- **saleCalc.ts** (новый) — чистые функции `computeDiscount` / `computePaymentStatus` + тесты `saleCalc.test.ts` (18 тестов, подключены к `npm test`).
- **SaleScreen** (новый) — 3-панельный layout (30%/40%/30%). Левая панель: карточка клиента / описание позиции; центр: карточки групп → папки → позиции; правая: CartPanel + клиент/менеджер + «Оплатить». Поиск по всем группам. Нажатие → выбор, «Добавить» → корзина. Депозит: быстрые суммы 10/20/50 тыс. Телефон: каталог/корзина переключаются кнопкой снизу.
- **ShiftOpen** переработан: 30%/70%, левая — info + баланс + крупные кнопки (48px), правая — унифицированная таблица операций (продажи+платежи+движения+возвраты), поиск, отбор. Двойной клик → `SaleViewModal` / `RefundExecuteModal`. Мобиль (<1024px): горизонтальная строка info + кнопки, таблица ниже.
- **SaleScreenLegacy** рефакторирован на `useSale` (убрано ~200 строк дублей). Кнопка «Новый вид» в левой панели.
- **CartPanel** (общий компонент) — смешанная оплата (1-4+ способа), «Остаток сюда», сдача для наличных, 5-сек undo удалённой позиции.
- **Настройки → Касса → Карточки** (`settings.kassa_cards`) — порядок, цвет, картинка, папки, скрыть.
- Право `settings.kassa_cards` добавлено в `src/core/permissions.ts`; эндпоинты `GET/PUT /kviz/api/crm/kassa-cards` и `GET /kviz/api/crm/kassa/popular` в `src/http/crm.ts`.
- Токены `--kcard-teal/blue/.../gray` (свет + тёмная тема) в `public/ui/tokens.css`.
- Подсказки `kassa.group.*`, `kassa.sale.legacy`, `kassa.sale.add`, `kassa.sale.undo` и др. в `tips.ts`.

### 26.12.2026 · task 226 · единый вид документов (1С-стандарт) — CashDocsJournal

- `kviz/client/src/pages/finance/CashDocsJournal.tsx`: журнал переведён на `DocList` (колонки, статус-иконка, контекстное меню, отбор); форма документа обёрнута в `DocWindow` (заголовок, кнопки Провести/Записать/Снять, вкладки Движения/История).
- Добавлены поля `posted_at`, `deleted_by`, `deleted_at` в тип `CashDoc` и пробрасываются в `DocWindow` (кто провёл, кто удалил).
- `isDirty` отслеживает несохранённые изменения через `<form onChange>`; `DocWindow` показывает 3-кнопочный оверлей «Записать / Не записывать / Отмена» при закрытии с несохранёнными данными.
- Вкладка «Движения» показывает строки из `crm_cash_movements` + `crm_safe_movements` по `doc_id`.
- Журнал поддерживает быстрый клиентский фильтр (`quickFilter`) через контекстное меню «Отобрать по» / «Кроме» / «Снять отбор».
- Оверлей документа — чистый `div` (не `Modal`), чтобы не было двойного заголовка с `DocWindow`.
- `src/http/finance.ts`: хотфикс типизации `created_at` в сортировке движений (`.sort` теперь получает `MovRowTyped`).

### 26.12.2026 · task 235 · finance.changed + CashDocsJournal useLive

- `src/http/kviz.ts`: `/finance/` пути теперь возвращают `['finance.changed', 'kassa.changed']`; прямые вызовы `emitLive` из `finance.ts` удалены (middleware покрывает).
- `kviz/client/src/pages/finance/CashDocsJournal.tsx`: добавлен `useLive(['finance.changed'], load)`.

### 26.12.2026 · task 233 · sessions_left из состава, новые поля возврата

- `src/http/crm.ts`: кассовый список абонементов клиента и возвраты переведены на `getPlanBalances` (остаток читается из `crm_client_plan_items`, не из `crm_client_plans.sessions_left`). Новые эндпоинты `POST /refund-requests/preview` и `PATCH /refund-requests/:id/terms`.
- `crm_refund_requests` — новые поля: `extra_amount numeric`, `extra_comment text` (нужен SQL-233).

### 26.12.2026 · task 230-3 · РКО в минус только с правом, useClientSearch в КассаPage

- `kviz/client/src/pages/finance/CashDocsJournal.tsx`: `canNeg = useAllow('kassa.refund_minus','create')`. При INSUFFICIENT_CASH: без права → `toast.error` и выход; с правом — confirm «Провести в минус» как прежде.
- `kviz/client/src/pages/crm/KassaPage.tsx`: удалён дублирующий `doClientSearch` + `useEffect` + `searchTimer`. Единый `useClientSearch(fetchCrmClients)` через импортированный стабильный `fetchCrmClients`.

### 25.12.2026 · task 230 · убраны кнопки «Заявление» из окна возврата

- `kviz/client/src/pages/crm/KassaPage.tsx`: удалены обе кнопки «Заявление» из раздела возврата — в незавершённом состоянии и в завершённом. Поле `statement_printed_at` / `statement_printed_by_name` больше не отображается.

### 25.12.2026 · task 223 · незакрытая смена прошлого дня блокирует кассу + объявление
- `src/core/cashShift.ts` (новый) — `todayUtc5()`, `ShiftRow`, `getOpenShift()`, `validateShift()` (pure, без DB), `assertShiftForMoney()`, `ShiftError` (status 409, body {code, error, shift?}).
- `src/http/crm.ts` — `shiftCheckMW` перед `idempotent()` для checkout и refund (ошибка смены не кэшируется); `assertShiftForMoney` в sale-pay, shifts/:id/movements, refund-requests/:id/execute; GET /shifts/current возвращает `is_past_day` и `server_today`.
- `src/http/finance.ts` — POST /cash-docs/:id/post с `source='cash'` проверяет смену через `assertShiftForMoney`; ShiftError с кодом SHIFT_PAST_DAY отдаётся 409 вместо «Нет открытой смены».
- `kviz/client/src/pages/crm/KassaPage.tsx` — `PastDayShiftModal` блокирует экран если `is_past_day`; перезагрузка при `kassa.changed`, при фокусе вкладки и в UTC+5-полночь.
- `src/http/shell.ts` + `public/shell-app.js` — полоса объявлений `#ann-bar` (28px), `--ann-h` вычитается из `#work-area`; GET/PUT `/kviz/api/announcement` через `app_system_flags` key `'ui.announcement'`; `emitLive({topic:'announcement.changed'})`.
- `kviz/client/src/pages/crm/SettingsPage.tsx` — `AnnouncementSection` (только admin): тумблер, текст 500 символов, тон (info/warn/urgent), срок; доступен в группе «Настройки → Объявление».
- `src/core/cashShift.test.ts` (новый) — 6 тестов pure-функции `validateShift`.

### 25.12.2026 · task 218.1 · окно продажи с возвратами и кнопками
- `src/http/finance.ts` → `GET /reports/sale/:id`: добавлены `branch_name`, `has_plan`, `refunds[]` из `crm_refund_requests`, `payments[]` с именами через `crm_payment_methods`.
- `kviz/client/src/components/SaleViewModal.tsx` (новый): полное окно продажи — состав, оплаты, возвраты; «Чек», «Договор», «Оформить возврат», «Копировать ссылку».
- `public/shell-app.js`: `KIND_TAB.sale='reports'`; открытие sale из поиска через `openEntity` → App.tsx lazy overlay.

### 24.12.2026 · task 214 · документы из отчётов, кнопки РКО и ПКО
- `kviz/client/src/pages/finance/CashDocsJournal.tsx`: `DocForm` и `DocFormProps` экспортированы; кнопка «Пометить на удаление» заменена на «Отменить проведение» (`POST /unpost`) и «Удалить» (`DELETE /:id`); «Печать» добавлена в черновик.
- `src/http/finance.ts`: убран лишний `.eq('branch_id', branchId)` из GET/:id, unpost, DELETE, print — документ теперь доступен при городском/сетевом скоупе; `scopeCoversDoc` проверяет доступ. Добавлен `GET /kviz/api/reports/sale/:id` для просмотра продажи из отчёта.
- `kviz/client/src/pages/reports/ReportsPage.tsx`: `EntityModalRouter` — клик по строке отчёта открывает `CashDocModal`, `SkladDocModal`, `SaleViewModal` или `RefundDocByIdModal` прямо в отчёте без потери позиции.
- `kviz/client/src/pages/reports/shell/ReportShell.tsx`: новый prop `renderEntityModal`; обработчик клика по строке либо открывает модалку, либо шлёт `postMessage` как раньше.
- `kviz/client/src/pages/crm/SkladPage.tsx`: экспортирован `SkladDocModal`.

### 24.12.2026 · task 203 · рассрочка на всю сумму

**`kviz/client/src/pages/crm/KassaPage.tsx`**:
- Режим «Рассрочка»: скрыт блок «Оплата» (платёж не нужен), payload `payments: []`.
- Добавлен предпросмотр графика платежей: N равных дат с дня D каждого следующего месяца, сумма последнего платежа — остаток. Tip: `kassa.installment_schedule`.
- Валидация: для рассрочки нет проверки `paidTotal`.
- Кнопка: «Оформить рассрочку · 15 000 ₸ на 3 мес.».

**`kviz/client/src/tips/tips.ts`**: добавлен `kassa.installment_schedule`.

### 23.12.2026 · task 194 · SaleScreen 3-панели, заявление на возврат из карточки клиента

**`kviz/client/src/pages/crm/KassaPage.tsx`:**
- `SaleScreen` перестроен в 3-панельный вид: левая панель (240px) — смена (номер, кассир, баланс нал/безнал, список движений, кнопка «← Назад в смену»), кнопка-коллапс (20px), центральная панель (flex:1) — выбор клиента + вкладки + тайловая сетка каталога (`auto-fill minmax(160px,1fr)`), правая панель (460px) — корзина. На планшете (≤1280px) левая панель схлопывается по умолчанию. На телефоне — три таба «Товары / Корзина / Смена». Кнопка «Оплатить» — жёлтая (`var(--act)` / `var(--on-act)`). Добавлены состояния `shiftBalance`, `saleMovements`, `leftOpen`, `mobileTab`, `winW`; эффекты загрузки `/shifts/:id/balance` и `/shifts/:id/movements`.
- Кнопка «Оплатить» стала жёлтой (`background: var(--act), color: var(--on-act)`).
- `RefundExecuteModal`: убрано требование `statement_printed_at` из `allPrinted` (теперь только RKO + receipt); авто-привязка заявления после execute из `crm_audit_log`.

**`src/http/crm.ts`:**
- `POST /kviz/api/crm/refund-statement/print` — загружает клиента/план, формирует `refund_statement` templateValues, вызывает `renderDoc`, пишет `crm_audit_log {entity_type:'client', action:'refund_statement_print'}`, возвращает HTML. Право: `kassa.refund_statement` edit.
- Execute endpoint: не требует `statement_printed_at`; после выполнения ищет в `crm_audit_log` последнее `refund_statement_print` за 30 дней для клиента и автоматически заполняет `statement_printed_at/by` в `crm_refund_requests`.
- `ACTION_LABEL`: добавлен `refund_statement_print: 'Заявление на возврат напечатано'`.

**`src/core/permissions.ts`:** добавлен `kassa.refund_statement` в PERM_CATALOG и пресеты `hall_admin`, `branch_manager`, `rop`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`:**
- `ClientPopup`: `RefundStatementModal` с чекбоксами абонементов, кнопкой «Все», полями дата/причина/сумма/способ возврата; печатает через скрытый iframe POST→HTML→srcdoc→print.
- Кнопка «📄 Возврат» в шапке карточки (право `kassa.refund_statement` edit, только свой филиал).

**`kviz/client/src/pages/reports/ReportsPage.tsx`:** добавлена колонка «Заявление» в таблицу возвратов (дата + автор); колонка добавлена в Excel-экспорт.

**`kviz/client/src/tips/tips.ts`:** добавлены `kassa.refund-statement`, `kassa.refund-statement.print`, `kassa.refund-statement.all`.

### 23.12.2026 · task 183 · Блоки cash_not_closed / cash_diff в сводке

**`src/http/kviz.ts`:** `GET /kviz/api/summary` добавил блоки `cash_not_closed` (смены без Z-отчёта >1 ч по расписанию), `cash_diff` (расхождение Z-отчёта и смены) через `getBranchControl(branchIds, now)`. `cash_diff.amount` отдаётся только при праве `kassa.closings` (иначе поле скрыто). `renderSummary` в `public/shell-app.js` отображает оба блока.

### 21.12.2026 · ТЗ 175 · Сейф, статьи РКО/ПКО, промокод без ограничений, атомарное проведение

**`src/core/permissions.ts`:** добавлен `kassa.safe` в PERM_CATALOG и ACCESS_CATALOG; добавлен в пресеты `branch_manager`, `fin_director`, `senior_accountant`. Переименована метка `settings.expense_items` → «Статьи РКО и ПКО».

**`src/http/finance.ts`:** `checkSql175()` / `getSafeBalance(branchId)`; `GET /kviz/api/finance/safe` (остаток сейфа, право kassa.safe); `GET /kviz/api/finance/branches` (список филиалов по scope); create принимает `item_id`, `source`, `branch_id`; `POST /:id/post` — атомарный UPDATE WHERE status='draft', при ошибке движения откатывает в draft; источник safe → crm_safe_movements вместо crm_cash_movements; item code 'safe_in'/'safe_out' создаёт двойную запись (касса + сейф); unpost обращает safe-движение.

**`src/http/crm.ts`:** промокоды POST/PATCH/DELETE — `requireAdmin` → `allow(settings.promos, edit)`.

**`kviz/client/src/pages/crm/KassaPage.tsx`:** `canSafe`, `safeBalance`; загрузка баланса сейфа при canSafe; строка «Сейф: N ₸» в сайдбаре; кнопки «Инкассация →» и «← Из сейфа» (только при canSafe).

**`kviz/client/src/pages/crm/SettingsPage.tsx`:** `PromoCodesSection` — checkbox «Без ограничений» скрывает срок/лимиты/applies_to_all, бейдж в списке; `ExpenseItemsSection` — два таба Расход/Приход, lock-иконка для is_system; label «Статьи РКО и ПКО».

**Ожидает SQL-175:** crm_safe_movements, finance_cash_docs.source, bp_expense_items.kind/code/is_system. До SQL — существующие РКО/ПКО работают без изменений.

### 19.12.2026 · ТЗ 168 · Единый рендер печатных форм — finance.ts и crm.ts

**`src/http/finance.ts`:** убраны `fillXlsxTemplate`/`xlsxToPrintHtml`/`import path`/`TEMPLATES_DIR`; добавлен `import { renderDoc } from './docs'`; эндпоинт `GET /:id/print` теперь вызывает `renderDoc(kind, values)` вместо прямой xlsx-сборки.

**`src/http/crm.ts`:** убраны те же xlsx-импорты; добавлен `import { renderDoc } from './docs'`; `GET /refund-requests/:id/print/:doc` принимает doc = `'rko'|'statement'|'receipt'|'buyer'` → маппинг в коды `renderDoc`; `printed_at`-логика сохранена.

### 17.12.2026 · ТЗ 161 · Защита закрытия смены

**`src/http/crm.ts`:** `getCloseCheckData(shiftId, session)` — читает `kassa.close_guard_enabled`, pending approved refunds, booking'и сегодня без статуса (starts_at ≤ now); `GET /shifts/:id/close-check`; guard в `PATCH /shifts/:id/close` и `close-with-doc`: если guard включён и списки непустые — 409 с `{guard:true,refunds,bookings}`, пропускает если `force:true` + право `kassa.shift_close_override` (аудит в `crm_audit_log`).

**`kviz/client/src/pages/crm/KassaPage.tsx`:** `canCloseOverride = usePerm('kassa.shift_close_override','edit')`. `handleCloseShiftClick`: перед открытием `showClose` вызывает `/close-check`; если guard-данные непустые → показывает `CloseGuardModal` (список возвратов/записей, кнопки «Открыть в БП», «Открыть в Расписании», «Закрыть без проверки» с комментарием ≥5 симв.).

**`kviz/client/src/pages/crm/SettingsPage.tsx ClassesSection`:** toggle `kassa.close_guard_enabled` (по умолчанию `true`).

### 17.12.2026 · ТЗ 157 · Кнопка «Договор» после продажи

**`KassaPage.tsx`:** `onDone` callback расширен параметрами `(num, html, saleId, clientId, hasPlan, payMode)`. Экран «done»: добавлена кнопка «Договор» (показывается если `hasPlan && clientId`); загружает `/kviz/api/docs/render/contract` или `contract_partial` (по `payMode`) через fetch → iframe → print. Кнопка «Печать квитанции» продолжает работать независимо; модальное окно не закрывается (как и было).

### 16.12.2026 · task 106 · Предоплата, рассрочка, доплаты, метки, отчёты

**`src/http/crm.ts`**: переключатель `pay_mode` (full/prepay/installment) в `POST /checkout` — проверка прав `kassa.sale_prepay/installment`, передача `prepay_min`/`installment_months/day` в RPC. Новый `POST /sale-pay` — принимает доплату/платёж рассрочки через `crm_sale_pay` RPC (право `kassa.sale_topup`). Новый `GET /installments` — график платежей рассрочки с `crm_sales` join (право `reports.installments`). Новый `GET /sales/with-debt` — продажи с `debt_amount > 0` (право `reports.prepayments`). `GET /shifts/:id/payments` — доплаты/рассрочки за смену. `GET /shifts/:id/sales` — добавлены `paid_amount`, `debt_amount`, `pay_mode`. `POST /schedule/bookings` — блок записи если `debt_amount > 0` или просрочены installments (> `kassa.installment_block_days` дней). `calcRefund` / создание заявки — используют `paid_amount` вместо `total`; item-level пропорционально. Убран заглушечный 400 из `PATCH /client-auto-labels/:code`. `CLASSES_KEYS` и PUT settings: добавлены `kassa.prepay_min_first`, `kassa.installment_block_days`. 9 новых строк `RPC_ERROR_MAP`.

**`src/core/permissions.ts`**: 3 новые права кассы (`kassa.sale_prepay/installment/topup`) и 2 права отчётов (`reports.prepayments/installments`); пресет `branch_manager` включает все три кассовых.

**`kviz/client/src/pages/crm/KassaPage.tsx`** (`SaleScreen`): переключатель режима оплаты (только для корзины из абонементов + клиент выбран), поля рассрочки (месяцы/день), загрузка `prepay_min` из настроек, расчёт `remaining` по режиму, валидация в `submit()`. `ShiftOpen`: новый столбец «Долг», кнопка «Доплата» → `TopupModal`; блок «Доплаты и платежи рассрочки» из `/shifts/:id/payments`. Новый компонент `TopupModal` — форма доплаты с выбором способа оплаты, POST `/sale-pay`.

**`src/core/clientAutoLabels.ts`**: `batchAutoLabelsForDay` и `batchAutoLabelsToday` — загружают `kassa.installment_block_days` из `crm_settings`, делают два дополнительных запроса (`crm_sales` с `debt_amount > 0`, `crm_installments` с просроченным `due_date`), ставят метки `debt` и `payment_overdue` автоматически.

### 16.12.2026 · task 155 · Окно проведения возврата с 4 кнопками

**`kviz/client/src/pages/crm/KassaPage.tsx`**: новый компонент `RefundExecuteModal` — загружает полные данные заявки, показывает 3 кнопки печати (РКО, Заявление на возврат, Возвратный чек) и кнопку «Провести» (активна только после печати всех трёх). Каждая кнопка: GET `/kviz/api/crm/refund-requests/:id/print/:doc`, скрытый iframe + `contentWindow.print()`. После печати кнопка зеленеет, показывает время и имя. После проведения — экран «Возврат проведён» с кнопками повторной печати. Обработка CASH_NEGATIVE с «Провести в минус» по праву `kassa.refund_negative`. Список «Возвраты к проведению»: кнопка «Открыть» (вместо «Провести»), вся строка кликабельна.

**`src/http/crm.ts`**: новый `GET /kviz/api/crm/refund-requests/:id/print/:doc` — формирует значения для шаблона (branch + client + sale данные, пересчёт нал/безнал), вызывает `fillXlsxTemplate` + `xlsxToPrintHtml`; при первой печати ставит `<doc>_printed_at` и `<doc>_printed_by_name`. `POST .../execute` теперь проверяет все 3 `*_printed_at` (409 если не напечатаны, guard через `checkSql155Available`). `GET /:id` расширен — добавлены `crm_sale_items`, `crm_clients(iin,address)`, доступ также по `kassa.refunds view`. Шаблоны: `rko.xlsx` (существующий), `refund-statement.xlsx`, `refund-receipt.xlsx`.

**Права**: `kassa.refunds print` и `reports.refunds print` проверяются через `canDo()` (v3-действие).

### 16.12.2026 · task 154 · Охват документа при проведении/удалении РКО/ПКО (главный баг)

Исправлен главный баг: `POST /:id/post` в `src/http/finance.ts` использовал legacy-уровень `'view'` и не проверял охват документа — с правом «Провести: Личное» можно было провести любой чужой документ.

Теперь: `allow(..., postPerm, 'edit')` + `scopeCoversDoc(session, permKey, 'post', doc)` — если охват v3 = `'own'`, проверяется `created_by_id === session.id`; если `'branch'`/`'city'` — по ветке документа. Аналогично для `unpost` и `delete`.

Список документов (`GET /cash-docs`) теперь фильтруется через `accessFilter` для v3-пользователей (branch + owner). `created_by_id` добавлен в select списка. Подробнее — в `docs/modules/logins.md` (task 154).

### 14.12.2026 · task 153 · Строка «Сейчас» (нал+безнал) и возвраты в движениях наличных

**`src/http/crm.ts`**:
- `cashInShift` → разделён: `shiftBalance(shiftId) → { cash, noncash }` (export); `cashInShift` теперь возвращает `.cash` — поведение не изменилось, все вызывающие работают как прежде.
- Новый `GET /kviz/api/crm/shifts/:id/balance` → `{ cash, noncash }`: `requireAuth` + `requireKassaToken` без ограничения по режиму.
- `GET /kviz/api/crm/shifts/:id/movements`: теперь возвращает также проведённые возвраты смены (`crm_refunds.shift_id`), только наличную часть (`crm_refund_payments.crm_payment_methods.kind='cash'`). Поле `source: 'movement'/'refund'`; возвраты с `type:'out'`, `comment:'Возврат: ФИО'`, `created_by` = кассир. Список отсортирован по `created_at`.

**`kviz/client/src/pages/crm/KassaPage.tsx`** (`ShiftOpen`):
- Добавлено состояние `shiftNow: { cash, noncash } | null`.
- `load()` загружает `/shifts/:id/balance` — обновляется везде, где обновляется список движений (после продажи, возврата, РКО/ПКО).
- Строка «Сейчас» под «Открытие»: «Нал **X ₸** · Безнал **Y ₸**», flex-wrap для мобильной.
- Движения: возвраты отображаются красным `−X ₸` как обычные `type:'out'` строки — изменений рендера не потребовалось.

### 14.12.2026 · task 140.4.2 · Промокод: скидка на сервере; способ оплаты обязателен

**`src/http/crm.ts`** — `POST /kviz/api/crm/checkout`:
- `discount_kind:'promo'` больше НЕ требует права `kassa.discounts` (только `'admin'`-скидка требует).
- Добавлена `applyDiscountToItems(items, type, value)`: до вызова `crm_checkout` каждая non-deposit позиция получает поле `discount` (пропорционально, остаток на последней). Promo: сервер перепроверяет активность/лимиты кода и фильтрует позиции по `crm_promo_targets` если `applies_to_all=false`. Admin: применяет `admin_discount_type/value`. Это устраняет `PAYMENT_MISMATCH`.

**`kviz/client/src/pages/crm/KassaPage.tsx`**:
- `paidTotal` считает только строки с выбранным способом (раньше считал все, включая пустые методы — `✓ сходится` при незаполненной строке).
- На `submit`: если строка с суммой > 0 и без метода → ошибка «Выберите способ оплаты».

### 14.12.2026 · task 140.4.1 · Права v3 на смене и в РКО/ПКО

**Смена кассы** — `src/http/crm.ts`: эндпоинты `POST /kviz/api/crm/shifts`, `PATCH /shifts/:id/close`, `.../close-with-doc` теперь проверяют `canDo(session,'kassa.shift_open_close','create') || can(session,'kassa.shift','edit')` (legacy fallback). `kviz/client/src/pages/crm/KassaPage.tsx`: кнопки «Открыть смену» и «Закрыть смену» рисуются по тому же условию через `useCan` — без права кнопки нет, а API возвращает 403.

**Финансы (8 действий)** — `src/http/finance.ts`: insert пишет `created_by_id: session.id`, POST /post — `posted_by_id: session.id` (нужно для охвата «Личное»). GET list фильтрует по `created_by_id = session.id` при `scopeOfAction(permKey,'view') === 'own'`; тот же own-guard в GET /:id и PATCH. Проверки по действиям: POST (create) — `canDo(permKey,'create')`; PATCH — `canDo(permKey,'edit')`; POST /post — `canDo(permKey,'post')`; POST /delete на `posted` — требует И `unpost` И `delete`; на `draft` — только `delete`; GET /print?format=html — `canDo(permKey,'print')`, `?format=xlsx` — `canDo(permKey,'export')`. У всех — legacy-fallback через `can()`.

**Клиент** — `kviz/client/src/pages/finance/CashDocsJournal.tsx`: 8 отдельных флагов (`canCreate/canEdit/canPost/canUnpost/canDelete/canPrint/canExport`) через `useCan`; «+ Новый» — по `canCreate`; «Пометить на удаление» — только при `canUnpost && canDelete`; кнопки «Печать» и «Скачать Excel» — по своим правам (ранее print/export давали edit через `legacyPermsFromAccess`, теперь — нет).

### 10.12.2026 · task 139 · Финансы РКО/ПКО; убрать «Внесение / Изъятие»

**`src/http/finance.ts`** (новый): 7 эндпоинтов — `GET /kviz/api/finance/cash-docs`, `GET /:id`, `POST /`, `PATCH /:id`, `POST /:id/post`, `POST /:id/delete`, `GET /:id/print?format=html|xlsx`. Механика как у Склада: черновик → провести → пометить на удаление. Проведение вставляет `crm_cash_movements` (type=out/in), `emitLive(kassa.changed)`. Обратное движение при удалении проведённого. Экспортирует `cashInShift` из crm.ts (добавлен export). 503 при отсутствии `finance_cash_docs` (SQL-139 не выполнен).

**`src/lib/xlsxTemplate.ts`** (новый): `fillXlsxTemplate(path, values)` заменяет `{поле}` во всех ячейках xlsx (обычный текст и RichText), стили/объединения/ширины сохраняются; `xlsxToPrintHtml(buffer)` конвертирует первый лист в HTML-таблицу с `@page`, зум-масштабированием на 1 лист. Инлайн-копия `amountInWords`.

**`src/core/permissions.ts`**: новый блок `finance` — `finance.rko`, `finance.rko_post`, `finance.pko`, `finance.pko_post`.

**`src/http/crm.ts`**: `cashInShift` стал экспортированной функцией; `POST /kviz/api/crm/shifts/:id/movements` ограничен только admin (остальным 403 с подсказкой); `PUT /crm/branch` принимает `director_name`, `chief_accountant_name`.

**`kviz/client/src/pages/finance/CashDocsJournal.tsx`** (новый): компонент журнала + формы документа РКО/ПКО; фильтры периода/поиска/статуса; DocForm с полями суммы, получателя, основания (быстрый список + свободный ввод), дополнительными полями; кнопки Записать/Провести/Провести и закрыть/Печать/Скачать Excel/Пометить на удаление; мобильная версия (форма в full-screen overlay ≤640px).

**`kviz/client/src/pages/crm/KassaPage.tsx`**: удалён `MovementModal` и кнопка «Внесение / Изъятие»; добавлены ссылки «+ ПКО» / «− РКО» при наличии прав `finance.pko`/`finance.rko`; клик открывает `CashDocsJournal` в оверлее поверх кассы.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`BranchSection`): поля «Руководитель (ФИО для документов)» (`director_name`) и «Главный бухгалтер (ФИО)» (`chief_accountant_name`).

### 09.12.2026 · task 134 ч.11 · Товары только со склада 0090
- `KassaPage.tsx`: загрузка продуктов совместима с новым форматом `{ products }`, `stock = stock_by_wh['0090']`; `activeProducts` фильтрует только `is_active && stock > 0` — товары без витрины не показываются.
- Checkout `crm.ts`: цена из `crm_products.retail_price` (не из вью `crm_product_stock`); предпроверка 0090 перед RPC → 400 «Недостаточно на витрине».
- `translateRpcError`: `NO_SALE_WAREHOUSE:` + обновлён `OUT_OF_STOCK:` под новый формат SQL-135-B.

### 08.12.2026 · (коммит ниже) · hotfix · «Провести» возврат по заявке — 500
**`src/http/crm.ts`** (`POST /kviz/api/crm/refund-requests/:id/execute`): payload для `crm_refund` был другой формы (branch_id, amount, fee_amount, без `shift_id`/`items`/`reason`/`created_by`), а `payments_plan` клиент никогда не заполняет → RPC падал → 500. Теперь payload собирается как в `POST /refund`: `shift_id` открытой смены (нет смены → 409), `items` = позиция заявки или все позиции продажи (`qty` полностью, `amount` = одобренная сумма, делится пропорционально `total`), `payments` = `payments_plan`, а если пуст — способы оплаты продажи из `crm_sale_payments` пропорционально (возврат тем способом, которым платили). Ошибки RPC → `translateRpcError`, 400 с понятным текстом. После возврата — `runAutomation` по клиенту.
### 04.12.2026 · 3f83e32 · task 126 ч1 · Открытие смены без ввода суммы

**`src/http/crm.ts`** (`GET /kviz/api/crm/shifts/current`): при отсутствии открытой смены теперь возвращает `{ shift: null, last_closed: { number, closed_at, counted_cash } | null }` — данные последней закрытой смены для справочного показа.

**`kviz/client/src/pages/crm/KassaPage.tsx`** (`ShiftClosed`): убрано поле «Остаток на открытие (₸)». Показывается справочная строка «Остаток с закрытия смены №… от …: N ₸» (если есть закрытые смены). Кнопка «Открыть смену» не передаёт `opening_cash` — сервер сам берёт `counted_cash` последней закрытой смены филиала.

### 03.12.2026 · 04e0b2f · task 125 · Фикс POST /refund-requests (500 «позиция не найдена»)

**`src/http/crm.ts`** (`POST /kviz/api/crm/refund-requests`): `crm_sale_items` не имеет колонок `client_id` и `client_plan_id` — их убрали. `client_id` теперь берётся из `crm_sales` по `sale_id`; `client_plan_id` — из `crm_client_plans` по `sale_id + plan_id`. `paid_amount = item.total`. Правка имён колонок: `created_name` → `created_by_name`, `decided_name` → `decided_by_name`, `decided_comment` → `decision_comment`.

### 02.12.2026 · task 121 · Убран прямой возврат; блок «Возвраты к проведению»

**`KassaPage.tsx`**: удалён компонент `RefundDialog` и кнопка «Возврат» (ранее только admin). Добавлено состояние `approvedRequests` — загружается при открытии: `GET /kviz/api/crm/refund-requests?status=approved&limit=20`. Блок «Возвраты к проведению» появляется над историей смены, если есть одобренные заявки. Кнопка «Провести» вызывает `POST /kviz/api/crm/refund-requests/:id/execute` → `crm_refund` RPC.

Прямой возврат из Кассы более невозможен — только через заявку (BpPage) + согласование.

### 01.12.2026 · task 119 · Менеджер ≠ кассир, дефолт менеджера, автозаполнение из клиента

**`KassaPage.tsx`**: дефолт поля «Менеджер» изменён с `displayName` на пустую строку — теперь по умолчанию «— Менеджер не выбран —». При выборе клиента делается `GET /kviz/api/crm/clients/:id/manager` → `manager_name` из `crm_clients.manager_user_id`; если менеджер найден — подставляется автоматически. Добавлена пустая опция «— Менеджер не выбран —» первой в списке.

**`src/http/crm.ts`**: новый `GET /kviz/api/crm/clients/:id/manager` → `{ manager_name: string | null }` — ищет `manager_user_id → app_users.display_name`.

Баг «515 продаж с 0 ₸» закрыт (см. crm-core.md, task 119 ч.2).

### 26.11.2026 · task 108 (А) · Печать закрытия смены по Excel-шаблону
- **`kviz/client/src/lib/closingDocHtml.ts`** полностью переписан: HTML-разметка заменена встроенной константой `TEMPLATE` (точная копия `templates/zakrytie-smeny.html`); замена плейсхолдеров `{{...}}` через `vals`-объект; HTML-экранирование через `esc()`; деньги — `fmtMoney()` (целые, ` / ` → обычный пробел); даты — `fmtDT()` UTC+5 (`Asia/Yekaterinburg`); купюры/монеты из `cash_count`. Добавлены поля `legal_name`, `bin`, `city`, `address` в `ClosingDoc`.
- **`src/http/crm.ts`** (`PATCH /shifts/:id/close-with-doc`): перед сборкой `closing_doc` запрашивает `crm_branches` и добавляет `legal_name`, `bin`, `city`, `address` в снимок — для новых закрытий branch-info уже в `closing_doc`. Старые закрытия показывают пустую организацию/адрес.

### 25.11.2026 · task 98 · Серый экран, мастер-пароль, печать, 0₸, квитанция, права, выгрузка
- **Hotfix**: `SettingsPage.tsx` — `KassaPasswordsSection` заменено `useContext(PermContext).can` → `usePerm('settings.kassa_passwords','edit')`. Добавлен `import { usePerm }` в файл.
- **Мастер-пароль**: `src/http/crm.ts` — `isMasterConfigured()` (regex `/^\$2[aby]\$\d{2}\$.{53}$/`); `GET /kassa/status` теперь возвращает `master_configured: boolean`. UI: строка «Мастер-пароль: настроен/не настроен». `src/index.ts` — startup `console.warn` если хэш есть, но не bcrypt.
- **Печать закрытия смены**: `kviz/client/src/lib/closingDocHtml.ts` — A4, 12mm, Arial, B&W, покупюрная ведомость из `cash_count`, подпись. Используется в `KassaPage.tsx` и `ReportsPage.tsx` вместо инлайн-HTML.
- **Запрет 0₸**: `src/http/crm.ts checkout` — загружается `is_free_booking`, если цена 0 и !is_free_booking → 400. UI: карточки плана серые/disabled с пометкой «Продажа за 0 ₸ запрещена».
- **Квитанция**: `kviz/client/src/lib/receiptHtml.ts` — 80mm, SlimWay, позиции, оплаты. После продажи — кнопка «Печать квитанции» на экране успеха. В истории смены (full/master) — кнопка «Квитанция» рядом с «Возврат».
- **Права**: `kassa.discounts` — проверка в `/kviz/api/crm/checkout` при `discount_kind !== 'none'`. `schedule.attend` — уже был в task 96. `kassa.bonus` — не реализована оплата бонусами в checkout, см. `logins.md`.
- **Выгрузка клиентов**: `GET /kviz/api/crm/clients/export` — `clients.export` perm, same filters, phone mask, writeAudit. `ClientsPage.tsx` — кнопка «Excel», client-side xlsx через SheetJS.

### 25.11.2026 · task 96 · Пароли кассы, покупюрная ведомость, фикс цен импорта
- **`KassaPage.tsx`**: `KassaAuthOverlay` — ввод пароля с режимами `sales`/`full`, локаут после 5 ошибок; `CloseShiftWithDoc` вместо `CloseShiftModal` — покупюрная ведомость (NOTES/COINS), ожидаемая наличность с сервера, печать через iframe.srcdoc, скачивание шаблона Excel. `api()` передаёт `X-Kassa-Token`. В режиме `sales` скрыты движения, возвраты, бонусы.
- **`src/http/crm.ts`**: `makeKassaToken`/`requireKassaToken` (HMAC, 12ч, `kv:1`); POST `/kassa/auth` (bcryptjs, логаут при 5 ошибках); POST `/kassa/set-password`; GET `/kassa/status`; POST `/kassa/unlock`; GET `/kassa/closings`; GET `/shifts/:id/closing-data`; PATCH `/shifts/:id/close-with-doc`. Существующие кассовые эндпоинты защищены `requireKassaToken`.
- **`src/index.ts`**: `runCrmImportFixPrices` — исправляет `crm_sales.total=0` через `fitbase_operations.raw->>'order_id'`; эндпоинты GET/POST `/run/crm-import-fix-prices?mode=dry|apply`.
- **`src/core/permissions.ts`**: добавлены `kassa.closings` и `settings.kassa_passwords`.
- **`src/config.ts`**: `KASSA_MASTER_PASSWORD_HASH` (optional env).
- **Нужен SQL** (не выполнен): колонки `crm_branches.kassa_*`, колонки `crm_cash_shifts.closing_*`, таблица `crm_kassa_auth_log` — см. QUEUE.md.

### 24.11.2026 · task 89 (2) · Показ ограничения «Когда действует» в каталоге
- **`KassaPage.tsx`**: интерфейс `Plan` — добавлены `allowed_weekdays?`, `time_from?`, `time_to?`. Карточка абонемента/услуги показывает строку ограничения оранжевым (`formatPlanRestriction`), если ограничение есть.

### 24.11.2026 · task 89 · Cross-абонементы в каталоге, поиск по названию/цене
- **`KassaPage.tsx`**: `Plan.items` обновлён — `device_type_code: string | null`, `device_type_codes?`, `is_unlimited?`, `daily_limit?`. Загружаются `deviceTypes` (GET /crm/device-types). Строка состава в карточке плана использует `itemLabel(i, dtNameMap)`. Добавлено поле `planSearch` — фильтр по названию и цене на вкладках Абонемент/Услуга.

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер; задача без мобильной вёрстки не считается выполненной. Проверка `npm run check:mobile`, скриншоты 375 и 1440 в отчёте.
- Продажа и возврат — только через rpc (в старой CRM продажа могла создаться наполовину).
- Гостю — только товары. Неполная анкета — предупреждение, не блок.
- Старт абонемента: «с первого посещения» или с даты (не дальше max_deferred_start_days). Автоактивация через N дней; ежедневная задача 00:05 активирует/истекает.
- Поле «Менеджер» отдельно от кассира (кассир = залогиненный).
- Смешанная оплата, сумма сходится до тенге. Депозит — произвольная сумма. Нельзя оплатить пополнение депозита с депозита.
- Бонусы: начисляет/списывает только админ с причиной; 1 бонус = 1 ₸; без лимита оплаты бонусами.
- Промокод или скидка админа — не вместе; на пополнение депозита скидки не действуют. Расчёт скидки — на сервере (% до целого тенге, фиксированная — пропорционально).
- Только админ: менять остаток открытия, цену строки, скидка, возврат, бонусы.
- Возврат абонемента: сумму вводит админ, причина обязательна; товар возвращается на склад по партиям.
- **Печать закрытия смены — только `templates/zakrytie-smeny.html`** (копия Excel-шаблона), разметку не менять; при изменении xlsx — перегенерировать html и обновить константу `TEMPLATE` в `closingDocHtml.ts`.
- Закрытие смены — `CloseShiftWithDoc` в Кассе: покупюрная ведомость (купюры 500–20000, монеты 1–200), ожидаемая наличность (`/shifts/:id/closing-data`), JSON-снимок `closing_doc`, `closing_no` (max из обеих таблиц + 1), печать HTML через `iframe.srcdoc`, Excel-шаблон с `/kviz/api/cash/closing-template`. Старый `CashClosing.tsx` в Менеджере убран.
- Пароль кассы: bcryptjs, режимы `sales`/`full`/`master`; токен HMAC-SHA256 (12ч, `kv:1`, `kassa.` prefix при подписи) в памяти React — уход с вкладки = пароль снова. Мастер-пароль только из env `KASSA_MASTER_PASSWORD_HASH`, нет env — не работает без ошибки. 5 неверных → `kassa_locked_at`, разблокирует full/master.
- Тестовые продажи — на клиенте «ТЕСТ Тестов»; чистка — SQL от Claude.
- Параметр RPC `crm_checkout` передаётся как `{ p: payload }`. items: `type`, `unit_price`, `start_date` (null = с первого визита). payments: `method_id` integer, `amount`.
- Параметр RPC `crm_refund` передаётся как `{ p: payload }`; `shift_id` добавляется на сервере. payments: `method_id` integer.
- Параметр RPC `crm_shift_expected_cash` передаётся как `{ p_shift: uuid }`.
- Оба RPC возвращают объект: checkout → `{sale_id, number, total}`, refund → `{refund_id, amount}`.
- Цены планов и товаров в checkout берутся с сервера (БД). Нет плана/товара в БД — 400, RPC не вызывается.
- `crm_cash_movements.type` (не `direction`); нет `branch_id` в INSERT.
- `crm_balance_ops.amount` — знаковый (отрицательный для изъятий), нет колонки `direction`.

## Мобильная версия
Задача 34 (04.11.2026):
- `KassaPage` — `ShiftOpen`: боковой блок (280px) стекается вертикально на ≤640px (`kassa-shift-open`, `kassa-shift-sidebar`), движения наличных ограничены 200px.
- `KassaPage` — `SaleScreen`: правая панель (380px) стекается вниз (`kassa-sale-body`, `kassa-sale-right`); кнопка «Оформить» sticky (`kassa-sale-submit`).
- Модальные окна (MovementModal, CloseShiftModal, RefundDialog) используют `width: '90%', maxWidth: 420` — уже адаптивны.

## Сделано
### 23.11.2026 · 2680116 · task 85 — fitbase-продажи исключены из расчётов смены
- `crm_sales` получила колонку `source text check in ('crm','fitbase') default 'crm'`. Fitbase-импортированные продажи пишутся с `source='fitbase'` и `shift_id=null` → автоматически не попадают в суммы смены и расчёт ожидаемой наличности. Код кассы не менялся — фильтрация по `shift_id IS NOT NULL` уже работала.
- `crm_sales` также получила `fitbase_order_id bigint` и `paid_at timestamptz` для связки с историей Fitbase.
- Karточка клиента: вкладка «Продажи» отображает `source='fitbase'`-продажи с меткой «Fitbase» вместо номера чека; поле cashier может быть null — показывается «—».

### 29.10.2026 · (текущий) · payload checkout/refund — явная сборка, правильные ключи
- `crm_checkout` payload: больше нет `{ ...b }`. Сервер собирает payload явно: `items[].type` (не `item_type`), `unit_price` (из БД, не из браузера), `start_date` (null если start_mode != 'date'). `payments[].method_id` — Number(). Если план/товар не найден в БД — 400 без вызова RPC. Ответ `{sale_id, number, total}` (объект, не UUID).
- `crm_refund` payload: аналогично явная сборка — `sale_id`, `shift_id` (с сервера), `reason`, `created_by`, `items`, `payments[].method_id` Number(). Ответ `{refund_id, amount}`.
- `translateRpcError`: неизвестная RPC-ошибка — `console.error` + `GENERIC_CRM_ERROR`; catch в checkout/refund — тоже лог + generic.
- `KassaPage.tsx`: `onDone(num)` принимает номер продажи; экран «Продажа оформлена» показывает «Чек #N» через `lastSaleNum`.

### 29.10.2026 · da948c1 · RPC-фикс, имена колонок, цены с сервера
- `crm_shift_expected_cash`: параметр `{ shift_id }` → `{ p_shift }` (строки ~1190, ~1212); добавлена обработка ошибки при закрытии смены.
- `crm_checkout`: `{ params: payload }` → `{ p: payload }`; цены планов и товаров берутся из БД (`crm_plans.price`, `crm_product_stock.retail_price`), а не из браузера; поле `method_id` в payments переименовано в `payment_method_id` на сервере.
- `crm_refund`: `{ params: payload }` → `{ p: payload }`; `shift_id` открытой смены добавляется на сервере.
- `crm_cash_movements`: поле `direction` → `type`, убран `branch_id` из INSERT; валидация и KassaPage обновлены.
- `crm_sales` SELECT: `total_amount` → `total`, `crm_sale_payments(method_id,...)` → `(payment_method_id,...)`.
- `crm_client_plans` SELECT: `purchase_date` → `purchased_at`, `freeze_used` → `freeze_days_used`, order по `purchased_at`.
- `crm_balance_ops`: убран `direction`, `amount` со знаком (−amount для изъятий).
- `KassaPage.tsx`: интерфейсы `Movement`/`SaleRow` обновлены; убраны инпуты цены для абонементов и товаров (цена только с сервера); поиск клиентов принимает `{items, total}`.
- `RPC_ERROR_MAP`: добавлены `BAD_PAYMENT_METHOD` и `BAD_QTY`.
- `ClientsPage.tsx`: `ClientPlan.purchase_date` → `purchased_at`, `sessions` → `sessions_left`/`sessions_total`; `SaleRow.total_amount` → `total`.

### 28.10.2026 · (следующий) · фикс shift_date + async импорт + phone format
- **Смена открывается**: Сергей добавил `crm_cash_shifts.shift_date date not null default (now() at time zone 'Asia/Yekaterinburg')::date`, код уже передавал это поле.
- **Импорт Fitbase — фоновая задача**: POST `/fitbase-import` запускает фоновый импорт и сразу возвращает `{status:'started'}`. GET `/fitbase-import/status` возвращает прогресс `{status, total, processed, added, updated, skipped, errors}`. Повторный запуск пока идёт — 409. Вставка пачками по 100. Фронт опрашивает раз в 2 сек, показывает прогресс-бар.
- **Phone format fix**: `normalizePhone` в crm.ts теперь возвращает `7XXXXXXXXXX` (без +) — соответствует правилу CLAUDE.md для crm_* таблиц.

### 28.10.2026 · 9574ebf · Этап 2: UI кассы, API смены/продаж/жизненного цикла
- **Сервер** (`src/http/crm.ts`): 19 новых эндпоинтов — смена (current/open/close/expected-cash), движения, продажи списком и детально, checkout, refund, баланс клиента, планы клиента, balance-ops, promo validate, lifecycle trigger.
- **Жизненный цикл** (`src/index.ts`): `GET/POST /run/crm-lifecycle` (CRON_SECRET) — активация `not_activated`, истечение `active` планов.
- **KassaPage** (`kviz/client/src/pages/crm/KassaPage.tsx`): экраны `ShiftClosed` / `ShiftOpen` / `SaleScreen` / `done`. Открытие смены (admin может переопределить остаток), движения наличных, список продаж, полный экран продажи (выбор клиента, вкладки Абонементы/Услуги/Товары/Депозит/Бонусы, корзина, скидки, оплата), возврат (admin).
- **ClientsPage** (`kviz/client/src/pages/crm/ClientsPage.tsx`): баланс (депозит/бонусы) в шапке карточки; вкладки «Анкета» / «Абонементы» / «Продажи» в ClientCard.
- **App.tsx**: маршрут `/crm/cashier` → `KassaPage`.
- **Fitbase import фикс**: читает из `fitbase_clients_cache`; дедупликация по fitbase_client_id (update) и phone (skip); source='fitbase_import'.
- **profile_complete фикс**: вычисляется сервером при POST и PATCH /clients; бэкфилл `/crm/clients/recalculate-profiles`.
- **SQL этапа 2 уже выполнен** (таблицы crm_cash_shifts, crm_cash_movements, crm_sales, crm_sale_items, crm_sale_payments, crm_client_plans, crm_client_plan_items, crm_balance_ops, crm_client_balances, crm_promo_usages, crm_refunds, RPC функции).

### 28.10.2026 · e219a92 · SQL этапа 2 выполнен, ТЗ отдано Claude Code
- Ждём отчёт.

## Открытые баги
- 24.12.2026: из отчётов не открывается документ по клику. РКО/ПКО: в public/shell-app.js в KIND_TAB нет rko и pko, сообщение open-entity отбрасывается (окно с печатью и пометкой на удаление не открыть; обход для печати: Касса → «− РКО» / «+ ПКО»; «Пометить на удаление» там вызывает несуществующий маршрут). sale/refund/sklad_doc: вкладка переключается, но KassaPage и Склад документ не открывают (по коду). Собрано ТЗ 214.
**03.12.2026 — тред «Доделать хвосты пакета 120–122» (найдено по коду, ТЗ по «собирай»):**
- **Заявка на возврат не создаётся (ТЗ 121).** `POST /kviz/api/crm/refund-requests` (`src/http/crm.ts` ~5391) читает из `crm_sale_items` колонки `client_id, client_plan_id` — их в таблице нет (есть sale_id, item_type, plan_id, name, qty, unit_price, total) → select падает → 404 «Позиция продажи не найдена». Чинить: клиент — из `crm_sales.client_id`, абонемент — `crm_client_plans` где `sale_id`=продажа и `plan_id`=позиция (запасной вариант client_id+plan_id), сумма — `total` позиции. То же в `GET /bp/sale/:id/items` (сеансы считаются по несуществующему `item.client_plan_id`, поэтому в окне «plan · 59 000 ₸» без названия и посещений).
- **Список заявок 500.** `GET /refund-requests` встраивает `crm_clients(...)`, `crm_sales(...)`, `crm_sale_items(name)`, а в SQL-121 у `crm_refund_requests` нет внешних ключей → PostgREST не находит связь. Нужен SQL с FK (выдан в чате 03.12) + reload schema.
- **Имена колонок не совпадают с базой:** код пишет `created_name`, `decided_name`, `decided_comment`; в таблице `created_by_name`, `decided_by_name`, `decision_comment`. Поправить в `crm.ts` (insert/update PATCH/cancel), `BpPage.tsx`, `KassaPage.tsx` (~817). `ReportsPage.tsx` уже на правильных именах, кроме `decided_comment` → `decision_comment`.

- **(25.11.2026) Продажа за 0 ₸:** #1060 «крос тест» — абонемент заведён с ценой 0, касса продала. Решить: запрещать продажу абонемента с ценой 0, если он не помечен «Бесплатная — запись без кассы»?
- Phone format migration: если в crm_clients уже есть записи с форматом `+7XXXXXXXXXX` (старый код), их нужно исправить: `UPDATE crm_clients SET phone = regexp_replace(phone, '^\+', '') WHERE phone LIKE '+%';`

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 230 (РКО и ПКО, кнопка «Заявление» убирается из возврата, печать через карточку клиента), 233 (удержание и своя сумма), 235 (касса обновляется сама).
- **25.12.2026, список Сергея (7 пунктов), записано, ТЗ не собирать до «собирай».** п.7 незакрытая смена → ТЗ 223; п.4 документы как в 1С 8 → ТЗ 226 (ждёт скрины); п.2 касса по принципу R-Keeper → ТЗ 227; п.3 кешбэк → ТЗ 228. План и вопросы: `docs/plan-2026-12-25-tz.md`.
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 218: п.7 РКО и ПКО: один клик выделяет, двойной открывает документ, фильтр по выделенной ячейке. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 203 (рассрочка на всю сумму без первого взноса; собрано). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 194: п.23 три отдельных блока, левая панель смены не пропадает, корзина шире, пропорции «Скидка админ»; п.29 заявление на возврат в Кассе не печатать.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** сейф — счёт на филиал, РКО «Инкассация» → сейф, ПКО «Пополнение из сейфа», РКО можно «из сейфа», право «Касса: сейф»; один справочник статей приход/расход (ЗРС берёт расходные, системные не удаляются); РКО/ПКО черновик — любой филиал в охвате, провести — при открытой смене филиала (ТЗ 175).
  - п.13 боковая кнопка «Бизнес-процессы» в Кассе прилипла к левому краю — перенести вправо (старый баг 10.12, лечить сборкой боковых кнопок из порядка вкладок) → ТЗ 170.
  - п.24 ведомость 0 при 202 036 ₸ в кассе: ведомость берёт начальный остаток только из crm_cash_opening (нет записи → 0), смены не смотрит; баг двойного счёта, если as_of > начала периода → ТЗ 175: начальный остаток нала из смен автоматически.
  - п.30 Сейф: в кассе 50–100 тыс., излишек — инкассация вручную в сейф. РКО со статьёй «Инкассация» → деньги в сейф; ПКО «Пополнение кассы из сейфа» → из сейфа; уполномоченный видит остаток сейфа в Кассе → ТЗ 175.
  - п.36 РКО/ПКО: выбор филиала, если у уполномоченного охват Город/Сеть; п.37 Настройки → Статьи РКО и ПКО (добавить/изменить/удалить) → ТЗ 175. п.15 чистый старт кассы: SQL выдан в треде, PEREEZD.md шаг 13 дополнен.
- **16.12.2026 (Сергей, «запиши», полную формулировку даст при сборке ТЗ) — окно неявки (ТЗ 161 защита от дураков + логика неявки ТЗ 158).**
  - Через 1 час после начала записи без статуса «Пришёл» (запись 13:00 → окно в 14:00) всплывает окно. Кто может его закрыть — задаётся в Настройках (право).
  - Варианты: «Пришёл» (забыли отметить) · «Перенос на сегодня или завтра» (только при свободных слотах; это и есть факт переноса) · «Перенос на другой день».
  - «Перенос на другой день»: сначала — был ли звонок (да/нет) и ответ клиента, затем ставится задача и касание в воронке (режим списка), позже — в канбане, на выбранный день.
  - Связано с правилом переноса ТЗ 158 (без права — сегодня/завтра при свободном времени, по праву — любой день) и с блоком закрытия смены ТЗ 161 (записи на сегодня без статуса).
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 155: возврат в кассе — 4 кнопки (РКО-бланк без проведения, «Заявление на возврат» по templates/2/заявление на возврат.xlsx, «Возвратный чек» по templates/2/Возврат покупателю.xlsx, «Провести» активна после трёх печатей).
  - ТЗ 157: после продажи в окне «Новая продажа / Печать чека» — кнопка «Договор» (templates/docs/dogovor.html, два экземпляра — специально), окно после печати не закрывается.
  - ТЗ 161: защита от дураков — нельзя закрыть смену при непроведённом возврате, незакрытом чеке, записях на сегодня без статуса; список недоделанного; выключатель в Настройках.
  - ТЗ 106 (предоплата/рассрочка) — место в очереди спросить у Сергея (вопрос 1 плана).
  - **Ответы Сергея 16.12:** ТЗ 106 — сразу после 155; договор — на всю продажу (срок, сумма, кол-во абонементов дорабатываем); защита кассы — только выключатель, без права обхода.
  - **ТЗ 106 — ответы Сергея 16.12:** только абонементы; предоплата мин. 5 000 ₸; рассрочка — первый взнос может быть 0; долг — пока метка и блок записи; блок рассрочки после 3 дней просрочки (настройка); договор с предоплатой/рассрочкой — отдельный документ в Настройки → Документы (ТЗ 157).
- **10.12.2026 — Сергей, новая пачка (записано, ТЗ 141 «Касса 2.0» по «собирай»).**
  - **Чек (квитанция) — больше данных:** город, ТОО, БИН, адрес филиала, что в чеке (позиции, кол-во, цена), кто продавец, сумма, вид оплаты, дата и время, № чека. QR-код — «пока думаем» (не делать). Повторная печать чека из отчёта по продажам.
  - **Когда касса открыта — показывать, сколько денег в кассе сейчас** (наличные: открытие + продажи нал − возвраты нал ± РКО/ПКО; отдельно безнал за смену), а не сумму на момент открытия.
  - **Подтверждено Сергеем 10.12 (формула текущего остатка):** наличные живут движением и переходят из смены в смену: остаток наличных = остаток на начало (утро) − РКО + ПКО − возвраты нал + продажи нал. Пример: утром 10 000, РКО 500, ПКО 2 000, возврат 1 000, продажа 30 000 нал и 10 000 безнал → «Наличные 40 500 ₸ · Безнал 10 000 ₸». Безнал считается за текущую смену и с новой сменой начинается с 0. Возвраты безналом уменьшают безнал. Те же правила — в «Ведомости по кассе» и «Движении ДС» (ТЗ 144). «Касса» в фильтрах финансов = наличная касса филиала + безналичные счета по видам оплаты (подтверждено).
  - **Два режима (усилить то, что решено 25.11):** пользовательская касса — простая, но со всем самым нужным (продажа, клиент, оплата, чек, текущий остаток); касса уполномоченного (другой код) — весь функционал. У Сергея доступ везде.
  - **Редизайн режима кассы:** «реально удобный формат кассы, а не просто блоки» — продумать как настоящий POS: слева каталог/поиск (абонементы, услуги, товары витрины 0090) плитками с категориями, справа корзина-чек с клиентом сверху, крупные кнопки оплаты (нал/безнал/смешанная), сдача, горячие клавиши, быстрый поиск клиента по телефону; сверху — плашка смены (кто, с какого времени, в кассе сейчас).
  - **Баг: боковая кнопка в окне Кассы** — слева должна быть «Чаты», справа «Бизнес-процессы» (или следующая доступная), сейчас правая прилипла к левой. Причина по коду: боковые кнопки собираются вручную для каждой панели в `src/http/shell.ts` (~650–710). Предложение: собирать левую/правую кнопку автоматически из реального порядка видимых вкладок.
- **10.12.2026 — РКО/ПКО падали: «Could not find the 'cash_account' column of 'finance_cash_docs'».** Код 139 пишет `cash_account`, в SQL-139 колонки не было. SQL-139.1 (выдан в чат 10.12): `add column cash_account text not null default '1010'` + `notify pgrst, 'reload schema'`. В ТЗ 139.1 — понятная ошибка, если колонки нет.
- **09.12.2026 — решения Сергея (тред «Собрать полный список задач и ТЗ»), ТЗ не собирать до «собирай».**
  - **РКО и ПКО (новое, столбец «Отдел финансов» в Отчётах):** журнал как у перемещений Склада — список документов, кнопка «Новый». Поля: филиал (с какого), сумма, кто (от кого / кому), дата — подставляется сама, причина. Кнопки Записать · Провести · Провести и закрыть · Закрыть. «Записать» ничего не двигает; **«Провести» — сразу изъятие (РКО) или внесение (ПКО) денег в кассу филиала.** После — печать по шаблону.
  - **Шаблоны печати:** Excel-файлы РКО и ПКО в templates/, поля в {фигурных скобках} (сумма, сумма прописью, от кого/кому, основание, филиал, БИН, адрес и т.д.). Сейчас в templates/2 лежат образцы 1С без скобок: «РКО для SW.docx» (Word, ТОО SlimWay, БИН 260240005545), «пко.xlsx» (Excel, форма КО-1). Ответ Сергея 09.12: в templates/2 — все исходники, {} там нет; шаблоны со {скобками} делаем сами по этим образцам. Оба — Excel; печать как PDF, всё на одном листе.
  - Видят, создают и проводят РКО/ПКО — только уполномоченные (право).
  - **Из Кассы убрать значки внесения и изъятия** — движение денег только через РКО/ПКО.
  - **Возврат в минус кассы** — только с разрешения уполномоченного лица (bp.md 09.12).
  - Закрытие кассы целиком переезжает в Z-отчёт БП (bp.md 09.12). Образец «Ведомость по кассе» 1С: templates/2/pokasse.png (по филиалу, кассе/счёту, документам, остаток на начало/приход/расход/остаток).
- **02.12.2026 — тред «Фиксы: метки, отметки, аварийное меню» (обсуждаем, ТЗ не собирать до «собирай»; план ТЗ 120–125, вопросы Сергею заданы 02.12).**
  - **Возвраты через «Бизнес-процессы» (ТЗ 123)** — новая вкладка «Бизнес-процессы», пункт «Возвраты»: список всех покупок с фильтрами → покупка открывается как в просмотре + кнопка «Возврат» → окно пересчёта: галочка «30% членский взнос» (вкл по умолчанию), галочка «Пересчитать посещения», галочка «Полный возврат всей суммы», комментарий-причина → заявка на согласование. Уполномоченный: «Бизнес-процессы → Согласование возвратов», лёгкий канбан Новые / Одобрено / Отказ, в заявке кнопки «Одобрить» / «Отказать». Кассир видит решение в Кассе и проводит (или не может провести) возврат через `crm_refund`. Возврат — всегда тем способом оплаты, которым купили. Сверить с решениями 24.11 (кто проводит сразу) — вопрос Сергею.
  - **Ответы Сергея 02.12:**
    - Заявку на возврат создаёт ЛЮБОЙ сотрудник; утверждает только с правом. Решение 24.11 «с правом проводит сразу» заменено: всегда через согласование.
    - «Пересчитать посещения» = минус посещённые сеансы по цене за сеанс (цена ÷ сеансов). Формула предварительная — Сергей: «пока разработка».
- **27.11.2026 — ФИНАЛЬНЫЙ ПЕРЕХОД С FITBASE (записано, ТЗ не собирать до «собирай»).** Одним пакетом перенести из Fitbase всё, что ещё живёт только там, и выключить синки с Fitbase: клиенты, визиты клиентов (в карточку), примерное расписание (в наше Расписание), покупки/абонементы, InBody и замеры, прочие синки. Общий список — `docs/QUEUE.md`, строка «Финальный переход». Здесь: **покупки** (продажи, абонементы, возвраты) — догрузить всё, чего нет.
- **(записано 25.11.2026, сводка незакрытых задач, решения Сергея)**
  - **Баг: Настройки → Пароли кассы — серый экран** (`TypeError: C is not a function`): `KassaPasswordsSection` берёт `can` из `useContext(PermContext)`, а в контексте его нет → заменить на `usePerm('settings.kassa_passwords','edit')`.
  - **Мастер-пароль не срабатывает:** `KASSA_MASTER_PASSWORD_HASH` на Render должен быть bcrypt-хэшем (`$2a$…`), не открытым текстом. Сергею дана команда генерации хэша. В коде: при старте логировать предупреждение, если переменная задана, но не похожа на bcrypt-хэш.
  - Баг «Печать отчёта крышу двигает» (скрины 25.11): печать закрытия смены — упрощённая таблица «Показатель/Сумма» на альбомном листе вместо документа по шаблону templates/zakrytie-smeny.xlsx. В ТЗ 98, часть 4.
  - (26.11.2026) После task 99 печать всё ещё своя («Итоги смены»), не по шаблону. Сделан `templates/zakrytie-smeny.html` — копия xlsx один в один с плейсхолдерами; ТЗ 99-1 — подставить в closingDocHtml.ts.
  - Запрет продажи абонемента с ценой 0, если он не подарок / не «Бесплатная — запись без кассы».
  - Депозит со списанием по СМС-подтверждению — пока НЕ вводим (размышление, СМС-сервиса нет).
  - Предоплата / рассрочка / возвраты с подтверждением + отчёты по кассе — следующее ТЗ после того, как Сергей пришлёт определение `crm_checkout`/`crm_refund` и колонки `crm_sales*` (SQL пишет Claude в чате).
- **(записано 25.11.2026) Пароль на вход в Кассу, 2 режима — ТЗ не собирать до команды «собирай».**
  - При открытии вкладки «Касса» — окно ввода пароля (поверх обычного входа сотрудника по логину).
  - **Пароль продаж** (сейчас 0000) → упрощённый режим для продажников: только окно продажи (клиент, корзина, оплата, «Оформить»). Без истории, без «Операций за смену», без возвратов, без закрытия смены, без настроек и админских функций.
  - **Пароль кассы** (сейчас 12345678) → полный режим: текущее окно Кассы со всеми функциями.
  - Пароли **свои у каждого филиала**; задаются в Настройках (карточка филиала / раздел Кассы). Хранить только хэшем (bcrypt), не открытым текстом.
  - Кто может менять пароли — отдельное право в системе прав (logins.md, `PERM_CATALOG`), например `settings.kassa_passwords`; админ выдаёт его должностям/сотрудникам.
  - **Мастер-пароль Сергея** — всегда проходит и открывает полный режим в любом филиале. В коде и в репозитории пароль НЕ хранить: только переменная окружения на Render (`KASSA_MASTER_PASSWORD`, лучше хэш), значение Сергей вписывает сам.
  - Режим должен проверяться на СЕРВЕРЕ: после ввода пароля сервер выдаёт токен режима кассы (sales / full, филиал, срок); эндпоинты истории, возвратов, закрытия смены, бонусов и т.п. без full-режима отвечают 403. Скрыть кнопки на экране недостаточно.
  - **Ответы Сергея (25.11.2026):**
    1. Пароль действует, пока открыта вкладка «Касса»; ушёл с вкладки / закрыл / обновил страницу — ввести заново.
    2. Режим продаж умеет ТОЛЬКО: открыть смену, продать, закрыть смену. Нет внесений/изъятий, нет лога продаж и операций, нет возвратов.
    3. После 5 неверных паролей подряд — касса блокируется, разблокирует только пароль администратора (полный пароль кассы филиала или мастер-пароль).
    4. Каждый вход пишется в журнал: кто (учётка), когда, филиал, режим, неудачные попытки.
    5. Мастер-пароль Сергея обходит ВСЕ ограничения: полный режим, любой филиал, снимает блокировку после 5 ошибок.
- **(записано 24.11.2026) Предоплата, рассрочка, возвраты с подтверждением — ТЗ не собирать до команды «собирай».**
  - **Предоплата (неполная оплата) — любым видом оплаты:**
    - абонемент можно продать с оплатой меньше цены; остаток = долг клиента по этой продаже;
    - пока долг не закрыт — абонемент в статусе «Не оплачен» (заблокирован): записать в расписание нельзя, в форме записи — «Абонемент не оплачен полностью. Доплатите в Кассе»;
    - доплата — в Кассе отдельной операцией «Доплата по продаже №…» (любой вид оплаты, можно частями); после полной оплаты блок снимается автоматически;
    - в карточке клиента: оплачено / осталось / статус «Оплачен полностью / Частично / Долг».
  - **Рассрочка от студии (без договора и подписания):**
    - при продаже выбрать «Рассрочка» и срок 3 / 6 / 12 / 24 месяца; сумма (за минусом первого взноса, если есть) делится на равные ежемесячные платежи; график платежей с датами хранится у продажи;
    - каждый платёж — операция «Платёж по рассрочке» в Кассе; в карточке клиента — график (оплачено / ближайший / просрочен).
  - **Возвраты:**
    - любой возврат начинается с обязательного комментария (причины);
    - возврат только теми видами оплаты, которыми была покупка (смешанная оплата — по тем же способам, не больше оплаченного каждым способом);
    - в окне возврата предупреждение: «Удерживается 30% — членский взнос. Пересчитайте посещённые сеансы»; максимум к возврату — 70% оплаченного;
    - сотрудник БЕЗ права возврата (право в Настройках, сейчас `kassa.refunds`) — возврат не проводится, а создаётся ЗАЯВКА «Ожидает подтверждения»;
    - заявки видны в списке смены, который переименовать из «Продажи в смене» в «Операции за смену» (продажи, доплаты, платежи по рассрочке, возвраты, заявки на возврат, внесения/изъятия);
    - уполномоченный (с правом `kassa.refunds`) открывает заявку → подтверждает (может изменить сумму, вплоть до 100% — ограничение 70% на него не действует) или отказывает с комментарием; деньги уходят при подтверждении, в его открытой смене;
    - сотрудник с правом возврата сам проводит возврат сразу, тоже с комментарием и с правом вернуть до 100%.
  - **Ответы Сергея (24.11.2026):**
    1. Предоплата: минимальный первый взнос — 5 000 ₸ (продать без оплаты нельзя).
    2. Рассрочка: клиент блокируется (запись запрещена), если платёж просрочен больше N дней; N задаётся в Настройках. Пока платежи по графику — ходит без ограничений.
    3. Рассрочка: первый взнос и день платежа — выбираются при продаже.
    4. Возврат: система сама считает и показывает «к возврату = оплачено − 30%» (70%); посещённые сеансы пересчитывает уполномоченное лицо при подтверждении и при необходимости меняет сумму.
    5. Возврат при рассрочке/долге — возвращаем только фактически оплаченное, остаток долга списывается.
    6. (не обсуждали, предложение) заявка на возврат при подтверждении проводится в открытой смене уполномоченного.
  - **Отчёты по кассе** — записаны в docs/modules/reports.md (раздел «Следующее», 24.11.2026): операции смены, закрытия по дням, возвраты, рассрочки, предоплаты. Делать вместе с этой задачей или сразу после.
  - **Замечено 24.11 на экране «Продажи в смене»:** продажа «#1060 · 0 ₸» (нулевая сумма — проверить, откуда) и скачок номеров #4 → #1060 (номера продаж продолжаются с номеров импорта?).
- **Профиль клиента: раздел «Абонементы» (требования к профилю клиента, 23.11.2026, ТЗ не собирать до команды)** — в карточке клиента CRM (crm-core):
  - Отдельный пакет на каждый аппарат: Vacu Active, Infrashape, Infrastep, Rollshape.
  - В карточке пакета: всего занятий, посещено, остаток, дата открытия, дата окончания, дата окончания доп. срока (например +2 месяца за большие пакеты), сотрудник, открывший абонемент.
  - Функция «скоро заканчивается» — заранее находить клиентов, у которых истекает абонемент/доп. срок или кончаются занятия.
  - Общая стоимость всех купленных абонементов клиента.
  - Статус оплаты: оплачено полностью / частично / есть задолженность; способ оплаты.
  - При покупке нового абонемента старый не удаляется — вся история абонементов хранится в профиле.
  - Покупка автоматически пишет строку в «Примечание (историю клиента)» (crm-core).
- Проверка на проде: открытие/закрытие смены, продажа тестовому клиенту «ТЕСТ Тестов», возврат.
- Настроить cron на `/run/crm-lifecycle` ежедневно в 00:05 UTC+5 (19:05 UTC).
- Печать квитанции.
- **(записано 25.11.2026) Закрытие смены по шаблону `templates/zakrytie-smeny.xlsx` — переезжает из «Менеджера» в Кассу. ТЗ не собирать до команды «собирай».**
  - Порядок: «Закрыть смену» → **покупюрная ведомость** (ввод по факту количества: купюры 500 / 1000 / 2000 / 5000 / 10000 / 20000, монеты 200 / 100 / 50 / 20 / 10 / 5 / 2 / 1; система считает «Сумма наличных в кассе») → формируется документ по шаблону → просмотр / печать / повторная печать.
  - **Шапка документа:**
    - «Закрытие смены №» — порядковый номер смены в системе (crm_cash_shifts.number);
    - «Организация» — из Настроек филиала: ТОО и БИН; «Город, адрес» — адрес филиала; номер точки — в будущем, пока «Б2»;
    - «Начало смены» — фактическое время открытия кассы; «Окончание смены» — время формирования документа.
  - **Блок сдающего смену:**
    - «Наличные: сумма на начало смены» — фактическая сумма при открытии кассы (opening_cash);
    - таблица наличных: по строке на каждую кассу филиала («Касса 1 <адрес>»); количество и номера касс задаются в Настройках филиала, по умолчанию одна — Касса 1. Приход = наличные за смену (продажи, доплаты, внесения), Расход = наличный расход (возвраты наличными, изъятия), Остаток = начало + приход − расход; если касс несколько — итог складывается;
    - таблица безналичных: приход безнала за смену по системе, расход = возвраты безналом (если были);
    - «Расхождения, вследствие операций по CRM» и «Прочие расхождения» — пустые строки, пишут от руки после печати;
    - купюры / монеты — из покупюрной ведомости, «Сумма наличных в кассе» — посчитанная;
    - «Денежные средства ₸ … в сумме … сдал» — сумма пишется от руки; ФИО — автоматически из учётки, под которой закрывают; подпись — от руки.
  - **Блок принимающего смену** («Замечания, выявленные в ходе пересменки», «Подтверждаю принятие денежных средств», «Денежные средства … принял») — НЕ заполнять, остаётся для ручного заполнения.
  - Документ сохраняется (снимок данных на момент формирования) — повторная печать даёт тот же документ.
  - Админ и уполномоченные (право в системе прав) — в Отчётах список дней/смен → открыть закрытие, посмотреть и распечатать (см. reports.md, «Отчёт по кассе (закрытия по дням)»).
  - После запуска — убрать закрытие смены (X-отчёт из Fitbase, CashClosing.tsx, cash.ts) из вкладки «Менеджер» (manager.md).
  - Открытые вопросы: (1) номера закрытий продолжать с текущих номеров «Менеджера» (там с 89) или с номеров смен CRM? (2) если касс 2–3 — как продажа относится к кассе (выбор кассы при открытии смены / у каждой кассы своя смена)? (3) РЕШЕНО 25.11: Остаток = начало + приход − расход (цифры в шаблоне-примере были условные).
- Заморозка абонемента — сделано в crm-core task 94 (заморозка с причиной); проверить, что сдвигает дату окончания.
- Отчёты по продажам из `crm_sales`.
- Оплата бонусами (сейчас бонусы как payment method — зависит от наличия метода в `crm_payment_methods`).
