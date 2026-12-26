# Модуль: CRM — Расписание

Чат в claude.ai: «CRM: расписание» · Файл: `docs/modules/crm-schedule.md`

## Сделано

### 27.12.2026 · task 242 · метки в 09:00 — правильный фильтр филиалов

**`src/core/scheduler.ts`**, слот `client-labels-morning`: `.eq('is_archived', false)` заменено на `.eq('is_active', true)` (колонка `is_archived` не существует → 0 обновлений). Добавлена проверка `error` из суpabase с `throw bErr` — сбой теперь виден в журнале планировщика.

### 26.12.2026 · task 234 · ежедневное обновление меток клиентов

**`src/core/scheduler.ts`**: новый ежедневный слот `client-labels-morning` — запускается при `utcHours >= 4` (09:00 UTC+5), итерирует все активные `crm_branches`, для каждой вызывает `refreshLabelCacheFull(branchId)`.

### 26.12.2026 · task 233 · runFreezeTick в планировщике

- `src/core/scheduler.ts`: добавлен ежечасный слот `intervalSlot(now, 60)` → `runFreezeTick()` из `src/core/freeze.ts`. Активирует запланированные заморозки и завершает истёкшие. Также вызывается в ежедневном проходе.

### 25.12.2026 · task 231 · Шапка по центру, заблокированные/снятые аппараты, промокод

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- Шапка колонки: убран `flex:1` у названия (разъезжался в крайние точки), добавлено `flexShrink:1,minWidth:0` — название и значки меток теперь прижаты к центру; длинное название обрезается многоточием.
- Заблокированный аппарат (`blocked_at` заполнен) больше не прячется из сетки: отображается серым столбиком «Нужно ТО: <метка>», новые записи на него невозможны (клик-гард `isBlocked`), старые записи видны.
- Аппарат только с «снятой» меткой (`blocked_at` + нет активных меток, только `snoozed_labels`) получает бледный значок «⏰ до ДД.ММ ЧЧ:ММ», записи разрешены.
- Добавлены `DeviceInfo.snoozed_labels?` и `emoji?: string | null` в интерфейс.

**`src/http/crm.ts`**:
- `GET schedule/day`: метки с `snoozed_until > now()` исключаются из активных меток; помещаются отдельно в `snoozed_labels` на объект аппарата в ответе.
- Поле `promo_usages` в промокодах: `.eq('promo_id', promo.id)` вместо `.eq('promo_code_id', promo.id)` (колонка называется `promo_id`).

### 24.12.2026 · task 208 · Серый столбик, short_name в колонках

**`kviz/client/src/pages/crm/SchedulePage.tsx`**: `DayBlock` получил поле `short_name`; заблокированный аппарат держит нормальную ширину в dynamic mode (`colNeedsWidth = devBookings.length > 0 || isBlocked`); фон колонки заблокированного — штриховка `repeating-linear-gradient(45deg, --surface-3 … --surface-2)`; заголовок колонки: `block.short_name || block.type_code`; убраны все fallback-значения `--surface-muted,#f1f5f9`.

**`src/http/crm.ts`**: device-types PATCH принимает `short_name` (до 12 символов, null если пустая строка); `schedule/day` выбирает `short_name` из `crm_device_types` и включает в блоки расписания.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: интерфейс `DeviceType` получил `short_name`; форма редактирования типа аппарата — поле «Сокращение» с `Tip id="service.device.short_name"`.

### 24.12.2026 · task 207 · Пробные записи вынесены в раздел «Метки»

Блок «Пробные записи» (`schedule.trial_color`, `schedule.trial_enabled`) удалён из `ClassesSection` и перенесён в `TrialSettingsBlock` в разделе `Настройки → Заявки → Метки`. Блок имеет собственную кнопку «Сохранить», вызывает `PUT /kviz/api/crm/settings/classes` с теми же двумя ключами.

## Назначение
Вкладка «Расписание»: запись клиентов на аппараты по абонементам/услугам, бронь аппаратов, отметка «Пришёл» и списание сеансов.

## Где код
- `kviz/client/src/pages/crm/SchedulePage.tsx` — главная страница расписания: сетка блоков по видам аппаратов, карточки броней (badge-этикетки), форма записи, детальная модалка, SMS-диалог
- `kviz/client/src/pages/crm/SettingsPage.tsx` — `ClassesSection`: правила отмены, шаг сетки по видам, цветовые этикетки (short_name); `BranchSection`: реквизиты филиала, часы работы по дням
- `src/http/crm.ts` — API расписания (schedule/day с `crm_day_hours` RPC, client-options, free-devices, suggest, bookings CRUD), API этикеток (short_name), GET/PUT settings/classes, PATCH device-types, GET/PUT /kviz/api/crm/branch

## Таблицы
- `crm_schedule_notes` — заметки менеджеров на день: id, branch_id, note_date (date), text, author (display_name), author_user_id (text), is_deleted (soft delete), edited (bool), created_at, updated_at
- `crm_bookings` — брони: device_id, group_id (связка фаз), client_id, client_plan_id/item_id, plan_id (для бесплатных), kind (plan/free), status (booked/confirmed/attended/no_show/late_cancel/cancelled), starts_at/ends_at UTC, session_burned, note, trainer, cancel_reason; exclusion constraint по device_id + tsrange на пересечение, exclusion по client_id + tsrange
- `crm_booking_labels` — этикетки: name, short_name (1–4 символа), color (hex), sort, is_active, is_system
- `crm_booking_label_links` — связь брони и этикеток
- `crm_device_types.grid_step_minutes` — шаг сетки в минутах (по умолчанию null → берётся session_minutes+10)
- `crm_settings`: `schedule.day_start` / `schedule.day_end` — запасной fallback когда `crm_day_hours` вернул null; `lessons.*`, `labels.*`
- `crm_branches` — реквизиты: legal_name, bin, country, city, address, phone, timezone, currency, language, socials (jsonb)
- `crm_branch_hours` — часы работы: branch_id, weekday (1–7, пн=1), is_open, open_time, close_time
- `crm_branch_hours_exceptions` — особые дни: branch_id, day (date), is_open, note; `GET/POST/DELETE /kviz/api/crm/branch/exceptions`; `schedule/day` возвращает `special_day: { is_open, note } | null`
- `crm_devices.is_virtual` — булев флаг; виртуальные аппараты не выдаются в `GET /devices` (настройки/отчёты), но возвращаются в `schedule/day` как `virtual_devices` и в `free-devices?include_virtual=1`
- RPC: `crm_booking_create`, `crm_booking_set_status`, `crm_booking_cancel`, `crm_booking_move`, `crm_day_hours(p_date)` → (is_open, open_time, close_time)

## Сделано

### 24.12.2026 · task 209 · один перенос на запись, метки клиента, меню справа

**`src/core/permissions.ts`**: `schedule.reschedule` добавлен в пресеты `branch_manager` и `rop`.

**`src/http/crm.ts`**:
- `/move-with-task`: право изменено с `schedule.reschedule_task` на `schedule.book`; добавлена проверка `moves_count >= 1` (409 без права `schedule.reschedule`); после RPC инкрементирует `moves_count` по `group_id`.
- `/move`: аналогичная проверка `moves_count` для переносов на другую дату; инкремент после RPC.
- `/overdue-bookings`: добавлено `moves_count` в SELECT.
- `/clients/:id/tags` POST/DELETE: добавлено `emitLive({ topic: 'schedule' })`; право расширено — `schedule.book` теперь тоже разрешает.

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- `BookingData` и `OverdueBooking`: добавлено поле `moves_count?: number`.
- Главный компонент: `canReschedule = usePerm('schedule.reschedule', 'edit')`.
- `NoShowOutcome`: props `movesCount?/canReschedule?`; при `moves_count >= 1` и нет права — блокирующее сообщение вместо кнопки.
- `BookingDetailModal`: удалены `canRescheduleFuture`/`canRescheduleTask`, добавлен `canReschedule`; панель «Перенести» — всегда `/move-with-task`, дата любая, причина обязательна, кнопка блокируется при `moves_count >= 1 && !canReschedule`; кнопка «⋯» открывает правую панель (zIndex 202) с авто-метками (read-only), метками клиента (toggle → `crm_client_tag_links`), метками записи (toggle → `crm_booking_tag_links`), тренером, отменой; Esc / клик-мимо / крестик закрывают панель; на телефоне — полный экран.

### 24.12.2026 · task 206 · пробные включены по умолчанию; GET classes для schedule.main; crmLeads upsert
- **`src/http/crm.ts`:** `GET /settings/classes` доступен для `schedule.main` (не только `settings.classes`).
- **`kviz/client/src/pages/crm/SettingsPage.tsx`:** `bool('schedule.trial_enabled', false)` → `true`.
- **`src/http/crmLeads.ts`:** upsert `crm_settings` — `onConflict: 'branch_id,key'` (было `'key'`).

### 24.12.2026 · task 202 · Пробные настройки теперь сохраняются; upsert с branch_id
**`src/http/crm.ts`**: `CLASSES_KEYS` добавлены `'schedule.trial_color'` и `'schedule.trial_enabled'`; `keyMap` маппит их (hex-цвет / bool). `PUT settings/classes` теперь проверяет каждую upsert на `.error` и использует `onConflict: 'branch_id,key'`; GET фильтрует по `branch_id`. Неизвестный ключ → 400.

### 24.12.2026 · task 195 · Пробные занятия и короткие имена колонок

**`kviz/client/src/pages/crm/SchedulePage.tsx`**: `BookingCard` получил проп `trialColor?: string | null`; `isTrial = kind==='free' && plan_name.includes('проб')`; при `isTrial` — рамка `2px solid trialColor`. Загрузка `schedule.trial_color` и `schedule.trial_enabled` из `GET /kviz/api/crm/settings/classes` через `useCachedApi`. Колонки аппаратов: `type_code.toLowerCase() + ' ' + number` (полное название в `title`).

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`ClassesSection`): секция «Пробные записи» — чекбокс `schedule.trial_enabled` + color picker `schedule.trial_color`; сохраняются вместе с остальными настройками через `PUT /kviz/api/crm/settings/classes`.

### 23.12.2026 · ТЗ 188 · Метки обслуживания — расписание
`SchedulePage.tsx`: интерфейс `DeviceInfo` добавлены `blocked_at`, `labels[]`. Кнопка с цветными точками меток открывает `DeviceLabelsModal`; иконка замка на заблокированном аппарате; тост при попытке записи. `useLive(['service'])` → перезагрузка дня при эвалуации. Ошибка `DEVICE_BLOCKED` при подтверждении формы. В `crm.ts`: `realByType` включает `blocked_at`; labels embed в schedule/day с guard checkSql188 + triggerEvaluate.

### 22.12.2026 · task 180 · Железные дни/часы, основной абонемент и пауза, быстрое листание

**`src/core/mainPlan.ts`** (новый): три экспортируемые функции-обёртки вокруг RPC БД — `setMainPlan`, `refreshMainPlan`, `refreshAllMainPlans`; пишут аудит-лог и системный комментарий клиенту через `planNameMap`.

