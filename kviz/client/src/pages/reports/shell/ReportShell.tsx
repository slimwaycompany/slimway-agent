import React, { useState, useCallback } from 'react';
import { PageFrame } from '../../../components/ui/PageFrame';
import { ReportConfig } from './reportConfigs';
import { ReportSettings, ReportSettingsValue, defaultSettings, formatFilterSummary } from './ReportSettings';
import { ReportTable, ReportData } from './ReportTable';
import { Tip } from '../../../components/Tip';

interface Props {
  config: ReportConfig;
  /** Called when user triggers «Сформировать». Must return resolved ReportData. */
  onFetch: (settings: ReportSettingsValue) => Promise<ReportData>;
  onPrint?: (settings: ReportSettingsValue, data: ReportData) => void;
  onExcel?: (settings: ReportSettingsValue, data: ReportData) => void;
  /** Extra buttons rendered between «Настройки» and «Варианты» */
  extraActions?: React.ReactNode;
  onVariants?: () => void;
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

export function ReportShell({ config, onFetch, onPrint, onExcel, extraActions, onVariants }: Props) {
  const [settings, setSettings]         = useState<ReportSettingsValue>(() => loadFromLS(config.id) ?? defaultSettings(config));
  const [applied, setApplied]           = useState<ReportSettingsValue | null>(null);
  const [data, setData]                 = useState<ReportData | null>(null);
  const [loading, setLoading]           = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dirty, setDirty]               = useState(false);

  const run = useCallback(async (s: ReportSettingsValue) => {
    setSettings(s);
    setApplied(s);
    setDirty(false);
    saveToLS(config.id, s);
    setLoading(true);
    setError(null);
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

  const actionBtn: React.CSSProperties = {
    padding: '0 14px', height: 'var(--btn)',
    borderRadius: 'var(--r-sm)', border: '1px solid var(--border)',
    cursor: 'pointer', fontSize: 13, fontFamily: 'inherit',
    background: 'var(--surface-2)', color: 'var(--text-2)',
    display: 'inline-flex', alignItems: 'center',
  };

  return (
    <PageFrame tone="solid" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* ── Action bar ──────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0, flexWrap: 'wrap' }}>
        <Tip id="reports.shell.run">
          <button
            onClick={() => run(settings)}
            disabled={loading}
            style={{ ...actionBtn, background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', fontWeight: 600 }}
          >
            {loading ? 'Загрузка…' : 'Сформировать'}
          </button>
        </Tip>

        <Tip id="reports.shell.settings">
          <button onClick={() => setSettingsOpen(true)} style={actionBtn}>Настройки</button>
        </Tip>

        {extraActions}

        {onVariants && (
          <Tip id="reports.shell.variants">
            <button onClick={onVariants} style={actionBtn}>Варианты</button>
          </Tip>
        )}

        <div style={{ flex: 1 }} />

        {data && onPrint && (
          <button onClick={() => onPrint(settings, data)} style={actionBtn}>Печать</button>
        )}
        {data && onExcel && (
          <button onClick={() => onExcel(settings, data)} style={actionBtn}>Excel</button>
        )}
      </div>

      {/* ── Settings-changed banner ──────────────────────────────────────────── */}
      {dirty && data && (
        <div style={{ padding: '7px 16px', background: 'var(--warning-soft)', color: 'var(--warning)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, flexWrap: 'wrap' }}>
          Настройки изменены — сформируйте отчёт заново
          <button
            onClick={() => run(settings)}
            style={{ ...actionBtn, height: 28, padding: '0 10px', fontSize: 12 }}
          >
            Сформировать
          </button>
        </div>
      )}

      {/* ── Filter summary (clickable, opens settings) ───────────────────────── */}
      {applied && !dirty && (
        <div
          role="button"
          tabIndex={0}
          onClick={() => setSettingsOpen(true)}
          onKeyDown={e => e.key === 'Enter' && setSettingsOpen(true)}
          style={{ padding: '5px 16px', fontSize: 12, color: 'var(--text-2)', borderBottom: '1px solid var(--border)', cursor: 'pointer', flexShrink: 0, userSelect: 'none' }}
          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--row-hover)'; }}
          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ''; }}
        >
          Отбор: {formatFilterSummary(config, applied)}
        </div>
      )}

      {/* ── Body ────────────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {!applied && !loading && !error && (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 14 }}>
            Отчёт не сформирован. Нажмите «Сформировать».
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
          <ReportTable columns={config.columns} data={data} faded={dirty} />
        )}
      </div>

      {/* ── Settings modal ──────────────────────────────────────────────────── */}
      <ReportSettings
        open={settingsOpen}
        config={config}
        value={settings}
        onChange={handleSettingsChange}
        onApply={run}
        onClose={() => setSettingsOpen(false)}
      />
    </PageFrame>
  );
}
