import { useState, useEffect, useCallback } from 'react';
import { useLive } from '../../../lib/live';
import { usePerm, useUserId } from '../../../lib/permContext';
import { dcGet, dcSet } from '../../../lib/dataCache';
import { Tip } from '../../../components/Tip';
import { EventModal, EventDetailModal } from './EventModal';

interface OnShift    { working: number; finished: number; people: { id: string; name: string; photo_url?: string | null }[] }
interface Event      { id: string; title: string; starts_at: string | null; ends_at: string | null; place: string; description: string; created_by: string; created_by_name: string }
interface Birthday   { id: string; name: string; date_in_days: number }
interface BpData     { waiting: number; mine: number }
interface PopularPost { post_id: string; author_name: string; title: string; score: number }

interface WidgetData {
  on_shift: OnShift;
  online?: { count: number; people: { id: string; name: string; photo_url?: string | null }[] };
  events: Event[];
  birthdays?: Birthday[];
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
  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const tomorrow = today + 86400000;
  const sDate = new Date(s.getFullYear(), s.getMonth(), s.getDate()).getTime();
  let prefix = sDate === today ? 'сегодня' : sDate === tomorrow ? 'завтра' : `${s.getDate()} ${months[s.getMonth()]}`;
  let str = `${prefix}, ${pad(s.getHours())}:${pad(s.getMinutes())}`;
  if (ends) {
    const e = new Date(ends);
    str += ` – ${pad(e.getHours())}:${pad(e.getMinutes())}`;
  }
  return str;
}

function WidgetCard({ title, color, children, action }: { title: string; color: string; children: React.ReactNode; action?: React.ReactNode }) {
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

function AvatarList({ people, max = 5 }: { people: { id: string; name: string; photo_url?: string | null }[]; max?: number }) {
  const shown = people.slice(0, max);
  const rest  = people.length - shown.length;
  return (
    <div style={{ display: 'flex', alignItems: 'center', marginTop: 6 }}>
      {shown.map((p, i) => (
        <div key={p.id} style={{ width: 28, height: 28, borderRadius: '50%', marginLeft: i > 0 ? -8 : 0, border: '2px solid var(--surface)', zIndex: shown.length - i, position: 'relative', overflow: 'hidden', flexShrink: 0 } as React.CSSProperties} title={p.name}>
          {p.photo_url
            ? <img src={p.photo_url} alt={p.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            : <div style={{ width: '100%', height: '100%', background: avatarColor(p.id), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff', fontWeight: 700 }}>
                {p.name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}
              </div>
          }
        </div>
      ))}
      {rest > 0 && (
        <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'var(--text-2)', fontWeight: 700, marginLeft: -8, border: '2px solid var(--surface)' }}>+{rest}</div>
      )}
    </div>
  );
}

function TasksWidget() {
  const [counts, setCounts] = useState<{ assigned: number; doing: number; helping: number; created: number; watching: number; overdue: number } | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/kviz/api/tasks/my-counts', { credentials: 'include' });
    if (r.ok) setCounts(await r.json());
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows: [string, number, boolean?][] = counts ? [
    ['Делаю',    counts.doing,    false],
    ['Помогаю',  counts.helping,  false],
    ['Поручил',  counts.created,  false],
    ['Слежу',    counts.watching, false],
    ['Просрочено', counts.overdue, true],
  ] : [];

  return (
    <WidgetCard title="Мои задачи" color="var(--info)">
      {!counts ? (
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Загрузка…</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {rows.filter(([,c]) => c > 0 || rows.every(([,cc]) => cc === 0)).map(([label, count, danger]) => (
            <button key={label} onClick={() => window.top?.postMessage({ type: 'open-tasks' }, location.origin)}
              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text)', padding: '2px 0', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%' }}>
              <span>{label}</span>
              <span style={{ fontWeight: 700, color: danger && count > 0 ? 'var(--danger)' : 'var(--text-2)' }}>{count}</span>
            </button>
          ))}
          {rows.every(([,c]) => c === 0) && <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Нет задач</div>}
        </div>
      )}
    </WidgetCard>
  );
}

