# Переезд с Fitbase — пошаговый регламент

Дата переезда: **вечер 14.12.2026**. Переписано 14.12: CRM работает полностью (касса, БП, расписание, клиенты, абонементы, Замеры/InBody на клиентах CRM, права). Не готовы только отчёты на наших данных (ТЗ 145) — их сейчас делает Claude Code, к переезду они не обязательны (см. «Что пока не работает»).
Прежняя версия файла: `backup/PEREEZD-2026-12-14-before-rewrite.md`.

**Цель:** перенести максимально всех клиентов, все замеры и InBody, все сеансы (прошедшие и будущие), все продажи и фактические остатки занятий.

**Как пользоваться:** идти строго по шагам сверху вниз. Шаг сделан → поставить ☑ и только потом следующий. SQL выполняется в Supabase SQL Editor. Пометка «(чтение)» — запрос ничего не меняет; «(меняет данные)» — выполнять целиком, один раз.

> ⚠️ **Импорт живёт в памяти сервера. Любой push в main (деплой) или рестарт Render его убивает.** С начала шага 4 и до конца шага 11 никто не пушит — в том числе Claude Code с ТЗ 145. Либо он пушит до начала шага 4, либо ждёт окончания шага 11.

---

## ЭТАП 1. До закрытия студии (подготовка)

**Шаг 1. Проверить, что всё готово к вечеру**
- [ ] Claude Code (ТЗ 145) либо запушил до начала синка, либо знает, что пушить можно только после шага 11.
- [ ] Сотрудники предупреждены: с утра 15.12 всё делается в нашей CRM, в Fitbase ничего не вводить.
- [ ] В cron-job.org стоит `/run/crm-lifecycle` раз в сутки ночью. Проверка (чтение):
```sql
-- П6. Работает ли ежедневный lifecycle (активация, истечение)
select action, count(*), max(created_at) as last_at
from crm_audit_log
where entity_type = 'client_plan' and actor = 'system'
group by action;
```
- [ ] Сохранить список замороженных в Fitbase — импорт переносит их как действующие, их замораживаем руками на шаге 10 (чтение):
```sql
-- П8. Замороженные в Fitbase (их нужно заморозить у нас вручную)
select status, count(*) from fitbase_contracts group by status order by 2 desc;
-- если есть статус заморозки — список:
-- select * from fitbase_contracts where status ilike '%froz%' or status ilike '%замор%';
```

---

## ЭТАП 2. Вечер 14.12, после закрытия студии

**Шаг 2. Закрыть кассу в Fitbase**
- [ ] Закрыть кассу, записать фактический остаток наличных: ______ ₸ (понадобится утром, шаг 13).

**Шаг 3. Свежая выгрузка остатков из Fitbase**
- [ ] Fitbase → выгрузка «Report clients» за сегодня, положить в `templates/` (например `templates/Report clients 2026-12-14 вечер.xls`).
- [ ] По ней заново собрать `docs/fb-report-2026-12-14-load.sql` (попросить Claude; файл только создаёт таблицу `fb_report_1412`, рабочие данные не трогает). Дневная выгрузка не содержит сегодняшних вечерних продаж.

**Шаг 4. Синк с Fitbase — по одной карточке** (Настройки → Синк с FB)
Каждый раз дожидаться «готово» на карточке. Кнопку «Полный переезд» НЕ нажимать (она ждёт шаг максимум 10 минут и запускает следующий поверх). Вкладку не закрывать, сервер не перезапускать. Если карточка упала — перезапустить только её (записи продолжаются с чекпоинта, история и клиенты начинаются заново).
- [ ] 4.1 Клиенты
- [ ] 4.2 История покупок и посещений (full, самый долгий) — продажи и прошедшие сеансы
- [ ] 4.3 Касса Fitbase → CRM
- [ ] 4.4 Записи и посещения — будущие записи в Расписание
- [ ] 4.5 Заявки

