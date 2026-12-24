import React, { useState, useEffect, useCallback, useRef } from 'react';
import { apiGet, apiPost, apiPatch } from '../../api';
import { PageFrame } from '../../components/ui/PageFrame';
import { Card } from '../../components/ui/Card';
import Modal from '../../components/ui/Modal';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { Tip } from '../../components/Tip';
import { useLive } from '../../lib/live';
import { compressImage } from '../../lib/compressImage';

// ── Types ─────────────────────────────────────────────────────────────────────

interface DeviceLabel {
  id: string;
  label_type_id: string;
  type_name: string;
  color: string;
  due_since: string | null;
  snoozed_until: string | null;
  counted_from: string | null;
  days_elapsed: number;
  days_total: number | null;
  sessions_total: number | null;
  block_after_hours: number;
}

interface Device {
  id: string;
  type_code: string;
  number: string;
  name: string;
  status: string;
  blocked_at: string | null;
  labels: DeviceLabel[];
}

interface DevicePassport extends Device {
  serial_number: string | null;
  model: string | null;
  supplier: string | null;
  purchased_at: string | null;
  installed_at: string | null;
  warranty_until: string | null;
  notes: string | null;
  passport_extra: { label: string; value: string }[];
  type_name: string;
}

interface LogEntry {
  id: string;
  kind: string;
  actor: string;
  note: string | null;
  sessions_count: number | null;
  created_at: string;
  files: { id: string; name: string; url: string; mime: string }[];
}

interface LabelSetting {
  label_type_id: string;
  type_name: string;
  type_color: string;
  is_enabled: boolean;
  by_days: number | null;
  by_sessions: number | null;
  block_after_hours: number | null;
  default_by_days: number | null;
  default_by_sessions: number | null;
  default_block_hours: number | null;
}

interface ReportRow {
  id: string;
  done_at: string;
  done_by_name: string;
  kind: string;
  comment: string | null;
  sessions_count: number | null;
  device_name: string;
  device_id: string;
  label_name: string | null;
  label_color: string | null;
  task_card_id?: string;
  due_since?: string;
  hours_from_burning: number | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const KIND_LABEL: Record<string, string> = { done: 'Выполнено', unblock: 'Снято на сутки', manual: 'Работа' };

function labelIsBurning(l: DeviceLabel): boolean {
  if (!l.due_since) return false;
  const snoozed = l.snoozed_until && new Date(l.snoozed_until) > new Date();
  if (snoozed) return false;
  return true;
}

function labelIsBlocking(l: DeviceLabel): boolean {
  if (!l.due_since) return false;
  const snoozed = l.snoozed_until && new Date(l.snoozed_until) > new Date();
  if (snoozed) return false;
  const hours = l.block_after_hours ?? 24;
  return new Date().getTime() - new Date(l.due_since).getTime() >= hours * 3600000;
}

function fmtDate(s: string | null): string {
  if (!s) return '—';
  return new Date(s).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function fmtDateTime(s: string): string {
  return new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function warrantyDaysLeft(w: string | null): number | null {
  if (!w) return null;
  return Math.ceil((new Date(w).getTime() - Date.now()) / 86400000);
}

// ── Done Modal (выполнено + файлы) ────────────────────────────────────────────

function DoneModal({ labelId, onDone, onClose }: { labelId: string; onDone: () => void; onClose: () => void }) {
  const [comment, setComment] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function submit() {
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('comment', comment);
      for (const f of files) {
        const compressed = f.type.startsWith('image/') ? await compressImage(f, 'photo') : f;
        fd.append('files', compressed, f.name);
      }
      const r = await fetch(`/kviz/api/service/labels/${labelId}/done-report`, {
        method: 'POST', credentials: 'include', body: fd,
      });
      if (!r.ok) { const d = await r.json().catch(() => ({})); toast.error((d as any).error || 'Ошибка'); setLoading(false); return; }
      toast.success('ТО отмечено выполненным');
      onDone();
    } catch { toast.error('Ошибка сети'); setLoading(false); }
  }

  function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []).slice(0, 10 - files.length);
    setFiles(prev => [...prev, ...picked].slice(0, 10));
    e.target.value = '';
  }

