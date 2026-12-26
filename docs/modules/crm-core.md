# Модуль: CRM — Настройки и Клиенты

Чат в claude.ai: «CRM: настройки и клиенты» · Файл: `docs/modules/crm-core.md`

## Назначение
Ядро своей CRM (для переезда с Fitbase): справочники во вкладке «Настройки» (только админ) и база клиентов во вкладке «Клиенты». Сейчас каркас: с Fitbase не синхронизируется, в Fitbase не пишет.

## Где код
- `kviz/client/src/pages/crm/SettingsPage.tsx` — вкладка «Настройки»: аппараты, абонементы/услуги (с составом), товары и поставки, поставщики, промокоды, виды оплаты, рекламные источники, занятия, сервис (crm_settings)
- `kviz/client/src/pages/crm/ClientsPage.tsx` — вкладка «Клиенты»: список клиентов, анкета, карточка клиента (вкладки Анкета / Абонементы / Продажи / **БП** (task 139.2)), баланс депозита и бонусов
- `kviz/client/src/pages/crm/PlanWindow.tsx` — окно абонемента (mode=client и mode=template): `CPlan`, `TPlan`, `PlanWindowProps`
- `src/http/crm.ts` — единственный серверный файл CRM (`buildCrmRouter`): все маршруты `/kviz/api/crm/*`, `runCrmLifecycle()`
- `src/jobs/fitbaseHistoryImport.ts` — импорт истории Fitbase: `linkBodyClients`, `getLinkStats`, `startHistoryImport`, `runFitbaseHistoryImport`; маршруты `/run/fitbase-history-import` в `src/index.ts`

## Таблицы
- `crm_branches` — филиалы (сейчас один `00000000-0000-0000-0000-000000000001`)
- `crm_settings` — key/value настройки (`lessons.no_show_burns_session`, `schedule.day_start` 07:00, `schedule.day_end` 23:00, `schedule.step_minutes` 30)
- `crm_ad_sources` — рекламные источники (`requires_referrer`)
- `crm_clients` — клиенты: ФИО, phone (цифры 7XXXXXXXXXX), birth_date, ad_source_id, referrer_client_id, iin (12 цифр), id_issued_by, id_valid_until, photo_path (bucket `crm-client-photos`), contraindications, profile_complete, source (manual / fitbase_import), fitbase_client_id, is_deleted; **+ gender ('female'|'male'|null), address, skirt_size ('XS'|'S'|'M'|'L'|'XL'|'XXL'|'XXXL'|null), device_settings (jsonb {device_type_code:{vacu,ik}}), important_note, instagram, tiktok, email (task 87)**; **+ manager_user_id uuid, dietitian_user_id uuid, dietitian_assigned_at timestamptz (task 116)**; **+ height_cm numeric(5,1), gender_qr_ignored 'male'|'female'|null (ТЗ 159, SQL-159)**
- `crm_dietitian_notes` — заметки диетолога: id, branch_id, client_id, author_user_id, author_name, text, is_deleted bool, created_at, updated_at (task 116)
- `crm_client_tags` — личные метки клиентов: id, branch_id, name, color, short_name, sort, card_style (none|fill|outline), only_dietitian bool, is_active, created_at; **+ emoji (task 116)**
- `crm_client_tag_links` — id, client_id, tag_id, created_at (task 86)
- `crm_client_comments` — id, client_id, text, author, created_at, updated_at (task 86)
- `crm_payment_methods` — kind: cash / cashless / deposit / bonus (депозит и бонусы системные)
- `crm_device_types` (vacuactiv, infrastep, infrashape, rollshape), `crm_devices` — №, default_phase active/finishing, session_minutes, status working/repair/disabled/broken
- `crm_plans` — kind abonement/service; цена, is_promo («Акция»), is_free_booking, is_system, validity_days, extra_days, freeze_days, guest_visits, auto_activate_days, max_deferred_start_days; **+ allowed_weekdays, time_from, time_to (task 89)**; **+ max_per_client, max_total, rebuy_after_refund, only_new, only_returning, sale_from, sale_to (SQL-239)**
- `crm_client_plans` — **+ allowed_weekdays, time_from, time_to: копируются из crm_plans по триггеру при продаже** (task 89)
- `crm_plan_items` — состав: вид аппарата + фаза + сеансы; **+ device_type_codes text[] для Cross-пула, is_unlimited bool, daily_limit int** (task 89)
- `crm_suppliers` (+ link), `crm_products`, `crm_product_supplies` (партии: quantity, remaining, закуп, розница, дата), вью `crm_product_stock`
- `crm_promo_codes` (percent/fixed, лимиты, applies_to_all) + `crm_promo_targets` (plan/product); **новые поля (SQL-239): name, starts_at, targets_exclude, item_kinds, only_new, only_returning, min_total, max_discount, weekdays, branch_ids, allow_promo_plans**
- `crm_audit_log`
- `crm_visit_history` — визиты из Fitbase: fitbase_reg_id (unique), client_id, fitbase_contract_id, status (строка 'attended'|...), **visit_at** (не visit_date), training_name
- `crm_fitbase_import_runs` — прогресс и чекпоинты импорта истории: kind, status, total_clients, processed, планы/продажи/возвраты/визиты, errors, last_client_fitbase_id
- `body_clients` — добавлены `crm_client_id` (FK crm_clients) + `crm_link_method` ('fitbase_id'|'phone'|'manual')

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер; задача без мобильной вёрстки не считается выполненной. Проверка `npm run check:mobile`, скриншоты 375 и 1440 в отчёте.
- Обязательные поля клиента: ФИО, телефон, дата рождения (из ИИН), рекламный источник (+ кто порекомендовал), ИИН, кем выдано, действует до. Фото и противопоказания — необязательно. Импортированные из Fitbase — с пометкой «Анкета неполная».
- ИИН маскируется в списках (9203••••••45), просмотр анкеты пишется в журнал.
- Фаза хранится в составе абонемента (RollShape может быть завершающей в одном абонементе и активной в другом); на аппарате — только по умолчанию.
- «Пробное занятие» и «Замер InBody» — системные бесплатные услуги, запись без кассы.
- Склад: карточка товара + поставки партиями; цена продажи = розница последней поставки; себестоимость — сначала старые партии.
- Промокод действует на выбранные абонементы/услуги/товары (быстрые кнопки «все акционные», «все с аппаратом X»); со скидкой админа не суммируется. Скидки — только админ.
- Удаление и архив во всех справочниках; удалять только неиспользуемое.
- `profile_complete` пересчитывается при импорте из Fitbase и при сохранении анкеты (исправлено в `9574ebf`).

## Мобильная версия
Задача 34 (04.11.2026):
- `ClientsPage`: список скрывается при открытом клиенте (`clients-list--detail`); кнопка `← Список` в заголовке детали (только ≤640px).
- `ClientForm`: 2-колоночная сетка → 1 колонка на ≤640px (`client-form-grid`).
- `SettingsPage`: sidebar скрывается при выборе раздела (`settings-sidebar--hidden`), кнопка `← Назад` в заголовке контента.

## Ключевые решения (добавлены)
- **«Когда действует» (task 89, 24.11):** `crm_plans` и `crm_client_plans` хранят `allowed_weekdays int[]` (1=пн–7=вс; null = без ограничения), `time_from time`, `time_to time`. При продаже через `crm_checkout` значения копируются в `crm_client_plans` по триггеру. Шаблон (crm_plans) и проданный абонемент (crm_client_plans) хранят их независимо — изменение шаблона не затрагивает уже выданные абонементы. Lib `planRestriction.ts` на клиенте: `formatPlanRestriction` (строка «пн–пт · 08:00–17:00»), `planMatchesSlot` (проверка по дате+слоту). Серверные ошибки PLAN_WRONG_DAY/PLAN_WRONG_TIME для crm_booking_move возвращают реальные дни/время из абонемента.

## Ключевые решения (добавлены task 90)
- **Фаза строки состава (task 90, 24.11):** у КАЖДОЙ строки состава, включая пул Cross, фаза выбирается вручную (Активная / Завершающая). Значения по умолчанию нет — без фазы не сохранить. Автоподстановки по типу аппарата нет. Для Cross-пула — одно поле фазы на весь пул (рядом с «Сеансов в пуле»). В `validateItems` (сервер) и в форме (клиент) обязательная проверка.
- **Дубли аппаратов в составе (task 90, 24.11):** один аппарат не может повторяться ни внутри пула, ни между пулом и обычной строкой. Проверяется и на клиенте (`savePlan`, `SplitDialog`), и на сервере (`validateItems`, `/split`).

## Следующее
- Запрет записи без подписанной анкеты — решить с Сергеем (ТЗ 157, пометка: пока не делать)

## Сделано

### 26.12.2026 · task 236 · конструктор печатных форм

- **`kviz/client/src/lib/sheetModel.ts`**: интерфейс `SheetGroup { s, e, collapsed? }`, поля `rowGroups`/`colGroups` в `SheetModel`.
- **`src/lib/xlsxTemplate.ts`**: `THEME_COLORS` (10 цветов Office), `resolveArgb()` — разрешает theme+tint→ARGB. Используется при чтении шрифта, заливки и рамок xlsx.
- **`src/http/docs.ts`**: `sheetJsonToPrintHtml` — свёрнутые группы (`collapsed: true`) не попадают в HTML вывода (ни строки, ни столбцы).
- **`kviz/client/src/pages/crm/SheetEditor.tsx`**: полный рерайт. Новое: `ColorPicker` (палитра 24 свотча, `// ok-color`), AA/AB-метки колонок (`colLabel`), `formatPainter`, `applyOuterBorder`, группировка строк/колонок (`groupRows/groupCols/toggleRowGroup/toggleColGroup`), `copyRange`/`pasteRange` (TSV + внутренний clipboard), undo/redo 100 шагов, Shift+Arrow выделение, Tab/Enter навигация, `event.code` для Ctrl-shortcuts (русская раскладка), `commitGuard` (нет двойного commit), isRowCollapsed/isColCollapsed, collapse-кнопка «±» в заголовках, `hasUnknownKey`, `warn-soft` фон на неизвестных полях, поиск в Fields Panel.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** DocumentsSection: `savedModelRef`/`savedHtmlRef` (tracking after load/save); `isSheetEmpty()` — проверяет текст И рамки; `checkUnknownKeys()` — набор `{key}` вне `formFields`; `handleBack()` — confirm при несохранённых изменениях; `save()` — guard пустой формы + warn на неизвестных полях; `printSample()` для sheet-форм блокирует на unknown keys, отправляет текущий sheetModel в `POST /docs/sample/:code`.
- **`kviz/client/src/tips/tips.ts`**: 6 подсказок `docs.merge/unmerge/group/fill/format_painter/fields`.

### 26.12.2026 · task 239 · акции, ограничения покупки, промокоды

- **`kviz/client/src/pages/crm/SettingsPage.tsx`**: `PlansSection` — вкладки «Абонементы» / «Акции» (фильтр по `is_promo`); карточки акций показывают бейджи (`only_new`, `only_returning`, `max_per_client`, даты); форма акции автопроставляет `is_promo=true`. Новые поля в форме плана: `max_per_client`, `max_total`, `rebuy_after_refund`, `only_new`, `only_returning`, `sale_from`, `sale_to`. `PromoCodesSection` полностью переписан: 4 режима targets (`all`/`kinds`/`selected`/`except`), выбор категорий, список планов/товаров, аудитория клиентов, даты, дни недели, лимиты. Право `settings.promo_plans` добавлено; nav-пункт «Абонементы» видим при любом из двух прав.
- **`src/core/permissions.ts`**: `settings.promo_plans` в `PERM_CATALOG`, `ACCESS_CATALOG`, `branch_manager` preset.
- **`src/core/promoCode.ts`** (новый): `applyPromoCode()` — shared логика промокодов сервер+сервер.
- **`src/core/promoCode.test.ts`** (новый): 8 тестов, `npm test`.

### 26.12.2026 · task 235 · GET /clients/:id/card — быстрая параллельная загрузка

- `src/http/crm.ts`: новый эндпоинт `GET /kviz/api/crm/clients/:id/card` — параллельно загружает клиента, баланс, абонементы (read-only: состояние вычисляется в памяти без записи в БД), лид и теги. Словарь планов кэшируется 5 мин через `getOrLoad`.
- `src/http/crm.ts` summary: добавлен `.limit(2)` к запросу `inbody_tests` — грузит только 2 последних.
- `kviz/client/src/pages/crm/ClientsPage.tsx`: `loadClient` переведён на `/card`; начальный `useEffect` убрал отдельные запросы plans + lead.
- `src/lib/refCache.ts`: добавлен экспорт `getOrLoad` в импорт crm.ts.

### 26.12.2026 · task 234 · Метки только действующим, Нет абонемента, Реактивация, Есть результат

**`src/core/clientAutoLabels.ts`**:
- Новые хелперы: `GATED_CODES` (12 кодов, которые требуют живого/недавно-закончившегося плана), `computePlanDates(endedAt, hour, months)` — вычисляет `no_plan_from` / `reactivation_from` с учётом UTC+5, `canHaveGatedLabel(state, reactivationFrom, nowIso)`.
- Импорт `getPlanBalances` из `planBalance.ts`; `plan_ending` и `renewal_talk` теперь берут `sessions_left` из `planBalMap` (не из `crm_client_plans.sessions_left`, который null у новых CRM-абонементов).
- `batchAutoLabelsForDay`: Round 1 +10-й запрос `crm_clients_plan_state`; Round 2 +`getPlanBalances` и `body_measurements` +`total_cm`; per-booking: `state/planDates/gated/planBal`; новые метки no_plan/reactivation/has_result; post-filter выбрасывает gated-метки для клиентов без живого/свежезакончившегося плана.
- `batchAutoLabelsToday processChunk`: аналогично — Round B +`crm_clients_plan_state`; Round C +`getPlanBalances` / +`total_cm`; per-client: gating + no_plan/reactivation/has_result; post-filter.
- `refreshLabelCacheFull`: теперь читает клиентов через `fetchAllPages` (ранее лимит 1000 строк).

**`src/core/freeze.ts`**: `applyFreezeEffects`/`applyUnfreezeEffects` — `refreshLabelCacheForClient(clientId, branchId).catch(()=>{})`.

**`src/core/scheduler.ts`**: новый job `client-labels-morning` — ежедневно после 09:00 UTC+5 (`getUTCHours()>=4`) пересчитывает метки всех клиентов всех филиалов через `refreshLabelCacheFull`.

**`src/http/crm.ts`**: `refreshLabelCacheForClient` вызывается после возврата (refund RPC), после смены статуса бронирования (attended/no_show) и после проведения refund-request.

