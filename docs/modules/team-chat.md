# Модуль: Чат сотрудников

Чат в claude.ai: «Разложить список правок 23.12 по ТЗ» · Файл: `docs/modules/team-chat.md`

## Назначение
Внутренний мессенджер сотрудников. С чатами клиентов (`chats.md`, `aggregator.md`) не смешивать.

## Где код
- **Сервер:** `src/http/teamChat.ts` — все API-маршруты `/kviz/api/team-chat/*`, экспортирует `mountTeamChatRoutes(app)` и `getTeamChatInfo(userId)`.
- **Оболочка:** `public/shell-app.js` — переменная `teamChatUnreadCount`, обработка в `pollBadges()`/`updateBadges()`, кнопка `rail-btn-team-chat`, пункт в `DRAWER_EXTRAS`; iframe `/kviz/team-chat` создаётся один раз при монтировании и скрывается при закрытии.
- **React (главный компонент):** `kviz/client/src/pages/crm/TeamChatWindow.tsx` — ре-экспорт из `team-chat/index.tsx`.
- **React (разбито по файлам):** `kviz/client/src/pages/crm/team-chat/`
  - `index.tsx` — 3-колоночный layout (420px список + flex переписка + 290px info), логика открытия/закрытия.
  - `useTeamChat.ts` — весь state: чаты, сообщения, отправка, реакции, загрузка файлов, live-события.
  - `ChatList.tsx` — список чатов с поиском, вкладками, контекстным меню (закрепить, заглушить, архив, очистить историю, покинуть/удалить).
  - `Conversation.tsx` — лента сообщений (точечный фон, дата-разделители, до 800px ширина).
  - `MessageBubble.tsx` — пузырь сообщения с контекстным меню, реакциями, поддержкой касания.
  - `Composer.tsx` — поле ввода (до 7 строк), вложения, голосовое, ответ/редактирование.
  - `InfoPanel.tsx` — панель информации с вкладками Медиа/Файлы/Голосовые/Ссылки, настроечные и навигационные tc-st строки.
  - `ChatSettings.tsx` — `CreateChatModal`, `MembersPanel`, `SettingsPanel` (полностью на `tc-*` классах).
  - `ForwardModal.tsx` — модальное окно выбора чата для пересылки сообщения.
  - `helpers.ts` — типы (ChatItem, Message, Member), `apiFetch`, `fmtTime`, `nameToColor`, `getSignedUrl`.
  - `ui.tsx` — `ChatAvatar`, `SignedMedia`.
- **App.tsx:** lazy-import `TeamChatWindow`, обработчик `sw-chat-open` → `setTeamChatOpen(true)`.
- **Права:** `src/core/permissions.ts` — блок `team_chat` с `team_chat.main/create/channel`; все 24 пресета получают `v('team_chat.main')`.
- **Badges:** `src/http/kviz.ts` — `/kviz/api/badges` возвращает `team_chat_unread` и `team_chat_available`.

## Таблицы
- `team_chats` — чаты (kind: dm/group/channel/notes; audience/audience_unit_ids из SQL-206; is_archived)
- `team_chat_members` — участники (role: owner/admin/member; is_pinned, is_muted, muted_until, is_archived, is_hidden, cleared_id, marked_unread; last_read_id/last_read_at из SQL-222; via: manual/audience)
- `team_messages` — сообщения (kind: text/image/file/voice/system; soft-delete: is_deleted=true, body в DB; client_key из SQL-222)
- `team_message_reactions` — реакции (message_id, user_id, emoji) — SQL-222
- `team_message_hidden` — «Удалить у себя» (message_id, user_id) — SQL-222
- `team_user_status` — статус сотрудника (user_id, status_text ≤80, until_at) — SQL-222
- Bucket: `team-chat` (Supabase Storage, закрытый) — файлы через подписанные URL (600с)

**SQL-199 выполняет Сергей вручную.** Без него кнопка скрыта (`team_chat_available: false` в `/kviz/api/badges`). SQL-206 — audience на чатах. SQL-222 — client_key, реакции, скрытые сообщения, статусы, last_read_id.

