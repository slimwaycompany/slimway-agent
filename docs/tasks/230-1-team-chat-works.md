Модуль: team-chat (задевает ui)

ТЗ 230.1. Чат сотрудников: починить данные, реалтайм и действия. Вид по макету будет следующим, в ТЗ 230.2, здесь его не трогать.
Делать сразу после 231, раньше 232. Перед ТЗ выполнен SQL-230.1.
Общие правила: файлы SQL не создавать, имена таблиц и колонок брать только из этого ТЗ и из кода, новых не придумывать. Номера строк даны на 05e129a, искать по имени маршрута. Перед работой git log и git status.

Что сломано. Список чатов приходит из функции базы team_chat_list, и сервер отдаёт её строки как есть: chat_id, name, last_body, last_at. Экран ждёт другие имена: id, display_name, last_message, updated_at. Поэтому у всех чатов id пустой: вместо имён «—», выделены все строки сразу, ни один чат не открывается. Проверено отрисовкой: с правильными именами полей тот же экран работает. Дальше в списке то, что сломано по той же причине или молча.

═══════════════════════════════════════════
ЧАСТЬ 1 — Один вид данных для сервера и экрана
═══════════════════════════════════════════
- Новый файл src/http/teamChatDto.ts, чистые функции без базы и Express: toChatItem и toMessage. Все маршруты и все живые события отдают чаты и сообщения только через них. Сырые строки базы наружу не отдавать.
- ChatItem (ровно эти поля, такие же в kviz/client/src/pages/crm/team-chat/helpers.ts):

```ts
export interface ChatItem {
  id: string;                    // team_chat_list.chat_id
  kind: 'dm' | 'group' | 'channel' | 'notes';
  display_name: string;          // dm: имя собеседника; notes: «Заметки»; остальные: name, пусто = «Без названия»
  description: string | null;
  photo_url: string | null;      // dm: фото собеседника, group и channel: photo_path чата
  partner_id: string | null;
  role: 'owner' | 'admin' | 'member';
  rights: Record<string, boolean>;
  settings: Record<string, unknown>;
  audience: 'all' | 'units' | 'members';
  is_pinned: boolean; is_archived: boolean; is_muted: boolean; muted_until: string | null;
  unread: number;                // marked_unread при нуле даёт 1
  marked_unread: boolean;
  mentions: number;
  member_count: number;
  last_read_id: number;
  others_read_id: number;        // null из базы = 0
  updated_at: string;            // last_at
  last_message: { id: number; kind: string; body: string | null; file_name: string | null;
                  sender_id: string | null; sender_name: string; created_at: string } | null; // last_id null = null
}
```

- Message: поля как в helpers.ts, плюс client_key, mentions, duration_sec, is_silent, fwd_chat_id, fwd_message_id, fwd_sender_name, sender_photo_url, sender_position (название должности). id и reply_to всегда числа (bigint). reactions: Record<emoji, { count: number; mine: boolean; names: string[] }>. Поле forwarded_from больше не использовать. У удалённого body, file_path и file_name равны null.
- Имена, фото и должности брать одним запросом на список: app_users (id, display_name, photo_path, position_id), app_positions (id, name). Фото сотрудника: getPhotoUrl из src/http/profile.ts (экспортировать), результат там уже кэшируется. Собеседника уволили: имя показываем.
- GET /team-chat/chats, POST /team-chat/chats (новый, найденный dm и найденные notes) и событие chat возвращают ChatItem целиком. Сейчас POST отдаёт сырую строку, а найденный чат отдаёт только id и kind.
- Найденные notes искать через limit(1), а не maybeSingle: при двух чатах «Заметки» maybeSingle даёт ошибку, и создаётся третий.
- Ошибку rpc team_chat_list писать в лог. Старый обход (отдельный счётчик на каждый чат) удалить: SQL-222 выполнен. При ошибке отвечать 500 с текстом, экран показывает её и кнопку «Повторить».
- Тест src/http/teamChatDto.test.ts, добавить в npm test. Вход: строка со всеми колонками team_chat_list (chat_id, kind, name, description, photo_path, settings, audience, role, rights, is_pinned, is_archived, is_muted, muted_until, marked_unread, last_read_id, partner_id, member_count, unread, mentions, last_id, last_kind, last_body, last_file_name, last_sender_id, last_at, others_read_id) для dm, group, channel, notes и пустого чата. Проверить: id не пустой, display_name не пустой, набор ключей ответа ровно как в ChatItem.
- Экран: если у чата нет id, не показывать его и писать console.error. Сравнение выбранного только при непустом selectedId.

