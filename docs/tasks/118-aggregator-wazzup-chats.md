Модуль: aggregator, crm-leads, crm-core, reports, logins, infra, ui

ТЗ 118 — Базовый агрегатор на Wazzup: приём сообщений WhatsApp → заявка в «Неразобранные», вкладка «Чаты» (реалтайм, голосовые, фото, видео, непрочитанные), кнопка «Чат» в карточках, раздел Настроек «Агрегатор» (приветствие, нерабочее время)

═══════════════════════════════════════════

ЧАСТЬ 0 — Подготовка

- `git pull --rebase origin main`, `git status` — чисто (кроме `.claude/settings.local.json` и `caller/`).
- Прочитать `CLAUDE.md`, `docs/STATE.md`, `docs/modules/aggregator.md` (раздел «Ключевые решения», записи 30.11.2026 — это решения Сергея к этому ТЗ), `crm-leads.md`, `crm-core.md`, `infra.md` (SSE `liveBus`), `ui.md`, `logins.md` (права), `reports.md` (отчёт диетолога).
- Документация Wazzup API v3: https://wazzup24.com/help/api-en/ (вебхуки: https://wazzup24.com/help/webhooks). Перед кодом сверить с документацией поля вебхука, `POST /v3/message`, `GET /v3/channels`, `PATCH /v3/webhooks`. Если поле в доке называется иначе, чем ниже, — делать по доке и записать в aggregator.md.
- SQL-118 Сергей выполняет в Supabase ДО деплоя (выдан в чате). Что он создаёт:
  - `crm_chats`: id uuid, branch_id, channel_id, chat_type, chat_id (для WhatsApp — номер цифрами), phone (`7XXXXXXXXXX`), contact_name, avatar_url, client_id → crm_clients, lead_id → crm_leads, last_message_at, last_message_preview, last_direction, last_inbound_at, unread_count int default 0, last_greeting_at, last_offhours_at, created_at, updated_at; unique (channel_id, chat_type, chat_id).
  - `crm_chat_messages`: id uuid, branch_id, chat_uuid → crm_chats, wazzup_message_id (unique), direction, type, text, content_url (ссылка Wazzup), storage_path (наш bucket), mime_type, file_name, status, error_text, is_echo, is_auto, author_user_id → app_users, author_name, sent_at, created_at, raw jsonb.
  - `crm_aggregator_settings` (одна строка на филиал, PK branch_id): channel_id, create_leads, lead_funnel_id, lead_stage_id, lead_ad_source_id, greeting_enabled, greeting_text, offhours_enabled, offhours_text, repeat_gap_hours (default 5), webhook_set_at, updated_at, updated_by. Строка засеяна: «Новые заявки» / «Неразобранные» / источник «WhatsApp».
  - `crm_leads.origin` расширен значением `wazzup`.
  - Приватный bucket Storage `crm-chat-media`.
- Допустимые значения (check в базе):
  - `crm_chats.chat_type`: `whatsapp` (пока только он).
  - `crm_chats.last_direction`, `crm_chat_messages.direction`: `in` | `out`.
  - `crm_chat_messages.type`: `text` | `image` | `audio` | `video` | `document` | `vcard` | `geo` | `sticker` | `missing_call` | `unsupported` | `unknown` (любой другой тип Wazzup → `unknown`, исходник в `raw`).
  - `crm_chat_messages.status`: `pending` | `sent` | `delivered` | `read` | `error` | `inbound`.
  - `crm_aggregator_settings.repeat_gap_hours`: 1–48.
  - `crm_leads.origin`: `fitbase` | `manual` | `wazzup`.
  - `crm_funnel_stages.kind`: `normal` | `inbox` | `success` | `fail`.
  - `crm_lead_activity.kind`: `created` | `comment` | `stage_change` | `field_change` | `task` | `system`.
- Новые env на Render (Сергей добавит сам, в код и доки значения не писать): `WAZZUP_API_KEY`, `WAZZUP_WEBHOOK_SECRET` (любая длинная случайная строка), `PUBLIC_BASE_URL=https://slimway-agent.onrender.com` (если такой переменной ещё нет — проверить, как формируются внешние ссылки сейчас, и использовать то же).
- Без ключа (`WAZZUP_API_KEY` пуст) сервер стартует нормально, раздел «Агрегатор» показывает «Ключ Wazzup не задан в Render».

