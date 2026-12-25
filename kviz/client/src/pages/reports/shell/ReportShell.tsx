import React, { useState, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import { PageFrame } from '../../../components/ui/PageFrame';
import { PageToolbar } from '../../../components/ui/PageToolbar';
import { Card } from '../../../components/ui/Card';
import { ReportConfig, ColDef } from './reportConfigs';
import { ReportSettings, ReportSettingsValue, defaultSettings, formatFilterSummary } from './ReportSettings';
import { ReportTable, ReportData, ReportRow, ColFilter, applyReportFilters } from './ReportTable';
import { Tip } from '../../../components/Tip';

interface Props {
  config: ReportConfig;
  /** Called when user triggers «Сформировать». Must return resolved ReportData. */
  onFetch: (settings: ReportSettingsValue) => Promise<ReportData>;
  /** Override default print. If omitted, internal HTML print is used. */
  onPrint?: (settings: ReportSettingsValue, data: ReportData) => void;
  /** Override default Excel. If omitted, internal XLSX export is used. */
  onExcel?: (settings: ReportSettingsValue, data: ReportData) => void;
  /** Custom body renderer — replaces ReportTable when provided. */
  renderData?: (data: ReportData, settings: ReportSettingsValue, faded: boolean) => React.ReactNode;
  /** Extra buttons rendered between «Настройки» and «Варианты» */
  extraActions?: React.ReactNode;
  onVariants?: () => void;
  /** When set, entity clicks open an inline modal instead of switching tab via postMessage. */
  renderEntityModal?: (kind: string, id: string, onClose: () => void, onChanged: () => void) => React.ReactNode;
}

function lsKey(id: string) { return `report_settings_v1_${id}`; }

function saveToLS(id: string, v: ReportSettingsValue) {
  try { localStorage.setItem(lsKey(id), JSON.stringify(v)); } catch {}
}

function loadFromLS(id: string): ReportSettingsValue | null {
  try {
    const s = localStorage.getItem(lsKey(id));
    return s ? (JSON.parse(s) as ReportSettingsValue) : null;
  } catch { return null; }
}

export function ReportShell({ config, onFetch, onPrint, onExcel, renderData, extraActions, onVariants, renderEntityModal }: Props) {
  const [settings, setSettings]         = useState<ReportSettingsValue>(() => loadFromLS(config.id) ?? defaultSettings(config));
  const [applied, setApplied]           = useState<ReportSettingsValue | null>(null);
  const [data, setData]                 = useState<ReportData | null>(null);
  const [loading, setLoading]           = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dirty, setDirty]               = useState(false);
  const [openEntity, setOpenEntity]     = useState<{ kind: string; id: string } | null>(null);
  const [colFilters, setColFilters]     = useState<ColFilter[]>([]);
  const printFrameRef                   = useRef<HTMLIFrameElement>(null);

  const run = useCallback(async (s: ReportSettingsValue, keepColFilters?: ColFilter[]) => {
    setSettings(s);
    setApplied(s);
    setDirty(false);
    saveToLS(config.id, s);
    setLoading(true);
    setError(null);
    setColFilters(keepColFilters ?? []);
    try {
      setData(await onFetch(s));
    } catch (e: any) {
      setError(e?.message ?? 'Ошибка при загрузке отчёта');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [config.id, onFetch]);

  const handleSettingsChange = useCallback((s: ReportSettingsValue) => {
    setSettings(s);
    if (applied !== null) setDirty(true);
  }, [applied]);

  // Structural filter kinds that the server processes — column filter on these triggers a re-fetch
  const SPATIAL_KINDS = new Set(['city', 'branch', 'account', 'warehouse']);

  const handleFiltersChange = useCallback((newFilters: ColFilter[]) => {
    if (!applied) { setColFilters(newFilters); return; }
    const spatialDefs = config.filters.filter(fd => SPATIAL_KINDS.has(fd.kind));
    const spatialFields = new Set(spatialDefs.map(fd => fd.field));
    const toServer = newFilters.filter(f => spatialFields.has(f.col.key));
    if (toServer.length === 0) { setColFilters(newFilters); return; }

    // Merge spatial col-filters into settings.filters and re-run
    const clientFilters = newFilters.filter(f => !spatialFields.has(f.col.key));
    let mergedActive = [...applied.filters];
    for (const sf of toServer) {
      const idx = mergedActive.findIndex(af => af.field === sf.col.key);
      if (idx >= 0) {
        const af = mergedActive[idx];
        if (sf.mode === 'eq') {
          mergedActive[idx] = { ...af, enabled: true, op: 'eq', values: [sf.value], labels: sf.displayValue ? [sf.displayValue] : undefined };
        } else {
          const prevVals = af.op === 'not_in' && af.enabled ? af.values : [];
          const prevLabs = af.op === 'not_in' && af.enabled ? (af.labels ?? []) : [];
          mergedActive[idx] = { ...af, enabled: true, op: 'not_in', values: [...prevVals, sf.value], labels: sf.displayValue ? [...prevLabs, sf.displayValue] : undefined };
        }
      } else {
        mergedActive.push({ field: sf.col.key, enabled: true, op: sf.mode === 'not_in' ? 'not_in' : 'eq', values: [sf.value], labels: sf.displayValue ? [sf.displayValue] : undefined });
      }
    }
    run({ ...applied, filters: mergedActive }, clientFilters);
  }, [applied, config.filters, run]); // eslint-disable-line react-hooks/exhaustive-deps

  const handlePrint = useCallback(() => {
    if (!data || !applied) return;
    if (onPrint) { onPrint(applied, data); return; }
    const iframe = printFrameRef.current;
    if (!iframe || !iframe.contentWindow) return;
    const filteredData: ReportData = colFilters.length
      ? { ...data, rows: applyReportFilters(data.rows, colFilters, config.columns) }
      : data;
    const html = buildPrintHtml(config, applied, filteredData, colFilters);
    const doc = iframe.contentDocument!;
    doc.open(); doc.write(html); doc.close();
    setTimeout(() => { try { iframe.contentWindow!.print(); } catch {} }, 300);
  }, [data, applied, config, onPrint]);

  const handleExcel = useCallback(() => {
    if (!data || !applied) return;
    if (onExcel) { onExcel(applied, data); return; }
    const filteredData: ReportData = colFilters.length
      ? { ...data, rows: applyReportFilters(data.rows, colFilters, config.columns) }
      : data;
    exportReportExcel(config, applied, filteredData, colFilters);
  }, [data, applied, config, onExcel, colFilters]);

  const handleEntityClick = useCallback((kind: string, id: string) => {
    if (renderEntityModal) {
      setOpenEntity({ kind, id });
    } else {
      window.parent.postMessage({ type: 'open-entity', kind, id }, '*');
    }
  }, [renderEntityModal]);

  const secBtn: React.CSSProperties = {
    padding: '0 14px', height: 44,
    borderRadius: 11, border: '1px solid rgba(255,255,255,.25)',
    cursor: 'pointer', fontSize: 13, fontFamily: 'inherit',
    background: 'var(--bar)', color: 'var(--on-app, var(--text-2))',
    display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' as const,
  };
  const cardSecBtn: React.CSSProperties = {
    padding: '0 12px', height: 32,
    borderRadius: 'var(--r-sm)', border: '1px solid var(--border)',
    cursor: 'pointer', fontSize: 12, fontFamily: 'inherit',
    background: 'var(--surface-2)', color: 'var(--text-2)',
    display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' as const,
  };

  return (
    <PageFrame tone="open" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* ── Title + action bar ─────────────────────────────────────────────── */}
      <PageToolbar
        title={config.label}
        action={{ label: loading ? 'Загрузка…' : 'Сформировать', onClick: () => run(settings) }}
      >
        <Tip id="reports.shell.settings">
          <button onClick={() => setSettingsOpen(true)} style={secBtn}>Настройки</button>
        </Tip>
        {extraActions}
        {onVariants && (
          <Tip id="reports.shell.variants">
            <button onClick={onVariants} style={secBtn}>Варианты</button>
          </Tip>
        )}
        {data && <button onClick={handlePrint} style={secBtn}>Печать</button>}
        {data && <button onClick={handleExcel} style={secBtn}>Excel</button>}
      </PageToolbar>

      {/* ── Card: banners + table ──────────────────────────────────────────── */}
      <Card style={{ flex: 1, margin: '8px 16px 16px', padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {/* Settings-changed banner */}
        {dirty && data && (
          <div style={{ padding: '7px 14px', background: 'var(--warning-soft)', color: 'var(--warning)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, flexWrap: 'wrap', borderBottom: '1px solid var(--border)' }}>
            Настройки изменены — сформируйте отчёт заново
            <button onClick={() => run(settings)} style={cardSecBtn}>Сформировать</button>
          </div>
        )}

        {/* Filter summary (clickable, opens settings) */}
        {applied && !dirty && (
          <div
            role="button" tabIndex={0}
            onClick={() => setSettingsOpen(true)}
            onKeyDown={e => e.key === 'Enter' && setSettingsOpen(true)}
            style={{ padding: '5px 14px', fontSize: 12, color: 'var(--text-2)', borderBottom: '1px solid var(--border)', cursor: 'pointer', flexShrink: 0, userSelect: 'none' }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--row-hover)'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ''; }}
          >
            Отбор: {formatFilterSummary(config, applied)}
          </div>
        )}

        {/* Body */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {!applied && !loading && !error && (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 14 }}>
              Нажмите «Сформировать» для построения отчёта
            </div>
          )}
          {error && (
            <div style={{ padding: 20, color: 'var(--danger)', fontSize: 14 }}>{error}</div>
          )}
          {loading && (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 14 }}>
              Загрузка…
            </div>
          )}
          {data && !loading && (
            renderData
              ? renderData(data, applied ?? settings, dirty)
              : <ReportTable columns={config.columns} data={data} faded={dirty} onEntityClick={handleEntityClick} externalFilters={colFilters} onFiltersChange={handleFiltersChange} />
          )}
        </div>
      </Card>

      {/* Settings modal */}
      {settingsOpen && (
        <ReportSettings
          config={config}
          value={settings}
          onChange={handleSettingsChange}
          onApply={run}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* Hidden iframe for printing */}
      <iframe ref={printFrameRef} style={{ display: 'none' }} title="print" />

      {/* Entity modal overlay */}
      {openEntity && renderEntityModal && renderEntityModal(
        openEntity.kind, openEntity.id,
        () => setOpenEntity(null),
        () => { setOpenEntity(null); if (applied) run(applied); },
      )}
    </PageFrame>
  );
}

// ── Print ─────────────────────────────────────────────────────────────────────

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtForPrint(val: unknown, type: ColDef['type']): string {
  if (val === null || val === undefined || val === '') return '';
  if (type === 'money' || type === 'number') {
    const n = Number(val);
    return isNaN(n) ? '' : new Intl.NumberFormat('ru-KZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);
  }
  if (type === 'date') {
    const s = String(val);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10).split('-').reverse().join('.') : s;
  }
  if (type === 'time') {
    const s = String(val);
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const d = new Date(new Date(s).getTime() + 5 * 3600_000);
      return `${d.toISOString().slice(0, 10).split('-').reverse().join('.')} ${d.toISOString().slice(11, 16)}`;
    }
    return s;
  }
  return String(val);
}

function buildPrintHtml(config: ReportConfig, settings: ReportSettingsValue, data: ReportData, colFilters: ColFilter[] = []): string {
  const isLandscape = config.columns.length >= 7;
  const filterSummary = formatFilterSummary(config, settings);
  const colFilterSummary = colFilters.length
    ? ' | Отбор по столбцам: ' + colFilters.map(f => `${f.mode === 'not_in' ? 'Кроме ' : ''}${f.col.label}: ${f.displayValue ?? f.value}`).join('; ')
    : '';
  const now = new Date(Date.now() + 5 * 3600_000); // UTC+5
  const printed = `${now.toISOString().slice(0, 10).split('-').reverse().join('.')} ${now.toISOString().slice(11, 16)}`;
  const cols = config.columns;

  const thead = `<thead><tr>${cols.map(c =>
    `<th style="text-align:${c.type === 'money' || c.type === 'number' ? 'right' : 'left'}">${esc(c.label)}</th>`
  ).join('')}</tr></thead>`;

  const tbody = data.rows.map((row: ReportRow) => {
    const bg = row._kind !== 'data' ? '#f0f0f0' : '#fff';
    const fw = row._kind !== 'data' ? 'bold' : 'normal';
    return `<tr style="background:${bg};font-weight:${fw}">` + cols.map((col, ci) => {
      const cell = esc(fmtForPrint(row.cells[col.key], col.type));
      const align = col.align ?? (col.type === 'money' || col.type === 'number' ? 'right' : 'left');
      const indentPx = ci === 0 ? (row._level * 16 + 6) : 6;
      return `<td style="text-align:${align};padding:3px ${ci === cols.length - 1 ? 6 : 4}px 3px ${indentPx}px">${cell}</td>`;
    }).join('') + '</tr>';
  }).join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(config.label)}</title>
<style>
  @page { size: A4 ${isLandscape ? 'landscape' : 'portrait'}; margin: 1.2cm; }
  body { font-family: Arial, sans-serif; font-size: 11px; color: #000; background: #fff; }
  h1 { font-size: 14px; font-weight: 700; margin: 0 0 4px; }
  .filter { font-size: 10px; color: #555; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th { background: #e8e8e8; border: 1px solid #bbb; padding: 4px 6px; font-size: 10px; font-weight: 700; }
  td { border: 1px solid #ddd; }
  thead { display: table-header-group; }
  .footer { font-size: 9px; color: #888; margin-top: 10px; text-align: right; }
</style>
</head><body>
<h1>${esc(config.label)}</h1>
<div class="filter">Отбор: ${esc(filterSummary)}${esc(colFilterSummary)}</div>
<table>${thead}<tbody>${tbody}</tbody></table>
<div class="footer">Напечатано: ${esc(printed)}</div>
</body></html>`;
}

// ── Excel ─────────────────────────────────────────────────────────────────────

function fmtForExcel(val: unknown, type: ColDef['type']): number | string {
  if (val === null || val === undefined || val === '') return '';
  if (type === 'money' || type === 'number') {
    const n = Number(val);
    return isNaN(n) ? String(val) : n;
  }
  if (type === 'date') {
    const s = String(val);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10).split('-').reverse().join('.') : s;
  }
  if (type === 'time') {
    const s = String(val);
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const d = new Date(new Date(s).getTime() + 5 * 3600_000);
      return `${d.toISOString().slice(0, 10).split('-').reverse().join('.')} ${d.toISOString().slice(11, 16)}`;
    }
    return s;
  }
  const sv = String(val);
  // Prevent formula injection
  return /^[=+\-@]/.test(sv) ? "'" + sv : sv;
}

function exportReportExcel(config: ReportConfig, settings: ReportSettingsValue, data: ReportData, colFilters: ColFilter[] = []) {
  const summary = formatFilterSummary(config, settings);
  const colFilterSummary = colFilters.length
    ? ' | ' + colFilters.map(f => `${f.mode === 'not_in' ? 'Кроме ' : ''}${f.col.label}: ${f.displayValue ?? f.value}`).join('; ')
    : '';
  const cols = config.columns;
  const aoa: (number | string)[][] = [
    [`Отчёт: ${config.label}`],
    [`Отбор: ${summary}${colFilterSummary}`],
    [],
    cols.map(c => c.label),
  ];
  const rowLevels: number[] = [0, 0, 0, 0];

  data.rows.forEach((row: ReportRow) => {
    aoa.push(cols.map(col => fmtForExcel(row.cells[col.key], col.type)));
    rowLevels.push(row._level);
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Outline grouping via !rows
  const rowMeta: { level?: number; hidden?: boolean }[] = rowLevels.map(level =>
    level > 0 ? { level, hidden: false } : {},
  );
  ws['!rows'] = rowMeta;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, config.label.slice(0, 31));

  const p = settings.period as any;
  const period = p.at ? p.at : `${p.from ?? ''}_${p.to ?? ''}`;
  XLSX.writeFile(wb, `${config.label}_${period}.xlsx`);
}
