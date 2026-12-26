import { useEffect, useState, useContext, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { Card } from '../../components/ui/Card';
import { PageFrame } from '../../components/ui/PageFrame';
import { Avatar } from '../../components/ui/Avatar';
import { Tip } from '../../components/Tip';
import { toast } from '../../lib/toast';
import { PermContext } from '../../lib/permContext';
import { compressImage } from '../../lib/compressImage';
import { useBreakpoint } from '../../lib/useBreakpoint';
import CardWindow from './tasks/CardWindow';
import BpCardModal from './bp/BpCardModal';
import { BP_PROCESSES } from './bp/BpConfig';
import type { BpProcessConfig } from './bp/BpConfig';

type TabId = 'main' | 'tasks_cal' | 'feed_ach' | 'work' | 'docs' | 'security';

const TAB_HASH_MAP: Record<string, TabId> = {
  profile: 'main', tasks: 'tasks_cal', calendar: 'tasks_cal',
  feed: 'feed_ach', documents: 'docs', docs: 'docs',
  efficiency: 'work', time: 'work', reports: 'work',
  main: 'main', tasks_cal: 'tasks_cal', feed_ach: 'feed_ach', work: 'work', security: 'security',
};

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

interface AchievementRecord { id: string; created_at: string; revoked_at: string | null; comment: string | null; given_by_name: string | null; achievement: { code: string; name: string; emoji: string; color: string | null } }
interface TaskItem { id: string; title: string; column_id: string; due_at: string | null; is_done: boolean; priority: string | null; is_assignee: boolean; is_creator: boolean; is_watcher: boolean }
interface FeedPost { id: string; kind: string; text: string; created_at: string; author_name: string | null; files?: unknown[] }
interface DocItem { id: string; kind: string; title: string; file_name: string | null; url: string | null; created_at: string; created_by_name: string | null; doc_date: string | null; visible_to_employee: boolean }
interface ShiftRow { shift_date: string; started_at: string | null; ended_at: string | null; late_minutes: number | null; status: string }
interface BpCardItem { id: string; process: string; no: number; card_date: string; stage: string; data: Record<string, unknown> }

const KIND_LABEL: Record<string, string> = {
  phone: 'Телефон', email: 'E-mail', telegram: 'Telegram',
  whatsapp: 'WhatsApp', instagram: 'Instagram',
  vk: 'ВКонтакте', facebook: 'Facebook', tiktok: 'TikTok', site: 'Сайт',
  other: 'Другое',
};
const DOC_KIND_LABEL: Record<string, string> = {
  contract: 'Договор', id_card: 'Удостоверение', statement: 'Заявление',
  order: 'Приказ', absence_act: 'Акт об отсутствии',
  explanatory: 'Объяснительная', certificate: 'Справка', other: 'Прочее',
};
const DOC_KINDS = Object.keys(DOC_KIND_LABEL) as (keyof typeof DOC_KIND_LABEL)[];

const BP_PROCESS_LABEL: Record<string, string> = {
  z_report: 'Z-отчёт', shift_accept: 'Приём смены',
  expense: 'Расход (ЗРС)', client_statement: 'Заявление',
};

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
  const photoSize = isMobile ? 80 : 120;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '300px 1fr', gap: 16, alignItems: 'start' }}>
      {/* Left column — personal info */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Card>
          <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
            <div style={{ flexShrink: 0 }}>
              <Tip id="profile.photo">
                <Avatar photoUrl={profile.photo_url} name={profile.display_name} size={photoSize} online={profile.online} />
              </Tip>
              {isSelf && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button style={{ ...s.btnSm, fontSize: 11, padding: '3px 8px' }} onClick={() => fileRef.current?.click()}>Сменить</button>
                  {profile.photo_url && <button style={{ ...s.btnSm, fontSize: 11, padding: '3px 8px' }} onClick={() => deletePhoto().catch((e: any) => toast.error(e.message))}>Удалить</button>}
                  <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
                    onChange={async e => {
                      const f = e.target.files?.[0]; if (!f) return;
                      try { await uploadPhoto(f); } catch (err: any) { toast.error(err.message); }
                      e.target.value = '';
                    }} />
                </div>
              )}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{profile.display_name}</div>
              {profile.full_name && profile.full_name !== profile.display_name && (
                <div style={{ color: 'var(--text-2)', fontSize: 13, marginTop: 1 }}>{profile.full_name}</div>
              )}
              {profile.position_name && <div style={{ color: 'var(--text-3)', fontSize: 13, marginTop: 2 }}>{profile.position_name}</div>}
              <Tip id="profile.unit">
                {profile.units.length > 0
                  ? <div style={{ fontSize: 13, color: 'var(--accent)', fontWeight: 600, marginTop: 2 }}>{profile.units.map(u => u.name).join(', ')}</div>
                  : isSelf ? <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 2 }}>Отдел не указан</div>
                  : null}
              </Tip>
              <Tip id="profile.online">
                <div style={{ marginTop: 4, fontSize: 12, color: profile.online ? 'var(--success)' : 'var(--text-3)' }}>
                  {profile.online ? '● В сети' : profile.last_seen_at
                    ? `Был(а) ${new Date(profile.last_seen_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                    : 'Не в сети'}
                </div>
              </Tip>
            </div>
          </div>
        </Card>

        {/* Shift + tenure + bday */}
        <Tip id="profile.tab.profile">
          <Card>
            <div style={s.h3}>О сотруднике</div>
            <div style={s.row}>
              <span style={s.label}>Смена сегодня</span>
              <span style={s.val}>
                {profile.current_shift?.started_at ? `На смене с ${fmtTime(profile.current_shift.started_at)}` : 'Не на смене'}
                {isSelf && !profile.current_shift?.started_at && (
                  <a href="/crm/bp/checkin" target="_parent" style={{ marginLeft: 8, fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>Отметить →</a>
                )}
              </span>
            </div>
            {profile.hired_on && <div style={s.row}><span style={s.label}>В команде с</span><span style={s.val}>{fmtDate(profile.hired_on)}</span></div>}
            {profile.birth_date && (
              <div style={s.row}>
                <span style={s.label}>День рождения</span>
                <span style={s.val}>{new Date(profile.birth_date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</span>
              </div>
            )}
            {profile.supervisor && (
              <div style={{ ...s.row, marginTop: 4 }}>
                <span style={s.label}>Руководитель</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Avatar photoUrl={profile.supervisor.photo_url} name={profile.supervisor.display_name} size={22} />
                  <span style={s.val}>{profile.supervisor.display_name}</span>
                </div>
              </div>
            )}
          </Card>
        </Tip>
      </div>

      {/* Right column — achievements/thanks/tasks/monthly + contact info */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Achievements shelf */}
        <AchievementsShelf userId={profile.id} isSelf={isSelf} />
        {/* Thanks */}
        {(profile.thanks_count > 0 || isSelf) && (
          <Card>
            <Tip id="profile.thanks">
              <div style={s.h3}>Благодарности{profile.thanks_count > 0 ? ` (${profile.thanks_count})` : ''}</div>
            </Tip>
            {profile.thanks.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Нет благодарностей</div>
            ) : profile.thanks.slice(0, 5).map(t => (
              <div key={t.id} style={{ marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{t.author_name} · {new Date(t.created_at).toLocaleDateString('ru-RU')}</div>
                <div style={{ fontSize: 14, marginTop: 3 }}>{t.text}</div>
              </div>
            ))}
          </Card>
        )}
        {/* 5 nearest tasks */}
        <TasksSnippet userId={profile.id} isSelf={isSelf} canViewPrivate={profile.canViewPrivate} />
        {/* Monthly summary */}
        <MonthSummary userId={profile.id} isSelf={isSelf} canViewPrivate={profile.canViewPrivate} />
        {/* Contact info */}
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div style={s.h3}>Контакты</div>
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

        {(profile.about || profile.preferences || profile.subordinates.length > 0) && (
          <Card>
            <div style={s.h3}>О сотруднике</div>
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
            {profile.subordinates.length > 0 && (
              <div>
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
          </Card>
        )}
      </div>
    </div>
  );
}

// ── Tasks tab ──────────────────────────────────────────────────────────────────

function TasksTab({ userId, isSelf }: { userId: string; isSelf: boolean }) {
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [mode, setMode] = useState<'assignee' | 'creator' | 'watcher'>('assignee');
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/tasks`).then(r => r.json()).then(d => {
      if (!Array.isArray(d)) setTasks([]);
      else setTasks(d as TaskItem[]);
    }).catch(() => setTasks([]));
  }, [userId]);

  if (!tasks) return <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>;

  const today = new Date().toISOString().slice(0, 10);
  const byMode = {
    assignee: tasks.filter(t => t.is_assignee),
    creator:  tasks.filter(t => t.is_creator),
    watcher:  tasks.filter(t => t.is_watcher),
  };
  const shown = byMode[mode];

  const prefix = isSelf ? 'Мои' : '';
  const tabs: { key: typeof mode; label: string }[] = [
    { key: 'assignee', label: `${prefix ? prefix + ' ' : ''}задачи (${byMode.assignee.length})` },
    { key: 'creator',  label: `Поставленные мной (${byMode.creator.length})` },
    { key: 'watcher',  label: `Наблюдаю (${byMode.watcher.length})` },
  ];

  return (
    <Tip id="profile.tab.tasks">
      {openTaskId && (
        <CardWindow cardId={openTaskId} canEdit canStatus onClose={() => setOpenTaskId(null)} />
      )}
      <div>
        <div style={{ display: 'flex', gap: 4, marginBottom: 12, flexWrap: 'wrap' as const }}>
          {tabs.map(tab => (
            <button key={tab.key} onClick={() => setMode(tab.key)}
              style={{ padding: '5px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
                background: mode === tab.key ? 'var(--seg-on-bg)' : 'var(--surface-2)',
                color: mode === tab.key ? 'var(--seg-on-text)' : 'var(--text-2)', fontWeight: mode === tab.key ? 700 : 500 }}>
              {tab.label}
            </button>
          ))}
        </div>
        {shown.length === 0 ? (
          <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет задач</div></Card>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {shown.map(t => {
              const overdue = !t.is_done && t.due_at && t.due_at.slice(0, 10) < today;
              return (
                <Card key={t.id} style={{ padding: '10px 14px', cursor: 'pointer' }} onClick={() => setOpenTaskId(t.id)}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 15, opacity: t.is_done ? 0.4 : 1, color: t.is_done ? 'var(--success)' : 'var(--text-3)' }}>{t.is_done ? '✓' : '○'}</span>
                    <div style={{ flex: 1, textDecoration: t.is_done ? 'line-through' : 'none', color: t.is_done ? 'var(--text-3)' : 'var(--text)', fontSize: 14 }}>{t.title as string}</div>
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
        )}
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
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/tasks`).then(r => r.json()).then(d => {
      if (Array.isArray(d)) setTasks(d as TaskItem[]);
    }).catch(() => {});
  }, [userId]);

  const shiftSet = new Set(shifts.map(s => s.date));
  const tasksByDay: Record<string, TaskItem[]> = {};
  tasks.forEach(t => { if (t.due_at) { const d = t.due_at.slice(0, 10); (tasksByDay[d] = tasksByDay[d] || []).push(t); } });

  const firstDay = new Date(year, month, 1).getDay();
  const startOffset = (firstDay + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(startOffset).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);

  const todayStr = now.toISOString().slice(0, 10);
  const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`;

  function prevMonth() { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); }
  function nextMonth() { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); }

  const monthNames = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

  const dayShift = selectedDay ? shifts.find(s => s.date === selectedDay) : null;
  const dayTasks = selectedDay ? (tasksByDay[selectedDay] || []) : [];

  return (
    <Tip id="profile.tab.calendar">
      {openTaskId && <CardWindow cardId={openTaskId} canEdit canStatus onClose={() => setOpenTaskId(null)} />}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
              const taskCount = (tasksByDay[dateStr] || []).length;
              const isToday = dateStr === todayStr;
              const isSelected = dateStr === selectedDay;
              return (
                <div key={i} onClick={() => setSelectedDay(isSelected ? null : dateStr)}
                  style={{ padding: '6px 2px', borderRadius: 6, cursor: 'pointer',
                    background: isSelected ? 'var(--accent)' : isToday ? 'var(--primary-soft)' : undefined,
                    outline: isSelected ? '2px solid var(--accent)' : undefined }}>
                  <div style={{ fontSize: 13, fontWeight: isToday || isSelected ? 700 : 400,
                    color: isSelected ? '#fff' : isToday ? 'var(--primary)' : 'var(--text)' }}>{day}</div>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 2, marginTop: 2 }}>
                    {hasShift && <span style={{ width: 6, height: 6, borderRadius: '50%', background: isSelected ? '#fff' : 'var(--success)', display: 'inline-block' }} />}
                    {taskCount > 0 && <span style={{ width: 6, height: 6, borderRadius: '50%', background: isSelected ? '#fff' : 'var(--accent)', display: 'inline-block' }} />}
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
        {selectedDay && (
          <Card>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>
              {new Date(selectedDay + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long' })}
            </div>
            {dayShift && (
              <div style={{ fontSize: 13, color: 'var(--success)', marginBottom: 8 }}>
                Смена: {fmtTime(dayShift.started_at) || '—'}{dayShift.started_at && ' — '}{fmtTime((dayShift as Shift & { ended_at?: string | null }).ended_at ?? null) || (dayShift.started_at ? 'ещё идёт' : '')}
              </div>
            )}
            {dayTasks.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {dayTasks.map(t => (
                  <div key={t.id} onClick={() => setOpenTaskId(t.id)}
                    style={{ padding: '6px 10px', borderRadius: 'var(--r-sm)', background: 'var(--surface-2)', cursor: 'pointer', fontSize: 13,
                      textDecoration: t.is_done ? 'line-through' : 'none', color: t.is_done ? 'var(--text-3)' : 'var(--text)' }}>
                    {t.is_done ? '✓ ' : '○ '}{t.title}
                  </div>
                ))}
              </div>
            ) : !dayShift ? (
              <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Нет событий</div>
            ) : null}
          </Card>
        )}
      </div>
    </Tip>
  );
}

