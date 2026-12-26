# Модуль: Логины, сотрудники, роли

Чат в claude.ai: «Логины» · Файл: `docs/modules/logins.md`

## Назначение
Вход сотрудников, личные логины, роли и права, данные сотрудников. Сейчас — вход в рабочее окно; дальше — окно сотрудников для CRM (консультанты в расписании, кассиры, менеджеры).

## Где код
- `src/http/auth.ts` — `makeToken`, `getSession`, `requireAuth`, `requireAdmin`; `getSessionWithPerms` (кэш 30 с); `requirePerm` (type predicate); `can`, `seeAll`; `invalidatePositionCache`; cookie `swtoken`; Bearer для iframe; **v3**: `checkV3Available`, `canDo`, `scopeOfAction`, `accessFilter`, `requireDo`, `session.access/subordinates` **(task 140.3)**
- `src/http/staff.ts` — CRUD сотрудников + должностей + логи входов; `/api/staff/*` и `/api/positions/*`; `requireStaffAccess` (settings.staff для не-админа); `permsNotWider`, `auditLog`; **v3**: `/api/access/catalog`, `/api/org/units/:id/access`, `/api/staff/:id/access`, `/api/access/templates`, `/api/settings/cities`, `/api/org/access/:userId` **(task 140.3)**
- `src/core/permissions.ts` — `PERM_CATALOG` (10 блоков, формат `block.row`); `POSITION_PRESETS` (7 должностей); `TAB_BLOCK`; хелперы `e()`/`v()`; **v3**: `ACCESS_CATALOG` (26 действий, task 237 добавил `service.rules`), `ACCESS_BLOCKS` (12 блоков), `AccessAction`, `AccessScope`, `LEGACY_TO_V3` **(task 140.3)**
- `src/index.ts` — `seedPositionPresets()` при старте; `cleanLegacyPermKeys()` убирает старые `tab:*`/`cashier:*`
- `src/http/shell.ts` — `/login`; вход→`app_login_log`/`last_login_at`; `window.SW_PERMS`; вкладка «Настройки» видна если есть `settings.*`
- `public/shell-app.js` — `TAB_BLOCK`, `canTab()` (префиксный поиск по блоку), `applyPermissions()`
- `kviz/client/src/lib/permContext.tsx` — React `PermContext`, `usePerm()`, `useSeeAll()`
- `kviz/client/src/pages/crm/StaffPage.tsx` — 2 вкладки: Сотрудники | Должности; `PermTree` (3-сегментный switcher Нет/Просмотр/Изменение); `PositionDetail`; custom_permissions toggle

## Таблицы
- `app_users` — добавлены: `position_id` (FK→app_positions), `custom_permissions` bool, `branch_id` uuid, `all_branches` bool, `ui_theme text not null default 'light'`; `is_dietitian bool` (task 116.1); `totp_secret_enc, totp_enabled` (task 126); **+ `full_name text, iin text, password_enc text` (task 140)**; **+ `ui_tabs_collapsed bool default false`, `ui_tips_enabled bool default true` (task 162)**
- `app_user_permissions` — user_id, perm_key, level, see_all, **+ scope `own|branch|all` default 'branch'** (task 140)
- `app_positions` — id, code (unique nullable), name (unique), description, sort, is_archived
- `app_position_permissions` — (position_id, perm_key) PK, level, see_all, **+ scope** (task 140)
- `app_login_log` — id, user_id (nullable), login, success, reason, ip, user_agent, created_at
- `app_departments` — code PK, name, short_name, report_column, perm_blocks text[], head_user_id FK, sort, is_archived **(legacy, task 140, заменяется деревом 140.2)**
- `app_user_departments` — legacy, больше не используется в коде (удалена запись dept_code)
- `app_user_branches` — (user_id, branch_id) **(task 140)**
- `app_position_departments` — legacy, больше не используется
- `app_org_units` — id, parent_id, kind (root/department/branch/group), name, short_name, branch_id, head_user_id, is_archived **(task 140.2)**
- `app_org_unit_members` — (unit_id, user_id) **(task 140.2)**
- `app_org_unit_permissions` — (unit_id, for_role, perm_key, level, scope) **(task 140.2)**
- `app_org_unit_access` — (unit_id, item_key, action, scope) — права узла структуры v3 **(task 140.3, SQL-140.3)**
- `app_user_access` — (user_id, item_key, action, scope) — личные переопределения v3 **(task 140.3, SQL-140.3)**
- `app_access_templates` / `app_access_template_rules` — шаблоны доступов v3 **(task 140.3, SQL-140.3)**
- `crm_cities` — id, name — справочник городов **(task 140.3, SQL-140.3)**

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026)**, если у модуля появится интерфейс: новый экран сразу верстается под телефон, планшет и компьютер.
- Личные логины вместо общего пароля: Вера, Назерке, Ангелина, admin (= Сергей). Залогиненный пользователь — автор везде (квалификация, замеры, задачи менеджера, кассир в CRM).
- Cookie `swtoken`: HMAC-SHA256 подпись (ключ: `WINDOW_SECRET || CRON_SECRET`), 30 дней, HttpOnly, Secure, SameSite=Lax.
- `/api/*` без входа → 401 JSON. Прямой заход на `/window`, `/kviz/*` → редирект на `/`. Внутри iframe своего входа нет — шлёт `postMessage({ type: 'auth-required' })`.
- Права в CRM: только admin — Настройки, скидки, смена цены, возвраты, бонусы, изменение остатка смены. Проверка прав — на сервере (`requireAdmin`).
- Rate limiter: 10 неудачных попыток по IP/логину за 15 мин → блокировка.

- **Тема оформления (задача 68.1–68.2):** `app_users.ui_theme` хранит `'light'` или `'dark'` (по умолчанию `'light'`). Сервер читает тему при рендере страниц и инжектирует `data-theme="dark"` в `<html>`. Раздел «Оформление» — в группе «Моё» меню Настроек, **доступен всем сотрудникам без прав** (единственный раздел без `permKey`). Если у сотрудника нет прав ни на один другой раздел, Настройки показывают только эту группу.
- **Окно «Сотрудники» в Настройках (решено 16.11.2026, чат «Логины»):** только админ. Добавить / удалить сотрудника, задать логин и пароль. Все старые пользователи `app_users` (Вера, Назерке, Ангелина, admin) показываются там же — это та же таблица, не новая.
- **Права по блокам и вкладкам внутри блока (16.11.2026):** при добавлении сотрудника админ отмечает, к каким блокам (верхние вкладки: Менеджер, Агент, Расписание, Клиенты, Воронка, Касса, Квалификация, Замеры, Отчёты, Настройки) и к каким вкладкам/разделам внутри каждого блока у него доступ. Блок виден, если открыта хотя бы одна его вкладка.
- **Доступ — 2 уровня на каждую вкладку:** «Просмотр» (видит) и «Изменение» (может менять). Нет ни одного — окно скрыто. Настраивает админ в карточке сотрудника. Проверка — на сервере, а не только скрытием кнопок.

- **Решения 16.11.2026 (чат «Логины»):**
  - Права должны быть удобными, но гибкими: дерево «блок → вкладки», галочка на блоке ставит/снимает всё внутри, у каждой вкладки «Просмотр» / «Изменение».
  - В Кассе отдельными строками: Возвраты, Скидки и смена цены, Бонусы — их можно дать конкретному сотруднику (раньше только админ).
  - Для вкладок с «своё / все» (Задачи, Смены, Контроль и т. п.) — третья галочка «Видит всех». Без неё сотрудник видит только своё.
  - Роль `admin` = всё открыто всегда, дерево прав у админа не редактируется.
  - Кнопка «Скопировать права с…» — новому сотруднику ставятся галочки как у выбранного.
  - Список блоков и вкладок — один справочник в коде; новая вкладка обязана туда добавляться (правило в CLAUDE.md).
  - Удаление: физически — только если за сотрудником нет записей, иначе «Уволен» (вход закрыт, история остаётся). Нельзя выключить себя и последнего админа.
  - Смена пароля или увольнение сразу закрывают все входы сотрудника (версия входа в токене), включая скриптолог.

- **Пerm-ключи формата `block.row` (task 56):** `manager.tasks`, `clients.phone`, `kassa.sale` и т.д. Для новой вкладки/отчёта/действия — ОБЯЗАТЕЛЬНО добавить в `PERM_CATALOG` (src/core/permissions.ts) и в пресеты нужных должностей. Серверные проверки: `const session = await getSessionWithPerms(req); if (!requirePerm(req, res, 'block.row', 'edit', session)) return;` (тип `session` автоматически сужается до `ExtendedSession` после проверки).

## Сделано

### 26.12.2026 · task 240 · feed.achievements в каталоге доступов

- `src/core/permissions.ts`: добавлен пункт `feed.achievements` в `ACCESS_CATALOG` (block: `feed`) — «Справочник достижений», actions: `view` («Видеть справочник») и `edit` («Редактировать»).

### 26.12.2026 · task 232 · Каталог доступов: новые блоки и пункты, превью сотрудника, счётчик, «новое», подсказки

- `src/core/permissions.ts`: добавлены блоки `tasks / feed / team_chat / documents / security / system` в `ACCESS_BLOCKS`; 20+ новых пунктов (`tasks.cards/boards/columns/calendar/templates/repeat/archive`, `settings.tasks`, `kassa.sale_prepay/installment/topup/shift_close_override/refund_statement`, `clients.anketa`, `schedule.cancel_early/noshow_popup_minimize/reschedule_task`, `feed.event_create`, `reports.prepayments/installments/shift_plan_fact`, `service.labels` action `status`, `settings.vault` view); `settings.service` переименован в «Данные InBody»; `LEGACY_TO_V3` дополнен (team_chat.edit, service.labels.status, tasks.*); 18 тестов в `permissions.test.ts`.
- `src/http/staff.ts`: два новых эндпоинта — `GET /api/access/granted-items` (ключи с хотя бы одним правилом в любом узле), `GET /api/access/preview/:userId` (эффективные права: правила узлов max-scope + личные переопределения).
- `src/http/docs.ts`, `links.ts`, `important.ts`, `crm.ts`, `service.ts`: старые ключи `crm.leads/schedule/clients`, `kassa.view`, `kassa.rko/pko`, `bp.trial` заменены на v3-ключи.
- `kviz/client/src/pages/crm/OrgStructurePage.tsx`: поиск по названию пункта; сворачиваемый сайдбар (◀/▶); счётчик «N/M» у блока (выдано в этом узле / всего в блоке); ключ пункта только в тултипе; кнопка «Проверить как сотрудник» — модальное окно с эффективными правами по блокам; метка «новое» у пунктов без правил ни в одном узле.
- `kviz/client/src/tips/tips.ts`, `public/ui/tips.js`: 4 подсказки — `org.block_count`, `org.preview_user`, `org.scope`, `org.new_item`.