═══════════════════════════════════════════

ЧАСТЬ 1 — Клиент Wazzup (сервер)

- Новый модуль `src/core/wazzup/` — все обращения к Wazzup только здесь (как Fitbase — в одном модуле).
  - `api.ts`: базовый URL `https://api.wazzup24.com/v3`, заголовок `Authorization: Bearer ${WAZZUP_API_KEY}`, таймаут 20 с, 4xx не ретраить, 5xx/сеть — 2 повтора с паузой 1 с.
  - `getChannels()` → `GET /v3/channels` (channelId, transport, plainId/номер, state).
  - `setWebhook(url)` → `PATCH /v3/webhooks` с `{ webhooksUri: url, subscriptions: { messagesAndStatuses: true, contactsAndDealsCreation: false } }`.
  - `sendMessage({ channelId, chatType:'whatsapp', chatId, text? , contentUri?, crmMessageId })` → `POST /v3/message`. `text` и `contentUri` не одновременно. `crmMessageId` = наш `crm_chat_messages.id` (защита от двойной отправки). Ответ — `messageId` Wazzup → сохранить в `wazzup_message_id`.
  - Ошибки Wazzup → понятный русский текст пользователю, сырой ответ — в лог.
- Нормализация телефона — общий хелпер `src/core/phone.ts` `normalizePhoneKz(raw)`: убрать всё кроме цифр; `8XXXXXXXXXX` (11 цифр) → `7XXXXXXXXXX`; `7XXXXXXXXXX` → как есть; 10 цифр `7XXXXXXXXX`/`XXXXXXXXXX` → `7` + 10 цифр; `+7…`, пробелы, скобки, дефисы — те же правила; иначе null. Использовать в агрегаторе и для поиска клиента/заявки. Остальные `normalizePhone` в проекте в этой задаче не трогать.

═══════════════════════════════════════════

ЧАСТЬ 2 — Приём вебхука и сохранение сообщений

- `POST /hooks/wazzup?secret=<WAZZUP_WEBHOOK_SECRET>` (по образцу `src/http/pbx.ts`): неверный/пустой secret → 401; тело `{ test: true }` → 200; иначе ответ 200 сразу, разбор в фоне. Маршрут — вне middleware входа, `/run/*` и `/health` не ломать. Лимит тела 2 МБ.
- `messages[]` — для каждого:
  - Пропускать всё, что не `chatType='whatsapp'` (лог «пропущено: тип канала»), и сообщения из групп.
  - Найти/создать `crm_chats` по (channelId, chatType, chatId). `phone` = `normalizePhoneKz(chatId)`; `contact_name`/`avatar_url` — из `contact` (обновлять, если пришли новые).
  - Идемпотентность: upsert `crm_chat_messages` по `wazzup_message_id` (повтор вебхука не создаёт дубль; эхо нашего же отправленного сообщения находит строку по `wazzup_message_id` или по `crmMessageId` и только обновляет её).
  - `direction`: `isEcho=true` → `out` (ответили из приложения Wazzup или с телефона; `author_name` = authorName из вебхука или «WhatsApp (телефон)»), иначе `in` со `status='inbound'`.
  - `type` по таблице выше; `text`; `content_url` = contentUri; `sent_at` = dateTime; `raw` = исходный объект.
  - **Медиа (Сергей 30.11):** у нас храним только текст, фото и голосовые. `image`, `audio`, `sticker`, `document` — скачать по contentUri (таймаут 30 с, максимум 20 МБ) и загрузить в bucket `crm-chat-media` по пути `<chat_uuid>/<YYYY-MM>/<message_id>.<ext>`, заполнить `storage_path`, `mime_type`, `file_name`. Ошибка скачивания — лог, `storage_path` пустой, показываем по `content_url`. **`video` НЕ скачивать** — храним только `content_url` Wazzup и проигрываем с него.
  - Обновить чат: `last_message_at`, `last_message_preview` (текст до 100 символов или «📷 Фото», «🎤 Голосовое», «🎬 Видео», «📎 Файл»), `last_direction`; входящее → `last_inbound_at`, `unread_count + 1`.
  - Входящее → части 3 (привязка и заявка) и 4 (автоответы).
  - `emitLive({ topic: 'chats', id: chat.id, action: 'message' })`.
