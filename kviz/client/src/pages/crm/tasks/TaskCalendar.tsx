import React, { useEffect, useMemo, useState } from 'react';
import { apiGet, apiPost } from '../../../api';
import { toast } from '../../../lib/toast';
import { Tip } from '../../../components/Tip';
import { Icon } from '../../../components/ui/Icon';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';

interface CalCard {
  id: string;
  title: string;
  due_at: string;
  is_done: boolean;
  priority: string | null;
  column_id: string;
  assignee_ids: string[];
}

interface Props {
  mode: string;
  onCardClick: (id: string) => void;
  onClose: () => void;
}

function isMobile() { return window.innerWidth <= 640; }

export function TaskCalendar({ mode, onCardClick, onClose }: Props) {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [month, setMonth] = useState(() => new Date().getMonth()); // 0-based
  const [cards, setCards] = useState<CalCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [mobile, setMobile] = useState(isMobile);
  const [quickDate, setQuickDate] = useState<string | null>(null);
  const [quickTitle, setQuickTitle] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const h = () => setMobile(isMobile());
    window.addEventListener('resize', h);
    return () => window.removeEventListener('resize', h);
  }, []);

  const { from, to } = useMemo(() => {
    const f = new Date(year, month, 1);
    const t = new Date(year, month + 1, 0);
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { from: fmt(f), to: fmt(t) };
  }, [year, month]);

  useEffect(() => {
    setLoading(true);
    apiGet(`/api/tasks/calendar?from=${from}&to=${to}&mode=${mode}`)
      .then((r: { cards: CalCard[] }) => setCards(r.cards ?? []))
      .catch(() => toast.error('Ошибка загрузки'))
      .finally(() => setLoading(false));
  }, [from, to, mode]);

  function prevMonth() {
    if (month === 0) { setYear(y => y - 1); setMonth(11); }
    else setMonth(m => m - 1);
  }
  function nextMonth() {
    if (month === 11) { setYear(y => y + 1); setMonth(0); }
    else setMonth(m => m + 1);
  }

  const monthNames = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
  const dayNames = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];

  // Build calendar grid (Mon=0)
  const firstDay = new Date(year, month, 1).getDay(); // 0=Sun
  const offset = firstDay === 0 ? 6 : firstDay - 1; // Mon offset
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [
    ...Array(offset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const cardsByDay = useMemo(() => {
    const map: Record<string, CalCard[]> = {};
    for (const c of cards) {
      const d = c.due_at?.slice(0, 10);
      if (d) { if (!map[d]) map[d] = []; map[d].push(c); }
    }
    return map;
  }, [cards]);

  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  async function quickCreate() {
    if (!quickTitle.trim() || !quickDate) return;
    setCreating(true);
    // Need column_id — fetch first column
    const { columns } = await apiGet('/api/tasks/columns').catch(() => ({ columns: [] })) as { columns: { id: string }[] };
    if (!columns.length) { toast.error('Нет колонок'); setCreating(false); return; }
    await apiPost('/api/tasks/cards', { column_id: columns[0].id, title: quickTitle.trim(), due_at: quickDate })
      .then(() => {
        setQuickDate(null); setQuickTitle('');
        // reload
        apiGet(`/api/tasks/calendar?from=${from}&to=${to}&mode=${mode}`)
          .then((r: { cards: CalCard[] }) => setCards(r.cards ?? []));
        toast.success('Карточка создана');
      })
      .catch(() => toast.error('Ошибка создания'))
      .finally(() => setCreating(false));
  }

  if (mobile) {
    // Agenda list on mobile
    const sorted = [...cards].sort((a, b) => a.due_at.localeCompare(b.due_at));
    return (
      <div className="task-calendar task-calendar--agenda">
        <div className="task-calendar__header">
          <button className="btn-icon" onClick={prevMonth}><Icon icon={ChevronLeft} size={18} /></button>
          <span>{monthNames[month]} {year}</span>
          <button className="btn-icon" onClick={nextMonth}><Icon icon={ChevronRight} size={18} /></button>
          <button className="btn-icon ml-auto" onClick={onClose}><Icon icon={X} size={18} /></button>
        </div>
        {loading ? <div className="task-calendar__loading">Загрузка…</div> : (
          sorted.length === 0 ? <div className="task-calendar__empty">Нет задач со сроком в этом месяце</div> : (
            <div className="task-calendar__agenda">
              {sorted.map(c => (
                <div key={c.id} className={`cal-agenda-item${c.is_done ? ' cal-agenda-item--done' : ''}`}
                  onClick={() => onCardClick(c.id)}>
                  <span className="cal-agenda-item__date">{c.due_at.slice(5)}</span>
                  <span className="cal-agenda-item__title">{c.title}</span>
                </div>
              ))}
            </div>
          )
        )}
      </div>
    );
  }

  return (
    <div className="task-calendar">
      <div className="task-calendar__header">
        <Tip id="tasks.calendar.view">
          <button className="btn-icon" onClick={prevMonth}><Icon icon={ChevronLeft} size={18} /></button>
        </Tip>
        <span className="task-calendar__month-title">{monthNames[month]} {year}</span>
        <button className="btn-icon" onClick={nextMonth}><Icon icon={ChevronRight} size={18} /></button>
        <button className="btn-icon ml-auto" style={{ marginLeft: 'auto' }} onClick={onClose}><Icon icon={X} size={18} /></button>
      </div>
      <div className="task-calendar__grid">
        {dayNames.map(d => <div key={d} className="cal-day-name">{d}</div>)}
        {cells.map((day, i) => {
          if (!day) return <div key={`e${i}`} className="cal-cell cal-cell--empty" />;
          const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const dayCells = cardsByDay[dateStr] ?? [];
          const isToday = dateStr === todayStr;
          const isQuick = quickDate === dateStr;
          return (
            <div key={day} className={`cal-cell${isToday ? ' cal-cell--today' : ''}`}
              onClick={() => { if (!isQuick) { setQuickDate(dateStr); setQuickTitle(''); } }}>
              <div className="cal-cell__num">{day}</div>
              <Tip id="tasks.calendar.create">
                <div className="cal-cell__cards">
                  {dayCells.map(c => (
                    <div key={c.id}
                      className={`cal-chip${c.is_done ? ' cal-chip--done' : ''}${c.due_at < todayStr && !c.is_done ? ' cal-chip--overdue' : ''}`}
                      onClick={e => { e.stopPropagation(); onCardClick(c.id); }}
                    >{c.title}</div>
                  ))}
                </div>
              </Tip>
              {isQuick && (
                <div className="cal-quick-create" onClick={e => e.stopPropagation()}>
                  <input autoFocus className="cal-quick-input" placeholder="Название задачи"
                    value={quickTitle} onChange={e => setQuickTitle(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') quickCreate(); if (e.key === 'Escape') setQuickDate(null); }} />
                  <button className="btn-primary btn-sm" disabled={creating} onClick={quickCreate}>+</button>
                  <button className="btn-sm" onClick={() => setQuickDate(null)}>✕</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <style>{`
        .task-calendar { display:flex; flex-direction:column; gap:var(--sp-3); }
        .task-calendar__header { display:flex; align-items:center; gap:var(--sp-2); font-weight:600; }
        .task-calendar__month-title { font-size:1.1rem; }
        .task-calendar__grid { display:grid; grid-template-columns:repeat(7,1fr); gap:2px; }
        .cal-day-name { text-align:center; font-size:.75rem; color:var(--c-text-muted); padding:var(--sp-1) 0; }
        .cal-cell { min-height:80px; border:1px solid var(--c-border); border-radius:var(--r-sm); padding:var(--sp-1); cursor:pointer; position:relative; }
        .cal-cell:hover { background:var(--c-bg-hover); }
        .cal-cell--empty { border-color:transparent; cursor:default; }
        .cal-cell--today { border-color:var(--c-primary); }
        .cal-cell--today .cal-cell__num { color:var(--c-primary); font-weight:700; }
        .cal-cell__num { font-size:.75rem; color:var(--c-text-muted); }
        .cal-cell__cards { display:flex; flex-direction:column; gap:2px; margin-top:2px; }
        .cal-chip { font-size:.7rem; padding:1px 4px; border-radius:3px; background:var(--c-primary); color:#fff; cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .cal-chip--done { background:var(--c-success, #22c55e); text-decoration:line-through; opacity:.7; }
        .cal-chip--overdue { background:var(--c-danger, #ef4444); }
        .cal-quick-create { position:absolute; top:100%; left:0; z-index:10; background:var(--c-bg); border:1px solid var(--c-border); border-radius:var(--r-sm); padding:var(--sp-2); display:flex; gap:var(--sp-1); min-width:200px; box-shadow:var(--shadow-md); }
        .cal-quick-input { flex:1; min-width:0; font-size:.85rem; }
        .task-calendar__loading, .task-calendar__empty { text-align:center; color:var(--c-text-muted); padding:var(--sp-6); }
        .task-calendar--agenda .task-calendar__header { padding-bottom:var(--sp-2); border-bottom:1px solid var(--c-border); }
        .task-calendar__agenda { display:flex; flex-direction:column; gap:var(--sp-1); }
        .cal-agenda-item { display:flex; gap:var(--sp-2); padding:var(--sp-2); border-radius:var(--r-sm); border:1px solid var(--c-border); cursor:pointer; }
        .cal-agenda-item:hover { background:var(--c-bg-hover); }
        .cal-agenda-item--done .cal-agenda-item__title { text-decoration:line-through; opacity:.6; }
        .cal-agenda-item__date { font-size:.75rem; color:var(--c-text-muted); min-width:40px; }
      `}</style>
    </div>
  );
}