**`src/http/crm.ts`:**
- `checkPlanTime(planId, date, time)` — вызывает RPC `crm_plan_time_error`; возвращает `{code, error}` с читаемым текстом (день недели, время) или `null` если ОК.
- `runCrmLifecycle` переписан: `crm_plans_shift_paused(null)` сдвигает дедлайны пауз +1 день; активация/экспирация петли без логики main-plan; Step 4 = `refreshAllMainPlans()`; старый `unpauseByMain` удалён.
- GET `/clients/:id/plans`: не активирует secondary при живом main; не истекает `paused_by_main=true`.
- PATCH `/clients/:id/main-plan`: переписан — использует `setMainPlan`, обрабатывает коды ошибок БД.
- GET `/schedule/day`: `clientPlanMap` выбирает `allowed_weekdays,time_from,time_to,paused_by_main`; booking-объекты содержат `plan_paused_by_main`, `plan_allowed_weekdays`, `plan_time_from`, `plan_time_to`.
- POST `/schedule/bookings`: `checkPlanTime` перед RPC; проверка `NEED_MAIN_CONFIRM` когда другой main-план жив; после успеха — `setMainPlan` если нет main или `make_main=true`; `make_main: false` → создать запись без смены main.
- POST `/bookings/:id/move` и `/move-with-task`: `checkPlanTime` перед RPC; удалён старый ветвяющий блок `PLAN_WRONG_DAY/PLAN_WRONG_TIME`.
- POST `/bookings/:id/status` и `/cancel`: `refreshMainPlan` в фоне для затронутых клиентов.
- POST `/checkout` и `/refund`: `refreshMainPlan` в фоне.
- POST `/client-plans/:id/freeze` и `/unfreeze`: `refreshMainPlan` в фоне.
- PATCH `/crm/plans/:id`: `apply_to_sold: true` → bulk-update `crm_client_plans` (source=crm, active/not_activated/frozen) полями `allowed_weekdays/time_from/time_to`.

**`kviz/client/src/pages/crm/SchedulePage.tsx`:**
- `BookingData` interface: добавлены `plan_paused_by_main`, `plan_allowed_weekdays`, `plan_time_from`, `plan_time_to`.
- Импорт `formatPlanRestriction` из `planRestriction.ts`.
- `BookingDetailModal` блок «Абонемент»: бейдж «Основной»/«На паузе», сеанс N из M, остаток ≤3 → красный с «мало», срок ≤7 дн → красный, `formatPlanRestriction` снизу.
- `BookingFormPanel`: нельзя кликнуть на план с ограничением (`not-allowed` cursor); `mainConfirm` state; при 409 `NEED_MAIN_CONFIRM` — модал «Сменить основной?» с кнопками «Сменить и записать» / «Записать без смены».
- `loadDay`: AbortController отменяет предыдущий запрос; 200 мс дебаунс (useEffect + setTimeout); stale-guard `d === dateRef.current`.
- Навигация: кнопки «← дата» / «дата →» с реальными датами вида дд.мм; клавиши ArrowLeft/ArrowRight (когда фокус на BODY).

**`kviz/client/src/pages/crm/SettingsPage.tsx`:**
- `PlansSection`: чекбокс «Применить к проданным» при редактировании (не создании) плана; `applyToSold` state; отправляется в PATCH как `apply_to_sold: true`.

**`kviz/client/src/tips/tips.ts`:** 6 новых ключей: `schedule.main_plan.set`, `schedule.main_plan.clear`, `schedule.plan.paused`, `schedule.plan.out_of_time`, `settings.plans.apply_to_sold`, `schedule.nav.arrow`.

### 22.12.2026 · task 179 · Полный applyRescheduleEffects: касание + задача при переносе

**`src/http/crm.ts`:** `applyRescheduleEffects(bookingId, session)` — находит лида клиента, ставит `next_touch_at = сегодня` (UTC+5), создаёт/обновляет задачу менеджеру типа `reschedule` в канбане с `booking_id` для дедупликации (upsert через `booking_id`-поиск). Вызывается из `/move` и `/move-with-task`.

**`src/core/tasks.ts`:** `CreateCardOpts` добавлено поле `booking_id?: string | null` для дедупликации задачи переноса.

### 21.12.2026 · хотфикс 176.1 · Расписание пустое при «чужом» активном филиале
- Причина: `/crm/schedule/day` фильтрует аппараты и записи по `getActiveBranchId(session)`; ответ 152 байта = `blocks:[]`, `bookings:[]` (и `/crm/clients` = 22 байта, тоже пусто) → у пользователя `app_users.active_branch_id` указывал на филиал без аппаратов/клиентов (новый или архивный).
- `src/http/auth.ts`: при сборке сессии `active_branch_id`, которого нет среди живых `crm_branches` (is_active ≠ false), игнорируется (фоллбек — первый разрешённый / FIRST_BRANCH_ID); живые филиалы — первыми в `session.branches`. Кэш списка 60 с.
- `/crm/schedule/day` отдаёт `branch {id, short_code, name, city, is_active}`; `SchedulePage.tsx` при `blocks.length === 0` показывает плашку «В филиале «…» нет аппаратов…».

### 19.12.2026 · ТЗ 174 · Карточка записи по новой логике, ПКМ, NoShowOutcome

**`kviz/client/src/pages/crm/SchedulePage.tsx`:**
- Новый компонент `NoShowOutcome` (zIndex 320, mobile bottom-sheet) — единое окно «Не пришёл»: Неявка / Перенос сегодня-завтра (`/move`) / Перенос на другой день с причиной (`/move-with-task`). Переход `>tomorrowISO()` требует причину и создаёт задачу менеджеру.
- `BookingDetailModal`: удалены «Подтверждено» и «Перенести + задача»; «Не пришёл» открывает `NoShowOutcome`, активна только после `starts_at ≤ now`; «Перенести» — умная панель: сегодня/завтра → `/move`, будущее + право `canRescheduleTask` → причина + `/move-with-task`.
- ПКМ: удалена ветка «Изменить статус ▸», добавлен пункт «Открыть запись» (`setDetail(b)`).
- Окно просроченных (`noshowAction` → `noshowOutcomeBooking`): кнопка «Не пришёл» открывает `NoShowOutcome`, старые состояния и функции `noshowMove`/`noshowMoveWithTask`/`rescheduleReasons` удалены.

**`src/http/crm.ts`:** guarды — `POST /status` с `confirmed` → 400; `no_show` до начала сеанса → 409.

### 17.12.2026 · ТЗ 161 · Окно неявки, ранняя отмена, шарики ДР (финальный вид)

**`src/http/crm.ts`:** `GET /schedule/overdue-bookings` — возвращает записи на сегодня без статуса (booked/confirmed), чьё `starts_at ≤ now − noshow_popup_minutes`; дедупликация по `group_id`. `/cancel` поддерживает `early:true` — проверяет право `schedule.cancel_early`, validates порог `lessons.early_cancel_minutes`, передаёт `force_early:true` в RPC.

**`kviz/client/src/pages/crm/SchedulePage.tsx`:** перми `canCancelEarly`/`canMinimizeNoshow`. State: `overdueBookings`, `noshowOpen`, `noshowMinimized`, `noshowBusy`, `noshowAction`, `noshowMoveDate/Time`, `rescheduleReasons`, `noshowReason/Comment`. Функции: `loadOverdueBookings`, `noshowSetStatus`, `noshowMove`, `noshowMoveWithTask`. JSX: главный попап — стек карточек (Пришёл/Не пришёл), second-modal с 3 вариантами (Неявка / Перенести / Перенести+задача с причиной). Минимизированный бейдж в правом нижнем углу. `setInterval` 60 с. BookingDetailModal: флажок «Ранняя отмена (сеанс не сгорит)» если `canCancelEarly`, заголовок «Отмена (поздняя)» без этого права.

**`kviz/client/src/components/BirthdayBalloons.tsx`:** полный рерайт — SVG viewBox 0 0 100, пастельная палитра 8 цветов (независимо от stage_bg), 5–9 шариков, блик, rot ±15°, bias вправо, нет ниток.

**`kviz/client/src/pages/crm/SettingsPage.tsx ClassesSection`:** toggles `noshow_popup_enabled`/`kassa.close_guard_enabled`, числовой ввод `noshow_popup_minutes` (15–240), редактируемый список причин переноса (Другое нельзя удалить).

### 17.12.2026 · ТЗ 158.2 · Статус на связку, фильтр автометок по чанкам, шарики ДР в разнобой

**`src/core/clientAutoLabels.ts`:** `batchAutoLabelsToday` полностью переписан с чанкингом 100 ID × 4 параллельных чанка — устраняет обрыв PostgREST из-за длинного URL при `.in()` на ~1000 UUID. Внутри каждого чанка `fetchAllPages` (страницы по 1000 строк). Теперь ошибки запросов выбрасываются как исключения вместо молчаливого возврата пустоты. `batchAutoLabelsForDay` — аналогично: `fetchAllPages` для `crm_bookings.attended` и `crm_visit_history`.

**`src/http/crm.ts`:** `POST /schedule/bookings/:id/status` — `emitLive` теперь для дат ВСЕХ затронутых броней (`booking_ids` из RPC, не только исходной); `POST /schedule/bookings/:id/cancel` — добавлен `only_this: false` в params RPC; `PATCH /schedule/bookings/:id` — если `only_this: false` и есть `group_id`, применяет `note`/`trainer` ко всем некancelled записям группы.

**`kviz/client/src/pages/crm/SchedulePage.tsx`:** «Не пришёл» — статус `no_show` ставится сразу при нажатии (`setNoShow()`), попап появляется после успеха (убран `setStatus('no_show')` из «Подтвердить неявку», кнопка удалена). Сохранение заметки/тренера теперь передаёт `only_this: onlyThis`. Шарики ДР — переведены на новый компонент `BirthdayBalloons`.