- `statuses[]` → по `wazzup_message_id` обновить `status` (`sent`/`delivered`/`read`/`error`; `error` → `error_text` из описания), `emitLive` chats.
- Все ошибки разбора — `console.error` с префиксом `[wazzup]`, вебхук всё равно 200.

═══════════════════════════════════════════

ЧАСТЬ 3 — Привязка к клиенту и заявка в «Неразобранные»

- При каждом входящем, если у чата нет `client_id`: искать `crm_clients` (не `is_deleted`) по `phone` = нормализованный номер. Нашёлся один → привязать. Несколько → не привязывать, лог.
- Заявка (если `crm_aggregator_settings.create_leads = true`):
  - Открытая заявка = `is_archived=false` и этап не `success`/`fail`. Искать по `client_id` чата (если есть) ИЛИ по `crm_leads.phone` = нормализованный номер (в `crm_leads.phone` уже цифры `7XXXXXXXXXX`; старые записи с другим форматом сравнивать через `normalizePhoneKz` — выбрать кандидатов по последним 10 цифрам). Брать самую свежую.
  - Нашлась → `crm_chats.lead_id` = она; если у заявки нет `client_id`, а у чата есть — дописать. Новую не создавать. В ленту заявки ничего не писать на каждое сообщение (только один раз при первой привязке чата: `system` «Клиент написал в WhatsApp»).
  - Не нашлась → создать заявку: `origin='wazzup'`, воронка/этап/источник из настроек (по умолчанию «Новые заявки» / «Неразобранные» / «WhatsApp»), `title` = имя контакта или ФИО клиента, иначе номер; `name` из контакта/клиента; `phone`; `client_id` (если найден); `manager_user_id` пусто; `budget` и прочие поля — как при ручном создании заявки (кнопка «+ Заявка» на доске, взять ту же функцию/значения по умолчанию); `tags=[]`. Лента — `created` «Заявка создана из WhatsApp (Wazzup)». Запустить ту же логику после создания заявки, что у ручного создания (`runLeadRules`, если вызывается). `crm_chats.lead_id` = новая.
  - Если клиент писал раньше, но все его заявки закрыты (Успех/Отказ/архив) — создаётся новая (решение Сергея 30.11).
  - `emitLive` topic заявок (тот же, что использует доска) — новая карточка появляется на доске без перезагрузки.
  - Защита от гонки: два сообщения подряд от нового номера не должны создать две заявки (блокировка по chat id в памяти процесса или повторная проверка перед insert).
- Ручная привязка: `POST /kviz/api/chats/:id/link-client { client_id | null }` — сменить/снять клиента; при смене клиента у привязанной заявки без клиента дописать `client_id`. Запись в `crm_audit_log`.

═══════════════════════════════════════════

ЧАСТЬ 4 — Автоответы: приветствие и нерабочее время

- Срабатывают только на входящее (не эхо), только если включены в настройках и текст не пустой.
- Открыт ли центр — по существующей `crm_day_hours(p_date)` (часы филиала + особые дни) на текущий момент в `Asia/Yekaterinburg`.
- Правило повтора (Сергей 30.11): отправлять, если в этом чате автоответ этого вида ещё не отправлялся **сегодня** (по Asia/Yekaterinburg) **ИЛИ** с предыдущего сообщения в чате (любого направления, до текущего) прошло больше `repeat_gap_hours` (по умолчанию 5 ч).
- Центр открыт → приветствие (`greeting_text`), отметка `last_greeting_at`. Центр закрыт → сообщение «нерабочее время» (`offhours_text`) вместо приветствия, отметка `last_offhours_at`. Оба в одном ответе не отправлять.
- Отправка через ту же функцию отправки (часть 5): `is_auto=true`, `author_name='Бот'`, без `author_user_id`. Автоответ не сбрасывает непрочитанные.
- Быстрые ответы по ключевым словам — НЕ делать (Сергей: «пока просто приветственное»), записать в «Следующее».

