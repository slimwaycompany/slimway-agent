# Модуль: Важное (попап важных дел)

Чат в claude.ai: «Переписать план ТЗ по новому списку» · Файл: `docs/modules/vazhnoe.md`

## Назначение
Кнопка в правом нижнем углу → попап у правого края со списком важного для сотрудника на сейчас: задачи на сегодня, новые лиды, что ждёт его реакции. Заведён 16.12.2026 по ответу Сергея («придумываем модуль, попап важное, частично логика текущего агента»).

## Где код
- Пока нет. Опора — вкладка «Агент» (модуль `ovcharka.md`): `public/window-app.js` («Сейчас важно», лента агента), `src/http/window.ts`, `src/jobs/watch.ts` (тревоги: новые лиды без задачи, неявки сегодня, кончающиеся абонементы), `src/jobs/watchBrief.ts` (утренняя сводка задач).

## Таблицы
- Пока нет. Использует данные агента (тревоги watch), задачи канбана (ТЗ 165), лиды воронки (`crm_leads`), карточки БП (`bp_cards`), колокольчик (`app_notifications`).

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер.
- 16.12.2026 — отдельный модуль, частично переносит логику вкладки «Агент» (что важно сейчас) в попап, доступный из любой вкладки. Делается в ТЗ 163 вместе со «Сводкой» и звуками.
- Каждый пункт списка — со ссылкой «перейти» в нужный раздел; что показывать — по правам сотрудника.

## Мобильная версия
<!-- Брейкпоинты: ≤640 телефон · 641–1024 планшет · >1024 десктоп -->

## Где код
- **`src/http/important.ts`** — `GET /kviz/api/important`: 15 с per-user cache; 8 параллельных блоков по видам (лиды, касания, задачи, записи, неявки, кончающиеся абонементы, БП-ожидание, возвраты-ожидание); `ImpKind` тип; `DEFAULT_KINDS_BY_DEPT` и `KIND_DEFAULTS`; настройка видов из `crm_settings.important.kinds_by_department`; `enabledKinds` по отделам пользователя (admin → все); охваты через `scopeOfAction`/`isV3User` с фоллбеком на `see_all`; ответ включает `available_kinds`. `GET/PUT /kviz/api/settings/important/kinds`.
- **`src/http/kviz.ts`** — функции `weatherCodeToIcon`, `fetchWeather`, `getGreeting`; `GET/PUT /me/prefs/sounds`; `GET/PUT /me/prefs/summary` (принимает `blocks: string[]`); `GET /kviz/api/summary` — 60 с per-user cache `_summaryCache`, 8 параллельных блоков (my_bookings/my_tasks/my_sales_shift/branch_plan/new_leads/birthdays/plans_ending/next_shift); `prefsTableError()` → 503 при отсутствии таблицы `app_user_prefs`.
- **`src/http/shell.ts`** — анимация `#imp-backdrop`: `opacity/visibility` + `cubic-bezier(.2,.8,.2,1)`; `prefers-reduced-motion` отключает переходы; чипы `#imp-chips` динамические (пустой div); колокольчик: кнопки «Очистить» и «История»; модал истории `#bell-hist-backdrop`.
- **`public/shell-app.js`** — `rebuildChips(availKinds, counts)` строит чипы из `available_kinds` ответа; `renderItems`/`renderList`; bell: `bellClearAll`, history modal (`openHistModal`/`closeHistModal`/`loadHistPage`/`renderHistItem`/`fmtNotifDate`); per-row X-кнопка очистки; `renderSummary` — greeting_name + date + weather + блоки в responsive grid.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `SoundsSection` с откатом при ошибке; `SummaryPrefsSection` с переключением и упорядочиванием блоков (`ALL_SUMMARY_BLOCKS`, ↑/↓); `ImportantSection` — таблица отдел × 8 видов, загрузка/сохранение через `/kviz/api/settings/important/kinds`, охраняется `usePerm('settings.important', 'edit')`; раздел «Важное по отделам» в группе «Автоматизация».
- **`kviz/client/src/tips/tips.ts`** — ключи `settings.sounds`, `settings.summary`, `settings.important`, `settings.summary.blocks`, `shell.bell.clear`, `shell.bell.history`, `shell.imp.fab`, `shell.imp.filter`, `shell.imp.go`, `shell.sum.btn`, `shell.imp.kinds`.

