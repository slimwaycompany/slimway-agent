# Модуль: Лента, уведомления, идеи

Чат в claude.ai: «Агент и овчарка» · Файл: `docs/modules/feed.md`

## Назначение
Лента сотрудников (посты, реакции, комментарии, опросы, благодарности, ДР/годовщины), колокольчик уведомлений в оболочке, сокровищница идей.

## Где код

### Сервер
- `src/http/feed.ts` — все API: лента, реакции, комментарии, важное («Прочитал»), опросы, сотрудники (picker), уведомления, идеи; `runFeedAuto()` — ДР/годовщины
- `src/lib/notify.ts` — утилита `notify(userIds, opts)`: insert в `app_notifications` + `emitLive({topic:'notify'})`
- `src/core/almatyNow.ts` — `almatyNow(): Date` shifted +5 h, используй `getUTC*` методы
- `src/index.ts` — `mountFeedRoutes(app)`, `/run/feed-auto`, startup `runFeedAuto()`
- `src/http/crm.ts` — `notify()` вызывается при создании и решении заявки на возврат

### Клиент (React)
- `kviz/client/src/pages/crm/FeedPage.tsx` — лента: форма поста (пост/благодарность/опрос), карточки постов, реакции, комментарии, опрос, «Прочитал»
- `kviz/client/src/pages/crm/IdeasPage.tsx` — идеи: форма (анонимно), фильтры по статусу/сортировке, лайки, управление статусом (для `ideas.manage`)

### Оболочка (shell)
- `src/http/shell.ts` — рендер feed-pane, ideas-pane, bell-wrap, feed-btn, ideas-btn в HTML; права `feed.main`, `ideas.main`
- `public/shell-app.js` — `showTab('feed')`, `showTab('ideas')`; bell dropdown: `setBellBadge`, `fetchBellCount`, `loadBellNotifications`, `openBellPanel`, `closeBellPanel`; SSE relay `notify` → `fetchBellCount`

## Таблицы
- `staff_feed_posts` — посты; `kind in ('post','birthday','anniversary','thanks','poll')`, `auto_key` для дедупликации автопостов (`birthday:uid:yyyy`, `anniversary:uid:yyyy`, `idea_implemented:id`)
- `staff_feed_reactions` — emoji-реакции (upsert не нужен — toggle через delete/insert)
- `staff_feed_comments` — комментарии, soft delete (`deleted_at`)
- `staff_feed_reads` — кто прочитал важный пост (`unique(post_id, user_id)`)
- `staff_feed_poll_votes` — голоса в опросах; delete+insert при переголосовании
- `staff_ideas` — идеи; `status in ('new','accepted','in_progress','implemented','rejected')`; `is_anonymous` → `author_id/author_name = null`
- `staff_idea_likes` — лайки идей (toggle)
- `app_notifications` — уведомления; `kind in ('refund_new','refund_decided','idea_status','post_important','post_comment','thanks','birthday','system')`; `read_at` = прочитано; запрос по `user_id` + `is('read_at', null)` для счётчика
- Supabase Storage: бакет `staff-feed` (private); подписанные URL на 1 ч (`createSignedUrl(path, 3600)`)

## Права (PERM_CATALOG)
- `feed.main` — доступ к ленте (view/edit)
- `feed.moderate` — управление: закреп, важность, удаление чужих, список прочитавших
- `ideas.main` — доступ к идеям (view/edit)
- `ideas.manage` — смена статуса, комментарий, награда

Пресеты по должностям: все должности имеют `feed.main view` и `ideas.main view`; `manager/admin` — edit + moderate/manage.

## Ключевые решения
- Колокольчик — vanilla JS в оболочке (не iframe), dropdown выровнен вправо в `ua-wrap`. Бейдж обновляется: 1) при загрузке, 2) каждые 60 сек, 3) по SSE-событию `notify` через `postMessage` от shell.
- Идеи — не вкладка в ряду, доступны только через кнопку 💡 в шапке; на мобиле — через drawer (обычная вкладка showTab).
- Лента первой в ряду вкладок (до Менеджера).
- Автопосты `/run/feed-auto` — крон раз в сутки в 08:00 UTC+5; дедупликация по `auto_key`; запускается и при старте сервера.
- Пагинация ленты: `before=<created_at>` + `limit=20`, pinned идут первыми через Supabase `order('is_pinned', desc)`.
- Файлы: upload → Supabase Storage path → подписанный URL при каждом GET /posts.
- Анонимные идеи: `author_id/author_name = null` в базе; `is_mine` на клиенте вычисляется только если `!is_anonymous && author_id === myId`.
- Уведомления при возврате: query `app_user_permissions` по `bp.refunds_approve` + `app_users` по `role='admin'` — покрывает прямые права и роль.

## Открытые баги
_Нет_

