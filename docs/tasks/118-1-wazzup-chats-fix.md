Модуль: aggregator

ТЗ 118.1 — Фикс агрегатора Wazzup: список чатов падает 500, сообщения из вебхука теряются (неверные имена полей Wazzup)

═══════════════════════════════════════════

ЧАСТЬ 0 — Подготовка

- `git pull --rebase origin main`, `git status`. Прочитать `CLAUDE.md`, `docs/modules/aggregator.md`, `src/http/chats.ts`, `src/core/wazzup/api.ts`, `kviz/client/src/pages/crm/ChatsPage.tsx`.
- SQL не нужен. Факт 30.11 после деплоя ТЗ 118: сообщение пришло в Wazzup, в CRM «Чатов нет», `GET /kviz/api/chats?limit=50` (и `filter=unread`, `filter=no_client`) → 500.
- Сверить с документацией Wazzup API v3 (https://wazzup24.com/help/api-en/ , вебхуки https://wazzup24.com/help/webhooks) имена полей — делать по доке.

═══════════════════════════════════════════

ЧАСТЬ 1 — Список чатов 500

- Причина: в `GET /kviz/api/chats` (`src/http/chats.ts`, ~стр. 609) join `client:crm_clients!client_id(id, name, surname, patronymic)` — таких колонок у `crm_clients` нет, ФИО хранится в `full_name`.
- Заменить на `client:crm_clients!client_id(id, full_name, phone)`. На клиенте (`ChatsPage.tsx`, тип `client` и функция имени ~стр. 21 и 69) — `full_name`.
- Проверить ВСЕ select'ы в `chats.ts`, `ChatsPage.tsx`, кнопках «Чат» и разделе «Агрегатор» на реальные колонки (`information_schema.columns`, CLAUDE.md §2): `crm_clients`, `crm_leads`, `crm_funnel_stages`, `crm_lead_activity`, `crm_chats`, `crm_chat_messages`.
- Поиск в списке чатов: добавить поиск по ФИО привязанного клиента (сначала id клиентов по `full_name ilike`, затем `client_id.in.(…)` в `.or()`). Пустые `digits` не подставлять в `phone.ilike` (сейчас `phone.ilike.%%` совпадает со всем).
- Ответ 500 — понятный русский текст, сырая ошибка — в лог (`console.error('[chats] …')`), как требует CLAUDE.md.

═══════════════════════════════════════════

ЧАСТЬ 2 — Поля вебхука Wazzup

- `processMessage`: id сообщения в Wazzup v3 — `messageId`, не `id`. Сейчас `String(msg.id ?? '')` = пустая строка → первое сообщение пишется с `wazzup_message_id=''`, все следующие считаются дублями и пропускаются. Исправить на `msg.messageId`. Если `messageId` пуст — НЕ искать дубль по пустой строке и писать `wazzup_message_id = null`.
- Аватар контакта — `contact.avatarUri` (не `avatar`). Имя — `contact.name`. Проверить по доке остальные поля: `dateTime`, `chatType`, `chatId`, `channelId`, `type`, `isEcho`, `text`, `contentUri`, `authorName`, `status`, `quotedMessage`.
- `processStatus`: id — `messageId` (не `id`); ошибка — объект `error` (`error.error`, `error.description`) → `error_text`. Значения статусов по доке.
- Эхо собственных сообщений: если пришло `isEcho=true` и `messageId` уже есть в `crm_chat_messages` — только обновить статус; если в теле есть `crmMessageId` и строка с таким `id` существует — дописать ей `wazzup_message_id` и не создавать дубль.
- Разовая чистка в коде не нужна: если в базе есть строка с `wazzup_message_id=''`, обновить её на null (одним update при старте или в этом же коммите через сервисную функцию — без SQL-файлов).
- Временный диагностический лог: первые 20 тел вебхука после старта сервера — `console.log('[wazzup] webhook body', JSON.stringify(body).slice(0, 2000))` (телефоны в логе маскировать до последних 4 цифр). В aggregator.md записать «убрать после проверки».

═══════════════════════════════════════════

ЧАСТЬ 3 — Каналы и вебхук в Настройках

- `getChannels()` (`src/core/wazzup/api.ts`): `GET /v3/channels` отдаёт массив, а код читает `data.channels` → пусто. Поддержать оба варианта (массив или `{channels}`), поля по доке: `channelId`, `transport`, `plainId`, `state`.
- Раздел «Агрегатор»: если в списке один WhatsApp-канал и `channel_id` пуст — подставить его автоматически при сохранении. Показать рядом с кнопкой «Подключить вебхук»: «Вебхук подключён <дата>» или «Не подключён» (жёлтым).
- «Подключить вебхук»: после `PATCH /v3/webhooks` вызвать `GET /v3/webhooks` и показать, что адрес установлен (без секрета). Ошибку Wazzup — понятным текстом.
- **`updated_by` — uuid, а не имя.** В `crm_aggregator_settings.updated_by` (FK → `app_users.id`) код пишет `session.display_name` (`chats.ts` ~стр. 997 и ~1050) → update падает молча, `webhook_set_at` и настройки не сохраняются (факт 30.11: в базе 0 сообщений). Писать `session.id`. У всех `update/insert` в `chats.ts` проверять `error` и логировать; пользователю — понятный текст.
- Диагностика вебхука в разделе «Агрегатор»: кнопка «Проверить вебхук» → `GET /v3/webhooks` → показать, какой адрес стоит в Wazzup (хост и путь, без секрета) и совпадает ли с нашим; плюс «Последнее сообщение получено: <дата>» (max `created_at` из `crm_chat_messages`, direction `in`).
- В `POST /hooks/wazzup` при неверном secret — `console.warn('[wazzup] webhook 401: bad secret')` (без значения секрета), чтобы это было видно в логах Render.
- Пока `channel_id` не выбран, вебхук всё равно принимает сообщения любого канала (не фильтровать по channel_id при приёме).

═══════════════════════════════════════════

ЧАСТЬ 4 — Проверка, документация, коммит

- `npm run build` без ошибок.
- «Что проверить Сергею»: (1) Настройки → Агрегатор — виден номер Wazzup, статус «Вебхук подключён»; (2) написать 2–3 сообщения на номер — в «Чатах» чат появился без перезагрузки, все сообщения на месте, бейдж непрочитанных; (3) в «Новые заявки / Неразобранные» одна заявка; (4) ответить из CRM — статус меняется на ✓✓.
- Приветствие на скрине Сергея отправил сам Wazzup (его встроенный автоответ), не CRM: наш `greeting_enabled=false`. В отчёте напомнить: чтобы не было двух приветствий, оставить одно — либо в Wazzup, либо в Настройки → Агрегатор.
- Обнови `docs/modules/aggregator.md` (Сделано, Открытые баги, Ключевые решения — правильные имена полей Wazzup), `docs/STATE.md` и `docs/QUEUE.md` по разделу 8 CLAUDE.md.

```
npm run build
git add -A
git commit -m "task 118.1: chats list 500 (full_name), Wazzup messageId/avatarUri/statuses, channels array"
git push origin main
```