## Ключевые решения
- Кнопка чата последняя в `#rail`; скрыта пока SQL-199 не выполнен.
- Окно — `min(1640px,86vw) × 94%`, `position:fixed`, `border-radius:18`, zIndex 9201. Три колонки: 420px список | flex переписка | 290px info (overlay <1180px, колонка ≥1180px); на 1180–1300px список 320px.
- Мобильный (≤640): список и переписка — отдельные экраны (mobileView state), переключение кнопкой «←».
- **Persistent iframe**: оболочка создаёт `/kviz/team-chat` iframe один раз (как ideas popup); закрытие = `display:none`, место/черновик/прокрутка сохраняются.
- SSE: оболочка слушает SSE `/kviz/api/live` и пересылает `{type:'live', topic:'team-chat', data:{...}}` в team-chat iframe; клиент обновляет только одно сообщение или строку чата, не делает полный рефреш.
- DM — один на пару; Notes — один на пользователя; при дубликате сервер возвращает `{existing: true}`. Notes создаются автоматически при первом открытии через `useTeamChat.loadChats`.
- **Мягкое удаление**: `is_deleted: true`, body **сохраняется** в DB, сервер не отдаёт его клиентам; отображается «Сообщение удалено». «Удалить у себя» — вставляет запись в `team_message_hidden`.
- Файлы: `multer` memoryStorage + Supabase bucket `team-chat`; опасные расширения/MIME заблокированы; path = `{chatId}/{userId}/{ts}.{ext}`, сервер проверяет `filePath.startsWith(chatId + '/')`.
- Голосовые: `MediaRecorder` в браузере (до 3 мин), аудио `audio/webm`, прослушать перед отправкой.
- **Лимит**: 20 сообщений за 10 с на пользователя (in-memory Map); reply_to проверяется — должно принадлежать тому же чату.
- Права v3: `team_chat.main` (view = пользоваться), `team_chat.create` (edit = группы), `team_chat.channel` (edit = каналы).
- Своё сообщение справа — мягкий бирюзовый `color-mix(in srgb, var(--accent) 22%, var(--surface))`, чужое слева — `var(--surface)` с рамкой; border-radius с «хвостиком».
- Заглушённые чаты: иконка 🔇 в строке, счётчик непрочитанных серый.

## Мобильная версия
- На телефоне (≤640): список и переписка отдельными экранами (`mobileView: 'list'|'chat'`).
- Инпут `font-size:16px` предотвращает автозум iOS.

## Сделано

### 26.12.2026 · d29bccc + 060fbc8 · task 230.5 · Хотфикс: TDZ краш, tsc строже, UI мелочи

**Ч.1 (краш):** `index.tsx` — `const { userId, chats, … } = tc` перенесена сразу после `useTeamChat()` перед всеми `useState`/`useEffect`. В старом коде dependency array `[selectedId]` ссылался на переменную до её объявления (TDZ → «Cannot access before initialization»).

**Ч.2 (tsc):** `scripts/check-client-names.js` — добавлены коды TS2448/2449/2454 в фатальные, чтобы build падал на «use before init».

**Ч.3 (UI):** DM-шапка показывает «в сети» / «был в HH:MM» (`presenceText`); useEffect загрузки участников теперь работает и для DM (убран ранний выход `kind==='dm'`), `chatMembers` хранит `last_seen_at`. Кнопка звука скрыта на ≤700px (`tc-mute`). CSS: `.tc-btn/.tc-chip/.tc-urow` подняты до `.tc .tc-*` (фикс перекрытия `.tc button` reset); вкладки InfoPanel `font-size:12px` — 4 таба влезают в 290px. `ChatSettings.tsx` `CreateChatModal`: вид выбора типа сменён с чипов (`tc-chip`) на `tc-tabs`.

### 26.12.2026 · c4bbd6b+023ccb6+43ace38+56ab707 · task 230.4 · Финализация чата: поломки, пересылка, галочки, вид, размер окна

