Модуль: reports

# 133 — Хотфикс: кассир продажи, проведённой под чужой учёткой

Продажа 50 550 ₸ от 07.12.2026 (Fitbase order 1041) проведена кассиром другим кассиром под учёткой администратора.
В отчёте «По кассирам» засчитана владельцу учётки.

Разбор: в данных Fitbase по этой продаже фактического кассира нет — `created_by_user` и `initiator` = владелец учётки (id 8),
`manager` = другой сотрудник, `influenced_by` = null. Код берёт кассира правильно (= автор операции, как решено ранее),
поэтому нужна ручная правка, которая не затирается синком.

- SQL: колонка `fitbase_operations.cashier_manual boolean not null default false`.
- `runFitbaseOps` не перезаписывает `cashier` у строк с `cashier_manual = true` (синк перекачивает последние 2 дня).
- Данные: `fitbase_operations.cashier` (отчёты, ЗП, менеджер) и `crm_sales.cashier` (отчёты кассы CRM) для order 1041.
- Обнови docs/modules/reports.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.

## 133.1 — на будущее

- Отчёт «Продажи»: у продажи кнопка «Сменить кассира» (только admin), выбор из сотрудников `fin_staff`; меняет `crm_sales` и `fitbase_operations` (+`cashier_manual`), запись в `crm_audit_log`.
