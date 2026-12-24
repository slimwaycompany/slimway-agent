# Модуль: UX/UI — дизайн-система и оболочка

Чат в claude.ai: «UX/UI» · Файл: `docs/modules/ui.md`

## Назначение
Внешний вид и удобство всего рабочего окна: единая дизайн-система (цвета, шрифты, отступы, компоненты), мобильная версия «как приложение», оболочка (вкладки, гамбургер, меню выбора), общие компоненты интерфейса. Остальные модули отвечают за логику своих экранов, этот — за то, как всё выглядит и ощущается.
**Любое ТЗ с интерфейсом в любом модуле сверяется с «Ключевыми решениями» этого файла.**

## Где код
- `public/ui/tokens.css` — все CSS-токены: цвета (свет+тёмная тема), типографика, отступы, радиусы, тени, движение; ссылается через `<link>` из всех 4 HTML
- `public/ui/ui.js` — ванильный тост и confirm для оболочки и `/window`; даёт `window.ui.toast(text,type)` и `window.ui.confirm(msg)→Promise<boolean>`
- `kviz/client/src/index.css` — глобальные стили React-вкладок: классы `.btn*`, `.field`, `.alert*`, `ui-*` (модалка, тост, confirm, loading, skeleton, empty/error state), анимации, стекло; TV-секция (~стр 615-750) защищена от замен
- `kviz/client/src/lib/toast.ts`, `kviz/client/src/lib/confirm.ts` — singleton-API для тостов и confirm; зарегистрированы в `Toaster` и `ConfirmProvider`
- `kviz/client/src/components/ui/` — общие компоненты: `Modal` (Radix Dialog), `Toaster` (Radix Toast), `ConfirmDialog`+`ConfirmProvider`, `Loading`/`Skeleton`/`EmptyState`/`ErrorState`, `Icon` (Lucide), `ResponsiveTable`, `FilterBar`, `PageHeader`
- `kviz/client/src/lib/useBreakpoint.ts` — хук `useBreakpoint()` → `'phone'|'tablet'|'desktop'` (те же границы 640/1024)
- `src/http/shell.ts` — HTML/CSS оболочки и `/login`: шапка, вкладки, гамбургер-drawer, меню выбора, PWA-метатеги, шрифт Manrope; SVG-иконки Lucide для вкладок (константа `ICONS`)
- `public/shell-app.js` — JS оболочки: вкладки, drawer, бейджи, боковые кнопки; SVG-иконки (`TAB_ICON`)
- `src/http/window.ts`, `public/window-app.js` — вкладка «Агент» (овчарка)
- `public/manifest.webmanifest`, `public/icon-192.png`, `public/icon-512.png` — PWA
- `scripts/check-mobile.js` — `npm run check:mobile` (Playwright, ширины 375/1440, два прогона light/dark; `putTheme` меняет тему через API; `checkContrastAll` — все видимые текстовые элементы < 4.5:1; отчёт → `tmp/mobile-check/report.md`)
- Экраны с наибольшим количеством своей вёрстки: `pages/reports/ReportsPage.tsx` (3669 строк), `pages/crm/SettingsPage.tsx` (2148), `pages/measure/ClientPage.tsx` (1951), `pages/crm/KassaPage.tsx` (852)

## Токены (public/ui/tokens.css)

| Категория | Переменные |
|---|---|
| Фон / поверхности | `--bg` `--surface` `--surface-2` `--surface-3` `--glass` `--glass-blur` `--glass-border` `--glass-strong` |
| Граница | `--border` |
| Текст | `--text` `--text-2` `--text-3` |
| Бренд | `--primary` `--primary-hover` `--primary-soft` `--on-primary` `--accent` `--accent-soft` |
| Статусы | `--danger` `--danger-soft` `--success` `--success-soft` `--warning` `--warning-soft` `--info` `--info-soft` |
| Графики | `--chart-1`…`--chart-6` |
| Тени | `--sh-1` `--sh-2` |
| Интерактивные / оверлей | `--overlay` `--input-bg` `--input-border` `--focus-ring` `--row-hover` `--row-alt` |
| Шрифт | `--font` (Manrope, system-ui) |
| Размеры текста | `--fs-xs`(12) `--fs-sm`(14) `--fs-md`(16) `--fs-lg`(17) `--fs-title`(20) `--fs-num`(24) |
| Отступы | `--sp-1`(4px) … `--sp-8`(32px) |
| Радиусы | `--r-sm`(8) `--r-md`(12) `--r-lg`(16) `--r-xl`(20) `--r-full`(999) |
| Движение | `--dur-fast`(120ms) `--dur`(200ms) `--dur-slow`(300ms) `--ease` |
| Высоты | `--row`(52px) `--btn`(44px) `--btn-lg`(48px) `--header`(56px) |

Алиасы старых переменных (`--teal`, `--blue`, `--c-bg` и др.) → новые токены сохранены для совместимости.

## Таблицы
- Нет (модуль только про интерфейс).

## Ключевые решения
- **Мобильная версия — сразу в каждой задаче (04.11.2026).** Любой новый или изменённый экран сразу верстается под телефон (≤640), планшет и компьютер; задача без мобильной вёрстки не считается выполненной. Проверка `npm run check:mobile`, скриншоты 375 и 1440 в отчёте. (`CLAUDE.md` «Интерфейс», задача 34)
- **Правила этого модуля обязательны для всех ТЗ с интерфейсом (05.11.2026).** Если ТЗ другого модуля вводит новый вид кнопки, цвет, отступ или компонент — сначала решение сюда.

### Решения Сергея (18.11.2026, вечер — после задачи 68)
- **Тема — в профиле сотрудника, а не по системе устройства.** Хранится в базе (`app_users`), едет за сотрудником на любой компьютер и телефон. Автоопределение по системе (`prefers-color-scheme`) и `localStorage` как источник — убрать (localStorage можно оставить только как кэш против вспышки при загрузке).
- **Варианты — только две:** Светлая / Тёмная. «Авто / Как в системе» не нужно. По умолчанию — Светлая.
- **Где выбирать:** в Настройках — новый раздел «Оформление», доступный **всем** сотрудникам независимо от прав (личная группа «Моё» в начале меню Настроек; у сотрудника без прав на Настройки вкладка показывает только эту группу). Решения по группам Настроек (пункт «Меню „Настройки“») дополняются этой группой.
- **Цвет текста всегда по фону:** тёмный фон → светлый (белый) текст, светлый фон → тёмный текст. Везде: все вкладки, все экраны, окна, листы, таблицы, карточки, графики, формы, бейджи, поля ввода, подсказки — не только шапка и плашки. Никаких жёстко прописанных цветов в экранах.
- **Полная адаптация каждой страницы к обеим темам** — проверка по каждому экрану, без исключений (кроме печати и ТВ-экрана, они всегда светлые).
- Шрифты доработать: читаемость и контраст в обеих темах (размеры — по «Мобильной дизайн-системе»).
- Быстрый переключатель Светлая / Тёмная остаётся и в меню пользователя (кружок в шапке, на компьютере тоже) — сохраняет в тот же профиль (19.11, по умолчанию Claude, Сергей сказал «собирай»).
- Хранение: колонка `app_users.ui_theme text not null default 'light' check (ui_theme in ('light','dark'))` (SQL выдан 19.11).
- **Пауза по цветам (19.11):** перевод оставшихся hex/rgba экранов на токены, контраст, `--zone-*`, `--chart-*`, `textOn()`, тёмная тема Скриптолога — отложены. Задача 68.2 делается без них; новый код — только на токенах.
- Работа делится: задача 68.1 — тема в профиле, раздел «Оформление», перевод ВСЕХ цветов экранов на токены и проверка каждой страницы в двух темах; плотность и размеры шрифтов на телефоне — шаг «в».

### Решения Сергея (18.11.2026)
- **Главная боль — мобильная версия:** всё раздуто по пространству, мелкий шрифт везде, адаптации нет почти на всех страницах. Приоритет — плотная мобильная вёрстка (размеры и отступы из «Мобильной дизайн-системы»).
- **Визуал:** скриншоты «как не надо» не собираем — направление берём из скиллов (impeccable, ui-ux-pro-max) с ориентиром iPhone / Telegram и нашими цветами.
- ~~**Тёмная тема:** по умолчанию как в системе устройства + ручной переключатель в меню пользователя~~ — заменено решением 18.11 вечер: тема в профиле, Светлая/Тёмная, по умолчанию Светлая.
- **Tailwind не подключаем (пока).** shadcn/ui — только как образец компонентов (лист снизу, тост, окно подтверждения, меню); делаем свои компоненты на наших токенах.
- **Кнопка «+» (FAB) — как предложено:** Менеджер — «Закрыть смену»; Расписание — «+ Запись»; Клиенты — «+ Клиент»; Воронка — «+ Заявка»; Касса — «+ Продажа»; Замеры — «+ Замер»; на остальных вкладках нет. Показывается только при наличии права на это действие.
- **Компьютер — тоже в новом стиле:** как Telegram Desktop — вкладки слева столбиком с иконками вместо строки сверху, то же стекло и плотность.
- **Порядок работы — три шага:** а) фундамент; б) оболочка «как приложение»; в) экраны по очереди (см. «Следующее»).
- **Настройки — обязательно:** разделение меню на группы (пункт «Меню „Настройки“» в «Экраны») входит в шаг «в» в первую очередь вместе с `MobileAccordion`. Группы и переименования — подтверждены как предложено 18.11.

