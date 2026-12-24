import { useState, useEffect, useRef } from 'react';
import { FbImportModal } from '../FunnelsSettings';
import { showConfirm } from '../../../lib/confirm';
import { toast } from '../../../lib/toast';

// ── Types ──────────────────────────────────────────────────────────────────────

interface BookingsJob {
  status: string;
  total_clients?: number;
  done_clients?: number;
  stats?: {
    created: number; updated: number; to_virtual: number;
    to_history: number; future_to_history: number; items_created: number; items_pool: number;
    skipped_no_device: number; skipped_no_virtual: number; skipped_unknown_status: number; errors: number;
  };
  to_history_reasons?: { no_plan: number; no_item: number; bad_time: number; overlap: number; needs_split: number };
  skipped_detail?: { top_places: string[]; unknown_codes: string[] };
  errors?: string[];
  started_at?: string;
  finished_at?: string;
}

interface HiJob {
  status: string;
  kind?: string;
  total_clients?: number;
  done_clients?: number;
  stats?: { plans_upserted: number; sales_upserted: number; visits_upserted: number };
  errors?: string[];
  started_at?: string;
  finished_at?: string;
}

interface ImportJob {
  status: string;
  total?: number;
  processed?: number;
  added?: number;
  updated?: number;
  skipped?: number;
  errors?: string[];
}

interface MirrorResult { sales_created?: number; refunds_created?: number; errors?: string[] }

interface MirrorLastRun {
  id: number;
  started_at?: string;
  finished_at?: string;
  status: string;
  stats?: { sales_created?: number; refunds_created?: number; errors?: number };
}

interface ReconcileRow { date: string; fitbase: number; crm: number; diff: number }
interface ReconcileResult { month: string; fitbase_total: number; crm_total: number; diff: number; by_date: ReconcileRow[] }

interface CrmFunnel { id: string; name: string }

interface FbStatus { disabled: boolean; meta?: { disabled_at?: string; disabled_by?: string } | null }

// ── API ────────────────────────────────────────────────────────────────────────

