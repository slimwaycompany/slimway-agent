# Модуль: Инфраструктура, вход, оболочка

Чат в claude.ai: «Агент и овчарка» · Файл: `docs/modules/infra.md`

## Назначение
Сервер, деплой, cron, вход сотрудников и оболочка рабочего окна (вкладки, боковые кнопки).

## Где код
- `src/index.ts` — точка входа: все `/run/*` и `/health`, подключение middleware и роутеров
- `src/http/auth.ts` — `makeToken`, `getSession`, `requireAuth`, rate limiter (10 попыток / 15 мин), cookie `swtoken`, Bearer-токен для расширения
- `src/http/shell.ts` — `/` (оболочка), `/login`, `/kviz/api/me`, `/kviz/api/logout`; рендер HTML пэйнов с 10 вкладками; инъекция Настроек (admin only)
- `public/shell-app.js` — клиентский JS оболочки: `showTab`, боковые кнопки, badge'и, повторный клик по активной вкладке = домой
- `src/db/supabase.ts` — клиент Supabase (`service_role`)
- `src/core/` — helpers: `alertError`, `shortName`, `almatyNow`, `isInWorkWindow`, `isInWatchWindow`
- `kviz/client/src/App.tsx` — React роутинг всех вкладок; `RequireAuth` wrapper
- `kviz/client/src/utils/iframe.ts` — `isEmbedded`, `postToParent`

## Таблицы
- `app_users` — сотрудники, `display_name`, роль `admin` / `manager`; пароль проверяет `app_check_login` (PostgreSQL function)
- `job_runs`, `job_locks` — запуски и блокировки задач
- `server_boots` — журнал запусков сервера: `id, started_at, last_seen_at, ended_at, ended_clean, version, instance` (task 162)

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер; задача без мобильной вёрстки не считается выполненной. Проверка `npm run check:mobile`, скриншоты 375 и 1440 в отчёте.
- **postMessage-протокол открытия карточек (task 179+186).** Из любого iframe в оболочку: `{type:'open-entity', kind, id}` — переключить вкладку и открыть карточку (kind: booking/client/lead/task/bp/sale); `{type:'open-profile', id}` — открыть overlay профиля сотрудника. Оболочка проверяет `e.origin`, вид и право на вкладку. `_swOpenQueues` держит очередь пока страница не прислала `{type:'sw-opened', id}`. Нет права: «Нет доступа к разделу». Нет записи: понятное сообщение.
- Render free (512 МБ), автодеплой из `main`; cron-job.org будит и запускает задачи. Часовой пояс Asia/Yekaterinburg (UTC+5).
- Cron: `/health` 7:25, 7:35, 7:45, 7:55; trial каждые 5 мин 8–22; budget в 8,10,…,22; daily-summary 22:25 будни / 20:55 выходные.
- **Планировщик (task 221):** `src/core/scheduler.ts` — сервер сам запускает `feed-auto`, `tasks-due`, `device-maintenance`. Cron-job.org задания `/run/feed-auto`, `/run/tasks-due`, `/run/device-maintenance` **можно отключить** — сервер покрывает их при `RENDER=true`. `/run/*` превращаются в `runJob('...', 'cron')` и продолжают работать как резерв. `/health` оставить (будит Render free-инстанс). `SCHEDULER_OFF=1` полностью отключает планировщик.
- Cookie `swtoken`: HMAC-SHA256 (ключ `WINDOW_SECRET || CRON_SECRET`), 30 дней, HttpOnly, Secure, SameSite=Lax. Bearer — для iframe расширения.
- Экран выбора — только сразу после входа; при перезагрузке — та же вкладка (localStorage `sw_tab`).
- 11+ вкладок: Лента → Менеджер → Агент → Расписание → Клиенты → Воронка → Чаты → Касса → Задачи → Бизнес-процессы → Склад → Квалификация → Замеры → Отчёты → Настройки. Боковые кнопки генерируются динамически в `buildSideBtns()` из `ALL_TABS_ORDER` + `canTab()` (task 170), без хардкода id. Значки шапки: `.hdr-icon-btn` (task 170). Режим ожидания: `#idle-screen` (5 мин, `window.__swBusy`, task 170).
- Повторный клик по активной вкладке = возврат на начальный экран.
- `/api/*` без входа → 401 JSON, никогда не редирект. Прямой заход на `/window`, `/kviz/*` → редирект на `/`.
- Батник `slimway_start.bat` у Сергея открывает Chrome с рабочими вкладками.

## Мобильная версия
Задача 34 (04.11.2026):
- **Оболочка (`shell.ts`, `shell-app.js`)**: логин-карточка `width:min(320px,100%)`, input `font-size:16px`, вкладки с `overflow-x:auto` + `scrollIntoView` при переключении, боковые кнопки скрыты на ≤1023px, аватар-меню пользователя на мобиле.
- **Общие UI-компоненты** (`kviz/client/src/components/ui/`): `Modal` (bottom sheet ≤640px), `ResponsiveTable` (cards на телефоне / table на десктопе), `FilterBar` (кнопка + нижняя панель на телефоне), `PageHeader` (flex-column на телефоне).
- **Брейкпоинты**: ≤640px — телефон, 641–1024px — планшет, >1024px — десктоп; объявлены в `index.css`.
- CSS для safe-area insets, `100dvh`, `font-size:16px` на input.

## Сделано
### 26.12.2026 · task 235 · shell-app: один таймер important

- `public/shell-app.js`: убран дублирующий `setInterval(loadImportant, 60000)` (строка ~3484); остался один `impInterval`; `closePanel` больше не сбрасывает интервал — он работает фоново для sound-детекции.

### 25.12.2026 · task 230 · ApiError, видимые ошибки, check:names

- `kviz/client/src/api.ts`: добавлен класс `ApiError extends Error` (поля `status`, `code`, `body`); `parseJson` теперь бросает `ApiError` вместо `Error` при `!r.ok`.
- `kviz/client/src/main.tsx`: обработчик `unhandledrejection` — перехватывает `ApiError`, показывает `toast.error()` с дедупликацией 3 с; 401 игнорируется (сессия истекла).
- Все вызовы `apiPost`/`apiGet` в `CashDocsJournal.tsx`, `SkladPage.tsx`, `NewMeasurePage.tsx`, `SchedulePage.tsx` переведены с паттерна `r?.error` на `try/catch(ApiError)`.
- `scripts/check-client-names.js` (новый): запускает `tsc --noEmit` на клиенте, считает фатальными только TS2304/TS2552 (необъявленные имена), прочие ошибки типов пропускает с подсчётом.
- `package.json`: добавлен скрипт `check:names`; `build` запускает его перед `build:kviz`.

### 25.12.2026 · task 225 · Мониторинг, CI/staging/бэкапы

**`src/core/appEnv.ts`** (новый): `isStaging`, `isProduction`, `checkStagingGuard()` — сервер не стартует если staging подключён к боевой базе (сравнивает `PROD_SUPABASE_REF` с `SUPABASE_URL`). `isExternalDisabled()` — возвращает `true` в staging.

**`src/index.ts`**: вызов `checkStagingGuard()` при старте; `GET /health/deep` (кэш 20 с, `x-health-secret` через `timingSafeEqual`, проверяет db/storage/errors с 4 с таймаутом, возвращает `{ok, version, uptime_s, checks}`); `POST /health/events` — хранит события аптайма от Cloudflare Worker. Версия из `src/buildInfo.json`.

**`src/http/vault.ts`**: `/health/deep` добавлен в список путей, которые не блокируются режимами обслуживания/АЗ5.

**`src/config.ts`**: добавлены `HEALTH_SECRET`, `APP_ENV`, `PROD_SUPABASE_REF`, `STAGING_MAIL_TO`, `SMOKE_URL`.

**`src/core/featureFlags.ts`**: `isFitbaseDisabled()` возвращает `true` в staging — все внешние каналы отключены.

**`src/core/mail.ts`**: почта в staging уходит только на `STAGING_MAIL_TO`, не на `ALERT_EMAIL`.

**`src/http/shell.ts`**: объявление `ТЕСТОВЫЙ СЕРВЕР — данные не настоящие` из `GET /kviz/api/announcement` в staging.

**`src/http/monitor.ts`**: новые эндпоинты `POST /kviz/api/monitor/client-error` (rate-limit, PII-санитизация), `GET /kviz/api/monitor/client-errors`, `GET /kviz/api/monitor/uptime`, `GET /kviz/api/monitor/backup`. **`src/core/monitor.ts`**: `hourlyCleanup` чистит `app_client_errors` и `app_uptime_events` (60 дней).