═══════════════════════════════════════════
ЧАСТЬ 2 — Живые события
═══════════════════════════════════════════
Сейчас сервер шлёт message.edited, message.deleted, message.pinned, poll.vote, poll.closed, members.changed, chat.new без поля id, а экран ждёт id и другие названия. Поэтому на любое событие, даже «прочитано», он заново грузит всё.
- Каждое событие темы team-chat: { topic, action, id: chatId, by, users, data }. id обязателен всегда. users только участники чата, у которых left_at пустой.
- Действия и data, других не заводить:

| action | data |
|---|---|
| message | Message целиком |
| edited | { id, body, edited_at } |
| deleted | { id } |
| pinned | { id, is_pinned } |
| reaction | { id, user_id, name, emoji, removed } |
| read | { user_id, last_read_id } |
| typing | { user_id, name, kind } |
| poll | { id, poll }, без my_votes: у каждого свои, экран оставляет свои прежние |
| comment | { parent_id, message } |
| chat | { reload: true }, экран берёт GET /chats и обновляет строку |
| members | {} |
| removed | {}, получает только убранный из чата |

- Сделать одну функцию emitChat(chatId, action, data, opts) и вызывать только её. Тип action общий в teamChatDto.ts.
- Экран меняет одно сообщение или одну строку списка. Новое сообщение поднимает чат вверх, меняет last_message и увеличивает unread, если чат не открыт или окно не на экране. Полная загрузка только при первом открытии, при topic «*» (после сна вкладки) и после обрыва: GET /chats и GET /messages?after=<последний id>.
- Своё сообщение приходит и ответом, и событием: искать двойника по id и по client_key.
- В useTeamChat обработчик держит selectedId в ref, чтобы событие не попало в старый чат. Ответ GET /messages от уже закрытого чата отбрасывать.

═══════════════════════════════════════════
ЧАСТЬ 3 — Сообщения
═══════════════════════════════════════════
- GET /messages: сортировка и страницы по id, а не по created_at. before и after это id. Экран сейчас шлёт дату.
- Не отдавать: id не больше cleared_id и visible_from_id участника и строки из team_message_hidden этого сотрудника. То же в pinned, media и поиске. Сейчас «Удалить у себя» и «Очистить историю» ничего не меняют.
- Реакции брать из team_message_reactions (message_id, user_id, emoji) одним запросом на страницу и отдавать в reactions. Сейчас они сохраняются, но никогда не показываются.
- Прочитано: экран шлёт { last_read_id: id последнего видимого сообщения }, когда чат открыт и окно на экране (document.visibilityState), не чаще раза в секунду. Сервер обновляет last_read_id только вперёд, last_read_at и marked_unread = false. Сейчас номер не шлётся, и счётчик непрочитанных не гаснет никогда.
- Галочки: одна, когда сообщение принято сервером, две, когда others_read_id не меньше id.
- Отправка сразу: сообщение появляется с client_key (crypto.randomUUID) и часиками, после ответа галочка. Ошибка: красный значок, «Повторить» (тот же client_key) и «Удалить». Текст из поля при ошибке не терять.
- Каждый запрос проверять на ok: при ошибке toast с текстом сервера. Касается отправки, правки, удаления, закрепа, реакций, настроек, участников, опросов, отложенных. При правке сообщения поле очищать только после ok.
- В POST /messages от сотрудника принимать kind только text, image, video, file, voice. system и poll создаёт только сервер.
- В группе сервер проверяет settings.write: admins значит пишут владелец и админы. Сейчас настройка сохраняется, но не действует.
- Закреплять могут владелец и админ, остальные только при settings.pin = all. В личном чате оба. То же при откреплении.
- Правка: проверять ошибку update, body до 8000 знаков.