**Шаг 5. Проверить, что всё перенеслось** (всё — чтение)
- [ ] 5.1 Клиенты: `missing_in_crm` = 0.
```sql
-- П1. Клиенты: все ли из Fitbase есть в CRM
select
  (select count(*) from fitbase_clients_cache) as fb_clients,
  (select count(*) from crm_clients where not is_deleted and fitbase_client_id is not null) as crm_from_fb,
  (select count(*) from fitbase_clients_cache f
     where not exists (select 1 from crm_clients c
                       where c.fitbase_client_id::text = f.fitbase_client_id::text)) as missing_in_crm;
```
- [ ] 5.2 Живые абонементы: по ним можно записать (`no_plan`, `no_items`, `needs_split` — в идеале 0).
```sql
-- П2. Живые абонементы из Fitbase: можно ли по ним записать
select cp.status, count(*) as total,
       count(*) filter (where cp.plan_id is null) as no_plan,
       count(*) filter (where not exists (select 1 from crm_client_plan_items i where i.client_plan_id = cp.id)) as no_items,
       count(*) filter (where cp.needs_split) as needs_split
from crm_client_plans cp
where cp.source = 'fitbase' and cp.status in ('active','not_activated','frozen')
group by cp.status;
```
- [ ] 5.3 Будущие записи в Расписании есть.
```sql
-- П4. Будущие записи из Fitbase в Расписании
select count(*) filter (where starts_at > now()) as future_all,
       count(*) filter (where starts_at > now() and kind = 'plan') as future_plan,
       count(*) filter (where starts_at > now() and kind = 'free') as future_free
from crm_bookings
where fitbase_reg_id is not null and status in ('booked','confirmed');
```
- [ ] 5.4 Продажи: нет продаж с нулевой суммой.
```sql
-- П5. Импортированные продажи с нулевой суммой
select count(*) as fb_sales, count(*) filter (where total = 0) as zero_total
from crm_sales where source = 'fitbase';
```
- [ ] 5.5 Продажи без клиента — должно быть пусто или только продажи без клиента (товар).
```sql
select id, created_at, total, fitbase_client_id
from crm_sales
where source = 'fitbase' and client_id is null
order by created_at desc;
```
- [ ] 5.6 Прогоны импорта без ошибок.
```sql
-- П7. Прогоны импорта: длительность и ошибки
select job, status, started_at, finished_at, duration_ms, left(error, 120) as error
from job_runs
where job ilike '%history%' or job ilike '%booking%' or job ilike '%sales-mirror%'
order by started_at desc limit 15;
```

**Шаг 6. Замеры и InBody → к карточкам CRM**
Замеры и InBody уже лежат в нашей базе, их не переносим, а привязываем к клиентам CRM.
- [ ] Настройки → InBody → блок «Замеры для клиентов CRM» → «Предпросмотр» (сколько найдётся по телефону, по ID Fitbase, сколько новых) → «Создать».
- [ ] Отчёты → InBody: строки «не найден в базе» → «Привязать к клиенту» вручную.

**Шаг 7. Остатки: доп. срок и пересчёт (А → Б → В → Г)**
Только ПОСЛЕ шага 4.2: импорт истории каждый раз снова ставит абонементам «истёк» и остаток 0/null. Если синк истории запускали повторно — шаги 7 и 8 повторить. Повторный запуск безопасен: пересчитывает, а не прибавляет.

