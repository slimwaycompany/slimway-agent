# Состояние проекта — карта модулей

Обновляется после каждой задачи (см. `CLAUDE.md`, раздел 8). Подробности — в `docs/modules/<имя>.md`.

Статусы: 🟢 работает · 🟡 в работе / частично · ⚪ заглушка / запланировано · 🔴 сломано

| Модуль | Файл | Чат в claude.ai | Статус | Обновлено | Последнее изменение |
|---|---|---|---|---|---|
| Лента, уведомления, идеи | `modules/feed.md` | Агент и овчарка | 🟢 | 04.12.2026 | task 129: лента постов, реакции, опросы, благодарности, ДР/годовщины; колокольчик в оболочке; сокровищница идей |
| Инфраструктура, вход, оболочка | `modules/infra.md` | Агент и овчарка | 🟢 | 04.12.2026 | task 129: feed/ideas вкладки в оболочке, bell dropdown, /run/feed-auto; ранее: task 128 Server-Timing, gzip, refCache |
| Логины, сотрудники, роли | `modules/logins.md` | Логины | 🟢 | 14.12.2026 | task 140.4.1: legacyPermsFromAccess — только create/edit/post/unpost/delete/status дают edit (print/export больше нет); can() v3-fallback — +unpost/delete/status; canDoAny, ownerFilterIds; invalid-action filter; parent-scope для bp.<proc>.<stage> |
| Протект (защита и надёжность) | `modules/protect.md` | Протект | 🟢 | 05.12.2026 | task 126.2: флаги maintenance/pz1 в app_system_flags, loadFlagsFromDb+setInterval 10 с, честные ошибки АЗ5 через Render |
| Задачи (канбан) | `modules/tasks.md` | Спроектировать канбан и базу знаний | ⚪ | 04.12.2026 | спроектировано: один канбан, режимы постановщик/исполнитель/наблюдатель, механика и визуал Trello, колонки и метки — в Настройках; ТЗ 130 переписать |
| База знаний и обучение | `modules/kb.md` | Спроектировать канбан и базу знаний | 🟢 | 05.12.2026 | task 132: 5 вкладок, типы статей, картинки/галерея/вложения, 40+ статей (оборудование, скрипты, обучение Хармози, регламенты/СОП/бланки) |
| Склад | `modules/sklad.md` | Спроектировать модуль Склад | 🟡 | 10.12.2026 | task 139.2: Акт оприходования ТМЦ (surplusActHtml) + Акт переоценки (repriceActHtml); «Основание» обязательно для surplus |
| Агент воронки Fitbase | `modules/agent.md` | Агент и овчарка | 🟢 | 01.12.2026 | task 119: fitbase.disabled — все Fitbase-задачи уважают флаг; fitbaseSalesMirror — зеркало продаж каждые 15 мин |
| Овчарка (окно уведомлений) | `modules/ovcharka.md` | Агент и овчарка | 🟢 | 19.11.2026 | task 72: sw.js не перехватывает navigate-запросы — FetchEvent network error исправлен |
| Бизнес-процессы (BP) | `modules/bp.md` | CRM: касса | 🟢 | 14.12.2026 | task 140.4.1: own-scope фильтр в GET /bp/:process/cards (только author/subject = session.id для не-approver/не-see_all); /move — canDo('bp.<proc>.<toStage>','status') |
| Менеджер (чек-лист, смены) | `modules/manager.md` | Менеджер и квалификация | 🟢 | 05.12.2026 | task 131: кнопки смены удалены из ManagerPage, ссылка на /crm/bp/checkin |
| Квалификация (звонки) | `modules/kviz.md` | Менеджер и квалификация | ⚪ | 21.11.2026 | task 80: вкладка скрыта (KVIZ_TAB_VISIBLE=false), логика qualify перенесена в этапы CRM |
| Замеры и InBody | `modules/zamery.md` | Замеры | 🟢 | 14.12.2026 | task 152: ensureBodyClientForCrm, поиск/создание клиентов CRM в Замерах, InBody-отчёт и скан видят CRM-клиентов, backfill-кнопка, импорт обновляет кэш Fitbase |
| Отчёты | `modules/reports.md` | Отчёты | 🟢 | 10.12.2026 | task 139.2: «Работа диетолога» — провал в сотрудника, попап заметок клиента; fix branch_id/is_deleted в запросе заметок |
| ТВ (результаты студии) | `modules/tv.md` | ТВ | 🟢 | 17.11.2026 | task 64: живой фон (blob-анимация), тени/стекло/покачивание, переходы слайдов, точки, прогресс, блик, вспышка, эффекты в редакторе |
| Скриптолог (расширение) | `modules/scriptolog.md` | Скриптолог | 🟢 | 09.12.2026 | task 136: фикс дублей ~30 EasyChat-сообщений — insert-first + load без time-filter + futureScheduled-only orphan cancellation |
| CRM: настройки и клиенты | `modules/crm-core.md` | CRM: настройки и клиенты | 🟢 | 11.12.2026 | task 140.2.1: loadClient вынесена в useCallback — setMainPlan больше не падает |
| CRM: касса | `modules/crm-kassa.md` | CRM: касса | 🟢 | 14.12.2026 | task 140.4.1: shift endpoints — canDo('kassa.shift_open_close','create'); РКО/ПКО — 8 действий отдельно, created_by_id/posted_by_id, own-scope filter, delete-posted требует unpost+delete; клиент — useCan per action |
| CRM: расписание | `modules/crm-schedule.md` | CRM: расписание | 🟢 | 04.12.2026 | task 128: emitLive на 6 booking-мутаций; SchedulePage stale-cache+prefetch; useLive обновляет открытый день |
| CRM: лиды и воронка | `modules/crm-leads.md` | CRM: лиды и воронка | 🟢 | 14.12.2026 | task 151: связать/создать карточку клиента из заявки; 3 эндпоинта, блок в LeadDrawer, иконки на доске/списке |
| Чаты (EasyChat / ФитБейс Чат) | `modules/chats.md` | Чаты (EasyChat) | ⚪ | 05.11.2026 | Модуль создан, исследование: ФБЧ = своя разработка Fitbase, WhatsApp по QR, API не найден |
| Агрегатор мессенджеров | `modules/aggregator.md` | Агрегатор мессенджеров | 🟡 | 30.11.2026 | task 118.2: отправка 404 (fix route), channel_id из чата, реалтайм SSE, инкрементальные сообщения, кнопка «Повторить»; ждёт SQL+env |
| UX/UI (дизайн-система, оболочка, мобильная) | `modules/ui.md` | UX/UI | 🟡 | 19.11.2026 | task 71: меню кружка поверх iframe (#top-bar stacking context fix) |
| Бизнес-процессы (возвраты) | `modules/bp.md` | CRM: касса | 🟢 | 05.12.2026 | task 131: теперь в bp.md; возвраты — отдельный раздел в BpPage через crm.ts refund-requests |
| Контроль менеджеров | `modules/control.md` | Контроль | 🟡 | 18.11.2026 | task 66: каталог проверок, линейки ролей (версии), движок v2, конструктор в Настройках, API, temp экран |
| Telegram-бот клиентов | `modules/telegram-bot.md` | Telegram-бот клиентов | 🟡 | 17.11.2026 | task 60: InBody детальный экран — 4 блока (состав/до цели/с прошлого/со старта), навигация ‹/›, ideal_weight |
| Виртуальная АТС (OnlinePBX) | `modules/pbx.md` | АТС (OnlinePBX) | 🟡 | 21.11.2026 | модуль создан; приёмник вебхука из task 65, объём «виртуальной АТС» уточняется |
| OCR (лист, QR, штрих-коды, EAN) | `modules/ocr.md` | OCR | ⚪ | 25.11.2026 | модуль заведён; QR InBody уже в zamery.md, требования собираются |
| SW — ИИ-ассистент (JARVIS) | `modules/sw.md` | SW (ассистент) | ⚪ | 26.11.2026 | модуль заведён: технический анализ концепции, Алиса, архитектура ядра в slimway-agent; вопросы Сергею |
| Офлайн (работа без сервера) | `modules/offline.md` | Завести модуль «Офлайн» | ⚪ | 08.12.2026 | модуль заведён: PWA-кеш интерфейса, IndexedDB-копия данных, очередь действий, чтение из Supabase при падении Render; без офлайна для денег/смены/склада; после 131.1, до ускорения |

Вкладка «Воронка» — модуль `modules/crm-leads.md` (пока заглушка, собираем требования).

**Сводное задание 25.11.2026** — незакрытые задачи из Google-таблицы разложены по ТЗ 98–105 (106 — предоплата/рассрочка, ждёт схему): `docs/tasks/_svodka-2026-11-25/README.md` (порядок, SQL, что на паузе). Решения Сергея — в «Следующем» файлов модулей (запись 25.11.2026).

## Как пользоваться
- **Claude Code:** перед задачей — `CLAUDE.md` → этот файл → файл модуля из строки `Модуль:` в ТЗ. После задачи — обновить файл модуля, эту таблицу и `QUEUE.md`.
- **Чат claude.ai:** в начале чата прочитать `CLAUDE.md`, этот файл и файлы своего модуля с компьютера Сергея (`C:\Users\SKUPKA\Desktop\agent`). Перед каждым новым ТЗ перечитать файл модуля (Claude Code мог его обновить). ТЗ начинать строкой `Модуль: <имя>`.