═══════════════════════════════════════════

ЧАСТЬ 5 — API вкладки «Чаты»

Все под `/kviz/api/chats/*`, вход обязателен, право `chats.main` (view — читать, edit — писать и прикреплять). Все видят все чаты (Сергей 30.11), `see_all` не нужен.
- `GET /chats?search=&filter=all|unread|no_client&before=<last_message_at>` — список по `last_message_at desc`, по 50; поиск по имени контакта, ФИО клиента, номеру (цифры). Поля: id, contact_name, phone, avatar_url, client (id, ФИО), lead (id, этап, воронка), last_message_preview, last_message_at, last_direction, unread_count.
- `GET /chats/unread-count` → `{ chats: <число чатов с unread_count>0> }` — для бейджа вкладки.
- `GET /chats/by-phone?phone=` → чат по нормализованному номеру; нет → `{ chat: null, phone }` (для кнопки «Чат» из карточек).
- `GET /chats/:id/messages?before=<sent_at>&limit=50` — по `sent_at desc`, на клиенте разворачивать.
- `POST /chats/:id/read` — `unread_count=0` (общий для всех, т.к. все видят все), `emitLive`.
- `POST /chats/send` `{ chat_id? , phone?, text }` — если чата нет (открыли с карточки, клиент ещё не писал) → создать чат по номеру и выбранному `channel_id` из настроек. Сначала insert `crm_chat_messages` (`out`, `pending`, `author_user_id`/`author_name` из сессии), потом `sendMessage`, затем `sent`/`error`. Текст 1–4000 символов. Новая заявка при исходящем НЕ создаётся.
- `POST /chats/send-media` (multipart, до 16 МБ): фото (`image/*`) и голосовые (`audio/*`). Файл → bucket `crm-chat-media` → подписанная ссылка на 24 ч → `sendMessage({ contentUri })`. Подпись к фото — отдельным текстовым сообщением следом (если введена).
  - **Голосовые:** браузер пишет `webm/opus` (Chrome) или `mp4/aac` (Safari). WhatsApp показывает как голосовое только `ogg/opus` — на сервере конвертировать в `.ogg` (opus) через `ffmpeg-static` (добавить зависимость; одна конвертация за раз, временные файлы удалять). Не удалось конвертировать — отправить как есть и записать в лог. Проверить, что это проходит на 512 МБ Render (короткие записи до 5 минут; ограничить запись 5 минутами на клиенте).
- `GET /chats/media/:messageId` — есть `storage_path` → 302 на подписанную ссылку Supabase (1 ч); иначе 302 на `content_url` Wazzup; нет ничего → 404 JSON. Видео всегда с `content_url`.
- Все изменения (отправка, привязка) — `emitLive({ topic:'chats' })`; привязка — `crm_audit_log`.

═══════════════════════════════════════════

ЧАСТЬ 6 — Вкладка «Чаты» (клиент)

