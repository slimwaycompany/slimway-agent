# Переезд с Fitbase — регламент дня Х и все SQL

Дата Х: ~14–15.12.2026 (уточнить). Составлено 11.12.2026 по аудиту `docs/reports/2026-12-11-gotovnost-k-pereezdu.md`.
Правила (решения Сергея 01.12): до дня Х продают только в Fitbase. Ночью перед днём Х идёт полный импорт, утром все работают у нас. В отчёт по продажам идёт КАССИР.
**Импорт живёт в памяти сервера: любой деплой (push в main) или рестарт Render его убивает. С вечера Х−1 до утра Х ничего не пушить.**

В фокусе (Сергей 11.12): клиенты и абонементы перенесены полностью и верно; бизнес-процессы, Касса, Отметка на смене, Расписание, Клиенты. Диетолог, Менеджер и Агент в прямой расчёт не входят. Контроль менеджеров временно выключен.

---

## Сегодня 14.12.2026 — день переезда: пункты 4 и 6

Решение Сергея 14.12: переезд сегодня вечером, до него допиливаем п.4 (отчёты) и п.6 (новый клиент + замер).

### П.6. Новый клиент + замер (ОБЯЗАТЕЛЬНО до утра)
**14.12: ✅ сделано (task 152)** — `docs/tasks/152-zamery-inbody-on-crm-clients.md`.
Проблема (код 11.12 + находка 13.12): Замеры и InBody ищут клиента через `body_clients` + `fitbase_clients_cache` (measure.ts, inbody.ts), а не по `crm_clients`. Клиент, заведённый в нашей CRM, в Замерах не находится; отчёт InBody его не видит; импорт клиентов в Замеры берёт только `fitbase_clients_cache`.
Нужно (ТЗ):
- Поиск клиента в Замерах и InBody — по `crm_clients` (ФИО, телефон), без Fitbase-кэша.
- При создании клиента в CRM сразу создавать связанную запись `body_clients` (crm_client_id, phone, name, crm_link_method='auto'); для существующих клиентов CRM без body_clients — разовый догон.
- Новый замер / InBody из карточки клиента CRM → сразу привязан к нему.
- Отчёт InBody и «без клиента» — сопоставление по crm_clients.phone.
**Обход, если не успели:** админ вручную привязывает замер к клиенту CRM (кнопка привязки body_clients → клиент CRM).
**Проверка утром:** завести тестового клиента → Замеры → найти по телефону → внести замер → он виден в карточке клиента.

### П.4. Отчёты по продажам (после переезда, до 31.12)
Работает уже: отчёт «Продажи» на crm_sales (кассир/менеджер, возвраты).
Замрут с сегодняшнего вечера (читают fitbase_*): Метрики по дням, Факт дня, План-факт, Ритм, Продления, Воронка, Пик пробных, **Зарплата**, Финансы/ТБУ, Загруженность, Менеджер.
Порядок (ТЗ 145, бывш. 127): 1) Метрики по дням + Факт дня + План-факт (выручка, продажи, новые/продления) на crm_sales/crm_sale_payments/crm_refunds; 2) Зарплата на crm_sales (кассир, менеджер); 3) Загруженность и визиты на crm_bookings; 4) остальное.
Правило перехода: до даты Х данные из fitbase_* (или импортированные crm_sales source='fitbase'), после — только CRM, без двойного счёта.
**Если к утру не готово:** выручку дня смотреть в «Продажах» и в Z-отчёте; метрики дозаполнить после выхода ТЗ.

---

## 0. ПОСЛЕ СИНКА С FITBASE — что выполнить (копировать по очереди)

Когда нужно: после каждого запуска в Настройки → Синк с FB карточек «История покупок и посещений» или «Записи и посещения». В ночь переезда это шаг 4. Импорт истории каждый раз снова ставит этим абонементам «истёк» и остаток 0/null, поэтому SQL нужно повторять **после каждого синка**. Повторный запуск безопасен: он пересчитывает заново, а не прибавляет.

Порядок: дождаться «готово» на карточке синка → в Supabase по очереди **Шаг А**, **Шаг Б**, **Шаг В** → **Шаг Г** (проверка) → **Шаг Д** (сверка с выгрузкой Fitbase от 14.12: Д1 загрузка, Д2 сводка, Д4 исправление, снова Д2).

