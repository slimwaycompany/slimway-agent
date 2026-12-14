Модуль: logins (задевает bp, finance, crm-kassa)

ТЗ 140.4.1 — ХОТФИКС: права v3 из таблицы не применяются (БП «Личное» видит всех, РКО/ПКО делает любой, смена не открывается)

Срочно, до переезда с Fitbase вечером 14.12. SQL-140.4.1 (только заполнение старых документов) Сергей выполняет в любой момент, деплой его не ждёт.

═══════════════════════════════════════════════════════════════

ЧАСТЬ 0 — Что сломано и почему (найдено по коду b9d0073 / d66fa71)

- Смена кассы. `POST /kviz/api/crm/shifts`, `PATCH /shifts/:id/close`, `PATCH /shifts/:id/close-with-doc` (src/http/crm.ts ~2291, ~2328, ~5426) проверяют `requirePerm('kassa.shift','edit')`. В каталоге v3 у пункта `kassa.shift` есть только `view` («Видеть журнал смены»), а открытие/закрытие — отдельный пункт `kassa.shift_open_close` · `create`. Сергей ставит «Создать — Филиал» в `kassa.shift_open_close`, а код его не читает → 403.
- БП. `GET /kviz/api/bp/:process/cards` (src/http/bp.ts ~157) фильтрует только по процессу и филиалу — охват «Видеть: Личное» не применяется вообще. То же в `GET /bp/cards/:id`, `/comment`, `/files`, `/badges`. Изменять чужие не даёт только потому, что PATCH проверяет «автор или проверяющий».
- БП, этапы. Переходы (`/move`) и «проверяющий» считаются по старому ключу `bp.<proc>_approve` → один этап (`review`/`approved`/`in_work`). Права подпунктов `bp.<proc>.<stage>` (Видеть колонку / Работать в этапе / Переводить в этап) не читаются.
- РКО/ПКО (src/http/finance.ts). Создание и изменение проверяют `can('finance.rko','edit')`. `legacyPermsFromAccess` (src/core/permissions.ts ~746) даёт уровень `edit`, если у пункта стоит ЛЮБОЕ действие кроме view — в том числе Печать, Выгрузка и старые пары. Удаление проверяет право «Провести» (`finance.rko_post` → post), а не «Удалить». «Отменить проведение» отдельно не проверяется. Охват «Личное» не работает: колонки `finance_cash_docs.created_by_id`/`posted_by_id` есть с SQL-139, но код их не заполняет (пишет только имя). Кнопки в `CashDocsJournal.tsx` и Кассе показываются по тому же склеенному `usePerm('finance.rko','edit')`.
- Общее. ТЗ 140.4 обещало «старые пары (approve, stage, shift, minus, money, discount…) новый код игнорирует». В `getSessionWithPerms` (src/http/auth.ts ~390–425) правила из `app_org_unit_access` и `app_user_access` грузятся целиком, без сверки с каталогом → старые пары до SQL-140.4-B продолжают давать права.

═══════════════════════════════════════════════════════════════

ЧАСТЬ 1 — Движок: только действия из каталога, «изменение» без печати

- `src/http/auth.ts`, `getSessionWithPerms`, v3-ветка: при сборке `access` (правила узлов И личные) пропускать пару, если `ACCESS_CATALOG[item_key]` нет или `action` не входит в `Object.keys(ACCESS_CATALOG[item_key].actions)`. Допустимые действия (check в базе шире до SQL-140.4-B): `view, create, edit, post, unpost, delete, status, print, export`. Охваты: `none, own, branch, city, network`.
- `legacyPermsFromAccess` (src/core/permissions.ts): в `editScope` учитывать только `create, edit, post, unpost, delete, status`. `print` и `export` уровень `edit` не дают.
- `can()` v3-ветка (`direct`): уровень edit = `create|edit|post|unpost|delete|status`, как в п. выше.
- Новый хелпер в auth.ts: `canDoAny(session, item, actions[])` и `ownerFilterIds(session, item, action)` → `null` (все в филиале) | `string[]` (`[session.id, ...session.subordinates]` при охвате `own`). Админ — всегда `null`.
- Тест в `src/core/permissions.test.ts`: пункт с `view+print` → `level:'view'`; пара `('finance.rko','approve')` игнорируется; пара `('kassa.shift','shift')` игнорируется.

ЧАСТЬ 2 — Касса: открыть и закрыть смену

- `src/http/crm.ts`: открытие, закрытие и закрытие с документом пускать, если `canDo(session,'kassa.shift_open_close','create')` ИЛИ (пользователь в старом режиме, `Object.keys(session.access).length===0`) `can(session,'kassa.shift','edit')`. Ответ 403: «Нет доступа: Открыть или закрыть смену».
- `POST /shifts/:id/movements` (внесение/изъятие) — проверить, какой ключ читает; привести к тому же правилу, что и открытие смены (до РКО/ПКО это было действие смены).
- Клиент `KassaPage.tsx` (`ShiftClosed`, кнопка закрытия): кнопки показывать по `useCan('kassa.shift_open_close','create')` (с тем же фоллбеком для старых пользователей), иначе текст «Нет права открыть смену — обратитесь к руководителю».

ЧАСТЬ 3 — БП: охват «Видеть» и права этапов

