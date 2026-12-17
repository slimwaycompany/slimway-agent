Модуль: reports (задевает manager, agent, crm-core, crm-schedule, crm-leads)

ТЗ 145 · Все отчёты работают на наших данных (crm_*), а синк с Fitbase кладёт данные к нам
Срочно, до вечера 14.12 (полный переезд с Fitbase). Бывшее ТЗ 127 (docs/tasks/127-reports-metrics-on-crm-data.md — заменяется этим, 127 в очереди не брать). Дашборд с цифрами — не здесь, отдельным ТЗ позже.
SQL-145 Сергей выполняет сам в Supabase ДО начала работы (текст — в чате, в этом ТЗ его нет). Перед кодом проверь, что колонки из SQL-145 есть (CLAUDE.md §2). Если чего-то нет — остановись и напиши.
Делать ПОСЛЕ ТЗ 152 (сначала `git pull --rebase origin main`). ТЗ 152 (Замеры/InBody, `/reports/inbody`, `runFitbaseImport`, `ensureBodyClientForCrm`) не трогать и не переделывать — только вызывать готовое.

═══════════════════════════════════════════════

Зачем. Сергей: «Все данные, которые есть, должны браться не с FB, а храниться у меня, и после отключения Fitbase остаться у меня. И сразу работать уже с моими данными. Но пока не прекращать работу с FB, позже отключим отдельно».
Сейчас «Отчёт по продажам» уже на `crm_sales` (ТЗ 119, `src/http/cash.ts` `/reports/sales` — образец). Остальные отчёты читают таблицы `fitbase_*`, которые пополняются только из Fitbase. После переезда новые продажи, записи, отметки, заявки появляются только в `crm_*` — и эти отчёты перестанут их видеть.

Итог работы:
1. Каждый отчёт читает только `crm_*` (+ наши справочники `fin_staff`, `metrics_*`, `payroll_*`, `app_users`).
2. Синк с Fitbase продолжает работать как сейчас, но всё, что он тянет, дополнительно кладёт в `crm_*` (дубли не создаёт). Таблицы `fitbase_*` остаются в базе как архив, отчёты их не читают.
3. Прошлые периоды не пропадают: история из `fitbase_*` переносится в `crm_*` одной кнопкой (повторный запуск безопасен).
4. Есть экран сверки Fitbase ↔ CRM по месяцам, чтобы Сергей вечером 14.12 увидел, что цифры сошлись.
5. Аварийный переключатель источника отчётов (crm / fitbase) — только для отката, по умолчанию crm.

Что НЕ входит: отключение Fitbase и кронов, удаление `fitbase_*`, кроны контроля (`control*`, `probe*`), Скриптолог, Telegram-бот, АТС, Замеры/InBody (ТЗ 152), Дашборд.

Где сейчас читают fitbase_* (найдено 14.12 по коду, сверь сам `grep -n "from('fitbase_" src -r`):
- `src/http/metrics.ts` — ~37 чтений: `/metrics/funnel`, `/metrics/fact-day`, `/metrics/day-rhythm`, `/metrics/renewals`, `/metrics/daily`, `/metrics/plan-fact`, `/metrics/trial-peak`, `buildClientLeadMap` (fitbase_leads + fitbase_clients_cache), списки источников/менеджеров/кассиров для фильтров.
- `src/http/payroll.ts` `computePayroll` — fitbase_operations + fitbase_contracts (Зарплата, и через него «Мой месяц»).
- `src/http/fin.ts` `loadRevByDate` (ТБУ) — fitbase_operations; `/fin/fitbase-names` — fitbase_operations + fitbase_leads.
- `src/http/cash.ts` — `/reports/occupancy` (fitbase_visits), `/cash/today` (fitbase_operations, экран `CashClosing` в Менеджере), `/reports/cashier-options` (правка кассира в fitbase_operations — оставить, см. часть 2).
- `src/http/manager.ts` — `buildMyMonth` («Мой месяц»: fitbase_leads/visits/contracts/operations), задачи «кому позвонить» (fitbase_clients_cache, fitbase_visits ~326, ~374), `/manager/trials-today` (fitbase_visits), `/manager/week-reels` (проверь).
- `/reports/inbody` в manager.ts — это ТЗ 152, не трогать.