- [ ] **7А. Доп. срок 60 дней** обычным абонементам с истёкшим сроком и оставшимися занятиями (меняет данные). По желанию сначала превью — кого затронет (чтение):
```sql
-- П11. Абонементы Fitbase с истёкшим сроком, но с занятиями (превью к И1)
select c.phone, c.full_name, cp.name, cp.sessions_left, cp.valid_until,
       cp.valid_until + 60 as new_extra_until
from crm_client_plans cp join crm_clients c on c.id = cp.client_id
where cp.source = 'fitbase' and cp.status = 'expired' and coalesce(cp.sessions_left,0) > 0
  and cp.name not ilike '%пробн%' and cp.valid_until + 60 >= current_date
order by c.full_name;
```
```sql
-- И1. Доп. срок 60 дней абонементам Fitbase с истёкшим сроком и оставшимися занятиями
-- (Fitbase не давал поставить 2 месяца доп. срока). Пробные не трогаем.
-- 11.12 тестово: продлено 52 абонемента.
update crm_client_plans
set extra_until = valid_until + 60, status = 'active'
where source = 'fitbase' and status = 'expired' and coalesce(sessions_left,0) > 0
  and name not ilike '%пробн%' and valid_until + 60 >= current_date;
```
- [ ] **7Б. Остаток в позиции = остатку абонемента** у абонементов из 7А (меняет данные):
```sql
-- И2. Остаток в позиции = остатку абонемента (только если позиция одна)
update crm_client_plan_items i
set sessions_left = least(cp.sessions_left, i.sessions_total)
from crm_client_plans cp
where i.client_plan_id = cp.id and cp.source = 'fitbase' and cp.status = 'active'
  and cp.extra_until is not null and not coalesce(i.is_unlimited, false)
  and (select count(*) from crm_client_plan_items x where x.client_plan_id = cp.id) = 1;
```
- [ ] **7В. Акции «VACU 12 + ROLLSHAPE 12»**: Fitbase не ведёт им остаток (в карточке «Посещений: N» = сколько сходила). Правило — общий пул: остаток = 24 − все посещения по договору; при двух позициях VACU = 12 − посещения VACU (не больше пула), ROLL = пул − VACU (не больше 12). Истёкшим с остатком > 0 — доп. срок 60 дней. По желанию сначала превью (чтение):
```sql
-- П12. Превью (только чтение)
with p as (
  select cp.id, cp.fitbase_contract_id
  from crm_client_plans cp
  where cp.source = 'fitbase' and cp.name not ilike '%пробн%'
    and (cp.sessions_total is null or cp.name ilike '%акция vacu 12 + rollshape 12%')
    and cp.status in ('active','not_activated','expired') and cp.valid_until + 60 >= current_date
),
v as (
  select p.id as plan_id,
    count(vh.*) filter (where vh.status = 'attended') as att_all,
    count(vh.*) filter (where vh.status = 'attended' and vh.training_name ilike '%vac%') as att_vacu
  from p left join crm_visit_history vh on vh.fitbase_contract_id = p.fitbase_contract_id
  group by p.id
),
it as (
  select i.client_plan_id as plan_id, count(*) as n, sum(i.sessions_total) as tot,
         coalesce(max(i.sessions_total) filter (where i.device_type_code ilike '%vac%'), 0) as vac_tot
  from crm_client_plan_items i join p on p.id = i.client_plan_id
  where not coalesce(i.is_unlimited, false) and i.sessions_total is not null
  group by i.client_plan_id
),
calc as (
  select i.id as item_id, p.id as plan_id, i.device_type_code, i.sessions_total, v.att_all, v.att_vacu,
    greatest(it.tot - v.att_all, 0) as pool_left,
    case
      when it.n = 1 then greatest(it.tot - v.att_all, 0)
      when i.device_type_code ilike '%vac%' then
        least(greatest(i.sessions_total - v.att_vacu, 0), greatest(it.tot - v.att_all, 0))
      else
        least(i.sessions_total,
              greatest(it.tot - v.att_all, 0)
              - least(greatest(it.vac_tot - v.att_vacu, 0), greatest(it.tot - v.att_all, 0)))
    end as new_left
  from p
  join v  on v.plan_id = p.id
  join it on it.plan_id = p.id
  join crm_client_plan_items i on i.client_plan_id = p.id
  where not coalesce(i.is_unlimited, false) and i.sessions_total is not null
)
select c.full_name, cp.name, cp.status, cp.valid_until,
       coalesce(calc.device_type_code, 'пул') as device, calc.sessions_total,
       calc.att_all, calc.att_vacu, calc.pool_left, calc.new_left
from calc
join crm_client_plans cp on cp.id = calc.plan_id
join crm_clients c on c.id = cp.client_id
order by c.full_name, cp.valid_until, device;
```
  Исправление (меняет данные, целиком от begin до commit):