## Таблицы
- **`app_user_prefs`** — `user_id PK`, `sounds jsonb`, `summary jsonb` (`{enabled, auto_open, last_auto_date, blocks: string[]}`), `updated_at`. SQL-169: CREATE TABLE IF NOT EXISTS.
- **`crm_branches.lat, crm_branches.lon`** — координаты филиала для Open-Meteo (SQL-163 выполнен).
- **`app_notifications.cleared_at`** — timestamptz; нотификации с `cleared_at IS NOT NULL` скрыты из колокольчика, но видны в истории 30 дней. SQL-169: ALTER TABLE ADD COLUMN IF NOT EXISTS.
- **`crm_settings`** (key/value, branch_id) — ключ `important.kinds_by_department`: `{[deptId]: ImpKind[]}` — какие виды видит каждый отдел.

## Ключевые решения
- **15 с per-user кэш «Важного»** — Map на сервере; инвалидируется при любой мутации leads/lead_tasks/schedule.
- **Open-Meteo без ключа** — 30 мин серверный кэш; fallback `null` если координат нет или API недоступен.
- **Звуки без файлов** — WebAudio API, `OscillatorNode`; AudioContext создаётся на первое пользовательское действие.
- **Auto-open сводки раз в день** — сравнение `last_auto_date` (сохраняется в `app_user_prefs.summary`) с текущим UTC+5-днём (`Intl.DateTimeFormat`).

## Мобильная версия
- Панель «Важное» — на десктопе 380 px правая панель; на телефоне (`≤640`) bottom sheet 85% экрана (slide-up анимация), закрывается свайпом/кликом по overlay.
- Сводка — модал 420 px; на телефоне `width: 95vw`.

## Сделано
<!-- новые записи сверху -->

### 26.12.2026 · task 234 · новые метки клиентов в «Важном» и «Клиентах»

Три новых метки появляются в «Клиентах» и могут попасть в «Важное» через блок меток:
- `no_plan` — последний абонемент закончился, клиент ещё в «окне» (до `reactivation_from`).
- `reactivation` — клиент давно не занимается (прошёл `reactivation_from`).
- `has_result` — зафиксировано снижение веса (кг) или объёмов (см).

Параметры `no_plan` (`hour`, `months`) и `has_result` (`kg`, `cm`, `mode`, `base`) настраиваются в «Настройки → Метки». Подсказки: `labels.no_plan`, `labels.reactivation`, `labels.has_result` добавлены в `tips.ts`.

### 24.12.2026 · task 219.1 · Сводка грузится, ошибки сервера видны
**`src/http/kviz.ts`**: плохой `.catch` на supabase upsert заменён async IIFE с try/catch+лог; per-block 8-sec timeout через `_blockRun = Promise.race(work, timeout8s)`; `ctrlPromise` тоже 8 с; не класть в `_summaryCache` если хоть один блок вернул `{error:true}`. `/kviz/api` error handler — `next(err)` в центральный обработчик вместо self-handle.

**`public/shell-app.js`**: `loadSummary` — AbortController 15 с, отмена предыдущего при повторном вызове; 401 → «Сессия закончилась» + кнопка входа; retry-кнопка без `btn-secondary btn-sm` (inline-стиль, `min-height:44px`). `renderSummary` — `_no_schedule` и неизвестные коды блоков не рисуются карточкой; `_no_schedule` — строка внизу «Не задан график филиала» (для admin — ссылка в Настройки); `textContent` для имён (birthdays) и погоды.

