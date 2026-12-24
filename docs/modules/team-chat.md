# Модуль: Чат сотрудников

Чат в claude.ai: «Разложить список правок 23.12 по ТЗ» · Файл: `docs/modules/team-chat.md`

## Назначение
Внутренний мессенджер сотрудников. С чатами клиентов (`chats.md`, `aggregator.md`) не смешивать.

## Где код
- **Сервер:** `src/http/teamChat.ts` — все API-маршруты `/kviz/api/team-chat/*`, экспортирует `mountTeamChatRoutes(app)` и `getTeamChatInfo(userId)`.
- **Оболочка:** `public/shell-app.js` — переменная `teamChatUnreadCount`, обработка в `pollBadges()`/`updateBadges()`, кнопка `rail-btn-team-chat`, пункт в `DRAWER_EXTRAS`.
- **React:** `kviz/client/src/pages/crm/TeamChatWindow.tsx` — полнооконный оверлей, открывается через `sw-chat-open` postMessage.
- **App.tsx:** lazy-import `TeamChatWindow`, обработчик `sw-chat-open` → `setTeamChatOpen(true)`.
- **Права:** `src/core/permissions.ts` — блок `team_chat` с `team_chat.main/create/edit`; все 24 пресета получают `v('team_chat.main')`.
- **Badges:** `src/http/kviz.ts` — `/kviz/api/badges` возвращает `team_chat_unread` и `team_chat_available`.

## Таблицы
- `team_chats` — чаты (kind: dm/group/channel/notes)
- `team_chat_members` — участники (role: owner/admin/member, is_pinned, last_read_at)
- `team_messages` — сообщения (kind: text/image/file/voice/system; soft-delete)
- Bucket: `team-chat` (Supabase Storage, закрытый) — файлы через подписанные URL (600с)

**SQL-199 выполняет Сергей вручную.** Без него кнопка скрыта (`team_chat_available: false` в `/kviz/api/badges`).

## Ключевые решения
- Кнопка чата последняя в `#rail`; скрыта пока SQL-199 не выполнен.
- Окно — 95%vw × 95%vh, `position:fixed` внутри React-iframe (не оболочки). Слева: `clamp(280px, 30%, 360px)` список; справа: переписка.
- Мобильный (≤640): список и переписка — отдельные экраны (mobileView state), переключение кнопкой «←».
- SSE: оболочка слушает SSE `/kviz/api/live` и пересылает `{type:'live', topic:'team-chat'}` во все iframe; TeamChatWindow ловит `window.addEventListener('message', ...)`.
- DM — один на пару; Notes — один на пользователя; при дубликате сервер возвращает `{existing: true}`.
- Мягкое удаление: `is_deleted: true, body: null` (текст сохраняется в DB, отображается «Сообщение удалено»).
- Файлы: `multer` memoryStorage + Supabase bucket `team-chat`; опасные MIME заблокированы; скачивание через подписанные URL.
- Голосовые: `MediaRecorder` в браузере (до 3 мин), аудио `audio/webm`, прослушать перед отправкой.
- Права v3: `team_chat.main` (view = пользоваться), `team_chat.create` (edit = группы), `team_chat.edit` (edit = каналы).

## Мобильная версия
- На телефоне (≤640): список и переписка отдельными экранами (`mobileView: 'list'|'chat'`).
- Инпут `font-size:16px` предотвращает автозум iOS.

