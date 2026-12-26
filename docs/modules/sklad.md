# Модуль: Склад

Чат в claude.ai: «Спроектировать модуль Склад» · Файл: `docs/modules/sklad.md`

## Назначение
Вкладка «Склад» в рабочем окне: движение товара — поступление, списание, переоценка, перемещение. «Оприходование» удалено (ТЗ 156, старые конвертированы в поступления SQL-156).

## Где код
- `kviz/client/src/pages/crm/SkladPage.tsx` — разделы: Поступление, Перемещение, Списание, Переоценка, Межфилиальное; журнал с фильтрами (склад, статус, автор)
- `kviz/client/src/pages/crm/SettingsPage.tsx` — `WarehousesSection` в группе «Продажи» (Настройки → Склады)
- `src/http/sklad.ts` — все эндпоинты склада: `GET/POST/PATCH/DELETE /kviz/api/sklad/warehouses`, `GET /kviz/api/sklad/docs`, `GET /kviz/api/sklad/docs/:id`, `POST/PATCH /kviz/api/sklad/docs`, `POST /kviz/api/sklad/docs/:id/post`, `POST /kviz/api/sklad/docs/:id/delete`, `GET /kviz/api/sklad/stock`, `GET /kviz/api/sklad/stock-at`
- `src/core/permissions.ts` — блок `sklad` в `PERM_CATALOG`; `settings.sklad_warehouses` в `ACCESS_CATALOG`
- `public/shell-app.js` — вкладка «Склад» после «Бизнес-процессов»; доступ по праву `sklad.*`
- `src/http/shell.ts` — pane и iframe вкладки Склад
- ~~`kviz/client/src/lib/print/surplusActHtml.ts`~~ — удалён в ТЗ 156

## Таблицы
- `sklad_warehouses` — склады: `id, branch_id, code (nullable), kind (sale|stock|writeoff|balance|repair|temp|other), name, sort, is_deleted (добавлен SQL-156), deleted_at, deleted_by`
- `sklad_docs` — документы: `id, branch_id, kind (transfer|receipt|writeoff|reprice), status (draft|posted|deleted), warehouse_from_id, warehouse_to_id, doc_date, created_by, comment, ...`
- `sklad_doc_lines`, `sklad_moves` — строки и движения
- `crm_products`, `crm_product_supplies`, `crm_supply_writeoffs` — карточки товаров и партии

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер.
- Доступ: право `sklad.main` в блоке `sklad` (`PERM_CATALOG`); `TAB_BLOCK: { sklad: 'sklad' }`; по умолчанию только admin.
- Порядок вкладок: Менеджер → Агент → Расписание → Клиенты → Воронка → Чаты → Касса → Бизнес-процессы → **Склад** → Квалификация → Замеры → Отчёты → Настройки.
- **Склад по виду (ТЗ 156):** жёсткие коды `0090/0092/0097` убраны. Вместо `whIdByCode(code)` — `whIdByKind(kind)`: запрос по `kind + branch_id + is_deleted=false`, первый по `sort`. Касса и checkout используют `kind='sale'`.
- **Код склада (ТЗ 156):** виден и редактируется только admin (`role==='admin'`). В API-ответе для non-admin поле `code` не возвращается; label = `name`. Для admin — `${shortCode}_${code} · ${name}`.
- **Удаление склада (ТЗ 156):** остаток > 0 → 400; есть история → `is_deleted=true` (мягкое); нет истории → hard delete.
- **Раздел «Склады» в Настройках (ТЗ 156, бывш. 140.1):** `WarehousesSection` в `SettingsPage.tsx`, право `settings.sklad_warehouses`, CRUD: `POST/PATCH/DELETE /kviz/api/sklad/warehouses`.

## Сделано

### 27.12.2026 · task 242 · вкладка «Движения» в документе