Допустимые значения (сверь с check в базе перед кодом):
- `crm_sales.status`: в отчётах только 'completed'. `crm_sales.source`: 'fitbase' у зеркала Fitbase, у своих продаж — как пишет `crm_checkout` (проверь).
- `crm_sale_items.item_type` in ('plan','product','deposit').
- `crm_payment_methods.kind`: 'deposit' и 'bonus' в выручку НЕ входят (как в `/reports/sales`).
- `crm_bookings.status` / `crm_visit_history.status`: 'booked','cancelled','attended','no_show' (+ 'confirmed', если есть в check). Пришла = 'attended'. Отмена = 'cancelled'.
- Fitbase → наш статус визита (`mapToVisitStatus` в fitbaseBookingsImport.ts): 0,1 → 'booked'; 2 → 'cancelled'; 3 → 'attended'; 4 → 'no_show'.
- `crm_funnel_stages.kind` in ('normal','inbox','success','fail').
- `crm_client_plans.status` — 'not_activated','active','frozen','expired' и др. (смотри check).
- Филиал: везде `branch_id`, сейчас один `00000000-0000-0000-0000-000000000001`. В новых запросах фильтр по branch_id обязателен.

═══════════════════════════════════════════════
ЧАСТЬ 0 — Правила
═══════════════════════════════════════════════
- CLAUDE.md §2: перед работой с каждой таблицей посмотри реальные колонки и check. Код подгоняется под базу.
- Выборки > 1000 строк — только через `fetchAll`; `.in()` — пачками по 150.
- Даты и «сегодня» — Asia/Yekaterinburg (UTC+5), как сейчас.
- Форматы ответов эндпоинтов НЕ менять — фронт отчётов должен работать без правок (кроме мелочей, перечисленных ниже).
- Fitbase-ветку расчёта не удалять: вынести в слой данных за переключателем (часть 3).
- Ошибки Postgres пользователю не показывать.
- После каждой части — `npm run build` без ошибок, коммит и push.

═══════════════════════════════════════════════
ЧАСТЬ 1 — Синк с Fitbase кладёт всё к нам (crm_*)
═══════════════════════════════════════════════
Принцип: кроны Fitbase работают как сейчас (уважают `fitbase.disabled`), после своих шагов дописывают данные в `crm_*`. Всё идемпотентно: ключи `fitbase_order_id`, `fitbase_step_id`, `fitbase_reg_id`, `fitbase_id` (заявки), `fitbase_client_id`, `fitbase_contract_id`.

Новый модуль `src/jobs/fitbaseToCrm.ts` с функциями (каждая — в своём try/catch, отдаёт счётчики, ошибки — в лог и в результат):

1.1 `mirrorClients()` — новые клиенты Fitbase → `crm_clients`.
- Источник — `fitbase_clients_cache` (после ТЗ 152 его обновляет `runClientsSync`). Создаём только тех, чьего `fitbase_client_id` нет в `crm_clients`. Переиспользуй функцию из «Импортировать клиентов» (`runFitbaseImport` в crm.ts, после ТЗ 152 она сначала обновляет кэш) — не дублировать код. Если ТЗ 152 ещё не влито — остановись и напиши.
- Телефон в `crm_clients` — только цифры `7XXXXXXXXXX`. Дубль по телефону с клиентом без `fitbase_client_id` → не создавать второго, проставить `fitbase_client_id` существующему (если он пустой), в лог.