  return (
    <Modal title="Выполнено — отметить ТО" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <textarea value={comment} onChange={e => setComment(e.target.value)}
          placeholder="Комментарий (необязательно)" rows={3}
          style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontFamily: 'inherit', fontSize: 14, resize: 'vertical', background: 'var(--input-bg)', color: 'var(--text)' }} />
        <div>
          <Tip id="service.label.done">
            <button className="btn-secondary" onClick={() => fileRef.current?.click()} style={{ fontSize: 13 }}>
              + Файл / фото ({files.length}/10)
            </button>
          </Tip>
          <input ref={fileRef} type="file" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" style={{ display: 'none' }} onChange={pickFiles} />
          {files.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {files.map((f, i) => (
                <span key={i} style={{ background: 'var(--surface-2)', borderRadius: 6, padding: '3px 8px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                  {f.name}
                  <button onClick={() => setFiles(prev => prev.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14, lineHeight: 1 }}>✕</button>
                </span>
              ))}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
          <button className="btn-secondary" onClick={onClose} disabled={loading}>Отмена</button>
          <button className="btn-primary" onClick={submit} disabled={loading}>{loading ? 'Сохранение…' : 'Выполнено'}</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Unblock Modal ─────────────────────────────────────────────────────────────

function UnblockModal({ labelId, onDone, onClose }: { labelId: string; onDone: () => void; onClose: () => void }) {
  const [comment, setComment] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit() {
    if (!comment.trim()) { toast.error('Комментарий обязателен'); return; }
    setLoading(true);
    try {
      await apiPost(`/kviz/api/service/labels/${labelId}/unblock`, { comment });
      toast.success('Снято на 24 часа');
      onDone();
    } catch (e: any) { toast.error(e?.message || 'Ошибка'); setLoading(false); }
  }

  return (
    <Modal title="Снять блокировку на сутки" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Tip id="service.label.unblock">
          <textarea value={comment} onChange={e => setComment(e.target.value)}
            placeholder="Причина (обязательно)" rows={3} autoFocus
            style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontFamily: 'inherit', fontSize: 14, resize: 'vertical', background: 'var(--input-bg)', color: 'var(--text)' }} />
        </Tip>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn-secondary" onClick={onClose} disabled={loading}>Отмена</button>
          <button className="btn-primary" onClick={submit} disabled={loading}>{loading ? '…' : 'Снять'}</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Add Work Modal ─────────────────────────────────────────────────────────────

function AddWorkModal({ deviceId, onDone, onClose }: { deviceId: string; onDone: () => void; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit() {
    if (!note.trim()) { toast.error('Комментарий обязателен'); return; }
    setLoading(true);
    try {
      await apiPost(`/kviz/api/service/devices/${deviceId}/log`, { note });
      toast.success('Работа добавлена');
      onDone();
    } catch (e: any) { toast.error(e?.message || 'Ошибка'); setLoading(false); }
  }

  return (
    <Modal title="Добавить работу" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Tip id="service.log.add">
          <textarea value={note} onChange={e => setNote(e.target.value)}
            placeholder="Описание работ (обязательно)" rows={4} autoFocus
            style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontFamily: 'inherit', fontSize: 14, resize: 'vertical', background: 'var(--input-bg)', color: 'var(--text)' }} />
        </Tip>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn-secondary" onClick={onClose} disabled={loading}>Отмена</button>
          <button className="btn-primary" onClick={submit} disabled={loading}>{loading ? '…' : 'Добавить'}</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Label Settings Block (per-device overrides) ───────────────────────────────

function LabelSettingsBlock({ deviceId, canEdit }: { deviceId: string; canEdit: boolean }) {
  const [settings, setSettings] = useState<LabelSetting[]>([]);
  const [sql208, setSql208] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ settings: LabelSetting[]; sql208: boolean }>(`/kviz/api/service/devices/${deviceId}/label-settings`);
      setSettings(d.settings ?? []);
      setSql208(d.sql208 ?? false);
    } catch { /* before SQL-188 */ }
  }, [deviceId]);
  useEffect(() => { load(); }, [load]);

  async function save(s: LabelSetting, field: keyof LabelSetting, value: unknown) {
    setSaving(s.label_type_id);
    try {
      await fetch(`/kviz/api/service/devices/${deviceId}/label-settings`, {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...s, [field]: value }),
      });
      await load();
    } catch { toast.error('Ошибка сохранения'); }
    setSaving(null);
  }

  if (!settings.length) return null;

  return (
    <div>
      <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8, color: 'var(--text-2)' }}>Настройки меток</div>
      {!sql208 && <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Индивидуальные настройки доступны после SQL-208</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {settings.map(s => (
          <div key={s.label_type_id} style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--border)', opacity: saving === s.label_type_id ? 0.6 : 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: sql208 && s.is_enabled ? 8 : 0 }}>
              <span style={{ width: 10, height: 10, borderRadius: '50%', background: s.type_color, flexShrink: 0 }} />
              <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{s.type_name}</span>
              {sql208 && canEdit && (
                <Tip id="service.label.settings">
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={s.is_enabled} onChange={e => save(s, 'is_enabled', e.target.checked)} />
                    Включена
                  </label>
                </Tip>
              )}
            </div>
            {sql208 && s.is_enabled && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 6 }}>
                {[
                  { key: 'by_days' as const, label: 'Дней', def: s.default_by_days },
                  { key: 'by_sessions' as const, label: 'Сеансов', def: s.default_by_sessions },
                  { key: 'block_after_hours' as const, label: 'Часов до блока', def: s.default_block_hours },
                ].map(({ key, label, def }) => (
                  <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11 }}>
                    <span style={{ color: 'var(--text-2)' }}>{label}</span>
                    <input type="number" min={0} disabled={!canEdit}
                      value={s[key] ?? ''} placeholder={def != null ? String(def) : '—'}
                      onChange={e => save(s, key, e.target.value === '' ? null : Number(e.target.value))}
                      style={{ padding: '4px 6px', borderRadius: 6, border: '1.5px solid var(--border)', fontSize: 12, background: 'var(--input-bg)', color: 'var(--text)', width: '100%', boxSizing: 'border-box' }} />
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Passport Modal (device detail) ────────────────────────────────────────────

function PassportModal({ deviceId, canEdit, onClose }: { deviceId: string; canEdit: boolean; onClose: () => void }) {
  const [passport, setPassport] = useState<DevicePassport | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<DevicePassport>>({});
  const [saving, setSaving] = useState(false);
  const [showAddWork, setShowAddWork] = useState(false);
  const [doneLabelId, setDoneLabelId] = useState<string | null>(null);
  const [unblockLabelId, setUnblockLabelId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [passportFiles, setPassportFiles] = useState<{ id: string; name: string; url: string; mime: string }[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);

  const load = useCallback(async () => {
    try {
      const [pd, ld, fd] = await Promise.all([
        apiGet(`/kviz/api/service/devices/${deviceId}`),
        apiGet(`/kviz/api/service/devices/${deviceId}/log`),
        apiGet(`/kviz/api/service/devices/${deviceId}/files`),
      ]);
      setPassport(pd as DevicePassport);
      setForm(pd as DevicePassport);
      setLog(Array.isArray(ld) ? ld as LogEntry[] : []);
      setPassportFiles(Array.isArray(fd) ? fd as any[] : []);
    } catch (e: any) { toast.error(e?.message || 'Ошибка загрузки'); }
    setLogLoading(false);
  }, [deviceId]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    setSaving(true);
    try {
      await apiPatch(`/kviz/api/service/devices/${deviceId}`, {
        serial_number: form.serial_number, model: form.model, supplier: form.supplier,
        purchased_at: form.purchased_at || null, installed_at: form.installed_at || null,
        warranty_until: form.warranty_until || null, notes: form.notes,
        passport_extra: form.passport_extra ?? [],
      });
      toast.success('Сохранено');
      setEditing(false);
      await load();
    } catch (e: any) { toast.error(e?.message || 'Ошибка'); }
    setSaving(false);
  }

  function addExtraField() {
    setForm(f => ({ ...f, passport_extra: [...(f.passport_extra ?? []), { label: '', value: '' }] }));
  }

  function updateExtra(i: number, key: 'label' | 'value', val: string) {
    setForm(f => {
      const ex = [...(f.passport_extra ?? [])];
      ex[i] = { ...ex[i], [key]: val };
      return { ...f, passport_extra: ex };
    });
  }

  function removeExtra(i: number) {
    setForm(f => ({ ...f, passport_extra: (f.passport_extra ?? []).filter((_, j) => j !== i) }));
  }

  async function uploadPassportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingFile(true);
    const compressed = file.type.startsWith('image/') ? await compressImage(file, 'medium') : file;
    const fd = new FormData(); fd.append('file', compressed, file.name);
    const r = await fetch(`/kviz/api/service/devices/${deviceId}/files`, { method: 'POST', credentials: 'include', body: fd });
    if (r.ok) { const d = await r.json(); setPassportFiles(prev => [...prev, d]); toast.success('Файл загружен'); }
    else { toast.error('Ошибка загрузки'); }
    setUploadingFile(false);
    e.target.value = '';
  }

  async function deletePassportFile(id: string) {
    if (!await showConfirm('Удалить файл?')) return;
    const r = await fetch(`/kviz/api/service/files/${id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) { setPassportFiles(prev => prev.filter(f => f.id !== id)); toast.success('Удалено'); }
    else { toast.error('Ошибка'); }
  }

  if (!passport) return <Modal title="Паспорт аппарата" onClose={onClose}><div style={{ padding: 32, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div></Modal>;

  const wd = warrantyDaysLeft(passport.warranty_until);
  const warrantyOk = wd !== null && wd > 30;
  const warrantyWarn = wd !== null && wd >= 0 && wd <= 30;
  const warrantyExp = wd !== null && wd < 0;

  return (
    <Modal title={`Паспорт: ${passport.type_name} ${passport.number}`} onClose={onClose} wide>
      {doneLabelId && <DoneModal labelId={doneLabelId} onDone={() => { setDoneLabelId(null); load(); }} onClose={() => setDoneLabelId(null)} />}
      {unblockLabelId && <UnblockModal labelId={unblockLabelId} onDone={() => { setUnblockLabelId(null); load(); }} onClose={() => setUnblockLabelId(null)} />}
      {showAddWork && <AddWorkModal deviceId={deviceId} onDone={() => { setShowAddWork(false); load(); }} onClose={() => setShowAddWork(false)} />}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

        {/* Active labels */}
        {passport.labels.length > 0 && (
          <div>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8, color: 'var(--text-2)' }}>Метки обслуживания</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {passport.labels.map(l => {
                const burning = labelIsBurning(l);
                const blocking = labelIsBlocking(l);
                return (
                  <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 10, background: blocking ? 'var(--red-10)' : burning ? 'var(--warn-10)' : 'var(--surface-2)', border: `1px solid ${blocking ? 'var(--red)' : burning ? 'var(--warn)' : 'var(--border)'}` }}>
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: l.color, flexShrink: 0 }} />
                    <span style={{ flex: 1, fontSize: 13 }}>{l.type_name}
                      {l.days_total != null && <span style={{ color: 'var(--text-2)', marginLeft: 6 }}>{l.days_elapsed}/{l.days_total} дн.</span>}
                      {blocking && <span style={{ color: 'var(--red)', marginLeft: 8, fontWeight: 600 }}>Блокировка</span>}
                      {burning && !blocking && <span style={{ color: 'var(--warn)', marginLeft: 8 }}>Требует ТО</span>}
                    </span>
                    {canEdit && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <Tip id="service.label.done">
                          <button className="btn-secondary btn-sm" onClick={() => setDoneLabelId(l.id)} style={{ fontSize: 12 }}>Выполнено</button>
                        </Tip>
                        {blocking && (
                          <Tip id="service.label.unblock">
                            <button className="btn-secondary btn-sm" onClick={() => setUnblockLabelId(l.id)} style={{ fontSize: 12 }}>Снять на сутки</button>
                          </Tip>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Passport fields */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-2)' }}>Паспортные данные</span>
            {canEdit && !editing && <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}>Изменить</button>}
            {canEdit && editing && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn-secondary btn-sm" onClick={() => { setEditing(false); setForm(passport); }}>Отмена</button>
                <button className="btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? '…' : 'Сохранить'}</button>
              </div>
            )}
          </div>

          {editing ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(220px,1fr))', gap: 10 }}>
              {(['serial_number', 'model', 'supplier'] as const).map(k => (
                <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  <span style={{ color: 'var(--text-2)' }}>{{ serial_number: 'Серийный номер', model: 'Модель', supplier: 'Поставщик' }[k]}</span>
                  <input value={(form as any)[k] ?? ''} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
                    style={{ padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                </label>
              ))}
              {(['purchased_at', 'installed_at', 'warranty_until'] as const).map(k => (
                <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  <span style={{ color: 'var(--text-2)' }}>{{ purchased_at: 'Дата покупки', installed_at: 'Дата установки', warranty_until: 'Гарантия до' }[k]}</span>
                  <input type="date" value={(form as any)[k] ? String((form as any)[k]).slice(0, 10) : ''} onChange={e => setForm(f => ({ ...f, [k]: e.target.value || null }))}
                    style={{ padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                </label>
              ))}
              <label style={{ gridColumn: '1/-1', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                <span style={{ color: 'var(--text-2)' }}>Заметки</span>
                <textarea value={form.notes ?? ''} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={2}
                  style={{ padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, resize: 'vertical', background: 'var(--input-bg)', color: 'var(--text)' }} />
              </label>
              {/* Extra fields */}
              {(form.passport_extra ?? []).map((ef, i) => (
                <div key={i} style={{ gridColumn: '1/-1', display: 'grid', gridTemplateColumns: '1fr 2fr auto', gap: 6, alignItems: 'center' }}>
                  <input placeholder="Поле" value={ef.label} maxLength={60} onChange={e => updateExtra(i, 'label', e.target.value)}
                    style={{ padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                  <input placeholder="Значение" value={ef.value} maxLength={500} onChange={e => updateExtra(i, 'value', e.target.value)}
                    style={{ padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                  <button onClick={() => removeExtra(i)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18, padding: '0 4px' }}>✕</button>
                </div>
              ))}
              {(form.passport_extra ?? []).length < 30 && (
                <Tip id="service.passport.field">
                  <button className="btn-secondary btn-sm" onClick={addExtraField} style={{ gridColumn: '1/-1' }}>+ поле</button>
                </Tip>
              )}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(200px,1fr))', gap: '6px 16px' }}>
              {[
                ['Серийный номер', passport.serial_number],
                ['Модель', passport.model],
                ['Поставщик', passport.supplier],
                ['Куплено', fmtDate(passport.purchased_at)],
                ['Установлено', fmtDate(passport.installed_at)],
                ['Гарантия до', passport.warranty_until ? (
                  <span style={{ color: warrantyExp ? 'var(--red)' : warrantyWarn ? 'var(--warn)' : 'inherit' }}>
                    {fmtDate(passport.warranty_until)}{wd !== null ? ` (${wd > 0 ? `ещё ${wd} дн.` : 'истекла'})` : ''}
                  </span>
                ) : '—'],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <div style={{ fontSize: 11, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: .5, marginBottom: 2 }}>{label}</div>
                  <div style={{ fontSize: 14 }}>{value || '—'}</div>
                </div>
              ))}
              {passport.notes && (
                <div style={{ gridColumn: '1/-1' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: .5, marginBottom: 2 }}>Заметки</div>
                  <div style={{ fontSize: 14, whiteSpace: 'pre-wrap' }}>{passport.notes}</div>
                </div>
              )}
              {(passport.passport_extra ?? []).map((ef, i) => (
                <div key={i}>
                  <div style={{ fontSize: 11, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: .5, marginBottom: 2 }}>{ef.label}</div>
                  <div style={{ fontSize: 14 }}>{ef.value || '—'}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Passport files */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-2)' }}>Файлы паспорта</span>
            {canEdit && (
              <>
                <input ref={fileRef} type="file" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" style={{ display: 'none' }} onChange={uploadPassportFile} />
                <button className="btn-secondary btn-sm" onClick={() => fileRef.current?.click()} disabled={uploadingFile}>
                  {uploadingFile ? 'Загрузка…' : '+ Файл'}
                </button>
              </>
            )}
          </div>
          {passportFiles.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Нет файлов</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {passportFiles.map(f => (
                <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--surface-2)', borderRadius: 8, padding: '5px 10px', fontSize: 13 }}>
                  <a href={f.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)', textDecoration: 'none' }}>{f.name}</a>
                  {canEdit && (
                    <button onClick={() => deletePassportFile(f.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14 }}>✕</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Per-device label settings */}
        <LabelSettingsBlock deviceId={deviceId} canEdit={canEdit} />

        {/* Service log */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-2)' }}>Журнал обслуживания</span>
            {canEdit && (
              <Tip id="service.log.add">
                <button className="btn-secondary btn-sm" onClick={() => setShowAddWork(true)}>+ Добавить работу</button>
              </Tip>
            )}
          </div>
          {logLoading ? (
            <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Загрузка…</div>
          ) : log.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Журнал пуст</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {log.map(e => (
                <div key={e.id} style={{ padding: '10px 14px', borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: e.note || e.files.length ? 6 : 0 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--primary)' }}>{KIND_LABEL[e.kind] ?? e.kind}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{e.actor} · {fmtDateTime(e.created_at)}</span>
                    {e.sessions_count != null && e.sessions_count > 0 && (
                      <span style={{ fontSize: 11, color: 'var(--text-2)', marginLeft: 'auto' }}>{e.sessions_count} сессий</span>
                    )}
                  </div>
                  {e.note && <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{e.note}</div>}
                  {e.files.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                      {e.files.map(f => (
                        <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer"
                          style={{ fontSize: 12, color: 'var(--primary)', background: 'var(--surface-3)', borderRadius: 6, padding: '2px 8px', textDecoration: 'none' }}>
                          {f.name}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ── Report Tab ────────────────────────────────────────────────────────────────

function ReportTab({ devices }: { devices: Device[] }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      if (deviceId) params.set('device_id', deviceId);
      const data = await apiGet<ReportRow[]>(`/kviz/api/service/report?${params}`);
      setRows(Array.isArray(data) ? data : []);
    } catch (e: any) { toast.error(e?.message || 'Ошибка'); }
    setLoading(false);
  }

  useEffect(() => { load(); }, []); // eslint-disable-line

  function downloadXlsx() {
    const params = new URLSearchParams({ format: 'xlsx' });
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (deviceId) params.set('device_id', deviceId);
    window.location.href = `/kviz/api/service/report?${params}`;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Filters */}
      <Card>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', padding: '4px 0' }}>
          <Tip id="service.report">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              <span style={{ color: 'var(--text-2)', fontSize: 11 }}>С</span>
              <input type="date" value={from} onChange={e => setFrom(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
            </label>
          </Tip>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)', fontSize: 11 }}>По</span>
            <input type="date" value={to} onChange={e => setTo(e.target.value)}
              style={{ padding: '6px 8px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)', fontSize: 11 }}>Аппарат</span>
            <select value={deviceId} onChange={e => setDeviceId(e.target.value)}
              style={{ padding: '6px 8px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }}>
              <option value="">Все</option>
              {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <button className="btn-primary" onClick={load} disabled={loading} style={{ alignSelf: 'flex-end' }}>
            {loading ? '…' : 'Показать'}
          </button>
          <button className="btn-secondary" onClick={downloadXlsx} style={{ alignSelf: 'flex-end' }}>xlsx</button>
        </div>
      </Card>
      {/* Table */}
      {rows.length === 0 && !loading && (
        <Card><div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Нет данных за период</div></Card>
      )}
      {rows.map(r => (
        <Card key={r.id}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 100, fontSize: 12, color: 'var(--text-2)' }}>{fmtDateTime(r.done_at)}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>{r.device_name}</span>
                {r.label_color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: r.label_color, flexShrink: 0 }} />}
                {r.label_name && <span style={{ fontSize: 12 }}>{r.label_name}</span>}
                <span style={{ fontSize: 11, color: 'var(--text-2)', marginLeft: 4 }}>{KIND_LABEL[r.kind] ?? r.kind}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                {r.done_by_name}
                {r.hours_from_burning != null && <span style={{ marginLeft: 8 }}>{r.hours_from_burning} ч. от загорания</span>}
                {r.sessions_count != null && r.sessions_count > 0 && <span style={{ marginLeft: 8 }}>{r.sessions_count} сеансов</span>}
              </div>
              {r.comment && <div style={{ fontSize: 12, marginTop: 2, whiteSpace: 'pre-wrap' }}>{r.comment}</div>}
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

// ── Log Tab ────────────────────────────────────────────────────────────────────

function LogTab({ devices }: { devices: Device[] }) {
  const [from, setFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<ReportRow[]>(`/kviz/api/service/report?from=${from}`);
      setRows(Array.isArray(data) ? data : []);
    } catch { /* ignore */ }
    setLoading(false);
  }, [from]);
  useEffect(() => { load(); }, [load]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <label style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ color: 'var(--text-2)' }}>С</span>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            style={{ padding: '5px 8px', borderRadius: 8, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
        </label>
        {loading && <span style={{ fontSize: 13, color: 'var(--text-2)' }}>Загрузка…</span>}
      </div>
      {rows.length === 0 && !loading && (
        <Card><div style={{ padding: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Журнал пуст</div></Card>
      )}
      {rows.map(r => (
        <Card key={r.id}>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 90, fontSize: 12, color: 'var(--text-2)', flexShrink: 0 }}>{fmtDateTime(r.done_at)}</div>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 2, alignItems: 'center' }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>{r.device_name}</span>
                {r.label_color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: r.label_color }} />}
                {r.label_name && <span style={{ fontSize: 12 }}>{r.label_name}</span>}
                <span style={{ fontSize: 11, color: 'var(--text-2)', background: 'var(--surface-2)', borderRadius: 5, padding: '1px 6px' }}>{KIND_LABEL[r.kind] ?? r.kind}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{r.done_by_name}{r.sessions_count != null && r.sessions_count > 0 ? ` · ${r.sessions_count} сеансов` : ''}</div>
              {r.comment && <div style={{ fontSize: 12, marginTop: 2 }}>{r.comment}</div>}
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

type Section = 'devices' | 'report' | 'log';

export default function ServicePage() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [sql189, setSql189] = useState<boolean | null>(null);
  const [section, setSection] = useState<Section>('devices');
  const [passportDeviceId, setPassportDeviceId] = useState<string | null>(null);
  const [doneLabelId, setDoneLabelId] = useState<string | null>(null);
  const [unblockLabelId, setUnblockLabelId] = useState<string | null>(null);

  const canEdit = !!(window as any).SW_ACCESS?.['service.passport']?.edit?.scope !== undefined
    ? (window as any).SW_ACCESS?.['service.passport']?.edit?.scope !== 'none'
    : !!(window as any).SW_PERMS;
  const canLabels = !!(window as any).SW_ACCESS?.['service.labels']?.edit?.scope !== undefined
    ? (window as any).SW_ACCESS?.['service.labels']?.edit?.scope !== 'none'
    : !!(window as any).SW_PERMS;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<Device[]>('/kviz/api/service/devices');
      setDevices(Array.isArray(data) ? data : []);
      setSql189(true);
    } catch (e: any) {
      if (String(e?.message).includes('503') || String(e?.message).includes('SQL')) setSql189(false);
      else setSql189(true);
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);
  useLive(['service'], load);

  if (loading) return <PageFrame tone="open"><div style={{ padding: 32, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div></PageFrame>;

  if (sql189 === false) {
    return (
      <PageFrame tone="open">
        <div style={{ padding: 32, textAlign: 'center' }}>
          <div style={{ fontSize: 15, color: 'var(--text-2)', marginBottom: 8 }}>Выполните SQL-189 для активации паспорта аппаратов</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>SQL-188 должен быть выполнен ранее</div>
        </div>
      </PageFrame>
    );
  }

  // Sort devices: blocked first, then burning, then rest
  const sortedDevices = [...devices].sort((a, b) => {
    const aBlocked = !!a.blocked_at ? 2 : 0;
    const aBurning = a.labels.some(l => labelIsBurning(l)) ? 1 : 0;
    const bBlocked = !!b.blocked_at ? 2 : 0;
    const bBurning = b.labels.some(l => labelIsBurning(l)) ? 1 : 0;
    return (bBlocked + bBurning) - (aBlocked + aBurning);
  });

  return (
    <PageFrame tone="open">
      {doneLabelId && <DoneModal labelId={doneLabelId} onDone={() => { setDoneLabelId(null); load(); }} onClose={() => setDoneLabelId(null)} />}
      {unblockLabelId && <UnblockModal labelId={unblockLabelId} onDone={() => { setUnblockLabelId(null); load(); }} onClose={() => setUnblockLabelId(null)} />}
      {passportDeviceId && <PassportModal deviceId={passportDeviceId} canEdit={canEdit || canLabels} onClose={() => setPassportDeviceId(null)} />}

      {/* Header */}
      <div style={{ padding: '14px 16px 0', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ fontWeight: 800, fontSize: 25, margin: 0, color: 'var(--on-app,var(--text))' }}>Сервис</h1>
        <div style={{ display: 'inline-flex', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 11, padding: 3, gap: 2 }}>
          {([['devices', 'Аппараты'], ['report', 'Отчёт'], ['log', 'Журнал']] as [Section, string][]).map(([s, label]) => (
            <button key={s} onClick={() => setSection(s)}
              style={{ background: section === s ? 'var(--seg-on-bg)' : 'transparent', color: section === s ? 'var(--seg-on-text)' : 'var(--text-2)', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: section === s ? 700 : 600, fontSize: 13, height: 32, padding: '0 14px', borderRadius: 9, whiteSpace: 'nowrap' as const }}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>

        {section === 'devices' && (
          <>
            {sortedDevices.length === 0 ? (
              <Card><div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Нет аппаратов</div></Card>
            ) : (
              sortedDevices.map(d => {
                const anyBurning = d.labels.some(l => labelIsBurning(l));
                const burningLabels = d.labels.filter(l => labelIsBurning(l));
                return (
                  <Card key={d.id}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: burningLabels.length ? 6 : 0, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: 15 }}>{d.name}</span>
                          {d.blocked_at && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--red)', background: 'var(--red-10)', borderRadius: 6, padding: '2px 7px' }}>Заблокирован</span>}
                          {anyBurning && !d.blocked_at && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--warn)', background: 'var(--warn-10)', borderRadius: 6, padding: '2px 7px' }}>ТО</span>}
                          <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{d.status === 'working' ? 'Работает' : d.status === 'repair' ? 'Ремонт' : d.status === 'broken' ? 'Сломан' : d.status}</span>
                        </div>
                        {burningLabels.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {burningLabels.map(l => {
                              const isBlocking = labelIsBlocking(l);
                              return (
                                <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: l.color, flexShrink: 0 }} />
                                  <span style={{ flex: 1 }}>{l.type_name}
                                    {l.days_total != null && <span style={{ color: 'var(--text-2)', marginLeft: 4 }}>{l.days_elapsed}/{l.days_total} дн.</span>}
                                    {isBlocking && <span style={{ color: 'var(--red)', marginLeft: 6, fontWeight: 600 }}>→ блокировка</span>}
                                  </span>
                                  {(canEdit || canLabels) && (
                                    <div style={{ display: 'flex', gap: 5 }}>
                                      <Tip id="service.label.done">
                                        <button className="btn-secondary btn-sm" onClick={() => setDoneLabelId(l.id)} style={{ fontSize: 12 }}>Выполнено</button>
                                      </Tip>
                                      {isBlocking && (
                                        <Tip id="service.label.unblock">
                                          <button className="btn-secondary btn-sm" onClick={() => setUnblockLabelId(l.id)} style={{ fontSize: 12 }}>↑ Сутки</button>
                                        </Tip>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {!anyBurning && d.labels.length > 0 && (
                          <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                            {d.labels.map(l => (
                              <span key={l.id} title={l.type_name} style={{ width: 8, height: 8, borderRadius: '50%', background: l.color, display: 'inline-block' }} />
                            ))}
                          </div>
                        )}
                      </div>
                      <Tip id="service.passport.print">
                        <button className="btn-secondary btn-sm" onClick={() => setPassportDeviceId(d.id)} style={{ flexShrink: 0 }}>Паспорт</button>
                      </Tip>
                    </div>
                  </Card>
                );
              })
            )}
          </>
        )}

        {section === 'report' && <ReportTab devices={devices} />}
        {section === 'log' && <LogTab devices={devices} />}

      </div>
    </PageFrame>
  );
}
