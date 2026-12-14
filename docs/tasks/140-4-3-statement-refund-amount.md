Модуль: bp (задевает crm-kassa)

ТЗ 140.4.3 — ХОТФИКС: заявление клиента «Возврат средств» создаёт заявку на возврат с суммой 0

═══════════════════════════════════════════════════════════════

ЧАСТЬ 0 — Причина

- `BpCreateModal.tsx` `ClientStatementForm.handleSubmit`: для типа «Возврат средств» в `data` не уходят ни абонемент, ни сумма (абонемент пишется только для «Передача абонемента»). Сервер (bp.ts, триггер «В работе») читает `cardData.refund_amount` и `cardData.plan_id` — их нет → `paid_amount = calc_amount = approved_amount = 0`.
- Там же в insert лишнее поле `refund_amount` (колонки не было; Сергей добавил её SQL-ом 14.12, чтобы не падало). Убрать поле из insert.

ЧАСТЬ 1 — Форма заявления «Возврат средств»

- После выбора клиента — выбор абонемента/покупки из его абонементов (тот же список `GET /kviz/api/crm/clients/:id/plans`, что у «Передача абонемента»). Обязателен, если у клиента есть абонементы.
- В `data`: `client_plan_id`, `client_plan_name`, `refund_amount` (необязательное поле «Сумма к возврату, ₸» — если клиент просит конкретную сумму), `note`.

ЧАСТЬ 2 — Сервер: сумма по правилам возврата Кассы

- bp.ts триггер «Возврат средств»: читать `cardData.client_plan_id` (фоллбек `cardData.plan_id`). По абонементу найти `sale_id`, `sale_item_id` (`crm_client_plans.sale_id/sale_item_id`), оплаченную сумму позиции `crm_sale_items.total`.
- Считать через ту же `calcRefund(...)`, что `POST` заявки на возврат в crm.ts (~6030): `fee_on = true`, `fee_percent = 30`, `recount_visits = true` (посещённые сеансы = `sessions_total − sessions_left`), `full_refund = false` — значения по умолчанию как у кассы.
- В insert: `paid_amount`, все поля `calc` (`fee_amount, visits_used, visits_amount, calc_amount`), `approved_amount` = `refund_amount` из заявления, если указана, иначе `calc_amount`; `status:'new'`; `created_by = session.id`, `created_by_name`; `bp_card_id`. Допустимые `status`: `new, approved, rejected, done, cancelled`.
- Если абонемента нет — `paid_amount = 0`, `approved_amount = refund_amount` из заявления; если и её нет — ошибка «Укажите абонемент или сумму возврата», карточка не переходит.
- Уже созданные заявки с 0 — согласующий правит сумму в Возвратах как сейчас (ничего не мигрировать).

ЧАСТЬ 3 — Сборка, документы, коммит

```
npm run build
git add -A
git commit -m "task 140.4.3: заявление «Возврат средств» — абонемент в форме, сумма по правилам возврата кассы"
git push
```

- Обнови docs/modules/bp.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.