**`kviz/client/src/lib/clientErrors.ts`** (новый): перехват `window.error`/`unhandledrejection`, дедупликация (1/60с на fingerprint, max 10/мин), PII-санитизация, POST на `/kviz/api/monitor/client-error`. Подключён в `kviz/client/src/main.tsx` через `installClientErrorHandlers()`. Аналогичный блок добавлен в `public/shell-app.js`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`MonitorSection`): 3 новые карточки — «Сбои сервера», «Ошибки на экранах», «Копии базы». **`kviz/client/src/tips/tips.ts`**: 3 новых tip-ключа (`settings-monitoring-uptime`, `settings-monitoring-client-errors`, `settings-monitoring-backup`).

**`monitor/`** (новый): `worker.js` — Cloudflare Worker; cron каждые 2 мин, 3 проверки (`/health`, `/health/deep`, `/login`), 2 неудачи → тревога, 3 × SLOW_MS → «медленно», напоминание раз в 30 мин, восстановление с длительностью сбоя; KV только при смене состояния; `GET /` статус, `GET /test?key=...` тест-письмо. `wrangler.toml` с KV binding STATE. `monitor/worker.test.js` — 7 тестов.

**`.github/workflows/check.yml`** (новый): Node 22, `npm ci`, `check:colors`, `check:mobile`, `npm test`, `npm run build`. **`.github/workflows/backup.yml`** (новый): ежедневно 03:30 UTC+5 — `pg_dump`, шифрование `age`, загрузка в Cloudflare R2, хранение 14 дн / 6 мес, тест-восстановление 1-го числа, POST `/health/events` с результатом.

**`scripts/seed-staging.ts`** (новый): заполняет staging-базу тестовыми данными (200 клиентов, товары, пользователь admin). **`scripts/smoke-staging.ts`** (новый): базовые проверки staging (health, login, список клиентов).

**`docs/STAGING.md`**, **`docs/RESTORE.md`**, **`docs/SETUP-225.md`** — новые инструкции. **`package.json`**: `npm test` добавлены 4 ранее пропускавшихся теста + `node monitor/worker.test.js`.

**Таблицы** (SQL-225): `app_client_errors` (fingerprint+day дедуп через RPC `app_client_error_hit`), `app_uptime_events`.

### 25.12.2026 · task 224 · Почта сотрудника и сброс пароля по ссылке (инфра-часть)

**`src/core/mail.ts`**: `sendAuthMail(to, subject, html, text)` — SMTP через nodemailer; при ошибке пробует запасной путь: POST на `MAIL_RELAY_URL` с `{ secret, to, subject, html, text }`. `docs/reference/mail-relay.gs` — Google Apps Script для того же ящика (секрет в Script Properties). **`src/config.ts`**: добавлены `MAIL_RELAY_URL`, `MAIL_RELAY_SECRET` (опциональные); удалены `STAFF_PWD_KEY`, `MASS_RESET_PASSWORD`. **`src/http/shell.ts`**: `/reset` страница + `POST /api/reset/check` + `POST /api/reset` + `POST /api/forgot-password`.

### 25.12.2026 · task 221 · Формы docx и xlsx, планировщик задач сервером

**`src/core/scheduler.ts`** (новый): `startScheduler()`/`stopScheduler()`/`runJob(name, source)`. Три задачи: `feed-auto` (ежедневно после 08:00 UTC+5), `tasks-due` (каждые 15 мин), `device-maintenance` (каждые 30 мин). Dedup через `app_scheduled_runs` (INSERT → 23505 → stale recovery >15 мин → retry on error ×3 через 5 мин). Manual-запуск получает уникальный слот `ISO-19`. Запускается только при `RENDER=true && !SCHEDULER_OFF`. Первый тик через 30 с, затем каждые 60 с. Cleanup строк >60 дней раз в сутки. При maintenance/AZ5 — silent skip. Если таблица не создана (SQL-221 не выполнен) — прямой запуск без dedup.

**`src/index.ts`**: `/run/feed-auto`, `/run/tasks-due`, `/run/device-maintenance` → `runJob(name, 'cron')`; `startScheduler()` после `startMonitor()`; `stopScheduler()` в `gracefulShutdown`.

**`src/config.ts`**: добавлены `SCHEDULER_OFF` (transform `'1'`→`true`) и `RENDER` (optional string).

**`src/http/monitor.ts`**: `GET /kviz/api/monitor/schedule` — последние 100 строк `app_scheduled_runs`; `POST /kviz/api/monitor/schedule/run` — ручной запуск (только admin).

**`src/http/docs.ts`**: `effectiveKind(code, rec)` — `sheet_json` → 'sheet', `html` → 'html', иначе `KIND_META[code]`; `detectOfficeType(buf)` — OLE2/DOCX/XLSX по magic bytes и ZIP-записям. Единый `POST /kviz/api/docs/templates/:code/import` принимает `.docx`/`.xlsx` ≤2 МБ; возвращает `{kind, fields_found, fields_missing, fields_unknown, warnings}`. `effectiveKind` заменил прямое чтение `KIND_META` во всех маршрутах (список, GET/PUT шаблона, версии, образец, просмотр). Старый `import-xlsx` без файла сохранён для восстановления с диска.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (`DocumentsSection`): одна кнопка «Загрузить файл» (`accept=".docx,.xlsx"`); импорт-результат заменил `unknownVars`-баннер (warnings + found/missing/unknown); `effectiveIsSheet` из `importResult`. (`MonitorSection`): блок «Расписание» — таблица трёх задач (статус, источник, время), «Запустить сейчас» для admin.

**`kviz/client/src/tips/tips.ts`**: `settings.docs.import-file`, `settings-monitoring-schedule`.

**`src/core/scheduler.test.ts`** (новый): 3 теста — слот UTC+5 на смене дня, `effectiveKind` все 3 ветки, dedup double-run (insert + claimed=false).

### 24.12.2026 · task 219.1 · expressAsync.ts — правильный patch Layer, тест asyncErrors
**`src/lib/expressAsync.ts`** (новый): `patchExpressAsync()` — patch `Layer.prototype.handle_request` через `this.handle` напрямую (не `origHandle`, который не возвращал Promise); ошибка после `res.headersSent` — только лог+end, `next` не вызывается. `src/index.ts`: import + call вместо inline-patch; `addMonitorError` добавлен в `unhandledRejection`. `src/http/asyncErrors.test.ts` (новый): 4 теста (async 500 в app, sync 200, Router 500, error after sent). `package.json`: тест добавлен в `npm test`.

**Примечание:** `supabase.from(...).upsert(...)` и подобные запросы не имеют метода `.catch` напрямую — нужно оборачивать в `async IIFE` или `Promise.resolve(...)`. `storage.remove()` возвращает обычный Promise — его `.catch` работает корректно.

### 24.12.2026 · task 210 · runFeedAuto: newcomer и holiday поздравления

**`src/http/feed.ts`** — `runFeedAuto()` теперь помимо ДР/годовщин создаёт два вида авто-постов: **newcomer** (нанятые в окно ±7 дней от `hired_on`; batch-fetch должностей и филиалов; `auto_key='newcomer:<userId>'`) и **holiday** (праздники из `crm_settings 'feed.holidays'` или DEFAULT_HOLIDAYS; сверяет дату MM-DD / YYYY-MM-DD; `auto_key='holiday:<date>:<code>'`). Дедупликация через `auto_key` — стандартная.

### 24.12.2026 · task 202 ч.1-2 · Сервер не падает от одной ошибки, retry при 502, buildInfo
**`src/index.ts`**: `asyncWrap(router)` патчит все `router.get/post/patch/delete/put` — оборачивает async-хендлеры в try/catch → `next(err)`. Вызывается на каждом Router до монтирования. Общий обработчик ошибок Express пишет маршрут/метод/userId/стек в monitor (без тел запросов, телефонов, паролей). `unhandledRejection` → log + продолжение. `uncaughtException` → log + `process.exit(1)` + `ended_clean=false`. SIGTERM: грейсфул шутдаун 10 с (закрывает SSE), `ended_clean=true`. `app.listen('0.0.0.0')`, `keepAliveTimeout=120000`, `headersTimeout=121000`. RSS > 400 МБ → warning раз в час.