**`kviz/client/src/components/BirthdayBalloons.tsx`:** новый компонент. Детерминированные шарики из client_id (FNV-1a + xorshift32): 6–9 штук 14–28 px, rot ±15°, 3 цветовых оттенка от stage_bg (пастельный +12%/base/−12%), строчка, блик. Смещение вправо (bias правый край). `zIndex:0, pointerEvents:none, opacity:0.55`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`:** ошибка `batchAutoLabelsToday` возвращает 500 — `load/loadMore` теперь проверяют `!r.ok` и показывают `toast.error`; шарики ДР переведены на `BirthdayBalloons`.

### 17.12.2026 · ТЗ 158.1 · Хотфикс: шарики ДР цветом стадии; ДР в расписании

**`kviz/client/src/pages/crm/SchedulePage.tsx`:** шарики ДР переведены с хардкодного `%23b8ece9` на CSS `maskImage`/`WebkitMaskImage` (белые SVG-фигуры как маска) + `background: color-mix(in srgb, var(--card-bg) 82%, #000 18%)` — цвет шариков теперь соответствует цвету стадии карточки, не бирюзовый. Opacity поднята до 0.5.

**`src/core/clientAutoLabels.ts`:** `batchAutoLabelsForDay` теперь тоже рассчитывает метку `birthday` — добавлен query `crm_clients(id,birth_date)` в Round 1, построен `birthDateByClient` map, расчёт через `isBirthdayWindow(bd, daysBefore, daysAfter, b.booking_date)`.

### 17.12.2026 · ТЗ 158 · Перенос сегодня/завтра, окно неявки, правила отмены, ДР-шарики, фильтр меток

**`src/core/permissions.ts`** — `schedule.reschedule_future` переименован в «Переносить на любой день (без задачи)»; добавлено новое право `schedule.reschedule_task` «Переносить на другой день с задачей»; добавлено в пресеты `branch_manager`, `company_manager`, `rop`, `ceo`.

**`src/http/crm.ts`** — `POST /schedule/bookings/:id/move`: новая логика — сегодня или завтра переносит любой с правом `schedule.book`, на другой день — только с `schedule.reschedule_future`; иначе 403 «На другой день переносит управляющий. Нажмите «Перенести и поставить задачу»». Убран старый механизм `reschedule_days` из `crm_settings`. Новый эндпоинт `POST /schedule/bookings/:id/move-with-task` (право `schedule.reschedule_task`): переносит бронь через `crm_booking_move`, ставит `next_touch_at` на последний активный лид клиента, пишет `crm_audit_log`, эмитит `emitLive`. `CLASSES_KEYS` и PUT-валидация в `/settings/classes` очищены от `schedule.reschedule_days`.

**`kviz/client/src/pages/crm/SchedulePage.tsx`** — добавлена `tomorrowISO()`; ограничение даты переноса без права: мин = сегодня, макс = завтра (было только сегодня); кнопка «Перенести + задача» и панель для `schedule.reschedule_task`; попап неявки (`showNoShowPopup`): при клике «Не пришёл» — окно с кнопками «Пришёл» / «Перенести» / «Перенести + задача» / «Подтвердить неявку» / «Закрыть»; SVG-шарики фоном карточки брони при наличии auto_label `birthday`.

**`src/core/clientAutoLabels.ts`** — день рождения: вместо точного совпадения MM-DD теперь окно [ДР−days_before; ДР+days_after] (по умолчанию 5+5), учёт 29 февраля в невисокосных годах, год-переход через перебор [год−1, год, год+1].

**`kviz/client/src/pages/crm/SettingsPage.tsx`** — `ClassesSection`: убрано поле «Срок переноса без права», обновлены подписи правил отмены («списывает сеанс»). `AUTO_LABEL_PARAM_LABELS`: добавлена `birthday` с полями `days_before`/`days_after`.

**Баг фильтра меток**: `crm.ts` — `filterTagId` и `filterAutoLabel` вынесены перед условием `if (ALL_SCAN_SORTS.has(sortBy) || minDays != null)`, теперь добавлены в условие. Фильтр работает на любом порядке сортировки, не только в `ALL_SCAN_SORTS`.

### 14.12.2026 · task 140.4.2 · Статус на связанные записи; срок переноса N дней

**`kviz/client/src/pages/crm/SchedulePage.tsx`** — контекстное меню «Изменить статус»: теперь шлёт `only_this: false` (ранее `true`), т.е. статус применяется ко всем записям с одним `group_id`.

**`src/http/crm.ts`** — `POST /schedule/bookings/:id/move`:
- Добавлен импорт `allow`.
- Право `schedule.reschedule` (v3) / `schedule.reschedule_future` (legacy) разрешает перенос на любую дату.
- Без права: читает `crm_settings.schedule.reschedule_days`; 0 = только сегодня; N > 0 = сегодня + N дней; превышение → ошибка «Перенос возможен только до {дата}. Дальше — у управляющего».
- `CLASSES_KEYS` и PUT `/settings/classes` расширены ключом `schedule.reschedule_days` (0–30, integer).

**`kviz/client/src/pages/crm/SettingsPage.tsx`** — `ClassesSection`: добавлено поле «Срок переноса без права (дн)».

### 04.12.2026 · 736f568 · task 128 · emitLive на записи; useCachedApi + prefetch в SchedulePage

**`src/http/crm.ts`** — все 6 booking-мутаций (`create`, `status`, `cancel`, `move`, `patch`, `labels`) теперь вызывают `emitLive({ topic: 'schedule', date: 'YYYY-MM-DD' })`. `move` эмитит дату до И после переноса.

**`src/http/crm.ts`** — refCache для `device-types`, `booking-labels`, `name-colors` с invalidate на мутациях.

**`kviz/client/src/pages/crm/SchedulePage.tsx`** — `useCachedApi` для `name-colors` и `ui-prefs`. `loadDay(d, quiet?)`: при `quiet=false` читает stale из localStorage → показывает немедленно, после fetch обновляет и пишет в кеш. Prefetch ±1 день (quiet=true) при переходе. `useLive(['schedule'], e => { if (!e?.date || e.date === date) loadDay(date); })` — обновляет только открытый день.

### 04.12.2026 · 3f83e32 · task 126 ч2 · Плашка пробного занятия

**`src/core/planStage.ts`**: добавлен тип правила `'trial'` в `VALID_RULE_TYPES`; логика: бронь с `is_free_booking=true` и план «Пробное занятие» при включённом правиле 'trial' получает его `bg`/`sat`/`name`; `session_no=null`.

**`src/http/crm.ts`** (`schedule/day`): бронь с `is_free_booking=true` получает `stage_key/stage_bg/stage_sat` из правила 'trial'.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`ProgressStagesSection`): строка «Пробное занятие» (тип 'trial') в настройках плашек — значения по умолчанию (пастельный фиолетовый / акцент `#263CD9`), сохраняется вместе с остальными.

### 03.12.2026 · task 125 · Метки влево; allMarks; высота строки по расстоянию

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- Row 4 (ручные метки): убран `justifyContent:'flex-end'` → метки теперь выровнены влево.
- `allMarks = [...slots, ...extraTimes].sort(...)` где `extraTimes` — start-времена броней, которых нет среди обычных слотов.
- `getMarkH(idx)` — высота строки = `(allMarks[i+1] - allMarks[i]) * PX_PER_MIN` (для последней — до конца дня). Раньше все строки имели фиксированную `rowH`.
- Временна́я колонка и ячейки аппаратов итерируют `allMarks`, не `slots`; нестандартные строки — пунктирная граница и приглушённый цвет времени.
- Серая полоса `grayH` убрана — её место теперь занимает последняя строка `allMarks`.
- Клик на нестандартную строку: `freeTime: true` в `formCtx` → форма записи заголовком «📅+ Запись».

### 03.12.2026 · task 124: ПКМ «Карточка клиента» → КК, «Заявка в воронке» → воронка через оболочку

**`SchedulePage.tsx`**: ContextMenu «Карточка клиента» → `setClientPopupId(b.client_id)` (как до 120.5); «Заявка в воронке» → `openClientLead(client_id)`; `BookingDetailModal` «Карточка клиента» → `onClientPopup`; «Заявка в воронке» → `onOpenClientLead`; все кнопки окна записи — цвет `--accent`. Модалки создания лида и назначения диетолога — на `open-funnel`/`open-reports` вместо `open-kviz`+`navigate()`. **`ClientsPage.tsx`**: тип `clientLead` исправлен (`lead_id` вместо `id`, убрано поле `title`); кнопка «↪ Заявка» — `open-funnel` с `funnel_id`+`lead_id` вместо `crm-open-lead`+`open-kviz`. **`public/shell-app.js`**: добавлены обработчики `open-funnel` (показывает вкладку «Воронка», создаёт/обновляет iframe с переданным path) и `open-reports` (аналогично для «Отчёты»).

### 03.12.2026 · task 120.5: карточка 4 строки CSS grid, fixed emoji, openClientLead/openDietReport, name-colors

**`SchedulePage.tsx`**: `BookingCard` переписан на `display:grid; grid-template-rows:repeat(4,1fr); height:100%`, каждая строка `align-items:center`; ФИО `text-transform:uppercase`; эмодзи в fixed-size ячейках `20×20px` (22×22 wide), `flex-wrap:nowrap`, overflow в `+N`; короткие карточки (<64px по высоте `dur*PX_PER_MIN`) — `repeat(3,1fr)`, строки 3+4 сливаются. Добавлены `nameColors` state + load on mount + apply на `document.documentElement` как CSS vars; `openClientLead(clientId)` — `GET /clients/:id/lead` по `client_id`, navigate + postMessage к родителю или create-lead modal; `openDietReport(clientId)` — проверяет `dietitian_user_id`, navigate к `/reports?section=dietitian&client_id=…` или assign-dietitian modal; `BookingDetailModal` — новые props `onOpenClientLead/onOpenDietReport`; ContextMenu «Карточка клиента» → `openClientLead`, «Отчёт диетолога» → `openDietReport`.

**`SettingsPage.tsx`**: `NameColorsSection` — 4 color pickers (ok/bad/ok_dark/bad_dark), `GET/PUT /kviz/api/crm/settings/name-colors`, добавлена после `ProgressStagesSection`.

**`src/http/crm.ts`**: `GET /clients/:id/lead` исправлен — теперь ищет по `client_id` колонке (sort `updated_at desc`), fallback по телефону; возвращает `{lead_id, funnel_id, stage_id}`; новые `GET/PUT /kviz/api/crm/settings/name-colors`; `GET /kviz/api/crm/reports/dietitian/clients/:id` (single-client for dietitian reports).

**`src/http/crmLeads.ts`**: `POST /kviz/api/crm/leads` — принимает `client_id` (имя/телефон из `crm_clients`) и `funnel_id` (или первая активная воронка).

### 03.12.2026 · task 120.4: карточка — без светофора, статус цветом ФИО, порядок строк, пакет и сеансы, glass; метки при любом статусе

**`public/ui/tokens.css`**: добавлены `--status-ok-text`/`--status-bad-text` в обе темы (green-800/red-800 светлая, green-400/red-400 тёмная).

**`kviz/client/src/index.css`**: `.booking-card:hover` → `var(--sh-2)` shadow; тёмная тема: `color-mix` с `var(--surface)`.

**`src/core/clientAutoLabels.ts`**: убран `continue` на строках `cancelled/no_show/late_cancel` — авто-метки теперь считаются для всех статусов (счётчики визитов уже фильтруются по `status='attended'`).

**`src/http/crm.ts`** (`schedule/day`): clients-запрос дополнен `main_client_plan_id`; clientPlans-запрос дополнен `name`; добавлена `clientMainPlanMap`; `plan_name` берётся из `cp.name` (клиентский пакет) с фолбэком на шаблон; добавлено поле `is_main_plan`.

**`src/http/kviz.ts`**: `show_plan` добавлен в список разрешённых ключей `ui-prefs`.

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- `BookingData` + `is_main_plan?: boolean`.
- `UiPrefs` + `show_plan?: boolean`.
- `BookingCard` полностью переписан: убраны светофоры; цвет ФИО по статусу (`--status-ok-text`/`--status-bad-text`/`--text`); строки: 1 — ФИО жирно; 2 — `plan_name` + «осн.» если главный + `n/T` справа (управляется `showPlan`); 3 — авто-эмодзи; 4 — ручные теги; glass-стиль: `color-mix(in srgb, var(--card-bg) 85%, transparent)`, `blur(6px)`, `var(--glass-border)`, `var(--sh-1)`.
- Лейбл-дропдаун: переключатель «Показывать пакет» вверху с разделителем.
- Внешний wrapper карточки: `left: 3, right: 3` (было 2).
- `showPlan={uiPrefs.show_plan !== false}` передаётся в `<BookingCard>`.

### 03.12.2026 · f1379cc · task 120.3: динамичный/широкий — ширина блоков, логика цветов в Настройках, подсказка плашки, убран счётчик

**`src/core/planStage.ts`**: добавлены `StageRule` (`type`, `from`, `to`); `StageConfig` получил поле `rule?: StageRule`; `calcStageBySessionNo` — если stages содержат `rule`-поля, работает по новой логике (сортировка по `sort`, перебор правил last/extra/session_no/left_count/left_pct/used_pct/else), иначе legacy threshold; `stageRuleDesc(key, stages)` — human-readable описание правила для подсказки.

**`src/http/crm.ts`** (`schedule/day`): в ответ добавлены `valid_until`, `extra_until` (из clientPlanMap), `stage_rule_desc` (через `stageRuleDesc`). PUT `/progress-stages`: убрано ограничение на 6 встроенных ключей (custom UUIDs разрешены), добавлена валидация rule-объекта.

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- Часть 1 (Динамичный): блок без записей → `flex: 0 0 auto`; блок с записями → `flex: occupiedCols 1 0`; занятая колонка → `minWidth: devW` (96px).
- Часть 2 (Широкий): `WIDE_DEV_W = 220px` (константа); name fontSize 14→16, emoji 16→18 при `isWide`.
- Часть 3: убран счётчик `session_no/sessions_total` из правого верхнего угла карточки.
- Часть 4: `BookingData` расширен `valid_until`, `extra_until`, `stage_rule_desc`; `BookingCard` оборачивается в `Tooltip.Root` (Radix) с задержкой 1 с — показывает название этапа (цветная точка), «Сеанс N из T», план + срок + доп.срок, «Почему этот цвет: …».

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`ProgressStagesSection`): полный редизайн — `StageRule`, `ProgressStage` с `rule`; условие вместо порога (dropdown: последний/доп.срок/номер/осталось-сеансов/осталось-%-/использовано-%-/всё-остальное); от/до-поля; стрелки ↑↓; кнопка «+ Цвет»; встроенные 6 только отключать; «Проверить» с вводом total/n/extra + мини-таблица 8/12/20/24; миграция старого формата при загрузке.

