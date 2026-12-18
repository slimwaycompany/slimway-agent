import { useState, useEffect, useCallback } from 'react';
import { useLive } from '../../../lib/live';
import { usePerm } from '../../../lib/permContext';
import { Tip } from '../../../components/Tip';

interface OnShift { working: number; finished: number; people: { id: string; name: string }[] }
interface Event { id: string; title: string; starts_at: string | null; ends_at: string | null; place: string }
interface BpData { waiting: number; mine: number }
interface PopularPost { post_id: string; author_name: string; title: string; score: number }

interface WidgetData {
  on_shift: OnShift;
  events: Event[];
  bp: BpData | null;
  tasks: { doing: number; helping: number; assigned: number; watching: number; stub: boolean };
  popular: PopularPost[];
}

function avatarColor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
  return `hsl(${h % 360}, 50%, 52%)`;
}

function fmtEventTime(starts: string | null, ends: string | null): string {
  if (!starts) return '';
  const s = new Date(starts);
  const months = ['янв','фев','мар','апр','май','июн','июл','авг','сен','окт','ноя','дек'];
  const days = ['вс','пн','вт','ср','чт','пт','сб'];
  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const tomorrow = today + 86400000;
  const sDate = new Date(s.getFullYear(), s.getMonth(), s.getDate()).getTime();
  let prefix = '';
  if (sDate === today) prefix = 'сегодня';
  else if (sDate === tomorrow) prefix = 'завтра';
  else prefix = `${s.getDate()} ${months[s.getMonth()]}`;
  let str = `${prefix}, ${pad(s.getHours())}:${pad(s.getMinutes())}`;
  if (ends) {
    const e = new Date(ends);
    str += ` – ${pad(e.getHours())}:${pad(e.getMinutes())}`;
  }
  return str;
}

function WidgetCard({ title, color, children, action }: {
  title: string; color: string; children: React.ReactNode; action?: React.ReactNode;
}) {
  return (
    <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)', boxShadow: 'var(--sh-1)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '10px 14px 8px', gap: 8 }}>
        <div style={{ width: 3, height: 20, background: color, borderRadius: 2, flexShrink: 0 }} />
        <div style={{ flex: 1, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{title}</div>
        {action}
      </div>
      <div style={{ padding: '0 14px 12px' }}>{children}</div>
    </div>
  );
}

function AvatarList({ people, max = 5 }: { people: { id: string; name: string }[]; max?: number }) {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  return (
    <div style={{ display: 'flex', alignItems: 'center', marginTop: 6 }}>
      {shown.map((p, i) => (
        <div key={p.id} style={{
          width: 28, height: 28, borderRadius: '50%', background: avatarColor(p.id),
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 10, color: '#fff', fontWeight: 700,
          marginLeft: i > 0 ? -8 : 0, border: '2px solid var(--surface)', zIndex: shown.length - i,
          position: 'relative', title: p.name,
        } as React.CSSProperties} title={p.name}>
          {p.name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}
        </div>
      ))}
      {rest > 0 && (
        <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'var(--text-2)', fontWeight: 700, marginLeft: -8, border: '2px solid var(--surface)' }}>
          +{rest}
        </div>
      )}
    </div>
  );
}

function TasksWidget() {
  const [counts, setCounts] = useState<{ assigned: number; created: number; watching: number; overdue: number } | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/kviz/api/tasks/my-counts', { credentials: 'include' });
    if (r.ok) setCounts(await r.json());
  }, []);
  useEffect(() => { load(); }, [load]);
  const rows: [string, number][] = counts
    ? [['Назначено мне', counts.assigned], ['Создал', counts.created], ['Слежу', counts.watching], ['Просрочено', counts.overdue]]
    : [];
  return (
    <WidgetCard title="Мои задачи" color="var(--info)">
      {!counts ? (
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Загрузка…</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {rows.map(([label, count]) => (
            <button key={label} onClick={() => { window.top?.postMessage({ type: 'open-tasks' }, location.origin); }}
              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text)', padding: '2px 0', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%' }}>
              <span>{label}</span>
              <span style={{ fontWeight: 700, color: label === 'Просрочено' && count > 0 ? '#EF4444' : 'var(--text-2)' }}>{count}</span>
            </button>
          ))}
        </div>
      )}
    </WidgetCard>
  );
}

