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
  emoji: string | null;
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
  photo_url: string | null;
  photo_path: string | null;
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

function labelDueText(l: DeviceLabel): string {
  if (l.sessions_total != null) {
    const left = l.sessions_total - (l.days_elapsed ?? 0);
    if (left <= 0) return 'просрочено';
    return `осталось ${left} сеансов`;
  }
  if (l.days_total != null) {
    const left = l.days_total - (l.days_elapsed ?? 0);
    if (left < 0) return `просрочено на ${Math.abs(left)} дн.`;
    if (left === 0) return 'сегодня';
    return `через ${left} дн.`;
  }
  return '';
}

// ── DeviceLabelBadge ──────────────────────────────────────────────────────────

function DeviceLabelBadge({ label, size = 'sm' }: { label: DeviceLabel; size?: 'sm' | 'md' }) {
  const burning = labelIsBurning(label);
  const blocking = labelIsBlocking(label);
  const bg = blocking ? 'var(--danger-soft)' : burning ? 'var(--warning-soft)' : 'var(--surface-2)';
  const border = blocking ? 'var(--danger)' : burning ? 'var(--warning)' : 'var(--border)';
  const textColor = blocking ? 'var(--danger)' : burning ? 'var(--warning)' : 'var(--text)';
  const p = size === 'md' ? '4px 10px' : '2px 7px';
  const fs = size === 'md' ? 13 : 12;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: bg, border: `1px solid ${border}`, borderRadius: 8, padding: p, fontSize: fs, color: textColor, whiteSpace: 'nowrap' }}>
      {label.emoji
        ? <span style={{ lineHeight: 1 }}>{label.emoji}</span>
        : <span style={{ width: 8, height: 8, borderRadius: '50%', background: label.color, flexShrink: 0, display: 'inline-block' }} />}
      {label.type_name}
    </span>
  );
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
            <button className="ui-btn ui-btn-secondary" onClick={() => fileRef.current?.click()} style={{ fontSize: 13 }}>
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
          <button className="ui-btn ui-btn-secondary" onClick={onClose} disabled={loading}>Отмена</button>
          <button className="ui-btn ui-btn-primary" onClick={submit} disabled={loading}>{loading ? 'Сохранение…' : 'Выполнено'}</button>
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
          <button className="ui-btn ui-btn-secondary" onClick={onClose} disabled={loading}>Отмена</button>
          <button className="ui-btn ui-btn-primary" onClick={submit} disabled={loading}>{loading ? '…' : 'Снять'}</button>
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
          <button className="ui-btn ui-btn-secondary" onClick={onClose} disabled={loading}>Отмена</button>
          <button className="ui-btn ui-btn-primary" onClick={submit} disabled={loading}>{loading ? '…' : 'Добавить'}</button>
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

// ── Passport Modal (device detail — 5 tabs) ───────────────────────────────────

type PassportTab = 'passport' | 'labels' | 'log' | 'sessions' | 'files';