### 03.12.2026 · task 120.2 · Карточка: цвет по номеру сеанса, пастель + плашка, сетка эмодзи; 3 вида расписания

**`src/core/planStage.ts`**: добавлены `StageKey`, `StageConfig`, `StageResult`, `STAGE_DEFAULTS_BY_KEY`; функция `calcStageBySessionNo(n, total, bookingDate, validUntil, extraUntil, stages?)` — приоритет: last(n=T) → extra(дата > valid_until ≤ extra_until) → ending(R≤threshold) → start(n≤threshold) → middle(R/T≤threshold%) → active.

**`src/http/crm.ts`** (`schedule/day`): 3 доп. запроса в параллельном блоке — `crm_client_plans` (valid_until/extra_until), `crm_bookings` (attended для plan item), `crm_settings[labels.progress]`; вычисляет `session_no = attended_before + 1 + pre_crm_offset` и стадию через `calcStageBySessionNo`; добавлены `session_no`, `stage_key`, `stage_name`, `stage_bg`, `stage_sat` в ответ. Новые `GET/PUT /kviz/api/crm/settings/progress-stages` — хранит `labels.progress` в `crm_settings`, пишет в `crm_audit_log`.

**`kviz/client/src/pages/crm/SchedulePage.tsx`**: удалён `cardStage()`; `BookingCard` упрощён — цвет карточки из `b.stage_bg`, плашка из `b.stage_sat` (всегда видна); убраны батарейки (top/left); счётчик сеансов `session_no/sessions_total`; эмодзи-сетка внизу fontSize 16, maxHeight 40, +N overflow; виды исправлены: Обычный — колонка `flex: 1 1 devW`, Динамичный — пустая `0 0 44px` / с бронями `1 1 0`, Широкий — колонка `0 0 devW`, блок `0 0 auto`; тёмная тема: `.booking-card` через `color-mix` в `index.css`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`LabelsSection`): добавлен `ProgressStagesSection` — 6 строк (last/extra/ending/start/middle/active), редактирование названия, цветов фон/плашка, порога, вкл/выкл, мини-превью карточки, кнопка «Сбросить по умолчанию».

### 03.12.2026 · 0b7ba97 · task 120.1: tooltips, wide auto-scroll, lifecycle pause

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- Удалён `LabelBadge` (мёртвый код с task 116).
- `BookingDetailModal`: авто-метки показываются как индивидуальные `LabelTooltip`-обёртки (а не строка `join(' ')`), убран `title=`; ручные теги с emoji — через `LabelTooltip`, без emoji — чип как прежде.
- Широкий вид: `schedScrollRef` + `autoScrollRaf` + `onSchedMouseMove` — cursor у правого/левого края (60 px) → `requestAnimationFrame` прокрутка 8 px/кадр; на тач-устройствах выключено; `onMouseLeave` — остановка. Ref и handler на div `.sched-scroll`.

**`src/http/crm.ts`** (`runCrmLifecycle`):
- Новая функция `unpauseByMain(clientId, expiredMainId)` — снимает `paused_by_main`, сдвигает `valid_until`/`extra_until` на число дней паузы, накапливает `paused_days_total`, обновляет `main_client_plan_id` на следующий по дате, пишет комментарий `kind='system'` в `crm_client_comments`.
- `runCrmLifecycle`: (a) строит `clientMainMap` / `activeMainIds` из `crm_clients`; (b) ставит `paused_by_main=true` на вторичных активных планах пока главный жив; (c) при активации — пропускает вторичные планы если главный ещё активен; (d) при истечении — `.eq('paused_by_main', false)` исключает паузированные; (e) при истечении главного плана вызывает `unpauseByMain`.

### 02.12.2026 · task 120 · Карточка записи v2: светофор, батарейка, виды расписания, ui-prefs

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- `ClientTagData` расширен полем `emoji?: string | null`.
- `cardStage(b)` — вычисляет стадию абонемента 2–6 по sessions_left/total (стадия 1 без дат пропускается).
- `BookingCard` полностью переписан: Фамилия Имя (одна строка с «…»); светофор ✅🟡❌ (кликабельный, активный — яркий, остальные opacity 0.3, клик меняет статус через API); батарейка абонемента (горизонтальная сверху или вертикальная слева, по `progress_pos`); стиль карточки `fill`/`stripe`/`sticker` по `card_style`; авто-метки (до 8 эмодзи) слева снизу, ручные теги (до 6 эмодзи) справа снизу.
- Добавлена `type UiPrefs` и стейт с загрузкой из `/kviz/api/me/ui-prefs`; `saveUiPref()` обновляет сервер.
- Дропдаун вида расписания (Обычный / Динамичный / Широкий) рядом с кнопкой «Заметки».
- `devW`: для `wide` = DEV_W × 1.4, для `dynamic` = `flex: 1 1 0` без minWidth.

**`src/http/kviz.ts`**:
- `GET/PUT /kviz/api/me/ui-prefs` — читает/пишет `app_users.ui_prefs` (jsonb), разрешены ключи: `schedule_view`, `card_style`, `progress_pos`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**:
- Поле «Ранняя отмена до» переведено с минут на часы (отображает ÷60, сохраняет ×60).

### 30.11.2026 · task 116 · Единые метки, карточка записи, ПКМ, диетолог

**`src/http/crm.ts`**:
- `GET /schedule/day`: 6-й параллельный запрос `crm_booking_tag_links`; `crm_client_tags` включает `card_style,only_dietitian`; вывод `tags` = клиентские + теги на запись (дедупликация); `booking_tag_ids` — только ID тегов на записи (для редактора меток).
- `PUT /schedule/bookings/:id/labels`: теперь пишет в `crm_booking_tag_links` (поле `tag_ids: uuid[]`).
- `GET /crm/client-auto-labels`: возвращает `emoji,card_style`; PATCH принимает те же поля.
- `GET/POST/PATCH /crm/client-tags`: новые поля `short_name,sort,card_style,only_dietitian`; `only_dietitian` через PATCH не меняется.
- `GET /schedule/bookings/:id/details` (новый): план, InBody (посл. + старт), замеры тела, диетолог (имя + дата последней записи), lead_id.
- `GET /crm/users/dietitians` (новый): активные пользователи с должностью code='dietitian' + текущий назначенный.
- `PATCH /crm/clients/:id`: обработка `dietitian_user_id` (право `clients.dietitian`), `dietitian_assigned_at`, запись в `crm_client_comments`.
- Добавлен `manager_user_id: session.id` при создании клиента вручную (анкета).

**`kviz/client/src/pages/crm/SchedulePage.tsx`**:
- `BookingData` расширен: `booking_tag_ids: string[]`.
- `BookingCard`: эмодзи-строка автометок (до 4 + «+N»); цветные насечки ручных меток (3×10 px у правого края, до 5); заливка карточки (`card_style='fill'` или статус attended/cancelled); обводка 2px (`card_style='outline'`).
- `BookingDetailModal` полный редизайн (560px): блок 1 — ФИО/телефон/кнопки/эмодзи/теги; блок 2 — статус+время; блок 3 — пакет с прогресс-баром; блок 4 — InBody+замеры; блок 5 — диетолог; заметка с autosave; ⋯-меню: тренер + метки записи + отмена; ссылки внизу.
- ПКМ через `@radix-ui/react-context-menu`: 4 пункта (Карточка клиента, Отчёт диетолога, Заявка в воронке, Изменить статус ▸).

### 27.11.2026 · task 114.3 · Перенос записей: будущие записи (+180 дн.), общий пул для needs_split, безлимит, без дублей

**`src/jobs/fitbaseBookingsImport.ts`**:
- `futureDateUTC5()` — `date_to` теперь today+180 дней (UTC+5), будущие записи переносятся.
- `future_to_history` счётчик: в `saveToHistory` если `p.date > todayStr` → инкремент.
- `makeItemSessions(isUnlimited, rawTotal, rawLeft)` — модульная проверка `crm_client_plan_items_sessions_chk`; при `is_unlimited=true` → `sessions_total=null, sessions_left=null`; при `is_unlimited=false` и `total <= 0` → вернуть null (позицию не создавать).
- `ensureImportedPlanItems` теперь обрабатывает `needs_split=true`: собирает уникальные type codes из шаблона; 1 тип → обычная позиция, ≥2 → пул (`device_type_code=null, device_type_codes=[...]`); сеансы из плана (`crm_client_plans.sessions_total/left`) или суммы шаблона; после успешной вставки `UPDATE crm_client_plans SET needs_split=false`; плохие сеансы → позицию не создавать, `needs_split` не трогать. Возвращает `{items, pool}`.
- `items_pool` счётчик добавлен в stats.
- Удалены все `void supabase.from('crm_visit_history').delete()` (не выполнялись без await; история нужна для счётчиков визитов).

**`kviz/client/src/pages/crm/settings/FbSyncSettings.tsx`**: добавлены `future_to_history`, `items_pool`; отображение «(из них пулом: N)», «(будущих: N)».

### 27.11.2026 · task 114.2 · Перенос записей: позиции для импортированных абонементов, чистка истории, расшифровка пропусков

**`src/jobs/fitbaseBookingsImport.ts`** — три дополнения к 114.1:
- `ensureImportedPlanItems(clientId)`: до построения `contractToEntry` находит `source='fitbase'`-планы без позиций и без `needs_split`, загружает шаблоны из `crm_plan_items`, вставляет `crm_client_plan_items` (сессии: для мульти-пункт — из шаблона, для одиночного — из `sessions_total` плана). Счётчик `items_created`.
- После успешного insert/update брони — `void supabase.from('crm_visit_history').delete().eq('fitbase_reg_id', ...)` (fire-and-forget очистка дублей в истории).
- `needs_split` добавлен в `to_history_reasons`; при `entry.needs_split=true` → `saveToHistory('needs_split', ...)`.
- `skipped_no_virtual` выделен отдельно от `skipped_no_device`.
- `placeMissCount`/`unknownCodeCount` Maps → `buildSkippedDetail()` → `job.skipped_detail { top_places, unknown_codes }`.

**`kviz/client/src/pages/crm/settings/FbSyncSettings.tsx`**: `BookingsJob` дополнен `items_created`, `skipped_no_virtual`, `needs_split`, `skipped_detail`; строка статистики — «позиций абонементов: N»; tooltip «пропущено» с разбивкой `нет аппарата / нет виртуального / неизв. статус + топ мест + топ кодов`.

### 27.11.2026 · task 114.1 · Исправление переноса записей: plan_id/пункт абонемента, история

**`src/jobs/fitbaseBookingsImport.ts`** — полный рефактор:
- Пробный план ищется по имени (`ilike '%пробн%'`) а не хардкодом; если не найден — прогон не начинается.
- `.order('fitbase_client_id')` на загрузку клиентов (критично для корректности чекпоинта).
- Кэш планов на клиента расширен: `contractToEntry → { client_plan_id, plan_id, items[{id,device_type_code,device_type_codes,phase}] }` — 1 запрос на клиента.
- Бронь `kind='plan'`: все три поля — `plan_id` (из `crm_client_plans.plan_id`), `client_plan_id`, `client_plan_item_id` (пункт с совпадением по `device_type_code` или `device_type_codes`-пул, приоритет `phase='active'`) — обязательны (удовлетворяет `crm_bookings_check1`).
- Если нет контракта в кэше (`no_plan`), нет подходящего пункта (`no_item`) или `ends_at <= starts_at` (`bad_time`) — общий `saveToHistory(reason, ...)` вместо создания брони.
- `saveToHistory` — `await`, проверяет ошибку, заполняет `stats.to_history` + `to_history_reasons[reason]`.
- Существующий `23P01+client_id` → `saveToHistory('overlap', ...)`.
- Checkpoint: `await` вместо `void`.
- `export resetBookingsCheckpoint()` для endpoint сброса.