## Следующее
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 164: визуал Ленты по образцу (запись 04.12 ниже).
- **04.12.2026 — визуал Ленты «1 в 1 как на образце, только наши цвета» (Сергей: «лента работает»; ТЗ по команде «собирай»).** Образец: `docs/modules/screens/lenta-obrazec.png`. Цвета, шрифт, радиусы, тени — только токены системы (`public/ui/tokens.css`, светлая и тёмная тема), без синего фона образца.
  - **Поле публикации сверху** — карточка с вкладками-заголовками капсом: «СООБЩЕНИЕ», «ЗАДАЧА» (создаёт карточку в канбане, ТЗ 130), «СОБЫТИЕ» (дата/время, название — для виджета «Ближайшие события»; нужна таблица событий), «ОПРОС», «ЕЩЁ ▾» (Спасибо коллеге, Важное). Под вкладками — однострочное поле «Написать сообщение…», раскрывается по клику.
  - **Строка заголовка:** крупное «Лента» + поле «Фильтр + поиск» (иконка лупы справа; фильтр: автор, тип, важные, мои) + кнопка «•••» (настройки ленты).
  - **Карточка поста:** аватар круглый слева, «Имя Фамилия › Всем сотрудникам» (адресаты), время («Вчера, 23:09»); справа «•••» и булавка (закрепить). Важный пост — цветная плашка-блок внутри карточки (пастельный фон, крупная иконка «i» в круге справа сверху + большая полупрозрачная «i» водяным знаком), заголовок жирным, текст; внизу плашки — ✔ «С сообщением ознакомлен, уже подтвердили прочтение …» (до нажатия — кнопка «Ознакомлен»). Под карточкой строка действий текстом: «Нравится», «Комментировать», «Не следить», «Ещё», счётчик просмотров 👁 N; ниже — аватар + поле «Добавить комментарий».
  - **Правая колонка виджетов** (на мобиле — уходит вниз/в свайп-панель), каждый — отдельная скруглённая карточка с цветной вертикальной чертой у заголовка и «+» справа:
    - **На смене сейчас:** кружок-индикатор с числом, аватары, «Работают N · Завершили N» (из staff_shifts/отметок).
    - **Ближайшие события:** иконка календаря с днём недели и числом, название, «завтра, 11:40 – 12:40».
    - **Бизнес-процессы:** «Ждут реакции N», «Мои процессы N» (возвраты ТЗ 121 сейчас, дальше — новые БП).
    - **Мои задачи:** «Делаю / Помогаю / Поручил / Наблюдаю» с числами (канбан ТЗ 130: исполнитель / соисполнитель / автор / наблюдатель — в канбане нужны роли «помогаю» и «наблюдаю»).
    - **Популярное:** посты с наибольшим числом реакций/просмотров за неделю (аватар, автор, заголовок).
  - Нужно в данных: просмотры поста (счётчик), «Не следить» (отписка от уведомлений по посту), адресаты поста (всем / отдел / сотрудники), события (новая таблица), роли в карточке задачи (соисполнители, наблюдатели).
- Добавить крон `/run/feed-auto` в cron-job.org (ежедневно 08:00 UTC+5, CRON_SECRET)
- Поля `birth_date`, `hired_on` в карточке сотрудника (`StaffPage.tsx`) — ТЗ 130

## Сделано

### 04.12.2026 · task 129 · Лента, колокольчик, идеи

**Сервер:**
- `src/lib/notify.ts` — утилита `notify(userIds, opts)`
- `src/core/almatyNow.ts` — новый helper: `Date` в UTC+5
- `src/http/feed.ts` — все API: `mountFeedRoutes` + `runFeedAuto`; уведомления о важном посте, благодарности, комментарии; `/kviz/api/notifications/*`, `/kviz/api/ideas`, `/kviz/api/feed/upload` (Supabase Storage)
- `src/index.ts` — `/run/feed-auto`, `mountFeedRoutes`, startup call
- `src/http/crm.ts` — `notify` при refund_new и refund_decided
- `src/core/permissions.ts` — `feed.*`, `ideas.*` в PERM_CATALOG + TAB_BLOCK + POSITION_PRESETS

**Оболочка:**
- `src/http/shell.ts` — Лента-пэйн (первый), Идеи-пэйн (кнопка), колокольчик-dropdown
- `public/shell-app.js` — `showTab('feed/ideas')`, bell JS, SSE relay для `notify`

**React:**
- `kviz/client/src/pages/crm/FeedPage.tsx` — форма, лента, реакции, комментарии, опросы, «Прочитал»
- `kviz/client/src/pages/crm/IdeasPage.tsx` — форма (анонимно), список, лайки, управление
- `kviz/client/src/App.tsx` — маршруты `/crm/feed`, `/crm/ideas`