- **`src/http/sklad.ts` GET /docs/:id/movements:** прежний select тянул `sklad_moves.type` и `sklad_moves.sklad_warehouses` — таких колонок нет. Новый select: `id,qty,supply_id,created_at,crm_product_supplies(id,product_id,purchase_price,crm_products(name),sklad_warehouses(id,name))`. Склад берётся из партии. `type` вычисляется: `qty > 0 → 'Приход'`, иначе `'Расход'`. `sklad_warehouses` выносится на верхний уровень для `DocWindow`.
- **`kviz/client/src/components/docs/DocWindow.tsx`:** `loadMovements` теперь показывает текст ошибки вместо «Движений нет». Добавлен state `movError`.

### 26.12.2026 · task 226 · единый вид документов (1С-стандарт) — SkladPage

- `kviz/client/src/pages/crm/SkladPage.tsx`: журнал переведён на `DocList` (колонки с `DocListCol<SkladDoc>`, статус-иконка, контекстное меню, быстрый фильтр `quickFilter`); форма документа обёрнута в `DocWindow` с кнопками Провести/Записать/Принять/Удалить.
- Добавлены поля `created_by/at`, `posted_by/at`, `accepted_by/at`, `deleted_by/at` в тип `SkladDoc`; пробрасываются в `DocWindow` для блока «Автор» в истории.
- `isDirty` отслеживает несохранённые изменения; `DocWindow` показывает 3-кнопочный оверлей при закрытии.
- Вкладка «Движения» в `DocWindow` (movementsKind="sklad") показывает строки `sklad_moves` с колонками Товар / Склад / Количество / Вид.
- Перемещение добавляет динамическую колонку `'to'` в `DocList` через spread.
- Оверлей документа — чистый `div` (не `Modal`).

## Проект модуля (обсуждение 08.12.2026, ТЗ не собирать до «собирай»)

### Разделение Настройки / Склад / Касса
- **Настройки:** только карточка товара (создание и редактирование).
- **Склад:** всё движение товара — поступления, оприходование, списание, переоценка, перемещения.
- **Касса:** только продажа товара. Других операций с товаром в Кассе нет.

### Карточка товара (Настройки)
- Название — произвольное, вводит Сергей.
- Штрихкод — произвольный.
- Номенклатура — произвольная.
- Единица измерения — выпадающий список (список задаётся в Настройках; состав — уточняется).
- Остатки по складам 90 / 900 / 97 / 92 (видны в карточке).
- Цена закупа — задаётся при создании, дальше меняется поставками.
- Цена реализации — задаётся при создании, дальше меняется поставками (и переоценкой).

### Склады (пометки как в 1С)
- **90 — витрина/продажа.** Товар на продаже, только он виден в Кассе.
- **900 — баланс.** Техника и вещи, которыми пользуемся сами; не для продажи.
- **97 — к списанию.** Сюда перемещают товар, который будут списывать.
- **92 — запасы.** Товар на складе в запасе.

### 6 вкладок Склада (было 5 заглушек из ТЗ 126)
1. **Перемещение между филиалами** — пока заглушка.
2. **Перемещение между складами** — товар, со склада X на склад Y, количество N; комментарий обязателен.
3. **Поступление** — новая поставка: что, сколько, почём купили, почём продаём (обновляет цены в карточке).
4. **Оприходование** — как поступление, но для излишков (найденный при пересчёте товар).
5. **Списание** — списание с выбранного склада.
6. **Переоценка** — изменение цены (снижение).

### Журнал по принципу 1С 8
- Отчёт по операциям не в Настройках, а прямо в каждой вкладке Склада.
- Открыл вкладку → список документов этой операции; создать новую — кнопка «Новая».