### 26.12.2026 · task 233 · bp.refund_terms в каталоге доступов

- `src/core/permissions.ts`: добавлен `bp.refund_terms` («Менять удержание в возврате», action edit) в блоке «Бизнес-процессы».

### 26.12.2026 · task 230-3 · Сейф: группировка сессий, устройство, online, «Завершить все»

- `src/core/parseUserAgent.ts` (новый): `parseUserAgent(ua)` — OS + браузер из UA; `escapeHtml(s)` — экранирование HTML. Тест: `src/core/parseUserAgent.test.ts`.
- `src/http/vault.ts`: импорт `parseUserAgent`, `escapeHtml`, `online` из presence.ts. GET /sessions добавляет поля `online` (SSE-присутствие) и `device` (читаемое устройство). `loadSessions()` в VAULT_PAGE_HTML переписан: группировка по сотруднику, online-пользователи выше, зелёная точка, таблица сессий per-user, кнопка «Завершить все» → `revokeUser(uid)` → POST /sessions/revoke-user/:userId.

### 25.12.2026 · task 230 · сессии в Сейфе, логирование ошибки входа

- `src/http/vault.ts`: запрос `app_users!inner(...)` заменён на два отдельных запроса (PostgREST не знает FK между `app_sessions.user_id` и `app_users`); пользователи подтягиваются по массиву `user_id` и склеиваются в Node.js.
- `src/http/shell.ts`: в `_finishLogin` добавлено логирование ошибки `app_sessions.insert` через `console.error`, исключение больше не проглатывается молча.

### 25.12.2026 · task 224 · Почта сотрудника и сброс пароля по ссылке

**`src/core/authCodes.ts`** (новый): `checkSql224A()` (guard на таблицу), `hashCode/safeCompare` (HMAC-SHA256 + timingSafeEqual), `maskEmail`, rate limiters (`rlStaff/rlEmail/rlIp`, 1 ч), `checkAndSetCooldown` (60 с), `createEmailVerifyCode/verifyEmailCode` (6 цифр, 15 мин, 5 попыток), `createResetToken/redeemResetToken/checkResetToken` (32 байта base64url, SHA-256 в базе, invite=72 ч, reset=30 мин), `markCodeSent`.

**`src/core/mail.ts`**: `sendAuthMail(to, subject, html, text)` — SMTP + запасной путь через Google Apps Script (MAIL_RELAY_URL/MAIL_RELAY_SECRET). `docs/reference/mail-relay.gs` — скрипт Apps Script.

**`src/http/shell.ts`**: `/reset` (GET — страница нового пароля без обращения к токену при открытии); `POST /api/reset/check`; `POST /api/reset` (redeem + `app_set_password` rpc + отзыв сессий + auth_version++); `POST /api/forgot-password` (ответ до отправки, одинаковое время); `GET/POST /kviz/api/me/email`; `POST /kviz/api/me/email/confirm`; `POST /kviz/api/vault/mail-test`. Ссылка «Забыли пароль?» на `/login`.

**`src/http/staff.ts`**: `POST /api/staff/:id/password-reset` (admin не может сбросить другому admin; принимает `email` если у сотрудника нет почты); `GET /api/staff` теперь отдаёт `email, email_verified_at`; `POST /api/staff` принимает `email + send_invite` вместо `password`. Удалены: `GET/POST /api/staff/:id/password`, `encryptStaffPwd/decryptStaffPwd`.

**`src/http/vault.ts`**: `POST /kviz/api/vault/mass-invite` (вместо `mass-reset-passwords`) — шлёт ссылки всем активным сотрудникам с подтверждённой почтой.

**`src/core/monitor.ts`**: чистка `app_auth_codes` старше 90 дней в `hourlyCleanup`.

**`kviz/client/src/pages/crm/StaffPage.tsx`**: убраны `has_password_enc`, `can_change_passwords`, `viewPassword/changePassword/toggleCanChangePasswords`, `password` из create-формы. Добавлены: `email/email_verified_at` в `StaffMember`, `ResetLinkBlock` (показывает поле email если нет), фильтр «Без почты», invite-чекбокс при создании.

**`kviz/client/src/pages/crm/ProfilePage.tsx`**: вкладка «Вход и безопасность» (только для себя) — `SecurityTab` с полем почты, статусом подтверждения, 6-значным кодом.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: `VaultSection` → кнопка «Отправить ссылки всем» (`massInvite`, confirm='ПРИГЛАСИТЬ') вместо mass-reset; блок «Проверить почту» (mail-test).

**`src/core/authCodes.test.ts`** + добавлен в `npm test`.

**Нужен SQL-224-A** (Сергей):
```sql
alter table app_users add column if not exists email text;
alter table app_users add column if not exists email_verified_at timestamptz;
create unique index if not exists app_users_email_verified_uniq on app_users (lower(email)) where email_verified_at is not null and fired_at is null;
create table if not exists app_auth_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id),
  kind text not null check (kind in ('email_verify','password_reset','invite')),
  email text not null,
  secret_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  max_attempts int not null default 5,
  send_status text not null default 'queued' check (send_status in ('queued','sent','failed')),
  send_error text,
  used_at timestamptz,
  cancelled_at timestamptz,
  requested_by_id uuid references app_users(id),
  requested_by text,
  ip text,
  created_at timestamptz default now()
);
```

**SQL-224-B** (после выкладки): `update app_users set password_enc = null;`

**Аварийный вход для Сергея**: если все пароли неизвестны — в Supabase SQL Editor: `select app_set_password('<user_id>', 'новый-пароль');`

**env**: добавить `MAIL_RELAY_URL` и `MAIL_RELAY_SECRET` (опциональные, нужны только если SMTP недоступен с Render).

### 24.12.2026 · task 216 · Вкладки профиля: задачи, лента, документы, эффективность, время, отчёты

**`src/http/profile.ts`:**
- `GET /profile/:userId/tasks`: права (canSeeAll или checkPrivateAccess), выбирает `watcher_ids`, возвращает `is_assignee/is_creator/is_watcher`; сортировка: просроченные первыми.
- `GET /profile/:userId/feed`: параметр `mode=posts|mentions`; видимость постов по `visibility`.
- `GET /profile/:userId/my-month`: убран путь через `crm_fitbase_user_map`; заменён CRM-запросами (`crm_sales` по manager/cashier, `staff_cards` по assignee_ids).
- `GET/POST/DELETE /profile/:userId/documents`: приведено к схеме SQL-216 (`title, file_path, file_name, doc_date, created_by_name, is_deleted`); виды `id_card`/`statement` добавлены; DELETE — мягкое удаление (`is_deleted, deleted_by_name, deleted_at`).
- **Новый** `GET /profile/:userId/bp-cards`: права admin/checkPrivateAccess; карточки БП `z_report, shift_accept, expense, client_statement` по `author_user_id` или `subject_user_id`.

**`kviz/client/src/pages/crm/ProfilePage.tsx`:**
- **TasksTab:** переключатель Мои/Поставленные/Наблюдаю со счётчиками; просроченные вверху; клик → `CardWindow`.
- **CalendarTab:** `selectedDay` → панель дня; задача → `CardWindow`.
- **FeedTab:** переключатель Посты/Упоминания; ре-фетч при смене режима.
- **DocumentsTab:** поля title/doc_date в форме загрузки; строка `d.title || d.file_name`.
- **EfficiencyTab:** месячный переключатель; убран блок `no_mapping`; плитки Продажи/Задачи с дельтой пред. месяца, Конверсия/Продления — «Нет данных».
- **TimeTab:** месячный переключатель; итоги (часы, смены, опоздания); незакрытая смена — предупреждение.
- **ReportsTab:** фетч `/bp-cards`; список карточек БП; клик → `BpCardModal` с config из `BP_PROCESSES`.
- Новые интерфейсы: `BpCardItem`; обновлены `TaskItem`, `DocItem`; константы `BP_PROCESS_LABEL`, `DOC_KIND_LABEL` (+id_card/statement).

### 24.12.2026 · task 186 · Защита профиля: isHeadOf, canSeePrivate, staffSchedule ACL, print_acts
- **`src/http/profile.ts`** — `isHeadOf(viewerId, targetId)`: экспортирована, обходит `app_org_unit_members` + `loadOrgTree` вверх по parent_id-цепочке (не только прямой отдел); заменяет три разрозненных inline-проверки. `checkPrivateAccess` сведён к 4 строкам. `buildProfile`: `phone`, непубличные контакты и `shifts` отдаются только при `canSeePrivate`; ответ добавляет `can_see_private`. Безопасный PATCH контактов: validate-all → insert-new → delete-old-by-id. Фото: очистить `photo_path` в БД до удаления из Storage. Ошибка размера «5 МБ».
- **`src/http/staffSchedule.ts`** — `GET /staff/:id/schedule`, `/preview`, `/staff-schedule/plan-fact`: права self / admin / isHeadOf / settings.control_schedule / reports.shift_plan_fact; `limitRange()` ≤92 дня; `isValidDate()` YYYY-MM-DD.
- **`src/http/docs.ts`** — `absence_act`/`explanatory` требуют `staff.print_acts` print; admin обходит.
- **`kviz/client/src/pages/crm/StaffPage.tsx`** — `ActsPrintSection` показывается только при `useCan('staff.print_acts', 'print')`.
- **`kviz/client/src/pages/crm/ProfilePage.tsx`** — `useBreakpoint` вместо `window.innerWidth`; токены `--surface`/`--text`/`--success`/`--danger`; vk/facebook/tiktok/site в KIND_LABEL.

### 24.12.2026 · task 197 · «Мой профиль»: 8 вкладок, документы, эффективность

**`src/http/manager.ts`:** `buildMyMonth` стала `export`.

