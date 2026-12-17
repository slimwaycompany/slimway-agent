Модуль: feed, infra, logins, crm-kassa

ТЗ 129 — Лента сотрудников, колокольчик уведомлений, сокровищница идей

Прочитай: CLAUDE.md, docs/STATE.md, docs/QUEUE.md, docs/modules/infra.md (оболочка, База знаний ТЗ 121/125), logins.md (PERM_CATALOG, TAB_BLOCK), crm-kassa.md (возвраты ТЗ 121 — источник уведомлений). Создай docs/modules/feed.md по шаблону _TEMPLATE.md (лента, колокольчик, идеи) и строку в docs/STATE.md.
Делать ПОСЛЕ ТЗ 128 (сначала `git pull --rebase origin main`).

SQL уже выполнен Сергеем (в конце ТЗ, для сверки) + бакет Storage `staff-feed` (private). Если в базе чего-то нет — остановись и напиши, какой SQL нужен.

═══════════════════════════════════════
ЧАСТЬ 0 — Правила
═══════════════════════════════════════
- Перед работой с таблицей — проверь реальные колонки и check-ограничения (CLAUDE.md, раздел 2).
- ErrorBoundary на каждую новую вкладку, защита от undefined, консоль без ошибок. Мобильная вёрстка 375/1024/1440, input 16px.
- Допустимые значения: `staff_feed_posts.kind` in ('post','birthday','anniversary','thanks','poll'); `app_notifications.kind` in ('refund_new','refund_decided','idea_status','post_important','post_comment','thanks','birthday','system'); `staff_ideas.status` in ('new','accepted','in_progress','implemented','rejected').
- Время — Asia/Yekaterinburg. Тексты от пользователей — экранировать (без HTML), ссылки — `rel="noopener noreferrer"`.
- Коммить и пушь после каждой части (`npm run build` без ошибок).

═══════════════════════════════════════
ЧАСТЬ 1 — Права
═══════════════════════════════════════
- Новые блоки в `PERM_CATALOG` (`src/core/permissions.ts`) и TAB_BLOCK: `feed` (вкладка Лента), `ideas` (вкладка Идеи). По умолчанию — всем должностям «смотреть + писать».
- Особые действия: `feed.moderate` (закрепить, удалить чужой пост/комментарий, пометить «важное»), `ideas.manage` (менять статус идеи, награда). По умолчанию — только admin. Свой пост/комментарий автор может править 24 ч и удалять всегда.

═══════════════════════════════════════
ЧАСТЬ 2 — Лента (новая вкладка ПЕРВОЙ, до «Менеджера»)
═══════════════════════════════════════
- Оболочка: вкладка «Лента» первой в ряду; стрелки между вкладками и мобильное меню — поправить. Стартовая вкладка после входа не меняется (как сейчас).
- Сверху — поле «Написать пост»: текст, ссылки (автопревью не нужно — заголовок = домен), файлы/фото (до 10 МБ, jpg/png/webp/pdf; фото с телефона камерой — `accept="image/*"`), галочка «Важное — нужна отметка «прочитал»» (только `feed.moderate`), тип «Опрос» (вопрос, 2–10 вариантов, один/несколько ответов, срок), тип «Спасибо коллеге» (выбор сотрудника + текст).
- Лента: новые сверху, закреплённые — первыми; подгрузка по 20 при прокрутке. В посте: автор, время, текст, ссылки, файлы (фото — миниатюры, по клику — крупно), реакции-эмодзи (👍 ❤️ 🎉 😂 🔥, один пользователь — по одной каждой), комментарии (свернуть/развернуть), «Спасибо» — отдельная плашка «<кто> → <кому>».
- Важный пост: у каждого — кнопка «Прочитал»; пока не прочитан — подсвечен и висит в колокольчике. У `feed.moderate` — «Прочитали N из M» и список, кто ещё нет.
- Опрос: голосовать один раз (или несколько вариантов, если multi), результат — полосы с процентами после голоса; после срока — закрыт.
- Автопосты (крон раз в сутки в 08:00 UTC+5, эндпоинт `/run/feed-auto` с CRON_SECRET, + запуск при старте сервера): «С днём рождения, <имя>!» по `app_users.birth_date`, «<имя> с нами N лет/год» по `hired_on`. Защита от дублей — `auto_key`. Только активные сотрудники.
- Настройки → Сотрудники → карточка сотрудника: поля «Дата рождения» и «Дата приёма на работу».
- Файлы: Storage `staff-feed` (private), выдача через подписанные ссылки на 1 ч; удаление поста — файлы удалить.
- Realtime: новый пост/комментарий/реакция — через liveBus (`feed.changed`), без перезагрузки.