1.2 `mirrorSalesLinks()` — продажи Fitbase привязаны к клиентам.
- `mirrorFitbaseOpsToCrm` (fitbaseSalesMirror.ts) уже кладёт продажи/возвраты в `crm_sales`/`crm_refunds`, но если клиента ещё не было в CRM — `client_id = null` навсегда. Сделать:
  - при вставке писать `crm_sales.fitbase_client_id` (колонка из SQL-145) = `raw.client.id`;
  - после зеркала: `crm_sales` с `client_id is null and fitbase_client_id is not null` → проставить `client_id` из `crm_clients.fitbase_client_id` (пачками).
- Продажа абонемента Fitbase без строки в `crm_client_plans` (новый абонемент, история клиента не импортирована) → для таких клиентов запустить существующий импорт истории по одному клиенту (функция из `fitbaseHistoryImport.ts`, тот же код, что у «Полного переезда»), не больше 20 клиентов за прогон, пауза между клиентами как там. Затем повторно связать `crm_client_plans.sale_id / sale_item_id` (как в зеркале строки ~222–227).

1.3 `mirrorVisits()` — записи/посещения Fitbase → `crm_visit_history`.
- Источник — `fitbase_visits` (их пополняет `syncVisits` в fitbaseCrmSync.ts, окно −7…+14 дней). Для каждой строки: upsert в `crm_visit_history` по `fitbase_reg_id` = `fitbase_visits.fitbase_id`:
  - `client_id` (из `crm_clients` по `client_fitbase_id`; нет клиента → null, колонка после SQL-145 допускает null), `client_fitbase_id`, `status` по таблице выше, `visit_at` — как сейчас пишет импорт записей (проверь тип колонки: дата или время), `training_name` = `service`,
  - новые колонки SQL-145: `starts_at` = `fitbase_visits.visit_at`, `device_name` = `resource`, `trainer_name` = `manager`, `is_trial`, `booked_at`, `abonement`, `client_name`, `source`='fitbase', `branch_id`.
- Если `fitbase_reg_id` уже есть в `crm_bookings` (запись перенесена в Расписание ТЗ 113–114) — в историю НЕ писать, а обновить статус брони только если она ещё 'booked' (не затирать отметку, сделанную у нас).
- Повторный прогон не создаёт дублей и не портит строки, у которых уже есть данные.

1.4 Заявки. `crm-leads-sync` уже каждые 5 минут кладёт заявки Fitbase в `crm_leads` (`fb_created_at`, `ad_source_id`, `fitbase_manager_name`, `fitbase_client_id`, этап). Проверить и дописать только то, чего не хватает:
  - `crm_leads.client_id` пустой, а `fitbase_client_id` есть и такой клиент уже появился в CRM → проставить `client_id` (после `mirrorClients`).
  - Заявки, которые есть в `fitbase_leads`, но которых нет в `crm_leads` (удалены в Fitbase раньше, чем появился `crm-leads-sync`), — переносятся в части 2 (история).

1.5 Подключение.
- `/run/fitbase-ops` (каждые 15 мин): после `mirrorFitbaseOpsToCrm` → `mirrorSalesLinks()`.
- `/run/fitbase-crm-sync` (каждые 30 мин): в конце `runFitbaseCrmSync` → `mirrorClients()` → `mirrorVisits()` → привязка `crm_leads.client_id` → `mirrorSalesLinks()`.
- Время прогона и счётчики — в `sync_state` (ключ `fitbase_to_crm_last`, JSON), показывать в Настройки → «Синк с FB» строкой «Перенос в CRM: <время>, клиентов +N, посещений +N, связано продаж N, ошибок N».
- Новых кронов не добавлять.