**`src/http/profile.ts`:** `docUpload` multer 10 МБ; `getDocUrl` (bucket `staff-docs`, 50-мин кэш); `SessionT` alias; `checkPrivateAccess(session, targetId)` — isSelf / isAdmin / canDo('staff.profile_admin','view') / isHeadOf. `buildProfile` расширен: 8-й элемент Promise.all — смена сегодня; дополнительные запросы supervisor + subordinates; новые поля в ответе: `canViewPrivate`, `supervisor`, `subordinates`, `current_shift`. Новые эндпоинты в `buildProfileRouter`: `GET /profile/:id/tasks`, `GET /profile/:id/feed`, `GET /profile/:id/my-month` (guard: fitbase mapping + checkPrivateAccess), `GET /profile/:id/shifts` (checkPrivateAccess + from/to query params), `GET/POST/DELETE /profile/:id/documents` (SQL-197 guard кодом 42P01; bucket staff-docs приватный; POST — canUpload = admin/head/profile_admin; DELETE — soft delete via deleted_at).

**`kviz/client/src/pages/crm/ProfilePage.tsx`:** полный рерайт. Структура: PageFrame + max-width 1100px + вкладки (overflow→«Ещё» ≤640px) + контент вкладки. Вкладки: Профиль (всегда), Задачи, Календарь, Лента, Документы/Эффективность/Время/Отчёты — только при `profile.canViewPrivate`. ProfileTab: левая колонка 260px (фото 240px/120px мобайл, блок смены, благодарности), правая колонка (Контактная информация с inline-редактором, Дополнительно с supervisor/subordinates). Остальные 7 вкладок: отдельные компоненты-функции. CalendarTab: месячная сетка, зелёная точка=смена, синяя=задача. DocumentsTab: SQL-197 guard, список по видам, загрузка файлов, ActsPrintSection (Акт об отсутствии + Объяснительная). EfficiencyTab: my-month stats. TimeTab: shifts с period picker. ReportsTab: ссылки на отчёты. Токены: `--surface`, `--surface-2`, `--text`, `--text-2`, `--text-3`, `--success`, `--danger`, `--primary`, `--card-glass` — hex-цветов нет.

**`kviz/client/src/tips/tips.ts`:** 11 новых ключей `profile.tab.*` и `profile.doc.*`.

**Нужен SQL-197 (Сергей):**
```sql
create table app_user_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id),
  kind text not null check (kind in ('contract','order','absence_act','explanatory','certificate','other')),
  name text not null,
  storage_path text,
  created_at timestamptz default now(),
  created_by text,
  visible_to_employee bool default true,
  deleted_at timestamptz
);
```
Bucket `staff-docs` в Supabase Storage — приватный (без публичного доступа). До SQL DocumentsTab пишет «Выполните SQL-197».

### 23.12.2026 · task 193 · Карточка сотрудника из правой панели
Клик по кружку-аватару в правой панели (`.rail-av`) открывает `openStaffCard(person)` в `public/shell-app.js` вместо `openRailPanel('rp-people')`. Карточка: фото/инициалы, имя, должность·филиал, статус «На смене», кнопка «Профиль» (открывает `openProfileOverlay`) и «Написать» (неактивна, title=«Скоро»).

### 23.12.2026 · ТЗ 188 · Права сервиса (service.labels)
`src/core/permissions.ts`: блок `service` в `PERM_CATALOG` (ключ `service`, иконка 🔧, 2 строки: `service.labels` row + `service.labels.status` action); блок `service` в `ACCESS_BLOCKS`; `service.labels` в `ACCESS_CATALOG` с actions view/edit/status. Пресеты: `branch_manager` → `e('service.labels'), e('service.labels.status')`; `hall_admin` → `v('service.labels')`.

### 21.12.2026 · task 171 · Профиль сотрудника и связь с «Командой»

**`src/http/profile.ts`** (новый): `getPhotoUrl(path)` 50-мин кэш, `getShellPhotoUrl(userId, knownPath?)`, `buildProfile()`, `buildProfileRouter()` — 7 эндпоинтов (`GET /kviz/api/presence`, `GET/PATCH /kviz/api/profile/me`, `GET /kviz/api/profile/:userId`, `PATCH /kviz/api/profile/:userId/admin`, `POST/DELETE /kviz/api/profile/me/photo`). `src/core/permissions.ts`: `staff.profile_view` и `staff.profile_admin` в PERM_CATALOG + ACCESS_CATALOG. `src/http/staff.ts`: `photo_path` в select, `getPhotoUrl()` для всех → поле `photo_url` в ответе. **`kviz/client/src/components/ui/Avatar.tsx`** (новый): показывает фото или инициал-на-градиенте, зелёная точка при `online=true`. **`kviz/client/src/pages/crm/ProfilePage.tsx`** (новый): двухколоночный профиль — фото/статус/благодарности слева, «О себе»/контакты/смены справа; `PATCH /kviz/api/profile/me` для себя. `StaffPage.tsx`: `Avatar` вместо initials-div, polling `/kviz/api/presence` каждые 30 с, кнопка «Профиль» в `StaffDetail`. Таблицы (нужен SQL): `app_users + photo_path/about/preferences/birth_date/hired_on/city_id`, `app_user_contacts`.

### 19.12.2026 · ТЗ 168 · Права docs.templates и staff.print_acts; кнопки актов в StaffPage

**`src/core/permissions.ts`:** в `ACCESS_CATALOG` добавлены `docs.templates` («Шаблоны документов», block=settings) и `staff.print_acts` («Печать актов сотрудника», block=settings, actions: view+print).

**`kviz/client/src/pages/crm/StaffPage.tsx`:** компонент `ActsPrintSection` — две кнопки «Акт об отсутствии» и «Объяснительная записка»; inline-форма с полями (дата, время, причина, составил); POST `/kviz/api/docs/render/:code` → iframe → print. Добавлен в `StaffDetail`.

### 17.12.2026 · ТЗ 161 · Права для окна неявки, ранней отмены, обхода гарда кассы

**`src/core/permissions.ts`:** в блок `schedule` добавлены:
- `schedule.cancel_early` «Ранняя отмена» (parent: schedule.main) — выдан `hall_admin`, `branch_manager`, `rop`
- `schedule.noshow_popup_minimize` «Сворачивать окно неявки» (parent: schedule.main) — `branch_manager`, `rop`

В блок `kassa` добавлено:
- `kassa.shift_close_override` «Закрывать смену без проверки» (parent: kassa.shift) — `branch_manager`, `rop`

### 17.12.2026 · ТЗ 160 · Новые права для графика смен и план-факт отчёта

**`src/core/permissions.ts`:** добавлены права `reports.shift_plan_fact`, `settings.control_schedule_edit`, `settings.control_schedule_past`, `settings.control_schedule_fact`, `settings.control_schedule_flexible` (action к `settings.control_schedule`). Пресет `okk` обновлён — добавлены `reports.shift_plan_fact`, edit/past/fact права. **`app_users.flexible_schedule`** (SQL-160) — флаг ненормированного графика; переключается в Настройках → График смен.

### 17.12.2026 · ТЗ 158 · Новое право schedule.reschedule_task; переименование reschedule_future

**`src/core/permissions.ts`:** `schedule.reschedule_future` переименован «Переносить на любой день (без задачи)» (ключ не изменён). Добавлено `schedule.reschedule_task` «Переносить на другой день с задачей» (parent `schedule.main`). Выдано пресетам `branch_manager`, `company_manager`, `rop`, `ceo`.

### 17.12.2026 · ТЗ 157 · Новое право clients.anketa

**`src/core/permissions.ts`:** в блок `clients` добавлено право-действие `clients.anketa` («Отметить анкету», parent: `clients.list`). По умолчанию выдаётся тем, у кого есть «Изменить» клиента.

### 16.12.2026 · task 154 · Права РКО/ПКО строго по действиям и охватам; галочка «Менять пароли»

**`src/http/auth.ts`**:
- `ExtendedSession.can_change_passwords?: boolean` — `undefined` = SQL-154 не выполнен, `false/true` = значение из базы.
- `checkSql154Available()` — модульный флаг (аналог `checkV3Available`), кэшируется, проверяет наличие колонки `app_users.can_change_passwords`.
- `scopeCoversDoc(session, item, action, doc)` — проверяет, покрывает ли охват v3-пользователя данный документ (`own` → автор, `branch`/`city` → из branches-списка, `network` → всегда). Для legacy всегда `true` (allow() уже проверил).
- `getSessionWithPerms` — условно включает `can_change_passwords` в select только если SQL-154 выполнен (через `as any` из-за ограничений Supabase TS).

**`src/http/finance.ts`**:
- **Главный баг исправлен:** `POST /:id/post` — legacy-уровень `'view'` → `'edit'`; добавлена проверка `scopeCoversDoc` (с «Провести: Личное» нельзя провести чужой документ).
- `POST /:id/unpost`, `DELETE /:id` — аналогично: `'view'` → `'edit'` + `scopeCoversDoc`.
- GET list: `allow(..., 'view')` вместо голого `can()`; v3-пользователи фильтруются через `accessFilter` (branch + owner); `created_by_id` добавлен в select.
- GET /:id, PATCH /:id: `allow()` + `scopeCoversDoc` вместо ручной `scopeOfAction === 'own'` проверки.
- Импортированы `scopeCoversDoc`, `accessFilter`, `isV3User`.

**`src/core/permissions.ts`**:
- Удалены строки `finance.rko_post` и `finance.pko_post` из PERM_CATALOG — все действия РКО/ПКО теперь управляются через единые права `finance.rko` / `finance.pko` по действиям в v3.
- `settings.staff_passwords` переименован: «Просмотр паролей» → «Менять пароли».

**`src/http/staff.ts`**:
- `POST /api/staff/:id/password`: не-admin — проверяет `can_change_passwords`; нельзя менять себе; нельзя менять пароль Разработчика; 503 если SQL-154 не выполнен.
- `GET /api/staff`: возвращает `can_change_passwords` только для admin + SQL-154.
- `PATCH /api/staff/:id`: admin может изменить `can_change_passwords`; аудит `grant_change_passwords` / `revoke_change_passwords`.

**`src/http/kviz.ts`**: `/kviz/api/me` — добавлены `id` и `can_change_passwords`.

**`kviz/client/src/lib/permContext.tsx`**: `userId`, `canChangePasswords` в `PermContextValue`; хуки `useUserId()`, `useCanChangePasswords()`; `useCanOnDoc(item, action, legacyKey, legacyLevel, doc)` — проверяет охват (own → по created_by_id; branch/city/network → разрешает, сервер фильтрует).

**`kviz/client/src/App.tsx`**: `MeResponse` и `AuthState` дополнены `id`/`userId`/`canChangePasswords`; переданы в `PermContext.Provider`.

