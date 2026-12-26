# Модуль: Лента, уведомления, идеи

Чат в claude.ai: «Агент и овчарка» · Файл: `docs/modules/feed.md`

## Сделано

### 26.12.2026 · task 238 · Превью ссылок, крупные вложения в PostCard, умный поиск в оболочке

- **`src/http/linkPreview.ts`** (новый) — `GET /kviz/api/link-preview?url=…`: SSRF-защита (DNS-lookup + isPrivateIp + redirect:'manual' до 3 хопов + 5с таймаут + 512 КБ), парсинг OG-тегов, кэш в `app_link_previews` (7д ok / 1ч error), rate-limit 30 req/min per user, guard на 42P01.
- **`src/http/kviz.ts`** — смонтирован `buildLinkPreviewRouter()`.
- **`kviz/client/src/pages/crm/feed/PostCard.tsx`** — `FeedAttachments`: одно изображение до 480px, сетка 2×2 с +N overlay, лайтбокс (Escape/←/→/скачать), video controls, файл-карточки. `LinkPreviews`: карточки OG-превью (до 3 на пост), `useLinkPreviews` хук.
- **`kviz/client/src/pages/crm/feed/Composer.tsx`** — `addLink()` добавляет ссылку и сразу фетчит превью; preview-карточка вместо plain-link пока preview загружен; ×-кнопка убирает превью.
- **`kviz/client/src/tips/tips.ts`** — ключи `feed.link_remove`, `feed.lightbox`, `search.palette`.
- Таблица `app_link_previews` — SQL отдельно (Сергей).

### 26.12.2026 · task 240 · Достижения в ленте: kind='achievement', справочник, Composer, профиль

- **`src/http/feed.ts`** — `kind='achievement'` в `allowedKinds`; блок валидации: `achievement_id` обязателен, получатели (recipients) не включают автора; после вставки поста — insert в `app_user_achievements`; DELETE поста → `revoked_at` в `app_user_achievements`.
- **`src/http/profile.ts`** — `GET /kviz/api/achievements` (список для picker), `POST` и `PATCH /kviz/api/achievements/:id` (требует `feed.achievements` edit); `GET /kviz/api/profile/:userId/achievements` (guard на `42P01`).
- **`kviz/client/src/pages/crm/feed/Composer.tsx`** — вкладка «🏆 Поздравить с достижением»: picker значка, multi-select получателей, текст поздравления.
- **`kviz/client/src/pages/crm/SettingsPage.tsx`** — раздел «Достижения» в группе «Студия» (`permKey: feed.achievements`), полный CRUD.
- Таблицы: `app_achievements`, `app_user_achievements`, колонка `achievement_id` в `staff_feed_posts` — SQL-240 (Сергей).

### 25.12.2026 · task 231 · Кликабельные http-ссылки в тексте, отправка ссылок из Composer

**`kviz/client/src/components/DocLinkChip.tsx`**: `DocLinkText` теперь обнаруживает обычные http/https-URL наравне с `?open=`-чипами через единый regex. URL рендерится как `<a target="_blank" rel="noopener noreferrer">` с обрезкой финального знака препинания.

**`kviz/client/src/pages/crm/feed/Composer.tsx`**: `onBlur` поля ввода URL — сброс `linkUrl` в `links` с автоматическим добавлением `https://` если нет протокола. То же в `submit()` — незакрытый linkUrl сбрасывается в `finalLinks` перед отправкой.

### 25.12.2026 · task 221 · feed-auto теперь запускает планировщик сервера
`src/core/scheduler.ts`: задача `feed-auto` — ежедневный слот UTC+5, запускается только при `utcHour >= 8`. `runJob('feed-auto', 'cron')` вызывается из cron-эндпоинта и из планировщика; dedup через `app_scheduled_runs`.

### 25.12.2026 · task 220 · Виджет событий: единый вид строк, dedup праздников, модальные окна

`Widgets.tsx` — унифицированные строки с `dateSquare()` и значком вида; модальные окна для праздников, дней рождения, годовщин с кнопкой «Поздравить в ленте»; `firstNonFlagEmoji` (не показывает флаги 🇰🇿 как «KZ»). `EventModal.tsx` — детальное окно события: меню «⋯» с удалением, «Добавить описание», «Поздравить». `feed.ts` — `holidaysInRange` добавляет `date`; события возвращают `description, created_by, created_by_name, post_id`; dedup дублей праздник+событие по нормализованному имени и дню UTC+5.