═══════════════════════════════════════════════
ЧАСТЬ 2 — Перенос истории из fitbase_* в crm_* (кнопка, один раз)
═══════════════════════════════════════════════
- Настройки → «Синк с FB» (только admin): кнопка «Перенести историю Fitbase в CRM». Фоновая задача с прогрессом (как «Полный переезд»), лок, повторный запуск безопасен.
- Шаги:
  1. Клиенты: все `fitbase_clients_cache` → `mirrorClients()`.
  2. Продажи: `mirrorFitbaseOpsToCrm()` по всей `fitbase_operations` (оно и так читает всё) → `fitbase_client_id` для старых строк уже проставит SQL-145 → `mirrorSalesLinks()` без лимита 20 по истории абонементов (историю абонементов не запускать для всех — только посчитать и показать, сколько продаж абонементов без `crm_client_plans`).
  3. Посещения: `mirrorVisits()` по ВСЕЙ `fitbase_visits` (fetchAll, пачки по 500).
  4. Заявки: строки `fitbase_leads`, у которых `fitbase_id` нет в `crm_leads.fitbase_id`, → вставить в `crm_leads` с `origin='fitbase'`, `is_archived=true`, `fb_created_at` = `fitbase_leads.created_at`, источник → `ad_source_id` по имени из `crm_ad_sources`, `fitbase_manager_name` = `manager`, `fitbase_client_id`, `client_id` по нему, этап — по имени этапа/воронки из `crm_funnel_stages` (не нашли — этап «Отказ» (kind 'fail') архивной воронки по умолчанию; проверь not null и check у `crm_leads` перед вставкой).
  5. Ручные правки кассира: `fitbase_operations.cashier_manual=true` → тот же кассир в `crm_sales.cashier` по `fitbase_order_id` (если там другой).
- Результат — таблица: шаг, было в Fitbase, есть в CRM, перенесено сейчас, не перенесено (с причинами, первые 20).

═══════════════════════════════════════════════
ЧАСТЬ 3 — Слой данных отчётов `src/lib/reportData.ts`
═══════════════════════════════════════════════
Одни функции для всех отчётов. На вход — период (даты YYYY-MM-DD) и филиал, на выход — плоские строки в едином формате. Внутри — переключатель источника (часть 6).

- `salesInRange(from, to)` → строки «заказ»: `id`, `date` (по `paid_at` в +05:00, иначе `created_at`), `amount` (без депозита/бонусов, как `/reports/sales`), `cashier`, `manager`, `client_id`, `client_name`, позиции (`item_type`, `name`, `plan_id`, `total`), способы оплаты, `source`. Только `status='completed'`.
- `refundsInRange(from, to)` → `crm_refunds`: дата, сумма, клиент, исходная продажа, продавец исходной продажи (правило ТЗ 107: возврат — у продавца исходной продажи).
- `classifyPurchase` на crm: тип покупки абонемента 'new' | 'renewal' | 'returned' | 'goods' — правило прежнее (reports.md «Типы покупки абонемента»), но предыдущий абонемент берём из `crm_sales`+`crm_sale_items` (item_type 'plan', сумма > 0, название без «пробн») того же клиента строго до даты покупки, а дату окончания — из `crm_client_plans` (`valid_until`, если есть `extra_until` — его не учитывать) по `sale_item_id` или `fitbase_contract_id`. Окончание неизвестно → 'renewal'. Продажа без клиента → 'new'.
- `visitsInRange(from, to)` → `crm_bookings` (`booking_date`, `starts_at`, аппарат через `device_id`, клиент, абонемент, статус, пробное) + `crm_visit_history` (`visit_at`/`starts_at`, `device_name`, `is_trial`, `booked_at`, статус). Строку истории с `fitbase_reg_id`, который есть в `crm_bookings`, не брать. Пробное: бронь по плану с `crm_plans.is_free_booking=true` или название «Пробн…»; в истории — `is_trial` или `training_name` из `TRIAL_SERVICE_NAMES`.
- `leadsInRange(from, to)` → `crm_leads` (без `is_duplicate`): дата = `coalesce(fb_created_at, created_at)` в +05:00, источник = `crm_ad_sources.name`, менеджер = `app_users.display_name` по `manager_user_id`, иначе `fitbase_manager_name`, клиент (`client_id`, `fitbase_client_id`), воронка и этап (имена), `kind` этапа.
- `clientLeadMap()` — замена `buildClientLeadMap`: клиент CRM → источник и менеджер его последней заявки; запасной ключ — телефон (`crm_clients.phone` ↔ `crm_leads.phone`, последние 10 цифр). Ключ — `crm_clients.id` (а не fitbase id). Экспорт с тем же назначением, что сейчас (`clMgr` используется в «Мой месяц»).
- Сотрудники — единое имя: `staffKey(name)` → `fin_staff` строка, у которой `fitbase_name = name` ИЛИ `display_name = name`; ключ строки = `fin_staff.fitbase_name` если есть, иначе `display_name`; подпись = `display_name`. Нужно, потому что в продажах из Fitbase кассир = имя Fitbase, а в наших продажах — `display_name` из сессии. Планы (`metrics_seller_plan.seller`) и ЗП (`payroll_month_employee.employee`) сейчас хранятся по имени Fitbase — данные в базе не менять, просто сводить оба варианта к этому ключу.
- Кэш в памяти 60 с на (функция + период + источник), сброс через liveBus при новой продаже/возврате/отметке, если такие события есть.

