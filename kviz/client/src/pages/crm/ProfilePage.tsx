import { useEffect, useState, useContext, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import PageHeader from '../../components/ui/PageHeader';
import { Card } from '../../components/ui/Card';
import { PageFrame } from '../../components/ui/PageFrame';
import { Avatar } from '../../components/ui/Avatar';
import { Tip } from '../../components/Tip';
import { toast } from '../../lib/toast';
import { PermContext } from '../../lib/permContext';
import { compressImage } from '../../lib/compressImage';
import { useBreakpoint } from '../../lib/useBreakpoint';

type TabId = 'profile' | 'tasks' | 'calendar' | 'feed' | 'documents' | 'efficiency' | 'time' | 'reports';

interface Contact { id: string; kind: string; value: string; label: string | null; is_public: boolean; sort: number }
interface Shift { date: string; started_at: string | null; late_minutes: number | null }
interface Thanks { id: string; text: string; created_at: string; author_name: string | null }
interface UserRef { id: string; display_name: string; photo_url: string | null }

interface Profile {
  id: string; display_name: string; full_name: string | null; phone: string | null;
  photo_url: string | null; about: string | null; preferences: string | null;
  birth_date: string | null; hired_on: string | null;
  position_id: string | null; position_name: string | null;
  city_id: string | null; city_name: string | null;
  branch_id: string | null; branch_name: string | null;
  is_active: boolean;
  units: { id: string; name: string; path: string }[];
  contacts: Contact[]; online: boolean; last_seen_at: string | null;
  shifts: Shift[]; thanks: Thanks[]; thanks_count: number;
  canEditSelf: boolean; canEditAdmin: boolean; canViewPrivate: boolean;
  supervisor: UserRef | null; subordinates: UserRef[];
  current_shift: { shift_date: string; started_at: string | null } | null;
}

interface TaskItem { id: string; title: string; column_id: string; due_at: string | null; is_done: boolean; priority: string | null }
interface FeedPost { id: string; kind: string; text: string; created_at: string; author_name: string | null }
interface DocItem { id: string; kind: string; name: string; url: string | null; created_at: string; created_by: string | null; visible_to_employee: boolean }
interface ShiftRow { shift_date: string; started_at: string | null; ended_at: string | null; late_minutes: number | null; status: string }

const KIND_LABEL: Record<string, string> = {
  phone: 'Телефон', email: 'E-mail', telegram: 'Telegram',
  whatsapp: 'WhatsApp', instagram: 'Instagram',
  vk: 'ВКонтакте', facebook: 'Facebook', tiktok: 'TikTok', site: 'Сайт',
  other: 'Другое',
};
const DOC_KIND_LABEL: Record<string, string> = {
  contract: 'Договор', order: 'Приказ', absence_act: 'Акт об отсутствии',
  explanatory: 'Объяснительная', certificate: 'Справка', other: 'Прочее',
};
const DOC_KINDS = Object.keys(DOC_KIND_LABEL) as (keyof typeof DOC_KIND_LABEL)[];

function fmtDate(d: string | null) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}
function fmtTime(t: string | null) {
  if (!t) return '';
  return t.length >= 5 ? t.slice(0, 5) : t;
}

const s = {
  row:   { display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 8 } as React.CSSProperties,
  label: { color: 'var(--text-3)', fontSize: 13, minWidth: 110, flexShrink: 0, paddingTop: 1 } as React.CSSProperties,
  val:   { color: 'var(--text)', fontSize: 14, wordBreak: 'break-word' as const },
  h3:    { fontWeight: 700, fontSize: 15, marginBottom: 10, color: 'var(--text)' } as React.CSSProperties,
  btnSm: { padding: '5px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', cursor: 'pointer', fontWeight: 500, fontSize: 13, background: 'var(--surface-2)', color: 'var(--text)', fontFamily: 'inherit' } as React.CSSProperties,
  btn:   { padding: '8px 18px', borderRadius: 'var(--r-sm)', border: 'none', cursor: 'pointer', fontWeight: 600, fontSize: 14, background: 'var(--primary)', color: 'var(--on-primary)', fontFamily: 'inherit' } as React.CSSProperties,
  inp:   { width: '100%', padding: '8px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box' as const, fontFamily: 'inherit' } as React.CSSProperties,
  ta:    { width: '100%', padding: '8px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box' as const, resize: 'vertical' as const, minHeight: 70, fontFamily: 'inherit' } as React.CSSProperties,
};

// ── Profile tab ────────────────────────────────────────────────────────────────

