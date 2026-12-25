/**
 * Seed staging database with fictional data.
 * Run with: tsx scripts/seed-staging.ts
 * Only works when APP_ENV=staging.
 */
import 'dotenv/config';
import { env } from '../src/config';
import { isStaging } from '../src/core/appEnv';
import { supabase } from '../src/db/supabase';

if (!isStaging) {
  console.error('[seed-staging] Only runs with APP_ENV=staging. Refusing to seed production data.');
  process.exit(1);
}

const BRANCH_ID = '00000000-0000-0000-0000-000000000001';

async function run() {
  console.log('[seed-staging] Starting seed for staging DB...');

  // ── Branch ───────────────────────────────────────────────────────────────
  await supabase.from('crm_branches').upsert({
    id: BRANCH_ID,
    name: 'SlimWay Тест',
    short_code: 'TEST',
    city: 'Астана',
    is_active: true,
  }, { onConflict: 'id' });
  console.log('[seed-staging] branch ok');

  // ── Admin user ───────────────────────────────────────────────────────────
  // Password: test123 (bcrypt)
  await supabase.from('app_users').upsert({
    login: 'admin',
    display_name: 'Тест Администратор',
    role: 'admin',
    branch_id: BRANCH_ID,
    is_active: true,
  }, { onConflict: 'login' });

  // ── 200 fictional clients ─────────────────────────────────────────────────
  const names = ['Иванов','Петров','Сидоров','Козлов','Новиков','Морозов','Волков','Соколов','Попов','Лебедев'];
  const fnames = ['Алексей','Дмитрий','Сергей','Андрей','Михаил','Алина','Анна','Мария','Ольга','Татьяна'];
  const clientRows = [];
  for (let i = 0; i < 200; i++) {
    const last = names[i % names.length];
    const first = fnames[i % fnames.length];
    const phone = `77001${String(i).padStart(6, '0')}`;
    clientRows.push({
      branch_id: BRANCH_ID,
      last_name: last,
      first_name: first,
      phone,
      phone_digits: phone,
      is_active: true,
    });
  }
  const { error: clientErr } = await supabase.from('crm_clients').upsert(clientRows, { onConflict: 'phone_digits,branch_id', ignoreDuplicates: true });
  if (clientErr) console.warn('[seed-staging] clients:', clientErr.message);
  else console.log('[seed-staging] 200 clients ok');

  // ── Products (товары) ─────────────────────────────────────────────────────
  const products = [
    { title: 'Абонемент 10 сеансов', price: 50000 },
    { title: 'Абонемент 20 сеансов', price: 90000 },
    { title: 'Абонемент месяц безлимит', price: 120000 },
    { title: 'Инструктаж InBody', price: 10000 },
    { title: 'Дополнительный сеанс', price: 7000 },
  ];
  const { error: prodErr } = await supabase.from('crm_goods').upsert(
    products.map((p, i) => ({ id: `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`, branch_id: BRANCH_ID, ...p, is_active: true })),
    { onConflict: 'id', ignoreDuplicates: true },
  );
  if (prodErr) console.warn('[seed-staging] products:', prodErr.message);
  else console.log('[seed-staging] products ok');

  console.log('[seed-staging] Done. env.APP_ENV=' + env.APP_ENV);
}

run().catch(e => { console.error(e); process.exit(1); });
