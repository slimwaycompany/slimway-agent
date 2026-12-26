# Модуль: Протект (защита и надёжность)

Чат в claude.ai: «Протект» · Файл: `docs/modules/protect.md`

## Назначение
Безопасность системы и данных: доступы, секреты, персональные данные клиентов (ИИН, удостоверения, фото), резервные копии, мониторинг «жив ли сервис».

## Где код
- `src/http/vault.ts` (новый) — API сейфа (`/kviz/api/vault/*`, живая ссылка `GET /<VAULT_PATH>`): аутентификация, статус режимов, сессии, снимок паролей, обслуживание/АЗ5/ПЗ1, сброс 2FA
- `src/http/auth.ts` — `makeToken`, `getSession`, `requireAuth`, `requireAdmin`; rate limiter 10 попыток / 15 мин по IP+логину
- `src/db/supabase.ts` — клиент Supabase с `service_role`; `activateAz5()`, `restoreSupabase()`, `isAz5Active()`
- `src/http/crm.ts` — RPC `crm_checkout`, `crm_refund`, `crm_shift_expected_cash` (execute отозван у anon/authenticated)
- `kviz/client/src/pages/crm/ClientsPage.tsx` — маскировка ИИН в списках, запись в `crm_audit_log` при просмотре анкеты

## Таблицы
- `app_sessions` — сессии входа: id (uuid pk), user_id, created_at, last_seen_at, ip, user_agent, revoked_at, revoked_by, revoke_reason. Индекс `(user_id, revoked_at)`.
- `app_password_snapshots` — снимки хэшей паролей: id, created_at, created_by, reason in ('mass_reset','manual'), data jsonb (user_id→hash), restored_at, restored_by.
- `crm_audit_log` — журнал действий CRM (включая `view_pii` при просмотре ИИН/удостоверения)
- `job_runs` — запуски задач (для мониторинга «жив ли агент»)

## Где лежат персональные данные
- `crm_clients` — ИИН, id_issued_by, id_valid_until, birth_date, photo_path (bucket `crm-client-photos` приватный)
- `fitbase_clients_cache` — phone, name (из Fitbase); phone хранится в формате `+7XXXXXXXXXX`
- `script_clients` — phone (7XXXXXXXXXX), facts jsonb (цель, опыт, ограничения); vars jsonb
- `qualify_sessions` — имя и телефон клиента

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026)**, если у модуля появится интерфейс: новый экран сразу верстается под телефон, планшет и компьютер.
- Все таблицы с RLS без политик, доступ только с сервера через `service_role`. Функции `crm_checkout` / `crm_refund` / `crm_shift_expected_cash` — execute отозван у anon и authenticated.
- Секреты только в env (Render), не в коде. `.env` в `.gitignore`.
- ИИН и данные удостоверений видны полностью только в открытой анкете, в списках маскируются, каждый просмотр анкеты пишется в журнал. Фото клиентов — приватный bucket, ссылки временные.
- Мониторинг «жив ли агент и CRM» — отдельный сервис со своим окном, чтобы работал, даже если основной упал (решено 28.10).
- Безопасность обсуждается в отдельном чате «Протект» (решено 28.10).

## Сделано

### 26.12.2026 · task 232 · settings.vault в каталоге доступов
- `src/core/permissions.ts`: добавлен пункт `settings.vault` (view) — право на открытие Сейфа администратора. Выдать может только Разработчик.

### 25.12.2026 · task 224 · Почта сотрудника и сброс пароля по ссылке

Таблица `app_auth_codes` (SQL-224-A): хранит коды подтверждения почты и токены сброса пароля. Токен — 32 случайных байта base64url, в базе только SHA-256. Код — 6 цифр, HMAC-SHA256 от `id:code`. `src/core/authCodes.ts` — все операции с кодами/токенами. `src/http/vault.ts` — `mass-reset-passwords` заменён на `mass-invite`. Env `STAFF_PWD_KEY` и `MASS_RESET_PASSWORD` удалены из схемы и кода. `password_enc` больше не заполняется (SQL-224-B зачищает).

### 22.12.2026 · task 179 · Аудит-лог профиля: правильные имена колонок

**`src/http/profile.ts`:** исправлены неправильные имена в `crm_audit_log`: `by_name`→`actor`, `data`→`details`. Создана центральная функция `writeAuditLog` в **`src/core/audit.ts`** (`entity_type, entity_id, action, actor, details`). Улучшены сообщения ошибок загрузки фото: отдельный текст для ошибки bucket, слишком большого файла, прочего.