### Ответы Сергея 08.12.2026
1. **Склады у каждого филиала свои** (90/900/97/92 на каждый филиал).
2. **Продажа в Кассе автоматически списывает со склада 90.** Товар не на 90 в Кассе не виден и не продаётся.
3. **Себестоимость — по партиям, старые первыми (FIFO)**, как сейчас.
4. **В минус уходить нельзя.** Ни продажа, ни перемещение, ни списание не проходят, если остатка на складе не хватает.
5. **Переоценка — на весь товар (все склады), в любую сторону** (и вверх, и вниз). Старые продажи остаются со старыми ценами (цена фиксируется в строке продажи).
6. **Документы с проведением, как в 1С.** Вкладка открывается списком всех документов этой операции; новый документ создаётся оттуда (кнопка «Новая»).
7. **Права на операции Склада Сергей выдаёт в Настройках** (права по каждой операции); подтверждение списания — да, тоже правом.
8. **Единицы измерения — стандартный список:** шт, уп, компл, г, кг, мл, л, м.
9. **Поступление всегда на склад 92**; поставщик необязателен. На продажу товар попадает перемещением 92 → 90.
10. **Списание только со склада 97, причина обязательна.**
11. **Инвентаризация нужна — пока тестово** (пересчёт → документ на разницу: оприходование излишков / списание недостачи).

### Дополнительно 08.12.2026
- **Отмена проведённого документа — «Пометить на удаление»**, только у кого есть право (выдаёт Сергей в Настройках). Пометка откатывает движение товара; нельзя, если товар из документа уже перемещён/продан.
- **Оприходование излишков — тоже всегда на склад 92.**
- **Инвентаризация — пока только записано** (в ТЗ 135 не входит).
- **Сокращение филиала** задаётся в Настройки → Филиал (текущий — **Б2**). Везде, где выводится адрес филиала, в конце дописывается сокращение (« Б2»).
- **Коды складов = <сокращение>_<4 цифры>:** Б2_0090 (витрина), Б2_0092 (запасы), Б2_0097 (к списанию), Б2_0900 (баланс).
- 08.12 Сергей: «сразу давай реализуем» → собрано ТЗ 135; по просьбе Сергея влито в **ТЗ 134** (части 6–12, `docs/tasks/134-bp-result-filters-expense-fields.md`). SQL: SQL-134 → SQL-135-A → SQL-135-B.

## Сделано

### 26.12.2026 · task 235 · sklad.changed + SkladPage useLive

- `src/http/kviz.ts`: `/sklad/` пути возвращают `['sklad.changed']`.
- `kviz/client/src/pages/crm/SkladPage.tsx`: добавлен `useLive(['sklad.changed'], load)`.

### 25.12.2026 · task 218.1 · мёртвый код SkladPage удалён
`kviz/client/src/pages/crm/SkladPage.tsx`: удалены `showDoc`/`setShowDoc` state, `onNew: () => void` из props `Journal`, неиспользуемая `activeSection`. `Journal` рендерится напрямую без условного `DocForm` в родителе.

### 24.12.2026 · task 214 · SkladDocModal экспортирован
`SkladPage.tsx`: `SkladDocModal` — экспортированная обёртка, открывает `DocForm` для просмотра/редактирования складского документа из отчёта.

### 24.12.2026 · task 201 · Выпадашки Склада во всех режимах меню; авто-раздел при входе
`public/shell-app.js`: `getSbMenuItems` для `sklad` читает `window.SW_TAB_ITEMS.sklad` — выпадающий список разделов работает в режимах «Панель» и «Группы».
`kviz/client/src/pages/crm/SkladPage.tsx`: авто-редирект на первый раздел при переходе на `/crm/sklad` без подраздела; пилюли навигации стилизованы под BpPage.

### 23.12.2026 · ТЗ 187.1 этап 1 · Остатки: resolveBranches, многофилиальность, sklad.money

**`src/http/sklad.ts`** `GET /kviz/api/sklad/stock-at`: переведён на `parseReportSettings` + `resolveBranches('stock')`; циклит по каждому `branchId`, постраничный RPC-вызов `sklad_stock_at` (1000/page); `crm_products` и `sklad_warehouses` тоже постранично; ответ включает `StockRawRow[]` с `branch_id/branch_name/wh_code/wh_name/wh_label`; без права `sklad.money` — `purchase_price: null`; `discrepancy` только при одном филиале и `at ≈ now`; org-объект с `short_code`.

**`src/http/sklad.ts`** `GET /kviz/api/sklad/moves`: добавлены `parseReportSettings` + `resolveBranches`; отбор по складу через `FilterItem` вместо `req.query`; `effectiveBranches`.

