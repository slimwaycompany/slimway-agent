# SETUP-225: Инструкция по настройке мониторинга, бэкапов и staging

## 1. SQL-225 (обязательно в первую очередь)

Выполни в Supabase SQL Editor боевой базы:

```sql
create table if not exists app_client_errors (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null,
  day date not null,
  message text,
  stack text,
  page text,
  app_version text,
  user_agent text,
  last_user_id uuid,
  hits int not null default 1,
  first_at timestamptz default now(),
  last_at timestamptz default now(),
  unique(fingerprint, day)
);

create table if not exists app_uptime_events (
  id uuid primary key default gen_random_uuid(),
  check_name text not null,
  status text not null check (status in ('down','slow','up')),
  started_at timestamptz not null,
  ended_at timestamptz,
  duration_s int,
  details jsonb,
  unique(check_name, started_at)
);

-- RPC для hit-дедупликации клиентских ошибок
create or replace function app_client_error_hit(p jsonb) returns void language plpgsql as $$
begin
  insert into app_client_errors (fingerprint, day, message, stack, page, app_version, user_agent, last_user_id)
  values (
    p->>'fingerprint', current_date,
    p->>'message', p->>'stack', p->>'page',
    p->>'app_version', p->>'user_agent',
    (p->>'user_id')::uuid
  )
  on conflict (fingerprint, day) do update set
    hits = app_client_errors.hits + 1,
    last_at = now(),
    last_user_id = coalesce((p->>'user_id')::uuid, app_client_errors.last_user_id);
end;
$$;
```

**Как проверить:** `select * from app_client_errors limit 1;` — таблица создана.

## 2. HEALTH_SECRET в Render

1. Render → Environment → добавить: `HEALTH_SECRET` = любой длинный секрет (мин. 32 символа).
2. Нажать «Save changes» — сервис перезапустится.
3. Проверить:
   ```bash
   curl -s -o /dev/null -w "%{http_code}" https://slimway-agent.onrender.com/health/deep \
     -H "x-health-secret: ВАШ_СЕКРЕТ"
   # Ожидается 200 или 503
   ```

## 3. Mail relay (если ещё не настроен)

Если в ТЗ 224 уже настроили — этот шаг пропускается.

1. Открыть файл `docs/reference/mail-relay.gs`.
2. В Google Sheets создать новый Apps Script, вставить код, развернуть как Web App (доступ: Anyone).
3. В Render добавить `MAIL_RELAY_URL` (URL деплоя) и `MAIL_RELAY_SECRET` (любой секрет).

## 4. Cloudflare Worker (независимый мониторинг)

Шаги выполняются в **отдельном бесплатном аккаунте Cloudflare**.

### 4.1 Создать KV namespace

1. Cloudflare Dashboard → Workers & Pages → KV → Create namespace: `SLIMWAY_STATE`.
2. Скопировать ID namespace.

### 4.2 Заполнить wrangler.toml

В файле `monitor/wrangler.toml` вставить полученный ID в поле `id = ""`.

### 4.3 Выложить Worker

```bash
cd monitor
npx wrangler login
npx wrangler deploy
```

### 4.4 Добавить секреты Worker

```bash
npx wrangler secret put SERVER_URL
# → https://slimway-agent.onrender.com

npx wrangler secret put HEALTH_SECRET
# → тот же секрет, что в Render

npx wrangler secret put ALERT_CHANNELS
# → email  (или email,telegram)

npx wrangler secret put MAIL_RELAY_URL
npx wrangler secret put MAIL_RELAY_SECRET
npx wrangler secret put ALERT_TO
# → sergey.revnivcev@gmail.com

npx wrangler secret put MONITOR_SECRET
# → любой секрет для GET /test?key=...
```

### 4.5 Проверить

Открыть `https://slimway-monitor.<аккаунт>.workers.dev/test?key=MONITOR_SECRET` в браузере — должно прийти письмо.

## 5. R2 и GitHub Secrets (бэкапы)

### 5.1 Cloudflare R2

1. Cloudflare → R2 → Create bucket: `slimway-backups` (Location: auto).
2. R2 → Manage R2 API Tokens → Create API Token с правами Read & Write для `slimway-backups`.
3. Запомнить: Access Key ID, Secret Access Key, Endpoint (вида `https://...r2.cloudflarestorage.com`).

### 5.2 GitHub Secrets

GitHub → репозиторий → Settings → Secrets and variables → Actions → New repository secret:

| Имя | Значение |
|---|---|
| `SUPABASE_DB_URL` | Session pooler URL из Supabase → Settings → Database |
| `R2_ACCESS_KEY_ID` | из шага 5.1 |
| `R2_SECRET_ACCESS_KEY` | из шага 5.1 |
| `R2_ENDPOINT` | из шага 5.1 |
| `R2_BUCKET` | `slimway-backups` |
| `SERVER_URL` | `https://slimway-agent.onrender.com` |
| `HEALTH_SECRET` | тот же что в Render |
| `BACKUP_AGE_RECIPIENT` | открытый ключ age (шаг 6) |

**Как проверить:** GitHub → Actions → backup → Run workflow → посмотреть логи.

## 6. Ключ age (шифрование бэкапов)

1. Установить age: `brew install age` (Mac) или [github.com/FiloSottile/age/releases](https://github.com/FiloSottile/age/releases) (Windows/Linux).
2. Создать ключ:
   ```bash
   age-keygen -o slimway-backup.key
   # Выведет публичный ключ: age1...
   ```
3. **Публичный ключ** (`age1...` из вывода) — добавить в GitHub Secret `BACKUP_AGE_RECIPIENT`.
4. **Файл `slimway-backup.key`** — хранить только у себя (не коммитить, не отправлять никому). Это единственный ключ для расшифровки бэкапов.

## 7. Staging (опционально, независимо от 1–6)

Следуй инструкции в `docs/STAGING.md`.