export function Widgets({ onScrollToPost, onReload }: { onScrollToPost?: (postId: string) => void; onReload?: () => void }) {
  const canBp    = usePerm('bp.refunds', 'view') || usePerm('bp.checkin', 'view') || usePerm('bp.z_report', 'view');
  const canEvent = usePerm('feed.event_create', 'edit');
  const isMod    = usePerm('feed.moderate', 'edit');
  const myId = useUserId();
  const [data,   setData]   = useState<WidgetData | null>(null);
  const [addOpen,    setAddOpen]    = useState(false);
  const [detailEvent, setDetailEvent] = useState<Event | null>(null);

  const load = useCallback(async () => {
    // Show stale cached data while loading
    dcGet<WidgetData>(`${myId}:feed-widgets`).then(hit => {
      if (hit) setData(d => d ?? hit.data);
    }).catch(() => {});
    const r = await fetch('/kviz/api/feed/widgets', { credentials: 'include' });
    if (r.ok) {
      const fresh = await r.json() as WidgetData;
      setData(fresh);
      void dcSet(`${myId}:feed-widgets`, fresh);
    }
  }, [myId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);
  useLive(['feed.changed', 'bp.changed'], load);

  const handleEventCreated = () => { load(); onReload?.(); };

  if (!data) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {[1,2,3].map(i => <div key={i} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', height: 80, border: '1px solid var(--border)', opacity: 0.5 }} />)}
    </div>
  );

  const plusBtn = (
    <Tip id="feed.widget.event_add">
      <button onClick={() => setAddOpen(true)} aria-label="Добавить событие"
        style={{ width: 24, height: 24, borderRadius: '50%', background: 'var(--accent-soft)', color: 'var(--accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: 'none', cursor: 'pointer', fontSize: 16, fontWeight: 700, lineHeight: 1 }}>
        +
      </button>
    </Tip>
  );

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* На смене сейчас */}
        <WidgetCard title="На смене сейчас" color="var(--primary)">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
              {data.online !== undefined && (
                <Tip id="feed.widget.online">
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>В сети {data.online.count}</div>
                </Tip>
              )}
              <AvatarList people={data.on_shift.people} />
            </div>
          </div>
        </WidgetCard>

        {/* Ближайшие события + дни рождения */}
        {(() => {
          type CombinedItem = { key: string; sortMs: number } & (
            | { type: 'event'; ev: Event }
            | { type: 'birthday'; bd: Birthday }
          );
          const now = Date.now();
          const combined: CombinedItem[] = [
            ...(data.events || []).map(ev => ({
              key: `ev-${ev.id}`, type: 'event' as const, ev,
              sortMs: ev.starts_at ? new Date(ev.starts_at).getTime() : now,
            })),
            ...(data.birthdays || []).map(bd => ({
              key: `bd-${bd.id}`, type: 'birthday' as const, bd,
              sortMs: now + bd.date_in_days * 86400000,
            })),
          ].sort((a, b) => a.sortMs - b.sortMs).slice(0, 5);

          return (
            <WidgetCard title="Ближайшие события" color="var(--accent)" action={canEvent ? plusBtn : undefined}>
              {combined.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Событий нет</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {combined.map(item => {
                    if (item.type === 'event') {
                      const ev = item.ev;
                      const starts = ev.starts_at ? new Date(ev.starts_at) : null;
                      return (
                        <button key={item.key} onClick={() => setDetailEvent(ev)}
                          style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: 0, width: '100%' }}>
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
                        </button>
                      );
                    } else {
                      const bd = item.bd;
                      const label = bd.date_in_days === 0 ? 'сегодня' : bd.date_in_days === 1 ? 'завтра' : `через ${bd.date_in_days} дн.`;
                      return (
                        <div key={item.key} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                          <div style={{ width: 36, flexShrink: 0, background: 'var(--primary-soft)', borderRadius: 'var(--r-sm)', textAlign: 'center', padding: '4px 2px' }}>
                            <div style={{ fontSize: 16, lineHeight: 1.4 }}>🎂</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{bd.name}</div>
                            <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{label}</div>
                          </div>
                        </div>
                      );
                    }
                  })}
                </div>
              )}
            </WidgetCard>
          );
        })()}

        {/* Бизнес-процессы */}
        {data.bp !== null && canBp && (
          <WidgetCard title="Бизнес-процессы" color="var(--warning)">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <button onClick={() => window.parent?.postMessage({ type: 'sw-tab', tab: 'bp' }, '*')}
                style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text)', background: 'none', border: 'none', cursor: 'pointer', padding: '3px 0', fontFamily: 'inherit', width: '100%', textAlign: 'left' }}>
                <span>Ждут реакции</span>
                <span style={{ fontWeight: 700, color: data.bp.waiting > 0 ? 'var(--warning)' : 'var(--text-2)' }}>{data.bp.waiting}</span>
              </button>
              <button onClick={() => window.parent?.postMessage({ type: 'sw-tab', tab: 'bp' }, '*')}
                style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text)', background: 'none', border: 'none', cursor: 'pointer', padding: '3px 0', fontFamily: 'inherit', width: '100%', textAlign: 'left' }}>
                <span>Мои процессы</span>
                <span style={{ fontWeight: 700, color: 'var(--text-2)' }}>{data.bp.mine}</span>
              </button>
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

      {/* Add event modal */}
      {addOpen && <EventModal onCreated={handleEventCreated} onClose={() => setAddOpen(false)} />}

      {/* Event detail modal */}
      {detailEvent && (
        <EventDetailModal
          event={detailEvent}
          myId={myId}
          isMod={isMod}
          onClose={() => setDetailEvent(null)}
          onChanged={() => { load(); onReload?.(); }}
        />
      )}
    </>
  );
}
