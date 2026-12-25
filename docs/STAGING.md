# Тестовая копия (staging)

## Порядок работы

1. Новые функции разрабатываются и тестируются на ветке `staging`.
2. После проверки — merge в `main` и деплой на боевой сервер.
3. **Срочный хотфикс** (баг в проде) — сразу в `main`, минуя staging.

## Создание staging-окружения (один раз)

### 1. Supabase staging

1. Создать новый проект в Supabase.
2. В SQL Editor боевой базы выполнить: `pg_dump --schema-only` и запустить схему в staging-базе.
3. Запустить `tsx scripts/seed-staging.ts` с `APP_ENV=staging` и `SUPABASE_URL` staging-базы.

### 2. Render staging

1. Render → New Web Service → из того же репо.
2. Branch: `staging`.
3. Env vars — скопировать с боевого, заменить:
   - `SUPABASE_URL` → staging Supabase URL
   - `SUPABASE_SERVICE_ROLE_KEY` → staging service role key
   - `APP_ENV` = `staging`
   - `PROD_SUPABASE_REF` = первые 20 символов URL боевого проекта (защита от путаницы)
   - `STAGING_MAIL_TO` = ваш тестовый email
   - Убрать или оставить пустыми: `WAZZUP_API_KEY`, `FITBASE_TOKEN`, `PBX_WEBHOOK_SECRET`

## Переменные окружения staging

| Переменная | Значение |
|---|---|
| `APP_ENV` | `staging` |
| `PROD_SUPABASE_REF` | часть URL боевой базы (защита) |
| `STAGING_MAIL_TO` | куда уходит почта в staging |
| `SMOKE_URL` | URL staging-сервиса |
| `SMOKE_LOGIN` | логин тест-пользователя |
| `SMOKE_PASS` | пароль тест-пользователя |

## Что отключено в staging

- Fitbase API (все джобы возвращают `skipped`)
- Wazzup
- PBX (OnlinePBX)
- Google Sheets webhook
- Расписание задач не запускается автоматически
- Почта уходит только на `STAGING_MAIL_TO`

## Визуальное отличие

Полоса «ТЕСТОВЫЙ СЕРВЕР — данные не настоящие» вверху всех экранов (оранжевая, через компонент объявления).

## Запуск smoke-тестов

```bash
SMOKE_URL=https://slimway-staging.onrender.com \
SMOKE_LOGIN=admin SMOKE_PASS=test123 \
tsx scripts/smoke-staging.ts
```
