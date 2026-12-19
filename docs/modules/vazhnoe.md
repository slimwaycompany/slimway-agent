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
- **`src/http/important.ts`** — `GET /kviz/api/important`: 15 с per-user cache (`Map<userId,{ts,data}>`), 4 параллельных запроса (inbox-лиды без `next_touch_at`, касания воронки на сегодня, задачи с `due_date ≤ сегодня`, записи расписания без статуса после прошедшего времени). Экспортирует `buildImportantRouter()` и `invalidateImportantCache()`.
- **`src/http/kviz.ts`** — функции `weatherCodeToIcon`, `fetchWeather` (Open-Meteo, coords из `crm_branches.lat/lon`, 30 мин кэш), `getGreeting`; `GET/PUT /kviz/api/me/prefs/sounds`; `GET/PUT /kviz/api/me/prefs/summary`; `GET /kviz/api/summary` (приветствие + погода + кол-во важных); пост-мутационный middleware эмитит `emitLive({topic:'important'})` и зовёт `invalidateImportantCache()`.
- **`src/http/shell.ts`** — иконки `important` и `summary`; `<script src="/ui/sounds.js">` после tips.js; CSS FAB-кнопки и боковой панели «Важное»; CSS модала «Сводка»; HTML: `#imp-fab`, `#imp-backdrop`, `#imp-panel` (чипы-фильтры, список карточек), `#sum-backdrop`, `#sum-modal`; `permsScript` += `SW_HAS_IMPORTANT`/`SW_HAS_SUMMARY`; плейсхолдер `<!--SUMMARY_BTN-->` → кнопка «Сводка» в топ-баре.
- **`public/shell-app.js`** — Important IIFE: `loadImportant`, `window._impLoad`, `openPanel`/`closePanel`, фильтр-чипы, карточки с кнопкой «Перейти»; Summary IIFE: `renderSummary`, `openSummary`/`closeSummary`, автоматическое открытие раз в день (сравнение `last_auto_date` с UTC+5-сегодня), сохранение в `/me/prefs/summary`; SSE relay: `d.topic === 'important' → window._impLoad()`.
- **`public/ui/sounds.js`** — 8 WebAudio melody generators (без файлов): `new_lead`, `touch_due`, `task_due`, `booking_missed`, `shift_start`, `message`, `feed`, `summary_open`; `tone()` через `OscillatorNode` + `GainNode` envelope; разблокировка `AudioContext` на первый `click`/`keydown`; загрузка префов из `/kviz/api/me/prefs/sounds`; `window.ui.playSound(type)` и `window.ui.initSounds()`.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `SoundsSection` (enabled-toggle + 8 чекбоксов событий); `SummaryPrefsSection` (enabled + auto_open); разделы «Звуки» и «Сводка» в группе «Моё» навигации.
- **`kviz/client/src/tips/tips.ts`** — ключи `settings.sounds`, `settings.summary`, `shell.imp.fab`, `shell.imp.filter`, `shell.imp.go`, `shell.sum.btn`.

## Таблицы
- **`app_user_prefs`** — `user_id PK`, `sounds jsonb` (`{enabled, new_lead, touch_due, ...}`), `summary jsonb` (`{enabled, auto_open, last_auto_date, ...}`), `updated_at`.
- **`crm_branches.lat, crm_branches.lon`** — координаты филиала для Open-Meteo (SQL-163 выполнен).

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
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - п.7 баг: `PUT /kviz/api/me/prefs/summary` и `/prefs/sounds` → 500 (src/http/kviz.ts ~338/362; вероятно нет таблицы `app_user_prefs` — SQL-163 не выполнен; диагностика выдана в треде) → ТЗ 169.
  - п.8 сводка пустая: сервер `/kviz/api/summary` отдаёт только приветствие и погоду, блоков нет, в настройках выбора блоков нет (prefs/summary принимает только enabled/auto_open) → ТЗ 169.
  - п.9 панель «Важное» открывается дёргано — плавная анимация; настройка «что в Важном для какого отдела» (для Сергея) → ТЗ 169. п.33 права: Доступы → «Оболочка» → «Панель «Важное»»; охваты берутся из старых see_all, перевести на v3.
- Звуки пока только инфраструктура (`sounds.js`); вызов `window.ui.playSound(type)` нужно добавлять по местам событий (новый лид, сообщение, etc.) в отдельной задаче.
- Блоки «Важного» можно расширить: неявки, кончающиеся абонементы, БП ждут реакции — по отдельной задаче.
- Сводка сейчас показывает только погоду + приветствие; дополнительные блоки (записи дня, задачи, план) — по отдельной задаче.
