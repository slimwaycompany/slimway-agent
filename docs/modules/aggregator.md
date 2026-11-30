# Модуль: Агрегатор мессенджеров

Чат в claude.ai: «Агрегатор мессенджеров» · Файл: `docs/modules/aggregator.md`

## Назначение
Выбрать и подключить агрегатор мессенджеров (Wazzup24 или аналог) с публичным API и вебхуками: WhatsApp, Instagram, Telegram и другие каналы в одном месте. Переписка и события идут в нашу систему (CRM, воронка лидов, Скриптолог, Контроль, напоминания) и перестают зависеть от ФитБейс Чата.

## Статус
🟡 базовый агрегатор реализован, баги вебхука/полей исправлены (30.11.2026). Ожидает SQL и env от Сергея перед проверкой на проде.

## Где код
- **`src/http/chats.ts`** — весь бэкенд агрегатора: Wazzup API-клиент (`getChannels`, `sendMessage`, `setWebhook`, `downloadMedia`), нормализатор `normalizePhoneKz`, `buildWebhookRoute` (POST `/hooks/wazzup`), `buildChatsRouter` (10+ эндпоинтов `/kviz/api/chats/*` и `/kviz/api/crm/aggregator/*`)
- **`src/index.ts`** — монтирование webhook (`app.use('/hooks/wazzup', express.json({limit:'2mb'}))` перед global middleware; `buildWebhookRoute(app)`)
- **`src/http/kviz.ts`** — `topicFromPath` распознаёт `/chats` → topic 'chats'; `buildChatsRouter` добавлен в `mountKvizRoutes`
- **`src/http/shell.ts`** — иконка chats, HTML-плейсхолдеры, условный рендер вкладки «Чаты» по праву `chats.main`
- **`public/shell-app.js`** — поддержка вкладки «Чаты» (badges, lazyIframe, navigation, `pollChatsUnread`)
- **`kviz/client/src/pages/crm/ChatsPage.tsx`** — React-страница чатов (список, пузыри, голосовые, фото/видео, mobile-first)
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — `AggregatorSection` (статус ключа, каналы, бот-настройки, без показа секрета)
- Кнопки 💬 Чат: `ClientsPage.tsx` (таблица и карточка клиента), `LeadDrawer.tsx` (футер), `ReportsPage.tsx` (деталь диетолога)

## Таблицы
- `crm_chats` — чаты (channel_id, phone, contact_name, client_id, lead_id, unread_count, last_message_at, last_message_preview)
- `crm_chat_messages` — сообщения (chat_id, wazzup_message_id, direction in/out, type text/image/audio/video/document/sticker, content, content_url, storage_path, is_read, sent_by, created_at)
- `crm_aggregator_settings` — настройки бота (branch_id, channel_id, create_leads, greeting_enabled/text, offhours_enabled/text, repeat_gap_hours, webhook_set_at)
- Bucket Supabase Storage: `crm-chat-media` (private)

## Ключевые решения
- **30.11.2026 — провайдер выбран: Wazzup24 (решение Сергея).** У студии есть номер в Wazzup, API-ключ и полный доступ. Собираем базовый агрегатор на Wazzup API v3, без своего инбокса на API Meta (идея «Multi-Tenant Inbox» — на потом). API-ключ только в env Render (`WAZZUP_API_KEY`), в чат/код/коммиты не писать.
- **30.11.2026 — объём базового агрегатора (Сергей):**
  - Настройки CRM → новый раздел **«Агрегатор»** (настройки бота).
  - Бот пока простой: клиент пишет на номер в Wazzup → по API (вебхук) сразу создаётся **заявка в воронке «Новые заявки», этап «Неразобранные»**, менеджер берёт её в работу.
  - **Кнопка «Чат»** в карточке клиента, карточке заявки и карточке диетолога → открывает новую вкладку **«Чаты»** (порядок: после «Воронки», до «Кассы»).
  - Вкладка «Чаты»: список всех чатов; менеджер переписывается; видит и слушает голосовые, **записывает голосовые** клиенту; фото и видео клиента — **онлайн-просмотр без скачивания**; прикрепляет фото с компьютера или телефона и отправляет клиенту.
  - Всё сохраняется, чаты никуда не пропадают. **Реалтайм** сразу. **Маркеры непрочитанных.**
  - Номер чата можно **связать с реальным клиентом** CRM.
  - В настройках «Агрегатора»: **приветственное сообщение**, **быстрые ответы**, **сообщение в нерабочее время** центра.