**`src/http/crm.ts`**: добавлен `POST /kviz/api/crm/fb-sync/bookings/reset-checkpoint` (edit, нельзя во время импорта).

**`kviz/client/src/pages/crm/settings/FbSyncSettings.tsx`**: интерфейс обновлён (`to_history`, `to_history_reasons`); строка статистики — «в историю: N» с tooltip «нет плана: X · нет пункта: Y · плохое время: Z · перекрытие: W»; кнопка «Сбросить прогресс» с `confirm`.

### 27.11.2026 · task 114 · Перенос записей Fitbase в Расписание + доп. аппараты 0–5

**`src/http/crm.ts`**: добавлены роуты `POST /kviz/api/crm/fb-sync/bookings/start` и `GET /kviz/api/crm/fb-sync/bookings/status` (право `settings.fb_sync` edit/view).

**`kviz/client/src/pages/crm/SchedulePage.tsx`**: `extraVirtual` расширен с `0|1|2|3` до `0|1|2|3|4|5`; кнопки `[+1][+2][+3][+4][+5]`.

⚠️ **Нужен SQL 114**: `ALTER TABLE crm_bookings ADD COLUMN IF NOT EXISTS fitbase_reg_id bigint; CREATE UNIQUE INDEX IF NOT EXISTS crm_bookings_fitbase_reg_id_key ON crm_bookings(fitbase_reg_id) WHERE fitbase_reg_id IS NOT NULL;` — без этого импорт не запустится.

### 26.11.2026 · task 108Б · Перенос записи по праву schedule.reschedule_future
- **`src/http/crm.ts`**: `POST /schedule/bookings/:id/move` — если дата назначения или дата исходной брони не совпадают с сегодня (UTC+5), проверяет право `schedule.reschedule_future` через `can()`; возвращает 403 «Перенести на другой день может управляющий. Можно перенести только на сегодня».
- **`kviz/client/src/pages/crm/SchedulePage.tsx`**: `canRescheduleFuture = usePerm('schedule.reschedule_future', 'edit')`; `BookingDetailModal` получает новый prop; date input в форме переноса: если `!canRescheduleFuture` — `min=max=today`, подпись «Перенос только на сегодня».

### 25.11.2026 · хотфикс 94-1 · ПКМ по брони → белый экран (тот же TDZ в ClientPopup)
- Причина и фикс — те же, что в crm-core.md 94-1: ПКМ в Расписании открывает `ClientPopup` из `ClientsPage.tsx`, после хотфикса работает корректно.

### 24.11.2026 · task 93 · Автометки клиента — плашки в расписании, Настройки
- **`src/core/clientAutoLabels.ts`** (новый): `batchAutoLabelsForDay` — пакетный расчёт авто-меток для N броней (2 раунда по 5+3 параллельных запроса); `batchAutoLabelsToday` — то же для списка клиентов; 8 типов меток: new_client, last_session, measure_inbody, measure_body, plan_ending, plan_ended, no_visits, weight_plateau, irregular. Все параметры из `crm_client_auto_labels.params`. Связь InBody через `body_clients.crm_client_id → phone_digits → inbody_tests`.
- **`src/http/crm.ts`**: import `batchAutoLabelsForDay/batchAutoLabelsToday`; `GET /kviz/api/crm/clients/auto-labels?ids=...` (до `clients/:id`); `GET /kviz/api/crm/client-auto-labels` (settings.classes view); `PATCH /kviz/api/crm/client-auto-labels/:code` (debt заблокирован, валидация параметров); schedule/day: 5-way parallel + второй round с `batchAutoLabelsForDay` + теги → `auto_labels + client_tags` в каждой брони.
- **`kviz/client/src/pages/crm/SchedulePage.tsx`**: интерфейсы `AutoLabelData`, `ClientTagData` добавлены в `BookingData`; `cardBgColor` заменяет `labelBg` (labels → auto_labels → нет); `BookingCard` — 3+N чипов (booking labels → client_tags → auto_labels) с overflow-badge `+N` и tooltip; `BookingDetailModal` — блок «Метки клиента» с полными именами авто-меток и тегов.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`**: интерфейс `AutoLabelRow`; `textOnHexSimple`; `AUTO_LABEL_PARAM_LABELS`; в `ClassesSection`: состояние `autoLabels+autoEdits`, load обновлён (4-way), helpers `setAutoEditParam/saveAutoLabel/saveAutoParams`; подраздел «Автометки клиента» с чип-превью, вкл/выкл, цветопикер, inline-редактор параметров; debt — строка «Включится автоматически» (toggle заблокирован).

### 24.11.2026 · task 92 · Заметки менеджеров на день (мини-чат под расписанием)
- **`src/http/crm.ts`**: 4 эндпоинта `schedule/notes` (GET/POST/PATCH/DELETE); право `schedule.main view`; can_edit = автор или admin; мягкое удаление (`is_deleted=true`); `writeAudit` на все действия; валидация: пустой текст → 400, >1000 символов → 400, чужая заметка → 403.
- **`kviz/client/src/pages/crm/SchedulePage.tsx`**: интерфейс `DayNote`; компонент `NotesPanel` — мини-чат со списком заметок (фон primary-soft = своя / surface-2 = чужая), форма ввода (textarea с Enter/Shift+Enter, счётчик 0/1000, кнопка Отправить минимум 40px); инлайн-редактирование через editId; удаление через `showConfirm('Удалить заметку?')`; полинг раз в 30 сек.
- Структура `blocksWrap` изменена: outer `sched-scroll` (flex-column, overflow-auto) → inner `blocksRow` (`sched-blocks`, flex-row, min-width max-content) → `NotesPanel`; CSS snap перенесён на `.sched-scroll` в `index.css`.
- Кнопка «💬 Заметки (N)» в dateNav — плавный scroll к панели; счётчик обновляется в `onCountChange`; при смене даты счётчик сбрасывается.
- `NotesPanel` показывается только когда расписание открыто (день рабочий); на мобильном — min-width: calc(100vw - 24px), кнопки ≥40px.

### 24.11.2026 · task 90-1 + 91 · Граница прокрутки, время на строках, конец дня, брони по времени, ЛКМ/ПКМ, запись вне слота, доп. аппараты
- **`src/http/crm.ts`**: `GET /devices` фильтрует `is_virtual=false`; `schedule/day` добавляет `is_virtual` в select, режет `open_time`/`close_time` до `'HH:MM'` (`.slice(0,5)`), делит аппараты на `realByType` + `virtByType`, блок имеет `devices` (реальные) и `virtual_devices` (виртуальные, только `id+number`); `free-devices` принимает `include_virtual=1` и возвращает виртуальные по запросу.
- **`kviz/client/src/pages/crm/ClientsPage.tsx`**: `function ClientPopup` → `export function ClientPopup` (только этот экспорт, остальное без изменений).
- **`kviz/client/src/pages/crm/SchedulePage.tsx`** — полный рефакторинг (~1029 строк):
  - **Граница прокрутки (ч.1):** `blocksWrap.padding = '0 12px 12px'` — нет верхнего отступа, строки не выплывают за sticky-шапку.
  - **Время на строках (ч.2):** `alignItems: 'flex-start'` на ячейке времени — метка прижата к верху.
  - **Конец дня (ч.3):** `grayH = max(0, (dayEndMins−lastSlotEndMins)×PX_PER_MIN)` — серая полоса после последнего слота; «закрывающая» строка `height=HDR_H` с `borderTop='2px solid'` и меткой времени `day_end` на одной высоте во всех блоках.
  - **Брони по времени (ч.4):** макет колонок — flex (не CSS grid); каждая колонка `position:relative`; оверлей `position:absolute; top:HDR_H; height:bodyH`; карточка: `top=(startMins−dayStartMins)×PX_PER_MIN`, `height=max(18, durationMins×PX_PER_MIN−1)`; `showTime` prop показывает `HH:MM` на карточке вне слота.
  - **ЛКМ/ПКМ (ч.5):** ЛКМ → `setDetail(b)`; ПКМ → `setClientPopupId(b.client_id)`; `ClientPopup` рендерится в overlay при `clientPopupId !== null`; `onEdit` → `navigate('/crm/clients#client=…')`; «Карточка клиента» кнопка в `BookingDetailModal`; tooltip на карточке.
  - **Запись вне слота (ч.6):** CalendarPlus кнопка открывает форму с `freeTime=true` → `<input type="time" step={60}>`; клик по ячейке — слот как прежде; валидация `[day_start, day_end)` при freeTime.
  - **Доп. аппараты (ч.7):** `extraVirtual: 0|1|2|3` в `blockCfg` (localStorage); виртуальные колонки с hatched bg и dashed border, заголовок «Доп. N / сверх»; кнопки `[+1][+2][+3][Скрыть]` в поповере настроек; колонка с бронью всегда видна; запись на вирт. аппарат — спец. подсказка `NO_FINISHING_SLOT`.
  - Now-линия перенесена в абсолютный оверлей каждой колонки.
  - `adSources` подгружаются в `useEffect` для формы записи.

### 24.11.2026 · task 89 (2) · Пара броней + ограничение абонемента по дням/времени
- **Сервер `src/http/crm.ts`**:
  - `POST /status`: добавлен параметр `only_this`; RPC возвращает `{ booking_ids[], status, plan_activated }` → аудит пишется по каждому `booking_id` в массиве.
  - `PUT /labels`: теперь пишет этикетки на все некансельные брони той же group_id (одна транзакция delete+insert).
  - `PLAN_WRONG_DAY` и `PLAN_WRONG_TIME` добавлены в `SCHEDULE_RPC_ERRORS`.
  - `POST /move`: при ошибках PLAN_WRONG_DAY/PLAN_WRONG_TIME — достаёт allowed_weekdays/time_from/time_to из crm_client_plans и формирует понятный текст («Абонемент действует только: пн, вт, ср, чт, пт»).
  - `GET suggest`: фильтрует даты по дням недели и слоты по времени из ограничения абонемента клиента.
- **`SchedulePage.tsx`**:
  - `ClientOption` — добавлены `allowed_weekdays`, `time_from`, `time_to`.
  - Список абонементов в форме записи — кастомный список (не select): серые с причиной — не подходит по дню/времени. Если ни один не подходит по выбранному слоту → предупреждение «На это время у клиента нет подходящего абонемента».
  - Детальная модалка: чекбокс «Только эта запись» (показывается при group.length ≥ 2, default off); передаётся в `POST /status`. Метка «Этикетки — для обеих записей» при парной брони.
  - Новая lib: `kviz/client/src/lib/planRestriction.ts` — `formatPlanRestriction`, `planMatchesSlot`.

### 24.11.2026 · task 89 · Cross-абонементы: matchItem находит пул, itemLabel в форме записи
- **`SchedulePage.tsx`**: `ClientOption.items` — `device_type_code: string | null`, `device_type_codes?`, `is_unlimited?`, `daily_limit?`, `sessions_left/sessions_total: number | null`. `matchItem` теперь находит строку пула (`device_type_codes.includes(ctx.type_code)`). `hasFinishing` исключает пул-строки. Информация о выбранном абонементе использует `itemLabel(matchItem, dtNameMap)` (dtNameMap строится из `dayData.blocks`).

## Ключевые решения (добавлены task 90-1+91)
- **23.12.2026, решение Сергея.** Расписание при переводе CRM на новый вид не трогать: карточки, сетка, верхняя панель и логика как есть. Можно только шрифт (ТЗ 193, 195, 200).
- **Брони — абсолютное позиционирование по времени**: каждая колонка аппарата `position:relative`; оверлей `height=bodyH`; `top=(startMins−dayStartMins)×PX_PER_MIN`. Брони вне слота видны там, где они фактически стоят.
- **Доп. аппараты = виртуальные `crm_devices.is_virtual`**: реальные не меняются; виртуальные — колонки со штриховкой. `extraVirtual` (0–3) в localStorage; колонка с бронью всегда видна.
- **ПКМ по брони → `ClientPopup`**: `clientPopupId` state → `ClientPopup` из `ClientsPage.tsx` (только `export` добавлен). `onEdit` → navigate к `/crm/clients#client=…`.
- **`crm_day_hours` возвращает `HH:MM:SS`**: режем до `'HH:MM'` на сервере (`.slice(0,5)`) до передачи клиенту.

