import React, { useState, useEffect, useCallback } from 'react';
import Modal from '../../../components/ui/Modal';
import { ReportSettingsValue } from './ReportSettings';
import { toast } from '../../../lib/toast';
import { Tip } from '../../../components/Tip';

interface Variant {
  id: string;
  report: string;
  name: string;
  owner_id: string;
  owner_name: string;
  is_shared: boolean;
  is_own: boolean;
  settings: ReportSettingsValue & { is_default?: boolean };
}

interface Props {
  report: string;
  currentSettings: ReportSettingsValue;
  onApply: (settings: ReportSettingsValue) => void;
  onClose: () => void;
  isAdmin?: boolean;
}

export function VariantsPanel({ report, currentSettings, onApply, onClose, isAdmin }: Props) {
  const [variants, setVariants]   = useState<Variant[]>([]);
  const [loading, setLoading]     = useState(true);
  const [saving, setSaving]       = useState(false);
  const [name, setName]           = useState('');
  const [isShared, setIsShared]   = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [showNew, setShowNew]     = useState(false);
  const [nameErr, setNameErr]     = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/kviz/api/reports/variants?report=${encodeURIComponent(report)}`, { credentials: 'include' });
      if (r.ok) setVariants(await r.json());
    } finally { setLoading(false); }
  }, [report]);

  useEffect(() => { void load(); }, [load]);

  async function saveVariant() {
    const nm = name.trim();
    if (!nm) { setNameErr('Введите название'); return; }
    if (nm.length > 80) { setNameErr('До 80 символов'); return; }
    setSaving(true); setNameErr('');
    try {
      const existing = variants.find(v => v.is_own && v.name === nm);
      if (existing) {
        const yes = await new Promise<boolean>(res => {
          import('../../../lib/confirm').then(m => res(m.showConfirm({ title: 'Заменить вариант?', body: `Вариант «${nm}» уже существует. Перезаписать настройки?`, confirm: 'Заменить', cancel: 'Отмена', danger: true })));
        });
        if (!yes) { setSaving(false); return; }
        const settings = { ...currentSettings, ...(isDefault ? { is_default: true } : {}) };
        const r = await fetch(`/kviz/api/reports/variants/${existing.id}`, {
          method: 'PATCH', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ settings, is_shared: isShared }),
        });
        if (!r.ok) { const d = await r.json(); toast.error(d.error || 'Ошибка'); setSaving(false); return; }
      } else {
        const settings = { ...currentSettings, ...(isDefault ? { is_default: true } : {}) };
        const r = await fetch('/kviz/api/reports/variants', {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ report, name: nm, is_shared: isShared, settings }),
        });
        if (!r.ok) { const d = await r.json(); toast.error(d.error || 'Ошибка'); setSaving(false); return; }
      }
      setName(''); setIsShared(false); setIsDefault(false); setShowNew(false);
      toast.success('Вариант сохранён');
      await load();
    } finally { setSaving(false); }
  }

  async function deleteVariant(v: Variant) {
    const yes = await new Promise<boolean>(res => {
      import('../../../lib/confirm').then(m => res(m.showConfirm({ title: 'Удалить вариант?', body: `«${v.name}»`, confirm: 'Удалить', cancel: 'Отмена', danger: true })));
    });
    if (!yes) return;
    const r = await fetch(`/kviz/api/reports/variants/${v.id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) { toast.success('Удалено'); await load(); }
    else { const d = await r.json(); toast.error(d.error || 'Ошибка'); }
  }

  const btn: React.CSSProperties = { padding: '0 12px', height: 30, borderRadius: 6, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit', background: 'var(--surface-2)', color: 'var(--text-2)' };
  const inp: React.CSSProperties = { padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', width: '100%', boxSizing: 'border-box' };

  return (
    <Modal onClose={onClose} title="Варианты отчёта">
      <div style={{ padding: '0 0 16px' }}>
        {/* Save new variant */}
        {!showNew ? (
          <Tip id="reports.variants.save">
            <button onClick={() => setShowNew(true)} style={{ ...btn, height: 34, padding: '0 16px', marginBottom: 16, background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', fontWeight: 600 }}>
              + Сохранить текущие настройки
            </button>
          </Tip>
        ) : (
          <div style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 16 }}>
            <div style={{ marginBottom: 8 }}>
              <input
                style={{ ...inp, ...(nameErr ? { borderColor: 'var(--danger)' } : {}) }}
                placeholder="Название варианта"
                value={name}
                onChange={e => { setName(e.target.value); setNameErr(''); }}
                onKeyDown={e => { if (e.key === 'Enter') saveVariant(); if (e.key === 'Escape') setShowNew(false); }}
                autoFocus
              />
              {nameErr && <div style={{ fontSize: 11, color: 'var(--danger)', marginTop: 3 }}>{nameErr}</div>}
            </div>
            <div style={{ display: 'flex', gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                <input type="checkbox" checked={isDefault} onChange={e => setIsDefault(e.target.checked)} />
                По умолчанию
              </label>
              {(isAdmin) && (
                <Tip id="reports.variants.shared">
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={isShared} onChange={e => setIsShared(e.target.checked)} />
                    Виден всем
                  </label>
                </Tip>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={saveVariant} disabled={saving} style={{ ...btn, background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', fontWeight: 600 }}>
                {saving ? '...' : 'Сохранить'}
              </button>
              <button onClick={() => { setShowNew(false); setName(''); setNameErr(''); }} style={btn}>Отмена</button>
            </div>
          </div>
        )}

        {/* Variants list */}
        {loading ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13, textAlign: 'center', padding: 20 }}>Загрузка…</div>
        ) : variants.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13, textAlign: 'center', padding: 20 }}>Нет сохранённых вариантов</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {variants.map(v => (
              <div key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)' }}>
                <span style={{ fontSize: 12, color: 'var(--text-3)', minWidth: 40 }}>{v.is_shared ? '👥' : '🔒'} {v.is_own ? 'Моя' : v.owner_name.split(' ')[0]}</span>
                <span style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>
                  {v.name}
                  {v.settings?.is_default && <span style={{ marginLeft: 6, fontSize: 10, background: 'var(--primary)', color: 'var(--on-primary)', borderRadius: 4, padding: '1px 5px', fontWeight: 600 }}>по умолч.</span>}
                </span>
                <button onClick={() => { onApply(v.settings); onClose(); }} style={{ ...btn, background: 'var(--primary)', color: 'var(--on-primary)', border: 'none' }}>Применить</button>
                {v.is_own && <button onClick={() => deleteVariant(v)} style={{ ...btn, color: 'var(--danger)', borderColor: 'var(--danger)' }}>✕</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
