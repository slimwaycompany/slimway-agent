import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import * as XLSX from 'xlsx';
import {
  BarChart, Bar, LineChart, Line, ComposedChart, XAxis, YAxis,
  CartesianGrid, Tooltip, ResponsiveContainer, Legend, Cell,
} from 'recharts';
import Modal from '../../components/ui/Modal';
import { PageFrame } from '../../components/ui/PageFrame';
import { Card } from '../../components/ui/Card';
import { Tip } from '../../components/Tip';
import { toast } from '../../lib/toast';
import { useLive } from '../../lib/live';
import { useCan } from '../../lib/permContext';
import { useNavigate } from 'react-router-dom';

// ── Types ─────────────────────────────────────────────────────────────────────

type PeriodId = 'today'|'yesterday'|'week'|'month'|'last-month'|'quarter'|'custom';
type CompareId = ''|'prev'|'year';
interface CardConfig { card: string; enabled: boolean; width: 1|2|3|4 }
interface AppDashboard { id: string; name: string; owner_user_id: string; is_shared: boolean; layout: CardConfig[]; sort: number }
interface KpiData {
  period: { from: string; to: string };
  net_revenue: number; gross_revenue: number; refund_amount: number; refund_count: number;
  sales_count: number; avg_check: number;
  new_count: number; new_amount: number;
  renewal_count: number; renewal_amount: number;
  returned_count: number; returned_amount: number;
  goods_count: number; goods_amount: number;
  leads_count: number;
  leads_by_source: { source: string; count: number; bought: number }[];
  daily: { date: string; amount: number; plan_line?: number }[];
  by_seller: { name: string; sales: number; new: number; renewals: number; plan: number|null; pct: number|null }[];
  plan: { sales_plan: number; leads_plan: number|null; achieved_pct: number; forecast: number; today_target: number|null }|null;
  budget_total: number|null; budget_days_filled: number; budget_days_total: number;
  tbu?: { monthly_target: number|null; achieved: number; achieved_pct: number|null; remaining: number|null; milestone_date?: string; tbu_day: number|null; error?: string }|null;
  expenses?: { total: number; by_item: { name: string; amount: number }[] }|null;
  costs?: { total: number|null; staff_salary: number; fixed_items: number; error?: string }|null;
  roas?: number|null; roi?: number|null;
  compare_period?: { from: string; to: string };
  compare_data?: KpiData;
  error?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function yekNow(): Date { return new Date(Date.now() + 5 * 3600_000); }
function yekToday(): string { return yekNow().toISOString().slice(0, 10); }

function getFromTo(period: PeriodId, customFrom: string, customTo: string): { from: string; to: string } {
  const now = yekNow();
  const today = now.toISOString().slice(0, 10);
  switch (period) {
    case 'today':      return { from: today, to: today };
    case 'yesterday': { const yt = new Date(now.getTime() - 86400_000).toISOString().slice(0, 10); return { from: yt, to: yt }; }
    case 'week':       return { from: new Date(now.getTime() - 6 * 86400_000).toISOString().slice(0, 10), to: today };
    case 'month':      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'last-month': {
      const mo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
      const me = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
      return { from: mo.toISOString().slice(0, 10), to: me.toISOString().slice(0, 10) };
    }
    case 'quarter':    return { from: new Date(now.getTime() - 89 * 86400_000).toISOString().slice(0, 10), to: today };
    case 'custom':     return { from: customFrom || today, to: customTo || today };
    default:           return { from: today, to: today };
  }
}

function fmt(n: number): string {
  return Math.round(n).toLocaleString('ru') + ' ₸';
}

function fmtShort(n: number): string {
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(1).replace('.0', '') + ' млн ₸';
  if (Math.abs(n) >= 1_000)     return (n / 1_000).toFixed(0) + ' тыс ₸';
  return Math.round(n) + ' ₸';
}

function fmtDate(d: string): string {
  return d.slice(5).replace('-', '.');
}

function deltaSign(v: number, isGoodUp: boolean): { color: string; arrow: string } {
  if (v === 0) return { color: 'var(--text-2)', arrow: '→' };
  const good = isGoodUp ? v > 0 : v < 0;
  return { color: good ? 'var(--green)' : 'var(--red)', arrow: v > 0 ? '↑' : '↓' };
}

// ── Card registry ─────────────────────────────────────────────────────────────

const ALL_CARD_IDS = [
  'net_revenue', 'checks', 'avg_check', 'plan',
  'by_day', 'by_seller', 'leads', 'renewals',
  'tbu', 'expenses', 'costs', 'roi_roas', 'refunds',
];

const MONEY_CARDS = new Set(['tbu', 'expenses', 'costs', 'roi_roas']);

const PRESET_LAYOUTS: Record<string, CardConfig[]> = {
  __manager: ALL_CARD_IDS.map(c => ({ card: c, enabled: true, width: (c === 'by_day' || c === 'by_seller' || c === 'leads' || c === 'renewals') ? 2 as const : 1 as const })),
  __sales: ['net_revenue','checks','avg_check','plan','by_day','by_seller','leads','renewals','refunds'].map(c => ({ card: c, enabled: true, width: (c === 'by_day' || c === 'by_seller' || c === 'leads' || c === 'renewals') ? 2 as const : 1 as const })),
  __money: ['net_revenue','avg_check','tbu','expenses','costs','roi_roas'].map(c => ({ card: c, enabled: true, width: (c === 'expenses' || c === 'costs') ? 2 as const : 1 as const })),
};

const PRESET_NAMES: Record<string, string> = {
  __manager: 'Управляющий',
  __sales: 'Продажи',
  __money: 'Деньги',
};

const CARD_LABELS: Record<string, string> = {
  net_revenue: 'Чистая выручка', checks: 'Чеки', avg_check: 'Средний чек', plan: 'Выполнение плана',
  by_day: 'Продажи по дням', by_seller: 'По продавцам', leads: 'Лиды по источникам', renewals: 'Новые/Продления',
  tbu: 'ТБУ', expenses: 'Расходы', costs: 'Затраты', roi_roas: 'ROI и ROAS', refunds: 'Возвраты',
};

// ── KPI summary card ──────────────────────────────────────────────────────────

function KpiCard({ title, value, prev, unit = '', isGoodUp = true, tip, onClick }: {
  title: string; value: number; prev?: number; unit?: string; isGoodUp?: boolean; tip?: string; onClick?: () => void;
}) {
  const change = prev != null && prev > 0 ? Math.round(100 * (value - prev) / prev) : null;
  const { color, arrow } = change != null ? deltaSign(change, isGoodUp) : { color: 'var(--text-2)', arrow: '' };
  return (
    <Card style={{ cursor: onClick ? 'pointer' : 'default', padding: '14px 16px' }} onClick={onClick}>
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>{title}{tip && <Tip id={tip} style={{ marginLeft: 4 }} />}</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text)' }}>{unit ? Math.round(value).toLocaleString('ru') + ' ' + unit : fmt(value)}</div>
      {change != null && (
        <div style={{ fontSize: 12, color, marginTop: 4 }}>{arrow} {Math.abs(change)}% к пред. периоду</div>
      )}
    </Card>
  );
}