### 22.12.2026 · task 177 · Идемпотентность денежных действий

**`src/core/idempotency.ts`** (новый) — `idempotent(tag)` middleware: заголовок `Idempotency-Key` 8–64 симв; INSERT `app_idempotency_keys` со статусом `pending`; при 23505 — повтор (кэш ответа + `Idempotent-Replay: 1`) или 409 (ещё выполняется); при 5xx ключ удаляется; перехват `res.json` → `update status=done`. Деградирует gracefully при ошибке БД.

**Покрыто** `idempotent()`: `crm.checkout`, `crm.refund`, `crm.shift_open`, `crm.shift_close`, `fin.cash_doc`, `fin.post`, `sklad.post`, `sklad.accept`, `bp.card`.

**`src/http/crm.ts`**: shift open — убран select-then-check, 23505 → 409 в INSERT; shift close — добавлено `.eq('status','open')` в UPDATE + проверка `!data` (повтор).

**`kviz/client/src/pages/crm/KassaPage.tsx`** — `checkoutKeyRef` (UUID, сброс после успеха), передаётся в `Idempotency-Key`; локальная `api()` принимает 5-й параметр `opKey`.

**`kviz/client/src/lib/api.ts`** (новый) — экспортирует `newOpKey()` и `postOnce()`.

**Таблица** `app_idempotency_keys` (SQL-177): `key` unique, `user_id`, `route`, `status` pending/done, `http_status`, `response` jsonb. TTL 24 ч (hourlyCleanup в monitor.ts).

### 05.12.2026 · task 126.2 · Флаги обслуживания и ПЗ1 в базе, опрос 10 с, честные ошибки сейфа

**`src/http/vault.ts`:**
- `_maintenance`/`_pz1` инициализируются как `false` вместо `env.SYS_*` — безопасный дефолт при старте.
- Новые функции `loadFlagsFromDb()` и `setFlagInDb()`: читают/пишут `app_system_flags` (Supabase). Ошибка чтения — `console.warn`, состояние не меняется.
- В `mountVaultRoutes`: вызов `loadFlagsFromDb()` при старте + `setInterval(..., 10_000)` — все копии сервера синхронизируются за ≤10 с.
- `maintenance/enable|disable` и `pz1/enable|disable` теперь пишут в базу (`app_system_flags`), применяют немедленно в текущем процессе, перечитывают из базы и возвращают фактическое состояние. Render API для этих режимов больше не используется.
- АЗ5 по-прежнему работает через Render API (рвёт связь с базой). Но теперь при сбое Render возвращается `warning` с точным списком переменных, которые не удалось обновить.
- `GET /vault/status` добавляет `flags_source: 'db'`, `flags_last_read` (ISO), `stale_envs` (список устаревших env).
- На старте: если `SYS_MAINTENANCE` или `SYS_PZ1` заданы в env — `console.warn` + они попадают в `stale_envs` в статусе.
- HTML-страница сейфа: строка «Флаги из базы: HH:MM:SS», предупреждение жёлтым если есть stale env, кнопки АЗ5 показывают `warning` из ответа оранжевым.

**`CLAUDE.md` и `AGENTS.md`:** `SYS_MAINTENANCE`/`SYS_PZ1` убраны из списка env, добавлена пометка «устарели, удалить на Render».

### 04.12.2026 · task 126.1 · Хотфикс: express.json для vault, try/catch, понятные ошибки

**`src/http/vault.ts`**: в начало `mountVaultRoutes` добавлен `app.use('/kviz/api/vault', express.json({ limit: '100kb' }))` — исправлена причина «Нет связи» при верном пароле (vault-маршруты монтируются до глобального `express.json()` в `index.ts`). Добавлен хелпер `wrap()` — все 15 async-обработчиков сейфа теперь обёрнуты в try/catch: ошибка → `500 { error: 'Ошибка сервера сейфа' }` + `console.error('[vault]', e)`, ответ всегда отправляется.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: функция `vapi()` — «Нет связи» только при сетевой ошибке (fetch бросает); не-JSON-ответ от сервера → «Ошибка сервера (код N)».

### 04.12.2026 · task 126 · Сейф администратора (сессии, снимок паролей, обслуживание, АЗ5, ПЗ1, 2FA)

**`src/http/vault.ts`** (новый, ~720 строк): полный API сейфа.