- **Нижняя панель на телефоне — адаптивная, все три варианта:** по умолчанию — набор по должности (задаёт админ/управляющая в настройках должности); если для должности не задан — первые 4 разрешённые вкладки по общему порядку; сотрудник может сам выбрать свои 4 (в «Ещё» → «Настроить панель»), личный выбор важнее должности; кнопка «Сбросить» возвращает набор должности. Вкладки без права в панель не попадают. Настройки — всегда в «Ещё».
- **FAB внутри Настроек:** в открытом разделе — «+ <запись раздела>» («+ Абонемент», «+ Аппарат», «+ Промокод», «+ Товар»…), только при праве на изменение раздела; в списке групп кнопки нет.
- **Настройки на компьютере:** можно держать открытыми несколько групп; кнопки «Свернуть все» нет (начальный экран — повторный клик по вкладке, сброс поиска).
- **Боковые кнопки «предыдущая/следующая вкладка» на компьютере остаются** и при вкладках слева столбиком; листают по доступным пользователю вкладкам.

- **Дизайн-инструменты Claude Code (установлены Сергеем 18.11):** скиллы impeccable, ui-ux-pro-max, web-quality-skills (accessibility, best-practices, core-web-vitals, performance, web-quality-audit) — в `.claude/skills/` (Claude Code) и `.agents/skills/` (Codex и др.); seo — только в `.agents`, нам не нужен. Playwright MCP — в `.mcp.json` (проект). web-design-guidelines (Vercel) — тоже в обеих папках. Пакеты `kviz/client`: lucide-react, cmdk, @radix-ui/react-{context-menu,dropdown-menu,dialog,popover,tooltip,toast} (18.11). Источник правил для всех — этот файл. Taste Skill, frontend-design, shadcn/ui — не ставим.

- **Функционал и действия (решено 18.11):**
  - Основа меню и всплывающих элементов — **Radix UI Primitives** (`ContextMenu`, `DropdownMenu`, `Dialog`, `Popover`, `Tooltip`, `Toast`), вид — наши токены. Без Tailwind. Поведение как у shadcn/ui.
  - **Быстрый поиск Ctrl+K** — `cmdk`: клиенты, вкладки, разделы Настроек, действия; на телефоне — лупа в шапке.
  - **ПКМ-меню** — в Клиентах, Воронке, Расписании, Кассе, Отчётах. Строка клиента: Открыть · Позвонить · WhatsApp · Записать · Продать · Скопировать телефон (только действия, на которые есть право).
  - **Телефон:** то же меню — долгим нажатием; частые действия — свайпом строки влево (как iPhone «Почта» / Telegram).
  - **Горячие клавиши на компьютере:** Ctrl+K — поиск, N — новая запись на текущей вкладке (то же, что FAB), Esc — закрыть окно/лист/меню. Не срабатывают, когда курсор в поле ввода.
  - Скилл **web-design-guidelines** (Vercel) — проверка функционала интерфейса (клавиатура, фокус, формы, меню).

### Решения Сергея (05.11.2026)
- **Оценка сейчас:** выглядит «как в 2015»; мобильной адаптации по сути нет — окно просто сжато под ширину телефона. Нужна настоящая мобильная версия, а не ужатый десктоп.
- **Ориентиры по виду и удобству:** iPhone (системные приложения, «Настройки») и Telegram — списки во всю ширину, строки с иконкой и ›, крупные заголовки, листы снизу, лёгкое стекло.
- **Иконки:** единый набор линейных иконок (типа Lucide) вместо эмодзи и символов ✓✕✎.
- **Тёмная тема:** нужна (светлая по умолчанию + тёмная; токены цветов сразу под две темы).
- **Анимации:** лёгкие — быстрые переходы, выезд панелей и листов, отклик на нажатие; без «тяжёлых» эффектов.
- **«Как приложение» на телефоне — всё:** нижняя панель (4 вкладки + «Ещё»), свайп между вкладками, FAB главного действия («+ Замер», «+ Продажа», «Закрыть смену»), шапка с ☰ и боковая панель.
- **Планшет:** пока не делаем — будет отдельной задачей.
- **Шрифт:** Manrope везде (включая React-вкладки).
- **Дизайн-скиллы для Claude Code:** ставим все три — pbakaus/impeccable, nextlevelbuilder/ui-ux-pro-max-skill, shadcn-ui/ui. Источник правил для них — этот файл (`ui.md`). shadcn/ui требует Tailwind (в проекте его нет) — как использовать (подключать Tailwind или брать только паттерны компонентов) решить при сборке ТЗ.

### Бренд и стиль
- Фирменные цвета: `#02BDB6` — основной (бирюзовый), `#263CD9` — акцент (синий). В коде — `var(--primary)` и `var(--accent)`, не hex.
- Стиль — светлый воздушный glassmorphism. (`CLAUDE.md`) На телефоне стекло минимальное: светлый фон, без тяжёлых теней.
- Язык — русский; деньги `₸`, пробелы между тысячами. (`CLAUDE.md`)
- Никаких `alert()` / `confirm()` — только `toast.*()` / `showConfirm()` и встроенные компоненты.
- Шрифт — Manrope везде (задача 68: добавлен в index.css через `var(--font)`).

### Точки перелома
- ≤640 телефон · 641–1024 планшет · >1024 компьютер. Свои значения не вводить. (`CLAUDE.md`, задача 34 ч.1)
- Мобильная раскладка экрана (аккордеоны, листы снизу) включается до 1024 включительно там, где она есть (ТЗ «дизайн-система», 05.11, не выполнено). Оболочка уже переключается на гамбургер при ≤1024 (задача 35).

### Глобальные правила вёрстки (задача 34)
- Нет горизонтальной прокрутки страницы; широкие таблицы — прокрутка внутри блока с закреплённой первой колонкой.
- Поля ввода ≥16px на телефоне (нет автозума iOS); правильные `inputmode`/`type`: телефон `tel`, суммы и сантиметры `decimal`, даты `date`.
- Зона нажатия ≥44×44 px (`.tap-target`).
- Длинные имена и суммы — перенос или «…» (`.truncate`).
- Полноэкранные контейнеры — `height:100vh; height:100dvh`; закреплённые элементы учитывают `env(safe-area-inset-*)`.
- Hover не единственный способ что-то увидеть — всё доступно нажатием.
- Графики — по ширине контейнера, на телефоне меньше подписей, тултип по нажатию.
- Страницы занимают всю ширину вкладки; боковые панели разделов — слева. (`CLAUDE.md`)
- Печать (A4: бланк замеров, закрытие смены) — вёрстку печати не трогать.

### Общие компоненты (`components/ui/`, задачи 34, 68)

| Компонент | Когда использовать |
|---|---|
| `Modal` | Любые диалоги с формой или контентом. Radix Dialog. Центр на десктопе, лист снизу на телефоне. |
| `Toaster` | Монтировать один раз в корне App. Не импортировать напрямую — использовать `toast.*()`. |
| `ConfirmProvider` | Монтировать один раз в корне App. Не импортировать напрямую — использовать `showConfirm()`. |
| `ConfirmDialog` | Не использовать напрямую — только через `showConfirm()`. |
| `Loading` / `Skeleton` | Состояния загрузки вместо текста «Загрузка…». |
| `EmptyState` | Пустой список или раздел. |
| `ErrorState` | Ошибка загрузки с кнопкой «Повторить». |
| `Icon` | Lucide-иконки с size 16/20/24, stroke 1.75. Не использовать эмодзи в интерфейсе. |
| `ResponsiveTable` | `mode="cards"`: таблица → карточки «подпись: значение» на телефоне; `mode="scroll"`: прокрутка с закреплённой колонкой. |
| `FilterBar` | Фильтры в строку; на телефоне кнопка «Фильтры (N)» → Modal снизу. |
| `PageHeader` | Заголовок + действия; на телефоне действия под заголовком или в «⋯». |
| `GroupedNav` | Аккордеон-навигатор с группами, поиском и синонимами (задача 68.2). Пропсы: `groups, activeId, onSelect, storageKey, synonyms?, flat?`. Flat-режим при ≤6 разделов. 48px нажатые цели на телефоне. |
| `MobileAccordion` | Не создан; нужен для Отчётов и Настроек на телефоне (шаг «в»). |

**Стеклянные помощники** (`.glass-surface`, `.glass-header`, `.glass-sidebar`, `.glass-sheet`, `.glass-menu`) — классы в `index.css` для шапок, боковых панелей и меню с `backdrop-filter`.
**Анимации** — `.animate-slide-in`, `.animate-fade-in`, `.animate-scale-in` из `index.css`; `button:active { scale(.97) }`.