- **30.11.2026 — ответы Сергея (ТЗ 118 выдано, `docs/tasks/118-aggregator-wazzup-chats.md`):**
  - Канал пока только WhatsApp.
  - Дубли: есть открытая заявка (не Успех/Отказ/архив) → сообщение в неё; нет → новая в «Неразобранные». Чат сразу привязывается к клиенту по номеру; номер нормализуется из 8…, 7…, +7…, с пробелами/скобками → `7XXXXXXXXXX`.
  - Все сотрудники видят все чаты. Диетолог пишет с того же номера.
  - Быстрые ответы пока не делаем — только приветствие (+ сообщение в нерабочее время).
  - Автоответ: не чаще раза в сутки по чату ИЛИ если между сообщениями прошло больше 5 часов (настраивается).
  - Render не засыпает — отдельный пинг не нужен.
  - Хранение: у нас — текст, фото, голосовые (Storage `crm-chat-media`). Видео не храним, проигрываем со ссылки Wazzup. Переписка живёт в Wazzup, у нас — резервная копия.
- **Принято в ТЗ 118 (было предложением):**
  - Приём: `POST /hooks/wazzup` (ответ 200 сразу, разбор в фоне, как `/hooks/onlinepbx`), подписка через `PATCH /v3/webhooks` (messagesAndStatuses). Сообщения с `isEcho=true` (ответили из приложения Wazzup/телефона) тоже сохраняем как исходящие. Отправка — `POST /v3/message` (text или contentUri).
  - Медиа: скачивать файл по ссылке Wazzup сразу в приватный bucket Supabase Storage (ссылки Wazzup могут жить ограниченное время), показывать через подписанные ссылки (видео/аудио проигрываются в браузере потоком). Исходящие файлы — тоже в Storage, в Wazzup уходит подписанная ссылка.
  - Реалтайм — существующий SSE `liveBus` (`/kviz/api/live`), topic `chats`; бейдж непрочитанных на вкладке «Чаты».
  - Привязка к клиенту: WhatsApp — автоматически по телефону (`crm_clients.phone`, цифры `7XXXXXXXXXX`); Instagram/Telegram — вручную «Связать с клиентом».
  - Дубли заявок: у номера/клиента уже есть заявка не в архиве и не в Успех/Отказ → новую не создавать, сообщение идёт в ту же заявку; иначе — новая в «Новые заявки / Неразобранные», источник «WhatsApp» из `crm_ad_sources`.
  - Нерабочее время — по уже существующим `crm_branch_hours` + `crm_branch_hours_exceptions` (`crm_day_hours(p_date)`), не более одного автоответа клиенту за N часов.

## Ключевые решения (24.11.2026, исследование)
- **24.11.2026 — модуль заведён.** Сначала исследование и выбор провайдера, ТЗ не собирать.
- Переписка сейчас идёт через ФитБейс Чат (EasyChat). Читается только расширением Скриптолога, пока открыт Chrome с чатом (вариант (б) из `chats.md`).
- Вариант (в) из `chats.md` — свой провайдер каналов — и есть предмет этого модуля.