**`kviz/client/src/pages/finance/CashDocsJournal.tsx`**: `CashDoc` дополнен `created_by_id`/`branch_id`; флаги `canPost`/`canUnpost`/`canDelete` → `useAllow(..., 'edit')`; в `DocForm` добавлены `useCanOnDoc` хуки → кнопки «Провести» / «Пометить на удаление» дополнительно проверяют охват на загруженном документе.

**`kviz/client/src/pages/crm/StaffPage.tsx`**: `StaffMember.can_change_passwords?: boolean`; `StaffDetail` — хуки `useUserId`/`useCanChangePasswords`; checkbox «Может менять пароли» (только admin, кроме себя); поле пароля видно `isAdmin || (canChangePasswords && !isAdminMember && member.id !== currentUserId)`.

**SQL-154 (выполнить до деплоя):** `ALTER TABLE app_users ADD COLUMN can_change_passwords boolean NOT NULL DEFAULT false;`

### 14.12.2026 · task 140.4.2 · Одно право = одно действие; охваты; исправлена скидка без права kassa.discounts

**`src/http/auth.ts`** — `ownerFilterIds` возвращает `[session.id]` без подчинённых (scope 'own' = только себя). `allow()` используется вместо голого `canDo || can` там, где нужен v3+legacy fallback.

**`src/http/crm.ts`** — импортирован `allow`; checkout: промокод больше не требует права `kassa.discounts` (только admin-скидка требует); добавлена функция `applyDiscountToItems` — распределяет скидку по non-deposit позициям пропорционально (остаток на последней). Перед вызовом `crm_checkout` RPC items получают поле `discount` → нет `PAYMENT_MISMATCH`.

**`src/http/bp.ts`** — использованы хелперы `bpViewOfProcess`/`bpMaxViewScope` из задачи 140.4.1 для проверки доступа и охвата в `GET /bp/:process/cards` и `GET /bp/cards/:id`.

### 14.12.2026 · task 140.4.1 · Хотфикс: права v3 из таблицы не применяются

**Причина:** `legacyPermsFromAccess` считала любое не-view действие как edit, поэтому выданная «Печать» давала «Изменить»; `can()` edit-fallback v3 смотрел только `create|edit|post`, поэтому `delete`/`unpost`/`status` не учитывались; смена кассы проверяла `kassa.shift.edit` (не `kassa.shift_open_close.create`); БП не фильтровал «Личное» и не читал права этапов; РКО/ПКО не писал `created_by_id`/`posted_by_id`, поэтому охват «Личное» был бесполезен; v3-ветка засасывала старые пары action/item.

**`src/core/permissions.ts`** — `legacyPermsFromAccess`: `EDIT_ACTIONS = {create, edit, post, unpost, delete, status}` — только эти действия поднимают `level:'edit'`; `print`/`export` (и будущие созерцательные действия) больше не дают edit.

**`src/http/auth.ts`** — `can()` v3-fallback edit-список расширен `['create','edit','post','unpost','delete','status']`; новые хелперы `canDoAny(session, item, actions[])` и `ownerFilterIds(session, item, action)` — возвращают `[session.id, ...subordinates]` при scope='own', иначе `null`. `getSessionWithPerms` v3-ветка: отбрасывает правила с action, которых нет в `ACCESS_CATALOG[item].actions` (защита от устаревших пар в БД); добавлена parent-scope проверка — `bp.<proc>.<stage>` не может быть шире `bp.<proc>.view`.

**`src/http/crm.ts`** — 3 эндпоинта смены (`POST /shifts`, `PATCH /shifts/:id/close`, `.../close-with-doc`) теперь: `canDo(session, 'kassa.shift_open_close', 'create') || can(session, 'kassa.shift', 'edit')` (legacy fallback).

**`src/http/bp.ts`** — `GET /bp/:process/cards`: при отсутствии approvePerm и без see_all добавляется `.or('author_user_id.eq.<id>,subject_user_id.eq.<id>')`. `POST /bp/cards/:id/move`: `isApprover = canDo('bp.<proc>.<toStage>','status') || can(cfg.approvePerm,'edit')` — право на статус этапа работает первым.

**`src/http/finance.ts`** — insert финансовых документов пишет `created_by_id: session.id`; post — `posted_by_id: session.id`. GET list фильтрует по `created_by_id = session.id` при `scopeOfAction(permKey,'view') === 'own'`; GET /:id и PATCH — такой же own-guard. Проверки: POST `create` → `canDo(permKey,'create')`; PATCH → `canDo(permKey,'edit')`; POST /post → `canDo(permKey,'post')`; POST /delete на `posted` → `canDo(permKey,'unpost') && canDo(permKey,'delete')` (у документа есть и проведение, и физическое удаление); на `draft` → только `delete`; GET /print → `canDo(permKey,'print')` для html / `'export'` для xlsx.

**`kviz/client/src/pages/crm/KassaPage.tsx`** — `canOpenShift`/`canCloseShift` через `useCan('kassa.shift_open_close','create') || usePerm('kassa.shift','edit')`; кнопки «Открыть/Закрыть смену» скрываются без права. Кнопки «+ ПКО»/«− РКО» через `useCan('finance.*','create')`.

**`kviz/client/src/pages/finance/CashDocsJournal.tsx`** — 8 отдельных флагов (`canCreate`/`canEdit`/`canPost`/`canUnpost`/`canDelete`/`canPrint`/`canExport`), передаются в `DocForm`; «+ Новый» рисуется по `canCreate`; «Пометить на удаление» — только при `canUnpost && canDelete`; «Печать» — по `canPrint`; «Excel» — по `canExport`.

**`src/core/permissions.test.ts`** — +2 теста: «print/export alone must NOT grant edit level» и «delete/unpost/status count as edit». Поправлены 2 старых теста под актуальные ключи ACCESS_CATALOG (`kassa.sale` → `kassa.sale_abonement`, `bp.refunds` → `bp.refunds.approved`). 13/13 проходят.

### 11.12.2026 · task 140.4 · Доступы: особые действия пунктами, 9 колонок, этапы БП, проверки в разделах

**`kviz/client/src/lib/accessLabels.ts`** (новый): `ACTION_COLUMNS` — 9 фиксированных колонок с русскими подписями (Видеть / Создать / Изменить / Провести / Отменить проведение / Удалить / Статус / Печать / Экспорт); `AccessActionKey` = union тип.

**`src/core/permissions.ts`**: `ACCESS_CATALOG` полностью переписан — особые действия стали отдельными пунктами (`clients.freeze`, `clients.main_plan`, `kassa.refund_minus`, `kassa.discount`, `kassa.bonus`, `funnel.assign`, `sklad.writeoff_confirm` и др.); этапы каждого БП-процесса стали подпунктами `bp.<process>.<stage>` (генерируются через `BP_STAGES`); `AccessItemDef` получил поле `parent?: string`; `LEGACY_TO_V3` обновлён под новые ключи; `tpl()` в `src/index.ts` принимает `string[]` вместо `AccessAction[]`.

**`src/http/auth.ts`**: `canDo`, `scopeOfAction`, `accessFilter`, `requireDo` — сигнатура `action: string` (было `AccessAction`) для совместимости с произвольными ключами.

**`kviz/client/src/pages/crm/OrgStructurePage.tsx`** (AccessTab): 9 фиксированных колонок из `ACTION_COLUMNS`; подпункты с отступом 24 px; БП-этапы сворачиваемы; поиск по label/key; кнопки «Всё «Филиал»», «Сбросить», «Скопировать из…» (копирование прав с другого узла через модальное окно); `≡` на строку — выбор охвата для всех действий строки.

**`kviz/client/src/pages/crm/StaffPage.tsx`** (StaffAccessTab): аналогичная таблица — 9 колонок, подпункты, сворачивание БП, поиск.

**`src/http/staff.ts`**: `GET /api/access/migration-report` — отчёт для admin о состоянии переноса прав v2→v3; проверяет наличие таблицы `bak140_4_app_user_permissions`.

**Серверные проверки** (5 файлов): `src/http/crm.ts` — `clients.freeze`, `clients.main_plan`, `kassa.refund_minus`/backward-compat, `bp.refunds.approved`; `src/http/crmLeads.ts` — `funnel.assign`; `src/http/cash.ts` — `reports.sales_cashier`; `src/http/finance.ts` — `kassa.refund_minus` dual-check; `src/http/shifts.ts` — `bp.checkin.review` dual-check; `src/http/bp.ts` — `bp.client_statement.in_work`; `src/http/sklad.ts` — `sklad.writeoff_confirm` для списания.

### 11.12.2026 · task 140.3.3 · Хотфикс: новые сотрудники в структуре видят только «Настройки»

**Причина:** `getSessionWithPerms` для tree-пользователей строил `perms` из старой таблицы `app_org_unit_permissions` (140.2). Новые сотрудники настраиваются только через v3 UI → строк нет → `perms = {}` → все вкладки скрыты.

**`src/core/permissions.ts`**: добавлена `legacyPermsFromAccess(access)` — конвертирует v3 access-карту в legacy perms. Итерирует все ключи `ACCESS_CATALOG` (прямое совпадение `item === key`) и все записи `LEGACY_TO_V3` (через `viewActions`/`editActions`). Охват `own→own`, `branch→branch`, `city/network→all`; `see_all = scope !== 'own'`.

**`src/http/auth.ts`**: после расчёта `access` в v3-ветке вызывается `perms = legacyPermsFromAccess(access)` — старая таблица 140.2 для tree/v3-пользователей игнорируется. Добавлен импорт `legacyPermsFromAccess`.

**`public/shell-app.js`**: `canTab()` теперь проверяет `window.SW_ACCESS` как fallback — если `SW_PERMS` не содержит ни одного ключа с префиксом блока, ищет ненулевой scope в `SW_ACCESS`.

**`src/http/shell.ts`**: `hasBp` и `hasSklad` дополнены прямой проверкой `session.access` по префиксу `'bp.'`/`'sklad.'` — на случай если `can()` не нашёл ключ через LEGACY-маппинг.

**`kviz/client/src/lib/permContext.tsx`**: `usePerm` и `useSeeAll` теперь фоллбечат в `access` когда `perms[key]` не определён — работает для старых кешированных сессий до перезахода.

**`src/core/permissions.test.ts`** (новый): 11 тестов через `npx tsx`, проверяет все ветки функции.

### 11.12.2026 · task 140.3.1 · Доступы v3: применить в разделах, шаблоны 9 должностей

