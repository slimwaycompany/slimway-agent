import React, { useState, useCallback, useMemo, useEffect, useRef, Fragment, useContext } from 'react';
import { PermContext, useAllow, useCan, useRole } from '../../lib/permContext';
import CashDocsJournal from '../finance/CashDocsJournal';
import { useNavigate } from 'react-router-dom';
import * as XLSX from 'xlsx';
import Modal from '../../components/ui/Modal';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, ReferenceArea, Cell, LabelList } from 'recharts';
import OccupancySection from './OccupancySection';
import { BP_PROCESS_MAP, BP_STAGE_LABELS, type BpProcess, type BpStage } from '../crm/bp/BpConfig';
import { parseLookinBodyCSV } from '../../utils/parseLookinBodyCSV';
import { closingDocHtml } from '../../lib/closingDocHtml';
import { ReportShell } from './shell/ReportShell';
import { CONFIG_BY_ID } from './shell/reportConfigs';
import { ReportSettingsValue, defaultSettings } from './shell/ReportSettings';
import { ReportData } from './shell/ReportTable';
import { VariantsPanel } from './shell/VariantsPanel';
import { fetchBranchCompare, fetchCashStatement, fetchCashFlow, fetchSkladMoves, fetchStock, settingsToParam, StockRaw, StockRawRow, StockRawWh } from './shell/reportFetchers';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ShiftRecord {
  id: string; user_id: string; user_name: string; shift_date: string;
  started_at: string; ended_at: string | null; status: string;
  replacing: string | null; comment: string | null;
  sheet_synced_start: boolean; sheet_synced_end: boolean;
}
interface TaskDone {
  id: string; template_id: string; task_date: string; done_by: string;
  done_by_name: string; done_at: string;
  manager_task_templates: { title: string; slot_time: string; category: string };
}
interface SalesOp {
  id: string; pay_ts: string; amount: number; is_refund: boolean;
  payment_type: string; item_type: string; cashier: string; manager: string; client: string; op_type: string;
  sale_id?: string | null; client_id?: string | null; pay_mode?: string | null; has_plan?: boolean;
}
interface SalesData {
  from: string; to: string;
  totals: { cash_sale: number; card_sale: number; cash_refund: number; card_refund: number };
  by_manager: { name: string; amount: number }[];
  by_cashier: { name: string; amount: number }[];
  ops: SalesOp[];
}

type Section = 'tasks' | 'studio' | 'sales' | 'renewals' | 'fact-day' | 'day-rhythm' | 'occupancy' | 'measures' | 'inbody' | 'daily-metrics' | 'payroll' | 'tbu' | 'control' | 'control2' | 'plan-fact' | 'trial-peak' | 'dietitian' | 'dietitian_work' | 'refunds' | 'prepayments' | 'installments' | 'bp-checkin' | 'bp-z-report' | 'bp-shift-accept' | 'bp-expense' | 'bp-client-statement' | 'stock' | 'sklad_moves' | 'rko' | 'pko' | 'shift-plan-fact' | 'branch-compare' | 'cash-statement' | 'cash-flow' | 'automations';

interface TbuPeriod {
  label: string; from: string; to: string;
  revenue: number; rev_contracts: number; rev_goods: number;
  marginal_income: number; skd: number; result: number;
  tbu: number | null; tbu_pct: number | null; cumulative: number;
  waterfall: { name: string; value: number; running: number; is_milestone: boolean }[];
}
interface TbuTableRow {
  id: string; name: string; indent: number; is_milestone: boolean;
  values: (number | null)[]; kind?: string; item_id?: string;
}
interface TbuData { mode: string; salary: string; periods: TbuPeriod[]; table_rows: TbuTableRow[]; }

// ── Helpers ───────────────────────────────────────────────────────────────────

function toYekLocal(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  return d.toISOString().slice(0, 16);
}
function fromYekLocal(val: string): string {
  if (!val) return '';
  return new Date(new Date(val + ':00Z').getTime() - 5 * 3600_000).toISOString();
}
function fmtHHMM(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}
function fmtDate(iso: string) { return iso.split('-').reverse().join('.'); }
function calcHoursNum(s: ShiftRecord): number {
  if (!s.started_at || !s.ended_at) return 0;
  return (new Date(s.ended_at).getTime() - new Date(s.started_at).getTime()) / 3_600_000;
}
function calcHours(s: ShiftRecord): string {
  if (!s.started_at || !s.ended_at) return '—';
  return calcHoursNum(s).toFixed(1);
}
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
}
function downloadCSV(rows: (string | number)[][], filename: string) {
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}

const today = new Date().toISOString().slice(0, 10);
const monthStart = today.slice(0, 7) + '-01';

// ── Board definition (columns layout) ────────────────────────────────────────

const REPORT_COLUMNS: { title: string; items: { id: Section; label: string; desc: string; permKey?: string }[] }[] = [
  {
    title: 'Отдел продаж',
    items: [
      { id: 'sales',           label: 'Отчёт по продажам',      desc: 'Операции, разбивка по кассиру/менеджеру', permKey: 'reports.sales' },
      { id: 'renewals',        label: 'Отчёт по продлениям',    desc: 'Новые, продления, вернулись',             permKey: 'reports.renewals' },
      { id: 'plan-fact',       label: 'План-факт (срез)',        desc: 'Срез на дату, план по шагам' },
      { id: 'trial-peak',      label: 'Пик пробных',            desc: 'Когда больше всего пробных' },
      { id: 'measures',        label: 'Отчёт по замерам тела',  desc: 'Список замеров, фильтры, Excel',          permKey: 'reports.measures' },
      { id: 'inbody',          label: 'Отчёт по InBody',        desc: 'Клиенты с тестами, динамика',             permKey: 'reports.inbody' },
      { id: 'studio',          label: 'Результаты студии',       desc: 'Счётчики и таблица клиенток',             permKey: 'reports.studio' },
      { id: 'dietitian',       label: 'Диетолог — клиенты',     desc: 'Список клиентов, заметки, теги',          permKey: 'reports.dietitian' },
    ],
  },
  {
    title: 'Отдел маркетинга',
    items: [
      { id: 'fact-day',      label: 'Факт дня',          desc: 'Что произошло в период',               permKey: 'reports.fact_day' },
      { id: 'day-rhythm',    label: 'Дневной такт',      desc: 'Судьба лидов периода',                 permKey: 'reports.day_rhythm' },
      { id: 'daily-metrics', label: 'Метрики по дням',   desc: 'Воронка и продажи по дням месяца',     permKey: 'reports.daily_metrics' },
      { id: 'occupancy',     label: 'Занятия и загруженность', desc: 'Сетка день × час, фильтры',      permKey: 'reports.occupancy' },
    ],
  },
  {
    title: 'Отдел контроля качества',
    items: [
      { id: 'bp-checkin',          label: 'Отметки на смене',     desc: 'Смены, опоздания, ранний уход',          permKey: 'reports.bp_checkin' },
      { id: 'bp-z-report',         label: 'Z-отчёты',             desc: 'Суммы, расхождения, доработки',          permKey: 'reports.bp_z_report' },
      { id: 'bp-shift-accept',     label: 'Приём смены',          desc: 'Купюрник, пересчёт, разница',            permKey: 'reports.bp_shift_accept' },
      { id: 'bp-client-statement', label: 'Заявления клиентов',   desc: 'От кого, статус, кто разобрал',          permKey: 'reports.bp_client_statement' },
      { id: 'refunds',             label: 'Возвраты',             desc: 'Выполненные и отклонённые заявки',        permKey: 'reports.refunds' },
      { id: 'tasks',               label: 'Задачи',               desc: 'Выполнение задач по периоду',             permKey: 'reports.tasks' },
      { id: 'dietitian_work',      label: 'Диетолог — работа',    desc: 'Статистика по диетологам за период',     permKey: 'reports.dietitian_work' },
      { id: 'control',             label: 'Контроль 5п',          desc: '5 стандартов работы менеджеров',         permKey: 'reports.control' },
      { id: 'control2',            label: 'Контроль 2.0 (тест)',  desc: 'Линейки ролей, пункты, оплата' },
      { id: 'stock',               label: 'Остатки товаров',      desc: 'Остаток на дату и время, Excel',         permKey: 'reports.stock' },
      { id: 'sklad_moves',         label: 'Движение товаров',     desc: 'Поступления, списания, перемещения',      permKey: 'reports.sklad_moves' },
      { id: 'shift-plan-fact',     label: 'Смены: план-факт',     desc: 'График vs факт, опоздания, Excel',       permKey: 'reports.shift_plan_fact' },
    ],
  },
  {
    title: 'Сеть',
    items: [
      { id: 'branch-compare', label: 'Сравнение филиалов', desc: 'Выручка, продажи, клиенты, посещаемость по филиалам', permKey: 'reports.branch_compare' },
    ],
  },
  {
    title: 'Система',
    items: [
      { id: 'automations', label: 'Автоматика', desc: 'Лента событий серверных заданий', permKey: undefined },
    ],
  },
  {
    title: 'Отдел финансов',
    items: [
      { id: 'payroll',      label: 'Зарплата',          desc: 'Расчёт зарплаты сотрудников',  permKey: 'reports.payroll' },
      { id: 'tbu',          label: 'ТБУ',               desc: 'Точка безубыточности, каскад', permKey: 'reports.tbu' },
      { id: 'bp-expense',   label: 'ЗРС — расходы',     desc: 'Суммы заявок, одобренные',     permKey: 'reports.bp_expense' },
      { id: 'prepayments',  label: 'Предоплаты',         desc: 'Продажи с частичной оплатой',  permKey: 'reports.prepayments' },
      { id: 'installments', label: 'Рассрочки',          desc: 'График платежей и просрочки',  permKey: 'reports.installments' },
      { id: 'rko',            label: 'РКО',                 desc: 'Расходные кассовые ордера',      permKey: 'finance.rko' },
      { id: 'pko',            label: 'ПКО',                 desc: 'Приходные кассовые ордера',      permKey: 'finance.pko' },
      { id: 'cash-statement', label: 'Ведомость по кассе',  desc: 'Начальный остаток, доходы, расходы, итог по счетам', permKey: 'reports.cash_statement' },
      { id: 'cash-flow',      label: 'Движение ДС',          desc: 'Хронология операций, бегущий остаток', permKey: 'reports.cash_flow' },
    ],
  },
];

// flat list for header title lookup
const ALL_SECTIONS = REPORT_COLUMNS.flatMap(c => c.items);
const ALL_SECTIONS_FLAT = new Set(ALL_SECTIONS.map(s => s.id));

// ── Автоматика ────────────────────────────────────────────────────────────────

interface AgentEvent { id: string; job: string; type: string; lead_id: number | null; short_name: string | null; text: string; dry: boolean; created_at: string }

function AutomationsSection() {
  const [from, setFrom]   = useState(today.slice(0, 7) + '-01');
  const [to,   setTo]     = useState(today);
  const [rows, setRows]   = useState<AgentEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr]     = useState('');

  async function load() {
    setLoading(true); setErr('');
    const r = await fetch(`/kviz/api/manager/agent-events?from=${from}&to=${to}`, { credentials: 'include' });
    if (!r.ok) { const d = await r.json(); setErr(d.error || 'Ошибка'); setLoading(false); return; }
    setRows(await r.json());
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  const ss: React.CSSProperties = { padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)', fontFamily: 'inherit' };

  return (
    <div style={{ padding: 16, maxWidth: 900 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
        <label style={{ fontSize: 13, color: 'var(--text-2)' }}>С</label>
        <input type="date" style={ss} value={from} onChange={e => setFrom(e.target.value)} />
        <label style={{ fontSize: 13, color: 'var(--text-2)' }}>По</label>
        <input type="date" style={ss} value={to}   onChange={e => setTo(e.target.value)} />
        <button style={{ padding: '4px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 6, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}
          onClick={load} disabled={loading}>{loading ? 'Загрузка…' : 'Показать'}</button>
      </div>
      {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{err}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left' }}>
              <th style={{ padding: '6px 8px', color: 'var(--text-2)' }}>Время</th>
              <th style={{ padding: '6px 8px', color: 'var(--text-2)' }}>Задание</th>
              <th style={{ padding: '6px 8px', color: 'var(--text-2)' }}>Тип</th>
              <th style={{ padding: '6px 8px', color: 'var(--text-2)' }}>Клиент</th>
              <th style={{ padding: '6px 8px', color: 'var(--text-2)' }}>Текст</th>
              <th style={{ padding: '6px 8px', color: 'var(--text-2)' }}>DRY</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '5px 8px', whiteSpace: 'nowrap', color: 'var(--text-2)' }}>
                  {new Date(r.created_at).toLocaleString('ru', { timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </td>
                <td style={{ padding: '5px 8px' }}>{r.job}</td>
                <td style={{ padding: '5px 8px', color: r.type === 'error' ? 'var(--danger)' : 'var(--text)' }}>{r.type}</td>
                <td style={{ padding: '5px 8px' }}>{r.short_name || (r.lead_id ? `#${r.lead_id}` : '')}</td>
                <td style={{ padding: '5px 8px', maxWidth: 320, wordBreak: 'break-word' }}>{r.text}</td>
                <td style={{ padding: '5px 8px', textAlign: 'center' }}>{r.dry ? '✓' : ''}</td>
              </tr>
            ))}
            {!loading && !rows.length && (
              <tr><td colSpan={6} style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)' }}>Нет событий за период</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

const LS_OPEN_GROUPS = 'reports-open-groups';

export default function ReportsPage() {
  const [section, setSection] = useState<Section | null>(() => {
    try {
      const urlSec = new URLSearchParams(window.location.search).get('section') as Section | null;
      if (urlSec && ALL_SECTIONS_FLAT.has(urlSec)) return urlSec;
      const saved = sessionStorage.getItem('reports-section') as Section | null;
      if (saved && ALL_SECTIONS_FLAT.has(saved)) return saved;
      return null;
    } catch { return null; }
  });
  const { perms } = useContext(PermContext);
  const role = useRole();
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const NEW_NAMES = new Set(['Отдел продаж', 'Отдел маркетинга', 'Отдел контроля качества', 'Отдел финансов']);
    const DEFAULT = new Set(['Отдел продаж', 'Отдел контроля качества']);
    try {
      const saved = localStorage.getItem(LS_OPEN_GROUPS);
      if (saved) {
        const arr = JSON.parse(saved) as string[];
        // If none of the saved names are from new column titles, use default
        if (arr.some(n => NEW_NAMES.has(n))) return new Set(arr.filter(n => NEW_NAMES.has(n)));
      }
    } catch {}
    return DEFAULT;
  });

  function toggleGroup(title: string) {
    setOpenGroups(prev => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title); else next.add(title);
      try { localStorage.setItem(LS_OPEN_GROUPS, JSON.stringify([...next])); } catch {}
      return next;
    });
  }

  function openSection(sec: Section) {
    setSection(sec);
    try { sessionStorage.setItem('reports-section', sec); } catch {}
  }
  function backToBoard() {
    setSection(null);
    try { sessionStorage.removeItem('reports-section'); } catch {}
  }

  const isAdmin = role === 'admin';

  return (
    <div style={s.root}>
      <div style={s.header}>
        {section ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button style={s.backBtn} onClick={backToBoard}>← Все отчёты</button>
            <span style={s.title}>{ALL_SECTIONS.find(b => b.id === section)?.label}</span>
          </div>
        ) : (
          <span style={s.title}>Отчёты</span>
        )}
      </div>

      {/* Board — column layout (desktop) / accordion (mobile ≤640px) */}
      {!section && (
        <div className="reports-board" style={s.board}>
          {REPORT_COLUMNS
            .map(col => {
              const items = col.items.filter(it => isAdmin || (it.permKey && perms[it.permKey]));
              if (!items.length) return null;
              const isOpen = openGroups.has(col.title);
              return (
                <div key={col.title} className={`reports-board-col${isOpen ? ' rb-open' : ''}`} style={s.column}>
                  <div style={s.colTitle} className="rb-col-header" onClick={() => toggleGroup(col.title)}>
                    {col.title}
                    <span className="rb-chevron">{isOpen ? '▾' : '▸'}</span>
                  </div>
                  <div className="rb-items">
                    {items.map(it => (
                      <button key={it.id} style={s.colItem} onClick={() => openSection(it.id)}>
                        <span style={s.colItemLabel}>{it.label}</span>
                        {it.desc && <span style={s.colItemDesc}>{it.desc}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {/* Sections */}
      {section === 'tasks'          && <TasksSection isAdmin={isAdmin} />}
      {section === 'measures'       && <MeasuresSection />}
      {section === 'inbody'         && <InBodySection />}
      {section === 'fact-day'       && isAdmin && <FactDaySection onOpenDailyMetrics={month => { try { sessionStorage.setItem('daily-metrics-month', month); } catch {} openSection('daily-metrics'); }} />}
      {section === 'day-rhythm'     && isAdmin && <DayRhythmSection />}
      {section === 'sales'          && <SalesSection />}
      {section === 'renewals'       && isAdmin && <RenewalsSection />}
      {section === 'occupancy'      && isAdmin && <OccupancySection />}
      {section === 'studio'         && <StudioSection isAdmin={isAdmin} />}
      {section === 'daily-metrics'  && isAdmin && <DailyMetricsSection />}
      {section === 'payroll'        && isAdmin && <PayrollSection />}
      {section === 'tbu'            && isAdmin && <TbuSection />}
      {section === 'control'         && isAdmin && <ControlSection />}
      {section === 'control2'        && isAdmin && <Control2Section />}
      {section === 'plan-fact'       && isAdmin && <PlanFactSection />}
      {section === 'trial-peak'      && isAdmin && <TrialPeakSection />}
      {section === 'dietitian'       && <DietitianSection />}
      {section === 'dietitian_work'  && <DietitianWorkSection />}
      {section === 'refunds'         && <RefundsSection />}
      {section === 'prepayments'     && <PrepaymentsSection />}
      {section === 'installments'    && <InstallmentsSection />}
      {section === 'bp-checkin'          && <BpReportSection process="checkin" />}
      {section === 'bp-z-report'         && <BpReportSection process="z_report" />}
      {section === 'bp-shift-accept'     && <BpReportSection process="shift_accept" />}
      {section === 'bp-expense'          && <BpReportSection process="expense" />}
      {section === 'bp-client-statement' && <BpReportSection process="client_statement" />}
      {section === 'stock'               && <StockShellSection />}
      {section === 'sklad_moves'         && <SkladMovesShellSection />}
      {section === 'shift-plan-fact'     && <ShiftPlanFactSection />}
      {section === 'rko'                 && <div style={{ ...s.section, padding: 0, overflow: 'hidden' }}><CashDocsJournal kind="rko" /></div>}
      {section === 'pko'                 && <div style={{ ...s.section, padding: 0, overflow: 'hidden' }}><CashDocsJournal kind="pko" /></div>}
      {section === 'branch-compare'      && <BranchCompareShellSection />}
      {section === 'cash-statement'      && <CashStatementShellSection />}
      {section === 'cash-flow'           && <CashFlowShellSection />}
      {section === 'automations'         && isAdmin && <AutomationsSection />}
    </div>
  );
}

// ── Tasks section ─────────────────────────────────────────────────────────────

function TasksSection({ isAdmin }: { isAdmin: boolean }) {
  const [from, setFrom]     = useState(monthStart);
  const [to, setTo]         = useState(today);
  const [tasks, setTasks]   = useState<TaskDone[]>([]);
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const mine = !isAdmin || !showAll ? '&mine=1' : '';
      const r = await fetch(`/kviz/api/reports/tasks?from=${from}&to=${to}${mine}`, { credentials: 'include' });
      setTasks(r.ok ? await r.json() : []);
    } catch {} finally { setLoading(false); }
  }, [from, to, isAdmin, showAll]);

  const byPerson = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tasks) map.set(t.done_by_name, (map.get(t.done_by_name) ?? 0) + 1);
    return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  }, [tasks]);

  return (
    <div style={s.section}>
      <div style={s.filterRow}>
        <input type="date" style={s.dateInp} value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" style={s.dateInp} value={to} onChange={e => setTo(e.target.value)} />
        <button style={s.loadBtn} onClick={load} disabled={loading}>{loading ? '...' : 'Загрузить'}</button>
        {isAdmin && (
          <button style={{ ...s.csvBtn, background: showAll ? 'var(--accent)' : undefined, color: showAll ? 'var(--surface)' : undefined, borderColor: showAll ? 'var(--accent)' : undefined }}
            onClick={() => setShowAll(v => !v)}>
            {showAll ? 'Все' : 'Мои'}
          </button>
        )}
        {tasks.length > 0 && (
          <button style={s.csvBtn} onClick={() => {
            downloadCSV([
              ['Дата','Задача','Слот','Выполнил','Время'],
              ...tasks.map(t => [t.task_date, t.manager_task_templates?.title ?? '', t.manager_task_templates?.slot_time ?? '', t.done_by_name, fmtTime(t.done_at)]),
            ], `tasks_${from}_${to}.csv`);
          }}>CSV</button>
        )}
      </div>
      {tasks.length === 0 && !loading && <div style={s.empty}>Нет данных за период</div>}
      {tasks.length > 0 && (
        <>
          {byPerson.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div style={s.sectionTitle}>По сотрудникам</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {byPerson.map(p => <div key={p.name} style={s.personChip}>{p.name}: {p.count}</div>)}
              </div>
            </div>
          )}
          {tasks.map(t => (
            <div key={t.id} style={s.taskRow}>
              <div style={s.taskDate}>{fmtDate(t.task_date)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={s.rowTitle}>{t.manager_task_templates?.title ?? t.template_id}</div>
                <div style={s.rowMeta}>{t.done_by_name} · {fmtTime(t.done_at)}</div>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// ── Studio section ────────────────────────────────────────────────────────────

interface StudioRow {
  id: string; client_id: string; cm_lost: number; kg_lost: number;
  fat_kg_lost: number | null; sent_by: string; sent_at: string;
  body_clients: { name: string; phone: string | null };
}

function StudioSection({ isAdmin }: { isAdmin: boolean }) {
  const navigate = useNavigate();
  const [studio, setStudio]       = useState<StudioRow[]>([]);
  const [totals, setTotals]       = useState<{ cm_lost: number; kg_lost: number; fat_kg_lost: number; clients: number } | null>(null);
  const [loading, setLoading]     = useState(false);
  const [tvUrl, setTvUrl]         = useState('');
  const [copied, setCopied]       = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      fetch('/kviz/api/reports/studio', { credentials: 'include' }).then(r => r.ok ? r.json() : []),
      fetch('/kviz/api/results/summary', { credentials: 'include' }).then(r => r.ok ? r.json() : null).catch(() => null),
      isAdmin
        ? fetch('/kviz/api/tv/links', { credentials: 'include' }).then(r => r.ok ? r.json() : []).catch(() => [])
        : Promise.resolve([]),
    ]).then(([rows, summary, links]) => {
      setStudio(rows);
      if (summary) setTotals(summary);
      const astana = (links as Array<{ url: string | null; is_env: boolean }>).find(l => l.is_env) ?? (links as Array<{ url: string | null }>)[0];
      if (astana?.url) setTvUrl(window.location.origin + astana.url);
    }).catch(() => {}).finally(() => setLoading(false));
  }, [isAdmin]);

  async function copyLink() {
    await navigator.clipboard.writeText(tvUrl);
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div style={s.section}>
      {/* Counters */}
      {totals && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
          {[
            { label: 'Сантиметров убрали', val: totals.cm_lost.toFixed(1), unit: 'см', color: 'var(--primary)' },
            { label: 'Килограммов сбросили', val: totals.kg_lost.toFixed(1), unit: 'кг', color: 'var(--accent)' },
            { label: 'Жира сожгли', val: totals.fat_kg_lost.toFixed(1), unit: 'кг жира', color: 'var(--success)' },
            { label: 'Клиенток с результатом', val: String(totals.clients), unit: '', color: 'var(--warning)' },
          ].map(c => (
            <div key={c.label} style={{ background: 'var(--surface)', borderRadius: 12, padding: '14px 18px', flex: '1 1 140px', boxShadow: '0 1px 4px rgba(0,0,0,0.07)', borderTop: `3px solid ${c.color}` }}>
              <div style={{ fontSize: 22, fontWeight: 800, color: c.color }}>{c.val} <span style={{ fontSize: 13 }}>{c.unit}</span></div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>{c.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* Admin: TV link + fullscreen */}
      {isAdmin && tvUrl && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
          <button style={s.csvBtn} onClick={copyLink}>{copied ? '✓ Скопировано' : 'Скопировать ссылку ТВ'}</button>
          <button style={s.loadBtn} onClick={() => setFullscreen(true)}>Открыть на весь экран</button>
        </div>
      )}

      {loading && <div style={s.empty}>Загрузка...</div>}
      {!loading && studio.length === 0 && <div style={s.empty}>Нет данных</div>}

      {studio.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ background: 'var(--surface-2)' }}>
              {['Клиент','Телефон','−см','−кг','−жир кг','Отправил','Дата'].map(h => (
                <th key={h} style={{ padding: '6px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {studio.map(row => (
                <tr key={row.id} onClick={() => navigate(`/reports/client/${row.client_id}`, { state: { fromReports: true } })}
                  style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-2)')}
                  onMouseLeave={e => (e.currentTarget.style.background = '')}>
                  <td style={{ padding: '6px 10px', fontWeight: 600, color: 'var(--accent)' }}>{row.body_clients?.name ?? '—'}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-2)' }}>{row.body_clients?.phone ?? '—'}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--primary)', fontWeight: 700 }}>{row.cm_lost > 0 ? `−${row.cm_lost.toFixed(1)}` : '—'}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--accent)', fontWeight: 700 }}>{row.kg_lost > 0 ? `−${row.kg_lost.toFixed(1)}` : '—'}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--success)', fontWeight: 700 }}>{row.fat_kg_lost != null && row.fat_kg_lost > 0 ? `−${row.fat_kg_lost.toFixed(1)}` : '—'}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-2)' }}>{row.sent_by}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-3)', whiteSpace: 'nowrap' }}>
                    {new Date(row.sent_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Fullscreen TV overlay */}
      {fullscreen && tvUrl && (
        <div style={{ position: 'fixed', inset: 0, background: '#000', zIndex: 1000, display: 'flex', flexDirection: 'column' }}>
          <button onClick={() => setFullscreen(false)}
            style={{ position: 'absolute', top: 16, right: 16, background: 'rgba(255,255,255,0.15)', border: 'none', color: 'var(--surface)', borderRadius: 8, padding: '8px 16px', cursor: 'pointer', fontSize: 14, zIndex: 1 }}>
            ✕ Закрыть
          </button>
          <iframe src={tvUrl.replace(window.location.origin, '')} style={{ flex: 1, border: 'none', width: '100%' }} title="Результаты студии" />
        </div>
      )}
    </div>
  );
}

// ── Sales section ─────────────────────────────────────────────────────────────

function SalesSection() {
  const [from, setFrom]     = useState(today);
  const [to, setTo]         = useState(today);
  const [data, setData]     = useState<SalesData | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');

  // Multi-select filters (empty set = show all)
  const [filterCashier, setFilterCashier]   = useState<Set<string>>(new Set());
  const [filterManager, setFilterManager]   = useState<Set<string>>(new Set());
  const [filterItem, setFilterItem]         = useState<Set<string>>(new Set());
  const [filterPayMethod, setFilterPayMethod] = useState<Set<string>>(new Set());
  const [filterOpType, setFilterOpType]     = useState<Set<string>>(new Set());

  // Ручная смена кассира (продажа под чужой учёткой Fitbase)
  const [cshEdit, setCshEdit]   = useState<SalesOp | null>(null);
  const [cshNames, setCshNames] = useState<string[]>([]);
  const [cshPick, setCshPick]   = useState('');
  const [cshSaving, setCshSaving] = useState(false);
  const salesPrintRef = useRef<HTMLIFrameElement>(null);
  function printDoc(url: string) {
    fetch(url, { credentials: 'include' })
      .then(r => r.ok ? r.text() : Promise.reject())
      .then(html => { const f = salesPrintRef.current; if (!f) return; f.srcdoc = html; f.onload = () => f.contentWindow?.print(); })
      .catch(() => toast.error('Не удалось загрузить документ'));
  }
  async function openCshEdit(op: SalesOp) {
    setCshEdit(op); setCshPick(op.cashier);
    if (!cshNames.length) {
      const r = await fetch('/kviz/api/reports/cashier-options', { credentials: 'include' });
      if (r.ok) setCshNames(((await r.json()) as { names: string[] }).names);
    }
  }
  async function saveCsh() {
    if (!cshEdit || !cshPick) return;
    setCshSaving(true);
    try {
      const r = await fetch(`/kviz/api/reports/sales/${cshEdit.id}/cashier`, {
        method: 'PATCH', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cashier: cshPick }),
      });
      const j = await r.json().catch(() => ({})) as { error?: string };
      if (!r.ok) { toast.error(j.error || 'Не удалось сменить кассира'); return; }
      toast.success('Кассир изменён');
      setCshEdit(null);
      await load();
    } catch { toast.error('Нет связи с сервером'); }
    finally { setCshSaving(false); }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/kviz/api/reports/sales?from=${from}&to=${to}`, { credentials: 'include' });
      const d = r.ok ? await r.json() : null;
      setData(d);
      // Reset filters when new data loads
      setFilterCashier(new Set()); setFilterManager(new Set());
      setFilterItem(new Set()); setFilterPayMethod(new Set()); setFilterOpType(new Set());
    } catch {} finally { setLoading(false); }
  }, [from, to]);

  async function syncFB() {
    setSyncing(true); setSyncMsg('');
    try {
      const r = await fetch('/kviz/api/cash/sync', { method: 'POST', credentials: 'include' });
      const j = await r.json() as Record<string, unknown>;
      setSyncMsg(r.ok ? `Обновлено в ${new Date().toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}` : String(j.error || 'Ошибка'));
      if (r.ok) await load();
    } catch (e) { setSyncMsg(String(e)); }
    finally { setSyncing(false); }
  }

  function setPreset(preset: 'today' | 'week' | 'month') {
    const now = new Date(Date.now() + 5 * 3600_000);
    const d = now.toISOString().slice(0, 10);
    if (preset === 'today') { setFrom(d); setTo(d); return; }
    if (preset === 'week') {
      const dow = now.getUTCDay() || 7;
      const mon = new Date(now.getTime() - (dow - 1) * 86400_000).toISOString().slice(0, 10);
      setFrom(mon); setTo(d); return;
    }
    setFrom(d.slice(0, 7) + '-01'); setTo(d);
  }

  function toggleFilter(set: Set<string>, val: string, setFn: (s: Set<string>) => void) {
    const next = new Set(set);
    if (next.has(val)) next.delete(val); else next.add(val);
    setFn(next);
  }

  const filteredOps = useMemo(() => {
    if (!data) return [];
    return data.ops.filter(op =>
      (filterCashier.size   === 0 || filterCashier.has(op.cashier))   &&
      (filterManager.size   === 0 || filterManager.has(op.manager))   &&
      (filterItem.size      === 0 || filterItem.has(op.item_type))    &&
      (filterPayMethod.size === 0 || filterPayMethod.has(op.payment_type)) &&
      (filterOpType.size    === 0 || filterOpType.has(op.op_type))
    );
  }, [data, filterCashier, filterManager, filterItem, filterPayMethod, filterOpType]);

  const filteredTotals = useMemo(() => {
    let cash_sale = 0, card_sale = 0, cash_refund = 0, card_refund = 0;
    for (const op of filteredOps) {
      const isCash = op.payment_type === 'cash';
      if (op.op_type === 'sale')   { isCash ? (cash_sale   += op.amount) : (card_sale   += op.amount); }
      if (op.op_type === 'refund') { isCash ? (cash_refund += op.amount) : (card_refund += op.amount); }
    }
    return { cash_sale, card_sale, cash_refund, card_refund };
  }, [filteredOps]);

  const avail = useMemo(() => {
    if (!data) return { cashiers: [], managers: [], items: [], payMethods: [], opTypes: [] };
    return {
      cashiers:   [...new Set(data.ops.map(o => o.cashier).filter(Boolean))].sort(),
      managers:   [...new Set(data.ops.map(o => o.manager).filter(Boolean))].sort(),
      items:      [...new Set(data.ops.map(o => o.item_type).filter(Boolean))].sort(),
      payMethods: [...new Set(data.ops.map(o => o.payment_type).filter(Boolean))].sort(),
      opTypes:    [...new Set(data.ops.map(o => o.op_type).filter(Boolean))].sort(),
    };
  }, [data]);

  function exportXLSX() {
    if (!data) return;
    const wb = XLSX.utils.book_new();
    const t = filteredTotals;
    const fmtN = (n: number) => Math.round(n);
    const s1 = [
      ['Период', `${data.from} — ${data.to}`],
      [],
      ['Продажи наличными', fmtN(t.cash_sale)],
      ['Продажи по карте', fmtN(t.card_sale)],
      ['Итого продаж', fmtN(t.cash_sale + t.card_sale)],
      ['Возвраты', fmtN(t.cash_refund + t.card_refund)],
      ['Чистые продажи', fmtN(t.cash_sale + t.card_sale - t.cash_refund - t.card_refund)],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s1), 'Итоги');
    const ops = [['Время', 'Тип', 'Клиент', 'Менеджер', 'Кассир', 'Товар', 'Сумма', 'Оплата'],
      ...filteredOps.map(o => [
        new Date(o.pay_ts).toLocaleString('ru', { timeZone: 'Asia/Yekaterinburg' }),
        o.is_refund ? 'Возврат' : 'Продажа',
        o.client, o.manager, o.cashier, o.item_type,
        o.is_refund ? -o.amount : o.amount, o.payment_type,
      ])];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ops), 'Операции');
    XLSX.writeFile(wb, `sales-${data.from}-${data.to}.xlsx`);
  }

  const fmt = (n: number) => Math.round(n).toLocaleString('ru');

  function ChipRow({ label, values, active, onToggle }: { label: string; values: string[]; active: Set<string>; onToggle: (v: string) => void }) {
    if (values.length === 0) return null;
    return (
      <div style={{ marginBottom: 8 }}>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>{label}</div>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {values.map(v => (
            <button key={v} style={{ ...s.chip, ...(active.has(v) ? s.chipActive : {}) }} onClick={() => onToggle(v)}>{v}</button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div style={s.section}>
      <div style={s.filterRow}>
        {(['today','week','month'] as const).map(p => (
          <button key={p} style={s.csvBtn} onClick={() => setPreset(p)}>
            {{ today: 'Сегодня', week: 'Неделя', month: 'Месяц' }[p]}
          </button>
        ))}
        <input type="date" style={s.dateInp} value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" style={s.dateInp} value={to} onChange={e => setTo(e.target.value)} />
        <button style={s.loadBtn} onClick={load} disabled={loading}>{loading ? '...' : 'Загрузить'}</button>
        <button style={{ ...s.csvBtn, background: 'var(--primary)', color: 'var(--surface)', border: 'none' }}
          onClick={syncFB} disabled={syncing}>{syncing ? '...' : '↺ Обновить FB'}</button>
        {data && <button style={s.csvBtn} onClick={exportXLSX}>Excel</button>}
      </div>
      {syncMsg && <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>{syncMsg}</div>}

      {!data && !loading && <div style={s.empty}>Выберите период и нажмите «Загрузить»</div>}
      {loading && <div style={s.empty}>Загрузка…</div>}

      {data && (
        <>
          {/* Filters */}
          <div style={{ background: 'var(--surface-2)', borderRadius: 10, padding: '10px 12px', marginBottom: 16, border: '1px solid var(--border)' }}>
            <ChipRow label="Кассир"    values={avail.cashiers}   active={filterCashier}   onToggle={v => toggleFilter(filterCashier,   v, setFilterCashier)} />
            <ChipRow label="Менеджер"  values={avail.managers}   active={filterManager}   onToggle={v => toggleFilter(filterManager,   v, setFilterManager)} />
            <ChipRow label="Товар"     values={avail.items}      active={filterItem}      onToggle={v => toggleFilter(filterItem,      v, setFilterItem)} />
            <ChipRow label="Оплата"    values={avail.payMethods} active={filterPayMethod} onToggle={v => toggleFilter(filterPayMethod, v, setFilterPayMethod)} />
            <ChipRow label="Тип"       values={avail.opTypes}    active={filterOpType}    onToggle={v => toggleFilter(filterOpType,    v, setFilterOpType)} />
            {(filterCashier.size + filterManager.size + filterItem.size + filterPayMethod.size + filterOpType.size) > 0 && (
              <button style={{ ...s.csvBtn, fontSize: 12, padding: '4px 10px', marginTop: 4 }}
                onClick={() => { setFilterCashier(new Set()); setFilterManager(new Set()); setFilterItem(new Set()); setFilterPayMethod(new Set()); setFilterOpType(new Set()); }}>
                Сбросить фильтры
              </button>
            )}
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
            {[
              { label: 'Продажи нал.', val: filteredTotals.cash_sale, color: 'var(--primary)' },
              { label: 'Продажи карта', val: filteredTotals.card_sale, color: 'var(--accent)' },
              { label: 'Возвраты', val: -(filteredTotals.cash_refund + filteredTotals.card_refund), color: 'var(--danger)' },
              { label: 'Итого чисто', val: filteredTotals.cash_sale + filteredTotals.card_sale - filteredTotals.cash_refund - filteredTotals.card_refund, color: 'var(--success)' },
              { label: 'Показано операций', val: filteredOps.length, color: 'var(--text-2)' },
            ].map(c => (
              <div key={c.label} style={{ background: 'var(--surface)', borderRadius: 10, padding: '10px 16px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', minWidth: 130 }}>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{c.label}</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: c.color }}>{typeof c.val === 'number' && c.label !== 'Показано операций' ? fmt(c.val) + ' ₸' : c.val}</div>
              </div>
            ))}
          </div>

          <div style={s.sectionTitle}>Операции ({filteredOps.length})</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr style={{ background: 'var(--surface-2)' }}>
                {['Время','Тип','Клиент','Менеджер','Кассир','Товар','Сумма','Оплата','Печать'].map(h => (
                  <th key={h} style={{ padding: '6px 8px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)' }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {filteredOps.map(op => (
                  <tr key={op.id} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '5px 8px' }}>{new Date(op.pay_ts).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' })}</td>
                    <td style={{ padding: '5px 8px', color: op.is_refund ? 'var(--danger)' : 'var(--success)' }}>{op.is_refund ? 'Возврат' : 'Продажа'}</td>
                    <td style={{ padding: '5px 8px' }}>{op.client || '—'}</td>
                    <td style={{ padding: '5px 8px' }}>{op.manager}</td>
                    <td style={{ padding: '5px 8px' }}>
                      {op.cashier}
                      {!op.is_refund && (
                        <button title="Сменить кассира" aria-label="Сменить кассира" onClick={() => openCshEdit(op)}
                          style={{ marginLeft: 6, fontSize: 11, padding: '1px 6px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', color: 'var(--text-2)' }}>
                          ✎
                        </button>
                      )}
                    </td>
                    <td style={{ padding: '5px 8px' }}>{op.item_type}</td>
                    <td style={{ padding: '5px 8px', fontWeight: 600 }}>{op.is_refund ? '-' : ''}{fmt(op.amount)}</td>
                    <td style={{ padding: '5px 8px' }}>{op.payment_type}</td>
                    <td style={{ padding: '5px 8px' }}>
                      {!op.is_refund && op.sale_id && (
                        <button onClick={() => printDoc(`/kviz/api/docs/render/receipt?sale_id=${op.sale_id}`)}
                          style={{ fontSize: 11, padding: '2px 6px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', marginRight: 4 }}>
                          Квитанция
                        </button>
                      )}
                      {!op.is_refund && op.has_plan && op.sale_id && op.client_id && (
                        <button onClick={() => { const code = (op.pay_mode === 'prepay' || op.pay_mode === 'installment') ? 'contract_partial' : 'contract'; printDoc(`/kviz/api/docs/render/${code}?sale_id=${op.sale_id}&client_id=${op.client_id}`); }}
                          style={{ fontSize: 11, padding: '2px 6px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' }}>
                          Договор
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <iframe ref={salesPrintRef} style={{ display: 'none' }} title="sales-print" />
          </div>
        </>
      )}
      {cshEdit && (
        <Modal title="Сменить кассира" onClose={() => setCshEdit(null)}
          actions={<>
            <button onClick={() => setCshEdit(null)} style={{ padding: '8px 14px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', color: 'var(--text)' }}>Отмена</button>
            <button onClick={saveCsh} disabled={cshSaving || !cshPick || cshPick === cshEdit.cashier}
              style={{ padding: '8px 14px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, cursor: 'pointer', opacity: cshSaving ? 0.6 : 1 }}>
              {cshSaving ? 'Сохраняю…' : 'Сохранить'}
            </button>
          </>}>
          <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>
            Продажа {fmt(cshEdit.amount)} ₸ · {new Date(cshEdit.pay_ts).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' })}.
            Используйте, если продажу провели под чужой учёткой Fitbase. Синк Fitbase правку не затрёт.
          </div>
          <select value={cshPick} onChange={e => setCshPick(e.target.value)}
            style={{ width: '100%', padding: '8px 10px', fontSize: 16, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}>
            {!cshNames.includes(cshEdit.cashier) && <option value={cshEdit.cashier}>{cshEdit.cashier}</option>}
            {cshNames.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </Modal>
      )}
    </div>
  );
}

// ── Settings section ──────────────────────────────────────────────────────────

async function safePost(url: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const r = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data: Record<string, unknown> = {};
  try { data = await r.json(); } catch {
    data = { error: r.status === 413 ? 'Файл слишком большой' : `HTTP ${r.status}` };
  }
  return { ok: r.ok, data };
}

interface IbPreview { total: number; new: number; duplicates: number; linked: number; unlinked: number; unlinked_ids: string[] }
interface IbImportResult { added: number; skipped: number; without_client: number }
interface IbTest { id: string; inbody_id: string; tested_at: string; phone: string | null; phone_digits: string | null; gender: string | null; weight: number | null; bfm: number | null; smm: number | null }

function SettingsSection() {
  type ParsedRows = ReturnType<typeof parseLookinBodyCSV>;
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows]         = useState<ParsedRows | null>(null);
  const [preview, setPreview]   = useState<IbPreview | null>(null);
  const [result, setResult]     = useState<IbImportResult | null>(null);
  const [recalc, setRecalc]     = useState<{ updated: number } | null>(null);
  const [unlinked, setUnlinked] = useState<IbTest[] | null>(null);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    e.target.value = '';
    setLoading(true); setError(''); setPreview(null); setResult(null); setRows(null);
    try {
      const parsed = parseLookinBodyCSV(await file.text());
      if (!parsed.length) { setError('CSV не распарсился — 0 строк.'); setLoading(false); return; }
      setRows(parsed);
      const { ok, data } = await safePost('/kviz/api/inbody/csv-preview', { rows: parsed.map(r => ({ inbody_id: r.inbody_id, tested_at: r.tested_at, phone: r.phone })) });
      if (!ok) { setError(String(data.error || 'Ошибка предпросмотра')); return; }
      setPreview(data as unknown as IbPreview);
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  async function doImport() {
    if (!rows) return;
    setLoading(true); setError('');
    try {
      let added = 0, skipped = 0, without_client = 0;
      for (let i = 0; i < rows.length; i += 50) {
        const { ok, data } = await safePost('/kviz/api/inbody/csv-import', { rows: rows.slice(i, i + 50) });
        if (!ok) { setError(String(data.error || 'Ошибка импорта')); return; }
        added         += Number(data.added ?? 0);
        skipped       += Number(data.skipped ?? 0);
        without_client += Number(data.without_client ?? 0);
      }
      setResult({ added, skipped, without_client });
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  async function doRecalculate() {
    setLoading(true); setError(''); setRecalc(null);
    try {
      const { ok, data } = await safePost('/kviz/api/inbody/recalculate', {});
      if (!ok) { setError(String(data.error || 'Ошибка пересчёта')); return; }
      setRecalc({ updated: Number(data.updated ?? 0) });
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  async function loadUnlinked() {
    setLoading(true); setError('');
    try {
      const r = await fetch('/kviz/api/inbody/unlinked-tests', { credentials: 'include' });
      setUnlinked(r.ok ? await r.json() : []);
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  const SS: Record<string, React.CSSProperties> = {
    block:  { background: 'var(--surface)', borderRadius: 12, padding: '16px 20px', marginBottom: 16, boxShadow: '0 1px 4px rgba(0,0,0,0.06)' },
    title:  { fontWeight: 700, fontSize: 15, marginBottom: 12, color: 'var(--text)' },
    btn:    { padding: '10px 20px', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit', border: 'none', opacity: loading ? 0.7 : 1, width: '100%', marginBottom: 8 },
    tblKey: { padding: '4px 0', color: 'var(--text-2)', fontSize: 13 },
    tblVal: { padding: '4px 0', fontWeight: 700, fontSize: 13 },
  };

  return (
    <div style={{ ...s.section, maxWidth: 560 }}>
      {error && <div style={{ ...s.errBox, marginBottom: 16 }}>{error}</div>}

      {/* Import CSV */}
      <div style={SS.block}>
        <div style={SS.title}>Импорт InBody CSV</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
          Загрузите <b>inbody270_data.csv</b> из LookinBody Web. Файл читается только в браузере.
        </div>
        <button style={{ ...SS.btn, background: 'var(--primary)', color: 'var(--surface)' }} onClick={() => fileRef.current?.click()} disabled={loading}>
          {loading && !preview && !result ? 'Обработка…' : 'Выбрать файл CSV…'}
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={handleFile} />

        {preview && !result && (
          <div style={{ marginTop: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {[
                  ['Всего строк', preview.total, 'var(--text)'],
                  ['Новых', preview.new, 'var(--success)'],
                  ['Дублей', preview.duplicates, 'var(--text-3)'],
                  ['С клиентом', preview.linked, 'var(--info)'],
                  ['Без клиента', preview.unlinked, preview.unlinked > 0 ? 'var(--warning)' : 'var(--text-3)'],
                ].map(([label, val, color]) => (
                  <tr key={String(label)}>
                    <td style={SS.tblKey}>{label}</td>
                    <td style={{ ...SS.tblVal, color: String(color) }}>{val}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.unlinked_ids.length > 0 && (
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 8 }}>
                Без клиента (ID): {preview.unlinked_ids.join(', ')}{preview.unlinked_ids.length === 20 ? ' …' : ''}
              </div>
            )}
            {preview.new > 0 ? (
              <button style={{ ...SS.btn, background: 'var(--accent)', color: 'var(--surface)', marginTop: 12 }} onClick={doImport} disabled={loading}>
                {loading ? 'Импорт…' : `Импортировать ${preview.new} новых`}
              </button>
            ) : (
              <div style={{ marginTop: 10, fontSize: 14, color: 'var(--success)' }}>Все строки уже в базе</div>
            )}
          </div>
        )}

        {result && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '12px 16px', marginTop: 12 }}>
            <div style={{ fontWeight: 700, color: 'var(--success)', marginBottom: 8 }}>✓ Импорт завершён</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {[
                  ['Добавлено', result.added, 'var(--success)'],
                  ['Пропущено', result.skipped, 'var(--text-3)'],
                  ['Без клиента', result.without_client, result.without_client > 0 ? 'var(--warning)' : 'var(--text-3)'],
                ].map(([l, v, c]) => (
                  <tr key={String(l)}><td style={SS.tblKey}>{l}</td><td style={{ ...SS.tblVal, color: String(c) }}>{v}</td></tr>
                ))}
              </tbody>
            </table>
            <button style={{ ...SS.btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', marginTop: 12 }}
              onClick={() => { setRows(null); setPreview(null); setResult(null); }}>
              Загрузить ещё
            </button>
          </div>
        )}
      </div>

      {/* Recalculate */}
      <div style={SS.block}>
        <div style={SS.title}>Пересчёт InBody</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
          Пересчитывает числовые поля из сохранённого raw CSV для всех тестов.
        </div>
        <button style={{ ...SS.btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' }} onClick={doRecalculate} disabled={loading}>
          Пересчитать InBody (исправить CSV)
        </button>
        {recalc && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 8, padding: '8px 14px', fontSize: 14, color: 'var(--success)' }}>
            ✓ Пересчитано тестов: <b>{recalc.updated}</b>
          </div>
        )}
      </div>

      {/* Unlinked tests */}
      <div style={SS.block}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={SS.title}>InBody без клиента</div>
          <button style={{ padding: '6px 14px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}
            onClick={loadUnlinked} disabled={loading}>
            {unlinked === null ? 'Загрузить' : '↺ Обновить'}
          </button>
        </div>
        {unlinked === null && <div style={s.empty}>Нажмите «Загрузить» для просмотра непривязанных тестов</div>}
        {unlinked !== null && unlinked.length === 0 && <div style={s.empty}>Все тесты привязаны к клиентам</div>}
        {unlinked !== null && unlinked.length > 0 && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>
              Тесты InBody без соответствующего клиента в базе. Привязать можно из карточки клиента.
            </div>
            {unlinked.map(t => (
              <div key={t.id} style={{ padding: '7px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                <span style={{ fontWeight: 600, color: 'var(--accent)' }}>{t.inbody_id}</span>
                <span style={{ color: 'var(--text-2)', marginLeft: 10 }}>{t.tested_at?.slice(0, 10) ?? '—'}</span>
                {t.phone && <span style={{ color: 'var(--text-2)', marginLeft: 10 }}>{t.phone}</span>}
                {t.weight != null && <span style={{ color: 'var(--text-3)', marginLeft: 10 }}>{t.weight} кг</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Measures section ──────────────────────────────────────────────────────────

interface MeasureRow {
  id: string; client_id: string; measure_no: number; measured_at: string;
  weight: number | null; total_cm: number; consultant: string;
  body_clients: { name: string; phone: string | null };
  studio_result?: { cm_lost: number; kg_lost: number } | null;
  [key: string]: unknown;
}

type ReportPeriod = 'all' | 'this-month' | 'last-month' | 'custom';

function periodDates(p: ReportPeriod, customFrom: string, customTo: string): { from?: string; to?: string } {
  if (p === 'all') return {};
  if (p === 'this-month') return { from: monthStart, to: today };
  if (p === 'last-month') {
    const now = new Date();
    const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lme = new Date(now.getFullYear(), now.getMonth(), 0);
    return { from: lm.toISOString().slice(0, 10), to: lme.toISOString().slice(0, 10) };
  }
  return { from: customFrom, to: customTo };
}

function PeriodFilter({ period, setPeriod, customFrom, setCustomFrom, customTo, setCustomTo }: {
  period: ReportPeriod; setPeriod: (p: ReportPeriod) => void;
  customFrom: string; setCustomFrom: (v: string) => void;
  customTo: string; setCustomTo: (v: string) => void;
}) {
  const opts: { value: ReportPeriod; label: string }[] = [
    { value: 'all', label: 'Всё время' },
    { value: 'this-month', label: 'Этот месяц' },
    { value: 'last-month', label: 'Прошлый месяц' },
    { value: 'custom', label: 'Свой период' },
  ];
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <select value={period} onChange={e => setPeriod(e.target.value as ReportPeriod)}
        style={{ ...s.dateInp, width: 'auto' }}>
        {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {period === 'custom' && (
        <>
          <input type="date" style={s.dateInp} value={customFrom} onChange={e => setCustomFrom(e.target.value)} />
          <span style={{ color: 'var(--text-2)' }}>—</span>
          <input type="date" style={s.dateInp} value={customTo} onChange={e => setCustomTo(e.target.value)} />
        </>
      )}
    </div>
  );
}

function MeasuresSection() {
  const navigate = useNavigate();
  const [rows, setRows]         = useState<MeasureRow[]>([]);
  const [loading, setLoading]   = useState(true);
  const [period, setPeriod]     = useState<ReportPeriod>('all');
  const [customFrom, setCustomFrom] = useState(monthStart);
  const [customTo, setCustomTo]     = useState(today);
  const [clientQ, setClientQ]   = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { from, to } = periodDates(period, customFrom, customTo);
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      const r = await fetch(`/kviz/api/measure/measurements?${params}`, { credentials: 'include' });
      setRows(r.ok ? await r.json() : []);
    } catch {} finally { setLoading(false); }
  }, [period, customFrom, customTo]);

  useEffect(() => { load(); }, [load]);

  // Group by client
  const clients = useMemo(() => {
    const map = new Map<string, { clientId: string; name: string; phone: string | null; count: number; lastDate: string; totalCm: number; cmLost?: number }>();
    for (const r of rows) {
      const key = r.client_id;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          clientId: key,
          name: r.body_clients?.name ?? '—',
          phone: r.body_clients?.phone ?? null,
          count: 1,
          lastDate: r.measured_at,
          totalCm: r.total_cm,
          cmLost: r.studio_result?.cm_lost,
        });
      } else {
        existing.count++;
        if (r.measured_at > existing.lastDate) {
          existing.lastDate = r.measured_at;
          existing.totalCm = r.total_cm;
        }
        if (r.studio_result?.cm_lost) existing.cmLost = r.studio_result.cm_lost;
      }
    }
    return [...map.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate));
  }, [rows]);

  const filtered = clients.filter(c => {
    if (!clientQ) return true;
    const q = clientQ.toLowerCase();
    return c.name.toLowerCase().includes(q) || (c.phone || '').includes(q);
  });

  return (
    <div style={s.section}>
      <div style={{ ...s.filterRow, flexWrap: 'wrap', gap: 8 }}>
        <PeriodFilter period={period} setPeriod={setPeriod} customFrom={customFrom} setCustomFrom={setCustomFrom} customTo={customTo} setCustomTo={setCustomTo} />
        <input style={{ ...s.dateInp, width: 160 }} placeholder="Поиск клиента…" value={clientQ} onChange={e => setClientQ(e.target.value)} />
      </div>
      {loading && <div style={s.empty}>Загрузка…</div>}
      {!loading && clients.length === 0 && <div style={s.empty}>Пока нет замеров</div>}
      {!loading && filtered.map(c => (
        <button key={c.clientId} style={{ ...s.colItem, width: '100%', borderRadius: 10, marginBottom: 6, background: 'var(--surface)', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          onClick={() => navigate(`/reports/client/${c.clientId}`, { state: { fromReports: true } })}>
          <div style={{ textAlign: 'left' }}>
            <div style={s.rowTitle}>{c.name}</div>
            <div style={s.rowMeta}>{c.phone ?? ''}{c.phone ? ' · ' : ''}{c.count} замер{c.count === 1 ? '' : c.count < 5 ? 'а' : 'ов'} · последний {new Date(c.lastDate).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })}</div>
          </div>
          {c.cmLost != null && c.cmLost > 0 && <div style={{ color: 'var(--primary)', fontWeight: 700, fontSize: 15, flexShrink: 0 }}>−{c.cmLost.toFixed(1)} см</div>}
        </button>
      ))}
    </div>
  );
}

// ── Client detail panel ────────────────────────────────────────────────────────

interface ClientMeasurement {
  id: string; measure_no: number; measured_at: string;
  weight: number | null; total_cm: number;
  neck?: number | null; chest?: number | null; waist?: number | null; belly?: number | null;
  glutes?: number | null; arm_l?: number | null; arm_r?: number | null;
  thigh_l?: number | null; thigh_r?: number | null;
}
interface ClientResult { cm_lost: number; kg_lost: number; fat_kg_lost: number | null; sent_by: string; sent_at: string }

function ClientDetailPanel({ clientId, name, onClose }: { clientId: string; name: string; onClose: () => void }) {
  const [measurements, setMeasurements] = useState<ClientMeasurement[]>([]);
  const [result, setResult]             = useState<ClientResult | null>(null);
  const [loading, setLoading]           = useState(true);

  useEffect(() => {
    Promise.all([
      fetch(`/kviz/api/measure/measurements?client_id=${clientId}`, { credentials: 'include' }).then(r => r.ok ? r.json() : []),
      fetch(`/kviz/api/measure/clients/${clientId}/results`, { credentials: 'include' }).then(r => r.ok ? r.json() : null).catch(() => null),
    ]).then(([ms, res]) => {
      setMeasurements((ms as ClientMeasurement[]).sort((a: ClientMeasurement, b: ClientMeasurement) => a.measured_at.localeCompare(b.measured_at)));
      if (Array.isArray(res) && res.length > 0) setResult(res[0]);
      else if (res && !Array.isArray(res)) setResult(res);
    }).finally(() => setLoading(false));
  }, [clientId]);

  const first = measurements[0];
  const last  = measurements[measurements.length - 1];
  const cmDelta = first && last ? last.total_cm - first.total_cm : null;
  const kgDelta = first?.weight != null && last?.weight != null ? last.weight - first.weight : null;

  return (
    <div style={s.section}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <button style={s.backBtn} onClick={onClose}>← Назад</button>
        <span style={s.title}>{name}</span>
      </div>

      {loading && <div style={s.empty}>Загрузка...</div>}

      {!loading && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {/* Measurements table */}
          <div style={{ flex: '2 1 320px', overflowX: 'auto' }}>
            <div style={s.sectionTitle}>Замеры ({measurements.length})</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr style={{ background: 'var(--surface-2)' }}>
                {['№','Дата','Вес','Сумма см','Талия','Живот','Ягодицы'].map(h => (
                  <th key={h} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {measurements.map(m => (
                  <tr key={m.id} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '5px 8px' }}>{m.measure_no}</td>
                    <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{new Date(m.measured_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })}</td>
                    <td style={{ padding: '5px 8px' }}>{m.weight != null ? `${m.weight} кг` : '—'}</td>
                    <td style={{ padding: '5px 8px', fontWeight: 600 }}>{m.total_cm} см</td>
                    <td style={{ padding: '5px 8px' }}>{m.waist ?? '—'}</td>
                    <td style={{ padding: '5px 8px' }}>{m.belly ?? '—'}</td>
                    <td style={{ padding: '5px 8px' }}>{m.glutes ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {cmDelta != null && (
              <div style={{ marginTop: 10, fontSize: 13, color: 'var(--text-2)' }}>
                Изменение: <b style={{ color: cmDelta < 0 ? 'var(--primary)' : 'var(--warning)' }}>{cmDelta < 0 ? `−${Math.abs(cmDelta).toFixed(1)}` : `+${cmDelta.toFixed(1)}`} см</b>
                {kgDelta != null && <>, <b style={{ color: kgDelta < 0 ? 'var(--success)' : 'var(--warning)' }}>{kgDelta < 0 ? `−${Math.abs(kgDelta).toFixed(1)}` : `+${kgDelta.toFixed(1)}`} кг</b></>}
              </div>
            )}
          </div>

          {/* Result summary */}
          <div style={{ flex: '1 1 200px' }}>
            <div style={s.sectionTitle}>Результат студии</div>
            {result ? (
              <div style={{ background: 'var(--surface)', borderRadius: 12, padding: '14px 16px', boxShadow: '0 1px 4px rgba(0,0,0,0.06)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[
                  { label: '−см', val: result.cm_lost > 0 ? `${result.cm_lost.toFixed(1)} см` : '—', color: 'var(--primary)' },
                  { label: '−кг', val: result.kg_lost > 0 ? `${result.kg_lost.toFixed(1)} кг` : '—', color: 'var(--accent)' },
                  { label: '−жир кг', val: result.fat_kg_lost != null && result.fat_kg_lost > 0 ? `${result.fat_kg_lost.toFixed(1)} кг` : '—', color: 'var(--success)' },
                ].map(({ label, val, color }) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{label}</span>
                    <span style={{ fontSize: 20, fontWeight: 800, color }}>{val}</span>
                  </div>
                ))}
                <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                  {result.sent_by} · {new Date(result.sent_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })}
                </div>
              </div>
            ) : (
              <div style={s.empty}>Результат ещё не отправлен на ТВ</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── InBody section ────────────────────────────────────────────────────────────

interface IbRow {
  phone_digits: string; client_id: string | null; crm_client_id: string | null; name: string; phone: string | null;
  count: number; first_date: string; last_date: string;
  weight_delta: number | null; bfm_delta: number | null; smm_delta: number | null;
  score_first: number | null; score_last: number | null;
}

function InBodySection() {
  const navigate = useNavigate();
  const [rows, setRows]     = useState<IbRow[]>([]);
  const [totals, setTotals] = useState<{ tests: number; clients: number; bfm_lost: number; smm_gained: number } | null>(null);

  async function handleRowClick(r: IbRow) {
    if (r.client_id) {
      navigate(`/reports/client/${r.client_id}`, { state: { fromReports: true } });
    } else if (r.crm_client_id) {
      try {
        const res = await fetch('/kviz/api/measure/clients', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ crm_client_id: r.crm_client_id }),
        }).then(x => x.json());
        if (res.id) navigate(`/reports/client/${res.id}`, { state: { fromReports: true } });
      } catch {}
    }
  }
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [period, setPeriod]  = useState<ReportPeriod>('all');
  const [customFrom, setCustomFrom] = useState(monthStart);
  const [customTo, setCustomTo]     = useState(today);
  const [q, setQ]           = useState('');

  const load = useCallback(async () => {
    setLoading(true); setFetchError(null);
    try {
      const { from, to } = periodDates(period, customFrom, customTo);
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      const r = await fetch(`/kviz/api/reports/inbody?${params}`, { credentials: 'include' });
      if (r.status === 403) { setFetchError('Нет доступа'); return; }
      if (!r.ok) { setFetchError('Ошибка загрузки'); return; }
      const d = await r.json();
      setRows(d.rows ?? []); setTotals(d.totals ?? null);
    } catch { setFetchError('Ошибка загрузки'); } finally { setLoading(false); }
  }, [period, customFrom, customTo]);

  useEffect(() => { load(); }, [load]);

  const filtered = rows.filter(r => {
    if (!q) return true;
    return r.name.toLowerCase().includes(q.toLowerCase()) || (r.phone || '').includes(q);
  });

  function fmtDelta(v: number | null, inverted = false) {
    if (v == null) return '—';
    const good = inverted ? v < 0 : v > 0;
    const color = good ? 'var(--success)' : v === 0 ? 'var(--text-3)' : 'var(--warning)';
    return <span style={{ color, fontWeight: 700 }}>{v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)}</span>;
  }

  return (
    <div style={s.section}>
      <div style={{ ...s.filterRow, flexWrap: 'wrap', gap: 8 }}>
        <PeriodFilter period={period} setPeriod={setPeriod} customFrom={customFrom} setCustomFrom={setCustomFrom} customTo={customTo} setCustomTo={setCustomTo} />
        <input style={{ ...s.dateInp, width: 160 }} placeholder="Поиск…" value={q} onChange={e => setQ(e.target.value)} />
      </div>

      {loading && <div style={s.empty}>Загрузка…</div>}
      {!loading && fetchError && <div style={s.empty}>{fetchError}</div>}
      {!loading && !fetchError && rows.length === 0 && <div style={s.empty}>Пока нет тестов InBody</div>}

      {totals && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
          {[
            { label: 'Тестов', val: totals.tests, color: 'var(--text-2)' },
            { label: 'Клиентов', val: totals.clients, color: 'var(--accent)' },
            { label: 'Жира потеряно', val: `${totals.bfm_lost.toFixed(1)} кг`, color: 'var(--success)' },
            { label: 'Мышц набрано', val: `${totals.smm_gained.toFixed(1)} кг`, color: 'var(--primary)' },
          ].map(c => (
            <div key={c.label} style={{ background: 'var(--surface)', borderRadius: 10, padding: '8px 14px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', minWidth: 110 }}>
              <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{c.label}</div>
              <div style={{ fontSize: 17, fontWeight: 700, color: c.color }}>{c.val}</div>
            </div>
          ))}
        </div>
      )}

      {filtered.length > 0 && !loading && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr style={{ background: 'var(--surface-2)' }}>
              {['Клиент','Тестов','1й тест','Посл.','Δ вес','Δ жир','Δ мышцы','Балл'].map(h => (
                <th key={h} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {filtered.map(r => (
                <tr key={r.phone_digits} onClick={() => handleRowClick(r)}
                  style={{ borderBottom: '1px solid var(--border)', cursor: (r.client_id || r.crm_client_id) ? 'pointer' : 'default' }}>
                  <td style={{ padding: '5px 8px' }}>
                    <div style={{ fontWeight: 600, color: (r.client_id || r.crm_client_id) ? 'var(--accent)' : 'var(--text)' }}>{r.name}</div>
                    {r.phone && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{r.phone}</div>}
                    {!r.client_id && !r.crm_client_id && <div style={{ fontSize: 10, color: 'var(--warning)' }}>не найден в базе</div>}
                  </td>
                  <td style={{ padding: '5px 8px', fontWeight: 700 }}>{r.count}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{r.first_date}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{r.last_date}</td>
                  <td style={{ padding: '5px 8px' }}>{fmtDelta(r.weight_delta, true)}</td>
                  <td style={{ padding: '5px 8px' }}>{fmtDelta(r.bfm_delta, true)}</td>
                  <td style={{ padding: '5px 8px' }}>{fmtDelta(r.smm_delta, false)}</td>
                  <td style={{ padding: '5px 8px' }}>
                    {r.score_first != null && r.score_last != null
                      ? <span>{r.score_first} → <b style={{ color: r.score_last > r.score_first ? 'var(--success)' : 'var(--warning)' }}>{r.score_last}</b></span>
                      : r.score_last ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Helpers for edit modal ────────────────────────────────────────────────────

// ── Funnel sections (Факт дня / Дневной такт) ─────────────────────────────────

const todayStr = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
const weekAgoStr = new Date(Date.now() + 5 * 3600_000 - 7 * 86400_000).toISOString().slice(0, 10);
const monthAgoStr = new Date(Date.now() + 5 * 3600_000 - 30 * 86400_000).toISOString().slice(0, 10);

interface DrillItem { name?: string | null; source?: string | null; manager?: string | null; date?: string | null; amount?: number | null; resource?: string | null; item?: string | null }
interface AliveItem { name: string|null; funnel: string|null; stage: string|null; manager: string|null }
interface FunnelStep { count: number; pct?: number; amount?: number; net_amount?: number; refund_count?: number; refund_amount?: number; test_count?: number; test_amount?: number; trial_sold_count?: number; alive_count?: number; alive_items?: AliveItem[]; items: DrillItem[]; refund_items?: DrillItem[]; test_items?: DrillItem[] }
interface FdTotalNet { amount: number; sales_amount: number; refund_amount: number; test_count: number; test_amount: number }

function DrillModal({ title, items, onClose }: { title: string; items: DrillItem[]; onClose: () => void }) {
  return (
    <div style={s.overlay} onClick={onClose}>
      <div style={{ ...s.modal, maxHeight: '80vh', overflow: 'auto' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>{title} ({items.length})</h3>
          <button style={s.cancelBtn} onClick={onClose}>✕</button>
        </div>
        {items.length === 0 && <div style={s.empty}>Нет данных</div>}
        {items.map((it, i) => (
          <div key={i} style={{ padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
            <div style={{ fontWeight: 600 }}>{it.name ?? '—'}</div>
            <div style={{ color: 'var(--text-2)', marginTop: 2 }}>
              {[it.item, it.source, it.resource, it.manager, it.date, it.amount != null ? Math.round(it.amount).toLocaleString('ru') + ' ₸' : null].filter(Boolean).join(' · ')}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SalesDrillModal({ title, step, onClose }: { title: string; step: FunnelStep; onClose: () => void }) {
  const [tab, setTab] = useState<0|1|2>(0);
  const fmt = (n: number) => Math.round(n).toLocaleString('ru');
  const cols = [
    { label: 'Покупки', items: step.items, count: step.count, amount: step.amount ?? 0, color: 'var(--accent)' },
    { label: 'Чистые возвраты', items: step.refund_items ?? [], count: step.refund_count ?? 0, amount: step.refund_amount ?? 0, color: 'var(--danger)' },
    { label: 'Тест', items: step.test_items ?? [], count: step.test_count ?? 0, amount: step.test_amount ?? 0, color: 'var(--warning)' },
  ];
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 480;
  const items = cols[tab].items;
  return (
    <div style={s.overlay} onClick={onClose}>
      <div style={{ ...s.modal, maxHeight: '85vh', overflow: 'auto', minWidth: 320 }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>{title}</h3>
          <button style={s.cancelBtn} onClick={onClose}>✕</button>
        </div>
        {isNarrow ? (
          <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
            {cols.map((c, i) => (
              <button key={i} onClick={() => setTab(i as 0|1|2)}
                style={{ ...s.chip, ...(tab === i ? s.chipActive : {}), flex: 1, fontSize: 11 }}>
                {c.label} ({c.count})
              </button>
            ))}
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
            {cols.map((c, i) => (
              <div key={i} style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '8px 10px', borderTop: `3px solid ${c.color}` }}>
                <div style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>{c.label}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: c.color }}>{c.count}</div>
                <div style={{ fontSize: 11, color: 'var(--text)' }}>{fmt(c.amount)} ₸</div>
              </div>
            ))}
          </div>
        )}
        {!isNarrow && (
          <div style={{ fontSize: 12, color: 'var(--text)', marginBottom: 10, padding: '6px 10px', background: 'var(--success-soft)', borderRadius: 6 }}>
            Итог: {fmt(step.amount ?? 0)} − {fmt(step.refund_amount ?? 0)} = <b>{fmt((step.amount ?? 0) - (step.refund_amount ?? 0))} ₸</b>
          </div>
        )}
        <div style={{ display: 'flex', gap: 4, marginBottom: 8, flexWrap: 'wrap' }}>
          {cols.map((c, i) => (
            <button key={i} onClick={() => setTab(i as 0|1|2)}
              style={{ ...s.chip, ...(tab === i ? s.chipActive : {}), fontSize: 11 }}>
              {c.label} ({c.count})
            </button>
          ))}
        </div>
        {items.length === 0 && <div style={s.empty}>Нет данных</div>}
        {items.map((it, i) => (
          <div key={i} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
            <div style={{ fontWeight: 600 }}>{it.name ?? '—'}</div>
            <div style={{ color: 'var(--text-2)', marginTop: 1 }}>
              {[it.item, it.date, it.amount != null ? fmt(it.amount) + ' ₸' : null].filter(Boolean).join(' · ')}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function FunnelView({ steps }: { steps: Array<{ label: string; step: FunnelStep }> }) {
  const [drill, setDrill] = useState<{ label: string; items: DrillItem[] } | null>(null);
  const fmt = (n: number) => Math.round(n).toLocaleString('ru');
  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
        {steps.map(({ label, step }, i) => {
          const pct = step.pct != null ? step.pct : (i === 0 ? 100 : steps[i - 1].step.count > 0 ? Math.round(100 * step.count / steps[i - 1].step.count) : 0);
          return (
            <button key={label} onClick={() => setDrill({ label, items: step.items })}
              style={{ flex: '1 1 130px', minWidth: 120, background: 'var(--surface)', border: '1.5px solid var(--input-border)', borderRadius: 12, padding: '12px 14px', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 4 }}>{i + 1}. {label}</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--primary)' }}>{step.count}</div>
              {step.amount != null && <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>{fmt(step.amount)} ₸</div>}
              {step.trial_sold_count != null && <div style={{ fontSize: 11, color: 'var(--text-2)' }}>Продано услуг: {step.trial_sold_count}</div>}
              <div style={{ fontSize: 12, color: i === 0 ? 'var(--text-3)' : pct >= 50 ? 'var(--success)' : pct >= 20 ? 'var(--warning)' : 'var(--danger)' }}>
                {i === 0 ? '100%' : `${pct}% от пред.`}
              </div>
            </button>
          );
        })}
      </div>
      {drill && <DrillModal title={drill.label} items={drill.items} onClose={() => setDrill(null)} />}
    </>
  );
}

function useFunnelFilters(availSources: string[]) {
  const [from, setFrom] = useState(todayStr);
  const [to, setTo]     = useState(todayStr);
  const [sources, setSources] = useState<string[]>([]);
  const [manager, setManager] = useState('');

  const QUICK = [
    { label: 'Все', fn: () => setSources([]) },
    { label: 'TikTok', fn: () => setSources(availSources.filter(s => /tiktok/i.test(s))) },
    { label: 'Instagram', fn: () => setSources(availSources.filter(s => /insta/i.test(s))) },
    { label: 'Блогеры', fn: () => setSources(availSources.filter(s => /блог|blogger|блогер/i.test(s))) },
  ];

  const filterBar = (
    <div style={{ ...s.filterRow, flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
      <button style={{ ...s.chip, ...(from === todayStr && to === todayStr ? s.chipActive : {}) }} onClick={() => { setFrom(todayStr); setTo(todayStr); }}>Сегодня</button>
      <button style={{ ...s.chip, ...(from === weekAgoStr && to === todayStr ? s.chipActive : {}) }} onClick={() => { setFrom(weekAgoStr); setTo(todayStr); }}>Неделя</button>
      <button style={{ ...s.chip, ...(from === monthAgoStr && to === todayStr ? s.chipActive : {}) }} onClick={() => { setFrom(monthAgoStr); setTo(todayStr); }}>Месяц</button>
      <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={s.dateInp} />
      <span style={{ color: 'var(--text-3)' }}>—</span>
      <input type="date" value={to} onChange={e => setTo(e.target.value)} style={s.dateInp} />
    </div>
  );

  const sourceBar = availSources.length > 0 ? (
    <div style={{ ...s.filterRow, flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
      {QUICK.map(q => (
        <button key={q.label} style={s.csvBtn} onClick={q.fn}>{q.label}</button>
      ))}
      {availSources.map(src => (
        <button key={src} onClick={() => setSources(v => v.includes(src) ? v.filter(x => x !== src) : [...v, src])}
          style={{ ...s.chip, ...(sources.includes(src) ? s.chipActive : {}) }}>
          {src}
        </button>
      ))}
    </div>
  ) : null;

  return { from, to, sources, manager, setManager, filterBar, sourceBar };
}

function useSyncButton() {
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (pollRef.current) clearTimeout(pollRef.current); }, []);

  async function doSync() {
    setSyncing(true); setSyncMsg('Запуск синхронизации…');
    try {
      await fetch('/kviz/api/metrics/sync', { method: 'POST', credentials: 'include' });
      const poll = async () => {
        const r = await fetch('/kviz/api/metrics/sync', { credentials: 'include' });
        const d = await r.json().catch(() => ({}));
        if (d.status === 'done') {
          const base = `Синхронизировано: лидов ${d.leads ?? '?'}, записей ${d.visits ?? '?'}, абонементов ${d.contracts ?? '?'}`;
          setSyncMsg(d.error ? `${base}. Ошибки: ${d.error}` : base);
          setSyncing(false);
        } else if (d.status === 'error') {
          setSyncMsg(d.error || 'Ошибка синхронизации');
          setSyncing(false);
        } else {
          pollRef.current = setTimeout(poll, 2000);
        }
      };
      pollRef.current = setTimeout(poll, 1500);
    } catch (e) { setSyncMsg(String(e)); setSyncing(false); }
  }

  return { syncing, syncMsg, doSync };
}

interface FdSrcRow { source: string; leads: number; in_work: number; alive_count: number; trial_booked: number; visited: number; trial_sold_count: number; sales_count: number; new_count: number; renewal_count: number; sales_amount: number; new_amount: number; renewal_amount: number; refund_amount: number; net_amount: number; lead_to_buy_pct: number }
interface FdMgrRow { manager: string; leads: number; in_work: number; alive_count: number; trial_booked: number; visited: number; trial_sold_count: number; sales_count: number; new_count: number; renewal_count: number; sales_amount: number; new_amount: number; renewal_amount: number; refund_amount: number; net_amount: number; lead_to_buy_pct: number; items?: DrillItem[] }
interface FdCshRow { cashier: string; sales_count: number; sales_amount: number; refund_amount: number; net_amount: number; new_count: number; renewal_count: number; new_amount: number; renewal_amount: number }
interface PlanFactSeller { name: string; display_name: string; personal_plan: number; step_plan: number; plan_on_date: number; fact: number; new_amount: number; renewal_amount: number; new_count: number; renewal_count: number; pct_of_step: number; deviation: number; pct_of_month: number; forecast: number; forecast_pct: number; needed_per_day: number; status: string; steps: (number|null)[]; steps_running: (number|null)[] }
interface PlanFactDept { plan: number; step_plan: number; plan_on_date: number; fact: number; new_amount: number; renewal_amount: number; new_count: number; renewal_count: number; pct_of_step: number; deviation: number; pct_of_month: number; forecast: number; forecast_pct: number; needed_per_day: number; status: string; steps: (number|null)[]; steps_running: (number|null)[] }
interface PlanFactData { date: string; month: string; steps_done: number; total_steps: number; step_days: number; month_plan: number; dept_step_plan: number; personal_step_plan: number; working_days_month: number; working_days_elapsed: number; working_days_remaining: number; sellers: PlanFactSeller[]; dept: PlanFactDept; has_hidden_sellers: boolean; seller_plans: Record<string,number> }

const FD_STEP_ORDER = ['leads','in_work','trial_booked','visited','sales','renewals'] as const;
const FD_LABELS: Record<string, string> = {
  leads: 'Лиды', in_work: 'Квал', trial_booked: 'Записи на пробное',
  visited: 'Пришли', sales: 'Новые', renewals: 'Продления',
  same_day: 'Сразу несколько', returned: 'Вернулась', goods: 'Товары/услуги', total_net: 'Итог касса',
};
const CONV_STAGES_FROM = ['leads','in_work','trial_booked','visited'] as const;
const CONV_STAGES_TO   = ['in_work','trial_booked','visited','sales','renewals','total'] as const;
type ConvStageFrom = typeof CONV_STAGES_FROM[number];
type ConvStageTo   = typeof CONV_STAGES_TO[number];
type ConvStage = ConvStageFrom | ConvStageTo;
const CONV_LABELS_FROM: Record<ConvStageFrom, string> = { leads: 'Лиды', in_work: 'Квал', trial_booked: 'Записи', visited: 'Пришли' };
const CONV_LABELS_TO: Record<ConvStageTo, string> = { in_work: 'Квал', trial_booked: 'Записи', visited: 'Пришли', sales: 'Купили (новые)', renewals: 'Продления', total: 'Купили (всего)' };
const CONV_NORMS: Partial<Record<string, [number, number]>> = {
  'in_work→trial_booked': [60, 70],
  'trial_booked→visited': [85, 100],
  'visited→sales': [50, 80],
};

function CrossConvPanel({ data, totalNet }: { data: Record<string, FunnelStep>; totalNet: FdTotalNet | null }) {
  const [from, setFrom] = useState<ConvStageFrom>('trial_booked');
  const [to, setTo]     = useState<ConvStageTo>('visited');
  const fromCount = data[from]?.count ?? 0;
  const toCount   = to === 'total'
    ? new Set([...(data.sales?.items ?? []), ...(data.renewals?.items ?? []), ...(data.returned?.items ?? [])].map(i => i.name)).size
    : to === 'renewals' ? (data.renewals?.count ?? 0) : (data[to]?.count ?? 0);
  const pct  = fromCount > 0 ? Math.round(100 * toCount / fromCount) : 0;
  const norm = CONV_NORMS[`${from}→${to}`];
  const color = norm ? (pct >= norm[0] ? 'var(--success)' : 'var(--danger)') : 'var(--primary)';
  return (
    <div style={{ background: 'var(--surface)', borderRadius: 12, padding: '12px 16px', marginBottom: 14, boxShadow: '0 1px 4px rgba(0,0,0,0.06)', border: '1px solid var(--border)' }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Сквозная конверсия</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <select value={from} onChange={e => setFrom(e.target.value as ConvStageFrom)} style={{ ...s.dateInp, padding: '5px 8px', fontSize: 12 }}>
          {CONV_STAGES_FROM.map(st => <option key={st} value={st}>{CONV_LABELS_FROM[st]}</option>)}
        </select>
        <span style={{ color: 'var(--text-3)', fontWeight: 700 }}>→</span>
        <select value={to} onChange={e => setTo(e.target.value as ConvStageTo)} style={{ ...s.dateInp, padding: '5px 8px', fontSize: 12 }}>
          {CONV_STAGES_TO.map(st => <option key={st} value={st}>{CONV_LABELS_TO[st]}</option>)}
        </select>
        <div style={{ fontSize: 28, fontWeight: 800, color, marginLeft: 4 }}>{pct}%</div>
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{toCount} из {fromCount}</div>
        {norm && <div style={{ fontSize: 12, color: color, fontWeight: 600 }}>норма {norm[0]}–{norm[1]}%{pct >= norm[0] ? ' ✓' : ' ↓'}</div>}
      </div>
      <div style={{ height: 6, background: 'var(--surface-2)', borderRadius: 4, marginTop: 8, position: 'relative' }}>
        <div style={{ height: '100%', width: `${Math.min(pct, 100)}%`, background: color, borderRadius: 4, transition: 'width 0.3s' }} />
        {norm && <div style={{ position: 'absolute', left: `${norm[0]}%`, top: 0, bottom: 0, width: 2, background: 'var(--text-3)', borderRadius: 1 }} />}
      </div>
      {totalNet && totalNet.test_count > 0 && (
        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 6 }}>Тестов (куп. и сразу вернули): {totalNet.test_count} шт</div>
      )}
    </div>
  );
}

function CollapsibleTable({ title, storageKey, children }: { title: string; storageKey: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(storageKey) !== 'collapsed'; } catch { return true; }
  });
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try { localStorage.setItem(storageKey, next ? 'open' : 'collapsed'); } catch {}
  };
  return (
    <div style={{ marginTop: 14 }}>
      <button onClick={toggle} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '0 0 6px', fontFamily: 'inherit', fontSize: 13, fontWeight: 700, color: 'var(--text)', width: '100%', textAlign: 'left' }}>
        <span style={{ fontSize: 10, color: 'var(--text-3)' }}>{open ? '▾' : '▸'}</span>
        {title}
      </button>
      {open && children}
    </div>
  );
}

const CHART_TABS = ['Менеджеры', 'Источники', 'Где проседаем', 'Кассиры'] as const;
type ChartTab = typeof CHART_TABS[number];

function ChartsPanel({ byMgr, bySrc, byCsh, data }: { byMgr: FdMgrRow[]; bySrc: FdSrcRow[]; byCsh: FdCshRow[]; data: Record<string, FunnelStep> }) {
  const [tab, setTab] = useState<ChartTab>('Менеджеры');
  const fmtK = (v: number) => v >= 1000 ? Math.round(v / 1000) + 'к' : String(Math.round(v));

  const fmtAmt  = (v: number) => v ? Math.round(v).toLocaleString('ru') + ' ₸' : '';
  const fmtCnt  = (v: number) => v ? v + ' шт' : '';

  const mgrData = byMgr.slice(0, 8).map(r => ({
    name: r.manager.split(' ')[0] ?? r.manager,
    'Итог ₸': r.net_amount,
    'Новые': r.new_count,
    'Продл.': r.renewal_count,
  }));
  const srcData = bySrc.slice(0, 8).map(r => ({
    name: r.source.length > 18 ? r.source.slice(0, 18) + '…' : r.source,
    'Лидов': r.leads,
    'Продажи': r.sales_count,
  }));
  const funnelData = FD_STEP_ORDER.map(k => ({ name: FD_LABELS[k] ?? k, count: data[k]?.count ?? 0 }));
  const cshData = byCsh.slice(0, 8).map(r => ({
    name: r.cashier.split(' ')[0] ?? r.cashier,
    'Итог ₸': r.net_amount,
    'Новые': r.new_count,
    'Продл.': r.renewal_count,
  }));

  const dualBarChart = (chartData: typeof mgrData) => (
    <BarChart data={chartData} margin={{ top: 24, right: 36, left: 0, bottom: 20 }}>
      <CartesianGrid strokeDasharray="3 3" vertical={false} />
      <XAxis dataKey="name" tick={{ fontSize: 10 }} angle={-20} textAnchor="end" />
      <YAxis yAxisId="amt" orientation="left" tickFormatter={fmtK} tick={{ fontSize: 9 }} width={40} />
      <YAxis yAxisId="cnt" orientation="right" allowDecimals={false} tick={{ fontSize: 9 }} width={22} />
      <Tooltip formatter={(v: number, n: string) => n === 'Итог ₸' ? Math.round(v).toLocaleString('ru') + ' ₸' : v + ' шт'} />
      <Legend wrapperStyle={{ fontSize: 10 }} />
      <Bar dataKey="Итог ₸" fill="#1A1A1A" yAxisId="amt" radius={[2,2,0,0]}>
        <LabelList dataKey="Итог ₸" position="top" style={{ fontSize: 8, fill: '#555555' }} formatter={fmtAmt} />
      </Bar>
      <Bar dataKey="Новые" fill="#1E7B34" yAxisId="cnt">
        <LabelList dataKey="Новые" position="top" style={{ fontSize: 8, fill: '#1E7B34' }} formatter={fmtCnt} />
      </Bar>
      <Bar dataKey="Продл." fill="#6B4F1D" yAxisId="cnt" radius={[2,2,0,0]}>
        <LabelList dataKey="Продл." position="top" style={{ fontSize: 8, fill: '#6B4F1D' }} formatter={fmtCnt} />
      </Bar>
    </BarChart>
  );

  const chart = tab === 'Менеджеры' ? dualBarChart(mgrData)
  : tab === 'Источники' ? (
    <BarChart data={srcData} margin={{ top: 4, right: 8, left: 0, bottom: 20 }}>
      <CartesianGrid strokeDasharray="3 3" vertical={false} />
      <XAxis dataKey="name" tick={{ fontSize: 10 }} angle={-20} textAnchor="end" />
      <YAxis tick={{ fontSize: 10 }} />
      <Tooltip />
      <Bar dataKey="Лидов" fill="var(--accent)" />
      <Bar dataKey="Продажи" fill="var(--primary)" radius={[3,3,0,0]} />
    </BarChart>
  ) : tab === 'Где проседаем' ? (
    <BarChart data={funnelData} layout="vertical" margin={{ top: 4, right: 16, left: 60, bottom: 4 }}>
      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
      <XAxis type="number" tick={{ fontSize: 10 }} />
      <YAxis dataKey="name" type="category" tick={{ fontSize: 10 }} width={60} />
      <Tooltip />
      <Bar dataKey="count" fill="var(--primary)" radius={[0,3,3,0]} />
    </BarChart>
  ) : dualBarChart(cshData);

  return (
    <div style={{ background: 'var(--surface)', borderRadius: 12, padding: '12px 16px', boxShadow: '0 1px 4px rgba(0,0,0,0.06)', border: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', gap: 4, marginBottom: 10, flexWrap: 'wrap' }}>
        {CHART_TABS.map(t => (
          <button key={t} onClick={() => setTab(t)}
            style={{ ...s.chip, ...(t === tab ? s.chipActive : {}), fontSize: 11, padding: '3px 8px' }}>
            {t}
          </button>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={220}>{chart}</ResponsiveContainer>
    </div>
  );
}

function FactDayCards({ data, totalNet }: { data: Record<string, FunnelStep>; totalNet: FdTotalNet | null }) {
  const [salesDrill, setSalesDrill] = useState<{ label: string; step: FunnelStep } | null>(null);
  const [aliveDrill, setAliveDrill] = useState<AliveItem[] | null>(null);
  const fmt = (n: number) => Math.round(n).toLocaleString('ru');

  const funnelSteps: Array<{ key: string; label: string }> = [
    { key: 'leads', label: 'Лиды' },
    { key: 'in_work', label: 'Квал' },
    { key: 'trial_booked', label: 'Записи' },
    { key: 'visited', label: 'Пришли' },
  ];
  const moneySteps: Array<{ key: string; label: string; color: string }> = [
    { key: 'sales', label: 'Новые', color: 'var(--accent)' },
    { key: 'renewals', label: 'Продления', color: 'var(--primary)' },
    { key: 'goods', label: 'Товары/услуги', color: 'var(--warning)' },
    { key: 'total_net', label: 'Итог касса', color: 'var(--success)' },
  ];

  const totalSalesAmt = totalNet?.sales_amount ?? 0;
  const totalNetAmt   = totalNet?.amount ?? 0;
  const refundAmt     = totalNet?.refund_amount ?? 0;

  function moneyPct(amount: number) {
    return totalSalesAmt > 0 ? Math.round(100 * amount / totalSalesAmt) : 0;
  }

  return (
    <>
      <div style={{ marginBottom: 6 }}>
        <div style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 600, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>Воронка</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {funnelSteps.map(({ key, label }, i) => {
            const step = data[key];
            if (!step) return null;
            const prev = i > 0 ? data[funnelSteps[i-1].key]?.count ?? 0 : 0;
            const pct = i === 0 ? 100 : prev > 0 ? Math.round(100 * step.count / prev) : 0;
            return (
              <button key={key} onClick={() => {}}
                style={{ flex: '1 1 100px', minWidth: 90, background: 'var(--surface)', border: '1.5px solid var(--input-border)', borderRadius: 12, padding: '10px 12px', cursor: 'default', textAlign: 'left', fontFamily: 'inherit', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-3)', marginBottom: 3 }}>{label}</div>
                <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--primary)' }}>{step.count}</div>
                {step.trial_sold_count != null && <div style={{ fontSize: 10, color: 'var(--text-2)' }}>услуг: {step.trial_sold_count}</div>}
                <div style={{ fontSize: 11, color: i === 0 ? 'var(--text-3)' : pct >= 50 ? 'var(--success)' : pct >= 20 ? 'var(--warning)' : 'var(--danger)' }}>
                  {i === 0 ? '100%' : `${pct}% от пред.`}
                </div>
                {key === 'in_work' && step.alive_count != null && (
                  <button onClick={e => { e.stopPropagation(); setAliveDrill(step.alive_items ?? []); }}
                    style={{ fontSize: 10, color: 'var(--primary)', marginTop: 3, cursor: 'pointer', background: 'none', border: 'none', padding: 0, fontFamily: 'inherit', textDecoration: 'underline' }}>
                    Живые: {step.alive_count}
                  </button>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {aliveDrill && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setAliveDrill(null)}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 20, maxWidth: 640, width: '90%', maxHeight: '80vh', overflow: 'auto' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ fontWeight: 700 }}>Живые лиды — {aliveDrill.length} шт</div>
              <button onClick={() => setAliveDrill(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 20, lineHeight: 1 }}>×</button>
            </div>
            <table style={{ fontSize: 12, borderCollapse: 'collapse', width: '100%' }}>
              <thead><tr style={{ background: 'var(--surface-2)' }}>
                {['Клиент','Воронка','Этап','Менеджер'].map(h => <th key={h} style={{ padding: '4px 8px', textAlign: 'left', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>)}
              </tr></thead>
              <tbody>
                {aliveDrill.map((l, i) => (
                  <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '3px 8px', fontWeight: 600 }}>{l.name ?? '—'}</td>
                    <td style={{ padding: '3px 8px' }}>{l.funnel ?? '—'}</td>
                    <td style={{ padding: '3px 8px' }}>{l.stage ?? '—'}</td>
                    <td style={{ padding: '3px 8px' }}>{l.manager ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 600, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>Деньги</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {moneySteps.map(({ key, label, color }) => {
            if (key === 'total_net') {
              return (
                <div key={key} style={{ flex: '1 1 130px', minWidth: 120, background: 'var(--surface)', border: `1.5px solid ${color}30`, borderRadius: 12, padding: '10px 12px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)', borderTop: `3px solid ${color}` }}>
                  <div style={{ fontSize: 10, color: 'var(--text-3)', marginBottom: 3 }}>Итог касса</div>
                  <div style={{ fontSize: 22, fontWeight: 800, color }}>{fmt(totalNetAmt)} ₸</div>
                  <div style={{ fontSize: 10, color: 'var(--text-2)' }}>продажи {fmt(totalSalesAmt)} ₸</div>
                  {refundAmt > 0 && (
                    <div style={{ fontSize: 10, color: 'var(--danger)', marginTop: 1 }}>
                      возвраты −{fmt(refundAmt)} ₸{(totalNet?.test_count ?? 0) > 0 ? ` (тест ${totalNet!.test_count})` : ''}
                    </div>
                  )}
                </div>
              );
            }
            const step = data[key];
            if (!step) return null;
            const hasDrill = key === 'sales' || key === 'renewals';
            let amt = step.amount ?? 0;
            let subNote: React.ReactNode = null;
            if (key === 'renewals') {
              const ret = data['returned'];
              if (ret && ret.count > 0) {
                amt += (ret.amount ?? 0);
                subNote = <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 2 }}>из них вернулись: {ret.count} / {fmt(ret.amount ?? 0)} ₸</div>;
              }
            }
            const pct = moneyPct(amt);
            return (
              <button key={key} onClick={hasDrill ? () => setSalesDrill({ label, step }) : undefined}
                style={{ flex: '1 1 130px', minWidth: 120, background: 'var(--surface)', border: `1.5px solid ${color}30`, borderRadius: 12, padding: '10px 12px', cursor: hasDrill ? 'pointer' : 'default', textAlign: 'left', fontFamily: 'inherit', boxShadow: '0 1px 3px rgba(0,0,0,0.04)', borderTop: `3px solid ${color}` }}>
                <div style={{ fontSize: 10, color: 'var(--text-3)', marginBottom: 3 }}>{label}</div>
                <div style={{ fontSize: 22, fontWeight: 800, color }}>{step.count} шт</div>
                <div style={{ fontSize: 12, color, fontWeight: 600 }}>{fmt(amt)} ₸</div>
                {pct > 0 && <div style={{ fontSize: 10, color: 'var(--text-3)' }}>{pct}% выручки</div>}
                {subNote}
              </button>
            );
          })}
        </div>
      </div>

      {salesDrill && <SalesDrillModal title={salesDrill.label} step={salesDrill.step} onClose={() => setSalesDrill(null)} />}
    </>
  );
}

function FactDaySection({ onOpenDailyMetrics }: { onOpenDailyMetrics?: (month: string) => void } = {}) {
  const [data, setData]             = useState<Record<string, FunnelStep> | null>(null);
  const [totalNet, setTotalNet]     = useState<FdTotalNet | null>(null);
  const [bySrc, setBySrc]           = useState<FdSrcRow[]>([]);
  const [byMgr, setByMgr]           = useState<FdMgrRow[]>([]);
  const [byCsh, setByCsh]           = useState<FdCshRow[]>([]);
  const [availSources, setAvailSrc] = useState<string[]>([]);
  const [availMgr, setAvailMgr]     = useState<string[]>([]);
  const [availCsh, setAvailCsh]     = useState<string[]>([]);
  const [cashier, setCashier]       = useState('');
  const [loading, setLoading]       = useState(false);
  const [mgrDrill, setMgrDrill]     = useState<{ label: string; items: DrillItem[] } | null>(null);
  const [allCollapsed, setAllCollapsed] = useState(false);
  const { syncing, syncMsg, doSync } = useSyncButton();
  const { from, to, sources, manager, setManager, filterBar, sourceBar } = useFunnelFilters(availSources);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ from, to });
      sources.forEach(src => sp.append('sources', src));
      if (manager) sp.set('manager', manager);
      if (cashier) sp.set('cashier', cashier);
      const r = await fetch(`/kviz/api/metrics/fact-day?${sp}`, { credentials: 'include' });
      if (!r.ok) return;
      const d = await r.json();
      setData(d.steps);
      setTotalNet(d.steps?.total_net ?? null);
      setBySrc(d.by_source ?? []);
      setByMgr(d.by_manager ?? []);
      setByCsh(d.by_cashier ?? []);
      setAvailSrc(d.availableSources ?? []);
      setAvailMgr(d.availableManagers ?? []);
      setAvailCsh(d.availableCashiers ?? []);
    } catch {} finally { setLoading(false); }
  }, [from, to, sources, manager, cashier]);

  useEffect(() => { load(); }, [load]);

  const fmt = (n: number) => Math.round(n).toLocaleString('ru');
  const TH: React.CSSProperties = { padding: '4px 8px', textAlign: 'right', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap', fontSize: 12 };
  const THL: React.CSSProperties = { ...TH, textAlign: 'left' };
  const TD: React.CSSProperties = { padding: '3px 8px', fontSize: 12, textAlign: 'right' };
  const TDL: React.CSSProperties = { ...TD, textAlign: 'left' };
  const rowBg = (i: number): React.CSSProperties => ({ background: i % 2 === 1 ? 'var(--surface-2)' : '' });

  function toggleAllCollapsed() {
    const next = !allCollapsed;
    setAllCollapsed(next);
    ['fd-src','fd-mgr','fd-csh'].forEach(k => { try { localStorage.setItem(k, next ? 'collapsed' : 'open'); } catch {} });
  }

  return (
    <div style={s.section}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <button style={s.csvBtn} onClick={doSync} disabled={syncing}>{syncing ? 'Запуск…' : '↺ Обновить Fitbase'}</button>
        {syncMsg && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{syncMsg}</span>}
        {onOpenDailyMetrics && (
          <button style={s.csvBtn} onClick={() => onOpenDailyMetrics(from.slice(0, 7))}>📅 Метрики по дням</button>
        )}
      </div>
      {filterBar}
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <select value={manager} onChange={e => setManager(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
          <option value="">Все менеджеры</option>
          {availMgr.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
        <select value={cashier} onChange={e => setCashier(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
          <option value="">Все кассиры</option>
          {availCsh.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {sourceBar}

      {data && (
        <>
          <FactDayCards data={data} totalNet={totalNet} />
          <CrossConvPanel data={data} totalNet={totalNet} />

          {/* Two-column layout: tables left, charts right */}
          <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div style={{ flex: '0 0 44%', minWidth: 300, maxWidth: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
                <button style={{ ...s.csvBtn, fontSize: 11, padding: '3px 10px' }} onClick={toggleAllCollapsed}>
                  {allCollapsed ? 'Развернуть всё' : 'Свернуть всё'}
                </button>
              </div>

              {bySrc.length > 0 && (
                <CollapsibleTable title="По источникам" storageKey="fd-src">
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ fontSize: 12, borderCollapse: 'collapse', minWidth: 480, width: '100%' }}>
                      <thead><tr style={{ background: 'var(--surface-2)' }}>
                        <th style={THL}>Источник</th>
                        {['Лидов','Живые','Записи','Пришли','Новые','Продл.','Итог','Л→П%'].map(h => <th key={h} style={TH}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {bySrc.map((r, i) => (
                          <tr key={r.source} style={rowBg(i)}>
                            <td style={TDL}>{r.source}</td>
                            <td style={{ ...TD, fontWeight: 700 }}>{r.leads || '—'}</td>
                            <td style={{ ...TD, color: 'var(--primary)' }}>{r.alive_count || '—'}</td>
                            <td style={TD}>{r.trial_booked || '—'}</td>
                            <td style={TD}>{r.visited || '—'}</td>
                            <td style={{ ...TD, color: r.new_amount > 0 ? 'var(--accent)' : 'var(--text-3)' }}>{r.new_amount > 0 ? fmt(r.new_amount) : '—'}</td>
                            <td style={{ ...TD, color: r.renewal_amount > 0 ? 'var(--primary)' : 'var(--text-3)' }}>{r.renewal_amount > 0 ? fmt(r.renewal_amount) : '—'}</td>
                            <td style={{ ...TD, fontWeight: 700, color: r.net_amount > 0 ? 'var(--primary)' : r.net_amount < 0 ? 'var(--danger)' : 'var(--text-3)' }}>{fmt(r.net_amount)}</td>
                            <td style={{ ...TD, color: r.lead_to_buy_pct >= 20 ? 'var(--success)' : 'var(--text-3)' }}>{r.lead_to_buy_pct > 0 ? r.lead_to_buy_pct + '%' : '—'}</td>
                          </tr>
                        ))}
                        <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--surface-2)', fontWeight: 700 }}>
                          <td style={TDL}>Итого</td>
                          <td style={TD}>{bySrc.reduce((s, r) => s + r.leads, 0)}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{bySrc.reduce((s, r) => s + (r.alive_count ?? 0), 0)}</td>
                          <td style={TD}>{bySrc.reduce((s, r) => s + r.trial_booked, 0)}</td>
                          <td style={TD}>{bySrc.reduce((s, r) => s + r.visited, 0)}</td>
                          <td style={{ ...TD, color: 'var(--accent)' }}>{fmt(bySrc.reduce((s, r) => s + r.new_amount, 0))}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{fmt(bySrc.reduce((s, r) => s + r.renewal_amount, 0))}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{fmt(bySrc.reduce((s, r) => s + r.net_amount, 0))}</td>
                          <td style={TD}></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </CollapsibleTable>
              )}

              {byMgr.length > 0 && (
                <CollapsibleTable title="По менеджерам" storageKey="fd-mgr">
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ fontSize: 12, borderCollapse: 'collapse', minWidth: 480, width: '100%' }}>
                      <thead><tr style={{ background: 'var(--surface-2)' }}>
                        <th style={THL}>Менеджер</th>
                        {['Лидов','Живые','Записи','Пришли','Новые','Продл.','Итог','Л→П%'].map(h => <th key={h} style={TH}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {byMgr.map((r, i) => (
                          <tr key={r.manager} style={{ ...rowBg(i), cursor: 'pointer' }}
                            onClick={() => setMgrDrill({ label: r.manager, items: r.items ?? [] })}
                            onMouseEnter={e => (e.currentTarget.style.background = 'var(--info-soft)')}
                            onMouseLeave={e => (e.currentTarget.style.background = rowBg(i).background ?? '')}>
                            <td style={{ ...TDL, fontWeight: 600, color: 'var(--accent)' }}>{r.manager}</td>
                            <td style={{ ...TD, fontWeight: 700 }}>{r.leads || '—'}</td>
                            <td style={{ ...TD, color: 'var(--primary)' }}>{r.alive_count || '—'}</td>
                            <td style={TD}>{r.trial_booked || '—'}</td>
                            <td style={TD}>{r.visited || '—'}</td>
                            <td style={{ ...TD, color: r.new_amount > 0 ? 'var(--accent)' : 'var(--text-3)' }}>{r.new_amount > 0 ? fmt(r.new_amount) : '—'}</td>
                            <td style={{ ...TD, color: r.renewal_amount > 0 ? 'var(--primary)' : 'var(--text-3)' }}>{r.renewal_amount > 0 ? fmt(r.renewal_amount) : '—'}</td>
                            <td style={{ ...TD, fontWeight: 700, color: r.net_amount > 0 ? 'var(--primary)' : r.net_amount < 0 ? 'var(--danger)' : 'var(--text-3)' }}>{fmt(r.net_amount)}</td>
                            <td style={{ ...TD, color: r.lead_to_buy_pct >= 20 ? 'var(--success)' : 'var(--text-3)' }}>{r.lead_to_buy_pct > 0 ? r.lead_to_buy_pct + '%' : '—'}</td>
                          </tr>
                        ))}
                        <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--surface-2)', fontWeight: 700 }}>
                          <td style={TDL}>Итого</td>
                          <td style={TD}>{byMgr.reduce((s, r) => s + r.leads, 0)}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{byMgr.reduce((s, r) => s + (r.alive_count ?? 0), 0)}</td>
                          <td style={TD}>{byMgr.reduce((s, r) => s + r.trial_booked, 0)}</td>
                          <td style={TD}>{byMgr.reduce((s, r) => s + r.visited, 0)}</td>
                          <td style={{ ...TD, color: 'var(--accent)' }}>{fmt(byMgr.reduce((s, r) => s + r.new_amount, 0))}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{fmt(byMgr.reduce((s, r) => s + r.renewal_amount, 0))}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{fmt(byMgr.reduce((s, r) => s + r.net_amount, 0))}</td>
                          <td style={TD}></td>
                        </tr>
                      </tbody>
                    </table>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 3 }}>Клик по строке — детализация лидов</div>
                  </div>
                </CollapsibleTable>
              )}

              {byCsh.length > 0 && (
                <CollapsibleTable title="По кассирам" storageKey="fd-csh">
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ fontSize: 12, borderCollapse: 'collapse', minWidth: 280, width: '100%' }}>
                      <thead><tr style={{ background: 'var(--surface-2)' }}>
                        <th style={THL}>Кассир</th>
                        {['Продаж','Продажи','Возвраты','Итог'].map(h => <th key={h} style={TH}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {byCsh.map((r, i) => (
                          <tr key={r.cashier} style={rowBg(i)}>
                            <td style={{ ...TDL, fontWeight: 600 }}>{r.cashier}</td>
                            <td style={TD}>{r.sales_count || '—'}</td>
                            <td style={TD}>{r.sales_amount > 0 ? fmt(r.sales_amount) : '—'}</td>
                            <td style={{ ...TD, color: r.refund_amount > 0 ? 'var(--danger)' : 'var(--text-3)' }}>{r.refund_amount > 0 ? fmt(r.refund_amount) : '—'}</td>
                            <td style={{ ...TD, fontWeight: 700, color: r.net_amount > 0 ? 'var(--primary)' : r.net_amount < 0 ? 'var(--danger)' : 'var(--text-3)' }}>{fmt(r.net_amount)}</td>
                          </tr>
                        ))}
                        <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--surface-2)', fontWeight: 700 }}>
                          <td style={TDL}>Итого</td>
                          <td style={TD}>{byCsh.reduce((s, r) => s + r.sales_count, 0)}</td>
                          <td style={TD}>{fmt(byCsh.reduce((s, r) => s + r.sales_amount, 0))}</td>
                          <td style={{ ...TD, color: 'var(--danger)' }}>{fmt(byCsh.reduce((s, r) => s + r.refund_amount, 0))}</td>
                          <td style={{ ...TD, color: 'var(--primary)' }}>{fmt(byCsh.reduce((s, r) => s + r.net_amount, 0))}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </CollapsibleTable>
              )}
            </div>

            {/* Charts right (55%) */}
            {(byMgr.length > 0 || bySrc.length > 0) && (
              <div style={{ flex: '1 1 300px', minWidth: 260 }}>
                <ChartsPanel byMgr={byMgr} bySrc={bySrc} byCsh={byCsh} data={data} />
              </div>
            )}
          </div>
        </>
      )}
      {!data && loading && <div style={s.empty}>Загрузка…</div>}
      {mgrDrill && <DrillModal title={mgrDrill.label} items={mgrDrill.items} onClose={() => setMgrDrill(null)} />}
    </div>
  );
}

interface DrSrcRow { source: string; leads: number; qualified: number; booked: number; visited: number; bought: number }
interface DrMgrRow { manager: string; leads: number; qualified: number; booked: number; visited: number; bought: number }

function DayRhythmSection() {
  const [steps, setSteps]           = useState<Array<{ id: string; label: string; count: number; pct: number; items: DrillItem[] }> | null>(null);
  const [bySrc, setBySrc]           = useState<DrSrcRow[]>([]);
  const [byMgr, setByMgr]           = useState<DrMgrRow[]>([]);
  const [availSources, setAvailSrc] = useState<string[]>([]);
  const [availMgr, setAvailMgr]     = useState<string[]>([]);
  const [loading, setLoading]       = useState(false);
  const [mgrDrill, setMgrDrill]     = useState<{ label: string; items: DrillItem[] } | null>(null);
  const { syncing, syncMsg, doSync } = useSyncButton();
  const { from, to, sources, manager, setManager, filterBar, sourceBar } = useFunnelFilters(availSources);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ from, to });
      sources.forEach(s => sp.append('sources', s));
      if (manager) sp.set('manager', manager);
      const r = await fetch(`/kviz/api/metrics/day-rhythm?${sp}`, { credentials: 'include' });
      if (!r.ok) return;
      const d = await r.json();
      setSteps(d.steps ?? []);
      setBySrc(d.by_source ?? []);
      setByMgr(d.by_manager ?? []);
      setAvailSrc(d.availableSources ?? []);
      setAvailMgr(d.availableManagers ?? []);
    } catch {} finally { setLoading(false); }
  }, [from, to, sources, manager]);

  useEffect(() => { load(); }, [load]);

  const TH: React.CSSProperties = { padding: '4px 10px 4px 0', textAlign: 'left', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap' };
  const TD: React.CSSProperties = { padding: '3px 10px 3px 0', fontSize: 13 };

  return (
    <div style={s.section}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <button style={s.csvBtn} onClick={doSync} disabled={syncing}>{syncing ? 'Запуск…' : '↺ Обновить Fitbase'}</button>
        {syncMsg && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{syncMsg}</span>}
      </div>
      {filterBar}
      <div style={{ marginBottom: 10 }}>
        <select value={manager} onChange={e => setManager(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
          <option value="">Все менеджеры</option>
          {availMgr.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>
      {sourceBar}
      {steps && (
        <>
          <FunnelView steps={steps.map(st => ({ label: st.label, step: { count: st.count, pct: st.pct, items: st.items } }))} />
          {bySrc.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div style={s.sectionTitle}>По источникам</div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ fontSize: 13, borderCollapse: 'collapse', minWidth: 460 }}>
                  <thead><tr style={{ background: 'var(--surface-2)' }}>
                    {['Источник','Лидов','Квалиф.','Записи','Пришли','Купили'].map(h => <th key={h} style={TH}>{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {bySrc.map(r => (
                      <tr key={r.source} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={TD}>{r.source}</td>
                        <td style={{ ...TD, fontWeight: 700 }}>{r.leads}</td>
                        <td style={TD}>{r.qualified}</td>
                        <td style={TD}>{r.booked}</td>
                        <td style={TD}>{r.visited}</td>
                        <td style={{ ...TD, color: r.bought > 0 ? 'var(--success)' : 'var(--text-3)', fontWeight: r.bought > 0 ? 700 : 400 }}>{r.bought}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {byMgr.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div style={s.sectionTitle}>По менеджерам</div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ fontSize: 13, borderCollapse: 'collapse', minWidth: 460 }}>
                  <thead><tr style={{ background: 'var(--surface-2)' }}>
                    {['Менеджер','Лидов','Квалиф.','Записи','Пришли','Купили'].map(h => <th key={h} style={TH}>{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {byMgr.map(r => (
                      <tr key={r.manager} style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }}
                        onClick={() => setMgrDrill({ label: r.manager, items: [] })}
                        onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-2)')}
                        onMouseLeave={e => (e.currentTarget.style.background = '')}>
                        <td style={{ ...TD, fontWeight: 600, color: 'var(--accent)' }}>{r.manager}</td>
                        <td style={TD}>{r.leads}</td>
                        <td style={TD}>{r.qualified}</td>
                        <td style={TD}>{r.booked}</td>
                        <td style={TD}>{r.visited}</td>
                        <td style={{ ...TD, color: r.bought > 0 ? 'var(--success)' : 'var(--text-3)', fontWeight: r.bought > 0 ? 700 : 400 }}>{r.bought}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>Клик по строке — список лидов (уточните период)</div>
              </div>
            </div>
          )}
        </>
      )}
      {!steps && loading && <div style={s.empty}>Загрузка…</div>}
      {mgrDrill && <DrillModal title={mgrDrill.label} items={mgrDrill.items} onClose={() => setMgrDrill(null)} />}
    </div>
  );
}

// ── Settings: migrate InBody clients ─────────────────────────────────────────

function MigrateInBodySection() {
  const [loading, setLoading] = useState(false);
  const [result, setResult]   = useState<{ added: number; already: number } | null>(null);
  const [error, setError]     = useState('');

  async function migrate() {
    setLoading(true); setError(''); setResult(null);
    try {
      const r = await fetch('/kviz/api/measure/migrate-inbody', { method: 'POST', credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { setError(d.error || 'Ошибка'); return; }
      setResult(d);
    } catch (e) { setError(String(e)); } finally { setLoading(false); }
  }

  return (
    <div style={{ ...s.section, maxWidth: 480 }}>
      <div style={s.sectionTitle}>Перенести клиентов InBody в отчёт (без дублей)</div>
      <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14 }}>
        Для каждого телефона из inbody_tests: если клиент уже есть — пропустить; если нет — создать из кэша Fitbase или по номеру.
      </div>
      {error && <div style={s.errBox}>{error}</div>}
      {result && (
        <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '12px 16px', marginBottom: 14, fontSize: 14 }}>
          Добавлено: <b>{result.added}</b> · Уже были: <b>{result.already}</b>
        </div>
      )}
      <button style={s.saveBtn} onClick={migrate} disabled={loading}>
        {loading ? 'Переносим…' : 'Перенести клиентов InBody'}
      </button>
    </div>
  );
}

// ── Renewals section ──────────────────────────────────────────────────────────

const RENEWAL_LABELS: Record<string, string> = { new: 'Новая', renewal: 'Продление', returned: 'Вернулась' };

interface RenRow { client_name: string|null; contract_name: string|null; purchase_date: string|null; prev_name: string|null; prev_end: string|null; days_between: number|null; type: string; manager: string|null; cashier: string|null; amount: number }
interface RenCards { new: number; renewal: number; returned: number; new_amt: number; renewal_amt: number; returned_amt: number }
interface RenMgrRow { manager: string; count: number; amount: number; renewal_count: number; renewal_amount: number }

function RenewalsSection() {
  const [from, setFrom]     = useState(monthStart);
  const [to, setTo]         = useState(today);
  const [cards, setCards]   = useState<RenCards | null>(null);
  const [rows, setRows]     = useState<RenRow[]>([]);
  const [byMgr, setByMgr]  = useState<RenMgrRow[]>([]);
  const [availMgr, setAvailMgr] = useState<string[]>([]);
  const [availCsh, setAvailCsh] = useState<string[]>([]);
  const [filterMgr, setFilterMgr]   = useState('');
  const [filterCsh, setFilterCsh]   = useState('');
  const [filterType, setFilterType] = useState('');
  const [loading, setLoading] = useState(false);
  const { syncing, syncMsg, doSync } = useSyncButton();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ from, to });
      if (filterMgr)  sp.set('manager', filterMgr);
      if (filterCsh)  sp.set('cashier', filterCsh);
      if (filterType) sp.set('type', filterType);
      const r = await fetch(`/kviz/api/metrics/renewals?${sp}`, { credentials: 'include' });
      if (!r.ok) return;
      const d = await r.json();
      setCards(d.cards ?? null);
      setRows(d.rows ?? []);
      setByMgr(d.by_manager ?? []);
      setAvailMgr(d.availableManagers ?? []);
      setAvailCsh(d.availableCashiers ?? []);
    } catch {} finally { setLoading(false); }
  }, [from, to, filterMgr, filterCsh, filterType]);

  useEffect(() => { load(); }, [load]);

  const fmt = (n: number) => Math.round(n).toLocaleString('ru');
  const TH: React.CSSProperties = { padding: '4px 8px 4px 0', textAlign: 'left', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap', fontSize: 12 };
  const TD: React.CSSProperties = { padding: '3px 8px 3px 0', fontSize: 12 };
  const CARD_COLORS: Record<string, string> = { new: 'var(--accent)', renewal: 'var(--primary)', returned: 'var(--text-3)' };

  return (
    <div style={s.section}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <button style={s.csvBtn} onClick={doSync} disabled={syncing}>{syncing ? 'Запуск…' : '↺ Обновить Fitbase'}</button>
        {syncMsg && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{syncMsg}</span>}
      </div>
      <div style={s.filterRow}>
        <input type="date" style={s.dateInp} value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" style={s.dateInp} value={to} onChange={e => setTo(e.target.value)} />
        <button style={s.loadBtn} onClick={load} disabled={loading}>{loading ? '...' : 'Загрузить'}</button>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <select value={filterMgr} onChange={e => setFilterMgr(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
          <option value="">Все менеджеры</option>
          {availMgr.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
        <select value={filterCsh} onChange={e => setFilterCsh(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
          <option value="">Все кассиры</option>
          {availCsh.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={filterType} onChange={e => setFilterType(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
          <option value="">Все типы</option>
          {Object.entries(RENEWAL_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      {cards && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
          {(['new', 'renewal', 'returned'] as const).map(k => (
            <div key={k} style={{ background: 'var(--surface)', borderRadius: 10, padding: '10px 16px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', minWidth: 120, borderTop: `3px solid ${CARD_COLORS[k]}` }}>
              <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{RENEWAL_LABELS[k]}</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: CARD_COLORS[k] }}>{(cards as Record<string,number>)[k]}</div>
              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{fmt((cards as Record<string,number>)[k + '_amt'])} ₸</div>
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 && !loading && <div style={s.empty}>Нет данных за период</div>}

      {rows.length > 0 && (
        <div style={{ overflowX: 'auto', marginBottom: 20 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr style={{ background: 'var(--surface-2)' }}>
              {['Клиент','Абонемент','Дата','Предыдущий','Оконч.','Дней','Тип','Менеджер','Кассир','Сумма'].map(h => (
                <th key={h} style={TH}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ ...TD, fontWeight: 600 }}>{r.client_name ?? '—'}</td>
                  <td style={{ ...TD, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.contract_name ?? '—'}</td>
                  <td style={{ ...TD, whiteSpace: 'nowrap' }}>{r.purchase_date ?? '—'}</td>
                  <td style={{ ...TD, color: 'var(--text-2)', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.prev_name ?? '—'}</td>
                  <td style={{ ...TD, whiteSpace: 'nowrap', color: 'var(--text-2)' }}>{r.prev_end ?? '—'}</td>
                  <td style={TD}>{r.days_between ?? '—'}</td>
                  <td style={{ ...TD, color: CARD_COLORS[r.type] ?? 'var(--text)', fontWeight: 600 }}>{RENEWAL_LABELS[r.type] ?? r.type}</td>
                  <td style={TD}>{r.manager ?? '—'}</td>
                  <td style={TD}>{r.cashier ?? '—'}</td>
                  <td style={{ ...TD, fontWeight: 700, color: 'var(--accent)' }}>{fmt(r.amount)} ₸</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {byMgr.length > 0 && (
        <div>
          <div style={s.sectionTitle}>По менеджерам</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ fontSize: 13, borderCollapse: 'collapse', minWidth: 400 }}>
              <thead><tr style={{ background: 'var(--surface-2)' }}>
                {['Менеджер','Всего','Сумма','Продлений','Сумма продл.','Доля'].map(h => <th key={h} style={TH}>{h}</th>)}
              </tr></thead>
              <tbody>
                {byMgr.map(r => (
                  <tr key={r.manager} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ ...TD, fontWeight: 600, color: 'var(--accent)' }}>{r.manager}</td>
                    <td style={TD}>{r.count}</td>
                    <td style={TD}>{fmt(r.amount)} ₸</td>
                    <td style={{ ...TD, color: 'var(--primary)', fontWeight: 700 }}>{r.renewal_count}</td>
                    <td style={TD}>{fmt(r.renewal_amount)} ₸</td>
                    <td style={TD}>{r.count > 0 ? Math.round(100 * r.renewal_count / r.count) + '%' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Daily Metrics ─────────────────────────────────────────────────────────────

interface DayItem {
  date: string; is_day_off: boolean; is_future: boolean;
  budget: number | null; on_shift: string[];
  leads_plan: number; sales_plan: number;
  leads_fact: number; qual_fact: number; booked_fact: number; visited_fact: number;
  bought_fact: number; funnel_sales_amt: number;
  sales_fact: number; by_cashier: Record<string, number>; orders_count: number;
  sales_cumulative: number; sales_forecast: number;
}
interface DailyResp {
  month: string; days: DayItem[]; totals: Record<string, number>;
  month_plan: { leads_plan: number | null; sales_plan: number | null } | null;
  seller_plans: Record<string, number>;
  availableSources: string[]; availableManagers: string[];
  availableCashiers: string[]; availableStaff: string[];
}

const DOW_RU = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MONTH_RU = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

const SELLER_COLORS = ['var(--warning)','var(--accent)','#ec4899','#f97316','#06b6d4','#84cc16','var(--danger)'];

function DailyMetricsSection() {
  const todayStr = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const [month, setMonth] = useState<string>(() => {
    try { return sessionStorage.getItem('daily-metrics-month') || todayStr.slice(0, 7); } catch { return todayStr.slice(0, 7); }
  });
  const [buy, setBuy]   = useState<'all'|'new'>('all');
  const [data, setData] = useState<DailyResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [planLeads, setPlanLeads] = useState('');
  const [planSales, setPlanSales] = useState('');
  const [planSaving, setPlanSaving] = useState(false);
  const [showPlanEdit, setShowPlanEdit] = useState(false);
  // Seller plan edits: name → value string
  const [spEdits, setSpEdits] = useState<Record<string, string>>({});
  const [spSaving, setSpSaving] = useState(false);
  // Day edit modal
  const [editDay, setEditDay]   = useState<DayItem | null>(null);
  const [dBudget, setDBudget]   = useState('');
  const [dIsOff, setDIsOff]     = useState(false);
  const [dOnShift, setDOnShift] = useState<string[]>([]);
  const [dLeadsPlan, setDLeadsPlan] = useState('');
  const [dSalesPlan, setDSalesPlan] = useState('');
  const [daySaving, setDaySaving]   = useState(false);
  // Chart checkboxes (localStorage)
  const [moneyChecks, setMoneyChecks] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('dm-chart-money') || 'null') || ['sales_fact','sales_plan']; } catch { return ['sales_fact','sales_plan']; }
  });
  const [countChecks, setCountChecks] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('dm-chart-count') || 'null') || ['leads_fact','leads_plan']; } catch { return ['leads_fact','leads_plan']; }
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ month, buy });
      const r = await fetch(`/kviz/api/metrics/daily?${sp}`, { credentials: 'include' });
      if (!r.ok) return;
      const d: DailyResp = await r.json();
      setData(d);
      setPlanLeads(d.month_plan?.leads_plan?.toString() ?? '');
      setPlanSales(d.month_plan?.sales_plan?.toString() ?? '');
      // Init seller plan edits from response
      const init: Record<string, string> = {};
      for (const [k, v] of Object.entries(d.seller_plans ?? {})) init[k] = String(v || '');
      setSpEdits(init);
    } catch {} finally { setLoading(false); }
  }, [month, buy]);

  useEffect(() => { load(); }, [load]);

  function toggleMoney(key: string) {
    setMoneyChecks(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key];
      try { localStorage.setItem('dm-chart-money', JSON.stringify(next)); } catch {}
      return next;
    });
  }
  function toggleCount(key: string) {
    setCountChecks(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key];
      try { localStorage.setItem('dm-chart-count', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  function navMonth(delta: number) {
    const [y, m] = month.split('-').map(Number);
    const nd = new Date(y, m - 1 + delta, 1);
    const nm = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}`;
    setMonth(nm);
    try { sessionStorage.setItem('daily-metrics-month', nm); } catch {}
  }

  async function savePlan() {
    setPlanSaving(true);
    try {
      const r = await fetch('/kviz/api/metrics/month-plan', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month, leads_plan: planLeads ? Number(planLeads) : null, sales_plan: planSales ? Number(planSales) : null }),
      });
      if (r.ok) { await load(); }
    } catch {} finally { setPlanSaving(false); }
  }

  async function saveSellerPlan(seller: string, value: string) {
    setSpSaving(true);
    try {
      await fetch('/kviz/api/metrics/seller-plan', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month, seller, sales_plan: value ? Number(value) : 0 }),
      });
      await load();
    } catch {} finally { setSpSaving(false); }
  }

  function openDayEdit(d: DayItem) {
    setEditDay(d);
    setDBudget(d.budget?.toString() ?? '');
    setDIsOff(d.is_day_off);
    setDOnShift([...d.on_shift]);
    setDLeadsPlan('');
    setDSalesPlan('');
  }

  async function saveDayInput() {
    if (!editDay) return;
    setDaySaving(true);
    try {
      const r = await fetch('/kviz/api/metrics/day-input', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: editDay.date, is_day_off: dIsOff,
          budget: dBudget ? Number(dBudget) : null,
          on_shift: dOnShift,
          leads_plan: dLeadsPlan ? Number(dLeadsPlan) : null,
          sales_plan: dSalesPlan ? Number(dSalesPlan) : null,
        }),
      });
      if (r.ok) { setEditDay(null); await load(); }
    } catch {} finally { setDaySaving(false); }
  }

  const fmt  = (n: number | null | undefined) => n != null ? Math.round(n).toLocaleString('ru') : '—';
  const fmtT = (n: number | null | undefined) => n != null ? Math.round(n).toLocaleString('ru') + ' ₸' : '—';

  if (loading && !data) return <div style={{ ...s.section, color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>;

  const days  = data?.days ?? [];
  const tots  = data?.totals ?? {} as Record<string, number>;
  const sellerPlans = data?.seller_plans ?? {};

  // "На смене" staff list: cashiers from this month + already-saved on_shift names
  const staff = [...new Set([...(data?.availableCashiers ?? []), ...days.flatMap(d => d.on_shift)])].filter(Boolean).sort();

  const allCashiers  = [...new Set(days.flatMap(d => Object.keys(d.by_cashier)))].filter(Boolean).sort();
  const budgetTotal  = days.reduce((s, d) => s + (d.budget ?? 0), 0);
  const forecastFinal = [...days].reverse().find(d => d.sales_forecast > 0)?.sales_forecast ?? 0;
  const workingDays  = days.filter(d => !d.is_day_off).length;

  const [yr, mo] = month.split('-').map(Number);
  const monthLabel = `${MONTH_RU[mo - 1]} ${yr}`;

  const TH_LABEL: React.CSSProperties = { padding: '5px 8px', fontSize: 11, fontWeight: 700, color: 'var(--text)', textAlign: 'left', position: 'sticky', left: 0, top: 0, zIndex: 4, background: 'var(--surface-2)', minWidth: 140, maxWidth: 140, boxShadow: '2px 0 4px rgba(0,0,0,0.06)', borderBottom: '1px solid var(--border)' };
  const TH_DAY: React.CSSProperties  = { padding: '3px 4px', fontSize: 11, fontWeight: 600, textAlign: 'center', position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface-2)', minWidth: 46, maxWidth: 46, cursor: 'pointer', borderBottom: '1px solid var(--border)' };
  const TH_TOT: React.CSSProperties  = { padding: '3px 6px', fontSize: 11, fontWeight: 700, textAlign: 'right', position: 'sticky', top: 0, right: 0, zIndex: 2, background: 'var(--surface-2)', minWidth: 72, boxShadow: '-2px 0 4px rgba(0,0,0,0.04)', borderBottom: '1px solid var(--border)' };
  const TD_LABEL: React.CSSProperties = { padding: '3px 8px', fontSize: 12, fontWeight: 600, color: 'var(--text)', position: 'sticky', left: 0, background: 'var(--surface)', boxShadow: '2px 0 4px rgba(0,0,0,0.04)', zIndex: 1, whiteSpace: 'nowrap' };
  const TD: React.CSSProperties      = { padding: '2px 4px', fontSize: 12, textAlign: 'right', whiteSpace: 'nowrap' };
  const TD_TOT: React.CSSProperties  = { padding: '2px 6px', fontSize: 12, fontWeight: 700, textAlign: 'right', position: 'sticky', right: 0, background: 'var(--surface)', boxShadow: '-2px 0 4px rgba(0,0,0,0.04)', zIndex: 1, whiteSpace: 'nowrap' };
  const SEC_HD: React.CSSProperties  = { background: 'var(--surface-2)', fontSize: 10, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.07em', padding: '4px 8px', position: 'sticky', left: 0 };

  function dayBg(d: DayItem): React.CSSProperties {
    if (d.date === todayStr) return { background: 'var(--info-soft)' };
    if (d.is_day_off) return { background: 'var(--surface-2)' };
    return {};
  }

  function numStyle(v: number, colorKey?: string): React.CSSProperties {
    const base: React.CSSProperties = { ...TD };
    if (v === 0) base.color = 'var(--border)';
    else if (colorKey === 'sales') base.color = 'var(--success)';
    else if (colorKey === 'leads') base.color = 'var(--accent)';
    return base;
  }

  type DayField = keyof DayItem;
  function row(label: string, field: DayField, fmtFn: (v: number) => string, colorKey?: string, totField?: string, totOverride?: number) {
    const totalVal = totOverride !== undefined ? totOverride : (tots[totField ?? field as string] ?? 0);
    return (
      <tr key={label}>
        <td style={TD_LABEL}>{label}</td>
        {days.map(d => {
          const raw = d[field];
          const v = typeof raw === 'number' ? raw : null;
          return <td key={d.date} style={{ ...numStyle(v ?? 0, colorKey), ...dayBg(d) }}>{v != null ? fmtFn(v) : '—'}</td>;
        })}
        <td style={TD_TOT}>{fmtFn(totalVal)}</td>
      </tr>
    );
  }

  function textRow(label: string, render: (d: DayItem) => string) {
    return (
      <tr key={label}>
        <td style={TD_LABEL}>{label}</td>
        {days.map(d => <td key={d.date} style={{ ...TD, textAlign: 'center', ...dayBg(d), color: 'var(--text)', fontSize: 11 }}>{render(d)}</td>)}
        <td style={TD_TOT}>—</td>
      </tr>
    );
  }

  // Chart: numeric x axis with custom tick
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const DayTick = ({ x, y, payload }: any) => {
    const idx = payload.value as number;
    const d = days[idx - 1];
    if (!d) return null;
    const dow = DOW_RU[new Date(d.date).getDay()];
    const isOff = d.is_day_off;
    const isToday = d.date === todayStr;
    return (
      <g transform={`translate(${x},${y})`}>
        <text x={0} y={0} dy={12} textAnchor="middle" fontSize={9} fill={isToday ? 'var(--accent)' : isOff ? 'var(--text-3)' : 'var(--text-2)'}>{d.date.slice(8)}</text>
        <text x={0} y={0} dy={22} textAnchor="middle" fontSize={8} fill={isOff ? '#b0b8c8' : 'var(--text-3)'}>{dow}</text>
      </g>
    );
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MoneyTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null;
    const d = days[(label as number) - 1];
    if (!d) return null;
    const planVal = d.sales_plan;
    return (
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', fontSize: 12 }}>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>{d.date.split('-').reverse().slice(0,2).join('.')} {DOW_RU[new Date(d.date).getDay()]}</div>
        {payload.map((p: { name: string; value: number | null; color: string }) => {
          if (p.value == null) return null;
          const isFact = p.name.startsWith('Факт') || p.name.startsWith('ф_');
          const belowPlan = isFact && p.value < planVal;
          return (
            <div key={p.name} style={{ color: belowPlan ? 'var(--danger)' : p.color, marginTop: 2 }}>
              {p.name}: {Math.round(p.value).toLocaleString('ru')} ₸
            </div>
          );
        })}
      </div>
    );
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const CountTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null;
    const d = days[(label as number) - 1];
    if (!d) return null;
    const planVal = d.leads_plan;
    return (
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', fontSize: 12 }}>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>{d.date.split('-').reverse().slice(0,2).join('.')} {DOW_RU[new Date(d.date).getDay()]}</div>
        {payload.map((p: { name: string; value: number | null; color: string }) => {
          if (p.value == null) return null;
          const isFact = p.name === 'Лиды факт';
          const belowPlan = isFact && p.value < planVal;
          return (
            <div key={p.name} style={{ color: belowPlan ? 'var(--danger)' : p.color, marginTop: 2 }}>{p.name}: {p.value}</div>
          );
        })}
      </div>
    );
  };

  const chartBase = days.map((d, i) => {
    const idx = i + 1;
    const base: Record<string, number | null> = {
      idx,
      sales_fact: d.is_future ? null : d.sales_fact,
      sales_plan: d.sales_plan,
      budget: d.budget,
      lead_cost: (d.budget != null && d.leads_fact > 0) ? Math.round(d.budget / d.leads_fact) : null,
      leads_fact: d.is_future ? null : d.leads_fact,
      leads_plan: d.leads_plan,
      qual_fact:   d.is_future ? null : d.qual_fact,
      booked_fact: d.is_future ? null : d.booked_fact,
      visited_fact: d.is_future ? null : d.visited_fact,
      bought_fact:  d.is_future ? null : d.bought_fact,
      orders_count: d.is_future ? null : d.orders_count,
    };
    for (const cashier of allCashiers) {
      base[`f_${cashier}`] = d.is_future ? null : (d.by_cashier[cashier] ?? 0);
    }
    for (const [cashier, plan] of Object.entries(sellerPlans)) {
      base[`p_${cashier}`] = (!d.is_day_off && workingDays > 0) ? Math.round(plan / workingDays) : 0;
    }
    return base;
  });

  // Chart line definitions
  const MONEY_LINES: { key: string; name: string; color: string; dashed?: boolean; yAxisId?: string }[] = [
    { key: 'sales_fact', name: 'Факт продаж', color: 'var(--primary)' },
    { key: 'sales_plan', name: 'План продаж', color: '#8892C8', dashed: true },
    ...allCashiers.flatMap((cashier, i) => [
      { key: `f_${cashier}`, name: `ф_${cashier}`, color: SELLER_COLORS[i % SELLER_COLORS.length] },
      { key: `p_${cashier}`, name: `пл_${cashier}`, color: SELLER_COLORS[i % SELLER_COLORS.length], dashed: true },
    ]),
    { key: 'budget',    name: 'Бюджет',        color: 'var(--text-3)', yAxisId: 'right' },
    { key: 'lead_cost', name: 'Стоимость лида', color: 'var(--warning)', yAxisId: 'right' },
  ];
  const COUNT_LINES: { key: string; name: string; color: string; dashed?: boolean }[] = [
    { key: 'leads_fact',   name: 'Лиды факт',    color: 'var(--accent)' },
    { key: 'leads_plan',   name: 'Лиды план',     color: 'var(--text-3)', dashed: true },
    { key: 'qual_fact',    name: 'Квал',          color: 'var(--primary)' },
    { key: 'booked_fact',  name: 'Записаны',      color: 'var(--accent)' },
    { key: 'visited_fact', name: 'Пришли',        color: 'var(--warning)' },
    { key: 'bought_fact',  name: 'Купили',        color: 'var(--success)' },
    { key: 'orders_count', name: 'Кол-во продаж', color: '#ec4899' },
  ];

  const offDays = days.filter(d => d.is_day_off).map((d, _i) => {
    const idx = days.indexOf(d) + 1;
    return { x1: idx - 0.5, x2: idx + 0.5 };
  });

  return (
    <div style={s.section}>
      {/* Controls */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <button style={s.csvBtn} onClick={() => navMonth(-1)}>‹</button>
        <span style={{ fontWeight: 700, fontSize: 14, minWidth: 160, textAlign: 'center' }}>{monthLabel}</span>
        <button style={s.csvBtn} onClick={() => navMonth(1)}>›</button>
        <button style={{ ...s.chip, ...(buy === 'all' ? s.chipActive : {}) }} onClick={() => setBuy('all')}>Все продажи</button>
        <button style={{ ...s.chip, ...(buy === 'new' ? s.chipActive : {}) }} onClick={() => setBuy('new')}>Только новые</button>
        <button style={s.csvBtn} onClick={() => setShowPlanEdit(v => !v)}>
          {data?.month_plan?.sales_plan ? `📋 План: ${fmt(data.month_plan.sales_plan)} ₸` : '📋 Задать план'}
        </button>
        {loading && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>Загрузка…</span>}
      </div>

      {/* Month plan + seller plans */}
      {showPlanEdit && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '12px 16px', marginBottom: 12 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Лиды в месяц (план)</div>
              <input type="number" value={planLeads} onChange={e => setPlanLeads(e.target.value)} style={{ ...s.dateInp, width: 120 }} placeholder="—" />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Выручка в месяц ₸ (план)</div>
              <input type="number" value={planSales} onChange={e => setPlanSales(e.target.value)} style={{ ...s.dateInp, width: 160 }} placeholder="—" />
            </div>
            <button style={s.saveBtn} onClick={savePlan} disabled={planSaving}>{planSaving ? 'Сохранение…' : 'Сохранить план'}</button>
            <button style={s.cancelBtn} onClick={() => setShowPlanEdit(false)}>Закрыть</button>
          </div>
          {/* Per-seller plans */}
          {staff.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>План продавца на месяц ₸</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                {[...new Set([...staff, ...Object.keys(sellerPlans)])].sort().map(seller => (
                  <div key={seller} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 160 }}>
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{seller}</div>
                    <input
                      type="number"
                      value={spEdits[seller] ?? (sellerPlans[seller] ? String(sellerPlans[seller]) : '')}
                      onChange={e => setSpEdits(prev => ({ ...prev, [seller]: e.target.value }))}
                      onBlur={e => saveSellerPlan(seller, e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') saveSellerPlan(seller, (e.target as HTMLInputElement).value); }}
                      style={{ ...s.dateInp, width: '100%' }}
                      placeholder="—"
                      disabled={spSaving}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Transposed table */}
      {days.length > 0 && (
        <div style={{ overflowX: 'auto', borderRadius: 10, boxShadow: '0 1px 4px rgba(0,0,0,0.06)', marginBottom: 20 }}>
          <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr>
                <th style={TH_LABEL}>Показатель</th>
                {days.map(d => {
                  const dow = DOW_RU[new Date(d.date).getDay()];
                  return (
                    <th key={d.date} style={{ ...TH_DAY, ...dayBg(d), color: d.is_day_off ? 'var(--text-3)' : d.date === todayStr ? 'var(--accent)' : 'var(--text)' }}
                      onClick={() => openDayEdit(d)} title="Настроить день">
                      <div>{d.date.slice(8)}</div>
                      <div style={{ fontSize: 9, fontWeight: 400 }}>{dow}</div>
                    </th>
                  );
                })}
                <th style={TH_TOT}>Итого</th>
              </tr>
            </thead>
            <tbody>
              <tr><td colSpan={days.length + 2} style={SEC_HD}>Воронка лидов</td></tr>
              {row('Лиды план',  'leads_plan',  String,  undefined, 'leads_plan')}
              {row('Лиды факт',  'leads_fact',  String,  'leads',   'leads_fact')}
              {row('Квал',       'qual_fact',   String,  undefined, 'qual_fact')}
              {row('Записались', 'booked_fact', String,  undefined, 'booked_fact')}
              {row('Пришли',     'visited_fact',String,  undefined, 'visited_fact')}
              {row('Купили',     'bought_fact', String,  undefined, 'bought_fact')}
              {row('Продажи ₸', 'funnel_sales_amt', fmtT, 'sales', 'funnel_sales_amt')}
              <tr><td colSpan={days.length + 2} style={{ ...SEC_HD, position: 'static' }}>Продажи</td></tr>
              {row('Выручка план ₸',  'sales_plan',       fmtT, undefined, 'sales_plan')}
              {row('Выручка факт ₸',  'sales_fact',       fmtT, 'sales',   'sales_fact')}
              {allCashiers.map((cashier, ci) => {
                const cashierTotal = days.reduce((s, d) => s + (d.by_cashier[cashier] ?? 0), 0);
                const sellerMonthPlan = sellerPlans[cashier];
                const dayPlan = sellerMonthPlan != null && workingDays > 0 ? Math.round(sellerMonthPlan / workingDays) : null;
                const sellerColor = SELLER_COLORS[ci % SELLER_COLORS.length];
                return (
                  <tr key={`csh-${cashier}`}>
                    <td style={{ ...TD_LABEL, fontWeight: 400, fontSize: 11, paddingLeft: 20, color: 'var(--text-2)' }}>{cashier || '(без кассира)'}</td>
                    {days.map(d => {
                      const v = d.by_cashier[cashier] ?? 0;
                      const bg = dayPlan != null && !d.is_day_off
                        ? (v >= dayPlan ? { background: 'var(--success-soft)' } : { background: 'var(--danger-soft)' })
                        : {};
                      return (
                        <td key={d.date} style={{ ...TD, fontSize: 11, ...dayBg(d), ...bg }}>
                          {v !== 0 && <div style={{ color: v > 0 ? sellerColor : 'var(--danger)' }}>{fmtT(v)}</div>}
                          {dayPlan != null && !d.is_day_off && (
                            <div style={{ fontSize: 9, color: 'var(--text-3)' }}>{fmtT(dayPlan)}</div>
                          )}
                        </td>
                      );
                    })}
                    <td style={{ ...TD_TOT, fontWeight: 600, fontSize: 11 }}>{fmtT(cashierTotal)}</td>
                  </tr>
                );
              })}
              {row('Накопл. ₸',  'sales_cumulative', fmtT, undefined, undefined, tots.sales_fact)}
              {row('Прогноз ₸',  'sales_forecast',   fmtT, undefined, undefined, forecastFinal)}
              {row('Бюджет ₸',   'budget',           fmtT, undefined, undefined, budgetTotal)}
              {textRow('На смене',  d => d.on_shift.join(', ') || '—')}
              {textRow('Выходной', d => d.is_day_off ? '✓' : '')}
            </tbody>
          </table>
        </div>
      )}

      {/* Charts */}
      {days.length > 0 && (
        <>
          {/* Money chart */}
          <div style={{ marginBottom: 24 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Деньги, ₸</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {MONEY_LINES.map(l => (
                <label key={l.key} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', padding: '2px 6px', borderRadius: 6, background: moneyChecks.includes(l.key) ? 'var(--success-soft)' : 'var(--surface-2)', border: `1px solid ${moneyChecks.includes(l.key) ? l.color : 'var(--border)'}` }}>
                  <input type="checkbox" checked={moneyChecks.includes(l.key)} onChange={() => toggleMoney(l.key)} style={{ accentColor: l.color, marginRight: 2 }} />
                  <span style={{ color: l.color }}>{l.name}</span>
                  {l.yAxisId === 'right' && <span style={{ fontSize: 10, color: 'var(--text-3)' }}>(R)</span>}
                </label>
              ))}
            </div>
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={chartBase} margin={{ top: 4, right: 48, left: 0, bottom: 28 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                {offDays.map((od, i) => <ReferenceArea key={i} x1={od.x1} x2={od.x2} fill="var(--surface-2)" fillOpacity={0.8} />)}
                <XAxis dataKey="idx" type="number" domain={[1, days.length]} ticks={days.map((_, i) => i + 1)} tick={<DayTick />} tickLine={false} height={32} />
                <YAxis yAxisId="left" tick={{ fontSize: 9 }} tickFormatter={v => (v / 1000).toFixed(0) + 'к'} width={40} />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 9 }} tickFormatter={v => (v / 1000).toFixed(0) + 'к'} width={40} label={{ value: '₸', angle: -90, position: 'insideRight', fontSize: 10 }} />
                <Tooltip content={<MoneyTooltip />} />
                {MONEY_LINES.filter(l => moneyChecks.includes(l.key)).map(l => (
                  <Line key={l.key} yAxisId={l.yAxisId ?? 'left'} dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={l.dashed ? 1.5 : 2} strokeDasharray={l.dashed ? '5 4' : undefined} dot={false} connectNulls={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Count chart */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Штуки</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {COUNT_LINES.map(l => (
                <label key={l.key} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', padding: '2px 6px', borderRadius: 6, background: countChecks.includes(l.key) ? 'var(--success-soft)' : 'var(--surface-2)', border: `1px solid ${countChecks.includes(l.key) ? l.color : 'var(--border)'}` }}>
                  <input type="checkbox" checked={countChecks.includes(l.key)} onChange={() => toggleCount(l.key)} style={{ accentColor: l.color, marginRight: 2 }} />
                  <span style={{ color: l.color }}>{l.name}</span>
                </label>
              ))}
            </div>
            <ResponsiveContainer width="100%" height={180}>
              <LineChart data={chartBase} margin={{ top: 4, right: 8, left: 0, bottom: 28 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                {offDays.map((od, i) => <ReferenceArea key={i} x1={od.x1} x2={od.x2} fill="var(--surface-2)" fillOpacity={0.8} />)}
                <XAxis dataKey="idx" type="number" domain={[1, days.length]} ticks={days.map((_, i) => i + 1)} tick={<DayTick />} tickLine={false} height={32} />
                <YAxis tick={{ fontSize: 9 }} width={30} />
                <Tooltip content={<CountTooltip />} />
                {COUNT_LINES.filter(l => countChecks.includes(l.key)).map(l => (
                  <Line key={l.key} dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={l.dashed ? 1.5 : 2} strokeDasharray={l.dashed ? '5 4' : undefined} dot={false} connectNulls={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}

      {/* Day edit modal */}
      {editDay && (
        <div style={s.overlay} onClick={() => setEditDay(null)}>
          <div style={{ ...s.modal, maxHeight: '85vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <h3 style={s.mh3}>
              {editDay.date.split('-').reverse().join('.')} — {DOW_RU[new Date(editDay.date).getDay()]}
            </h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, cursor: 'pointer' }}>
                <input type="checkbox" checked={dIsOff} onChange={e => setDIsOff(e.target.checked)} />
                Выходной день
              </label>
            </div>
            {!dIsOff && (
              <>
                <MField label="Бюджет ₸">
                  <input type="number" style={s.inp} value={dBudget} onChange={e => setDBudget(e.target.value)} placeholder="—" />
                </MField>
                <MField label="Лиды план (переопределить)">
                  <input type="number" style={s.inp} value={dLeadsPlan} onChange={e => setDLeadsPlan(e.target.value)} placeholder={`авто: ${editDay.leads_plan}`} />
                </MField>
                <MField label="Выручка план ₸ (переопределить)">
                  <input type="number" style={s.inp} value={dSalesPlan} onChange={e => setDSalesPlan(e.target.value)} placeholder={`авто: ${editDay.sales_plan}`} />
                </MField>
                {staff.length > 0 && (
                  <MField label="На смене">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                      {staff.map(name => (
                        <label key={name} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                          <input type="checkbox"
                            checked={dOnShift.includes(name)}
                            onChange={e => setDOnShift(prev => e.target.checked ? [...prev, name] : prev.filter(n => n !== name))}
                          />
                          {name}
                        </label>
                      ))}
                    </div>
                  </MField>
                )}
              </>
            )}
            <div style={s.mBtns}>
              <button style={s.cancelBtn} onClick={() => setEditDay(null)}>Отмена</button>
              <button style={s.saveBtn} onClick={saveDayInput} disabled={daySaving}>{daySaving ? 'Сохранение…' : 'Сохранить'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Payroll section ───────────────────────────────────────────────────────────

function PayrollSection() {
  const MONTH_NAMES = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

  const [month, setMonth] = useState<string>(() => {
    const d = new Date(Date.now() + 5 * 3600_000);
    const day = d.getUTCDate(), m = d.getUTCMonth(), y = d.getUTCFullYear();
    if (day <= 5) {
      const pm = m === 0 ? 12 : m, py = m === 0 ? y - 1 : y;
      return `${py}-${String(pm).padStart(2,'0')}`;
    }
    return `${y}-${String(m+1).padStart(2,'0')}`;
  });

  interface DrillItem { name: string|null; amount: number; date: string|null; is_refund: boolean; orig_date?: string|null }
  interface EmpSettings { shift_rate: number; shifts_count: number|null; new_sales_pct: number; renewal_pct: number; goods_pct: number; plan_bonus: number; plan_bonus_on: boolean; premium: number; deduction: number; advance: number; note: string|null }
  interface PayrollRow {
    employee: string; display_name: string; hidden: boolean; is_draft: boolean;
    new_sales: number; renewals: number; goods: number;
    new_items: DrillItem[]; renewal_items: DrillItem[]; goods_items: DrillItem[];
    fact_sales: number; plan_amount: number|null; plan_pct: number|null;
    plan_bonus_on: boolean;
    shifts_from_schedule: number; settings: EmpSettings;
    shifts_amt: number; new_pct_amt: number; renewal_pct_amt: number; goods_pct_amt: number;
    plan_bonus_amt: number; total_earned: number; to_pay: number;
  }
  interface PayrollData {
    month: string; closed: boolean; closed_by?: string; closed_at?: string;
    rows: PayrollRow[];
    totals: { new_sales: number; renewals: number; goods: number; shifts_amt: number; total_earned: number; to_pay: number };
    overall_plan_fact?: number; overall_plan_amount?: number | null; overall_plan_achieved?: boolean;
  }

  const [data, setData] = useState<PayrollData|null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string|null>(null);
  const [saving, setSaving] = useState(false);
  const [editCell, setEditCell] = useState<{employee:string; field:string; value:string}|null>(null);
  const [drill, setDrill] = useState<{employee:string; label:string; items:DrillItem[]}|null>(null);
  const [confirming, setConfirming] = useState<'close'|'reopen'|null>(null);
  const [showHidden, setShowHidden] = useState(() => { try { return localStorage.getItem('payroll-show-hidden') === '1'; } catch { return false; } });

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const r = await fetch(`/kviz/api/payroll?month=${month}`, { credentials:'include' });
      const d = await r.json();
      if (!r.ok) { setErr(d.error ?? 'Ошибка'); return; }
      setData(d);
    } catch { setErr('Ошибка соединения'); }
    finally { setLoading(false); }
  }, [month]);

  useEffect(() => { load(); }, [load]);

  function navMonth(dir: 1|-1) {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + dir, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`);
  }

  async function saveCell() {
    if (!editCell || saving) return;
    setSaving(true); setErr(null);
    const val = editCell.value.trim();
    const body: Record<string, unknown> = { month, employee: editCell.employee };
    body[editCell.field] = editCell.field === 'note' ? (val || null) : (val === '' ? null : Number(val));
    const r = await fetch('/kviz/api/payroll/employee', {
      method: 'PUT', credentials:'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    setSaving(false);
    if (r.ok) { setEditCell(null); load(); }
    else { const d = await r.json(); setErr(d.error ?? 'Ошибка сохранения'); }
  }

  async function doClose() {
    setSaving(true);
    const r = await fetch('/kviz/api/payroll/close', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json'}, body:JSON.stringify({month}) });
    setSaving(false); setConfirming(null);
    if (r.ok) load(); else { const d = await r.json(); setErr(d.error ?? 'Ошибка закрытия'); }
  }

  async function doReopen() {
    setSaving(true);
    const r = await fetch('/kviz/api/payroll/reopen', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json'}, body:JSON.stringify({month}) });
    setSaving(false); setConfirming(null);
    if (r.ok) load(); else { const d = await r.json(); setErr(d.error ?? 'Ошибка открытия'); }
  }

  function downloadXlsx() {
    if (!data) return;
    const rows = data.rows.map(r => ({
      'Сотрудник': r.employee,
      'Смен': r.settings.shifts_count ?? r.shifts_from_schedule,
      'Ставка': r.settings.shift_rate,
      'Итого смены': r.shifts_amt,
      'База новые': r.new_sales,
      '% новые': r.settings.new_sales_pct,
      'Новые ₸': r.new_pct_amt,
      'База продл.': r.renewals,
      '% продл.': r.settings.renewal_pct,
      'Продл. ₸': r.renewal_pct_amt,
      'База товары': r.goods,
      '% товары': r.settings.goods_pct,
      'Товары ₸': r.goods_pct_amt,
      'Факт ₸': r.fact_sales,
      'План ₸': r.plan_amount ?? '',
      '% плана': r.plan_pct != null ? `${r.plan_pct}%` : '',
      'Бонус план': r.plan_bonus_amt,
      'Премия': r.settings.premium,
      'Удержание': r.settings.deduction,
      'Итого': r.total_earned,
      'Аванс': r.settings.advance,
      'К выплате': r.to_pay,
      'Заметка': r.settings.note ?? '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Зарплата');
    XLSX.writeFile(wb, `payroll_${month}.xlsx`);
  }

  const fmt = (n: number) => n.toLocaleString('ru');
  const closed = data?.closed ?? false;
  const monthLabel = MONTH_NAMES[parseInt(month.slice(5,7)) - 1] + ' ' + month.slice(0,4);

  const thSt: React.CSSProperties = { padding: '6px 8px', border: '1px solid var(--border)', fontWeight: 700, fontSize: 11, color: 'var(--text)', whiteSpace: 'nowrap', background: 'var(--surface-2)', textAlign: 'center' };
  const th2St: React.CSSProperties = { ...thSt, fontWeight: 600, fontSize: 10, color: 'var(--text-2)', background: 'var(--surface-2)' };
  const tdSt: React.CSSProperties = { padding: '5px 7px', border: '1px solid var(--border)', fontSize: 12, textAlign: 'right', verticalAlign: 'middle' };
  const tdLSt: React.CSSProperties = { ...tdSt, textAlign: 'left' };

  function renderCell(employee: string, field: string, value: string|number|null, locked: boolean) {
    const active = editCell?.employee === employee && editCell?.field === field;
    if (active) {
      return (
        <input
          autoFocus
          style={{ width: 64, fontSize: 12, padding: '2px 4px', border: '1px solid var(--primary)', borderRadius: 4, textAlign: 'right', fontFamily: 'inherit' }}
          value={editCell!.value}
          onChange={e => setEditCell({ ...editCell!, value: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter') saveCell(); if (e.key === 'Escape') setEditCell(null); }}
          disabled={saving}
        />
      );
    }
    const display = value === null || value === '' ? '—' : String(value);
    return (
      <span
        style={{ cursor: locked ? 'default' : 'pointer', padding: '1px 3px', borderRadius: 3, color: locked ? undefined : 'var(--accent)', fontSize: 12,
          borderBottom: locked ? undefined : '1px dotted var(--accent)' }}
        onClick={() => { if (!locked) setEditCell({ employee, field, value: value == null ? '' : String(value) }); }}
      >{display}</span>
    );
  }

  return (
    <div style={{ padding: '12px 16px', overflow: 'auto', height: 'calc(100vh - 56px)', fontFamily: "'Manrope',system-ui,sans-serif" }}>
      <style>{`
        @media (max-width: 500px) { .pr-wide { display: none !important; } .pr-cards { display: block !important; } }
        @media (min-width: 501px) { .pr-cards { display: none !important; } }
      `}</style>

      {/* Header */}
      <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:14, flexWrap:'wrap' }}>
        <div style={{ display:'flex', alignItems:'center', gap:2 }}>
          <button style={{ background:'none', border:'1px solid var(--border)', borderRadius:6, width:28, height:28, cursor:'pointer', fontSize:16, fontFamily:'inherit' }} onClick={() => navMonth(-1)}>‹</button>
          <span style={{ fontWeight:700, fontSize:15, minWidth:150, textAlign:'center' }}>{monthLabel}</span>
          <button style={{ background:'none', border:'1px solid var(--border)', borderRadius:6, width:28, height:28, cursor:'pointer', fontSize:16, fontFamily:'inherit' }} onClick={() => navMonth(1)}>›</button>
        </div>
        {data && (
          closed
            ? <span style={{ background:'var(--warning-soft)', color:'var(--warning)', borderRadius:6, padding:'3px 10px', fontSize:12, fontWeight:600 }}>
                Закрыт {fmtDate(data.closed_at!.slice(0,10))} · {data.closed_by}
              </span>
            : <span style={{ background:'var(--success-soft)', color:'var(--success)', borderRadius:6, padding:'3px 10px', fontSize:12, fontWeight:600 }}>Открыт</span>
        )}
        {data && !closed && <button style={s.saveBtn} onClick={() => setConfirming('close')} disabled={saving}>Закрыть месяц</button>}
        {data && closed && <button style={s.cancelBtn} onClick={() => setConfirming('reopen')} disabled={saving}>Открыть заново</button>}
        <button style={{ ...s.csvBtn, marginLeft:'auto' }} onClick={downloadXlsx} disabled={!data}>Скачать xlsx</button>
      </div>

      {err && <div style={s.errBox}>{err}</div>}
      {loading && <div style={{ color:'var(--text-2)', fontSize:13 }}>Загрузка…</div>}

      {data && data.overall_plan_amount != null && (
        <div style={{ background: data.overall_plan_achieved ? 'var(--success-soft)' : 'var(--danger-soft)', border: `1px solid ${data.overall_plan_achieved ? 'var(--success)' : 'var(--danger)'}`, borderRadius: 8, padding: '8px 14px', marginBottom: 12, fontSize: 13, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700 }}>Общий план студии:</span>
          <span style={{ color: data.overall_plan_achieved ? 'var(--success)' : 'var(--danger)', fontWeight: 700 }}>
            {fmt(data.overall_plan_fact ?? 0)} / {fmt(data.overall_plan_amount)} ₸
          </span>
          <span style={{ color: data.overall_plan_achieved ? 'var(--success)' : 'var(--danger)' }}>
            {data.overall_plan_achieved ? '✓ выполнен (бонусы начислены)' : '✗ не выполнен (бонусы не начислены)'}
          </span>
        </div>
      )}

      {data && (
        <>
          <div style={{ display:'flex', gap:8, marginBottom:8, alignItems:'center' }}>
            <label style={{ display:'flex', gap:6, alignItems:'center', fontSize:12, cursor:'pointer', color:'var(--text-2)' }}>
              <input type="checkbox" checked={showHidden} onChange={e => { setShowHidden(e.target.checked); try { localStorage.setItem('payroll-show-hidden', e.target.checked ? '1' : '0'); } catch {} }} />
              Показать скрытых сотрудников
            </label>
          </div>
          {/* Wide table */}
          <div className="pr-wide" style={{ overflowX:'auto', marginBottom:16 }}>
            <table style={{ borderCollapse:'collapse', fontSize:12, minWidth:900 }}>
              <thead>
                <tr>
                  <th style={{ ...thSt, minWidth:120 }} rowSpan={2}>Сотрудник</th>
                  <th style={thSt} colSpan={3}>Смены</th>
                  <th style={thSt} colSpan={3}>Новые</th>
                  <th style={thSt} colSpan={3}>Продления</th>
                  <th style={thSt} colSpan={3}>Товары</th>
                  <th style={thSt} colSpan={3}>План</th>
                  <th style={thSt} rowSpan={2}>Премия</th>
                  <th style={thSt} rowSpan={2}>Удерж.</th>
                  <th style={thSt} rowSpan={2}>Итого</th>
                  <th style={thSt} rowSpan={2}>Аванс</th>
                  <th style={thSt} rowSpan={2}>К выплате</th>
                </tr>
                <tr>
                  <th style={th2St}>кол-во</th><th style={th2St}>ставка</th><th style={th2St}>₸</th>
                  <th style={th2St}>база</th><th style={th2St}>%</th><th style={th2St}>₸</th>
                  <th style={th2St}>база</th><th style={th2St}>%</th><th style={th2St}>₸</th>
                  <th style={th2St}>база</th><th style={th2St}>%</th><th style={th2St}>₸</th>
                  <th style={th2St}>факт/план</th><th style={th2St}>%</th><th style={th2St}>бонус</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.filter(r => showHidden || !r.hidden).map(row => (
                  <tr key={row.employee} style={{ background: row.is_draft ? 'var(--warning-soft)' : 'var(--surface)', opacity: row.hidden ? 0.6 : 1 }}>
                    <td style={tdLSt}>
                      {row.display_name || row.employee}
                      {row.hidden && <span style={{ color:'var(--text-3)', fontSize:10, marginLeft:4 }} title="Скрыт в отчётах">👁</span>}
                      {row.is_draft && <span style={{ color:'var(--warning)', fontSize:10, marginLeft:4 }} title="Настройки из предыдущего месяца">●</span>}
                    </td>
                    {/* Смены */}
                    <td style={tdSt}>
                      {renderCell(row.employee, 'shifts_count', row.settings.shifts_count, closed)}
                      {row.settings.shifts_count == null && (
                        <span style={{ color:'var(--text-3)', fontSize:10, marginLeft:3 }} title="Подсчитано из «На смене»">({row.shifts_from_schedule})</span>
                      )}
                    </td>
                    <td style={tdSt}>{renderCell(row.employee, 'shift_rate', row.settings.shift_rate, closed)}</td>
                    <td style={tdSt}>{fmt(row.shifts_amt)}</td>
                    {/* Новые */}
                    <td style={{ ...tdSt, color:'var(--accent)', cursor:'pointer', textDecoration:'underline dotted' }}
                      onClick={() => setDrill({ employee: row.employee, label:'Новые', items: row.new_items })}>
                      {fmt(row.new_sales)}
                    </td>
                    <td style={tdSt}>{renderCell(row.employee, 'new_sales_pct', row.settings.new_sales_pct, closed)}</td>
                    <td style={tdSt}>{fmt(row.new_pct_amt)}</td>
                    {/* Продления */}
                    <td style={{ ...tdSt, color:'var(--accent)', cursor:'pointer', textDecoration:'underline dotted' }}
                      onClick={() => setDrill({ employee: row.employee, label:'Продления', items: row.renewal_items })}>
                      {fmt(row.renewals)}
                    </td>
                    <td style={tdSt}>{renderCell(row.employee, 'renewal_pct', row.settings.renewal_pct, closed)}</td>
                    <td style={tdSt}>{fmt(row.renewal_pct_amt)}</td>
                    {/* Товары */}
                    <td style={{ ...tdSt, color:'var(--accent)', cursor:'pointer', textDecoration:'underline dotted' }}
                      onClick={() => setDrill({ employee: row.employee, label:'Товары', items: row.goods_items })}>
                      {fmt(row.goods)}
                    </td>
                    <td style={tdSt}>{renderCell(row.employee, 'goods_pct', row.settings.goods_pct, closed)}</td>
                    <td style={tdSt}>{fmt(row.goods_pct_amt)}</td>
                    {/* План */}
                    <td style={tdSt}>
                      <span style={{ color: row.plan_amount != null ? (row.plan_achieved ? 'var(--success)' : 'var(--danger)') : undefined }}>{fmt(row.fact_sales)}</span>
                      {row.plan_amount != null && <span style={{ color:'var(--text-3)' }}>/{fmt(row.plan_amount)}</span>}
                    </td>
                    <td style={tdSt}>{row.plan_pct != null ? `${row.plan_pct}%` : '—'}</td>
                    <td style={tdSt}>
                      <label style={{ display:'flex', alignItems:'center', gap:3, justifyContent:'flex-end', fontSize:11, cursor: closed ? 'default' : 'pointer' }}>
                        <input type="checkbox" checked={row.plan_bonus_on} disabled={closed}
                          onChange={async e => {
                            await fetch('/kviz/api/payroll/employee', { method:'PUT', credentials:'include', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ month, employee: row.employee, plan_bonus_on: e.target.checked }) });
                            load();
                          }} />
                        <span>{renderCell(row.employee, 'plan_bonus', row.settings.plan_bonus, closed)}</span>
                      </label>
                      {row.plan_bonus_amt > 0 && <span style={{ color:'var(--success)', fontSize:10 }}> ✓</span>}
                    </td>
                    <td style={tdSt}>{renderCell(row.employee, 'premium', row.settings.premium, closed)}</td>
                    <td style={tdSt}>{renderCell(row.employee, 'deduction', row.settings.deduction, closed)}</td>
                    <td style={{ ...tdSt, fontWeight:700 }}>{fmt(row.total_earned)}</td>
                    <td style={tdSt}>{renderCell(row.employee, 'advance', row.settings.advance, closed)}</td>
                    <td style={{ ...tdSt, fontWeight:700, color:'var(--primary)' }}>{fmt(row.to_pay)}</td>
                  </tr>
                ))}
                <tr style={{ background:'var(--surface-2)', fontWeight:700 }}>
                  <td style={tdLSt}>Итого</td>
                  <td style={tdSt} colSpan={2}></td>
                  <td style={tdSt}>{fmt(data.totals.shifts_amt)}</td>
                  <td style={tdSt}>{fmt(data.totals.new_sales)}</td>
                  <td style={tdSt} colSpan={2}></td>
                  <td style={tdSt}>{fmt(data.totals.renewals)}</td>
                  <td style={tdSt} colSpan={2}></td>
                  <td style={tdSt}>{fmt(data.totals.goods)}</td>
                  <td style={tdSt} colSpan={7}></td>
                  <td style={tdSt}>{fmt(data.totals.total_earned)}</td>
                  <td style={tdSt}></td>
                  <td style={{ ...tdSt, color:'var(--primary)' }}>{fmt(data.totals.to_pay)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="pr-cards">
            {data.rows.filter(r => showHidden || !r.hidden).map(row => (
              <div key={row.employee} style={{ background:'var(--surface)', borderRadius:10, padding:'12px 14px', marginBottom:8, boxShadow:'0 1px 3px rgba(0,0,0,0.06)', opacity: row.hidden ? 0.6 : 1 }}>
                <div style={{ fontWeight:700, fontSize:14, marginBottom:6 }}>
                  {row.display_name || row.employee}
                  {row.hidden && <span style={{ color:'var(--text-3)', fontSize:10, marginLeft:4 }}>👁</span>}
                  {row.is_draft && <span style={{ color:'var(--warning)', fontSize:10, marginLeft:4 }}>● черновик</span>}
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'3px 12px', fontSize:12, color:'var(--text)' }}>
                  <span>Смены: {row.settings.shifts_count ?? row.shifts_from_schedule} × {fmt(row.settings.shift_rate)} = <b>{fmt(row.shifts_amt)}</b></span>
                  <span>Новые: {fmt(row.new_sales)} · {row.settings.new_sales_pct}% · <b>{fmt(row.new_pct_amt)}</b></span>
                  <span>Продл.: {fmt(row.renewals)} · {row.settings.renewal_pct}% · <b>{fmt(row.renewal_pct_amt)}</b></span>
                  <span>Товары: {fmt(row.goods)} · {row.settings.goods_pct}% · <b>{fmt(row.goods_pct_amt)}</b></span>
                  <span>
                    Бонус план: {row.plan_bonus_on ? '✓' : '—'}
                    {row.plan_bonus_amt > 0 && <b style={{ color:'var(--success)' }}> +{fmt(row.plan_bonus_amt)}</b>}
                  </span>
                  <span>Премия: {fmt(row.settings.premium)} · Удерж.: {fmt(row.settings.deduction)}</span>
                  <span style={{ fontWeight:700 }}>Итого: {fmt(row.total_earned)} ₸</span>
                  <span style={{ fontWeight:700, color:'var(--primary)' }}>К выплате: {fmt(row.to_pay)} ₸</span>
                </div>
                {row.settings.note && <div style={{ color:'var(--text-2)', fontSize:11, marginTop:4 }}>{row.settings.note}</div>}
              </div>
            ))}
          </div>
        </>
      )}

      {/* Drill popup */}
      {drill && (
        <div style={s.overlay} onClick={e => { if (e.target === e.currentTarget) setDrill(null); }}>
          <div style={s.modal}>
            <div style={{ fontWeight:700, fontSize:15, marginBottom:12 }}>{drill.employee} — {drill.label}</div>
            {drill.items.length === 0
              ? <div style={{ color:'var(--text-3)', fontSize:13 }}>Нет операций</div>
              : drill.items.map((it, i) => (
                  <div key={i} style={{ display:'flex', justifyContent:'space-between', padding:'5px 0', borderBottom:'1px solid var(--border)', fontSize:13, gap:8 }}>
                    <span>
                      {it.is_refund && <span style={{ color:'var(--danger)', marginRight:4 }}>↩</span>}
                      {it.name ?? '—'}
                      {it.date && <span style={{ color:'var(--text-3)', fontSize:11, marginLeft:4 }}>{fmtDate(it.date)}</span>}
                      {it.is_refund && it.orig_date && <span style={{ color:'var(--text-3)', fontSize:11 }}> (прод. {fmtDate(it.orig_date)})</span>}
                    </span>
                    <span style={{ fontWeight:600, color: it.amount < 0 ? 'var(--danger)' : 'var(--success)', whiteSpace:'nowrap' }}>
                      {it.amount >= 0 ? '+' : ''}{fmt(it.amount)} ₸
                    </span>
                  </div>
                ))
            }
            <button style={{ ...s.cancelBtn, marginTop:14 }} onClick={() => setDrill(null)}>Закрыть</button>
          </div>
        </div>
      )}

      {/* Confirm close / reopen */}
      {confirming && (
        <div style={s.overlay}>
          <div style={{ ...s.modal, maxWidth:340 }}>
            <div style={s.mh3}>{confirming === 'close' ? 'Закрыть месяц?' : 'Открыть заново?'}</div>
            <div style={{ color:'var(--text-2)', fontSize:13, marginBottom:20 }}>
              {confirming === 'close'
                ? 'Данные зафиксируются. Редактирование заблокируется.'
                : 'Месяц будет открыт снова. Редактирование разблокируется.'}
            </div>
            <div style={s.mBtns}>
              <button style={s.cancelBtn} onClick={() => setConfirming(null)} disabled={saving}>Отмена</button>
              <button style={s.saveBtn} onClick={confirming === 'close' ? doClose : doReopen} disabled={saving}>
                {saving ? 'Подождите…' : confirming === 'close' ? 'Закрыть' : 'Открыть'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── TBU Section ───────────────────────────────────────────────────────────────

function TbuSection() {
  const [mode, setMode]     = useState<'week'|'month'>('week');
  const [salary, setSalary] = useState<'max'|'current'>('max');
  const [data, setData]     = useState<TbuData|null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr]         = useState('');
  const [editing, setEditing] = useState<Record<string, string>>({});
  const fmt = (n: number) => Math.round(n).toLocaleString('ru');

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const r = await fetch(`/kviz/api/fin/tbu?mode=${mode}&salary=${salary}`, { credentials:'include' });
      if (r.status === 401) { window.parent?.postMessage({ type:'auth-required' }, '*'); return; }
      const j = await r.json();
      if (!r.ok) { setErr(j.error || 'Ошибка'); return; }
      setData(j);
    } catch { setErr('Ошибка сети'); } finally { setLoading(false); }
  }, [mode, salary]);

  useEffect(() => { load(); }, [load]);

  async function saveWeekInput(period: TbuPeriod, itemId: string, val: string) {
    const amount = val.trim() === '' ? null : Number(val.replace(/\s/g, ''));
    await fetch('/kviz/api/fin/week-input', {
      method: 'PUT', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ week_start: period.from, item_id: itemId, amount }),
    });
    load();
  }

  const last = data?.periods[data.periods.length - 1];

  const wfData = last?.waterfall.map(w => ({
    name: w.name,
    base: w.is_milestone ? 0 : Math.min(w.running, w.running - w.value),
    delta: Math.abs(w.value),
    is_milestone: w.is_milestone,
    negative: !w.is_milestone && w.value < 0,
  })) ?? [];

  const trendData = data?.periods.map(p => ({
    name: p.label, revenue: p.revenue, tbu: p.tbu ?? 0, result: p.result,
  })) ?? [];

  const thSt: React.CSSProperties = { padding:'6px 8px', border:'1px solid var(--border)', fontWeight:700, fontSize:11, color:'var(--text)', whiteSpace:'nowrap', background:'var(--surface-2)', textAlign:'center' };
  const tdSt: React.CSSProperties = { padding:'5px 7px', border:'1px solid var(--border)', fontSize:12, textAlign:'right', verticalAlign:'middle' };
  const tdLSt: React.CSSProperties = { ...tdSt, textAlign:'left' };

  const tiles = last ? [
    { label:'Выручка',           val: fmt(last.revenue) + ' ₸' },
    { label:'Маржинальный доход',val: fmt(last.marginal_income) + ' ₸' },
    { label:'СКД',               val: fmt(last.skd) + ' ₸' },
    { label:'Итог',              val: fmt(last.result) + ' ₸', color: last.result >= 0 ? 'var(--success)' : 'var(--danger)' },
    { label:'ТБУ',               val: last.tbu != null ? fmt(last.tbu) + ' ₸' : '—' },
    { label:'Выполнение ТБУ',    val: last.tbu_pct != null ? `${last.tbu_pct}%` : '—',
      color: last.tbu_pct != null ? (last.tbu_pct >= 100 ? 'var(--success)' : last.tbu_pct >= 80 ? 'var(--warning)' : 'var(--danger)') : undefined },
  ] : [];

  return (
    <div style={s.section}>
      {/* Controls */}
      <div style={{ marginBottom:16, display:'flex', gap:8, flexWrap:'wrap', alignItems:'center' }}>
        <div style={{ display:'flex', border:'1px solid var(--border)', borderRadius:8, overflow:'hidden' }}>
          {(['week','month'] as const).map(m => (
            <button key={m} onClick={() => setMode(m)} style={{ padding:'6px 14px', border:'none', cursor:'pointer', fontFamily:'inherit', fontSize:13, background: mode===m ? 'var(--primary)' : 'var(--surface)', color: mode===m ? 'var(--surface)' : 'var(--text)', fontWeight: mode===m ? 700 : 400 }}>
              {m === 'week' ? 'По неделям' : 'По месяцам'}
            </button>
          ))}
        </div>
        <div style={{ display:'flex', border:'1px solid var(--border)', borderRadius:8, overflow:'hidden' }}>
          {(['max','current'] as const).map(sm => (
            <button key={sm} onClick={() => setSalary(sm)} style={{ padding:'6px 14px', border:'none', cursor:'pointer', fontFamily:'inherit', fontSize:13, background: salary===sm ? 'var(--accent)' : 'var(--surface)', color: salary===sm ? 'var(--surface)' : 'var(--text)', fontWeight: salary===sm ? 700 : 400 }}>
              {sm === 'max' ? 'Макс. зарплата' : 'Факт зарплаты'}
            </button>
          ))}
        </div>
        <button onClick={load} style={{ padding:'6px 12px', border:'1px solid var(--border)', borderRadius:8, background:'var(--surface)', cursor:'pointer', fontFamily:'inherit', fontSize:13 }}>↻</button>
        {loading && <span style={{ fontSize:12, color:'var(--text-3)' }}>Загрузка…</span>}
        {err && <span style={{ fontSize:12, color:'var(--danger)' }}>{err}</span>}
      </div>

      {last && (
        <>
          {/* Tiles */}
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(150px,1fr))', gap:10, marginBottom:20 }}>
            {tiles.map(t => (
              <div key={t.label} style={{ background:'var(--surface)', borderRadius:10, padding:'12px 14px', boxShadow:'0 1px 3px rgba(0,0,0,0.06)' }}>
                <div style={{ fontSize:11, color:'var(--text-2)', marginBottom:4 }}>{t.label}</div>
                <div style={{ fontSize:16, fontWeight:700, color: t.color ?? 'var(--text)' }}>{t.val}</div>
                {t.label === 'Выручка' && <div style={{ fontSize:10, color:'var(--text-3)' }}>{last.label}</div>}
              </div>
            ))}
          </div>

          {/* Waterfall */}
          <div style={{ background:'var(--surface)', borderRadius:12, padding:'16px', marginBottom:20, boxShadow:'0 1px 3px rgba(0,0,0,0.06)' }}>
            <div style={{ fontWeight:700, fontSize:13, marginBottom:12, color:'var(--text)' }}>Каскад — {last.label}</div>
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={wfData} margin={{ top:0, right:10, left:10, bottom:50 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize:10 }} angle={-35} textAnchor="end" interval={0} />
                <YAxis tickFormatter={v => `${Math.round((v as number)/1000)}к`} tick={{ fontSize:10 }} />
                <Tooltip formatter={(v: unknown) => fmt(v as number) + ' ₸'} />
                <Bar dataKey="base" stackId="w" fill="transparent" isAnimationActive={false} />
                <Bar dataKey="delta" stackId="w" radius={[3,3,0,0]} isAnimationActive={false}>
                  {wfData.map((entry, i) => (
                    <Cell key={i} fill={entry.is_milestone ? 'var(--primary)' : entry.negative ? 'var(--danger)' : 'var(--success)'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Trend chart */}
          {trendData.length > 1 && (
            <div style={{ background:'var(--surface)', borderRadius:12, padding:'16px', marginBottom:20, boxShadow:'0 1px 3px rgba(0,0,0,0.06)' }}>
              <div style={{ fontWeight:700, fontSize:13, marginBottom:12, color:'var(--text)' }}>Динамика</div>
              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={trendData} margin={{ top:0, right:10, left:10, bottom:30 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={{ fontSize:10 }} angle={-25} textAnchor="end" interval={0} />
                  <YAxis tickFormatter={v => `${Math.round((v as number)/1000)}к`} tick={{ fontSize:10 }} />
                  <Tooltip formatter={(v: unknown) => fmt(v as number) + ' ₸'} />
                  <Legend />
                  <Line dataKey="revenue" name="Выручка" stroke="var(--primary)" strokeWidth={2} dot={false} />
                  <Line dataKey="tbu"     name="ТБУ"     stroke="var(--danger)" strokeWidth={2} strokeDasharray="5 5" dot={false} />
                  <Line dataKey="result"  name="Итог"    stroke="var(--accent)" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </>
      )}

      {/* Table */}
      {data && (
        <div style={{ background:'var(--surface)', borderRadius:12, boxShadow:'0 1px 3px rgba(0,0,0,0.06)', overflow:'auto' }}>
          <table style={{ borderCollapse:'collapse', fontSize:12, minWidth: data.periods.length * 100 + 200 }}>
            <thead>
              <tr>
                <th style={{ ...thSt, minWidth:180, textAlign:'left', position:'sticky', left:0, zIndex:2 }}>Показатель</th>
                {data.periods.map(p => <th key={p.from} style={{ ...thSt, minWidth:90 }}>{p.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.table_rows.map(row => (
                <tr key={row.id} style={{ background: row.is_milestone ? 'var(--success-soft)' : 'var(--surface)', fontWeight: row.is_milestone ? 700 : 400 }}>
                  <td style={{ ...tdLSt, position:'sticky', left:0, background: row.is_milestone ? 'var(--success-soft)' : 'var(--surface)', zIndex:1, paddingLeft: 8 + row.indent * 16 }}>
                    {row.name}
                  </td>
                  {data.periods.map((p, pi) => {
                    const edKey = `${p.from}_${row.item_id}`;
                    const isEditable = mode === 'week' && row.kind === 'week' && !!row.item_id;
                    const val = row.values[pi];
                    if (isEditable) {
                      const draft = editing[edKey];
                      return (
                        <td key={p.from} style={{ ...tdSt, padding:'2px 4px' }}>
                          <input type="number" value={draft !== undefined ? draft : (val ?? '')}
                            style={{ width:80, fontSize:11, padding:'2px 4px', border:'1px solid var(--border)', borderRadius:4, textAlign:'right' as const, fontFamily:'inherit' }}
                            onChange={e => setEditing(prev => ({ ...prev, [edKey]: e.target.value }))}
                            onBlur={() => {
                              if (draft !== undefined) {
                                saveWeekInput(p, row.item_id!, draft);
                                setEditing(prev => { const n = { ...prev }; delete n[edKey]; return n; });
                              }
                            }}
                            onKeyDown={e => {
                              if (e.key === 'Enter' && draft !== undefined) {
                                saveWeekInput(p, row.item_id!, draft);
                                setEditing(prev => { const n = { ...prev }; delete n[edKey]; return n; });
                              }
                            }}
                          />
                        </td>
                      );
                    }
                    return (
                      <td key={p.from} style={{ ...tdSt, color: val != null && val < 0 ? 'var(--danger)' : undefined }}>
                        {val != null ? fmt(val) : '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function MField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4, marginTop: 12 }}>{label}</label>
      {children}
    </div>
  );
}

// ── Trial Peak Section ────────────────────────────────────────────────────────

interface TpPeriod { key: string; label: string; from: string; to: string; booked: number; scheduled: number; pr_by_visit: number; pr_by_booked: number }
interface TpHour   { key: string; booked: number; scheduled: number; pr_by_visit: number; pr_by_booked: number }
interface TpCell   { booked: number; scheduled: number; pr_by_visit: number; pr_by_booked: number }
interface TpDay    { date: string; label: string; cells: Record<string, TpCell>; total: TpCell }
interface TpPeaks  { period: { key: string; val: number }; hour: { key: string; val: number } }
interface TpData   { periods: TpPeriod[]; by_hour: TpHour[]; heatmap: TpDay[]; peaks: Record<string, TpPeaks>; availableSources: string[]; availableManagers: string[] }

const TP_HOUR_KEYS = ['до 08','08:00','09:00','10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00','20:00','21:00','22:00','23:00','после 23'];

function TpTile({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div style={{ background: 'var(--surface)', borderRadius: 12, padding: '10px 16px', minWidth: 110, boxShadow: '0 1px 3px rgba(0,0,0,0.06)', flex: '0 0 auto' }}>
      <div style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--primary)', lineHeight: 1.2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

function TrialPeakSection() {
  const [availSources, setAvailSrc] = useState<string[]>([]);
  const [availMgr, setAvailMgr]     = useState<string[]>([]);
  const { from, to, sources, manager, setManager, filterBar, sourceBar } = useFunnelFilters(availSources);
  const [data, setData]           = useState<TpData | null>(null);
  const [loading, setLoading]     = useState(false);
  const [group, setGroup]         = useState<'day'|'week'|'month'>('day');
  const [mode, setMode]           = useState<'booked'|'scheduled'|'all'>('booked');
  const [chartType, setChartType] = useState<'bar'|'line'|'hour'>('bar');
  const [filtersOpen, setFiltersOpen] = useState(() => window.innerWidth > 640);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ from, to, group });
      sources.forEach(src => sp.append('sources', src));
      if (manager) sp.set('manager', manager);
      const r = await fetch(`/kviz/api/metrics/trial-peak?${sp}`, { credentials: 'include' });
      if (!r.ok) return;
      const d: TpData = await r.json();
      setData(d);
      setAvailSrc(d.availableSources);
      setAvailMgr(d.availableManagers);
    } catch {} finally { setLoading(false); }
  }, [from, to, group, sources, manager]);

  useEffect(() => { load(); }, [load]);

  const totals = useMemo(() => data?.periods.reduce(
    (a, p) => ({ booked: a.booked+p.booked, scheduled: a.scheduled+p.scheduled, pr_by_visit: a.pr_by_visit+p.pr_by_visit, pr_by_booked: a.pr_by_booked+p.pr_by_booked }),
    { booked: 0, scheduled: 0, pr_by_visit: 0, pr_by_booked: 0 }
  ) ?? null, [data]);

  const chartData     = chartType === 'hour' ? (data?.by_hour ?? []) : (data?.periods ?? []);
  const xKey          = chartType === 'hour' ? 'key' : 'label';
  const showBooked    = mode !== 'scheduled';
  const showScheduled = mode !== 'booked';
  const hmMetric: keyof TpCell = mode === 'scheduled' ? 'scheduled' : 'booked';
  const hmMax    = data ? Math.max(1, ...data.heatmap.flatMap(d => Object.values(d.cells).map(c => c[hmMetric]))) : 1;
  const peaks    = data?.peaks;
  const mainPeak = mode === 'scheduled' ? peaks?.scheduled : peaks?.booked;
  const mainTotal = totals ? (mode === 'scheduled' ? totals.scheduled : totals.booked) : 0;
  const arrivedN  = totals ? (mode === 'scheduled' ? totals.pr_by_visit : totals.pr_by_booked) : 0;
  const arrivedPct = mainTotal > 0 ? Math.round((arrivedN / mainTotal) * 100) : null;
  const filterCount = sources.length + (manager ? 1 : 0);

  const TH: React.CSSProperties = { padding: '3px 5px', fontSize: 11, fontWeight: 600, color: 'var(--text-2)', whiteSpace: 'nowrap', textAlign: 'center' };

  return (
    <div style={s.section}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <button style={s.csvBtn} onClick={() => setFiltersOpen(v => !v)}>
          {filtersOpen ? '▲ Фильтры' : `▼ Фильтры${filterCount > 0 ? ` (${filterCount})` : ''}`}
        </button>
        <button style={s.csvBtn} onClick={load} disabled={loading}>{loading ? 'Загрузка…' : '↺ Обновить'}</button>
      </div>

      {filtersOpen && (
        <>
          {filterBar}
          <div style={{ marginBottom: 10 }}>
            <select value={manager} onChange={e => setManager(e.target.value)} style={{ ...s.dateInp, minWidth: 160 }}>
              <option value="">Все менеджеры</option>
              {availMgr.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {sourceBar}
        </>
      )}

      <div style={{ ...s.filterRow, marginBottom: 8 }}>
        {(['day','week','month'] as const).map(g => (
          <button key={g} style={{ ...s.chip, ...(group === g ? s.chipActive : {}) }} onClick={() => setGroup(g)}>
            {g === 'day' ? 'День' : g === 'week' ? 'Неделя' : 'Месяц'}
          </button>
        ))}
      </div>

      <div style={{ ...s.filterRow, marginBottom: 12 }}>
        {(['booked','scheduled','all'] as const).map(v => (
          <button key={v} style={{ ...s.chip, ...(mode === v ? s.chipActive : {}) }} onClick={() => setMode(v)}>
            {v === 'booked' ? 'По дню пробного' : v === 'scheduled' ? 'По дню записи' : 'Все три'}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        {(['bar','line','hour'] as const).map(ct => (
          <button key={ct} style={{ ...s.chip, ...(chartType === ct ? s.chipActive : {}) }} onClick={() => setChartType(ct)}>
            {ct === 'bar' ? 'Столбцы' : ct === 'line' ? 'Линия' : 'По часам'}
          </button>
        ))}
      </div>

      {totals && mode !== 'all' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
          <TpTile label="Всего за период" value={mainTotal} />
          {mainPeak && mainPeak.period.val > 0 && (
            <TpTile label="Пик" value={mainPeak.period.val} sub={mainPeak.period.key} />
          )}
          {mainPeak && mainPeak.hour.val > 0 && (
            <TpTile label="Пиковый час" value={mainPeak.hour.key} sub={`${mainPeak.hour.val} чел.`} />
          )}
          {arrivedPct !== null && (
            <TpTile label="Дошли" value={`${arrivedPct}%`} sub={`${arrivedN} чел.`} />
          )}
        </div>
      )}

      {!data && loading && <div style={s.empty}>Загрузка…</div>}
      {data && data.periods.length === 0 && !loading && <div style={s.empty}>Нет пробных за период</div>}

      {data && data.periods.length > 0 && (
        <>
          <div style={{ width: '100%', height: 240, marginBottom: 24 }}>
            <ResponsiveContainer>
              {chartType === 'line' ? (
                <LineChart data={chartData} margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey={xKey} tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} width={28} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  {showBooked    && <Line type="monotone" dataKey="booked"       stroke="var(--chart-1)" dot={false} name="Записали" />}
                  {showBooked    && <Line type="monotone" dataKey="pr_by_booked" stroke="var(--chart-3)" dot={false} name="Пришли (к)" strokeDasharray="4 2" />}
                  {showScheduled && <Line type="monotone" dataKey="scheduled"    stroke="var(--chart-2)" dot={false} name="Записаны" />}
                  {showScheduled && <Line type="monotone" dataKey="pr_by_visit"  stroke="var(--chart-3)" dot={false} name="Пришли" strokeDasharray="4 2" />}
                </LineChart>
              ) : (
                <BarChart data={chartData} margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey={xKey} tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} width={28} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  {showBooked    && <Bar dataKey="booked"       fill="var(--chart-1)" name="Записали" />}
                  {showBooked    && <Bar dataKey="pr_by_booked" fill="var(--chart-3)" name="Пришли (к)" />}
                  {showScheduled && <Bar dataKey="scheduled"    fill="var(--chart-2)" name="Записаны" />}
                  {showScheduled && <Bar dataKey="pr_by_visit"  fill="var(--chart-3)" name="Пришли" />}
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>

          <div style={s.sectionTitle}>
            Тепловая карта: {hmMetric === 'booked' ? 'записали' : 'запланировано'} по дням и часам
          </div>
          <div style={{ overflowX: 'auto', marginBottom: 24 }}>
            <table style={{ borderCollapse: 'collapse', fontSize: 11 }}>
              <thead>
                <tr>
                  <th style={{ ...TH, textAlign: 'left' as const, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 2, minWidth: 68 }}>День</th>
                  {TP_HOUR_KEYS.map(h => <th key={h} style={TH}>{h.includes(':') ? h.slice(0, 2) : h}</th>)}
                  <th style={{ ...TH, fontWeight: 700, color: 'var(--text)' }}>∑</th>
                </tr>
              </thead>
              <tbody>
                {data.heatmap.map(day => (
                  <tr key={day.date}>
                    <td style={{ padding: '2px 5px', fontSize: 11, fontWeight: 600, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, whiteSpace: 'nowrap' }}>
                      {day.label}
                    </td>
                    {TP_HOUR_KEYS.map(hk => {
                      const cell = day.cells[hk] ?? { booked: 0, scheduled: 0, pr_by_visit: 0, pr_by_booked: 0 };
                      const val  = cell[hmMetric];
                      const pct  = Math.round((val / hmMax) * 85);
                      return (
                        <td key={hk} style={{
                          ...TH,
                          background: val > 0 ? `color-mix(in srgb, var(--chart-1) ${pct}%, var(--surface))` : 'var(--surface)',
                          color: pct > 50 ? 'var(--surface)' : 'var(--text)',
                          borderRadius: 2,
                        }}>
                          {val || ''}
                        </td>
                      );
                    })}
                    <td style={{ ...TH, fontWeight: 700, color: 'var(--text)' }}>{day.total[hmMetric] || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s: Record<string, React.CSSProperties> = {
  root:         { height: '100vh', overflow: 'auto', background: 'var(--surface-2)', fontFamily: "'Manrope',system-ui,sans-serif", display: 'flex', flexDirection: 'column' },
  header:       { padding: '10px 16px', background: 'var(--surface)', borderBottom: '1px solid var(--border)', position: 'sticky', top: 0, zIndex: 10, flexShrink: 0 },
  title:        { fontSize: 16, fontWeight: 700 },
  backBtn:      { background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontWeight: 600, fontSize: 14, padding: '4px 0', fontFamily: 'inherit' },
  board:        { display: 'flex', alignItems: 'flex-start', padding: 0, overflowX: 'auto' },
  column:       { minWidth: 180, flex: '1 0 180px', borderRight: '1px solid var(--border)', paddingBottom: 24 },
  colTitle:     { padding: '12px 16px 8px', fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.06em' },
  colItem:      { display: 'block', width: '100%', background: 'none', border: 'none', borderBottom: '1px solid var(--border)', textAlign: 'left' as const, padding: '9px 16px', cursor: 'pointer', fontFamily: 'inherit' },
  colItemLabel: { display: 'block', fontSize: 14, fontWeight: 600, color: 'var(--text)' },
  colItemDesc:  { display: 'block', fontSize: 12, color: 'var(--text-3)', marginTop: 2 },
  section:      { padding: '12px 12px 32px' },
  filterRow:    { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 },
  dateInp:      { padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', outline: 'none' },
  loadBtn:      { padding: '8px 16px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
  csvBtn:       { padding: '8px 14px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' },
  chip:         { padding: '3px 10px', border: '1px solid var(--border)', borderRadius: 20, fontSize: 12, cursor: 'pointer', background: 'var(--surface)', fontFamily: 'inherit', color: 'var(--text)' },
  chipActive:   { background: 'var(--primary)', color: 'var(--surface)', border: '1px solid var(--primary)' },
  empty:        { color: 'var(--text-3)', fontSize: 13, padding: '12px 0' },
  rowTitle:     { fontSize: 14, fontWeight: 600, color: 'var(--text)' },
  rowMeta:      { fontSize: 12, color: 'var(--text-2)', marginTop: 2 },
  muted:        { fontWeight: 400, color: 'var(--text-2)' },
  warn:         { color: 'var(--danger)', marginLeft: 6 },
  editBtn:      { padding: '5px 12px', background: 'none', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 },
  sectionTitle: { fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 8 },
  totalRow:     { display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '5px 0', borderBottom: '1px solid var(--border)' },
  taskRow:      { background: 'var(--surface)', borderRadius: 10, padding: '8px 12px', marginBottom: 6, display: 'flex', gap: 10, alignItems: 'flex-start', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' },
  taskDate:     { fontSize: 12, fontWeight: 600, color: 'var(--text-2)', width: 60, flexShrink: 0, paddingTop: 2 },
  personChip:   { background: 'var(--info-soft)', color: 'var(--info)', borderRadius: 8, padding: '4px 10px', fontSize: 13, fontWeight: 600 },
  studioRow:    { background: 'var(--surface)', borderRadius: 10, padding: '10px 12px', marginBottom: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.05)' },
  studioField:  { display: 'flex', gap: 6, fontSize: 13, padding: '1px 0' },
  studioKey:    { color: 'var(--text-2)', flexShrink: 0 },
  studioVal:    { color: 'var(--text)' },
  overlay:      { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 },
  modal:        { background: 'var(--surface)', borderRadius: 16, padding: 24, width: 'min(440px,96vw)', maxHeight: '90vh', overflow: 'auto' },
  mh3:          { fontSize: 16, fontWeight: 700, margin: '0 0 16px' },
  inp:          { width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  mBtns:        { display: 'flex', gap: 8, marginTop: 20, justifyContent: 'flex-end' },
  cancelBtn:    { padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 8, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
  saveBtn:      { padding: '8px 18px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
  errBox:       { background: 'var(--danger-soft)', color: 'var(--danger)', padding: '8px 12px', borderRadius: 8, fontSize: 13, marginBottom: 12 },
};

// ══════════════════════════════════════════════════════════════════════════════
// Control Section — 5-standard manager quality report
// ══════════════════════════════════════════════════════════════════════════════

interface ControlScore {
  shift_date: string; owner_name: string; standard_num: number;
  result: string; violations_count: number; amount: number; is_final: boolean;
}
interface ControlViolation {
  id: string; dedup_key: string; shift_date: string; standard_num: number;
  check_code: string; owner_name: string | null; is_shared: boolean;
  entity_id: string; entity_label: string; entity_link: string | null;
  details: string; how_to_fix: string; status: string;
  fix_deadline: string; fixed_at: string | null;
  waived_by: string | null; waived_reason: string | null; created_at: string;
}
interface QualityReview {
  id: string; shift_date: string; manager_name: string; client_key: string;
  pick_reason: string; flag_no_facts: boolean; flag_no_outcome: boolean; flag_abandoned: boolean;
  c1_needs: boolean | null; c2_presented: boolean | null; c3_objections: boolean | null; c4_outcome: boolean | null;
  comment: string | null; reviewed_by: string | null; reviewed_at: string | null;
}
interface PersonSummary {
  person: string;
  days: Array<{
    date: string; earned: number;
    standards: Record<string, { result: string; violations: number; amount: number; is_final: boolean }>;
  }>;
  total_earned: number; total_old: number;
}

const STD_NAMES: Record<number, string> = {
  1: 'Скорость', 2: 'Качество', 3: 'Карточка', 4: 'База', 5: 'Посещения',
};

const STD_TIPS: Record<number, string> = {
  1: 'Скорость: первый контакт с новой заявкой в течение 5 мин (1 опоздание до 15 мин — прощается)',
  2: 'Качество: выяснила потребности · презентовала · отработала возражения · итог',
  3: 'Карточка: источник · менеджер · этап · задача ≤7 дней · причина отказа · комментарий по шаблону',
  4: 'База: заканчивается абонемент · истёк · нет визитов 7 дней · просроченные задачи',
  5: 'Посещения: не отмечены вовремя · без абонемента · по истёкшему абонементу',
};

const RESULT_ICON: Record<string, string> = {
  ok: '✅', fixed: '🔄', pending: '🟡', fail: '⚠️',
  not_reviewed: '⚪', off: '—', no_data: '▫️',
};

function fmtAmt(n: number) { return n.toLocaleString('ru-RU') + ' ₸'; }
function isoToLocalDate(iso: string) {
  return new Date(iso).toLocaleDateString('ru', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Asia/Yekaterinburg' });
}

// ── Control 2.0 temp test screen ──────────────────────────────────────────────

interface C2PayRow { id: string; shift_date: string; user_name: string; role: string; fixed_pay: number; variable_pay: number; total_pay: number; violated_points: number; is_final: boolean }
interface C2PointRow { id: string; shift_date: string; user_name: string; role: string; point_key: string; result: string; is_final: boolean }

function Control2Section() {
  const todayYek = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const [date, setDate] = useState(todayYek);
  const [role, setRole] = useState<'call_center' | 'consultant'>('call_center');
  const [pay, setPay] = useState<C2PayRow[]>([]);
  const [points, setPoints] = useState<C2PointRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function load() {
    setLoading(true); setErr('');
    try {
      const [payRes, violRes] = await Promise.all([
        fetch(`/kviz/api/control2/summary?role=${role}&from=${date}&to=${date}`, { credentials: 'include' }),
        fetch(`/kviz/api/control2/violations?date=${date}&role=${role}`, { credentials: 'include' }),
      ]);
      const payData = await payRes.json();
      const violData = await violRes.json();
      if (!payRes.ok) { setErr(payData.error || 'Ошибка загрузки'); setLoading(false); return; }
      setPay(Array.isArray(payData) ? payData : []);
      setPoints(Array.isArray(violData) ? violData : []);
    } catch (e) { setErr(String(e)); }
    setLoading(false);
  }

  useEffect(() => { load(); }, [date, role]); // eslint-disable-line react-hooks/exhaustive-deps

  const roleLabel = role === 'call_center' ? 'Call center' : 'Консультант';
  const fmtMoney = (n: number) => n.toLocaleString('ru-RU') + ' ₸';

  const RESULT_ICONS: Record<string, string> = {
    ok: '✅', fail: '❌', pending: '🟡', no_data: '▫️',
  };

  return (
    <div style={{ padding: '16px 20px', maxWidth: 1000 }}>
      <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 16 }}>Контроль 2.0 — тест</div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
        <input type="date" value={date} onChange={e => setDate(e.target.value)}
          style={{ padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit' }} />
        <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
          {(['call_center', 'consultant'] as const).map(r => (
            <button key={r} onClick={() => setRole(r)}
              style={{ padding: '7px 14px', border: 'none', background: role === r ? 'var(--primary)' : 'var(--surface)', color: role === r ? 'var(--surface)' : 'var(--text)', fontWeight: role === r ? 700 : 400, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
              {r === 'call_center' ? 'Call center' : 'Консультант'}
            </button>
          ))}
        </div>
        <button onClick={load} style={{ padding: '7px 14px', background: 'var(--accent)', color: 'var(--surface)', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
          Обновить
        </button>
      </div>

      {err && <div style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 8, padding: '8px 12px', color: 'var(--danger)', fontSize: 13, marginBottom: 12 }}>{err}</div>}
      {loading && <div style={{ color: 'var(--text-3)', fontSize: 14, padding: '12px 0' }}>Загрузка…</div>}

      {!loading && pay.length === 0 && !err && (
        <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет данных за {date} ({roleLabel})</div>
      )}

      {!loading && pay.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'var(--surface-2)', borderBottom: '2px solid var(--border)' }}>
                <th style={{ padding: '8px 10px', textAlign: 'left', fontWeight: 700 }}>Сотрудник</th>
                <th style={{ padding: '8px 10px', textAlign: 'center' }}>Нарушений</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>Фикс</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>Перем.</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>Итого</th>
                <th style={{ padding: '8px 10px', textAlign: 'center' }}>Финал</th>
              </tr>
            </thead>
            <tbody>
              {pay.map(row => (
                <tr key={row.id} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '7px 10px', fontWeight: 600 }}>{row.user_name}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'center' }}>{row.violated_points}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{fmtMoney(row.fixed_pay)}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right', color: row.variable_pay < (row.total_pay - row.fixed_pay) ? 'var(--danger)' : 'var(--success)' }}>{fmtMoney(row.variable_pay)}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700 }}>{fmtMoney(row.total_pay)}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'center' }}>{row.is_final ? '✅' : '🟡'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && points.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>Нарушения</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(points as unknown as Array<Record<string, unknown>>).map((v) => (
              <div key={String(v.id)} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
                  <span style={{ fontWeight: 600, fontSize: 13 }}>{String(v.owner_name)}</span>
                  <span style={{ background: 'var(--surface-2)', borderRadius: 4, padding: '1px 6px', fontSize: 11 }}>{String(v.point_key)}</span>
                  <span style={{ background: 'var(--warning-soft)', borderRadius: 4, padding: '1px 6px', fontSize: 11 }}>{String(v.check_key)}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 12 }}>{RESULT_ICONS[String(v.status)] ?? String(v.status)}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text)' }}>{String(v.details)}</div>
                {v.how_to_fix && <div style={{ fontSize: 11, color: 'var(--text-2)', marginTop: 2 }}>{String(v.how_to_fix)}</div>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ControlSection() {
  const todayYek = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const [period, setPeriod] = useState<'day' | 'week' | 'month' | 'custom'>('day');
  const [from, setFrom] = useState(todayYek);
  const [to, setTo] = useState(todayYek);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<{
    persons: PersonSummary[]; fix_rate: number; standard_price: number;
    shift_info?: Record<string, { names: string[]; source: string }>;
  } | null>(null);
  const [err, setErr] = useState('');
  const [showHidden, setShowHidden] = useState(false);

  // Violations modal
  const [cellModal, setCellModal] = useState<{ date: string; person: string; stdNum: number } | null>(null);
  const [vioList, setVioList] = useState<ControlViolation[]>([]);
  const [vioLoading, setVioLoading] = useState(false);
  const [waiveId, setWaiveId] = useState<string | null>(null);
  const [waiveReason, setWaiveReason] = useState('');

  // Quality review modal
  const [qrModal, setQrModal] = useState<{ date: string; person: string } | null>(null);
  const [qrList, setQrList] = useState<QualityReview[]>([]);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrEdit, setQrEdit] = useState<string | null>(null);
  const [qrForm, setQrForm] = useState({ c1: false, c2: false, c3: false, c4: false, comment: '' });

  useEffect(() => {
    const stored = localStorage.getItem('control_period');
    const storedDate = localStorage.getItem('control_date');
    if (stored && ['day','week','month','custom'].includes(stored)) setPeriod(stored as typeof period);
    if (storedDate && /^\d{4}-\d{2}-\d{2}$/.test(storedDate)) setFrom(storedDate);
  }, []);

  useEffect(() => { localStorage.setItem('control_period', period); }, [period]);
  useEffect(() => { if (period === 'day') localStorage.setItem('control_date', from); }, [period, from]);

  useEffect(() => {
    const now = new Date(Date.now() + 5 * 3600_000);
    if (period === 'week') {
      const dow = now.getUTCDay();
      const mon = new Date(now.getTime() - (dow === 0 ? 6 : dow - 1) * 86400_000);
      setFrom(mon.toISOString().slice(0, 10)); setTo(todayYek);
    } else if (period === 'month') {
      setFrom(todayYek.slice(0, 7) + '-01'); setTo(todayYek);
    }
    // 'day' and 'custom' don't auto-reset dates
  }, [period]);

  async function load() {
    setLoading(true); setErr('');
    try {
      const r = await fetch(`/kviz/api/control/summary?from=${from}&to=${to}`, { credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { setErr(d.error || 'Ошибка'); return; }
      setData(d);
    } catch (e) { setErr(String(e)); } finally { setLoading(false); }
  }

  useEffect(() => { load(); }, [from, to]);

  async function openCell(dateFrom: string, dateTo: string, person: string, stdNum: number) {
    if (stdNum === 2) { setQrModal({ date: dateFrom, person }); loadQR(dateFrom, person); return; }
    setCellModal({ date: dateFrom, person, stdNum }); setVioLoading(true); setVioList([]);
    const dateParam = dateFrom === dateTo
      ? `date=${dateFrom}`
      : `from=${dateFrom}&to=${dateTo}`;
    const r = await fetch(`/kviz/api/control/violations?${dateParam}&owner=${encodeURIComponent(person)}&standard=${stdNum}`, { credentials: 'include' });
    const d = await r.json();
    setVioList(Array.isArray(d) ? d : []);
    setVioLoading(false);
  }

  async function doWaive(id: string) {
    if (!waiveReason.trim()) { toast.error('Укажите причину'); return; }
    await fetch(`/kviz/api/control/violations/${id}/waive`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: waiveReason }),
    });
    setWaiveId(null); setWaiveReason('');
    // Reload violations
    if (cellModal) {
      const r2 = await fetch(`/kviz/api/control/violations?date=${cellModal.date}&owner=${encodeURIComponent(cellModal.person)}&standard=${cellModal.stdNum}`, { credentials: 'include' });
      const d2 = await r2.json();
      setVioList(Array.isArray(d2) ? d2 : []);
    }
    load();
  }

  async function loadQR(date: string, person: string) {
    setQrLoading(true);
    const r = await fetch(`/kviz/api/control/quality-reviews?date=${date}&manager=${encodeURIComponent(person)}`, { credentials: 'include' });
    const d = await r.json();
    setQrList(Array.isArray(d) ? d : []);
    setQrLoading(false);
  }

  async function saveQR(id: string) {
    await fetch(`/kviz/api/control/quality-reviews/${id}/review`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ c1_needs: qrForm.c1, c2_presented: qrForm.c2, c3_objections: qrForm.c3, c4_outcome: qrForm.c4, comment: qrForm.comment }),
    });
    setQrEdit(null);
    if (qrModal) loadQR(qrModal.date, qrModal.person);
    load();
  }

  // ── Cell renderer ──────────────────────────────────────────────────────────
  function CellBtn({ ps, stdNum }: { ps: PersonSummary; stdNum: number }) {
    // Aggregate across all days in range
    const scores = ps.days.flatMap(d => {
      const s = d.standards[String(stdNum)];
      return s ? [{ ...s, date: d.date }] : [];
    });
    if (!scores.length) return <td style={cs.cell}>—</td>;
    const anyFail    = scores.some(s => s.result === 'fail');
    const anyPending = scores.some(s => s.result === 'pending');
    const anyFixed   = scores.some(s => s.result === 'fixed');
    const allOk      = scores.every(s => s.result === 'ok' || s.result === 'fixed');
    const anyOff     = scores.every(s => s.result === 'off');
    const anyNR      = scores.some(s => s.result === 'not_reviewed');
    const totalAmt   = scores.reduce((s, x) => s + x.amount, 0);
    const totalVio   = scores.reduce((s, x) => s + x.violations, 0);
    const result     = anyFail ? 'fail' : anyPending ? 'pending' : anyFixed ? 'fixed' : anyNR ? 'not_reviewed' : anyOff ? 'off' : 'ok';
    const icon = RESULT_ICON[result] ?? '—';
    const bgColor = result === 'fail' ? 'var(--danger-soft)' : result === 'pending' ? 'var(--warning-soft)' : result === 'ok' || result === 'fixed' ? 'var(--success-soft)' : 'var(--surface-2)';
    const isFirst = scores[0].date === from || period === 'day';
    return (
      <td style={{ ...cs.cell, background: bgColor, cursor: 'pointer' }}
        title={STD_TIPS[stdNum]}
        onClick={() => openCell(scores[0].date, scores[scores.length - 1].date, ps.person, stdNum)}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
          <span style={{ fontSize: 16 }}>{icon}</span>
          <span style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600 }}>{fmtAmt(totalAmt)}</span>
          {totalVio > 0 && <span style={{ fontSize: 10, color: 'var(--text-3)' }}>{totalVio} нар.</span>}
        </div>
      </td>
    );
  }

  // ── Desktop table ───────────────────────────────────────────────────────────
  const allPersons = (data?.persons ?? []).filter(p => showHidden || !p.person.startsWith('_'));
  const noShiftRow = allPersons.find(p => p.person === '(без смены)');
  const normalPersons = allPersons.filter(p => p.person !== '(без смены)');

  const tableView = (
    <div style={{ overflowX: 'auto', marginTop: 12 }}>
      <table style={{ ...cs.table, tableLayout: 'fixed' }}>
        <colgroup>
          <col style={{ width: 140 }} />
          {[1,2,3,4,5].map(n => <col key={n} style={{ width: '1fr' }} />)}
          <col style={{ width: 130 }} />
          <col style={{ width: 110 }} />
        </colgroup>
        <thead>
          <tr>
            <th style={{ ...cs.th, textAlign: 'left' }}>Сотрудник</th>
            {[1,2,3,4,5].map(n => (
              <th key={n} style={cs.th} title={STD_TIPS[n]}>{STD_NAMES[n]}</th>
            ))}
            <th style={{ ...cs.th, textAlign: 'right' }}>По новой, ₸</th>
            <th style={{ ...cs.th, textAlign: 'right' }}>Сейчас, ₸</th>
          </tr>
        </thead>
        <tbody>
          {normalPersons.map(ps => {
            const shiftCount = period === 'day' ? 1 : ps.days.length;
            return (
              <tr key={ps.person} style={cs.tr}>
                <td style={{ ...cs.td, fontWeight: 600, textAlign: 'left' }}>{ps.person}</td>
                {[1,2,3,4,5].map(n => <CellBtn key={n} ps={ps} stdNum={n} />)}
                <td style={{ ...cs.td, textAlign: 'right', fontWeight: 700, color: 'var(--primary)' }}>{fmtAmt(ps.total_earned)}</td>
                <td style={{ ...cs.td, textAlign: 'right', color: 'var(--text-2)' }}>{fmtAmt(shiftCount * 15000)}</td>
              </tr>
            );
          })}
          {noShiftRow && (
            <tr style={{ background: 'var(--surface-2)' }}>
              <td style={{ ...cs.td, fontWeight: 500, color: 'var(--text-3)', textAlign: 'left' }}>Без смены</td>
              {[1,2,3,4,5].map(n => <CellBtn key={n} ps={noShiftRow} stdNum={n} />)}
              <td colSpan={2} style={{ ...cs.td, color: 'var(--text-3)', fontSize: 12 }}>нарушения без смены</td>
            </tr>
          )}
          {!allPersons.length && !loading && (
            <tr><td colSpan={8} style={{ textAlign: 'center', padding: 24, color: 'var(--text-3)' }}>Нет данных за период</td></tr>
          )}
        </tbody>
      </table>
      {/* Legend */}
      <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-3)', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <span>✅ выполнено</span><span>🔄 исправлено</span><span>🟡 ждёт исправления</span>
        <span>⚠️ нарушение</span><span>⚪ не проверено</span><span>▫️ нет данных</span><span>— отключено</span>
      </div>
    </div>
  );

  // ── Mobile cards ─────────────────────────────────────────────────────────────
  const mobileView = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
      {allPersons.map(ps => {
        const isNoShiftCard = ps.person === '(без смены)';
        const scores = [1,2,3,4,5].map(n => {
          const s = ps.days.flatMap(d => { const x = d.standards[n]; return x ? [x] : []; });
          const result = s.some(x => x.result === 'fail') ? 'fail' : s.some(x => x.result === 'pending') ? 'pending' : s.some(x => x.result === 'not_reviewed') ? 'not_reviewed' : s.some(x => x.result === 'no_data') ? 'no_data' : s.length && s.every(x => x.result === 'off') ? 'off' : s.length ? 'ok' : 'off';
          return { n, result, amount: s.reduce((a, x) => a + x.amount, 0) };
        });
        return (
          <div key={ps.person} style={{ ...cs.card, opacity: isNoShiftCard ? 0.7 : 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8, color: isNoShiftCard ? 'var(--text-3)' : undefined }}>
              {isNoShiftCard ? 'Без смены' : ps.person}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              {scores.map(({ n, result }) => (
                <button key={n} style={{ ...cs.stdChip, background: result === 'fail' ? 'var(--danger-soft)' : result === 'pending' ? 'var(--warning-soft)' : result === 'ok' || result === 'fixed' ? 'var(--success-soft)' : 'var(--surface-2)' }}
                  onClick={() => openCell(from, to, ps.person, n)}>
                  <span style={{ fontSize: 13 }}>{RESULT_ICON[result] ?? '—'}</span>
                  <span style={{ fontSize: 11 }}>{STD_NAMES[n]}</span>
                </button>
              ))}
            </div>
            {!isNoShiftCard && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                <span style={{ color: 'var(--text-2)' }}>По новой схеме</span>
                <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{fmtAmt(ps.total_earned)}</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  // Date navigation helpers
  function shiftDay(delta: number) {
    const d = new Date(from + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + delta);
    const next = d.toISOString().slice(0, 10);
    setFrom(next); setTo(next);
  }
  function shiftWeek(delta: number) {
    const d = new Date(from + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + delta * 7);
    const newFrom = d.toISOString().slice(0, 10);
    const toD = new Date(d.getTime() + 6 * 86400_000);
    setFrom(newFrom); setTo(toD.toISOString().slice(0, 10));
  }
  function shiftMonth(delta: number) {
    const [y, m] = from.split('-').map(Number);
    const nm = m + delta;
    const year = y + Math.floor((nm - 1) / 12);
    const month = ((nm - 1 + 12 * 100) % 12) + 1;
    const pad = String(month).padStart(2, '0');
    setFrom(`${year}-${pad}-01`);
    const lastDay = new Date(year, month, 0).getDate();
    setTo(`${year}-${pad}-${String(lastDay).padStart(2, '0')}`);
  }

  // Shift info for day mode
  const shiftInfo = period === 'day' ? data?.shift_info?.[from] : null;

  return (
    <div style={{ padding: '16px 16px 32px' }}>
      {/* Period selector */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        {(['day','week','month','custom'] as const).map(p => (
          <button key={p} onClick={() => setPeriod(p)}
            style={{ padding: '6px 14px', borderRadius: 20, border: 'none', cursor: 'pointer', fontWeight: 600, fontSize: 13,
              background: period === p ? 'var(--primary)' : 'var(--surface-2)', color: period === p ? 'var(--surface)' : 'var(--text)' }}>
            {{ day: 'День', week: 'Неделя', month: 'Месяц', custom: 'Свой' }[p]}
          </button>
        ))}
        <button onClick={() => setShowHidden(h => !h)}
          style={{ marginLeft: 'auto', padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, cursor: 'pointer' }}>
          {showHidden ? '👁 Скрыть' : '👁 Скрытые'}
        </button>
      </div>

      {/* Date navigation */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
        {period === 'day' && (
          <>
            <button style={cs.navBtn} onClick={() => shiftDay(-1)}>←</button>
            <input type="date" value={from} onChange={e => { setFrom(e.target.value); setTo(e.target.value); }} style={{ ...cs.dateInp, width: 140 }} />
            <button style={cs.navBtn} onClick={() => shiftDay(1)}>→</button>
          </>
        )}
        {period === 'week' && (
          <>
            <button style={cs.navBtn} onClick={() => shiftWeek(-1)}>←</button>
            <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{fmtDate(from)} — {fmtDate(to)}</span>
            <button style={cs.navBtn} onClick={() => shiftWeek(1)}>→</button>
          </>
        )}
        {period === 'month' && (
          <>
            <button style={cs.navBtn} onClick={() => shiftMonth(-1)}>←</button>
            <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{from.slice(0, 7)}</span>
            <button style={cs.navBtn} onClick={() => shiftMonth(1)}>→</button>
          </>
        )}
        {period === 'custom' && (
          <>
            <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={cs.dateInp} />
            <span>—</span>
            <input type="date" value={to} onChange={e => setTo(e.target.value)} style={cs.dateInp} />
          </>
        )}
        {shiftInfo && (
          <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-2)' }}>
            На смене: {shiftInfo.names.join(', ')} · <span style={{ color: 'var(--text-3)' }}>{shiftInfo.source}</span>
          </span>
        )}
      </div>

      {err && <div style={{ color: 'var(--danger)', marginBottom: 10, fontSize: 13 }}>{err}</div>}
      {loading && <div style={{ color: 'var(--text-3)', padding: 20 }}>Загрузка…</div>}

      {/* Table (desktop/tablet) / cards (mobile) */}
      <div className="control-desktop">{tableView}</div>
      <div className="control-mobile">{mobileView}</div>

      {/* Violations modal — bottom sheet on mobile */}
      {cellModal && (
        <Modal
          title={`Нарушения №${cellModal.stdNum} — ${cellModal.person} — ${isoToLocalDate(cellModal.date)}`}
          onClose={() => setCellModal(null)}
          wide
        >
          {vioLoading && <div style={{ color: 'var(--text-3)' }}>Загрузка…</div>}
          {!vioLoading && !vioList.length && <div style={{ color: 'var(--text-3)', padding: 10 }}>Нарушений нет</div>}
          {vioList.map(v => (
            <div key={v.id} style={{ background: v.status === 'waived' ? 'var(--surface-2)' : 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', marginBottom: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>{v.entity_label}</span>
                <span style={{ fontSize: 12, color: { open: 'var(--warning)', fixed: 'var(--success)', waived: 'var(--text-3)', failed: 'var(--danger)' }[v.status] ?? 'var(--text-2)' }}>
                  {{ open: '🟡 Открыто', fixed: '✅ Исправлено', waived: '⚪ Снято', failed: '❌ Просрочено' }[v.status] ?? v.status}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>{v.details}</div>
              <div style={{ fontSize: 12, color: 'var(--primary)', marginBottom: 6 }}>Как исправить: {v.how_to_fix}</div>
              {v.fix_deadline && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Срок: {isoToLocalDate(v.fix_deadline)}</div>}
              {v.status === 'open' && waiveId !== v.id && (
                <button style={{ marginTop: 8, fontSize: 12, padding: '4px 10px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' }}
                  onClick={() => { setWaiveId(v.id); setWaiveReason(''); }}>
                  Не по вине менеджера
                </button>
              )}
              {waiveId === v.id && (
                <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                  <input value={waiveReason} onChange={e => setWaiveReason(e.target.value)}
                    placeholder="Причина снятия…" style={{ ...cs.dateInp, flex: 1 }} />
                  <button style={cs.saveBtn} onClick={() => doWaive(v.id)}>Снять</button>
                  <button style={{ padding: '4px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', fontSize: 12 }} onClick={() => setWaiveId(null)}>✕</button>
                </div>
              )}
            </div>
          ))}
        </Modal>
      )}

      {/* Quality review modal (Standard #2) */}
      {qrModal && (
        <div style={cs.overlay} onClick={() => setQrModal(null)}>
          <div style={{ ...cs.modal, maxWidth: 540 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>Качество диалогов №2 — {qrModal.person} — {isoToLocalDate(qrModal.date)}</h3>
              <button style={cs.closeBtn} onClick={() => setQrModal(null)}>✕</button>
            </div>
            {qrLoading && <div style={{ color: 'var(--text-3)' }}>Загрузка…</div>}
            {!qrLoading && !qrList.length && <div style={{ color: 'var(--text-3)', padding: 10 }}>Нет диалогов для проверки</div>}
            {qrList.map(qr => (
              <div key={qr.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 12, marginBottom: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontWeight: 600, fontSize: 13 }}>{qr.client_key}</span>
                  <span style={{ fontSize: 11, background: qr.pick_reason === 'flagged' ? 'var(--danger-soft)' : 'var(--success-soft)', color: qr.pick_reason === 'flagged' ? 'var(--danger)' : 'var(--success)', padding: '2px 8px', borderRadius: 6 }}>
                    {qr.pick_reason === 'flagged' ? '🚩 С флагом' : '🎲 Случайный'}
                  </span>
                </div>
                {/* Flags */}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8, fontSize: 11 }}>
                  {qr.flag_no_facts && <span style={{ background: 'var(--warning-soft)', padding: '1px 6px', borderRadius: 4 }}>нет фактов</span>}
                  {qr.flag_no_outcome && <span style={{ background: 'var(--warning-soft)', padding: '1px 6px', borderRadius: 4 }}>нет итога</span>}
                  {qr.flag_abandoned && <span style={{ background: 'var(--warning-soft)', padding: '1px 6px', borderRadius: 4 }}>брошен</span>}
                </div>
                {qr.reviewed_at ? (
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    Проверено {qr.reviewed_by} · {isoToLocalDate(qr.reviewed_at)}:&nbsp;
                    {[qr.c1_needs?'✓':'✗','потреб.',qr.c2_presented?'✓':'✗','презент.',qr.c3_objections?'✓':'✗','возраж.',qr.c4_outcome?'✓':'✗','итог'].join(' ')}
                    {qr.comment && <span> · {qr.comment}</span>}
                  </div>
                ) : (
                  qrEdit === qr.id ? (
                    <div>
                      {[['c1','Выяснила потребность'],['c2','Презентовала'],['c3','Отработала возражения'],['c4','Есть итог']].map(([k, lbl]) => (
                        <label key={k} style={{ display: 'flex', gap: 8, fontSize: 13, marginBottom: 6, cursor: 'pointer' }}>
                          <input type="checkbox" checked={(qrForm as Record<string,unknown>)[k] as boolean}
                            onChange={e => setQrForm(f => ({ ...f, [k]: e.target.checked }))} />
                          {lbl}
                        </label>
                      ))}
                      <input value={qrForm.comment} onChange={e => setQrForm(f => ({ ...f, comment: e.target.value }))}
                        placeholder="Комментарий…" style={{ ...cs.dateInp, width: '100%', marginBottom: 8 }} />
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button style={cs.saveBtn} onClick={() => saveQR(qr.id)}>Сохранить</button>
                        <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', fontSize: 13 }} onClick={() => setQrEdit(null)}>Отмена</button>
                      </div>
                    </div>
                  ) : (
                    <button style={{ fontSize: 12, padding: '4px 10px', background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 6, cursor: 'pointer' }}
                      onClick={() => { setQrEdit(qr.id); setQrForm({ c1: false, c2: false, c3: false, c4: false, comment: '' }); }}>
                      Проверить диалог
                    </button>
                  )
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <style>{`
        .control-desktop { display: block; }
        .control-mobile  { display: none; }
        @media (max-width: 640px) {
          .control-desktop { display: none; }
          .control-mobile  { display: block; }
        }
        @media (max-width: 1024px) {
          .control-desktop table th:nth-child(n+2),
          .control-desktop table td:nth-child(n+2) { min-width: 70px; }
        }
      `}</style>
    </div>
  );
}

// ── Plan-fact helpers (pure, outside component) ───────────────────────────────

const PF_MONTH_NAMES = ['ЯНВАРЬ','ФЕВРАЛЬ','МАРТ','АПРЕЛЬ','МАЙ','ИЮНЬ','ИЮЛЬ','АВГУСТ','СЕНТЯБРЬ','ОКТЯБРЬ','НОЯБРЬ','ДЕКАБРЬ'];
const PF_STEP_HDRS = Array.from({length:10},(_,i)=>`${i*3+1}-${Math.min(i*3+3,30)}`);

function pfStatusStyle(pct: number): React.CSSProperties {
  if (pct >= 100) return { background: 'var(--success-soft)', color: 'var(--status-ok-text)', fontWeight: 600 };
  if (pct >= 90)  return { background: 'var(--warning-soft)', color: 'var(--warning)', fontWeight: 600 };
  return { background: 'var(--danger-soft)', color: 'var(--status-bad-text)', fontWeight: 600 };
}
function pfStepStyle(fact: number|null, stepPlan: number): React.CSSProperties {
  if (fact === null) return { color: 'var(--border)' };
  const p = stepPlan > 0 ? fact / stepPlan : (fact > 0 ? 1 : 0);
  if (p >= 1)   return { background: 'var(--success-soft)', color: 'var(--status-ok-text)' };
  if (p >= 0.9) return { background: 'var(--warning-soft)', color: 'var(--warning)' };
  return { background: 'var(--danger-soft)', color: 'var(--status-bad-text)' };
}
function pfRunStyle(v: number|null): React.CSSProperties {
  if (v === null) return { color: 'var(--border)', fontSize: 10 };
  return { color: v >= 0 ? 'var(--status-ok-text)' : 'var(--status-bad-text)', fontSize: 10 };
}

function pfRecomputeMgr(m: PlanFactSeller, steps: (number|null)[], d: PlanFactData): PlanFactSeller {
  const fact = steps.reduce<number>((s,v)=>s+(v??0),0);
  const pod  = m.plan_on_date;
  const pct  = pod>0?Math.round(100*fact/pod):(fact>0?100:0);
  const pom  = m.personal_plan>0?Math.round(100*fact/m.personal_plan):0;
  const fct  = d.working_days_elapsed>0?Math.round(fact/d.working_days_elapsed*d.working_days_month):0;
  const fcp  = m.personal_plan>0?Math.round(100*fct/m.personal_plan):0;
  const npd  = d.working_days_remaining>0?Math.round((m.personal_plan-fact)/d.working_days_remaining):0;
  const st   = pct>=100?'в плане':pct>=90?'почти':'отстаёт';
  let cum=0;
  const sr:(number|null)[]=steps.map((sf,i)=>{if(sf===null)return null;cum+=sf;return cum-(i+1)*m.step_plan;});
  return {...m,fact,pct_of_step:pct,deviation:fact-pod,pct_of_month:pom,forecast:fct,forecast_pct:fcp,needed_per_day:npd,status:st,steps,steps_running:sr};
}

function pfRecomputeDept(pvMgrs: PlanFactSeller[], sysMgrs: PlanFactSeller[], d: PlanFactData): PlanFactDept {
  const dept = d.dept;
  const steps:(number|null)[] = dept.steps.map((dSys,i)=>{
    let delta=0;
    for(const m of pvMgrs){const pv=m.steps[i];const sys=sysMgrs.find(sm=>sm.name===m.name)?.steps[i]??null;delta+=(pv??0)-(sys??0);}
    if(dSys===null&&delta===0)return null;
    return (dSys??0)+delta;
  });
  const fact=steps.reduce<number>((s,v)=>s+(v??0),0);
  const pod=dept.plan_on_date;
  const pct=pod>0?Math.round(100*fact/pod):(fact>0?100:0);
  const pom=dept.plan>0?Math.round(100*fact/dept.plan):0;
  const fct=d.working_days_elapsed>0?Math.round(fact/d.working_days_elapsed*d.working_days_month):0;
  const fcp=dept.plan>0?Math.round(100*fct/dept.plan):0;
  const npd=d.working_days_remaining>0?Math.round((dept.plan-fact)/d.working_days_remaining):0;
  const st=pct>=100?'в плане':pct>=90?'почти':'отстаёт';
  let cum=0;
  const sr:(number|null)[]=steps.map((sf,i)=>{if(sf===null)return null;cum+=sf;return cum-(i+1)*dept.step_plan;});
  return {...dept,fact,pct_of_step:pct,deviation:fact-pod,pct_of_month:pom,forecast:fct,forecast_pct:fcp,needed_per_day:npd,status:st,steps,steps_running:sr};
}

// ── PlanFactSection ────────────────────────────────────────────────────────────

function PlanFactSection() {
  const yesterday = (() => { const d=new Date(Date.now()+5*3600_000-86400_000); return d.toISOString().slice(0,10); })();
  const [date, setDate] = useState(yesterday);
  const [loading, setLoading] = useState(false);
  const [data, setData]       = useState<PlanFactData|null>(null);
  const [preview, setPreview] = useState(false);
  const [pvSteps, setPvSteps] = useState<Record<string,(number|null)[]>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/kviz/api/metrics/plan-fact?date=${date}`, {credentials:'include'});
      if (!r.ok) return;
      const d: PlanFactData = await r.json();
      setData(d);
      setPreview(false);
      setPvSteps({});
    } catch {} finally { setLoading(false); }
  }, [date]);
  useEffect(() => { load(); }, [load]);

  function enterPreview() {
    if (!data) return;
    const steps: Record<string,(number|null)[]> = {};
    for (const m of data.sellers) steps[m.name] = [...m.steps];
    setPvSteps(steps);
    setPreview(true);
  }

  const activeMgrs = useMemo<PlanFactSeller[]>(()=>{
    if(!data) return [];
    if(!preview) return data.sellers;
    return data.sellers.map(m => pfRecomputeMgr(m, pvSteps[m.name]??m.steps, data));
  },[data,preview,pvSteps]);

  const activeDept = useMemo<PlanFactDept|null>(()=>{
    if(!data) return null;
    if(!preview) return data.dept;
    return pfRecomputeDept(activeMgrs, data.sellers, data);
  },[data,preview,activeMgrs]);

  const fmt  = (n:number) => Math.round(n).toLocaleString('ru');
  const fmtT = (n:number) => fmt(n)+' ₸';

  if (!data && !loading) return (
    <div style={{padding:'32px 0',textAlign:'center',color:'var(--text-3)'}}>Нет данных</div>
  );

  const monthLabel = data ? PF_MONTH_NAMES[(parseInt(data.month.slice(5,7),10)-1)] + ' ' + data.month.slice(0,4) : '';
  const dateLabel  = data ? data.date.slice(8)+'.'+data.date.slice(5,7) : '';

  // Table styles
  const TH0: React.CSSProperties = { padding:'6px 8px', background:'#1A1A1A', color:'#fff', fontWeight:700, fontSize:11, textAlign:'left',  whiteSpace:'nowrap', borderRight:'1px solid #333' };
  const TH:  React.CSSProperties = { padding:'6px 8px', background:'#1A1A1A', color:'#fff', fontWeight:700, fontSize:11, textAlign:'right', whiteSpace:'nowrap', borderRight:'1px solid #333' };
  const TD0: React.CSSProperties = { padding:'5px 8px', fontSize:12, textAlign:'left',  borderBottom:'1px solid var(--border)', borderRight:'1px solid var(--border)', whiteSpace:'nowrap' };
  const TD:  React.CSSProperties = { padding:'5px 8px', fontSize:12, textAlign:'right', borderBottom:'1px solid var(--border)', borderRight:'1px solid var(--border)', whiteSpace:'nowrap' };
  const DEPT_ROW: React.CSSProperties = { background:'#F2F2F2', fontWeight:700 };
  const PLAN_ROW: React.CSSProperties = { color:'#555555', fontSize:11 };

  return (
    <div style={{padding:'0 0 40px'}}>
      <style>{`@media print{.pf-no-print{display:none!important}.pf-print-only{display:block!important}body{margin:0}}`}</style>

      {/* Header bar */}
      <div className="pf-no-print" style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center',marginBottom:16,background:'var(--surface)',borderRadius:12,padding:'12px 16px',border:'1px solid var(--border)'}}>
        <label style={{fontSize:12,color:'var(--text-2)'}}>Срез на:</label>
        <input type="date" value={date} onChange={e=>setDate(e.target.value)}
          style={{padding:'5px 8px',border:'1.5px solid var(--input-border)',borderRadius:8,fontSize:13,fontFamily:'inherit'}} />
        <button onClick={load} disabled={loading}
          style={{padding:'5px 12px',background:'var(--primary)',color:'var(--surface)',border:'none',borderRadius:8,fontWeight:600,fontSize:12,cursor:'pointer'}}>
          {loading ? 'Загрузка…' : 'Обновить'}
        </button>
        <button onClick={preview ? ()=>setPreview(false) : enterPreview}
          style={{padding:'5px 12px',background:preview?'var(--warning)':'var(--surface-2)',color:preview?'#6B4F1D':'var(--text)',border:'1px solid var(--border)',borderRadius:8,fontWeight:600,fontSize:12,cursor:'pointer'}}>
          {preview ? '✕ Выйти из превью' : '🔍 Превью'}
        </button>
        {preview && <button onClick={()=>{const s:Record<string,(number|null)[]>={};data?.sellers.forEach(m=>{s[m.name]=[...m.steps];});setPvSteps(s);}}
          style={{padding:'5px 12px',background:'var(--surface-2)',color:'var(--text-2)',border:'1px solid var(--border)',borderRadius:8,fontSize:12,cursor:'pointer'}}>
          ↺ Сбросить к системе
        </button>}
        <button onClick={()=>window.print()}
          style={{padding:'5px 12px',background:'var(--surface-2)',border:'1px solid var(--border)',borderRadius:8,fontSize:12,cursor:'pointer',marginLeft:'auto'}}>
          🖨 Печать
        </button>
      </div>

      {!data && loading && <div style={{padding:32,textAlign:'center',color:'var(--text-3)'}}>Загрузка…</div>}
      {data && activeDept && (
        <div>
          {/* Preview badge */}
          {preview && <div style={{background:'var(--warning-soft)',color:'var(--warning)',fontWeight:700,fontSize:13,padding:'6px 16px',borderRadius:8,marginBottom:12,display:'inline-block'}}>ПРЕВЬЮ — не сохранено</div>}

          {/* Title */}
          <div style={{marginBottom:4}}>
            <div style={{fontWeight:800,fontSize:16,letterSpacing:1,color:'var(--text)'}}>ПЛАН-ФАКТ ПРОДАЖ — {monthLabel}</div>
            <div style={{fontSize:11,color:'var(--text-2)',marginTop:3}}>
              Срез на {dateLabel} ({data.steps_done} шагов из {data.total_steps} пройдено) · общий план {fmtT(data.month_plan)} · шаг {data.step_days} дня = {fmtT(data.personal_step_plan)} на продавца
            </div>
            {data.has_hidden_sellers && <div style={{fontSize:11,color:'var(--warning)',marginTop:2}}>* сумма строк продавцов может не совпадать с ОТДЕЛОМ (есть скрытые продавцы или продажи без продавца)</div>}
          </div>

          {/* Table 1: who is on plan */}
          <div style={{marginTop:16,marginBottom:20,overflowX:'auto'}}>
            <div style={{fontWeight:700,fontSize:12,marginBottom:6,color:'var(--text-2)',textTransform:'uppercase',letterSpacing:0.5}}>1. КТО В ПЛАНЕ</div>
            <table style={{borderCollapse:'collapse',fontSize:12,minWidth:700}}>
              <thead>
                <tr>
                  {['Продавец','План на дату','Факт на дату','К шагу %','Отставание','От месяца %','Прогноз','Нужно/день','Статус'].map(h=>(
                    <th key={h} style={h==='Продавец'?TH0:TH}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeMgrs.map((m,ri)=>(
                  <tr key={m.name} style={{background:ri%2===1?'var(--surface-2)':''}}>
                    <td style={TD0}>{m.display_name || m.name}</td>
                    <td style={TD}>{fmtT(m.plan_on_date)}</td>
                    <td style={TD}>
                      {preview
                        ? <input type="number" value={m.fact} onChange={e=>{const f=parseFloat(e.target.value)||0;const steps=[...(pvSteps[m.name]??m.steps)];const nonNull=steps.filter(v=>v!==null).length||1;const diff=f-steps.reduce<number>((s,v)=>s+(v??0),0);const idx=steps.findLastIndex(v=>v!==null);if(idx>=0){steps[idx]=(steps[idx]??0)+diff;}setPvSteps(p=>({...p,[m.name]:steps}));}} style={{width:90,textAlign:'right',border:'1px solid #ccc',borderRadius:4,padding:'2px 4px',fontSize:11}} />
                        : fmtT(m.fact)
                      }
                    </td>
                    <td style={{...TD,...pfStatusStyle(m.pct_of_step)}}>{m.pct_of_step}%</td>
                    <td style={{...TD,color:m.deviation<0?'var(--status-bad-text)':'inherit',fontWeight:m.deviation<0?700:400}}>{m.deviation>=0?'+':''}{fmt(m.deviation)}</td>
                    <td style={TD}>{m.pct_of_month}%</td>
                    <td style={TD}>{fmtT(m.forecast)} <span style={{color:'var(--text-3)',fontSize:10}}>({m.forecast_pct}%)</span></td>
                    <td style={TD}>{fmtT(m.needed_per_day)}</td>
                    <td style={{...TD,...pfStatusStyle(m.pct_of_step)}}>{m.status.toUpperCase()}</td>
                  </tr>
                ))}
                <tr style={DEPT_ROW}>
                  <td style={TD0}>ОТДЕЛ</td>
                  <td style={TD}>{fmtT(activeDept.plan_on_date)}</td>
                  <td style={TD}>{fmtT(activeDept.fact)}</td>
                  <td style={{...TD,...pfStatusStyle(activeDept.pct_of_step)}}>{activeDept.pct_of_step}%</td>
                  <td style={{...TD,color:activeDept.deviation<0?'var(--status-bad-text)':'inherit'}}>{activeDept.deviation>=0?'+':''}{fmt(activeDept.deviation)}</td>
                  <td style={TD}>{activeDept.pct_of_month}%</td>
                  <td style={TD}>{fmtT(activeDept.forecast)} <span style={{fontSize:10,fontWeight:400}}>({activeDept.forecast_pct}%)</span></td>
                  <td style={TD}>{fmtT(activeDept.needed_per_day)}</td>
                  <td style={{...TD,...pfStatusStyle(activeDept.pct_of_step)}}>{activeDept.status.toUpperCase()}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Table 2: fact by steps */}
          <div style={{marginBottom:20,overflowX:'auto'}}>
            <div style={{fontWeight:700,fontSize:12,marginBottom:6,color:'var(--text-2)',textTransform:'uppercase',letterSpacing:0.5}}>2. ФАКТ ПО ШАГАМ (3 дня)</div>
            <table style={{borderCollapse:'collapse',fontSize:11,minWidth:860}}>
              <thead>
                <tr>
                  <th style={{...TH0,fontSize:10}}>Продавец</th>
                  {PF_STEP_HDRS.map(h=><th key={h} style={{...TH,fontSize:10}}>{h}</th>)}
                  <th style={{...TH,fontSize:10}}>Итого</th>
                </tr>
              </thead>
              <tbody>
                {/* Plan row */}
                <tr style={PLAN_ROW}>
                  <td style={{...TD0,fontStyle:'italic'}}>План шага</td>
                  {activeMgrs.length > 0 ? PF_STEP_HDRS.map((_,i)=>(
                    <td key={i} style={{...TD,fontStyle:'italic'}}>{fmt(activeMgrs[0].step_plan)}</td>
                  )) : PF_STEP_HDRS.map((_,i)=>(
                    <td key={i} style={{...TD,fontStyle:'italic'}}>{fmt(data.personal_step_plan)}</td>
                  ))}
                  <td style={{...TD,fontWeight:700,fontStyle:'normal'}}>{fmtT(activeMgrs[0]?.personal_plan ?? data.month_plan)}</td>
                </tr>
                {activeMgrs.map(m=>(
                  <Fragment key={m.name}>
                    <tr>
                      <td style={TD0}>{m.display_name || m.name}</td>
                      {m.steps.map((sf,i)=>(
                        <td key={i} style={{...TD,...pfStepStyle(sf, m.step_plan)}}>
                          {preview && sf !== null
                            ? <input type="number" value={sf??0} onChange={e=>setPvSteps(p=>{const ns=[...(p[m.name]??m.steps)];ns[i]=parseFloat(e.target.value)||0;return{...p,[m.name]:ns};})}
                                style={{width:68,textAlign:'right',border:'none',background:'transparent',fontSize:10,padding:0}} />
                            : sf !== null ? fmt(sf) : '—'}
                        </td>
                      ))}
                      <td style={{...TD,fontWeight:700}}>{fmt(m.fact)}</td>
                    </tr>
                    <tr>
                      <td style={{...TD0,fontSize:10,color:'var(--text-3)'}}>+/- нарастающим</td>
                      {m.steps_running.map((v,i)=>(
                        <td key={i} style={{...TD,...pfRunStyle(v)}}>
                          {v!==null?(v>=0?'+':'')+fmt(v):''}
                        </td>
                      ))}
                      <td style={TD}></td>
                    </tr>
                  </Fragment>
                ))}
                {/* Dept row */}
                <tr style={DEPT_ROW}>
                  <td style={TD0}>ОТДЕЛ</td>
                  {activeDept.steps.map((sf,i)=>(
                    <td key={i} style={{...TD,...pfStepStyle(sf, activeDept.step_plan)}}>
                      {sf!==null?fmt(sf):'—'}
                    </td>
                  ))}
                  <td style={{...TD,fontWeight:700}}>{fmt(activeDept.fact)}</td>
                </tr>
                <tr style={{...DEPT_ROW,fontWeight:400}}>
                  <td style={{...TD0,fontSize:10,color:'#555'}}>+/- нарастающим</td>
                  {activeDept.steps_running.map((v,i)=>(
                    <td key={i} style={{...TD,...pfRunStyle(v)}}>
                      {v!==null?(v>=0?'+':'')+fmt(v):''}
                    </td>
                  ))}
                  <td style={TD}></td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Preview dynamics chart */}
          {preview && (() => {
            const chartData = Array.from({length: data.total_steps}, (_,i)=>{
              const cumPlan = Math.round((i+1)*activeDept.step_plan);
              const cumFact = activeDept.steps.slice(0,i+1).reduce<number>((s,v)=>s+(v??0),0);
              return { step: PF_STEP_HDRS[i], 'План': cumPlan, 'Факт': activeDept.steps[i]!==null ? Math.round(cumFact) : null };
            });
            return (
              <div style={{marginBottom:20,background:'var(--surface)',border:'1px solid var(--border)',borderRadius:12,padding:'12px 16px'}}>
                <div style={{fontWeight:600,fontSize:12,marginBottom:8,color:'var(--text-2)'}}>ДИНАМИКА (нарастающий факт vs план)</div>
                <ResponsiveContainer width="100%" height={180}>
                  <LineChart data={chartData} margin={{top:4,right:16,left:0,bottom:4}}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="step" tick={{fontSize:10}} />
                    <YAxis tickFormatter={v=>v>=1000?Math.round(v/1000)+'к':String(v)} tick={{fontSize:9}} width={40} />
                    <Tooltip formatter={(v:number)=>Math.round(v).toLocaleString('ru')+' ₸'} />
                    <Legend wrapperStyle={{fontSize:10}} />
                    <Line type="monotone" dataKey="План" stroke="#BFBFBF" strokeWidth={2} dot={false} strokeDasharray="4 2" />
                    <Line type="monotone" dataKey="Факт" stroke="#1A1A1A" strokeWidth={2} dot={{r:3}} connectNulls={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            );
          })()}

          {/* Legend */}
          <div style={{background:'var(--surface-2)',border:'1px solid var(--border)',borderRadius:10,padding:'12px 16px',fontSize:12,color:'var(--text-2)',lineHeight:1.6}}>
            <div style={{fontWeight:700,fontSize:12,color:'var(--text)',marginBottom:6}}>КАК ЧИТАТЬ</div>
            <div><b>Шаги по 3 дня</b> — месяц разбит на 10 шагов × 3 дня; ячейка шага — сумма продаж (нетто) за эти дни.</div>
            <div><b>Выполнение к шагу</b> — факт ÷ план за пройденные шаги; <span style={{background:'#C6EFCE',color:'#1E7B34',padding:'0 4px',borderRadius:3}}>≥100% — в плане</span>, <span style={{background:'#FFEB9C',color:'#6B4F1D',padding:'0 4px',borderRadius:3}}>90–99% — почти</span>, <span style={{background:'#FFC7CE',color:'#C00000',padding:'0 4px',borderRadius:3}}>&lt;90% — отстаёт</span>.</div>
            <div><b>Прогноз на месяц</b> — экстраполяция текущего темпа на оставшиеся рабочие дни (в скобках % от личного плана).</div>
            <div><b>Нужно в день</b> — (личный план − факт) ÷ оставшиеся рабочие дни.</div>
            <div style={{marginTop:4,color:'var(--text-3)'}}>Бонус 30 000 ₸ начисляется за выполнение общего плана отдела на 100%. Расчёт — в отчёте «Зарплата».</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Dietitian Section ─────────────────────────────────────────────────────────

interface DietClient {
  id: string; full_name: string; phone: string | null;
  dietitian_name: string | null; manager_name: string | null;
  tags: { id: string; name: string; color: string }[];
  last_note_at: string | null; last_visit_at: string | null;
  active_plan: string | null;
}
interface DietNote {
  id: string; text: string; author_name: string; created_at: string;
}

function DietitianSection() {
  const [clients, setClients]   = useState<DietClient[]>([]);
  const [loading, setLoading]   = useState(false);
  const [q, setQ]               = useState('');
  const [selected, setSelected] = useState<DietClient | null>(null);
  const [notes, setNotes]       = useState<DietNote[]>([]);
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const clientIdParam = new URLSearchParams(window.location.search).get('client_id');

  async function load(search = q) {
    setLoading(true);
    const qs = search.trim() ? `?q=${encodeURIComponent(search.trim())}` : '';
    const r = await fetch(`/kviz/api/crm/reports/dietitian/clients${qs}`, { credentials: 'include' });
    if (r.ok) setClients(await r.json());
    setLoading(false);
  }

  async function openClient(c: DietClient) {
    setSelected(c); setNoteText('');
    const r = await fetch(`/kviz/api/crm/reports/dietitian/clients/${c.id}/notes`, { credentials: 'include' });
    if (r.ok) setNotes(await r.json());
    else setNotes([]);
  }

  async function saveNote() {
    if (!selected || !noteText.trim()) return;
    setSavingNote(true);
    const r = await fetch(`/kviz/api/crm/reports/dietitian/clients/${selected.id}/notes`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: noteText.trim() }),
    });
    if (r.ok) { setNoteText(''); const rr = await fetch(`/kviz/api/crm/reports/dietitian/clients/${selected.id}/notes`, { credentials: 'include' }); if (rr.ok) setNotes(await rr.json()); }
    else toast.error('Ошибка сохранения');
    setSavingNote(false);
  }

  async function deleteNote(noteId: string) {
    if (!selected) return;
    if (!await showConfirm('Удалить заметку?')) return;
    await fetch(`/kviz/api/crm/reports/dietitian/clients/${selected.id}/notes/${noteId}`, { method: 'DELETE', credentials: 'include' });
    const rr = await fetch(`/kviz/api/crm/reports/dietitian/clients/${selected.id}/notes`, { credentials: 'include' });
    if (rr.ok) setNotes(await rr.json());
  }

  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!clientIdParam) return;
    if (clients.length === 0) return;
    const c = clients.find(cl => cl.id === clientIdParam);
    if (c) { openClient(c); return; }
    // Not in first 100 — fetch by id
    fetch(`/kviz/api/crm/reports/dietitian/clients/${clientIdParam}`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then((cl: DietClient | null) => { if (cl) { setClients(prev => [cl, ...prev]); openClient(cl); } });
  }, [clientIdParam, clients]);

  return (
    <div style={{ display: 'flex', gap: 16, height: '100%', minHeight: 0 }}>
      {/* List */}
      <div style={{ width: 320, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <input style={{ flex: 1, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13 }}
            placeholder="Поиск по имени/телефону…" value={q} onChange={e => setQ(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && load()} />
          <button style={{ padding: '7px 12px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 13 }} onClick={() => load()}>Найти</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {loading && <div style={s.empty}>Загрузка…</div>}
          {!loading && clients.length === 0 && <div style={s.empty}>Нет клиентов</div>}
          {clients.map(c => (
            <div key={c.id}
              onClick={() => openClient(c)}
              style={{ padding: '10px 12px', borderRadius: 8, cursor: 'pointer', border: `1px solid ${selected?.id === c.id ? 'var(--primary)' : 'var(--border)'}`, background: selected?.id === c.id ? 'var(--primary-soft,#e0faf9)' : 'var(--surface)' }}>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{c.full_name}</div>
              {c.dietitian_name && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Диетолог: {c.dietitian_name}</div>}
              {c.active_plan && <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{c.active_plan}</div>}
              {c.tags.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                  {c.tags.map(t => <span key={t.id} style={{ background: t.color + '22', color: t.color, padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600 }}>{t.name}</span>)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Detail */}
      {selected && (
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 17 }}>{selected.full_name}</div>
          {selected.phone && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{selected.phone}</span>
              <button onClick={() => window.parent.postMessage({ type: 'open-chats', path: `/kviz/crm/chats?phone=${selected.phone}` }, '*')}
                style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px', fontSize: 12, cursor: 'pointer', color: 'var(--text)' }}>
                💬 Чат
              </button>
            </div>
          )}
          {selected.dietitian_name && <div style={{ fontSize: 13 }}>Диетолог: <strong>{selected.dietitian_name}</strong></div>}
          {selected.manager_name && <div style={{ fontSize: 13 }}>Менеджер: <strong>{selected.manager_name}</strong></div>}
          <div style={{ fontWeight: 600, fontSize: 14, marginTop: 8 }}>Заметки диетолога</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <textarea rows={3} style={{ flex: 1, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, resize: 'vertical', fontFamily: 'inherit' }}
              placeholder="Новая заметка…" value={noteText} onChange={e => setNoteText(e.target.value)} />
            <button disabled={savingNote || !noteText.trim()} onClick={saveNote}
              style={{ padding: '7px 12px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 13, alignSelf: 'flex-end' }}>
              {savingNote ? '…' : 'Сохранить'}
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {notes.map(n => (
              <div key={n.id} style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                <div style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{n.text}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{n.author_name} · {new Date(n.created_at).toLocaleString('ru', { timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                  <button onClick={() => deleteNote(n.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: 'var(--danger,#ef4444)' }}>Удалить</button>
                </div>
              </div>
            ))}
            {notes.length === 0 && <div style={s.empty}>Заметок нет</div>}
          </div>
        </div>
      )}
      {!selected && <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 14 }}>Выберите клиента</div>}
    </div>
  );
}

// ── Dietitian Work Section ────────────────────────────────────────────────────

interface DietWorkRow {
  dietitian_id: string; dietitian_name: string;
  clients_count: number; clients_with_work: number; notes_count: number; last_note_at: string | null;
}

interface DietWorkClientRow {
  client_id: string; client_name: string; client_phone: string | null;
  notes_count: number; last_note_at: string | null; last_note_text: string;
  notes: { id: string; text: string; created_at: string; author_name: string }[];
}

function DietitianWorkSection() {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo]     = useState(today);
  const [rows, setRows] = useState<DietWorkRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [drillRow, setDrillRow] = useState<DietWorkRow | null>(null);
  const [drillData, setDrillData] = useState<DietWorkClientRow[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);
  const [openClient, setOpenClient] = useState<DietWorkClientRow | null>(null);

  async function load() {
    setLoading(true);
    const r = await fetch(`/kviz/api/crm/reports/dietitian/work?from=${from}&to=${to}`, { credentials: 'include' });
    if (r.ok) setRows(await r.json()); else toast.error('Ошибка загрузки');
    setLoading(false);
  }

  async function openDrillDown(row: DietWorkRow) {
    setDrillRow(row);
    setDrillLoading(true);
    const r = await fetch(`/kviz/api/crm/reports/dietitian/work/${row.dietitian_id}?from=${from}&to=${to}`, { credentials: 'include' });
    if (r.ok) setDrillData(await r.json()); else { toast.error('Ошибка загрузки'); setDrillData([]); }
    setDrillLoading(false);
  }

  useEffect(() => { load(); }, []);

  if (openClient) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <button onClick={() => setOpenClient(null)} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--primary)', fontWeight: 600, padding: '4px 0' }}>← Назад</button>
        <div style={{ fontWeight: 700, fontSize: 15 }}>{openClient.client_name}</div>
        {openClient.client_phone && <div style={{ fontSize: 13, color: 'var(--text-2)' }}>{openClient.client_phone}</div>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {openClient.notes.map(n => (
            <div key={n.id} style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '10px 14px', fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontWeight: 600, fontSize: 12, color: 'var(--text-2)' }}>{n.author_name}</span>
                <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{new Date(n.created_at).toLocaleDateString('ru', { timeZone: 'Asia/Yekaterinburg' })}</span>
              </div>
              <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{n.text}</div>
            </div>
          ))}
          {openClient.notes.length === 0 && <div style={s.empty}>Нет заметок</div>}
        </div>
      </div>
    );
  }

  if (drillRow) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <button onClick={() => setDrillRow(null)} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--primary)', fontWeight: 600, padding: '4px 0' }}>← Назад</button>
        <div style={{ fontWeight: 700, fontSize: 15 }}>{drillRow.dietitian_name} — клиенты с заметками</div>
        {drillLoading && <div style={s.empty}>Загрузка…</div>}
        {!drillLoading && drillData.length === 0 && <div style={s.empty}>Нет заметок за период</div>}
        {!drillLoading && drillData.length > 0 && (
          <table style={cs.table}>
            <thead><tr>
              <th style={cs.th}>Клиент</th>
              <th style={cs.th}>Заметок</th>
              <th style={cs.th}>Последняя</th>
              <th style={cs.th}>Текст</th>
            </tr></thead>
            <tbody>
              {drillData.map(c => (
                <tr key={c.client_id} style={{ ...cs.tr, cursor: 'pointer' }} onClick={() => setOpenClient(c)}>
                  <td style={cs.td}>{c.client_name}</td>
                  <td style={cs.td}>{c.notes_count}</td>
                  <td style={cs.td}>{c.last_note_at ? new Date(c.last_note_at).toLocaleDateString('ru', { timeZone: 'Asia/Yekaterinburg' }) : '—'}</td>
                  <td style={{ ...cs.td, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.last_note_text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 2 }}>От</div>
          <input type="date" style={cs.dateInp} value={from} onChange={e => setFrom(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 2 }}>До</div>
          <input type="date" style={cs.dateInp} value={to} onChange={e => setTo(e.target.value)} />
        </div>
        <button style={{ padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600 }} onClick={load}>Загрузить</button>
      </div>
      {loading && <div style={s.empty}>Загрузка…</div>}
      {!loading && rows.length === 0 && <div style={s.empty}>Нет данных</div>}
      {rows.length > 0 && (
        <table style={cs.table}>
          <thead>
            <tr>
              <th style={cs.th}>Диетолог</th>
              <th style={cs.th}>Клиентов всего</th>
              <th style={cs.th}>Работали с клиентами</th>
              <th style={cs.th}>Заметок за период</th>
              <th style={cs.th}>Последняя заметка</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.dietitian_id} style={{ ...cs.tr, cursor: 'pointer' }} onClick={() => openDrillDown(r)}>
                <td style={cs.td}>{r.dietitian_name}</td>
                <td style={cs.td}>{r.clients_count}</td>
                <td style={cs.td}>{r.clients_with_work}</td>
                <td style={cs.td}>{r.notes_count}</td>
                <td style={cs.td}>{r.last_note_at ? new Date(r.last_note_at).toLocaleDateString('ru', { timeZone: 'Asia/Yekaterinburg' }) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Refunds section ───────────────────────────────────────────────────────────

interface RefundRq {
  id: string; number: number; status: string;
  approved_amount: number | null; calc_amount: number; paid_amount: number;
  reason: string | null; created_by_name: string; created_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_comment: string | null;
  done_by_name: string | null; done_at: string | null;
  rko_printed_at: string | null; rko_printed_by_name: string | null;
  statement_printed_at: string | null; statement_printed_by_name: string | null;
  receipt_printed_at: string | null; receipt_printed_by_name: string | null;
  payments_plan: Record<string, unknown>[] | null;
  crm_clients: { full_name: string; phone: string; iin?: string | null } | null;
  crm_sales: { number: number; created_at: string } | null;
  crm_sale_items: { name: string } | null;
}

const STATUS_LABEL: Record<string, string> = { new: 'Новая', approved: 'Согласована', rejected: 'Отклонена', done: 'Проведена', cancelled: 'Отменена' };
const STATUS_COLOR: Record<string, string> = { new: '#F59E0B', approved: '#3B82F6', rejected: '#EF4444', done: '#10B981', cancelled: '#9CA3AF' };
const ALL_STATUSES = ['new', 'approved', 'rejected', 'done', 'cancelled'];
const METHOD_LABELS: Record<string, string> = { cash: 'Наличные', card: 'Карта', transfer: 'Перевод', deposit: 'Депозит' };

function fmtRefundDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('ru', { timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', year: 'numeric' });
}

function RefundDocModal({ rq, onClose }: { rq: RefundRq; onClose: () => void }) {
  const { role, access } = useContext(PermContext);
  const canReprint = role === 'admin' || (access['reports.refunds']?.['print']?.scope ?? 'none') !== 'none';
  const printFrame = useRef<HTMLIFrameElement>(null);
  const [rqFull, setRqFull] = useState<RefundRq>(rq);

  async function printDoc(doc: 'rko' | 'statement' | 'receipt') {
    const r = await fetch(`/kviz/api/crm/refund-requests/${rq.id}/print/${doc}`, { credentials: 'include' });
    if (!r.ok) { const d = await r.json().catch(() => ({})); toast.error(d.error || 'Ошибка печати'); return; }
    const html = await r.text();
    if (printFrame.current) {
      printFrame.current.srcdoc = html;
      printFrame.current.onload = () => {
        printFrame.current?.contentWindow?.print();
        setTimeout(() => fetch(`/kviz/api/crm/refund-requests/${rq.id}`, { credentials: 'include' }).then(r2 => r2.json()).then(d => { if (d?.id) setRqFull(d); }), 500);
      };
    }
  }

  const amount = Math.round(Number(rqFull.approved_amount ?? rqFull.calc_amount));
  const fmtM = (n: number) => n.toLocaleString('ru') + ' ₸';
  const fmtPrint = (at: string | null, by: string | null) => at
    ? `✓ ${new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}${by ? `, ${by}` : ''}` : null;

  return (
    <Modal onClose={onClose} title={`Заявка на возврат #${rq.number}`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, minWidth: 320 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 16px' }}>
          <div><span style={{ color: 'var(--text-2)' }}>Статус</span>
            <div style={{ fontWeight: 600, color: STATUS_COLOR[rqFull.status] ?? 'var(--text)' }}>{STATUS_LABEL[rqFull.status] ?? rqFull.status}</div>
          </div>
          <div><span style={{ color: 'var(--text-2)' }}>Сумма</span><div style={{ fontWeight: 700 }}>{fmtM(amount)}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Клиент</span><div>{rqFull.crm_clients?.full_name ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Телефон</span><div>{rqFull.crm_clients?.phone ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Абонемент</span><div>{rqFull.crm_sale_items?.name ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Продажа</span><div>{rqFull.crm_sales ? `#${rqFull.crm_sales.number}` : '—'}</div></div>
          <div style={{ gridColumn: '1/-1' }}><span style={{ color: 'var(--text-2)' }}>Причина</span><div>{rqFull.reason ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Создал</span><div>{rqFull.created_by_name} · {fmtRefundDate(rqFull.created_at)}</div></div>
          {rqFull.decided_by_name && <div><span style={{ color: 'var(--text-2)' }}>Решение</span><div>{rqFull.decided_by_name}{rqFull.decision_comment ? `: ${rqFull.decision_comment}` : ''}</div></div>}
          {rqFull.done_by_name && <div><span style={{ color: 'var(--text-2)' }}>Провёл</span><div>{rqFull.done_by_name} · {fmtRefundDate(rqFull.done_at)}</div></div>}
        </div>

        {canReprint && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 8 }}>ПОВТОРНАЯ ПЕЧАТЬ</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['rko', 'statement', 'receipt'] as const).map(doc => {
                const atKey = `${doc}_printed_at` as keyof RefundRq;
                const byKey = `${doc}_printed_by_name` as keyof RefundRq;
                const label = { rko: 'РКО', statement: 'Заявление', receipt: 'Возвратный чек' }[doc];
                const printed = fmtPrint(rqFull[atKey] as string | null, rqFull[byKey] as string | null);
                return (
                  <div key={doc} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <button onClick={() => printDoc(doc)}
                      style={{ padding: '7px 8px', borderRadius: 7, border: `1.5px solid ${printed ? 'var(--success)' : 'var(--border)'}`, background: 'var(--surface-2)', fontWeight: 600, fontSize: 11, cursor: 'pointer', fontFamily: 'inherit' }}>
                      {label}
                    </button>
                    {printed && <div style={{ fontSize: 10, color: 'var(--text-2)', textAlign: 'center' }}>{printed}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <iframe ref={printFrame} style={{ display: 'none' }} title="refund-reprint" />
    </Modal>
  );
}

function RefundsSection() {
  const { role, access } = useContext(PermContext);
  const canExport = role === 'admin' || (access['reports.refunds']?.['export']?.scope ?? 'none') !== 'none';
  const [from, setFrom]         = useState(monthStart);
  const [to, setTo]             = useState(today);
  const [statusFilter, setStatusFilter] = useState<string[]>([...ALL_STATUSES]);
  const [clientQ, setClientQ]   = useState('');
  const [staffQ, setStaffQ]     = useState('');
  const [rows, setRows]         = useState<RefundRq[]>([]);
  const [loading, setLoading]   = useState(false);
  const [selected, setSelected] = useState<RefundRq | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from, to, limit: '500' });
      if (statusFilter.length && statusFilter.length < ALL_STATUSES.length) params.set('status', statusFilter.join(','));
      if (clientQ) params.set('q', clientQ);
      if (staffQ) params.set('staff', staffQ);
      const r = await fetch(`/kviz/api/crm/refund-requests?${params}`, { credentials: 'include' });
      setRows(r.ok ? await r.json() : []);
    } catch {} finally { setLoading(false); }
  }, [from, to, statusFilter, clientQ, staffQ]);

  useEffect(() => { void load(); }, [load]);

  const totalAmt = rows.reduce((s, r) => s + Math.round(Number(r.approved_amount ?? r.calc_amount)), 0);
  const fmtM = (n: number) => n.toLocaleString('ru') + ' ₸';

  function toggleStatus(s: string) {
    setStatusFilter(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s]);
  }

  return (
    <div style={{ padding: '0 16px 32px' }}>
      {/* Filters */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={cs.dateInp} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} style={cs.dateInp} />
        <input placeholder="Клиент" value={clientQ} onChange={e => setClientQ(e.target.value)} style={{ ...cs.dateInp, width: 140 }} />
        <input placeholder="Сотрудник" value={staffQ} onChange={e => setStaffQ(e.target.value)} style={{ ...cs.dateInp, width: 140 }} />
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {ALL_STATUSES.map(s => (
          <button key={s} onClick={() => toggleStatus(s)}
            style={{ padding: '4px 10px', borderRadius: 20, border: `1.5px solid ${STATUS_COLOR[s]}`, background: statusFilter.includes(s) ? STATUS_COLOR[s] : 'transparent', color: statusFilter.includes(s) ? '#fff' : STATUS_COLOR[s], fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>

      {loading && <div style={{ color: 'var(--text-2)', padding: '16px 0' }}>Загрузка…</div>}
      {!loading && rows.length === 0 && <div style={{ color: 'var(--text-2)', padding: '16px 0' }}>Нет записей</div>}

      {!loading && rows.length > 0 && (
        <>
          <div style={{ marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 700, fontSize: 15 }}>{rows.length} заявок · {fmtM(totalAmt)}</span>
            {canExport && (
              <button onClick={() => {
                const ws = XLSX.utils.json_to_sheet(rows.map(r => ({
                  '№': r.number, 'Дата': fmtRefundDate(r.created_at),
                  'Клиент': r.crm_clients?.full_name ?? '',
                  'Абонемент': r.crm_sale_items?.name ?? '',
                  'Сумма': Math.round(Number(r.approved_amount ?? r.calc_amount)),
                  'Статус': STATUS_LABEL[r.status] ?? r.status,
                  'Причина': r.reason ?? '',
                  'Согласовал': r.decided_by_name ?? '',
                  'Провёл': r.done_by_name ?? '',
                  'Заявление': r.statement_printed_at ? fmtRefundDate(r.statement_printed_at) + (r.statement_printed_by_name ? ` · ${r.statement_printed_by_name}` : '') : '',
                })));
                const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Возвраты');
                XLSX.writeFile(wb, `refunds_${from}_${to}.xlsx`);
              }} style={{ ...cs.navBtn, background: 'var(--surface-2)', fontSize: 12 }}>Выгрузить</button>
            )}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={cs.table}>
              <thead>
                <tr>
                  <th style={cs.th}>№</th>
                  <th style={cs.th}>Дата</th>
                  <th style={cs.th}>Клиент</th>
                  <th style={cs.th}>Абонемент</th>
                  <th style={cs.th}>Сумма</th>
                  <th style={cs.th}>Статус</th>
                  <th style={cs.th}>Согласовал</th>
                  <th style={cs.th}>Провёл</th>
                  <th style={cs.th}>Заявление</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} style={{ ...cs.tr, cursor: 'pointer' }} onDoubleClick={() => setSelected(r)}>
                    <td style={cs.td}>{r.number}</td>
                    <td style={cs.td}>{fmtRefundDate(r.created_at)}</td>
                    <td style={cs.td}>{r.crm_clients?.full_name ?? '—'}</td>
                    <td style={cs.td}>{r.crm_sale_items?.name ?? '—'}</td>
                    <td style={{ ...cs.td, fontWeight: 600 }}>{fmtM(Math.round(Number(r.approved_amount ?? r.calc_amount)))}</td>
                    <td style={cs.td}><span style={{ color: STATUS_COLOR[r.status] ?? 'var(--text)', fontWeight: 600, fontSize: 12 }}>{STATUS_LABEL[r.status] ?? r.status}</span></td>
                    <td style={cs.td}>{r.decided_by_name ?? '—'}</td>
                    <td style={cs.td}>{r.done_by_name ? `${r.done_by_name}, ${fmtRefundDate(r.done_at)}` : '—'}</td>
                    <td style={cs.td}>{r.statement_printed_at ? fmtRefundDate(r.statement_printed_at) + (r.statement_printed_by_name ? ` · ${r.statement_printed_by_name}` : '') : '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4} style={{ ...cs.td, fontWeight: 700, textAlign: 'right' }}>Итого:</td>
                  <td style={{ ...cs.td, fontWeight: 700 }}>{fmtM(totalAmt)}</td>
                  <td colSpan={4} style={cs.td} />
                </tr>
              </tfoot>
            </table>
          </div>
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-2)' }}>Двойной клик — открыть документ</div>
        </>
      )}
      {selected && <RefundDocModal rq={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

// ── Prepayments section ───────────────────────────────────────────────────────

interface PrepayRow {
  id: string; number: number; total: number; paid_amount: number; debt_amount: number; pay_mode: string;
  cashier: string; manager: string | null; created_at: string; client_id: string | null;
  crm_clients: { full_name: string; phone: string | null } | null;
  crm_sale_payments: { payment_method_id: string; amount: number; kind: string | null; paid_at: string | null }[];
}

function PrepaymentsSection() {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo]     = useState(today);
  const [rows, setRows] = useState<PrepayRow[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from, to, limit: '500' });
      const r = await fetch(`/kviz/api/crm/sales/with-debt?${params}`, { credentials: 'include' });
      setRows(r.ok ? await r.json() : []);
    } catch {} finally { setLoading(false); }
  }, [from, to]);

  useEffect(() => { void load(); }, [load]);

  const fmtM = (n: number) => n.toLocaleString('ru') + ' ₸';
  const totalDebt = rows.reduce((s, r) => s + Number(r.debt_amount ?? 0), 0);
  const totalPaid = rows.reduce((s, r) => s + Number(r.paid_amount ?? 0), 0);

  return (
    <div style={{ padding: '0 16px 32px' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={cs.dateInp} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} style={cs.dateInp} />
        <button onClick={load} style={{ ...cs.navBtn, background: 'var(--primary)', color: '#fff', fontSize: 12 }}>Обновить</button>
      </div>
      {loading && <div style={{ color: 'var(--text-2)', padding: '16px 0' }}>Загрузка…</div>}
      {!loading && rows.length === 0 && <div style={{ color: 'var(--text-2)', padding: '16px 0' }}>Нет предоплат за период</div>}
      {!loading && rows.length > 0 && (
        <>
          <div style={{ marginBottom: 10, display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span>Продаж: <b>{rows.length}</b></span>
            <span>Оплачено: <b>{fmtM(totalPaid)}</b></span>
            <span>Долг: <b style={{ color: 'var(--warning)' }}>{fmtM(totalDebt)}</b></span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={cs.table}>
              <thead>
                <tr>
                  <th style={cs.th}>№</th>
                  <th style={cs.th}>Дата</th>
                  <th style={cs.th}>Клиент</th>
                  <th style={cs.th}>Итого</th>
                  <th style={cs.th}>Оплачено</th>
                  <th style={cs.th}>Долг</th>
                  <th style={cs.th}>Режим</th>
                  <th style={cs.th}>Кассир</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} style={cs.tr}>
                    <td style={cs.td}>{r.number}</td>
                    <td style={cs.td}>{fmtDate(r.created_at.slice(0, 10))}</td>
                    <td style={cs.td}>{r.crm_clients?.full_name ?? '—'}</td>
                    <td style={{ ...cs.td, fontWeight: 600 }}>{fmtM(r.total)}</td>
                    <td style={cs.td}>{fmtM(Number(r.paid_amount ?? 0))}</td>
                    <td style={{ ...cs.td, color: 'var(--warning)', fontWeight: 600 }}>{fmtM(Number(r.debt_amount ?? 0))}</td>
                    <td style={cs.td}>{r.pay_mode === 'prepay' ? 'Предоплата' : 'Рассрочка'}</td>
                    <td style={cs.td}>{r.cashier}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4} style={{ ...cs.td, fontWeight: 700, textAlign: 'right' }}>Итого:</td>
                  <td style={{ ...cs.td, fontWeight: 700 }}>{fmtM(totalPaid)}</td>
                  <td style={{ ...cs.td, fontWeight: 700, color: 'var(--warning)' }}>{fmtM(totalDebt)}</td>
                  <td colSpan={2} style={cs.td} />
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ── Installments section ──────────────────────────────────────────────────────

interface InstallmentRow {
  id: string; sale_id: string; n: number; due_date: string; amount: number;
  paid_amount: number; paid_at: string | null; status: string;
  crm_sales: { number: number; cashier: string; client_id: string | null; crm_clients: { full_name: string; phone: string | null } | null } | null;
}

const INSTALL_STATUS_LABEL: Record<string, string> = {
  pending: 'Ожидает', partial: 'Частично', paid: 'Оплачен', cancelled: 'Отменён',
};
const INSTALL_STATUS_COLOR: Record<string, string> = {
  pending: 'var(--text-2)', partial: 'var(--warning)', paid: 'var(--success)', cancelled: 'var(--text-3)',
};

function InstallmentsSection() {
  const [from, setFrom]   = useState(monthStart);
  const [to, setTo]       = useState(today);
  const [status, setStatus] = useState('');
  const [rows, setRows]   = useState<InstallmentRow[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from, to, limit: '500' });
      if (status) params.set('status', status);
      const r = await fetch(`/kviz/api/crm/installments?${params}`, { credentials: 'include' });
      setRows(r.ok ? await r.json() : []);
    } catch {} finally { setLoading(false); }
  }, [from, to, status]);

  useEffect(() => { void load(); }, [load]);

  const fmtM = (n: number) => n.toLocaleString('ru') + ' ₸';
  const today10 = new Date().toISOString().slice(0, 10);
  const totalAmount = rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);
  const totalPaid   = rows.reduce((s, r) => s + Number(r.paid_amount ?? 0), 0);

  return (
    <div style={{ padding: '0 16px 32px' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={cs.dateInp} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} style={cs.dateInp} />
        <select value={status} onChange={e => setStatus(e.target.value)} style={{ ...cs.dateInp, width: 'auto' }}>
          <option value="">Все статусы</option>
          {Object.entries(INSTALL_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button onClick={load} style={{ ...cs.navBtn, background: 'var(--primary)', color: '#fff', fontSize: 12 }}>Обновить</button>
      </div>
      {loading && <div style={{ color: 'var(--text-2)', padding: '16px 0' }}>Загрузка…</div>}
      {!loading && rows.length === 0 && <div style={{ color: 'var(--text-2)', padding: '16px 0' }}>Нет данных</div>}
      {!loading && rows.length > 0 && (
        <>
          <div style={{ marginBottom: 10, display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span>Платежей: <b>{rows.length}</b></span>
            <span>Сумма: <b>{fmtM(totalAmount)}</b></span>
            <span>Оплачено: <b style={{ color: 'var(--success)' }}>{fmtM(totalPaid)}</b></span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={cs.table}>
              <thead>
                <tr>
                  <th style={cs.th}>Продажа</th>
                  <th style={cs.th}>Клиент</th>
                  <th style={cs.th}>Платёж №</th>
                  <th style={cs.th}>Дата</th>
                  <th style={cs.th}>Сумма</th>
                  <th style={cs.th}>Оплачено</th>
                  <th style={cs.th}>Статус</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const isOverdue = r.status !== 'paid' && r.status !== 'cancelled' && r.due_date < today10;
                  return (
                    <tr key={r.id} style={{ ...cs.tr, background: isOverdue ? '#fef2f2' : undefined }}>
                      <td style={cs.td}>#{r.crm_sales?.number ?? '—'}</td>
                      <td style={cs.td}>{r.crm_sales?.crm_clients?.full_name ?? '—'}</td>
                      <td style={cs.td}>{r.n}</td>
                      <td style={{ ...cs.td, color: isOverdue ? 'var(--danger)' : 'inherit' }}>{fmtDate(r.due_date)}</td>
                      <td style={{ ...cs.td, fontWeight: 600 }}>{fmtM(r.amount)}</td>
                      <td style={cs.td}>{r.paid_amount > 0 ? fmtM(r.paid_amount) : '—'}</td>
                      <td style={cs.td}><span style={{ color: INSTALL_STATUS_COLOR[r.status] ?? 'inherit', fontWeight: 600, fontSize: 12 }}>{INSTALL_STATUS_LABEL[r.status] ?? r.status}</span></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4} style={{ ...cs.td, fontWeight: 700, textAlign: 'right' }}>Итого:</td>
                  <td style={{ ...cs.td, fontWeight: 700 }}>{fmtM(totalAmount)}</td>
                  <td style={{ ...cs.td, fontWeight: 700 }}>{fmtM(totalPaid)}</td>
                  <td style={cs.td} />
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ── Stock shell section ───────────────────────────────────────────────────────

interface StockPivotRow {
  key: string; name: string; barcode: string | null; nomenclature: string | null; unit: string | null;
  qty_by_wh: Record<string, number>;
  pp_by_wh: Record<string, number | null>; // purchase_price per wh
  rp_by_wh: Record<string, number>;        // retail_price per wh
  total_qty: number; total_cost: number; total_retail: number;
}

interface StockBranchGroup { branch_id: string; branch_name: string; warehouses: StockRawWh[] }

function printViaIframe(html: string) {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open(); doc.write(html); doc.close();
  setTimeout(() => {
    try { iframe.contentWindow!.print(); } catch {}
    setTimeout(() => document.body.removeChild(iframe), 1000);
  }, 300);
}

function buildStockExcel(resp: StockRaw, settings: ReportSettingsValue, showPrices: boolean, forRecount: boolean) {
  const { warehouses: whs, rows } = resp;
  const p = settings.period as any;
  const dateLabel = p?.at ? `${p.at.split('-').reverse().join('.')} ${p.time ?? '23:59'}:00` : '';

  // Pivot by barcode || name
  const map = new Map<string, StockPivotRow>();
  for (const r of rows) {
    const key = r.barcode?.trim() || r.name;
    if (!map.has(key)) map.set(key, { key, name: r.name, barcode: r.barcode, nomenclature: r.nomenclature, unit: r.unit, qty_by_wh: {}, pp_by_wh: {}, rp_by_wh: {}, total_qty: 0, total_cost: 0, total_retail: 0 });
    const pv = map.get(key)!;
    pv.qty_by_wh[r.warehouse_id] = (pv.qty_by_wh[r.warehouse_id] ?? 0) + r.qty;
    if (!pv.pp_by_wh[r.warehouse_id]) pv.pp_by_wh[r.warehouse_id] = r.purchase_price;
    if (!pv.rp_by_wh[r.warehouse_id]) pv.rp_by_wh[r.warehouse_id] = r.retail_price;
    pv.total_qty += r.qty;
    pv.total_cost += r.qty * (r.purchase_price ?? 0);
    pv.total_retail += r.qty * r.retail_price;
  }
  const pivoted = [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));

  const nCols = showPrices ? 4 : 2;
  const wb = XLSX.utils.book_new();

  if (forRecount) {
    const header = ['Номенклатура, Код', ...whs.flatMap(w => [`${w.label} Учёт`, 'Факт', 'Разница'])];
    const data: (string | number | null)[][] = [header];
    for (const pv of pivoted) {
      data.push([`${pv.name}${pv.barcode ? ', ' + pv.barcode : ''}`, ...whs.flatMap(w => [pv.qty_by_wh[w.id] ?? 0, null, null])]);
    }
    data.push([]);
    data.push(['Пересчитал: ____________________', ...whs.flatMap(() => ['', '', '']), 'Дата: ____________']);
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!cols'] = [{ wch: 40 }, ...whs.flatMap(() => [{ wch: 12 }, { wch: 10 }, { wch: 10 }])];
    ws['!pageSetup'] = { orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 0 };
    XLSX.utils.book_append_sheet(wb, ws, 'Остатки');
    XLSX.writeFile(wb, `Остатки_пересчёт_${p?.at ?? ''}.xlsx`);
    return;
  }

  const colLabels = showPrices ? ['кол.', 'Закуп', '%', 'Розница'] : ['кол.', 'Розница'];
  const h1 = ['Организация', ...whs.flatMap(w => [w.label, ...Array(nCols - 1).fill('')]), 'Итого', ...Array(nCols - 1).fill('')];
  const h2 = ['Филиал', ...whs.flatMap(() => colLabels), ...colLabels];
  const h3 = ['Номенклатура, Код', ...Array(whs.length * nCols + nCols).fill('')];
  const data: (string | number | null)[][] = [h1, h2, h3];
  for (const pv of pivoted) {
    const cells: (string | number | null)[] = [`${pv.name}${pv.barcode ? ', ' + pv.barcode : ''}`];
    for (const w of whs) {
      const q = pv.qty_by_wh[w.id] ?? 0;
      const c = q * (pv.pp_by_wh[w.id] ?? 0); const r2 = q * (pv.rp_by_wh[w.id] ?? 0);
      cells.push(q);
      if (showPrices) { cells.push(c); cells.push(c > 0 ? parseFloat(((r2 - c) / c * 100).toFixed(2)) : null); }
      cells.push(r2);
    }
    cells.push(pv.total_qty);
    if (showPrices) { cells.push(pv.total_cost); cells.push(pv.total_cost > 0 ? parseFloat(((pv.total_retail - pv.total_cost) / pv.total_cost * 100).toFixed(2)) : null); }
    cells.push(pv.total_retail);
    data.push(cells);
  }
  const ws = XLSX.utils.aoa_to_sheet(data);
  const merges: XLSX.Range[] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: whs.length * nCols + nCols } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 0 } },
  ];
  for (let i = 0; i < whs.length; i++) merges.push({ s: { r: 0, c: 1 + i * nCols }, e: { r: 0, c: 1 + i * nCols + nCols - 1 } });
  merges.push({ s: { r: 0, c: 1 + whs.length * nCols }, e: { r: 0, c: 1 + whs.length * nCols + nCols - 1 } });
  ws['!merges'] = merges;
  ws['!cols'] = [{ wch: 40 }, ...Array(whs.length * nCols + nCols).fill({ wch: 11 })];
  ws['!pageSetup'] = { orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 0 };
  XLSX.utils.book_append_sheet(wb, ws, 'Остатки');
  XLSX.writeFile(wb, `Остатки_${p?.at ?? ''}.xlsx`);
}

function StockPivotTable({ resp, settings, faded, showPrices }: { resp: StockRaw; settings: ReportSettingsValue; faded: boolean; showPrices: boolean }) {
  const { rows, warehouses: rawWhs, discrepancy, org } = resp;
  const p = settings.period as any;
  const dateLabel = p?.at ? `${(p.at as string).split('-').reverse().join('.')} ${p.time ?? '23:59'}:00` : '';

  // Pivot: merge by barcode || name
  const pivoted = useMemo<StockPivotRow[]>(() => {
    const map = new Map<string, StockPivotRow>();
    for (const r of rows) {
      const key = r.barcode?.trim() || r.name;
      if (!map.has(key)) map.set(key, { key, name: r.name, barcode: r.barcode, nomenclature: r.nomenclature, unit: r.unit, qty_by_wh: {}, pp_by_wh: {}, rp_by_wh: {}, total_qty: 0, total_cost: 0, total_retail: 0 });
      const pv = map.get(key)!;
      pv.qty_by_wh[r.warehouse_id] = (pv.qty_by_wh[r.warehouse_id] ?? 0) + r.qty;
      if (!pv.pp_by_wh[r.warehouse_id]) pv.pp_by_wh[r.warehouse_id] = r.purchase_price;
      if (!pv.rp_by_wh[r.warehouse_id]) pv.rp_by_wh[r.warehouse_id] = r.retail_price;
      pv.total_qty += r.qty;
      pv.total_cost += r.qty * (r.purchase_price ?? 0);
      pv.total_retail += r.qty * r.retail_price;
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [rows]);

  // Branch groups
  const branchGroups = useMemo<StockBranchGroup[]>(() => {
    const gmap = new Map<string, StockBranchGroup>();
    for (const w of rawWhs) {
      if (!gmap.has(w.branch_id)) gmap.set(w.branch_id, { branch_id: w.branch_id, branch_name: w.branch_name, warehouses: [] });
      gmap.get(w.branch_id)!.warehouses.push(w);
    }
    return [...gmap.values()];
  }, [rawWhs]);

  const isMultiBranch = branchGroups.length > 1;
  const totals = useMemo(() => ({ qty: pivoted.reduce((s, r) => s + r.total_qty, 0), cost: pivoted.reduce((s, r) => s + r.total_cost, 0), retail: pivoted.reduce((s, r) => s + r.total_retail, 0) }), [pivoted]);

  function fmtQ(n: number)   { return n.toLocaleString('ru', { maximumFractionDigits: 3 }); }
  function fmtMon(n: number) { return n.toLocaleString('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmtPct(cost: number, retail: number) { return cost === 0 ? '' : ((retail - cost) / cost * 100).toFixed(2); }

  const nCols = showPrices ? 4 : 2; // cols per warehouse column group
  const totalWhs = rawWhs.length;

  const thSt: React.CSSProperties = { ...s.th8, textAlign: 'center', border: '1px solid var(--border)', whiteSpace: 'nowrap' };
  const tdR: React.CSSProperties  = { ...s.td8, textAlign: 'right', border: '1px solid var(--border)' };
  const tdL: React.CSSProperties  = { ...s.td8, border: '1px solid var(--border)' };

  function whSubCols(w: StockRawWh, pv: StockPivotRow) {
    const q = pv.qty_by_wh[w.id] ?? 0;
    const pp = pv.pp_by_wh[w.id] ?? null;
    const rp = pv.rp_by_wh[w.id] ?? 0;
    const c = q * (pp ?? 0); const r2 = q * rp;
    return [
      <td key={`q-${w.id}`} style={tdR}>{fmtQ(q)}</td>,
      ...(showPrices ? [
        <td key={`c-${w.id}`} style={tdR}>{c > 0 ? fmtMon(c) : ''}</td>,
        <td key={`p-${w.id}`} style={tdR}>{fmtPct(c, r2)}</td>,
      ] : []),
      <td key={`r-${w.id}`} style={tdR}>{r2 > 0 ? fmtMon(r2) : ''}</td>,
    ];
  }

  function branchSubtotalCells(bg: StockBranchGroup, pv: StockPivotRow) {
    const bq = bg.warehouses.reduce((s, w) => s + (pv.qty_by_wh[w.id] ?? 0), 0);
    const bc = bg.warehouses.reduce((s, w) => s + (pv.qty_by_wh[w.id] ?? 0) * (pv.pp_by_wh[w.id] ?? 0), 0);
    const br2 = bg.warehouses.reduce((s, w) => s + (pv.qty_by_wh[w.id] ?? 0) * (pv.rp_by_wh[w.id] ?? 0), 0);
    return [
      <td key={`bq-${bg.branch_id}`} style={{ ...tdR, fontWeight: 600 }}>{fmtQ(bq)}</td>,
      ...(showPrices ? [
        <td key={`bc-${bg.branch_id}`} style={tdR}>{bc > 0 ? fmtMon(bc) : ''}</td>,
        <td key={`bp-${bg.branch_id}`} style={tdR}>{fmtPct(bc, br2)}</td>,
      ] : []),
      <td key={`br-${bg.branch_id}`} style={tdR}>{br2 > 0 ? fmtMon(br2) : ''}</td>,
    ];
  }

  const totalSpanWhs = totalWhs * nCols + (isMultiBranch ? branchGroups.length * nCols : 0) + nCols;

  const orgName  = org?.legal_name ?? '';
  const orgBin   = org?.bin ?? '';
  const shortCode = org?.short_code ?? '';

  return (
    <div style={{ ...s.section, opacity: faded ? 0.5 : 1 }}>
      {discrepancy && discrepancy.count > 0 && (
        <div style={{ background: '#FEF3C7', border: '1px solid #F59E0B', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10, color: '#92400E' }}>
          ⚠️ История движения не сходится с текущим остатком по {discrepancy.count} позициям. Смотрите лог сервера.
        </div>
      )}
      {pivoted.length === 0 && (
        <div style={s.empty}>Нет данных</div>
      )}
      {pivoted.length > 0 && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <button style={s.csvBtn} onClick={() => buildStockExcel(resp, settings, showPrices, true)}>📄 Документ для пересчёта (Excel)</button>
          </div>
          <div style={{ marginBottom: 10, fontSize: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>Остатки товаров</div>
            <div style={{ color: 'var(--text-2)' }}>Параметры: Период: {dateLabel}</div>
            {(orgName || shortCode) && (
              <div style={{ color: 'var(--text-2)', marginTop: 2 }}>
                Отбор: {orgName && <>Организация «{orgName}»{orgBin ? ` БИН ${orgBin}` : ''}</>}
                {shortCode && <> · Филиал {shortCode}</>}
              </div>
            )}
          </div>
          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, minWidth: totalWhs * 120 + 240 }}>
              <thead style={{ position: 'sticky', top: 0, zIndex: 2, background: 'var(--surface)' }}>
                {/* Row 1: org / branch groups */}
                <tr style={{ background: 'var(--surface-2)' }}>
                  <th style={{ ...thSt, textAlign: 'left' }}>Организация</th>
                  {isMultiBranch
                    ? branchGroups.map(bg => (
                        <th key={bg.branch_id} colSpan={bg.warehouses.length * nCols + nCols} style={thSt}>{bg.branch_name}</th>
                      ))
                    : rawWhs.map(w => <th key={w.id} colSpan={nCols} style={thSt}>{w.label}</th>)
                  }
                  <th colSpan={nCols} style={thSt}>Итого</th>
                </tr>
                {/* Row 2: wh / sub-headers */}
                <tr style={{ background: 'var(--surface-2)' }}>
                  <th style={{ ...thSt, textAlign: 'left' }}>{isMultiBranch ? 'Филиал' : 'Филиал'}</th>
                  {isMultiBranch
                    ? branchGroups.flatMap(bg => [
                        ...bg.warehouses.flatMap(w => [
                          <th key={`wh-${w.id}`} colSpan={nCols} style={thSt}>{w.label}</th>
                        ]),
                        <th key={`sub-${bg.branch_id}`} colSpan={nCols} style={{ ...thSt, fontStyle: 'italic' }}>Итого {bg.branch_name}</th>,
                      ])
                    : rawWhs.flatMap(w => (showPrices
                        ? ['кол.', 'Закуп', '%', 'Розница'].map(h => <th key={`${w.id}-${h}`} style={thSt}>{h}</th>)
                        : ['кол.', 'Розница'].map(h => <th key={`${w.id}-${h}`} style={thSt}>{h}</th>)))
                  }
                  {(showPrices ? ['кол.', 'Закуп', '%', 'Розница'] : ['кол.', 'Розница']).map(h => <th key={`tot-${h}`} style={thSt}>{h}</th>)}
                </tr>
                {/* Row 3 for multi-branch: wh sub-headers */}
                {isMultiBranch && (
                  <tr style={{ background: 'var(--surface-2)' }}>
                    <th style={{ ...thSt, textAlign: 'left', minWidth: 240 }}>Номенклатура, Код</th>
                    {branchGroups.flatMap(bg => [
                      ...bg.warehouses.flatMap(w =>
                        (showPrices ? ['кол.', 'Закуп', '%', 'Розница'] : ['кол.', 'Розница']).map(h => <th key={`${w.id}-${h}`} style={thSt}>{h}</th>)
                      ),
                      ...(showPrices ? ['кол.', 'Закуп', '%', 'Розница'] : ['кол.', 'Розница']).map(h => <th key={`sub-${bg.branch_id}-${h}`} style={thSt}>{h}</th>),
                    ])}
                    {Array(nCols).fill(null).map((_, i) => <th key={`gt-e${i}`} style={thSt} />)}
                  </tr>
                )}
                {!isMultiBranch && (
                  <tr style={{ background: 'var(--surface-2)' }}>
                    <th style={{ ...thSt, textAlign: 'left', minWidth: 240 }}>Номенклатура, Код</th>
                    {rawWhs.flatMap((_, i) => Array(nCols).fill(null).map((__, j) => <th key={`e${i}-${j}`} style={thSt} />))}
                    {Array(nCols).fill(null).map((_, i) => <th key={`gt-e${i}`} style={thSt} />)}
                  </tr>
                )}
              </thead>
              <tbody>
                {/* Org / branch summary rows */}
                {orgName && !isMultiBranch && (
                  <tr style={{ background: 'var(--surface-2)', fontWeight: 700 }}>
                    <td style={tdL}>{orgName}{orgBin ? ` (БИН ${orgBin})` : ''}</td>
                    {rawWhs.flatMap(w => {
                      const q = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0), 0);
                      const c = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.pp_by_wh[w.id] ?? 0), 0);
                      const r2 = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.rp_by_wh[w.id] ?? 0), 0);
                      return [<td key={`og-q-${w.id}`} style={tdR}>{fmtQ(q)}</td>, ...(showPrices ? [<td key={`og-c-${w.id}`} style={tdR}>{fmtMon(c)}</td>, <td key={`og-pct-${w.id}`} style={tdR}>{fmtPct(c, r2)}</td>] : []), <td key={`og-r-${w.id}`} style={tdR}>{fmtMon(r2)}</td>];
                    })}
                    <td style={tdR}>{fmtQ(totals.qty)}</td>
                    {showPrices && <><td style={tdR}>{fmtMon(totals.cost)}</td><td style={tdR}>{fmtPct(totals.cost, totals.retail)}</td></>}
                    <td style={tdR}>{fmtMon(totals.retail)}</td>
                  </tr>
                )}
                {/* Product rows */}
                {pivoted.map(pv => (
                  <tr key={pv.key} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ ...tdL, paddingLeft: 24 }}>
                      {pv.name}
                      {pv.barcode ? <span style={{ color: 'var(--text-3)' }}>, {pv.barcode}</span> : null}
                      {pv.nomenclature ? <span style={{ color: 'var(--text-3)', fontSize: 10 }}> ({pv.nomenclature})</span> : null}
                    </td>
                    {isMultiBranch
                      ? branchGroups.flatMap(bg => [...bg.warehouses.flatMap(w => whSubCols(w, pv)), ...branchSubtotalCells(bg, pv)])
                      : rawWhs.flatMap(w => whSubCols(w, pv))
                    }
                    <td style={{ ...tdR, fontWeight: 600 }}>{fmtQ(pv.total_qty)}</td>
                    {showPrices && <><td style={tdR}>{pv.total_cost > 0 ? fmtMon(pv.total_cost) : ''}</td><td style={tdR}>{fmtPct(pv.total_cost, pv.total_retail)}</td></>}
                    <td style={tdR}>{pv.total_retail > 0 ? fmtMon(pv.total_retail) : ''}</td>
                  </tr>
                ))}
                {/* Totals row */}
                <tr style={{ borderTop: '2px solid var(--border)', fontWeight: 700, background: 'var(--surface-2)' }}>
                  <td style={tdL}>Итого</td>
                  {isMultiBranch
                    ? branchGroups.flatMap(bg => [
                        ...bg.warehouses.flatMap(w => {
                          const q = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0), 0);
                          const c = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.pp_by_wh[w.id] ?? 0), 0);
                          const r2 = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.rp_by_wh[w.id] ?? 0), 0);
                          return [<td key={`t-q-${w.id}`} style={tdR}>{fmtQ(q)}</td>, ...(showPrices ? [<td key={`t-c-${w.id}`} style={tdR}>{fmtMon(c)}</td>, <td key={`t-pct-${w.id}`} style={tdR}>{fmtPct(c, r2)}</td>] : []), <td key={`t-r-${w.id}`} style={tdR}>{fmtMon(r2)}</td>];
                        }),
                        ...(() => {
                          const bq = bg.warehouses.reduce((s, w) => s + pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0), 0), 0);
                          const bc = bg.warehouses.reduce((s, w) => s + pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.pp_by_wh[w.id] ?? 0), 0), 0);
                          const br2 = bg.warehouses.reduce((s, w) => s + pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.rp_by_wh[w.id] ?? 0), 0), 0);
                          return [<td key={`tbq-${bg.branch_id}`} style={tdR}>{fmtQ(bq)}</td>, ...(showPrices ? [<td key={`tbc-${bg.branch_id}`} style={tdR}>{fmtMon(bc)}</td>, <td key={`tbp-${bg.branch_id}`} style={tdR}>{fmtPct(bc, br2)}</td>] : []), <td key={`tbr-${bg.branch_id}`} style={tdR}>{fmtMon(br2)}</td>];
                        })(),
                      ])
                    : rawWhs.flatMap(w => {
                        const q = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0), 0);
                        const c = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.pp_by_wh[w.id] ?? 0), 0);
                        const r2 = pivoted.reduce((sm, pv) => sm + (pv.qty_by_wh[w.id] ?? 0) * (pv.rp_by_wh[w.id] ?? 0), 0);
                        return [<td key={`t-q-${w.id}`} style={tdR}>{fmtQ(q)}</td>, ...(showPrices ? [<td key={`t-c-${w.id}`} style={tdR}>{fmtMon(c)}</td>, <td key={`t-pct-${w.id}`} style={tdR}>{fmtPct(c, r2)}</td>] : []), <td key={`t-r-${w.id}`} style={tdR}>{fmtMon(r2)}</td>];
                      })
                  }
                  <td style={tdR}>{fmtQ(totals.qty)}</td>
                  {showPrices && <><td style={tdR}>{fmtMon(totals.cost)}</td><td style={tdR}>{fmtPct(totals.cost, totals.retail)}</td></>}
                  <td style={tdR}>{fmtMon(totals.retail)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function StockShellSection() {
  const showPrices = useCan('sklad.money', 'view') || useRole() === 'admin';
  const isAdmin = useRole() === 'admin';
  const [variantsOpen, setVariantsOpen] = useState(false);
  const [settingsKey, setSettingsKey]   = useState(0);
  const config = CONFIG_BY_ID['stock']!;

  function applyVariant(sv: ReportSettingsValue) {
    try { localStorage.setItem(lsKey('stock'), JSON.stringify(sv)); } catch {}
    setSettingsKey(k => k + 1);
    setVariantsOpen(false);
  }

  let currentSettings: ReportSettingsValue;
  try { const raw = localStorage.getItem(lsKey('stock')); currentSettings = raw ? JSON.parse(raw) : defaultSettings(config); } catch { currentSettings = defaultSettings(config); }

  const renderFn = useCallback((data: ReportData, sv: ReportSettingsValue, faded: boolean) => {
    const resp = data.raw as StockRaw | null;
    if (!resp) return null;
    return <StockPivotTable resp={resp} settings={sv} faded={faded} showPrices={showPrices} />;
  }, [showPrices]);

  const onExcelFn = useCallback((_sv: ReportSettingsValue, data: ReportData) => {
    const resp = data.raw as StockRaw | null;
    if (resp) buildStockExcel(resp, _sv, showPrices, false);
  }, [showPrices]);

  const onPrintFn = useCallback((_sv: ReportSettingsValue, data: ReportData) => {
    const resp = data.raw as StockRaw | null;
    if (!resp) return;
    const { rows, warehouses: whs, org } = resp;
    const p = _sv.period as Record<string, string>;
    const dateLabel = p?.at ? `${p.at.split('-').reverse().join('.')} ${p.time ?? '23:59'}:00` : '';
    const orgName = org?.legal_name ?? '';
    // pivot
    const map = new Map<string, StockPivotRow>();
    for (const r of rows) {
      const key = r.barcode?.trim() || r.name;
      if (!map.has(key)) map.set(key, { key, name: r.name, barcode: r.barcode, nomenclature: r.nomenclature, unit: r.unit, qty_by_wh: {}, pp_by_wh: {}, rp_by_wh: {}, total_qty: 0, total_cost: 0, total_retail: 0 });
      const pv = map.get(key)!;
      pv.qty_by_wh[r.warehouse_id] = (pv.qty_by_wh[r.warehouse_id] ?? 0) + r.qty;
      if (!pv.pp_by_wh[r.warehouse_id]) pv.pp_by_wh[r.warehouse_id] = r.purchase_price;
      if (!pv.rp_by_wh[r.warehouse_id]) pv.rp_by_wh[r.warehouse_id] = r.retail_price;
      pv.total_qty += r.qty;
      pv.total_cost += r.qty * (r.purchase_price ?? 0);
      pv.total_retail += r.qty * r.retail_price;
    }
    const pvd = [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const fQ = (n: number) => n.toLocaleString('ru', { maximumFractionDigits: 3 });
    const fM = (n: number) => n.toLocaleString('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fP = (c: number, r2: number) => c > 0 ? ((r2 - c) / c * 100).toFixed(2) : '';
    const nC = showPrices ? 4 : 2;
    const colLabels = showPrices ? ['кол.', 'Закуп', '%', 'Розница'] : ['кол.', 'Розница'];
    const th = 'border:1px solid #aaa;padding:2px 4px;font-size:9pt;background:#f5f5f5;text-align:center';
    const tdR = 'border:1px solid #aaa;padding:2px 4px;font-size:9pt;text-align:right';
    const tdL = 'border:1px solid #aaa;padding:2px 4px;font-size:9pt';
    const h1 = `<tr><th style="${th};text-align:left">Организация</th>${whs.map(w => `<th colspan="${nC}" style="${th}">${w.label}</th>`).join('')}<th colspan="${nC}" style="${th}">Итого</th></tr>`;
    const h2 = `<tr><th style="${th};text-align:left">Номенклатура, Код</th>${whs.flatMap(() => colLabels.map(h => `<th style="${th}">${h}</th>`)).join('')}${colLabels.map(h => `<th style="${th}">${h}</th>`).join('')}</tr>`;
    const bodyRows = pvd.map(pv => {
      const whCells = whs.flatMap(w => {
        const q = pv.qty_by_wh[w.id] ?? 0;
        const c = q * (pv.pp_by_wh[w.id] ?? 0); const r2 = q * (pv.rp_by_wh[w.id] ?? 0);
        return [`<td style="${tdR}">${fQ(q)}</td>`, ...(showPrices ? [`<td style="${tdR}">${c > 0 ? fM(c) : ''}</td>`, `<td style="${tdR}">${fP(c, r2)}</td>`] : []), `<td style="${tdR}">${r2 > 0 ? fM(r2) : ''}</td>`];
      }).join('');
      const totCells = [`<td style="${tdR}">${fQ(pv.total_qty)}</td>`, ...(showPrices ? [`<td style="${tdR}">${pv.total_cost > 0 ? fM(pv.total_cost) : ''}</td>`, `<td style="${tdR}">${fP(pv.total_cost, pv.total_retail)}</td>`] : []), `<td style="${tdR}">${pv.total_retail > 0 ? fM(pv.total_retail) : ''}</td>`].join('');
      return `<tr><td style="${tdL}">${pv.name}${pv.barcode ? ', ' + pv.barcode : ''}</td>${whCells}${totCells}</tr>`;
    }).join('');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Остатки товаров</title><style>body{font-family:Arial,sans-serif;font-size:9pt}table{border-collapse:collapse;width:100%}@media print{@page{size:landscape;margin:10mm}}</style></head><body><div style="margin-bottom:8px"><b style="font-size:11pt">Остатки товаров</b><br><span style="color:#555">Период: ${dateLabel}</span>${orgName ? `<br><span style="color:#555">Организация: ${orgName}</span>` : ''}</div><table>${h1}${h2}${bodyRows}</table></body></html>`;
    printViaIframe(html);
  }, [showPrices]);

  return (
    <>
      <ReportShell
        key={settingsKey}
        config={config}
        onFetch={fetchStock}
        onVariants={() => setVariantsOpen(true)}
        onExcel={onExcelFn}
        onPrint={onPrintFn}
        renderData={renderFn}
      />
      {variantsOpen && (
        <VariantsPanel
          report="stock"
          currentSettings={currentSettings}
          onApply={applyVariant}
          onClose={() => setVariantsOpen(false)}
          isAdmin={isAdmin}
        />
      )}
    </>
  );
}


// ── BP Reports section ─────────────────────────────────────────────────────────

type BpCard = Record<string, unknown>;

function fmtBpDate(d: unknown): string {
  if (!d) return '—';
  return String(d);
}
function fmtBpMoney(n: unknown): string {
  if (n === null || n === undefined || n === '') return '—';
  return Number(n).toLocaleString('ru') + ' ₸';
}
function fmtBpDT(iso: unknown): string {
  if (!iso) return '—';
  const d = new Date(new Date(String(iso)).getTime() + 5 * 3600_000);
  return `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}

const PAY_KIND_LABEL: Record<string, string> = { cash: 'Наличные', cashless: 'Безнал', accountant: 'Бухгалтер' };

function BpReportSection({ process }: { process: BpProcess }) {
  const navigate = useNavigate();
  const cfg = BP_PROCESS_MAP.get(process)!;
  const [from, setFrom] = useState(monthStart);
  const [to, setTo]     = useState(today);
  const [stage, setStage] = useState('');
  const [onlyDisc, setOnlyDisc] = useState(false);
  const [fResult, setFResult] = useState('');
  const [rows, setRows] = useState<BpCard[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [editShift, setEditShift] = useState<Partial<ShiftRecord> | null>(null);
  const [savingShift, setSavingShift] = useState(false);
  const [shiftErr, setShiftErr] = useState<string | null>(null);
  const printRef = useRef<HTMLIFrameElement>(null);

  const isCheckin = process === 'checkin';
  const isZReport = process === 'z_report';
  const hasDisc = ['z_report','shift_accept'].includes(process);
  const isExpense = process === 'expense';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from, to });
      if (stage) params.set('stage', stage);
      if (onlyDisc) params.set('discrepancy', 'true');
      if (fResult) params.set('result', fResult);
      const r = await fetch(`/kviz/api/bp/reports/${process}?${params}`, { credentials: 'include' });
      if (r.ok) {
        const d = await r.json();
        // Handle both old array format and new { rows, truncated } format
        if (Array.isArray(d)) { setRows(d); setTruncated(false); }
        else { setRows(d.rows ?? []); setTruncated(!!d.truncated); }
      } else { setRows([]); setTruncated(false); }
    } catch {} finally { setLoading(false); }
  }, [process, from, to, stage, onlyDisc, fResult]);

  useEffect(() => { void load(); }, [load]);

  function openCard(id: string) {
    navigate(`/crm/bp/${process}?card=${id}`);
  }

  // Monthly totals for checkin (hours per person per month)
  const checkinMonthlyTotals = useMemo(() => {
    if (!isCheckin) return [];
    const map = new Map<string, number>();
    for (const card of rows) {
      const ss = card.staff_shifts as Record<string, unknown> | null;
      if (!ss?.started_at || !ss?.ended_at) continue;
      const hours = (new Date(String(ss.ended_at)).getTime() - new Date(String(ss.started_at)).getTime()) / 3_600_000;
      const name = String(card.subject_name ?? '');
      const month = String(card.card_date ?? '').slice(0, 7);
      const key = `${name}|${month}`;
      map.set(key, (map.get(key) ?? 0) + hours);
    }
    return [...map.entries()]
      .map(([k, h]) => { const [name, month] = k.split('|'); return { name, month, hours: h }; })
      .sort((a, b) => a.month.localeCompare(b.month) || a.name.localeCompare(b.name));
  }, [rows, isCheckin]);

  const saveShift = async () => {
    if (!editShift?.id) return;
    setSavingShift(true); setShiftErr(null);
    try {
      const body: Record<string, unknown> = {};
      if (editShift.started_at !== undefined) body.started_at = editShift.started_at;
      if (editShift.ended_at   !== undefined) body.ended_at   = editShift.ended_at;
      if (editShift.status     !== undefined) body.status     = editShift.status;
      if (editShift.replacing  !== undefined) body.replacing  = editShift.replacing;
      if (editShift.comment    !== undefined) body.comment    = editShift.comment;
      const r = await fetch(`/kviz/api/shifts/${editShift.id}`, {
        method: 'PATCH', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Ошибка');
      setEditShift(null);
      await load();
    } catch (e) { setShiftErr(String(e)); }
    finally { setSavingShift(false); }
  };

  function printZReport(doc: Record<string, unknown>) {
    if (!printRef.current) return;
    const iframe = printRef.current;
    iframe.srcdoc = closingDocHtml(doc as Parameters<typeof closingDocHtml>[0]);
    iframe.onload = () => { iframe.contentWindow?.print(); };
  }

  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(rows.map(r => {
      const data = r.data as Record<string, unknown> ?? {};
      const result = data.result as string | undefined;
      const ss = r.staff_shifts as Record<string, unknown> | null;
      const row: Record<string, unknown> = {
        '№': r.no, 'Дата': fmtBpDate(r.card_date), 'Сотрудник': r.subject_name, 'Автор': r.author_name,
        'Стадия': BP_STAGE_LABELS[String(r.stage) as BpStage] ?? r.stage,
        'Сумма': r.amount ?? '', 'Название': r.title ?? '', 'Расхождение': r.has_discrepancy ? 'да' : '',
        'Решение': r.decided_name ?? '', 'Комментарий решения': r.decision_comment ?? '',
      };
      if (hasDisc) row['Итог'] = result === 'even' ? 'Ровно' : result === 'uneven' ? 'Не ровно' : '—';
      if (isExpense) {
        row['Статья расходов'] = data.expense_item_name ?? '';
        row['Вид оплаты'] = PAY_KIND_LABEL[String(data.pay_kind ?? '')] ?? '';
      }
      if (isCheckin && ss) {
        const hrs = ss.started_at && ss.ended_at
          ? ((new Date(String(ss.ended_at)).getTime() - new Date(String(ss.started_at)).getTime()) / 3_600_000).toFixed(1)
          : '';
        row['Начало'] = ss.started_at ? fmtHHMM(String(ss.started_at)) : '';
        row['Конец']  = ss.ended_at   ? fmtHHMM(String(ss.ended_at))   : '';
        row['Часов']  = hrs;
        row['Замена'] = ss.replacing ?? '';
        row['В таблице'] = ss.sheet_synced_end ? 'да' : 'нет';
      }
      if (isZReport) {
        row['№ закрытия']  = data.closing_no ?? '';
        row['Открыл']      = data.opened_by ?? '';
        row['Закрыл']      = data.closed_by ?? '';
        row['Ожидаемые']   = data.expected_cash ?? '';
        row['Фактически']  = data.counted_cash  ?? '';
        row['Разница']     = data.difference     ?? '';
      }
      return row;
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, cfg.label.slice(0, 31));
    XLSX.writeFile(wb, `${process}_report.xlsx`);
  }

  // Totals for z_report/shift_accept
  const evenCount  = hasDisc ? rows.filter(r => (r.data as Record<string, unknown>)?.result === 'even').length : 0;
  const unevenCount = hasDisc ? rows.filter(r => (r.data as Record<string, unknown>)?.result === 'uneven').length : 0;
  const unevenSum  = hasDisc ? rows.filter(r => (r.data as Record<string, unknown>)?.result === 'uneven' && r.has_discrepancy)
    .reduce((acc, r) => acc + Math.abs(Number(r.amount ?? 0)), 0) : 0;

  return (
    <div style={{ padding: '0 16px 32px' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={cs.dateInp} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} style={cs.dateInp} />
        <select value={stage} onChange={e => setStage(e.target.value)} style={{ ...cs.dateInp, minWidth: 160 }}>
          <option value="">Все стадии</option>
          {cfg.stages.map(st => <option key={st.key} value={st.key}>{st.label}</option>)}
        </select>
        {hasDisc && (<>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={onlyDisc} onChange={e => setOnlyDisc(e.target.checked)} />
            Только с расхождением
          </label>
          <select value={fResult} onChange={e => setFResult(e.target.value)} style={cs.dateInp}>
            <option value="">Все итоги</option>
            <option value="even">Ровно</option>
            <option value="uneven">Не ровно</option>
          </select>
        </>)}
        <button onClick={exportXlsx} style={{ ...cs.navBtn, marginLeft: 'auto', fontSize: 12 }}>↓ Excel</button>
      </div>

      {loading && <div style={{ color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>}
      {!loading && truncated && <div style={{ background: 'var(--warning-soft)', color: 'var(--warning)', padding: '6px 12px', borderRadius: 6, fontSize: 13, marginBottom: 10 }}>Показаны первые 5 000 записей. Сузьте период для полных данных.</div>}
      {!loading && rows.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет данных за период</div>}

      {!loading && rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={cs.table}>
            <thead>
              <tr>
                <th style={cs.th}>№</th>
                <th style={cs.th}>Дата</th>
                <th style={cs.th}>Сотрудник</th>
                {isCheckin && <><th style={cs.th}>Начало</th><th style={cs.th}>Конец</th><th style={cs.th}>Часов</th></>}
                {isExpense && <th style={cs.th}>Название</th>}
                {(process === 'z_report' || process === 'shift_accept') && <th style={cs.th}>По отчёту</th>}
                {isZReport && <><th style={cs.th}>№ закрытия</th><th style={cs.th}>Открыл</th><th style={cs.th}>Закрыл</th><th style={cs.th}>Ожидаемые</th><th style={cs.th}>Фактически</th><th style={cs.th}>Разница</th></>}
                {isExpense && <th style={cs.th}>Сумма</th>}
                {hasDisc && !isZReport && <th style={cs.th}>Расхождение</th>}
                {hasDisc && <th style={cs.th}>Итог</th>}
                {isExpense && <th style={cs.th}>Статья</th>}
                {isExpense && <th style={cs.th}>Вид оплаты</th>}
                <th style={cs.th}>Стадия</th>
                <th style={cs.th}>Решение принял</th>
                {(isCheckin || isZReport) && <th style={cs.th}></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const data = r.data as Record<string, unknown> ?? {};
                const result = data.result as string | undefined;
                const ss = r.staff_shifts as Record<string, unknown> | null;
                const shiftHours = isCheckin && ss?.started_at && ss?.ended_at
                  ? ((new Date(String(ss.ended_at)).getTime() - new Date(String(ss.started_at)).getTime()) / 3_600_000).toFixed(1)
                  : null;
                const notInSheet = isCheckin && ss?.ended_at && !ss?.sheet_synced_end;
                const zDiff = isZReport ? Number(data.difference ?? 0) : 0;
                return (
                  <tr key={String(r.id)} style={{ ...cs.tr, background: i % 2 ? 'var(--surface-2)' : 'var(--surface)', cursor: 'pointer' }}
                    onClick={() => openCard(String(r.id))}>
                    <td style={cs.td}>#{String(r.no)}</td>
                    <td style={cs.td}>{fmtBpDate(r.card_date)}</td>
                    <td style={{ ...cs.td, textAlign: 'left' }}>
                      {String(r.subject_name ?? r.author_name ?? '—')}
                      {notInSheet && <span style={{ color: 'var(--danger)', fontSize: 11, marginLeft: 5, fontWeight: 700 }}>! не в таблице</span>}
                    </td>
                    {isCheckin && (
                      <>
                        <td style={cs.td}>{ss?.started_at ? fmtHHMM(String(ss.started_at)) : '—'}</td>
                        <td style={cs.td}>{ss?.ended_at   ? fmtHHMM(String(ss.ended_at))   : '—'}</td>
                        <td style={{ ...cs.td, fontWeight: shiftHours ? 600 : 400 }}>{shiftHours ?? '—'}</td>
                      </>
                    )}
                    {isExpense && <td style={{ ...cs.td, textAlign: 'left' }}>{String(r.title ?? '—')}</td>}
                    {(process === 'z_report' || process === 'shift_accept') && <td style={cs.td}>{fmtBpMoney(r.amount)}</td>}
                    {isZReport && (
                      <>
                        <td style={cs.td}>{data.closing_no ? `#${data.closing_no}` : '—'}</td>
                        <td style={{ ...cs.td, fontSize: 12 }}>{String(data.opened_by ?? '—')}</td>
                        <td style={{ ...cs.td, fontSize: 12 }}>{String(data.closed_by ?? '—')}</td>
                        <td style={cs.td}>{fmtBpMoney(data.expected_cash)}</td>
                        <td style={{ ...cs.td, fontWeight: 600 }}>{fmtBpMoney(data.counted_cash)}</td>
                        <td style={{ ...cs.td, fontWeight: 600, color: zDiff >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                          {data.difference !== undefined ? (zDiff >= 0 ? '+' : '') + fmtBpMoney(data.difference) : '—'}
                        </td>
                      </>
                    )}
                    {isExpense && <td style={cs.td}>{fmtBpMoney(r.amount)}</td>}
                    {hasDisc && !isZReport && <td style={cs.td}>{r.has_discrepancy ? <span style={{ color: 'var(--danger)', fontWeight: 700 }}>Да</span> : '—'}</td>}
                    {hasDisc && (
                      <td style={cs.td}>
                        {result === 'even'   && <span style={{ background: '#D1FAE5', color: '#065F46', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Ровно</span>}
                        {result === 'uneven' && <span style={{ background: '#FEE2E2', color: '#991B1B', borderRadius: 4, fontSize: 11, padding: '1px 5px', fontWeight: 600 }}>Не ровно</span>}
                        {!result && '—'}
                      </td>
                    )}
                    {isExpense && <td style={{ ...cs.td, fontSize: 12 }}>{String(data.expense_item_name ?? '—')}</td>}
                    {isExpense && <td style={{ ...cs.td, fontSize: 12 }}>{PAY_KIND_LABEL[String(data.pay_kind ?? '')] ?? '—'}</td>}
                    <td style={cs.td}>
                      <span style={{ padding: '2px 7px', borderRadius: 4, background: 'var(--surface-2)', fontSize: 12, fontWeight: 600 }}>
                        {BP_STAGE_LABELS[String(r.stage) as BpStage] ?? String(r.stage)}
                      </span>
                    </td>
                    <td style={{ ...cs.td, fontSize: 12 }}>{String(r.decided_name ?? '—')}</td>
                    {isCheckin && (
                      <td style={{ ...cs.td, whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                        {r.staff_shift_id && (
                          <button style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}
                            onClick={() => {
                              const shSS = ss ?? {};
                              setEditShift({
                                id: String(r.staff_shift_id),
                                started_at: shSS.started_at ? String(shSS.started_at) : '',
                                ended_at:   shSS.ended_at   ? String(shSS.ended_at)   : null,
                                status:     shSS.status     ? String(shSS.status)     : 'closed',
                                replacing:  shSS.replacing  ? String(shSS.replacing)  : null,
                                comment:    shSS.comment    ? String(shSS.comment)    : null,
                              } as Partial<ShiftRecord>);
                            }}>Ред.</button>
                        )}
                      </td>
                    )}
                    {isZReport && (
                      <td style={{ ...cs.td, whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                        <button style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}
                          onClick={() => printZReport(data)}>Печать</button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Totals */}
      {hasDisc && rows.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 13, color: 'var(--text-2)', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span>Ровно: <b style={{ color: '#065F46' }}>{evenCount}</b></span>
          <span>Не ровно: <b style={{ color: '#991B1B' }}>{unevenCount}</b></span>
          {unevenSum > 0 && <span>Сумма расхождений по «не ровно»: <b style={{ color: '#991B1B' }}>{fmtBpMoney(unevenSum)}</b></span>}
        </div>
      )}
      {isExpense && rows.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 13, color: 'var(--text-2)', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span>Всего заявок: <b style={{ color: 'var(--text)' }}>{rows.length}</b></span>
          <span>Одобрено: <b style={{ color: 'var(--text)' }}>{fmtBpMoney(rows.filter(r => ['approved','wait_docs','review','clarify','success'].includes(String(r.stage))).reduce((acc, r) => acc + Number(r.amount ?? 0), 0))}</b></span>
          <span>В «Успехе»: <b style={{ color: 'var(--text)' }}>{fmtBpMoney(rows.filter(r => r.stage === 'success').reduce((acc, r) => acc + Number(r.amount ?? 0), 0))}</b></span>
        </div>
      )}

      {/* Checkin: monthly hours totals */}
      {isCheckin && checkinMonthlyTotals.length > 0 && (
        <div style={{ marginTop: 24 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Итого часов по месяцам</div>
          {checkinMonthlyTotals.map(mt => (
            <div key={mt.month + mt.name} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '5px 0', borderBottom: '1px solid var(--border)' }}>
              <span>{mt.month} · {mt.name}</span>
              <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{mt.hours.toFixed(1)} ч</span>
            </div>
          ))}
        </div>
      )}

      <div style={{ marginTop: 12, fontSize: 11, color: 'var(--text-3)' }}>{fmtBpDT(new Date().toISOString())}</div>

      {/* Print iframe for z_report */}
      <iframe ref={printRef} style={{ display: 'none' }} title="print-zreport" />

      {/* Shift edit modal for checkin */}
      {editShift && (
        <div style={cs.overlay}>
          <div style={cs.modal}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ fontWeight: 700, fontSize: 15 }}>Редактировать смену</span>
              <button style={cs.closeBtn} onClick={() => { setEditShift(null); setShiftErr(null); }}>✕</button>
            </div>
            {shiftErr && <div style={{ background: 'var(--danger-soft)', color: 'var(--danger)', padding: '8px 12px', borderRadius: 8, fontSize: 13, marginBottom: 12 }}>{shiftErr}</div>}
            <MField label="Начало (Екб)">
              <input style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                type="datetime-local" value={toYekLocal(editShift.started_at)}
                onChange={e => setEditShift(p => ({ ...p!, started_at: fromYekLocal(e.target.value) }))} />
            </MField>
            <MField label="Конец (Екб)">
              <input style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                type="datetime-local" value={toYekLocal(editShift.ended_at)}
                onChange={e => setEditShift(p => ({ ...p!, ended_at: e.target.value ? fromYekLocal(e.target.value) : null }))} />
            </MField>
            <MField label="Статус">
              <select style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                value={editShift.status ?? 'closed'} onChange={e => setEditShift(p => ({ ...p!, status: e.target.value }))}>
                <option value="open">открыта</option>
                <option value="closed">закрыта</option>
                <option value="auto_closed">авто-закрыта</option>
              </select>
            </MField>
            <MField label="Замена">
              <input style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                value={editShift.replacing ?? ''}
                onChange={e => setEditShift(p => ({ ...p!, replacing: e.target.value || null }))} />
            </MField>
            <MField label="Комментарий">
              <input style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                value={editShift.comment ?? ''}
                onChange={e => setEditShift(p => ({ ...p!, comment: e.target.value || null }))} />
            </MField>
            <div style={{ display: 'flex', gap: 8, marginTop: 20, justifyContent: 'flex-end' }}>
              <button style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 8, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}
                onClick={() => { setEditShift(null); setShiftErr(null); }}>Отмена</button>
              <button style={cs.saveBtn} disabled={savingShift} onClick={saveShift}>{savingShift ? '...' : 'Сохранить'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const cs = {
  table:   { width: '100%', borderCollapse: 'collapse' as const, fontSize: 13 },
  th:      { padding: '8px 10px', background: 'var(--surface-2)', borderBottom: '2px solid var(--border)', fontWeight: 700, fontSize: 12, textAlign: 'center' as const, whiteSpace: 'nowrap' as const },
  td:      { padding: '8px 10px', borderBottom: '1px solid var(--border)', textAlign: 'center' as const },
  cell:    { padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'center' as const },
  tr:      { background: 'var(--surface)' },
  card:    { background: 'var(--surface)', borderRadius: 12, padding: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.07)' },
  stdChip: { padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', cursor: 'pointer', display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 2, minWidth: 56 },
  overlay: { position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 200, overflowY: 'auto' as const, padding: '20px 10px' },
  modal:   { background: 'var(--surface)', borderRadius: 16, padding: 20, width: 'min(500px,96vw)', maxHeight: '85vh', overflow: 'auto' as const },
  closeBtn: { background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--text-2)', padding: '0 4px' },
  saveBtn: { padding: '6px 14px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer' },
  dateInp: { padding: '6px 10px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', outline: 'none' },
  navBtn:  { padding: '6px 10px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 700 },
};

// ── Смены: план-факт ───────────────────────────────────────────────────────────

type PfRow = {
  shift_date: string;
  user_name: string;
  plan_start: string | null;
  plan_end:   string | null;
  fact_start: string | null;
  fact_end:   string | null;
  role:       string | null;
  status:     string;
  late_minutes:        number | null;
  left_early_minutes:  number | null;
};

const PF_STATUS_LABEL: Record<string, string> = {
  ok:         'Норма',
  late:       'Опоздание',
  left_early: 'Ушёл раньше',
  no_show:    'Не пришёл',
  off_shift:  'Нет смены',
  flexible:   'Ненормированный',
};
const PF_STATUS_COLOR: Record<string, string> = {
  ok:         'var(--success)',
  late:       'var(--warning)',
  left_early: 'var(--warning)',
  no_show:    'var(--danger)',
  off_shift:  'var(--text-3)',
  flexible:   'var(--info)',
};

function todayISOPf() { return new Date(Date.now() + 5*3600_000).toISOString().slice(0, 10); }

function ShiftPlanFactSection() {
  const today = todayISOPf();
  const firstOfMonth = today.slice(0, 7) + '-01';
  const [from, setFrom] = useState(firstOfMonth);
  const [to,   setTo]   = useState(today);
  const [userId, setUserId] = useState('');
  const [users,  setUsers]  = useState<{ id: string; display_name: string }[]>([]);
  const [rows,   setRows]   = useState<PfRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch('/kviz/api/staff-schedule/users', { credentials: 'include' })
      .then(r => r.ok ? r.json() : [])
      .then(d => setUsers(d));
  }, []);

  async function load() {
    setLoading(true);
    const qs = new URLSearchParams({ from, to });
    if (userId) qs.set('user_id', userId);
    const r = await fetch(`/kviz/api/staff-schedule/plan-fact?${qs}`, { credentials: 'include' });
    setLoading(false);
    if (r.ok) setRows(await r.json());
  }

  function exportXlsx() {
    const data = rows.map(r => ({
      Дата:        r.shift_date,
      Сотрудник:   r.user_name,
      Роль:        r.role ?? '',
      'План (нач)': r.plan_start ?? '',
      'План (кон)': r.plan_end   ?? '',
      'Факт (нач)': r.fact_start ?? '',
      'Факт (кон)': r.fact_end   ?? '',
      Статус:      PF_STATUS_LABEL[r.status] ?? r.status,
      'Опоздание, мин':     r.late_minutes       ?? '',
      'Ушёл раньше, мин':   r.left_early_minutes ?? '',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Смены');
    XLSX.writeFile(wb, `shifts_${from}_${to}.xlsx`);
  }

  // Totals
  const totalLate    = rows.filter(r => r.status === 'late').length;
  const totalNoShow  = rows.filter(r => r.status === 'no_show').length;
  const totalEarly   = rows.filter(r => r.status === 'left_early').length;
  const lateMinSum   = rows.reduce((s, r) => s + (r.late_minutes ?? 0), 0);

  return (
    <div style={{ padding: '0 16px 32px' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={cs.dateInp} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" value={to} onChange={e => setTo(e.target.value)} style={cs.dateInp} />
        <select value={userId} onChange={e => setUserId(e.target.value)} style={{ ...cs.dateInp, minWidth: 160 }}>
          <option value="">Все сотрудники</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
        <button onClick={load} disabled={loading} style={cs.navBtn}>{loading ? '…' : 'Показать'}</button>
        {rows.length > 0 && <button onClick={exportXlsx} style={{ ...cs.navBtn, marginLeft: 'auto', fontSize: 12 }}>↓ Excel</button>}
      </div>

      {loading && <div style={{ color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>}

      {!loading && rows.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет данных — нажмите «Показать»</div>}

      {!loading && rows.length > 0 && (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table style={cs.table}>
              <thead>
                <tr>
                  <th style={cs.th}>Дата</th>
                  <th style={{ ...cs.th, textAlign: 'left' }}>Сотрудник</th>
                  <th style={cs.th}>Роль</th>
                  <th style={cs.th}>План нач.</th>
                  <th style={cs.th}>План кон.</th>
                  <th style={cs.th}>Факт нач.</th>
                  <th style={cs.th}>Факт кон.</th>
                  <th style={cs.th}>Статус</th>
                  <th style={cs.th}>Опозд.</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} style={{ ...cs.tr, background: i % 2 ? 'var(--surface-2)' : 'var(--surface)' }}>
                    <td style={cs.td}>{r.shift_date}</td>
                    <td style={{ ...cs.td, textAlign: 'left', fontWeight: 600 }}>{r.user_name}</td>
                    <td style={cs.td}>{r.role ?? '—'}</td>
                    <td style={cs.td}>{r.plan_start ?? '—'}</td>
                    <td style={cs.td}>{r.plan_end   ?? '—'}</td>
                    <td style={{ ...cs.td, color: r.fact_start ? 'var(--success)' : 'var(--text-3)' }}>{r.fact_start ?? '—'}</td>
                    <td style={{ ...cs.td, color: r.fact_end   ? 'var(--success)' : 'var(--text-3)' }}>{r.fact_end   ?? '—'}</td>
                    <td style={{ ...cs.td, color: PF_STATUS_COLOR[r.status], fontWeight: 600, fontSize: 11 }}>{PF_STATUS_LABEL[r.status] ?? r.status}</td>
                    <td style={{ ...cs.td, color: r.late_minutes ? 'var(--warning)' : 'var(--text-3)' }}>
                      {r.late_minutes ? `+${r.late_minutes}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ marginTop: 12, fontSize: 13, color: 'var(--text-2)', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <span>Всего строк: <b style={{ color: 'var(--text-1)' }}>{rows.length}</b></span>
            {totalLate    > 0 && <span>Опозданий: <b style={{ color: 'var(--warning)' }}>{totalLate}</b> ({lateMinSum} мин)</span>}
            {totalNoShow  > 0 && <span>Не пришли: <b style={{ color: 'var(--danger)' }}>{totalNoShow}</b></span>}
            {totalEarly   > 0 && <span>Ушли раньше: <b style={{ color: 'var(--warning)' }}>{totalEarly}</b></span>}
          </div>
        </>
      )}
    </div>
  );
}

// ── BranchCompareSection ───────────────────────────────────────────────────────

interface BranchCompareRow { id: string; short_code: string | null; name: string; revenue: number; sales_count: number; new_clients: number; refunds: number; visits: number }

function BranchCompareSection() {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo]     = useState(today);
  const [rows, setRows] = useState<BranchCompareRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr]   = useState('');

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    const r = await fetch(`/kviz/api/metrics/branch-compare?from=${from}&to=${to}`, { credentials: 'include' });
    const d = await r.json().catch(() => null);
    setLoading(false);
    if (!r.ok) { setErr(d?.error || 'Ошибка'); return; }
    setRows(Array.isArray(d) ? d : []);
  }, [from, to]);

  const fmt = (n: number) => Math.round(n).toLocaleString('ru');

  function exportXlsx() {
    if (!rows?.length) return;
    const ws = XLSX.utils.json_to_sheet(rows.map(r => ({
      Код: r.short_code ?? '', Филиал: r.name, 'Выручка ₸': r.revenue,
      Продаж: r.sales_count, 'Новых клиентов': r.new_clients,
      'Возвраты ₸': r.refunds, Посещений: r.visits,
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Филиалы');
    XLSX.writeFile(wb, `branch-compare-${from}-${to}.xlsx`);
  }

  const totals = rows ? {
    revenue: rows.reduce((s, r) => s + r.revenue, 0),
    sales_count: rows.reduce((s, r) => s + r.sales_count, 0),
    new_clients: rows.reduce((s, r) => s + r.new_clients, 0),
    refunds: rows.reduce((s, r) => s + r.refunds, 0),
    visits: rows.reduce((s, r) => s + r.visits, 0),
  } : null;

  return (
    <div style={s.section}>
      <div style={s.filterRow}>
        <input style={s.dateInp} type="date" value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ color: 'var(--text-2)', fontSize: 13 }}>—</span>
        <input style={s.dateInp} type="date" value={to} onChange={e => setTo(e.target.value)} />
        <button style={s.loadBtn} onClick={load} disabled={loading}>{loading ? 'Загружаем…' : 'Показать'}</button>
        {rows && <button style={s.csvBtn} onClick={exportXlsx}>Excel</button>}
      </div>
      {err && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{err}</div>}
      {rows && rows.length === 0 && <div style={s.empty}>Нет данных</div>}
      {rows && rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 13, minWidth: 600 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border)' }}>
                {['Код', 'Название', 'Выручка', 'Продаж', 'Новых клиентов', 'Возвраты', 'Посещений'].map(h => (
                  <th key={h} style={{ padding: '6px 10px', textAlign: h === 'Код' || h === 'Название' ? 'left' : 'right', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--border)', background: i % 2 ? 'var(--surface-2)' : '' }}>
                  <td style={{ padding: '7px 10px', fontFamily: 'monospace', fontWeight: 600 }}>{r.short_code ?? '—'}</td>
                  <td style={{ padding: '7px 10px' }}>{r.name}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{fmt(r.revenue)} ₸</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{r.sales_count}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{r.new_clients}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right', color: r.refunds > 0 ? 'var(--danger)' : undefined }}>{fmt(r.refunds)} ₸</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{r.visits}</td>
                </tr>
              ))}
              {totals && (
                <tr style={{ borderTop: '2px solid var(--border)', fontWeight: 700 }}>
                  <td style={{ padding: '7px 10px' }} colSpan={2}>Итого по сети</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{fmt(totals.revenue)} ₸</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{totals.sales_count}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{totals.new_clients}</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right', color: totals.refunds > 0 ? 'var(--danger)' : undefined }}>{fmt(totals.refunds)} ₸</td>
                  <td style={{ padding: '7px 10px', textAlign: 'right' }}>{totals.visits}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Cash Statement Section ─────────────────────────────────────────────────────

interface CsAccount {
  account: string; name: string;
  opening: number; income: number; expense: number; closing: number; hasOpening: boolean;
  docs: { ts: string; date: string; time: string; kind: string; number: string; title: string; comment: string; income: number; expense: number }[];
}
interface CsData { accounts: CsAccount[]; total: { opening: number; income: number; expense: number; closing: number }; split: { cash: number; noncash: number } }

function CashStatementSection() {
  const [from, setFrom] = useState(monthStart);
  const [to,   setTo]   = useState(today);
  const [account, setAccount] = useState('');
  const [data, setData]       = useState<CsData | null>(null);
  const [methods, setMethods] = useState<{ account: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [openingOpen, setOpeningOpen] = useState(false);
  const printRef = useRef<HTMLIFrameElement>(null);

  const canPrint   = useAllow('reports.cash_statement', 'print',  'reports.cash_statement', 'view');
  const canExport  = useAllow('reports.cash_statement', 'export', 'reports.cash_statement', 'view');
  const canOpening = useCan('reports.cash_opening', 'edit');

  useEffect(() => {
    fetch('/kviz/api/cash-reports/opening', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.accounts) setMethods(d.accounts); })
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ from, to, ...(account ? { account } : {}) });
      const r = await fetch(`/kviz/api/cash-reports/statement?${q}`, { credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
      setData(d);
    } catch { toast.error('Ошибка загрузки'); } finally { setLoading(false); }
  }, [from, to, account]);

  function doExcel() {
    if (!data) return;
    const rows: (string | number)[][] = [['Счёт','Дата','Время','Тип','Номер','Описание','Приход','Расход']];
    for (const acc of data.accounts) {
      for (const d of acc.docs) {
        rows.push([acc.name, d.date, d.time, d.kind, d.number, d.title, d.income, d.expense]);
      }
      rows.push([acc.name,'','','','','Итого:', acc.income, acc.expense]);
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Ведомость');
    XLSX.writeFile(wb, `cash-statement_${from}_${to}.xlsx`);
  }

  function doPrint() {
    if (!printRef.current) return;
    const url = `/kviz/api/cash-reports/print?report=statement&from=${from}&to=${to}${account ? '&account=' + account : ''}`;
    fetch(url, { credentials: 'include' }).then(r => r.ok ? r.text() : Promise.reject(r))
      .then(html => { const f = printRef.current!; f.srcdoc = html; f.onload = () => f.contentWindow?.print(); })
      .catch(() => toast.error('Ошибка печати'));
  }

  const fmtMon = (n: number) => n.toLocaleString('ru-RU') + ' ₸';

  return (
    <div style={s.section}>
      <iframe ref={printRef} style={{ display: 'none' }} title="print-frame" />
      <div style={s.filterRow}>
        <input type="date" style={s.dateInp} value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" style={s.dateInp} value={to} onChange={e => setTo(e.target.value)} />
        <select style={s.dateInp} value={account} onChange={e => setAccount(e.target.value)}>
          <option value="">Все счета</option>
          {methods.map(m => <option key={m.account} value={m.account}>{m.name}</option>)}
        </select>
        <button style={s.loadBtn} onClick={load} disabled={loading}>{loading ? '...' : 'Загрузить'}</button>
        {canOpening && <button style={s.csvBtn} onClick={() => setOpeningOpen(true)}>Начальные остатки</button>}
        {canExport && data && <button style={s.csvBtn} onClick={doExcel}>Excel</button>}
        {canPrint  && data && <button style={s.csvBtn} onClick={doPrint}>Печать</button>}
      </div>

      {data && (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
            {[
              { label: 'Нач. остаток', val: data.total.opening },
              { label: 'Поступления', val: data.total.income },
              { label: 'Выплаты',      val: data.total.expense },
              { label: 'Кон. остаток', val: data.total.closing },
            ].map(t => (
              <div key={t.label} style={{ background: 'var(--surface)', borderRadius: 10, padding: '10px 16px', boxShadow: '0 1px 4px rgba(0,0,0,0.07)', flex: '1 1 140px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>{t.label}</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{fmtMon(t.val)}</div>
              </div>
            ))}
          </div>

          {data.accounts.map(acc => (
            <div key={acc.account} style={{ marginBottom: 20 }}>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 14, fontWeight: 700 }}>{acc.name}</span>
                <span style={{ fontSize: 13, color: 'var(--text-2)' }}>Нач: {fmtMon(acc.opening)} · +{fmtMon(acc.income)} · −{fmtMon(acc.expense)} · Кон: <strong>{fmtMon(acc.closing)}</strong></span>
                {!acc.hasOpening && <span style={{ fontSize: 11, color: 'var(--warning)', background: 'var(--warning-soft)', padding: '2px 7px', borderRadius: 6 }}>Нет нач. остатка</span>}
              </div>
              <div className="cs-table-wrap" style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid var(--border)' }}>
                      {['Дата','Время','Тип','Номер','Описание','Приход','Расход'].map(h => (
                        <th key={h} style={{ padding: '5px 8px', textAlign: h === 'Приход' || h === 'Расход' ? 'right' : 'left', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {acc.docs.map((d, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid var(--border)', background: i % 2 ? 'var(--surface-2)' : 'var(--surface)' }}>
                        <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{fmtDate(d.date)}</td>
                        <td style={{ padding: '5px 8px', whiteSpace: 'nowrap', color: 'var(--text-2)' }}>{d.time}</td>
                        <td style={{ padding: '5px 8px', fontSize: 11 }}>{d.kind.toUpperCase()}</td>
                        <td style={{ padding: '5px 8px', fontFamily: 'monospace' }}>{d.number}</td>
                        <td style={{ padding: '5px 8px' }}>{d.title}{d.comment ? <span style={{ color: 'var(--text-3)', fontSize: 11 }}> · {d.comment}</span> : ''}</td>
                        <td style={{ padding: '5px 8px', textAlign: 'right', color: d.income > 0 ? 'var(--success)' : undefined }}>{d.income > 0 ? fmtMon(d.income) : ''}</td>
                        <td style={{ padding: '5px 8px', textAlign: 'right', color: d.expense > 0 ? 'var(--danger)' : undefined }}>{d.expense > 0 ? fmtMon(d.expense) : ''}</td>
                      </tr>
                    ))}
                    <tr style={{ borderTop: '2px solid var(--border)', fontWeight: 700, background: 'var(--surface-2)' }}>
                      <td colSpan={5} style={{ padding: '5px 8px' }}>Итого по счёту</td>
                      <td style={{ padding: '5px 8px', textAlign: 'right', color: 'var(--success)' }}>{fmtMon(acc.income)}</td>
                      <td style={{ padding: '5px 8px', textAlign: 'right', color: 'var(--danger)' }}>{fmtMon(acc.expense)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="cs-mobile-cards">
                {acc.docs.map((d, i) => (
                  <div key={i} style={{ background: 'var(--surface)', borderRadius: 8, padding: '8px 12px', marginBottom: 6, boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{d.title}</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: d.income > 0 ? 'var(--success)' : 'var(--danger)' }}>{d.income > 0 ? '+' + fmtMon(d.income) : '−' + fmtMon(d.expense)}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{fmtDate(d.date)} {d.time}{d.comment ? ' · ' + d.comment : ''}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
      {!data && !loading && <div style={s.empty}>Выберите период и нажмите «Загрузить»</div>}
      {openingOpen && <CashOpeningModal onClose={() => setOpeningOpen(false)} />}
      <style>{`.cs-mobile-cards{display:none}@media(max-width:640px){.cs-table-wrap{display:none!important}.cs-mobile-cards{display:block}}`}</style>
    </div>
  );
}

// ── Cash Flow Section ──────────────────────────────────────────────────────────

interface CfRow { ts: string; date: string; time: string; account: string; accountName: string; kind: string; number: string; title: string; client: string; comment: string; income: number; expense: number; balance: number }
interface CfData { opening: number; closing: number; totals: { income: number; expense: number }; rows: CfRow[]; discrepancy: number | null }

function CashFlowSection() {
  const [from, setFrom]       = useState(monthStart);
  const [to,   setTo]         = useState(today);
  const [account, setAccount] = useState('');
  const [kind,    setKind]    = useState('');
  const [q,       setQ]       = useState('');
  const [data, setData]       = useState<CfData | null>(null);
  const [methods, setMethods] = useState<{ account: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const printRef = useRef<HTMLIFrameElement>(null);

  const canPrint  = useAllow('reports.cash_flow', 'print',  'reports.cash_flow', 'view');
  const canExport = useAllow('reports.cash_flow', 'export', 'reports.cash_flow', 'view');

  useEffect(() => {
    fetch('/kviz/api/cash-reports/opening', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.accounts) setMethods(d.accounts); })
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ from, to });
      if (account) qs.set('account', account);
      if (kind)    qs.set('kind', kind);
      if (q)       qs.set('q', q);
      const r = await fetch(`/kviz/api/cash-reports/flow?${qs}`, { credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
      setData(d);
    } catch { toast.error('Ошибка загрузки'); } finally { setLoading(false); }
  }, [from, to, account, kind, q]);

  function doExcel() {
    if (!data) return;
    const header = ['Дата','Время','Счёт','Тип','Описание','Клиент','Приход','Расход','Баланс'];
    const rows = data.rows.map(r => [r.date, r.time, r.accountName, r.kind, r.title, r.client, r.income, r.expense, r.balance]);
    const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Движение ДС');
    XLSX.writeFile(wb, `cash-flow_${from}_${to}.xlsx`);
  }

  function doPrint() {
    if (!printRef.current) return;
    const url = `/kviz/api/cash-reports/print?report=flow&from=${from}&to=${to}${account ? '&account=' + account : ''}`;
    fetch(url, { credentials: 'include' }).then(r => r.ok ? r.text() : Promise.reject(r))
      .then(html => { const f = printRef.current!; f.srcdoc = html; f.onload = () => f.contentWindow?.print(); })
      .catch(() => toast.error('Ошибка печати'));
  }

  const fmtMon = (n: number) => n.toLocaleString('ru-RU') + ' ₸';
  const KIND_LABELS: Record<string, string> = { sale: 'Продажа', refund: 'Возврат', pko: 'ПКО', rko: 'РКО' };

  return (
    <div style={s.section}>
      <iframe ref={printRef} style={{ display: 'none' }} title="print-frame" />
      <div style={s.filterRow}>
        <input type="date" style={s.dateInp} value={from} onChange={e => setFrom(e.target.value)} />
        <span style={{ color: 'var(--text-2)' }}>—</span>
        <input type="date" style={s.dateInp} value={to} onChange={e => setTo(e.target.value)} />
        <select style={s.dateInp} value={account} onChange={e => setAccount(e.target.value)}>
          <option value="">Все счета</option>
          {methods.map(m => <option key={m.account} value={m.account}>{m.name}</option>)}
        </select>
        <select style={s.dateInp} value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">Все типы</option>
          <option value="sale">Продажи</option>
          <option value="refund">Возвраты</option>
          <option value="pko">ПКО</option>
          <option value="rko">РКО</option>
        </select>
        <input style={s.dateInp} placeholder="Поиск…" value={q} onChange={e => setQ(e.target.value)} />
        <button style={s.loadBtn} onClick={load} disabled={loading}>{loading ? '...' : 'Загрузить'}</button>
        {canExport && data && <button style={s.csvBtn} onClick={doExcel}>Excel</button>}
        {canPrint  && data && <button style={s.csvBtn} onClick={doPrint}>Печать</button>}
      </div>

      {data && (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
            {[
              { label: 'Нач. остаток', val: data.opening },
              { label: 'Поступления', val: data.totals.income },
              { label: 'Выплаты',      val: data.totals.expense },
              { label: 'Кон. остаток', val: data.closing },
            ].map(t => (
              <div key={t.label} style={{ background: 'var(--surface)', borderRadius: 10, padding: '10px 16px', boxShadow: '0 1px 4px rgba(0,0,0,0.07)', flex: '1 1 140px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-2)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>{t.label}</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{fmtMon(t.val)}</div>
              </div>
            ))}
          </div>

          {data.discrepancy !== null && (
            <div style={{ background: 'var(--warning-soft)', color: 'var(--warning)', padding: '8px 14px', borderRadius: 8, marginBottom: 12, fontSize: 13 }}>
              ⚠ Расхождение с кассовым балансом: {data.discrepancy > 0 ? '+' : ''}{fmtMon(data.discrepancy)}
            </div>
          )}

          <div className="cf-table-wrap" style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--border)' }}>
                  {['Дата','Время','Счёт','Тип','Описание','Клиент','Приход','Расход','Баланс'].map(h => (
                    <th key={h} style={{ padding: '5px 8px', textAlign: ['Приход','Расход','Баланс'].includes(h) ? 'right' : 'left', color: 'var(--text-2)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row, i) => (
                  <tr key={i} style={{ borderBottom: '1px solid var(--border)', background: i % 2 ? 'var(--surface-2)' : 'var(--surface)' }}>
                    <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{fmtDate(row.date)}</td>
                    <td style={{ padding: '5px 8px', color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{row.time}</td>
                    <td style={{ padding: '5px 8px', fontSize: 11 }}>{row.accountName}</td>
                    <td style={{ padding: '5px 8px', fontSize: 11 }}>{KIND_LABELS[row.kind] ?? row.kind}</td>
                    <td style={{ padding: '5px 8px' }}>{row.title}</td>
                    <td style={{ padding: '5px 8px', color: 'var(--text-2)' }}>{row.client}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: row.income > 0 ? 'var(--success)' : undefined }}>{row.income > 0 ? fmtMon(row.income) : ''}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: row.expense > 0 ? 'var(--danger)' : undefined }}>{row.expense > 0 ? fmtMon(row.expense) : ''}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 600 }}>{fmtMon(row.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="cf-mobile-cards">
            {data.rows.map((row, i) => (
              <div key={i} style={{ background: 'var(--surface)', borderRadius: 8, padding: '8px 12px', marginBottom: 6, boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{row.title}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: row.income > 0 ? 'var(--success)' : 'var(--danger)' }}>{row.income > 0 ? '+' + fmtMon(row.income) : '−' + fmtMon(row.expense)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-2)' }}>
                  <span>{fmtDate(row.date)} {row.time}{row.client ? ' · ' + row.client : ''}</span>
                  <span>баланс {fmtMon(row.balance)}</span>
                </div>
              </div>
            ))}
          </div>
          {data.rows.length === 0 && <div style={s.empty}>Нет операций за период</div>}
        </>
      )}
      {!data && !loading && <div style={s.empty}>Выберите период и нажмите «Загрузить»</div>}
      <style>{`.cf-mobile-cards{display:none}@media(max-width:640px){.cf-table-wrap{display:none!important}.cf-mobile-cards{display:block}}`}</style>
    </div>
  );
}

// ── Cash Opening Modal ─────────────────────────────────────────────────────────

function CashOpeningModal({ onClose }: { onClose: () => void }) {
  const [accounts, setAccounts] = useState<{ account: string; name: string }[]>([]);
  const [account, setAccount] = useState('cash');
  const [asOf,    setAsOf]    = useState(monthStart);
  const [amount,  setAmount]  = useState('0');
  const [rows,    setRows]    = useState<Record<string, unknown>[]>([]);
  const [saving, setSaving]   = useState(false);

  useEffect(() => {
    fetch('/kviz/api/cash-reports/opening', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.accounts) { setAccounts(d.accounts); if (d.accounts[0]) setAccount(d.accounts[0].account); } if (d?.rows) setRows(d.rows); })
      .catch(() => {});
  }, []);

  async function save() {
    setSaving(true);
    try {
      const r = await fetch('/kviz/api/cash-reports/opening', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account, as_of: asOf, amount: parseFloat(amount) || 0 }),
      });
      const d = await r.json();
      if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
      toast.success('Начальный остаток сохранён');
      const r2 = await fetch('/kviz/api/cash-reports/opening', { credentials: 'include' });
      const d2 = await r2.json();
      if (d2?.rows) setRows(d2.rows);
    } catch { toast.error('Ошибка сохранения'); } finally { setSaving(false); }
  }

  const fmtMon = (n: number) => n.toLocaleString('ru-RU') + ' ₸';

  return (
    <Modal onClose={onClose} title="Начальные остатки по кассе">
      <div style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <select style={{ ...s.dateInp, flex: 1 }} value={account} onChange={e => setAccount(e.target.value)}>
            {accounts.map(a => <option key={a.account} value={a.account}>{a.name}</option>)}
          </select>
          <input type="date" style={s.dateInp} value={asOf} onChange={e => setAsOf(e.target.value)} />
          <input type="number" style={{ ...s.dateInp, width: 120 }} value={amount} onChange={e => setAmount(e.target.value)} placeholder="Сумма" />
          <button style={s.loadBtn} onClick={save} disabled={saving}>{saving ? '...' : 'Сохранить'}</button>
        </div>
      </div>
      {rows.length > 0 && (
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: '2px solid var(--border)' }}>
              {['Счёт','Дата','Сумма','Кто задал'].map(h => (
                <th key={h} style={{ padding: '5px 8px', textAlign: h === 'Сумма' ? 'right' : 'left', color: 'var(--text-2)', fontWeight: 600 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '5px 8px' }}>{String(r.name ?? r.account)}</td>
                <td style={{ padding: '5px 8px' }}>{fmtDate(String(r.as_of))}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 600 }}>{fmtMon(Number(r.amount))}</td>
                <td style={{ padding: '5px 8px', color: 'var(--text-2)' }}>{String(r.set_by ?? '')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length === 0 && <div style={s.empty}>Начальные остатки ещё не заданы</div>}
    </Modal>
  );
}

// ── Shell section wrappers ────────────────────────────────────────────────────

function lsKey(id: string) { return `report_settings_v1_${id}`; }

function ReportShellSection({ configId, fetcher, extraActions }: {
  configId: string;
  fetcher: (s: ReportSettingsValue) => Promise<ReportData>;
  extraActions?: (applyVariant: (s: ReportSettingsValue) => void) => React.ReactNode;
}) {
  const config = CONFIG_BY_ID[configId];
  if (!config) return null;
  const [variantsOpen, setVariantsOpen] = useState(false);
  const [settingsKey, setSettingsKey]   = useState(0);
  const isAdmin = useRole() === 'admin';

  function applyVariant(s: ReportSettingsValue) {
    try { localStorage.setItem(lsKey(configId), JSON.stringify(s)); } catch {}
    setSettingsKey(k => k + 1);
    setVariantsOpen(false);
  }

  // Current settings for VariantsPanel — read from LS, fall back to config defaults
  let currentSettings: ReportSettingsValue;
  try {
    const raw = localStorage.getItem(lsKey(configId));
    currentSettings = raw ? JSON.parse(raw) : defaultSettings(config);
  } catch { currentSettings = defaultSettings(config); }

  return (
    <>
      <ReportShell
        key={settingsKey}
        config={config}
        onFetch={fetcher}
        onVariants={() => setVariantsOpen(true)}
        extraActions={extraActions ? extraActions(applyVariant) : undefined}
      />
      {variantsOpen && (
        <VariantsPanel
          report={configId}
          currentSettings={currentSettings}
          onApply={applyVariant}
          onClose={() => setVariantsOpen(false)}
          isAdmin={isAdmin}
        />
      )}
    </>
  );
}

function BranchCompareShellSection() {
  return <ReportShellSection configId="branch_compare" fetcher={fetchBranchCompare} />;
}

function CashFlowShellSection() {
  return <ReportShellSection configId="cash_flow" fetcher={fetchCashFlow} />;
}

function CashStatementShellSection() {
  const [openingOpen, setOpeningOpen] = useState(false);
  const canOpening = useCan('reports.cash_opening', 'edit');

  const extraActions = (applyVariant: (s: ReportSettingsValue) => void) => canOpening ? (
    <button
      onClick={() => setOpeningOpen(true)}
      style={{ padding: '0 14px', height: 'var(--btn)', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', background: 'var(--surface-2)', color: 'var(--text-2)', display: 'inline-flex', alignItems: 'center' }}
    >
      Начальные остатки
    </button>
  ) : undefined;

  return (
    <>
      <ReportShellSection configId="cash_statement" fetcher={fetchCashStatement} extraActions={extraActions} />
      {openingOpen && <CashOpeningModal onClose={() => setOpeningOpen(false)} />}
    </>
  );
}

function SkladMovesShellSection() {
  return <ReportShellSection configId="sklad_moves" fetcher={fetchSkladMoves} />;
}
