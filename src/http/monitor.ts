import { Router, type Response } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms } from './auth';
import { canDo } from './auth';
import { currentSnapshot } from '../core/monitor';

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
      .select('bucket_at,req_count,rps,p50_ms,p95_ms,p99_ms,err_4xx,err_5xx,rss_mb,heap_mb,cpu_pct,loop_lag_ms,online_users,top_routes')
      .gt('bucket_at', since).order('bucket_at', { ascending: true });

    const snap = currentSnapshot();
    res.json({ rows: rows ?? [], current: snap });
  });

  // GET /kviz/api/monitor/errors?limit=100
  r.get('/kviz/api/monitor/errors', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;

    const limit = Math.min(500, Number(req.query.limit ?? 100));
    const { data } = await supabase.from('app_api_errors')
      .select('at,route,method,status,ms,user_id,message')
      .order('at', { ascending: false }).limit(limit);
    res.json({ rows: data ?? [] });
  });

  // GET /kviz/api/monitor/slow?limit=100
  r.get('/kviz/api/monitor/slow', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;

    const limit = Math.min(500, Number(req.query.limit ?? 100));
    const { data } = await supabase.from('app_api_slow')
      .select('at,route,method,ms,user_id')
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
    await supabase.from('crm_settings').upsert({ key: 'monitor.p95_alert_ms', branch_id: '00000000-0000-0000-0000-000000000001', value: val }, { onConflict: 'key,branch_id' });
    res.json({ ok: true });
  });

  // GET /kviz/api/monitor/schedule — last 100 scheduled runs
  r.get('/kviz/api/monitor/schedule', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    try {
      const { data } = await supabase.from('app_scheduled_runs')
        .select('job,slot,source,status,attempts,started_at,finished_at,result,error')
        .order('started_at', { ascending: false }).limit(100);
      res.json({ rows: data ?? [] });
    } catch { res.json({ rows: [] }); }
  });

  // POST /kviz/api/monitor/schedule/run — manual trigger (admin only)
  r.post('/kviz/api/monitor/schedule/run', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'auth' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только администратор' }); return; }
    const { job } = req.body as { job?: string };
    if (!job) { res.status(400).json({ error: 'job required' }); return; }
    try {
      const { runJob } = await import('../core/scheduler') as typeof import('../core/scheduler');
      const { ok: _ok, ...rest } = await runJob(job, 'manual');
      res.json({ ok: true, ...rest });
    } catch (e) { res.status(500).json({ error: String(e) }); }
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

  // POST /kviz/api/monitor/client-error — client-side JS error report
  const clientErrBuckets = new Map<string, { count: number; ts: number }>(); // per-fingerprint rate limit
  r.post('/kviz/api/monitor/client-error', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'auth' }); return; }
    const { fingerprint, message, stack, page, app_version, user_agent } = req.body as Record<string, unknown>;
    if (!fingerprint || typeof fingerprint !== 'string') { res.json({ ok: true }); return; }

    // per-fingerprint: allow once per 60s
    const now = Date.now();
    const bucket = clientErrBuckets.get(fingerprint);
    if (bucket && now - bucket.ts < 60_000) { res.json({ ok: true }); return; }
    clientErrBuckets.set(fingerprint, { count: (bucket?.count ?? 0) + 1, ts: now });
    if (clientErrBuckets.size > 2000) { // prevent memory leak
      const oldest = [...clientErrBuckets.entries()].sort((a, b) => a[1].ts - b[1].ts).slice(0, 500);
      for (const [k] of oldest) clientErrBuckets.delete(k);
    }

    function sanitize(s: unknown): string {
      if (typeof s !== 'string') return '';
      return s.replace(/[?&][^=&]*=([^&]+)/g, (m, v) => m.replace(v, '***'))
              .replace(/\b7\d{10}\b/g, '***phone***')
              .replace(/[\w.+-]+@[\w-]+\.\w+/g, '***email***')
              .slice(0, 2000);
    }

    try {
      await supabase.rpc('app_client_error_hit', {
        p: {
          fingerprint: String(fingerprint).slice(0, 100),
          message: sanitize(message),
          stack: sanitize(stack),
          page: sanitize(page),
          app_version: typeof app_version === 'string' ? app_version.slice(0, 50) : null,
          user_agent: typeof user_agent === 'string' ? user_agent.slice(0, 300) : null,
          user_id: session.id,
        },
      });
    } catch {} // table may not exist yet
    res.json({ ok: true });
  });

  // GET /kviz/api/monitor/client-errors
  r.get('/kviz/api/monitor/client-errors', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    const days = Math.min(30, Number(req.query.days ?? 7));
    const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
    try {
      const { data } = await supabase.from('app_client_errors')
        .select('id,fingerprint,day,message,page,app_version,hits,first_at,last_at')
        .gte('day', since).order('hits', { ascending: false }).limit(100);
      res.json({ rows: data ?? [] });
    } catch { res.json({ rows: [] }); }
  });

  // GET /kviz/api/monitor/uptime
  r.get('/kviz/api/monitor/uptime', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    const days = Math.min(60, Number(req.query.days ?? 14));
    const since = new Date(Date.now() - days * 86400_000).toISOString();
    try {
      const { data } = await supabase.from('app_uptime_events')
        .select('id,check_name,status,started_at,ended_at,duration_s,details')
        .gte('started_at', since).order('started_at', { ascending: false }).limit(200);
      res.json({ rows: data ?? [] });
    } catch { res.json({ rows: [] }); }
  });

  // GET /kviz/api/monitor/backup  — last backup event per check_name=backup
  r.get('/kviz/api/monitor/backup', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requireMonitor(session, res)) return;
    try {
      const { data } = await supabase.from('app_uptime_events')
        .select('status,started_at,ended_at,duration_s,details')
        .eq('check_name', 'backup')
        .order('started_at', { ascending: false }).limit(10);
      res.json({ rows: data ?? [] });
    } catch { res.json({ rows: [] }); }
  });

  return r;
}
