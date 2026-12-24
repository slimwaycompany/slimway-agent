# Модуль: Сервис (паспорт аппаратов и ТО)

Чат в claude.ai: «Разложить список правок 23.12 по ТЗ» · Файл: `docs/modules/service.md`

## Сделано

### 24.12.2026 · task 207 · Раздел «Метки» объединяет DeviceLabelTypesSection

`DeviceLabelTypesSection` теперь отображается и через раздел «Метки» (`Настройки → Заявки → Метки`) в составе `LabelsAllSection`. Раздел `device-labels` убран из группы «Студия» в `NAV_GROUPS_DEF`, но старые прямые ссылки (`?s=device-labels`) всё ещё открывают `LabelsAllSection`.

## Назначение
Паспорт каждого аппарата, метки обслуживания, отчёты о работах и блокировка записи, если ТО просрочено. Для управляющего филиала и Сергея.

## Где код
- **`src/core/deviceService.ts`** — ядро: `checkSql188`, `checkSql189` (guards, кэш флагов), `evaluateDevices(branchId)`, `triggerEvaluate` (throttle 10 мин), `closeLabelDone`, `snoozeLabelUnblock`
- **`src/http/service.ts`** — `buildServiceRouter()`:
  - GET `/kviz/api/service/devices` — список аппаратов с метками
  - POST `labels/:id/done` — JSON-only (из расписания)
  - POST `labels/:id/done-report` — multipart: comment + до 10 файлов (из вкладки Сервис)
  - POST `labels/:id/unblock` — снять на сутки
  - POST `labels/:id/manual` — ручная дата (admin)
  - GET/PATCH `/kviz/api/service/devices/:id` — паспорт аппарата (SQL-189 guard)
  - GET/POST `/kviz/api/service/devices/:id/log` — журнал обслуживания
  - POST/GET `/kviz/api/service/devices/:id/files` — файлы паспорта
  - DELETE `/kviz/api/service/files/:id` — мягкое удаление файла
  - GET `/kviz/api/service/devices/:id/sessions` — сессии по аппарату
  - GET/POST/PATCH `/kviz/api/service/label-types` — типы меток (admin)
- **`src/core/permissions.ts`** — блок `service`: `service.labels` (view/edit/status), `service.passport` (view/edit); TAB_BLOCK включает `service`; пресеты: branch_manager (labels+passport view+edit), hall_admin (labels+passport view), company_manager (passport view)
- **`src/http/kviz.ts`** — `/kviz/api/badges` возвращает `service_alert` (count blocked devices)
- **`src/http/shell.ts`** — вкладка Сервис (tab-btn, pane, choice-btn, иконка шестерёнки), `hasService` проверка
- **`public/shell-app.js`** — `serviceCreated`, `serviceAlertCount`, `showTab('service')`, `ALL_TABS_ORDER`, badge обновление
- **`kviz/client/src/pages/crm/ServicePage.tsx`** — React-страница: секции «Горит» и «Аппараты»; модали DoneModal (с файлами), UnblockModal, AddWorkModal, PassportModal (паспорт + журнал + файлы)
- **`src/http/crm.ts`** — `realByType` включает `blocked_at`; labels embed в schedule/day (guarded); PATCH device guard
- **`src/http/important.ts`** — `device_blocked` kind
- **`kviz/client/src/pages/crm/SchedulePage.tsx`** — `DeviceLabelsModal`
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `DeviceLabelTypesSection`
- **`kviz/client/src/tips/tips.ts`** — подсказки `service.label.done`, `service.label.unblock`, `service.log.add`, `service.passport.field`, `service.passport.print`

## Таблицы
- `crm_devices`: `blocked_at` (timestamp), `blocked_prev_status` (text) — SQL-188; `serial_number`, `model`, `supplier`, `purchased_at`, `installed_at`, `warranty_until` (date), `passport_extra` (jsonb `[{label,value}]`), `notes` (text) — SQL-189
- `crm_device_label_types`: id, code, name, color, device_types (text[]), by_days, by_sessions, block_after_hours (default 24), sort, is_active — SQL-188
- `crm_device_labels`: id, device_id, label_type_id, counted_from, due_since, snoozed_until, task_card_id — SQL-188
- `crm_device_service_log`: `id, branch_id (обязательна), device_id, label_type_id, kind (done|unblock|manual), comment, sessions_count, done_at, done_by_user_id, done_by_name` — SQL-188. ⚠️ **Нет `actor`, `note`, `created_at`** — только `done_by_name`, `comment`, `done_at`.
- `crm_device_files`: `id, device_id, service_log_id (nullable), path, name, mime, size_bytes, uploaded_by_name, uploaded_at, is_deleted` — SQL-189. ⚠️ **Нет `created_at`** — только `uploaded_at`; сортировка по `uploaded_at`.

