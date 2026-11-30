Модуль: crm-leads

ТЗ 115 — Автоматизация воронок: движок не находит ни одной заявки (исправление загрузки абонементов, пробных, клиентов без заявки, логирование)

═══════════════════════════════════════════

ЧАСТЬ 0 — Подготовка

- `git pull --rebase origin main`, `git status`. Прочитать `CLAUDE.md`, `docs/modules/crm-leads.md`, `src/core/automation/engine.ts`, `src/core/automation/conditions.ts`, `src/http/crmAutomation.ts`.
- Факт на проде 27.11: движок запускается (`last_run_at` обновляется у всех 10 правил), но у всех `matched = 0, created = 0`, в том числе у «Активный абонемент». Журнал `crm_automation_log` был пуст, потому что в таблице не было колонок `rule_name, lead_title, from_funnel_id, to_funnel_id, skip_reason` — Сергей добавил их SQL-ом 27.11.
- Найденные причины (проверить и исправить все):
  1. `loadClientData`: выборка `crm_plans!plan_id(...)` возвращается в ответе под ключом `crm_plans`, а код читает `cp['crm_plans!plan_id']` → всегда null → `plan_kind = ''`, `plan_price = 0` → `isPaidAbonement` всегда false → ни одно правило по абонементу не срабатывает.
  2. Пробное: бронь пробного по check1 — `kind='free'` с `client_plan_id = null` и `plan_id` = план «Пробное занятие». Код ищет пробное через `client_plan_id` → никогда не находит. Плюс фильтр плана пробного (`kind='service' AND is_system AND is_free_booking`) может не совпасть с фактическим планом.
  3. `create_lead_if_missing` перебирает только клиентов, у которых уже есть заявка (`allClientIds` собирается из заявок) → «создать заявку, если нет» не может сработать никогда.
  4. Все ошибки supabase в движке не проверяются (`const { data } = await ...` без `error`), длинные `.in('client_id', [...])` на сотни id могут упираться в длину URL — и тогда данные молча пустые.

═══════════════════════════════════════════

ЧАСТЬ 1 — Загрузка абонементов

- В `loadClientData` взять встраивание с явным алиасом: `plan:crm_plans!plan_id(id,kind,is_free_booking,is_system,price,name)` и читать `cp.plan`.
- Цена для порога «настоящей покупки» (`min_plan_price`): `crm_plans.price`; если у плана цены нет — `crm_client_plans.price`.
- Абонементы Fitbase (`source='fitbase'`) с `plan_id = null` не терять: считать их `plan_kind = 'abonement'`, цена = `crm_client_plans.price` (если null — считать платным, т.е. ≥ порога), кроме названий с «пробн» (без учёта регистра).

═══════════════════════════════════════════

ЧАСТЬ 2 — Пробное

- Id плана пробного: `crm_plans` где `name ilike '%пробн%'` (все такие), без фильтров `kind/is_system/is_free_booking`.
- Пробное посещено = бронь `status='attended'` и `plan_id` ∈ планы пробного (по `crm_bookings.plan_id`, не через `client_plan_id`), ЛИБО запись `crm_visit_history` `status='attended'` и `training_name ilike '%пробн%'` (история из Fitbase).
- В выборку броней добавить `plan_id`.

═══════════════════════════════════════════

ЧАСТЬ 3 — Клиенты без заявки

- Для правил с `actions.create_lead_if_missing = true` и условием по абонементу: кандидаты — все клиенты, у которых есть абонемент в статусе `active / not_activated / frozen` или закончившийся (`expired`) за последние 400 дней, а не только клиенты с заявками. Загрузить их id отдельным запросом к `crm_client_plans` и добавить в `allClientIds` перед `loadClientData`.
- Клиент без открытой заявки и подходящий под правило → создать заявку (как сейчас), но не больше одной на клиента за прогон (первое по приоритету правило).
- Создание заявок работает только в режиме `live`. В режиме `test` — в журнал строка `action='create_lead'` без вставки в `crm_leads` (сейчас в тесте создание не логируется вовсе — добавить).

═══════════════════════════════════════════

ЧАСТЬ 4 — Надёжность и видимость

- Все `.in(...)` по спискам id в `loadClientData`, `loadLeadTasks`, выборке активности и клиентов делать пачками по 150 id.
- У каждого запроса проверять `error`; при ошибке — `console.error('[crm-automation] …', error.message)` и прервать прогон с ошибкой (не продолжать на пустых данных).
- Ошибку вставки в `crm_automation_log` логировать (`console.error`), не глотать.
- В конце прогона одна строка в лог Render: `[crm-automation] rules=N leads=N clients=N matched=N moved=N created=N skipped=N mode=test|live|mixed duration=…ms`.
- Кнопка «Проверить» у правила (preview) — те же данные, что и боевой прогон (проверить, что идёт через исправленный `loadClientData`).

═══════════════════════════════════════════

ЧАСТЬ 5 — Проверка

- Локально/на проде нажать «Проверить» у правил «Активный абонемент» и «Заканчивается абонемент» — должны быть ненулевые числа (у клиентов есть активные абонементы).
- «Запустить сейчас» → в `crm_automation_log` появляются строки `mode='test'`.
- Ничего не переключать в `live`. Сергей переключит сам после просмотра журнала.

═══════════════════════════════════════════

ЧАСТЬ 6 — Сборка, документация, коммит

- `npm run build` без ошибок.
- Обнови docs/modules/crm-leads.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.
```bash
git add -A -- src kviz/client/src docs
git commit -m "task 115: автоматизация — загрузка абонементов (алиас plan), пробные по plan_id, клиенты без заявки, пачки и логирование"
git push origin main
```
- Отчёт по разделу 5 CLAUDE.md.
