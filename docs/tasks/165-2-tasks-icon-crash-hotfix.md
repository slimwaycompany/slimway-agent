Модуль: tasks (Канбан задач)

═══════════════════════════════════════
ТЗ 165.2 — Хотфикс: вкладка «Задачи» падает (React error #130)
═══════════════════════════════════════
Симптом (Сергей, прод после 165.1): при открытии вкладки «Задачи» срабатывает ErrorBoundary:tasks, «Minified React error #130» (элемент неопределённого типа), в консоли ещё 404 и 500 на загрузке ресурсов.
Причина #130 найдена по коду: компонент `Icon` (kviz/client/src/components/ui/Icon.tsx) принимает пропс `icon={LucideComponent}` (+ size только 16|20|24, без style), а в ТЗ 165/165.1 он вызван как `<Icon name="check" />` / `name="ChevronLeft"` — Ic = undefined → падение. Затронуты:
- pages/crm/tasks/TasksPage.tsx (check-square, message-square, paperclip, plus, Layout, Calendar, Archive, Copy)
- pages/crm/tasks/CardWindow.tsx (check, x, send, eye/eye-off, archive, copy, activity, EVENT_KIND_ICONS и пр.)
- pages/crm/tasks/TaskCalendar.tsx, TaskArchive.tsx, TaskTemplates.tsx (ChevronLeft/Right, X, CheckSquare, Plus, Trash2)
Проверь так же Widgets.tsx (TasksWidget) и любые другие места, где Icon вызван с name=.

═══════════════════════════════════════
ЧАСТЬ 1 — Починить иконки
═══════════════════════════════════════
- Заменить все вызовы на `<Icon icon={Check} size={…} />` с импортом из 'lucide-react' (Check, X, Send, Eye, EyeOff, Archive, Copy, Activity, CheckSquare, MessageSquare, Paperclip, Plus, LayoutGrid, Calendar, ChevronLeft, ChevronRight, Trash2). Если иконка нужна по строковому ключу (EVENT_KIND_ICONS) — хранить в карте ключ → компонент Lucide, а не строки; запасной вариант `Activity`.
- Размеры привести к допустимым 16|20|24 либо расширить тип IconProps (size?: number) и убрать неподдерживаемый `style` (передавать цвет через className или обёртку span).
- Запретить повторение: в tsc строгая проверка должна ловить такие ошибки — прогнать `npx tsc --noEmit -p kviz/client` и устранить ВСЕ ошибки типов в pages/crm/tasks/* (сборка vite их не показывает, поэтому и прошло).

═══════════════════════════════════════
ЧАСТЬ 2 — 404 и 500 в консоли
═══════════════════════════════════════
- Открыть вкладку на проде или локально, во вкладке Network найти запрос со статусом 404 и запрос со статусом 500, выписать URL.
- 500 вероятнее всего из-за поля, которого нет в базе (SQL-165.1 мог быть не выполнен: repeat_rule, reminded_at, is_template и др.). Серверу в этом случае отвечать 503 «Не выполнен SQL-165.1» и не падать; доска (колонки/карточки) должна открываться и БЕЗ SQL-165.1 (запросы без новых полей, новые функции — календарь/повтор/шаблоны/архив — скрыты или отвечают 503).
- 404 — проверить пути /kviz/api/tasks/* на клиенте против роутов в src/http/tasks.ts (calendar, templates, archive) и статический ресурс (шрифт/иконка/звук) — исправить путь.
- Все ошибки Supabase логировать в сервере с названием эндпоинта.

═══════════════════════════════════════
ЧАСТЬ 3 — Проверка и коммит
═══════════════════════════════════════
1. Вкладка «Задачи» открывается, доска видна, DnD работает.
2. Окно карточки, календарь, архив, шаблоны открываются без ошибок; консоль чистая (нет 404/500).
3. `npx tsc --noEmit -p kviz/client` — без ошибок в tasks.
```
npm run build
git add -A
git commit -m "ТЗ 165.2: хотфикс иконок вкладки Задачи, 404/500"
git push
```
Обнови docs/modules/tasks.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.
