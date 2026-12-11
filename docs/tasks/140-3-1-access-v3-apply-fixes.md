Модуль: logins

# ТЗ 140.3.1 — Доступы v3: применить права в разделах, шаблоны 9 должностей, правки каталога по ответам Сергея

**Срочно: доступы должны работать до переезда с Fitbase (~14–15.12).**
Перед деплоем Сергей выполняет **SQL-140.3.1** (выдан в чате): новые действия `status, freeze, extend, transfer, make_main, cashier` и перенос старых правил (БП approve+stage → status, смена кассы edit → shift, абонементы edit → 4 действия, воронка edit → +assign, РКО/ПКО post → +export, удалены `kassa.sale` delete и `reports.*` money).

Основа — ТЗ 140.3 (`docs/tasks/140-3-access-v3-actions-scopes.md`) и `docs/reference/access-model-v3.md` (разделы «после проверки 140.3» и «Уточнения 11.12.2026 (вторые)»). В коммите 2d7b946 сделаны части 1–5 и 8 ТЗ 140.3; **части 6 и 7 не сделаны** — `canDo/requireDo/accessFilter` нигде, кроме auth.ts, не вызываются, `useCan`/`SW_ACCESS` нет, шаблоны не засеяны. Это главное в этом ТЗ.

═══════════════════════════════════════════
ЧАСТЬ 0 — Подготовка
═══════════════════════════════════════════

```
git pull --rebase origin main
git status
```

- Прочитать CLAUDE.md, docs/modules/logins.md, docs/reference/access-model-v3.md, docs/tasks/140-3-…; файлы модулей crm-kassa, bp, sklad, crm-leads, crm-core, crm-schedule, reports, manager. 140.3.1 — «в работе» в QUEUE.
- Допустимые `action` после SQL-140.3.1: `view, create, edit, post, delete, approve, unpost, stage, print, export, money, contacts, documents, discount, bonus, minus, backdate, reschedule, attend, shift, import, assign, lost, passwords, status, freeze, extend, transfer, make_main, cashier`. `approve` и `stage` в БП больше не используются (остаются у `sklad.writeoff` approve и `settings.control` approve).
- Допустимые `scope`: узел и шаблон — `own, branch, city, network`; свои права — `none, own, branch, city, network`.

═══════════════════════════════════════════
ЧАСТЬ 1 — Правки каталога (`ACCESS_CATALOG`, `LEGACY_TO_V3`)
═══════════════════════════════════════════

- **Касса**
  - `kassa.sale`: убрать `delete` «Отменить продажу» — любая отмена только через процесс в БП.
  - `kassa.shift` «Смена кассы»: действия только `view` «Видеть смену» и `shift` «Открыть и закрыть смену». `edit` «Изменить остаток смены» убрать (в коде такой операции нет; `POST /crm/shifts`, `PATCH /shifts/:id/close`, `PATCH /shifts/:id/close-with-doc` проверять как `shift`).
  - `kassa.refunds`: `minus` переименовать в «Разрешить возврат в минус» (это кнопка «Разрешить в минус» в карточке возврата у уполномоченного, `POST /refund-requests/:id/allow-negative`; кассир проводит только после неё — как уже сделано в 137, не менять логику).
- **Финансы**: у `finance.rko` и `finance.pko` добавить `export` «Экспорт в Excel» (журнал за период, exceljs, как другие выгрузки).
- **БП** (все 6 процессов): убрать `approve` и `stage`, вместо них одно `status` «Менять статус (этапы, Успех, Отказ)». Порядок: view, create, edit, status, delete.
  - `LEGACY_TO_V3`: `bp.<процесс>_approve` → (`bp.<процесс>`, `status`).
  - Сервер `bp.ts`: `POST /bp/cards/:id/move` и ветки, где сейчас `can(..._approve)` (в т.ч. стр. ~467 заявления), — проверять `status`. Отказ — тоже `status`.