### 24.12.2026 · task 215 · Окно идей: форма в модальном оверлее

**`kviz/client/src/pages/crm/IdeasPage.tsx`** — форма добавления идеи вынесена из inline-карточки в `position:fixed` оверлей с полупрозрачным фоном; клик по фону закрывает форму. Список идей больше не содержит встроенного блока формы. Компонент использует только токены темы — нет жёстких rgba/hex.

### 24.12.2026 · task 210 · События на 3 месяца, автопоздравления, праздники

**`src/http/feed.ts`** — `HolidayEntry` интерфейс и `DEFAULT_HOLIDAYS` (13 праздников КЗ: 11 ежегодных + Ораза и Курбан 2027); `getHolidays(branchId)` из `crm_settings` ключ `feed.holidays`; `holidaysInRange(holidays, todayMs, rangeDays, yyyy)` — разворачивает yearly по году с учётом переноса дня; виджет `/kviz/api/feed/widgets` расширен до 90 дней (birthdays, anniversaries, holidays); добавлены `widgetAnniversaries` из `staff_feed_posts` (kind=anniversary, 90 дней); `runFeedAuto()` — newcomer-поздравления (нанятые в окно ±7 дней, batch fetch позиций и филиалов, `auto_key='newcomer:<id>'`) и holiday-поздравления (match today MM-DD/YYYY-MM-DD, `auto_key='holiday:<date>:<code>'`, `FIRST_BRANCH_ID`); новые эндпоинты `GET/PUT /kviz/api/settings/holidays` (право `feed.moderate`, upsert в `crm_settings`).

**`kviz/client/src/pages/crm/feed/Widgets.tsx`** — интерфейсы `Anniv` и `Holiday`; `eventsExpanded` state; объединённый список 4 типов (event/birthday/anniversary/holiday); группировка «Сегодня» / «На этой неделе» / название месяца; по умолчанию 7 строк + «Показать все (N)»; клик birthday/anniversary → `open-profile` postMessage; пустое состояние «На 3 месяца событий нет».

**`kviz/client/src/pages/crm/SettingsPage.tsx`** — секция `'holidays'`; nav-группа «Студия»: `{ id:'holidays', label:'Праздники', Icon:CalendarDays, permKey:'feed.moderate' }`; `HolidaysSection` компонент: загрузка/сохранение списка праздников, `HolRow` (enabled, name, date, text), группы «Ежегодные» и «Разовые».

**`kviz/client/src/tips/tips.ts`** — 5 новых ключей: `feed.widget.show_all`, `settings.holiday.name`, `settings.holiday.date`, `settings.holiday.text`, `staff.hired_on`.

### 24.12.2026 · task 207 · Переходы кнопок ленты на вкладки

Кнопки в `Widgets.tsx` («Бизнес-процессы», «Мои задачи») и `MyDay.tsx` (расписание, отчёты, сущности) слали `{type:'sw-tab'}` и `{type:'open-entity'}`, но `shell-app.js` эти типы не обрабатывал. Обработчики добавлены в `public/shell-app.js` (см. ui.md).

### 24.12.2026 · task 204 · Раскладка ленты 3-4-3; табы профиля по макету

**`kviz/client/src/pages/crm/FeedPage.tsx`** — сетка трёх колонок: `'minmax(0,3fr) minmax(0,4fr) minmax(0,3fr)'` (было `3fr / 4fr / 3fr`; заменено на `minmax(0,...)` чтобы колонки не выходили за ширину контейнера).

**`kviz/client/src/pages/crm/ProfilePage.tsx`** — убраны `PageHeader` и кнопка «← Назад»; табы профиля переведены на заполненный pill-стиль: контейнер `var(--surface-muted)` с бордером, активный таб `var(--seg-on-bg)/var(--seg-on-text)`, высота 34px.