async function apiFetch(url: string, method = 'GET', body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); }
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function fmtTime(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function statusColor(s: string) {
  if (s === 'running') return 'var(--warning)';
  if (s === 'done')    return 'var(--success)';
  if (s === 'error')   return 'var(--danger)';
  return 'var(--text-3)';
}

// ── Card skeleton ──────────────────────────────────────────────────────────────

function Card({ title, children, accent }: { title: string; children: React.ReactNode; accent?: boolean }) {
  return (
    <div style={{ background: 'var(--surface)', border: `1px solid ${accent ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 12, padding: '16px 18px', marginBottom: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', marginBottom: 12 }}>{title}</div>
      {children}
    </div>
  );
}

function Btn({ onClick, loading, children, danger, outline }: { onClick: () => void; loading?: boolean; children: React.ReactNode; danger?: boolean; outline?: boolean }) {
  return (
    <button onClick={onClick} disabled={loading}
      style={{ padding: '7px 16px', background: outline ? 'transparent' : (danger ? 'var(--danger)' : 'var(--primary)'), color: outline ? 'var(--text)' : '#fff', border: outline ? '1px solid var(--border)' : 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit', minHeight: 36 }}>
      {loading ? '…' : children}
    </button>
  );
}

function StatusBox({ job }: { job: ImportJob | HiJob | BookingsJob | MirrorResult | null }) {
  if (!job) return null;
  const status = (job as ImportJob).status ?? 'done';
  if (!status || status === 'idle') return null;
  return (
    <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '8px 12px', marginBottom: 10, fontSize: 12 }}>
      <span style={{ fontWeight: 700, color: statusColor(status) }}>
        {status === 'running' ? 'Идёт…' : status === 'done' ? 'Готово' : status === 'error' ? 'Ошибка' : status}
      </span>
      {(job as HiJob).total_clients ? (
        <span style={{ color: 'var(--text-2)', marginLeft: 8 }}>{(job as HiJob).done_clients ?? 0} / {(job as HiJob).total_clients} клиентов</span>
      ) : (job as ImportJob).total ? (
        <span style={{ color: 'var(--text-2)', marginLeft: 8 }}>{(job as ImportJob).processed ?? 0} / {(job as ImportJob).total}</span>
      ) : null}
      {(job as HiJob).finished_at && <span style={{ color: 'var(--text-3)', marginLeft: 8 }}>в {fmtTime((job as HiJob).finished_at)}</span>}
    </div>
  );
}

// ── Clients import card ────────────────────────────────────────────────────────

function ClientsCard({ disabled }: { disabled: boolean }) {
  const [job, setJob] = useState<ImportJob | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    poll();
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, []);

  async function poll() {
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/fb-sync/clients/status');
      if (ok) setJob(data as ImportJob);
    } catch {}
  }

  async function start() {
    setErr('');
    setLoading(true);
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/fb-sync/clients/start', 'POST');
      if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); setLoading(false); return; }
      timerRef.current = setInterval(poll, 2500);
      poll();
    } catch { setErr('Не удалось запустить'); }
    setLoading(false);
  }

  const running = job?.status === 'running';

  return (
    <Card title="Клиенты">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Переносит клиентов из Fitbase в CRM. Находит совпадения по телефону — связывает, не дублирует.
      </div>
      <StatusBox job={job} />
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
      <Btn onClick={start} loading={loading || running} danger={false}>
        {running ? 'Идёт импорт…' : 'Импортировать клиентов'}
      </Btn>
    </Card>
  );
}

// ── History import card ────────────────────────────────────────────────────────

function HistoryCard({ disabled }: { disabled: boolean }) {
  const [job, setJob]     = useState<HiJob | null>(null);
  const [err, setErr]     = useState('');
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    poll();
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, []);

  async function poll() {
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/fitbase-history-import/status');
      if (ok) setJob(data as HiJob);
    } catch {}
  }

  async function start(kind: 'full' | 'nightly') {
    setErr('');
    try {
      const { ok, data, status } = await apiFetch('/kviz/api/crm/fitbase-history-import', 'POST', { kind });
      if (!ok && status !== 409) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
      timerRef.current = setInterval(poll, 2500);
      poll();
    } catch { setErr('Не удалось запустить'); }
  }

  const running = job?.status === 'running';

  return (
    <Card title="История покупок и посещений">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Полный / ночной импорт абонементов, продаж и визитов из Fitbase в историю клиентов CRM.
      </div>
      <StatusBox job={job} />
      {job?.stats && (
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>
          Планы: {job.stats.plans_upserted} · продажи: {job.stats.sales_upserted} · визиты: {job.stats.visits_upserted}
        </div>
      )}
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Btn onClick={() => start('nightly')} loading={running}>
          {running ? 'Идёт импорт…' : 'Ночной импорт'}
        </Btn>
        <Btn outline onClick={() => start('full')} loading={running}>Полный (медленно)</Btn>
      </div>
    </Card>
  );
}

// ── Sales mirror card ──────────────────────────────────────────────────────────

function SalesMirrorCard({ disabled }: { disabled: boolean }) {
  const [result, setResult] = useState<MirrorResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function run() {
    setErr(''); setLoading(true);
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/fb-sync/sales-mirror/start', 'POST');
      if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); }
      else { setResult(data as MirrorResult); toast.success('Синхронизация запущена'); }
    } catch { setErr('Ошибка'); }
    setLoading(false);
  }

  return (
    <Card title="Касса Fitbase → CRM">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Переносит новые продажи и возвраты из Fitbase-кассы в CRM. Автоматически каждые 15 мин вместе с обновлением кассы.
      </div>
      {result && (
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>
          Создано продаж: {result.sales_created ?? 0} · возвратов: {result.refunds_created ?? 0}
          {(result.errors?.length ?? 0) > 0 && <span style={{ color: 'var(--danger)' }}> · ошибок: {result.errors!.length}</span>}
        </div>
      )}
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
      <Btn onClick={run} loading={loading}>Синхронизировать сейчас</Btn>
    </Card>
  );
}

// ── Bookings import card ───────────────────────────────────────────────────────

function BookingsCard({ disabled }: { disabled: boolean }) {
  const [job, setJob]         = useState<BookingsJob | null>(null);
  const [err, setErr]         = useState('');
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    poll();
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, []);

  async function poll() {
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/fb-sync/bookings/status');
      if (ok) setJob(data as BookingsJob);
    } catch {}
  }

  async function start() {
    setErr('');
    setLoading(true);
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/fb-sync/bookings/start', 'POST');
      if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); setLoading(false); return; }
      timerRef.current = setInterval(() => {
        poll().then(() => {
          if (job?.status === 'done' || job?.status === 'error') {
            if (timerRef.current) clearInterval(timerRef.current);
          }
        });
      }, 2500);
      poll();
    } catch { setErr('Не удалось запустить'); }
    setLoading(false);
  }

  async function resetCheckpoint() {
    const ok = await showConfirm({ title: 'Сбросить прогресс?', message: 'Следующий запуск начнётся с начала.' });
    if (!ok) return;
    setResetting(true);
    try {
      const { ok: r, data } = await apiFetch('/kviz/api/crm/fb-sync/bookings/reset-checkpoint', 'POST');
      if (!r) setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка сброса');
    } catch { setErr('Не удалось сбросить'); }
    setResetting(false);
  }

  const running = job?.status === 'running';

  return (
    <Card title="Записи и посещения">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Переносит записи Fitbase в Расписание CRM. Обновляет статусы существующих записей.
      </div>
      <StatusBox job={job} />
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Btn onClick={start} loading={loading || running}>
          {running ? 'Идёт импорт…' : 'Запустить импорт'}
        </Btn>
        {!running && (
          <Btn outline onClick={resetCheckpoint} loading={resetting}>
            {resetting ? '…' : 'Сбросить прогресс'}
          </Btn>
        )}
      </div>
    </Card>
  );
}

// ── Leads (Заявки) import card ─────────────────────────────────────────────────

function LeadsCard({ disabled }: { disabled: boolean }) {
  const [funnels, setFunnels]   = useState<CrmFunnel[]>([]);
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    apiFetch('/kviz/api/crm/funnels').then(({ ok, data }) => {
      if (ok && Array.isArray(data)) setFunnels(data as CrmFunnel[]);
    });
  }, []);

  return (
    <Card title="Заявки">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Переносит заявки из воронок Fitbase в CRM с маппингом этапов.
      </div>
      <Btn onClick={() => setModalOpen(true)}>Перенести заявки из Fitbase</Btn>
      {modalOpen && <FbImportModal funnels={funnels as never} onClose={() => setModalOpen(false)} />}
    </Card>
  );
}

// ── Full migration card ────────────────────────────────────────────────────────

type MigStep = { key: string; label: string; status: 'pending' | 'running' | 'done' | 'error'; detail?: string };

function FullMigrationCard({ onDisableClick, disabled }: { onDisableClick: () => void; disabled: boolean }) {
  const STEPS: { key: string; label: string; url: string; body?: unknown }[] = [
    { key: 'clients',  label: 'Клиенты',   url: '/kviz/api/crm/fb-sync/clients/start', body: null },
    { key: 'history',  label: 'История покупок и посещений', url: '/kviz/api/crm/fitbase-history-import', body: { kind: 'full' } },
    { key: 'mirror',   label: 'Касса → CRM', url: '/kviz/api/crm/fb-sync/sales-mirror/start', body: null },
    { key: 'bookings', label: 'Записи и посещения', url: '/kviz/api/crm/fb-sync/bookings/start', body: null },
    { key: 'leads',    label: 'Заявки (вручную)', url: '', body: null },
  ];

  const [steps, setSteps] = useState<MigStep[]>(STEPS.map(s => ({ key: s.key, label: s.label, status: 'pending' })));
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);

  function setStep(key: string, update: Partial<MigStep>) {
    setSteps(prev => prev.map(s => s.key === key ? { ...s, ...update } : s));
  }

  async function runAll() {
    const ok = await showConfirm({ title: 'Полный переезд', message: 'Запустить все шаги импорта последовательно? Займёт несколько минут.' });
    if (!ok) return;
    setRunning(true);
    setSteps(STEPS.map(s => ({ key: s.key, label: s.label, status: 'pending' })));

    for (const step of STEPS) {
      if (!step.url) {
        setStep(step.key, { status: 'done', detail: 'вручную через кнопку «Заявки»' });
        continue;
      }
      setStep(step.key, { status: 'running' });
      try {
        const { ok: r, data } = await apiFetch(step.url, 'POST', step.body ?? undefined);
        if (!r) {
          setStep(step.key, { status: 'error', detail: (data as Record<string,unknown>)?.error as string ?? 'Ошибка' });
        } else {
          setStep(step.key, { status: 'done', detail: undefined });
          // Poll async jobs
          if (step.key === 'clients') await pollUntilDone('/kviz/api/crm/fb-sync/clients/status');
          if (step.key === 'history') await pollUntilDone('/kviz/api/crm/fitbase-history-import/status');
          if (step.key === 'bookings') await pollUntilDone('/kviz/api/crm/fb-sync/bookings/status');
        }
      } catch (e) {
        setStep(step.key, { status: 'error', detail: String(e) });
      }
    }
    setRunning(false);
    setDone(true);
  }

  async function pollUntilDone(url: string): Promise<void> {
    for (let i = 0; i < 300; i++) {
      await new Promise(r => setTimeout(r, 2000));
      try {
        const { ok, data } = await apiFetch(url);
        const status = (data as Record<string,unknown>)?.status as string;
        if (ok && (status === 'done' || status === 'error' || status === 'idle')) return;
      } catch {}
    }
  }

  const stepIcon = (s: MigStep['status']) =>
    s === 'done' ? '✓' : s === 'error' ? '✗' : s === 'running' ? '…' : '·';

  return (
    <Card title="Полный переезд" accent>
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12 }}>
        Запускает все шаги импорта последовательно. После завершения можно отключить Fitbase.
      </div>
      {steps.map(s => (
        <div key={s.key} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, fontSize: 13 }}>
          <span style={{ width: 16, color: statusColor(s.status), fontWeight: 700 }}>{stepIcon(s.status)}</span>
          <span style={{ color: 'var(--text)' }}>{s.label}</span>
          {s.detail && <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{s.detail}</span>}
        </div>
      ))}
      <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!done && <Btn onClick={runAll} loading={running}>{running ? 'Идёт…' : 'Запустить все шаги'}</Btn>}
        {done && !disabled && (
          <Btn danger onClick={onDisableClick}>Выключить Fitbase</Btn>
        )}
        {disabled && (
          <div style={{ fontSize: 13, color: 'var(--danger)', fontWeight: 700 }}>Fitbase отключён</div>
        )}
      </div>
    </Card>
  );
}

// ── Mirror history card (ТЗ 145 Part 2) ───────────────────────────────────────

function MirrorHistoryCard() {
  const [status, setStatus] = useState<{ running: boolean; last_run: MirrorLastRun | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/mirror-history');
      if (ok) setStatus(data as { running: boolean; last_run: MirrorLastRun | null });
    } catch {}
  }

  async function start() {
    setErr(''); setLoading(true);
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/mirror-history', 'POST');
      if (!ok) setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
      else { toast.success('Зеркалирование запущено'); load(); }
    } catch { setErr('Ошибка'); }
    setLoading(false);
  }

  const running = status?.running ?? false;
  const last = status?.last_run;

  return (
    <Card title="Последнее зеркалирование">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Статус последнего переноса продаж Fitbase → CRM (также запускается автоматически каждые 15 мин).
      </div>
      {last && (
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>
          <span style={{ fontWeight: 700, color: statusColor(last.status) }}>
            {last.status === 'done' ? 'Готово' : last.status === 'error' ? 'Ошибка' : last.status}
          </span>
          {last.started_at && <span style={{ marginLeft: 8 }}>в {fmtTime(last.started_at)}</span>}
          {last.stats && (
            <span style={{ marginLeft: 8 }}>
              продаж: {last.stats.sales_created ?? 0} · возвратов: {last.stats.refunds_created ?? 0}
              {(last.stats.errors ?? 0) > 0 && <span style={{ color: 'var(--danger)' }}> · ошибок: {last.stats.errors}</span>}
            </span>
          )}
        </div>
      )}
      {running && <div style={{ fontSize: 12, color: 'var(--warning)', marginBottom: 8 }}>Идёт зеркалирование…</div>}
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
      <Btn onClick={start} loading={loading || running}>
        {running ? 'Идёт…' : 'Запустить сейчас'}
      </Btn>
    </Card>
  );
}

// ── Source toggle card (ТЗ 145 Part 6) ────────────────────────────────────────

function SourceToggleCard() {
  const [src, setSrc] = useState<'crm' | 'fitbase' | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch('/kviz/api/crm/reports-source').then(({ ok, data }) => {
      if (ok) setSrc((data as { source: 'crm' | 'fitbase' }).source);
    });
  }, []);

  async function setSource(s: 'crm' | 'fitbase') {
    setSaving(true);
    try {
      const { ok, data } = await apiFetch('/kviz/api/crm/reports-source', 'POST', { source: s });
      if (ok) { setSrc(s); toast.success(`Источник отчётов: ${s === 'crm' ? 'CRM' : 'Fitbase'}`); }
      else toast.error((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
    } catch { toast.error('Ошибка'); }
    setSaving(false);
  }

  return (
    <Card title="Источник отчётов" accent={src === 'fitbase'}>
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Переключает, из каких таблиц строятся Касса, Менеджер, Финансы и Зарплата.
      </div>
      {src && (
        <div style={{ fontSize: 12, marginBottom: 10 }}>
          Сейчас: <b style={{ color: src === 'crm' ? 'var(--primary)' : 'var(--danger)' }}>
            {src === 'crm' ? 'CRM' : 'Fitbase (резерв)'}
          </b>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <Btn onClick={() => setSource('crm')} loading={saving} outline={src !== 'crm'}>CRM</Btn>
        <Btn onClick={() => setSource('fitbase')} loading={saving} outline={src !== 'fitbase'} danger={src === 'fitbase'}>Fitbase</Btn>
      </div>
    </Card>
  );
}

// ── Reconcile card (ТЗ 145 Part 5) ────────────────────────────────────────────

function ReconcileCard() {
  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [month, setMonth] = useState(defaultMonth);
  const [result, setResult] = useState<ReconcileResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function load() {
    setErr(''); setLoading(true); setResult(null);
    try {
      const { ok, data } = await apiFetch(`/kviz/api/crm/fb-reconcile?month=${month}`);
      if (ok) setResult(data as ReconcileResult);
      else setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
    } catch { setErr('Ошибка'); }
    setLoading(false);
  }

  function fmt(n: number) { return n.toLocaleString('ru-RU'); }

  return (
    <Card title="Сверка: Fitbase ↔ CRM">
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>
        Сравнивает суммы продаж в fitbase_operations и crm_sales по датам за выбранный месяц.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
        <input type="month" value={month} onChange={e => setMonth(e.target.value)}
          style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
        <Btn onClick={load} loading={loading}>Загрузить</Btn>
      </div>
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
      {result && (
        <div>
          <div style={{ fontSize: 12, marginBottom: 8, color: 'var(--text-2)' }}>
            Fitbase: <b>{fmt(result.fitbase_total)} ₸</b> · CRM: <b>{fmt(result.crm_total)} ₸</b>
            {' · '}Разница: <b style={{ color: Math.abs(result.diff) > 100 ? 'var(--danger)' : 'var(--text-2)' }}>
              {result.diff >= 0 ? '+' : ''}{fmt(result.diff)} ₸
            </b>
          </div>
          {result.by_date.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse', minWidth: 300 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-3)' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Дата</th>
                    <th style={{ textAlign: 'right', padding: '4px 8px' }}>Fitbase</th>
                    <th style={{ textAlign: 'right', padding: '4px 8px' }}>CRM</th>
                    <th style={{ textAlign: 'right', padding: '4px 8px' }}>Разница</th>
                  </tr>
                </thead>
                <tbody>
                  {result.by_date.map(r => (
                    <tr key={r.date} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '4px 8px' }}>{r.date.slice(5)}</td>
                      <td style={{ textAlign: 'right', padding: '4px 8px' }}>{fmt(r.fitbase)}</td>
                      <td style={{ textAlign: 'right', padding: '4px 8px' }}>{fmt(r.crm)}</td>
                      <td style={{ textAlign: 'right', padding: '4px 8px', color: Math.abs(r.diff) > 100 ? 'var(--danger)' : 'var(--text-2)' }}>
                        {r.diff >= 0 ? '+' : ''}{fmt(r.diff)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ── Main ───────────────────────────────────────────────────────────────────────

export default function FbSyncSettings() {
  const [fbStatus, setFbStatus] = useState<FbStatus | null>(null);
  const [disabling, setDisabling] = useState(false);

  useEffect(() => {
    apiFetch('/kviz/api/crm/settings/fitbase-status').then(({ ok, data }) => {
      if (ok) setFbStatus(data as FbStatus);
    });
  }, []);

  const disabled = fbStatus?.disabled ?? false;

  async function handleDisable() {
    const ok = await showConfirm({
      title: 'Выключить Fitbase?',
      message: 'После отключения все задачи синхронизации будут остановлены. Студия переходит на CRM. Это действие необратимо без участия администратора.',
    });
    if (!ok) return;
    setDisabling(true);
    try {
      const { ok: r, data } = await apiFetch('/kviz/api/crm/settings/fitbase-disable', 'POST');
      if (r) {
        toast.success('Fitbase отключён');
        setFbStatus({ disabled: true, meta: (data as Record<string,unknown>)?.meta as FbStatus['meta'] });
      } else {
        toast.error((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
      }
    } catch { toast.error('Ошибка'); }
    setDisabling(false);
  }

  return (
    <div style={{ padding: '16px 20px 60px', fontFamily: "'Manrope',system-ui,sans-serif", maxWidth: 700 }}>
      {disabled && fbStatus?.meta && (
        <div style={{ background: 'var(--danger-soft, #fee2e2)', border: '1px solid var(--danger)', borderRadius: 12, padding: '12px 16px', marginBottom: 16, fontSize: 13 }}>
          <b>Fitbase отключён</b>
          {fbStatus.meta.disabled_at && ` — ${new Date(fbStatus.meta.disabled_at).toLocaleString('ru-RU')} · ${fbStatus.meta.disabled_by ?? ''}`}
        </div>
      )}

      <SourceToggleCard />
      <FullMigrationCard onDisableClick={handleDisable} disabled={disabled} />
      <ClientsCard disabled={disabled} />
      <HistoryCard disabled={disabled} />
      <SalesMirrorCard disabled={disabled} />
      <MirrorHistoryCard />
      <BookingsCard disabled={disabled} />
      <LeadsCard disabled={disabled} />
      <ReconcileCard />
    </div>
  );
}