═══════════════════════════════════════
ЧАСТЬ 3 — Колокольчик (уведомления)
═══════════════════════════════════════
- В шапке оболочки, рядом с кнопкой Базы знаний и кружком профиля: иконка колокольчика (Lucide `bell`), красный счётчик непрочитанных (9+).
- Клик → выпадающая панель (на мобиле — на весь экран): список последних 50, непрочитанные выделены, у каждого — время, заголовок, текст, переход по `link` (открывает нужную вкладку/карточку через оболочку, как open-funnel/open-reports), «Прочитать все».
- API: `GET /kviz/api/notifications` (мои, пагинация), `GET /kviz/api/notifications/unread-count`, `POST /kviz/api/notifications/:id/read`, `POST /kviz/api/notifications/read-all`. Только свои (по user_id из сессии).
- Общая функция `notify(userIds, {kind,title,body,link,entity_type,entity_id})` в `src/lib/notify.ts` + событие liveBus `notify` → счётчик обновляется мгновенно.
- Источники уведомлений в этом ТЗ:
  - `refund_new` — новая заявка на возврат → всем с правом `bp.refunds_approve` (ТЗ 121);
  - `refund_decided` — решение по заявке → создателю;
  - `post_important` — важный пост → всем активным;
  - `post_comment` — комментарий к моему посту → автору;
  - `thanks` — «Спасибо» → адресату;
  - `birthday` — утром в ДР коллеги → всем (одно на ДР);
  - `idea_status` — статус моей идеи изменился → автору (если не анонимно).
- Задел: в будущих бизнес-процессах и задачах вызывать тот же `notify()`. Telegram-пуши — НЕ в этом ТЗ.

═══════════════════════════════════════
ЧАСТЬ 4 — Сокровищница идей
═══════════════════════════════════════
- В шапке рядом с «Базой знаний» — кнопка «Идеи» (Lucide `lightbulb`) → вкладка «Идеи» (в ряду вкладок не показывать, только по кнопке; на мобиле — пункт в меню).
- Сверху форма «Предложить идею»: суть (коротко, обязательно), описание, галочка «Анонимно» → «Отправить». Анонимно — автор НЕ сохраняется в базе (author_id/author_name = null), в интерфейсе «Аноним».
- Ниже — список всех идей: суть, описание, автор/«Аноним», дата, статус-плашка («Новая», «Принята», «В работе», «Внедрена», «Отклонена»), лайки ❤️ — каждый один раз на идею (повторный клик снимает). Сортировка: новые / популярные; фильтр по статусу.
- У `ideas.manage`: смена статуса с комментарием; при «Внедрена» — поле «Награда автору» (текст) → уведомление `idea_status` автору (если не аноним) и автопост в Ленту «Идея «…» внедрена! Спасибо, <автор>».
- Свою идею автор может удалить, пока статус «Новая».

═══════════════════════════════════════
ЧАСТЬ 5 — Сборка, документация, коммит
═══════════════════════════════════════
```
git pull --rebase origin main
npm run build
```
- Проверка (две учётки): пост с фото и ссылкой, реакции, комментарий → уведомление автору; важный пост → «Прочитал», счётчик «прочитали N из M»; опрос; «Спасибо» → уведомление; ДР сотрудника сегодня → автопост + уведомление (повторный запуск `/run/feed-auto` дублей не делает); идея анонимно и от имени, лайк один раз, статус «Внедрена» → уведомление + пост; новая заявка на возврат → колокольчик у согласующего; консоль чистая; мобильная.
- Обнови docs/modules/feed.md (новый), infra.md, logins.md, crm-kassa.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md. Крон `/run/feed-auto` — в отчёте напомнить Сергею добавить в cron-job (как `/run/crm-lifecycle`).
```
git add -A
git commit -m "task 129: лента сотрудников, колокольчик уведомлений, сокровищница идей"
git push origin main
```