### 24.12.2026 · task 186 · Защита данных профиля: isHeadOf, canSeePrivate, staffSchedule ACL, docs print
- **`src/http/profile.ts`** — `isHeadOf(viewerId, targetId)` обходит `app_org_unit_members` + `loadOrgTree` вверх по цепочке parent_id; `checkPrivateAccess` сведён к self / admin / staff.profile_admin / isHeadOf; `buildProfile`: phone, непубличные контакты и смены только при `canSeePrivate`; ответ включает `can_see_private`. Безопасный PATCH контактов: проверить все (вид, значение, ≤200 симв., ≤20 шт.) → вставить новые → удалить старые по id. Удаление фото: очистить DB перед Storage. Текст ошибки: «5 МБ».
- **`src/http/staffSchedule.ts`** — `GET /staff/:id/schedule`, `/preview`, `/staff-schedule/plan-fact`: доступ self / admin / isHeadOf / rights; `limitRange()` режет период до 92 дней; `isValidDate()` проверяет YYYY-MM-DD. Для plan-fact «Личный» охват сам подставляет userId.
- **`src/http/docs.ts`** — `POST /docs/render/absence_act|explanatory` требует `staff.print_acts` print (admin обходит).
- **`kviz/client/src/pages/crm/StaffPage.tsx`** — `ActsPrintSection` скрывается без `useCan('staff.print_acts', 'print')`.
- **`kviz/client/src/pages/crm/ProfilePage.tsx`** — `useBreakpoint` вместо `window.innerWidth`; токены `--surface`/`--text`/`--success`/`--danger`; vk/facebook/tiktok/site в списке видов контактов.
- **`public/shell-app.js`** — `openProfileOverlay(url, name)`: заголовок из `name`; `open-profile` постмессейдж: принимает `{type:'open-profile', id}`, валидирует uuid, открывает overlay.

### 23.12.2026 · 5ca766d · Лента по макету: раскладка, мой день, студия, фильтры, важное, фото авторов, виджеты
- **FeedPage.tsx** — полный перевод: 1fr/3fr/1fr сетка (desktop), showSides toggle, FilterRow с быстрыми кнопками (Все/Важные/Мне/События/Опросы) + поиск 300 мс + GearDropdown; section=top/list загрузка; ImportantBlock (warning-soft, кнопка «Прочитано»); NewBanner («Новых сообщений: N ↑»); compound cursor пагинация; `<MyDay />` без пропсов.
- **MyDay.tsx** — полная перезапись: новые интерфейсы ShiftInfo/PlanItem/StudioToday; параллельная загрузка `/feed/my-day` + `/feed/studio-today`; план 5 строк + раскрытие; шкала выручки; useLive throttle 5 с; cooldown ref.
- **PostCard.tsx** — Avatar 40px для автора и 28px для комментариев; click → open-profile через postMessage; `author_photo_url`/`user_photo_url` от сервера.
- **Composer.tsx** — свёрнутое состояние: аватар + «Написать сообщение…» + кнопки (Сообщение/Файл/Событие/Опрос/Задача/Процесс/Ещё ▾); autoFocus убран; «Файл» открывает file input без раскрытия; «Процесс» → postMessage bp; добавлен prop `canBp`.
- **Widgets.tsx** — AvatarList с photo_url (img или буквы); «В сети N» в карточке «На смене»; объединённый список событий + ДР (birthdays от сервера); BP-ссылки → postMessage; `online`/`birthdays` в интерфейсе WidgetData.
- **feed.ts (сервер)** — комментарии: batch-fetch user_photo_url; виджеты: on_shift.people с photo_url; birthdays next 7 days; popular audience filter; online: count+people; compound cursor + section=top/list для постов.
- **tips.ts** — новые ключи: feed.myday.plan, feed.myday.studio.*, feed.filter.*, feed.important.read, feed.new_messages.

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
- `kviz/client/src/pages/crm/FeedPage.tsx` — лента: двухколонка (десктоп), strip (планшет), аккордеон (телефон); фильтры; оптимистичные реакции
- `kviz/client/src/pages/crm/feed/Composer.tsx` — форма поста: 6 вкладок, AudiencePicker, Event-форма
- `kviz/client/src/pages/crm/feed/PostCard.tsx` — карточка: аватар, action bar, IntersectionObserver просмотры, важный пост с водяным знаком
- `kviz/client/src/pages/crm/feed/Widgets.tsx` — 5 виджетов, обновление 60 с
- `kviz/client/src/pages/crm/IdeasPage.tsx` — идеи: форма (анонимно), фильтры по статусу/сортировке, лайки, управление статусом (для `ideas.manage`)