**`src/http/shell.ts`**: читает `dist/buildInfo.json` (не `build-info.json`); `?v=<commit>` в URL shell-app.js.

**`public/shell-app.js`**: retry при 502/503/504 — exponential backoff 5→15→30→60 с; баннер «Сервер перезапускается, подключаемся…» пока нет ответа; SparkLine рисует только числа.

**`public/sw.js`**: CACHE = `'kviz-v2'` (сбрасывает старый кэш).

**`kviz/client/src/api.ts`**: при 502/503/504 и non-JSON → `'Сервер перезапускается, повторите через минуту'`; 404 → `'Действие не найдено на сервере'`; общий обработчик показывает тост если страница не поймала ошибку.

### 24.12.2026 · task 186 · open-profile postMessage в оболочке
**`public/shell-app.js`**: `openProfileOverlay(url, name)` — второй аргумент `name` используется как заголовок (раньше всегда «Мой профиль»); фон `var(--surface,#fff)` (убран несуществующий `--surface-1`). Добавлен обработчик `open-profile` в postMessage-listener: принимает `{type:'open-profile', id}` из любой вкладки, проверяет uuid-формат, открывает overlay с именем сотрудника.

<!-- новые записи сверху -->
### 23.12.2026 · task 192 · Оболочка: левая панель, раздел-бар, три режима навигации
**`src/http/shell.ts`:** `ui_prefs` из сессии → `window.SW_NAV_PREFS`; новые CSS-блоки и HTML-элементы оболочки (`#left-panel`, `#section-bar`, `#lp-hover-pop`, `#sb-menu-box`); ua-menu: убран переключатель темы, добавлен блок кэша.
<!-- новые записи сверху -->
### 23.12.2026 · task 191 · Скорость и кэш: Server-Timing DB, бейджи 20s, state 60s, hidden-guard, IndexedDB воронки

**`src/core/monitor.ts`:** `pingDb()` — лёгкий запрос к `crm_settings` раз в 5 мин, результат в `dbPingMs`; `currentSnapshot()` включает `db_ping_ms`.

**`src/http/kviz.ts`:** Server-Timing добавляет `db;dur=X;desc="Nq"` из `dbAls` контекста; `/kviz/api/badges` — 20s кэш per `userId:branchId` через `badgesCache` Map.

**`src/http/window.ts`:** `/window/api/state` при `since_id=0` — 10s кэш `_stateCache`.

**`public/window-app.js`:** интервал 10s→60s, `fetchState()` пропускает вызов при `document.hidden`; `visibilitychange` вызывает `fetchState()` при возврате.

**`public/shell-app.js`:** удалена мёртвая функция `fetchBellCount`; `pollBadges()` — guard `document.hidden`; `visibilitychange` вызывает `pollBadges()` при возврате на вкладку.

**`kviz/client/src/pages/crm/ClientsPage.tsx`:** `limit: '100'` → `'50'` в `load()` и `loadMore()`.

**`src/http/feed.ts`:** `/feed/posts` — `orgUnits` и `readSet` запросы параллельно через `Promise.all`.

**`kviz/client/src/pages/crm/FunnelPage.tsx`:** доска-лиды мигрированы с `localStorage` на `dcGet/dcSet`; `freshLeadsRef` предотвращает затирание свежих данных кэшем.

**`kviz/client/src/pages/crm/feed/Widgets.tsx`:** stale-while-revalidate через `dcGet/dcSet`; `setData(d => d ?? hit.data)` — не затирает свежие данные.

**`kviz/client/src/tips/tips.ts`:** 2 ключа — `settings-monitoring-db-ping`, `stale.refreshing`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`:** `db_ping_ms` в `SnapShot`; карточка «База отвечает за N мс» с предупреждением >150 мс.

### 23.12.2026 · task 190 · Боковые кнопки, кэш-бастинг, Cache-Control, z-index меню, SW-очистка

**`src/http/shell.ts`:** читает `buildInfo.json` → `_buildNum`; добавляет `?v=${_buildNum}` к `shell-app.js`, `window-app.js`, `tokens.css`, `ui.js`, `tips.js`, `sounds.js`; заголовок `Cache-Control: no-cache, no-store, must-revalidate` на HTML-ответ оболочки; `#top-bar{z-index:200}` (было 10 — меню профиля уходило под рейл-панель); `.rail-av{overflow:visible}` (было `hidden` — обрезало зелёную точку онлайн); `.rail-av::after{border:2px solid var(--bar)}`; `.tab-collapse-btn{color:var(--on-app)}`; `.side-btn{display:none!important}` (защита); `#choice-screen` — добавлены `background` + `backdrop-filter`; KIND_TAB в `shell-app.js` дополнен `employee`, `fin_doc`, `sklad_doc`, `refund`.

**`public/shell-app.js`:** удалены `setSideBadge`, `SIDE_ICO_LEFT/RIGHT`, `ALL_TABS_ORDER`, `buildSideBtns()`.

**`kviz/client/src/App.tsx`:** кнопка «Обновить» в `VersionBanner` — сначала `unregister()` всех SW, затем `caches.delete()` всех ключей, затем `reload()`.

### 23.12.2026 · task 182 Commit 3 · Постоянный кэш в браузере: Service Worker, IndexedDB dataCache, sw_enabled toggle

**`public/sw.js`** (новый): Cache-first сервис-воркер scope `/`. Перехватывает GET `/kviz/assets/*`, `/img/*`, `/ui/icons/*`, иконки/webmanifest. Не перехватывает навигацию и API. При activate удаляет старые версии кэша и `clients.claim()`.

**`kviz/client/src/lib/dataCache.ts`** (новый): IndexedDB (`sw-cache`, store `api`), ключ `${user}:${key}`. TTL 14 дней, лимит 50 МБ. `isCacheable(url)` блокирует /cash-reports/, /z-report, /salary, /vault, /me/totp, /anketa, /chats/.*/messages, /statement, /finance/reports. `dcGet/dcSet/dcClear/dcSize/dcEvict` — полный CRUD + eviction при старте.

**`kviz/client/src/lib/useCachedApi.ts`**: мигрирован с localStorage на IndexedDB. Удаляет старые ключи `cca:*` при первом запуске. `dcEvict()` один раз при монтировании. `dcClear()` при 401 перед `auth-required`. Добавлены `savedAt: number | null` и `stale: boolean` в возврат.

**`src/http/kviz.ts`**: `/kviz/api/badges` включает `sw_enabled` (читает из `crm_settings` ключ `ui.sw_enabled`); `GET /kviz/api/crm/settings/sw` и `PATCH /kviz/api/crm/settings/sw` — только для admin.

**`public/shell-app.js`**: регистрирует `/sw.js` при загрузке; `applySw(enabled)` — регистрирует или отменяет регистрацию при изменении флага `sw_enabled` из badges.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: ProfileSection — `dcSize()` при монтировании → «Занято: X МБ» + кнопка «Очистить сохранённые данные»; `dcClear()` при логауте. MonitorSection — чекбокс «Кэшировать статику в браузере (Service Worker)», `GET/PATCH /kviz/api/crm/settings/sw`.

### 23.12.2026 · task 182 Commit 2 · Программа по частям: React.lazy, Suspense, version banner, prefetch, vite manualChunks

**`kviz/client/src/App.tsx`:** все 25 страниц через `React.lazy(() => import(...))`. `<Suspense fallback={<PageSkeleton />}>` обёртывает роуты. `VersionBanner` опрашивает `/kviz/api/status` каждые 5 мин, показывает полоску «Вышла новая версия» с кнопкой «Обновить» при смене версии. После auth `requestIdleCallback` предзагружает 4 приоритетных чанка (Schedule, Clients, Kassa, Funnel).

**`kviz/client/src/components/ui/ErrorBoundary.tsx`:** `ChunkLoadError` → авто-перезагрузка один раз (через `sessionStorage`).

**`kviz/client/vite.config.ts`:** `manualChunks`: `vendor-react` (react+dom+router), `vendor-radix`, `vendor-charts` (recharts+d3), `vendor-xlsx`.

**`kviz/client/src/index.css`:** `@keyframes pulse` для скелета.

**`kviz/client/src/tips/tips.ts`:** 4 новых подсказки (db-p50/p95, sw-cache, clear-cache).

**Результат сборки:** main index.js 20 KB (было 3 219 KB); per-page chunks 1–595 KB; vendor-react 280 KB, vendor-charts 398 KB, vendor-xlsx 283 KB. SettingsPage (595 KB) — разбивка по разделам выходит за рамки этой задачи.