**Шаг А. Обычные абонементы с истёкшим сроком и оставшимися занятиями: доп. срок 60 дней**
```sql
-- И1. Доп. срок 60 дней абонементам Fitbase с истёкшим сроком и оставшимися занятиями
-- (Fitbase не давал поставить 2 месяца доп. срока). Пробные не трогаем.
-- 11.12 тестово: продлено 52 абонемента.
update crm_client_plans
set extra_until = valid_until + 60, status = 'active'
where source = 'fitbase' and status = 'expired' and coalesce(sessions_left,0) > 0
  and name not ilike '%пробн%' and valid_until + 60 >= current_date;
```

**Шаг Б. Остаток в позиции = остатку абонемента (у абонементов из шага А)**
```sql
-- И2. Остаток в позиции = остатку абонемента (только если позиция одна)
update crm_client_plan_items i
set sessions_left = least(cp.sessions_left, i.sessions_total)
from crm_client_plans cp
where i.client_plan_id = cp.id and cp.source = 'fitbase' and cp.status = 'active'
  and cp.extra_until is not null and not coalesce(i.is_unlimited, false)
  and (select count(*) from crm_client_plan_items x where x.client_plan_id = cp.id) = 1;
```

**Шаг В. Акции «VACU 12 + ROLLSHAPE 12»: остаток = 24 − все посещения (общий пул), истёкшим — доп. срок 60 дней.** Выполнять целиком, от begin до commit.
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

**Шаг Г. Проверка (только чтение): строк быть не должно.** Если есть, это абонементы с несколькими позициями, их правят руками.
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

**Шаг Д. Сверка с выгрузкой Fitbase «Report clients 2026-12-14» (реальные остатки)**
Файл: `templates/Report clients 2026-12-14.xls` → SQL-загрузка `docs/fb-report-2026-12-14-load.sql` (361 абонемент без пробных). В выгрузке нет дат посещений, но есть «Количество доступных посещений», дата начала (= покупка) и дата окончания. **Для акций «12+12» и «VACU 12 + ROLLSHAPE 12» и «Безлимит» колонка остатка в Fitbase не ведётся (там 0 или пусто) — их считает шаг В, шаг Д их не трогает.** Сопоставление: клиент по ID Fitbase + абонемент по дате окончания (не активированные — по дате покупки).

Д1. Выполнить целиком файл `docs/fb-report-2026-12-14-load.sql` (создаёт таблицу fb_report_1412, рабочие данные не меняет). Если выгрузку обновили — сгенерировать файл заново.

Д2. Сводка (только чтение):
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

Д3. Список расхождений (только чтение) — те же CTE `r` и `m`, что в Д2, а в конце вместо сводки:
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
«нет клиента / нет абонемента» после полного импорта быть почти не должно; если есть — это новые продажи после импорта (например «Антицеллюлит — …»), запустить импорт истории ещё раз или завести вручную.

Д4. Исправление (меняет данные; выполнять целиком): ставит остаток из выгрузки Fitbase; если остаток > 0, а у нас «истёк» — делает действующим с доп. сроком 60 дней; остаток единственной позиции = остатку абонемента.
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
После Д4 повторить Д2: в «5 остаток расходится» должны остаться только абонементы с несколькими позициями (их остаток по аппаратам правят руками в окне абонемента) и те, у кого срок + 60 дней уже прошёл.

Проверить глазами 2 карточки: Гайни Кенесова (2 акции: старая около 10/24, новая 24 − посещения декабря) и Бибигуль Суидетбаева (19/24, «Активен»).
Известно (11.12): у клиентов с двумя действующими акциями ожившая старая становится «Основной», а новая уходит в «Паузу» (её срок сдвигается каждый день паузы). Если нужно наоборот, нажать «Сделать основным» на новой.

---

## 1. За 1–2 дня до Х

- [ ] Карточка клиента открывается: хотфикс 139.2.1 сделан и проверен (клиент 1579 и клиент без абонементов).
- [ ] ТЗ 140.2 (структура компании и права) задеплоено. Проверено под кассиром, админом и менеджером: продажа, отметка на смене, запись, «Пришёл».
- [ ] Выполнены проверочные SQL П1–П8 (раздел 5), результаты разобраны.
- [ ] `/run/crm-lifecycle` стоит в cron-job.org раз в сутки ночью (проверка: SQL П6).
- [ ] Контроль менеджеров снят в cron-job.org: `/run/control`, `/run/control2`, `/run/probe-control`. Флаг «Fitbase отключён» их НЕ глушит.
- [ ] Сохранён список замороженных в Fitbase (SQL П8). Импорт переносит их как действующие.
- [ ] Сотрудники предупреждены: с утра Х всё делается в нашей CRM, в Fitbase ничего не вводить.
- [ ] Последний push в main сделан не позже утра Х−1.

## 2. Вечер Х−1, после закрытия студии