### Оболочка (shell)
- `src/http/shell.ts` — рендер feed-pane, ideas-pane, bell-wrap, feed-btn, ideas-btn в HTML; права `feed.main`, `ideas.main`
- `public/shell-app.js` — `showTab('feed')`, `showTab('ideas')`; bell dropdown: `setBellBadge`, `fetchBellCount`, `loadBellNotifications`, `openBellPanel`, `closeBellPanel`; SSE relay `notify` → `fetchBellCount`

## Таблицы
- `staff_feed_posts` — посты; `kind in ('post','birthday','anniversary','thanks','poll','event','achievement')`, `auto_key` для дедупликации; `audience_kind in ('all','units','users')`, `audience_unit_ids uuid[]`, `audience_user_ids uuid[]`, `view_count int`, `achievement_id uuid FK→app_achievements` (task 240, SQL-240)
- `app_achievements` — справочник значков: `id, code, name, description, emoji, color, sort, is_active` (task 240, SQL-240)
- `app_user_achievements` — выданные значки: `id, user_id, achievement_id, post_id FK→staff_feed_posts, comment, given_by, given_by_name, created_at, revoked_at, revoked_by_name` (task 240, SQL-240)
- `staff_feed_reactions` — emoji-реакции (upsert не нужен — toggle через delete/insert)
- `staff_feed_comments` — комментарии, soft delete (`deleted_at`)
- `staff_feed_reads` — кто прочитал важный пост (`unique(post_id, user_id)`)
- `staff_feed_poll_votes` — голоса в опросах; delete+insert при переголосовании
- `staff_feed_views` — кто и когда просмотрел пост (`unique(post_id, user_id)`)
- `staff_feed_mutes` — отписки от уведомлений по посту (`unique(post_id, user_id)`)
- `staff_events` — события; `title`, `starts_at`, `ends_at`, `place`, `description`, `is_deleted`; связаны с постом через `post_id`
- `staff_ideas` — идеи; `status in ('new','accepted','in_progress','implemented','rejected')`; `is_anonymous` → `author_id/author_name = null`
- `staff_idea_likes` — лайки идей (toggle)
- `app_notifications` — уведомления; `kind in ('refund_new','refund_decided','idea_status','post_important','post_comment','thanks','birthday','system')`; `read_at` = прочитано; запрос по `user_id` + `is('read_at', null)` для счётчика
- Supabase Storage: бакет `staff-feed` (private); подписанные URL на 1 ч (`createSignedUrl(path, 3600)`)

## Права (PERM_CATALOG)
- `feed.main` — доступ к ленте (view/edit)
- `feed.moderate` — управление: закреп, важность, удаление чужих, список прочитавших
- `feed.event_create` — создавать события в ленте (пресеты: branch_manager, company_manager, rop, CEO)
- `feed.achievements` — справочник достижений: view (видеть список) / edit (добавить, изменить) (task 240)
- `ideas.main` — доступ к идеям (view/edit)
- `ideas.manage` — смена статуса, комментарий, награда

Пресеты по должностям: все должности имеют `feed.main view` и `ideas.main view`; `manager/admin` — edit + moderate/manage.

## Ключевые решения
- **23.12.2026, решение Сергея.** Лента остаётся в три колонки, состав и карточки не менять. При переводе CRM на новый вид только шрифт (ТЗ 193, 200).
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
- Превью ссылок в комментариях и чате — не реализовано (только PostCard).
- **24.12.2026, 22:03, список Сергея (11 пунктов), ТЗ 217–221 собраны (`docs/tasks`).** ТЗ 220: п.9 единая строка событий и клик по празднику (ждём скрин). ТЗ 221: п.8 `/run/feed-auto` запускает сам сервер. Причины и решения: `docs/plan-2026-12-24-4-tz.md`.
- **24.12.2026, список Сергея (42 пункта).** ТЗ 211–215 и далее. Причины и решения: `docs/plan-2026-12-24-tz.md`.
- Добавить крон `/run/feed-auto` в cron-job.org (ежедневно 08:00 UTC+5, CRON_SECRET) — если ещё не добавлен.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - Ответы 22.12: «На смене» и «В сети» отдельно (179). Лента и профиль теперь ТЗ 186, план §7 и макет: слева «Дальше по плану» и «Студия сегодня», фильтры над лентой.
  - п.16 нет bucket staff-feed (SQL-1 выдан в чат); profile.ts удаляет старое фото до загрузки нового → ТЗ 179.
  - п.17 widgets: колонка display_name вместо user_name и фильтр branch_id, который не пишется → всегда 0; добавить «в сети» → ТЗ 179.
  - п.22 центр: убрать textMaxWidth=760; правый блок не трогать; левый MyDay пересобрать, ждём ответов → ТЗ 185.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - п.21 редизайн ленты: 100% ширины, слева 20% («Мой день»: мини-профиль, задачи/записи, ДР коллег, фильтры), центр 60%, справа 20% виджеты → ТЗ 173.
  - п.27 баг: через «+» в боковой панели событие не создаётся → ТЗ 173.