### 23.12.2026 · task 182 Commit 1 · Скорость сервера: undici, dbContext, auth TTL/coalesce, refCache, badges, shell polling, PermContext, убраны дубли /me

**`src/db/supabase.ts`:** undici `Agent` (keepAlive, 50 соединений, 60/300 s timeout); `AsyncLocalStorage` (`dbAls`) для per-request трекинга запросов к БД; `dbContext.ts` как общий модуль без цикла.

**`src/core/dbContext.ts`** (новый): `dbAls: AsyncLocalStorage<{ calls: number; ms: number }>` — шарится между `supabase.ts` и `monitor.ts` без circular dep.

**`src/core/monitor.ts`:** `dbMsBuf` для перцентилей p50/p95 по DB; `currentSnapshot()` возвращает `db_p50_ms`, `db_p95_ms`; `flushWindow()` сбрасывает `dbMsBuf`. Баг hourlyCleanup исправлен: `app_api_errors/slow/perf` имеют колонку `at`, не `created_at`.

**`src/lib/refCache.ts`:** `getOrLoad<T>(key, loader)` — coalesce concurrent loads через pending Map; ошибки не кэшируются.

**`src/http/auth.ts`:** TTL кэша перм 30s→120s; `permPending` Map коалесцирует параллельные auth-запросы одного пользователя; `_loadPerms` бросает Error на DB-ошибку (не возвращает null).

**`src/core/clientAutoLabels.ts`:** `batchAutoLabelsForDay(bookings, branchId)` — параметр `branchId` вместо хардкода `FIRST_BRANCH_ID`.

**`src/http/crm.ts`:** передаёт `branchId` в `batchAutoLabelsForDay`.

**`src/http/kviz.ts`:** `/kviz/api/badges` — 1 эндпоинт вместо 4 (chats, refunds, tasks, notifications); `/me` отдаёт `active_branch_id`; `/kviz/assets/*` — `Cache-Control: immutable, max-age=31536000`, 404 на отсутствующие ассеты.

**`public/shell-app.js`:** `pollBadges()` один вызов заменяет 3 отдельных; интервал 60 сек; SSE `chats/tasks/notify` → `pollBadges()`.

**`kviz/client/src/lib/permContext.tsx`:** добавлены `login`, `active_branch_id` в контекст; хуки `useLogin()`, `useActiveBranchId()`.

**`kviz/client/src/App.tsx`:** тема синхронизируется прямо в `RequireAuth` /me handler; дублирующий fetch в `App()` удалён; `PermContext.Provider` отдаёт `login`, `active_branch_id`.

**Убраны дублирующие `/me` вызовы** из: `ClientsPage.tsx`, `FeedPage.tsx`, `LeadDrawer.tsx`, `Widgets.tsx`, `ManagerPage.tsx`, `ClientPage.tsx`, `ReportsPage.tsx`.

### 22.12.2026 · task 185 Stage 4 · Mobile rail fullscreen, popstate, drawer Идеи/Коллеги, lite-mode

**`src/http/shell.ts`:** `#rail-panel` на ≤1023px — `position:fixed;inset:0;width:100%`, slide TranslateX(100%); `.rp-back-btn` (← Назад) появляется только на мобиле; `#top-bar` blur снижен до 8px на ≤640px; lite-mode CSS (`body.sw-lite`): flat bg, bars без blur; inline-script применяет класс `sw-lite` из localStorage до рендера.

**`public/shell-app.js`:** `rpBack` → `history.back()` + `popstate` → `closeRail()`; `openRailPanel` делает `pushState` на мобиле; ↑/↓ keyboard nav по rail-кнопкам; `window.ui.tip()` на rail-кнопках; DRAWER_EXTRAS += Идеи + Коллеги в сети; drawer-extras рендерятся с `.drawer-ibadge` badge; `updateDrawerBadges` синхронизирует rail → drawer.

### 22.12.2026 · task 185 Stage 3 · window.ts — прозрачный фон, удалены blob-элементы, .glass → card-glass

**`src/http/window.ts`:** `body { background: transparent }`; удалены `.blob`, `.blob-1`, `.blob-2` CSS и HTML `<div class="blob ...">`. `.glass` → `background: var(--card-glass); border: 1px solid var(--card-edge)` без backdrop-filter.

### 22.12.2026 · task 185 Stage 2 · Оболочка — стиль на токенах

**`src/http/shell.ts`:** login/choice — `--card-glass`; `#win-bar`, footer, шапка — `--bar` с blur; drawer — `--surface`; idle-screen, search, toast, palette, mark — на токенах; все `rgba(2,189,182,...)` убраны.

**`public/shell-app.js`:** оставшиеся 4 `rgba(2,189,182,...)` → `--primary-soft`/`--row-hover`/`--border`.

**`src/http/window.ts`:** `.sp-brand`, `.source-chip`, `.timer-lbl`, `.btn-a-call`, `pulse-glow` — токены.

### 22.12.2026 · task 185 Stage 1 · Правая панель (rail) — структура оболочки

**`src/http/shell.ts`** — `#main-row` = flex-row (panes + rail-panel + rail); `<aside id="rail">` 60px; `<section id="rail-panel">` 400px абсолютно; удалены отдельные `#imp-backdrop`/`#sum-backdrop`; новый `#hdr-theme-btn`; `GET /kviz/api/presence/people` добавлен в kviz.ts.

**`public/shell-app.js`** — Rail IIFE + bell/important/summary/KB мигрированы на `window.openRailPanel`.

### 22.12.2026 · task 179 · Починить сломанное: оболочка, поиск, виджеты, подсказки

**`public/shell-app.js`:** `openEntity(kind, id)` — маппинг kind→вкладка, очередь `_swOpenQueues` до `sw-ready` от iframe; обработчик `sw-photo-update` обновляет кнопку `#ua-btn` (img или инициал из `data-initial`). Режим ожидания `#idle-screen` — исправлена вёрстка: анимированный градиент, слой blur на неактивных фреймах.

**`src/http/shell.ts`:** `data-initial` на `#ua-btn` хранит инициал для восстановления после удаления фото.

**`kviz/client/src/lib/useOpenEntity.ts`** (новый): React-хук подписки на `sw-open` message.

**`kviz/client/src/App.tsx`:** посылает `{type:'sw-ready'}` в `window.parent` при монтировании.

**`kviz/client/src/pages/crm/ProfilePage.tsx`:** после смены/удаления фото — `postMessage({type:'sw-photo-update', photo_url})` → оболочка обновляет аватар без перезагрузки.

**`src/http/shifts.ts`** + **`src/http/checkin.ts`:** добавлен `branch_id` в insert `staff_shifts`.

**`src/core/monitor.ts`** + **`src/http/monitor.ts`:** исправлены имена колонок (`bucket_at`, `p50_ms`, `p95_ms`, `p99_ms`, `loop_lag_ms`).

### 22.12.2026 · task 177 · Мониторинг сервера — in-memory + DB + экран в Настройках

**`src/core/monitor.ts`** (новый) — in-memory ring buffer (до 20k записей, reservoir sampling); `recordRequest()`, `monitorMiddleware()` (пропуск SSE/static), `flushWindow()` каждые 5 мин → `app_metrics_5m`+`app_api_slow`+`app_api_errors`; `minuteTick()` (CPU+RSS); `checkAlerts()` (p95/5xx/RSS/DB, 1-ч cooldown, `alertError()`); `hourlyCleanup()` (TTL 24 ч / 30 д / 90 д); `currentSnapshot()`.

**`src/http/monitor.ts`** (новый) — `buildMonitorRouter()`: 7 эндпоинтов: `GET summary`, `GET errors`, `GET slow`, `GET/POST pages`, `GET/PATCH threshold`, `POST test-alert`. Право: `admin` или `infra.monitoring.view`.

**`src/index.ts`**: `app.use(monitorMiddleware)` после `express.json()`, `startMonitor()` перед `app.listen`.

**`src/http/kviz.ts`**: `app.use(buildMonitorRouter())`.

**`src/core/permissions.ts`**: добавлено `infra.monitoring` (block 'system', action view).

**`src/lib/notify.ts`**: поле `dedupe_key` в `NotifyOpts`; `upsert` при наличии ключа, `insert` без него.