**Ч.1 (поломки):** `index.tsx` — исправлены `display:flex` на `.tc-ch`, `zIndex` меню, `msgsError`/retry, `chat_id` в событиях файловых сообщений, счётчики вкладок, крестик закрытия, видимость `markRead`, ошибки в `sendMessage`/`delete`/`pin`/`react`, аватар в шапке, аватар только в группах.

**Ч.2 (кнопки, пересылка, маршрут):** `InfoPanel.tsx` — кнопки Звук/Профиль/Задача/Добавить/Ссылка. Новый `ForwardModal.tsx` — модальное окно выбора чата для пересылки. Маршрут `/team-chat/join/:token` в `App.tsx`. Проп `initialChatId` для открытия конкретного чата. Архив в списке чатов. «Переслано от» в пузыре сообщения.

**Ч.3 (галочки, закреп, поиск, упоминания):** Галочки прочтения (✓/✓✓) на своих сообщениях из `readers[]`. «Кто прочитал» — боковая панель с аватарами читателей. Поиск по тексту (`/chats/:id/search?q=`) с навигацией around. `EmojiPicker`. Автодополнение `@` участников в `Composer`. Черновик сообщения в `useTeamChat`. Двойной клик → ответить.

**Ч.4+4А (вид, стили, размер окна):** `ChatSettings.tsx` полностью переписан на `tc-*` (`tc-mbox/tc-mhead/tc-mbody/tc-chip/tc-inp/tc-btn/tc-urow`); `CreateChatModal` фильтрует себя из DM-списка (`userId` проп). `InfoPanel.tsx` — вкладка «Ссылки» (`GET /chats/:id/search?q=http`), настроечные tc-st строки (кто видит/пишет/реакции/темы), навигационные строки Участники/Отложенные/Настройки перенесены из шапки. Шапка `index.tsx`: кнопка Звук (mute toggle), иконки группы/канала внутри `<b>`, три кнопки (Участники/Отложенные/Настройки) убраны из header. `team-chat.css`: классы `tc-ov/tc-ovh/tc-mw/tc-mbox/tc-mhead/tc-mbody/tc-chip/tc-inp/tc-btn/tc-urow`, `flex-shrink:0` у вкладок, `display:flex` у `tc-ch b`. Окно: `min(1640px,86vw)×94%`; колонки `420px | flex | 290px`; переписка без `max-width`. `ui.tsx` файлы → `.tc-file` карточки с расширением.

### 26.12.2026 · task 230.2 · Полный рефактор UI на tc-* классы

**CSS:** `team-chat.css` скопирован из макета в `kviz/client/src/pages/crm/team-chat/team-chat.css`, импортируется в `index.tsx`. Корень `.tc.tc-win` — grid 320px | flex | 300px; переменные `--panel/--ink/--pri/--mine` и т.д. Нет `var(--accent)` и hex в компонентах чата.

**Компоненты переписаны полностью:**
- `index.tsx` — `<div className="tc tc-win {modifiers}">`, `<aside className="tc-list">`, `<main className="tc-conv">`, `<InfoPanel>` как 3-я колонка `<aside className="tc-info">` (убраны backdrop и X-кнопка — оболочка рисует фон). Убраны emoji-кнопки ⏰⚙👥 — заменены SVG-иконками без `Tip`.
- `ChatList.tsx` — `tc-lh/tc-find/tc-tabs/tc-rows/tc-row`. Превью без emoji. `<CtxMenu className="tc tc-menu">`.
- `Conversation.tsx` — группировка сообщений (tc-f/tc-l): один отправитель ≤10 мин = группа; дата-разделители `tc-day`; `tc-new` — «Новые сообщения» при пересечении `last_read_id`. Скелетон `tc-skel-msg`.
- `MessageBubble.tsx` — `tc-m/tc-me/tc-f/tc-l/tc-b/tc-who/tc-tx/tc-mt/tc-rx/tc-q`. Получил новые пропсы `isFirst`/`isLast`. Меню через `createPortal` → `<div className="tc tc-menu">`.
- `Composer.tsx` — `tc-comp/tc-rep/tc-in`. Кнопка прикрепить открывает portal-меню `ClipMenu` (файл, опрос, без звука, отложить). Кнопка справа = отправить/галочка/микрофон — зависит от состояния.
- `InfoPanel.tsx` — `tc-ih/tc-prof/tc-act/tc-sep/tc-tabs/tc-media/tc-pr/tc-st`. Участники — список (не вкладка). Присутствие через `isOnlineAt`/`presenceText` из `helpers.ts`. Кнопка «Покинуть» снизу.
- `TopicsBar.tsx` — `tc-top`, кнопки с `tc-on`, без `Tip`.
- `ui.tsx` → `ChatAvatar` принимает `className="tc-av"` → рендерит `<span>` с минимальными inline-стилями.
- `CtxMenu.tsx` → новый prop `className` → portal с этим className, items как `<button className="tc-i">`.

