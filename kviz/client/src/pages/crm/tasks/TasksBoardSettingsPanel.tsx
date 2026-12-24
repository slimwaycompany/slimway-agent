import { useState, useEffect, useContext } from 'react';
import Modal from '../../../components/ui/Modal';
import { Tip } from '../../../components/Tip';
import { PermContext } from '../../../lib/permContext';

interface Column { id: string; name: string; color: string; sort: number; is_done: boolean; is_archived: boolean }
interface Label  { id: string; name: string; color: string; sort: number; is_archived: boolean }
interface LeadRule { id: string; code: string; is_enabled: boolean; params: Record<string, unknown> }

const RULE_LABELS: Record<string, string> = {
  lead_first_contact: 'Первый контакт (при создании заявки)',
  stage_task: 'Задача при входе в этап',
};
const RULE_PARAM_FIELDS: Record<string, { key: string; label: string; type?: string }[]> = {
  lead_first_contact: [
    { key: 'funnel_name',    label: 'Воронка (содержит)',      type: 'text' },
    { key: 'task_type',      label: 'Тип задачи',              type: 'text' },
    { key: 'due_in_minutes', label: 'Срок через (мин)',        type: 'number' },
    { key: 'text',           label: 'Текст задачи',            type: 'text' },
  ],
  stage_task: [
    { key: 'funnel_name',    label: 'Воронка (содержит)',      type: 'text' },
    { key: 'stage_name',     label: 'Этап (содержит)',         type: 'text' },
    { key: 'task_type',      label: 'Тип задачи',              type: 'text' },
    { key: 'due_in_minutes', label: 'Срок через (мин, 0=без)', type: 'number' },
    { key: 'text',           label: 'Текст задачи',            type: 'text' },
  ],
};

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => null);
  return { ok: r.ok, data: d };
}