- **Абонементы** `clients.plans`: `view` «Видеть», `freeze` «Заморозить», `extend` «Продлить срок / доп. срок», `transfer` «Передать», `make_main` «Сделать основным». `edit` убрать.
  - `POST /clients/:id/freeze` и `/unfreeze` → `freeze`; `PATCH /clients/:id/main-plan` → `make_main`; `PATCH /plans/:id` при изменении `valid_until`/`extra_until` → `extend`; передача (кнопка и триггер заявления из 139.2) → `transfer`. Остальная правка абонемента (`PATCH /plans/:id` прочих полей, `DELETE /plans/:id`, `POST /plans`) — оставить на старых проверках, пункт не добавлять (решим отдельно).
- **Воронка** `funnel.leads`: добавить `assign` «Назначить ответственного» (`PATCH /leads/:id` с `manager_user_id`, массовое назначение). `lost` переименовать в «Потерянные: видеть „Отказ“ и „Архив“» — без него и колонка «Отказ», и архив скрыты (переключатели из crm-leads.md показывать только с этим правом).
- **Отчёты**: убрать `money` у `reports.sales`, `reports.payroll`, `reports.tbu` — без `view` отчёт скрыт целиком.
  - У `reports.sales` добавить `cashier` «Сменить кассира у продажи» — `PATCH /kviz/api/reports/sales/:id/cashier` (сейчас `role !== 'admin'` → заменить на `requireDo(..., 'reports.sales', 'cashier')`); кнопку в отчёте показывать по этому праву.
  - Завести пункты будущих отчётов (только в каталоге и в меню Отчётов как заглушки «Скоро» — если меню показывает пункт без экрана, не показывать): `reports.cash_ledger` «Ведомость по кассе», `reports.cash_flow` «Движение ДС», `reports.cash_docs` «Журнал РКО/ПКО» — действия `view`, `export`.
- **Клиенты**: маску телефона и `contacts`/`documents` **не трогать** (Сергей сделает отдельно).
- Порядок колонок в таблице прав не менять — это обсудим отдельно.

═══════════════════════════════════════════
ЧАСТЬ 2 — Применить права в разделах (часть 6 ТЗ 140.3)
═══════════════════════════════════════════

Общее:
- Сервер проверяет всегда (`requireDo` / `canDo` / `accessFilter`), UI прячет кнопки по тем же правам.
- Клиент: `useCan(item, action)` и `useScope(item, action)` в `kviz/client/src/lib/permContext.tsx` (данные — из `/api/me` или того, откуда сейчас грузится `SW_PERMS`; добавить туда `access` и `subordinates`). Оболочка: `window.SW_ACCESS`, видимость вкладок — по `view` любого пункта блока (Касса — по `kassa.window` view).
- Если SQL-140.3 не выполнен или сотрудник не в структуре — всё работает как сейчас (переходный режим через `LEGACY_TO_V3`). **Проверить, что после деплоя ни один сотрудник в структуре не потерял доступ к тому, что у него было** (сравнить старый `perms` и новый `access` по `LEGACY_TO_V3` — расхождения в лог при входе, один раз на сотрудника).
- Охват «Личное»: `accessFilter(...).ownerIds` = [сам, ...подчинённые]. Филиал/Город/Сеть — пока филиал один: где запрос уже фильтруется `BRANCH_ID`, оставить, и если `BRANCH_ID` нет в `branchIds` — пустой список / 403.

По разделам:
- **Касса** (`crm.ts`, `KassaPage`/кассовые компоненты):
  - вкладка и вход в кассу — `kassa.window` view;
  - режим пароля: **простой (`sales`) = только продажи** (`kassa.sale` view/create/print); **`full` и `master` = по правам сотрудника** (всё, что дают его действия). Итог = права ∩ режим;
  - продажа — `create`; скидка/смена цены — `discount`; бонусы — `bonus`; дата продажи не сегодня — `backdate` (без ограничения по дням); печать чека — `print`;
  - смена — `shift`; закрытия — `kassa.closings` view/export;
  - возвраты: провести — `kassa.refunds` post; «Разрешить в минус» — `kassa.refunds` minus.
