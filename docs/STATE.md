# Состояние проекта — карта модулей

Обновляется после каждой задачи (см. `CLAUDE.md`, раздел 8). Подробности — в `docs/modules/<имя>.md`.

Статусы: 🟢 работает · 🟡 в работе / частично · ⚪ заглушка / запланировано · 🔴 сломано

| Модуль | Файл | Чат в claude.ai | Статус | Обновлено | Последнее изменение |
|---|---|---|---|---|---|
| Инфраструктура, вход, оболочка | `modules/infra.md` | Агент и овчарка | 🟢 | 04.12.2026 | task 128: Server-Timing, gzip, refCache (5 мин), useCachedApi (localStorage stale-while-revalidate), live-relay date |
| Логины, сотрудники, роли | `modules/logins.md` | Логины | 🟢 | 04.12.2026 | task 126: трекинг сессий (sid в токене, app_sessions, revoke); 2FA (TOTP otplib, SecuritySection) |
| Протект (защита и надёжность) | `modules/protect.md` | Протект | 🟢 | 04.12.2026 | task 126.1: express.json для vault, wrap()-хелпер try/catch, vapi() — «Нет связи» только при сетевой ошибке |
| Склад | `modules/sklad.md` | CRM: касса | ⚪ | 04.12.2026 | task 126 ч3: вкладка Склад — 5 заглушек, право sklad.main |
| Агент воронки Fitbase | `modules/agent.md` | Агент и овчарка | 🟢 | 01.12.2026 | task 119: fitbase.disabled — все Fitbase-задачи уважают флаг; fitbaseSalesMirror — зеркало продаж каждые 15 мин |
| Овчарка (окно уведомлений) | `modules/ovcharka.md` | Агент и овчарка | 🟢 | 19.11.2026 | task 72: sw.js не перехватывает navigate-запросы — FetchEvent network error исправлен |
| Менеджер (чек-лист, смены) | `modules/manager.md` | Менеджер и квалификация | 🟢 | 03.12.2026 | task 125: одна кнопка смены в shell: нет устройства → серая; доверен+нет смены → камера+роль+start; доверен+смена → «Отметиться» |
| Квалификация (звонки) | `modules/kviz.md` | Менеджер и квалификация | ⚪ | 21.11.2026 | task 80: вкладка скрыта (KVIZ_TAB_VISIBLE=false), логика qualify перенесена в этапы CRM |
| Замеры и InBody | `modules/zamery.md` | Замеры | 🟢 | 26.11.2026 | task 108Б: интервал замеров из params.days метки, timerLabel(intervalDays) в карточке клиента |
| Отчёты | `modules/reports.md` | Отчёты | 🟢 | 04.12.2026 | task 128: isDayOff дефолт false — 1-е число больше не выходной автоматически |
| ТВ (результаты студии) | `modules/tv.md` | ТВ | 🟢 | 17.11.2026 | task 64: живой фон (blob-анимация), тени/стекло/покачивание, переходы слайдов, точки, прогресс, блик, вспышка, эффекты в редакторе |
| Скриптолог (расширение) | `modules/scriptolog.md` | Скриптолог | 🟢 | 16.11.2026 | task 48-4: trial_24h без подарка; safeDeleteDelayed — cancelled только после OK/404 |
| CRM: настройки и клиенты | `modules/crm-core.md` | CRM: настройки и клиенты | 🟢 | 03.12.2026 | task 125: заморозка клиента — кнопка в шапке КК, freeze/unfreeze эндпоинты, freeze_until в crm_clients; PlanWindow — бейдж «⏸ Пауза» |
| CRM: касса | `modules/crm-kassa.md` | CRM: касса | 🟢 | 04.12.2026 | task 126 ч1: открытие смены без ввода суммы; GET /shifts/current возвращает last_closed |
| CRM: расписание | `modules/crm-schedule.md` | CRM: расписание | 🟢 | 04.12.2026 | task 128: emitLive на 6 booking-мутаций; SchedulePage stale-cache+prefetch; useLive обновляет открытый день |
| CRM: лиды и воронка | `modules/crm-leads.md` | CRM: лиды и воронка | 🟢 | 04.12.2026 | task 128: refCache для funnels/lead-tags/lost-reasons/app-users/ad-sources; FunnelPage stale-while-revalidate + кеш лидов |
| Чаты (EasyChat / ФитБейс Чат) | `modules/chats.md` | Чаты (EasyChat) | ⚪ | 05.11.2026 | Модуль создан, исследование: ФБЧ = своя разработка Fitbase, WhatsApp по QR, API не найден |
| Агрегатор мессенджеров | `modules/aggregator.md` | Агрегатор мессенджеров | 🟡 | 30.11.2026 | task 118.2: отправка 404 (fix route), channel_id из чата, реалтайм SSE, инкрементальные сообщения, кнопка «Повторить»; ждёт SQL+env |
| UX/UI (дизайн-система, оболочка, мобильная) | `modules/ui.md` | UX/UI | 🟡 | 19.11.2026 | task 71: меню кружка поверх iframe (#top-bar stacking context fix) |
| Бизнес-процессы (возвраты) | `modules/crm-kassa.md` | CRM: касса | 🟢 | 02.12.2026 | task 121: заявки на возврат — создание, согласование, проведение; BpPage, API refund-requests |
| Контроль менеджеров | `modules/control.md` | Контроль | 🟡 | 18.11.2026 | task 66: каталог проверок, линейки ролей (версии), движок v2, конструктор в Настройках, API, temp экран |
| Telegram-бот клиентов | `modules/telegram-bot.md` | Telegram-бот клиентов | 🟡 | 17.11.2026 | task 60: InBody детальный экран — 4 блока (состав/до цели/с прошлого/со старта), навигация ‹/›, ideal_weight |
| Виртуальная АТС (OnlinePBX) | `modules/pbx.md` | АТС (OnlinePBX) | 🟡 | 21.11.2026 | модуль создан; приёмник вебхука из task 65, объём «виртуальной АТС» уточняется |
| OCR (лист, QR, штрих-коды, EAN) | `modules/ocr.md` | OCR | ⚪ | 25.11.2026 | модуль заведён; QR InBody уже в zamery.md, требования собираются |
| SW — ИИ-ассистент (JARVIS) | `modules/sw.md` | SW (ассистент) | ⚪ | 26.11.2026 | модуль заведён: технический анализ концепции, Алиса, архитектура ядра в slimway-agent; вопросы Сергею |

Вкладка «Воронка» — модуль `modules/crm-leads.md` (пока заглушка, собираем требования).

**Сводное задание 25.11.2026** — незакрытые задачи из Google-таблицы разложены по ТЗ 98–105 (106 — предоплата/рассрочка, ждёт схему): `docs/tasks/_svodka-2026-11-25/README.md` (порядок, SQL, что на паузе). Решения Сергея — в «Следующем» файлов модулей (запись 25.11.2026).

## Как пользоваться
- **Claude Code:** перед задачей — `CLAUDE.md` → этот файл → файл модуля из строки `Модуль:` в ТЗ. После задачи — обновить файл модуля, эту таблицу и `QUEUE.md`.
- **Чат claude.ai:** в начале чата прочитать `CLAUDE.md`, этот файл и файлы своего модуля с компьютера Сергея (`C:\Users\SKUPKA\Desktop\agent`). Перед каждым новым ТЗ перечитать файл модуля (Claude Code мог его обновить). ТЗ начинать строкой `Модуль: <имя>`.