### 21.12.2026 · ТЗ 176 · Склад: межфилиальное перемещение, статус «В пути», приёмка

**`kviz/client/src/pages/crm/SkladPage.tsx`:**
- Тип `SkladDoc` расширен полями `from_branch_name/from_wh_name/to_branch_name/to_wh_name`.
- `in_transit` добавлен в `STATUS_LABEL` («В пути»); `branch_transfer` убран из разделов (старые записи через `KIND_LABEL` по-прежнему отображаются).
- `Journal` и `DocForm` получают `allWarehouses` (все склады сети); выпадающие списки Откуда/Куда для `transfer` используют `allWarehouses`.
- В журнале: колонки «Откуда»/«Куда» для перемещений; синяя подсветка `in_transit`; кнопка «Принять» для входящих «В пути».
- В форме документа: кнопка «Принять перемещение» для `in_transit transfer`; `isReadOnly` при `in_transit`.
- `SkladPage`: стейт `allWarehouses`, загрузка `/api/sklad/warehouses?all=1`.

**`src/http/sklad.ts`:**
- `GET /kviz/api/sklad/docs` (kind=transfer, SQL-176): широкий запрос включает входящие перемещения (`OR warehouse_to_id IN (...)` по складам текущего филиала); обогащение `from/to branch_name + wh_name`.
- `POST /kviz/api/sklad/docs/:id/accept`: guard SQL-176, право `sklad.transfer edit/admin`, validate in_transit+kind=transfer, verify warehouse_to_id.branch_id, rpc `sklad_accept`, notify sender.

**`public/shell-app.js`:** убран пункт «Межфилиальное» из меню Склада.

**Требует SQL-176** (`sklad_docs.status` + `in_transit`, `sklad_post`, `sklad_accept`, `sklad_mark_deleted`).

### 19.12.2026 · ТЗ 168 · Серверный эндпоинт печати документов склада

**`src/http/sklad.ts`:** новый `GET /kviz/api/sklad/docs/:id/print` — загружает документ с `crm_products(name,unit)`, читает имена складов из `sklad_warehouses`, строит HTML `items_table`; для `transfer` и `writeoff` формирует `vars` и вызывает `renderDoc('transfer'/'writeoff_act', vars)`; ответ `text/html`. Импорт `renderDoc` из `./docs`.

**`kviz/client/src/pages/crm/SkladPage.tsx`:** `printDoc()` для `transfer`/`writeoff` теперь вызывает серверный эндпоинт вместо клиентских `transferDocHtml`/`writeoffActHtml`; `receipt` и `reprice` по-прежнему клиентские.

### 17.12.2026 · ТЗ 156.1 · Хотфикс — Настройки → Склады пустые; «Оприходование» из меню шапки

**`SettingsPage.tsx` `WarehousesSection`:** исправлены 4 URL (`/api/sklad/warehouses` → `/kviz/api/sklad/warehouses`); исправлена обработка ответа (`{ ok, data }` вместо прямого массива и `r?.error`); убрана колонка «Сорт.» из таблицы; переименован заголовок «Тип» → «Назначение»; добавлена колонка «Остаток, шт.» (берётся из `stock_qty` в ответе сервера).

**`src/http/sklad.ts` GET /kviz/api/sklad/warehouses:** добавлено право `settings.sklad_warehouses view` в проверку доступа; добавлен `stock_qty` в ответ (сумма `crm_product_supplies.remaining > 0` по `warehouse_id`).

**`public/shell-app.js`:** убран пункт «Оприходование» (`/kviz/crm/sklad/surplus`) из `SKLAD_ITEMS`. Старая ссылка при прямом переходе показывает «Выберите раздел» — не белый экран.

### 16.12.2026 · ТЗ 156 · Убрать оприходование, склады в настройках, фильтры БП/склада, тип вместо кода