- Видимость карточки (общая функция `cardVisible(session, card)` + фильтр запроса в `bp.ts`):
  - охват процесса = `scopeOfAction(session, 'bp.<proc>', 'view')`;
  - `own` → только карточки, где `author_user_id` или `subject_user_id` ∈ `[session.id, ...session.subordinates]` (в запросе: `.or('author_user_id.in.(…),subject_user_id.in.(…)')`);
  - `branch` / `city` / `network` → как сейчас (филиал `BRANCH_ID`);
  - подпункты этапов НЕ шире процесса: охват `bp.<proc>.<stage>` (view/edit) обрезается до охвата `bp.<proc>` · view (правило «не шире view» в auth.ts распространить на `parent`). Пример с прода 14.12: у «Консультантов» `bp.z_report` view=own, а `bp.z_report.new` view/edit=branch (пришло из SQL-140.4) — должно работать как own;
  - исключение только для `status`: если на `bp.<proc>.<S>` есть `status` с охватом ≥ `branch`, видны карточки в этапах, ИЗ которых есть переход в S (проверяющий видит то, что ему переводить);
  - `none` и нет прав этапов → 403.
- Применить в: `GET /bp/:process/cards`, `GET /bp/cards/:id`, `POST /bp/cards/:id/comment`, `POST/DELETE /bp/cards/:id/files`, `GET /bp/badges` (счётчики только по видимым), `GET /bp/reports/:process` (вместо `seeAll` для checkin — та же функция для всех процессов).
- Колонки: этапы, на которые нет `view` у `bp.<proc>.<stage>`, на доске не показывать (сервер отдаёт в ответе `visible_stages`, `BpBoard.tsx` скрывает колонку). Если у пользователя нет ни одного права подпунктов этапов, но есть `bp.<proc>.view` — показывать все колонки (обратная совместимость).
- Переход `/move` в этап T: разрешён, если `canDo(session, 'bp.<proc>.<T>', 'status')` (и карточка видна). Старая проверка `tx.who==='approver'` → `can(cfg.approvePerm)` остаётся фоллбеком только для старого режима. Правило «нельзя проверять свою» и `tx.who==='author'` — без изменений.
- PATCH карточки: автор/исполнитель — как сейчас; иначе нужно `canDo('bp.<proc>.<текущий этап>','edit')`.
- Удаление/отмена карточки — `canDo('bp.<proc>','delete')` с охватом (own → только свои).
- `BpBoard.tsx`: кнопки «Создать» по `useCan('bp.<proc>','create')`, перетаскивание в колонку — только если есть `status` на этап (иначе колонка не принимает drop).

ЧАСТЬ 4 — РКО / ПКО: 8 действий по отдельности + «Личное»

- `src/http/finance.ts`, для `item = 'finance.rko' | 'finance.pko'` по виду документа:
  - список и карточка, печать-просмотр — `view`; охват `own` → только `created_by_id ∈ [я + подчинённые]`;
  - `POST /cash-docs` — `create`; писать `created_by_id = session.id` (колонка уже есть);
  - `PATCH /cash-docs/:id` — `edit` (только непроведённый, охват по владельцу);
  - `POST /:id/post` — `post`; писать `posted_by_id = session.id`;
  - `POST /:id/delete`: если документ проведён — нужны И `unpost`, И `delete`; если не проведён — `delete`;
  - `GET /:id/print?format=html` — `print`; `?format=xlsx` и выгрузка журнала — `export`;
  - старый ключ `finance.rko_post`/`finance.pko_post` — фоллбек только для старого режима (`session.access` пустой).
  - охват действий над чужим документом: `own` → только свой (`created_by_id`), иначе 403 «Можно только со своими документами».
- `CashDocsJournal.tsx`, `KassaPage.tsx` (кнопки РКО/ПКО), `BpCardModal.tsx` (РКО из ЗРС): каждую кнопку показывать по своему действию через `useCan(item, action)`: Создать / Изменить / Провести / Отменить проведение+Удалить / Печать / Excel.
- `ReportsPage.tsx` пункты «РКО»/«ПКО» — по `useCan(item,'view')`.

ЧАСТЬ 5 — Проверка на проде (тестовый аккаунт Сергея)

- Тест: узел с правами: БП «Отметка на смене» Видеть=Личное; РКО только Видеть+Печать; ПКО ничего; «Открыть и закрыть смену» Создать=Филиал.
- Ожидается: в БП только свои карточки; РКО — список и печать есть, кнопок Создать/Провести/Удалить нет, прямой POST → 403; ПКО не видна; смена открывается и закрывается.
- Админ и старые логины (не в структуре) работают как раньше.

ЧАСТЬ 6 — SQL-140.4.1 (Сергей, Claude Code SQL-файлы не создаёт)

- Новых колонок нет: `finance_cash_docs.created_by_id` и `posted_by_id` уже есть (SQL-139). SQL-140.4.1 только заполняет их у старых документов по имени из `app_users.display_name`. Текст — в чате треда «Починить применение прав доступа».
- Старые документы без `created_by_id` при охвате `own` не показываются никому, кроме охвата `branch`+ и админа.

- Найдено 14.12 по базе: у узла «Консультанты» в СТАРОЙ таблице 140.2 `app_org_unit_permissions` лежат `finance.rko/pko edit` и `finance.rko_post/pko_post` — через них test создал, провёл и удалил РКО № 4, 5. В коде b9d0073 v3-ветка перезаписывает perms, значит на проде старее 140.3.3 или эта таблица ещё где-то читается. Проверить: `grep -rn app_org_unit_permissions src` — при доступном v3 таблица не должна влиять ни на одну проверку (auth.ts, staff.ts `/api/org/access/:userId`, shell.ts `SW_PERMS`). После деплоя Сергей очищает её SQL-140.4.1-B (бэкап + delete).

ЧАСТЬ 7 — Сборка, документы, коммит

```
npm run build
npm test -- permissions
git add -A
git commit -m "task 140.4.1: права v3 применяются — смена кассы, охват и этапы БП, 8 действий РКО/ПКО, движок игнорирует старые пары"
git push
```

- Обнови docs/modules/logins.md, docs/modules/bp.md, docs/modules/crm-kassa.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.
