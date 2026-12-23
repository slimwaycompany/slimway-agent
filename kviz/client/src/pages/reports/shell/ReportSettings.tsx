import React, { useState, useEffect, useCallback } from 'react';
import Modal from '../../../components/ui/Modal';
import { ReportConfig, FilterDef, FilterOp, GroupField, RelativePeriod, expandRelativePeriod } from './reportConfigs';
import { Tip } from '../../../components/Tip';
import { apiGet } from '../../../api';

export interface ActiveFilter {
  field: string;
  enabled: boolean;
  op: FilterOp;
  values: string[];
  /** Display names matching values[i] — used in Отбор summary instead of raw IDs */
  labels?: string[];
}

export interface ReportSettingsValue {
  period: { from: string; to: string } | { at: string; time?: string };
  filters: ActiveFilter[];
  group: GroupField[];
  detail: boolean;
}

interface FilterOption { id: string; name: string; meta?: Record<string, string> }

interface Props {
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
    parts.push(`${def.label} ${op.toLowerCase()}: ${(f.labels ?? f.values).join('; ')}`);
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

export function ReportSettings({ config, value, onChange, onApply, onClose, onSaveVariant }: Props) {
  const [local, setLocal] = useState<ReportSettingsValue>(value);
  const [filterOptions, setFilterOptions] = useState<Record<string, FilterOption[]>>({});

  useEffect(() => { setLocal(value); }, [value]);

  // Load filter options when modal mounts
  useEffect(() => {
    apiGet<{ branches: (FilterOption & { city_id?: string })[]; cities: FilterOption[]; accounts: FilterOption[]; warehouses: (FilterOption & { branch_id?: string })[] }>(
      `/kviz/api/reports/filter-options?report=${config.id}`,
    ).then(data => {
      if (!data) return;
      setFilterOptions({
        city:      data.cities,
        branch:    data.branches.map(b => ({ id: b.id, name: b.name, meta: b.city_id ? { city_id: b.city_id } : undefined })),
        account:   data.accounts,
        warehouse: data.warehouses.map(w => ({ id: w.id, name: w.name, meta: w.branch_id ? { branch_id: w.branch_id } : undefined })),
      });
    }).catch(() => {});
  }, [config.id]);

  // Strip branch/warehouse values that no longer match after city/branch filter change
  useEffect(() => {
    const cityF = local.filters.find(f => f.field === 'city' && f.enabled && f.values.length > 0);
    if (!cityF) return;
    const cityVals = new Set(cityF.values);
    const allBranches = filterOptions['branch'] ?? [];
    const validBranchIds = new Set(allBranches.filter(o => !o.meta?.city_id || cityVals.has(o.meta.city_id)).map(o => o.id));
    const branchF = local.filters.find(f => f.field === 'branch' && f.enabled);
    if (branchF && branchF.values.some(v => !validBranchIds.has(v))) {
      const newVals = branchF.values.filter(v => validBranchIds.has(v));
      setLocal(l => ({ ...l, filters: l.filters.map(f => f.field === 'branch' ? { ...f, values: newVals, labels: branchF.labels?.filter((_, i) => validBranchIds.has(branchF.values[i])) } : f) }));
    }
  }, [local.filters.find(f => f.field === 'city')?.values?.join(',')]);  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const branchF = local.filters.find(f => f.field === 'branch' && f.enabled && f.values.length > 0);
    if (!branchF) return;
    const brVals = new Set(branchF.values);
    const allWarehouses = filterOptions['warehouse'] ?? [];
    const validWhIds = new Set(allWarehouses.filter(o => !o.meta?.branch_id || brVals.has(o.meta.branch_id)).map(o => o.id));
    const whF = local.filters.find(f => f.field === 'warehouse' && f.enabled);
    if (whF && whF.values.some(v => !validWhIds.has(v))) {
      const newVals = whF.values.filter(v => validWhIds.has(v));
      setLocal(l => ({ ...l, filters: l.filters.map(f => f.field === 'warehouse' ? { ...f, values: newVals, labels: whF.labels?.filter((_, i) => validWhIds.has(whF.values[i])) } : f) }));
    }
  }, [local.filters.find(f => f.field === 'branch')?.values?.join(',')]);  // eslint-disable-line react-hooks/exhaustive-deps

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

  // Narrow branch options by selected city; narrow warehouse options by selected branch
  const cityFilter  = local.filters.find(f => f.field === 'city'  && f.enabled && f.values.length > 0);
  const branchFilter = local.filters.find(f => f.field === 'branch' && f.enabled && f.values.length > 0);
  const narrowedOptions = useCallback((def: FilterDef): FilterOption[] => {
    const opts = filterOptions[def.kind] ?? [];
    if (def.field === 'branch' && cityFilter) {
      const cityVals = new Set(cityFilter.values);
      return opts.filter(o => !o.meta?.city_id || cityVals.has(o.meta.city_id));
    }
    if (def.field === 'warehouse' && branchFilter) {
      const brVals = new Set(branchFilter.values);
      return opts.filter(o => !o.meta?.branch_id || brVals.has(o.meta.branch_id));
    }
    return opts;
  }, [filterOptions, cityFilter, branchFilter]);

  const btn: React.CSSProperties = {
    padding: '8px 16px', borderRadius: 'var(--r-sm)', border: 'none',
    cursor: 'pointer', fontSize: 14, fontFamily: 'inherit',
  };

  const actionButtons = (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <button onClick={handleReset}
        style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)', flex: '0 0 auto' }}>
        Сбросить
      </button>
      {onSaveVariant && (
        <Tip id="reports.settings.save_variant">
          <button onClick={() => onSaveVariant(local)}
            style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', flex: '0 0 auto' }}>
            Сохранить вариант
          </button>
        </Tip>
      )}
      <button onClick={onClose}
        style={{ ...btn, background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)', flex: '0 0 auto' }}>
        Отмена
      </button>
      <Tip id="reports.settings.apply">
        <button onClick={handleApply} disabled={hasInvalidFilter}
          style={{ ...btn, background: 'var(--primary)', color: 'var(--on-primary)',
                   opacity: hasInvalidFilter ? 0.5 : 1, cursor: hasInvalidFilter ? 'not-allowed' : 'pointer', flex: '0 0 auto' }}>
          Сформировать
        </button>
      </Tip>
    </div>
  );

  return (
    <Modal onClose={onClose} title={`Настройки отчёта «${config.label}»`}
      actions={actionButtons}>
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
                  options={narrowedOptions(def)}
                  onToggle={en => setFilter(def.field, { enabled: en })}
                  onOp={op => setFilter(def.field, { op })}
                  onValues={(vals, labels) => setFilter(def.field, { values: vals, labels })}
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
  onValues: (vals: string[], labels?: string[]) => void;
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
              onChange={e => {
                const id = e.target.value;
                const name = options.find(o => o.id === id)?.name;
                onValues(id ? [id] : [], id && name ? [name] : undefined);
              }}
              style={sel}>
              <option value="">— не задано —</option>
              {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          )}
          {isSingle && options.length === 0 && active.enabled && def.kind !== 'boolean' && (
            <input type="text" value={active.values[0] ?? ''}
              onChange={e => onValues(e.target.value ? [e.target.value] : [], undefined)}
              placeholder="Значение…"
              style={{ ...sel, minWidth: 120 }} />
          )}
          {def.kind === 'boolean' && active.enabled && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" checked={active.values[0] === 'true'}
                onChange={e => onValues([e.target.checked ? 'true' : 'false'], undefined)} />
              Да
            </label>
          )}
        </div>

        {/* Multi-select for 'in' / 'not_in' */}
        {(active.op === 'in' || active.op === 'not_in') && active.enabled && options.length > 0 && (
          <MultiPicker
            options={options} selected={active.values}
            onChange={(vals, labels) => onValues(vals, labels)}
            search={search} onSearch={setSearch} />
        )}
      </div>
    </div>
  );
}

function MultiPicker({ options, selected, onChange, search, onSearch }: {
  options: FilterOption[]; selected: string[];
  onChange: (vals: string[], labels: string[]) => void;
  search: string; onSearch: (s: string) => void;
}) {
  const filtered = options.filter(o => !search || o.name.toLowerCase().includes(search.toLowerCase()));

  const withLabels = (ids: string[]) => ids.map(id => options.find(o => o.id === id)?.name ?? id);

  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
    onChange(next, withLabels(next));
  };

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--input-bg)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 8px', borderBottom: '1px solid var(--border)' }}>
        <input type="text" value={search} onChange={e => onSearch(e.target.value)}
          placeholder="Поиск…" style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 13, color: 'var(--text)' }} />
        <button onClick={() => { const ids = filtered.map(o => o.id); onChange(ids, filtered.map(o => o.name)); }}
          style={{ fontSize: 11, padding: '2px 6px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', color: 'var(--text-2)' }}>
          Все
        </button>
        <button onClick={() => onChange([], [])}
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