- **Доступ (ч.5):** `POST /kviz/api/vault/auth` — bcrypt-сверка с `ADMIN_VAULT_PASSWORD_HASH`, выдаёт HMAC-токен (15 мин, только в памяти React). 5 неверных попыток за 15 мин → 30-минутный блок + письмо на `ALERT_EMAIL`. Живая ссылка `GET /<VAULT_PATH>` — статическая страница сейфа, работает в любом режиме (не ходит в Supabase). Нет `VAULT_PATH` — маршрут не регистрируется. Все `/kviz/api/vault/*` требуют заголовок `x-vault-token`.
- **Статус (ч.5):** `GET /kviz/api/vault/status` → `{ maintenance, az5, pz1, has_render_api, has_mass_reset }`.
- **Сессии (ч.6):** `GET /kviz/api/vault/sessions` — активные сессии за 30 дней; `DELETE /kviz/api/vault/sessions/:id` — `revoked_at`; `POST /kviz/api/vault/logout-all` — отзыв всех активных сессий.
- **Снимок паролей (ч.7):** `POST /kviz/api/vault/mass-reset-passwords` — читает `MASS_RESET_PASSWORD`, делает снимок хэшей в `app_password_snapshots`, сбрасывает `auth_version`, ставит пароль всем через RPC `app_set_password`; `GET /kviz/api/vault/password-snapshots`; `POST /kviz/api/vault/password-snapshots/:id/restore`.
- **Обслуживание (ч.8):** `POST /kviz/api/vault/maintenance/enable|disable` — переключает `_maintenanceActive` (in-memory) + при наличии `RENDER_API_KEY`/`RENDER_SERVICE_ID` вызывает Render API (PUT env-var `SYS_MAINTENANCE`).
- **АЗ5 (ч.9):** `POST /kviz/api/vault/az5/enable` (требует токен) — шифрует `SUPABASE_URL+KEY` в `SB_VAULT` (AES-256-GCM, ключ = scrypt от пароля сейфа), вызывает `activateAz5()`, Render API → `SYS_AZ5=1`; `POST /kviz/api/vault/az5/restore` (не требует токен — база может быть недоступна) — расшифровывает `SB_VAULT` паролем, вызывает `restoreSupabase()`, Render API удаляет `SYS_AZ5`.
- **ПЗ1 (ч.10):** `POST /kviz/api/vault/pz1/enable|disable` — переключает `_pz1Active` + Render API.
- **Сброс 2FA (ч.11):** `POST /kviz/api/vault/2fa/reset/:userId` — `totp_enabled=false, totp_secret_enc=null`, пишет в аудит.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: компонент `VaultSection` — ввод пароля сейфа → вкладки «Статус», «Сессии», «Действия»; доступен только `role='admin'`.

## Открытые баги
- (нет)

## Следующее
- **25.12.2026, список Сергея (7 пунктов), записано, ТЗ не собирать до «собирай».** п.1 резервные копии и staging → ТЗ 225; п.6 сброс пароля → ТЗ 224. План и вопросы: `docs/plan-2026-12-25-tz.md`.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - п.23 таблицы мониторинга, вероятно, пусты: колонки кода и SQL-177 не совпадают → ТЗ 179. app_idempotency_keys совпадает.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** тревоги мониторинга потом в Telegram через бота п.29.
  - п.29 подтверждение операций одноразовым кодом через Telegram-бота: Сергей добавляет людей в TG-канал/бота, им приходят коды. Первое — изменение данных клиента (именно правка, не просмотр). Предложено ещё: удаление/объединение клиента, возврат денег и возврат в минус, РКО выше порога, отмена проведения документов, ручной начальный остаток и правка остатка смены, цены абонементов и промокоды со скидкой выше порога, изменение прав и паролей сотрудников, обход защиты закрытия смены, удаление карточки БП, выгрузка базы клиентов, вход Разработчика с нового устройства. Только запись.
  - п.28 идемпотентность: где нужна — см. план 19.12 §2 (продажа, доплата, возврат, «Провести» РКО/ПКО не атомарно, смены кассы, склад, ЗРС/заявления, кроны, вебхуки) → ТЗ 177.
- Аудит: где ещё могут лежать персональные данные (кэши Fitbase, `script_clients`, логи), кто к ним имеет доступ.
- Резервные копии базы и порядок восстановления.
- Отдельный сервис мониторинга (вместе с модулем `infra`).
- Проверка, что в репо и истории коммитов нет секретов.