**`src/http/tasksDue.ts`**: задачи `task_reminder` и `task_overdue` — `dedupe_key: task_reminder/overdue:<id>:<todayStr>`.

**`kviz/client/src/main.tsx`**: `window.load` → POST `/kviz/api/monitor/page` с временем загрузки.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: раздел «Мониторинг» в группе «Моё», `MonitorSection` со спарклайнами, сводкой текущего окна, таблицами ошибок и медленных запросов, настройкой порога, тест алертом.

**Таблицы** (SQL-177): `app_metrics_5m`, `app_api_slow`, `app_api_errors`, `app_client_perf`, `app_monitor_alerts`, `app_idempotency_keys`, `dedupe_key` на `app_notifications`, `crm_cash_shifts_one_open` partial unique index.

### 22.12.2026 · task 172 · Глобальный поиск — шапка + Ctrl+K

**`src/http/search.ts`** (новый) — `GET /kviz/api/search?q=&types=`; нормализация (ё→е, пробелы), экранирование `% _ , ( )` перед PostgREST; phone-поиск по последним 10 цифрам; 7 источников параллельно (клиенты/заявки/сотрудники/БЗ/документы по номеру/задачи); таймаут 2500 мс → `partial:true`; scope/права на каждом источнике; limit 6 (одиночный тип — 30); лог источников >500 мс.

**`src/http/kviz.ts`** — `app.use(buildSearchRouter())`.

**`src/http/shell.ts`** — поле `#srch-field` (desktop, между `.tabs` и `#kb-btn`); иконка `#srch-mob-btn` (mobile ≤1024); CSS палитры (`#sp-box`, `#sp-backdrop`, `.sp-chip`, `.sp-row`, `.sp-title mark` и т.д.); HTML палитры `#sp-box` с чипами; инъекция `window.SW_SETTINGS_SECTIONS` (отфильтрованный по правам список разделов).

**`public/shell-app.js`** — IIFE поиска: открытие/закрытие, Ctrl+K / ⌘K, `sw-search-open` из iframe, debounce 250 мс + AbortController, клиентский поиск по `SW_SETTINGS_SECTIONS`, рендер групп с `<mark>`, keyboard nav ↑↓Enter, recent (localStorage), openItem через существующие механизмы.

**`kviz/client/src/lib/settingsSections.ts`** (новый) — `SETTINGS_SECTIONS` и `SETTINGS_SYNONYMS` без Lucide-иконок; используется SettingsPage + shell.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** — импортирует `SETTINGS_SYNONYMS`, слушатель `sw-nav` для перехода на раздел из поиска.

**`kviz/client/src/App.tsx`** — keydown-listener Ctrl+K (постит `sw-search-open` в родителя), обработка `sw-nav` (установить `sessionStorage` + navigate('/settings')).

**`kviz/client/src/tips/tips.ts`** — 7 новых tip-id: `search.field`, `search.chip.*`.

---
### 21.12.2026 · task 171 · Профиль сотрудника и связь с «Командой»

**`src/core/presence.ts`** (новый) — `track(userId, ±1)`, `online(userId)`, `onlineIds()`, `canConnect(userId <5)`. **`src/http/kviz.ts`** — `sseCounts` → `presence.track/canConnect`; `mountKvizRoutes` += `buildProfileRouter()`. **`src/http/shell.ts`** — `photo_path` в select app_users, `getShellPhotoUrl()` из profile.ts, `uaBtnInner` (img или initial) в `<!--INITIAL-->`. **`public/shell-app.js`** — «Мой профиль»: `sw-nav → sw-navigate`, находит активный iframe, иначе шлёт в settings-iframe.

---
### 21.12.2026 · task 170 · Оболочка: значки шапки, боковые кнопки из порядка вкладок, тема, мобильная шапка, режим ожидания, подсказки поверх всего

**`src/http/shell.ts`** — `.hdr-icon-btn` (единый класс для значков kb/bell/ideas/sum вместо inline-style); `--border-strong`/`--shadow-sm` на шапке/футере; `#sf-clock` (дата-время UTC+5); `#sf-idle-btn`; `#idle-screen` (логотип + градиент, z-index 10100); «Мой профиль» в `#ua-menu`; мобильная шапка ≤640: скрыты ideas/sum/kb; `#top-bar` токены тени; CSS `.drawer-extra-only` (только ≤640 в drawer); `#idle-screen.active{display:flex}`.

**`public/shell-app.js`** — `buildSideBtns()`: динамически создаёт левые/правые боковые кнопки по `ALL_TABS_ORDER` + `canTab()`, удалены все хардкодные id вида `side-cash-to-bp`; `setSideBadge(tabName, count)` вместо `setBadge('badge-side-X', n)`; `lazyIframe(paneId, iframeId, src)` без 4-го arg — позиция определяется автоматически; `applyTheme(val, {save})` вместо `applyShellTheme`; слушатель `sw-theme` и `sw-activity` из iframe; «Мой профиль» открывает Settings + postMessage `sw-nav`; `#sf-clock` IIFE (UTC+5, тик каждые 30 с); idle IIFE (5 мин, активность, `window.__swBusy`, `window.resetIdle`); KB/Ideas/Sum в drawer (`.drawer-extra-only`, только ≤640).

**`kviz/client/src/components/Tip.tsx`** — переписан на `createPortal` → тултип рендерится в `document.body`, `position:fixed`, z-index 10000.

**`kviz/client/src/index.css`** — `ui-modal-overlay` → `z-index:var(--z-modal,9000)`; toast → 10001.

**`public/ui/tokens.css`** — добавлены `--z-tooltip:10000`, `--z-modal:9000`, `--shadow-sm`, `--border-strong` (обе темы).

**`kviz/client/src/tips/tips.ts`** — ≥35 новых tip-id: касса, расписание, клиенты, воронка, БП, склад, отчёты, настройки.

### 17.12.2026 · task 162 · Журнал запусков сервера, статус-эндпоинт, футер, свёрнутые вкладки, открытые окна, подсказки

**`scripts/write-build-info.js`** — запускается в `npm run build` перед `tsc`; пишет `dist/build-info.json` и `src/buildInfo.json` с `{commit, built_at, number}`.

**`src/core/serverBoots.ts`** (новый) — `initServerBoots()`: помечает незакрытые строки `server_boots` как краш (`ended_clean=false`), вставляет новую строку, раз в 60 с обновляет `last_seen_at`; `markCleanShutdown()`: `ended_at=now`, `ended_clean=true`; `getBuildVersion()`/`getBuildInfo()`/`getStartedAt()`.

**`src/index.ts`** — подключает `initServerBoots`, `markCleanShutdown`, обработчики `SIGTERM/SIGINT/uncaughtException/unhandledRejection`.

**`src/http/kviz.ts`** — `GET /kviz/api/me` возвращает `ui_tabs_collapsed`, `ui_tips_enabled`; `PUT /kviz/api/me/ui {ui_tabs_collapsed?, ui_tips_enabled?}`; `GET /kviz/api/status` (кэш 10 с) → `{ok, version, commit, built_at, started_at, uptime_s, db_ms, last_crash_at, last_crash_ago_s}`.

**`src/http/shell.ts`** — футер `#shell-footer` с версией и точкой статуса (скрыт ≤1024, в drawer); полоса `#win-bar` открытых окон; кнопка свёртки вкладок; `window.SW_TABS_COLLAPSED`, `window.SW_TIPS_ENABLED`; `<script src="/ui/tips.js">`.

**`public/shell-app.js`** — 3 новых IIFE: (1) свёрнутые вкладки (`collapsed` class на `.tabs`, LocalStorage + PUT /kviz/api/me/ui); (2) открытые окна как в 1С 8 (`win:open/update/close` postMessage, LocalStorage по user_id, max 12, `renderWinBar`, `renderDrawerWins`); (3) статус-футер (полинг `/kviz/api/status` каждые 30 с, точка зел/жёлт/красн, тултип).

**`public/ui/ui.js`** — добавлены `window.ui.tip(el, text)` и `window.ui.removeTip(el)` (ванильный тултип, singleton `<div>`).

**`public/ui/tips.js`** (новый) — `window.SW_TIPS = {id: text, ...}` — ванильная копия tip-текстов.

### 04.12.2026 · 736f568 · task 128 · Server-Timing, gzip, refCache справочников, shell live-relay date

**`src/http/kviz.ts`** — middleware `router.use('/kviz/api', ...)` добавляет `Server-Timing: total;dur=N` и логирует `[slow]` при >500 мс; SSE (`/live`) исключён.

