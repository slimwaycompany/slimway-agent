import { useEffect, useState, useContext, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import PageHeader from '../../components/ui/PageHeader';
import { Avatar } from '../../components/ui/Avatar';
import { Tip } from '../../components/Tip';
import { toast } from '../../lib/toast';
import { PermContext } from '../../lib/permContext';
import { compressImage } from '../../lib/compressImage';

interface Contact { id: string; kind: string; value: string; label: string | null; is_public: boolean; sort: number }
interface Shift { date: string; started_at: string | null; late_minutes: number | null }
interface Thanks { id: string; text: string; created_at: string; author_name: string | null }

interface Profile {
  id: string; display_name: string; full_name: string | null; phone: string | null;
  photo_url: string | null; about: string | null; preferences: string | null;
  birth_date: string | null; hired_on: string | null;
  position_id: string | null; position_name: string | null;
  city_id: string | null; city_name: string | null;
  branch_id: string | null; branch_name: string | null;
  is_active: boolean; units: { id: string; name: string; path: string }[];
  contacts: Contact[]; online: boolean; last_seen_at: string | null;
  shifts: Shift[]; thanks: Thanks[]; thanks_count: number;
  canEditSelf: boolean; canEditAdmin: boolean;
}

const KIND_LABEL: Record<string, string> = {
  phone: 'Телефон', email: 'E-mail', telegram: 'Telegram',
  whatsapp: 'WhatsApp', instagram: 'Instagram', other: 'Другое',
};

function fmtDate(d: string | null) {
  if (!d) return '—';
  const dt = new Date(d);
  return dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

const css = {
  page: { maxWidth: 900, margin: '0 auto', padding: '24px 16px' } as React.CSSProperties,
  grid: { display: 'grid', gridTemplateColumns: '260px 1fr', gap: 24, alignItems: 'start' } as React.CSSProperties,
  card: { background: 'var(--surface-1)', borderRadius: 16, padding: 24, boxShadow: 'var(--shadow-sm)' } as React.CSSProperties,
  section: { marginBottom: 24 } as React.CSSProperties,
  h3: { fontWeight: 700, fontSize: 15, marginBottom: 10, color: 'var(--text-1)' } as React.CSSProperties,
  row: { display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 8 } as React.CSSProperties,
  label: { color: 'var(--text-3)', fontSize: 13, minWidth: 110, flexShrink: 0, paddingTop: 1 } as React.CSSProperties,
  val: { color: 'var(--text-1)', fontSize: 14, wordBreak: 'break-word' as const },
  btn: {
    padding: '8px 18px', borderRadius: 10, border: 'none', cursor: 'pointer',
    fontWeight: 600, fontSize: 14, background: 'var(--primary)', color: '#fff',
  } as React.CSSProperties,
  btnSm: {
    padding: '5px 12px', borderRadius: 8, border: '1px solid var(--border)', cursor: 'pointer',
    fontWeight: 500, fontSize: 13, background: 'var(--surface-2)', color: 'var(--text-1)',
  } as React.CSSProperties,
  inp: {
    width: '100%', padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)',
    fontSize: 14, background: 'var(--surface-2)', color: 'var(--text-1)',
    boxSizing: 'border-box' as const,
  } as React.CSSProperties,
  ta: {
    width: '100%', padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)',
    fontSize: 14, background: 'var(--surface-2)', color: 'var(--text-1)',
    boxSizing: 'border-box' as const, resize: 'vertical' as const, minHeight: 70,
  } as React.CSSProperties,
};