function ProfileTabContent({ profile, isSelf, onReload }: { profile: Profile; isSelf: boolean; onReload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [about, setAbout] = useState(profile.about || '');
  const [preferences, setPreferences] = useState(profile.preferences || '');
  const [birthDate, setBirthDate] = useState(profile.birth_date || '');
  const [contacts, setContacts] = useState<Contact[]>(profile.contacts.map(c => ({ ...c })));
  const fileRef = useRef<HTMLInputElement>(null);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/kviz/api/profile/me', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ about, preferences, birth_date: birthDate || null, contacts }),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Ошибка'); }
      toast.success('Сохранено'); setEditing(false); onReload();
    } catch (e: any) { toast.error(e.message || 'Ошибка'); } finally { setSaving(false); }
  }

  async function uploadPhoto(file: File) {
    const compressed = await compressImage(file, 'photo');
    const form = new FormData(); form.append('photo', compressed, 'photo.jpg');
    const res = await fetch('/kviz/api/profile/me/photo', { method: 'POST', body: form });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Ошибка'); }
    const { photo_url } = await res.json();
    try { window.parent.postMessage({ type: 'sw-photo-update', photo_url }, '*'); } catch {}
    toast.success('Фото обновлено'); onReload();
  }

  async function deletePhoto() {
    const res = await fetch('/kviz/api/profile/me/photo', { method: 'DELETE' });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Ошибка'); }
    try { window.parent.postMessage({ type: 'sw-photo-update', photo_url: null }, '*'); } catch {}
    toast.success('Фото удалено'); onReload();
  }

  const bp = useBreakpoint();
  const isMobile = bp === 'phone';
  const photoSize = isMobile ? 120 : 240;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '260px 1fr', gap: 16, alignItems: 'start' }}>
      {/* Left column */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Card style={{ textAlign: 'center' }}>
          <div style={{ display: 'inline-block', marginBottom: 12, position: 'relative' }}>
            <Tip id="profile.photo">
              <Avatar photoUrl={profile.photo_url} name={profile.display_name} size={photoSize} online={profile.online} />
            </Tip>
          </div>
          {isSelf && (
            <div style={{ marginTop: 10, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button style={s.btnSm} onClick={() => fileRef.current?.click()}>Сменить фото</button>
              {profile.photo_url && <button style={s.btnSm} onClick={() => deletePhoto().catch(e => toast.error(e.message))}>Удалить</button>}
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
          <Tip id="profile.online">
            <div style={{ marginTop: 6, fontSize: 13, color: profile.online ? 'var(--success)' : 'var(--text-3)' }}>
              {profile.online ? '● В сети' : profile.last_seen_at
                ? `Был(а) ${new Date(profile.last_seen_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                : 'Не в сети'}
            </div>
          </Tip>
        </Card>

        {/* Shift block */}
        <Tip id="profile.tab.profile">
          <Card>
            <div style={s.h3}>Смена</div>
            {profile.current_shift?.started_at ? (
              <div style={{ fontSize: 14, color: 'var(--success)' }}>
                На смене с {fmtTime(profile.current_shift.started_at)}
              </div>
            ) : (
              <div style={{ fontSize: 14, color: 'var(--text-3)' }}>Не на смене</div>
            )}
            {isSelf && (
              <a href="/crm/bp/checkin" target="_parent"
                style={{ display: 'inline-block', marginTop: 10, fontSize: 13, color: 'var(--primary)', textDecoration: 'none' }}>
                Отметить смену →
              </a>
            )}
          </Card>
        </Tip>

        {/* Thanks */}
        {profile.thanks_count > 0 && (
          <Card>
            <Tip id="profile.thanks">
              <div style={s.h3}>Благодарности ({profile.thanks_count})</div>
            </Tip>
            {profile.thanks.slice(0, 5).map(t => (
              <div key={t.id} style={{ marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{t.author_name} · {new Date(t.created_at).toLocaleDateString('ru-RU')}</div>
                <div style={{ fontSize: 14, marginTop: 3 }}>{t.text}</div>
              </div>
            ))}
          </Card>
        )}
      </div>

      {/* Right column */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Contact info */}
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div style={s.h3}>Контактная информация</div>
            {isSelf && !editing && (
              <Tip id="profile.edit">
                <button style={s.btnSm} onClick={() => setEditing(true)}>Изменить</button>
              </Tip>
            )}
          </div>
          {!editing ? (
            <>
              {profile.full_name && <div style={s.row}><span style={s.label}>Имя</span><span style={s.val}>{profile.full_name}</span></div>}
              {profile.position_name && <div style={s.row}><span style={s.label}>Должность</span><span style={s.val}>{profile.position_name}</span></div>}
              {profile.units.length > 0 && <div style={s.row}><span style={s.label}>Отдел</span><span style={s.val}>{profile.units.map(u => u.name).join(', ')}</span></div>}
              {profile.birth_date && <div style={s.row}><span style={s.label}>День рождения</span><span style={s.val}>{isSelf ? fmtDate(profile.birth_date) : profile.birth_date}</span></div>}
              {profile.contacts.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>—</div>}
              {profile.contacts.map(c => (
                <Tip key={c.id} id="profile.public_contact">
                  <div style={s.row}>
                    <span style={s.label}>{KIND_LABEL[c.kind] ?? c.kind}{!c.is_public ? ' 🔒' : ''}</span>
                    <span style={s.val}>{c.value}{c.label ? ` (${c.label})` : ''}</span>
                  </div>
                </Tip>
              ))}
            </>
          ) : (
            <>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>День рождения</label>
                <input style={{ ...s.inp, fontSize: 16 }} type="date" value={birthDate} onChange={e => setBirthDate(e.target.value)} />
              </div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>О себе</label>
                <textarea style={s.ta} placeholder="Расскажите о себе…" value={about} onChange={e => setAbout(e.target.value)} maxLength={1000} />
              </div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>Предпочтения</label>
                <textarea style={s.ta} placeholder="Еда, хобби, что угодно…" value={preferences} onChange={e => setPreferences(e.target.value)} maxLength={500} />
              </div>
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <label style={{ fontSize: 12, color: 'var(--text-2)' }}>Контакты</label>
                  <button style={s.btnSm} onClick={() => setContacts(c => [...c, { id: `new-${Date.now()}`, kind: 'phone', value: '', label: null, is_public: true, sort: c.length }])}>+ Добавить</button>
                </div>
                {contacts.map((c, i) => (
                  <div key={c.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto auto', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                    <select style={{ ...s.inp, fontSize: 13 }} value={c.kind} onChange={e => setContacts(cs => cs.map((x, j) => j === i ? { ...x, kind: e.target.value } : x))}>
                      {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <input style={{ ...s.inp, fontSize: 16 }} placeholder="Значение" value={c.value} onChange={e => setContacts(cs => cs.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' as const }}>
                      <input type="checkbox" checked={c.is_public} onChange={e => setContacts(cs => cs.map((x, j) => j === i ? { ...x, is_public: e.target.checked } : x))} /> Публ.
                    </label>
                    <button style={{ ...s.btnSm, color: 'var(--danger)', padding: '5px 8px' }} onClick={() => setContacts(c => c.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={s.btn} onClick={save} disabled={saving}>{saving ? 'Сохраняю…' : 'Сохранить'}</button>
                <button style={s.btnSm} onClick={() => { setEditing(false); setAbout(profile.about || ''); setPreferences(profile.preferences || ''); setBirthDate(profile.birth_date || ''); setContacts(profile.contacts.map(c => ({ ...c }))); }}>Отмена</button>
              </div>
            </>
          )}
        </Card>

        {/* Additional */}
        <Card>
          <div style={s.h3}>Дополнительно</div>
          {profile.about && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>О себе</div>
              <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{profile.about}</div>
            </div>
          )}
          {profile.preferences && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Предпочтения</div>
              <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{profile.preferences}</div>
            </div>
          )}
          {profile.supervisor && (
            <div style={{ ...s.row, marginBottom: 12 }}>
              <span style={s.label}>Руководитель</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Avatar photoUrl={profile.supervisor.photo_url} name={profile.supervisor.display_name} size={28} />
                <span style={s.val}>{profile.supervisor.display_name}</span>
              </div>
            </div>
          )}
          {profile.subordinates.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>Подчинённые</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {profile.subordinates.map(sub => (
                  <div key={sub.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Avatar photoUrl={sub.photo_url} name={sub.display_name} size={28} />
                    <span style={{ fontSize: 13, color: 'var(--text)' }}>{sub.display_name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {profile.hired_on && (
            <div style={s.row}>
              <span style={s.label}>В команде с</span><span style={s.val}>{fmtDate(profile.hired_on)}</span>
            </div>
          )}
          {profile.branch_name && (
            <div style={s.row}><span style={s.label}>Студия</span><span style={s.val}>{profile.branch_name}</span></div>
          )}
          {!profile.about && !profile.preferences && !profile.supervisor && profile.subordinates.length === 0 && !profile.hired_on && !profile.branch_name && (
            <div style={{ color: 'var(--text-3)', fontSize: 14 }}>—</div>
          )}
        </Card>
      </div>
    </div>
  );
}

// ── Tasks tab ──────────────────────────────────────────────────────────────────

function TasksTab({ userId }: { userId: string }) {
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/tasks`).then(r => r.json()).then(setTasks).catch(() => setTasks([]));
  }, [userId]);

  if (!tasks) return <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>;
  if (tasks.length === 0) return (
    <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет задач</div></Card>
  );

  const today = new Date().toISOString().slice(0, 10);
  return (
    <Tip id="profile.tab.tasks">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {tasks.map(t => {
          const overdue = !t.is_done && t.due_at && t.due_at.slice(0, 10) < today;
          return (
            <Card key={t.id} style={{ padding: '10px 14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 16, opacity: t.is_done ? 0.4 : 1 }}>{t.is_done ? '✓' : '○'}</span>
                <div style={{ flex: 1, textDecoration: t.is_done ? 'line-through' : 'none', color: t.is_done ? 'var(--text-3)' : 'var(--text)', fontSize: 14 }}>{t.title}</div>
                {t.due_at && (
                  <span style={{ fontSize: 12, color: overdue ? 'var(--danger)' : 'var(--text-3)', whiteSpace: 'nowrap' as const }}>
                    {new Date(t.due_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}
                  </span>
                )}
                {t.priority === 'high' && <span title="Высокий приоритет" style={{ fontSize: 10, color: 'var(--danger)' }}>●</span>}
              </div>
            </Card>
          );
        })}
      </div>
    </Tip>
  );
}

// ── Calendar tab ───────────────────────────────────────────────────────────────

function CalendarTab({ userId, shifts }: { userId: string; shifts: Shift[] }) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth()); // 0-based
  const [tasks, setTasks] = useState<TaskItem[]>([]);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/tasks`).then(r => r.json()).then(setTasks).catch(() => {});
  }, [userId]);

  const shiftSet = new Set(shifts.map(s => s.date));
  const tasksByDay: Record<string, number> = {};
  tasks.forEach(t => { if (t.due_at) { const d = t.due_at.slice(0, 10); tasksByDay[d] = (tasksByDay[d] || 0) + 1; } });

  const firstDay = new Date(year, month, 1).getDay(); // 0=Sun
  const startOffset = (firstDay + 6) % 7; // Mon=0
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(startOffset).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);

  const todayStr = now.toISOString().slice(0, 10);
  const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`;

  function prevMonth() { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); }
  function nextMonth() { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); }

  const monthNames = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

  return (
    <Tip id="profile.tab.calendar">
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <button style={s.btnSm} onClick={prevMonth}>‹</button>
          <div style={{ flex: 1, textAlign: 'center', fontWeight: 700, fontSize: 15 }}>{monthNames[month]} {year}</div>
          <button style={s.btnSm} onClick={nextMonth}>›</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' }}>
          {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d => (
            <div key={d} style={{ fontSize: 11, color: 'var(--text-3)', padding: '4px 0', fontWeight: 600 }}>{d}</div>
          ))}
          {cells.map((day, i) => {
            if (!day) return <div key={i} />;
            const dateStr = `${monthStr}-${String(day).padStart(2, '0')}`;
            const hasShift = shiftSet.has(dateStr);
            const taskCount = tasksByDay[dateStr] || 0;
            const isToday = dateStr === todayStr;
            return (
              <div key={i} style={{ padding: '6px 2px', borderRadius: 6, background: isToday ? 'var(--primary-soft)' : undefined, position: 'relative' }}>
                <div style={{ fontSize: 13, fontWeight: isToday ? 700 : 400, color: isToday ? 'var(--primary)' : 'var(--text)' }}>{day}</div>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 2, marginTop: 2 }}>
                  {hasShift && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)', display: 'inline-block' }} title="Смена" />}
                  {taskCount > 0 && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)', display: 'inline-block' }} title={`${taskCount} задач`} />}
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 12, display: 'flex', gap: 16, fontSize: 12, color: 'var(--text-3)' }}>
          <span><span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--success)', display: 'inline-block', marginRight: 4 }} />Смена</span>
          <span><span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)', display: 'inline-block', marginRight: 4 }} />Задачи</span>
        </div>
      </Card>
    </Tip>
  );
}