## Что уже известно (из других модулей, со ссылками)
- **Чат Fitbase** (`chats.md`): ФитБейс Чат — внутренняя разработка Fitbase, публичного API у него не найдено. Вариант (а) «официальный API ФБЧ» — только через поддержку. Текст обращения в поддержку уже готов в `chats.md`.
- **Риски WhatsApp** (`chats.md`, `scriptolog.md`): раньше серый WhatsApp через QR в Fitbase банился ежедневно (сентябрь 2026). WABA сейчас закрыт ограничением Meta Business Portfolio студии по WhatsApp Commerce Policy; обычный WhatsApp на номере работает. Один номер нельзя держать в двух QR-сессиях одновременно.
- **Память аккаунта, не из репозитория:** решение по Wazzup — пробовать серый канал вместо встроенного WhatsApp Fitbase; клиенты пишут в основном первыми; массовых рассылок не планируем; раньше рассматривали свой бот-бэкенд на Render (единый вебхук-приёмник, `isEcho` для перехвата менеджером, состояние диалога в Supabase).
- **Скриптолог** (`scriptolog.md`): напоминания пробных ставятся и отменяются через EasyChat (`deleteDelayed`), токен EasyChat берётся из background. Когда переписка пойдёт через агрегатор, источник событий для Скриптолога меняется. Нужно решить, что он делает дальше.
- **CRM-лиды** (`crm-leads.md`): в карточке заявки кнопка «Написать в ФитБейс Чат»; в ленте активности — сообщения мессенджера (метка «Диалог», интеграция `fitbase_chat`); источники «WhatsApp» и «Instagram» есть в справочнике. Новые обращения должны падать в воронку «Новые заявки» (см. `crm-leads.md`, `agent.md`).
- **Контроль** (`control.md`): скорость ответа менеджеров сейчас берётся только из отчёта Fitbase «Аналитика по ФБЧ» (API чатов нет). Агрегатор может дать свои метрики времени ответа.
- **Овчарка** (`ovcharka.md`): в планах — вебхуки (Instagram, EasyChat) для алертов «новое сообщение».
- **TikTok** (`tiktok.md`): лиды из TikTok идут через Message Assistant и Leads Center → Google Таблица → Apps Script → Fitbase. Сможет ли агрегатор заменить этот поток, не проверено.
- **Instagram** (`areas/slimway-chatplace-bot.md`, память аккаунта): автоматизация Instagram уже сделана на ChatPlace (комментарий «Хочу» и приветствие за подписку). Агрегатор может дублировать эту функцию.
- **Telegram-бот клиентов** (`telegram-bot.md`): отдельный бот на вебхуке `/tg/webhook`, к агрегатору не относится.
- **Загруженное ТЗ «Multi-Tenant Inbox»** (вложение в чате, 24.11.2026): долгосрочная цель — свой агрегатор на официальных API Meta (WhatsApp Cloud API, Instagram Messaging API) без зависимости от сторонних агрегаторов. Это противоречит задаче «выбрать готовый агрегатор». Вопрос, как совместить, открыт (см. ниже).

## Сравнение агрегаторов (предварительно, 24.11.2026)
Цены и условия — из открытых источников, для Казахстана не проверены. Пустые ячейки «не проверено» — не нашли, нужна проверка.