```sql
-- И3. Исправление (меняет данные). Выполнять целиком.
begin;
create temp table fix_items on commit drop as
with p as (
  select cp.id, cp.fitbase_contract_id
  from crm_client_plans cp
  where cp.source = 'fitbase' and cp.name not ilike '%пробн%'
    and (cp.sessions_total is null or cp.name ilike '%акция vacu 12 + rollshape 12%')
    and cp.status in ('active','not_activated','expired') and cp.valid_until + 60 >= current_date
),
v as (
  select p.id as plan_id,
    count(vh.*) filter (where vh.status = 'attended') as att_all,
    count(vh.*) filter (where vh.status = 'attended' and vh.training_name ilike '%vac%') as att_vacu
  from p left join crm_visit_history vh on vh.fitbase_contract_id = p.fitbase_contract_id
  group by p.id
),
it as (
  select i.client_plan_id as plan_id, count(*) as n, sum(i.sessions_total) as tot,
         coalesce(max(i.sessions_total) filter (where i.device_type_code ilike '%vac%'), 0) as vac_tot
  from crm_client_plan_items i join p on p.id = i.client_plan_id
  where not coalesce(i.is_unlimited, false) and i.sessions_total is not null
  group by i.client_plan_id
),
calc as (
  select i.id as item_id, p.id as plan_id, i.device_type_code, i.sessions_total, v.att_all, v.att_vacu,
    greatest(it.tot - v.att_all, 0) as pool_left,
    case
      when it.n = 1 then greatest(it.tot - v.att_all, 0)
      when i.device_type_code ilike '%vac%' then
        least(greatest(i.sessions_total - v.att_vacu, 0), greatest(it.tot - v.att_all, 0))
      else
        least(i.sessions_total,
              greatest(it.tot - v.att_all, 0)
              - least(greatest(it.vac_tot - v.att_vacu, 0), greatest(it.tot - v.att_all, 0)))
    end as new_left
  from p
  join v  on v.plan_id = p.id
  join it on it.plan_id = p.id
  join crm_client_plan_items i on i.client_plan_id = p.id
  where not coalesce(i.is_unlimited, false) and i.sessions_total is not null
)
select item_id, plan_id, sessions_total, new_left from calc;

update crm_client_plan_items i set sessions_left = f.new_left
from fix_items f where i.id = f.item_id;

update crm_client_plans cp set
  sessions_total = s.tot,
  sessions_left  = s.lft,
  extra_until    = case when cp.status = 'expired' and s.lft > 0 then cp.valid_until + 60 else cp.extra_until end,
  status         = case when cp.status = 'expired' and s.lft > 0 then 'active' else cp.status end
from (select plan_id, sum(sessions_total) as tot, sum(new_left) as lft from fix_items group by plan_id) s
where cp.id = s.plan_id;
commit;
```
- [ ] **7Г. Проверка (чтение): строк быть не должно.** Если есть — это абонементы с несколькими позициями, их правят руками в окне абонемента.
```sql
-- П3. Остаток абонемента ≠ сумма остатков в позициях
select cp.id, c.phone, c.full_name, cp.name, cp.sessions_left as plan_left,
       sum(i.sessions_left) as items_left, count(i.*) as items
from crm_client_plans cp
join crm_clients c on c.id = cp.client_id
join crm_client_plan_items i on i.client_plan_id = cp.id
where cp.source = 'fitbase' and cp.status = 'active' and not coalesce(i.is_unlimited, false)
group by cp.id, c.phone, c.full_name, cp.name, cp.sessions_left
having cp.sessions_left is distinct from sum(i.sessions_left)
order by c.full_name;
```