// ── Loading / error states ────────────────────────────────────────────────────

function CardShell({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <Card style={{ padding: 16, ...style }}>{children}</Card>;
}

function NoData({ msg = 'Нет данных' }: { msg?: string }) {
  return <div style={{ color: 'var(--text-2)', fontSize: 13, textAlign: 'center', padding: '24px 0' }}>{msg}</div>;
}

// ── Chart cards ───────────────────────────────────────────────────────────────

function ByDayChart({ daily }: { daily: KpiData['daily'] }) {
  if (!daily.length) return <NoData />;
  return (
    <ResponsiveContainer width="100%" height={200}>
      <ComposedChart data={daily} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="date" tickFormatter={fmtDate} tick={{ fontSize: 10 }} />
        <YAxis tick={{ fontSize: 10 }} tickFormatter={v => (v >= 1000 ? Math.round(v/1000) + 'к' : String(v))} />
        <Tooltip formatter={(v: number) => fmt(v)} labelFormatter={l => String(l)} />
        <Bar dataKey="amount" name="Продажи" fill="var(--brand)" radius={[3,3,0,0]} />
        {daily[0]?.plan_line != null && <Line dataKey="plan_line" name="План" stroke="var(--accent)" dot={false} strokeWidth={2} />}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function BySellerChart({ bySeller }: { bySeller: KpiData['by_seller'] }) {
  if (!bySeller.length) return <NoData />;
  const top8 = bySeller.slice(0, 8);
  return (
    <ResponsiveContainer width="100%" height={Math.max(180, top8.length * 36)}>
      <BarChart data={top8} layout="vertical" margin={{ top: 0, right: 60, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis type="number" tick={{ fontSize: 10 }} tickFormatter={v => (v >= 1000 ? Math.round(v/1000) + 'к' : String(v))} />
        <YAxis dataKey="name" type="category" tick={{ fontSize: 10 }} width={80} />
        <Tooltip formatter={(v: number) => fmt(v)} />
        <Bar dataKey="new" name="Новые" fill="var(--brand)" stackId="a" />
        <Bar dataKey="renewals" name="Продления" fill="var(--accent)" stackId="a" radius={[0,3,3,0]} />
        {top8.some(s => s.plan != null) && (
          <Bar dataKey="plan" name="План" fill="transparent" stroke="var(--red)" strokeWidth={2} />
        )}
      </BarChart>
    </ResponsiveContainer>
  );
}

function LeadsChart({ leads }: { leads: KpiData['leads_by_source'] }) {
  if (!leads.length) return <NoData />;
  const top8 = leads.slice(0, 8);
  return (
    <ResponsiveContainer width="100%" height={Math.max(180, top8.length * 36)}>
      <BarChart data={top8} layout="vertical" margin={{ top: 0, right: 60, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis type="number" tick={{ fontSize: 10 }} />
        <YAxis dataKey="source" type="category" tick={{ fontSize: 10 }} width={90} />
        <Tooltip />
        <Bar dataKey="count" name="Лидов" fill="var(--brand)" />
        <Bar dataKey="bought" name="Купили" fill="var(--accent)" radius={[0,3,3,0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function RenewalsChart({ data }: { data: KpiData }) {
  const items = [
    { name: 'Новые', amount: data.new_amount },
    { name: 'Продления', amount: data.renewal_amount },
    { name: 'Возвращения', amount: data.returned_amount },
    { name: 'Товары', amount: data.goods_amount },
  ].filter(i => i.amount > 0);
  if (!items.length) return <NoData />;
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={items} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
        <YAxis tick={{ fontSize: 10 }} tickFormatter={v => (v >= 1000 ? Math.round(v/1000) + 'к' : String(v))} />
        <Tooltip formatter={(v: number) => fmt(v)} />
        <Bar dataKey="amount" name="Сумма" fill="var(--brand)" radius={[3,3,0,0]}>
          {items.map((_, i) => <Cell key={i} fill={i === 0 ? 'var(--brand)' : i === 1 ? 'var(--accent)' : i === 2 ? 'var(--green)' : 'var(--text-2)'} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function ExpensesChart({ expenses }: { expenses: NonNullable<KpiData['expenses']> }) {
  const top8 = expenses.by_item.slice(0, 8);
  if (!top8.length) return <NoData />;
  return (
    <ResponsiveContainer width="100%" height={Math.max(180, top8.length * 36)}>
      <BarChart data={top8} layout="vertical" margin={{ top: 0, right: 60, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis type="number" tick={{ fontSize: 10 }} tickFormatter={v => (v >= 1000 ? Math.round(v/1000) + 'к' : String(v))} />
        <YAxis dataKey="name" type="category" tick={{ fontSize: 10 }} width={110} />
        <Tooltip formatter={(v: number) => fmt(v)} />
        <Bar dataKey="amount" name="Сумма" fill="var(--accent)" radius={[0,3,3,0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function DashboardsPage() {
  const navigate = useNavigate();
  const canMoney = useCan('dashboards.money', 'view');
  const canShared = useCan('dashboards.shared', 'edit');

  const [period, setPeriod] = useState<PeriodId>('month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [compare, setCompare] = useState<CompareId>('');
  const [data, setData] = useState<KpiData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);

  // Dashboards list
  const [dashboards, setDashboards] = useState<AppDashboard[]>([]);
  const [activeDashId, setActiveDashId] = useState<string>('__manager');
  const [builderLayout, setBuilderLayout] = useState<CardConfig[]>([]);
  const [builderName, setBuilderName] = useState('');
  const [builderShared, setBuilderShared] = useState(false);
  const [dashSaving, setDashSaving] = useState(false);

  const { from, to } = useMemo(() => getFromTo(period, customFrom, customTo), [period, customFrom, customTo]);
  const lastFetch = useRef(0);

  const load = useCallback(async (force = false) => {
    if (!force && Date.now() - lastFetch.current < 30_000) return;
    lastFetch.current = Date.now();
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ from, to, ...(compare ? { compare } : {}) });
      const r = await fetch('/kviz/api/dashboards/data?' + qs, { credentials: 'include' });
      if (!r.ok) throw new Error(await r.text());
      setData(await r.json());
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }, [from, to, compare]);

  useEffect(() => { load(true); }, [load]);

  // Auto-refresh every 5 minutes
  useEffect(() => {
    const t = setInterval(() => load(true), 5 * 60_000);
    return () => clearInterval(t);
  }, [load]);

  // SSE-triggered update (throttled to 30s)
  useLive(['kassa.changed', 'refund.changed', 'finance.changed', 'funnel'], () => load());

  // Load custom dashboards
  const loadDashboards = useCallback(async () => {
    try {
      const r = await fetch('/kviz/api/app-dashboards', { credentials: 'include' });
      if (r.ok) setDashboards(await r.json());
    } catch {}
  }, []);
  useEffect(() => { loadDashboards(); }, [loadDashboards]);

  // Active layout
  const activeLayout: CardConfig[] = useMemo(() => {
    if (activeDashId.startsWith('__')) return PRESET_LAYOUTS[activeDashId] ?? PRESET_LAYOUTS['__manager'];
    const dash = dashboards.find(d => d.id === activeDashId);
    if (dash?.layout?.length) return dash.layout;
    return PRESET_LAYOUTS['__manager'];
  }, [activeDashId, dashboards]);

  const enabledCards = useMemo(() => activeLayout.filter(c => c.enabled), [activeLayout]);

  // Excel export
  function handleExport() {
    if (!data) return;
    const rows: Record<string, unknown>[] = [
      { 'Показатель': 'Чистая выручка', 'Значение': data.net_revenue },
      { 'Показатель': 'Валовые продажи', 'Значение': data.gross_revenue },
      { 'Показатель': 'Возвраты', 'Значение': data.refund_amount },
      { 'Показатель': 'Чеки', 'Значение': data.sales_count },
      { 'Показатель': 'Средний чек', 'Значение': data.avg_check },
      { 'Показатель': 'Лидов', 'Значение': data.leads_count },
      { 'Показатель': 'Новых', 'Значение': data.new_count },
      { 'Показатель': 'Продлений', 'Значение': data.renewal_count },
    ];
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Дашборд');
    XLSX.writeFile(wb, `dashboard-${from}-${to}.xlsx`);
  }

  // Builder helpers
  function openBuilder(dashId: string) {
    const layout = dashId.startsWith('__') ? [...PRESET_LAYOUTS[dashId]] : (dashboards.find(d => d.id === dashId)?.layout ?? [...PRESET_LAYOUTS['__manager']]);
    setBuilderLayout(layout.map(c => ({ ...c })));
    const name = dashId.startsWith('__') ? '' : (dashboards.find(d => d.id === dashId)?.name ?? '');
    setBuilderName(name);
    setBuilderShared(dashboards.find(d => d.id === dashId)?.is_shared ?? false);
    setBuilderOpen(true);
  }

  function moveCard(idx: number, dir: -1 | 1) {
    setBuilderLayout(prev => {
      const a = [...prev]; const j = idx + dir;
      if (j < 0 || j >= a.length) return a;
      [a[idx], a[j]] = [a[j], a[idx]];
      return a;
    });
  }

  function ensureAllCards(layout: CardConfig[]): CardConfig[] {
    const existing = new Set(layout.map(c => c.card));
    const extra = ALL_CARD_IDS.filter(id => !existing.has(id)).map(id => ({ card: id, enabled: false, width: 1 as const }));
    return [...layout, ...extra];
  }

  async function saveBuilder() {
    if (!builderName.trim()) { toast.error('Укажите название дашборда'); return; }
    setDashSaving(true);
    try {
      const isEdit = !activeDashId.startsWith('__');
      const url = isEdit ? `/kviz/api/app-dashboards/${activeDashId}` : '/kviz/api/app-dashboards';
      const r = await fetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ name: builderName.trim(), layout: builderLayout, is_shared: builderShared }),
      });
      const d = await r.json() as { id?: string; error?: string };
      if (!r.ok) { toast.error(d.error ?? 'Ошибка'); return; }
      await loadDashboards();
      if (d.id) setActiveDashId(d.id);
      setBuilderOpen(false);
      toast.success('Дашборд сохранён');
    } catch (e) { toast.error(String(e)); }
    finally { setDashSaving(false); }
  }

  async function deleteDashboard(id: string) {
    if (!window.confirm('Удалить этот дашборд?')) return;
    await fetch(`/kviz/api/app-dashboards/${id}`, { method: 'DELETE', credentials: 'include' });
    setDashboards(prev => prev.filter(d => d.id !== id));
    setActiveDashId('__manager');
  }

  const comp = data?.compare_data;

  function renderCard(cfg: CardConfig) {
    const { card, width } = cfg;
    if (MONEY_CARDS.has(card) && !canMoney) return null;
    if (!data) return null;

    const goReports = (hash: string) => navigate('/reports', { state: { section: hash, from, to } });
    const colSpan = `span ${Math.min(width, 2)} / span ${Math.min(width, 2)}`;
    const style: React.CSSProperties = { gridColumn: colSpan };

    switch (card) {
      case 'net_revenue':
        return (
          <div key={card} style={style}>
            <KpiCard title="Чистая выручка" value={data.net_revenue} prev={comp?.net_revenue} isGoodUp={true} tip="dash.net_revenue" onClick={() => goReports('sales')} />
          </div>
        );
      case 'checks':
        return (
          <div key={card} style={style}>
            <KpiCard title="Чеки" value={data.sales_count} prev={comp?.sales_count} unit="шт" isGoodUp={true} />
          </div>
        );
      case 'avg_check':
        return (
          <div key={card} style={style}>
            <KpiCard title="Средний чек" value={data.avg_check} prev={comp?.avg_check} isGoodUp={true} tip="dash.avg_check" onClick={() => goReports('sales')} />
          </div>
        );
      case 'plan':
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Выполнение плана</div>
              {data.plan ? (
                <>
                  <div style={{ fontSize: 24, fontWeight: 700 }}>{data.plan.achieved_pct}%</div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
                    {fmtShort(data.gross_revenue)} из {fmtShort(data.plan.sales_plan)} · прогноз {fmtShort(data.plan.forecast)}
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                  Нет плана. <a href="/kviz/crm/settings#finance" style={{ color: 'var(--primary)' }}>Задать</a>
                </div>
              )}
            </CardShell>
          </div>
        );
      case 'by_day':
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Продажи по дням</div>
              <ByDayChart daily={data.daily} />
            </CardShell>
          </div>
        );
      case 'by_seller':
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>По продавцам</div>
              <BySellerChart bySeller={data.by_seller} />
            </CardShell>
          </div>
        );
      case 'leads':
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Лиды по источникам</div>
              <LeadsChart leads={data.leads_by_source} />
            </CardShell>
          </div>
        );
      case 'renewals':
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Новые / Продления / Возвращения</div>
              <RenewalsChart data={data} />
            </CardShell>
          </div>
        );
      case 'refunds':
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Возвраты</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: data.refund_amount > 0 ? 'var(--red)' : 'var(--text)' }}>
                {fmt(data.refund_amount)}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>{data.refund_count} шт · {data.gross_revenue > 0 ? Math.round(100 * data.refund_amount / data.gross_revenue) : 0}% от продаж</div>
            </CardShell>
          </div>
        );
      case 'tbu': {
        const tbu = data.tbu;
        if (!tbu) return <div key={card} style={style}><CardShell><div style={{ color: 'var(--text-2)', fontSize: 13 }}>ТБУ: нет данных</div></CardShell></div>;
        if ('error' in tbu && tbu.error) return <div key={card} style={style}><CardShell><div style={{ color: 'var(--text-2)', fontSize: 13 }}>{tbu.error}</div></CardShell></div>;
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>ТБУ <Tip id="dash.tbu" /></div>
              {tbu.monthly_target ? (
                <>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{tbu.achieved_pct}% выполнено</div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
                    {fmtShort(tbu.achieved)} из {fmtShort(tbu.monthly_target)}
                    {tbu.remaining != null && ` · осталось ${fmtShort(tbu.remaining)}`}
                  </div>
                  {tbu.milestone_date && (
                    <div style={{ fontSize: 12, color: 'var(--green)', marginTop: 4 }}>Пройден {fmtDate(tbu.milestone_date)}</div>
                  )}
                </>
              ) : <NoData msg="Данные ТБУ не заполнены" />}
            </CardShell>
          </div>
        );
      }
      case 'expenses': {
        const exp = data.expenses;
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Расходы (РКО) <Tip id="dash.expenses" /></div>
              {exp ? (
                <>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{fmt(exp.total)}</div>
                  <ExpensesChart expenses={exp} />
                </>
              ) : <NoData />}
            </CardShell>
          </div>
        );
      }
      case 'costs': {
        const c = data.costs;
        if (!c) return <div key={card} style={style}><CardShell><div style={{ color: 'var(--text-2)', fontSize: 13 }}>Затраты: нет данных</div></CardShell></div>;
        if ('error' in c && c.error) return <div key={card} style={style}><CardShell><div style={{ color: 'var(--text-2)', fontSize: 13 }}>{c.error}</div></CardShell></div>;
        return (
          <div key={card} style={style}>
            <CardShell>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Затраты (расчёт ТБУ) <Tip id="dash.costs" /></div>
              {c.total != null ? (
                <>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{fmt(c.total)}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
                    Зарплата: {fmtShort(c.staff_salary)} · Прочие: {fmtShort(c.fixed_items)}
                  </div>
                </>
              ) : <NoData msg="Данные ТБУ не заполнены" />}
            </CardShell>
          </div>
        );
      }
      case 'roi_roas':
        return (
          <div key={card} style={{ ...style, display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <CardShell>
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>ROAS <Tip id="dash.roas" /></div>
                {data.roas != null ? (
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{data.roas}x</div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    {data.budget_total == null ? 'Не указан рекламный бюджет' : '—'}
                    {data.budget_total == null && <> · <a href="/kviz/crm/settings#finance" style={{ color: 'var(--primary)' }}>Заполнить</a></>}
                    {data.budget_days_filled < data.budget_days_total && data.budget_days_filled > 0 && (
                      <> (за {data.budget_days_filled} из {data.budget_days_total} дн.)</>
                    )}
                  </div>
                )}
              </CardShell>
            </div>
            <div style={{ flex: 1 }}>
              <CardShell>
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>ROI <Tip id="dash.roi" /></div>
                {data.roi != null ? (
                  <div style={{ fontSize: 20, fontWeight: 700, color: data.roi >= 0 ? 'var(--green)' : 'var(--red)' }}>{data.roi}x</div>
                ) : <div style={{ fontSize: 12, color: 'var(--text-2)' }}>—</div>}
              </CardShell>
            </div>
          </div>
        );
      default:
        return null;
    }
  }

  // ── Period presets ─────────────────────────────────────────────────────────

  const PERIODS: { id: PeriodId; label: string }[] = [
    { id: 'today', label: 'Сегодня' },
    { id: 'yesterday', label: 'Вчера' },
    { id: 'week', label: 'Неделя' },
    { id: 'month', label: 'Месяц' },
    { id: 'last-month', label: 'Прош. месяц' },
    { id: 'quarter', label: 'Квартал' },
    { id: 'custom', label: 'Свой' },
  ];

  const allDashTabs = [
    ...Object.entries(PRESET_NAMES).map(([id, name]) => ({ id, name, preset: true })),
    ...dashboards.map(d => ({ id: d.id, name: d.name, preset: false, is_shared: d.is_shared })),
  ];

  const pageStyle: React.CSSProperties = fullscreen
    ? { position: 'fixed', inset: 0, zIndex: 9999, background: 'var(--app-bg)', overflow: 'auto', padding: '12px 16px' }
    : {};

  return (
    <PageFrame tone="open">
      <div style={pageStyle}>
        {/* ── Toolbar ─────────────────────────────────────────────────────── */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
          {/* Period */}
          {PERIODS.map(p => (
            <button key={p.id}
              onClick={() => setPeriod(p.id)}
              style={{ padding: '5px 11px', borderRadius: 8, border: '1.5px solid', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
                borderColor: period === p.id ? 'var(--primary)' : 'var(--border)',
                background: period === p.id ? 'var(--primary)' : 'var(--surface)',
                color: period === p.id ? 'var(--on-primary)' : 'var(--text)' }}
            >{p.label}</button>
          ))}
          {period === 'custom' && (
            <>
              <input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)} style={{ padding: '5px 8px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
              <span style={{ color: 'var(--text-2)' }}>—</span>
              <input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)} style={{ padding: '5px 8px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
            </>
          )}
          <span style={{ color: 'var(--text-2)', fontSize: 12 }}>{from !== to ? `${fmtDate(from)} — ${fmtDate(to)}` : fmtDate(from)}</span>

          {/* Compare */}
          <select value={compare} onChange={e => setCompare(e.target.value as CompareId)}
            style={{ padding: '5px 8px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }}>
            <option value="">Без сравнения</option>
            <option value="prev">С прошлым периодом</option>
            <option value="year">С прошлым годом</option>
          </select>

          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button onClick={handleExport} disabled={!data} style={{ padding: '5px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>Excel</button>
            <button onClick={() => setFullscreen(f => !f)} style={{ padding: '5px 11px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>{fullscreen ? '⊟' : '⛶'}</button>
          </div>
        </div>

        {/* ── Dashboard tabs ───────────────────────────────────────────────── */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
          {allDashTabs.map(tab => (
            <button key={tab.id}
              onClick={() => setActiveDashId(tab.id)}
              style={{ padding: '4px 12px', borderRadius: 20, border: '1.5px solid', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit',
                borderColor: activeDashId === tab.id ? 'var(--primary)' : 'var(--border)',
                background: activeDashId === tab.id ? 'var(--primary)' : 'var(--surface)',
                color: activeDashId === tab.id ? 'var(--on-primary)' : 'var(--text)' }}
            >
              {'preset' in tab && !tab.preset && tab.is_shared ? '🌐 ' : ''}{tab.name}
            </button>
          ))}
          <button onClick={() => { setActiveDashId('__manager'); openBuilder(activeDashId); }}
            style={{ padding: '4px 10px', borderRadius: 20, border: '1.5px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
            + Настроить
          </button>
          {!activeDashId.startsWith('__') && (
            <button onClick={() => deleteDashboard(activeDashId)}
              style={{ padding: '4px 10px', borderRadius: 20, border: '1.5px solid var(--border)', background: 'var(--surface)', color: 'var(--red)', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
              Удалить
            </button>
          )}
        </div>

        {/* ── Error / loading ──────────────────────────────────────────────── */}
        {error && (
          <div style={{ padding: 12, background: 'var(--red-bg, var(--surface))', borderRadius: 10, color: 'var(--red)', marginBottom: 12, fontSize: 13 }}>
            {error} <button onClick={() => load(true)} style={{ marginLeft: 8, border: 'none', background: 'transparent', color: 'var(--primary)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Повторить</button>
          </div>
        )}
        {loading && !data && (
          <div style={{ color: 'var(--text-2)', textAlign: 'center', padding: 32, fontSize: 14 }}>Загрузка…</div>
        )}

        {/* ── Cards grid ───────────────────────────────────────────────────── */}
        {data && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
            {enabledCards.map(cfg => renderCard(cfg))}
          </div>
        )}
        {data?.error && (
          <div style={{ color: 'var(--text-2)', fontSize: 13, marginTop: 8 }}>{data.error}</div>
        )}
      </div>

      {/* ── Custom builder modal ─────────────────────────────────────────── */}
      {builderOpen && (
        <Modal title="Настройка дашборда" onClose={() => setBuilderOpen(false)}>
          <div style={{ padding: '0 4px' }}>
            <div style={{ marginBottom: 12 }}>
              <input value={builderName} onChange={e => setBuilderName(e.target.value)} placeholder="Название дашборда"
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit' }} />
            </div>
            {canShared && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, fontSize: 13, color: 'var(--text)' }}>
                <input type="checkbox" checked={builderShared} onChange={e => setBuilderShared(e.target.checked)} />
                Общий дашборд (видят все)
              </label>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto', marginBottom: 16 }}>
              {ensureAllCards(builderLayout).map((cfg, idx) => (
                <div key={cfg.card} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', borderRadius: 8, background: cfg.enabled ? 'var(--surface)' : 'var(--bg)', border: '1px solid var(--border)' }}>
                  <input type="checkbox" checked={cfg.enabled} onChange={e => setBuilderLayout(prev => prev.map((c, i) => i === idx ? { ...c, enabled: e.target.checked } : c))} />
                  <span style={{ flex: 1, fontSize: 13, color: cfg.enabled ? 'var(--text)' : 'var(--text-2)' }}>{CARD_LABELS[cfg.card] ?? cfg.card}</span>
                  {MONEY_CARDS.has(cfg.card) && !canMoney && <span style={{ fontSize: 11, color: 'var(--text-2)' }}>🔒</span>}
                  <span style={{ fontSize: 12, color: 'var(--text-2)', marginRight: 4 }}>Ш:</span>
                  <select value={cfg.width}
                    onChange={e => setBuilderLayout(prev => prev.map((c, i) => i === idx ? { ...c, width: Number(e.target.value) as 1|2|3|4 } : c))}
                    style={{ padding: '2px 4px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12 }}>
                    <option value={1}>1</option><option value={2}>2</option>
                  </select>
                  <button onClick={() => moveCard(idx, -1)} disabled={idx === 0} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14, padding: '0 2px' }}>↑</button>
                  <button onClick={() => moveCard(idx, 1)} disabled={idx === builderLayout.length - 1} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14, padding: '0 2px' }}>↓</button>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setBuilderOpen(false)} style={{ padding: '8px 16px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}>Отмена</button>
              <button onClick={saveBuilder} disabled={dashSaving} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--primary)', color: 'var(--on-primary)', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}>{dashSaving ? 'Сохранение…' : 'Сохранить'}</button>
            </div>
          </div>
        </Modal>
      )}
    </PageFrame>
  );
}