### Мобильная дизайн-система (ТЗ «дизайн-система», чат «Render проект квалификации», 05.11 — номер 36 занят crm-leads, задача НЕ выполнена)
- Общий слой для ≤1024 (токены / `mobile.css`), один для оболочки и всех вкладок, через общие классы, а не правки в каждом компоненте.
- Текст: основной 16–17 px, вторичный 14 px, заголовок экрана 20 px жирный, цифры-итоги 22–24 px. **Мельче 13 px не использовать.**
- Плотность: отступ экрана от края 12 px; между блоками 8–12 px; внутри карточки 10–12 px; строка списка 48–52 px. Без «карточки в карточке», больших белых полей и пустых зон.
- Списки во всю ширину, строка: иконка · текст · значение/бейдж · › (как «Настройки» iPhone), разделитель тонкой линией, без рамки у каждой строки.
- Кнопки: основная — на всю ширину, высота 48 px; второстепенные — текстовые. Визуально компактно, зона нажатия ≥44.
- Итоги в отчётах — плитки 2 в ряд.

### Оболочка (задачи 34, 35; `infra.md`)
- Шапка на ≤1024: ☰ слева (точка/сумма бейджей), по центру название вкладки (17 px жирный, «…»), справа кружок-инициал (36 px) с меню «Выйти». Высота шапки 52–56 px + safe-area (размеры — ТЗ «дизайн-система», не выполнено).
- Боковая панель слева ~80% ширины, фон затемнён и размыт: логотип, имя, вкладки с иконками и бейджами (активная бирюзовая), внизу «Выйти»; закрытие свайпом, по фону, Esc, выбором вкладки. Строки 52 px, иконки 24 px, текст 17 px (ТЗ «дизайн-система»).
- Меню выбора после входа: «Привет, <имя> 👋», плитки вкладок в 2 колонки (иконка, название, бейдж), те же пункты и порядок, что в панели; на 375 тоже 2 колонки.
- На >1024: вкладки сверху + боковые вертикальные кнопки (предыдущая/следующая); повторный клик по активной вкладке = её начальный экран. Порядок вкладок — `CLAUDE.md`.
- Главное действие экрана — круглая кнопка (FAB) внизу справа («+ Замер», «+ Продажа», «Закрыть смену») — решено, не сделано.
- Цель Сергея: мобильная версия должна быть удобной, а не ужатым десктопом.

### Экраны (решения из модулей)
- Отчёты ≤1024: аккордеон групп (Менеджер, Продажи, Клиенты, Маркетинг, Настройки); заголовок группы — строка 52 px: название · число отчётов · стрелка; открытые группы запоминаются (localStorage в try/catch); отчёт на весь экран с «← Отчёты», фильтры свёрнуты в «Фильтры (N)». (`reports.md`, задача 35 ч.3 — сделано только ≤640)
- Настройки ≤1024: тот же аккордеон по разделам → раздел на весь экран с «← Настройки», формы в 1 колонку. (ТЗ «дизайн-система»; сейчас ≤640 — список разделов + «← Назад»)
- **Меню «Настройки»: группы и разворачивание (предложено 18.11.2026 в чате «CRM: настройки и клиенты», ведёт чат «UX/UI»; группы подтверждены Сергеем 18.11 — «обязательно, разделение по группам»; ТЗ не собрано).** Код: `kviz/client/src/pages/crm/SettingsPage.tsx`, массив `NAV` (~стр. 3352), рендер меню в `SettingsPage()`. Сейчас 23 раздела одним плоским списком.
  - **Группы (порядок — по ходу бизнеса):**
    - Студия: Аппараты · Занятия и расписание · ТВ-экран
    - Что продаём: Абонементы · Услуги · Промокоды · Товары и склад · Поставщики
    - Деньги: Виды оплаты · Финансы
    - Заявки: Воронки CRM · Рекламные источники · Причины отказа · Теги заявок · Типы задач · Скриптолог
    - Команда: Сотрудники · График смен · Контроль менеджеров · Дов. компьютеры
    - Связи и данные: Сопоставление FB · АТС · Данные InBody
  - **Почему так (что внутри разделов):** «Сервис» = только InBody (импорт, пересчёт, перенос клиентов InBody) → переименовать в «Данные InBody». «Занятия» — заглушка, по плану правила записи (`lessons.no_show_burns_session`, сетка 07–23, шаг 30 мин) → «Занятия и расписание». «Сопоставление FB» — менеджер Fitbase → наш логин (мост к Fitbase). «Скриптолог» — EasyChat-токен, акции и пакеты, материалы, позже тексты автонапоминаний (работа с заявками). «АТС» — приёмник OnlinePBX (интеграция, данные идут в Контроль). «Дов. компьютеры» — для отметки на смене (Команда).
  - **Иконки:** у «Сотрудники» и «Сопоставление FB» одинаковая 👤 — одну сменить.
  - **Компьютер (>1024):** заголовок группы — строка: название · число разделов · стрелка; клик сворачивает/разворачивает. Можно держать открытыми несколько групп. При входе открыта группа текущего раздела + те, что пользователь оставил открытыми (localStorage в try/catch). Свёрнутая группа с активным разделом — бирюзовая точка на заголовке. Повторный клик по вкладке «Настройки» = начальный экран: первый доступный раздел, открыта только его группа.
  - **Поиск сверху:** при вводе видны только подходящие разделы, их группы раскрыты, остальные скрыты; синонимы («inbody» → Данные InBody, «пароль» → Сотрудники, «easychat» → Скриптолог, «звонки» → АТС); очистка возвращает прежнее состояние групп.
  - **Телефон и планшет (≤1024):** стартовый экран — список групп в стиле iPhone «Настройки», все свёрнуты, кроме группы последнего раздела; тап по разделу — на весь экран с «← Настройки»; назад — та же группа открыта, прокрутка на месте. Тот же компонент, что аккордеон Отчётов (`MobileAccordion`), заголовок 52 px.
  - **Права (`settings.*`, `logins.md`):** группа без доступных разделов не показывается; если сотруднику доступно ≤6 разделов — плоский список без заголовков групп.
  - **На потом:** красная точка на заголовке группы, если внутри что-то требует внимания (истёк EasyChat-токен, АТС не на связи).
  - **Решено 18.11:** группы и переименования — как выше; на компьютере открыто несколько групп; кнопки «Свернуть все» нет; FAB в открытом разделе — «+ <запись раздела>».
- Отчёт клиента на телефоне: фигура сверху ~60–70vh, зоны — номера на фигуре + список зон, попап зоны — лист снизу, ниже «Потеряно», график, замеры, InBody; мини-навигация. (`zamery.md`, задача 34–35)
- Квалификация на телефоне: 3 колонки → переключатель «Вопрос / Ответы / Резюме», Назад/Далее закреплены снизу. (`kviz.md`, задача 35)
- Касса на телефоне: шаги сверху вниз, итог и «Оплатить» закреплены снизу. Клиенты: список ↔ карточка с «← Список». Менеджер: задача — строка 52 px с галочкой справа. Замеры: зоны в 2 колонки на ≥390, 1 колонка на 375. (задача 34, ТЗ «дизайн-система»)
- `/r/:token` (ссылка клиенту) — mobile-first. `/results` (ТВ) — на телефоне счётчики столбиком.
- Скриптолог — боковая панель Chrome 320–400 px, адаптив по ширине панели.

### PWA (задача 35)
- `manifest.webmanifest`, иконки 192/512, apple-touch-icon, `theme-color #02BDB6`. Service worker нет.

## Мобильная версия
Статус: 🟡 частично (проверено Claude Code в задачах 34–35, 04.11.2026; на реальных iOS/Android — не подтверждено).
- Сделано: общие компоненты созданы, оболочка с гамбургером и drawer, меню выбора 2 колонки, аккордеон Отчётов (≤640), Квалификация вкладками, отчёт клиента, PWA, `check:mobile`.
- Не сделано: мобильная дизайн-система (плотность, размеры), `MobileAccordion`, Настройки-аккордеон, планшетная раскладка, FAB, нижняя панель, свайпы.

## Сделано

### 24.12.2026 · task 201 · Настройки во всех режимах меню, левая панель на всю высоту

**`src/http/shell.ts`:** `#left-panel` вынесен из `#main-row` в прямой дочерний элемент `#work-area`; добавлен CSS grid `grid-template-areas:"lp topbar" "lp winbar" "lp mainrow"` для `.nav-panel`/`.nav-groups` при `≥1025px` — панель занимает всю высоту рядом с `#top-bar`+`#win-bar`+`#main-row`; `.nav-panel #section-bar,.nav-groups #section-bar{display:flex!important}`; стиль `.lp-sub2` для 3-го уровня групп; `.sb-section-name` для заголовка раздела в верхней полосе режима «Группы».

