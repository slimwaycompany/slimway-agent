import { useState, useEffect, useCallback } from 'react';
import React from 'react';
import { useLive } from '../../../lib/live';
import { usePerm, useUserId } from '../../../lib/permContext';
import { dcGet, dcSet } from '../../../lib/dataCache';
import { Tip } from '../../../components/Tip';
import Modal from '../../../components/ui/Modal';
import { EventModal, EventDetailModal } from './EventModal';

interface OnShift    { working: number; finished: number; people: { id: string; name: string; photo_url?: string | null }[] }
interface Event      { id: string; title: string; starts_at: string | null; ends_at: string | null; place?: string | null; description?: string | null; created_by?: string; created_by_name?: string; post_id?: string | null }
interface Birthday   { id: string; name: string; date_in_days: number; date?: string }
interface Anniv      { id: string; name: string; date_in_days: number; years: number; date?: string }
interface Holiday    { code: string; name: string; date_in_days: number; text?: string; date?: string; event_id?: string; description?: string | null; place?: string | null; post_id?: string | null; created_by?: string; created_by_name?: string; all_day?: boolean }
interface BpData     { waiting: number; mine: number }
interface PopularPost { post_id: string; author_name: string; title: string; score: number }

function firstNonFlagEmoji(text: string): string | null {
  // Emoji regex: match emoji sequences, skip regional indicator pairs (flags like 🇰🇿)
  const re = /\p{Emoji_Presentation}(\p{Emoji_Modifier}|️⃣?|[\u{1F3FB}-\u{1F3FF}])?/gu;
  for (const m of text.matchAll(re)) {
    const cp = m[0].codePointAt(0) ?? 0;
    // Regional indicators are U+1F1E0–U+1F1FF (flags)
    if (cp >= 0x1F1E0 && cp <= 0x1F1FF) continue;
    return m[0];
  }
  return null;
}

interface WidgetData {
  on_shift: OnShift;
  online?: { count: number; people: { id: string; name: string; photo_url?: string | null }[] };
  events: Event[];
  birthdays?: Birthday[];
  anniversaries?: Anniv[];
  holidays?: Holiday[];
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
            : <div style={{ width: '100%', height: '100%', background: avatarColor(p.id), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'white', fontWeight: 700 }}>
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
  const [data,        setData]        = useState<WidgetData | null>(null);
  const [addOpen,     setAddOpen]     = useState(false);
  const [detailEvent, setDetailEvent] = useState<Event | null>(null);
  const [detailHol,   setDetailHol]   = useState<Holiday | null>(null);
  const [detailBd,    setDetailBd]    = useState<Birthday | null>(null);
  const [detailAnn,   setDetailAnn]   = useState<Anniv | null>(null);
  const [eventsExpanded, setEventsExpanded] = useState(false);
  const canFeedEdit = usePerm('feed.main', 'edit');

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

  function congratulate(text: string) {
    window.top?.postMessage({ type: 'open-composer', prefill: text }, location.origin);
  }

  function fmtDaysFromNow(d: number): string {
    if (d === 0) return 'сегодня';
    if (d === 1) return 'завтра';
    return `через ${d} дн.`;
  }

