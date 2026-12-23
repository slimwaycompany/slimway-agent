# Модуль: Сервис (паспорт аппаратов и ТО)

Чат в claude.ai: «Разложить список правок 23.12 по ТЗ» · Файл: `docs/modules/service.md`

## Назначение
Паспорт каждого аппарата, метки обслуживания, отчёты о работах и блокировка записи, если ТО просрочено. Для управляющего филиала и Сергея.

## Где код
- **`src/core/deviceService.ts`** — ядро: `checkSql188` (guard, кэш флага), `evaluateDevices(branchId)` (оценка меток × аппаратов, блокировка, создание задач), `triggerEvaluate` (throttle 10 мин), `closeLabelDone`, `snoozeLabelUnblock`
- **`src/http/service.ts`** — `buildServiceRouter()`: GET `/kviz/api/service/devices`, POST `labels/:id/done`, `labels/:id/unblock`, `labels/:id/manual`; GET/POST/PATCH `/kviz/api/service/label-types`
- **`src/core/permissions.ts`** — блок `service`: `service.labels` (view/edit), `service.labels.status` (action), пресеты branch_manager / hall_admin
- **`src/http/crm.ts`** — `realByType` включает `blocked_at`; labels embed в schedule/day (guarded); PATCH device guard (если blocked_at и не disabled → 400)
- **`src/http/important.ts`** — `device_blocked` kind: аппараты с `blocked_at` попадают в «Важное»
- **`kviz/client/src/pages/crm/SchedulePage.tsx`** — `DeviceLabelsModal`: цветные точки меток на заголовке колонки, иконка замка при блокировке, тост при записи на заблокированный аппарат, кнопки «Выполнено» и «Снять на сутки»; `useLive(['service'])` реагирует на эвалуацию
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `DeviceLabelTypesSection` + `LabelTypeModal`: список типов меток (имя, цвет, дни, сессии, блок через ч), создание, редактирование; nav-пункт `device-labels`

## Таблицы
- `crm_devices`: добавлены `blocked_at` (timestamp), `blocked_prev_status` (text) — SQL-188
- `crm_device_label_types`: id, code, name, color, device_types (text[]), by_days, by_sessions, block_after_hours (default 24), sort, is_active — SQL-188
- `crm_device_labels`: id, device_id, label_type_id, counted_from, due_since, snoozed_until, task_card_id — SQL-188
- `crm_device_service_log`: device_id, label_id, kind (done|unblock|manual), actor, note, sessions_count — SQL-188

## Ключевые решения
- **SQL-188 guard** — `checkSql188()` кэширует результат (пробует SELECT из `crm_device_labels`); до выполнения SQL вся функциональность молча пропускается, сервер работает как раньше.
- **evaluateDevices** — per-branch lock `device_eval_${branchId}` (60 s); после оценки `emitLive({topic:'schedule'})` и `emitLive({topic:'service'})`.
- **Метка висит на аппарате, а не на карточке записи.** `by_days` — дней с `counted_from`; `by_sessions` — count attended bookings на этом аппарате после `counted_from`.
- **block_after_hours** — через столько часов после `due_since` аппарат блокируется (status → repair, `blocked_at` выставляется). Снять блок без выполнения ТО может только admin, branch_manager или hall_admin; с выполнением — те же + edit-пермишн.
- **snoozed_until** — 24-часовое разблокирование (от «Снять на сутки»); нужен обязательный комментарий.
- **Права:** `service.labels` view — видит метки; edit — закрывает; `service.labels.status` — снимает на сутки. Плюс admin или head_of_branch обходят проверку прав.
- Метка висит на аппарате, а не на карточке записи (Сергей, 23.12.2026).
- Старые записи на заблокированном аппарате не трогать.
- Виртуальные аппараты (`is_virtual=true`) не участвуют в метках.

## Мобильная версия
- `DeviceLabelsModal` — `flex-end` выравнивание на ≤640 (bottom sheet).

## Сделано

### 23.12.2026 · ТЗ 188 · Метки обслуживания — ядро, API, расписание, настройки, Важное
Создан `src/core/deviceService.ts`, `src/http/service.ts`. Добавлен блок `service` в PERM_CATALOG и ACCESS_CATALOG. В `crm.ts`: guard перед изменением статуса заблокированного аппарата, embed меток в schedule/day, `triggerEvaluate` из cron расписания. В `important.ts`: новый kind `device_blocked`. В SchedulePage: `DeviceLabelsModal`, цветные точки, тост при записи. В SettingsPage: `DeviceLabelTypesSection`. Cron-эндпоинт `/run/device-maintenance` (раз в 30 мин). Ждёт SQL-188.

## Открытые баги
- нет

## Открытые баги
- нет

## Следующее
- **ТЗ 189** — вкладка «Сервис» (паспорт аппарата, дата покупки/установки, серийный номер, журнал обработок из `crm_device_service_log`, свободные поля). Ждёт SQL-189.
- **SQL-188** должен быть выполнен Сергеем перед тестированием ТЗ 188.