**helpers.ts:** `fmtTime/fmtMsgTime/fmtDate` обновлены; добавлены `isOnlineAt/presenceText`; `Member.last_seen_at`.

**useTeamChat.ts:** `showInfo` инициализируется из `window.innerWidth > 1180`.

**Оболочка (`public/shell-app.js`):** backdrop `rgba(0,0,0,.45)` + iframe 96%×96% с `border-radius:18px`; на мобильном ≤700px — полный экран. Убрана shell X-кнопка.

**Сервер (`src/http/teamChat.ts`):** GET /chats/:id — к участникам добавляется `last_seen_at` из `app_sessions` (отдельный запрос без join, берётся последняя сессия для каждого).

**src/core/presence.ts:** добавлены `isOnlineAt`/`presenceText` (для серверного использования в будущем; клиент использует копии из `helpers.ts`).

### 26.12.2026 · task 230.1 · DTO-слой, live-события, реакции, пагинация по id

**DTO-слой (`src/http/teamChatDto.ts`, новый):** чистые функции `toChatItem(row, userMap)` и `toMessage(row, userMap, reactionsMap)`, типы `ChatItem`, `Message`, `UserInfo`, `ChatAction`. Сервер теперь возвращает поля в точности такие, какие ждёт клиент: `id/display_name/last_message` вместо `chat_id/name/last_body`.

**Сервер (`src/http/teamChat.ts`):**
- GET /chats: убран 100-строчный fallback; используется RPC `team_chat_list`; `loadUserMap(userIds)` строит карту `display_name + photo_url`; ответ — `toChatItem()` для каждого чата.
- GET /messages: id-пагинация (`lt('id', Number(before))`), загрузка реакций из `team_message_reactions`, `toMessage()` для каждого сообщения.
- POST /messages: `canWriteMsg` check, лимит 8000 символов, `emitChat(id, 'message', ...)`.
- PATCH /messages: `emitChat(id, 'edited', ...)`.
- DELETE /messages: `emitChat(id, 'deleted', ...)`.
- POST /pin: `canPinMsg` check, `emitChat(id, 'pinned', ...)`.
- POST /reactions: `emitChat(id, 'reaction', ...)`.
- POST /read: принимает `last_read_id`, обновляет `last_read_id` у члена, `emitChat(id, 'read', ...)`.
- PATCH /settings: merge (не replace) настроек; `audience_unit_ids=[]` вместо null.
- Новые маршруты: POST /forward, GET /messages/:msgId/readers, GET /chats/:id/search.
- `emitChat()` — центральный async-хелпер: получает участников, шлёт `emitLive`.

**Логика (`src/http/teamChatLogic.ts`):** `canWriteMsg(role, settings)`, `canPinMsg(role, kind, settings)` + тесты в `teamChatLogic.test.ts`.

**Клиент (`kviz/client/src/pages/crm/team-chat/`):**
- `helpers.ts`: `ChatItem` и `Message` полностью переписаны под DTO (id:number, reply_to:number, reactions с names[]).
- `useTeamChat.ts`: `selectedIdRef` для fix stale closure; `markRead` шлёт `last_read_id`; event handler по новым именам (`edited`/`deleted`/`pinned`/`reaction`/`read`); `deleteMessage`/`reactToMessage` принимают `number`.
- `MessageBubble.tsx`, `PollCard.tsx`: типы подписей под `number` (msgId, messageId).