// ── Feed tab ───────────────────────────────────────────────────────────────────

function FeedTab({ userId, isSelf }: { userId: string; isSelf: boolean }) {
  const [mode, setMode] = useState<'posts' | 'mentions'>('posts');
  const [posts, setPosts] = useState<FeedPost[] | null>(null);

  useEffect(() => {
    setPosts(null);
    fetch(`/kviz/api/profile/${userId}/feed?mode=${mode}`).then(r => r.json()).then(d => {
      setPosts(Array.isArray(d) ? d : []);
    }).catch(() => setPosts([]));
  }, [userId, mode]);

  const kindLabel: Record<string, string> = { thanks: 'Благодарность', event: 'Событие', poll: 'Опрос', post: 'Пост' };
  return (
    <Tip id="profile.tab.feed">
      <div>
        <div style={{ display: 'flex', gap: 4, marginBottom: 12 }}>
          {(['posts', 'mentions'] as const).map(m => (
            <button key={m} onClick={() => setMode(m)}
              style={{ padding: '5px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
                background: mode === m ? 'var(--seg-on-bg)' : 'var(--surface-2)',
                color: mode === m ? 'var(--seg-on-text)' : 'var(--text-2)', fontWeight: mode === m ? 700 : 500 }}>
              {m === 'posts' ? (isSelf ? 'Мои посты' : 'Посты') : 'Упоминания'}
            </button>
          ))}
        </div>
        {!posts ? (
          <div style={{ color: 'var(--text-3)', padding: 16 }}>Загрузка…</div>
        ) : posts.length === 0 ? (
          <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет записей</div></Card>
        ) : (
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
        )}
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
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadDocDate, setUploadDocDate] = useState('');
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
      if (uploadTitle.trim()) form.append('title', uploadTitle.trim());
      if (uploadDocDate) form.append('doc_date', uploadDocDate);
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
            <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 8, marginBottom: 8, alignItems: 'center' }}>
              <select style={{ ...s.inp, width: 'auto', fontSize: 13 }} value={uploadKind} onChange={e => setUploadKind(e.target.value)}>
                {DOC_KINDS.map(k => <option key={k} value={k}>{DOC_KIND_LABEL[k]}</option>)}
              </select>
              <input style={{ ...s.inp, width: 180, fontSize: 14 }} placeholder="Название (необязательно)"
                value={uploadTitle} onChange={e => setUploadTitle(e.target.value)} />
              <input type="date" style={{ ...s.inp, width: 'auto', fontSize: 14 }}
                value={uploadDocDate} onChange={e => setUploadDocDate(e.target.value)} />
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
                <div style={{ flex: 1, fontSize: 14, color: 'var(--text)' }}>{d.title || d.file_name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-3)', whiteSpace: 'nowrap' as const }}>
                  {d.doc_date ? new Date(d.doc_date + 'T12:00:00').toLocaleDateString('ru-RU') : new Date(d.created_at).toLocaleDateString('ru-RU')}
                </div>
                {d.created_by_name && <div style={{ fontSize: 11, color: 'var(--text-3)', whiteSpace: 'nowrap' as const }}>{d.created_by_name}</div>}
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

