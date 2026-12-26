# Модуль: Сервис (паспорт аппаратов и ТО)

Чат в claude.ai: «Разложить список правок 23.12 по ТЗ» · Файл: `docs/modules/service.md`

## Сделано

### 26.12.2026 · task 237 · Правила ТО перенесены в ServicePage

**`src/core/permissions.ts`**: добавлен `service.rules` в `PERM_CATALOG` (service-блок) и `ACCESS_CATALOG`; добавлен в пресет `branch_manager` (view+edit).

**`src/http/service.ts`**:
- `canRules(session, action)` — helper для проверки `service.rules view/edit`.
- `GET /service/label-types` — расширена проверка: принимает `service.rules view`, `settings.devices view`, `service.labels edit`.
- `POST /service/label-types` — переведён на `settings.devices edit` (ранее `service.labels edit`).
- `PATCH /service/label-types/:id` — стал appearance-only (name/color/emoji/sort/is_active), требует `settings.devices edit`; audit action `update_appearance`.
- `PATCH /service/label-types/:id/rules` — NEW: rule-поля (by_days/by_sessions/block_after_hours/device_types), требует `service.rules edit`; before/after audit log; вызывает `evaluateAllBranches`.
- `GET /service/label-types/:id/impact` — NEW: предпросмотр последствий изменения правила (current_overdue, after_overdue, would_block_now); расчёт по by_days.
- `GET /service/label-types/:id/device-overrides` — NEW: список per-device настроек для данного типа метки (SQL-208 guard).
- `GET /service/device-types` — NEW: список типов аппаратов (`code, name`) для multi-select в форме правила.

**`kviz/client/src/pages/crm/ServicePage.tsx`**:
- Тип `Section` расширен: `'devices' | 'report' | 'log' | 'rules'`.
- Добавлены `canRulesView` и `canRulesEdit` из `SW_ACCESS['service.rules']`.
- Вкладка «Правила ТО» в переключателе секций (видна при `canRulesView`).
- Компонент `RulesTab` — загружает типы меток и типы аппаратов, рендерит `RuleTypeRow` на каждый тип.
- Компонент `RuleTypeRow` — inline-редактирование: multi-select типов аппаратов, by_days/by_sessions/block_after_hours; дебаунс 400 мс → impact-предпросмотр; `showConfirm` если `would_block_now > 0`; коллапс «Исключения по аппаратам» (read-only таблица).

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`LabelTypeRow`):
- Убраны state: `byDays`, `bySessions`, `blockHours`, `selTypes`; убрана `toggleType`.
- `save()` отправляет только: name, color, emoji, sort, is_active (+ коды/дефолты при создании).
- Убраны секции «Для каких аппаратов» и «Параметры правила»; добавлен info-блок со ссылкой «Сервис → Правила ТО».
- Упрощена инициализация нового draft: `{ isNew: true, is_active: true, sort: N }`.

**`kviz/client/src/tips/tips.ts`**: 5 новых подсказок — `service.rule_days`, `service.rule_sessions`, `service.rule_block`, `service.rules_link`, `service.rules_edit`.

### 26.12.2026 · task 232 · Действие status у service.labels в каталоге доступов
- `src/core/permissions.ts`: действие `status` добавлено к пункту `service.labels` («Снять с блокировки на сутки»). `LEGACY_TO_V3` дополнен ключом `service.labels.status`.

### 26.12.2026 · task 230-3 · snoozeLabelUnblock с проверкой ошибки, emitLive, имена меток, фото: порядок

**`src/core/deviceService.ts`**:
- `snoozeLabelUnblock`: добавлена проверка ошибки update — `throw new Error(updErr.message)` при сбое записи.

**`src/http/service.ts`**:
- `POST /service/labels/:id/unblock`: импортирован `emitLive`. После retry-цикла: если `!ev.ran` — `emitLive({topic:'schedule'})` + `emitLive({topic:'service'})` напрямую. Возвращает `{ok:true, remainingNames:string[]}` — имена оставшихся активных меток аппарата.
- `POST /service/devices/:id/photo`: фикс порядка — сначала загружаем новое фото, потом удаляем старое (было наоборот: старое удалялось до загрузки → при ошибке оставались без фото).

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- `handleUnblock`: после успешного снятия читает `remainingNames` из ответа и показывает `toast.info('Снято. Остались: ...')` если они есть.