**`src/http/measure.ts`**: после вставки нового замера — `refreshLabelCacheForClient(crmClientId, branchId)`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: `AL_PARAM_DEFS` +no_plan (hour, months) +has_result (kg, cm, mode, base).

**`kviz/client/src/tips/tips.ts`**: +labels.no_plan, labels.reactivation, labels.has_result, labels.params.

**`src/core/clientAutoLabels.test.ts`**: +28 тестов (computePlanDates/canHaveGatedLabel, no_plan/reactivation временны́е границы, has_result режимы any/all/base, renewalFromBalance).

### 26.12.2026 · task 233 · Заморозка всех, передача через RPC, остаток из состава, удержание в возврате

**`src/core/planBalance.ts`** (новый): `getPlanBalances(ids)` — батчевый вызов RPC `crm_plan_balance`, возвращает `Map<planId, {sessions_total, sessions_left, sessions_used, is_unlimited, from_items}>`. Порциями по 200.

**`src/core/freeze.ts`** (новый): `freezeClient(clientId, branchId, opts)` — вызов RPC `crm_client_freeze`; затем тег «Заморожен» (ищет по `%заморо%`, создаёт с ❄️ если нет), комментарий, воронка на этап freeze.stage_id, refreshMainPlan, emitLive. `unfreezeClient` — зеркально. `runFreezeTick()` — `crm_freezes_tick`, обрабатывает started/finished элементы. Переводы ошибок: ALREADY_FROZEN, NO_PLANS_TO_FREEZE, NOT_FROZEN, BAD_DAYS.

**`src/http/crm.ts`**: все `clients/:id/freeze`, `clients/:id/unfreeze`, `client-plans/:id/freeze`, `client-plans/:id/unfreeze` заменены тонкими обёртками над `freezeClient`/`unfreezeClient`. Список клиентов (`getPlanBalances` 6-й параллельный вызов), сводка, `GET /bp/sale/:id/items`, `GET /plans` — все переведены на `getPlanBalances`. Добавлены `POST /refund-requests/preview` и `PATCH /refund-requests/:id/terms`. В create-возврата `calcRefund` исправлен (`!full_refund` guard), читает fee-поля из тела.

**`src/http/bp.ts`**: «Заморозка» → `freezeClient`; «Передача абонемента» → RPC `crm_plan_transfer` с `p_items: [{item_id, sessions}]`, backward-compat для старых карточек с одной строкой; «Возврат» → `getPlanBalances` + fee/extra из cardData.

**`src/core/scheduler.ts`**: добавлен ежечасный `runFreezeTick()`.

**`src/core/permissions.ts`**: добавлен `bp.refund_terms` (edit).

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: статус абонемента — «⏸ На паузе с ДД.ММ», «❄️ до ДД.ММ», «Ждёт: сначала X».

**`kviz/client/src/pages/crm/PlanWindow.tsx`**: плашка заморозки/паузы + кнопка «Сделать основным».

**`kviz/client/src/pages/crm/bp/BpCreateModal.tsx`**: форма передачи — режимы «Весь остаток» / «Частично» с picker по строкам состава (`crm_client_plan_items`); форма возврата — удержание, пересчёт занятий, полный возврат, доп. сумма с направлением, live preview через `/refund-requests/preview`.

**`kviz/client/src/tips/tips.ts`**: добавлены plan.paused, plan.frozen, freeze.all_plans, transfer.items, refund.fee, refund.extra.

### 25.12.2026 · task 231 · Состав абонемента: delete-first, time_to включительно, reload, xlsx без чертежей

**`src/http/crm.ts`**:
- `PATCH /plans/:id`: сохранение состава теперь сначала удаляет старые строки, потом вставляет новые (было наоборот → ошибка `duplicate key crm_plan_items_plan_id_device_type_code_key`). При ошибке вставки старые строки восстанавливаются.
- `GET /suggest-slots`: `t + step <= rEnd` → `t <= rEnd` (граничный слот включается в подсказки).

**`kviz/client/src/lib/planRestriction.ts`**: `slot >= tt` → `slot > tt` (time_to — последний допустимый слот включительно).

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: после смены основного абонемента (`setMainPlan`) добавлен вызов `reloadPlans()` — список абонементов обновляется без перезагрузки страницы.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: рядом с полем `time_to` подпись «Последняя запись в HH:MM», поле обёрнуто в `<Tip id="plans.time_to">`.

**`src/lib/xlsxTemplate.ts`** и **`src/http/docs.ts`**:
- `stripDrawingsFromBuffer(buf)` через jszip: удаляет `xl/drawings`, `xl/media`, чистит `.rels` и worksheet XML от drawingML-ссылок.
- `loadXlsx(wb, buf)`: попытка штатной загрузки → при ошибке strip + повтор + предупреждение «В файле удалены чертежи/изображения (1С-формат)».
- `xlsxToSheetJson` возвращает `{model, warning?}` (было просто `model`); оба вызывающих места в `docs.ts` обновлены.
- Добавлен `jszip` в `package.json` dependencies.

### 25.12.2026 · task 231 · SheetEditor: stopPropagation в редакторе ячейки
**`kviz/client/src/pages/crm/SheetEditor.tsx`**: `handleEditKey` первым вызовом делает `e.stopPropagation()` — клавиши в поле ячейки не перехватываются родительской таблицей. Текст в редактируемой ячейке всегда `color:'#000'`.

### 25.12.2026 · task 221 · Документы: effectiveKind, единая загрузка docx/xlsx
`src/http/docs.ts`: `effectiveKind(code, rec)` — вид формы из сохранённого шаблона (sheet_json/html), иначе KIND_META; заменил прямое чтение KIND_META во всех маршрутах. `detectOfficeType(buf)` — magic bytes OLE2/ZIP+word//xl/. Единый `POST /import` возвращает `{kind, fields_found, fields_missing, fields_unknown, warnings}`; предупреждение при смене вида и для РКО/ПКО с docx. `SettingsPage.tsx`: одна кнопка «Загрузить файл» (.docx/.xlsx), расширенный импорт-результат.

### 25.12.2026 · task 217.0 · убрана подпись «Метки на ЧЧ:ММ» в Клиентах
`kviz/client/src/pages/crm/ClientsPage.tsx`: удалён `<div flexDirection=column>` вокруг фильтра «Все метки» и подпись со временем пересчёта. Фильтр теперь в одну линию с остальными.

### 24.12.2026 · task 219 · быстрый список клиентов и фильтры
- **`src/http/crm.ts`:** `checkSql219()` — ленивая проверка таблицы `crm_client_label_cache`. GET `/clients`: если SQL-219 выполнен, вызывает `supabase.rpc('crm_clients_list', {...})` с полным набором фильтров и сортировок; маппит результат в прежний формат (`sessions_summary`, `auto_labels` из `label_codes` + кэш дефов). Fallback — старый двухпутевый код. Экспорт `/clients/export` тоже использует RPC страницами по 200. Поиск по телефону: порог 4 цифры вместо 7. `filterFrozen` добавлен в DB-sort путь. После чекаута — `refreshLabelCacheForClient`.
- **`src/core/clientAutoLabels.ts`:** удалён `BRANCH_ID` (брони считаются по всем филиалам); `loadDefs` кэшируется в памяти, `invalidateDefsCache()` вызывается при сохранении настроек меток. `batchAutoLabelsToday` принимает `branchId?` третьим аргументом для `crm_settings`. Новые экспорты: `invalidateDefsCache`, `loadAutoLabelDefs`, `maybeRefreshLabelCache`, `refreshLabelCacheForClient`, `refreshLabelCacheFull` — полный пересчёт кэша под `acquireLock('label_cache_full')`, `emitLive` не чаще раза в 30 сек.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`:** AbortController — старый запрос отменяется при новом. IndexedDB-кэш (`dcGet`/`dcSet`): показывает прежние данные с полосой «Обновляю», сохраняет ответ. `useLive` throttled до 3 сек и только при `visibilityState='visible'`. Одна загрузка: ждёт `tsLoaded` (настройки таблицы). Блок ошибки с кнопкой «Повторить». `rgba(2,189,182,0.06/.08)` → `var(--row-hover)` / `var(--bar-active-bg)`. Экспорт передаёт все текущие фильтры. «Метки на ЧЧ:ММ» рядом с фильтром меток.

### 24.12.2026 · task 209 · право на метки клиента расширено до schedule.book
- **`src/http/crm.ts`**: `/clients/:id/tags` POST и DELETE — добавлен `can(session, 'schedule.book', 'edit')` как альтернатива `clients.edit`; добавлен `emitLive({ topic: 'schedule' })` после успешного изменения.

### 24.12.2026 · task 211 · загрузка своих xlsx и docx в документах
- **`src/http/docs.ts`:** `multer` и `mammoth` подключены. `POST /import-xlsx` теперь принимает `multipart/form-data` с полем `file`; без файла — восстанавливает из `XLSX_FALLBACK` (прежнее поведение). Валидация: только `.xlsx`, не `.xls`, до 2 МБ, пустой буфер → 400. `POST /:code/import-docx` — новый маршрут: принимает `.docx` через multer, конвертирует через `mammoth.convertToHtml` с inline data-URI изображениями, зачищает `<script>`/`<link>`/внешние `src`, применяет `fixSplitVars()` для сборки `{{var}}`, которые Word разбивает на XML-runs.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** `DocumentsSection`: два скрытых `<input type="file">` с `ref`; кнопка «Загрузить xlsx» (только sheet) → выбор файла → `uploadXlsx()`; кнопка «Вернуть исходный бланк» → прежнее поведение `importFromXlsx(code, withConfirm)`; кнопка «Загрузить Word» (только html) → `uploadDocx()`. После загрузки DOCX — предупреждение об неизвестных переменных (`unknownVars` state). `restoreVersion` обёрнут в `<Tip id="settings.docs.restore-version">`.
- **`kviz/client/src/tips/tips.ts`:** `settings.docs.import-xlsx`, `settings.docs.import-docx`, `settings.docs.restore-version`.
- Пакет `mammoth@1.13.1` установлен (нет `@types/mammoth` — не нужен, типы встроены).

### 24.12.2026 · task 206 · безопасное удаление абонемента, upsert plan_branches
- **`src/http/crm.ts`:** `DELETE /plans/:id` — перед удалением проверяет `crm_client_plans`, `crm_sale_items`, `crm_bookings`; если хоть одна запись — возвращает 409 с предложением архивировать. Удаляет только `crm_promo_targets`, затем `crm_plans` (cascade). Нет деструктивного delete plan_items до проверки.
- **`src/http/crm.ts`:** `PATCH /plans/:id` — upsert `crm_plan_branches` по `onConflict: 'plan_id,branch_id'` (колонки `id` нет).
- **`kviz/client/src/pages/crm/SettingsPage.tsx`:** `doDelete` обрабатывает 409 → ConfirmModal с `label='В архив'`; Tip вокруг кнопки «Удалить».

### 24.12.2026 · task 203 · правки формы абонемента, метки по абонементу

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (PlansSection):
- Фаза теперь показывается и для безлимитных позиций (убрано условие `!is_unlimited`); при загрузке безлимита без фазы подставляется `defaultPhaseForType(code)` или `'active'`. Tip: `settings.plan.unlimited_phase`.
- Ошибка отображается дважды: вверху формы и рядом с кнопкой «Сохранить».
- Загрузка защищена `try/finally { setLoading(false) }` — не зависает при сетевой ошибке.
- Чекбокс «Активен» скрыт когда `allBranches.length > 1` (используются переопределения по филиалам).
- После `apply_to_sold`: тост с числом обновлённых абонементов (возвращает сервер).

**`src/http/crm.ts`** (PATCH `/kviz/api/crm/plans/:id`):
- Валидация состава (`validateItems`) перенесена до обновления плана и веток.
- Порядок items: сначала `insert` новых строк, затем `delete` старых по id; при сбое delete — откат новых с понятной ошибкой.
- `apply_to_sold` возвращает `apply_to_sold_count` в ответе.

**`src/core/clientAutoLabels.ts`**:
- `plan_ended`: null `sessions_left` (безлимит) не считается «0 сеансов» — метка не ставится при наличии безлимитного плана; исправлено в обоих режимах (per-booking и today).
- `renewal_talk`: null `sessions_left` → метки нет (безлимит). Today-режим: выбирается основной абонемент (`crm_clients.main_client_plan_id`), иначе первый активный.
- `partial_paid` (новая): активный/замороженный план с `sale_id` у которого `debt_amount > 0`; ставится вместо `debt`; `debt` показывается только если нет связанного плана. Добавлено в оба режима.
- Удалены `BRANCH_ID` фильтры из today-режима (многофилиальность: все филиалы).

**`src/core/clientAutoLabels.test.ts`**: unit-тесты на условия `plan_ended` / `renewal_talk` / `partial_paid` (9 тестов).

**`kviz/client/src/tips/tips.ts`**: добавлены `settings.plan.unlimited_phase`, `labels.partial_paid`.

**`package.json`**: `src/core/clientAutoLabels.test.ts` добавлен в `npm test`.

### 23.12.2026 · task 194 · Кнопка «Возврат» и заявление на возврат в карточке клиента

**`kviz/client/src/pages/crm/ClientsPage.tsx`:**
- `ClientPopup`: добавлен `RefundStatementModal` и кнопка «📄 Возврат» в шапке (право `kassa.refund_statement` edit, только свой филиал).
- `RefundStatementModal`: чекбоксы абонементов (active/closed), кнопка «Все», поля дата/причина/сумма (опционально)/способ возврата; POST `/kviz/api/crm/refund-statement/print` → iframe.srcdoc → print(). Подсказки: `kassa.refund-statement`, `.print`, `.all`.

### 22.12.2026 · task 180 · Настройки абонементов: «Применить к проданным»

**`kviz/client/src/pages/crm/SettingsPage.tsx` `PlansSection`:** добавлен state `applyToSold` (bool); чекбокс «Применить к проданным абонементам» появляется только при редактировании (не создании) плана, рядом с настройками дней/часов; при сохранении PATCH к `/kviz/api/crm/plans/:id` добавляет `apply_to_sold: true`. Сервер (`src/http/crm.ts`) при `apply_to_sold=true` обновляет `allowed_weekdays/time_from/time_to` во всех `crm_client_plans` с `source='crm'` и `status IN (active, not_activated, frozen)`.

### 22.12.2026 · ТЗ 168.1 · Печатные формы: починка вёрстки, редактор таблиц (sheet_json), WYSIWYG для HTML-форм

**`src/lib/xlsxTemplate.ts`** (полная переработка):
- `cellText()` — извлекает текст ячейки ExcelJS с учётом richText, формул, Date, гиперссылок.
- Ширина колонок: `× 7 + 5` (было `× 7`).
- `xlsxToSheetJson(buffer)` — читает первый лист XLSX, строит `SheetModel` (ячейки, слияния, ширины/высоты, форматирование, pageSetup).
- Экспортированы типы `SheetCell`, `SheetMerge`, `SheetPageSetup`, `SheetModel`.

**`src/http/docs.ts`**:
- `sheetJsonToPrintHtml(sheet, vars)` — рендерит SheetModel в HTML-таблицу (table-layout:fixed, colgroup, бордюры слияний).
- `renderDoc()` — приоритет рендера: `sheet_json` → DB html-переопределение → файл `templates/docs/` → xlsx-fallback.
- `GET /templates/:code` — возвращает `sheet_json`.
- `PUT /templates/:code` — принимает `{sheet_json}` или `{html}`.
- `POST /templates/:code/import-xlsx` — импортирует xlsx-файл, возвращает SheetModel.
- `POST /sample/:code` — принимает `{sheet_json}` для превью без сохранения.
- Версионирование: при наличии `sheet_json` в записи сохраняет JSON-строку в колонку `html` версии (graceful fallback).

**`kviz/client/src/lib/sheetModel.ts`** — новый файл, зеркало серверных типов + утилиты (`emptySheet`, `buildCoveredSet`, `findMerge`, `mergeTopLeft`, `cloneSheet`).

**`kviz/client/src/pages/crm/SheetEditor.tsx`** — новый компонент (`React.lazy`-совместимый, default export):
- Excel-подобный редактор таблицы: выделение диапазона, inline-редактирование, Ctrl+Z/Y (история), Ctrl+C/X/V, merge/unmerge, insert/delete row/col.
- Форматирование ячеек: жирный, курсив, подчёркивание, размер, цвет текста/фона, выравнивание, перенос текста.
- Изменение ширины колонок и высоты строк мышью.
- Правая панель полей (`{var}`): клик вставляет переменную в выделенную ячейку.
- Настройки страницы (ориентация, поля).

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`DocumentsSection`):
- Lazy-import `SheetEditor` через `React.lazy()` + `<Suspense>`.
- `kind='sheet'` → редактор таблиц с кнопкой «Загрузить из xlsx».
- `kind='html'` → `HtmlEditor` с ContentEditable WYSIWYG (Visual/Code-вкладки, тулбар).
- `HtmlEditor`: `{{var}}` защищены как non-editable chip-спаны; вставка переменных кнопкой.
- Дебаунс-превью: POST /sample с `{sheet_json}` или `{html}`.

**`kviz/client/src/tips/tips.ts`**: 4 новые подсказки `settings.docs.sheet.*`.

**Не использован FortuneSheet** — выбран кастомный редактор, чтобы не тащить тяжёлую зависимость.

### 21.12.2026 · ТЗ 176 · Город и контакты филиала; общие абонементы по филиалам

**`kviz/client/src/pages/crm/SettingsPage.tsx`:**
- `BranchSection`: поле «Город» заменено на выпадающий список `crm_cities`; отдельный стейт `cityId`; при сохранении `city_id` → `city` из названия; добавлен блок «Контакты» с CRUD (`kind·value·label·is_primary·sort`), вызовы `/kviz/api/branches/:id/contacts`.
- `BranchesSection`: мастер нового филиала использует `city_id` из выпадающего списка.
- `PlansSection`: новый тип `BranchOverride`; стейт `allBranches`+`branchOverrides`; при открытии формы инициализируется из `plan.branches`; блок «Филиалы» в форме (чекбокс + перекрытие цены для каждого филиала); `body.branches` включается в PATCH.

**`src/http/crm.ts`:**
- `GET /kviz/api/crm/plans` (SQL-176 путь): после основной выборки по ветке загружаются все `crm_plan_branches` для полученных plan_id; каждый план обогащается `branches: [{branch_id, is_active, price}]`.
- `PATCH /kviz/api/crm/plans/:id` (SQL-176 путь): обработка `body.branches` — bulk-upsert в `crm_plan_branches` по `plan_id+branch_id`.

**`src/http/docs.ts`:** переменные `{branch_phone}`, `{branch_whatsapp}`, `{branch_instagram}`, `{branch_contacts}` берутся из `crm_branch_contacts` (основной контакт типа); sampleVars дополнены.

**Требует SQL-176** (crm_branches.city_id, crm_branch_contacts, crm_plan_branches — уже выполнен Сергеем).

### 19.12.2026 · ТЗ 168 · Единый рендер docs.ts — 14 форм, редактор «Документы», renderDoc()

**`src/http/docs.ts`** (полная переработка): `renderDoc(code, vars)` — загружает HTML-переопределение из `crm_doc_templates`, fallback на `templates/docs/<code>.html`, для sheet-форм (`rko|pko|refund_receipt|refund_buyer`) — fallback `fillXlsxTemplate`+`xlsxToPrintHtml`; `isFullDoc(html)` избегает двойной обёртки. 14 кодов форм с `CODE_META`/`KIND_META`/`GROUP_META`/`FILE_MAP`. Новые эндпоинты: `GET /kviz/api/docs/fields/:code` (переменные формы), `POST /kviz/api/docs/render/:code` (рендер без id документа, для absence_act/explanatory). Аудит в `crm_audit_log`. Гард 503 при отсутствии `crm_doc_templates`.

**`kviz/client/src/pages/crm/SettingsPage.tsx` (DocumentsSection):** список 14 форм сгруппирован по 4 группам; значки вида «Таблица»/«Текст»; переменные загружаются из `/docs/fields/:code` вместо статического массива `DOC_VARS`; интерфейс `DocTpl` расширен полями `kind`/`group`.

**Новые HTML-шаблоны:** `templates/docs/z_report.html`, `refund_statement.html`, `writeoff_act.html`, `transfer.html`, `absence_act.html`, `explanatory.html`, `stock.html`.

**Нужен SQL-168:** таблицы `crm_doc_templates` и `crm_doc_template_versions` (Сергей выполняет на проде).

### 18.12.2026 · ТЗ 167 · Мультифилиальность — части 4-8

**`kviz/client/src/pages/crm/ClientsPage.tsx`:**
- Колонка «Филиал» (key: `branch`, width 90, hideable).
- `showAllBranches` state + переключатель (только при праве `crm.clients_other_branches` или admin); `all_branches=1` в `load`/`loadMore`.
- `activeBranchId` state из `GET /me`; передаётся в `ClientPopup`.
- `ClientPopup`: prop `activeBranchId?`; вычисляет `isOtherBranch`; баннер «Клиент другого филиала — просмотр без редактирования»; кнопка «Редактировать» скрыта при `isOtherBranch`.

**`src/http/crm.ts`:**
- `GET /crm/clients`: при `all_branches=1` не фильтрует по `branch_id`; возвращает `branch_name` из `crm_branches`; `branchNameMap` строится один раз из лукапа.
- `createCrmClient` при дубле из другого филиала → `{ok:false, client_branch_id, client_branch_name}`.
- `GET /crm/payment-methods`: кэш `payment-methods:{branchId}` (branch-scoped), fallback если SQL-167-B не выполнен.
- Инвалидация через `cacheInvalidatePrefix('payment-methods:')` во всех мутационных endpoint'ах.

**`src/http/kviz.ts`:**
- `GET /kviz/api/branches` — список филиалов (требует `settings.branches`).
- `PATCH /kviz/api/branches/:id` — активировать/деактивировать, менять реквизиты.
- `POST /kviz/api/branches/wizard` — идемпотентный мастер: создаёт `crm_branches`, 4 склада (`{code}_0090/0092/0097/0900`), копирует способы оплаты/планы/настройки, создаёт org-дерево (branch + Консультанты/Тренеры/Тех.персонал), вызывает `invalidateOrgCache()`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`:**
- Новый тип Section: `'branches'`.
- `BranchesSection` перед `NAV_GROUPS_DEF`: таблица филиалов, тогл активности, модальное окно «Новый филиал» с формой мастера.
- Запись в группе `studio`: `{id:'branches', label:'Филиалы (сеть)', Icon:Building2, permKey:'settings.branches'}`.