**Шаг 8. Сверка остатков с выгрузкой Fitbase (Д1 → Д2 → Д4 → Д2)**
Сопоставление: клиент по ID Fitbase + абонемент по дате окончания (не активированные — по дате покупки). Акции «12+12», «VACU 12 + ROLLSHAPE 12» и «Безлимит» шаг 8 не трогает — их посчитал 7В.
- [ ] **8.1 (Д1)** Выполнить целиком файл `docs/fb-report-2026-12-14-load.sql` из шага 3 (создаёт таблицу `fb_report_1412`).
- [ ] **8.2 (Д2) Сводка** (чтение):
```sql
with r as (
  select r.*, c.id as client_id
  from fb_report_1412 r
  left join crm_clients c on c.fitbase_client_id::text = r.fb_client_id::text and not c.is_deleted
), m as (
  select r.*, cp.id as plan_id, cp.name as crm_name, cp.status, cp.sessions_left as crm_left,
         cp.valid_until, cp.extra_until,
         count(cp.id) over (partition by r.fb_client_id, r.line_no) as n_match
  from r left join crm_client_plans cp
    on cp.client_id = r.client_id and cp.source = 'fitbase'
   and ((r.end_date is not null and cp.valid_until = r.end_date)
     or (r.end_date is null and cp.status = 'not_activated' and cp.purchased_at = r.start_date))
)
select case
  when client_id is null then '1 нет клиента в CRM'
  when plan_id is null   then '2 нет абонемента в CRM'
  when n_match > 1       then '3 несколько совпадений'
  when plan_name ~* '12\+12|vacu 12 \+ rollshape 12|безлимит' then '4 акция/безлимит (шаг В)'
  when left_sessions is distinct from crm_left then '5 остаток расходится'
  else '6 совпадает' end as result,
  count(*)
from m group by 1 order by 1;
```
- [ ] **8.3 (Д3) Список расхождений** (чтение), если хочется посмотреть глазами:
```sql
with r as (
  select r.*, c.id as client_id
  from fb_report_1412 r
  left join crm_clients c on c.fitbase_client_id::text = r.fb_client_id::text and not c.is_deleted
), m as (
  select r.*, cp.id as plan_id, cp.name as crm_name, cp.status, cp.sessions_left as crm_left,
         cp.valid_until, cp.extra_until,
         count(cp.id) over (partition by r.fb_client_id, r.line_no) as n_match
  from r left join crm_client_plans cp
    on cp.client_id = r.client_id and cp.source = 'fitbase'
   and ((r.end_date is not null and cp.valid_until = r.end_date)
     or (r.end_date is null and cp.status = 'not_activated' and cp.purchased_at = r.start_date))
)
select fb_client_id, fio, phone, plan_name, crm_name, start_date, end_date,
       left_sessions as fb_left, crm_left, status, extra_until,
       case when client_id is null then 'нет клиента' when plan_id is null then 'нет абонемента'
            when n_match > 1 then 'несколько' else 'остаток' end as problem
from m
where client_id is null or plan_id is null or n_match > 1
   or (plan_name !~* '12\+12|vacu 12 \+ rollshape 12|безлимит' and left_sessions is distinct from crm_left)
order by problem, fio;
```
  «нет клиента / нет абонемента» после полного импорта быть почти не должно; если есть — это продажи после импорта: запустить 4.2 ещё раз (и потом снова шаги 7–8) или завести вручную.