| Сервис | Каналы | API и вебхуки | Цена | Риск бана WhatsApp | Интеграция с Fitbase | Параллельно с ФБЧ |
|---|---|---|---|---|---|---|
| **Wazzup24** (ООО «Ваззап», Россия, с 2017) | WhatsApp (QR и WABA), Telegram Personal и бот, Instagram, Viber, MAX, VK, Авито | Публичный API v3: подписка вебхуков через `PATCH /v3/webhooks`, миграция с v2 через `POST /v3/migration`. Вебхуки о сообщениях и статусах. История — не проверено | За канал в месяц, сайт в USD: Start $15 (до 50 диалогов, можно писать первым), Inbox $30 (500, писать первым нельзя), Pro $45 (500, группы), Max $90 (без лимита, транскрибация голосовых). Скидка 10% за 6 мес, 20% за год | Серый канал (QR) — высокий, как у Fitbase. WABA — официальный, но у студии закрыт ограничением Meta | Не проверено. Сергей ранее планировал подключить Fitbase к Wazzup через API | Теоретически да, но один номер в двух QR-сессиях нельзя |
| **Green-API** (Россия, Химки; есть сайт green-api.com.kz) | WhatsApp (инстанс QR и WABA), Telegram | REST API и вебхуки, документация открыта. История сообщений — не проверено | Тариф «Разработчик» бесплатный с ограничениями; платные тарифы по тарифной политике от 01.09.2026, цифры не нашёл | Инстанс QR — высокий. WABA — через их партнёрство, не проверено | Нет данных | Нет данных |
| **ChatPlace** (Россия, 2021) | Instagram (официальный Instagram API), Telegram, TikTok | Публичный API агрегатора не найден | Бесплатный тариф, от 2 000 ₽/мес (сторонний обзор) | Для Instagram низкий: работает через официальный API. Для WhatsApp не предлагает | Нет данных | Не применимо: уже работает для Instagram |
| **SendPulse** (международный) | WhatsApp Business API (официальный), Instagram chatbot, Telegram | Открытая документация API и вебхуков | Тарифы на сайте, цифры не сняты | Официальный API, риск ниже | Нет данных | Нет данных |
| **Umnico** (Россия) | Instagram, WhatsApp, Facebook, VK, Telegram; интеграция с amoCRM | Не проверено | Триал 3 дня, цены не сняты | Не проверено | Нет данных | Нет данных |

Источники:
- Wazzup, тарифы (USD, сайт): https://wazzup24.com/
- Wazzup, тарифы (help, EN): https://wazzup24.com/help/payment-en/price-plans-en/
- Wazzup, тарифы (help, RU): https://wazzup24.com/help/payment/price-plans-ru/
- Wazzup, вебхуки API v3: https://wazzup24.com/help/webhooks и https://wazzup24.com/help/api-en/webhooks/
- Wazzup, миграция v2→v3: https://wazzup24.com/help/api-en/migration-of-api-v2-users-to-api-v3/
- Wazzup, подписка по каналам: https://wazzup24.com/help/payment/working-with-subscription/
- Wazzup, ограничения «писать первым» (Битрикс24-справка): https://helpdesk.bitrix24.ru/open/26927854/
- Сторонний обзор цен Wazzup (RU, 1 000–6 000 ₽, данные могут быть устаревшими): https://startpack.ru/application/wazzup
- Green-API, тарифная политика от 01.09.2026: https://green-api.com/tariffs-policy-green-api.pdf
- Green-API, тарифы (EN): https://green-api.com/en/docs/about-tariffs
- Green-API, WABA: https://green-api.com/waba
- ChatPlace, тарифы (сторонний обзор, от 2 000 ₽): https://partnerkin.com/services/chatplace
- ChatPlace, подключение Instagram через Instagram API: https://help.chatplace.io/en/articles/9751822-connecting-an-instagram-account-to-chatplace-using-instagram
- SendPulse, вебхуки: https://sendpulse.com/ru/integrations/api/webhooks
- Umnico, тарифы: https://umnico.com/ru/payment/

## Открытые вопросы (ждём Сергея)
**30.11.2026, базовый агрегатор на Wazzup** — список в чате 30.11, ответы записываются в «Ключевые решения».

**24.11.2026 (до выбора Wazzup, частично сняты):**
1. Какие номера и аккаунты подключать: WhatsApp-номера студии, Instagram-аккаунты, Telegram?
2. Сколько менеджеров работают в чатах и кто будет отвечать через агрегатор?
3. ФитБейс Чат остаётся на время перехода или отключается сразу? Один номер не может быть в двух QR-сессиях.
4. Что важнее всего получать: вся переписка / только новые обращения / отправка напоминаний Скриптолога?
5. Бюджет на агрегатор в месяц и на каналы?
6. Как совместить выбор готового агрегатора с целью ТЗ «Multi-Tenant Inbox» (свой агрегатор на официальных API без сторонних агрегаторов)?
7. Что нужно проверить у Wazzup для Казахстана: оплата, налоги, работает ли WABA у студии, как обстоит дело с ограничением Meta.