**`public/shell-app.js`:**
- `window.SW_TAB_ITEMS = { bp, sklad, measure }` — экспортирует локальные массивы IIFE наружу для `getSbMenuItems`.
- `_swNavQueue` + `sendOrQueueNav()` — очередь nav-сообщений для ещё не готовых iframe; `sw-ready` теперь флашит очередь и шлёт `sw-nav-mode`.
- `getSbMenuItems` для bp/sklad/measure: теперь использует `window.SW_TAB_ITEMS` с фильтром прав — выпадашки работают во всех режимах.
- `openSbMenu`: при клике на пункт с `item.section` вызывает `showTab` + `sendOrQueueNav` → переход в нужный раздел Настроек.
- `_activeSettingsSection` — переменная оболочки для подсветки активного пункта меню Настроек.
- `renderLP` groups: `openTabs` state + `appendSubList()` — стрелка «раскрыть» + `.lp-sub2` пункты 3-го уровня.
- Поиск: `setTimeout(150)` заменён на `sendOrQueueNav` для перехода в раздел Настроек.

**`kviz/client/src/index.css`:** скрытие `.settings-sidebar` / `.settings-content--hidden` теперь только при классе `.html-nav-panel` на `<html>` — в режиме «Вкладки» и «Группы» боковое меню Настроек остаётся видимым.

**`kviz/client/src/pages/crm/SettingsPage.tsx`:** `AppearanceSection` — прочитает `nav_mode`/`nav_mini`/`side_buttons` через `GET /kviz/api/me/ui-prefs` (не из `window.SW_NAV_PREFS`, к которому iframe не имеет доступа); слушает `sw-nav-mode` → добавляет `html-nav-<mode>` на `document.documentElement`; `saveNavPrefs` проверяет `r.ok` и возвращает значения при ошибке.

**`kviz/client/src/pages/crm/SkladPage.tsx`:** авто-редирект на первый раздел при входе в `/crm/sklad`; скролл-пилюли приведены к виду BpPage (`scrollbarWidth: none`, `flexShrink: 0`).

### 24.12.2026 · task 200 · Остальные экраны в новом виде: PageFrame/Card/PageToolbar, hex→токены

**Части 1–3 — вид экранов:**
- `ClientsPage.tsx`: `PageFrame tone="open"` + `Card`, `PageToolbar`, таблица в блоке; карточка клиента блоками.
- `ChatsPage.tsx`: два `Card`-блока (список / переписка); на телефоне — отдельные экраны.
- `BpCardModal.tsx`, `BpCreateModal.tsx`: секции карточки и формы создания процессов в `Card`-блоках.
- `NewMeasurePage.tsx`: форма замера в `Card`, градиентный заголовок `--brand/--accent`.
- `SkladPage.tsx`, `BpPage.tsx`, `ServicePage.tsx`: `PageFrame` + `PageToolbar` + таблицы в `Card`.
- `ReportShell.tsx`: `tone="open"` + `PageToolbar` + `Card` для блока таблиц.
- `SettingsPage.tsx`: дублирующий список разделов убран (группы уже в верхней полосе из 192).
- `IdeasPage.tsx`: `PageToolbar` + таблетки-статусы + `Card`.

**Часть 4 — hex → токены (~14 файлов):**
Все вручную прописанные hex-цвета в страницах CRM/отчётов переведены на CSS-токены.
Ключевые паттерны: `--warning`/`--warning-soft`, `--danger`/`--danger-soft`, `--success`/`--success-soft`, `--info-soft`, `--border`, `--text-3`, `--surface-2`, `--brand`, `--accent`, `--act`/`--on-act`.
Исключения (сознательно): Расписание, Лента (решение Сергея 23.12), печать, ТВ, Recharts SVG `fill` цвета серий, BpConfig цвета этапов из базы.
`IdeasPage`: создан отдельный `STATUS_BG` вместо `hex+'20'` (CSS var + hex-суффикс не работает).
Удалены fallback-значения `var(--act, #f59e0b)` → `var(--act)` и т.п.

**Часть 5 — подсказки:** проверены — все Tip IDs из задачи (`reports.shell.settings`, `reports.shell.variants`, `bp.card.edit`, `bp.card.recount`) уже были в `tips.ts`.

### 24.12.2026 · task 195 · Компонент CtxMenu и BoardShared

**`kviz/client/src/components/ui/CtxMenu.tsx`** (новый) — универсальный контекстный компонент: правая кнопка на десктопе + 500 мс долгое нажатие на тач; `display:contents`-обёртка; авто-позиционирование в пределах вьюпорта; `danger`+`confirm` для опасных пунктов; не открывается при right-click в полях ввода. Используется в FunnelPage, BpBoard, BpPage.

**`kviz/client/src/pages/crm/BoardShared.tsx`** (новый) — `textColorForBg` + `StageArrowHeader` (38px липкий заголовок колонки со стрелкой). Используется в FunnelPage, BpBoard, BpPage.

### 23.12.2026 · fb66e35/c8ae3ea/Commit3 · task 193 · Плавающие блоки, фоны, CheckinModal, карточка сотрудника, калькулятор
Три новых токена: `--act #ffcb3d`, `--on-act #1d1600`, `--veil` (тёмный слой). Три фоновых варианта (`bg-lagoon/wave/dusk`) плюс `default` — CSS-градиенты без картинок; хранятся в `ui_prefs.app_bg`, выбор в «Настройки → Оформление»; переключаются `postMessage({type:'sw-app-bg'})`. `#app-bg-veil` — фиксированный слой контраста. Экран ожидания: логотип `max-width:min(880px,90vw)`, теглайн `clamp(18px,5vw,63px)`. React-iframe получает `embed` на `<html>` → тело прозрачное, фон шелла просвечивает через iframe; Лента сохраняет `background:var(--bg)` явно. MeasureLayout: убраны жёсткие `--bg` фоны. Новый компонент `PageToolbar.tsx` — заголовок+жёлтая кнопка+поиск+таблетки. CheckinModal (Part 2): диалог вокруг CheckinShiftBar с `embedded=true`; `sw-checkin-open` postMessage из ua-menu. Part 3: клик по аватару в правой панели → карточка сотрудника с кнопками «Профиль» / «Написать». Part 4: калькулятор на кнопке в рейле (floating, draggable, localStorage позиция), кнопка «Комната агента» в футере. Tips: `checkin.shift-btn`, `checkin.for-who`, `calculator`, `agent-room`, `settings.appearance.app-bg`.

### 23.12.2026 · task 192 · Новая навигация: левая панель, верхняя полоса раздела, три режима, оформление
Три режима навигации: `tabs` (горизонтальная строка, как раньше), `panel` (левая панель 236px + верхняя полоса страниц раздела), `groups` (левая панель с раскрывающимися группами). Режим, мини-состояние и боковые кнопки хранятся в `app_users.ui_prefs` и инжектируются оболочкой в `window.SW_NAV_PREFS`.

**`src/http/shell.ts`:** читает `ui_prefs` из сессии; инжектирует `window.SW_NAV_PREFS`; добавлен блок CSS (`#left-panel`, `#section-bar`, `.sb-chip`, `.sb-menu`, `.lp-hover-pop`, `sw-side-buttons`, `bar-hidden`); HTML: `<div id="section-bar">` в шапке, `<div id="left-panel">` в `#main-row`, `#lp-hover-pop`, `#sb-menu-box`; убран переключатель темы из ua-menu и мобильного drawer; добавлен `#ua-cache-row` (размер кэша + «Очистить» в ua-menu).

**`public/shell-app.js`:** IIFE колесо мыши на `.tabs-row` с авто-прокруткой к краям; «Закрыть все» в win-bar с проверкой `hasUnsaved`; ua-menu: кэш размер/очистка через `navigator.storage.estimate` + IndexedDB; большой IIFE навигации — `SECTS`/`TAB_TO_SECT`, `applyMode()`, `renderLP()`, `renderSectionBar()`, `openSbMenu()`, hover-popover; postMessage-обработчики `scroll-dir` (скрыть шапку) и `sw-nav-mode` (переключить режим без перезагрузки); интервальный трекинг активной вкладки.

**`src/http/kviz.ts`:** ключи `nav_mode`, `nav_mini`, `side_buttons`, `nav_open` добавлены в allowed-список `/kviz/api/me/ui-prefs`.

**`kviz/client/src/lib/settingsSections.ts`:** раздел «Профиль» удалён; синонимы `профиль`/`выйти` → `appearance`.

**`kviz/client/src/pages/crm/SettingsPage.tsx`:** `ProfileSection` удалена; `AppearanceSection` расширена — переключатель подсказок, три режима меню (SVG-превью), «Компактное меню», «Боковые кнопки»; сохраняет в `/kviz/api/me/ui-prefs` + postMessage `sw-nav-mode`.

**`kviz/client/src/App.tsx`:** `useEffect` — `window.scroll` → throttled postMessage `{ type: 'scroll-dir', dir }` к родителю.

**`kviz/client/src/tips/tips.ts`:** 4 новые записи `settings.appearance.*`.
<!-- новые записи сверху -->
### 23.12.2026 · task 190 · Мониторинг: правильные имена полей; showConfirm принимает объект

**`kviz/client/src/lib/confirm.ts`:** `showConfirm` теперь принимает `string | ConfirmMsgObj` — объект с `title`/`message`/`confirmText`/`okText`/`danger`; вызовы с объектами в `ClientsPage`, `FbSyncSettings`, `SettingsPage` работают без React error #31.

