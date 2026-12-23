import React, { useState, useEffect, useCallback } from 'react';
import { Modal } from '../../../components/ui/Modal';
import { ReportConfig, FilterDef, FilterOp, GroupField, RelativePeriod, expandRelativePeriod } from './reportConfigs';
import { Tip } from '../../../components/Tip';
import { apiGet } from '../../../api';

export interface ActiveFilter {
  field: string;
  enabled: boolean;
  op: FilterOp;
  values: string[];
}

export interface ReportSettingsValue {
  period: { from: string; to: string } | { at: string; time?: string };
  filters: ActiveFilter[];
  group: GroupField[];
  detail: boolean;
}

interface FilterOption { id: string; name: string }

interface Props {
  open: boolean;
  config: ReportConfig;
  value: ReportSettingsValue;
  onChange: (v: ReportSettingsValue) => void;
  onApply: (v: ReportSettingsValue) => void;
  onClose: () => void;
  onSaveVariant?: (v: ReportSettingsValue) => void;
}

const QUICK_PERIODS: { label: string; key: RelativePeriod }[] = [
  { label: 'Сегодня',       key: 'today' },
  { label: 'Вчера',         key: 'yesterday' },
  { label: 'Неделя',        key: 'week' },
  { label: 'Месяц',         key: 'month' },
  { label: 'Прошлый месяц', key: 'prev_month' },
];

const OP_LABELS: Record<FilterOp, string> = {
  eq: 'Равно',
  in: 'В списке',
  not_in: 'Кроме',
  contains: 'Содержит',
};

function formatPeriodLine(v: ReportSettingsValue): string {
  const p = v.period as any;
  const fmtD = (d: string) => d.split('-').reverse().join('.');
  if (p.at) return `На ${fmtD(p.at)}${p.time ? ' ' + p.time : ''}`;
  return `${fmtD(p.from ?? '')} — ${fmtD(p.to ?? '')}`;
}

export function formatFilterSummary(config: ReportConfig, v: ReportSettingsValue): string {
  const parts: string[] = [formatPeriodLine(v)];
  for (const f of v.filters) {
    if (!f.enabled || f.values.length === 0) continue;
    const def = config.filters.find(d => d.field === f.field);
    if (!def) continue;
    const op = OP_LABELS[f.op] ?? f.op;
    parts.push(`${def.label} ${op.toLowerCase()}: ${f.values.join('; ')}`);
  }
  return parts.join('. ');
}

export function defaultSettings(config: ReportConfig): ReportSettingsValue {
  const yek5 = () => {
    const d = new Date(Date.now() + 5 * 3600_000);
    return d.toISOString().slice(0, 10);
  };
  const today = yek5();
  return {
    period: config.periodType === 'at'
      ? { at: today }
      : { from: today.slice(0, 7) + '-01', to: today },
    filters: config.filters.map(f => ({ field: f.field, enabled: false, op: f.defaultOp ?? f.ops[0], values: [] })),
    group: config.defaultGroup,
    detail: config.hasDetail ?? false,
  };
}