- [ ] **8.4 (Д4) Исправление** (меняет данные, целиком): ставит остаток из выгрузки; если остаток > 0, а у нас «истёк» — действующий с доп. сроком 60 дней; остаток единственной позиции = остатку абонемента.
```sql
begin;
create temp table fix_r on commit drop as
with r as (
  select r.*, c.id as client_id
  from fb_report_1412 r
  join crm_clients c on c.fitbase_client_id::text = r.fb_client_id::text and not c.is_deleted
), m as (
  select r.*, cp.id as plan_id, cp.sessions_left as crm_left,
         count(cp.id) over (partition by r.fb_client_id, r.line_no) as n_match
  from r join crm_client_plans cp
    on cp.client_id = r.client_id and cp.source = 'fitbase'
   and ((r.end_date is not null and cp.valid_until = r.end_date)
     or (r.end_date is null and cp.status = 'not_activated' and cp.purchased_at = r.start_date))
)
select plan_id, left_sessions from m
where n_match = 1 and left_sessions is not null
  and plan_name !~* '12\+12|vacu 12 \+ rollshape 12|безлимит'
  and left_sessions is distinct from crm_left;

update crm_client_plans cp set
  sessions_left = f.left_sessions,
  sessions_total = greatest(coalesce(cp.sessions_total, f.left_sessions), f.left_sessions),
  extra_until = case when cp.status = 'expired' and f.left_sessions > 0 and cp.valid_until + 60 >= current_date
                     then cp.valid_until + 60 else cp.extra_until end,
  status      = case when cp.status = 'expired' and f.left_sessions > 0 and cp.valid_until + 60 >= current_date
                     then 'active' else cp.status end
from fix_r f where cp.id = f.plan_id;

update crm_client_plan_items i set
  sessions_total = greatest(i.sessions_total, f.left_sessions),
  sessions_left  = f.left_sessions
from fix_r f
where i.client_plan_id = f.plan_id and not coalesce(i.is_unlimited, false)
  and (select count(*) from crm_client_plan_items x where x.client_plan_id = f.plan_id) = 1;
commit;
```
- [ ] **8.5 Снова Д2 (8.2).** В «5 остаток расходится» остаются только абонементы с несколькими позициями (правят руками) и те, у кого срок + 60 дней уже прошёл.
- [ ] **8.6 Глазами 2 карточки:** Гайни Кенесова (2 акции: старая около 10/24, новая 24 − посещения декабря) и Бибигуль Суидетбаева (19/24, «Активен»).
  Известно: у клиентов с двумя действующими акциями ожившая старая становится «Основной», а новая уходит в «Паузу». Если нужно наоборот — «Сделать основным» на новой.

**Шаг 9. Абонементы с несколькими позициями**
- [ ] По списку из 7Г и группы «5» в 8.5 поправить остатки по аппаратам руками в окне абонемента.

**Шаг 10. Заморозки**
- [ ] По списку из шага 1 вручную заморозить абонементы в карточках клиентов.

**Шаг 11. Включить флаг «Fitbase отключён»** (Настройки → Синк с FB)
После этого импорт больше не запустится — шаги 4–10 должны быть сделаны. Проверка (чтение):
```sql
-- П9. Флаг Fitbase включён
select key, value from crm_settings where key = 'fitbase.disabled';
```
С этого момента push в main снова можно.

**Шаг 12. cron-job.org**
- [ ] Снять Контроль: `/run/control`, `/run/control2`, `/run/probe-control` (флаг их НЕ глушит).
- [ ] Снять Fitbase-кроны: watch, new-leads, watch-brief, trial, daily-summary, budget, inactive, lifecycle-plan, fitbase-ops, fitbase-crm-sync, crm-leads-sync, scriptolog-reminders, clients-sync, fitbase-history-import.
- [ ] **Оставить:** crm-lifecycle, crm-automation, feed-auto, shifts-autoclose, pbx-sync.