**`src/index.ts`** — `compression` gzip перед static; SSE `/kviz/api/live` исключён через `filter`.

**`src/lib/refCache.ts`** (новый) — `cacheGet/cacheSet/cacheInvalidate/cacheInvalidatePrefix`, TTL 5 мин, in-memory Map.

**`src/core/liveBus.ts`** — `LiveEvent.date?: string` добавлено.

**`public/shell-app.js`** — SSE live-relay теперь передаёт `date: d.date` в postMessage.

**`kviz/client/src/lib/useCachedApi.ts`** (новый) — `useCachedApi(user, key, url)`: localStorage stale-while-revalidate, `reload()`, очищается по ключу `cca:*`.

**`kviz/client/src/lib/live.ts`** — `useLive(topics, onChange)` теперь передаёт event в колбэк (опционально); дебаунс передаёт последнее событие.

### 04.12.2026 · task 126 · Режимы сервера: обслуживание, АЗ5 (Supabase заглушка), ПЗ1 (маска данных)

**`src/http/vault.ts`** (см. protect.md): содержит `buildMaintenanceMiddleware()` и `buildPz1Middleware()`.

- **Обслуживание (ч.8):** `buildMaintenanceMiddleware()` — если флаг активен, возвращает 503 для всех запросов, кроме: `/health`, `/run/*`, `/kviz/api/vault/*`, живая ссылка `GET /<VAULT_PATH>`, `/login`, `/logout`. Флаг переживает рестарт через Render env `SYS_MAINTENANCE=1` → читается в `src/config.ts`.
- **АЗ5 (ч.9):** `src/db/supabase.ts` переработан — тип `SupabaseClient<any>` (вместо `ReturnType<typeof createClient>` → `never`); при `SYS_AZ5=1` при старте база недоступна с первого запроса; `activateAz5()` — in-memory; `restoreSupabase(url, key)` — восстанавливает живой клиент; `SB_VAULT` — зашифрованные учётные данные Supabase (AES-256-GCM через vault.ts).
- **ПЗ1 (ч.10):** `buildPz1Middleware()` — если `_pz1Active=true`: write-методы (POST/PUT/PATCH/DELETE) → 423 «ПЗ1: запись заблокирована»; GET — `res.json` перехватывается, PII-поля (`phone`, `name`, `display_name`, `full_name`, `first_name`, `last_name`, `email`, `iin`, `birth_date`) маскируются детерминировано (SHA-256 → псевдозначение).
- **`src/index.ts`**: `mountVaultRoutes(app)` после `/health`; `app.use(buildMaintenanceMiddleware())` и `app.use(buildPz1Middleware())` после `express.json()`.

**Правило:** режимы обслуживания/АЗ5/ПЗ1 не ломают `/health` и cron `/run/*` — в режимах они отвечают `200 { skipped: 'maintenance'|'az5' }` и ничего не делают.

### 03.12.2026 · 04e0b2f · task 125 · Повторный клик по вкладке → домой; одна кнопка смены; редактор KB

**`public/shell-app.js`** — повторный клик по активной вкладке: теперь отправляет `postMessage({type:'sw-nav-home'})` в iframe вместо перезагрузки (`App.tsx` перехватывает и инкрементирует `homeNonce` → `<Routes key={homeNonce}>` возвращает начальный роут).

Одна кнопка смены: нет доверенного устройства → кнопка серая с подсказкой «Нет доверенного устройства»; доверенное + нет открытой смены → камера (получить фото) + выбор роли → `POST /kviz/api/shifts/start`; доверенное + смена открыта → «Отметиться» → `POST /kviz/api/checkin/mark`.

Редактор KB (ч.2): `kbCanEdit = !!(SW_PERMS?.['kb.edit']?.level === 'edit')`. В KB-popup для admin добавлены кнопки «✎ Редактировать», «+ Статья», «+ Раздел», «Архивировать». `PUT /kviz/api/kb/articles/:id`, `POST /kviz/api/kb/articles`, `POST /kviz/api/kb/sections` добавлены в `kb.ts`.

### 02.12.2026 · task 121 · Вкладка Бизнес-процессы; База знаний

**`src/http/shell.ts`**: добавлена вкладка «Бизнес-процессы» (`bp-pane`, `bp-iframe`, `/kviz/crm/bp`). Право `bp.refunds` / `bp.refunds_approve`. Кнопка «База знаний» (📖) в шапке — открывает полноэкранный popup с деревом разделов/статей, загружаемым из `GET /kviz/api/kb`.

**`public/shell-app.js`**: `showTab('bp')`, badge `bpNewCount` (опрос `GET .../count?status=new` каждые 30 с), обработчики боковых кнопок, KB popup с поиском и рендером Markdown.

**`src/http/kb.ts`** (новый): `seedKb()` — читает `kb/` при старте, заполняет `kb_sections` и `kb_articles` (не перезаписывает `edited_by_admin=true`). `GET /kviz/api/kb`, `GET /kviz/api/kb/articles/:id`, `PUT /kviz/api/kb/articles/:id` (право `kb.edit`).

**`kb/`** (новый): 10 разделов с начальными статьями (вход, расписание, клиенты, воронка, чаты, касса, BP/возвраты, замеры, менеджер, отчёты).

### 02.12.2026 · task 120 · ui-prefs API; App.tsx ErrorBoundary + sw-nav-home

**`src/http/kviz.ts`**: `GET/PUT /kviz/api/me/ui-prefs` — читает/сохраняет `app_users.ui_prefs` (jsonb), разрешены ключи `schedule_view`, `card_style`, `progress_pos`.

**`kviz/client/src/App.tsx`**: `ErrorBoundary` обёртка для всех основных вкладок; `sw-nav-home` postMessage — React-приложение возвращается на начальный маршрут вкладки без перезагрузки iframe.

**`public/shell-app.js`**: повторный клик по активной React-вкладке шлёт `{type:'sw-nav-home', home}` через postMessage вместо перезаписи `src`.

**`src/http/shell.ts`**: экран выбора — сетка 4/3/2 колонки по брейкпоинтам (≤640 → 2, 641–1023 → 3, ≥1024 → 4).

**`kviz/client/src/components/ui/ErrorBoundary.tsx`** (новый): React class ErrorBoundary, показывает «Не удалось показать блок» + кнопку «Обновить».

### 30.11.2026 · task 118.2 · фикс SSE event name: `event: live` теперь пишется явно
- **`src/http/kviz.ts`**: `onEvent` писал `data: {...}\n\n` без строки `event:`, браузер доставлял как тип `message`; `shell-app.js` слушал `addEventListener('live', ...)` → ни одно событие не доходило до вкладок. Исправлено: `event: live\ndata: ${...}\n\n`. Это устранило поломку реалтайма во всех вкладках (воронка, расписание, чаты и др.).
- **`public/shell-app.js`**: при live-событии `topic='chats'` сразу вызывать `pollChatsUnread()` (не ждать 30-секундного таймера).

### 27.11.2026 · task 111 · SSE realtime: liveBus, /kviz/api/live, relay в shell-app.js

**`src/core/liveBus.ts`** (новый): `EventEmitter` с `setMaxListeners(300)`, функция `emitLive({topic, id?, action?, by?})`.

**`src/http/kviz.ts`**:
- `GET /kviz/api/live` (SSE, auth required): `text/event-stream`, ping каждые 25 сек, `retry: 3000`, лимит 5 потоков на сессию (429). Подписывается на `liveBus` → пишет `event: live\ndata: {...}\n\n`. Cleanup по `req.on('close')`.
- Post-mutation middleware: после каждого успешного POST/PUT/PATCH/DELETE по URL-паттерну вычисляет топик (`topicFromPath`) и вызывает `emitLive`. Топики: `leads`, `funnels`, `lead_tasks`, `schedule`, `clients`, `kassa`, `plans`, `measure`, `settings`.

**`public/shell-app.js`**: `EventSource('/kviz/api/live')` → relay каждого события (`event: live`) в `postMessage({type:'live', topic, ...})` всем iframe.frame. Visibility change: если вкладка была скрыта >60 сек — при возврате рассылает `{type:'live', topic:'*'}` всем iframe для форс-обновления.

**`kviz/client/src/lib/live.ts`** (новый): `useLive(topics, onChange)` — слушает `window.addEventListener('message')`, фильтрует по topic-set, дебаунс 400 мс.