## Ключевые решения (добавлены task 90, сетка)
- **Единый масштаб `PX_PER_MIN = 1.9`** — все блоки используют одно значение; высота строки = `grid_step_minutes × PX_PER_MIN`. При одинаковом `day_start` у всех блоков одинаковое время стоит на одной высоте. При изменении масштаба — поменять одну константу.
- **Одна прокрутка (`blocksWrap`)** — `gridWrap: overflow: visible`; `blockHdr` sticky `top: 0`, `cellHdr` sticky `top: BLK_H` = 32px; скрытие полос — класс `sched-scroll` в `index.css`.
- **Заголовки колонок — реальные имена** (`block.name + ' ' + dev.number`); «Время» вместо «Час»; `title` атрибут для длинных имён.

## Ключевые решения (собраны 27.10)
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер; задача без мобильной вёрстки не считается выполненной. Проверка `npm run check:mobile`, скриншоты 375 и 1440 в отчёте.
- Неделя пн–вс, слева время 07:00–23:00, часовые ячейки; запись на точное время с шагом 30 мин внутри ячейки.
- Записать можно только клиента с оплаченным абонементом (оплата = продажа в Кассе). Бесплатные услуги (is_free_booking: пробное, замер) — без кассы.
- При записи: клиент → его активные абонементы (может быть несколько) с остатком сеансов и статусом активации → доступные аппараты. Один абонемент — выбирается сам. Ошибся ячейкой — запись переносится в выбранное время.
- Активная + завершающая фаза: две последовательные брони; завершающая сразу после окончания активной по времени сеанса аппарата. Нет места — предупредить и предложить ближайшее время.
- Вместимость = работающие и свободные аппараты нужного вида; маленький индикатор свободных, меняется при выборе абонемента.
- «Кто проводит» — консультанты (пока из пользователей; позже окно сотрудников).
- Сеанс списывается по отметке «Пришёл». Неявка сеанс не сжигает (`lessons.no_show_burns_session` = false), правила — галочками в Настройки → Занятия.
- Абонемент активируется первым посещением (функция активации заготовлена на этапе 2).
- Услуги (разовое посещение, замер InBody) работают похоже на абонементы — для другого отчёта.

### Решения 05.11.2026 (после разбора Fitbase)
- **Завершающая фаза — автобронь.** Если в составе абонемента есть завершающая фаза, при записи на активную система сама бронирует завершающий аппарат сразу после окончания активной. Две брони связаны: перенос и отмена — вместе. Нет места — предложить ближайшее время, где свободны оба.
- **Один клиент на один аппарат.** Пересечения броней одного аппарата запрещены на уровне базы (exclusion constraint), не только в форме. Клиент не может быть одновременно на двух аппаратах.
- **Аппарат подбирается автоматически:** свободный нужного вида и наименее загруженный за день; менеджер может сменить.
- **Доступные аппараты — из состава абонемента клиента** (`crm_client_plan_items`), никаких галочек абонементов на шаблоне занятия.
- **Отмена:** ранняя — не позже чем за 720 мин (12 ч) до начала; позже — «Поздняя отмена». Правила включает/выключает админ в Настройки → Занятия: `lessons.early_cancel_minutes` (720), `lessons.late_cancel_burns_session` (вкл/выкл), `lessons.no_show_burns_session` (false).
- **Статусы брони:** Записан, Подтверждено, Пришёл, Не пришёл, Поздняя отмена, Отменена. «Ожидает оплаты» и лист ожидания не нужны — без оплаты не записываем.
- ~~**Вид — переключатель «День по аппаратам» / «Неделя».**~~ (отменено 23.11 — только день по аппаратам, см. «Уточнённый образец») По умолчанию «День по аппаратам» (колонки = аппараты, как «По залам» в Fitbase); последний выбор запоминается у пользователя. На телефоне — день, аппараты листаются по горизонтали внутри сетки.
- **Длительность:** пробное — 20 мин; остальное — по `session_minutes` аппарата.
- **Время работы 07:00–22:00** (как график залов в Fitbase) — поправить `schedule.day_end` на 22:00.
- **Тренер** подставляется сам — залогиненный сотрудник, можно сменить.

### Образец вида расписания (скрин от Сергея, 21.11.2026 — расписание турецкой студии SlimWorld)
Так нужно собрать главный экран расписания:
- **Один экран — все виды аппаратов рядом**, блоками слева направо: VACU → INFRASTEP → INFRASHAPE → ROLL SHAPE. Экран листается по горизонтали.
- **У каждого блока своя колонка времени** («Saat») и свой шаг строк — по времени сеанса этого вида аппарата (в образце VACU и INFRASHAPE шагом 40 мин: 08:00, 08:40, 09:20…; INFRASTEP — 30 мин: 08:00, 08:30, 09:00…). Поэтому сетки блоков не совпадают по строкам.
- **Внутри блока колонки = конкретные аппараты этого вида** (в образце «1.Üye … 4.Üye»). У нас: Vacuactiv 1–3, Infrastep, Infrashape, Rollshape 1–4 — колонок столько, сколько работающих аппаратов вида.
- **В шапке блока** — название вида и кнопки: календарь (дата), фильтр/настройки, чат (написать клиентам блока).
- **Карточка брони занимает ячейку**, в ней:
  - ФИО клиента заглавными, перед ним метка «VIP» (если клиент VIP);
  - короткая заметка менеджера под именем (напр. «фото-видео нет», «12–17 удобно», «оплата 19 ноября», «вакуум и тепло снизить», «продление»);
  - строка значков: статус (✓ пришёл, ? не подтверждено, × не пришёл/отмена), оплата (значок денег), и др. метки-значки (сердце, яблоко, предупреждение и т.п.).
- **Цвет карточки = отметка/статус.** В образце: обычная (без заливки), зелёная, салатовая, голубая, фиолетовая, бежевая, тёмно-синяя/серая с плашкой, тёмно-красная (неявка/отмена — с ×). Значения цветов у нас — решить (задаёт админ в настройках).
- **Уточнённый образец (чистый макет от Сергея, 23.11.2026):**
  - Четыре блока в ряд: **VACU · INFRASTEP · INFRASHAPE · ROLL SHAPE**, каждый в своей рамке.
  - Шапка блока: название вида слева; справа три кнопки — календарь с «+» (выбор даты / добавить запись), настройки-ползунки (фильтр/настройки блока), красная кнопка «SMS» (написать клиентам блока).
  - Первая колонка «Час», дальше колонки аппаратов с заголовком в две строки: «N.» — номер аппарата, ниже «1. Клиент» (подпись слота клиента). VACU — 4 колонки, INFRASTEP — 1, INFRASHAPE — 1, ROLL SHAPE — 4. У нас колонок = работающих аппаратов вида (Vacuactiv 3, Infrastep 1, Infrashape 1, Rollshape 4).
  - Шаг строк свой у каждого блока: VACU, INFRASHAPE, ROLL SHAPE — 40 мин (08:00, 08:40, 09:20, 10:00…); INFRASTEP — 30 мин (08:00, 08:30, 09:00…).
  - Строки одинаковой высоты, сетка тонкими линиями, пустые ячейки — клик = запись.
  - **Решено 23.11:**
    - Композиция — один в один как в макете.
    - **Шаг сетки:** VACU, INFRASHAPE, ROLL SHAPE — 40 мин; INFRASTEP — 30 мин. Шаг = сеанс + 10 мин между занятиями на обслуживание аппарата. Шаг сетки — настройка у вида аппарата (по умолчанию: время сеанса + 10).
    - **Над блоками только навигация по дате:** выбор даты + кнопки «Вчера», «Сегодня», «Завтра». Других переключателей нет — режим «Неделя» и переключатель «День по аппаратам / Неделя» (решение 05.11) отменены.
    - **Заголовок колонки:** «N. Аппарат» вместо «Клиент» — колонки это наши аппараты (номер/название аппарата из Настроек).
    - **Колонки динамические:** сколько работающих аппаратов вида указано в Настройках, столько колонок в блоке. Аппарат в ремонте/выключен — колонки нет (или серая — решить в ТЗ). Блок вида без аппаратов не показывается.
- **Цветовые этикетки (уточнение Сергея 21.11):** цвет карточки — это этикетка для контроля работы с клиентом. Примеры: «Первый сеанс», «Последний сеанс», «Необходимо провести замеры», «Необходимо провести замеры тела», «Обсудить продление пакета» и другие. Список этикеток и цветов — справочник в Настройках (админ). 
  - **Решено 21.11:** пока этикеток пять: «Новый клиент» (первый сеанс), «Последний сеанс», «Замер тела», «Замер InBody», «Обсудить продление пакета».
  - **Автоматические (будущая автоматизация через модуль control — контроль менеджеров):** все пять — «Новый клиент», «Последний сеанс», «Замер тела», «Замер InBody», «Обсудить продление пакета». Продление: этикетка ставится, когда в абонементе осталось 2 занятия и меньше (решено 21.11; порог вынести в настройку). Правила замеров уже описаны в control.md (п.1 «Замеры» консультанта, решения 18.11): пробное — только InBody; первое посещение по абонементу и последнее — InBody + замер тела; InBody раз в 7 дней; абонемент > месяца — замер тела раз в 30 дней. Этикетку ставить на бронь, на которой замер обязателен, — те же правила, что у автопроверок `measure_*`, считать одним кодом.
  - На первом этапе расписания: справочник этикеток + ручная установка всех пяти; автоустановку подключаем позже вместе с control.
  - Открыто: если на брони несколько этикеток — показывать один цвет по приоритету или несколько цветных полос на карточке (предложение Claude: заливка по главной + маленькие цветные точки остальных).
- **Пробное/демо** выделено значком ⚡ и временем в тексте («⚡ 15:00 DEMO …»).
- Пустые ячейки кликабельны — запись на это время и аппарат.
- Внизу справа — текущее время.

Открыто по образцу: (1) приоритет/показ нескольких этикеток на одной брони (см. выше); (2) список значков-меток и кто их ставит; (3) что значит «VIP» у нас (галочка в карточке клиента?); (4) нужна ли отметка «(M)» — мужчина (у образца есть) — пока студия женская; (5) — снято 23.11: это единственный вид, недели нет.

### Как устроено в Fitbase (разбор 05.11.2026)
- Залы = аппараты (Infrashape, Infrastep, Rollshape 1–4, Vacuactiv 1–3), у каждого «постоянный график» 07:00–22:00 с автопродлением.
- Занятие = тип тренировки + тренер + место (аппарат) + дата/время + длительность (30, пробное 20). На каждого клиента — отдельное персональное занятие, в нём запись клиента.
- Вместимость персонального занятия 3–4 при одном аппарате; проверки пересечений нет (05.11 на Vacuactiv 1 стояли 19:00–19:30 и 19:15–19:45, одна клиентка одновременно на Vacuactiv 1 и 3).
- Завершающая фаза отдельно не бронируется (Rollshape 2 и 4 пустые неделями). Нагрузка перекошена: Vacuactiv 1 до 19 занятий в день, Vacuactiv 2–3 по 2–10.
- Какие абонементы можно записать — галочки на шаблоне занятия.
- Статусы записи: Не подтверждено, Подтверждено, Отказался, Пришёл, Не пришёл, Поздняя отмена, В ожидании, Ожидает оплаты. Ранняя отмена — 720 мин.
- Есть: перенос занятия, замена тренера, «Написать клиентам», повторение по шаблону, комментарий.

## Сделано

