Модуль: tasks (Канбан задач)

═══════════════════════════════════════
ТЗ 165.3 — Хотфикс: вкладка «Задачи» вечно «Загрузка…» (неверные пути API)
═══════════════════════════════════════
Симптом (Сергей, после 165.2): вкладка открывается, но доска вечно «Загрузка…». В консоли 404 на https://slimway-agent.onrender.com/tasks/board?mode=assigned, /tasks/labels, /tasks/staff, /tasks/templates и «Unexpected token '<', "<!DOCTYPE"… is not valid JSON» (сервер вернул HTML страницы вместо JSON).
Причина: клиент вызывает `apiGet('/tasks/…')`, а `api.ts` подставляет префикс `/kviz` только пути, начинающиеся с `/api`; сервер же слушает `/kviz/api/tasks/*` (src/http/tasks.ts). Все запросы уходят на несуществующий `/tasks/*`.

ЧАСТЬ 1 — Исправить пути
- Во всех файлах kviz/client/src/pages/crm/tasks/*.tsx (TasksPage, CardWindow, TaskCalendar, TaskArchive, TaskTemplates), в TasksWidget (Widgets.tsx) и в разделе Настройки → Задачи заменить `/tasks/…` на `/api/tasks/…` во всех вызовах apiGet/apiPost/apiPatch/apiDelete и fetch. Найти поиском: `'/tasks`, "`/tasks", "/tasks/".
- Сверить КАЖДЫЙ путь клиента с реальным роутом в src/http/tasks.ts: board, labels, staff, templates, columns, cards, archive, calendar, my-counts и т.д. Если роута нет (в консоли 404 на /tasks/staff и /tasks/templates) — добавить на сервере (staff = список сотрудников для исполнителей/наблюдателей из app_users: id, display_name, должность; templates = шаблоны с is_template = true по охвату).
- В apiGet/apiPost добавить защиту: если ответ не JSON (content-type не application/json) или статус ≥ 400 — бросать понятную ошибку, а не падать в `r.json()`; на доске показывать «Не удалось загрузить задачи. Повторить» с кнопкой, а не вечную «Загрузка…». Сделать этот слой общим (api.ts), чтобы не повторилось в других экранах.

ЧАСТЬ 2 — Другие ошибки из консоли
- GET /kviz/api/me/prefs/summary → 500 (ТЗ 163): вероятно, не выполнен SQL-163 (таблица app_user_prefs). Сервер должен отвечать значениями по умолчанию, а не 500, если таблицы нет (логировать причину). Сергею: выполнить SQL-163.
- GET /favicon.ico 404 — добавить favicon (иконка SlimWay) в public/ и ссылку в index.html/shell.

ЧАСТЬ 3 — Проверка и коммит
1. Вкладка «Задачи»: доска с колонками и карточками открывается, фильтры Мои/Создал/Слежу/Все и метки грузятся.
2. Создать карточку, перетащить, открыть окно карточки, Календарь, Архив, Шаблоны — без 404 в консоли.
3. Консоль вкладки без красных ошибок (кроме внешних).
4. Прогнать `npx tsc --noEmit -p kviz/client`.
```
npm run build
git add -A
git commit -m "ТЗ 165.3: хотфикс путей API вкладки Задачи, обработка не-JSON ответов"
git push
```
Обнови docs/modules/tasks.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.