**Удаление «Оприходования» (Part 1):** раздел `surplus` убран из `SkladPage.tsx` (KIND_LABEL, KIND_PREFIX, SECTIONS, DocForm, LinesRow, canPrintKind, buildPrintHtml, validateDoc, pickProduct). `surplusActHtml.ts` удалён. Из `permissions.ts` убрано `sklad.surplus`. В `sklad.ts` `surplus` заблокирован в POST. SQL-156 конвертирует старые записи → `receipt`.

**Тип вместо кода (Part 2):** функция `whIdByCode` заменена на `whIdByKind(kind)` — ищет первый склад по `kind + branch_id + is_deleted=false`. Коды `0090/0092/0097` полностью убраны из кода сервера. `crm.ts` checkout и `/crm/products` используют `kind='sale'`. Получение склада для поступления/списания: клиент передаёт `wh_id`, сервер использует как fallback `whIdByKind('stock'/'writeoff')`.

**Склады в Настройках (Part 3):** `WarehousesSection` в `SettingsPage.tsx` (таблица + модалка: name, kind, code (admin only), sort). Три эндпоинта: `POST /sklad/warehouses`, `PATCH /sklad/warehouses/:id`, `DELETE /sklad/warehouses/:id`. Право `settings.sklad_warehouses` добавлено в `permissions.ts`.

**Фильтры БП (Part 4):** `BpBoard.tsx` — быстрые кнопки периода (Сег./Нед./Мес.), поиск `f_q`, multi-select стадии `f_stage`; `bp.ts` GET /bp/:process/cards — `stage` split по запятой → `.in()`, `f_q` → `ilike` по `subject_name, author_name`.

**Фильтры склада (Part 5):** `SkladPage.tsx` Journal — выпадашки «склад» и «статус», поле «автор»; `sklad.ts` GET /sklad/docs — `warehouse_id` (OR from/to), `status`, `created_by` (ilike).

**Убраны дубли заголовков (Part 6):** `BpPage.tsx` — удалён `<div>` с `{active.label}` над `<BpBoard>`; `SkladPage.tsx` — удалён аналогичный блок.

### 10.12.2026 · task 139.2 · Акт оприходования и Акт переоценки; «Основание» для оприходования

**`kviz/client/src/lib/print/surplusActHtml.ts`** (новый): HTML A4 «Акт оприходования ТМЦ» для вида `surplus`. Колонки: №/Код/Наим./Ед./Кол-во/Цена/Сумма; итог прописью; подписи: Председатель комиссии / Член комиссии ×2 / МОЛ (created_by).

**`kviz/client/src/lib/print/repriceActHtml.ts`** (новый): HTML A4 landscape «Акт переоценки» для вида `reprice`. Колонки: №/Код/Наим./Ед./Кол-во остатка/Старая цена/Новая цена/Разница/Сумма до/Сумма после/Сумма переоценки; подписи: Утвердил (director_name) / Составил (created_by) / МОЛ.

**`kviz/client/src/pages/crm/SkladPage.tsx`**: `buildPrintHtml()` расширена — `surplus` (использует склад 0092) и `reprice` (ландшафт, читает `director_name` из org); `canPrintKind` добавлены surplus и reprice; поле «Основание» для surplus переименовано в «Основание *» (required), валидация при проведении.

### 10.12.2026 · task 139.1 · Печать документов склада — исправление и рефакторинг

**`src/http/sklad.ts`** — `GET /kviz/api/sklad/docs/:id`: строки теперь обогащаются из `crm_products` (name, barcode, nomenclature, unit); себестоимость (cost_sum) для `writeoff` и `transfer` теперь считается правильно — через `sklad_moves.supply_id → crm_product_supplies(product_id, purchase_price)` (ранее ошибочно брался `sklad_moves.product_id`, колонки нет); добавлен блок `org` в ответ из `crm_branches` (legal_name, bin, address, city, short_code); `GET /kviz/api/sklad/stock-at` тоже отдаёт `org`.

**`kviz/client/src/lib/print/transferDocHtml.ts`** — интерфейс обновлён: `org_name/org_address/org_bin` вместо `branch_name/branch_address/branch_short`; добавлена колонка «Ед.»; шапка: «Отпустил / Получил»; выравнивание по левому краю.