**`src/http/staff.ts`:**
- `GET /api/staff` дополнительно загружает `app_user_branches` для всех сотрудников → поле `branch_ids: string[]` в ответе.

**`kviz/client/src/pages/crm/StaffPage.tsx`:**
- `StaffMember.branch_ids: string[]`.
- `StaffDetail`: `branchIds`, `memberAllBranches` state; `availBranches` из `GET /branches` (только admin); блок «Доступ к филиалам» с чекбоксами и «Все филиалы»; `saveBranchAccess()` PATCH `{branch_ids, all_branches}`.

**`src/http/metrics.ts`:**
- `GET /kviz/api/metrics/branch-compare?from=&to=` — агрегирует по активным `crm_branches`: выручка/продажи/новые клиенты/возвраты/посещения. Требует `reports.branch_compare` или admin.

**`kviz/client/src/pages/reports/ReportsPage.tsx`:**
- Тип `Section` += `'branch-compare'`.
- Новая колонка `'Сеть'` в `REPORT_COLUMNS` с разделом «Сравнение филиалов» (`permKey: 'reports.branch_compare'`).
- `BranchCompareSection` с датами, таблицей и кнопкой Excel.

**Нужен SQL-167 и SQL-167-B на проде** для полной работы branch_id в таблицах.

### 17.12.2026 · ТЗ 159 · Рост в карточке клиента; конфликт пола из QR InBody

- **`src/http/crm.ts`**: `GET /clients/:id/summary` возвращает `height_cm`, `gender_conflict` (когда пол QR-теста ≠ пол карточки и не в `gender_qr_ignored`); `PATCH /clients/:id` принимает `height_cm` (проверка 100–230); новый `POST /clients/:id/gender-from-inbody {accept,qr_gender}` — accept=true обновляет `gender` + audit, accept=false обновляет `gender_qr_ignored`.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**: поле «Рост, см» в форме клиента (number 100–230). Баннер конфликта пола — жёлтый блок над секцией «Подробнее», кнопки «Принять QR» / «Оставить». Возраст из последнего InBody показывается (≈N лет, по InBody) если нет birth_date. Рост в «Подробнее»: `client.height_cm` или fallback серым «по InBody».

### 17.12.2026 · ТЗ 158.2 · Фильтр автометок — чанкинг; шарики ДР — новый компонент

**`src/core/clientAutoLabels.ts`:** `batchAutoLabelsToday` полностью переписан — чанки по 100 ID, 4 параллельных чанка, `fetchAllPages` для `crm_bookings.attended` и `crm_visit_history` внутри каждого чанка. Ошибки DB теперь бросают исключение (500) вместо молчаливого возврата пустых результатов. Добавлены хелперы `chunkArray<T>` и `fetchAllPages<T>` (общие для `batchAutoLabelsForDay`). Это устраняет баг фильтра автометок — ранее PostgREST обрывал `.in()` запросы с ~1000 UUID из-за превышения длины URL.