## Ключевые решения
- **SQL-188 guard** — `checkSql188()` кэширует результат (пробует SELECT из `crm_device_labels`); до выполнения SQL вся функциональность молча пропускается.
- **SQL-189 guard** — `checkSql189()` аналогично пробует `crm_device_files`; паспортные эндпоинты возвращают 503 до выполнения SQL.
- **done-report** — multipart эндпоинт; вызывает `closeLabelDone`, затем ищет свежую запись лога и прикрепляет файлы к ней. JSON `done` эндпоинт сохранён для обратной совместимости с расписанием.
- **Storage bucket**: `device-files` (не `service-files`). Signed URL на 600 сек, проверяется branch + право.
- **evaluateDevices** — per-branch lock `device_eval_${branchId}` (60 s); после оценки `emitLive({topic:'schedule'})` и `emitLive({topic:'service'})`.
- **Метка висит на аппарате, а не на карточке записи.** `by_days` — дней с `counted_from`; `by_sessions` — count attended bookings на этом аппарате после `counted_from`.
- **block_after_hours** — через столько часов после `due_since` аппарат блокируется.
- **snoozed_until** — 24-часовое разблокирование; нужен обязательный комментарий.
- **Права:** `service.labels` — метки; `service.passport` — паспорт; admin и head_of_branch обходят оба. Файлы удаляет только admin или head_of_branch (мягкое удаление).
- **device-files** — Storage bucket (переименован с `service-files`); доступ только через signed URL (600 сек), проверяется branch+право перед выдачей.
- Виртуальные аппараты (`is_virtual=true`) не участвуют в метках.
- Старые записи на заблокированном аппарате не трогать.

## Мобильная версия
- `DeviceLabelsModal` — `flex-end` выравнивание на ≤640 (bottom sheet).
- `ServicePage` — колонка flex, Card-карточки, переключатель секций вверху — работает на 375px.

## Сделано

### 24.12.2026 · task 202 · Верные колонки service_log и device_files, bucket device-files
**`src/http/service.ts`**: GET `/devices/:id/log` теперь выбирает реальные колонки (`done_by_name`, `comment`, `done_at`) и добавляет алиасы `actor`/`note`/`created_at` в ответе для клиента. POST лога: `done_by_name, done_by_user_id, comment, done_at, branch_id` — не `actor, note, created_at`. `'service-files'` → `'device-files'` везде. GET `/devices/:id/files`: select `uploaded_at`, order по `uploaded_at`. GET `/devices/:id/sessions`: `crm_clients(full_name)`. GET `/devices/:id`: добавлен `labels: []` в ответ (экран не падал на `.length`).

### 23.12.2026 · ТЗ 188.1 · Метки обслуживания — исправления и улучшения
Исправлено 5 блоков:
1. **0 дней = сразу**: `checkFires` теперь принимает `by_days=0`; `blockHours` через явный null-check (`!= null`) вместо `|| 24`; клиент валидирует отрицательные значения.
2. **Проверка всех филиалов сразу**: `evaluateDevices` возвращает `EvalStats`; добавлен `evaluateAllBranches()` в `service.ts`; POST/PATCH типов меток вызывают его; новый `POST /kviz/api/service/evaluate` (admin); «Пришёл» в `crm.ts` вызывает `evaluateDevices` по branch без throttle; `/done` и `/unblock` возвращают 503 если evaluator залочен.
3. **Колонки `crm_device_service_log`**: исправлены в `closeLabelDone` / `snoozeLabelUnblock` / `/manual`: `branch_id`, `label_type_id`, `comment`, `done_by_user_id`, `done_by_name`, `done_at`.
4. **Аккордеон типов меток**: `DeviceLabelTypesSection` + `LabelTypeModal` заменены на `LabelTypeRow`-аккордеон; авто-код через `toCode()`, кнопка «Проверить сейчас».
5. **sw.js**: клон до `caches.open` (fix «Response body is already used»).

### 23.12.2026 · ТЗ 189 · Вкладка Сервис, паспорт аппарата, отчёты о работах с фото
Добавлена `service.passport` в PERM_CATALOG/ACCESS_CATALOG/TAB_BLOCK/пресеты. `checkSql189()` в `deviceService.ts`. В `service.ts`: эндпоинты паспорта (GET/PATCH device), журнала (GET/POST log), файлов (POST/GET/DELETE), сессий (GET), done-report (multipart). В `kviz.ts`: `service_alert` в `/kviz/api/badges`. В `shell.ts`: иконка, таб, pane, choice-btn, `hasService`. В `shell-app.js`: `serviceCreated`, `serviceAlertCount`, showTab, pollBadges, SSE, updateBadges. Создана `ServicePage.tsx` (секции Горит/Аппараты, модали DoneModal+файлы, UnblockModal, AddWorkModal, PassportModal). Новые подсказки в `tips.ts`. Ждёт SQL-189 и bucket `service-files` в Supabase.

### 23.12.2026 · ТЗ 188 · Метки обслуживания — ядро, API, расписание, настройки, Важное
Создан `src/core/deviceService.ts`, `src/http/service.ts`. Добавлен блок `service` в PERM_CATALOG и ACCESS_CATALOG. В `crm.ts`: guard, embed меток, `triggerEvaluate`. В `important.ts`: `device_blocked`. В SchedulePage: `DeviceLabelsModal`. В SettingsPage: `DeviceLabelTypesSection`. Cron `/run/device-maintenance`. Ждёт SQL-188.

## Открытые баги
- нет

## Следующее
- **24.12.2026, список Сергея (42 пункта).** ТЗ 202 (паспорт, журнал, хранилище; собрано), ТЗ 208 (свои метки у каждого аппарата, серый столбик, сокращения, отчёт о работе). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **SQL-188** должен быть выполнен Сергеем перед тестированием ТЗ 188.
- **SQL-189** должен быть выполнен Сергеем перед тестированием ТЗ 189 (паспорт, журнал, файлы).
- **Bucket `device-files`** в Supabase Storage создать вручную (приватный, доступ через signed URL).
- **ТЗ 190** — следующее по очереди.