### 24.12.2026 · task 202 · Сводка: загрузка/ошибка, погода не блокирует, getBranchControl один раз
**`public/shell-app.js`**: `loadSummary()` показывает спиннер во время загрузки; при ошибке показывает «Не загрузилось» и кнопку «Повторить»; каждый блок с `bdata.error` показывает «Не загрузилось» отдельно. **`src/http/kviz.ts`**: погода через `Promise.race([fetchWeather(), timeout(1000)])` — если не успела, сводка отдаётся без неё и `fetchWeather()` продолжает в фоне для обновления кэша. `getBranchControl` вызывается один раз (shared `ctrlPromise`) для всех трёх блоков (`cash_not_closed`, `shift_not_accepted`, `cash_diff`). `getSoundsPolicy` переведён на `app_org_unit_members` (убран ошибочный join `app_org_memberships`).

### 24.12.2026 · task 196 · watch_alert в «Важном» с кнопкой «Принял»

**`src/http/important.ts`**: новый вид `watch_alert` — добавлен в `ImpKind`, `KIND_DEFAULTS`; блок №10 в `Promise.all` читает `watch_alerts WHERE acked_at IS NULL`; каждая тревога попадает в «Важное» с `item.actions = [{label:'Принял', api:'/kviz/api/watch/ack/:id'}]`; доступно admin или при `shell.important`.

Новые эндпоинты в `important.ts`:
- `POST /kviz/api/watch/ack/:id` — ставит `acked_at = now()` (тревога исчезает из «Важного»)
- `POST /kviz/api/watch/unack/:id` — сбрасывает `acked_at = null` (возвращает тревогу)

**`public/shell-app.js`**: `renderItems` поддерживает `item.actions[]` — рендерит кнопки, делает `fetch(act.api, {method:'POST'})`, после успеха скрывает строку и перезагружает панель через 500 мс.

**`public/ui/tips.js`**: ключ `'important.watch_alert.ack'`.

**`kviz/client/src/tips/tips.ts`**: ключ `'important.watch_alert.ack'`.

### 23.12.2026 · ТЗ 188 · device_blocked в «Важном»
`src/http/important.ts`: новый kind `device_blocked` (в `ImpKind`, `KIND_DEFAULTS`). Блок №9 — запрашивает `crm_devices WHERE blocked_at IS NOT NULL AND is_virtual=false AND status<>'disabled'`; отображается при `service.labels` или admin; guard checkSql188. Пермишн-переменная `hasService`. Ссылка → `section: 'schedule'`.

### 23.12.2026 · task 183 · Сводка по филиалам, погода, звуки по событиям, запреты по отделам

**Сводка — новые блоки** (`src/http/kviz.ts`, `src/core/branchControl.ts`): `GET /kviz/api/summary` добавил 3 блока через `getBranchControl(branchIds, now)`: `cash_not_closed` (незакрытые смены >1 ч после окончания работ), `shift_not_accepted` (приём смены не создан >1 ч после первой отметки), `cash_diff` (расхождение Z-отчёт ≠ смена). Суммы кассы `cash_diff` отдаются только при праве `kassa.closings`. Бейдж `rail-badge-summary` на кнопке «Сводка» — из `GET /kviz/api/badges` поле `summary_alerts`.

**Погода** (`src/http/kviz.ts`): `fetchWeather` итерирует активные филиалы из `crm_branches` (не хардкод `FIRST_BRANCH_ID`); Map-кэш `_weatherCache` по `branchId`; логирует `resp.status` (не `resp.ok`).

**Права** (`src/core/permissions.ts`): `settings.sounds` в PERM_CATALOG + ACCESS_CATALOG; `settings.important` в ACCESS_CATALOG. `birthdays` блок → право `feed.main`, `plans_ending` → `clients.list` (было `crm.clients`).

**Звуки: 14 мелодий + новая архитектура** (`public/ui/sounds.js`): GainNode+DynamicsCompressor цепочка (`gain 0–1.5`); BroadcastChannel `sw-sounds` — играет только последнее сфокусированное окно; anti-spam 5 с глобально; `playSound(eventType)`, `testSound(type, code, vol)`, `updateSoundPrefs(prefs, policy)`, `initSounds()`.