**`src/core/permissions.ts`** (ч.1):
- `AccessAction` расширен до 31 значений: добавлены `status`, `freeze`, `extend`, `transfer`, `make_main`, `cashier`.
- `kassa.sale` без `delete`; `kassa.shift` только `view+shift`; `kassa.refunds.minus` = «Разрешить возврат в минус».
- `finance.rko/pko` += `export`; все 6 `bp.*` = `status` вместо `approve+stage`.
- `clients.plans` = `freeze`, `extend`, `transfer`, `make_main`; `funnel.leads` += `assign`.
- `reports.sales` = `cashier` вместо `money`; добавлены `reports.cash_ledger`, `reports.cash_flow`, `reports.cash_docs`.
- `LEGACY_TO_V3` обновлён: все 6 `bp.*_approve` → `['status']`.

**`src/http/shell.ts`** (ч.2):
- `window.SW_ACCESS` инжектируется рядом с `window.SW_PERMS`; `useCan`/`useScope` на фронте получают охват.
- Вкладка «Касса» условная: `hasCash = isAdmin || canDo(session, 'kassa.window', 'view')`.
- Исправлен порядок `.replace()`-цепочки: `<!--CASHIER_PANE-->` вставляется раньше внутренних `<!--CHATS_CASH_LEFT_BTN-->` и `<!--BP_CASH_RIGHT_BTN-->`.

**`kviz/client/src/lib/permContext.tsx` + `App.tsx` + `src/http/kviz.ts`** (ч.3):
- Новые хуки `useCan(item, action): boolean` и `useScope(item, action): AccessScope`.
- `access` и `subordinates` добавлены в `PermContext`, состояние `AuthState` и ответ `/kviz/api/me`.

**`src/http/cash.ts`** (ч.4): `PATCH /reports/sales/:id/cashier` проверяет `canDo('reports.sales','cashier')`.

**`src/http/crm.ts`** (ч.5): freeze/unfreeze клиента и плана — `canDo('clients.plans','freeze') || can(...,'edit')`; make_main — `canDo('clients.plans','make_main')`.

**`src/http/crmLeads.ts`** (ч.6): assign manager — `canDo('funnel.leads','assign') || can(...,'edit')`.

**`src/index.ts`** (ч.7): `seedAccessTemplates()` при старте — 9 шаблонов (Кассир, Консультант, Тренер, Управляющий, РОП, ОКК, Бухгалтер, Маркетолог, Товаровед) через `app_access_templates` + `app_access_template_rules`; при 42P01 тихий skip.

### 11.12.2026 · task 140.3 · Доступы v3: движок, API, UI таблицы прав, города

**`src/core/permissions.ts`** (ч.1):
- `AccessAction` (25 значений: view, create, edit, post, delete, approve, unpost, stage, print, export, money, contacts, documents, discount, bonus, minus, backdate, reschedule, attend, shift, import, assign, lost, passwords).
- `AccessScope` = `'none'|'own'|'branch'|'city'|'network'`.
- `ACCESS_BLOCKS` (12 блоков: kassa, finance, bp, sklad, clients, funnel, schedule, measure, manager, reports, settings, other).
- `ACCESS_CATALOG` — полный справочник пунктов; каждый пункт: `{label, block, actions: Partial<Record<AccessAction,string>>, owner?}`.
- `LEGACY_TO_V3` — маппинг 29 старых `perm_key` → новые `{item, action}` для обратной совместимости.

**`src/http/auth.ts`** (ч.2):
- `checkV3Available()` — runtime-детектор выполнения SQL-140.3 (ловит pg error 42P01).
- `canDo(session, item, action)`, `scopeOfAction(session, item, action)`, `accessFilter(session, item)`, `requireDo(req, res, item, action)`.
- `session.access` — карта `{item_key → {action → AccessScope}}` из `app_org_unit_access` + `app_user_access`; заполняется в `getSessionWithPerms` если SQL-140.3 выполнен.
- `session.subordinates` — список user_id подчинённых через `app_org_unit_members`.
- `can()` сохраняет старый путь (session.perms) + fallback через `LEGACY_TO_V3` для 191 существующего вызова.

**`src/http/staff.ts`** (ч.3) — новые эндпоинты:
- `GET /api/access/catalog` → `{blocks, items}`.
- `GET/PUT /api/org/units/:id/access` — правила узла (PUT заменяет весь блок).
- `GET/PUT/DELETE /api/staff/:id/access` — личные переопределения (PUT = upsert, DELETE без body = все).
- `GET/POST/PUT/DELETE /api/access/templates` + `POST /api/access/templates/:id/apply`.
- `GET/POST/PUT/DELETE /api/settings/cities`.
- `GET /api/org/access/:userId` → `{user, in_structure, items}` (structure+own+effective на каждое действие).

**`kviz/client/src/pages/crm/OrgStructurePage.tsx`** (ч.4):
- Старый `PermsTab` заменён на `AccessTab`: загружает все правила узла, левая колонка 12 блоков, правая — таблица пункт × действие × охват.
- «Не шире просмотра»: при изменении охвата автоматически поднимает view или зажимает остальные.
- Грязный флаг на блок, `switchBlock()` со `showConfirm`; «Сохранить блок», «Сохранить как шаблон», «Применить шаблон».
- На телефоне блок-селектор становится `<select>`.

**`kviz/client/src/pages/crm/StaffPage.tsx`** (ч.5):
- Новый `StaffAccessTab`: два источника (структурный + личный); немедленное сохранение при смене dropdown.
- Структурный охват показан серым; личное переопределение — цветным + кнопка ↺ откат.
- «Как в структуре» = DELETE личного переопределения.
- В `StaffDetail` кнопки «Доступ v3» / «Права» (legacy); по умолчанию v3 если сотрудник есть в структуре.

**`kviz/client/src/pages/crm/SettingsPage.tsx`** (ч.8):
- `CitiesSection` — CRUD справочника городов (`GET/POST/PUT/DELETE /api/settings/cities`).
- Пункт «Города» в группе «studio» меню Настроек (permKey `settings.cities`, Icon MapPin).

⚠️ **Перед деплоем необходим SQL-140.3** (таблицы `app_org_unit_access`, `app_user_access`, `app_access_templates`, `app_access_template_rules`, `crm_cities`). До его выполнения все v3-эндпоинты отвечают 503; `can()` и оболочка работают на старых правах.

### 11.12.2026 · task 140.2.2 · Структура компании: удаление, архив, выбор филиала

**`src/http/staff.ts`**:
- `POST /api/org/units` — добавлена проверка `kind=branch`: `branch_id` обязателен; уникальность под одним родителем (409 «Б2 уже есть в этом отделе»).
- `PATCH /api/org/units/:id` — добавлены `kind` в body (обновляется в patch) и та же branch-уникальность; `kind` теперь сохраняется (раньше игнорировался).
- `GET /api/org/branches` — список CRM-филиалов (`id, name, short_code, city`) для picker'а.
- `GET /api/org/units/:id/delete-info` — считает `child_count`, `member_count`, `perm_count` по поддереву (BFS), `has_department_code` (есть ли `report_column`).
- `DELETE /api/org/units/:id` — собирает поддерево BFS, строит post-order DFS, удаляет снизу вверх (безопасно с `ON DELETE RESTRICT`); сбрасывает кэш прав затронутых сотрудников; запрет на удаление корня.
- `POST /api/org/units/:id/restore` — снимает `is_archived`; отказывает если родитель тоже в архиве.

**`kviz/client/src/pages/crm/OrgStructurePage.tsx`**:
- `CrmBranch` интерфейс добавлен.
- `TreeNode` — новый проп `showArchived`; дочерние узлы фильтруются если архив скрыт.
- `BasicTab` — новые пропы `crmBranches`, `onDeleted`; добавлены `branch_id` в форму, picker филиала (только при `kind=branch`), автозаполнение `name`/`short_name` из выбранного филиала; кнопки «В архив» / «Вернуть из архива» / «Удалить узел»; `deleteNode` запрашивает `delete-info` → `showConfirm(danger)` → `DELETE`.
- `CreateNodeForm` — проп `crmBranches`; picker филиала; кнопка «Создать» неактивна без выбора при `kind=branch`.
- `OrgStructurePage` — загружает CRM-филиалы при монтировании; галочка «Показывать архив» (выкл по умолчанию); `handleDeleted` переключает выделение на родителя.

### 11.12.2026 · task 140.2.1 · Хотфикс: дерево org/tree и loadClient

**`src/http/staff.ts`**: `GET /api/org/tree` переработан — теперь возвращает вложенное дерево (строит `nodeMap`, наполняет `children[]` у каждого узла, возвращает массив корней). Раньше отдавал плоский список без `children` → `OrgStructurePage` падала с «e is not iterable» в `flattenTree`.

**`kviz/client/src/pages/crm/OrgStructurePage.tsx`**: `flattenTree` защищена `if (!Array.isArray(nodes)) return []` и `n.children ?? []`; `TreeNode` защищён `(node.children ?? []).length` и `.map`; основная загрузка защищена `if (!Array.isArray(r.data))`.

**`kviz/client/src/pages/crm/ClientsPage.tsx`**: функция загрузки клиента вынесена в `const loadClient = useCallback(...)` — `setMainPlan()` вызывал `loadClient()`, которая была объявлена внутри `useEffect` и недоступна из обработчика.

**`kviz/client/src/pages/measure/ClientPage.tsx`**: добавлен `import type { InBodyData }` из `../../utils/inbody` — единственная TS2304 «Cannot find name» в сборке.

**`kviz/client/package.json`**: добавлен скрипт `"typecheck": "tsc --noEmit"` — отдельно от build (87 старых ошибок в 25 файлах, все не TS2304). `npm run build` — без ошибок.

### 11.12.2026 · task 140.2 · Структура компании — дерево узлов, права по узлам

**`src/http/auth.ts`**: экспортированы `OrgNode`, `loadOrgTree`, `buildUnitPath`; исправлен TS-флаг ветки (`allBranchesFlag`); добавлены в-памяти кэш дерева (60 с), `invalidateOrgCache`, `invalidateUnitCache`; `getSessionWithPerms` — два режима: tree-mode (есть узлы в `app_org_unit_members`) и transitional (старый dept/position); `PermEntry.scope` теперь включает `'unit'`; `ExtendedSession` получил `units: [{id, path, is_head}]`; `scopeOf`, `allowedBranches` обновлены.