1. **Fitbase:** закрыть кассу и записать фактический остаток наличных: ______ ₸.
2. **Настройки → Синк с FB:** запускать по отдельным карточкам, **по одному шагу, каждый раз дожидаясь «готово» на карточке шага**. Кнопку «Полный переезд» не использовать: она ждёт шаг максимум 10 минут и запускает следующий поверх.
   1. Клиенты
   2. История покупок и посещений (full, самый долгий)
   3. Касса Fitbase → CRM
   4. Записи и посещения (будущие записи)
   5. Заявки (вручную)

   Вкладку не закрывать, сервер не перезапускать. Если шаг упал, перезапустить только его. Записи продолжаются с чекпоинта, история и клиенты начинаются заново.
3. **Проверочные SQL П1–П5** (раздел 5). Если в П3 есть расхождения остатков, поправить.
4. **Раздел 0 «После синка»: шаги А, Б, В, Г, Д**: доп. срок 60 дней абонементам с истёкшим сроком и оставшимися занятиями. Выполнять строго ПОСЛЕ импорта истории, потому что импорт снова ставит им «истёк».
5. **Заморозки:** по списку из П8 вручную заморозить абонементы в карточке клиента.
6. **Включить флаг «Fitbase отключён»** (Настройки → Синк с FB). После этого импорт уже не запустится, поэтому всё из пп. 2–5 должно быть сделано до этого шага.
7. **cron-job.org:** убедиться, что Контроль снят (см. раздел 1). Остальные Fitbase-кроны флаг глушит, но аккуратнее снять и их: watch, new-leads, watch-brief, trial, daily-summary, budget, inactive, lifecycle-plan, fitbase-ops, fitbase-crm-sync, crm-leads-sync, scriptolog-reminders, clients-sync, fitbase-history-import.
   **Оставить:** crm-lifecycle, crm-automation, feed-auto, shifts-autoclose, pbx-sync.

## 3. Утро Х

8. **Касса:** первую смену открывает АДМИН и вводит остаток наличных из п. 1. Иначе возьмётся остаток последней тестовой смены.
9. **Пробная продажа и возврат** на «ТЕСТ Тестов»: в «Продажах» видны верные кассир и менеджер. Потом вернуть.
10. **Отметка на смене** (БП): фото, время.
11. **Расписание:** записать реального клиента с абонементом из Fitbase → «Пришёл» → сеанс списался, остаток в карточке уменьшился.
12. **Клиенты:** открыть 3–5 карточек клиентов с продлёнными абонементами (Гайша Избасарова, Диана Мыктыбаева, Сабина Омарова): абонементы действующие, срок до января.
13. **Проверочные SQL П9 и П10** (раздел 5): после флага новых продаж из Fitbase быть не должно.

## 4. Вечер дня Х

14. Закрыть кассу → Z-отчёт в БП (покупюрник, вложения «Z-отчёт» и «Терминал»).
15. Сверить «Продажи» за день с кассой: суммы, кассир, менеджер.
16. Записать, что не работало, → в «Открытые баги» нужных модулей.

---

## 5. Проверочные SQL (только чтение)

```sql
-- П1. Клиенты: все ли из Fitbase есть в CRM
select
  (select count(*) from fitbase_clients_cache) as fb_clients,
  (select count(*) from crm_clients where not is_deleted and fitbase_client_id is not null) as crm_from_fb,
  (select count(*) from fitbase_clients_cache f
     where not exists (select 1 from crm_clients c
                       where c.fitbase_client_id::text = f.fitbase_client_id::text)) as missing_in_crm;
```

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

```sql
-- П4. Будущие записи из Fitbase в Расписании
select count(*) filter (where starts_at > now()) as future_all,
       count(*) filter (where starts_at > now() and kind = 'plan') as future_plan,
       count(*) filter (where starts_at > now() and kind = 'free') as future_free
from crm_bookings
where fitbase_reg_id is not null and status in ('booked','confirmed');
```

```sql
-- П5. Импортированные продажи с нулевой суммой
select count(*) as fb_sales, count(*) filter (where total = 0) as zero_total
from crm_sales where source = 'fitbase';
```

```sql
-- П6. Работает ли ежедневный lifecycle (активация, истечение)
select action, count(*), max(created_at) as last_at
from crm_audit_log
where entity_type = 'client_plan' and actor = 'system'
group by action;
```

```sql
-- П7. Прогоны импорта: длительность и ошибки
select job, status, started_at, finished_at, duration_ms, left(error, 120) as error
from job_runs
where job ilike '%history%' or job ilike '%booking%' or job ilike '%sales-mirror%'
order by started_at desc limit 15;
```