### 19.11.2026 · 957ffa7 · task 71 — меню кружка поверх iframe, закрытие по blur

- `src/http/shell.ts`: `#top-bar` → `position:relative;z-index:10` (корень проблемы: `backdrop-filter` создавал stacking context с `z-index:auto=0`; `#panes` шёл позже в DOM на том же уровне и его iframe-ы перекрывали `.ua-menu`; теперь `#top-bar` z=10 > `#panes` z=auto). `/api/logout`: четыре заголовка `Set-Cookie` — `Path=/` (Secure + plain), `Path=/window`, `Path=/kviz` — гарантированная очистка при любом браузере.
- `public/shell-app.js`: `uaMenu.addEventListener('click', stopPropagation)` — клик по кнопкам темы внутри меню не закрывает его; `window.addEventListener('blur', closeMenu)` — клик в любой iframe закрывает меню (iframe не передаёт события в родительский document).

### 19.11.2026 · f7d896f · task 70 — фикс TypeError #logout-btn, кружок профиля, Выйти

- `public/shell-app.js`: убран мёртвый блок `$('logout-btn').onclick` (строка 362) — элемента `#logout-btn` нет с задачи 68, TypeError крашил весь скрипт ниже (drawer, Alt+1–0, ua-btn click, тема, восстановление вкладки). Убран стейл-блок `logoutBtnEl` для инициала (инициал уже в HTML). Добавлен обработчик `type:'logout'` в postMessage (→ `/login`). Esc закрывает и меню кружка.
- `src/http/shell.ts`: `z-index:50` на `.ua-wrap` — поверх полосы вкладок.

### 04.11.2026 · b8b36a6 · task 35 — гамбургер-drawer, 2-кол выбор, PWA