**`kviz/client/src/lib/print/writeoffActHtml.ts`** — то же: `org_name/org_address/org_bin`; добавлены колонки Код, Ед., Номенклатура; левый край.

**`kviz/client/src/lib/print/receiptDocHtml.ts`** — новый файл, печать поступления.

**`kviz/client/src/pages/crm/SkladPage.tsx`** — единая функция `buildPrintHtml(full, kind, warehouses)` вместо двух копий; `canPrintKind` расширен до `receipt`; убран лишний запрос `/api/crm/branch` (теперь берётся из `full.org`).

### 09.12.2026 · task 138 · Печать перемещения и акта списания; остатки на дату

**`kviz/client/src/lib/print/transferDocHtml.ts`** (новый): HTML A4 для печати документа перемещения. Поля: дата, откуда/куда (склады), кто создал, комментарий, таблица (№/Код/Номенклатура/Кол-во/Цена/Сумма), итог прописью, 3 строки подписей. При `is_draft` — водяной знак «ЧЕРНОВИК».

**`kviz/client/src/lib/print/writeoffActHtml.ts`** (новый): HTML A4 «Акт списания». Поля: №/дата, организация, склад, причина, таблица (№/Наименование/Кол-во 3dp/Себестоимость/Сумма выхода), итог прописью (себестоимость), две подписи (Ответственный/Руководитель).

**`kviz/client/src/pages/crm/SkladPage.tsx`:** хук `usePrintDoc()` — скрытый iframe + `srcdoc`+`onload`→`print()`; кнопка 🖨️ в `Journal` (для transfer и writeoff); кнопка «Печать» в `DocForm` для тех же видов.

**`src/http/sklad.ts`:** `GET /kviz/api/sklad/docs/:id` — для проведённого writeoff дополняет строки полем `cost_sum` (JOIN `sklad_moves` × `crm_product_supplies.purchase_price` FIFO-сумма по `product_id`).

**`src/http/sklad.ts`:** новый `GET /kviz/api/sklad/stock-at` — см. reports.md 09.12.2026.

### 09.12.2026 · task 134 ч.11 · Касса продаёт только с 0090

**`src/http/crm.ts`:**
- Checkout: цена товара берётся из `crm_products.retail_price` (раньше `crm_product_stock.retail_price`).
- Checkout: предпроверка остатка на 0090 перед вызовом RPC — `sklad_warehouses` → `code='0090'` → `skladStockMap([wh0090])` → 400 «Недостаточно на витрине: <товар>, есть N».
- `GET /kviz/api/crm/products`: каждый продукт получает поле `stock = stock_by_wh['0090'] ?? 0`.
- `translateRpcError`: добавлен `NO_SALE_WAREHOUSE:` → «У филиала нет склада витрины 0090»; `OUT_OF_STOCK:` обновлён — парсит новый формат `<товар> (на витрине N)` → «Недостаточно на витрине: <товар>, есть N».

**`kviz/client/src/pages/crm/KassaPage.tsx`:**
- Загрузка продуктов: теперь обрабатывает и массив (старый формат) и `{ products }` объект; поле `stock` = `stock_by_wh['0090']`.
- `activeProducts`: фильтр `p.is_active && p.stock > 0` — в кассе видны только товары с остатком на витрине (0090 > 0).

### 08.12.2026 · task 134 (части 6–10) · Склады, документы, 6 вкладок, карточка товара

**Сервер (`src/http/sklad.ts`, новый):** 8 эндпоинтов — `GET /kviz/api/sklad/warehouses`, `GET /kviz/api/sklad/stock`, `GET /kviz/api/sklad/docs`, `GET /kviz/api/sklad/docs/:id`, `POST/PATCH /kviz/api/sklad/docs`, `POST /kviz/api/sklad/docs/:id/post`, `POST /kviz/api/sklad/docs/:id/delete`. Монтируется в `src/http/kviz.ts`. Все endpoints: auth, пермы, audit, 503 при отсутствии sklad-таблиц.