- **БП** (`bp.ts`, `BpPage.tsx`): доска — `view` с охватом (Личное = `author_user_id` или `subject_user_id`, плюс подчинённые); создать — `create`; правка своей «Новой» — `edit`; любое перемещение по этапам, «Успех», «Отказ» — `status`; отмена/удаление — `delete`. Возвраты-заявки (`/refund-requests`, `crm_refund_requests`): создать — `bp.refunds` create, согласовать/отклонить — `bp.refunds` status.
- **РКО/ПКО** (`finance.ts`): view (с охватом, Личное = `created_by_user_id`), create, edit (только непроведённый), post, delete, unpost, print, export. При записи писать `created_by_user_id`, при проведении — `posted_by_user_id`.
- **Склад** (`sklad.ts`): по виду документа (`sklad.receipt / transfer / surplus / writeoff / reprice`) — view/create/edit/post/delete/unpost/print; `sklad.writeoff` approve — подтверждение списания; без `money` — себестоимость и суммы не отдаются в API и скрыты в UI (документы, остатки, печать).
- **Клиенты** (`crm.ts`, `ClientsPage`): список по охвату `clients.list` view (Личное = `manager_user_id`, если пусто — `created_by_user_id`); create/edit/delete/export/assign(диетолог); абонементы — часть 1. Новым клиентам писать `created_by_user_id`.
- **Воронка** (`crmLeads.ts`, `FunnelPage`/список): список и канбан по охвату view (Личное = `manager_user_id`, если пусто — `created_by_user_id`); create/edit; перенос по этапам (в т.ч. `bulk-move`) — `stage`; «Отказ» и «Архив» — `lost`; ответственный — `assign`; delete; export. Новым заявкам писать `created_by_user_id`.
- **Расписание**: create (записать), edit (перенос в пределах дня), reschedule (на другой день), attend, delete (отмена записи). Новым записям писать `created_by_user_id`.
- **Отчёты**: каждый отчёт — `view`, выгрузка — `export`. Все `seeAll(...)` (bp.ts ~845, control2.ts ~99/133, crm.ts ~5365/5433) → `scopeOfAction(item,'view') !== 'own'`; в «Личном» — свои строки + подчинённых.
- **Задачи** (`manager.tasks`): view с охватом (Личное = свои + подчинённых), create/edit/delete.
- **Замеры**: `measure.new` view/create/edit/delete, `measure.inbody_import` import.
- **Настройки**: каждый раздел — view/edit; `settings.staff` passwords.

═══════════════════════════════════════════
ЧАСТЬ 3 — Шаблоны 9 должностей (часть 7 ТЗ 140.3)
═══════════════════════════════════════════