**Звуки: настройки** (`kviz/client/src/pages/crm/SettingsPage.tsx`): `SoundsSection` — master on/off + volume, таблица по событиям (on/off + мелодия + volume + ▶ + lock). `SoundsPolicySection` — `GET/PUT /kviz/api/settings/sounds/policy`, lock_enabled + min_volume + locked_events, право `settings.sounds`. `SoundPrefs` тип. 14 мелодий: rise/double/alert/knock/chord/ping/splash/calm/bell/marimba/gong/pip/chime/fanfare.

**Звуки: события** (`public/shell-app.js`, `src/lib/notify.ts`, `src/http/bp.ts`, `src/core/liveBus.ts`): LiveEvent добавил `sound?` и `users?: string[]`; SSE-фильтрация по `users` на сервере (поле не утекает клиенту); `emitLive({ topic:'sound', sound:'shift_start', users:[id] })` при checkin; `detectAndPlayImpSound(d)` по delta ключей `/important` (ImpKind → мелодия, приоритет, localStorage daily cache `sw.imp.keys`); 60 с независимый интервал poll `/important`.

**Тесты** (`src/core/branchControl.test.ts`): 13 тест-кейсов (shift_not_accepted, cash_not_closed, cash_diff, no_schedule, exception-day, 2 филиала, пусто). `tsconfig.json`: `src/**/*.test.ts` добавлен в exclude.

**Tips** (`kviz/client/src/tips/tips.ts`): 10 новых ключей (`settings.sounds.*`, `settings.sounds-policy`, `summary.block.*`, `summary.alerts_badge`).

### 22.12.2026 · task 179 · Важное: настройки по сети (FIRST_BRANCH_ID)

**`src/http/important.ts`:** `GET /kviz/api/important/kinds` и его PUT теперь читают/пишут `crm_settings` по `FIRST_BRANCH_ID` (не по активному филиалу пользователя) — настройка «Важного» сетевая.

**`src/http/kviz.ts`:** аналогичный фикс для `GET/PUT /kviz/api/settings/important/kinds`. Погода: TTL 30 мин при успехе и 2 мин при ошибке (было всегда 30 мин).

### 19.12.2026 · task 169 · Важное по отделам, сводка с блоками, очистка и история уведомлений

- **Фикс 500 префов** (`src/http/kviz.ts`): `prefsTableError()` возвращает 503 при отсутствии `app_user_prefs`; GET/PUT `prefs/sounds` и `prefs/summary` используют явную проверку `{data,error}` без try/catch.
- **Сводка с блоками** (`src/http/kviz.ts`): `GET /kviz/api/summary` → 8 параллельных блоков (my_bookings/my_tasks/my_sales_shift/branch_plan/new_leads/birthdays/plans_ending/next_shift), 60 с per-user cache `_summaryCache`; `SummaryPrefsSection` в Настройках позволяет выбирать и упорядочивать блоки; `renderSummary` в shell-app.js отображает блоки как grid-карточки.
- **Важное по отделам** (`src/http/important.ts`): 8 видов (`ImpKind`), конфигурация отдел × виды в `crm_settings`; `GET/PUT /kviz/api/settings/important/kinds`; v3 охваты через `scopeOfAction`/`isV3User`; исправлен баг `booking_date` (было `date`); ответ добавляет `available_kinds`.
- **Плавная анимация** (`src/http/shell.ts`): `opacity/visibility` вместо `display` на `#imp-backdrop`; `cubic-bezier(.2,.8,.2,1)`; `prefers-reduced-motion` отключает анимации.
- **Чипы динамические** (`public/shell-app.js`): `rebuildChips(availKinds, counts)` строит кнопки из `available_kinds` ответа; статические чипы убраны.
- **Уведомления: «Очистить» + история** (`src/http/feed.ts`): `GET /notifications` фильтрует по `cleared_at IS NULL`; `POST /notifications/clear` ставит `cleared_at`; `GET /notifications/history` — 30 дней, курсорная пагинация, фильтр по виду; cleanup ≥30 дней в `runFeedAuto`.
- **Bell-история modal** (`public/shell-app.js`): `openHistModal`/`loadHistPage`/`renderHistItem`; per-row X-кнопка каждого уведомления.
- **Настройки → «Важное по отделам»** (`SettingsPage.tsx`): `ImportantSection` — таблица отдел × 8 видов; право `settings.important`; группа «Автоматизация».
- **Права**: `settings.important` добавлен в `ACCESS_CATALOG`.
- **Подсказки**: 5 новых ключей в `tips.ts`.