**`kviz/client/src/components/BirthdayBalloons.tsx`:** новый общий компонент. `seededRng(seed)` — FNV-1a + xorshift32 для детерминированного PRNG из client_id. 6–9 шариков 14–28px, rot ±15°, 3 цвета (пастельный ±12% от stage_bg), строчка, блик. Смещение вправо. `opacity: 0.55, zIndex: 0, pointerEvents: none`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`:** `load/loadMore` теперь проверяют `!r.ok` → `toast.error`. Шарики ДР — переведены на `BirthdayBalloons`.

### 17.12.2026 · ТЗ 158.1 · Хотфикс: фильтр меток из справочника, ДР в авто-метках

**`src/core/clientAutoLabels.ts`:** вынесена `isBirthdayWindow(birthISO, daysBefore, daysAfter, todayISO)` — year-wrap, 29.02→28.02 в невисокосные годы. `batchAutoLabelsToday` использует её. `batchAutoLabelsForDay` добавлен query `crm_clients(id,birth_date)` в Round 1 → `birthDateByClient` map → расчёт метки `birthday` по `b.booking_date`.

**`src/http/crm.ts`:** `GET /clients/auto-labels` теперь загружает `crm_clients(id,profile_complete,birth_date)` для запрошенных IDs и передаёт `extrasMap` в `batchAutoLabelsToday` (раньше extras не передавались — ДР и профиль не считались).

**`kviz/client/src/pages/crm/ClientsPage.tsx`:** интерфейс `AutoLabelDef`; `allAutoLabels` state; на mount загружает `/crm/client-auto-labels` (фильтрует `is_active`, сортирует по `sort`); выпадающий список «Метки» заменён с хардкода на динамический. Попап клиента: `hasBirthdayLabel` из `summary.auto_labels`; блок ФИО+телефон обёрнут в `position:relative`, balloon overlay через CSS `maskImage` + `--primary`-цвет.

### 17.12.2026 · ТЗ 158 · Автометка birthday — окно дней; фильтр меток в списке клиентов

**`src/core/clientAutoLabels.ts`:** день рождения теперь проверяет окно [ДР−days_before; ДР+days_after] вместо точного совпадения дня. По умолчанию 5 до + 5 после. Перебирает [год−1, год, год+1] для корректного year-wrap. 29 февраля нормализуется до 28 февраля в невисокосных годах.

**`kviz/client/src/pages/crm/SettingsPage.tsx`:** `AUTO_LABEL_PARAM_LABELS` — добавлена запись `birthday: { days_before, days_after }`. `ClassesSection` — удалено поле «Срок переноса без права», обновлены подписи («списывает сеанс»).

**Баг `crm.ts` — фильтр меток не работал:** `filterTagId` и `filterAutoLabel` вынесены перед условием вхождения в «all-scan path» и добавлены в него; теперь фильтр работает при любом порядке сортировки.

### 17.12.2026 · ТЗ 157 · Анкета, договоры, Настройки → Документы

**Сервер (`src/http/docs.ts`, новый файл):** роутер `buildDocsRouter()` — CRUD шаблонов (`crm_doc_templates`, `crm_doc_template_versions`), рендер (`/render/:code`), квитанция (`/render/receipt?sale_id=`), превью (`/sample/:code` GET/POST). Переменные собирает `buildVars()`: загружает `crm_branches`, `crm_clients`, `crm_sales`, `crm_plans`, `crm_installments`. Смонтирован в `mountKvizRoutes`.

**Шаблон `templates/docs/dogovor.html`:** заменены хардкод в обоих экземплярах: адрес → `{{branch_address}}`, часы → `{{branch_hours}}`, БИН → `{{contract_legal_bin}}`, строки таблицы дат/пакета → `{{contract_plans_table}}` + итог `{{contract_price}}`.

**`src/core/permissions.ts`:** добавлено право `clients.anketa` («Отметить анкету»).

**`src/http/crm.ts`:** `work_hours` добавлен в разрешённые поля PATCH филиала; добавлены `POST /kviz/api/crm/clients/:id/anketa` и `DELETE` — сохранение/снятие статуса подписания анкеты, загрузка скана в bucket `bp-files`.

**`src/http/cash.ts`:** в ответ `/reports/sales` добавлены поля `client_id`, `pay_mode`, `has_plan`, `sale_id` для каждой операции.

**`ClientsPage.tsx`:** колонка «Анкета» → «Профиль»; `ClientFull` расширен полями `anketa_signed_at/by/scan_path`; кнопка «Анкета» (печать), статус подписания зелёным/серым, кнопки «Отметить подписанной» и «Снять отметку» с модалкой; скрытый iframe для печати.

**`KassaPage.tsx`:** `onDone` расширен параметрами `saleId/clientId/hasPlan/payMode`; в экране «done» добавлена кнопка «Договор» (contract / contract_partial по pay_mode); отдельный iframe.

**`ReportsPage.tsx`:** `SalesOp` расширен полями для печати; в таблице Продаж — колонка «Печать» с кнопками «Квитанция» и «Договор»; общий `salesPrintRef` iframe.

**`SettingsPage.tsx`:** `Section` += `'docs'`; `FileText` из lucide-react; `useBreakpoint` import; `docs` в группе «Студия» с `permKey: 'settings.docs'`; синонимы поиска; `DocumentsSection` — список шаблонов, редактор textarea + live preview iframe (debounce 300ms, POST sample), чипы переменных, история версий, откат, сброс к исходнику; `work_hours` в BranchSection (поле + сохранение).

### 17.12.2026 · ТЗ 156.1 · Хотфикс WarehousesSection — URL, {ok,data}, Назначение, Остаток шт.

**`SettingsPage.tsx` `WarehousesSection`**: исправлены 4 URL (`/api/` → `/kviz/api/`); обработка ответа через `{ok, data}` (вместо `Array.isArray(r)` и `r?.error`); убрана колонка «Сорт.» из таблицы; «Тип» → «Назначение»; добавлена «Остаток, шт.» из `stock_qty`. Тип `WhRow` расширен полем `stock_qty?: number`.

**`src/http/sklad.ts` GET /kviz/api/sklad/warehouses**: добавлен `canDo(session, 'settings.sklad_warehouses', 'view')` в проверку доступа; добавлен `stock_qty` в ответ (сумма `crm_product_supplies.remaining > 0` по `warehouse_id`).

### 16.12.2026 · ТЗ 156 · Настройки → Склады (WarehousesSection)

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: новый раздел `WarehousesSection` в группе «Продажи». Таблица складов с колонками Название / Вид / Код (только admin) / Порядок; кнопка «Добавить», редактирование в модалке (name, kind из `WH_KIND_LABELS`, code (admin), sort), удаление с `showConfirm`. API: `POST/PATCH/DELETE /api/sklad/warehouses`. Право `settings.sklad_warehouses` (view/create/edit/delete). `WhRow` тип локально в компоненте.

### 11.12.2026 · task 140.2.1 · Хотфикс: loadClient в карточке клиента

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: `loadClient` вынесена в `const loadClient = useCallback(...)` на уровень компонента — `setMainPlan()` вызывал `loadClient()` которая была локальной внутри `useEffect` и недоступна снаружи. Vite не проверяет типы при сборке → ошибка проходила build.

### 11.12.2026 · task 139.2.1 · Хотфикс: карточка клиента не открывалась

**Причина:** в task 137 добавлен второй маршрут `GET /kviz/api/crm/clients/:id/plans` (~стр. 1984 crm.ts), который перехватывал все запросы раньше основного (~стр. 2559). Основной маршрут с `crm_client_plan_items(*)` не вызывался → `cp.crm_client_plan_items` = undefined → `TypeError: Cannot read properties of undefined (reading 'length')`.

**`src/http/crm.ts`**: удалён дублирующий короткий маршрут (строки ~1984–1995). Остался один полный маршрут с `crm_client_plan_items(*)`, автоактивацией и переводом в expired.

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: `crm_client_plan_items` сделано опциональным (`?`); все пять обращений `.length`/`.map` защищены через `?? []`.

**`kviz/client/src/pages/crm/bp/BpCreateModal.tsx`**: `ClientPlan` расширен (`status`, `plan`); после загрузки планов — фильтр на клиенте `status in ['active','not_activated','frozen']`; имя в выпадашке: `p.plan?.name ?? p.name ?? '—'`.

**`src/http/bp.ts`**: убран `transferred_to_plan_id: 'pending'` из первого update (uuid-поле нельзя писать строку); `transferred_to_plan_id` выставляется после создания нового плана.

### 10.12.2026 · task 140 · Настройки → Отделы

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: добавлена `DepartmentsSection` — раздел «Отделы» в группе «Команда» с правом `settings.departments`. Карточки 9 отделов с редактированием (name, short_name, руководитель). Только для admin: таблица сетки должность↔отдел (`GET /api/departments/grid`, `PUT /api/departments/grid`). Добавлены `S.input`, `S.select`, `S.btn`, `S.btnPrimary`, `S.btnSecondary`, `S.err` в глобальный `S`.

### 10.12.2026 · task 139 · Реквизиты руководителя и бухгалтера в карточке филиала

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`BranchSection`): добавлены поля «Руководитель (ФИО для документов)» (`director_name`) и «Главный бухгалтер (ФИО)» (`chief_accountant_name`) в форму Настройки → Филиал. Оба поля nullable, включены в allowed-список `PUT /crm/branch`.

**`src/http/crm.ts`** (`PUT /kviz/api/crm/branch`): `director_name` и `chief_accountant_name` добавлены в `allowed`.

### 03.12.2026 · 04e0b2f · task 125 · Заморозка на уровне клиента; бейдж «⏸ Пауза» в PlanWindow

**`src/http/crm.ts`**:
- `POST /kviz/api/crm/clients/:id/freeze` — принимает `{days, reason}`; замораживает все активные планы клиента через RPC `crm_plan_freeze`, обновляет `crm_clients.freeze_until`, добавляет комментарий, переносит лид в «Заморожен» (сохраняет `frozen_prev_funnel_id/stage_id`), ставит метку ❄️, пишет `crm_audit_log`, вызывает `runAutomation`.
- `POST /kviz/api/crm/clients/:id/unfreeze` — разбраживает все frozen-планы через `crm_plan_unfreeze`, очищает `freeze_until`, восстанавливает лид из `frozen_prev_stage_id`, снимает метку ❄️, пишет аудит.
- `runCrmLifecycle`: новый блок авторазморозки — ищет клиентов с `freeze_until ≤ today`, вызывает unfreeze для каждого; возвращает счётчик `unfrozen`.
- Поиск метки ❄️: `is_active=true AND is_archived=false`.
- Ошибки `crm_plan_freeze` RPC логируются в консоль и возвращают понятный текст (не скрытый generic-текст).

**`kviz/client/src/pages/crm/PlanWindow.tsx`**: интерфейс `CPlan` дополнен `paused_by_main?: boolean`; бейдж «⏸ Пауза» (жёлтый) в строке статуса если `paused_by_main=true`. Кнопки заморозки плана убраны (остался только «Распределить» для needs_split).

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: интерфейс `ClientFull` дополнен `freeze_until: string | null`; в заголовке левой колонки — статус «❄ Заморожен до ДД.ММ» + кнопка «Разморозить» (если `freeze_until`) или кнопка «❄ Заморозить» (если есть активные планы). Компоненты `ClientFreezeDialog` и `ClientUnfreezeDialog` заменили старые `FreezeDialog`/`UnfreezeDialog`.

⚠️ **Нужен SQL**: `ALTER TABLE crm_clients ADD COLUMN IF NOT EXISTS freeze_until date;`

### 03.12.2026 · 0b7ba97+bcf7ced+56dfe39+64aaf80 · task 120.1: метки v2, основной абонемент, заморозка, Настройки→Метки

**`src/http/crm.ts`**:
- `GET /client-auto-labels` и `GET /client-tags` теперь фильтруют `is_archived=false` (ранее показывались все, включая старые метки).
- `POST/PATCH /client-tags` принимают `emoji`, `description`, `appear_text`, `disappear_text`; убраны `color`, `short_name`, `card_style`, `only_dietitian`.
- `GET /crm/clients` — новый параметр `filter_frozen`: фильтрует клиентов у которых есть хотя бы один замороженный план.
- `PATCH /crm/clients/:id/main-plan` — устанавливает `main_client_plan_id` на клиенте.
- `GET/PUT /crm/settings/automation` — добавлен ключ `freeze_stage_id` (куда переносить замороженных клиентов в воронке).
- `runCrmLifecycle` расширен: пауза вторичных активных планов при наличии главного, пропуск паузированных при истечении, снятие паузы со сдвигом дат при истечении главного.

**`src/core/clientAutoLabels.ts`**: `AutoLabelResult`, `LabelDef` расширены полями `appear_text`, `disappear_text`, `params`; запрос включает эти поля.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`LabelsSection` полная переработка):
- Два блока: «Автоматические» (7 меток, expandable rows, параметры по `AL_PARAM_DEFS`) и «Ручные» (создание emoji+name+description, inline edit, «В архив»).
- Убраны поля: аббр., цвет-точка, стиль карточки, только диетолог.

**`kviz/client/src/pages/crm/ClientsPage.tsx`**:
- `ClientFull` + `main_client_plan_id`; функция `setMainPlan()`; badge «Основной» и кнопка «Сделать основным» у планов (только когда >1 активных).
- Фильтр `filterFrozen` → чекбокс «❄️ Заморожен» в FilterBar.
- `filterLabel` обновлён под новые коды меток.

**`kviz/client/src/pages/crm/settings/AutomationSettings.tsx`**: поле `freeze_stage_id` в настройках (выпадающий список воронок/этапов).

**SQL** (выполнен Сергеем): `crm_client_auto_labels` + `appear_text`, `disappear_text`; `crm_client_tags` + `appear_text`, `disappear_text`.

### 01.12.2026 · task 119 · Флаг fitbase.disabled, зеркало продаж, импорт клиентов, остатки позиций, lifecycle пагинация

**`src/core/featureFlags.ts`** — файл переписан: добавлена `isFitbaseDisabled()` (Supabase → `crm_settings` ключ `fitbase.disabled`, кэш 60 с) и `invalidateFbDisabledCache()` для инвалидации при смене флага.

**`src/jobs/fitbaseSalesMirror.ts`** (новый) — `mirrorFitbaseOpsToCrm()`: берёт из `fitbase_operations` заказы, которых ещё нет в `crm_sales.fitbase_order_id`, и возвраты без `fitbase_step_id` в `crm_refunds`; создаёт продажи/возвраты с той же структурой, что история-импорт; использует `acquireLock`, пишет в `job_runs`.

**`src/jobs/fitbaseHistoryImport.ts`** — два фикса:
- Кассир/менеджер: `created_by_user.full_name ?? created_by_user.name` (был только `.name` → 515 продаж 0 ₸); то же для менеджера.
- Существующая продажа при повторном импорте: теперь обновляет `subtotal`, `total`, `cashier`, `manager`, `paid_at` заголовка (`crm_sales`).
- `plan_id` при upsert не затирается нулём (проверяется существующая запись, `effectivePlanId = matched?.id ?? existingPlan?.plan_id ?? null`).
- `needs_split = true` не выставляется, если у абонемента уже есть позиции.
- После upsert плана — если одна не-безлимитная позиция, обновляется её `sessions_left`.
- Контракты 560/561: `payment_date` пустой → берётся `begin_date`.

**`src/http/crm.ts`** — новые эндпоинты и изменения:
- `GET /kviz/api/crm/settings/fitbase-status` — возвращает `{disabled, disabled_at, disabled_by}`.
- `POST /kviz/api/crm/settings/fitbase-disable` — право `settings.fb_sync`, пишет в `crm_settings` + `crm_audit_log`, инвалидирует кэш.
- `POST /kviz/api/crm/settings/fitbase-enable` — с `confirm: true`, те же права.
- `POST /kviz/api/crm/fb-sync/sales-mirror/start` — запускает `mirrorFitbaseOpsToCrm()` фоном.
- `POST /kviz/api/crm/fb-sync/clients/start` — импорт клиентов (перенесён из `/clients/fitbase-import`).
- `GET /kviz/api/crm/fb-sync/clients/status` — прогресс.
- `GET /kviz/api/crm/clients/:id/manager` — `{manager_name}` из `manager_user_id → app_users.display_name`.
- `importOneFitbaseClient(fitbaseClientId, actor)` — экспортируемая функция; ищет `fitbase_clients_cache` → создаёт/связывает клиента CRM; при совпадении по телефону с пустым `fitbase_client_id` — проставляет id и пишет в audit_log.
- Исправлен `runFitbaseImport()`: клиенты, у которых телефон уже есть в CRM, но `fitbase_client_id` пустой — связываются (не пропускаются).
- `runCrmLifecycle()`: выборки `crm_client_plans` теперь постраничные по 1000 (цикл `for (let from=0;; from+=1000)`).

**`src/index.ts`** — `isFitbaseDisabled()` вызывается в начале каждого `/run/*`-хэндлера Fitbase: `handleWatch`, `handleNewLeads`, `handleWatchBrief`, `handleInactive`, `handleLifecyclePlan`, `handleFitbaseOps`, `handleFitbaseCrmSync`, `handleCrmLeadsSync`, `handleScriptologReminders`, `handleFitbaseHistoryImport`. После `runFitbaseOps()` запускается `mirrorFitbaseOpsToCrm()` fire-and-forget.

**`kviz/client/src/pages/crm/settings/FbSyncSettings.tsx`** — полная перезапись:
- Новые карточки: `ClientsCard`, `SalesMirrorCard`.
- `FullMigrationCard`: последовательные 5 шагов (Clients → History → Sales Mirror → Bookings → Leads), прогресс на экране, кнопка «Выключить Fitbase» после завершения.
- `BookingsCard`: `showConfirm()` вместо `confirm()`.
- Главный компонент: загружает статус Fitbase, показывает баннер «Fitbase отключён», рендерит карточки в порядке из ТЗ.

### 30.11.2026 · task 116.1 · Список диетологов по is_dietitian, пометка «не диетолог»

**`src/http/crm.ts`**: `GET /crm/users/dietitians` — выборка через `.or('is_dietitian.eq.true,position_id.eq.{posId}')` вместо только по должности; каждый элемент получает флаг `is_active_dietitian`; если текущий назначенный уже не диетолог — включается с `is_active_dietitian: false`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: в выпадающем списке диетологов показывается «(не диетолог)» для `is_active_dietitian === false`.

### 30.11.2026 · task 116 · Роль диетолога, manager_user_id, новые права

**`src/http/crm.ts`**:
- `POST /clients` теперь сохраняет `manager_user_id: session.id` при создании клиента.
- `PATCH /clients/:id` переведён на `getSessionWithPerms`; добавлена ветка для `dietitian_user_id` — требует права `clients.dietitian`, обновляет `dietitian_assigned_at`, пишет комментарий `kind:'dietitian'` в `crm_client_comments`.
- Новый `GET /crm/users/dietitians` — возвращает активных пользователей с `position_id` = позиция `code='dietitian'` из `app_positions`; всегда включает текущего назначенного диетолога (параметр `current_id`).

**`kviz/client/src/pages/crm/ClientsPage.tsx`**:
- Интерфейс `ClientFull` расширен полями `manager_user_id`, `dietitian_user_id`, `dietitian_assigned_at`.
- В левой колонке карточки: строка «Менеджер» (display_name из `allUsers`), строка «Диетолог» — выпадающий список при праве `clients.dietitian`, иначе только имя.
- Загрузка `dietitianUsers` через `GET /crm/users/dietitians?current_id=<id>` после загрузки данных клиента.

**SQL** (выполнен ранее): `crm_clients` + `manager_user_id uuid`, `dietitian_user_id uuid`, `dietitian_assigned_at timestamptz`; `crm_dietitian_notes (id, branch_id, client_id, author_user_id, author_name, text, is_deleted, created_at, updated_at)`.

### 27.11.2026 · task 114.3 · Записи клиента без дублей бронь+история

**`src/http/crm.ts`** — два обработчика:
- `GET /clients/:id/visits`: добавлен `fitbase_reg_id` в обе выборки (bookings + visit_history); строки истории с `fitbase_reg_id`, уже присутствующим среди броней клиента, отфильтровываются — остаётся только бронь.
- `GET /clients/:id/bookings`: то же самое — `fitbase_reg_id` добавлен в обе выборки; история фильтруется по Set бронировочных `fitbase_reg_id`.

### 27.11.2026 · task 111 · карточка клиента: баланс всегда, заявка в воронке, Fitbase в Записях; баг пагинации Записей

**`src/http/crm.ts`**:
- `GET /kviz/api/crm/clients/:id/lead` — ищет телефон клиента → последняя не-архивная заявка (возвращает `{id, title, stage_id, funnel_id}` или `null`).
- `GET /kviz/api/crm/clients/:id/bookings`: исправлен баг (сервер был 0-based, клиент слал page=1 → первая страница = строки 50–99). Теперь 1-based (`range((page-1)*PAGE_SIZE, page*PAGE_SIZE-1)`). Параллельно добавлены строки `crm_visit_history` (по `client_id`, limit 300); merge+sort в памяти → paginate. Строки Fitbase: `kind:'fitbase'`, `booking_date: visit_at.slice(0,10)`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`**:
- Баланс: всегда показывается (убрано условие `> 0`).
- «Заявка в воронке»: кнопка ↪ если есть активная заявка, иначе «Нет активной заявки»; клик — открывает вкладку Воронка с нужной заявкой.
- Строки Fitbase в «Записях»: подпись «Fitbase» в accent-цвете; `is_burned` и `device_type_code` скрыты для Fitbase-строк.
- `useLive(['clients', 'kassa'], load)` для авто-обновления списка.

### 26.11.2026 · task 109 · Новое окно абонемента: PlanWindow, посещения справа, вид оплаты, окно-шаблон в Настройках
- **`src/http/crm.ts`**: новый `GET /kviz/api/crm/client-plans/:id/detail` — sale (number, total, cashier, items_count, payments с именами и kind), visits (склейка `crm_bookings` + `crm_visit_history` по `fitbase_contract_id`), freezes (из `crm_audit_log` по entity_type=client_plan + entity_id, причина из `crm_client_comments` ±2 мин), counts. Старый `/visits` не удалён.
- **`kviz/client/src/pages/crm/PlanWindow.tsx`** (новый): `mode="client"` — Modal size=xl, две колонки (55%/45%), левая прокручивается (шапка, цена, оплата, состав крупно, посещения-mobile, даты, заморозка, кнопки), правая — посещения; `mode="template"` — левая (цена, состав, restriction), правая (Условия). На ≤900px: одна колонка, посещения между составом и датами через `.pw-visits-mobile`.
- **`kviz/client/src/components/ui/Modal.tsx`**: добавлен `size?: 'wide' | 'xl'`.
- **`kviz/client/src/index.css`**: `.ui-modal-sheet--xl`, `.pw-cols`, `.pw-col-left/right`, `.pw-visits-mobile`, `.pw-status--*`, `.cp-plan-row` (hover курсор), медиазапрос ≤900px.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**: `PlanDetailModal` удалён; импортирован `PlanWindow`; в «Пакеты» → `onClick={() => setPlanDetailId(cp.id)}` на каждую строку + `stopPropagation` на обёртке кнопок действий; рендер заменён на `<PlanWindow mode="client" .../>`.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`**: импортирован `PlanWindow, TPlan`; добавлен `viewPlan` state; строки абонементов/услуг кликабельны → открывают `<PlanWindow mode="template" .../>`, кнопка ✎ и другие action-кнопки завёрнуты в `stopPropagation`.

### 26.11.2026 · task 108Б · Раздел «Метки», метка «Нужна оплата», интервалы замеров, вкладка «Записи»
- **`src/core/permissions.ts`**: добавлен `settings.client_tags` (Метки) + `schedule.reschedule_future` (Переносить на другой день) в `PERM_CATALOG`; добавлены в пресеты `branch_manager` и `company_manager`.
- **`src/core/clientAutoLabels.ts`**: метка `payment_needed` — клиент с бронью сегодня/будущее без `client_plan_id` и не `kind='free'`; в `batchAutoLabelsForDay` — проверка самой брони; в `batchAutoLabelsToday` — 5-й запрос `crm_bookings` с `gte(starts_at, today)`.
- **`src/http/crm.ts`**: `GET /client-auto-labels` и `PATCH /client-auto-labels/:code` — право `settings.client_tags`; PATCH поддерживает `name`/`short_name`; `payment_overdue` заблокирован вместе с `debt`; `POST /schedule/bookings/:id/move` — проверка `schedule.reschedule_future` при переносе на другой день; `GET /crm/clients/:id/bookings?filter=&page=` — список броней клиента (PAGE_SIZE=50), группировка по group_id, план через join.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`**: раздел «Метки клиентов» → «Метки» (`LabelsSection`): блок «Интервал замеров» (InBody + тело), «Системные метки» (inline редактирование name/short_name, цвет, параметры), «Ручные метки» CRUD; `ClassesSection` — удалён блок «Автометки», добавлена ссылка на «Метки».
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**: `timerLabel` принимает `intervalDays` (default=7); при загрузке карточки фетч `client-auto-labels` → `inbodyInterval`/`bodyInterval`; вкладка «Записи» в centerTab с фильтрами (Все/Предстоящие/Пришла/Не пришла/Отменена), пагинация 50.

### 25.11.2026 · task 97 · Карточка клиента: цены абонементов, новый макет, PlanDetailModal, лента «Действия», фикс посещений
- **`src/core/permissions.ts`**: добавлен ключ `clients.log` (Системный журнал) в блок `clients`.
- **`src/index.ts`**: функция `runCrmFillPlanPrices` + handler GET/POST `/run/crm-fill-plan-prices?mode=dry|apply` — бэкфилл `price/sale_id/sold_by` для fitbase-планов через `crm_sale_items`.
- **`src/http/crm.ts`**:
  - `POST /kviz/api/crm/clients/:id/checkout` (через RPC `crm_checkout`): после продажи заполняет `price`, `sale_id`, `sold_by` в `crm_client_plans` через `crm_sale_items`.
  - `GET /kviz/api/crm/clients/:id/plans`: добавлены `price,sale_id,sold_by` в select; `crm_plans` теперь включает `extra_days`.
  - `GET /kviz/api/crm/clients/:id/visits`: исправлен баг — `booking_time→starts_at`, `service_name→training_name`.
  - `GET /kviz/api/crm/client-plans/:id/visits`: новый эндпоинт — посещения по конкретному абонементу (crm_bookings.client_plan_id).
  - `GET /kviz/api/crm/clients/:id/feed?kind=actions`: новый вид ленты — человекочитаемые действия из `crm_client_comments` (freeze/unfreeze/break/agreement) + `crm_audit_log`.
- **`kviz/client/src/index.css`**: попап увеличен до `98vw × 98vh` (было 92×92).
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**:
  - `PlanDetailModal`: новый компонент с 4 датами, ценой, составом, историей заморозок, посещениями по плану, кнопками действий.
  - Левая колонка перестроена: ФИО → телефон → депозит+бонусы → ДР → источник/визиты → соцсети → Fitbase+ред. → метки → активные абонементы карточками (клик → PlanDetailModal) → Подробнее.
  - Центр: 2 вкладки Покупки/Посещения (Покупки = Пакеты + Лента); таб «Действия» вместо «Лог».
  - Правая колонка: добавлена секция «Важное» внизу (юбка, аппараты, противопоказания).
  - `feedTab` тип обновлён до `'all'|'comments'|'tasks'|'actions'`.

### 25.11.2026 · хотфикс 94-1 · ReferenceError «Cannot access 'nt' before initialization» — карточка клиента
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**: `reloadPlans` и `loadVisits` (useCallback) перемещены выше первого `useEffect`, который их использовал. При сборке Vite минифицирует имена — `reloadPlans` → `nt`, TDZ-ошибка при рендере. Карточка клиента не открывалась ни во вкладке Клиенты, ни по ПКМ в Расписании.
- `tsc --noEmit` по crm/: ошибок TDZ (TS2448/TS2454) не найдено; прочие ошибки — pre-existing, не относятся к задаче.

### 24.11.2026 · task 94 · Список и карточка клиента: фильтры, посещения, заморозка с причиной, автометки
- **`src/core/clientAutoLabels.ts`**: добавлен `ClientExtraData` (profile_complete, birth_date); `batchAutoLabelsToday` принимает `extras?: Map<string, ClientExtraData>` → вычисляет `incomplete_profile` и `birthday` внутри.
- **`src/http/crm.ts`**:
  - `inChunks<T>` — батч-хелпер: режет `.in()` запросы на куски по 150 (обход ограничения PostgREST URL).
  - GET `/kviz/api/crm/clients` (all-scan): все 5 `.in()` запросов заменены на `inChunks`; добавлены pre-фильтр по личной метке (`filter_tag`) и post-фильтр по автометке (`filter_auto_label`); логирование ошибок Supabase.
  - GET `/kviz/api/crm/clients/:id/summary`: старый ручной `systemTags[]` заменён на `batchAutoLabelsToday` → возвращает `auto_labels: AutoLabelResult[]` вместо `system_tags: string[]`.
  - GET `/kviz/api/crm/clients/:id/visits`: новый эндпоинт; объединяет `crm_bookings` + `crm_visit_history`; параметры `limit`/`offset`/`status`; возвращает `{items, total}`.
  - POST `/kviz/api/crm/client-plans/:id/freeze`: добавлен обязательный параметр `reason`; после RPC вставляет `crm_client_comments` kind='freeze'.
  - POST `/kviz/api/crm/client-plans/:id/unfreeze`: аналогично — `reason` обязателен, вставляет kind='unfreeze'.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**:
  - `ClientRow.system_tags` → `auto_labels: { code, name, color }[]`; `ClientSummary.system_tags` → `auto_labels`.
  - Удалён `SYSTEM_TAG_LABELS`; renderCell 'tags' и левая колонка попапа рисуют метки динамически по color из API.
  - `FreezeDialog`: обязательное поле «Причина», кнопка отключена пока пусто.
  - Новый `UnfreezeDialog` с обязательным полем «Причина».
  - `ClientPopup`: новые вкладки «Важное» / «Посещения» в центральной колонке; вкладка Посещения фильтруется (Все/Пришла/Не пришла/Отменена), пагинация 30/стр.
  - Соцсети + LTV вынесены в сворачиваемый `<details>` (по умолчанию свёрнут).
  - Тулбар: добавлен фильтр «Метки» — автометки по коду + личные метки через `tag:<id>`.

### 24.11.2026 · task 93 · Автометки клиента — сервер + настройки
- **`src/core/clientAutoLabels.ts`** (новый): `batchAutoLabelsForDay` / `batchAutoLabelsToday` — 2-раундовый пакетный расчёт; используют `crm_client_auto_labels` как источник определений; InBody через `body_clients → inbody_tests`, замеры через `body_measurements`.
- **`src/http/crm.ts`**: `GET /kviz/api/crm/clients/auto-labels?ids=...` (до `clients/:id`); `GET /kviz/api/crm/client-auto-labels`; `PATCH /kviz/api/crm/client-auto-labels/:code` (debt заблокирован, параметры валидируются); `writeAudit` на PATCH.
- **`SettingsPage.tsx`**: раздел «Автометки клиента» в `ClassesSection` — превью-чип, вкл/выкл, цветопикер, inline-поля параметров (days/visits/sessions/kg/per_week/weeks/min_plan_days).
- **Новые таблицы (SQL выполнен Сергеем)**: `crm_client_auto_labels` (code PK, name, short_name, color, sort, is_active, params jsonb); `crm_client_tag_links` (task 86, уже была); системные этикетки `crm_booking_labels` помечены `is_active=false` (archived).

### 24.11.2026 · task 90 · Cross доработки: фаза вручную, дубли, форма состава
- **`SettingsPage.tsx`**: добавлен `crossPhase` state; фаза у каждой обычной строки и у Cross-пула выбирается вручную (empty default «— фаза —», обязательное поле); убрана автоподстановка `defaultPhaseForType`; `addItem` и `updateItem` не меняют фазу автоматически. Выпадающий select аппарата в обычной строке получил `minWidth: 0` (больше не сжимается в стрелку). Дублирование аппаратов проверяется на клиенте перед save.
- **`src/http/crm.ts`**: `validateItems` принимает любую `VALID_PHASES` для пула (не только `'active'`); добавлен `DAILY_LIMIT` в `SCHEDULE_RPC_ERRORS`; `/split` добавил дубль-проверку и использует `i.phase` для пула (ранее хардкод `'active'`).
- **`ClientsPage.tsx`**: `SplitDialog` — добавлено поле `phase: string` в `SplitRow`; select фазы для обычных строк и для Cross-пула; дубль-проверка и проверка заполненности фазы перед submit; payload включает `phase`.

### 24.11.2026 · task 89 (2) · Ограничение абонемента: «Когда действует» в Настройках + показ везде
- **`src/http/crm.ts`**: POST/PATCH /plans принимают `allowed_weekdays`, `time_from`, `time_to` с валидацией; GET client-options и GET clients/:id/plans возвращают эти поля; suggest фильтрует даты/слоты по ограничению.
- **`SettingsPage.tsx`**: форма абонемента — блок «Когда действует»: 7 кнопок-дней, поля время «с/до», пресеты (Весь день / Дневной / Вечерний / Выходные). Список планов показывает ограничение оранжевым текстом.
- **`KassaPage.tsx`**: карточка абонемента — строка ограничения оранжевым.
- **`ClientsPage.tsx`**: вкладка Абонементы — строка ограничения оранжевым под сеансами.
- **Новый `kviz/client/src/lib/planRestriction.ts`**: `formatPlanRestriction`, `planMatchesSlot`.

### 24.11.2026 · task 89 · Cross (пул) абонементы: itemLabel, SettingsPage, сервер, SplitDialog
- **`kviz/client/src/utils/planItemLabel.ts`** (новый): `itemLabel(item, dtNameMap)` — унифицированное отображение состава (одиночный, пул Cross, безлимит, ×N, из/остаток).
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `PlansSection` полностью переписана: `LocalItem` с `is_cross`, `is_unlimited`, `daily_limit`; Cross-строки группируются в синем блоке с одним полем «Сеансов»; в списке состав показывает `itemLabel`.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`** — `SplitDialog`: тип `SplitRow`, переключатель Cross, чекбоксы для выбора аппаратов пула, сервер получает `{ is_pool: true, device_type_codes, sessions }`.
- **`src/http/crm.ts`** — `validateItems` стала async: проверяет device_type_code XOR device_type_codes≥2, дубли, 1 пул макс, фаза пула='active', is_unlimited, daily_limit, коды в БД. POST/PATCH /plans сохраняют `device_type_codes`, `is_unlimited`, `daily_limit`. `/client-plans/:id/split` принимает pool-строки. GET client-options добавляет `device_type_codes,is_unlimited,daily_limit`.

### 24.11.2026 · task 88 · Таблица клиентов: 14 колонок, сортировка, resize/reorder, localStorage, мобиль
- **Сервер `src/http/crm.ts`:** `batchEnrich()` расширен — теперь возвращает `system_tags`, `personal_tags`, `ltv`, `deposit`, `source_name` одним батчем на 100 строк (3 раунда параллельных запросов). Добавлен `getCashPmIds()` кэш. GET `/kviz/api/crm/clients` переработан: новый дефолтный sort=`last_visit` DESC, параметр `dir`; all-scan для сортировок `last_visit/days/ltv/deposit/plan/sessions/source`, ORDER BY для `name/created/birth/profile/fitbase`. Добавлен GET `/kviz/api/crm/clients/junk-report` (только admin): мусорные записи по паттернам, счёт без активности, 10 примеров.
- **Клиент `kviz/client/src/pages/crm/ClientsPage.tsx`:** добавлены `ColDef`/`COLS`/`TableSettings` + localStorage per-login. Компонент `ClientsTable` — `<table>` с sticky thead, resize колонок (pointer events), reorder (HTML5 drag&drop), sortable заголовки со стрелками. Компонент `ColumnsPanel` — показ/скрытие + reorder метками. Desktop/tablet (>640px): таблица; телефон (≤640px): карточки как раньше + мобильный select сортировки. Кнопка «Мусор» (admin) показывает результат junk-report inline.

### 24.11.2026 · 5252c3f · Карточка клиента: DeviceType.is_active фильтр убран (поля VacuActiv/InfraShape не показывались)
- `ClientsPage.tsx`: интерфейс `DeviceType` — убрано поле `is_active` (в БД нет); фильтр `.filter(x => x.is_active)` удалён → теперь все типы аппаратов отображаются в редакторе «Важное».

### 24.11.2026 · 3c4fcc9 · Карточка клиента: Важное без important_note, InBody без tbw, переход через router
- **Важное (важное/device_settings):** `important_note` убран из редактора и просмотра (данные в БД не тронуты). Вместо вертикального списка аппаратов — одна строка из двух пар: VacuActiv и InfraShape бок о бок (`flex-wrap: wrap`, на телефоне переносятся). Только `contraindications` и `skirt_size` остались.
- **InBody — `tbw` → `whr,data`:** в `src/http/crm.ts` summary-запрос `inbody_tests` убрана несуществующая колонка `tbw`; добавлены `whr,data`. Добавлен `console.error` при ошибке запроса.
- **Переход на отчёт через router:** `ClientsPage.tsx` — `<a href>` и `window.location.href` заменены на `navigate('/reports/client/:id', { state: { fromCrmClientId } })`. Добавлен `useNavigate` в импорт и в `ClientPopup`.
- **Кнопка «← К клиенту»:** в `ClientPage.tsx` читается `location.state.fromCrmClientId`; если задан — показывается кнопка, которая делает `navigate('/crm/clients#client=<id>')` — возвращает в список и открывает попап.

### 24.11.2026 · (task 87.2) · Карточка клиента: фиксы task 87
- **device_settings NOT NULL:** `saveImportant` отправляет `{}` вместо `null`; сервер PATCH заменяет null/не-объект на `{}`.
- **InBody регрессия:** summary использует `client.phone` как fallback если `body_clients.phone_digits` null.
- **ДР из ИИН:** исправлен век в `iinToDob` — 1–2→1800-е, 3–4→1900-е, 5–6→2000-е (было инвертировано); `ageFromDate` не показывает возраст при дате рождения в будущем.
- **Таймер замеров:** `timerLabel` теперь использует чистые даты в UTC+5 (`toLocaleDateString('sv-SE', {timeZone:'Asia/Yekaterinburg'})`) без округления миллисекунд — исправляет сдвиг на 1 день.
- **Аватар удалён:** кружок с буквой и фото убраны из левой колонки; ФИО сразу первой строкой.
- **Нижняя информация:** fontSize 13→14 в блоке Источник/Клиент с/LTV/Визитов/Последний визит/Депозит.
- **Аппараты (device_settings):** только VacuActiv и InfraShape в форме (filter по `['vacuactiv','infrashape']`); label «Vacu» (не «Вакуум»); max=99; просмотр формат «DeviceName — Vacu N · ИК M».
- **Замеры тела:** заголовок «Замеров: N, первый ДД.ММ.ГГГГ»; крупный total_cm с дельтой со старта; SVG спарклайн (inline, без библиотеки); список всех зон с дельтой; клик по блоку → отчёт клиента. Сервер: добавлены zone-колонки в measure_latest/first, `measure_count`, `measure_points`.

### 23.11.2026 · (task 87) · Карточка клиента: доработки по замечаниям
- **Part 1:** `src/http/crm.ts`: `normSocial()` хелпер (убирает @, домен, trailing slash); PATCH добавлены `gender` (валидация 'female'|'male'|null, '' → null), `instagram`/`tiktok` через normSocial, `email` (toLower); POST: gender default 'female' (не ''), те же поля.
- **Part 1 UI:** `ClientsPage.tsx`: `fmtPhone()` форматирует `+7 777 618 61 87`; левая колонка: 22px bold ФИО, отдельная строка телефона с кнопками WhatsApp/Позвонить, строка ДР+возраст, строка соцсетей (instagram/tiktok/email если заполнены); `ClientForm`: поля instagram/tiktok/email, gender select 'female'/'male'/null; gender display 'female'→'Женский'.
- **Part 2:** `src/http/crm.ts` summary: `crm_visit_history` фильтр исправлен на `status === 'attended'` (было `=== 3`) и колонка `visit_at` (было `visit_date`); добавлен счётчик из `crm_bookings status='attended'`; `visits_attended_total = history + bookings`.
- **Part 3:** `POST /kviz/api/crm/clients/fill-fitbase-data` — загружает crm_ad_sources, клиентов без ad_source_id c fitbase_client_id, fitbase_leads по client_fitbase_id; сопоставляет source по имени без регистра; обновляет только пустые; возвращает `{updated, not_found_sources}`. Кнопка «Дозаполнить данные» в FitbaseImport.
- **Part 4:** skirt_size → `<select>` XS…XXXL; device_settings: 2 input (Вакуум + ИК) на аппарат вместо текстового поля; старые строковые значения → пустая структура при init.
- **Part 5:** `body_measurements` вместо `measurements`, lookup по `body_client_id`; таймер 7 дней в InBody и Замерах: `timerLabel(lastIso)` — прогресс-бар + цветовые метки ≤2/'Сегодня'/просрочено; InBody header: «Тестов: N, первый ДД.ММ.ГГГГ»; новые поля: bfm, bmi (ИМТ), bmr, tbw (Вода), inbody_score (Баллы).
- **Part 6:** `batchEnrich()` добавляет `plan_name`, `extra_plans_count`, `sessions_summary`, `last_visit_at`, `days_since_visit`; sort=days_without_visit (all-scan + сортировка в памяти); min_days фильтр; toolbar: 2 новых select; список: правая колонка абонемент + сеансы + «N дн. назад» (цвет по порогам 14/30 дней).
- **Part 7:** build чистый, check:mobile без новых ошибок.

### 23.11.2026 · (task 86 доработка) · Карточка клиента — попап 92vw/vh, 3 равных колонки, левая колонка полная
- `ClientsPage.tsx`: удалена шапка (`cp-header`), закрытие — крестик `cp-close-btn` (absolute top-right); аватар/ФИО/телефон (кнопка копирования)/Fitbase-бейдж/кнопка «Редактировать»/метки перенесены в верх ЛЕВОЙ колонки; добавлены строки: Дата рождения+возраст, Источник+реферер, Клиент с, LTV, Визитов, Депозит/Бонусы; активный абонемент берётся из `plans` (не из summary), показывается первый по valid_until + «+ещё N»; сеансы по аппарату: pool (`device_type_codes`) и unlimited (`is_unlimited`) — с именами аппаратов через `dtNameMap`.
- InBody: исправлены поля `pbf` (не body_fat_percent) и `ffm` (не visceral_fat); показываются вес, % жира, жир кг (weight-ffm), мышцы (smm) + дельта к предыдущему тесту (`inbody_prev`); ссылка исправлена на `/reports/client/:body_client_id`.
- Замеры: показывает total_cm + изменение со старта (`measure_first.total_cm`); добавлены `cp-delta-pos/neg` классы.
- `src/http/crm.ts`: summary возвращает `inbody_prev` (2-й InBody ряд по дате убывания), `measure_first` (первый замер по дате возрастания для дельты со старта).
- `index.css`: popup 92vw×92vh, закрыт overflow, добавлен `cp-close-btn`, header скрыт, body `1fr 1fr 1fr`.

### 23.11.2026 · (task 86) · Карточка клиента v2 — попап, метки, заморозка, лента
- `ClientsPage.tsx` полностью переписан (~780 строк): правая панель заменена на `ClientPopup` (overlay, 3 колонки: лево=клиент, центр=3 окна, право=InBody+замеры); URL-синхронизация через hash `#client=:id`; новые компоненты `FreezeDialog`, `SplitDialog`; inline-редактирование «Важного»; лента с вкладками и полем для комментариев.
- `index.css`: добавлены `.cp-*` классы (`.cp-overlay`, `.cp-popup`, `.cp-body` 3-col grid, `.cp-window`, `.cp-feed-*`, `.cp-timer`); адаптив ≤1024px (2 col) и ≤640px (1 col, bottom sheet).
- `src/http/crm.ts`: новые эндпоинты — `POST/DELETE /client-plans/:id/freeze|unfreeze|split`; `GET/POST/PATCH/DELETE` для client-tags и client-comments; `GET /clients/:id/feed?kind=&before=` (cursor-based, 30 items, объединяет comments+tasks+log); `GET/POST/PATCH/DELETE /client-tags` (CRUD системных и личных). Перепсано `GET /clients/:id/summary`: LTV через `crm_sale_payments - crm_refund_payments` (cash/cashless), добавлены system_tags (6 видов), personal_tags, inbody_latest, measure_latest.
- `SettingsPage.tsx`: добавлена секция `ClientTagsSection` (Настройки → группа «Заявки» → «Метки клиентов»), цветовой picker, CRUD через `/client-tags`.
- RPCs: `crm_plan_freeze(p_plan_id, p_days)`, `crm_plan_unfreeze(p_plan_id)` — выполнены в SQL Editor.
- Новые поля `crm_clients`: gender, address, skirt_size, device_settings, important_note — добавлены в PATCH + ClientForm.

### 23.11.2026 · 2680116 · task 85 · Импорт истории Fitbase: связка InBody↔CRM, абонементы/продажи/возвраты/визиты, сводный API
- `src/jobs/fitbaseHistoryImport.ts`: `linkBodyClients()` (по fitbase_client_id → crm_link_method='fitbase_id', затем по 10 цифрам телефона → 'phone'; manual не трогаем); `getLinkStats()` (linked/no_crm_pair/disputed); `startHistoryImport(kind)` / `runFitbaseHistoryImport(kind)`.
- Импорт для каждого crm_client с fitbase_client_id: контракты → `crm_client_plans` (source='fitbase', fitbase_contract_id, upsert by fitbase_contract_id, needs_split, sessions_total/left); продажи → `crm_sales`+`crm_sale_items`+`crm_sale_payments` (grouped by order_id, source='fitbase', shift_id=null, fitbase_step_id); возвраты (amount<0) → `crm_refunds` (source='fitbase', upsert by fitbase_step_id); визиты → `crm_visit_history` (upsert by fitbase_reg_id, date windowing).
- Checkpoint каждые 10 клиентов → `crm_fitbase_import_runs`; nightly-режим только активных клиентов + linkBodyClients; guard против двойного запуска.
- `src/index.ts`: `POST/GET /run/fitbase-history-import` (CRON_SECRET), `/status`.
- `src/http/crm.ts`: `POST /kviz/api/crm/fitbase-history-import` (admin, UI-триггер), `/status`; `GET /inbody-link-stats`, `POST /inbody-link-auto`; `POST /body-clients/:id/link|unlink`; `GET /clients/:id/summary` (ltv, active_plan, visits_attended_total, last_visit_at, inbody_last, measure_last, body_client_id); `/clients/:id/plans` теперь передаёт source, name, needs_split, sessions_total/left; lifecycle-auto-activate пропускает планы без plan_id.
- `ClientsPage.tsx`: null-safe cashier/number в «Продажах», метка «Fitbase», cp.name/needs_split/sessions для Fitbase-планов.
- `SettingsPage.tsx` (InBodySettingsSection): блок «Связь замеров с клиентами CRM» (счётчики, спорные, кнопка автопривязки); блок «Импорт истории из Fitbase» (полный / только активные, прогресс-бар, статистика).

### 23.11.2026 · (task 84) · Зонд Fitbase: история клиента — продажи, оплаты, сеансы + связка с InBody
- `src/jobs/probeClientHistory.ts`: GET `/run/probe-client-history?client_ids=...` или `?phone=...`; по умолчанию авто-выборка ~8 клиентов (включая 87767681579) из fitbase_operations + fitbase_clients_cache.
- Для каждого клиента: `/client/:id`, `/client-contract?client_id=`, `/till-order-steps?client_id=`, `/schedule-registration?client_id=&date_from=&date_to=`; суммирует контракты, оплаты, возвраты (amount<0), продажи товаров (item_type=product), визиты.
- Глобальные счётчики Fitbase: `/client?page_size=1`, `/client-contract?page_size=1`.
- Supabase (только SELECT): кол-во crm_clients / body_clients, совпадения по 10 цифрам телефона в памяти, дубли телефонов в crm_clients, inbody_tests без body_client_id.
- Результат: зонд возвращает JSON с masked именами/телефонами; отчёт-заготовка `docs/research/fitbase-client-history.md` (заполнить после запуска на проде).
- Маршрут в `src/index.ts` после probe-control.

### 23.11.2026 · (task 83-1) · BranchSection: socials как 4 поля, NOT NULL поля-списки, валидации БИН/телефона/часов
- `BranchSection` (`SettingsPage.tsx`): 4 отдельных поля Instagram/WhatsApp/TikTok/Telegram вместо текстового JSON; `save()` собирает объект `{}` минимум (никогда не null); `formKey` для remount после load; поля timezone/currency/language как `<select>` (список казахстанских поясов / KZT-RUB-USD / ru-kk); поле `name` обязательное; `ss()` хелпер для чтения подполей socials.
- `PUT /kviz/api/crm/branch` (`src/http/crm.ts`): `name` добавлен в allowed; БИН: пусто или ровно 12 цифр (400); телефон: `normalizePhone()` → `7XXXXXXXXXX` (400 при неверном); timezone/currency/language: пустая строка → не обновлять (NOT NULL в базе); socials: если не объект или null → записывать `{}`; часы: close_time > open_time для открытых дней (400 с именем дня); все ошибки базы → `console.error` + общий текст.

### 29.10.2026 · (текущий) · пагинация клиентов, bypass 1000-row, нормализация поиска
- `GET /kviz/api/crm/clients`: теперь возвращает `{items, total}` (вместо массива); добавлен `branch_id` фильтр; поиск по телефону нормализован (strip non-digits, последние 10 цифр).
- `runFitbaseImport` + `recalculate-profiles`: добавлен `.limit(10000)` на запросы к `fitbase_clients_cache` и `crm_clients` — обход лимита Supabase 1000 строк по умолчанию.
- `ClientsPage.tsx`: принимает `{items, total}`; кнопка «Показать ещё»; счётчик «N из M клиентов»; `ClientPlan` → `purchased_at`, `sessions_left/total`; `SaleRow.total` (не `total_amount`); `searchReferrer` принимает `{items}`.

### 28.10.2026 · (следующий) · async импорт клиентов + phone fix
- Импорт Fitbase теперь фоновый (не зависает на 500 клиентах): прогресс-бар, опрос каждые 2 сек, пачки по 100.
- `normalizePhone` для crm_clients теперь возвращает `7XXXXXXXXXX` (без +).

### 28.10.2026 · 9574ebf · CRM Касса этап 2
- Импорт из Fitbase пишет в `crm_clients` (исправлен баг с `fitbase_clients_cache`).
- `profile_complete` пересчитывается при каждом импорте и сохранении.
- Карточка клиента: вкладки Анкета / Абонементы / Продажи, баланс депозита и бонусов.

### 28.10.2026 · e219a92 · правки форм Настроек
- Формы по схеме базы, состав аппаратов в абонементах/услугах, удаление + архив, поставщик со ссылкой, типы оплаты нал/безнал.

### 27–28.10.2026 · 03df169 · этап 1
- Вкладка Настройки — 7 групп: **Моё** (Оформление), **Студия** (Аппараты, Занятия и расписание, ТВ-экран), **Что продаём** (Абонементы, Услуги, Промокоды, Товары и склад, Поставщики), **Деньги** (Виды оплаты, Финансы), **Заявки** (Воронки CRM, Рекламные источники, Причины отказа, Теги заявок, Типы задач, Скриптолог), **Команда** (Сотрудники, График смен, Контроль менеджеров, Линейки ролей, Дов. компьютеры), **Связи и данные** (Сопоставление FB, АТС, Данные InBody). Переименования: «Занятия» → «Занятия и расписание», «Сервис» → «Данные InBody». Поиск с синонимами в верхней части меню. Каждый раздел виден только при праве `settings.<раздел>`; «Оформление» — без прав, всем. Вкладка Клиенты (список, анкета, карточка).

## Открытые баги
- 24.12.2026 (по коду): дата последнего визита может быть неверной: посещения пачки из 150 клиентов обрезаются на 1000 строк (`crm.ts`, `inChunks`) → ТЗ 219.
- **16.12.2026 (Сергей, в ТЗ 158) — список клиентов: фильтр по меткам не фильтрует** — после выбора метки идёт загрузка, но список не меняется. Код: клиент `ClientsPage.tsx` ~2137 шлёт `filter_tag` (ручные, `tag:<id>`) или `filter_auto_label` (авто); сервер `GET /kviz/api/crm/clients` (`crm.ts` ~1809 ручные, ~1939 авто — пост-фильтр через `batchAutoLabelsToday`). Проверить обе ветки (в т. ч. обычную сортировку без пост-фильтра), коды меток v2 (метки из 120/121 — новые коды vs старые) и что клиент не перезаписывает результат вторым запросом (~2157).

- **11.12.2026 — карточка клиента не открывается** у клиентов с активным абонементом (TypeError … reading 'length' на `crm_client_plan_items`). Причина: в 137 (fced52b) добавлен второй `GET /kviz/api/crm/clients/:id/plans` (~crm.ts:1984), он перехватывает основной (~2559). Хотфикс — ТЗ 139.2.1.
- **04.12.2026:** Сергей подтвердил — после SQL с `branch_id` цвета ФИО и цвета плашек сохраняются; из ТЗ убрано.
- **03.12.2026 — КРИТИЧНО: у `crm_settings` не было колонки `branch_id`** (ошибка 42703 у Сергея), а код с ТЗ 116+ читает/пишет `.eq('branch_id')` и `onConflict: 'branch_id,key'` → все новые настройки не сохранялись и не читались (цвета ФИО/плашек, freeze.stage_id, automation.*, funnels.show_stage_helper, fitbase.disabled — флаг отключения Fitbase всегда false). Выдан SQL: `branch_id uuid not null default 0001` + unique index `(branch_id,key)`. После SQL пересохранить настройки. Старые ключи (`onConflict: 'key'`) работают — key остаётся уникальным.
**03.12.2026 — тред «Доделать хвосты пакета 120–122» (найдено по коду, ТЗ по «собирай»):**
- **Основной абонемент: даты окончания других абонементов не двигаются (Сергей, скрин 03.12).** Сейчас `runCrmLifecycle` (`src/http/crm.ts` ~182) только ставит `paused_by_main=true` и сдвигает даты один раз — когда основной ИСТЁК (`unpauseByMain`). Пока основной идёт, «До:» у других стоит на месте; если основной закончился по сеансам/возврату (не по сроку) — пауза не снимается никогда; при смене/снятии основного (`PATCH /clients/:id/main-plan`) ничего не пересчитывается; пауза ставится только ночным cron (в crm-kassa.md «Следующее» — cron на `/run/crm-lifecycle` мог быть не настроен). В карточке нет отметки «на паузе».
- **Решение (03.12, предложено):** даты сдвигаются каждый день паузы: lifecycle для каждого `paused_by_main` прибавляет к `valid_until`/`extra_until` дни с `pause_shifted_on` (новая колонка date) до сегодня, обновляет `paused_days_total`, ставит `pause_shifted_on=today` (повторный запуск в тот же день ничего не делает). Пауза снимается, когда основной не в статусах active/frozen/not_activated (любая причина) или основной сменили/сняли. `main-plan` сразу пересчитывает паузы клиента. В КК у абонемента бейдж «⏸ Пауза — идёт основной». Нужен SQL: `pause_shifted_on date`.

- **03.12.2026 — проверить на проде:** `is_archived=false` фильтр добавлен везде в task 120.1; Настройки → Метки переработаны — убедиться, что старые метки больше не видны (коммиты 64aaf80, 56dfe39).
- **Lifecycle пауза основного абонемента** (`runCrmLifecycle`) — добавлена логика 03.12.2026 (коммит 0b7ba97). Поведение на проде не проверялось: проверить при следующем прогоне lifecycle, что вторичные планы реально получают `paused_by_main=true`.

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 231 (состав абонемента, время включительно, загрузка форм), 233 (заморозка всех, передача, остаток из crm_client_plan_items), 234 (метки), 235 (скорость карточки), 236 (конструктор форм). 239 (вкладка «Акции», ограничения покупки, гибкие промокоды).
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 219: п.10 скорость списка клиентов и фильтров. ТЗ 221: п.2 docx и xlsx для любой формы. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 203 (сохранение абонемента, метки; собрано). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 190: п.17 карточка клиента из заявки не открывается (тот же `useOpenEntity`, делает ТЗ 186, проверить); п.15 ошибка при загрузке образца xls (ClientsPage:953).
  - ТЗ 194: п.29 постоянная кнопка «Возврат» в карточке клиента: абонемент или все, дата, ФИО само, печать заявления.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - Ответы 22.12 (ТЗ 180): старый основной уходит на паузу; закончился при 0 занятий или по сроку, следующий включается сам. Переезд примерно через 2 недели.
  - 22.12 Сергей: печатные формы не редактируются. ТЗ 168.1 не выполнено, дополнено визуальным редактором текстовых форм, выдать первым.
  - п.11 основной абонемент: автоназначение при записи, если основного нет, остальные на паузу; менять может любой сотрудник; действует, пока не закончится. Баг: новый основной не снимается с паузы → ТЗ 180.
  - п.9 повторный импорт перезаписывает status/sessions_left абонементов → защита в ТЗ 181. Абонементы и товары Сергей создаёт сам; прошлые записи не важны; важны будущие записи, пробные, продажи, возвраты, остаток сеансов.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** абонементы ОБЩИЕ: одна карточка + галочки филиалов, цена/активность/сроки по филиалу; контакты филиала списком, «основной» в договор и чек (ТЗ 176); печатные формы — Excel-подобный редактор (ТЗ 168.1).
  - п.1 филиал: город — выпадающий список из справочника «Города» (crm_cities), связь id, а не текст crm_branches.city; п.2 несколько телефонов и соцсетей у филиала (2 WhatsApp и т.д.) → ТЗ 176.
  - п.3 промокод: галочка «Без ограничений» — без срока, без лимита на человека и общего лимита, на все позиции (applies_to_all) → ТЗ 175.
  - п.41 абонементы: чек-боксы «в каких филиалах работает» для быстрого добавления во все; потом точечная правка в своём филиале не трогает другие → ТЗ 176. п.25 печатные формы (кроме анкеты и договора) — сломана вёрстка, нужен редактор «как Excel» с размерами/таблицами → ТЗ 168.1.
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 157: кнопка «Анкета» рядом с именем в карточке клиента (templates/docs/anketa.html); Настройки → «Документы»: HTML-редактор с живым превью и правкой на превью, переменные — §2 плана.
  - ТЗ 158: метка ДР — за N дней и N дней после, карточка с шариками.
  - ТЗ 159: пол и дата рождения из QR InBody в карточку. ТЗ 167: мультифилиальность (мастер филиала, переключатель, BRANCH_ID из сессии).
  - **Ответы Сергея 16.12:** договор — на всю продажу со всеми абонементами; из QR InBody — только пол и возраст, дату рождения не трогать.
- **11.12.2026 — Сергей: создание нового филиала (в ТЗ 143 «Мультифилиальность», не собирать до «собирай»).** «Мастер нового филиала» из Структуры компании или Настройки → Филиалы: сокращение (Б3), название, город, адрес → создаёт `crm_branches`, склады Б3_0090/0092/0097/0900, кассу, узел «Филиал Б3» со стандартными группами (Консультанты, Тренеры, Тех. персонал) — пока только в ОП. Реквизиты (ТОО, БИН, директор, бухгалтер, часы, пароли кассы) Сергей задаёт сам в Настройки → Филиал (выпадающий список филиала сверху). Справочники (абонементы, услуги, цены) копируются с выбранного филиала, дальше у каждого филиала свои и меняются отдельно.
- **11.12.2026 (Сергей) — переезд: абонементы Fitbase с истёкшим сроком, но с оставшимися занятиями.** В Fitbase нельзя было дать 2 месяца доп. срока, поэтому у части клиентов срок абонемента кончился, а занятия ещё есть и клиент ходит. После импорта (`mapContractStatus` в fitbaseHistoryImport.ts: end_date < сегодня → expired) у нас такой абонемент показывается закрытым. Сейчас Сергей проверяет каждого клиента вручную. Решить до переезда: список таких абонементов (SQL: source='fitbase', status='expired', sessions_left>0) и правило — продлить срок (`extra_until`) и оставить active, вручную или при импорте. Цель: полностью и верно перенести клиентов и абонементы. **Данные 11.12:** 47 таких абонементов (~40 клиентов) с valid_until 29.10–03.12, плюс ~56 «Пробное занятие» (их не продлеваем). Предложено: extra_until = valid_until + 60 дней, status = active, остаток единственной позиции = sessions_left; SQL выдан в чат. Импорт истории (`mapContractStatus` + upsert status) снова ставит expired → выполнять после финального импорта; в ТЗ 150 — не затирать продлённые (extra_until) при импорте. **11.12 Сергей выполнил SQL (тест):** 52 абонемента продлены на 60 дней; ближайшие окончания доп. срока: 13.12 (Адель Бекен, Х2 ROLLSHAPE), 19.12, 21.12, 22.12, 23.12.
- **11.12.2026 (Сергей, скрин Алия Абильдинова) — доп. срок не виден.** Окно абонемента (`PlanWindow.tsx` ~242/337) считает «Окончание (до …)» из шаблона `plan.extra_days`, а не из `cp.extra_until`; карточка (`ClientsPage.tsx` ~1157/1383) пишет «До: valid_until». У абонементов из Fitbase extra_days шаблона нет → продлённый SQL-ом доп. срок нигде не виден, хотя абонемент «Активен». Нужно: 4-я дата «Доп. срок до» = `cp.extra_until` (если есть) в окне; в списке «До: extra_until ?? valid_until» с пометкой «доп. срок»; ручная правка extra_until в окне (право crm.plan_edit_dates). Как работает доп. срок сейчас: шаблон абонемента (Настройки → Абонементы, «Доп. срок (дней)» = extra_days) → при активации extra_until = valid_until + extra_days; только для новых активаций, задним числом не пересчитывается; extra_days = 0 → доп. срока нет. В ТЗ 150.
- **10.12.2026 — ТЗ 139.2:** вкладка «Бизнес-процессы» в карточке клиента (история заявлений и возвратов, переход в процесс, «+ Заявление»); `crm_client_plans.transferred_from_plan_id/transferred_to_plan_id` для передачи абонемента.
- **09.12.2026 — решения Сергея (тред «Собрать полный список задач и ТЗ»), ТЗ не собирать до «собирай».**
  - **Мультифилиальность — делаем сейчас, не позже:** все процессы, все отчёты и задачи — с филиалом. Логика сразу наша (crm_*); из Fitbase пока только подтягиваем цифры и добавляем. Доступ по филиалу — через отделы/должности (logins.md 09.12). План переезда — ниже (23.11).
- **03.12.2026 — решения Сергея по заморозке и паузе (тред «Доделать хвосты пакета 120–122»):**
  - **Заморозка — на уровне клиента, кнопка в карточке клиента**, а не у каждого абонемента (кнопку «Заморозить» у абонементов убрать). Механику (какие абонементы морозятся, лимит дней) — уточнить при сборке ТЗ.
  - **Пауза других абонементов — только при выборе основного** (кнопка «Сделать основным»), автоматически без выбора не ставится.
  - **Баг:** «Заморозить» у активного абонемента → «Ошибка кассы, сообщите администратору» (RPC `crm_plan_freeze`, текст из `translateRpcError`); у неактивного кнопки нет. Логику переделываем, причину RPC посмотреть в логах Render при сборке ТЗ.
- **02.12.2026 — тред «Фиксы: метки, отметки, аварийное меню» (обсуждаем, ТЗ не собирать до «собирай»; план ТЗ 120–125, вопросы Сергею заданы 02.12).**
  - **Метки v2 (ТЗ 121) — все прошлые метки убираем** (системные `crm_client_auto_labels` и ручные `crm_client_tags` с захардкоженными смыслами; предложение — архив, не удаление). Остаются два вида: **автоматические** (правило и параметры меняются в Настройках) и **ручные** (ставит менеджер). В Настройках — максимум редактируемого: эмодзи, название, описание для подсказки, вкл/выкл, параметры правил, порядок.
  - Авто (эмодзи): 🔁 обсудить продление (осталось ≤4 сеансов) · 📈 вес стоит/растёт (между замерами < 300 г) · 🍏 консультация по питанию (сразу при «вес стоит») · 📊 нужен InBody (раз в неделю) · 💰 пакет оплачен не полностью · 📏 нужен замер тела (раз в неделю) · ⏳ давно не посещал (≤1 сеанса за неделю) · ⭐ взять отзыв на предпоследнем сеансе.
  - Ручные: 🚩 проблемный клиент · ⚠️ требует внимания · ❄️ заморозка · 📷 не снимать на фото/видео · 🛑 стоп, не обслуживаем · 💸 требует возврата.
  - **Полоса абонемента («батарейка»)**: % = оставшиеся сеансы текущего (основного) абонемента; заливка слева направо, незакрашенное справа белое; если срок кончился и клиент ходит по доп. 2 месяцам — незакрашенное чёрное. Палитра (доп. правки Сергея, фон пастель / полоса насыщенная): фиолетовый #EDE9FE доп. срок · красный #FEE2E2 последний сеанс · оранжевый #FFEDD5 меньше 4 сеансов · жёлтый #FEF3C7 40–60% · зелёный #DCFCE7 от 3 сеансов до 60% · голубой #DBEAFE до 2 сеансов. Пороги — в Настройках.
  - **Основной абонемент**: если у клиента >1 абонемента — в КК кнопка выбора основного; он автоматически выбирается при записи; пока основной активен, срок других не истекает (механика — вопрос).
  - Фильтр/доска для клиентов со статусом «Заморожен» (уточняется).
  - **Ответы Сергея 02.12:**
    - Палитра «Доп правок» заменяет первый вариант (светло-зелёного нет): голубой → зелёный → жёлтый → оранжевый → красный, фиолетовый — доп. срок.
    - Дыра в шкале (напр. пакет 20, осталось 6): жёлтый, пока не останется ≤4 сеансов, дальше оранжевый.
    - Процент — по сумме ВСЕХ сеансов абонемента (Vacu 12 + RS 12 = 24). Полоса разбита делениями по сеансам (скрин Сергея).
    - Основной абонемент: если второй уже активирован — его срок на паузе (как заморозка); не активирован — ждёт.
    - Метки: 🍏 — РУЧНАЯ (позже автоснятие, когда диетолог провёл работу). 📈 — между двумя последними InBody < 300 г. ⭐ — в Настройках выбор: на предпоследнем сеансе / когда остался последний. 💰 — выключена до появления частичной оплаты/рассрочки.
    - Старые метки (включая «Смена меню», «Требует внимания» диетолога, card_style) — в архив, нигде не мешают. Пока только новые метки из списка.
    - ❄️ / заморозка: отдельная воронка «Заморозка» в Воронке — карточка клиента попадает туда автоматически при заморозке, после разморозки или конца срока заморозки возвращается в свою воронку/этап (см. crm-leads). В списке Клиентов — фильтр «Заморожен».
    - Скрин-образец карточки Сергея (02.12): полоса с делениями сверху, ФИ крупно, три кружка, слева автометки 2×4, справа ручные 2×3. Эмодзи на скрине — набросок; источник — список в тексте, в Настройках эмодзи меняется.
- **30.11.2026 — единые метки и ответственный диетолог (обсуждаем, ТЗ не собирать до «собирай»).** Сергей:
  - Объединить цветовые этикетки брони (`crm_booking_labels`, Настройки → Занятия и расписание) с метками (Настройки → Метки: `crm_client_auto_labels` + `crm_client_tags`). Одна настройка, логика: автоматические и ручные.
  - У клиента три ответственных: **менеджер** (кто завёл клиента в систему), **кассир** (кто продал абонемент — относится только к абонементу), **диетолог** (новое поле). Решение 25.11 «диетолога и кассира пока не разделять» этим заменяется.
  - Две новые метки, которые ставятся **только из отчёта диетолога**: «Смена меню», «Требует внимания» (название/цвет меняются в Настройках).
  - Подробности отчётов — reports.md (30.11), ПКМ в Расписании — crm-schedule.md (30.11).
  - **Решения Сергея 30.11:**
    - Метки: одна метка на клиента (этикетка «Замер тела» и автометка «Замер тела» — одно и то же); на брони видна сама; ручные можно ставить и на клиента, и на конкретную запись. Автометки показываются эмодзи, ручные — цветными насечками (вид в Расписании — crm-schedule.md 30.11). В Настройках у каждой метки должен быть смайлик (для авто) / цвет (для ручных).
    - Диетолога назначают **вручную** (КК и отчёт диетолога), в списке — сотрудники с должностью «Диетолог».
    - Менеджер (кто завёл) у клиентов из Fitbase — **пока пусто**.
    - «Смена меню» / «Требует внимания» снимает диетолог вручную; видны везде (КК, Расписание, заявка).
- **27.11.2026 — ошибки импорта истории (прогон 23.11, записано, в «финальный переход»):** 2 договора клиента 168 (contract 560, 561) не встали — `crm_client_plans.purchased_at` NOT NULL, а в Fitbase дата пустая (подставлять дату создания договора); возврат клиента 4 (step 115, услуга item 36) без найденной продажи.
- **27.11.2026 — ФИНАЛЬНЫЙ ПЕРЕХОД С FITBASE (записано, ТЗ не собирать до «собирай»).** Одним пакетом перенести из Fitbase всё, что ещё живёт только там, и выключить синки с Fitbase: клиенты, визиты клиентов (в карточку), примерное расписание (в наше Расписание), покупки/абонементы, InBody и замеры, прочие синки. Общий список — `docs/QUEUE.md`, строка «Финальный переход». Здесь: **визиты клиентов в карточку клиента** — сейчас визитов нет ни у одного клиента (Сергей, 27.11), хотя импорт истории (`fitbaseHistoryImport.ts`, `crm_visit_history`) их должен был тянуть — разобраться, почему пусто; клиенты — дотянуть недостающих; без визитов не работает автоматизация воронок (условия «последний визит», «пришла на пробное»).
- **(на паузе, 26.11.2026) Право на изменение дат абонемента** (`crm.plan_edit_dates`) — не входило в задачу 109, отложено.
- **(записано 25.11.2026, сводка незакрытых задач, решения Сергея)**
  - **Метки — все в Настройках.** Системные (их ставит система): новый клиент, замеры InBody, замеры тела, редко ходит, нужна оплата, кончился абонемент, кончается абонемент, давно не ходит, частичная оплата, просрочка по оплате. У каждой в Настройках: **название задаётся вручную**, вкл/выкл, цвет. Ручные метки (теги клиента) — там же: создать / название / цвет / архив. Сейчас таблица `crm_client_auto_labels` уже есть (task 93: is_active, color, params), но название не редактируется и нет «нужна оплата» / «частичная оплата» / «просрочка по оплате» (две последние — после рассрочки в Кассе).
  - Метки, которых нет в списке Сергея (last_session, weight_plateau, incomplete_profile, birthday) — остаются в Настройках, по умолчанию выключены (предложение Claude).
  - **Интервал замеров — настройка:** InBody и замер тела раз в неделю; в Настройках задаётся «через сколько дней делать замер» (отдельно InBody и тело). Таймер в карточке и метки measure_inbody / measure_body берут эти значения.
  - Карточка: task 97 в работе (новый макет, окно абонемента, лента «Действия», фикс посещений, право clients.log) — эти пункты из таблицы не дублировать.
  - Раздел «Записи» в карточке с «сгоревшими» — после task 97.
- **(записано 25.11.2026, пришло в чат «CRM: расписание») Абонементы в карточке клиента:**
  - **Стоимость** на каждом абонементе — сколько клиент заплатил (из продажи).
  - **4 даты на каждом абонементе** (сейчас частично есть только у активного): дата покупки → дата активации → дата предварительного окончания (за 10 дней до реального; для напоминаний) → дата окончания и в скобках окончание с доп. сроком (у Сергея доп. срок 2 месяца, задаётся в Настройках, в шаблоне абонемента).
  - **Баг: посещения не попадают во вкладку «Посещения»** — у абонемента «VACU 12+RS12» использовано 1 из 12 (11/12), а во вкладке «Нет посещений». Проверить GET /clients/:id/visits (task 94): брони attended из crm_bookings не находятся.
  - **Окно абонемента (модальное)** — клик по абонементу в карточке клиента открывает его окно (сейчас не открывается): состав и остатки, все даты, стоимость, заморозки, история посещений именно по этому абонементу; изменение срока действия (даты окончания / доп. срока) — только у тех, кому разрешено правом в Настройках (новое право, например crm.plan_edit_dates), с записью в журнал и в комментарии клиента.
  - **Такое же окно в Настройках → Абонементы** (шаблон): без посещений, общие настройки шаблона; изменения действуют только на новые продажи — проданные абонементы клиентов не меняются (все параметры копируются в абонемент клиента при продаже: состав, сроки, доп. срок, заморозка, ограничение по дням/времени, цена).
- **(task 94, отложено) Абонементы в карточке:** у каждого — **стоимость** (сколько заплатил, из продажи) и **открытие абонемента** (клик → модальное окно PlanDetailModal: состав, остатки, сроки, история заморозок из crm_client_comments kind='freeze'/'unfreeze', история посещений по абонементу, кнопки Заморозить/Разморозить/Распределить). Нужна колонка `price` в `crm_client_plans` или join с `crm_sale_items`.
- **(task 94, отложено) Метки клиента:** «Неполный платёж» НЕ входит — делать вместе с рассрочкой/долгами отдельной задачей.
- **Профиль клиента: раздел «Записи» (перенесено из crm-schedule.md, требования 23.11.2026, ТЗ не собирать до команды)** — в карточке клиента CRM: дата и время записи, выбранные аппараты по времени (напр. 14:00 Vacu, 14:40 Rollshape), статус посещения, история записей включая «сгоревшие».

- **Мультифилиальность — план переезда (оценка 23.11.2026, делаем позже, отдельным чатом «Мультифилиальность»):** объём — 2–3 задачи Claude Code + 1 SQL.
  - Уже есть: `branch_id` во всех таблицах CRM; `app_users.branch_id` и `all_branches`; карточка филиала (`crm_branches`) и часы работы по дням (`crm_branch_hours`, задача 83).
  - Переделать:
    - константа `BRANCH_ID` на сервере (~200 мест в 15 файлах: crm, crmLeads, control, control2, manager, pbx, checkin, jobs…) → филиал из выбора сотрудника / сессии;
    - SQL-функции с вшитым первым филиалом и часовым поясом `Asia/Yekaterinburg` (`crm_pick_device`, `crm_day_hours`, `crm_booking_*`) → филиал параметром, пояс из `crm_branches.timezone`;
    - `crm_settings` сейчас общие → решить, какие настройки свои у филиала (правила отмены, этикетки, шаг сетки);
    - синк Fitbase и агент воронки привязаны к одному клубу;
    - переключатель филиала в шапке + правило «сотрудник видит только свой филиал, если не all_branches»;
    - кнопка «Добавить филиал» в Настройки → Филиал.
  - Решить до старта: (1) общая ли база клиентов; (2) работает ли абонемент одного филиала в другом; (3) общий ли склад; (4) своя ли кассовая смена у филиала (скорее да).
  - Правило до переезда: в новых ТЗ не вшивать филиал и часовой пояс заново.
- Вкладка «Воронка» (сейчас заглушка) и лента активности в карточке клиента — идеи из Frappe (`docs/crm-reference-map.md`).
- **(записано 24.11.2026) Хвосты справочника и импорта (делает Сергей, без кода):** цена «Безлимита», дни заморозки у абонементов, партии товаров с розничной ценой (Шоппер — 1000 ₸); ночной импорт истории в cron-job.org (`/run/fitbase-history-import?kind=nightly`, 03:00); выяснить статус визита Fitbase **8** (сейчас пишется как unknown).
- **(записано 24.11.2026) Мусорные записи клиентов:** отчёт есть (`GET /kviz/api/crm/clients/junk-report`, только admin) — ждёт решения Сергея: архив / переименование / оставить.