- При старте сервера засеять шаблоны **по названию, если такого нет** (не затирать уже созданные Сергеем). Ф = Филиал, Л = Личное, Г = Город, С = Сеть. Чего нет в списке — «Нет».
- **Кассир**: Окно кассы Ф; Продажи view/create/print Ф; Смена кассы view/shift Ф; Возвраты (касса) view/post Ф; ПКО/РКО view Ф, create/edit/print Ф; БП Возвраты view/create Ф; Z-отчёт, Приём смены, Отметка — view Л, create Л; Клиенты view/create/edit Ф; Абонементы view Ф; Расписание view Ф; Задачи view/create/edit Л.
- **Консультант**: Окно кассы Ф; Продажи view/create/print Ф; Клиенты view/create/edit/assign Ф; Абонементы view/freeze Ф; Воронка view/create/edit/stage Л; Расписание view/create/edit/attend Ф; Замеры view/create/edit Ф, импорт InBody Ф; БП Отметка view/create Л, Возвраты view/create Л, Заявления view/create Л; Задачи view/create/edit Л; Отчёты «Мой» уровня: Задачи, Замеры, InBody view Л.
- **Тренер**: Расписание view Ф, attend Ф; Клиенты view Ф; Замеры view/create Ф; БП Отметка view/create Л; Задачи view/create/edit Л.
- **Управляющий**: всё из «Кассир» и «Консультант» в охвате Ф, плюс: Продажи discount/backdate Ф; ПКО/РКО post/delete/unpost/export Ф; Возвраты (касса) minus Ф; все БП view Ф и status Ф (кроме ЗРС status — Нет), ЗРС create Ф; Абонементы все действия Ф; Воронка view/assign/lost Ф; Расписание reschedule/delete Ф; Склад: все документы view/create/edit/post/print/money Ф, Списание approve — Нет; Отчёты: Продажи, Продления, Возвраты, Загруженность, Факт дня, Отч. БП, Остатки — view/export Ф; Настройки: Филиал view Ф.
- **РОП** (руководитель отдела продаж): Воронка все действия Г; Клиенты view/edit/assign/export Г; Продажи view Г; Отчёты Продажи, Продления, Контроль 5п, Контроль call center, Контроль консультант, Задачи — view/export Г; Задачи view/create/edit Г; БП Возвраты, Заявления — view Г.
- **ОКК**: Касса (Окно, Продажи, Смена, Возвраты, Закрытия) view С; ПКО/РКО все действия С; все БП view/status С; Склад view С, Списание approve С; Клиенты view С; Воронка view/lost С; Отчёты все view/export С; Настройки → Контроль менеджеров view/approve С, График смен view С.
- **Бухгалтер**: ПКО/РКО view/create/edit/post/delete/unpost/print/export С; Возвраты (касса) view С; Закрытия смены view/export С; БП ЗРС view/status С, Z-отчёт view С; Склад: все документы view/money С; Отчёты Продажи, Возвраты, Зарплата, ТБУ, Остатки, Ведомость по кассе, Движение ДС, Журнал РКО/ПКО — view/export С; Настройки Финансы, Виды оплаты, Статьи расходов, Поставщики — view/edit С.
- **Маркетолог**: Воронка view/export С; Клиенты view/export С; Отчёты Продажи, Продления, Метрики по дням, Загруженность — view/export С; Настройки Рекламные источники, Промокоды, Теги заявок — view/edit С.
- **Товаровед**: Склад: Поступление, Перемещение, Оприходование, Переоценка — view/create/edit/post/print/money С; Списание view/create/edit/print С; Склад и остатки view/export/money С; Отчёт «Остатки товаров» view/export С; Настройки Товары, Поставщики — view/edit С.
- Для всех шаблонов: Лента view/create, Идеи view/create, Чаты view/create — Ф.
- Старые 7 шаблонов из `POSITION_PRESETS` (если 140.3 их засеял) не удалять.
- CEO по умолчанию ничего не получает — Сергей настраивает руками.

═══════════════════════════════════════════
ЧАСТЬ 4 — Сборка, документация, коммит
═══════════════════════════════════════════

```
npm run build
```

- Тесты на хелперы (если в 140.3 не сделаны — сделать): сложение узлов, свои права сужают до `none`/расширяют, «не шире view», подчинённые, переходный режим, `bp.*_approve` → `status`.
- Мобильная версия обязательна. Никаких сырых ошибок Postgres и alert/confirm. 403 — понятным текстом «Нет доступа: <действие> — <пункт>».
- Обнови docs/modules/logins.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md. В crm-kassa, bp, sklad, crm-leads, crm-core, crm-schedule, reports, manager — по строке, какие действия проверяются.
- Что проверить Сергею:
  1. Узел консультантов → Права → Воронка: Видеть = Личное. Консультант видит только свои заявки; руководитель узла — заявки всех консультантов.
  2. БП → у пункта только «Статус»; без него карточку нельзя перетащить ни в этап, ни в «Успех»/«Отказ».
  3. Касса простым паролем — только продажа; полным — то, что дают права (скидка есть только у того, у кого `discount`).
  4. Возврат при нехватке наличных: кассир видит «Нужно разрешение», уполномоченный жмёт «Разрешить в минус», кассир проводит.
  5. ПКО: без «Удалить» нет кнопки и сервер отвечает 403; «Экспорт» выгружает журнал в Excel.
  6. Абонемент: у сотрудника с одним «Заморозить» доступна только заморозка.
  7. Отчёт по продажам: «Сменить кассира» видно только с правом.
  8. Настройки → Структура → Шаблоны прав: 9 новых шаблонов; применить «Кассир» к узлу — права встали.
  9. Сотрудник не в структуре — всё как раньше.

```
git add -A
git commit -m "task 140.3.1: доступы v3 — права применены в разделах, статус в БП, действия абонементов, ответственный в воронке, шаблоны 9 должностей"
git push origin main
```