**`kviz/client/src/pages/crm/SettingsPage.tsx` (MonitorSection):** интерфейсы `MetricRow`/`ErrRow`/`SlowRow` исправлены под реальные колонки сервера (`bucket_at`, `p95_ms`, `rss_mb`, `at`, `message`). SparkLine фильтрует NaN перед `Math.max`.
<!-- новые записи сверху -->
### 22.12.2026 · task 185 Stage 4 · Mobile: rail fullscreen, popstate, keyboard, tips, drawer Идеи/Коллеги, lite-mode

**`src/http/shell.ts`:** `#rail-panel` на ≤1023px → `position:fixed;inset:0;width:100%;border-left:none`, slide из правого края (нет box-shadow на mobile); `.rp-back-btn` (← Назад) — `display:none` на десктопе, `display:flex!important` на ≤1023px; `.rp-close-btn` скрыт на ≤1023px; `#top-bar` blur снижен до 8px на ≤640px. Lite-режим: `body.sw-lite #app-bg { background: var(--app-bg-flat) }` + `#top-bar/#shell-footer/#win-bar/#rail-panel/.choice-card/#idle-screen::before` без backdrop-filter. Inline-script в `<body>` применяет класс `sw-lite` из `localStorage('sw-lite')` до рендера.

**`public/shell-app.js`:** Rail IIFE — `rpBack` → `history.back()`; `window.addEventListener('popstate', closeRail)` закрывает панель на нажатие «Назад»; `openRailPanel` делает `history.pushState({railPanel:id})` на ≤1023px. Клавиши ↑/↓ циклически переключают видимые rail-кнопки (только когда панель открыта и фокус вне неё). `window.ui.tip()` на 5 rail-кнопках (Важное/Сводка/Уведомления/База знаний/Идеи). `DRAWER_EXTRAS` добавлены «Идеи» (`SW_HAS_IDEAS`) и «Коллеги в сети»; drawer-extra items рендерятся с `<span class="drawer-ibadge" id="dibadge-extra-{key}">` для bell/important/ideas; `updateDrawerBadges` синхронизирует rail-badges → drawer-extras; hamDot учитывает impN+ideaN.

### 22.12.2026 · task 185 Stage 3 · PageFrame/Card, open-вкладки прозрачные, цвета на токенах

**`kviz/client/src/components/ui/PageFrame.tsx`** (новый): `<PageFrame tone="solid|open">` — solid добавляет `--surface` фон; open — прозрачный (шелл-градиент виден сквозь iframe).

**`kviz/client/src/components/ui/Card.tsx`** (новый): `<Card>` — `--card-glass` фон, `--card-edge` рамка, `var(--r-card)` скругление.

**Open-вкладки** — удалён `background: 'var(--bg)'` из корневых div: FeedPage, BpPage, TasksPage, IdeasPage. ManagerPage: удалён `background: 'var(--surface-2)'`.

**BpPage/BpBoard** — колонки досок: `background: 'var(--bar)'`; заголовок колонки: `color: 'var(--on-app)'`.

**`src/http/window.ts`** — удалены blob-элементы и CSS; `body { background: transparent }`; `.glass` → `--card-glass` без backdrop-filter (iframe не видит фон родителя).

**`MeasureLayout.tsx`** — `#f7f8fc` → `var(--bg)`, `#fff` → `var(--surface)`, `#02BDB6` → `var(--primary)`, `#1a1a2e` → `var(--text)`.

**`MetricsPage.tsx`** — `Inter,system-ui` → `var(--font)`, `minHeight: 100vh` → `100%`, `--surface-2` → `--surface`, `#1a1a2e` → `var(--text)`.

**`SchedulePage.tsx`** — убраны fallback-значения из всех `var(--surface,#fff)`, `var(--primary,#02BDB6)`, `var(--accent,#263CD9)`, `var(--border,#e2e8f0)`, `var(--bg,#f8fafc)`, `var(--danger,#ef4444)`, `var(--success,#22c55e)`, `var(--text,...)`, `var(--text-2,...)`; статус-бейджи «Основной»/«На паузе»/«Нет оплаты»/кнопки «Пришёл»/«Не пришёл»/«SMS» → токены.

### 22.12.2026 · task 185 Stage 2 · Оболочка — стиль на токенах, убраны rgba(2,189,182,...)

**`src/http/shell.ts`:** login/choice переведены на `--card-glass`; `#win-bar`, `#shell-footer`, шапка — на `--bar` с blur; drawer — на `--surface` (без стекла); search field, toast, sp-palette — на токены; idle-screen — `var(--primary-soft)`/`--bg`/`--accent-soft`; `mark` в поиске — `--primary-soft`. Все `rgba(2,189,182,...)` заменены на `--primary-soft`/`--row-hover`/`--border`.

**`public/shell-app.js`:** 4 места с `rgba(2,189,182,...)` → `--primary-soft`/`--row-hover`/`--border`; tab-dropdown CSS — убраны fallback-значения.

**`src/http/window.ts`:** `.sp-brand`, `.source-chip`, `.timer-lbl`, `.btn-a-call` → `--primary-soft`; `pulse-glow` → `var(--brand-glow)`.

**`public/ui/tokens.css`:** добавлен `--brand-glow: rgba(2,189,182,.4)` для анимации pulse-glow.

### 22.12.2026 · task 185 Stage 1 · Правая панель (rail): токены, структура, Bell/Imp/Sum → rail

**`public/ui/tokens.css`** — новые токены: `--app-bg` (градиент фона), `--app-bg-flat`, `--on-app`, `--bar` (полупрозрачный фон шапки/панелей), `--bar-hover`, `--card-glass`, `--card-edge`, `--soft`, `--pin`, `--on-pin`, `--badge`, `--online`, `--r-card`; `--z-rail:180`, `--z-rail-panel:185`; тёмная тема: `--bg:#101a2a`, `--surface:#141f30` и новые темновые значения; `--brand:#02BDB6` теперь жёстко задан (отвязан от `--primary`).

**`kviz/client/index.html`** — `classList.add('embed')` при загрузке в iframe.

**`kviz/client/src/index.css`** — `html.embed, html.embed body { background: transparent }`.

**`src/http/kviz.ts`** — `GET /kviz/api/presence/people` → список онлайн-сотрудников с аватарами (для `#rail-people-list`).

**`src/http/shell.ts`** — HTML оболочки переработан: `<div id="app-bg">` вместо blob-анимации; `<div id="main-row">` оборачивает `#panes` + `<section id="rail-panel">` (6 `.rp-section`: important/summary/bell/kb/ideas/people) + `<aside id="rail">` (5 кнопок + сепаратор + `#rail-online`); удалены отдельные `#imp-panel`, `#sum-modal`; добавлена кнопка `#hdr-theme-btn` (быстрая смена темы в шапке); CSS классы `drawer-extra-only` (≤1023px), `rp-bell-head`, `rp-close-btn`; `metaColor` обновлён; `window.SW_HAS_IDEAS` добавлен в `permsScript`.

**`public/shell-app.js`** — Rail IIFE: `window.openRailPanel(id)` / `window.closeRailPanel()`; `window._onRailOpen` — карта колбэков по секции (lazy-load); Bell/Important/Summary/KB IIFE переключены на Rail вместо самостоятельных модалок; `DRAWER_EXTRAS` обновлён (4 пункта через `openRailPanel`); `loadRailPeople()` — стрип онлайн-сотрудников + полный список в панели; `hdr-theme-btn` обработчик добавлен.

### 22.12.2026 · task 179 · openEntity, профиль-оверлей, sw-ready, фото-аватар в оболочке

**`public/shell-app.js`:** `openEntity(kind, id)` маппит kind→вкладку, держит очередь `_swOpenQueues[tabId]` до получения `{type:'sw-ready'}` от iframe; профиль-оверлей (`#profile-overlay`) с iframe `/kviz/crm/profile/<id>`; `sw-photo-update` обновляет кнопку `#ua-btn` (`img` или инициал из `data-initial`). Анимация `#idle-screen` исправлена (градиент + blur-слой).

**`src/http/shell.ts`:** `data-initial` на `#ua-btn`.

**`kviz/client/src/lib/useOpenEntity.ts`** (новый): React-хук `useOpenEntity(handler)` — слушает `sw-open` message.

**`kviz/client/src/App.tsx`:** посылает `{type:'sw-ready'}` при монтировании.

**`kviz/client/src/pages/crm/ProfilePage.tsx`:** `sw-photo-update` при смене/удалении фото.

### 21.12.2026 · task 170 · Оболочка: значки, боковые кнопки, тема, мобильная шапка, режим ожидания, подсказки поверх всего

**`public/ui/tokens.css`** — добавлены `--z-tooltip:10000`, `--z-modal:9000`, `--shadow-sm`, `--border-strong` (обе темы).

**`kviz/client/src/index.css`** — `ui-modal-overlay` → `var(--z-modal,9000)`; toast → 10001.

**`kviz/client/src/components/Tip.tsx`** — переписан на `createPortal` → тултип в `document.body`, `position:fixed`, z-index 10000. Больше не обрезается `overflow:hidden` родителями.

**`kviz/client/src/tips/tips.ts`** — ≥35 новых tip-id по экранам (касса, расписание, клиенты, воронка, БП, склад, отчёты, настройки).