**Шаг 12а. Очистить доски бизнес-процессов и непроведённые возвраты** (добавлено 22.12)
Делать после закрытия студии, до первой рабочей смены. Удаляются ВСЕ карточки «Заявление от клиента», «Закрытие смены (Z-отчёт)», «Приём смены», «Отметка на смене» и все непроведённые заявки на возврат. ЗРС, проведённые возвраты, кассовые смены (`crm_cash_shifts`), смены сотрудников (`staff_shifts`), продажи и РКО/ПКО остаются, остаток кассы не меняется. Такую же чистку (без отметок) Сергей успешно выполнил 22.12.2026.
- [ ] Проверка: посмотреть список. Есть настоящие карточки или настоящая заявка клиента на возврат → не удалять, сначала исключить их из запроса.
```sql
-- П13. Что удалится с досок БП (чтение)
with c as (
  select * from bp_cards
  where process in ('client_statement', 'z_report', 'shift_accept', 'checkin')
), r as (
  select * from crm_refund_requests where status <> 'done' and refund_id is null
)
select * from (
  select 1 as n, 'УДАЛИТСЯ карточка: ' || process as chto,
         '№' || no || ' · ' || stage || ' · ' || coalesce(title, subject_name, '') || ' · ' ||
         coalesce(author_name, '') || ' · ' || card_date || ' · файлов: ' || jsonb_array_length(files) as detali
  from c
  union all
  select 2, 'УДАЛИТСЯ заявка на возврат',
         '#' || number || ' · ' || status || ' · ' || coalesce(approved_amount, calc_amount, 0) || ' ₸ · ' || reason
  from r
  union all
  select 3, 'ОСТАНЕТСЯ проведённый возврат',
         '#' || number || ' · ' || status || ' · ' || coalesce(approved_amount, calc_amount, 0) || ' ₸ · ' || reason
  from crm_refund_requests where id not in (select id from r)
  union all
  select 4, 'ОСТАНЕТСЯ карточка: ' || process,
         '№' || no || ' · ' || stage || ' · ' || coalesce(title, subject_name, '') || ' · ' || card_date
  from bp_cards where id not in (select id from c)
  union all
  select 5, 'УДАЛИТСЯ событий в истории карточек', count(*)::text
  from bp_card_events where card_id in (select id from c)
  union all
  select 6, 'УДАЛИТСЯ уведомлений в колокольчике', count(*)::text
  from app_notifications
  where entity_id in (select id from c) or entity_id in (select id from r)
) x
order by n, chto, detali;
```
- [ ] Бэкап и удаление одной транзакцией. Если таблица `bak_pereezd_*` уже есть, запрос остановится и ничего не удалит.
```sql
-- И4. Очистка досок БП
begin;

create table bak_pereezd_bp_cards as
select * from bp_cards
where process in ('client_statement', 'z_report', 'shift_accept', 'checkin');

create table bak_pereezd_bp_card_events as
select * from bp_card_events where card_id in (select id from bak_pereezd_bp_cards);

-- проведённые возвраты (done) не берём
create table bak_pereezd_refund_requests as
select * from crm_refund_requests where status <> 'done' and refund_id is null;

create table bak_pereezd_notifications as
select * from app_notifications
where entity_id in (select id from bak_pereezd_bp_cards)
   or entity_id in (select id from bak_pereezd_refund_requests);

alter table bak_pereezd_bp_cards        enable row level security;
alter table bak_pereezd_bp_card_events  enable row level security;
alter table bak_pereezd_refund_requests enable row level security;
alter table bak_pereezd_notifications   enable row level security;

delete from app_notifications   where id in (select id from bak_pereezd_notifications);
delete from crm_refund_requests where id in (select id from bak_pereezd_refund_requests);
-- с проведённых возвратов снимаем только ссылку на удаляемую карточку
update crm_refund_requests set bp_card_id = null where bp_card_id in (select id from bak_pereezd_bp_cards);
delete from bp_card_events      where card_id in (select id from bak_pereezd_bp_cards);
delete from bp_cards            where id in (select id from bak_pereezd_bp_cards);

commit;

select 'карточек удалено' as chto, count(*) as skolko from bak_pereezd_bp_cards
union all select 'событий удалено', count(*) from bak_pereezd_bp_card_events
union all select 'заявок на возврат удалено', count(*) from bak_pereezd_refund_requests
union all select 'уведомлений удалено', count(*) from bak_pereezd_notifications
union all select 'осталось карточек этих процессов', count(*) from bp_cards
  where process in ('client_statement', 'z_report', 'shift_accept', 'checkin');
```
- [ ] Supabase → Storage → `bp-files`: удалить папки `z_report`, `shift_accept`, `client_statement`, `checkin`. Папку `clients` (сканы анкет) НЕ трогать.
- [ ] После очистки НЕ нажимать кнопку в «Настройки → Инструменты БП»: она заново создаст карточки закрытий по старым сменам.