export default function ProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const perms = useContext(PermContext);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  // Edit state
  const [about, setAbout] = useState('');
  const [preferences, setPreferences] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);

  const fileRef = useRef<HTMLInputElement>(null);

  const isSelf = perms.userId === userId;

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(isSelf ? '/kviz/api/profile/me' : `/kviz/api/profile/${userId}`);
      if (!res.ok) throw new Error(await res.text());
      const data: Profile = await res.json();
      setProfile(data);
      if (isSelf) {
        setAbout(data.about || '');
        setPreferences(data.preferences || '');
        setBirthDate(data.birth_date || '');
        setContacts(data.contacts.map(c => ({ ...c })));
      }
    } catch (e) {
      toast.error('Не удалось загрузить профиль');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [userId]);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/kviz/api/profile/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ about, preferences, birth_date: birthDate || null, contacts }),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Ошибка'); }
      toast.success('Сохранено');
      setEditing(false);
      load();
    } catch (e: any) {
      toast.error(e.message || 'Ошибка сохранения');
    } finally {
      setSaving(false);
    }
  }

  async function uploadPhoto(file: File) {
    const compressed = await compressImage(file, 'photo');
    const form = new FormData();
    form.append('photo', compressed, 'photo.jpg');
    const res = await fetch('/kviz/api/profile/me/photo', { method: 'POST', body: form });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Ошибка'); }
    const { photo_url } = await res.json();
    setProfile(p => p ? { ...p, photo_url } : p);
    try { window.parent.postMessage({ type: 'sw-photo-update', photo_url }, '*'); } catch {}
    toast.success('Фото обновлено');
  }

  async function deletePhoto() {
    const res = await fetch('/kviz/api/profile/me/photo', { method: 'DELETE' });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Ошибка'); }
    setProfile(p => p ? { ...p, photo_url: null } : p);
    try { window.parent.postMessage({ type: 'sw-photo-update', photo_url: null }, '*'); } catch {}
    toast.success('Фото удалено');
  }

  function addContact() {
    setContacts(c => [...c, { id: `new-${Date.now()}`, kind: 'phone', value: '', label: null, is_public: true, sort: c.length }]);
  }

  function removeContact(idx: number) {
    setContacts(c => c.filter((_, i) => i !== idx));
  }

  if (loading) return <div style={css.page}><div style={{ color: 'var(--text-3)', textAlign: 'center', paddingTop: 48 }}>Загрузка…</div></div>;
  if (!profile) return <div style={css.page}><div style={{ color: 'var(--text-3)', textAlign: 'center', paddingTop: 48 }}>Профиль не найден</div></div>;

  const isOnline = profile.online;

  return (
    <div style={css.page}>
      <PageHeader title={isSelf ? 'Мой профиль' : profile.display_name} actions={<button style={css.btnSm} onClick={() => navigate(-1)}>← Назад</button>} />

      {/* Mobile: single-column, desktop: two-column */}
      <div style={window.innerWidth <= 640 ? { display: 'flex', flexDirection: 'column', gap: 16 } : css.grid}>

        {/* Left panel */}
        <div>
          <div style={{ ...css.card, textAlign: 'center' }}>
            <div style={{ display: 'inline-block', marginBottom: 12, position: 'relative' }}>
              <Tip id="profile.online">
                <Avatar photoUrl={profile.photo_url} name={profile.display_name} size={96} online={isOnline} />
              </Tip>
            </div>
            {isSelf && (
              <div style={{ marginTop: 10, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                <Tip id="profile.photo">
                  <button style={css.btnSm} onClick={() => fileRef.current?.click()}>Сменить фото</button>
                </Tip>
                {profile.photo_url && <button style={css.btnSm} onClick={deletePhoto}>Удалить</button>}
                <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
                  onChange={async e => {
                    const f = e.target.files?.[0]; if (!f) return;
                    try { await uploadPhoto(f); } catch (err: any) { toast.error(err.message); }
                    e.target.value = '';
                  }} />
              </div>
            )}
            <div style={{ marginTop: 14, fontWeight: 700, fontSize: 17 }}>{profile.display_name}</div>
            {profile.full_name && profile.full_name !== profile.display_name && (
              <div style={{ color: 'var(--text-2)', fontSize: 13, marginTop: 2 }}>{profile.full_name}</div>
            )}
            {profile.position_name && <div style={{ color: 'var(--text-3)', fontSize: 13, marginTop: 4 }}>{profile.position_name}</div>}
            <div style={{ marginTop: 6, fontSize: 13, color: isOnline ? 'var(--color-success, #22c55e)' : 'var(--text-3)' }}>
              {isOnline ? '● В сети' : profile.last_seen_at ? `Был(а) ${new Date(profile.last_seen_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Не в сети'}
            </div>
          </div>

          {/* Info */}
          <div style={{ ...css.card, marginTop: 12 }}>
            {profile.branch_name && (
              <div style={css.row}><span style={css.label}>Студия</span><span style={css.val}>{profile.branch_name}</span></div>
            )}
            {profile.city_name && (
              <div style={css.row}><span style={css.label}>Город</span><span style={css.val}>{profile.city_name}</span></div>
            )}
            {profile.hired_on && (
              <div style={css.row}><span style={css.label}>В команде с</span><span style={css.val}>{fmtDate(profile.hired_on)}</span></div>
            )}
            {profile.birth_date && (
              <div style={css.row}><span style={css.label}>День рождения</span><span style={css.val}>{isSelf ? fmtDate(profile.birth_date) : profile.birth_date}</span></div>
            )}
            {profile.units.length > 0 && (
              <div style={css.row}>
                <span style={css.label}>Отдел</span>
                <span style={css.val}>{profile.units.map(u => u.name).join(', ')}</span>
              </div>
            )}
          </div>

          {/* Thanks */}
          {profile.thanks_count > 0 && (
            <div style={{ ...css.card, marginTop: 12 }}>
              <Tip id="profile.thanks"><div style={css.h3}>Благодарности ({profile.thanks_count})</div></Tip>
              {profile.thanks.slice(0, 5).map(t => (
                <div key={t.id} style={{ marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 13, color: 'var(--text-2)' }}>{t.author_name} · {new Date(t.created_at).toLocaleDateString('ru-RU')}</div>
                  <div style={{ fontSize: 14, marginTop: 3 }}>{t.text}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right panel */}
        <div>
          {/* About */}
          <div style={css.card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={css.h3}>О себе</div>
              {isSelf && !editing && (
                <Tip id="profile.edit">
                  <button style={css.btnSm} onClick={() => setEditing(true)}>Редактировать</button>
                </Tip>
              )}
            </div>
            {editing ? (
              <>
                <textarea style={css.ta} placeholder="Расскажите о себе…" value={about} onChange={e => setAbout(e.target.value)} maxLength={1000} />
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--text-2)' }}>Предпочтения</div>
                  <textarea style={css.ta} placeholder="Еда, хобби, что угодно…" value={preferences} onChange={e => setPreferences(e.target.value)} maxLength={500} />
                </div>
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--text-2)' }}>Дата рождения</div>
                  <input style={css.inp} type="date" value={birthDate} onChange={e => setBirthDate(e.target.value)} />
                </div>
              </>
            ) : (
              <>
                {profile.about ? <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{profile.about}</div>
                  : <div style={{ color: 'var(--text-3)', fontSize: 14 }}>—</div>}
                {profile.preferences && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4, color: 'var(--text-2)' }}>Предпочтения</div>
                    <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{profile.preferences}</div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Contacts */}
          <div style={{ ...css.card, marginTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={css.h3}>Контакты</div>
              {editing && <button style={css.btnSm} onClick={addContact}>+ Добавить</button>}
            </div>
            {editing ? (
              <div>
                {contacts.map((c, i) => (
                  <div key={c.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                    <select style={css.inp} value={c.kind} onChange={e => setContacts(cs => cs.map((x, j) => j === i ? { ...x, kind: e.target.value } : x))}>
                      {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <input style={css.inp} placeholder="Значение" value={c.value} onChange={e => setContacts(cs => cs.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                      <input type="checkbox" checked={c.is_public} onChange={e => setContacts(cs => cs.map((x, j) => j === i ? { ...x, is_public: e.target.checked } : x))} />
                      Публичный
                    </label>
                    <button style={{ ...css.btnSm, color: 'var(--color-error, #ef4444)' }} onClick={() => removeContact(i)}>✕</button>
                  </div>
                ))}
                {contacts.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет контактов</div>}
              </div>
            ) : (
              <div>
                {profile.contacts.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>—</div>}
                {profile.contacts.map(c => (
                  <Tip key={c.id} id="profile.public_contact">
                    <div style={css.row}>
                      <span style={css.label}>{KIND_LABEL[c.kind] ?? c.kind}{!c.is_public ? ' 🔒' : ''}</span>
                      <span style={css.val}>{c.value}{c.label ? ` (${c.label})` : ''}</span>
                    </div>
                  </Tip>
                ))}
              </div>
            )}
          </div>

          {/* Shifts */}
          {profile.shifts.length > 0 && (
            <div style={{ ...css.card, marginTop: 12 }}>
              <div style={css.h3}>Смены (последние 30 дней)</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                {profile.shifts.map(s => (
                  <div key={s.date} style={{ padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 8, fontSize: 13 }}>
                    <div style={{ fontWeight: 600 }}>{new Date(s.date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</div>
                    {s.started_at && <div style={{ color: 'var(--text-2)' }}>{s.started_at.slice(0, 5)}</div>}
                    {s.late_minutes != null && s.late_minutes > 0 && (
                      <div style={{ color: 'var(--color-error, #ef4444)', fontSize: 11 }}>+{s.late_minutes} мин</div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Edit buttons */}
          {editing && (
            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <button style={css.btn} onClick={save} disabled={saving}>{saving ? 'Сохраняю…' : 'Сохранить'}</button>
              <button style={css.btnSm} onClick={() => { setEditing(false); if (profile) { setAbout(profile.about || ''); setPreferences(profile.preferences || ''); setBirthDate(profile.birth_date || ''); setContacts(profile.contacts.map(c => ({ ...c }))); } }}>Отмена</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