- ТЗ 165: Канбан задач — виджет «Мои задачи» в Widgets.tsx пока stub, подключить к данным.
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
- Поля `birth_date`, `hired_on` в карточке сотрудника (`StaffPage.tsx`) — ТЗ 130

## Сделано

### 23.12.2026 · task 184 · Баг is_deleted в фильтрах bp_cards

**`src/http/feed.ts`:** `is_archived` → `is_deleted` в фильтре карточек БП (mine count + union count); добавлен `.eq('is_deleted', false)` в счётчик mine.

**`src/http/important.ts`:** `is_archived` → `is_deleted` в фильтре `bp_cards`.

(Таблица `bp_cards` использует `is_deleted`, поля `is_archived` нет.)

### 22.12.2026 · task 179 · Виджет «Онлайн» с именами и фотографиями; ветка branch_id

**`src/http/feed.ts`:** виджет `GET /kviz/api/feed/widget` — `online` теперь возвращает `{count, people: [{id,name,photo_url}]}` вместо `{count}`. Фотоурлы — через `getPhotoUrl` из `profile.ts`. Фильтр `staff_shifts` переведён с хардкода `FIRST_BRANCH_ID` на динамический `activeBranchId` из сессии (с `OR branch_id IS NULL`).

**`src/http/shifts.ts`** + **`src/http/checkin.ts`:** добавлен `branch_id` в insert `staff_shifts` — без этого все сдвиги не попадали в фильтр виджета.

**`kviz/client/src/tips/tips.ts`:** добавлены подсказки `feed.widget.online`, `shell.imp.departments`, `search.field`.

### 22.12.2026 · task 173 · Лента 20/60/20, «Мой день», событие через «+», объёмные шарики ДР

**`kviz/client/src/pages/crm/FeedPage.tsx`** переписан: грид `minmax(220px,20%) 1fr minmax(240px,20%)`, sticky-колонки с `overflow-y:auto; max-height:100dvh`, кнопка «•••» скрывает/показывает боковины (localStorage `'feed.sides'`). Планшет — 2 колонки + MyDay-полоса сверху; телефон — табы «Мой день» / «Виджеты» / «Лента».

**`kviz/client/src/pages/crm/feed/MyDay.tsx`** (новый): `GET /kviz/api/feed/my-day` — мини-профиль + статус смены, задачи на сегодня (красная точка при просрочке), записи расписания (тренер = я), касания на сегодня из воронки, дни рождения коллег + BirthdayBalloons, быстрые фильтры ленты.

**`src/http/feed.ts`**: `GET /kviz/api/feed/my-day` — 5 параллельных запросов (смена, задачи, записи, касания, ДР); права `schedule.main` и `funnel.leads` определяют, что отдавать.

**`src/http/tasks.ts`**: `GET /kviz/api/tasks/my-counts` теперь возвращает `doing`/`helping` (первый элемент `assignee_ids` — делаю, остальные — помогаю); `created`, `watching`, `overdue` без изменений.

**`kviz/client/src/pages/crm/feed/EventModal.tsx`** (новый): `EventForm` — общая форма события (используется из Widgets «+» и Composer); `EventModal` — обёртка в Modal; `EventDetailModal` — просмотр + удаление (автор или мод).