**`src/http/shell.ts`** — `.hdr-icon-btn` (единый класс вместо inline-style/onmouseover); `--border-strong`/`--shadow-sm` на `#top-bar`/`#shell-footer`; `#sf-clock`; `#sf-idle-btn`; `#idle-screen` (логотип `logonev.png`, градиент, z-index 10100); «Мой профиль» в ua-menu; `@media ≤640`: ideas/sum/kb скрыты из шапки; `.drawer-extra-only` (drawer только на ≤640).

**`public/shell-app.js`** — `buildSideBtns()` из `ALL_TABS_ORDER` + `canTab()`; `setSideBadge(tabName, count)`; `lazyIframe(paneId, iframeId, src)` без 4-го arg; `applyTheme(val, {save})`; `sw-theme`/`sw-activity` listeners; «Мой профиль» → settings + sw-nav; `#sf-clock` IIFE (UTC+5, 30 с); idle IIFE (5 мин, `window.__swBusy`, `window.resetIdle`); KB/Ideas/Sum extras в drawer (`.drawer-extra-only`).

### 17.12.2026 · task 162 · Футер статуса, свёрнутые вкладки, открытые окна, подсказки

**`src/http/shell.ts`** — футер `#shell-footer` (≈26 px): версия сборки + точка статуса (зел/жёлт/красн); скрыт ≤1024, данные дублируются в drawer. Полоса `#win-bar` под вкладками (прокрутка, до 12 чипов). Кнопка `#tabs-collapse-btn` — переключает `.tabs.collapsed` (только иконки). `window.SW_TABS_COLLAPSED`, `window.SW_TIPS_ENABLED` инжектируются server-side.

**`public/shell-app.js`** — 3 новых IIFE: (1) свёрнутые вкладки + `window.ui.tip` на иконках; (2) открытые окна: `openWin/closeWin/activateWin`, LocalStorage по user_id, `win:open/close/update/activate` postMessage, drawer-список; (3) статус-футер: полинг `/kviz/api/status` каждые 30 с, hover/click тултип, offline-обработка.

**`kviz/client/src/components/Tip.tsx`** (новый) — `<Tip id="...">` / `<Tip text="...">`: "?" кнопка, тём. тултип max 240 px, pos top/bottom/left/right, скрывается если `tipsEnabled=false`.

**`kviz/client/src/tips/tips.ts`** (новый) — все тексты `Record<string, string>` по экранам: Касса, Расписание, Клиенты, БП, Склад, Отчёты, Настройки.

**`kviz/client/src/lib/tipsContext.tsx`** (новый) — `TipsContext { enabled, setEnabled }`. App.tsx читает из `/kviz/api/me`, `setEnabled` сохраняет через `PUT /kviz/api/me/ui`.

**`kviz/client/src/lib/useShellWindow.ts`** (новый) — `useShellWindow(meta)`: на mount `win:open`, на unmount `win:close`; возвращает `update(upd)` для смены заголовка.

**GroupedNav.tsx** — `GroupedNavItem.tip?: string`; NavRow рендерит `<Tip text={item.tip}>`.

**SettingsPage.tsx ProfileSection** — чекбокс «Показывать подсказки» через `useTips().setEnabled`.

**KassaPage.tsx** — `<Tip>` на ПКО/РКО/«Закрыть смену». **SchedulePage.tsx** — `<Tip>` на статусных кнопках и «Перенести».

**`public/ui/ui.js`** — `window.ui.tip(el, text)` / `window.ui.removeTip(el)` (singleton tooltip div).

**`public/ui/tips.js`** (новый) — `window.SW_TIPS = {...}` ванильная копия tip-текстов.

### 19.11.2026 · 957ffa7 · task 71 — меню кружка поверх iframe

- `src/http/shell.ts`: `#top-bar` → `position:relative;z-index:10`; корень: `backdrop-filter` на `#top-bar` создавал stacking context с `z-index:auto=0`; `#panes` шёл после в DOM на том же уровне — его iframes перекрывали `.ua-menu`. `.ua-wrap` с `z-index:50` внутри `#top-bar` не мог «победить» `#panes` — их сравнение шло на уровне `#work-area`, где `#top-bar` имел `auto` (0).
- `public/shell-app.js`: `uaMenu.click → stopPropagation` — тема-кнопки не закрывают меню; `window.blur → closeMenu` — клик в iframe закрывает меню (iframes не передают клики в родительский document).

### 19.11.2026 · f7d896f · task 70 — z-index ua-wrap; Profil section в Настройках
- `src/http/shell.ts`: `z-index:50` на `.ua-wrap` — поверх полосы вкладок в шапке (ранее элемент мог быть перекрыт).
- `SettingsPage.tsx`: раздел «Профиль» в группе «Моё» — без прав, доступен всем; `ProfileSection` — аватар, имя, роль, кнопка «Выйти из учётки» с `showConfirm`; синонимы 'профиль'/'выйти'.

### 19.11.2026 · 3b7d4e0 · задача 68.2 — группировка Настроек, всегда-светлые экраны, color-scheme, check:mobile
- **Часть 1 — GroupedNav + SettingsPage:** `kviz/client/src/components/ui/GroupedNav.tsx` (новый) — переиспользуемый аккордеон с поиском+синонимами, localStorage групп, flat-режим для ≤6 разделов; `SettingsPage.tsx` — `NAV_GROUPS_DEF` 7 групп (Моё/Студия/Что продаём/Деньги/Заявки/Команда/Связи и данные), `SYNONYMS`, `visibleGroups` useMemo, сброс раздела при смене прав, sidebar 240px.
- **Часть 2 — Всегда-светлые экраны:** `tokens.css` — `color-scheme: light/dark`; расширен `@media print` (все поверхности, границы, тени → white/black); `shell.ts`/`window.ts` — удалены FOUC-скрипты (конфликтовали с серверным `data-theme`); `window-app.js` — тема из `data-theme`, кнопка 🌙/☀️ → `PUT /kviz/api/me/theme`; `ResultsPage.tsx`/`SharePage.tsx` — always-light useEffect; `App.tsx` — пропускает `/kviz/results` и `/kviz/r/` при синхронизации темы.
- **Часть 5 — check:mobile:** `scripts/check-mobile.js` переписан: `buildPages()` 28+ страниц включая все разделы Настроек, `putTheme(ctx, theme)` меняет тему через API перед каждым прогоном, `checkContrastAll(page)` проходит все текстовые элементы < 4.5:1 с DOM-обходом фона, `CONTRAST_STRICT=1` env, отчёт → `tmp/mobile-check/report.md`. Исправлен CRLF-баг в `loadEnv` (`.replace(/\r$/, '')`).
- **Часть 6 — Документация:** `CLAUDE.md`/`AGENTS.md` — правила темы в профиле, `GroupedNav`, `check:mobile`; `docs/modules/logins.md`, `crm-core.md`, `ovcharka.md`, `scriptolog.md` обновлены.
- **Часть 8 — Playwright-прогон (19.11.2026):** 126 проверок (28 страниц × 2 темы × 2 ширины + results). **0 FAIL · 126 WARN · 0 ERR.** Все страницы открываются; `/kviz/results` в тёмной теме корректно светлый (always-light работает); нет горизонтальных прокруток. WARN: 2 элемента < 3.0:1 контраста на каждой странице в обеих темах — стабильный паттерн, вероятно в shell-навигации; не чинить до частей 3–4.

### 19.11.2026 · c4bb3ab…4a57aa9 · задача 68.1 — тема в профиле, токенизация всех цветов, check:mobile
- **Часть 1 — Тема в профиле:** `app_users.ui_theme text not null default 'light'`; сервер читает тему при `/kviz/api/me` и инжектирует `data-theme` в HTML (`src/http/shell.ts`, `src/http/window.ts`); `App.tsx` синхронизирует тему из API при загрузке и слушает `postMessage({type:'sw-theme'})` от оболочки; `localStorage` остаётся как кэш против FOUC.
- **Часть 2 — PUT `/kviz/api/settings/theme`:** эндпоинт сохраняет тему в `app_users`, шлёт `postMessage` всем iframe; переключатель в меню пользователя (кружок инициала) — Светлая / Тёмная; `AppearanceSection` доступна всем (без проверки прав), `SettingsPage` показывает её без прав на остальное.
- **Часть 3 — Новые токены:** `public/ui/tokens.css` — добавлены `--surface-3`, `--overlay`, `--input-bg`, `--input-border`, `--focus-ring`, `--row-hover`, `--row-alt`, `--glass-strong` в обе темы.
- **Часть 4 — Токенизация ~2500 цветов:** заменены hex/rgba в 68 `.tsx`/`.ts` файлах `kviz/client/src`, `src/http/shell.ts`, `src/http/window.ts`; осталось ~227 — намеренные (серии графиков, палитра тела, TV-редактор, превью плиток темы).
- **Часть 6 — `check:mobile` обновлён:** `.env` загружается вручную; `THEMES=['light','dark']` — все страницы проверяются в обеих темах; `applyTheme()` ставит/убирает `data-theme` через `page.evaluate()`; `checkContrast()` считает минимальный контраст 20 видимых элементов (WCAG luminance); скриншоты именуются `${theme}_${page}_${width}.png`; порог контраста 3.0.