### 17.12.2026 · task 163 · Панель «Важное», сводка, звуки

- **Права** — `src/core/permissions.ts`: добавлены `shell.important` и `shell.summary` во все 24 пресета должностей и в `PERM_CATALOG` (группа «Оболочка»).
- **API «Важное»** — `src/http/important.ts` (новый): `GET /kviz/api/important` с 15 с per-user cache; 4 параллельных запроса: inbox-лиды, касания на сегодня, задачи/просроченные, записи без статуса после прошедшего времени. `invalidateImportantCache()` вызывается из пост-мутационного middleware `kviz.ts`.
- **API префов и сводки** — `src/http/kviz.ts`: `GET/PUT /me/prefs/sounds` и `/me/prefs/summary` (хранятся в `app_user_prefs`); `GET /kviz/api/summary` → `{greeting, weather:{icon,temp,description}, important_count}`; погода через Open-Meteo с 30 мин кэшем.
- **Оболочка HTML/CSS** — `src/http/shell.ts`: FAB `#imp-fab` (красный бейдж), `#imp-panel` с чипами и списком, кнопка «Сводка» в топ-баре, `#sum-modal` с блоками погоды и приветствия.
- **JS оболочки** — `public/shell-app.js`: Important IIFE + Summary IIFE + обновление по SSE (`d.topic === 'important'`) + 60 с интервал.
- **Звуки** — `public/ui/sounds.js` (новый): 8 WebAudio мелодий без аудиофайлов; `window.ui.playSound(type)`.
- **Настройки** — `SettingsPage.tsx`: разделы «Звуки» и «Сводка» в группе «Моё».

## Открытые баги
- …

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 234 (новые метки в «Важное по отделам»).
- **24.12.2026, список Сергея (42 пункта).** ТЗ 202 (сводка молчит при ошибке, политика звуков; собрано). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 188–189: просроченное ТО аппарата показывать здесь.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - Ответы 22.12: «нет приёма смены» через час после открытия филиала, «касса не закрыта» через час после закрытия; звуки: отделам запрещать и отключение, и громкость ниже минимума (ТЗ 183).
  - п.1 сводка: блоки «касса не закрыта (Z)», «нет приёма смены», «расхождения по кассе» по филиалам; погода пуста, вероятно, из-за пустых lat/lon; birthdays не выбирает birth_date → ТЗ 183, баги → 179.
  - п.2 звуки: playSound вызывается только для summary_open; нужны вызовы по событиям, варианты, громкость, проверка, запреты по отделам → ТЗ 183.
  - п.3 баг: список отделов фильтруется по branch_id активного филиала (у отделов пусто); important.ts читает session.unit_ids вместо session.units[].id → ТЗ 179.
- **SQL-169 (Сергей выполняет вручную):**
  1. `ALTER TABLE app_notifications ADD COLUMN IF NOT EXISTS cleared_at timestamptz;`
  2. `CREATE TABLE IF NOT EXISTS app_user_prefs (user_id uuid PRIMARY KEY REFERENCES app_users(id), sounds jsonb DEFAULT '{}', summary jsonb DEFAULT '{}', updated_at timestamptz DEFAULT now());`
- Звуки пока только инфраструктура (`sounds.js`); вызов `window.ui.playSound(type)` нужно добавлять по местам событий (новый лид, сообщение, etc.) в отдельной задаче.
- Блок «Следующая смена» в сводке (`next_shift`) требует таблицы `staff_schedule_days` с заполненными данными.
- Блок `branch_plan` в сводке показывает `null` пока нет таблицы плана по филиалу — graceful fallback уже есть.