### 25.12.2026 · task 231 · unblock-retry, фото: лучшие ошибки, сессии: нули и anti-stale

**`src/http/service.ts`**:
- `POST /service/labels/:id/unblock`: если `evaluateDevices` возвращает `{ran:false}` (расчёт занят), повторяет до 3 раз с паузой 1 с, затем отвечает `ok:true` (пересчёт оставляется следующему тику). Не отвечает 503.
- Загрузка фото `POST /service/devices/:id/photo`: размер >`10MB` → «Файл больше 10 МБ»; неподдерживаемый MIME → «Формат не поддерживается»; ошибка bucket (bucket not found) → «Хранилище не создано, выполните SQL-231».
- `GET /service/devices/:id/sessions`: нулевые дни теперь включаются (генерация всего диапазона UTC+5 дат, fill 0 для отсутствующих).

**`kviz/client/src/pages/crm/ServicePage.tsx`**:
- Генерационный счётчик `sessionsGenRef` — отброс устаревшего ответа при быстром переключении периода.
- Пустое состояние: `total===0` → «Нет сеансов за N дней»; null-данные → «Ошибка загрузки».

### 25.12.2026 · task 231 · closeLabelDone переносит карточку в колонку «Готово»

**`src/core/deviceService.ts`**: `closeLabelDone` находит `is_done=true`-колонку через `column_id → staff_board_columns.board_id`, вызывает `moveCard()` из `src/core/tasks.ts`, эмитирует `emitLive({topic:'tasks'})`. Если на доске нет done-колонки — прямой update `is_done/done_at` (прежнее поведение) + warn в лог.

### 25.12.2026 · task 220 · Паспорт аппарата с вкладками, кнопки, сроки словами, эмодзи меток

**`kviz/client/src/pages/crm/ServicePage.tsx`** — `PassportModal` переписан в 5-вкладочное окно: `passport | labels | log | sessions | files`. Шапка: фото аппарата (upload/remove), тип, номер, горящие метки `DeviceLabelBadge`. Вкладка «Метки и сроки» показывает прогресс-бар и срок словами (`labelDueText`). Вкладка «Сеансы» — столбчатый мини-график + таблица по дням (переключатель 7/30/90 дней), итого total. Вкладка «Файлы» — миниатюры, клик в оверлей. Компонент `DeviceLabelBadge` — унифицированный значок с эмодзи или цветной точкой + статусные цвета. Аппараты переведены на карточки в сетке (`auto-fill minmax(280px,1fr)`). Срок словами: «просрочено на N дн.», «сегодня», «через N дн.», «осталось N сеансов». Все кнопки переведены на `ui-btn ui-btn-{primary/secondary/danger}`.

**`src/http/service.ts`** — `GET /kviz/api/service/devices/:id/sessions` агрегирует по UTC+5 дням (ранее сырые строки), возвращает `{total, days:[{date,count}]}`. Добавлены `POST /devices/:id/photo` и `DELETE /devices/:id/photo`.

**`src/http/crm.ts`** — поле `emoji` добавлено в `labelsByDevice` Map и в select расписания.

**`kviz/client/src/pages/crm/SchedulePage.tsx`** — заголовок колонки: название и метки в одну строку; эмодзи-значок на цветной подложке или цветная точка; «ТО 🔒» и «Ремонт» инлайн; в узком столбце — номер + один значок; >2 меток — первые две + «+N».

**`kviz/client/src/pages/crm/SettingsPage.tsx`** — поле `emoji` в `DeviceLabelTypesSection`.

**`kviz/client/src/pages/crm/feed/Widgets.tsx`** — унифицированные строки виджета: `dateSquare()` слева, значок вида справа; модальные окна для праздников, дней рождения, годовщин; кнопка «Поздравить в ленте»; `firstNonFlagEmoji` (пропускает флаги-регионалы); `fmtDaysFromNow`.