### 25.11.2026 · task 95 · Поиск клиента, фильтр по меткам, особые дни филиала
- **`src/http/crm.ts`**: `GET /kviz/api/crm/schedule/client-bookings?search=...` — ищет клиентов (ilike по имени, digits по телефону), возвращает до 10 ближайших броней со статусом booked/confirmed. Три новых эндпоинта `GET/POST/DELETE /kviz/api/crm/branch/exceptions` — CRUD `crm_branch_hours_exceptions` (право `settings.branch`); POST возвращает `conflict_count` — количество броней на закрываемый день. `schedule/day`: 5-й параллельный запрос к `crm_branch_hours_exceptions`, `special_day: { is_open, note } | null` добавлен в ответ.
- **`kviz/client/src/pages/crm/SchedulePage.tsx`**: поиск по ФИО/телефону (от 2 символов, клиентская фильтрация matchedBids); дропдаун «Ближайшие записи» с 250 мс дебаунс (сервер); счётчик «N из M» + ↑↓ навигация (`data-bid` на карточках, `scrollIntoView`); совпадения подсвечены (outline primary), несовпадения притушены (opacity 0.2). Фильтр по меткам «Метки ▾» — 3 группы (Автометки / Теги клиентов / Этикетки записи), ANY match, комбинируется с поиском (AND), сохраняется в localStorage. Особый день: banner с заметкой под dateNav или под закрытым днём. Escape — сбрасывает всё.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** (`BranchSection`): блок «Особые дни» — форма добавления (дата, открыто/закрыто, заметка), список исключений, удаление; загрузка через `Promise.all` вместе с `GET /branch`.

### 24.11.2026 · хотфикс 89b-1 · showConfirm принимает строку, белый экран при отмене записи
- **React error #31** (white screen): `showConfirm({...})` передавал объект туда, где ожидается строка → JSX рендерил Promise/объект и крашил.
- `SchedulePage.tsx`: `cancelBooking()` — `showConfirm(\`Отменить запись?${cancelReason ? '\nПричина: ...' : ''}\`)` (шаблонная строка).
- `SettingsPage.tsx`: `deleteLabel(id, name)` — добавлен параметр `name`; `showConfirm(\`Удалить этикетку «${name}»?\`)`. Вызов обновлён: `deleteLabel(l.id, l.name)`.
- **TypeScript (SchedulePage)**: добавлен `sort: number` в тип состояния `labels`; `saveBlockCfg` — выделены `defaults` чтобы не было TS2783 (дублирующий ключ); убран дубль `height: '100vh'` (оставлен только `'100dvh'`).
- **TypeScript (SettingsPage)**: типизированы два `.then((d: {...}) => ...)` без явного типа; `accentcolor` → `accentColor`; 4 × `d.is_current &&` → `!!d.is_current &&` и аналогично для `is_active`, `user_name`, `error` (тип `unknown` в JSX).
- 48 ошибок tsc в несвязанных модулях (App.tsx, TV, Reports, Funnel, Manager, Measure) — зафиксированы в `docs/modules/infra.md`, в `npm run build` не добавлять.

### 24.11.2026 · task 90 (сетка) · Одна невидимая прокрутка, единая шкала времени, реальные имена аппаратов
- **`SchedulePage.tsx`**: константа `PX_PER_MIN = 1.9` заменила `ROW_H = 64`; высота строки = `grid_step_minutes × PX_PER_MIN` (40 мин → 76 px, 30 мин → 57 px). Все блоки имеют одинаковую высоту тела = `(day_end − day_start) × PX_PER_MIN` → 12:00 у VACU и InfraStep на одной высоте.
- `gridWrap`: `overflow: visible` вместо `overflowX: auto` → sticky работает через `blocksWrap`, у каждого блока нет своей прокрутки. `blocksWrap` получил классы `sched-scroll sched-blocks`.
- В `index.css`: `.sched-scroll` скрывает полосу прокрутки (`scrollbar-width: none`; `::-webkit-scrollbar { display: none }`). `@media ≤640`: scroll-snap x, блок = 100vw. `@media 641–1024`: scroll-snap x, блок = `calc(50% − 4px)`.
- `blockHdr`: `height: 32px`, `padding: 0 10px`; `cellHdr`: `height: 26px`, `fontSize: 10`. Нет зазора между шапкой и заголовками колонок.
- Заголовки колонок: «VacuActiv 1», «InfraStep 1» и т.д. вместо «1. Аппарат». Аппарат в ремонте — подпись «Ремонт» мелко под именем.
- Первая колонка: «Время» вместо «Час».
- Кнопки шапки: `📅+` → `CalendarPlus` (lucide-react, size 14); `⚙` → `SlidersHorizontal`. Высота всех кнопок 24px. Кнопка «календарь+» всегда присутствует, disabled (полупрозрачно) на прошедших днях или без права `schedule.book`.
- `nowLineOffset(dayStart)` без `step`/`rowH` — общий `PX_PER_MIN`; now-линия одна для всех блоков.
- Форма записи «Аппарат»: «VacuActiv 2» вместо «2. Аппарат».
- Импорт: `import { CalendarPlus, SlidersHorizontal } from 'lucide-react'`.

### 24.11.2026 · task 90 · Cross — фаза вручную, дубли, запись по пулу с выбором вида аппарата
- **`SchedulePage.tsx`**: список абонементов фильтруется по `ctx.type_code` (показывает только планы с подходящим видом аппарата); при единственном совпадении — автовыбор. Статусы по-русски (`active` → «активен», `not_activated` → «не активирован»). Формат строки: «Название · статус · X из Y сеансов».
- Новое состояние `deviceTypeCode` (выбранный вид внутри пула Cross) и `finDeviceTypeCode` (аппарат завершающей фазы). Показывается селект «Вид аппарата» если matchItem — строка пула; «Аппарат завершающей фазы» — если у плана есть завершающая строка с пулом.
- В submit payload: `client_plan_item_id`, `device_type_code`, при необходимости `finishing_device_type_code`.
- Заголовок колонки аппарата: «VacuActiv №1» вместо «1. Аппарат».
- **`src/http/crm.ts`**: `DAILY_LIMIT` → «Лимит посещений на сегодня исчерпан» в `SCHEDULE_RPC_ERRORS`. В `/split`: дубли-устройства не пропускаются; фаза пула берётся из переданного значения (не хардкод `'active'`).

### 23.11.2026 · (task 83-1) · BranchSection: socials {}, поля-списки, валидации
- Баг `crm_branches.socials NOT NULL`: 4 отдельных социальных поля в форме, сборка в `{}` минимум (никогда не null).
- `name` как обязательное поле; timezone/currency/language как select-списки с дефолтами.
- Сервер: БИН 12 цифр, normalizePhone, close>open для часов, все DB-ошибки → console.error + общий текст.
- `SettingsPage.tsx`: `formKey` для remount после load, `ss()` хелпер чтения socials подполей.

### 23.11.2026 · (task 83) · визуальные правки, баги поиска и времени, часы из филиала, badge-этикетки
- **Баги**: поиск клиента в форме записи `?q=` → `?search=`; убрали `top: HDR_H + rowIdx*ROW_H` со sticky-времени (прибивало каждую строку к точному пикселю вместо sticky left).
- **Визуал**: ROW_H=64, TIME_W=44, DEV_W=96; шрифты — заголовок блока 12, колонка 11, подпись 9, время 10; compact-кнопки h=22 font=10; карточка — имя в 2 строки (line-clamp 2); flex блока динамический `${n} 1 0` без minWidth 280.
- **Один вертикальный скролл**: убраны `maxHeight`+`overflowY:auto` из `gridWrap`; `blockHdr` стал sticky top:0 zIndex:4; `cellHdr` теперь sticky top:BLK_H (37px).
- **Badge-этикетки** (`LabelBadge`): вместо точек — чип h=14 с `short_name` (или первые 4 символа названия), цвет фона = цвет этикетки, текст по luminance.
- **Закрытый день**: `crm_day_hours` RPC вызывается в schedule/day и suggest; если `is_open=false` — сервер возвращает пустые блоки+брони с флагом, клиент показывает «Филиал в этот день не работает».
- **BranchSection** (Настройки → Студия → Филиал): реквизиты филиала + таблица часов по дням; `GET/PUT /kviz/api/crm/branch`; право `settings.branch` (добавлено в PERM_CATALOG + presets branch_manager/company_manager).
- **ClassesSection**: убраны поля «Начало/Конец дня» (переехали в BranchSection), добавлено поле `short_name` в форму этикетки.
- `crm_booking_labels` POST/PATCH поддерживают `short_name` (1–4 символа, обязательно для новых).
- `short_name` добавлен в select labelsRes в schedule/day.
- `CLOSED_DAY` добавлен в SCHEDULE_RPC_ERRORS.
- `src/core/permissions.ts`: добавлен `settings.branch` в PERM_CATALOG и presets.
- `scripts/check-mobile.js`: добавлена секция `branch`.

### 23.11.2026 · (task 82) · день по аппаратам, брони, этикетки, настройки занятий
- **Server** (`src/http/crm.ts`): PATCH device-types поддерживает `grid_step_minutes`; GET/PUT `settings/classes` (часы, правила отмены, порог продления); CRUD `booking-labels`; `GET schedule/day` (блоки+брони+этикетки, UTC+5); `GET schedule/client-options`; `GET schedule/free-devices`; `GET schedule/suggest`; POST bookings, POST status/cancel/move, PATCH note/trainer, PUT labels.
- **SchedulePage** (`kviz/client/src/pages/crm/SchedulePage.tsx`): сетка блоков по видам аппаратов (колонки = конкретные аппараты), шаг сетки свой у каждого блока, карточки броней (цвет = первая этикетка, точки = остальные, красный для отменённых/неявок), линия текущего времени. Панель записи (клиент → абонемент/бесплатно → время/аппарат/тренер/заметка, подсказки свободных слотов). Детальная модалка (группа броней, статусы, перенос, отмена, этикетки, заметка). SMS-диалог (WhatsApp-ссылки). Настройки блока: показ отменённых, аппаратов в ремонте.
- **ClassesSection** (`kviz/client/src/pages/crm/SettingsPage.tsx`): настройки `crm_settings` (часы, правила отмены), шаг сетки по видам, CRUD цветовых этикеток.
- App.tsx: маршрут `/crm/schedule` → `SchedulePage`; check-mobile.js: добавлена секция `classes`.

## Открытые баги
- **03.12.2026 — метки на карточке брони (Сергей, в следующий фикс после 120.5):** раньше автометки были прижаты к левому краю, ручные — к правому. Теперь и автоматические, и ручные метки начинаются с ЛЕВОГО края (каждый ряд — `justify-content: flex-start`), во всех трёх видах Расписания и в окне записи.
**03.12.2026 — тред «Доделать хвосты пакета 120–122» (найдено по коду, ТЗ по «собирай»):**
- **Нет строки для записи на нестандартное время (ТЗ 120, не сделано).** Шкала = только `getSlots(day_start, day_end, grid_step_minutes)` (`SchedulePage.tsx` ~1559, строки одинаковой высоты `rowH`). Нужно: метки шкалы блока на этот день = шаги сетки ∪ времена начала броней этого блока в этот день; высота строки = (следующая метка − текущая) × PX_PER_MIN (карточки позиционируются по минутам — не ломаются); клик по строке 13:15 открывает запись на 13:15. В другие дни строки нет. Поправить и список времени в форме записи (~593), если он строится из slots.

