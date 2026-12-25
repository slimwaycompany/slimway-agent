# Восстановление базы данных

## Скачать копию из R2

1. Установить AWS CLI: `brew install awscli` (или `apt install awscli`).
2. Настроить:
   ```
   aws configure --profile r2
   # Access Key ID / Secret — из секретов GitHub (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY)
   # Region: auto, Output: json
   ```
3. Скачать последнюю дневную копию:
   ```bash
   aws s3 ls s3://<R2_BUCKET>/daily/ --endpoint-url <R2_ENDPOINT> --profile r2 | sort | tail -5
   aws s3 cp "s3://<R2_BUCKET>/daily/backup-YYYY-MM-DD.dump.age" . --endpoint-url <R2_ENDPOINT> --profile r2
   ```

## Расшифровать копию

1. Получить у Сергея закрытый ключ age (`slimway-backup.key`).
2. Расшифровать:
   ```bash
   age --decrypt -i slimway-backup.key -o backup.dump backup-YYYY-MM-DD.dump.age
   ```

## Восстановить в Supabase

1. Узнать строку подключения: Supabase → Settings → Database → Connection string (Session pooler, потому что IPv4).
2. Восстановить:
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges \
     -d "postgresql://postgres.[REF]:[PASS]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres" \
     backup.dump
   ```
3. Проверить: `select count(*) from crm_clients;` в Supabase SQL Editor.

## Откат версии на Render

1. Render Dashboard → Service → Deploys → выбрать нужный коммит → **Redeploy**.
2. Дождаться статуса «Live».
3. Проверить `/health`.

## SQL-миграции: принцип

Каждый ТЗ добавляет только **новые** поля/таблицы или меняет default'ы — так чтобы предыдущая версия кода работала на новой базе. Деструктивные изменения (drop column, переименование) не делаются без отдельного ТЗ и одновременного деплоя кода.