═══════════════════════════════════════════
ЧАСТЬ 4 — Без звука, отложенные, настройки, уведомления
═══════════════════════════════════════════
- is_silent (team_messages) и updated_at (team_scheduled_messages) теперь есть в базе. Проверить, что «Без звука» отправляется, а отложенное уходит через runScheduledTeamChat и событие несёт Message целиком. is_silent из payload переносить.
- «Отправить сейчас» у отложенного отправляет сразу, а не ждёт минуту.
- PATCH settings: для all и members писать audience_unit_ids = [] (колонка NOT NULL, сейчас туда уходит null, и настройки не сохраняются). audience: all, units, members. Для units добавить выбор отделов из GET /team-chat/org-units, без отдела не сохранять.
- settings сливать с сохранёнными, а не заменять. Ключи: write (all, admins), media, invite (admins, all), reactions (all, none), history, pin (admins, all), topics, comments, open.
- Новое сообщение, когда чат закрыт или открыт другой: карточка внизу справа (имя, текст, 5 секунд, клик открывает этот чат) и звук сообщения через window.ui.playSound. Для чата без звука и для is_silent ни карточки, ни звука. Своё сообщение не уведомляет. Делать в public/shell-app.js, в обработчике live, картинки и текст ставить через textContent.
- Клик по карточке и «Написать» открывают чат по id или partner_id, даже если окно ещё не загружено.

═══════════════════════════════════════════
ЧАСТЬ 5 — Действия, которые сейчас ничего не делают
═══════════════════════════════════════════
- «Переслать»: окно выбора чатов с поиском, можно несколько. Сервер: POST /team-chat/forward { from_chat_id, message_ids, to_chat_ids, comment }. Проверить доступ к исходному чату и право писать в каждый целевой. Создать сообщение с fwd_chat_id и fwd_message_id, над текстом «Переслано от <имя>». Файл скопировать в папку нового чата (storage copy в bucket team-chat): ссылка выдаётся только по папке своего чата.
- «Кто прочитал»: GET /chats/:id/messages/:msgId/readers, участники с last_read_id не меньше id, без автора. Только своё сообщение или владелец и админ.
- «Создать задачу»: открыть то же окно постановки, что в разделе «Задачи», с текстом сообщения.
- Поиск внутри чата: GET /chats/:id/search?q=, от 2 знаков, 50 последних, клик ведёт к сообщению. Для перехода к старому: GET /messages?around=<id>.
- Упоминания: ввод @ показывает участников, их id уходят в mentions. Сервер оставляет только участников чата.

═══════════════════════════════════════════
ЧАСТЬ 6 — Проверка, документы, коммит
═══════════════════════════════════════════
- Тесты: toChatItem и toMessage, settings.write и pin, cleared_id и скрытые не отдаются, last_read_id только растёт. Проверку прав вынести в чистые функции teamChatLogic.ts.
- Поиском убедиться, что на экране не осталось имён edit, delete, forwarded_from, а на сервере emitLive с темой team-chat вызывается только из emitChat.
- Обнови docs/modules/team-chat.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md. Статус модуля в STATE.md поставить 🟡 до 230.2.
- В отчёте честно: что сделано, что нет, по каждой части. Перед коммитом git status: добавить каждый новый файл, чужие незакоммиченные файлы не добавлять.

Что проверить Сергею (в двух браузерах, под двумя сотрудниками):
- у чатов есть имена, выделен один, чат открывается;
- сообщение приходит второму сразу, без обновления, счётчик гаснет после прочтения, появляются две галочки;
- реакция видна обоим;
- «Удалить у себя» и «Очистить историю» работают;
- настройки группы сохраняются, «пишут только админы» действует;
- сообщение без звука и отложенное на две минуты вперёд уходят.

```
npm run build
npm test
git status
git add src/http/teamChat.ts src/http/teamChatDto.ts src/http/teamChatDto.test.ts src/http/teamChatLogic.ts src/http/teamChatLogic.test.ts src/http/profile.ts package.json public/shell-app.js kviz/client/src/pages/crm/team-chat docs/modules/team-chat.md docs/STATE.md docs/QUEUE.md
git commit -m "task 230.1: чат сотрудников, данные, реалтайм, действия"
git push
```