export function ReportSettings({ open, config, value, onChange, onApply, onClose, onSaveVariant }: Props) {
  const [local, setLocal] = useState<ReportSettingsValue>(value);
  const [filterOptions, setFilterOptions] = useState<Record<string, FilterOption[]>>({});

  useEffect(() => { if (open) setLocal(value); }, [open, value]);

  // Load filter options when modal opens
  useEffect(() => {
    if (!open) return;
    apiGet<{ branches: FilterOption[]; cities: FilterOption[]; accounts: FilterOption[]; warehouses: FilterOption[] }>(
      `/kviz/api/reports/filter-options?report=${config.id}`,
    ).then(data => {
      if (!data) return;
      setFilterOptions({
        city:      data.cities,
        branch:    data.branches,
        account:   data.accounts,
        warehouse: data.warehouses,
      });
    }).catch(() => {});
  }, [open, config.id]);

  const setPeriod = useCallback((patch: Partial<any>) => {
    setLocal(l => ({ ...l, period: { ...l.period, ...patch } as any }));
  }, []);

  const setFilter = useCallback((field: string, patch: Partial<ActiveFilter>) => {
    setLocal(l => ({
      ...l,
      filters: l.filters.map(f => f.field === field ? { ...f, ...patch } : f),
    }));
  }, []);

  const toggleGroup = useCallback((g: GroupField) => {
    setLocal(l => ({
      ...l,
      group: l.group.includes(g) ? l.group.filter(x => x !== g) : [...l.group, g],
    }));
  }, []);

  const moveGroup = useCallback((g: GroupField, dir: -1 | 1) => {
    setLocal(l => {
      const arr = [...l.group];
      const i = arr.indexOf(g);
      if (i === -1) return l;
      const j = i + dir;
      if (j < 0 || j >= arr.length) return l;
      [arr[i], arr[j]] = [arr[j], arr[i]];
      return { ...l, group: arr };
    });
  }, []);

  const handleApply = () => {
    // Validate: enabled filter with no value
    const invalid = local.filters.find(f => f.enabled && f.values.length === 0);
    if (invalid) {
      const def = config.filters.find(d => d.field === invalid.field);
      alert(`Укажите значение для поля «${def?.label ?? invalid.field}» или снимите галочку`);
      return;
    }
    onChange(local);
    onApply(local);
    onClose();
  };

  const handleReset = () => {
    const fresh = defaultSettings(config);
    setLocal(fresh);
  };

  const isAt = config.periodType === 'at';
  const p = local.period as any;
  const hasInvalidFilter = local.filters.some(f => f.enabled && f.values.length === 0);

  const btn: React.CSSProperties = {
    padding: '8px 16px', borderRadius: 'var(--r-sm)', border: 'none',
    cursor: 'pointer', fontSize: 14, fontFamily: 'inherit',
  };

  return (
    <Modal open={open} onClose={onClose} title={`Настройки отчёта «${config.label}»`}
      style={{ maxWidth: 560, width: '100%' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>

        {/* Period */}
        <section style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Период</div>
          {isAt ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <label style={{ fontSize: 13, color: 'var(--text-2)' }}>На дату:</label>
              <input type="date" value={p.at ?? ''} onChange={e => setPeriod({ at: e.target.value })}
                style={{ fontSize: 14, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', color: 'var(--text)' }} />
              {config.hasTime && (
                <input type="time" value={p.time ?? ''} onChange={e => setPeriod({ time: e.target.value })}
                  style={{ fontSize: 14, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', color: 'var(--text)' }} />
              )}
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                <label style={{ fontSize: 13, color: 'var(--text-2)', minWidth: 20 }}>С</label>
                <input type="date" value={p.from ?? ''} onChange={e => setPeriod({ from: e.target.value })}
                  style={{ fontSize: 14, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', color: 'var(--text)' }} />
                <label style={{ fontSize: 13, color: 'var(--text-2)' }}>По</label>
                <input type="date" value={p.to ?? ''} onChange={e => setPeriod({ to: e.target.value })}
                  style={{ fontSize: 14, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', color: 'var(--text)' }} />
              </div>
              <Tip id="reports.settings.quick_period">
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {QUICK_PERIODS.map(qp => (
                    <button key={qp.key}
                      onClick={() => { const ep = expandRelativePeriod(qp.key); setLocal(l => ({ ...l, period: ep })); }}
                      style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text-2)', padding: '4px 10px', fontSize: 12, border: '1px solid var(--border)' }}>
                      {qp.label}
                    </button>
                  ))}
                </div>
              </Tip>
            </>
          )}
        </section>

        {/* Filters */}
        {config.filters.length > 0 && (
          <section style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Отбор</div>
            {config.filters.map(def => {
              const active = local.filters.find(f => f.field === def.field);
              if (!active) return null;
              const hasError = active.enabled && active.values.length === 0;
              return (
                <FilterRow key={def.field} def={def} active={active}
                  options={filterOptions[def.kind] ?? []}
                  onToggle={en => setFilter(def.field, { enabled: en })}
                  onOp={op => setFilter(def.field, { op })}
                  onValues={vals => setFilter(def.field, { values: vals })}
                  error={hasError} />
              );
            })}
          </section>
        )}

        {/* Grouping */}
        {config.groups.length > 1 && (
          <section style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)' }}>
            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Группировка</div>
            <Tip id="reports.settings.group">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {config.groups.map(g => {
                  const on = local.group.includes(g.field);
                  const idx = local.group.indexOf(g.field);
                  return (
                    <div key={g.field} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="checkbox" checked={on} onChange={e => toggleGroup(g.field)}
                        id={`grp-${g.field}`} />
                      <label htmlFor={`grp-${g.field}`} style={{ fontSize: 14, flex: 1, cursor: 'pointer' }}>{g.label}</label>
                      {on && (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button onClick={() => moveGroup(g.field, -1)} disabled={idx === 0}
                            style={{ ...btn, padding: '2px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 12 }}>↑</button>
                          <button onClick={() => moveGroup(g.field, 1)} disabled={idx === local.group.length - 1}
                            style={{ ...btn, padding: '2px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: 12 }}>↓</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Tip>
            {config.hasDetail && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 14, cursor: 'pointer' }}>
                <input type="checkbox" checked={local.detail}
                  onChange={e => setLocal(l => ({ ...l, detail: e.target.checked }))} />
                Показывать документы
              </label>
            )}
          </section>
        )}

        {/* Buttons */}
        <div style={{ display: 'flex', gap: 8, padding: '16px 20px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button onClick={handleReset}
            style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)' }}>
            Сбросить
          </button>
          {onSaveVariant && (
            <Tip id="reports.settings.save_variant">
              <button onClick={() => onSaveVariant(local)}
                style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' }}>
                Сохранить вариант
              </button>
            </Tip>
          )}
          <button onClick={onClose}
            style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)' }}>
            Отмена
          </button>
          <Tip id="reports.settings.apply">
            <button onClick={handleApply} disabled={hasInvalidFilter}
              style={{ ...btn, background: 'var(--primary)', color: 'var(--on-primary)',
                       opacity: hasInvalidFilter ? 0.5 : 1, cursor: hasInvalidFilter ? 'not-allowed' : 'pointer' }}>
              Сформировать
            </button>
          </Tip>
        </div>
      </div>
    </Modal>
  );
}

// ── FilterRow ─────────────────────────────────────────────────────────────────

interface FilterRowProps {
  def: FilterDef;
  active: ActiveFilter;
  options: FilterOption[];
  onToggle: (en: boolean) => void;
  onOp: (op: FilterOp) => void;
  onValues: (vals: string[]) => void;
  error: boolean;
}

function FilterRow({ def, active, options, onToggle, onOp, onValues, error }: FilterRowProps) {
  const [search, setSearch] = useState('');

  const baseStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0',
    borderRadius: 'var(--r-sm)', background: error ? 'var(--danger-soft)' : 'transparent',
    transition: 'background var(--dur)',
  };

  const sel: React.CSSProperties = {
    fontSize: 13, padding: '3px 6px', border: '1px solid var(--border)',
    borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', color: 'var(--text)',
  };

  const isSingle = active.op === 'eq';

  return (
    <div style={baseStyle}>
      <input type="checkbox" checked={active.enabled} onChange={e => onToggle(e.target.checked)}
        style={{ marginTop: 4, flexShrink: 0 }} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, minWidth: 100, color: 'var(--text)' }}>{def.label}</span>
          <Tip id="reports.settings.op">
            <select value={active.op} onChange={e => onOp(e.target.value as FilterOp)}
              disabled={!active.enabled} style={sel}>
              {def.ops.map(op => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
            </select>
          </Tip>
          {isSingle && options.length > 0 && active.enabled && (
            <select value={active.values[0] ?? ''}
              onChange={e => onValues(e.target.value ? [e.target.value] : [])}
              style={sel}>
              <option value="">— не задано —</option>
              {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          )}
          {isSingle && options.length === 0 && active.enabled && def.kind !== 'boolean' && (
            <input type="text" value={active.values[0] ?? ''}
              onChange={e => onValues(e.target.value ? [e.target.value] : [])}
              placeholder="Значение…"
              style={{ ...sel, minWidth: 120 }} />
          )}
          {def.kind === 'boolean' && active.enabled && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" checked={active.values[0] === 'true'}
                onChange={e => onValues([e.target.checked ? 'true' : 'false'])} />
              Да
            </label>
          )}
        </div>

        {/* Multi-select for 'in' / 'not_in' */}
        {(active.op === 'in' || active.op === 'not_in') && active.enabled && options.length > 0 && (
          <MultiPicker
            options={options} selected={active.values}
            onChange={onValues} search={search} onSearch={setSearch} />
        )}
      </div>
    </div>
  );
}

function MultiPicker({ options, selected, onChange, search, onSearch }: {
  options: FilterOption[]; selected: string[];
  onChange: (vals: string[]) => void;
  search: string; onSearch: (s: string) => void;
}) {
  const filtered = options.filter(o => !search || o.name.toLowerCase().includes(search.toLowerCase()));

  const toggle = (id: string) => {
    onChange(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
  };

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 8px', borderBottom: '1px solid var(--border)' }}>
        <input type="text" value={search} onChange={e => onSearch(e.target.value)}
          placeholder="Поиск…" style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 13, color: 'var(--text)' }} />
        <button onClick={() => onChange(filtered.map(o => o.id))}
          style={{ fontSize: 11, padding: '2px 6px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', color: 'var(--text-2)' }}>
          Все
        </button>
        <button onClick={() => onChange([])}
          style={{ fontSize: 11, padding: '2px 6px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', color: 'var(--text-2)' }}>
          Сбросить
        </button>
      </div>
      <div style={{ maxHeight: 160, overflowY: 'auto' }}>
        {filtered.map(o => (
          <label key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px', cursor: 'pointer', fontSize: 13 }}
            onMouseEnter={e => (e.currentTarget.style.background = 'var(--row-hover)')}
            onMouseLeave={e => (e.currentTarget.style.background = '')}>
            <input type="checkbox" checked={selected.includes(o.id)} onChange={() => toggle(o.id)} />
            {o.name}
          </label>
        ))}
        {filtered.length === 0 && <div style={{ padding: '8px', fontSize: 13, color: 'var(--text-3)' }}>Ничего не найдено</div>}
      </div>
      {selected.length > 0 && (
        <div style={{ padding: '4px 8px', borderTop: '1px solid var(--border)', display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {selected.map(id => {
            const opt = options.find(o => o.id === id);
            return (
              <span key={id}
                style={{ background: 'var(--primary-soft)', color: 'var(--primary)', borderRadius: 'var(--r-full)', padding: '2px 8px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                {opt?.name ?? id}
                <button onClick={() => toggle(id)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: 'inherit', fontSize: 14, lineHeight: 1 }}>×</button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