const inp: React.CSSProperties = { width: '100%', padding: '8px 10px', border: '1.5px solid var(--input-border,var(--border))', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box', background: 'var(--input-bg)', color: 'var(--text)' };
const editBtn: React.CSSProperties = { padding: '4px 10px', background: 'none', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' };
const saveBtn: React.CSSProperties = { padding: '7px 16px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' };

export default function TasksBoardSettingsPanel({ onClose }: { onClose: () => void }) {
  const [columns, setColumns]     = useState<Column[]>([]);
  const [labels, setLabels]       = useState<Label[]>([]);
  const [autoArchiveDays, setAutoArchiveDays] = useState(0);
  const [loading, setLoading]     = useState(true);
  const [newColName, setNewColName]   = useState('');
  const [newLblName, setNewLblName]   = useState('');
  const [newLblColor, setNewLblColor] = useState('#02BDB6');
  const [saving, setSaving]       = useState(false);
  const [err, setErr]             = useState('');
  const [migrating, setMigrating] = useState(false);
  const [migrateResult, setMigrateResult] = useState<{ added: number; already: number } | null>(null);
  const [migrateErr, setMigrateErr] = useState('');
  const { role } = useContext(PermContext);

  // Lead rules state
  const [rules, setRules]     = useState<LeadRule[]>([]);
  const [editRuleId, setEditRuleId] = useState<string | null>(null);
  const [ruleParams, setRuleParams] = useState<Record<string, unknown>>({});
  const [ruleSaving, setRuleSaving] = useState(false);
  const [ruleErr, setRuleErr]   = useState('');

  async function load() {
    setLoading(true);
    const [colsRes, labelsRes, settingsRes, rulesRes] = await Promise.all([
      api('GET', '/kviz/api/tasks/columns'),
      api('GET', '/kviz/api/tasks/labels'),
      api('GET', '/kviz/api/tasks/settings'),
      api('GET', '/kviz/api/crm/lead-rules'),
    ]);
    setColumns((colsRes.data as { columns: Column[] } | null)?.columns ?? []);
    const rawLabels = labelsRes.data;
    setLabels((Array.isArray(rawLabels) ? rawLabels : []) as Label[]);
    setAutoArchiveDays((settingsRes.data as { auto_archive_days?: number } | null)?.auto_archive_days ?? 0);
    if (rulesRes.ok && Array.isArray(rulesRes.data)) setRules(rulesRes.data);
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function addColumn() {
    if (!newColName.trim()) return;
    setSaving(true); setErr('');
    const r = await api('POST', '/kviz/api/tasks/columns', { name: newColName.trim() });
    setSaving(false);
    if (r.ok) { setNewColName(''); load(); } else setErr('Не удалось добавить');
  }

  async function addLabel() {
    if (!newLblName.trim()) return;
    setSaving(true); setErr('');
    const r = await api('POST', '/kviz/api/tasks/labels', { name: newLblName.trim(), color: newLblColor });
    setSaving(false);
    if (r.ok) { setNewLblName(''); load(); } else setErr('Не удалось добавить');
  }

  async function archiveColumn(id: string) {
    await api('PATCH', `/kviz/api/tasks/columns/${id}`, { is_archived: true });
    load();
  }

  async function archiveLabel(id: string) {
    await api('PATCH', `/kviz/api/tasks/labels/${id}`, { is_archived: true });
    load();
  }

  async function saveAutoArchive(days: number) {
    await api('PATCH', '/kviz/api/tasks/settings', { auto_archive_days: days });
    setAutoArchiveDays(days);
  }

  async function migrateChecklists() {
    setMigrating(true); setMigrateResult(null); setMigrateErr('');
    const r = await fetch('/kviz/api/manager/migrate-checklists', { method: 'POST', credentials: 'include' });
    const d = await r.json();
    setMigrating(false);
    if (!r.ok) { setMigrateErr(d.error || 'Ошибка'); return; }
    setMigrateResult(d);
  }

  async function toggleRule(rule: LeadRule) {
    const r = await api('PATCH', `/kviz/api/crm/lead-rules/${rule.id}`, { is_enabled: !rule.is_enabled });
    if (!r.ok) { setRuleErr((r.data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    load();
  }

  async function saveRuleParams(rule: LeadRule) {
    setRuleSaving(true); setRuleErr('');
    const r = await api('PATCH', `/kviz/api/crm/lead-rules/${rule.id}`, { params: ruleParams });
    setRuleSaving(false);
    if (!r.ok) { setRuleErr((r.data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setEditRuleId(null); load();
  }

  const activeCols = columns.filter(c => !c.is_archived);
  const activeLbls = labels.filter(l => !l.is_archived);

  return (
    <Modal title="Настройки доски" onClose={onClose}>
      <div style={{ width: 'min(560px, 95vw)', maxHeight: '80vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 24, paddingBottom: 8 }}>
        {loading ? (
          <div style={{ padding: 16, color: 'var(--text-2)' }}>Загрузка…</div>
        ) : (
          <>
            {err && <div style={{ color: 'var(--danger,#EF4444)', fontSize: 13 }}>{err}</div>}

            {/* Columns */}
            <section>
              <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center' }}>
                Колонки доски <Tip id="tasks.settings.columns" style={{ marginLeft: 6 }} />
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {activeCols.map(c => (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 8 }}>
                    <span style={{ width: 12, height: 12, borderRadius: '50%', background: c.color || 'var(--primary)', flexShrink: 0 }} />
                    <span style={{ flex: 1, fontSize: 13 }}>{c.name}</span>
                    {c.is_done && <span style={{ fontSize: 11, color: 'var(--text-3)', background: 'var(--border)', borderRadius: 4, padding: '1px 5px' }}>Выполнено</span>}
                    <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 4 }}
                      onClick={() => archiveColumn(c.id)} title="Скрыть">✕</button>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <input
                  style={{ flex: 1, minWidth: 140, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', color: 'var(--text)', background: 'var(--input-bg)' }}
                  placeholder="Название колонки" value={newColName} onChange={e => setNewColName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') addColumn(); }} />
                <button style={{ padding: '6px 14px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: saving ? 0.5 : 1 }}
                  disabled={saving} onClick={addColumn}>+ Добавить</button>
              </div>
            </section>

            {/* Labels */}
            <section>
              <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center' }}>
                Метки <Tip id="tasks.settings.labels" style={{ marginLeft: 6 }} />
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {activeLbls.map(l => (
                  <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 8 }}>
                    <span style={{ width: 12, height: 12, borderRadius: 4, background: l.color, flexShrink: 0 }} />
                    <span style={{ flex: 1, fontSize: 13 }}>{l.name}</span>
                    <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 4 }}
                      onClick={() => archiveLabel(l.id)} title="Скрыть">✕</button>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input type="color" value={newLblColor} onChange={e => setNewLblColor(e.target.value)}
                  style={{ width: 32, height: 32, border: 'none', cursor: 'pointer', borderRadius: 4, padding: 2 }} />
                <input
                  style={{ flex: 1, minWidth: 120, padding: '6px 10px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', color: 'var(--text)', background: 'var(--input-bg)' }}
                  placeholder="Название метки" value={newLblName} onChange={e => setNewLblName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') addLabel(); }} />
                <button style={{ padding: '6px 14px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: saving ? 0.5 : 1 }}
                  disabled={saving} onClick={addLabel}>+ Добавить</button>
              </div>
            </section>

            {/* Auto-archive */}
            <section>
              <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center' }}>
                Автоархив <Tip id="tasks.settings.autoarchive" style={{ marginLeft: 6 }} />
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ fontSize: 13 }}>Архивировать выполненные через</span>
                <input type="number" min={0} max={365} value={autoArchiveDays}
                  onChange={e => setAutoArchiveDays(Number(e.target.value))}
                  onBlur={() => saveAutoArchive(autoArchiveDays)}
                  style={{ width: 60, padding: '4px 8px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', color: 'var(--text)', background: 'var(--input-bg)' }} />
                <span style={{ fontSize: 13 }}>дней (0 — выключено)</span>
              </div>
            </section>

            {/* Автоматизация — Lead Rules */}
            <section>
              <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center' }}>
                Автоматизация <Tip id="tasks.settings.lead_rules" style={{ marginLeft: 6 }} />
              </h3>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 10 }}>Правила автоматического создания задач при движении заявок по воронке.</div>
              {ruleErr && <div style={{ background: 'var(--danger-soft)', color: 'var(--danger)', padding: '7px 12px', borderRadius: 8, fontSize: 13, marginBottom: 8 }}>{ruleErr}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setRuleErr('')}>✕</button></div>}
              {rules.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Правила не настроены в базе данных</div>}
              {rules.map(rule => (
                <div key={rule.id} style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', marginBottom: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', padding: '10px 14px', gap: 8, background: 'var(--surface-2)', borderRadius: editRuleId === rule.id ? '10px 10px 0 0' : 10 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{RULE_LABELS[rule.code] ?? rule.code}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{rule.code}</div>
                    </div>
                    <button onClick={() => toggleRule(rule)}
                      style={{ padding: '4px 12px', border: 'none', borderRadius: 6, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: rule.is_enabled ? 'var(--primary)' : 'var(--surface-2)', color: rule.is_enabled ? 'var(--on-primary)' : 'var(--text-2)' }}>
                      {rule.is_enabled ? 'Включено' : 'Выключено'}
                    </button>
                    <button style={editBtn} onClick={() => { setEditRuleId(editRuleId === rule.id ? null : rule.id); setRuleParams({ ...rule.params }); }}>
                      {editRuleId === rule.id ? 'Скрыть' : 'Параметры'}
                    </button>
                  </div>
                  {editRuleId === rule.id && (
                    <div style={{ padding: '12px 14px' }}>
                      {(RULE_PARAM_FIELDS[rule.code] ?? []).map(f => (
                        <div key={f.key} style={{ marginBottom: 8 }}>
                          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{f.label}</label>
                          <input style={inp} type={f.type ?? 'text'}
                            value={String(ruleParams[f.key] ?? '')}
                            onChange={e => setRuleParams(p => ({ ...p, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value }))} />
                        </div>
                      ))}
                      <button style={saveBtn} disabled={ruleSaving} onClick={() => saveRuleParams(rule)}>{ruleSaving ? 'Сохранение…' : 'Сохранить'}</button>
                    </div>
                  )}
                </div>
              ))}
            </section>

            {/* Migrate checklists — admin only */}
            {role === 'admin' && (
              <section>
                <h3 style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center' }}>
                  Перенести чек-листы <Tip id="tasks.migrate_checklists" style={{ marginLeft: 6 }} />
                </h3>
                <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>
                  Создаёт повторяющиеся задачи из шаблонов чек-листа менеджера.
                </div>
                {migrateErr && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{migrateErr}</div>}
                {migrateResult && (
                  <div style={{ background: 'var(--success-soft,#f0fdf4)', border: '1px solid var(--success,#10b981)', borderRadius: 8, padding: '10px 14px', fontSize: 13, marginBottom: 10 }}>
                    Добавлено: <b>{migrateResult.added}</b> · Уже были: <b>{migrateResult.already}</b>
                  </div>
                )}
                <button
                  style={{ padding: '7px 18px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: migrating ? 0.6 : 1 }}
                  disabled={migrating} onClick={migrateChecklists}>
                  {migrating ? 'Переносим…' : 'Перенести чек-листы'}
                </button>
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