**`kviz/client/src/pages/crm/feed/EventModal.tsx`** — детальный вид события: меню «⋯» с удалением, «Добавить описание», «Поздравить в ленте» с правом `feed.main edit`.

**`src/http/feed.ts`** — `holidaysInRange` добавляет `date`; события дополнены `description, created_by, created_by_name, post_id`; дни рождения и годовщины добавлены `date`; server-side dedup праздника и события с тем же днём+нормализованным названием.

**`kviz/client/src/index.css`** — скрытие полос прокрутки глобально; `.ui-btn-primary` класс; `.body-callout`, `.zone-panel`, `.client-mini-nav` на токены темы.

**`kviz/client/src/pages/measure/ClientPage.tsx`** — все hex/rgba заменены на токены (`--chart-fat`, `--chart-water`, `--chart-cursor`, `--chart-tip-bg`, `--chart-tip-text`, `--brand-tint`, `--brand-border`, `--brand-row`, `--overlay-bg`, `--on-dark`, `--camera-bg`, `--chart-circ-*`).

**`public/ui/tokens.css`** — добавлены `--chart-circ-{chest,glutes,thigh-l,thigh-r,shin-r}`, `--overlay-bg`, `--on-dark`, `--camera-bg`, `--brand-tint`, `--brand-border`, `--brand-row`; dark-overrides для всех circ и brand-tint.

**`kviz/client/src/tips/tips.ts`** — 7 новых подсказок для паспорта и метки-эмодзи.

### 24.12.2026 · task 208 · Метки по аппаратам, серый столбик, сокращения, отчёт сервиса

**`src/core/deviceService.ts`**: добавлен `checkSql208()` (guard на `crm_device_label_settings`); `_doEvaluate` загружает per-device настройки и применяет `is_enabled`/override-поля через `effectiveLt`; `closeLabelDone` сохраняет `task_card_id` и `due_since` в лог (после SQL-208), принимает `skipTaskClose`; добавлен `closeDeviceLabelByTaskCard()` — закрывает метку при завершении задачи. `snoozeLabelUnblock` также сохраняет `task_card_id`/`due_since`.

**`src/http/service.ts`**: исправлен баг в `done-report` (`created_at` → `done_at` в `.order()`); добавлены `GET/PUT /kviz/api/service/devices/:id/label-settings` (per-device настройки меток, guard SQL-208); добавлен `GET /kviz/api/service/report` с фильтрами `from/to/device_id/label_type_id/done_by_user_id` и `format=xlsx` (ExcelJS). Импортирован `checkSql208`.

**`src/http/tasks.ts`**: после `is_done=true` вызывает `closeDeviceLabelByTaskCard()` — закрывает связанную метку (bidirectional, SQL-208 guard).

**`src/http/crm.ts`**: device-types PATCH принимает `short_name` (до 12 символов); `schedule/day` выбирает `short_name` из `crm_device_types` и включает в блок расписания.

**`kviz/client/src/pages/crm/SchedulePage.tsx`**: добавлено `short_name` в `DayBlock`; заблокированный аппарат держит нормальную ширину в dynamic mode (`colNeedsWidth`); штриховка через `--surface-3`/`--surface-2` токены; заголовок колонки: `block.short_name || block.type_code`; убраны fallback-значения `--surface-muted,#f1f5f9`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: `DeviceType.short_name`; форма редактирования типа аппарата — поле «Сокращение» с `Tip`.

**`kviz/client/src/pages/crm/ServicePage.tsx`**: 3 вкладки `Аппараты/Отчёт/Журнал`; блок `LabelSettingsBlock` в PassportModal (настройки меток по аппарату, guard SQL-208); компоненты `ReportTab` (фильтры + xlsx) и `LogTab` (хронолог. журнал); `Section` тип обновлён; аппараты отсортированы: заблокированные → горящие → остальные.

**`kviz/client/src/tips/tips.ts`**: добавлены `service.label.settings`, `service.device.short_name`, `service.report`.

### 24.12.2026 · task 207 · Раздел «Метки» объединяет DeviceLabelTypesSection