## Сделано
### 30.11.2026 · task 118.2 · отправка 404, реалтайм SSE
- **`src/http/kviz.ts`**: `event: live\n` добавлен перед `data:` — SSE реалтайм работает во всех вкладках (был сломан с задачи 111 — событие шло как `message`, а `shell-app.js` слушал `addEventListener('live', ...)`).
- **`src/http/chats.ts`**: `POST /chats/send` и `POST /chats/send-media` — `effectiveChannelId = chatRow.channel_id || aggr.channel_id`; ранняя проверка `!aggr.channel_id` убрана (чат уже содержит channel_id). Для нового чата по номеру телефона guard `!aggr.channel_id` остался. `processMessage`: при первом входящем сообщении, если `crm_aggregator_settings.channel_id` пуст, сохраняется `msg.channelId`. `GET /chats/:id/messages`: добавлен параметр `after` (возвращает новые сообщения по возрастанию).
- **`public/shell-app.js`**: при SSE live-событии `topic='chats'` сразу `pollChatsUnread()`.
- **`kviz/client/src/pages/crm/ChatsPage.tsx`**: `sendText` → `/kviz/api/chats/send` с `{chat_id, text}`; `sendFile` → `/kviz/api/chats/send-media` с `chat_id` в FormData. `loadNewMessages` — инкрементальная подгрузка сообщений через `?after=`. `useLive` больше не делает `setChats([])` (устранено мигание). Кнопка «Повторить» у сообщений с `status=error, type=text`.