- Оболочка: новая вкладка **«Чаты»** между «Воронкой» и «Кассой» (`src/http/shell.ts`, `public/shell-app.js`: кнопка, pane, боковые кнопки prev/next, экран выбора, иконка Lucide `message-circle` в `ICONS`/`TAB_ICON`, `TAB_BLOCK`, мобильное меню/нижняя панель — как у остальных вкладок). iframe — React-страница `/kviz/crm/chats`.
- **Бейдж непрочитанных на вкладке** и на боковых кнопках: число чатов с непрочитанными (`/chats/unread-count`), обновлять по SSE topic `chats` (оболочка уже получает поток `/kviz/api/live`).
- Страница `kviz/client/src/pages/crm/ChatsPage.tsx`:
  - Слева список чатов: аватар/инициалы, имя (ФИО клиента, если привязан, иначе имя контакта, иначе номер), номер, превью, время, **маркер непрочитанных (кружок с числом, жирное имя)**, значок «без клиента». Поиск, фильтры «Все / Непрочитанные / Без клиента». Подгрузка при прокрутке.
  - Справа диалог: шапка — имя, номер, кнопки «Карточка клиента» (открыть КК тем же способом, что и из других вкладок), «Заявка» (`open-kviz` на `/crm/funnel` + событие открытия заявки — как ПКМ «Заявка в воронке» в Расписании), «Связать с клиентом» / «Сменить клиента» (поиск клиента по ФИО/телефону, модальное окно).
  - Сообщения пузырями: входящие слева, исходящие справа; время; у исходящих — автор (имя сотрудника / «Бот» / «WhatsApp (телефон)») и статус галочками (отправлено ✓, доставлено ✓✓, прочитано ✓✓ цветом, ошибка — красный значок с текстом ошибки и кнопкой «Повторить»). Разделители по дням. Подгрузка старых при прокрутке вверх (по 50).
  - **Фото** — превью; клик — просмотр в модальном окне (полноэкранный лайтбокс, стрелки между фото чата), без скачивания и без новых окон.
  - **Голосовые** — встроенный плеер (play/pause, полоса, длительность) через `<audio>` с `/chats/media/:id`.
  - **Видео** — встроенный `<video controls preload="metadata">` прямо в ленте (источник — ссылка Wazzup), без скачивания. Ссылка не открылась → «Видео недоступно в Wazzup».
  - Документы — значок, имя файла, открыть в модальном просмотре (PDF/картинки) или ссылка-скачивание (`download`), новых окон не открывать.
  - Поле ввода: Enter — отправить, Shift+Enter — новая строка; кнопка «📎» — фото с компьютера или телефона (`accept="image/*"`, на телефоне доступна камера), превью перед отправкой + подпись; кнопка 🎤 — запись голосового (MediaRecorder), идёт таймер, «Отмена» / «Отправить», максимум 5 минут; нет доступа к микрофону — тост с объяснением.
  - Открытие чата → `POST /read` (сбрасывает непрочитанные у всех).
  - Реалтайм: `useLive(['chats'])` — новые сообщения и статусы появляются без перезагрузки; если открыт этот чат — сразу помечать прочитанным и прокручивать вниз (если пользователь внизу; иначе кнопка «↓ Новые сообщения»).
  - Без права edit — поле ввода скрыто, только чтение.
  - Мобильная версия: ≤640 — сначала список, по тапу диалог на весь экран с «← Назад»; поле ввода прилипает к низу (`100dvh`, `font-size:16px`). Планшет — список уже. Токены цветов, обе темы. Маршрут в `check:mobile`.
- Открытие с параметром: страница принимает `?phone=` или `?chat=` (или событие, как `crm-open-lead`) — сразу открывает нужный чат; если чата по номеру нет — открывает пустой диалог с этим номером («Клиент ещё не писал. Можно написать первым.»).

═══════════════════════════════════════════

ЧАСТЬ 7 — Кнопка «Чат» в карточках

- Карточка клиента (`ClientsPage.tsx`), карточка заявки (`LeadDrawer.tsx`; если там есть «Написать в ФитБейс Чат» — заменить на «Чат»), карточка клиента в «Отчёте диетолога» (`ReportsPage.tsx`).
- Кнопка «Чат» (иконка `message-circle`) рядом с телефоном; есть непрочитанные в чате этого номера — точка/число на кнопке. Нет телефона — кнопка неактивна с подсказкой «Нет телефона».
- Клик → `window.parent.postMessage({ type:'open-kviz', path:'/crm/chats?phone=<7XXXXXXXXXX>' }, '*')` — открывается вкладка «Чаты» на нужном чате (проверить, что `open-kviz` в `shell-app.js` переключает именно на вкладку «Чаты» и передаёт query; если механизм не поддерживает новую вкладку — доработать его).
- Кнопку видят только с правом `chats.main` (view).

═══════════════════════════════════════════

ЧАСТЬ 8 — Настройки → «Агрегатор»