`DeviceLabelTypesSection` теперь отображается и через раздел «Метки» (`Настройки → Заявки → Метки`) в составе `LabelsAllSection`. Раздел `device-labels` убран из группы «Студия» в `NAV_GROUPS_DEF`, но старые прямые ссылки (`?s=device-labels`) всё ещё открывают `LabelsAllSection`.

## Назначение
Паспорт каждого аппарата, метки обслуживания, отчёты о работах и блокировка записи, если ТО просрочено. Для управляющего филиала и Сергея.

## Где код
- **`src/core/deviceService.ts`** — ядро: `checkSql188`, `checkSql189`, `checkSql208` (guards, кэш флагов), `evaluateDevices(branchId)`, `triggerEvaluate` (throttle 10 мин), `closeLabelDone` (skipTaskClose flag), `snoozeLabelUnblock`, `closeDeviceLabelByTaskCard`
- **`src/http/service.ts`** — `buildServiceRouter()`:
  - GET `/kviz/api/service/devices` — список аппаратов с метками
  - POST `labels/:id/done` — JSON-only (из расписания)
  - POST `labels/:id/done-report` — multipart: comment + до 10 файлов (из вкладки Сервис)
  - POST `labels/:id/unblock` — снять на сутки
  - POST `labels/:id/manual` — ручная дата (admin)
  - GET/PATCH `/kviz/api/service/devices/:id` — паспорт аппарата (SQL-189 guard)
  - GET/POST `/kviz/api/service/devices/:id/log` — журнал обслуживания
  - GET/PUT `/kviz/api/service/devices/:id/label-settings` — per-device настройки меток (SQL-208 guard)
  - POST/GET `/kviz/api/service/devices/:id/files` — файлы паспорта
  - DELETE `/kviz/api/service/files/:id` — мягкое удаление файла
  - GET `/kviz/api/service/devices/:id/sessions` — сессии по аппарату
  - GET/POST/PATCH `/kviz/api/service/label-types` — типы меток (settings.devices или service.rules view)
  - PATCH `/kviz/api/service/label-types/:id/rules` — правила метки (service.rules edit)
  - GET `/kviz/api/service/label-types/:id/impact` — предпросмотр эффекта правила
  - GET `/kviz/api/service/label-types/:id/device-overrides` — per-device настройки для типа
  - GET `/kviz/api/service/device-types` — список типов аппаратов
  - GET `/kviz/api/service/report` — отчёт о работах (фильтры: from/to/device_id/label_type_id/done_by_user_id/format=xlsx)
- **`src/core/permissions.ts`** — блок `service`: `service.labels` (view/edit/status), `service.passport` (view/edit), `service.rules` (view/edit); TAB_BLOCK включает `service`; пресеты: branch_manager (labels+passport+rules view+edit), hall_admin (labels+passport view), company_manager (passport view)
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
- `crm_device_service_log`: `id, branch_id, device_id, label_type_id, kind (done|unblock|manual), comment, sessions_count, done_at, done_by_user_id, done_by_name` — SQL-188. `task_card_id, due_since` — SQL-208. ⚠️ **Нет `actor`, `note`, `created_at`** — только `done_by_name`, `comment`, `done_at`.
- `crm_device_label_settings`: `device_id, label_type_id` (PK), `is_enabled, by_days, by_sessions, block_after_hours` — SQL-208. Пустое поле берётся из типа метки.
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
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 231 (фото, сводка 7 дней, карточка в «Готово»), 237 (сроки и правила меток только в «Сервисе», в настройках внешний вид).
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 220: п.1 паспорт с вкладками, печать, сеансы по дням, фото (долг 189). Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- **SQL-208** должен быть выполнен Сергеем: таблица `crm_device_label_settings`, колонка `crm_device_types.short_name`, колонки `crm_device_service_log.task_card_id` и `crm_device_service_log.due_since`. До SQL-208 код работает по-старому.
- **SQL-188** и **SQL-189** должны быть выполнены ранее.
- **Bucket `device-files`** в Supabase Storage создать вручную (приватный, доступ через signed URL).