- **03.12.2026 — проверить на проде** (ТЗ 120.1): батарейка и цвет этапа в BookingCard (пробный стенд нет — Сергей); мобильная вёрстка Настройки → Метки и Менеджер → Отметиться (`npm run check:mobile` не запускался, нет браузера).
- **Старые метки** — исправлено в коммите 64aaf80 (is_archived filter везде), но `GET /client-auto-labels` и `GET /client-tags` теперь фильтруют `is_archived=false`. Проверить, что старые метки не видны в Настройках и Расписании.
- **02.12.2026, ревью `4b7584d`:** ч.5 «Динамичный» — вес колонки по наличию записей добавлен (`flex: ${1+devBookings.length} 1 0`), но полная формула «пустая = 44 px» реализована через `minWidth: 44` а не фиксированной шириной. Работает — но не идеально по узким пустым колонкам.

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 231 (шапка по центру, серый столбик вместо скрытия, «снять на сутки»), 233 (запрет записи на замороженный), 237.
- 24.12.2026: метки аппаратов рядом с названием и с эмодзи, название в шапке не обрезается → ТЗ 220, часть 2 (SQL-220.1). Поиск клиента: старый ответ затирает новый → ТЗ 218, часть 7.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 202 (галочка пробного), ТЗ 203 (метки), ТЗ 209 (один перенос на запись, окно «⋯» справа, общие метки), ТЗ 208 (серый столбик). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 195: п.42 пробные с бирюзовым контуром, цвет в Метках; п.43 короткие названия аппаратов (vacu 1, step 1, shape 1, roll 1).
  - ТЗ 188–189: метки ТО на аппарате и блокировка новых записей, см. `service.md`.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - Ответы 22.12 (ТЗ 180): запись по абонементу на паузе с вопросом «Сделать основным?»; ограничения проставить и в проданные; записи вне времени показать списком, не отменять.
  - п.4 перенос: /move-with-task ищет лид по crm_leads.status (колонки, вероятно, нет) → касание не ставится; /move не ставит ни касания, ни задачи; createCard глотает ошибку → ТЗ 179.
  - п.12 показать абонемент в окне записи (данные schedule/day уже отдаёт) → ТЗ 180.
  - п.13 ЖЕЛЕЗНОЕ ПРАВИЛО Сергея: дни и часы абонемента не обходит никто, даже он; проверка на сервере при записи и всех переносах + заполнить ограничения проданных/импортированных → ТЗ 180.
  - п.20 loadDay без отмены старых запросов, 3 запроса на клик стрелки → отмена + пауза 200 мс → ТЗ 180.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** карточка записи — «Пришёл»/«Не пришёл»/«Перенести»; «Подтверждено» и «Перенести+задача» убрать; «Не пришёл» → окно 161, без выбора статус не меняется, активна после начала; ПКМ «Изменить статус» убрать (ТЗ 174).
  - п.5 назначение рабочего времени сотруднику в графике иногда не срабатывает — проверить → ТЗ 174.
  - п.6 убрать «Изменить статус» из ПКМ; карточка записи: сейчас 5 кнопок (Подтверждено, Пришёл, Не пришёл, Перенести, Перенести+задача) — привести к логике 158/161; «Не пришёл» сейчас просто меняет статус и окно можно закрыть, а должно быть только с выбором исхода → ТЗ 174, вопрос Сергею. п.12 шарики ДР — лёгкий редизайн («дёшево выглядят») → ТЗ 173.
- **16.12.2026 (Сергей, «запиши», полную формулировку даст при сборке ТЗ) — окно неявки (ТЗ 161 защита от дураков + логика неявки ТЗ 158).**
  - Через 1 час после начала записи без статуса «Пришёл» (запись 13:00 → окно в 14:00) всплывает окно. Кто может его закрыть — задаётся в Настройках (право).
  - Варианты: «Пришёл» (забыли отметить) · «Перенос на сегодня или завтра» (только при свободных слотах; это и есть факт переноса) · «Перенос на другой день».
  - «Перенос на другой день»: сначала — был ли звонок (да/нет) и ответ клиента, затем ставится задача и касание в воронке (режим списка), позже — в канбане, на выбранный день.
  - Связано с правилом переноса ТЗ 158 (без права — сегодня/завтра при свободном времени, по праву — любой день) и с блоком закрытия смены ТЗ 161 (записи на сегодня без статуса).
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 158: перенос без права — только сегодня и завтра при свободном времени, с правом — любой день (заменяет schedule.reschedule_days); галочки ранней/поздней отмены в Структуре компании (вместо lessons.* в crm_settings); неявка → окно «Перенести / Создать задачу» → касание в воронке на дату.
  - ТЗ 161: все записи на сегодня должны иметь статус до закрытия кассы.
- **02.12.2026 — тред «Фиксы: метки, отметки, аварийное меню» (обсуждаем, ТЗ не собирать до «собирай»; план ТЗ 120–125, вопросы Сергею заданы 02.12).**
  - **Карточка брони (ТЗ 122):** на карточке только Фамилия (первой) и Имя. Высота карточки +30%, шаг времени (PX_PER_MIN) растягивается под неё; при записи на произвольное время шкала подстраивается (как именно — вопрос).
  - Полоса абонемента: сверху над ФИ ИЛИ слева (окрашены 5% ширины карточки) — переключатель в настройках. Цвета/правила — crm-core.md (02.12). Наведение на полосу → число сеансов (осталось/всего).
  - Светофор статуса под ФИ — эмодзи ✅ Пришёл / 🟡 Записан (по умолчанию) / ❌ Не пришёл; клик по одному — остальные бледные. Цвет карточки по светофору НЕ меняется.
  - Автометки — эмодзи слева внизу сеткой 2×4, ручные — справа внизу сеткой 2×3; читаемый размер, не «каша». Наведение на метку → popup: что значит и когда появляется. Эмодзи только Unicode.
  - Фон карточки — пастельный цвет этапа абонемента, боковая полоса — насыщенный (палитра — crm-core.md 02.12; Сергей пришлёт скрин «лычек»). Нужны токены под обе темы.
  - **3 режима отображения Расписания** (выпадающий список рядом с кнопкой «Заметки», запоминается у каждого сотрудника): 1) как сейчас; 2) динамичный — колонки аппаратов с записями шире, пустые уже; 3) широкий — карточки, ячейки и колонки +40%, нижний горизонтальный скролл, автопрокрутка вправо/влево при подведении к краю. Дизайн расписания в остальном не трогать.
  - **Ответы Сергея 02.12:**
    - Светофор: ✅ Пришёл; ❌ — «Не пришёл» И «Отменил». Сгорание сеанса — по правилу отмены: отмена раньше чем за N часов (N в Настройках, 12–24) — без списания, позже — сеанс сгорает (статус late_cancel).
    - Шкала: при записи на произвольное время (шаг 40, запись 13:15) добавляется строка 13:15 только в этот день.
    - Режим Расписания и вид полосы — личные, хранятся в профиле сотрудника (как тема, app_users), едут на любое устройство.
    - Демо-скрин вариантов отображения карточки (02.12): «Цвет всей карточки» (пастельный фон этапа + насыщенная полоса слева), «Цветная полоска», «Стикер»; справа сверху «N/12» и статус-эмодзи, справа снизу автометки. Переключатель вида — личный.
- **30.11.2026 — карточка записи и ПКМ в Расписании (обсуждаем, ТЗ не собирать до «собирай»).** Сергей:
  - **ЛКМ по брони** — открывает карточку записи (сейчас `BookingDetailModal`). Редизайн: крупнее, читабельнее, информативнее, но без лишнего текста.
  - **ПКМ по брони** — контекстное меню (сейчас ПКМ сразу открывает `ClientPopup`): 1) Открыть карточку клиента; 2) Отчёт диетолога — сразу по этому клиенту (см. reports.md); 3) Заявка в воронке (перейти); 4) Изменить статус (booked/confirmed/attended/no_show/late_cancel/cancelled).
  - Этикетки брони (`crm_booking_labels`, Настройки → Занятия) объединяются с метками (Настройки → Метки), логика автоматические + ручные — см. crm-core.md (30.11).
  - Параллельно не закрыта автоматизация воронок (ТЗ 112–115, crm-leads.md) — доделываем.
  - **Решения Сергея 30.11 (ответы на вопросы, «пока запиши»):**
    - Редизайн — окно записи (`BookingDetailModal`); карточку заявки воронки не трогаем (пока).
    - Карточка записи — на виду: ФИО и телефон, время и аппараты, статус крупно, абонемент с остатком и сроком, метки, диетолог, последний InBody со стрелкой, заметка. Тренер, этикетки, отмена — вниз или в меню.
    - Вид брони в сетке: **автоматические метки — смайликами (эмодзи)**; **ручные метки — мелкими цветными насечками**. **Вся карточка заливается цветом только** для: новый клиент, требует внимания, нет оплаты, успех (пришёл), отмена. **Обводка по контуру** — когда нужна работа диетолога: «Новое меню» (= «Смена меню»), «Требует внимания». ⚠️ Уточнить в ТЗ: «Требует внимания» названо и в заливке, и в обводке — вероятно обводка (метка диетолога); спросить перед «собирай».
    - ПКМ «Заявка в воронке»: нет заявки — пункт серый; несколько — открывается последняя активная.
- **27.11.2026 — баг импорта записей (ТЗ 114, записано):** `fitbaseBookingsImport.ts` берёт клиентов без сортировки, а чекпоинт хранит `last_fid` и пропускает всех `fid <= last_fid` — при продолжении после рестарта пропустит необработанных клиентов. Исправить: `.order('fitbase_client_id')`. Пока обход: перед повторным запуском удалить `crm_settings.key='bookings_import_checkpoint'`.
- **27.11.2026 — перенос записей и посещений из Fitbase в наше Расписание (обсуждаем, ТЗ не собирать до «собирай»; отдельно от «финального перехода»).** Сергей: переносим из расписания Fitbase все записи со статусами (записан, подтверждён, отказался, пришёл, не пришёл, поздняя отмена) и сразу расставляем в нашем Расписании по аппаратам. Если на одно время на один аппарат в Fitbase записано больше людей, чем аппаратов (пример: 13:30 на Vacu 4 человека), лишних ставим на **виртуальные аппараты** (`crm_devices.is_virtual`). Время из Fitbase примерное — берём как есть. Черновик решений Claude: источник `/schedule-registration` (как в `fitbaseHistoryImport.ts`), брони в `crm_bookings` с пометкой источника и `fitbase_reg_id` (повторный запуск без дублей), сеансы абонементов при импорте НЕ списывать повторно (остатки уже пришли из Fitbase), пробные — бесплатная бронь системной услуги, в карточке клиента визиты из брони не дублировать с `crm_visit_history`. Ответы Сергея 27.11: период — **вся история**; пока **разовый перенос**, запуск кнопкой в новом разделе Настроек **«Синк с FB»** (там же потом все кнопки переезда: контакты, записи, продажи и прочее); виртуальных аппаратов сейчас 3, **добавить ещё 2** (до 5 на вид). ТЗ 113.
- **27.11.2026 — ФИНАЛЬНЫЙ ПЕРЕХОД С FITBASE (записано, ТЗ не собирать до «собирай»).** Одним пакетом перенести из Fitbase всё, что ещё живёт только там, и выключить синки с Fitbase: клиенты, визиты клиентов (в карточку), примерное расписание (в наше Расписание), покупки/абонементы, InBody и замеры, прочие синки. Общий список — `docs/QUEUE.md`, строка «Финальный переход». Здесь: **примерное расписание из Fitbase** (будущие записи клиентов) → `crm_bookings` нашего Расписания.
- **(записано 25.11.2026, сводка незакрытых задач, решения Сергея)**
  - **Перенос записи:** продавец (менеджер) переносит запись только на СЕГОДНЯ (любое свободное время в течение дня). На завтра и дальше — только управляющий и выше. Нужно новое право в PERM_CATALOG, напр. `schedule.reschedule_future` (выдаётся должностям управляющего и выше). Проверка на сервере.
  - Метки на брони — из общих Настроек меток (см. crm-core.md, 25.11).
  - Автоэтикетки по правилам Контроля — позже, вместе с Контролем.
- Открыто: нужен ли InBody 270 пятым «аппаратом» для брони (пока замер без брони аппарата).
- Автоустановка этикеток через модуль control (пока только ручная).