- Новый раздел «Агрегатор» в `SettingsPage.tsx` (`GroupedNav`, группа «Заявки» или новая «Каналы» — выбрать, где логичнее, и записать в ui.md), право `settings.aggregator`.
- Блок «Подключение Wazzup»: статус ключа (задан / не задан в Render — значение ключа никогда не показывать), список каналов из `GET /v3/channels` (номер, состояние; не `active` — жёлтая/красная плашка), выбор канала WhatsApp → `channel_id`. Кнопка «Подключить вебхук» → `setWebhook(PUBLIC_BASE_URL + '/hooks/wazzup?secret=' + WAZZUP_WEBHOOK_SECRET)`, пишет `webhook_set_at`, показывает дату. Секрет и полный URL в интерфейсе не показывать.
- Блок «Заявки»: галочка «Создавать заявку при новом обращении», выбор воронки и этапа (по умолчанию «Новые заявки» / «Неразобранные»), источник (справочник `crm_ad_sources`, по умолчанию «WhatsApp»).
- Блок «Бот»: «Приветствие» — галочка + текст (до 1000 символов); «Нерабочее время» — галочка + текст + подсказка «Часы работы берутся из Настройки → Филиал (часы и особые дни)»; «Повторять автоответ, если с прошлого сообщения прошло больше N часов» (1–48, по умолчанию 5) + пояснение «и не чаще одного раза в день по каждому виду».
- `GET/PUT /kviz/api/crm/aggregator/settings`, `GET /kviz/api/crm/aggregator/channels`, `POST /kviz/api/crm/aggregator/webhook` — право `settings.aggregator`, изменения в `crm_audit_log`.
- Мобильная вёрстка, токены.

═══════════════════════════════════════════

ЧАСТЬ 9 — Права

- `src/core/permissions.ts`: новый блок `chats` «Чаты» (вкладка) со строкой `chats.main` (Чаты, row, view = читать, edit = писать); `TAB_BLOCK` для вкладки «Чаты»; `settings.aggregator` (Агрегатор, row) в блоке `settings`.
- Пресеты: `chats.main` edit — всем должностям, у которых есть `funnel.leads`, и должности `dietitian`; `settings.aggregator` edit — `company_manager`. Сотрудникам с `is_dietitian=true` — `chats.main` edit (по аналогии с инъекцией `reports.dietitian` в `auth.ts`).
- Существующим должностям права записать миграцией при старте, как делалось для прошлых новых прав (не затирая ручные настройки).

═══════════════════════════════════════════

ЧАСТЬ 10 — Проверка, документация, коммит

- `npm run build` без ошибок; `npm run check:mobile` для `/kviz/crm/chats`.
- Отчёт по формату CLAUDE.md §5. «Что проверить Сергею»: (1) Render → env `WAZZUP_API_KEY`, `WAZZUP_WEBHOOK_SECRET`; Настройки → Агрегатор → выбрать канал → «Подключить вебхук»; (2) написать на номер с чужого телефона → в «Чатах» сообщение без перезагрузки, бейдж, приветствие ушло, в «Новые заявки / Неразобранные» новая заявка; (3) второе сообщение — без новой заявки и без второго приветствия; (4) ответить текстом, фото и голосовым — у клиента в WhatsApp пришло голосовым; (5) клиент шлёт фото, голосовое, видео — всё открывается в окне без скачивания.
- Обнови `docs/modules/aggregator.md` (статус 🟡, «Где код», «Таблицы», решения; в «Следующее» — быстрые ответы и бот по ключевым словам, Instagram/Telegram, загрузка истории из Wazzup, если API её даёт), `docs/modules/crm-leads.md`, `crm-core.md`, `logins.md`, `infra.md` (новый вебхук, env), `ui.md` (новая вкладка), `docs/STATE.md` и `docs/QUEUE.md` по разделу 8 CLAUDE.md. В `CLAUDE.md` и `AGENTS.md`: порядок вкладок (Воронка → **Чаты** → Касса), новые env `WAZZUP_API_KEY`, `WAZZUP_WEBHOOK_SECRET`.
- Проверить в доке Wazzup, можно ли через API получить историю сообщений чата. Если да — записать эндпоинт в «Следующее» aggregator.md (импорт истории — отдельным ТЗ); если нет — так и записать.

```
npm run build
git add -A
git commit -m "task 118: Wazzup aggregator — webhook, chats tab, chat buttons, aggregator settings"
git push origin main
```