═══════════════════════════════════════
SQL (выполнен Сергеем, для сверки)
═══════════════════════════════════════
```sql
-- ТЗ 129 · Лента, колокольчик, сокровищница идей
begin;

-- Даты сотрудника для автопостов (ДР и годовщина работы)
alter table app_users
  add column if not exists birth_date date,
  add column if not exists hired_on  date;

-- Лента
create table if not exists staff_feed_posts (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid,
  author_id uuid,                       -- null у автопостов системы
  author_name text,
  kind text not null default 'post'
    check (kind in ('post','birthday','anniversary','thanks','poll')),
  text text not null default '',
  links jsonb not null default '[]',    -- [{url,title}]
  files jsonb not null default '[]',    -- [{path,name,type,size}] в Storage bucket staff-feed
  thanks_to uuid,                       -- kind='thanks': кому спасибо
  poll jsonb,                           -- kind='poll': {question, options:[text], multi:false, closes_at}
  is_important boolean not null default false,  -- требует отметки «прочитал»
  is_pinned boolean not null default false,
  auto_key text unique,                 -- защита от дублей автопостов: 'birthday:<user>:<yyyy>'
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz
);
create index if not exists staff_feed_posts_created_idx on staff_feed_posts (created_at desc) where deleted_at is null;

create table if not exists staff_feed_reactions (
  post_id uuid not null references staff_feed_posts(id) on delete cascade,
  user_id uuid not null,
  emoji text not null,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id, emoji)
);

create table if not exists staff_feed_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references staff_feed_posts(id) on delete cascade,
  user_id uuid not null,
  user_name text,
  text text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists staff_feed_comments_post_idx on staff_feed_comments (post_id, created_at);

create table if not exists staff_feed_reads (
  post_id uuid not null references staff_feed_posts(id) on delete cascade,
  user_id uuid not null,
  read_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists staff_feed_poll_votes (
  post_id uuid not null references staff_feed_posts(id) on delete cascade,
  user_id uuid not null,
  option_idx int not null check (option_idx >= 0),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id, option_idx)
);

-- Колокольчик
create table if not exists app_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  kind text not null check (kind in (
    'refund_new','refund_decided','idea_status','post_important','post_comment',
    'thanks','birthday','system')),
  title text not null,
  body text,
  link text,                            -- куда вести: '#bp/refunds/<id>', '#feed/<id>', '#ideas/<id>'
  entity_type text,
  entity_id uuid,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists app_notifications_user_idx on app_notifications (user_id, read_at, created_at desc);

-- Сокровищница идей
create table if not exists staff_ideas (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid,
  author_id uuid,                       -- null, если анонимно (автора НЕ храним)
  author_name text,                     -- null, если анонимно
  is_anonymous boolean not null default false,
  title text not null,                  -- «для чего / суть» — коротко
  text text not null default '',
  status text not null default 'new'
    check (status in ('new','accepted','in_progress','implemented','rejected')),
  status_comment text,
  reward text,                          -- награда автору (текст), когда «внедрена»
  status_changed_by text,
  status_changed_at timestamptz,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists staff_ideas_created_idx on staff_ideas (created_at desc) where deleted_at is null;

create table if not exists staff_idea_likes (
  idea_id uuid not null references staff_ideas(id) on delete cascade,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (idea_id, user_id)
);

alter table staff_feed_posts       enable row level security;
alter table staff_feed_reactions   enable row level security;
alter table staff_feed_comments    enable row level security;
alter table staff_feed_reads       enable row level security;
alter table staff_feed_poll_votes  enable row level security;
alter table app_notifications      enable row level security;
alter table staff_ideas            enable row level security;
alter table staff_idea_likes       enable row level security;

commit;

-- Хранилище файлов ленты: Supabase → Storage → New bucket «staff-feed», private (сделать руками в интерфейсе).
notify pgrst, 'reload schema';
```