**Оболочка (`public/shell-app.js`):** `showTeamChatNotif(chatId, senderName, body)` — карточка внизу-справа на 5с; SSE-обработчик показывает уведомление для новых непустых сообщений когда окно чата скрыто.

### 25.12.2026 · task 230 · исправлен ReferenceError loadChats, ErrorBoundary

- `kviz/client/src/pages/crm/team-chat/index.tsx`: `loadChats` добавлен в деструктуризацию из `useTeamChat` — до этого переменная использовалась в `onReload={loadChats}` (строка ~91) без объявления, что вызывало ReferenceError при открытии чата.
- `kviz/client/src/App.tsx`: маршрут `/team-chat` обёрнут в `<ErrorBoundary name="team-chat">` (остальные маршруты уже были обёрнуты).

### 25.12.2026 · 87f7113 · task 222.1: опросы, темы, комментарии, отложенные, статистика

**Сервер (`src/http/teamChat.ts`):**
- Добавлен `checkSql2221()` — guard для новых таблиц. Добавлен `runScheduledTeamChat()` — экспортируется в `src/core/scheduler.ts`, запускается раз в минуту, захват атомарным UPDATE waiting→sending по `client_key=id`, возврат зависших >5 мин.
- GET /messages: фильтр `comment_of IS NULL`, параметр `topic_id`, обогащение poll-сообщений данными из `team_polls`/`team_poll_votes`, счётчик `comment_count` для постов канала.
- POST /messages: принимает `topic_id`, `is_silent`; проверяет закрытую тему через `canSendInTopic()`.
- **Опросы:** POST/GET /polls, POST /polls/:id/vote, DELETE /polls/:id/vote, POST /polls/:id/close, GET /polls/:id/voters/:optionNo.
- **Темы:** GET/POST/PATCH/DELETE /chats/:id/topics.
- **Комментарии:** GET/POST /messages/:id/comments.
- **Отложенные:** GET/POST/PATCH/DELETE /chats/:id/scheduled.
- **Статистика:** GET /chats/:id/stats (кол-во прочитавших каждый пост). POST /messages/:id/remind (throttle: раз в сутки на пост).
- **Приглашения:** POST /chats/:id/invite (токен в settings.invite_token), GET /join/:token (вступить если settings.open).
- **Экспорт:** POST /chats/:id/export (HTML без вложений, audit log через `core/audit`).

**Чистая логика (`src/http/teamChatLogic.ts`):** `applyPollAnonymity`, `canSendInTopic`, `isMainFeedMessage` — тесты в `teamChatLogic.test.ts`.

**Клиент:**
- `helpers.ts`: типы `Poll`, `PollVoteCount`, `Topic`, `ScheduledMsg`; поля `poll?`, `comment_of?`, `topic_id?`, `comment_count?`, `is_silent?` в `Message`.
- `useTeamChat.ts`: `topics[]`, `selectedTopic`, `loadTopics`, topic-aware `loadMessages` (читает топик из ref), `sendMessage` принимает `{ isSilent? }` и пишет `topic_id` из `selectedTopic`.
- `PollCard.tsx`: рендер опроса — варианты до голоса, проценты/полоски после, клик=голосование/отмена, кнопка «Завершить», список проголосовавших (не анонимный).
- `TopicsBar.tsx`: горизонтальная полоса тем «Все темы» + пиллюли; 🔒 для закрытых.
- `CommentThread.tsx`: боковая панель ветки комментариев — оригинальный пост вверху, список комментариев, composer внизу.
- `ScheduledList.tsx` + `SchedulePicker`: попап отложенных («Сейчас»/«Отменить»), модальный пикер datetime-local.
- `CreatePoll.tsx`: модальное окно создания опроса (вопрос, варианты до 12, is_multiple, is_anonymous).
- `Composer.tsx`: split-кнопка отправки (▾ → «Без звука»/«Отложить»), кнопка 📊 для создания опроса.
- `MessageBubble.tsx`: рендер `<PollCard>`, кнопка «💬 Комментарии» для постов канала, «Напомнить непрочитавшим» в меню.
- `Conversation.tsx`: `TopicsBar` над лентой, props `onComment`, `onPollChanged`, `onRemind`.
- `InfoPanel.tsx`: вкладка «Статистика» для владельца/администратора канала — прочитавшие/всего, кнопка «Напомнить».
- `ChatSettings.tsx` (`SettingsPanel`): toggles `open`/`topics`/`comments` (sql222), управление темами (список, создать/закрыть/удалить).
- `index.tsx`: состояния `commentPost`, `showScheduled`, `scheduledPayload`, `showCreatePoll`; ⏰ кнопка в шапке; правая колонка — CommentThread или InfoPanel.
- `tips.ts`: 10 новых подсказок для опросов, тем, комментариев, отложенных, статистики.