export function Widgets({ onScrollToPost }: { onScrollToPost?: (postId: string) => void }) {
  const canBp = usePerm('bp.refunds', 'view') || usePerm('bp.checkin', 'view') || usePerm('bp.z_report', 'view');
  const canEvent = usePerm('feed.event_create', 'edit');
  const [data, setData] = useState<WidgetData | null>(null);

  const load = useCallback(async () => {
    const r = await fetch('/kviz/api/feed/widgets', { credentials: 'include' });
    if (r.ok) setData(await r.json());
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);
  useLive(['feed.changed', 'bp.changed'], load);

  if (!data) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {[1,2,3].map(i => (
        <div key={i} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', height: 80, border: '1px solid var(--border)', opacity: 0.5 }} />
      ))}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* На смене сейчас */}
      <WidgetCard title="На смене сейчас" color="var(--primary)">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {/* Ring */}
          <div style={{ position: 'relative', width: 44, height: 44, flexShrink: 0 }}>
            <svg width="44" height="44" viewBox="0 0 44 44" style={{ position: 'absolute', inset: 0 }}>
              <circle cx="22" cy="22" r="18" fill="none" stroke="var(--border)" strokeWidth="4" />
              <circle cx="22" cy="22" r="18" fill="none" stroke="var(--primary)" strokeWidth="4"
                strokeDasharray={`${Math.min(data.on_shift.working, 20) / 20 * 113} 113`}
                strokeDashoffset="28" strokeLinecap="round" />
            </svg>
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, color: 'var(--primary)' }}>
              {data.on_shift.working}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 13, color: 'var(--text)' }}>
              <span style={{ fontWeight: 600, color: 'var(--primary)' }}>Работают {data.on_shift.working}</span>
              {' · '}
              <span style={{ color: 'var(--text-2)' }}>Завершили {data.on_shift.finished}</span>
            </div>
            <AvatarList people={data.on_shift.people} />
          </div>
        </div>
      </WidgetCard>

      {/* Ближайшие события */}
      <WidgetCard title="Ближайшие события" color="var(--accent)"
        action={canEvent && (
          <Tip id="feed.widget.event_add">
            <a href="#" onClick={e => { e.preventDefault(); /* handled by parent via postMessage or state */ }}
              style={{ width: 24, height: 24, borderRadius: '50%', background: 'var(--accent-soft)', color: 'var(--accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none', fontSize: 16, fontWeight: 700 }}>+</a>
          </Tip>
        ) || undefined}>
        {data.events.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Событий нет</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {data.events.slice(0, 3).map(ev => {
              const starts = ev.starts_at ? new Date(ev.starts_at) : null;
              return (
                <div key={ev.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  {starts && (
                    <div style={{ width: 36, flexShrink: 0, background: 'var(--accent-soft)', borderRadius: 'var(--r-sm)', textAlign: 'center', padding: '4px 2px' }}>
                      <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase' }}>
                        {['вс','пн','вт','ср','чт','пт','сб'][starts.getDay()]}
                      </div>
                      <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--text)', lineHeight: 1 }}>{starts.getDate()}</div>
                    </div>
                  )}
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{ev.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{fmtEventTime(ev.starts_at, ev.ends_at)}</div>
                    {ev.place && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{ev.place}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </WidgetCard>

      {/* Бизнес-процессы */}
      {data.bp !== null && (
        <WidgetCard title="Бизнес-процессы" color="var(--warning)">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <a href="/kviz/crm/bp" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text)', textDecoration: 'none', padding: '3px 0' }}>
              <span>Ждут реакции</span>
              <span style={{ fontWeight: 700, color: data.bp.waiting > 0 ? 'var(--warning)' : 'var(--text-2)' }}>{data.bp.waiting}</span>
            </a>
            <a href="/kviz/crm/bp" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text)', textDecoration: 'none', padding: '3px 0' }}>
              <span>Мои процессы</span>
              <span style={{ fontWeight: 700, color: 'var(--text-2)' }}>{data.bp.mine}</span>
            </a>
          </div>
        </WidgetCard>
      )}

      {/* Мои задачи */}
      <TasksWidget />

      {/* Популярное */}
      {data.popular.length > 0 && (
        <WidgetCard title="Популярное" color="var(--danger)">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {data.popular.map((p, i) => (
              <button key={p.post_id} onClick={() => onScrollToPost?.(p.post_id)}
                style={{ display: 'flex', alignItems: 'flex-start', gap: 8, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '2px 0', fontFamily: 'inherit' }}>
                <div style={{ width: 28, height: 28, borderRadius: '50%', background: avatarColor(p.post_id), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff', fontWeight: 700, flexShrink: 0 }}>
                  {i + 1}
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 600 }}>{p.author_name}</div>
                  <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.4 }}>{p.title}</div>
                </div>
              </button>
            ))}
          </div>
        </WidgetCard>
      )}
    </div>
  );
}
