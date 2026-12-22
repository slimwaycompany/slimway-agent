import { useState, useEffect } from 'react';
import { Tip } from '../../../components/Tip';
import { BirthdayBalloons } from '../../../components/BirthdayBalloons';

type FilterState = { q: string; kind: string; important: boolean; mine: boolean; pinned: boolean };

interface MyDayProfile  { id: string; name: string; branch: string | null; shift: { status: 'on' | 'off'; since?: string } }
interface MyDayTask     { id: string; title: string; priority: string | null; due_at: string | null }
interface MyDayBooking  { id: string; starts_at: string; ends_at: string | null; status: string; client_name: string | null }
interface MyDayTouch    { id: string; client_name: string | null; phone: string | null; next_touch_at: string }
interface MyDayBirthday { id: string; name: string; days_until: number }

interface MyDayData {
  profile: MyDayProfile;
  tasks: MyDayTask[];
  tasks_total: number;
  bookings: MyDayBooking[];
  touches: MyDayTouch[];
  touches_total: number;
  birthdays: MyDayBirthday[];
}

function WidgetCard({ title, color, tip, children }: { title: string; color: string; tip?: string; children: React.ReactNode }) {
  const hdr = (
    <div style={{ display: 'flex', alignItems: 'center', padding: '10px 14px 8px', gap: 8 }}>
      <div style={{ width: 3, height: 20, background: color, borderRadius: 2, flexShrink: 0 }} />
      <div style={{ flex: 1, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{title}</div>
      {tip && <Tip id={tip}>{null}</Tip>}
    </div>
  );
  return (
    <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)', boxShadow: 'var(--sh-1)', overflow: 'hidden' }}>
      {hdr}
      <div style={{ padding: '0 14px 12px' }}>{children}</div>
    </div>
  );
}

function pad(n: number) { return String(n).padStart(2, '0'); }
function fmtTime(iso: string) {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const STATUS_LABEL: Record<string, string> = {
  booked: 'Запись', confirmed: 'Подтверждено', attended: 'Пришёл', no_show: 'Не пришёл', late_cancel: 'Поздняя отмена',
};

const QUICK_FILTERS: Array<{ label: string; apply: Partial<FilterState> }> = [
  { label: 'Все',          apply: { kind: '', important: false, mine: false, pinned: false } },
  { label: 'Важные',       apply: { important: true } },
  { label: 'Мои',          apply: { mine: true } },
  { label: 'Закреплённые', apply: { pinned: true } },
  { label: 'События',      apply: { kind: 'event' } },
  { label: 'Опросы',       apply: { kind: 'poll' } },
];

function isActive(f: FilterState, apply: Partial<FilterState>): boolean {
  if (apply.kind !== undefined && f.kind !== apply.kind) return false;
  if (apply.important !== undefined && f.important !== apply.important) return false;
  if (apply.mine !== undefined && f.mine !== apply.mine) return false;
  if (apply.pinned !== undefined && f.pinned !== apply.pinned) return false;
  return true;
}

export function MyDay({ filter, onFilterChange }: { filter: FilterState; onFilterChange: (f: FilterState) => void }) {
  const [data, setData] = useState<MyDayData | null>(null);

  useEffect(() => {
    fetch('/kviz/api/feed/my-day', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => d && setData(d))
      .catch(() => {});
  }, []);

  if (!data) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {[1,2].map(i => <div key={i} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', height: 80, border: '1px solid var(--border)', opacity: 0.4 }} />)}
    </div>
  );

  const { profile, tasks, tasks_total, bookings, touches, touches_total, birthdays } = data;

  function openTasks()    { window.top?.postMessage({ type: 'open-tasks' }, location.origin); }
  function openSchedule() { window.top?.postMessage({ type: 'sw-tab', tab: 'schedule' }, '*'); }
  function openFunnel()   { window.top?.postMessage({ type: 'sw-tab', tab: 'funnel' }, '*'); }

  const initials = profile.name.split(' ').map(w => w[0]).slice(0,2).join('').toUpperCase();
  let h = 2166136261;
  for (const c of profile.id) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const avatarColor = `hsl(${h % 360},50%,52%)`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>

      {/* Mini profile */}
      <WidgetCard title="" color="var(--primary)" tip="feed.myday.profile">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: -4 }}>
          <div style={{ width: 48, height: 48, borderRadius: '50%', background: avatarColor, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, color: '#fff', fontWeight: 700, flexShrink: 0 }}>
            {initials}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{profile.name}</div>
            {profile.branch && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{profile.branch}</div>}
            <div style={{ fontSize: 12, marginTop: 2, color: profile.shift.status === 'on' ? 'var(--primary)' : 'var(--text-3)', fontWeight: 600 }}>
              {profile.shift.status === 'on' ? `На смене с ${fmtTime(profile.shift.since!)}` : 'Не отмечен'}
            </div>
          </div>
        </div>
      </WidgetCard>

      {/* My tasks today */}
      {tasks.length > 0 && (
        <WidgetCard title="Задачи на сегодня" color="var(--info)" tip="feed.myday.tasks">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {tasks.map(t => {
              const isOverdue = t.due_at && t.due_at < new Date().toISOString().slice(0,10);
              return (
                <button key={t.id} onClick={openTasks}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '2px 0', fontFamily: 'inherit', width: '100%' }}>
                  {isOverdue && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--danger)', flexShrink: 0, display: 'inline-block' }} />}
                  <span style={{ fontSize: 13, color: isOverdue ? 'var(--danger)' : 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{t.title}</span>
                </button>
              );
            })}
            {tasks_total > tasks.length && (
              <button onClick={openTasks} style={{ fontSize: 12, color: 'var(--primary)', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', padding: '2px 0', textAlign: 'left' }}>
                Ещё {tasks_total - tasks.length}…
              </button>
            )}
          </div>
        </WidgetCard>
      )}

      {/* My bookings today */}
      {bookings.length > 0 && (
        <WidgetCard title="Мои записи сегодня" color="var(--primary)" tip="feed.myday.bookings">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {bookings.map(b => (
              <button key={b.id} onClick={openSchedule}
                style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '3px 0', fontFamily: 'inherit', width: '100%' }}>
                <span style={{ fontSize: 12, color: 'var(--text-2)', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{fmtTime(b.starts_at)}</span>
                <span style={{ fontSize: 13, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{b.client_name || '—'}</span>
                <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{STATUS_LABEL[b.status] || b.status}</span>
              </button>
            ))}
          </div>
        </WidgetCard>
      )}

      {/* Touches today */}
      {touches.length > 0 && (
        <WidgetCard title="Касания на сегодня" color="var(--accent)" tip="feed.myday.touches">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {touches.map(t => (
              <button key={t.id} onClick={openFunnel}
                style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '2px 0', fontFamily: 'inherit', width: '100%' }}>
                <span style={{ fontSize: 13, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{t.client_name || t.phone || '—'}</span>
                <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>{fmtTime(t.next_touch_at)}</span>
              </button>
            ))}
            {touches_total > touches.length && (
              <button onClick={openFunnel} style={{ fontSize: 12, color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', padding: '2px 0', textAlign: 'left' }}>
                Ещё {touches_total - touches.length}…
              </button>
            )}
          </div>
        </WidgetCard>
      )}

      {/* Colleague birthdays */}
      {birthdays.length > 0 && (
        <WidgetCard title="Дни рождения коллег" color="var(--warning)" tip="feed.myday.birthdays">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {birthdays.map(b => (
              <div key={b.id} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', overflow: 'hidden' }}>
                {b.days_until === 0 && <BirthdayBalloons seed={b.id} animate={false} />}
                <div style={{ position: 'relative', zIndex: 1, flex: 1, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, color: 'var(--text)', fontWeight: b.days_until === 0 ? 700 : 400 }}>{b.name}</span>
                  <span style={{ fontSize: 11, color: b.days_until === 0 ? 'var(--warning)' : 'var(--text-3)', fontWeight: b.days_until === 0 ? 700 : 400, flexShrink: 0 }}>
                    {b.days_until === 0 ? '🎉 Сегодня' : `через ${b.days_until} ${b.days_until === 1 ? 'день' : b.days_until < 5 ? 'дня' : 'дней'}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </WidgetCard>
      )}

      {/* Quick feed filter */}
      <WidgetCard title="Лента" color="var(--border)" tip="feed.myday.filters">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: -2 }}>
          {QUICK_FILTERS.map(qf => {
            const active = isActive(filter, qf.apply);
            return (
              <button key={qf.label} onClick={() => onFilterChange({ ...filter, ...qf.apply })}
                style={{ padding: '4px 10px', borderRadius: 'var(--r-full)', border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`, background: active ? 'var(--primary-soft)' : 'var(--bg)', color: active ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit', fontWeight: active ? 700 : 400 }}>
                {qf.label}
              </button>
            );
          })}
        </div>
      </WidgetCard>

    </div>
  );
}