### 25.12.2026 · 79e32b7 · task 222 ч.6-7: меню чата, заметки, InfoPanel с вкладками
- **ChatList.tsx**: контекстное меню — «Без звука» (1ч/8ч/до завтра/навсегда), «Включить звук», «В архив», «Очистить историю у себя», «Удалить чат у себя» (DM/заметки), «Отметить прочитанным/непрочитанным». 🔇 перед именем и серый счётчик у заглушённых.
- **Сервер PATCH /chats/:id**: поля `muted_until` (ISO timestamp), `is_hidden`, `clear_history` (находит max message id и устанавливает `cleared_id`).
- **Автоматические Заметки**: `useTeamChat.loadChats` создаёт notes-чат если у пользователя нет ни одного.
- **InfoPanel.tsx**: вкладки Участники (группа/канал) / Медиа / Файлы / Голосовые; статус партнёра в DM; статус участников группы из `team_user_status`.
- **GET /chats/:id/media**: новый эндпоинт, параметр `kind=image|file|voice`, возвращает 50 последних с именем отправителя.
- **GET /chats/:id members**: поле `status_text` из `team_user_status`.
- **Безопасность (ч.9)**: лимит 20 сообщений/10с на пользователя (in-memory); проверка reply_to — должно быть в том же чате.

### 25.12.2026 · a7b88cc · task 222 ч.4-5: переработка UI, компоновка, контекстное меню
- Файл `TeamChatWindow.tsx` (1200 строк) разбит на 8 файлов в `team-chat/`.
- 3-колоночный layout: 320px список + flex переписка + 300px info panel (overlay/column по ширине).
- Окно: 96% экрана, скругление 18, zIndex 9201. Компонент `MessageBubble` с меню реакций, ответить/редактировать/удалить/закрепить/переслать, long-press на телефоне.
- Мягкий бирюзовый для своих сообщений; эндпоинт POST /messages/:id/hide для «Удалить у себя».

### 25.12.2026 · 0cc177b · task 222 ч.1-3: серверные баги, SSE data, постоянный iframe
- Исправлено: шапка чата всегда видна; мягкое удаление (`is_deleted`, body в DB); syncAudienceMembers через `app_org_unit_members` с рекурсией вложенных отделов; права удаления по роли в чате, не глобальной.
- SSE LiveEvent дополнен полем `data`; оболочка передаёт событие в team-chat iframe целиком.
- Переписка открывается в постоянном iframe оболочки (`frame`-класс, как ideas), прячется при закрытии.
- `checkSql222()`, `useTeamChat` hook, `team_chat_list`/`team_chat_unread` RPC.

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

## Открытые баги / недоделки
- «Создать задачу» из сообщения — кнопка есть в меню, но окно постановки задачи не открывается.
- Создание группы/канала в два шага (люди → название/фото) не реализовано: один шаг.
- Права `rights` на конкретные действия администратора (rights jsonb) не реализованы.

## Следующее
- Недоделки: «Создать задачу» из сообщения, двухшаговое создание группы/канала, `rights` jsonb.
- Не берём: звонки и трансляции (отдельная большая работа), геолокация, контакты, QR, «пожаловаться», блокировка сотрудника.