function EfficiencyTab({ userId, isSelf }: { userId: string; isSelf: boolean }) {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [month, setMonth] = useState(new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 7));

  useEffect(() => {
    setData(null);
    fetch(`/kviz/api/profile/${userId}/my-month?month=${month}`).then(r => r.json()).then(setData).catch(() => setData({}));
  }, [userId, month]);

  function prevMonth() {
    const [yr, mo] = month.split('-').map(Number);
    const pMo = mo === 1 ? 12 : mo - 1;
    const pYr = mo === 1 ? yr - 1 : yr;
    setMonth(`${pYr}-${String(pMo).padStart(2, '0')}`);
  }
  function nextMonth() {
    const [yr, mo] = month.split('-').map(Number);
    const nMo = mo === 12 ? 1 : mo + 1;
    const nYr = mo === 12 ? yr + 1 : yr;
    setMonth(`${nYr}-${String(nMo).padStart(2, '0')}`);
  }

  const monthNames = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
  const [yr, mo] = month.split('-').map(Number);
  const monthLabel = `${monthNames[mo - 1]} ${yr}`;

  const d = (data || {}) as Record<string, unknown>;

  function salesDelta(): string | null {
    if (d.fact_sales == null || d.prev_fact_sales == null) return null;
    const diff = Number(d.fact_sales) - Number(d.prev_fact_sales);
    if (diff === 0) return 'как прошлый месяц';
    return `${diff > 0 ? '+' : ''}${diff.toLocaleString('ru-RU')} ₸ к прошлому`;
  }

  return (
    <Tip id="profile.tab.efficiency">
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <button style={s.btnSm} onClick={prevMonth}>‹</button>
          <div style={{ flex: 1, textAlign: 'center', fontWeight: 700, fontSize: 15 }}>{monthLabel}</div>
          <button style={s.btnSm} onClick={nextMonth}>›</button>
        </div>
        {!data ? (
          <div style={{ color: 'var(--text-3)', padding: 16 }}>Загрузка…</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Продажи</div>
              {d.fact_sales != null ? (
                <>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{Number(d.fact_sales).toLocaleString('ru-RU')} ₸</div>
                  {salesDelta() && <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>{salesDelta()}</div>}
                </>
              ) : <div style={{ fontSize: 14, color: 'var(--text-3)' }}>Нет данных</div>}
            </Card>
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Задачи</div>
              {d.task_total != null ? (
                <>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{d.task_done as number} / {d.task_total as number}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                    {(d.task_total as number) > 0 ? Math.round((d.task_done as number) / (d.task_total as number) * 100) : 0}% выполнено
                  </div>
                </>
              ) : <div style={{ fontSize: 14, color: 'var(--text-3)' }}>Нет данных</div>}
            </Card>
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Конверсия</div>
              <div style={{ fontSize: 14, color: 'var(--text-3)' }}>Нет данных</div>
            </Card>
            <Card style={{ padding: 14 }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Продления</div>
              <div style={{ fontSize: 14, color: 'var(--text-3)' }}>Нет данных</div>
            </Card>
          </div>
        )}
      </div>
    </Tip>
  );
}