**`src/http/staff.ts`**: импортированы `loadOrgTree`, `buildUnitPath`, `OrgNode`; `GET /api/staff` — удалён сломанный `dept_code` запрос, добавлен `units: [{id, path}]` через `app_org_unit_members` + `loadOrgTree`; `POST/PATCH /api/staff` — удалено управление отделами (теперь через org tree); добавлены все `/api/org/*` эндпоинты: `/tree`, `/units` CRUD, `/units/:id/move`, `/units/:id/archive`, `/units/:id/members`, `/units/:id/permissions`, `/access/:userId`, `/staff`, `/units/:id/perm-presets`.

**`src/http/shell.ts`**: `/api/me` добавил `units` в ответ.

**`src/core/permissions.ts`**: `settings.departments` → `settings.org` (Структура компании).

**`kviz/client/src/lib/permContext.tsx`**: `PermEntry.scope` + `'unit'`; добавлен тип `OrgUnit`, поле `units` в `PermContextValue`.

**`kviz/client/src/App.tsx`**: `MeResponse`/`AuthState` + `units`; `PermContext.Provider` получает `units`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: nav-запись `departments` → `org` (permKey `settings.org`); импорт `OrgStructurePage`; синонимы `структура`, `узлы`, `отделы`, `дерево`.

**`kviz/client/src/pages/crm/OrgStructurePage.tsx`**: новый файл — дерево узлов (TreeNode рекурсивно), карточка с 3 вкладками: Основное (name/kind/head/move/archive), Участники (chip-список + добавление), Права (catalog из `/kviz/api/permissions/catalog`, toggle view/edit, scope own/unit, сохранение по роли head/member).

**`kviz/client/src/pages/crm/StaffPage.tsx`**: `StaffMember.units: [{id, path}]`; блок «Отделы» → «Узлы структуры» (read-only chips с путём, badge «Не в структуре»); удалены `depts`/`allDepts` state, `GET /api/departments` call, сохранение `departments` в `saveProfile`.

SQL-140.2 должен быть выполнен Сергеем до деплоя (таблицы `app_org_units`, `app_org_unit_members`, `app_org_unit_permissions`).

### 10.12.2026 · task 140 · Отделы, новые должности, охват прав, переработка Сотрудников

**`src/config.ts`**: добавлен `STAFF_PWD_KEY: z.string().optional()` — ключ AES-256-GCM для хранения копии пароля сотрудника.

**`src/core/permissions.ts`**: добавлен `PermScope` (`own|branch|all`), обновлён `PermEntry/PresetPerm` (поле `scope`); хелперы `e()`/`v()` принимают `scope`; добавлены 16 новых должностей (ceo, rom, rop, fin_director, senior_accountant, sb_head, senior_auditor, sysadmin, assistant, consultant, tech_staff, call_center, marketer, merchandiser, aho, company_staff) с `POSITION_PRESETS`; в `branch_manager` добавлено `kassa.refund_negative`; добавлены права `settings.departments`, `settings.staff_passwords`.

**`src/http/auth.ts`**: `PermEntry` + `ExtendedSession` расширены (`scope`, `departments`, `head_of`, `branches`); `getSessionWithPerms` загружает отделы (`app_user_departments`), ветки (`app_user_branches`), `head_of` из `app_departments.head_user_id`; scope-boost для руководителей отделов; новые хелперы `scopeOf`, `allowedBranches`.

**`src/http/staff.ts`**: AES-256-GCM шифрование пароля (`STAFF_PWD_KEY`); `GET/PATCH /api/departments`, `GET/PUT /api/departments/grid` (сетка должность↔отдел); `GET /api/staff` обогащён `full_name`, `iin` (маска `9001••••••12`), `departments`, `has_password_enc`; `POST/PATCH /api/staff` сохраняет `full_name`, `iin`, `departments`, `branch_ids`, `is_active` (деактивация бампит `auth_version`); `GET /api/staff/:id/password` — только admin.

**`src/http/shell.ts`**: ошибка входа при `is_active=false` → `'Вход закрыт: обратитесь к руководителю'`; `/api/me` возвращает `departments, head_of, branches`; ua-меню показывает ФИО, должность, отделы.

**`src/index.ts`**: `seedPositionPresets` создаёт 16 новых должностей, сидирует права с `scope`, сидирует отделы по умолчанию.

**`kviz/client/src/lib/permContext.tsx`**: `PermEntry` + `PermContextValue` + `PermContext` расширены (`scope`, `departments`, `head_of`, `branches`); добавлен `useDepartments()`.

**`kviz/client/src/App.tsx`**: `MeResponse`/`AuthState` расширены; `PermContext.Provider` получает `departments`, `head_of`, `branches`.

**`kviz/client/src/pages/crm/StaffPage.tsx`**: `PermTree` — «Видит всех» заменён на 3-way scope switcher (Своё/Филиал/Все); `StaffDetail` — поля `full_name`, `iin`, `is_active` toggle, просмотр пароля (admin+has_password_enc), чекбоксы отделов; «Администратор» → «Разработчик»; create form: добавлено `full_name`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`**: раздел «Отделы» (`DepartmentsSection`) в группе «Команда» с правом `settings.departments`; `GET/PATCH /api/departments`, `GET/PUT /api/departments/grid`.

**`kviz/client/src/pages/reports/ReportsPage.tsx`**: убраны `adminOnly`, добавлены `permKey` на каждый отчёт; фильтр: `isAdmin || perms[permKey]`.

SQL-140 уже выполнен Сергеем. `STAFF_PWD_KEY` — 32 байта в base64, Сергей добавляет в Render.

### 10.12.2026 · task 139 · Блок прав «Финансы»

**`src/core/permissions.ts`**: добавлен блок `finance` (icon 💵): `finance.rko` (view — видеть журнал, edit — создавать черновики), `finance.rko_post` (проводить и удалять РКО), `finance.pko`, `finance.pko_post`. По умолчанию только admin, Сергей выдаёт в Настройках → Сотрудники.

### 04.12.2026 · task 126 · Трекинг сессий (sid в токене); 2FA (TOTP otplib)

**Трекинг сессий (ч.6):**
- **`src/http/shell.ts`** (`/login`): при успешном входе создаёт строку `app_sessions` (ip, user_agent) → кладёт `sid` (uuid сессии) в JWT-токен. Старые токены без `sid` продолжают работать.
- **`src/http/auth.ts`** (`getSessionWithPerms`): если `base.sid` присутствует — проверяет `revoked_at` у `app_sessions` → 401 если отозвана; раз в минуту обновляет `last_seen_at` (fire-and-forget).
- **`/kviz/api/logout`**: помечает текущую сессию `revoked_at = now()`.
- **`src/http/auth.ts`** (`TokenPayload`): добавлен `sid?: string` (опциональный для совместимости со старыми токенами).

**2FA (ч.11):**
- **`src/http/shell.ts`**:
  - `GET /kviz/api/me/totp/status` → `{ totp_enabled, totp_enabled_at, has_key }`.
  - `GET /kviz/api/me/totp/setup` → зашифрованный секрет (AES-256-GCM, ключ = `TOTP_ENC_KEY`) + QR URI (otpauth://); секрет временно в состоянии; нет `TOTP_ENC_KEY` → `has_key: false`.
  - `POST /kviz/api/me/totp/enable` — проверяет код, сохраняет `totp_secret_enc` и `totp_enabled=true`.
  - `POST /kviz/api/me/totp/disable` — проверяет текущий код, очищает `totp_secret_enc`, `totp_enabled=false`.
  - Шаг 2FA при входе: если `totp_enabled=true` — возвращает `{ step:'totp', tmp_token }` (HMAC 5 мин), затем `POST /login/totp` → выдаёт финальный cookie.
- **`otplib` v13.6.0**: `generateSecret()`, `generateURI({label, issuer, secret, strategy:'totp'})`, `verifySync({token, secret, strategy:'totp', epochTolerance:30})` → `{ valid: boolean }`.
- **`qrcode`**: генерация base64 PNG QR-кода из URI.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`**: раздел «Безопасность» в группе «Моё» — `SecuritySection` (статус 2FA, QR при настройке, отключение).

### 09.12.2026 · task 138 · Новое право reports.stock

**`src/core/permissions.ts`**: в блок `reports` добавлено `reports.stock` (Отч. Остатки товаров, `view`). Доступ к `GET /kviz/api/sklad/stock-at` по `reports.stock` view ИЛИ `sklad.main` ИЛИ admin.

### 02.12.2026 · task 121 · Новые права: bp, reports.refunds, kb.edit

**`src/core/permissions.ts`**: новый блок `bp` (Бизнес-процессы) с двумя строками: `bp.refunds` (Возвраты: создать заявку) и `bp.refunds_approve` (Согласование возвратов). `kassa.refunds` — проведение возврата в Кассе (ранее только admin, теперь право). `reports.refunds` добавлено в блок `reports`. `kb.edit` добавлено в блок `settings`. Все новые права добавлены в пресеты `branch_manager`, `company_manager`, `trainer_coach`.

`TAB_BLOCK`: `bp: 'bp'` — вкладка «Бизнес-процессы».

### 30.11.2026 · task 116.1 · Галочка «Диетолог» у сотрудника

**`src/http/staff.ts`**: `is_dietitian` добавлен в `GET /api/staff` (select) и `PATCH /api/staff/:id` (body → patch); `auditLog` вызывается как прежде.

**`src/http/auth.ts`**: `is_dietitian` добавлен в select `app_users`; после сборки `perms` — если `user.is_dietitian = true` и `reports.dietitian` ещё не на уровне `edit`, выдаётся `{ level:'edit', see_all:false }` (не понижает see_all, если уже был).

**`kviz/client/src/pages/crm/StaffPage.tsx`**: `is_dietitian: boolean` в `StaffMember`; переключатель «Диетолог» в блоке профиля под полем должности; если должность code='dietitian' — чекбокс включён и заблокирован с подсказкой «Диетолог по должности»; `is_dietitian` сохраняется через `saveProfile` → `PATCH /api/staff/:id` (кроме случая когда по должности).

### 27.11.2026 · task 114 · Новое право settings.fb_sync
- **`src/core/permissions.ts`**: `settings.fb_sync` (Синк с Fitbase, row) в блоке `settings`. Добавлено в пресет `company_manager` (edit).

### 27.11.2026 · task 112 · Новое право settings.automation
- **`src/core/permissions.ts`**: `settings.automation` (Автоматизация воронок, row) в блоке `settings`. Добавлено в пресет `company_manager` (edit).