  return (
    <>
      {/* Holiday detail modal */}
      {detailHol && (
        <Modal title={detailHol.name} onClose={() => setDetailHol(null)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
            {detailHol.date && <div style={{ color: 'var(--accent)', fontWeight: 600 }}>{new Date(detailHol.date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })} · {fmtDaysFromNow(detailHol.date_in_days)}</div>}
            {detailHol.text && <div style={{ lineHeight: 1.6 }}>{detailHol.text}</div>}
            {detailHol.place && <div style={{ color: 'var(--text-2)' }}>📍 {detailHol.place}</div>}
            {detailHol.description && <div>{detailHol.description}</div>}
            {canFeedEdit && (
              <button onClick={() => { congratulate(detailHol.text || `${detailHol.name}! 🎉`); setDetailHol(null); }}
                style={{ marginTop: 4, padding: '7px 14px', background: 'var(--primary-soft)', border: '1px solid var(--primary)', borderRadius: 'var(--r-sm)', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: 600 }}>
                Поздравить в ленте
              </button>
            )}
          </div>
        </Modal>
      )}
      {/* Birthday detail modal */}
      {detailBd && (
        <Modal title={`День рождения: ${detailBd.name}`} onClose={() => setDetailBd(null)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
            {detailBd.date && <div style={{ color: 'var(--accent)', fontWeight: 600 }}>{new Date(detailBd.date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} · {fmtDaysFromNow(detailBd.date_in_days)}</div>}
            <button onClick={() => window.top?.postMessage({ type: 'open-profile', id: detailBd.id }, location.origin)}
              style={{ padding: '6px 12px', background: 'none', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
              Открыть профиль
            </button>
            {canFeedEdit && (
              <button onClick={() => { congratulate(`🎂 Поздравляем ${detailBd.name} с Днём рождения! Желаем здоровья, сил и успехов!`); setDetailBd(null); }}
                style={{ padding: '7px 14px', background: 'var(--primary-soft)', border: '1px solid var(--primary)', borderRadius: 'var(--r-sm)', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: 600 }}>
                Поздравить в ленте
              </button>
            )}
          </div>
        </Modal>
      )}
      {/* Anniversary detail modal */}
      {detailAnn && (() => {
        const yLabel = detailAnn.years === 1 ? '1 год' : detailAnn.years < 5 ? `${detailAnn.years} года` : `${detailAnn.years} лет`;
        return (
          <Modal title={`${yLabel} в студии: ${detailAnn.name}`} onClose={() => setDetailAnn(null)}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
              {detailAnn.date && <div style={{ color: 'var(--accent)', fontWeight: 600 }}>{new Date(detailAnn.date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} · {fmtDaysFromNow(detailAnn.date_in_days)}</div>}
              <button onClick={() => window.top?.postMessage({ type: 'open-profile', id: detailAnn.id }, location.origin)}
                style={{ padding: '6px 12px', background: 'none', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                Открыть профиль
              </button>
              {canFeedEdit && (
                <button onClick={() => { congratulate(`🎉 Поздравляем ${detailAnn.name} с ${yLabel} в студии! Спасибо за преданность и профессионализм!`); setDetailAnn(null); }}
                  style={{ padding: '7px 14px', background: 'var(--primary-soft)', border: '1px solid var(--primary)', borderRadius: 'var(--r-sm)', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: 600 }}>
                  Поздравить в ленте
                </button>
              )}
            </div>
          </Modal>
        );
      })()}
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

        {/* Ближайшие события + дни рождения + годовщины + праздники */}
        {(() => {
          type CombinedItem = { key: string; daysFromNow: number; sortMs: number } & (
            | { type: 'event';       ev:  Event }
            | { type: 'birthday';    bd:  Birthday }
            | { type: 'anniversary'; ann: Anniv }
            | { type: 'holiday';     hol: Holiday }
          );
          const now = Date.now();
          const combined: CombinedItem[] = [
            ...(data.events || []).map(ev => {
              const ms = ev.starts_at ? new Date(ev.starts_at).getTime() : now;
              return { key: `ev-${ev.id}`, type: 'event' as const, ev, sortMs: ms, daysFromNow: Math.round((ms - now) / 86400000) };
            }),
            ...(data.birthdays || []).map(bd => ({
              key: `bd-${bd.id}`, type: 'birthday' as const, bd, daysFromNow: bd.date_in_days,
              sortMs: now + bd.date_in_days * 86400000,
            })),
            ...(data.anniversaries || []).map(ann => ({
              key: `ann-${ann.id}`, type: 'anniversary' as const, ann, daysFromNow: ann.date_in_days,
              sortMs: now + ann.date_in_days * 86400000,
            })),
            ...(data.holidays || []).map(hol => ({
              key: `hol-${hol.code}`, type: 'holiday' as const, hol, daysFromNow: hol.date_in_days,
              sortMs: now + hol.date_in_days * 86400000,
            })),
          ].sort((a, b) => a.sortMs - b.sortMs);

          const visible = eventsExpanded ? combined : combined.slice(0, 7);
          const hiddenCount = combined.length - 7;

          function getGroup(daysFromNow: number): string {
            if (daysFromNow <= 0) return 'Сегодня';
            if (daysFromNow <= 7) return 'На этой неделе';
            const d = new Date(now + daysFromNow * 86400000);
            const months = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
            return `${months[d.getMonth()]} ${d.getFullYear()}`;
          }

          function openProfile(id: string) {
            window.top?.postMessage({ type: 'open-profile', id }, location.origin);
          }

          let lastGroup = '';
          const rows: React.ReactNode[] = [];
          for (const item of visible) {
            const g = getGroup(item.daysFromNow);
            if (g !== lastGroup) {
              rows.push(<div key={`g-${g}`} style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: rows.length ? 8 : 0, marginBottom: 2 }}>{g}</div>);
              lastGroup = g;
            }
            const DAYS = ['вс','пн','вт','ср','чт','пт','сб'];
            function dateSquare(dateStr: string | null | undefined, bgColor: string, accentColor: string) {
              if (!dateStr) return <div style={{ width: 32, flexShrink: 0, background: bgColor, borderRadius: 'var(--r-sm)', textAlign: 'center', padding: '5px 2px', fontSize: 15 }}>📅</div>;
              const d = new Date(dateStr + (dateStr.length === 10 ? 'T12:00:00' : ''));
              return (
                <div style={{ width: 32, flexShrink: 0, background: bgColor, borderRadius: 'var(--r-sm)', textAlign: 'center', padding: '3px 2px' }}>
                  <div style={{ fontSize: 8, fontWeight: 700, color: accentColor, textTransform: 'uppercase' }}>{DAYS[d.getDay()]}</div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', lineHeight: 1 }}>{d.getDate()}</div>
                </div>
              );
            }
            if (item.type === 'event') {
              const ev = item.ev;
              rows.push(
                <button key={item.key} onClick={() => setDetailEvent(ev)}
                  style={{ display: 'flex', gap: 8, alignItems: 'center', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: '2px 0', width: '100%' }}>
                  {dateSquare(ev.starts_at, 'var(--accent-soft)', 'var(--accent)')}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ev.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-2)' }}>Событие · {fmtDaysFromNow(item.daysFromNow)}{ev.place ? ` · ${ev.place}` : ''}</div>
                  </div>
                  <div style={{ fontSize: 15, flexShrink: 0 }}>📅</div>
                </button>
              );
            } else if (item.type === 'birthday') {
              const bd = item.bd;
              rows.push(
                <button key={item.key} onClick={() => setDetailBd(bd)}
                  style={{ display: 'flex', gap: 8, alignItems: 'center', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: '2px 0', width: '100%' }}>
                  {dateSquare(bd.date, 'var(--primary-soft)', 'var(--primary)')}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{bd.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-2)' }}>День рождения · {fmtDaysFromNow(bd.date_in_days)}</div>
                  </div>
                  <div style={{ fontSize: 15, flexShrink: 0 }}>🎂</div>
                </button>
              );
            } else if (item.type === 'anniversary') {
              const ann = item.ann;
              const yLabel = ann.years === 1 ? '1 год' : ann.years < 5 ? `${ann.years} года` : `${ann.years} лет`;
              rows.push(
                <button key={item.key} onClick={() => setDetailAnn(ann)}
                  style={{ display: 'flex', gap: 8, alignItems: 'center', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: '2px 0', width: '100%' }}>
                  {dateSquare(ann.date, 'var(--success-soft)', 'var(--success)')}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ann.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{yLabel} в студии · {fmtDaysFromNow(ann.date_in_days)}</div>
                  </div>
                  <div style={{ fontSize: 15, flexShrink: 0 }}>🎉</div>
                </button>
              );
            } else {
              const hol = item.hol;
              const holIcon = hol.text ? (firstNonFlagEmoji(hol.text) ?? '📅') : '📅';
              rows.push(
                <button key={item.key} onClick={() => setDetailHol(hol)}
                  style={{ display: 'flex', gap: 8, alignItems: 'center', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: '2px 0', width: '100%' }}>
                  {dateSquare(hol.date, 'var(--warning-soft,var(--accent-soft))', 'var(--warning)')}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{hol.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-2)' }}>Праздник · {hol.all_day ? 'весь день' : fmtDaysFromNow(hol.date_in_days)}</div>
                  </div>
                  <div style={{ fontSize: 15, flexShrink: 0 }}>{holIcon}</div>
                </button>
              );
            }
          }

          return (
            <WidgetCard title="Ближайшие события" color="var(--accent)" action={canEvent ? plusBtn : undefined}>
              {combined.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-2)' }}>На 3 месяца событий нет</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {rows}
                  {!eventsExpanded && hiddenCount > 0 && (
                    <Tip id="feed.widget.show_all">
                      <button onClick={() => setEventsExpanded(true)}
                        style={{ marginTop: 6, fontSize: 12, color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 0', fontFamily: 'inherit', textAlign: 'left' }}>
                        Показать все ({combined.length})
                      </button>
                    </Tip>
                  )}
                  {eventsExpanded && (
                    <button onClick={() => setEventsExpanded(false)}
                      style={{ marginTop: 6, fontSize: 12, color: 'var(--text-3)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 0', fontFamily: 'inherit', textAlign: 'left' }}>
                      Скрыть
                    </button>
                  )}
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
                  <div style={{ width: 28, height: 28, borderRadius: '50%', background: avatarColor(p.post_id), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'white', fontWeight: 700, flexShrink: 0 }}>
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
          canFeedEdit={canFeedEdit}
          onClose={() => setDetailEvent(null)}
          onChanged={() => { load(); onReload?.(); }}
          onCongratulateFeed={congratulate}
        />
      )}
    </>
  );
}
