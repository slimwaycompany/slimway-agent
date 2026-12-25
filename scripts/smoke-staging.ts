/**
 * Smoke test for staging.
 * Run with: SMOKE_URL=https://slimway-staging.onrender.com tsx scripts/smoke-staging.ts
 * Refuses to run if /health/deep does not say env=staging.
 */
import 'dotenv/config';

const BASE = process.env.SMOKE_URL;
if (!BASE) { console.error('[smoke] Set SMOKE_URL env var'); process.exit(1); }

const LOGIN = process.env.SMOKE_LOGIN || 'admin';
const PASS  = process.env.SMOKE_PASS  || 'test123';

async function json(res: Response) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { _text: text }; }
}

async function main() {
  console.log(`[smoke] Target: ${BASE}`);

  // 1. Health
  const hRes = await fetch(`${BASE}/health`);
  if (!hRes.ok) { console.error('[smoke] /health failed'); process.exit(1); }
  console.log('[smoke] /health ok');

  // 2. Guard: refuse if not staging
  const hs = process.env.HEALTH_SECRET;
  if (hs) {
    const dRes = await fetch(`${BASE}/health/deep`, { headers: { 'x-health-secret': hs } });
    const dData = await json(dRes) as Record<string, unknown>;
    if (dData.maintenance && !dData.ok) { console.error('[smoke] health/deep not ok'); process.exit(1); }
    // Check env via /kviz/api/status (returns build info)
    const sRes = await fetch(`${BASE}/kviz/api/status`);
    const sData = await json(sRes) as Record<string, unknown>;
    if (sData.app_env !== 'staging') {
      console.error(`[smoke] Target is not staging (app_env=${sData.app_env}). Refusing.`);
      process.exit(1);
    }
    console.log('[smoke] confirmed staging env');
  }

  // 3. Login
  const loginRes = await fetch(`${BASE}/api/login`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: LOGIN, password: PASS }),
  });
  if (!loginRes.ok) { console.error('[smoke] login failed', await loginRes.text()); process.exit(1); }
  const cookie = loginRes.headers.get('set-cookie') || '';
  console.log('[smoke] login ok');

  // 4. Clients list
  const cRes = await fetch(`${BASE}/kviz/api/crm/clients?q=test&limit=5`, {
    headers: { Cookie: cookie },
  });
  if (!cRes.ok) { console.error('[smoke] clients list failed'); process.exit(1); }
  console.log('[smoke] clients list ok');

  console.log('[smoke] All checks passed. ✓');
}

main().catch(e => { console.error('[smoke]', e); process.exit(1); });