### 26.11.2026 · task 108Б · Новые права settings.client_tags и schedule.reschedule_future
- **`src/core/permissions.ts`**: `settings.client_tags` (Метки, row) в блоке `settings`; `schedule.reschedule_future` (Переносить на другой день, action, parent schedule.main) в блоке `schedule`. Добавлены в пресеты: `branch_manager` — edit; `company_manager` — view/edit соответственно.
- **`src/http/crm.ts`**: `GET/PATCH /client-auto-labels` используют `settings.client_tags`; `POST /schedule/bookings/:id/move` требует `schedule.reschedule_future` при переносе на другой день.

### 25.11.2026 · task 96 · Новые права kassa.closings и settings.kassa_passwords
- `src/core/permissions.ts`: добавлены `kassa.closings` (просмотр раздела «Закрытия кассы» в Отчётах) и `settings.kassa_passwords` (управление паролями кассы в Настройках). Добавлены в пресеты нужных должностей.
- `SettingsPage.tsx`: раздел «Пароли кассы» (Section `'kassa-passwords'`, Icon Lock) в группе «money»; `KassaPasswordsSection` с настройкой паролей sales/full/master, статусом блокировки и кнопкой разблокировки.

### 19.11.2026 · f7d896f · task 70 — Профиль и Выйти в Настройках

- `permContext.tsx`: добавлен `display_name: string` в `PermContextValue` и дефолт `''` в `createContext`.
- `App.tsx`: `display_name` хранится в state RequireAuth, передаётся в `PermContext.Provider`.
- `SettingsPage.tsx`: новый раздел «Профиль» (Section `'profile'`, Icon User) в группе «Моё» — без `permKey`, виден всем. `ProfileSection`: аватар-кружок с инициалом, имя, роль, кнопка «Выйти из учётки» (красная, `showConfirm` + POST /api/logout + `postMessage({ type:'logout' })` → оболочка делает `/login`). Синонимы 'профиль' и 'выйти' → 'profile'.

### 16.11.2026 · (task 56-1) · фикс роли админа в Сотрудниках, защита position_id
- **permContext.tsx**: добавлен хук `useRole(): string` — возвращает `role` из `PermContext`; отделяет получение роли от проверки прав.
- **StaffPage.tsx**: `const { role } = usePerm()` → `const role = useRole()` — `isAdmin` теперь корректен; добавлен стейт `positionsLoaded`; `loadPositions` вызывается всегда при маунте (сервер сам 403 для не-adminов); убрана `isAdmin`-зависимость useEffect; загрузка guard (`role === '' → Загрузка…`); `saveProfile` не шлёт `position_id` пока должности не загружены; красное предупреждение «Должность не задана» показывается только когда `positionsLoaded` или `!form.position_id` — иначе «Загрузка…».

### 16.11.2026 · 0dd46e9 · должности, права по каждой вкладке и отчёту, особые действия
- **permissions.ts** переписан: `PERM_CATALOG` — 10 блоков (manager/agent/schedule/clients/funnel/kassa/kviz/measure/reports/settings), ключи формата `block.row`, строки-действия (kind='action'), `hasSeeAll`. `POSITION_PRESETS` — 7 должностей с полными наборами прав.
- **auth.ts**: `ExtendedSession` добавлены `branch_id`/`all_branches`. `getSessionWithPerms` разрешает права: admin→всё, custom_permissions=false→из app_position_permissions, true→из app_user_permissions. `requirePerm` теперь type predicate (`session is ExtendedSession`). `invalidatePositionCache` — сброс кэша всех пользователей должности.
- **index.ts**: `seedPositionPresets()` — при старте заполняет права должностей если пусто; `cleanLegacyPermKeys()` — удаляет старые ключи `tab:*`/`cashier:*`.
- **shell.ts**: вкладка «Настройки» видна не только admin, но и всем со `settings.*` правами.
- **shell-app.js**: `TAB_BLOCK`, `canTab()` — префиксный поиск по блоку вместо точного ключа.
- **staff.ts** переписан: CRUD должностей (`/api/positions/*`, admin-only), CRUD сотрудников с `requireStaffAccess` (settings.staff для не-админа, но с ограничениями: только свой филиал, не трогает админов, не шире своих прав). `fire` и `logout-all` бампят auth_version.
- **StaffPage.tsx** переписан: 2 вкладки Сотрудники|Должности, `PermTree` со 3-сегментным switcher (Нет/Просмотр/Изменение) и галочками-действиями, `PositionDetail` с preset-сбросом.
- **crm.ts** (Part 7): `clients.phone` — маска телефона в GET /clients для без-прав; `clients.documents` — маска ИИН в GET /clients/:id; `clients.delete` — DELETE /clients/:id (было requireAdmin); `kassa.sale` — POST /checkout; `kassa.shift` — POST+PATCH /shifts; `kassa.refunds` — POST /refund (было requireAdmin).
- **measure.ts** (Part 7): `measure.delete` — DELETE /measurements/:id (было без auth).

### 16.11.2026 · (task 55) · окно Сотрудники, права по блокам, версия входа, журнал
- **auth.ts**: `TokenPayload.v` (auth_version в токене); старые токены без `v` невалидны → все входы сбрасываются при деплое. `getSessionWithPerms` — 30 с кэш, проверяет auth_version в БД. `checkLoginRate`/`writeLoginLog` — DB-based rate limiter вместо in-memory Map. `requireAdmin` и `requireAuth` централизованы (убраны дубликаты из 9 файлов). `invalidateUserCache` — сброс кэша при смене пароля/увольнении.
- **permissions.ts**: `PERM_CATALOG` — справочник блоков и вкладок (единственный источник истины). `DEFAULT_MANAGER_PERMISSIONS` — дефолтные права для новых менеджеров.
- **staff.ts**: CRUD сотрудников (создание, профиль, пароль, права, увольнение, восстановление, удаление, logout-all). Журнал входов (последние 100). Копирование прав.
- **shell.ts**: вход пишет в `app_login_log`, обновляет `last_login_at`. `window.SW_PERMS` инжектируется в оболочку перед `shell-app.js`.
- **shell-app.js**: `canTab()` / `applyPermissions()` — скрывают кнопки вкладок, кнопки выбора и боковые кнопки по правам; восстановление вкладки после перезагрузки учитывает права.
- **StaffPage.tsx**: полное окно управления сотрудниками в SettingsPage (раздел «Сотрудники» первым в NAV). Список, карточка, дерево прав, журнал входов.
- **permContext.tsx**: React `PermContext`, `usePerm()`, `useSeeAll()`.

### до 28.10.2026 · 20f59e9 · личные логины + rate limiter
- Личные логины `app_users`, роли admin / manager, rate limiter в памяти сервера.

### до 28.10.2026 · 948e2f0 · Bearer для скриптолога
- Bearer-токен для iframe расширения (cookie в iframe расширения Chrome ненадёжны).

## Открытые баги
- **14.12.2026 — права v3 из таблицы не применяются** (Сергей под тестовым аккаунтом: БП «Видеть: Личное» видит всех; РКО/ПКО создаёт, проводит и удаляет любой; смену открыть нельзя при «Открыть и закрыть смену» = Создать/Филиал). Причины по коду и исправление — ТЗ 140.4.1 (`docs/tasks/140-4-1-access-apply-hotfix.md`).
- Деплой task 55 сбрасывает все активные сессии (токены без `v` невалидны) — ожидаемое поведение, предупредить сотрудников при деплое task 56.
- `kassa.bonus` — ключ в PERM_CATALOG есть, но оплата бонусами в checkout не реализована (бонусы — только balance-ops). Когда появится — добавить `requirePerm(kassa.bonus)` в `/kviz/api/crm/checkout`.

## Следующее
- **25.12.2026, 34 правки Сергея** (`docs/plan-2026-12-25-2-tz.md`), ТЗ собраны, порядок в `docs/QUEUE.md`: 232 (каталог прав дополняется всем, что проверяет код), 230 (сессии в Сейфе). Правило Сергея: «все новое функции нужно добавлять» в Структуру компании.
- **25.12.2026, список Сергея (7 пунктов), записано, ТЗ не собирать до «собирай».** п.6 подтверждение почты и сброс пароля письмом, убрать показ сохранённых паролей → ТЗ 224. План и вопросы: `docs/plan-2026-12-25-tz.md`.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 204 (вид профиля, ждёт скрин). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **Компоновка и вкладки профиля — отдельное ТЗ по скринам Сергея.** Текущий вид не менялся (task 186 ч.17 — только сервер, цвета, открытие). Когда Сергей пришлёт скрины — собирать ТЗ.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 197: п.1 и 36 «Мой профиль» по скринам Сергея, ждём скрины. Вкладки профиля по решению 22.12 тоже здесь; черновик хранения документов у треда 22.12.
  - ТЗ 193: п.26 клик по сотруднику онлайн открывает карточку.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - Ответы 22.12: вкладки профиля Профиль, Задачи, Календарь, Лента, Документы, Эффективность, Время, Отчёты (ТЗ 186).
  - п.15 «Мой профиль» ищет iframe.pane-frame вместо frame → ТЗ 179; вид по референсу templates/2/профиль.png → ТЗ 185.
  - Аудит профиля пишет by_name/data вместо actor/details → ТЗ 179.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - **Ответы Сергея 19.12:** профиль: сотрудник правит контакты/соцсети/о себе/фото, должность и город — руководитель/Разработчик, «в сети» пока открыта CRM (ТЗ 171).
  - п.11 профиль сотрудника: доп. телефоны, почта, соцсети, предпочтения, о себе, должность, город, отметки и благодарности из ленты, статус в сети, фото (и фото вместо значка профиля в шапке); связь «Команда» ↔ профиль; референс `templates/2/профиль.png` → ТЗ 171.
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 154: РКО/ПКО — каждое действие своим правом и охватом документа («Провести» сейчас без проверки охвата, finance.ts ~271); право «Менять пароли» у settings.staff_passwords — выдаёт только Разработчик, пароль Разработчика меняет только он сам.
  - Правило Сергея 16.12: всё, что можно ограничить правом, добавлять пунктом в права v3 в каждом ТЗ.
  - ТЗ 158: действие «Переносить на любой день» в schedule. ТЗ 167: мультифилиальность.
