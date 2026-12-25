# SlimWay Monitor — Cloudflare Worker

Независимый мониторинг сервера. Работает в отдельном аккаунте Cloudflare и не зависит от основного сервера.

## Что проверяет

- `/health` — базовая доступность (10с timeout)
- `/health/deep` — детальная проверка (db, storage, errors)
- `/login` — страница входа отвечает 200 и содержит форму

Cron: каждые 2 минуты.

## Логика

- **Тревога** — после 2 неудач подряд (одна неудача молчит).
- **Медленно** — если ответ > SLOW_MS (default 5000мс) три раза подряд.
- **Напоминание** — раз в 30 минут пока сбой идёт.
- **Восстановление** — сообщение с длительностью сбоя.
- **KV quota** — состояние пишется только при изменении (экономия бесплатного лимита KV).

## Секреты Worker (устанавливаются через wrangler secret put)

| Переменная | Описание |
|---|---|
| `SERVER_URL` | URL сервера, напр. `https://slimway-agent.onrender.com` |
| `HEALTH_SECRET` | Общий секрет для `/health/deep` и `/health/events` |
| `ALERT_CHANNELS` | `email` или `email,telegram` (default: `email`) |
| `MAIL_RELAY_URL` | URL Google Apps Script relay |
| `MAIL_RELAY_SECRET` | Секрет relay |
| `ALERT_TO` | Email для тревог |
| `TG_BOT_TOKEN` | (опционально) Telegram bot token |
| `TG_CHAT_ID` | (опционально) Telegram chat ID |
| `SLOW_MS` | Порог медленного ответа мс (default 5000) |
| `MONITOR_SECRET` | Секрет для GET /test?key=... |

## Деплой

```bash
cd monitor
npx wrangler deploy
```

## Тесты

```bash
node monitor/worker.test.js
```

## GET /

Возвращает `{ ok, isDown, isSlow, lastCheck, lastVersion }`.

## GET /test?key=<MONITOR_SECRET>

Отправляет тестовое сообщение во все включённые каналы.