### 30.11.2026 · task 118.1 · фикс агрегатора Wazzup
- **`src/http/chats.ts`**: поле `msg.messageId` (не `msg.id`), `contact.avatarUri` (не `contact.avatar`), `processStatus` читает `st.messageId` и `st.error.description`; `wazMsgId=null` когда поле отсутствует, idempotency guard только при `wazMsgId != null`; echo+crmMessageId обновляет existing row; `cleanupEmptyWazzupIds()` разовая чистка при старте; диагностический лог первых 20 тел с маскировкой телефонов. `GET /chats` join: `crm_clients!client_id(id, full_name, phone)` (не `name, surname, patronymic`). Search: guard `digits.length >= 4`, добавлен поиск по `full_name`. `updated_by` → `session!.id` (UUID, не имя). `GET /crm/aggregator/webhook-status` — новый эндпоинт (`url_display`, `matches`, `last_inbound_at`). POST webhook: читает вебхук назад через `getWebhook()` и возвращает `url_display`.
- **`src/core/wazzup/api.ts`**: `getChannels()` поддерживает массив и `{channels:[]}`. `getWebhook()` — новая функция.
- **`kviz/client/src/pages/crm/ChatsPage.tsx`**: интерфейс `Chat.client.full_name`, `clientName()` читает `full_name`.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`**: `AggregatorSection` — показывает статус вебхука (цвет: зелёный/жёлтый), кнопка «Проверить вебхук» (GET webhook-status → `url_display`, `matches`, `last_inbound_at`), кнопка переименована «Подключить вебхук»; автоматически подставляет единственный WhatsApp-канал в `channel_id` при первой загрузке; выпадающий список каналов если их >1.

### 30.11.2026 · task 118 · базовый Wazzup-агрегатор
- **Webhook**: `POST /hooks/wazzup?secret=…` — проверка секрета, ответ 200 сразу, разбор в фоне: нормализация телефона, сохранение чата/сообщения, скачивание медиа в bucket (кроме видео), автопривязка к `crm_clients`/`crm_leads`, автоответы (приветствие + вне рабочего времени через `crm_day_hours`), создание заявки в «Неразобранных», `emitLive('chats')`. Дубли заявок — chatLocks Set. echo-сообщения сохраняются как исходящие.
- **API**: 10+ эндпоинтов `/kviz/api/chats/*` (список чатов с фильтрами/поиском, сообщения с пагинацией, отправка текста/медиа/голосового, загрузка медиа, отметка прочитанным, привязка к клиенту, unread-count) + `/kviz/api/crm/aggregator/*` (настройки, каналы, регистрация webhook).
- **Вкладка «Чаты»**: вставлена между «Воронкой» и «Кассой» в `shell.ts` и `shell-app.js` через плейсхолдеры; условный рендер по праву `chats.main`; бейджи непрочитанных; `pollChatsUnread`; открывается по postMessage `open-chats`.
- **ChatsPage.tsx**: список чатов (поиск, фильтры all/unread/no_client), пузыри (текст/фото lightbox/аудио/видео/документ), голосовые записи через MediaRecorder, загрузка фото, mobile layout (mobileView list/chat), `useLive(['chats'])`, URL params `?phone=` и `?chat=`.
- **Настройки → Агрегатор WhatsApp**: статус ключа (есть/нет, без значения), список каналов Wazzup, кнопка «Зарегистрировать webhook», бот-настройки (приветствие, нерабочее время, repeat_gap_hours). Секреты в интерфейсе **не показываются**.
- **Кнопки 💬 Чат**: в таблице клиентов, в карточке клиента (вместо ссылки WhatsApp), в футере LeadDrawer, в деталях диетолога ReportsPage — открывают вкладку через postMessage.

### 30.11.2026 · без кода · выбран Wazzup, объём базового агрегатора
- Записаны требования Сергея к базовому агрегатору (вебхук → заявка, вкладка «Чаты», раздел «Агрегатор» в Настройках) и предложения по архитектуре. ТЗ не собирали.

### 24.11.2026 · модуль заведён · сравнение агрегаторов
- Создан файл модуля, добавлена строка в `STATE.md`, перенесены известные факты из `chats`, `scriptolog`, `crm-leads`, `control`, `ovcharka`, `tiktok`, `telegram-bot`.
- Предварительное сравнение: Wazzup24, Green-API, ChatPlace, SendPulse, Umnico. Цены с сайтов, для Казахстана не проверены.

## Открытые баги
- **30.11.2026 после 118.1 (фикс — ТЗ 118.2, `docs/tasks/118-2-chats-send-realtime-fix.md`):** вебхук работает, входящие сохраняются. Отправка 404: клиент шлёт `/chats/:id/send`, сервер ждёт `/chats/send`; отправка требует `channel_id` в настройках вместо канала чата. Реалтайм не работает нигде: `/kviz/api/live` пишет `data:` без `event: live`, оболочка слушает `live`.
- Нет.

## Следующее
- **SQL-118 нужен**: Сергей выполняет в Supabase SQL Editor:
  - `crm_chats`, `crm_chat_messages`, `crm_aggregator_settings` (SQL в `docs/tasks/118-aggregator-wazzup-chats.md`)
  - bucket `crm-chat-media` (private, Supabase Storage)
- **Env в Render** (после SQL): `WAZZUP_API_KEY`, `WAZZUP_WEBHOOK_SECRET`, `PUBLIC_BASE_URL=https://slimway-agent.onrender.com`
- После деплоя: Настройки → Агрегатор → «Зарегистрировать webhook» — нажать один раз.
- Потом (не собирать до «собирай»): быстрые ответы / бот по ключевым словам; Instagram и Telegram через Wazzup; импорт истории из Wazzup.
- Потом (не собирать до «собирай»): быстрые ответы / бот по ключевым словам; Instagram и Telegram через Wazzup; импорт истории из Wazzup, если API позволяет.
- Ответы Сергея на открытые вопросы (1–7).
- Проверить для Казахстана: тарифы и оплату Wazzup24, условия WABA через Wazzup, поддержку Instagram и Telegram, историю сообщений в API.
- Уточнить у Fitbase: можно ли подключить Fitbase к Wazzup через API (см. `chats.md`, вопрос в поддержку).
