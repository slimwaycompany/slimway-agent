import { useState, useEffect, useContext } from 'react';
import Modal from '../../../components/ui/Modal';
import { Tip } from '../../../components/Tip';
import { PermContext } from '../../../lib/permContext';

interface Column { id: string; name: string; color: string; sort: number; is_done: boolean; is_archived: boolean }
interface Label  { id: string; name: string; color: string; sort: number; is_archived: boolean }

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => null);
  return { ok: r.ok, data: d };
}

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

  async function load() {
    setLoading(true);
    const [colsRes, labelsRes, settingsRes] = await Promise.all([
      api('GET', '/kviz/api/tasks/columns'),
      api('GET', '/kviz/api/tasks/labels'),
      api('GET', '/kviz/api/tasks/settings'),
    ]);
    setColumns((colsRes.data as { columns: Column[] } | null)?.columns ?? []);
    const rawLabels = labelsRes.data;
    setLabels((Array.isArray(rawLabels) ? rawLabels : []) as Label[]);
    setAutoArchiveDays((settingsRes.data as { auto_archive_days?: number } | null)?.auto_archive_days ?? 0);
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
                <button style={{ padding: '6px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: saving ? 0.5 : 1 }}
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
                <button style={{ padding: '6px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: saving ? 0.5 : 1 }}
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
                  style={{ padding: '7px 18px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: migrating ? 0.6 : 1 }}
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