- `shell.ts`: `#ham-btn` + `#tab-label` в `#top-bar`; drawer (`#drawer`, `#drawer-backdrop`) со списком вкладок; `.choice-greeting` на мобиле. CSS: drawer slide-in, backdrop blur, ≤1024px скрыть `.tabs`, показать `#ham-btn`.
- `shell-app.js`: `openDrawer/closeDrawer`, `buildDrawer` (динамически из pane-id), swipe-to-close, Esc-to-close, `updateDrawerState` (активный item + tab label), `updateDrawerBadges` (ham-dot).
- Part 2: `choice-greeting` = «Привет, name 👋» (JS из ua-menu); 2-кол grid на ≤640px вместо одной колонки.
- Part 6 (PWA): `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `<link rel="manifest">` + apple-touch-icon в shell.ts. `express.static('/public')` в index.ts (без serviceWorker).

### 04.11.2026 · 8120059 · task 34 part 3 — мобильная вёрстка всех экранов
- `index.css`: CSS-классы для KassaPage, ReportsPage, CashClosing, SettingsPage, ClientsPage, ClientForm.
- `KassaPage.tsx`: ShiftOpen sidebar + SaleScreen right panel стекаются вертикально; submit sticky.
- `ReportsPage.tsx`: board columns стекаются вертикально.
- `CashClosing.tsx`: Row label min-width, bill-grid 1 колонка.
- `SettingsPage.tsx`: sidebar скрывается на мобиле, ← Назад в заголовке.
- `ClientsPage.tsx`: список скрывается при открытом клиенте, ← Список; `ClientForm` grid 1 колонка.

### 04.11.2026 · (task 33) · allow="camera" для iframe вкладок /kviz/*
- `public/shell-app.js`: `allow` у всех трёх мест создания /kviz/-iframe обновлён с `"clipboard-write"` на `"camera; clipboard-write"` — `lazyIframe()`, inline Замеры, inline Отчёты. Iframe агента (`/window`) не трогали (у него другой allow).

### 28.10.2026 · 9574ebf · 10 вкладок + боковые кнопки
- `shell-app.js` и `shell.ts` полностью переписаны под 10 вкладок с полным набором боковых кнопок.

### до 28.10.2026 · 20f59e9 · личные логины
- Вход по личным логинам, экран выбора, cookie-сессия.

### до 28.10.2026 · adc8810 · оболочка с вкладками
- Базовая оболочка: iframe-вкладки, боковые кнопки, badge'и Агент/Менеджер.

### до 28.10.2026 · 5ef230a · базовая инфраструктура
- Сервер, Supabase, cron, `job_runs` / `job_locks`, `/health`.

## Открытые баги
**03.12.2026 — тред «Доделать хвосты пакета 120–122» (найдено по коду, ТЗ по «собирай»):**
- **Клик по активной вкладке не возвращает на стартовый экран (проверено Сергеем 03.12).** Оболочка шлёт `sw-nav-home` (`public/shell-app.js` showTab), `App.tsx` делает `navigate(path)` на тот же путь — React Router не перемонтирует страницу, состояние (открытый клиент, раздел Настроек, модалки, вкладка БП) остаётся. Чинить: при `sw-nav-home` увеличивать счётчик и ставить его `key` на `<Routes>` (или на страницу) → страница монтируется заново; плюс сбрасывать query-параметры и сохранённый в localStorage раздел, если страница его восстанавливает.
- **База знаний: нет кнопки «Редактировать».** API есть (`PUT /kviz/api/kb/articles/:id`, право `kb.edit` или admin; сид не перезаписывает статьи с `edited_by_admin=true`), но окно в `public/shell-app.js` (loadKbArticle) только показывает текст. Нужно: кнопка «Редактировать» у статьи (видна при `window.SW_PERMS["kb.edit"]` или admin) → поле заголовка + textarea markdown + «Сохранить/Отмена», тосты `window.ui.toast`; по желанию — «+ Статья» в разделе (нужен POST, сейчас нет).

- **48 ошибок `tsc --noEmit`** в несвязанных модулях (выявлено хотфикс 89b-1, 24.11.2026): `App.tsx`, `kviz/client/src/components/tv/` (ImageBox, TvBackground, TvScreen, TvScreenEditor, tvScreenLayout.ts), `src/pages/ResultsPage.tsx`, `SummaryPage.tsx`, `src/pages/crm/FunnelPage.tsx`, `StagePopup.tsx`, `src/pages/manager/ManagerPage.tsx`, `src/pages/crm/ClientPage.tsx` (если есть), `src/pages/measure/NewMeasurePage.tsx`, `src/pages/reports/ReportsPage.tsx`, `src/utils/inbody.ts`, `parseLookinBodyCSV.ts`. Не добавлять `tsc --noEmit` в `npm run build` — слишком много, в чужих модулях. Чинить по одному при работе с соответствующим модулем.

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 235 (единые имена событий, задания по расписанию), 230 (проверка имён в сборке).
- **25.12.2026, список Сергея (7 пунктов), записано, ТЗ не собирать до «собирай».** п.5 объявление над вкладками → ТЗ 223; п.1 staging, копии, независимый мониторинг → ТЗ 225. План и вопросы: `docs/plan-2026-12-25-tz.md`.
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 221: п.8 ежедневные задачи внутри сервера с догоном при старте. П.4 Graphify: предложено после 217. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 202 (собрано): сервер завершается на unhandledRejection, async-маршруты без обёртки; падение пишется как чистая остановка. Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 190: п.12 меню профиля под правой панелью (слои), п.14 мониторинг ждёт не те имена полей, п.16 `useOpenEntity` не подключён ни на одной странице (делает ТЗ 186, проверить), п.35 кружки онлайн, п.49 фон экрана выбора, п.50 кнопка сворачивания.
  - ТЗ 191: п.11 p95 2613 мс, п.27 sw.js:25 клонирует ответ слишком поздно, п.47 кэшем пользуются только Воронка и Расписание.
  - ТЗ 192: п.6, 19, 20, 21, 24, 25, 37, 40 (листание вкладок, вкладки слева, боковые кнопки, группировка, панель окон).
  - **На будущее (без ТЗ), п.32:** режимы работы в профиле (лидменеджер, кассир и другие): режим меняет набор вкладок и стартовый экран.
  - **На будущее (без ТЗ), п.33:** сплит-экран, до 4 окон одновременно.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - п.23 p95 2933 мс при 0.5 RPS: медленны цепочки запросов к базе, не нагрузка → ТЗ 182.
  - Баг ТЗ 177: monitor.ts пишет не в те колонки, что созданы SQL-177 (ts/p95/mem_rss_mb вместо bucket_at/p95_ms/rss_mb; то же errors/slow/client_perf/alerts) → история не сохраняется → ТЗ 179.
  - п.19 кэш: сборка одним файлом 3,2 МБ → разбить по вкладкам, долгий кэш файлов → ТЗ 182. Electron пока только обсуждаем, рекомендация веб + PWA.
  - п.9 кнопка «Догнать свежее» без перезаписи изменённого в CRM → ТЗ 181.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** ожидание без PIN, авто через 5 мин у всех (ТЗ 170); поиск по правам, поле в шапке + Ctrl+K (ТЗ 172); мониторинг — порог 1500 мс, пока письмом, потом Telegram (ТЗ 177).
  - п.10 значки Сводка/Уведомления/БЗ/Идеи одного размера; п.16 мобильная — Идеи и БЗ в гамбургер, в шапке только уведомления и профиль; п.17 из значка профиля — «Мой профиль» + тема + выход; п.18 тема в окне профиля и в Настройках — один механизм (`PUT /kviz/api/me/theme` + `app_users.ui_theme`) → ТЗ 170.
  - п.20 шапка и футер: лёгкая тень, бордер чуть сильнее; по центру футера дата и время; справа кнопка «режим ожидания» (скрыть всё, вернуть любым действием); через 5 мин без действий — само; экран ожидания: `templates/2/логонев.png` по центру, подпись «Делаем мир стройнее», лёгкий градиент, размытие текста 0.1–0.2 → ТЗ 170.
  - п.26 подсказки «?» — больше и всегда поверх всего (z-index выше модалок/блоков) → ТЗ 170. п.19 поле поиска перед БЗ — поиск по всей системе (клиенты, заявки, сотрудники, настройки, статьи, документы, задачи) → ТЗ 172.
  - п.35 мониторинг (p95/p99, медленные SQL, CPU/RAM, онлайн, журнал ошибок, RPS, тревога) — только лёгкий вариант: агрегаты в памяти, в базу раз в 5 мин, ошибки только 5xx; порог тревоги предложен 1500 мс → ТЗ 177. п.32 прошлые варианты (Дашборд, Командный чат, переключатель он/офф, strelka, боковые кнопки из порядка вкладок) — см. план 19.12 §2.
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 162: мини-футер (версия сборки, индикатор сервера с откликом/аптаймом/последним падением), кнопка свернуть подписи вкладок, полоса открытых окон как в 1С 8, подсказки.
  - ТЗ 163: панель важных дел справа (из окошка в правом нижнем углу — уточнить какого), «Сводка» в шапке (приветствие, дата, время, погода + блоки на выбор), Настройки → Звуки.
  - ТЗ 168: печатные формы через Настройки — предложено перевести на HTML-шаблоны редактора «Документы».
  - **Ответы Сергея 16.12:** окошко справа внизу — новый модуль «Важное» (docs/modules/vazhnoe.md); печатные формы переводим на HTML-шаблоны (да).
- **10.12.2026 — Сергей: новые вкладки и кнопки оболочки (записано, ТЗ по «собирай»).**
  - **«Дашборд»** — вкладка сразу после «Ленты» (аналитика, метрики, важные цифры; см. reports.md).
  - **«Командный чат»** — кнопка между «Базой знаний» и «Идеями», пока заглушка. Будущая логика как Google Chat: общение сотрудников и филиалов (пространства/каналы, личные сообщения).
  - **«Канбан задач»** — вкладка между «Касса» и «Бизнес-процессы», пока заглушка (место под Trello-канбан, исходники `templates/канбан`, проект в tasks.md).
  - **Боковые кнопки** собирать автоматически из порядка видимых вкладок (сейчас вручную, ломается при каждой новой вкладке — баг в Кассе, crm-kassa.md).
  - **Дизайн из `templates/дизаин`:** переключатель вкл/выкл (он.png / офф.png / b99161…png — круглый белый ползунок с тенью, вкл = зелёный, выкл = серый) — заменить им галочки «включено/выключено» по всему интерфейсу (общий компонент `Switch`, цвет вкл — токен `--success`/`--primary`); `strelka.png` (двойная стрелка «▷ в >») — иконка боковых кнопок «вперёд/назад» и раскрытия.
- **10.12.2026 — ТЗ 139.1:** выпадающие меню БП/Склад/Замеры в шапке не видны — `.tabs{overflow-x:auto}` обрезает `position:absolute`; рендерить меню в body с `position:fixed`.
- **04.12.2026 — «Ускорение всего» (Сергей: «пока запиши», ТЗ не собирать).** Вопрос Сергея: хранить данные (воронки, расписание) в кеше, а не грузить каждый раз?
  - Шаг 1 — замер: где тормозит открытие Воронки и Расписания (время каждого API, размер ответа, число запросов, повторные выборки, N+1, fetchAll без нужды); итог — таблица «экран → запросы → мс».
  - Шаг 2 — кеш «показать сразу из кеша, обновить в фоне» (stale-while-revalidate) + realtime (SSE/liveBus уже есть с ТЗ 111) для точечных обновлений.
  - Справочники кешировать смело (этапы/воронки, аппараты, сотрудники, метки, настройки, виды оплаты, планы): в памяти сервера + localStorage/IndexedDB на клиенте, сброс по событию изменения.
  - Записи расписания и лиды — кеш только как стартовая картинка: сразу показать прошлую версию, затем обязательно свежие данные с сервера; не давать действовать по устаревшим данным (запись/перенос — всегда с проверкой на сервере).
  - Серверные мелочи: параллельные запросы, select только нужных колонок, индексы под частые фильтры (SQL — Сергею текстом), gzip ответов.
  - Связано: ТЗ 127 ч.4 (кеш метрик отчётов).
- Планшет 768–1024: гамбургер или вкладки сверху — не решено.
- Нижняя панель быстрого доступа (4 вкладки + «Ещё») — не реализована.
- Свайп между вкладками — не реализован.
- FAB-кнопка «главное действие» (+ Замер / + Продажа / Закрыть смену) — не реализована.
- Отдельный сервис мониторинга («жив ли агент и CRM», чтобы работал даже если основной упал).
- Окно сотрудников (логины, пароли, данные) — вместе с CRM.

## Переезд с Fitbase (решения 21.11.2026)
- Переезд полностью на свою CRM — за 36 часов (одно окно переключения).
- Чаты (WhatsApp, Telegram, Instagram, TikTok) — открытый вопрос, Сергей думает.
- Render и Supabase — платные тарифы оплачиваются сразу, до переезда.
- Все синхронизации с Fitbase переключаются на свою CRM (агент воронки, Скриптолог, лиды TikTok, отметки и т.д.).
- Каждый модуль готовится к переезду поэтапно; затем общая миграция.

### Модули для переезда (записано 21.11.2026, ждём Сергея)
Порядок по зависимостям, решения по чатам и импорту истории ещё не приняты.
1. CRM: клиенты и касса — продажи, возвраты, внесения пишутся в `crm_*` (`crm-kassa.md`, статус 🟡).
2. CRM: лиды и воронка — правила агента в `crm_lead_rules` включить, `leads.fitbase_sync_enabled` выключить (`crm-leads.md`).
3. CRM: расписание — записи, визиты, пробные (`crm-schedule.md`, статус ⚪).
4. Агент воронки и бюджет — `trial.ts`, `budget.ts`, `inactive.ts`, `newLeads.ts`, `lifecyclePlan.ts` (`agent.md`).
5. Скриптолог — напоминания и подтверждения пробных (`scriptolog.md`).
6. Овчарка и контроль — `watch.ts`, `watchBrief.ts`, `control*.ts` (`ovcharka.md`, `control.md`).
7. Чаты — EasyChat внутри Fitbase, API нет (`chats.md`). Блокер.
8. TikTok-лиды — поток Apps Script → Fitbase перенаправить в CRM (`tiktok.md`).
9. Отчёты и метрики — `metrics.ts`, `reports.md` перевести на `crm_*`.
10. Аналитика, кассиры, зарплата — Google-таблица, `payroll.ts`, `fin.ts`.
11. АТС OnlinePBX — `pbx.ts` перевязать на CRM (`slimway-pbx`).
12. Инфраструктура — выключить Fitbase-джобы, платный Render (`infra.md`).

Открытые вопросы:
- Чаты: переносим всё, кроме чатов, и оставляем чаты на переходный период?
- История: переносим операции и визиты из Fitbase (импорт клиентов уже есть, `runFitbaseImport`)?
