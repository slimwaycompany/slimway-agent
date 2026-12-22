import { Router, type Response } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms } from './auth';
import { canDo } from './auth';
import { currentSnapshot } from '../core/monitor';
import { FIRST_BRANCH_ID } from '../core/branch';

export function buildMonitorRouter(): Router {
  const r = Router();

  function requireMonitor(session: Awaited<ReturnType<typeof getSessionWithPerms>>, res: Response): boolean {
    if (!session) { res.status(401).json({ error: 'auth' }); return false; }
    if (session.role !== 'admin' && !canDo(session, 'infra.monitoring', 'view')) {
      res.status(403).json({ error: 'Нет доступа к мониторингу' }); return false;
    }
    return true;
  }

  // GET /kviz/api/monitor/summary?hours=24
  r.get('/kviz/api/monitor/summary', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;

    const hours = Math.min(168, Math.max(1, Number(req.query.hours ?? 24)));
    const since = new Date(Date.now() - hours * 3600_000).toISOString();

    const { data: rows } = await supabase.from('app_metrics_5m')
      .select('ts,req_count,rps,p50,p95,p99,count_4xx,count_5xx,mem_rss_mb,mem_heap_mb,cpu_pct,el_lag_ms,online_users,slow_routes')
      .gt('ts', since).order('ts', { ascending: true });

    const snap = currentSnapshot();
    res.json({ rows: rows ?? [], current: snap });
  });

  // GET /kviz/api/monitor/errors?limit=100
  r.get('/kviz/api/monitor/errors', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;

    const limit = Math.min(500, Number(req.query.limit ?? 100));
    const { data } = await supabase.from('app_api_errors')
      .select('created_at,route,method,status,ms,user_id,text')
      .order('created_at', { ascending: false }).limit(limit);
    res.json({ rows: data ?? [] });
  });

  // GET /kviz/api/monitor/slow?limit=100
  r.get('/kviz/api/monitor/slow', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;

    const limit = Math.min(500, Number(req.query.limit ?? 100));
    const { data } = await supabase.from('app_api_slow')
      .select('created_at,route,method,ms,user_id')
      .order('ms', { ascending: false }).limit(limit);
    res.json({ rows: data ?? [] });
  });

  // GET /kviz/api/monitor/pages?days=7
  r.get('/kviz/api/monitor/pages', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;

    const days = Math.min(30, Number(req.query.days ?? 7));
    const since = new Date(Date.now() - days * 86400_000).toISOString();
    const { data } = await supabase.from('app_client_perf')
      .select('page,load_ms,screen_w,created_at')
      .gt('created_at', since).order('load_ms', { ascending: false }).limit(500);
    res.json({ rows: data ?? [] });
  });

  // POST /kviz/api/monitor/page  — client page load timing
  r.post('/kviz/api/monitor/page', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'auth' }); return; }
    const { page, load_ms, screen_w } = req.body as Record<string, unknown>;
    if (typeof load_ms !== 'number' || load_ms <= 0 || load_ms > 60_000) { res.json({ ok: true }); return; }
    try {
      await supabase.from('app_client_perf').insert({
        user_id: session.id, page: String(page ?? '/').substring(0, 200),
        load_ms: Math.round(load_ms), screen_w: Number(screen_w ?? 0),
        branch_id: FIRST_BRANCH_ID,
      });
    } catch {}
    res.json({ ok: true });
  });

  // GET /kviz/api/monitor/threshold
  r.get('/kviz/api/monitor/threshold', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    const { data } = await supabase.from('crm_settings').select('value').eq('key', 'monitor.p95_alert_ms').maybeSingle();
    res.json({ value: Number((data as null | { value: unknown })?.value ?? 1500) });
  });

  // PATCH /kviz/api/monitor/threshold
  r.patch('/kviz/api/monitor/threshold', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    const val = Number((req.body as Record<string, unknown>).value ?? 1500);
    if (val < 100 || val > 30000) { res.status(400).json({ error: 'Порог 100–30000 мс' }); return; }
    await supabase.from('crm_settings').upsert({ key: 'monitor.p95_alert_ms', branch_id: FIRST_BRANCH_ID, value: val }, { onConflict: 'key,branch_id' });
    res.json({ ok: true });
  });

  // POST /kviz/api/monitor/test-alert  — send test email
  r.post('/kviz/api/monitor/test-alert', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    if (!process.env.ALERT_EMAIL) { res.status(400).json({ error: 'ALERT_EMAIL не задан' }); return; }
    try {
      const { alertError } = await import('../core/mail') as typeof import('../core/mail');
      await alertError('monitor.test.' + Date.now(), `Тестовое письмо мониторинга от ${session!.display_name}`);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