// ── Time tab ───────────────────────────────────────────────────────────────────

function TimeTab({ userId }: { userId: string }) {
  const now = new Date(Date.now() + 5 * 3600_000);
  const [year, setYear] = useState(now.getUTCFullYear());
  const [month, setMonth] = useState(now.getUTCMonth() + 1); // 1-based
  const [rows, setRows] = useState<ShiftRow[] | null>(null);

  const monthStr = `${year}-${String(month).padStart(2, '0')}`;
  const dim = new Date(year, month, 0).getDate();
  const from = `${monthStr}-01`;
  const to   = `${monthStr}-${String(dim).padStart(2, '0')}`;

  useEffect(() => {
    setRows(null);
    fetch(`/kviz/api/profile/${userId}/shifts?from=${from}&to=${to}`).then(r => r.json()).then(setRows).catch(() => setRows([]));
  }, [userId, from, to]);

  function prevMonth() { if (month === 1) { setMonth(12); setYear(y => y - 1); } else setMonth(m => m - 1); }
  function nextMonth() { if (month === 12) { setMonth(1); setYear(y => y + 1); } else setMonth(m => m + 1); }

  const monthNames = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

  function shiftHours(r: ShiftRow): number | null {
    if (!r.started_at || !r.ended_at) return null;
    const [sh, sm] = r.started_at.split(':').map(Number);
    const [eh, em] = r.ended_at.split(':').map(Number);
    const mins = (eh * 60 + em) - (sh * 60 + sm);
    return mins > 0 ? Math.round(mins / 6) / 10 : null; // round to 1 decimal
  }

  const totalHours = rows ? rows.reduce((s, r) => s + (shiftHours(r) || 0), 0) : 0;
  const totalLate = rows ? rows.reduce((s, r) => s + (Number(r.late_minutes) || 0), 0) : 0;
  const lateCount = rows ? rows.filter(r => (r.late_minutes || 0) > 0).length : 0;

  return (
    <Tip id="profile.tab.time">
      <div>
        <Card style={{ marginBottom: 12, padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button style={s.btnSm} onClick={prevMonth}>‹</button>
            <div style={{ flex: 1, textAlign: 'center', fontWeight: 700, fontSize: 15 }}>{monthNames[month - 1]} {year}</div>
            <button style={s.btnSm} onClick={nextMonth}>›</button>
          </div>
        </Card>
        {!rows ? (
          <div style={{ color: 'var(--text-3)', padding: 16 }}>Загрузка…</div>
        ) : rows.length === 0 ? (
          <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет смен за месяц</div></Card>
        ) : (
          <>
            <Card style={{ marginBottom: 12, padding: 12 }}>
              <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' as const }}>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Отработано</div>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{Math.round(totalHours * 10) / 10} ч</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Смен</div>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{rows.length}</div>
                </div>
                {totalLate > 0 && (
                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Опоздания</div>
                    <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--danger)' }}>{lateCount} раз · {totalLate} мин</div>
                  </div>
                )}
              </div>
            </Card>
            <Card style={{ padding: 0, overflow: 'hidden' }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: 'var(--surface-2)' }}>
                      {['Дата','Начало','Конец','Часы','Опоздание'].map(h => (
                        <th key={h} style={{ padding: '8px 10px', textAlign: 'left' as const, color: 'var(--text-3)', fontWeight: 600, whiteSpace: 'nowrap' as const }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(r => {
                      const h = shiftHours(r);
                      const noEnd = r.started_at && !r.ended_at;
                      return (
                        <tr key={r.shift_date} style={{ borderTop: '1px solid var(--border)' }}>
                          <td style={{ padding: '7px 10px' }}>{new Date(r.shift_date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' })}</td>
                          <td style={{ padding: '7px 10px', color: 'var(--text-2)' }}>{fmtTime(r.started_at) || '—'}</td>
                          <td style={{ padding: '7px 10px', color: noEnd ? 'var(--warning)' : 'var(--text-2)' }}>
                            {noEnd ? 'не закрыта' : fmtTime(r.ended_at) || '—'}
                          </td>
                          <td style={{ padding: '7px 10px', color: 'var(--text-2)' }}>{h != null ? `${h} ч` : '—'}</td>
                          <td style={{ padding: '7px 10px', color: (r.late_minutes || 0) > 0 ? 'var(--danger)' : 'var(--text-3)' }}>
                            {(r.late_minutes || 0) > 0 ? `+${r.late_minutes} мин` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )}
      </div>
    </Tip>
  );
}

// ── Reports tab ────────────────────────────────────────────────────────────────

function ReportsTab({ userId }: { userId: string }) {
  const [cards, setCards] = useState<BpCardItem[] | null>(null);
  const [openBp, setOpenBp] = useState<{ id: string; cfg: BpProcessConfig } | null>(null);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/bp-cards`).then(r => r.json()).then(d => {
      setCards(Array.isArray(d) ? d : []);
    }).catch(() => setCards([]));
  }, [userId]);

  const BP_STAGE_LABELS: Record<string, string> = {
    draft: 'Черновик', pending: 'На согласовании', approved: 'Согласовано',
    rejected: 'Отклонено', clarify: 'Выяснение', in_work: 'В работе',
  };

  return (
    <Tip id="profile.tab.reports">
      {openBp && (
        <BpCardModal cardId={openBp.id} initialCard={null} cfg={openBp.cfg}
          onClose={() => setOpenBp(null)} onRefresh={() => {}} />
      )}
      <div>
        {!cards ? (
          <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>
        ) : cards.length === 0 ? (
          <Card><div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет карточек БП</div></Card>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {cards.map(c => {
              const cfg = BP_PROCESSES.find(p => p.key === c.process);
              const amount = (c.data?.amount ?? c.data?.total_cash ?? null) as number | null;
              return (
                <Card key={c.id} style={{ padding: '10px 14px', cursor: cfg ? 'pointer' : 'default' }}
                  onClick={() => cfg && setOpenBp({ id: c.id, cfg })}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const }}>
                    <span style={{ fontSize: 12, color: 'var(--text-3)', whiteSpace: 'nowrap' as const }}>
                      {new Date(c.card_date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}
                    </span>
                    <span style={{ fontSize: 13, color: 'var(--text-2)', whiteSpace: 'nowrap' as const }}>
                      {BP_PROCESS_LABEL[c.process] || c.process} №{c.no}
                    </span>
                    <span style={{ flex: 1 }} />
                    {amount != null && (
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{Number(amount).toLocaleString('ru-RU')} ₸</span>
                    )}
                    <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 20, background: 'var(--surface-2)', color: 'var(--text-3)' }}>
                      {BP_STAGE_LABELS[c.stage] || c.stage}
                    </span>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </Tip>
  );
}

// ── Achievements shelf ─────────────────────────────────────────────────────────

function AchievementsShelf({ userId, isSelf }: { userId: string; isSelf: boolean }) {
  const [ach, setAch] = useState<AchievementRecord[] | 'err' | null>(null);

  useEffect(() => {
    fetch(`/kviz/api/profile/${userId}/achievements`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => setAch(Array.isArray(d) ? d : []))
      .catch(() => setAch('err'));
  }, [userId]);

  if (!ach || ach === 'err') return null;
  const active = ach.filter(a => !a.revoked_at);
  if (active.length === 0 && !isSelf) return null;

  const counts: Record<string, number> = {};
  active.forEach(a => { counts[a.achievement.code] = (counts[a.achievement.code] || 0) + 1; });
  const seen = new Set<string>();
  const deduped = active.filter(a => { if (seen.has(a.achievement.code)) return false; seen.add(a.achievement.code); return true; });

  return (
    <Tip id="profile.achievements">
      <Card>
        <div style={s.h3}>Достижения</div>
        {deduped.length === 0 ? (
          isSelf ? <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Пока нет достижений — они появятся здесь, когда коллеги отметят ваш вклад 🏆</div> : null
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {deduped.map(a => (
              <div key={a.id}
                title={`${a.achievement.name}${a.comment ? ' — ' + a.comment : ''}${a.given_by_name ? '\nОт: ' + a.given_by_name : ''}`}
                style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 20,
                  border: `1px solid ${a.achievement.color || 'var(--border)'}`,
                  background: 'var(--surface-2)', fontSize: 13, cursor: 'default' }}>
                <span style={{ fontSize: 18 }}>{a.achievement.emoji}</span>
                <span style={{ fontWeight: 600 }}>{a.achievement.name}</span>
                {counts[a.achievement.code] > 1 && <span style={{ fontSize: 11, color: 'var(--text-3)' }}>×{counts[a.achievement.code]}</span>}
              </div>
            ))}
          </div>
        )}
      </Card>
    </Tip>
  );
}

// ── Tasks snippet ──────────────────────────────────────────────────────────────

function TasksSnippet({ userId, isSelf, canViewPrivate }: { userId: string; isSelf: boolean; canViewPrivate: boolean }) {
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  useEffect(() => {
    if (!isSelf && !canViewPrivate) return;
    fetch(`/kviz/api/profile/${userId}/tasks`)
      .then(r => r.json()).then(d => setTasks(Array.isArray(d) ? d : []))
      .catch(() => setTasks([]));
  }, [userId]);

  if (!isSelf && !canViewPrivate) return null;
  if (!tasks) return null;

  const today = new Date().toISOString().slice(0, 10);
  const upcoming = tasks
    .filter(t => !t.is_done && t.is_assignee)
    .sort((a, b) => {
      if (!a.due_at && !b.due_at) return 0;
      if (!a.due_at) return 1;
      if (!b.due_at) return -1;
      return a.due_at.localeCompare(b.due_at);
    }).slice(0, 5);

  if (upcoming.length === 0) return null;

  return (
    <>
      {openTaskId && <CardWindow cardId={openTaskId} canEdit canStatus onClose={() => setOpenTaskId(null)} />}
      <Card>
        <div style={s.h3}>Ближайшие задачи</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {upcoming.map(t => {
            const overdue = t.due_at && t.due_at.slice(0, 10) < today;
            return (
              <div key={t.id} onClick={() => setOpenTaskId(t.id)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', cursor: 'pointer', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 11, color: 'var(--text-3)' }}>○</span>
                <div style={{ flex: 1, fontSize: 13 }}>{t.title}</div>
                {t.due_at && (
                  <span style={{ fontSize: 12, whiteSpace: 'nowrap' as const, color: overdue ? 'var(--danger)' : 'var(--text-3)' }}>
                    {new Date(t.due_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    </>
  );
}

// ── Month summary ──────────────────────────────────────────────────────────────

function MonthSummary({ userId, isSelf, canViewPrivate }: { userId: string; isSelf: boolean; canViewPrivate: boolean }) {
  const curMonth = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 7);
  const [data, setData] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (!isSelf && !canViewPrivate) return;
    fetch(`/kviz/api/profile/${userId}/my-month?month=${curMonth}`)
      .then(r => r.json()).then(setData).catch(() => setData({}));
  }, [userId]);

  if (!isSelf && !canViewPrivate) return null;
  if (!data) return null;

  const d = data as Record<string, unknown>;
  if (d.fact_sales == null && d.task_total == null) return null;

  const monthNames = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
  const mo = Number(curMonth.split('-')[1]);

  return (
    <Card>
      <div style={s.h3}>Итоги месяца: {monthNames[mo - 1]}</div>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' as const }}>
        {d.fact_sales != null && (
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Продажи</div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{Number(d.fact_sales).toLocaleString('ru-RU')} ₸</div>
          </div>
        )}
        {d.task_total != null && (
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-3)' }}>Задачи</div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{d.task_done as number} / {d.task_total as number}</div>
          </div>
        )}
      </div>
    </Card>
  );
}

// ── Tasks + calendar tab ───────────────────────────────────────────────────────

function TasksCalTab({ userId, isSelf, shifts }: { userId: string; isSelf: boolean; shifts: Shift[] }) {
  const [view, setView] = useState<'list' | 'calendar'>('list');
  return (
    <div>
      <div style={{ display: 'flex', gap: 4, marginBottom: 16 }}>
        {(['list', 'calendar'] as const).map(v => (
          <button key={v} onClick={() => setView(v)}
            style={{ padding: '5px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', cursor: 'pointer',
              fontFamily: 'inherit', fontSize: 13,
              background: view === v ? 'var(--seg-on-bg)' : 'var(--surface-2)',
              color: view === v ? 'var(--seg-on-text)' : 'var(--text-2)', fontWeight: view === v ? 700 : 500 }}>
            {v === 'list' ? 'Список' : 'Календарь'}
          </button>
        ))}
      </div>
      {view === 'list' ? <TasksTab userId={userId} isSelf={isSelf} /> : <CalendarTab userId={userId} shifts={shifts} />}
    </div>
  );
}

// ── Feed + achievements tab ────────────────────────────────────────────────────

function FeedAchTab({ userId, isSelf }: { userId: string; isSelf: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <AchievementsShelf userId={userId} isSelf={isSelf} />
      <FeedTab userId={userId} isSelf={isSelf} />
    </div>
  );
}

// ── Work tab ──────────────────────────────────────────────────────────────────

function WorkTab({ userId, isSelf }: { userId: string; isSelf: boolean }) {
  const [sub, setSub] = useState<'efficiency' | 'time' | 'reports'>('efficiency');
  const labels: { key: typeof sub; label: string }[] = [
    { key: 'efficiency', label: 'Эффективность' },
    { key: 'time',       label: 'Время и смены' },
    { key: 'reports',    label: 'Карточки БП' },
  ];
  return (
    <div>
      <div style={{ display: 'flex', gap: 4, marginBottom: 16, flexWrap: 'wrap' as const }}>
        {labels.map(l => (
          <button key={l.key} onClick={() => setSub(l.key)}
            style={{ padding: '5px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', cursor: 'pointer',
              fontFamily: 'inherit', fontSize: 13,
              background: sub === l.key ? 'var(--seg-on-bg)' : 'var(--surface-2)',
              color: sub === l.key ? 'var(--seg-on-text)' : 'var(--text-2)', fontWeight: sub === l.key ? 700 : 500 }}>
            {l.label}
          </button>
        ))}
      </div>
      {sub === 'efficiency' && <EfficiencyTab userId={userId} isSelf={isSelf} />}
      {sub === 'time' && <TimeTab userId={userId} />}
      {sub === 'reports' && <ReportsTab userId={userId} />}
    </div>
  );
}

// ── Security tab ───────────────────────────────────────────────────────────────

function SecurityTab() {
  const [emailStatus, setEmailStatus] = useState<{ email: string | null; email_verified_at: string | null; pending_email?: string | null } | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'view' | 'code'>('view');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function load() {
    const r = await fetch('/kviz/api/me/email', { credentials: 'include' });
    if (r.ok) { const d = await r.json(); setEmailStatus(d); setNewEmail(d.email || ''); }
  }

  useEffect(() => { load(); }, []);

  async function sendCode() {
    if (!newEmail) { setMsg('Введите адрес почты'); return; }
    setBusy(true); setMsg('');
    const r = await fetch('/kviz/api/me/email', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: newEmail }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) { setStep('code'); setMsg('Код отправлен на ' + newEmail); }
    else setMsg(d.error || 'Ошибка');
  }

  async function confirmCode() {
    if (!code) { setMsg('Введите код'); return; }
    setBusy(true); setMsg('');
    const r = await fetch('/kviz/api/me/email/confirm', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) { setStep('view'); setCode(''); setMsg('✓ Почта подтверждена'); void load(); }
    else setMsg(d.error || 'Неверный или истёкший код');
  }

  return (
    <Card>
      <div style={{ maxWidth: 480 }}>
        <div style={s.h3}>Почта для входа</div>
        {emailStatus && emailStatus.email && (
          <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
            Текущая: <strong>{emailStatus.email}</strong>{' '}
            {emailStatus.email_verified_at
              ? <span style={{ color: 'var(--success,#16a34a)' }}>✓ подтверждена</span>
              : <span style={{ color: 'var(--warning,#d97706)' }}>не подтверждена</span>}
          </div>
        )}
        {step === 'view' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
            <input style={{ ...s.inp, flex: 1, minWidth: 220 }} type="email" value={newEmail}
              onChange={e => { setNewEmail(e.target.value); setMsg(''); }}
              placeholder="Введите e-mail" />
            <button style={s.btn} onClick={sendCode} disabled={busy}>{busy ? '…' : 'Подтвердить'}</button>
          </div>
        )}
        {step === 'code' && (
          <div>
            <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 8 }}>Введите 6-значный код из письма:</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
              <input style={{ ...s.inp, width: 140 }} type="text" inputMode="numeric" maxLength={6} value={code}
                onChange={e => { setCode(e.target.value.replace(/\D/g, '')); setMsg(''); }}
                placeholder="123456" autoFocus />
              <button style={s.btn} onClick={confirmCode} disabled={busy}>{busy ? '…' : 'Подтвердить'}</button>
              <button style={s.btnSm} onClick={() => { setStep('view'); setCode(''); setMsg(''); }}>Изменить почту</button>
            </div>
          </div>
        )}
        {msg && <div style={{ marginTop: 10, fontSize: 13, color: msg.startsWith('✓') ? 'var(--success,#16a34a)' : 'var(--danger)' }}>{msg}</div>}
        <div style={{ marginTop: 16, fontSize: 12, color: 'var(--text-3)' }}>
          Почта нужна для восстановления пароля по ссылке. Администратор не видит ваш пароль.
        </div>
      </div>
    </Card>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function ProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const perms = useContext(PermContext);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('main');

  const isSelf = perms.userId === userId;

  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash && TAB_HASH_MAP[hash]) setActiveTab(TAB_HASH_MAP[hash]);
  }, []);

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
    { id: 'main',      label: 'Профиль' },
    { id: 'tasks_cal', label: 'Задачи и календарь' },
    { id: 'feed_ach',  label: 'Лента' },
    { id: 'work',      label: 'Работа' },
    { id: 'docs',      label: 'Документы' },
    ...(isSelf ? [{ id: 'security' as TabId, label: 'Вход и безопасность' }] : []),
  ];

  const visibleTabs = profile
    ? ALL_TABS.filter(t => !['docs', 'work'].includes(t.id) || profile.canViewPrivate)
    : ALL_TABS.slice(0, 1);

  // Overflow: on ≤640 show first 4, rest in "Ещё"
  const [moreOpen, setMoreOpen] = useState(false);
  const bp2 = useBreakpoint();
  const SHOW_COUNT = bp2 === 'phone' ? 4 : visibleTabs.length;
  const mainTabs = visibleTabs.slice(0, SHOW_COUNT);
  const moreTabs = visibleTabs.slice(SHOW_COUNT);

  if (loading) return (
    <PageFrame>
      <div style={{ padding: '24px 16px', color: 'var(--text-3)', textAlign: 'center', paddingTop: 48 }}>Загрузка…</div>
    </PageFrame>
  );
  if (!profile) return (
    <PageFrame>
      <div style={{ padding: '24px 16px', color: 'var(--text-3)', textAlign: 'center', paddingTop: 48 }}>Профиль не найден</div>
    </PageFrame>
  );

  return (
    <PageFrame>
      <div style={{ padding: '24px 16px' }}>

        {/* Tab bar */}
        <div style={{ position: 'relative', marginBottom: 20 }}>
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto', scrollbarWidth: 'none' as any, background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 4 }}>
            {mainTabs.map(tab => (
              <button key={tab.id} onClick={() => { setActiveTab(tab.id); setMoreOpen(false); }}
                style={{
                  padding: '0 14px', height: 34, border: 'none', cursor: 'pointer', borderRadius: 'var(--r-sm)',
                  fontFamily: 'inherit', fontSize: 13, fontWeight: activeTab === tab.id ? 700 : 600,
                  background: activeTab === tab.id ? 'var(--seg-on-bg)' : 'transparent',
                  color: activeTab === tab.id ? 'var(--seg-on-text)' : 'var(--text-2)',
                  whiteSpace: 'nowrap' as const, flexShrink: 0, transition: 'background .15s, color .15s',
                }}>
                {tab.label}
              </button>
            ))}
            {moreTabs.length > 0 && (
              <div style={{ position: 'relative', flexShrink: 0 }}>
                <button onClick={() => setMoreOpen(o => !o)}
                  style={{ padding: '0 14px', height: 34, border: 'none', background: 'none', cursor: 'pointer', borderRadius: 'var(--r-sm)', fontFamily: 'inherit', fontSize: 13, color: 'var(--text-2)', whiteSpace: 'nowrap' as const }}>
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
        {activeTab === 'main' && <ProfileTabContent profile={profile} isSelf={isSelf} onReload={load} />}
        {activeTab === 'tasks_cal' && userId && <TasksCalTab userId={userId} isSelf={isSelf} shifts={profile.shifts} />}
        {activeTab === 'feed_ach' && userId && <FeedAchTab userId={userId} isSelf={isSelf} />}
        {activeTab === 'work' && userId && <WorkTab userId={userId} isSelf={isSelf} />}
        {activeTab === 'docs' && userId && <DocumentsTab userId={userId} canEditAdmin={profile.canEditAdmin} />}
        {activeTab === 'security' && isSelf && <SecurityTab />}
      </div>
    </PageFrame>
  );
}