---

## ЭТАП 3. Утро 15.12

**Шаг 13. Касса:** первую смену открывает АДМИН и вводит остаток наличных из шага 2 (иначе возьмётся остаток последней тестовой смены).
  - **Дополнено 19.12:** в тот же день записать начальный остаток для «Ведомости по кассе» (иначе она покажет 0): SQL «чистый старт кассы» из треда «Разложить список правок 19.12 по ТЗ» (insert в `crm_cash_opening` account='cash', as_of = дата первой смены, amount = остаток из шага 2). Тестовые смены/РКО/ПКО/Z-карточки до переезда — удалять только после диагностики того же SQL (если они тестовые).
**Шаг 14. Пробная продажа и возврат** на «ТЕСТ Тестов»: в «Продажах» верные кассир и менеджер. Потом вернуть.
**Шаг 15. Отметка на смене** (БП): фото, время.
**Шаг 16. Расписание:** записать реального клиента с абонементом из Fitbase → «Пришёл» → сеанс списался, остаток в карточке уменьшился.
**Шаг 17. Клиенты:** открыть 3–5 карточек с продлёнными абонементами (Гайша Избасарова, Диана Мыктыбаева, Сабина Омарова): абонементы действующие, срок до января.
**Шаг 18. Замеры:** завести тестового клиента → Замеры → найти по телефону → внести замер → он виден в карточке клиента.
**Шаг 19. Новых продаж из Fitbase нет** (чтение):
```sql
-- П10. После флага новых продаж из Fitbase нет (вчера/сегодня)
select source, count(*), max(created_at)
from crm_sales
where created_at >= current_date - 1
group by source;
```

---

## ЭТАП 4. Вечер 15.12

**Шаг 20.** Закрыть кассу → Z-отчёт в БП (покупюрник, вложения «Z-отчёт» и «Терминал»).
**Шаг 21.** Сверить «Продажи» за день с кассой: суммы, кассир, менеджер.
**Шаг 22.** Записать, что не работало, → в «Открытые баги» нужных модулей.

---

## Что пока не работает (известно заранее)

- **Отчёты на Fitbase-данных замрут с вечера 14.12:** Метрики по дням, Факт дня, План-факт, Ритм, Продления, Воронка, Пик пробных, **Зарплата**, Финансы/ТБУ, Загруженность, Менеджер. Их переводит на crm_* ТЗ 145 (делает Claude Code; SQL-145 выполнен). **До 31.12**, иначе не посчитается ЗП за декабрь. Пока выручку дня смотреть в «Продажах» (уже на crm_sales) и в Z-отчёте.
- Контроль менеджеров и Telegram-бот (абонемент) — после ТЗ 145.
- Напоминания о пробном (скриптолог) с флагом не отправляются — временно напоминать вручную.
- Доп. срок у продлённых абонементов скоро кончается: 19.12 Алия Абильдинова, 21.12 Дина Каримсакова, 22.12 Ардак Абишева, 23.12 Руза Шонжанова (13.12 — Адель Бекен, уже прошёл). Если нужно — продлить вручную.

## На потом (предложено в ТЗ 150)

- «Полный переезд» ждёт каждый шаг без лимита и честно показывает «идёт».
- Перенос статуса frozen и срока заморозки из Fitbase.
- Импорт не затирает продлённые абонементы (extra_until) и синкает остатки мульти-позиций.