### 18.11.2026 · e5c561d…5c041df · задача 68 — UI Foundation шаг «а» (части 2–7)
- **Часть 2 — Токены:** `public/ui/tokens.css` — все CSS-переменные светлой и тёмной темы, типографика, отступы, радиусы, тени, движение, алиасы старых переменных. Подключён `<link>` в shell.ts (LOGIN_HTML+SHELL_HTML), window.ts, kviz/client/index.html. Прокси `/ui → localhost:3000` в `vite.config.ts`. Инлайн-`:root {}` удалены из shell.ts и window.ts.
- **Часть 3 — Тёмная тема:** инлайн-FOUC-скрипт в `<head>` всех 4 HTML; переключатель «Светлая/Тёмная/Как в системе» в меню пользователя (кружок инициала); оболочка шлёт `postMessage({type:'theme-change',theme})` всем iframe; iframe подписаны через shell-app.js; два `<meta theme-color>` с `media="(prefers-color-scheme:…)"`.
- **Часть 4 — Цвета → токены:** заменены hex-цвета в `index.css` (~192 замен), `shell.ts` (~12), `window.ts` (~10). TV-секция index.css (стр 615–750) защищена.
- **Часть 5 — Шрифт/иконки/viewport:** Manrope через `var(--font)` в index.css; `Icon.tsx` (Lucide, size 16/20/24, stroke 1.75); `useBreakpoint.ts`; SVG-иконки Lucide для вкладок в shell.ts (константа `ICONS`) и shell-app.js (`TAB_ICON`); `viewport-fit=cover` в 3 HTML.
- **Часть 6 — Компоненты:** `Toaster.tsx` (Radix Toast, виды error/success/info); `ConfirmDialog.tsx` + `ConfirmProvider.tsx` (Radix Dialog, возвращает `Promise<boolean>`); `Modal.tsx` переписан на Radix Dialog; `Loading`/`Skeleton`/`EmptyState`/`ErrorState` в `Loading.tsx`; `toast.ts` + `confirm.ts` — singleton-API; `public/ui/ui.js` — ванильный аналог для shell/window; `App.tsx` обновлён (ConfirmProvider+Toaster); все `alert()`/`confirm()` (~18 мест) в SettingsPage/StaffPage/ClientsPage/LeadDrawer/HomePage/NewMeasurePage заменены на `toast.*()` / `showConfirm()`.
- **Часть 7 — Анимации и стекло:** keyframes `slide-in-up`, `fade-in`, `scale-in`; классы `.animate-slide-in/fade-in/scale-in`; `button:active { scale(.97) }`; `.glass-surface/header/sidebar/sheet/menu` в index.css.

### 05.11.2026 · — · модуль создан (чат «UX/UI»)
- Собраны решения по визуалу из `CLAUDE.md`, `infra.md`, `reports.md`, `zamery.md`, `kviz.md`, `crm-*.md`, задач 34–35 и ненумерованного ТЗ «дизайн-система» (05.11).
- Аудит кода `kviz/client/src`, `shell.ts`, `window.ts` — итог в «Открытые баги».

## Открытые баги
Аудит 05.11.2026 (обновлён 18.11.2026 — задача 68). По приоритету:

**P0 — недоделки задачи 68.1 (проверка 19.11 по коду, коммиты c4bb3ab, 4a57aa9, b5b6dc0)**
~~- Настройки не сгруппированы (решение «Меню „Настройки”: группы» не выполнено); любой сотрудник с одним правом `settings.*` видит все разделы.~~ — исправлено задачей 68.2: `GroupedNav` + `SettingsPage` с 7 группами и `visibleGroups` useMemo.
- Проверка check:mobile в обеих темах (Playwright-скриншоты) — `scripts/check-mobile.js` переписан задачей 68.2, **но сам прогон ещё не выполнен** (Часть 8 задачи 68.2).
- Осталось ~590 hex и ~245 rgba (без tokens.css): ClientPage, NewMeasurePage, MyMonthPage, ClientsPage, StaffPage, CashClosing, ReportsPage, index.css; `public/scriptolog.html` (54 hex) — тема не подключена вовсе. → **пауза задача 68.2 части 3–4**, следующая задача.
~~- `/login` и `/r/:token` берут тёмную тему из кэша localStorage (должны быть всегда светлыми); ТВ-экран (`/kviz/results`) принудительно светлым не сделан.~~ — исправлено задачей 68.2: FOUC-скрипты удалены из shell.ts/window.ts; `ResultsPage.tsx`/`SharePage.tsx` always-light useEffect; `App.tsx` пропускает `/kviz/results`/`/kviz/r/`.
~~- Печать: в `@media print` сброшены только 4 токена — граница, surface-2, primary и др. в тёмной теме печатаются тёмными.~~ — исправлено задачей 68.2: `@media print` расширен на все токены поверхностей/теней/текста.
~~- Агент (`public/window-app.js`): свой переключатель 🌙/☀️ пишет только в localStorage, не в профиль; при сообщении без темы — снова `prefers-color-scheme`.~~ — исправлено задачей 68.2: кнопка → `PUT /kviz/api/me/theme`; localStorage убран.
~~- Нет `color-scheme: dark` → нативные select / date / scrollbar в тёмной теме светлые.~~ — исправлено задачей 68.2: `tokens.css` добавлены `color-scheme: light/dark`.
- Не сделаны: функция `textOn(bg)` для цветов из базы (этапы, теги), токены `--zone-*` для фигуры. → пауза, следующая задача.
~~- `check:mobile`: тема ставится атрибутом; маршруты неполные; контраст — только 20 элементов без списка; чёрный фон пропускался.~~ — исправлено задачей 68.2: `putTheme` через API, `buildPages()` 28+ страниц, `checkContrastAll` полный обход DOM.
~~- Документы: `CLAUDE.md`/`AGENTS.md`, `logins.md`, `crm-core.md` не обновлены.~~ — исправлено задачей 68.2.

**P0 — после задачи 68 (найдено 18.11, проверка Сергея)**
~~- Тёмная тема включилась по системе Windows, а экраны остались светлыми: в `.tsx` осталось ~2320 hex-цветов в inline-стилях (ЧАСТЬ 4 задачи 68 сделана только для `index.css`/`shell.ts`/`window.ts`) и ~35 мест `rgba(255,255,255,…)` (карточки Замеров, `.logout-btn` и др.). Итог — светлый текст на белом фоне, надписи «теряются» (скрин: карточки «Новый замер» / «InBody», кнопка «Сергей · Выйти»).~~ — исправлено задачей 68.1 (c4bb3ab…4a57aa9): ~2500 hex/rgba заменено на токены в 68 файлах.
~~- На компьютере переключателя темы нет: меню пользователя `.ua-wrap` (Светлая / Тёмная / Авто) показывается только ≤1024, на >1024 вместо него `.logout-btn`. Переключатель называется «Авто», а решено «Как в системе».~~ — исправлено задачей 68.1: переключатель в `.ua-wrap` показывается всегда, режимы «Светлая»/«Тёмная», тема хранится в профиле.
~~- `npm run check:mobile` и Playwright-скриншоты в задаче 68 не выполнены: `scripts/check-mobile.js` читает `process.env`, но не загружает `.env` (там `E2E_LOGIN`/`E2E_PASSWORD` есть) → нужен `node --env-file=.env` или dotenv.~~ — исправлено задачей 68.1: `.env` загружается вручную в скрипте, двойной прогон (light/dark).

**P1 — ломает единообразие и мобильную версию**
1. Общие компоненты не используются: `Modal`, `ResponsiveTable`, `FilterBar`, `PageHeader` не импортирует ни один экран. В `SettingsPage` своя локальная `Modal`; ещё 8 экранов делают свои оверлеи `position:'fixed'` (Kassa, LeadDrawer, Settings, AdminPage, CashClosing, ManagerPage, ClientPage, ReportsPage). Поэтому лист снизу, «Фильтры (N)» и карточки таблиц на телефоне по факту не работают — задача 34 ч.1 выполнена только наполовину.
2. Мобильная дизайн-система («задача 36», 05.11) не выполнена: номер 36 ушёл в crm-leads, ТЗ в очереди нет.
3. Разные точки перелома: в `index.css` — 420, 560, 600, 640, 760, 767, 768, 899, 960, 1199, 1200; оболочка 1023/1024, вкладки 640. На планшете (641–1024): гамбургер оболочки + десктопная вёрстка внутри вкладок. (ReportsPage JS `innerWidth < 480` → `useBreakpoint()` заменён, задача 68)
4. Мелкий текст: `fontSize` 9–12 px ~380 раз (11 px — 101, 10 px — 48, 9 px — 5). Правило «мельче 13 не использовать» нарушено массово.
~~5. `alert()` / `confirm()` — 18 мест — исправлено задачей 68: все заменены на `toast.*()` / `showConfirm()`.~~
~~6. Два шрифта — исправлено задачей 68: Manrope везде через `var(--font)`.~~