function PassportModal({ deviceId, canEdit, onClose, initialTab = 'passport' }: {
  deviceId: string; canEdit: boolean; onClose: () => void; initialTab?: PassportTab;
}) {
  const [tab, setTab] = useState<PassportTab>(initialTab);
  const [passport, setPassport] = useState<DevicePassport | null>(null);
  const [passportLoading, setPassportLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<DevicePassport>>({});
  const [saving, setSaving] = useState(false);
  const [photoRef] = useState(() => ({ current: null as HTMLInputElement | null }));
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [showAddWork, setShowAddWork] = useState(false);
  const [doneLabelId, setDoneLabelId] = useState<string | null>(null);
  const [unblockLabelId, setUnblockLabelId] = useState<string | null>(null);
  const [sessionsData, setSessionsData] = useState<{ total: number; days: { date: string; count: number }[] } | null>(null);
  const [sessionsDays, setSessionsDays] = useState<7 | 30 | 90>(30);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const sessionsGenRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [passportFiles, setPassportFiles] = useState<{ id: string; name: string; url: string; mime: string }[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);

  const loadPassport = useCallback(async () => {
    setPassportLoading(true);
    try {
      const pd = await apiGet(`/kviz/api/service/devices/${deviceId}`);
      setPassport(pd as DevicePassport);
      setForm(pd as DevicePassport);
    } catch (e: any) { toast.error(e?.message || 'Ошибка загрузки'); }
    setPassportLoading(false);
  }, [deviceId]);

  const loadLog = useCallback(async () => {
    setLogLoading(true);
    try {
      const ld = await apiGet(`/kviz/api/service/devices/${deviceId}/log`);
      setLog(Array.isArray(ld) ? ld as LogEntry[] : []);
    } catch { /* show empty */ }
    setLogLoading(false);
  }, [deviceId]);

  const loadSessions = useCallback(async (days: number) => {
    const gen = ++sessionsGenRef.current;
    setSessionsLoading(true);
    try {
      const sd = await apiGet<{ total: number; days: { date: string; count: number }[] }>(`/kviz/api/service/devices/${deviceId}/sessions?days=${days}`);
      if (sessionsGenRef.current !== gen) return;
      setSessionsData(sd);
    } catch { if (sessionsGenRef.current === gen) setSessionsData(null); }
    if (sessionsGenRef.current === gen) setSessionsLoading(false);
  }, [deviceId]);

  const loadFiles = useCallback(async () => {
    setFilesLoading(true);
    try {
      const fd = await apiGet(`/kviz/api/service/devices/${deviceId}/files`);
      setPassportFiles(Array.isArray(fd) ? fd as any[] : []);
    } catch { /* show empty */ }
    setFilesLoading(false);
  }, [deviceId]);

  useEffect(() => { loadPassport(); }, [loadPassport]);
  useEffect(() => { if (tab === 'log') loadLog(); }, [tab, loadLog]);
  useEffect(() => { if (tab === 'sessions') loadSessions(sessionsDays); }, [tab, sessionsDays, loadSessions]);
  useEffect(() => { if (tab === 'files') loadFiles(); }, [tab, loadFiles]);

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
      await loadPassport();
    } catch (e: any) { toast.error(e?.message || 'Ошибка'); }
    setSaving(false);
  }

  function addExtraField() {
    setForm(f => ({ ...f, passport_extra: [...(f.passport_extra ?? []), { label: '', value: '' }] }));
  }
  function updateExtra(i: number, key: 'label' | 'value', val: string) {
    setForm(f => { const ex = [...(f.passport_extra ?? [])]; ex[i] = { ...ex[i], [key]: val }; return { ...f, passport_extra: ex }; });
  }
  function removeExtra(i: number) {
    setForm(f => ({ ...f, passport_extra: (f.passport_extra ?? []).filter((_, j) => j !== i) }));
  }

  async function uploadPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    setUploadingPhoto(true);
    const compressed = await compressImage(file, 'photo');
    const fd = new FormData(); fd.append('photo', compressed, file.name);
    const r = await fetch(`/kviz/api/service/devices/${deviceId}/photo`, { method: 'POST', credentials: 'include', body: fd });
    if (r.ok) { toast.success('Фото обновлено'); await loadPassport(); }
    else { toast.error('Ошибка загрузки фото'); }
    setUploadingPhoto(false);
    e.target.value = '';
  }

  async function removePhoto() {
    if (!await showConfirm('Убрать фото аппарата?')) return;
    const r = await fetch(`/kviz/api/service/devices/${deviceId}/photo`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) { toast.success('Фото убрано'); await loadPassport(); }
    else { toast.error('Ошибка'); }
  }

  async function uploadPassportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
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

  const TABS: { key: PassportTab; label: string }[] = [
    { key: 'passport', label: 'Паспорт' },
    { key: 'labels', label: 'Метки и сроки' },
    { key: 'log', label: 'Журнал работ' },
    { key: 'sessions', label: 'Сеансы' },
    { key: 'files', label: 'Файлы' },
  ];

  const title = passport ? `${passport.type_name} №${passport.number}` : 'Аппарат';

  return (
    <Modal title={title} onClose={onClose} wide>
      {doneLabelId && <DoneModal labelId={doneLabelId} onDone={() => { setDoneLabelId(null); loadPassport(); }} onClose={() => setDoneLabelId(null)} />}
      {unblockLabelId && <UnblockModal labelId={unblockLabelId} onDone={() => { setUnblockLabelId(null); loadPassport(); }} onClose={() => setUnblockLabelId(null)} />}
      {showAddWork && <AddWorkModal deviceId={deviceId} onDone={() => { setShowAddWork(false); loadLog(); }} onClose={() => setShowAddWork(false)} />}

      {/* Header: photo + title + status + burning labels */}
      {passport && (
        <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', padding: '0 0 12px', borderBottom: '1px solid var(--border)', marginBottom: 12 }}>
          {/* Photo */}
          <div style={{ position: 'relative', flexShrink: 0 }}>
            {passport.photo_url
              ? <img src={passport.photo_url} alt="" style={{ width: 72, height: 72, borderRadius: 10, objectFit: 'cover', border: '1px solid var(--border)' }} />
              : <div style={{ width: 72, height: 72, borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, color: 'var(--text-3)' }}>⚙️</div>}
            {canEdit && (
              <div style={{ position: 'absolute', bottom: 0, right: 0, display: 'flex', gap: 2 }}>
                <button onClick={() => document.getElementById(`photo-input-${deviceId}`)?.click()} disabled={uploadingPhoto}
                  style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: '0 0 10px 0', cursor: 'pointer', fontSize: 11, padding: '2px 5px' }} title="Загрузить фото">
                  {uploadingPhoto ? '…' : '📷'}
                </button>
                <input id={`photo-input-${deviceId}`} type="file" accept="image/*" style={{ display: 'none' }} onChange={uploadPhoto} />
              </div>
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 700, fontSize: 17 }}>{passport.type_name} №{passport.number}</span>
              {passport.blocked_at && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--danger)', background: 'var(--danger-soft)', borderRadius: 6, padding: '2px 7px' }}>Заблокирован</span>}
              {passport.status === 'repair' && <span style={{ fontSize: 11, color: 'var(--warning)', background: 'var(--warning-soft)', borderRadius: 6, padding: '2px 7px' }}>Ремонт</span>}
              {canEdit && passport.photo_url && (
                <button onClick={removePhoto} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: 'var(--text-3)' }} title="Убрать фото">✕ фото</button>
              )}
            </div>
            {passport.model && <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 2 }}>{passport.model}</div>}
            {passport.labels.filter(l => labelIsBurning(l)).length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                {passport.labels.filter(l => labelIsBurning(l)).map(l => <DeviceLabelBadge key={l.id} label={l} />)}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 2, borderBottom: '1px solid var(--border)', marginBottom: 16, overflowX: 'auto' }}>
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            style={{ padding: '8px 14px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: tab === t.key ? 700 : 500,
              color: tab === t.key ? 'var(--primary)' : 'var(--text-2)', borderBottom: tab === t.key ? '2px solid var(--primary)' : '2px solid transparent',
              whiteSpace: 'nowrap', marginBottom: -1 }}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Loading state */}
      {passportLoading && tab === 'passport' && <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div>}

      {/* ── Tab: Паспорт ── */}
      {!passportLoading && tab === 'passport' && passport && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-2)' }}>Паспортные данные</span>
            {canEdit && !editing && <button className="ui-btn ui-btn-secondary" onClick={() => setEditing(true)}>Изменить</button>}
            {canEdit && editing && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="ui-btn ui-btn-secondary" onClick={() => { setEditing(false); setForm(passport); }}>Отмена</button>
                <button className="ui-btn ui-btn-primary" onClick={save} disabled={saving}>{saving ? '…' : 'Сохранить'}</button>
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
                  <button className="ui-btn ui-btn-secondary" onClick={addExtraField} style={{ gridColumn: '1/-1' }}>+ поле</button>
                </Tip>
              )}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(200px,1fr))', gap: '6px 16px' }}>
              {(() => {
                const wd = warrantyDaysLeft(passport.warranty_until);
                const warrantyExp = wd !== null && wd < 0;
                const warrantyWarn = wd !== null && wd >= 0 && wd <= 30;
                return [
                  ['Серийный номер', passport.serial_number],
                  ['Модель', passport.model],
                  ['Поставщик', passport.supplier],
                  ['Куплено', fmtDate(passport.purchased_at)],
                  ['Установлено', fmtDate(passport.installed_at)],
                  ['Гарантия до', passport.warranty_until ? (
                    <span style={{ color: warrantyExp ? 'var(--danger)' : warrantyWarn ? 'var(--warning)' : 'inherit' }}>
                      {fmtDate(passport.warranty_until)}{wd !== null ? ` (${wd > 0 ? `ещё ${wd} дн.` : 'истекла'})` : ''}
                    </span>
                  ) : '—'],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <div style={{ fontSize: 11, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: .5, marginBottom: 2 }}>{label}</div>
                    <div style={{ fontSize: 14 }}>{value || '—'}</div>
                  </div>
                ));
              })()}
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
      )}

      {/* ── Tab: Метки и сроки ── */}
      {tab === 'labels' && passport && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {passport.labels.length === 0
            ? <div style={{ fontSize: 13, color: 'var(--text-2)', padding: 16, textAlign: 'center' }}>Нет активных меток</div>
            : passport.labels.map(l => {
                const burning = labelIsBurning(l);
                const blocking = labelIsBlocking(l);
                const dueText = labelDueText(l);
                const pct = l.days_total ? Math.min(100, Math.round(l.days_elapsed / l.days_total * 100)) : null;
                return (
                  <div key={l.id} style={{ padding: '10px 14px', borderRadius: 10, background: blocking ? 'var(--danger-soft)' : burning ? 'var(--warning-soft)' : 'var(--surface-2)', border: `1px solid ${blocking ? 'var(--danger)' : burning ? 'var(--warning)' : 'var(--border)'}` }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <DeviceLabelBadge label={l} size="md" />
                      <span style={{ flex: 1, fontSize: 13, color: blocking ? 'var(--danger)' : burning ? 'var(--warning)' : 'var(--text-2)' }}>{dueText}</span>
                      {canEdit && (
                        <div style={{ display: 'flex', gap: 5 }}>
                          <Tip id="service.label.done">
                            <button className="ui-btn ui-btn-secondary" onClick={() => setDoneLabelId(l.id)} style={{ fontSize: 12, padding: '4px 10px' }}>Выполнено</button>
                          </Tip>
                          {blocking && (
                            <Tip id="service.label.unblock">
                              <button className="ui-btn ui-btn-secondary" onClick={() => setUnblockLabelId(l.id)} style={{ fontSize: 12, padding: '4px 10px' }}>Снять на сутки</button>
                            </Tip>
                          )}
                        </div>
                      )}
                    </div>
                    {pct !== null && (
                      <div style={{ marginTop: 8, height: 4, borderRadius: 4, background: 'var(--border)', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${pct}%`, background: blocking ? 'var(--danger)' : burning ? 'var(--warning)' : 'var(--primary)', borderRadius: 4 }} />
                      </div>
                    )}
                    {l.counted_from && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>С {fmtDate(l.counted_from)}</div>}
                  </div>
                );
              })}
          <LabelSettingsBlock deviceId={deviceId} canEdit={canEdit} />
        </div>
      )}

      {/* ── Tab: Журнал работ ── */}
      {tab === 'log' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            {canEdit && (
              <Tip id="service.log.add">
                <button className="ui-btn ui-btn-secondary" onClick={() => setShowAddWork(true)}>+ Работа</button>
              </Tip>
            )}
          </div>
          {logLoading ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div>
            : log.length === 0 ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Журнал пуст</div>
            : log.map(e => (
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

      {/* ── Tab: Сеансы ── */}
      {tab === 'sessions' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Итого: {sessionsData?.total ?? '—'}</span>
            <div style={{ display: 'inline-flex', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 10, padding: 2, gap: 2 }}>
              {([7, 30, 90] as const).map(d => (
                <button key={d} onClick={() => setSessionsDays(d)}
                  style={{ background: sessionsDays === d ? 'var(--seg-on-bg)' : 'transparent', color: sessionsDays === d ? 'var(--seg-on-text)' : 'var(--text-2)', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600, fontSize: 12, height: 28, padding: '0 10px', borderRadius: 8 }}>
                  {d} дн.
                </button>
              ))}
            </div>
          </div>
          {sessionsLoading ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div>
            : !sessionsData
              ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--danger)', fontSize: 14 }}>Ошибка загрузки</div>
            : sessionsData.total === 0
              ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Нет сеансов за {sessionsDays} дней</div>
              : (
                <>
                  {/* Bar chart */}
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 80, overflowX: 'auto', paddingBottom: 4 }}>
                    {(() => {
                      const max = Math.max(...sessionsData.days.map(d => d.count), 1);
                      return sessionsData.days.map(d => (
                        <div key={d.date} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: '0 0 auto', minWidth: 20 }} title={`${d.date}: ${d.count}`}>
                          <div style={{ width: 14, background: 'var(--primary)', borderRadius: '3px 3px 0 0', height: `${Math.round(d.count / max * 70)}px` }} />
                          <div style={{ fontSize: 9, color: 'var(--text-3)', marginTop: 2, transform: 'rotate(-45deg)', transformOrigin: 'top left', whiteSpace: 'nowrap' }}>
                            {d.date.slice(5)}
                          </div>
                        </div>
                      ));
                    })()}
                  </div>
                  {/* Table */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {sessionsData.days.slice().reverse().map(d => (
                      <div key={d.date} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 8px', borderRadius: 6, fontSize: 13 }}>
                        <span style={{ color: 'var(--text-2)', minWidth: 80 }}>{fmtDate(d.date + 'T00:00:00')}</span>
                        <span style={{ fontWeight: 600 }}>{d.count}</span>
                        <div style={{ flex: 1, height: 6, background: 'var(--border)', borderRadius: 4 }}>
                          <div style={{ height: '100%', width: `${Math.round(d.count / Math.max(...sessionsData.days.map(x => x.count), 1) * 100)}%`, background: 'var(--primary)', borderRadius: 4 }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
        </div>
      )}

      {/* ── Tab: Файлы ── */}
      {tab === 'files' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            {canEdit && (
              <>
                <input ref={fileRef} type="file" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" style={{ display: 'none' }} onChange={uploadPassportFile} />
                <button className="ui-btn ui-btn-secondary" onClick={() => fileRef.current?.click()} disabled={uploadingFile}>
                  {uploadingFile ? 'Загрузка…' : '+ Файл'}
                </button>
              </>
            )}
          </div>
          {filesLoading ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div>
            : passportFiles.length === 0
              ? <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Нет файлов</div>
              : (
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
      )}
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
          <button className="ui-btn ui-btn-primary" onClick={load} disabled={loading} style={{ alignSelf: 'flex-end' }}>
            {loading ? '…' : 'Показать'}
          </button>
          <button className="ui-btn ui-btn-secondary" onClick={downloadXlsx} style={{ alignSelf: 'flex-end' }}>xlsx</button>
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

// ── Rules Tab ─────────────────────────────────────────────────────────────────

interface LabelTypeRule {
  id: string;
  name: string;
  color: string;
  emoji: string | null;
  device_types: string[];
  by_days: number | null;
  by_sessions: number | null;
  block_after_hours: number;
  sort: number;
  is_active: boolean;
}

interface DeviceType { code: string; name: string; }
interface DeviceOverride { device_id: string; is_enabled: boolean; by_days: number | null; by_sessions: number | null; block_after_hours: number | null; type_code: string; number: string; }

function RuleTypeRow({ type, deviceTypes, canEdit }: { type: LabelTypeRule; deviceTypes: DeviceType[]; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [byDays, setByDays] = useState<string>(type.by_days != null ? String(type.by_days) : '');
  const [bySessions, setBySessions] = useState<string>(type.by_sessions != null ? String(type.by_sessions) : '');
  const [blockHours, setBlockHours] = useState<string>(String(type.block_after_hours ?? 24));
  const [selTypes, setSelTypes] = useState<string[]>(type.device_types ?? []);
  const [impact, setImpact] = useState<{ current_overdue: number; after_overdue: number | null; would_block_now: number } | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [overrides, setOverrides] = useState<DeviceOverride[] | null>(null);
  const [overridesOpen, setOverridesOpen] = useState(false);
  const [overridesLoading, setOverridesLoading] = useState(false);
  const impactTimer = useRef<ReturnType<typeof setTimeout>>(null as any);

  function resetForm() {
    setByDays(type.by_days != null ? String(type.by_days) : '');
    setBySessions(type.by_sessions != null ? String(type.by_sessions) : '');
    setBlockHours(String(type.block_after_hours ?? 24));
    setSelTypes(type.device_types ?? []);
    setImpact(null);
  }

  useEffect(() => {
    if (!editing) return;
    clearTimeout(impactTimer.current);
    impactTimer.current = setTimeout(async () => {
      setImpactLoading(true);
      try {
        const params = new URLSearchParams();
        if (byDays !== '') params.set('by_days', byDays);
        if (bySessions !== '') params.set('by_sessions', bySessions);
        params.set('block_after_hours', blockHours || '24');
        const data = await apiGet<any>(`/kviz/api/service/label-types/${type.id}/impact?${params}`);
        setImpact(data);
      } catch { /* ignore */ }
      setImpactLoading(false);
    }, 400);
    return () => clearTimeout(impactTimer.current);
  }, [editing, byDays, bySessions, blockHours, type.id]);

  async function save() {
    if (impact && impact.would_block_now > 0) {
      const ok = await showConfirm({ title: 'Правило заблокирует аппараты', message: `После сохранения ${impact.would_block_now} аппарат(ов) будет немедленно заблокировано. Продолжить?`, confirmText: 'Сохранить', danger: true });
      if (!ok) return;
    }
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        device_types: selTypes,
        block_after_hours: blockHours !== '' ? Number(blockHours) : 24,
      };
      if (byDays !== '') body.by_days = Number(byDays); else body.by_days = null;
      if (bySessions !== '') body.by_sessions = Number(bySessions); else body.by_sessions = null;
      await apiPatch(`/kviz/api/service/label-types/${type.id}/rules`, body);
      toast.success('Правило сохранено');
      setEditing(false);
    } catch (e: any) { toast.error(e?.message || 'Ошибка'); }
    setSaving(false);
  }

  async function loadOverrides() {
    if (overrides !== null) { setOverridesOpen(o => !o); return; }
    setOverridesLoading(true);
    setOverridesOpen(true);
    try {
      const data = await apiGet<DeviceOverride[]>(`/kviz/api/service/label-types/${type.id}/device-overrides`);
      setOverrides(Array.isArray(data) ? data : []);
    } catch { setOverrides([]); }
    setOverridesLoading(false);
  }

  function toggleType(code: string) {
    setSelTypes(prev => prev.includes(code) ? prev.filter(c => c !== code) : [...prev, code]);
  }

  const rulesText = [
    type.by_days != null ? `каждые ${type.by_days} дн.` : null,
    type.by_sessions != null ? `каждые ${type.by_sessions} сеансов` : null,
    `блок через ${type.block_after_hours ?? 24} ч.`,
  ].filter(Boolean).join(' · ');

  return (
    <Card>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Header row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 14, flex: 1, minWidth: 0 }}>
            {type.emoji
              ? <span>{type.emoji}</span>
              : <span style={{ width: 10, height: 10, borderRadius: '50%', background: type.color, flexShrink: 0, display: 'inline-block' }} />}
            {type.name}
            {!type.is_active && <span style={{ fontSize: 11, color: 'var(--text-2)', background: 'var(--surface-2)', borderRadius: 5, padding: '1px 6px', marginLeft: 4 }}>неактивно</span>}
          </span>
          {!editing && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{rulesText}</span>}
          {canEdit && !editing && (
            <Tip id="service.rules_edit">
              <button className="ui-btn ui-btn-secondary" onClick={() => { resetForm(); setEditing(true); }}>Изменить</button>
            </Tip>
          )}
          {editing && <button className="ui-btn ui-btn-secondary" onClick={() => setEditing(false)} disabled={saving}>Отмена</button>}
        </div>

        {/* Edit form */}
        {editing && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4, borderTop: '1px solid var(--border)' }}>
            {/* Device types */}
            {deviceTypes.length > 0 && (
              <div>
                <Tip id="service.rule_days">
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>Для каких аппаратов (пусто = все):</div>
                </Tip>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {deviceTypes.map(dt => (
                    <label key={dt.code} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', background: selTypes.includes(dt.code) ? 'var(--accent-soft)' : 'var(--surface-2)', borderRadius: 6, padding: '3px 8px', border: `1px solid ${selTypes.includes(dt.code) ? 'var(--accent)' : 'var(--border)'}` }}>
                      <input type="checkbox" checked={selTypes.includes(dt.code)} onChange={() => toggleType(dt.code)} style={{ width: 13, height: 13 }} />
                      {dt.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {/* Rule fields */}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <Tip id="service.rule_days">
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span style={{ color: 'var(--text-2)' }}>Каждые N дней</span>
                  <input type="number" min={0} value={byDays} onChange={e => setByDays(e.target.value)} placeholder="—"
                    style={{ width: 90, padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                </label>
              </Tip>
              <Tip id="service.rule_sessions">
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span style={{ color: 'var(--text-2)' }}>Каждые N сессий</span>
                  <input type="number" min={1} value={bySessions} onChange={e => setBySessions(e.target.value)} placeholder="—"
                    style={{ width: 90, padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                </label>
              </Tip>
              <Tip id="service.rule_block">
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span style={{ color: 'var(--text-2)' }}>Блокирует через ч.</span>
                  <input type="number" min={0} value={blockHours} onChange={e => setBlockHours(e.target.value)}
                    style={{ width: 90, padding: '5px 8px', borderRadius: 7, border: '1.5px solid var(--border)', fontSize: 13, background: 'var(--input-bg)', color: 'var(--text)' }} />
                </label>
              </Tip>
            </div>
            {/* Impact preview */}
            {(impact || impactLoading) && (
              <div style={{ fontSize: 12, color: 'var(--text-2)', background: 'var(--surface-2)', borderRadius: 7, padding: '6px 10px' }}>
                {impactLoading ? 'Расчёт…' : impact ? (
                  <>
                    Просрочено сейчас: <strong>{impact.current_overdue}</strong>
                    {impact.after_overdue != null && <> → после: <strong style={{ color: impact.after_overdue > impact.current_overdue ? 'var(--warning)' : 'var(--text)' }}>{impact.after_overdue}</strong></>}
                    {impact.would_block_now > 0 && <span style={{ color: 'var(--danger)', marginLeft: 8 }}>⚠ заблокирует {impact.would_block_now} аппарат(ов) сразу</span>}
                  </>
                ) : null}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="ui-btn ui-btn-primary" onClick={save} disabled={saving}>{saving ? '…' : 'Сохранить'}</button>
              <button className="ui-btn ui-btn-secondary" onClick={() => setEditing(false)} disabled={saving}>Отмена</button>
            </div>
          </div>
        )}

        {/* Per-device overrides */}
        <div>
          <button className="ui-btn ui-btn-secondary" onClick={loadOverrides} style={{ fontSize: 12, padding: '3px 10px' }}>
            {overridesOpen ? '▲ Исключения по аппаратам' : '▼ Исключения по аппаратам'}
          </button>
          {overridesOpen && (
            <div style={{ marginTop: 8 }}>
              {overridesLoading ? <span style={{ fontSize: 12, color: 'var(--text-2)' }}>Загрузка…</span>
                : !overrides?.length ? <span style={{ fontSize: 12, color: 'var(--text-2)' }}>Нет индивидуальных настроек</span>
                : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead><tr style={{ color: 'var(--text-2)', textAlign: 'left' }}>
                      <th style={{ padding: '3px 8px' }}>Аппарат</th>
                      <th style={{ padding: '3px 8px' }}>Вкл</th>
                      <th style={{ padding: '3px 8px' }}>Дней</th>
                      <th style={{ padding: '3px 8px' }}>Сессий</th>
                      <th style={{ padding: '3px 8px' }}>Блок ч.</th>
                    </tr></thead>
                    <tbody>
                      {overrides.map(o => (
                        <tr key={o.device_id} style={{ borderTop: '1px solid var(--border)' }}>
                          <td style={{ padding: '3px 8px' }}>{o.type_code} {o.number}</td>
                          <td style={{ padding: '3px 8px' }}>{o.is_enabled === false ? '✗' : '✓'}</td>
                          <td style={{ padding: '3px 8px' }}>{o.by_days ?? '—'}</td>
                          <td style={{ padding: '3px 8px' }}>{o.by_sessions ?? '—'}</td>
                          <td style={{ padding: '3px 8px' }}>{o.block_after_hours ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function RulesTab({ canEdit }: { canEdit: boolean }) {
  const [types, setTypes] = useState<LabelTypeRule[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<DeviceType[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, dt] = await Promise.all([
        apiGet<LabelTypeRule[]>('/kviz/api/service/label-types'),
        apiGet<DeviceType[]>('/kviz/api/service/device-types'),
      ]);
      setTypes(Array.isArray(t) ? t : []);
      setDeviceTypes(Array.isArray(dt) ? dt : []);
    } catch { /* ignore */ }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  if (loading) return <Card><div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)' }}>Загрузка…</div></Card>;
  if (!types.length) return <Card><div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Нет типов меток ТО</div></Card>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {types.map(t => <RuleTypeRow key={t.id} type={t} deviceTypes={deviceTypes} canEdit={canEdit} />)}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

type Section = 'devices' | 'report' | 'log' | 'rules';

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
  const sw = (window as any);
  const canRulesView = sw.SW_ACCESS?.['service.rules'] !== undefined
    ? (sw.SW_ACCESS['service.rules']?.view?.scope ?? sw.SW_ACCESS['service.rules']?.edit?.scope) !== 'none'
    : !!(sw.SW_PERMS);
  const canRulesEdit = sw.SW_ACCESS?.['service.rules'] !== undefined
    ? sw.SW_ACCESS['service.rules']?.edit?.scope !== 'none'
    : !!(sw.SW_PERMS);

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
          {([
            ['devices', 'Аппараты'],
            ['report', 'Отчёт'],
            ['log', 'Журнал'],
            ...(canRulesView ? [['rules', 'Правила ТО']] : []),
          ] as [Section, string][]).map(([s, label]) => (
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
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(280px,1fr))', gap: 10 }}>
                {sortedDevices.map(d => {
                  const anyBurning = d.labels.some(l => labelIsBurning(l));
                  const burningLabels = d.labels.filter(l => labelIsBurning(l));
                  return (
                    <Card key={d.id}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: 15, flex: 1, minWidth: 0 }}>{d.name}</span>
                          {d.blocked_at && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--danger)', background: 'var(--danger-soft)', borderRadius: 6, padding: '2px 7px' }}>Заблокирован</span>}
                          <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{d.status === 'working' ? 'Работает' : d.status === 'repair' ? 'Ремонт' : d.status === 'broken' ? 'Сломан' : d.status}</span>
                        </div>
                        {burningLabels.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {burningLabels.map(l => {
                              const isBlocking = labelIsBlocking(l);
                              const dueText = labelDueText(l);
                              return (
                                <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <DeviceLabelBadge label={l} />
                                  <span style={{ flex: 1, fontSize: 12, color: isBlocking ? 'var(--danger)' : 'var(--text-2)' }}>{dueText}</span>
                                  {(canEdit || canLabels) && (
                                    <div style={{ display: 'flex', gap: 4 }}>
                                      <Tip id="service.label.done">
                                        <button className="ui-btn ui-btn-secondary" onClick={() => setDoneLabelId(l.id)} style={{ fontSize: 11, padding: '3px 8px' }}>✓</button>
                                      </Tip>
                                      {isBlocking && (
                                        <Tip id="service.label.unblock">
                                          <button className="ui-btn ui-btn-secondary" onClick={() => setUnblockLabelId(l.id)} style={{ fontSize: 11, padding: '3px 8px' }}>↑</button>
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
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {d.labels.map(l => <DeviceLabelBadge key={l.id} label={l} />)}
                          </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                          <Tip id="service.passport.print">
                            <button className="ui-btn ui-btn-secondary" onClick={() => setPassportDeviceId(d.id)}>Паспорт</button>
                          </Tip>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </>
        )}

        {section === 'report' && <ReportTab devices={devices} />}
        {section === 'log' && <LogTab devices={devices} />}
        {section === 'rules' && <RulesTab canEdit={canRulesEdit} />}

      </div>
    </PageFrame>
  );
}