- **11.12.2026 — обсуждаем (ТЗ не собирать): как будет создаваться новый филиал.** Вопрос Сергея: создаю филиал в структуре с коротким названием → в Настройки → Филиал появляется в выпадающем списке и там настраиваю всё? Предложение Claude (ТЗ 143): да — один «мастер нового филиала»; запускается из Структуры («+ Узел → Филиал → Новый филиал») или из Настройки → Филиалы; спрашивает сокращение (Б3), название, город, адрес; создаёт филиал CRM, склады Б3_0090/0092/0097/0900, кассу, узлы Б3 в отделах, которые делятся по филиалам (ОП, ОКК, ОФ, СБ) со стандартными группами; остальное (ТОО/БИН, часы, пароли кассы, директор, бухгалтер) — в Настройки → Филиал с переключателем филиала сверху. Ответы Сергея 11.12: 1) узел нового филиала автоматически — пока только в ОП; 2) ТОО/БИН задаёт сам в Настройки → Филиал (у каждого филиала свои реквизиты); 3) при создании копировать абонементы, услуги, цены с выбранного филиала — да, потом у каждого филиала меняются отдельно. Подробно — crm-core.md (мультифилиальность, ТЗ 143).
- **11.12.2026 — найдено при проверке 140.2 (Сергей 11.12: «нужна кнопка удалить и добавление через выбор реального филиала» → ТЗ 140.2.2 собрано):** в «Структуре компании» нет удаления узла (только архив, только пустой), нет «Вернуть из архива»; форма создания узла не даёт выбрать филиал CRM → узел kind=branch не создаётся (check `branch_id not null`). Сергею выдан SQL удаления/пересоздания Б2.
- **10.12.2026 — баг 140 (dd0b648): `/api/departments/grid` 500.** Код (`staff.ts`, `auth.ts`) пишет/читает `app_position_departments.dept_code` и `app_user_departments.dept_code`, а в базе (SQL-140) — `department_id uuid`. Сетка и отделы сотрудника не сохраняются. Чинить код под базу (ТЗ 140.2). PermTree — Настройки → Сотрудники → «Должности» и карточка сотрудника (у Разработчика дерева нет).
- **10.12.2026 — предложение Сергея: доступы через дерево «Структура компании» (обсуждаем, ТЗ 140.2 после ответов).** Разработчик (admin) — единичный, в дереве не виден. CEO — вверху, единичный. Под ним руководители (фин. директор, РОМ, РОП, зам. директора), под ними отделы, в отделах подотделы (в ОП — филиалы; у филиала управляющий и сотрудники). Новому сотруднику просто назначаются узлы (несколько). Что видит и к чему доступ — Сергей настраивает на узлах. Предложение Claude: у узла два набора прав (руководитель / сотрудники); охват считается сам (сотрудник — своё, руководитель — весь свой узел и всё под ним); узел-филиал привязан к crm_branches; права нескольких узлов складываются; должность — только подпись; «Диетолог» → узел; личные права — исключение с подсветкой; экран «Проверка доступа». Ответы Сергея 10.12: 1) в филиалах заводим группы (Консультанты, Тренеры, Тех. персонал); 2) зам. директора — руководитель конкретных отделов (отдельного узла «Дирекция» нет); 3) ОКК, ОФ, СБ тоже делятся по филиалам. Важно (Сергей): даже самый нижний узел может видеть отдельные отчёты/разделы другого отдела (консультант — один отчёт из ОФ, но не все). Решение: права узла = полное дерево всех разделов системы, не только блоки своего отдела, вплоть до одного отчёта; у права уровень (Нет/Просмотр/Изменение) и охват данных («своё» / «узел» — данные филиалов узла; руководителю всегда «узел»); колонка Отчётов видна, если в ней открыт хоть один пункт; точечно одному человеку — личное исключение с подсветкой. Собрано ТЗ 140.2 по «собирай» 10.12 (docs/tasks/140-2-org-structure-access.md, SQL-140.2 выдан в чат).
- **09.12.2026 — решения Сергея (тред «Собрать полный список задач и ТЗ»), ТЗ не собирать до «собирай».**
  - **Настройки → Сотрудники перерабатываем.** Строка/карточка: ФИО, телефон, ИИН, пароль. Ответ Сергея 09.12: **видеть пароли может только Сергей (Разработчик)**; задавать — уполномоченное лицо (право); **сотрудник сам свой пароль не меняет**. Технически: для входа хэш bcrypt как сейчас + отдельная зашифрованная копия (AES-256-GCM, ключ в env Render) для просмотра разработчиком; старые пароли увидеть нельзя — появятся после следующей смены, галочка «Работает» (без неё вход запрещён, увольнять не обязательно), филиал(ы) или «все филиалы», отдел(ы) — может быть несколько, должность.
  - **Отделы (новое):** ОКК — контроля качества · ОР — ревизии · ОП — продаж · ОМ — маркетинга · ОТ — товароведения · ОФ — финансов · СБ — служба безопасности · ОВН — видеонаблюдения · ОРВ — разработки и внедрения.
  - **Должности (добавить):** CEO (директор, почти полный доступ), РОМ, РОП, финансовый директор, старший бухгалтер, бухгалтер, руководитель СБ, старший ревизор, системный администратор, тренер, ассистент, консультант, тех. персонал, call center, управляющий филиалом, маркетолог, товаровед, АХО, сотрудник компании (прочие). Текущие права должностей сохраняются.
  - **Сетка в Настройках:** какая должность к какому отделу относится (должность может быть в нескольких отделах), кто руководитель отдела.
  - **Учётка Сергея admin → «Разработчик»** (всё то же, только название) + руководитель ОРВ. Рабочую учётку Сергей заведёт сам.
  - **Доступы — через отдел + должность + филиал (принцип Битрикс / 1С 8):** РОП (руководитель ОП) видит продажи всех филиалов; управляющий филиалом (в ОП как руководитель филиала) — все продажи и операции только своего филиала; консультант (ОП) — только своё. Гибко, сразу рабочее.
  - Связано: мультифилиальность (crm-core.md), отчёты по отделам (reports.md 09.12), права на РКО/ПКО и возврат в минус.
- Переназначить существующих сотрудников (Вера, Назерке, Ангелина) на должность «Администратор зала» (hall_admin) через UI должностей.
- Проверить, что для hall_admin права propagate корректно (position_presets засеяны при деплое).
- Пересечения: `fin_staff` (Финансы → сотрудники для зарплаты), «Сопоставление FB» и `staff_name_map` в Контроле — потом связать с `app_users`.
- Привязка к филиалам при мультифилиальности (branch_id/all_branches уже в схеме, нужно проверять в запросах).
- При появлении оплаты бонусами в checkout — добавить `requirePerm(req, res, 'kassa.bonus', 'edit', session)` перед обработкой платежей.

### 11.12.2026 — Доступы v3 (обсуждаем; ТЗ 140.3 не собирать до «собирай»)
- Модель: Пункт × Действие × Охват. Действия: Видеть / Создавать / Изменять / Проводить / Удалять-отменять / Согласовывать + особые (возврат в минус, скидка, задним числом, отмена проведения, ручная смена этапа, печать, экспорт, суммы/себестоимость, телефон/ИИН, перенос, открыть/закрыть смену, импорт).
- Охват у каждого действия: Нет / Личное / Филиал / Город (crm_branches.city) / Сеть. «Проводить» не шире «Видеть».
- Касса: итог = права ∩ режим пароля (Видеть = видеть окно кассы).
- Структура: на узле один набор прав (без кнопок участники/руководитель), только пункты выбранного меню. Карточка сотрудника: права из структуры только чтение с источником + «Свои права» + «Откатить к структуре».
- Перенос: view→Видеть; edit→Создать+Изменить+Провести; own→Личное; unit→Филиал; *_approve→Согласовывать.
- Полное видение и 6 вопросов: docs/reference/access-model-v3.md. Ждём ответов Сергея.
- 11.12 ответы: руководитель = поле «Руководитель» во вкладке «Основное» узла (ниже — подчинённые, выше — руководство, отдельных вкладок нет); наследования вниз нет, новый узел копирует права родителя/шаблона; «Личное» у руководителя = своё + всё поддерево; шаблоны простые; Город — справочник; свои права сужают и расширяют. Подробно — docs/reference/access-model-v3.md «Решения 11.12».
- 11.12 собрано **ТЗ 140.3** (docs/tasks/140-3-access-v3-actions-scopes.md) + SQL-140.3 (выдан в чат: app_org_unit_access, app_user_access, app_access_templates*, crm_cities + crm_branches.city_id, колонки *_user_id для «Личного», перенос прав 140.2).
- 11.12 после проверки 140.3: ответы Сергея на 15 вопросов (режимы кассы, отмена через БП, «Статус» вместо «Утвердить», действия абонементов, ответственный в воронке, без маски, без «Суммы» в отчётах, шаблоны 9 должностей, доступы до переезда). Части 6–7 ТЗ 140.3 в код не попали. Подробно — docs/reference/access-model-v3.md «после проверки». Фикс 140.3.1 — по «собирай».
- 11.12 уточнения: отмена только через БП; «Разрешить в минус» у уполномоченного; маску/ИИН не трогаем; «Изменить остаток смены» убрать, «Сменить кассира» → действие отчёта продаж (ждёт ответа). Справочник пунктов — access-model-v3.md.
- 11.12 собрано **ТЗ 140.3.1** (docs/tasks/140-3-1-access-v3-apply-fixes.md) + SQL-140.3.1 (новые действия status/freeze/extend/transfer/make_main/cashier, перенос bp approve+stage→status и др.). «Сменить кассира» → reports.sales cashier (Сергей: «Выдавай»).
- 11.12 140.3.1 сделан (74640c2). Сергей не нашёл «провести продажу/возврат» — в таблице прав видны только общие заголовки ACTION_SHORT, подписи каталога не показываются → хотфикс **140.3.2** (docs/tasks/140-3-2-…).
- 11.12 вечер: Сергей — «ещё гибче: Видеть у каждого модуля, вкладки, подвкладки + права на каждый этап». Расписан документ «Доступы v4» (Claude Doc https://claude.ai/artifact/R6H7qFviWxp78H8MmQmgi5): 4 уровня Видеть (модуль → вкладка → блок карточки → чувствительное поле), этапы БП/воронок/склада: Видеть этап / Переводить в этап / Работать в этапе. Сергей правит документ и вернёт; ТЗ не собирать.
- 11.12 баг: новые сотрудники в структуре видят только «Настройки» (perms из app_org_unit_permissions, v3 только в access; canTab/usePerm читают perms) → хотфикс **140.3.3**.
- 11.12 собрано **ТЗ 140.4** (особые действия → пункты, 9 общих колонок, этапы БП пунктами, проверки в bp/finance/sklad, охваты) + SQL-140.4 (только добавляет, бэкап bak140_4_*, таблицы access_map_140_4/bp_stage_map_140_4) и SQL-140.4-B (очистка после проверки). Права на этапы воронок — после переезда.