## Сделано
### 24.12.2026 · task 206 · чат всем сотрудникам, настройки, «Написать», идеи-попап
- **`src/core/permissions.ts`:** `team_chat.edit` → `team_chat.channel`; `team_chat.main` убран из обязательных проверок; в ACCESS_CATALOG добавлены `shell.important`, `shell.summary`, `team_chat.create`, `team_chat.channel`; LEGACY_TO_V3 обновлён.
- **`src/http/teamChat.ts`:** убраны `team_chat.main` gates с GET/POST `/chats` — чат доступен всем авторизованным; `checkSql199` теперь кэширует только успех; добавлен `checkSql206()`; `syncAudienceMembers()`; GET/PATCH `/chats/:id/settings` эндпоинты (имя + audience + members); PATCH `/chats/:id/members/:userId/role`.
- **`public/shell-app.js`:** `window.openIdeasPopup()` — оверлей 95% с iframe `/kviz/crm/ideas`; кнопка «Идеи» и пункт в drawer подключены; кнопка «Написать» в карточке сотрудника шлёт `{type:'sw-chat-open', partner_id}` в активный iframe; клик по bell-уведомлению с `link=ideas` открывает попап.
- **`kviz/client/src/App.tsx`:** `teamChatPartnerId` state, `sw-chat-open` читает `partner_id`, передаёт в `TeamChatWindow`.
- **`kviz/client/src/pages/crm/TeamChatWindow.tsx`:** `initialPartnerId` проп — на открытии автоматически создаёт/открывает DM; кнопка ⚙ для owner/admin в топбаре; `SettingsPanel` (имя, audience из SQL-206, detect через `data.sql206`).
- **`kviz/client/src/tips/tips.ts`:** 4 новых подсказки: `team-chat.settings-btn`, `team-chat.settings`, `team-chat.audience`, `settings.plan-delete`.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`:** Tip вокруг кнопки «Удалить» абонемента.

### 24.12.2026 · task 199.1 · имена в списке чатов, проверка ошибок
- **`src/http/teamChat.ts`** — `GET /chats`: убрана фильтрация `is_fired` (колонки нет) → теперь загружаются ВСЕ сотрудники для карты имён, имена в DM и последних сообщениях заполняются корректно. `GET /users`: убрана фильтрация `fired_at` (колонки нет), оставлено `is_active = true`. `POST /chats`: insert участников проверяет ошибку — если упал, делает `DELETE team_chats` и возвращает понятный текст; удалён мёртвый код с `Promise.resolve(supabase...)`. `GET /chats/:id`: добавлена проверка ошибок при загрузке чата и участников. `POST /chats/:id/members`: сырой `error.message` → русский текст.

### 24.12.2026 · (коммит) · task 199: чат сотрудников, этап 1
- **Права:** блок `team_chat` в `permissions.ts`; всем 24 пресетам добавлен `v('team_chat.main')`.
- **Сервер (`teamChat.ts`):** 10 эндпоинтов — чаты (CRUD), участники (добавить/удалить/передать), сообщения (список/отправить/редактировать/удалить/закрепить), прочитать, печатать, загрузить файл, URL файла. Эндпоинт `/users` — список активных сотрудников. Guard `checkSql199()`.
- **Badges (`kviz.ts`):** `team_chat_unread` + `team_chat_available`; импорт переименован `getTeamChatInfo`.
- **Оболочка (`shell-app.js`):** `teamChatUnreadCount`, обновление в `pollBadges`/`updateBadges`; кнопка `rail-btn-team-chat`; пункт `drawer-chat-extra`; тема `team-chat` в SSE-обработчике.
- **React (`TeamChatWindow.tsx`):** оверлей 95%vw×95%vh; список чатов (поиск, закреп, непрочитанные, иконки по виду); окно переписки с пагинацией; отправка текста; редактирование/удаление/закрепление сообщений; ответ с цитатой; медиа (фото/файл/аудио) через `SignedMedia`; лайтбокс; голосовое через `MediaRecorder`; модал создания чата; панель участников; SSE live-обновление; индикатор «печатает…»; мобильный вид.
- **Tips:** 7 подсказок в `tips.ts`: create, dm, group, channel, notes, pin-chat, voice.

### 24.12.2026 · task 215 · Telegram-стиль, userId fix, файловый баг, безопасность

**`kviz/client/src/lib/currentUser.ts`** (новый) — модульный store `setCurrentUser(id)` / `getCurrentUser()` для передачи userId в компоненты вне PermContext.

**`kviz/client/src/App.tsx`** — после успешного `checkAuth` вызывается `setCurrentUser(d.id)`, чтобы `TeamChatWindow` (смонтирован вне `PermContext.Provider`) знал текущего пользователя.

**`kviz/client/src/pages/crm/TeamChatWindow.tsx`**:
- `userId`: `const userId = ctxUserId || getCurrentUser()` — фикс «все сообщения слева» для окна вне PermContext.
- Файловый баг: `filePath.split('/').map(encodeURIComponent).join('/')` вместо `encodeURIComponent(filePath)` — маршрут Express `/files/*` теперь правильно совпадает.
- Telegram-стиль: своё сообщение справа + `var(--accent)` фон, чужое слева + нейтральный; `border-radius` с хвостиком; имя отправителя только в группах/каналах; группировка подряд идущих сообщений; `ChatAvatar` с инициалами/цветом (хеш из имени) вместо эмодзи.
- Строка ввода: скруглённый `borderRadius:20` textarea; скрепка и микрофон — SVG Lucide; круглая кнопка отправки; микрофон скрыт при наличии текста.
- Список чатов: `ChatAvatar` вместо `chatIcon()`.
- Фон сообщений: `var(--surface-muted, var(--surface))`.

**`src/http/teamChat.ts`** — проверка `filePath.startsWith(req.params.id + '/')` предотвращает доступ к файлам чужих чатов по подписанному URL.

## Открытые баги
Найдены чтением кода 24.12.2026 (9402f17), исправляет ТЗ 222:
- На компьютере нет шапки чата: участники, настройки, закрепить и выйти видны только на телефоне (mobileView).
- Цитата ответа, закреплённые и галочки прочтения не показываются; «Переслать» копирует текст в поле.
- Любое событие перезагружает список и последние 50 сообщений, подгруженная история пропадает; входящее в открытый чат остаётся непрочитанным.
- syncAudienceMembers читает app_users.unit_id (в коде больше нигде нет), ошибку не проверяет и удаляет участников по отделу.
- Админ группы видит «Удалить» у чужих, сервер отвечает 403; при удалении текст стирается в базе.

## Следующее
- ТЗ 222 (`docs/tasks/222-team-chat-telegram.md`): окно, реалтайм, сообщения, меню, группы и каналы. Перед ним SQL-222.
- ТЗ 222.1: опросы, темы, комментарии, отложенные, статистика.
- Образец вида: `docs/reference/maket-team-chat/index.html`.
- Не берём: звонки и трансляции (отдельная большая работа), геолокация, контакты, QR, «пожаловаться», блокировка сотрудника (в личные могут писать все).