═══════════════════════════════════════════════
ЧАСТЬ 4 — Перевести отчёты на слой данных
═══════════════════════════════════════════════
- `metrics.ts`: `/metrics/daily` (Метрики по дням), `/metrics/fact-day` (Факт дня, включая «продано пробных» и продления), `/metrics/day-rhythm` (Дневной такт), `/metrics/funnel` (вкладка «Воронка»), `/metrics/renewals` (Продления), `/metrics/plan-fact` + `/metrics/seller-plan` (План-факт), `/metrics/trial-peak` (Пик пробных) — все чтения `fitbase_*` заменить на функции части 3.
  - «Квал» = заявка, у которой есть клиент (`client_id` или `fitbase_client_id`). «Живые» = заявка не в архиве, воронка из ('Новые заявки','Новички','Постоянные') по имени, этап не `kind='fail'`.
  - Записи/Пришли по заявке: посещения клиента заявки (по `client_id`), как сейчас по clientLeadMap.
  - Списки для фильтров: источники — `crm_ad_sources` (активные), менеджеры — из заявок периода + `app_users`, кассиры — из `crm_sales.cashier` периода через `staffKey`.
- `payroll.ts` `computePayroll`: продажи и возвраты кассира — `salesInRange`/`refundsInRange`, новые/продления/товары — `classifyPurchase` на crm, сотрудник — `staffKey`. Закрытые месяцы (`payroll_month_close.snapshot`) не пересчитывать.
- `fin.ts` `loadRevByDate` (ТБУ): выручка по дням = абонементы + товары из `salesInRange` минус возвраты (депозит и бонусы не входят). `/fin/fitbase-names` → отдать имена и из `crm_sales.cashier/manager`, и из `crm_leads.fitbase_manager_name` за 90 дней (подпись в Настройках можно оставить).
- `cash.ts`: `/reports/occupancy` (Занятия и загруженность) — `visitsInRange`, аппарат = `crm_devices`/`device_name`, ведущий — `trainer_name` или сотрудник брони (проверь поле). `/cash/today` — продажи за сегодня из `crm_sales` (формат ответа тот же). `/reports/cashier-options` и правка кассира: правка уже пишет и в `crm_sales` — оставить, отчёты берут `crm_sales.cashier`.
- `manager.ts`: «Мой месяц» (`buildMyMonth`) — продажи/заявки/посещения/абонементы на слой данных и `crm_client_plans`; задачи «кому позвонить» (~326, ~374) — `crm_clients` (имя, телефон), посещения — `visitsInRange`; `/manager/trials-today` — пробные сегодня из `visitsInRange` (поля ответа те же: имя, время, аппарат, статус). `/reports/inbody` — НЕ трогать (ТЗ 152).
- Кнопки «Обновить FB» в отчётах оставить (пока FB работает), прятать при `fitbase.disabled=true` (как в «Продажах»).
- В итоге: `grep -n "from('fitbase_" src/http/metrics.ts src/http/payroll.ts src/http/fin.ts src/http/cash.ts src/http/manager.ts` — остаются только ветка «источник = fitbase» в reportData, правка кассира и `/reports/inbody`. В отчёте перечисли, что осталось и почему.

