import { useState, useEffect, useCallback, useRef } from 'react';
import { useLive } from '../../../lib/live';
import { Avatar } from '../../../components/ui/Avatar';
import { Tip } from '../../../components/Tip';

interface ShiftInfo {
  status: 'on' | 'off'; since?: string;
  plan_from: string | null; plan_to: string | null; is_day_off: boolean;
}
interface MyDayProfile {
  id: string; name: string; photo_url: string | null; branch: string | null; shift: ShiftInfo;
}
interface PlanItem {
  kind: string; id: string; client_id: string | null;
  at: string | null; title: string; subtitle: string; overdue: boolean;
}
interface MyDayData {
  profile: MyDayProfile; plan: PlanItem[];
  plan_total: number; overdue_total: number; no_time_total: number; errors?: string[];
}
interface StudioToday {
  sales_total?: number; refunds_total?: number; has_refunds?: boolean; sales_plan?: number;
  attended?: number; attended_total?: number; trials?: number; trials_total?: number;
}

function greeting(): string {
  const h = new Date(Date.now() + 5 * 3600000).getUTCHours();
  if (h < 12) return 'Доброе утро';
  if (h < 18) return 'Добрый день';
  return 'Добрый вечер';
}

function pad(n: number) { return String(n).padStart(2, '0'); }
function fmtTime(iso: string) { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fmtMoney(n: number) { return n.toLocaleString('ru-RU') + ' ₸'; }

function openEntity(kind: string, id: string, clientId?: string | null) {
  if (kind === 'touch') {
    window.parent?.postMessage({ type: 'open-entity', kind: 'lead', id: clientId || id }, '*');
  } else {
    window.parent?.postMessage({ type: 'open-entity', kind, id }, '*');
  }
}

function RowCard({ accentColor, tipId, title, children }: { accentColor: string; tipId?: string; title?: string; children: React.ReactNode }) {
  return (
    <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)', overflow: 'hidden', boxShadow: 'var(--sh-1)' }}>
      {title && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 6px' }}>
          <div style={{ width: 3, height: 20, background: accentColor, borderRadius: 2, flexShrink: 0 }} />
          {tipId
            ? <Tip id={tipId}><div style={{ flex: 1, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{title}</div></Tip>
            : <div style={{ flex: 1, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{title}</div>}
        </div>
      )}
      <div style={{ padding: title ? '0 14px 12px' : '12px 14px' }}>{children}</div>
    </div>
  );
}

export function MyDay() {
  const [data, setData] = useState<MyDayData | null>(null);
  const [studio, setStudio] = useState<StudioToday | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [planExpanded, setPlanExpanded] = useState(false);
  const cooldown = useRef(0);

  const loadData = useCallback(async () => {
    const [md, st] = await Promise.allSettled([
      fetch('/kviz/api/feed/my-day', { credentials: 'include' }).then(r => r.ok ? r.json() : null),
      fetch('/kviz/api/feed/studio-today', { credentials: 'include' }).then(r => r.ok ? r.json() : null),
    ]);
    if (md.status === 'fulfilled' && md.value) setData(md.value);
    if (st.status === 'fulfilled' && st.value) setStudio(st.value);
    setLoaded(true);
  }, []);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => { const t = setInterval(loadData, 60000); return () => clearInterval(t); }, [loadData]);

  const liveUpdate = useCallback(() => {
    const now = Date.now();
    if (now - cooldown.current < 5000) return;
    cooldown.current = now;
    loadData();
  }, [loadData]);

  useLive(['schedule', 'funnel', 'tasks', 'kassa.changed'], liveUpdate);

  if (!loaded) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {[1, 2].map(i => <div key={i} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', height: 80, border: '1px solid var(--border)', opacity: 0.4 }} />)}
      </div>
    );
  }

  if (!data) return null;

  const { profile, plan, plan_total } = data;
  const { shift } = profile;
  const shownPlan = planExpanded ? plan : plan.slice(0, 5);
  const hiddenPlan = Math.max(0, plan_total - Math.min(plan.length, planExpanded ? plan.length : 5));

  function shiftLine(): string {
    if (shift.is_day_off) return 'Сегодня выходной';
    if (shift.status === 'on') {
      let s = `На смене с ${fmtTime(shift.since!)}`;
      if (shift.plan_to) s += `, до ${shift.plan_to.slice(0, 5)}`;
      return s;
    }
    if (shift.plan_from && shift.plan_to) return `Смена с ${shift.plan_from.slice(0, 5)} до ${shift.plan_to.slice(0, 5)}`;
    return 'Смена не открыта';
  }

  const firstName = profile.name ? profile.name.split(' ')[0] : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>

      {/* Profile + greeting */}
      <RowCard accentColor="var(--primary)">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Tip id="feed.myday.profile">
            <Avatar photoUrl={profile.photo_url} name={profile.name} size={48} online={true}
              onClick={() => window.parent?.postMessage({ type: 'open-profile', id: profile.id }, window.location.origin)} />
          </Tip>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {firstName ? `${firstName}, ${greeting()}` : greeting()}
            </div>
            <div style={{ fontSize: 12, marginTop: 1, color: shift.status === 'on' ? 'var(--primary)' : 'var(--text-2)', fontWeight: shift.status === 'on' ? 600 : 400 }}>
              {shiftLine()}
            </div>
            {profile.branch && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{profile.branch}</div>}
          </div>
        </div>
      </RowCard>

      {/* Plan */}
      {plan.length > 0 ? (
        <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)', overflow: 'hidden', boxShadow: 'var(--sh-1)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 6px' }}>
            <div style={{ width: 3, height: 20, background: 'var(--accent)', borderRadius: 2, flexShrink: 0 }} />
            <Tip id="feed.myday.plan">
              <div style={{ flex: 1, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>Дальше по плану</div>
            </Tip>
          </div>
          <div>
            {shownPlan.map((item, idx) => (
              <button key={item.id} onClick={() => openEntity(item.kind, item.id, item.client_id)}
                style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 0, background: idx === 0 ? 'var(--accent-soft)' : 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: '5px 14px' }}>
                <Tip id="feed.myday.plan.item">
                  <div style={{ width: 42, fontWeight: 700, fontSize: 12, color: item.overdue ? 'var(--danger)' : 'var(--text-2)', flexShrink: 0 }}>
                    {item.at ? fmtTime(item.at) : '—'}
                  </div>
                </Tip>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: item.overdue ? 'var(--danger)' : 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.overdue && <Tip id="feed.myday.overdue"><span style={{ fontSize: 11, fontWeight: 700, color: 'var(--danger)', marginRight: 4 }}>Просрочено</span></Tip>}
                    {item.title}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{item.subtitle}</div>
                </div>
              </button>
            ))}
            {!planExpanded && hiddenPlan > 0 && (
              <button onClick={() => setPlanExpanded(true)}
                style={{ width: '100%', padding: '7px 14px 10px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--accent)', fontFamily: 'inherit', textAlign: 'left' }}>
                Ещё {hiddenPlan} {hiddenPlan === 1 ? 'дело' : hiddenPlan < 5 ? 'дела' : 'дел'} на сегодня
              </button>
            )}
            {(planExpanded || hiddenPlan === 0) && <div style={{ height: 8 }} />}
          </div>
        </div>
      ) : (
        <RowCard accentColor="var(--border)">
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>На сегодня всё ✓</div>
        </RowCard>
      )}

      {/* Studio today */}
      {studio && Object.keys(studio).length > 0 && (
        <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)', overflow: 'hidden', boxShadow: 'var(--sh-1)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 6px' }}>
            <div style={{ width: 3, height: 20, background: 'var(--primary)', borderRadius: 2, flexShrink: 0 }} />
            <Tip id="feed.myday.studio">
              <div style={{ flex: 1, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>Студия сегодня</div>
            </Tip>
          </div>
          <div style={{ padding: '0 14px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {studio.sales_total !== undefined && (
              <Tip id="feed.myday.studio.sales">
                <button onClick={() => window.parent?.postMessage({ type: 'sw-tab', tab: 'reports' }, '*')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: 0, width: '100%' }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
                    {fmtMoney(studio.sales_total)}
                    {studio.sales_plan ? <span style={{ fontWeight: 400, color: 'var(--text-2)', fontSize: 12 }}> из {fmtMoney(studio.sales_plan)}</span> : null}
                  </div>
                  {studio.sales_plan ? (
                    <div style={{ height: 8, background: 'var(--border)', borderRadius: 4, margin: '4px 0' }}>
                      <div style={{ height: '100%', width: `${Math.min((studio.sales_total / studio.sales_plan) * 100, 100)}%`, background: 'var(--primary)', borderRadius: 4, transition: 'width 0.5s' }} />
                    </div>
                  ) : null}
                  {studio.has_refunds && studio.refunds_total !== undefined && (
                    <div style={{ fontSize: 11, color: 'var(--danger)' }}>Возвраты: {fmtMoney(studio.refunds_total)}</div>
                  )}
                </button>
              </Tip>
            )}
            {studio.attended !== undefined && (
              <Tip id="feed.myday.studio.attended">
                <button onClick={() => window.parent?.postMessage({ type: 'sw-tab', tab: 'schedule' }, '*')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: 0, width: '100%', display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span style={{ color: 'var(--text)' }}>Пришли</span>
                  <span style={{ fontWeight: 700, color: 'var(--text-2)' }}>{studio.attended}{studio.attended_total ? ` из ${studio.attended_total}` : ''}</span>
                </button>
              </Tip>
            )}
            {studio.trials !== undefined && (
              <Tip id="feed.myday.studio.trials">
                <button onClick={() => window.parent?.postMessage({ type: 'sw-tab', tab: 'schedule' }, '*')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: 0, width: '100%', display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span style={{ color: 'var(--text)' }}>Пробные</span>
                  <span style={{ fontWeight: 700, color: 'var(--text-2)' }}>{studio.trials}{studio.trials_total ? ` из ${studio.trials_total}` : ''}</span>
                </button>
              </Tip>
            )}
          </div>
        </div>
      )}

      {data.errors?.includes('bookings') && <div style={{ fontSize: 12, color: 'var(--danger)', padding: '4px 0' }}>Записи не загрузились</div>}
      {data.errors?.includes('tasks') && <div style={{ fontSize: 12, color: 'var(--danger)', padding: '4px 0' }}>Задачи не загрузились</div>}
      {data.errors?.includes('touches') && <div style={{ fontSize: 12, color: 'var(--danger)', padding: '4px 0' }}>Касания не загрузились</div>}
    </div>
  );
}