**P2 — разнобой стилей**
7. ~1700 inline `style={{}}` (ReportsPage 482, ClientPage 251, Settings 180, Kassa 143, Clients 89). Мобильные правки задачи 34 сделаны через `!important` поверх inline-стилей — хрупко.
8. Часть hex-цветов осталась в inline `style={{}}` и в файлах, которые задача 68 не трогала (ManagerPage, KassaPage, ClientPage, ReportsPage). Основные (~192) заменены в index.css/shell.ts/window.ts (задача 68).
9. Радиусы 2/4/6/7/8/10/12/14/16/20 и десятки вариантов padding — нет шкалы.
10. Три разных фона: оболочка `#eef2f7`, вкладки `#f7f8fc`, часть экранов `#f8fafc`. Стекло (blur) только в оболочке, `/results` и мобильных панелях — вкладки плоские.
~~11. `viewport` без `viewport-fit=cover` — исправлено задачей 68.~~
12. Модалки Кассы (`width 90%, maxWidth 420`) — не лист снизу.
~~13. Иконки — смесь эмодзи — исправлено задачей 68: Lucide SVG в оболочке, `Icon` в React.~~

**P3 — состояния и мелочи**
14. Компоненты `Loading`/`Skeleton`/`EmptyState`/`ErrorState` созданы (задача 68), но ещё не внедрены в экраны — 16 мест с «Загрузка…» остались.
15. `ResponsiveTable` в карточках показывает все колонки столбиком (нужно 2–4 главных + «Подробнее»).
16. Огромные файлы экранов (ReportsPage 3669 строк, SettingsPage 2148, ClientPage 1951) — дизайн-правки в них дорогие и рискованные.
17. PWA без service worker: нет экрана «нет сети».
18. `LeadDrawer` на iOS — проверить fixed-позицию (`crm-leads.md`).

## Следующее
- **24.12.2026, список Сергея (42 пункта).** ТЗ 201 (режимы меню, собрано), ТЗ 204 (светлая тема, токены цвета панелей, проверка цветов до сборки, профиль). Причины и решения: `docs/plan-2026-12-24-tz.md`.
- **23.12.2026, макет навигации (Сергею понравился: шрифт, цвета, раскладка).** https://claude.ai/artifact/JS6s2zAHU6AzsecHmLpXKY . Слева 7 разделов (Лента, CRM, Касса, Операции, Работа, Отчёты, Настройки), сверху содержимое раздела с выпадающими меню, одна жёлтая кнопка действия, таблетки режимов. Решение Сергея 23.12 17:26: встроить в текущие ТЗ, а не делать отдельно. Данные, права и адреса экранов не меняются. Образец: `docs/reference/maket-nav-2026-12-23.html`.
  - Меню (слева разделы, сверху содержимое) в **192**, старое меню остаётся переключателем. Общий вид (блоки, жёлтая кнопка, таблетки, фоны) в **193**. Касса в **194**, Воронка и Расписание в **195**. Остальные экраны и цвета, прописанные вручную, в **200**. Все ТЗ в `docs/tasks/`.
  - Порядок: 188, 189, 190, 192, 193, 191, 194, 195, 197, 196, 198, 200, 199.
  - **Решения Сергея 23.12 17:34.** Расписание не трогать: карточки, сетка и логика как есть, можно только шрифт. Лента остаётся его, в три колонки, только шрифт. Доски (Воронка, БП, Задачи) по макету.
  - Три режима меню в Оформлении: вкладки сверху, слева и сверху, слева с группами.
  - Предложения Claude, Сергей не возражал: Расписание отдельной кнопкой слева; полоса прячется при прокрутке вниз.
- **23.12.2026 — список Сергея (50 пунктов), записано, ТЗ не собирать до «собирай».** План, причины, вопросы: `docs/plan-2026-12-23-tz.md`.
  - ТЗ 190: п.15 `showConfirm` вызывают с объектом в 8 местах (React #31); п.34 название окна в БП и Складе белым в обеих темах, остальные шрифты пока не трогать, точечно позже.
  - ТЗ 193: п.2 логотип ожидания ×4, миссия ×3; п.13 плавающие блоки 12/14 px на всех вкладках; п.38 калькулятор; п.39 комната агента (визуал).
  - ТЗ 195: п.28 единое меню правой кнопки.
- **22.12.2026 — список Сергея (24 пункта), записано, ТЗ не собирать до «собирай».** План: `docs/plan-2026-12-22-tz.md`.
  - ~~22.12 новое (ТЗ 185): правая панель, цветной фон + стекло~~ — выполнено (Stages 1–4).
  - Lite-mode переключатель в Настройки → Оформление (UI-часть отложена).
  - п.6 ожидание: logonev.png не в git (.gitignore img/) → 404; миссия 19→21 px; сильнее размытие; светлая тема почти не видна → ТЗ 179.
  - п.7 «tasks» в открытых окнах → «Задачи» → ТЗ 179.
  - п.8 подсказки: направление к центру экрана, учёт шапки → ТЗ 179.
  - п.18 зелёная точка Avatar.tsx обрезается overflow:hidden → ТЗ 179.
  - п.21 поиск: телефон от 4 цифр, несуществующие колонки в search.ts, не открываются результаты → ТЗ 179.
- **19.12.2026 — список Сергея (43 пункта), записано, ТЗ не собирать до «собирай».** План и ответы: `docs/plan-2026-12-19-tz.md`.
  - п.10, 16, 17, 18, 20, 26 (значки, мобильный гамбургер, меню профиля, тема, шапка/футер/ожидание, подсказки поверх всего) → ТЗ 170, подробно в infra.md и плане 19.12.
- **16.12.2026 — Сергей, план ТЗ 154–168 (записано, ТЗ не собирать до «собирай»), полностью в `docs/plan-2026-12-16-tz.md`.**
  - ТЗ 162: подсказки-всплывашки везде, единый компонент; свёрнутые вкладки; футер.
- **02.12.2026 — тред «Фиксы: метки, отметки, аварийное меню» (обсуждаем, ТЗ не собирать до «собирай»; план ТЗ 120–125, вопросы Сергею заданы 02.12).**
  - **База знаний (ТЗ 124):** кнопка рядом с кружком учётки → popup на весь экран: разделы → темы → обучение. Админ меняет текст и структуру. Только для пользователей (не для админа). Не писать про синхронизации, переезды, внутреннюю кухню; **никаких упоминаний других CRM**. Дальше — каждое нововведение сразу дописывать в обучение (правило в CLAUDE.md).
  - **Дизайн меток/карточек:** системный визуал CRM, смайлы Unicode (видны на любом устройстве). Детали — crm-schedule.md и crm-core.md (02.12).
  - **Ответы Сергея 02.12:**
    - База знаний: структура свободная, пока только текст (без картинок).
- **(записано 25.11.2026, сводка незакрытых задач, решения Сергея)** Планшет решён: в портретной ориентации гамбургер, в альбомной — вкладки (уже работает, оставляем).
- ~~Шаг «а» — фундамент — выполнено задачей 68 (18.11.2026).~~
- ~~**Задача 68.1:** тема в профиле, раздел «Оформление», переключатель, перевод цветов на токены, `check:mobile` — выполнено 19.11.2026 (c4bb3ab…4a57aa9).~~
- ~~**Задача 68.2 части 1–2, 5–6:** группировка Настроек (GroupedNav), всегда-светлые экраны, color-scheme, check:mobile переписан, документация — выполнено 19.11.2026.~~
- **Задача 68.2 Часть 8 — Playwright-скриншоты:** запустить `npm run check:mobile`, проверить каждый экран в light/dark при 375 и 1440, зафиксировать цветовые проблемы (не чинить), убедиться что `/login`/`/kviz/results`/`/r/:token` светлые в тёмной теме.
- **Следующая задача — оставшиеся hex/rgba:** ~590 hex в ClientPage/NewMeasurePage/MyMonthPage/ClientsPage/StaffPage/CashClosing/ReportsPage/index.css; `public/scriptolog.html` (54 hex); `textOn(bg)`, `--zone-*`; тёмная тема Скриптолога.
- **Шаг «б» — оболочка «как приложение»:** телефон — плотная шапка с ☰, боковая панель, нижняя панель (4 вкладки + «Ещё»), свайп между вкладками, FAB по вкладкам (см. решения 18.11), меню выбора; компьютер — вкладки слева столбиком с иконками (как Telegram Desktop). Учесть права по вкладкам (`logins.md`). ПКМ-меню, Ctrl+K (cmdk), свайпы строк, горячие клавиши — тоже шаги «б»/«в».
- **Шаг «в» — экраны по очереди на общих компонентах:** 1) Настройки — группы, поиск, разворачивание, `MobileAccordion`; 2) Отчёты — тот же `MobileAccordion`; 3) Менеджер, Касса, Клиенты; 4) Замеры и отчёт клиента; 5) остальное (Воронка, Квалификация, Агент). Также внедрить `Loading`/`Skeleton`/`EmptyState`/`ErrorState` в экраны (14 из «Открытых багов»).
- Планшет 641–1024 — отдельная задача позже (решено 05.11).
- Ослабить blur на телефоне.