```sql
-- П8. Замороженные в Fitbase (их нужно заморозить у нас вручную)
select status, count(*) from fitbase_contracts group by status order by 2 desc;
-- если есть статус заморозки — список:
-- select * from fitbase_contracts where status ilike '%froz%' or status ilike '%замор%';
```

```sql
-- П9. Флаг Fitbase включён
select key, value from crm_settings where key = 'fitbase.disabled';
```

```sql
-- П10. После флага новых продаж из Fitbase нет (вчера/сегодня)
select source, count(*), max(created_at)
from crm_sales
where created_at >= current_date - 1
group by source;
```

```sql
-- П11. Абонементы Fitbase с истёкшим сроком, но с занятиями (превью к И1)
select c.phone, c.full_name, cp.name, cp.sessions_left, cp.valid_until,
       cp.valid_until + 60 as new_extra_until
from crm_client_plans cp join crm_clients c on c.id = cp.client_id
where cp.source = 'fitbase' and cp.status = 'expired' and coalesce(cp.sessions_left,0) > 0
  and cp.name not ilike '%пробн%' and cp.valid_until + 60 >= current_date
order by c.full_name;
```

## 6. Исправляющие SQL (меняют данные), только ПОСЛЕ импорта

```sql
-- И1. Доп. срок 60 дней абонементам Fitbase с истёкшим сроком и оставшимися занятиями
-- (Fitbase не давал поставить 2 месяца доп. срока). Пробные не трогаем.
-- 11.12 тестово: продлено 52 абонемента.
update crm_client_plans
set extra_until = valid_until + 60, status = 'active'
where source = 'fitbase' and status = 'expired' and coalesce(sessions_left,0) > 0
  and name not ilike '%пробн%' and valid_until + 60 >= current_date;
```

```sql
-- И2. Остаток в позиции = остатку абонемента (только если позиция одна)
update crm_client_plan_items i
set sessions_left = least(cp.sessions_left, i.sessions_total)
from crm_client_plans cp
where i.client_plan_id = cp.id and cp.source = 'fitbase' and cp.status = 'active'
  and cp.extra_until is not null and not coalesce(i.is_unlimited, false)
  and (select count(*) from crm_client_plan_items x where x.client_plan_id = cp.id) = 1;
```

После И1/И2 повторить П3: расхождений быть не должно (кроме абонементов с несколькими позициями, их правят руками).

## 6а. Акции без количества сеансов в Fitbase (найдено 11.12)

У акций вида «Акция VACU 12 + ROLLSHAPE 12» Fitbase не ведёт остаток: в его карточке «Посещений: N» = сколько СХОДИЛА, лимита нет (Гайни: #263 — 14, #264 — 3). API отдаёт всего/осталось = null, импорт создаёт позиции 0/24 или 0/12 + 0/12 → записать нельзя даже на действующий. 11.12 таких ~45 (действующие и истёкшие); «Безлимит» в порядке.
Правило (общий пул, как в Fitbase): остаток = 24 − ВСЕ посещения по договору. Если позиций две (12 + 12): VACU = 12 − посещения VACU, но не больше пула; ROLL = пул − VACU, но не больше 12. Истёкшим с остатком > 0 — доп. срок 60 дней и active.
**Выполнять ПОСЛЕ полного импорта истории**: посещения берутся из crm_visit_history, до свежего импорта последние визиты там могут отсутствовать (у Гайни #264 до импорта 0 вместо 3). Повторный импорт снова ставит null/0. Сначала превью П12, потом И3.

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

---

## 7. Что не работает после переезда (известно заранее)

- С дня Х замрут: Метрики по дням, Факт дня, Воронка, Ритм, Продления, План-факт, Пик пробных, **Зарплата**, Финансы/ТБУ, Загруженность, Менеджер (пробные, мой месяц), Контроль, Telegram-бот (абонемент), поиск клиента в Замерах. Это ТЗ 145, **сделать до 31.12**, иначе не посчитается ЗП за декабрь.
- Напоминания о пробном (скриптолог) с флагом не отправляются. Временно напоминать вручную.
- Доп. срок у продлённых абонементов скоро кончается: 13.12 Адель Бекен, 19.12 Алия Абильдинова, 21.12 Дина Каримсакова, 22.12 Ардак Абишева, 23.12 Руза Шонжанова. Если нужно, продлить вручную.

## 8. Предложено в ТЗ 150 (по «собирай»)

- «Полный переезд» ждёт каждый шаг без лимита и честно показывает «идёт».
- Перенос статуса frozen и срока заморозки из Fitbase.
- Импорт не затирает продлённые абонементы (extra_until) и синкает остатки мульти-позиций.