**`kviz/client/src/pages/crm/feed/Widgets.tsx`**: кнопка «+» открывает `EventModal`, строка события → `EventDetailModal`; `TasksWidget` показывает Делаю/Помогаю/Поручил/Слежу/Просрочено из реальных данных.

**`kviz/client/src/pages/crm/feed/Composer.tsx`**: вкладка «event» рендерит `<EventForm>` вместо повторного кода.

**`kviz/client/src/components/BirthdayBalloons.tsx`** переписан: объёмная форма (кривые Безье), `radialGradient` + `feDropShadow`, анимация ±3° (`@keyframes bsw`), пастельная палитра 8 цветов, `prefers-reduced-motion`.

---

### 21.12.2026 · task 171 · Клик по автору → профиль

**`kviz/client/src/pages/crm/feed/PostCard.tsx`**: `useNavigate` добавлен; аватар и `author_name` при клике вызывают `navigate('/crm/profile/' + post.author_id)` если `author_id` не null.

---
### 19.12.2026 · task 169 · Очистка и история уведомлений колокольчика

- **`src/http/feed.ts`**: `GET /kviz/api/notifications` добавляет фильтр `.is('cleared_at', null)` — очищенные не попадают в счётчик/список; `POST /notifications/clear` — ставит `cleared_at` + `read_at` на все нечищеные; `POST /notifications/:id/clear` — то же для одного; `GET /notifications/history` — 30 дней, `before`-курсор, фильтр по `kind`; `runFeedAuto` чистит записи старше 30 дней.
- **`public/shell-app.js`**: bell header кнопки «Очистить» и «История»; per-row X-кнопка → `POST /notifications/:id/clear`; modal `#bell-hist-backdrop` с историей (`loadHistPage`, `fmtNotifDate`, `renderHistItem`, `bellHistKind` фильтр).
- **SQL-169:** нужна колонка `app_notifications.cleared_at timestamptz`.

### 18.12.2026 · task 164 · Визуал Ленты по образцу, виджеты, события, адресаты

**Права:** добавлено `feed.event_create` в PERM_CATALOG + пресеты `branch_manager`, `company_manager`, `rop`.

**Сервер (`src/http/feed.ts`):**
- GET /posts: фильтры `q/author/kind/important/mine/pinned`, аудитория-фильтр через PostgREST `.or()` с операторами `cs.{}` / `ov.{}`, enrichment `muted/my_reaction/audience_label/view_count`
- POST /posts: принимает `audience_kind/unit_ids/user_ids`; kind='event' → создаёт запись в `staff_events`
- POST /posts/:id/view — идемпотентная запись в `staff_feed_views` + инкремент `view_count` (RPC + fallback)
- POST/DELETE /posts/:id/mute — подписка/отписка в `staff_feed_mutes`; notify при комментарии проверяет mute
- GET /widgets — ответ `{on_shift, events, bp, tasks, popular}`, кэш 30 сек на пользователя
- GET/POST/PATCH/DELETE /events — CRUD `staff_events`; POST дополнительно создаёт пост в ленте
- GET /staff — теперь возвращает `{staff, units}` вместо массива (нужно для AudiencePicker)

**Клиент:** `FeedPage.tsx` разбит на три компонента:
- `feed/Composer.tsx` — вкладки СООБЩЕНИЕ/ЗАДАЧА(stub)/СОБЫТИЕ/ОПРОС/ЕЩЁ▾, `AudiencePicker` с чекбоксами отделов/сотрудников
- `feed/PostCard.tsx` — круглый аватар (детерминированный HSL), `fmtDate` с «Сегодня/Вчера», IntersectionObserver (50%, 1 с) для просмотров, action bar с emoji-пикером, Не следить, важный пост с водяным знаком
- `feed/Widgets.tsx` — 5 карточек (На смене/События/БП/Задачи/Популярное), обновление 60 с + live `feed.changed/bp.changed`

**FeedPage.tsx:** двухколонка (720+300) на десктопе; горизонтальный strip на планшете; аккордеон виджетов на телефоне; `FilterState` с поиском, типом, флагами; Set для дедупликации просмотров; `postRefs` для прокрутки из Популярного.

**Подсказки:** 6 записей в `kviz/client/src/tips/tips.ts` (composer.task/audience, post.mute/read/mute_btn, widget.event_add).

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