**`src/http/crm.ts`:** `GET /kviz/api/crm/products` теперь возвращает `{ products, warehouses, short_code }` с `stock_by_wh` из `sklad_moves` (graceful при отсутствии) и `prices_locked`. `PATCH/POST` принимают `nomenclature`, `unit`, `purchase_price`, `retail_price`. `short_code` добавлен в allowed у `PUT /crm/branch`.

**`SettingsPage.tsx (ProductsSection)`:** поля Номенклатура, Ед.изм., Цена закупа, Цена реализации; остатки по складам (Б2_0092 · 5 шт); цены read-only если `prices_locked`. Убраны кнопки «+Поставка» и «История». Добавлена `warehouseLabel(w, shortCode)`.

**`kviz/client/src/pages/crm/SkladPage.tsx`:** 6 разделов (Поступление, Перемещение, Оприходование, Списание, Переоценка, Межфилиальное-заглушка). Компоненты `Journal` (список документов, фильтр по периоду/поиск) и `DocForm` (поля по виду, строки товаров, кнопки Записать/Провести/Провести и закрыть, Пометить на удаление). Мобильная версия через CSS.

**SQL-135-A (выполнен Сергеем):** `sklad_warehouses`, `sklad_docs`, `sklad_doc_lines`, `sklad_moves`; новые поля в `crm_products` (nomenclature, unit, purchase_price, retail_price); `short_code` в `crm_branches`.

### 04.12.2026 · 3f83e32 · task 126 ч3 · Вкладка Склад (заглушки)

**`kviz/client/src/pages/crm/SkladPage.tsx`** (новый): 5 подразделов — «Списание товаров», «Оприходование товаров», «Поступление товаров», «Переоценка товаров», «Перемещение товаров»; каждый открывает заглушку «Раздел в разработке».

**`src/core/permissions.ts`**: новый блок `sklad` (Склад) с правом `sklad.main` (Вкладка Склад, `view`-уровень); `TAB_BLOCK.sklad = 'sklad'`.

**`public/shell-app.js`**: вкладка «Склад» после «Бизнес-процессов»; вкладка скрыта без права `sklad.*`.

**`src/http/shell.ts`**: pane `sklad-pane` и iframe `sklad-iframe` → `/kviz/crm/sklad`.

## Открытые баги
- (нет)
- (нет — только заглушки)

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 235 (списки и документы обновляются сами).
- **25.12.2026, список Сергея (7 пунктов), записано, ТЗ не собирать до «собирай».** п.4 документы как в 1С 8, создатель и кто провёл → ТЗ 226 (ждёт скрины). План и вопросы: `docs/plan-2026-12-25-tz.md`.
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 218: п.7 перемещения и остальные журналы: двойной клик и фильтр по выделенной ячейке. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 201 (внутренние переключатели, выпадающий список; собрано). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** межфилиальное перемещение с приёмкой «В пути» → «Принять» (ТЗ 176).
  - п.39 во всех документах Склада: поступление/списание/переоценка — дата, город, филиал, склад; перемещение — город/филиал/склад → город/филиал/склад (закрывает межфилиальное); в списке перемещений колонки «Откуда»/«Куда» для фильтра; уполномоченный видит свои или все по охвату. п.40 убрать пункт «Межфилиальное перемещение» из меню Склада → ТЗ 176.
- **SQL-156 (Сергей, до деплоя ТЗ 156):** `sklad_warehouses` — добавить `is_deleted bool default false`, `deleted_at timestamptz`, `deleted_by text`; расширить check `kind` добавив `repair|temp|other`; убрать `surplus` из check `sklad_docs.kind`; обновить `crm_checkout` RPC на `kind='sale'` вместо `code='0090'`; конвертировать старые surplus-документы в receipt.
- **16.12.2026 — Сергей, план ТЗ 154–168, полностью в `docs/plan-2026-12-16-tz.md`.**
- Инвентаризация (тестово) — после SQL-135-B.
- Перемещение между филиалами — заглушка до мультифилиальности.
- Отчёты Склада в 5-м столбце «Отчётов» — уточнить, нужны ли помимо журналов во вкладках.