// ── Feed tab ───────────────────────────────────────────────────────────────────

function FeedTab({ userId }: { userId: string }) {
  const [posts, setPosts] = useState<FeedPost[] | null>(null);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/feed`).then(r => r.json()).then(setPosts).catch(() => setPosts([]));
  }, [userId]);

  if (!posts) return <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>;
  if (posts.length === 0) return <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет записей в ленте</div></Card>;

  const kindLabel: Record<string, string> = { thanks: 'Благодарность', event: 'Событие', poll: 'Опрос', post: 'Пост' };
  return (
    <Tip id="profile.tab.feed">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {posts.map(p => (
          <Card key={p.id} style={{ padding: '12px 14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{kindLabel[p.kind] || p.kind}</span>
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{new Date(p.created_at).toLocaleDateString('ru-RU')}</span>
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.5, whiteSpace: 'pre-wrap', color: 'var(--text)' }}>{p.text}</div>
          </Card>
        ))}
      </div>
    </Tip>
  );
}

// ── Documents tab ──────────────────────────────────────────────────────────────

function DocumentsTab({ userId, canEditAdmin }: { userId: string; canEditAdmin: boolean }) {
  const [state, setState] = useState<'loading' | 'pending' | 'ok'>('loading');
  const [docs, setDocs] = useState<DocItem[]>([]);
  const [act, setAct] = useState<'absence_act' | 'explanatory' | null>(null);
  const [uploadKind, setUploadKind] = useState('contract');
  const [visibleToEmployee, setVisibleToEmployee] = useState(true);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const printRef = useRef<HTMLIFrameElement | null>(null);

  const [f, setF] = useState({
    act_date: new Date().toISOString().slice(0, 10),
    absence_date: new Date().toISOString().slice(0, 10),
    time_from: '09:00', time_to: '18:00',
    reason: '', event_date: new Date().toISOString().slice(0, 10), text: '', compiled_by: '',
  });

  async function load() {
    setState('loading');
    const res = await fetch(`/kviz/api/profile/${userId}/documents`);
    const data = await res.json();
    if (data.sql_pending) { setState('pending'); return; }
    setDocs(data); setState('ok');
  }

  useEffect(() => { load(); }, [userId]);

  async function handleUpload(file: File) {
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('kind', uploadKind);
      form.append('visible_to_employee', String(visibleToEmployee));
      const res = await fetch(`/kviz/api/profile/${userId}/documents`, { method: 'POST', body: form });
      const data = await res.json();
      if (data.sql_pending) { setState('pending'); return; }
      if (!res.ok) throw new Error(data.error || 'Ошибка');
      toast.success('Файл загружен'); load();
    } catch (e: any) { toast.error(e.message || 'Ошибка'); } finally { setUploading(false); }
  }

  async function handleDelete(id: string) {
    const res = await fetch(`/kviz/api/profile/${userId}/documents/${id}`, { method: 'DELETE' });
    if (!res.ok) { toast.error('Ошибка удаления'); return; }
    toast.success('Удалено'); load();
  }

  async function handlePrint(code: 'absence_act' | 'explanatory') {
    const vars: Record<string, string> = {
      employee_name: '', position: '', act_date: f.act_date, compiled_by: f.compiled_by,
      ...(code === 'absence_act'
        ? { absence_date: f.absence_date, time_from: f.time_from, time_to: f.time_to, reason: f.reason }
        : { event_date: f.event_date, text: f.text }),
    };
    const r = await fetch(`/kviz/api/docs/render/${code}`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vars }),
    });
    if (!r.ok) { toast.error('Ошибка печати'); return; }
    const html = await r.text();
    if (!printRef.current) return;
    const ifr = printRef.current;
    ifr.srcdoc = html;
    ifr.onload = () => { ifr.contentWindow?.print(); ifr.onload = null; };
  }

  if (state === 'loading') return <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>;
  if (state === 'pending') return (
    <Card>
      <div style={{ color: 'var(--text-2)', fontSize: 14 }}>
        Таблица документов не создана. Выполните SQL-197 в Supabase SQL Editor.
      </div>
    </Card>
  );

  const docsByKind = DOC_KINDS.reduce((acc, k) => { acc[k] = docs.filter(d => d.kind === k); return acc; }, {} as Record<string, DocItem[]>);
  const inp197 = { style: { width: '100%', border: '1px solid var(--border)', borderRadius: 6, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box' as const, fontFamily: 'inherit' } };

  return (
    <Tip id="profile.tab.documents">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <iframe ref={printRef} style={{ display: 'none' }} title="print-doc" />

        {/* Upload section */}
        {canEditAdmin && (
          <Card>
            <div style={s.h3}>Загрузить документ</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, alignItems: 'center', marginBottom: 8 }}>
              <select style={{ ...s.inp, width: 'auto', fontSize: 13 }} value={uploadKind} onChange={e => setUploadKind(e.target.value)}>
                {DOC_KINDS.map(k => <option key={k} value={k}>{DOC_KIND_LABEL[k]}</option>)}
              </select>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={visibleToEmployee} onChange={e => setVisibleToEmployee(e.target.checked)} /> Видит сотрудник
              </label>
              <Tip id="profile.doc.upload">
                <button style={s.btnSm} onClick={() => fileRef.current?.click()} disabled={uploading}>
                  {uploading ? 'Загружаю…' : '+ Выбрать файл'}
                </button>
              </Tip>
              <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx" style={{ display: 'none' }}
                onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f); e.target.value = ''; }} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>PDF, изображения, DOCX, XLSX — до 10 МБ</div>
          </Card>
        )}

        {/* Print acts */}
        <Card>
          <div style={s.h3}>Акты и документы</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, marginBottom: 8 }}>
            <Tip id="profile.doc.print_act">
              <button onClick={() => setAct(a => a === 'absence_act' ? null : 'absence_act')}
                style={{ ...s.btnSm, background: act === 'absence_act' ? 'var(--primary-soft)' : 'var(--surface-2)', color: act === 'absence_act' ? 'var(--primary)' : 'var(--text)', border: `1px solid ${act === 'absence_act' ? 'var(--primary)' : 'var(--border)'}` }}>
                Акт об отсутствии
              </button>
            </Tip>
            <Tip id="profile.doc.print_act">
              <button onClick={() => setAct(a => a === 'explanatory' ? null : 'explanatory')}
                style={{ ...s.btnSm, background: act === 'explanatory' ? 'var(--primary-soft)' : 'var(--surface-2)', color: act === 'explanatory' ? 'var(--primary)' : 'var(--text)', border: `1px solid ${act === 'explanatory' ? 'var(--primary)' : 'var(--border)'}` }}>
                Объяснительная
              </button>
            </Tip>
          </div>
          {act && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 14, maxWidth: 480 }}>
              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Дата составления</label>
                    <input {...inp197} type="date" value={f.act_date} onChange={e => setF(x => ({ ...x, act_date: e.target.value }))} />
                  </div>
                  {act === 'absence_act' ? (
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Дата отсутствия</label>
                      <input {...inp197} type="date" value={f.absence_date} onChange={e => setF(x => ({ ...x, absence_date: e.target.value }))} />
                    </div>
                  ) : (
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Дата события</label>
                      <input {...inp197} type="date" value={f.event_date} onChange={e => setF(x => ({ ...x, event_date: e.target.value }))} />
                    </div>
                  )}
                </div>
                {act === 'absence_act' && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Время с</label>
                      <input {...inp197} type="time" value={f.time_from} onChange={e => setF(x => ({ ...x, time_from: e.target.value }))} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Время до</label>
                      <input {...inp197} type="time" value={f.time_to} onChange={e => setF(x => ({ ...x, time_to: e.target.value }))} />
                    </div>
                  </div>
                )}
                {act === 'absence_act' && (
                  <div>
                    <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Причина</label>
                    <input {...inp197} type="text" value={f.reason} onChange={e => setF(x => ({ ...x, reason: e.target.value }))} />
                  </div>
                )}
                {act === 'explanatory' && (
                  <div>
                    <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Текст объяснительной</label>
                    <textarea {...inp197} style={{ ...inp197.style, minHeight: 60, resize: 'vertical' as const }} value={f.text} onChange={e => setF(x => ({ ...x, text: e.target.value }))} />
                  </div>
                )}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Составил</label>
                  <input {...inp197} type="text" value={f.compiled_by} onChange={e => setF(x => ({ ...x, compiled_by: e.target.value }))} />
                </div>
                <button style={s.btn} onClick={() => handlePrint(act)}>Напечатать</button>
              </div>
            </div>
          )}
        </Card>

        {/* Document list by kind */}
        {DOC_KINDS.filter(k => docsByKind[k].length > 0).map(k => (
          <Card key={k}>
            <div style={s.h3}>{DOC_KIND_LABEL[k]}</div>
            {docsByKind[k].map(d => (
              <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                <div style={{ flex: 1, fontSize: 14, color: 'var(--text)' }}>{d.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-3)', whiteSpace: 'nowrap' as const }}>{new Date(d.created_at).toLocaleDateString('ru-RU')}</div>
                {d.url && <a href={d.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, color: 'var(--primary)' }}>Открыть</a>}
                {canEditAdmin && <button style={{ ...s.btnSm, fontSize: 12, padding: '3px 8px', color: 'var(--danger)' }} onClick={() => handleDelete(d.id)}>✕</button>}
              </div>
            ))}
          </Card>
        ))}
        {docs.length === 0 && !canEditAdmin && (
          <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет документов</div></Card>
        )}
      </div>
    </Tip>
  );
}

// ── Efficiency tab ─────────────────────────────────────────────────────────────

function EfficiencyTab({ userId }: { userId: string }) {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [month, setMonth] = useState(new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 7));

  useEffect(() => {
    setData(null);
    fetch(`/kviz/api/profile/${userId}/my-month?month=${month}`).then(r => r.json()).then(setData).catch(() => setData({}));
  }, [userId, month]);

  if (!data) return <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>;
  if ((data as any).no_mapping) return (
    <Card>
      <div style={{ color: 'var(--text-2)', fontSize: 14 }}>
        Нет сопоставления с Fitbase. Добавьте запись в таблицу <code>crm_fitbase_user_map</code> для этого сотрудника.
      </div>
    </Card>
  );

  const d = data as any;
  const planPct = d.plan_pct != null ? Math.round(d.plan_pct) : null;

  return (
    <Tip id="profile.tab.efficiency">
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <input type="month" value={month} onChange={e => setMonth(e.target.value)}
            style={{ ...s.inp, width: 'auto', fontSize: 14 }} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
          {d.fact_sales != null && (
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Продажи</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{Number(d.fact_sales).toLocaleString('ru-RU')} ₸</div>
              {planPct != null && <div style={{ fontSize: 12, color: planPct >= 100 ? 'var(--success)' : 'var(--warning)', marginTop: 4 }}>{planPct}% от плана</div>}
            </Card>
          )}
          {d.worked_count != null && (
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Смены</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{d.worked_count}{d.planned_count ? ` / ${d.planned_count}` : ''}</div>
            </Card>
          )}
          {d.task_done != null && d.task_total != null && (
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Задачи</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{d.task_done} / {d.task_total}</div>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>{d.task_total > 0 ? Math.round(d.task_done / d.task_total * 100) : 0}% выполнено</div>
            </Card>
          )}
          {d.trial_count != null && (
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Пробные</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{d.trial_count}</div>
            </Card>
          )}
          {d.conversion != null && (
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Конверсия</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{Math.round(d.conversion)}%</div>
            </Card>
          )}
        </div>
      </div>
    </Tip>
  );
}

// ── Time tab ───────────────────────────────────────────────────────────────────

function TimeTab({ userId }: { userId: string }) {
  const [from, setFrom] = useState(() => new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10));
  const [rows, setRows] = useState<ShiftRow[] | null>(null);

  useEffect(() => {
    setRows(null);
    fetch(`/kviz/api/profile/${userId}/shifts?from=${from}&to=${to}`).then(r => r.json()).then(setRows).catch(() => setRows([]));
  }, [userId, from, to]);

  const totalLate = rows ? rows.reduce((s, r) => s + (Number(r.late_minutes) || 0), 0) : 0;

  return (
    <Tip id="profile.tab.time">
      <div>
        <Card style={{ marginBottom: 12, padding: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, alignItems: 'center' }}>
            <label style={{ fontSize: 13, color: 'var(--text-2)' }}>С</label>
            <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={{ ...s.inp, width: 'auto', fontSize: 14 }} />
            <label style={{ fontSize: 13, color: 'var(--text-2)' }}>по</label>
            <input type="date" value={to} onChange={e => setTo(e.target.value)} style={{ ...s.inp, width: 'auto', fontSize: 14 }} />
          </div>
        </Card>
        {!rows ? (
          <div style={{ color: 'var(--text-3)', padding: 16 }}>Загрузка…</div>
        ) : rows.length === 0 ? (
          <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет смен за период</div></Card>
        ) : (
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            {totalLate > 0 && (
              <div style={{ padding: '8px 14px', background: 'var(--danger-soft)', borderBottom: '1px solid var(--border)', fontSize: 13, color: 'var(--danger)' }}>
                Опоздание за период: {totalLate} мин
              </div>
            )}
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--surface-2)' }}>
                    <th style={{ padding: '8px 12px', textAlign: 'left' as const, color: 'var(--text-3)', fontWeight: 600 }}>Дата</th>
                    <th style={{ padding: '8px 12px', textAlign: 'left' as const, color: 'var(--text-3)', fontWeight: 600 }}>Начало</th>
                    <th style={{ padding: '8px 12px', textAlign: 'left' as const, color: 'var(--text-3)', fontWeight: 600 }}>Конец</th>
                    <th style={{ padding: '8px 12px', textAlign: 'left' as const, color: 'var(--text-3)', fontWeight: 600 }}>Опоздание</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.shift_date} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 12px' }}>{new Date(r.shift_date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' })}</td>
                      <td style={{ padding: '8px 12px', color: 'var(--text-2)' }}>{fmtTime(r.started_at) || '—'}</td>
                      <td style={{ padding: '8px 12px', color: 'var(--text-2)' }}>{fmtTime(r.ended_at) || '—'}</td>
                      <td style={{ padding: '8px 12px', color: (r.late_minutes || 0) > 0 ? 'var(--danger)' : 'var(--text-3)' }}>
                        {(r.late_minutes || 0) > 0 ? `+${r.late_minutes} мин` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </Tip>
  );
}

// ── Reports tab ────────────────────────────────────────────────────────────────

function ReportsTab({ userId }: { userId: string }) {
  return (
    <Tip id="profile.tab.reports">
      <Card>
        <div style={s.h3}>Отчёты по сотруднику</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <a href={`/reports?manager=${userId}`}
            style={{ padding: '10px 14px', background: 'var(--surface-2)', borderRadius: 'var(--r-sm)', fontSize: 14, color: 'var(--primary)', textDecoration: 'none', display: 'block' }}>
            → Продажи по сотруднику
          </a>
          <a href={`/reports?section=attendance&user=${userId}`}
            style={{ padding: '10px 14px', background: 'var(--surface-2)', borderRadius: 'var(--r-sm)', fontSize: 14, color: 'var(--primary)', textDecoration: 'none', display: 'block' }}>
            → Смены и посещаемость
          </a>
        </div>
        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-3)' }}>
          Перейдите в «Отчёты» и укажите фильтр по сотруднику для детального анализа.
        </div>
      </Card>
    </Tip>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function ProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const perms = useContext(PermContext);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('profile');

  const isSelf = perms.userId === userId;

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(isSelf ? '/kviz/api/profile/me' : `/kviz/api/profile/${userId}`);
      if (res.status === 401) { window.parent.postMessage({ type: 'auth-required' }, '*'); return; }
      if (!res.ok) throw new Error(await res.text());
      setProfile(await res.json());
    } catch { toast.error('Не удалось загрузить профиль'); } finally { setLoading(false); }
  }

  useEffect(() => { if (userId) load(); }, [userId]);

  const ALL_TABS: { id: TabId; label: string }[] = [
    { id: 'profile',    label: 'Профиль' },
    { id: 'tasks',      label: 'Задачи' },
    { id: 'calendar',   label: 'Календарь' },
    { id: 'feed',       label: 'Лента' },
    { id: 'documents',  label: 'Документы' },
    { id: 'efficiency', label: 'Эффективность' },
    { id: 'time',       label: 'Время' },
    { id: 'reports',    label: 'Отчёты' },
  ];

  const visibleTabs = profile
    ? ALL_TABS.filter(t => !['documents', 'efficiency', 'time', 'reports'].includes(t.id) || profile.canViewPrivate)
    : ALL_TABS.slice(0, 1);

  // Overflow: on ≤640 show first 4, rest in "Ещё"
  const [moreOpen, setMoreOpen] = useState(false);
  const bp2 = useBreakpoint();
  const SHOW_COUNT = bp2 === 'phone' ? 4 : visibleTabs.length;
  const mainTabs = visibleTabs.slice(0, SHOW_COUNT);
  const moreTabs = visibleTabs.slice(SHOW_COUNT);

  if (loading) return (
    <PageFrame>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px', color: 'var(--text-3)', textAlign: 'center', paddingTop: 48 }}>Загрузка…</div>
    </PageFrame>
  );
  if (!profile) return (
    <PageFrame>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px', color: 'var(--text-3)', textAlign: 'center', paddingTop: 48 }}>Профиль не найден</div>
    </PageFrame>
  );

  return (
    <PageFrame>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px' }}>
        <PageHeader
          title={isSelf ? 'Мой профиль' : profile.display_name}
          actions={<button style={s.btnSm} onClick={() => navigate(-1)}>← Назад</button>}
        />

        {/* Tab bar */}
        <div style={{ position: 'relative', marginBottom: 20 }}>
          <div style={{ display: 'flex', gap: 2, borderBottom: '2px solid var(--border)', overflowX: 'auto', scrollbarWidth: 'none' as any }}>
            {mainTabs.map(tab => (
              <button key={tab.id} onClick={() => { setActiveTab(tab.id); setMoreOpen(false); }}
                style={{
                  padding: '10px 16px', border: 'none', background: 'none', cursor: 'pointer',
                  fontFamily: 'inherit', fontSize: 14, fontWeight: activeTab === tab.id ? 700 : 400,
                  color: activeTab === tab.id ? 'var(--primary)' : 'var(--text-2)',
                  borderBottom: activeTab === tab.id ? '2px solid var(--primary)' : '2px solid transparent',
                  marginBottom: -2, whiteSpace: 'nowrap' as const, flexShrink: 0,
                }}>
                {tab.label}
              </button>
            ))}
            {moreTabs.length > 0 && (
              <div style={{ position: 'relative', flexShrink: 0 }}>
                <button onClick={() => setMoreOpen(o => !o)}
                  style={{ padding: '10px 16px', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, color: 'var(--text-2)', marginBottom: -2, whiteSpace: 'nowrap' as const }}>
                  Ещё ▾
                </button>
                {moreOpen && (
                  <div style={{ position: 'absolute', top: '100%', left: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', zIndex: 100, minWidth: 160, boxShadow: 'var(--sh-2)' }}>
                    {moreTabs.map(tab => (
                      <button key={tab.id} onClick={() => { setActiveTab(tab.id); setMoreOpen(false); }}
                        style={{ display: 'block', width: '100%', padding: '10px 16px', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, textAlign: 'left' as const, color: activeTab === tab.id ? 'var(--primary)' : 'var(--text)', fontWeight: activeTab === tab.id ? 700 : 400 }}>
                        {tab.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Tab content */}
        {activeTab === 'profile' && (
          <ProfileTabContent profile={profile} isSelf={isSelf} onReload={load} />
        )}
        {activeTab === 'tasks' && userId && <TasksTab userId={userId} />}
        {activeTab === 'calendar' && userId && <CalendarTab userId={userId} shifts={profile.shifts} />}
        {activeTab === 'feed' && userId && <FeedTab userId={userId} />}
        {activeTab === 'documents' && userId && <DocumentsTab userId={userId} canEditAdmin={profile.canEditAdmin} />}
        {activeTab === 'efficiency' && userId && <EfficiencyTab userId={userId} />}
        {activeTab === 'time' && userId && <TimeTab userId={userId} />}
        {activeTab === 'reports' && userId && <ReportsTab userId={userId} />}
      </div>
    </PageFrame>
  );
}