═══════════════════════════════════════════════
ЧАСТЬ 5 — Сверка Fitbase ↔ CRM
═══════════════════════════════════════════════
- Настройки → «Синк с FB» → блок «Сверка с Fitbase» (только admin): выбор месяца (по умолчанию текущий и прошлый), кнопка «Сверить».
- `GET /kviz/api/crm/fb-reconcile?month=YYYY-MM`: по дням и итогом за месяц, две колонки (Fitbase из `fitbase_*` старым расчётом / CRM из reportData) и разница:
  выручка, кол-во продаж (заказов), возвраты ₸, новые / продления / товары ₸, заявки (новые), квал, записи, пришли, пробные записаны / пришли.
- Расхождение > 2% или > 1 шт подсвечено; клик по строке «продажи» дня → список заказов, которые есть только с одной стороны (`fitbase_order_id`).
- В отчёте Claude Code — таблица сверки за ноябрь 2026 и 01–13.12.2026 и причины расхождений > 2%.

═══════════════════════════════════════════════
ЧАСТЬ 6 — Аварийный переключатель источника
═══════════════════════════════════════════════
- `crm_settings` ключ `reports.source` = 'crm' (по умолчанию, если ключа нет) | 'fitbase'. Проверь формат `crm_settings` (key/value) — новых таблиц не делать.
- Настройки → «Синк с FB»: переключатель «Отчёты считать по: Нашей CRM / Fitbase (аварийно)», только admin, запись в `crm_audit_log`.
- 'fitbase' — старый расчёт по `fitbase_*` для всех отчётов из части 4, чтобы можно было откатиться за минуту, если вечером что-то не сойдётся.

═══════════════════════════════════════════════
ЧАСТЬ 7 — Сборка, документация, коммит
═══════════════════════════════════════════════
```
git pull --rebase origin main
npm run build
```
Что проверить Сергею (впиши в отчёт со своими цифрами):
1. Настройки → Синк с FB → «Перенести историю Fitbase в CRM» → таблица шагов, «не перенесено» с причинами.
2. Там же «Сверка с Fitbase» за ноябрь и декабрь → выручка, продажи, заявки, посещения сходятся (≤ 2%).
3. Отчёты → Метрики по дням, Факт дня, Дневной такт, План-факт, Продления, Пик пробных, Занятия и загруженность, Зарплата, ТБУ, Менеджер → «Мой месяц» — цифры есть, консоль чистая.
4. Провести тестовую продажу в нашей Кассе → через минуту она видна в Метриках по дням, Факте дня, План-факте у этого кассира (с его именем из fin_staff, без дубля строки) и в ЗП.
5. Отметить посещение в Расписании → видно в «Занятия и загруженность» и в Факте дня (Пришли).

- Обнови docs/modules/reports.md (раздел «Таблицы» — новые источники, «Ключевые решения» — reportData, staffKey, reports.source; убери из «Следующего» запись 01.12 «После дня Х перевести на crm_*»), docs/modules/manager.md, docs/modules/agent.md (fitbaseToCrm в кронах), docs/STATE.md и docs/QUEUE.md (145 — готово, 127 — заменено 145) по разделу 8 CLAUDE.md.
```
git add -A
git commit -m "task 145: отчёты на crm_* (reportData), синк Fitbase → crm_*, перенос истории, сверка, переключатель источника"
git push origin main
```
