import { lazy, Suspense, useEffect, useRef, useState, useCallback } from 'react';
import { Routes, Route, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { isEmbedded } from './utils/iframe';
import { PermContext } from './lib/permContext';
import { setCurrentUser } from './lib/currentUser';
import type { PermEntry, OrgUnit, AccessScope } from './lib/permContext';
import { TipsContext } from './lib/tipsContext';
import { Toaster } from './components/ui/Toaster';
import { ConfirmProvider } from './components/ui/ConfirmProvider';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
const EntityModalRouter = lazy(() => import('./components/EntityModalRouter').then(m => ({ default: m.EntityModalRouter })));
import './index.css';

// ── Lazy page imports ─────────────────────────────────────────────────────────
const HomePage          = lazy(() => import('./pages/HomePage'));
const QuizPage          = lazy(() => import('./pages/QuizPage'));
const SummaryPage       = lazy(() => import('./pages/SummaryPage'));
const HistoryPage       = lazy(() => import('./pages/HistoryPage'));
const NewPage           = lazy(() => import('./pages/NewPage'));
const NewMeasurePage    = lazy(() => import('./pages/measure/NewMeasurePage'));
const ClientPage        = lazy(() => import('./pages/measure/ClientPage'));
const PrintPage         = lazy(() => import('./pages/measure/PrintPage'));
const MeasureLayout     = lazy(() => import('./pages/measure/MeasureLayout').then(m => ({ default: m.MeasureLayout })));
const InBodyImportPage  = lazy(() => import('./pages/measure/InBodyImportPage'));
const InBodyScanPage    = lazy(() => import('./pages/measure/InBodyScanPage'));
const ManagerPage       = lazy(() => import('./pages/manager/ManagerPage'));
const AdminPage         = lazy(() => import('./pages/manager/AdminPage'));
const AdminReportsPage  = lazy(() => import('./pages/reports/ReportsPage'));
const DashboardsPage    = lazy(() => import('./pages/reports/DashboardsPage'));
const ResultsPage       = lazy(() => import('./pages/ResultsPage'));
const SharePage         = lazy(() => import('./pages/measure/SharePage'));
const SchedulePage      = lazy(() => import('./pages/crm/SchedulePage'));
const SettingsPage      = lazy(() => import('./pages/crm/SettingsPage'));
const ClientsPage       = lazy(() => import('./pages/crm/ClientsPage'));
const KassaPage         = lazy(() => import('./pages/crm/KassaPage'));
const FunnelPage        = lazy(() => import('./pages/crm/FunnelPage'));
const ChatsPage         = lazy(() => import('./pages/crm/ChatsPage'));
const BpPage            = lazy(() => import('./pages/crm/BpPage'));
const SkladPage         = lazy(() => import('./pages/crm/SkladPage'));
const ServicePage       = lazy(() => import('./pages/crm/ServicePage'));
const FeedPage          = lazy(() => import('./pages/crm/FeedPage'));
const IdeasPage         = lazy(() => import('./pages/crm/IdeasPage'));
const TasksPage         = lazy(() => import('./pages/crm/tasks/TasksPage'));
const ProfilePage       = lazy(() => import('./pages/crm/ProfilePage'));
const CheckinModal      = lazy(() => import('./pages/crm/bp/CheckinModal'));
const TeamChatWindow    = lazy(() => import('./pages/crm/TeamChatWindow'));
const TeamChatJoinPage  = lazy(() => import('./pages/crm/team-chat/JoinPage'));
const SaleViewModal     = lazy(() => import('./components/SaleViewModal'));

function PageSkeleton() {
  return (
    <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 12, opacity: 0.5 }}>
      {[80, 160, 120, 200].map((w, i) => (
        <div key={i} style={{ height: 16, width: w, background: 'var(--border)', borderRadius: 4, animation: 'pulse 1.4s ease-in-out infinite' }} />
      ))}
    </div>
  );
}

// ── Version banner ────────────────────────────────────────────────────────────
function VersionBanner() {
  const [show, setShow] = useState(false);
  const initialVer = useRef<string | null>(null);

  useEffect(() => {
    function check() {
      if (document.hidden) return;
      fetch('/kviz/api/status', { credentials: 'include' })
        .then(r => r.ok ? r.json() as Promise<{ version?: string | number }> : Promise.reject())
        .then(d => {
          if (!d.version) return;
          const v = String(d.version);
          if (!initialVer.current) { initialVer.current = v; return; }
          if (v !== initialVer.current) setShow(true);
        })
        .catch(() => {});
    }
    check();
    const t = setInterval(check, 5 * 60_000);
    return () => clearInterval(t);
  }, []);

  if (!show) return null;
  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 99999, background: 'var(--accent)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '8px 16px', fontSize: 13, fontFamily: 'var(--font,sans-serif)', paddingTop: 'max(8px, env(safe-area-inset-top))' }}>
      <span>Вышла новая версия</span>
      <button onClick={async () => {
        if ('serviceWorker' in navigator) { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map(r => r.unregister())); }
        if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
        window.location.reload();
      }} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: 6, padding: '4px 12px', color: '#fff', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Обновить</button>
      <button onClick={() => setShow(false)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', fontSize: 20, lineHeight: 1, padding: '0 4px' }}>×</button>
    </div>
  );
}

// ── Types ─────────────────────────────────────────────────────────────────────
interface MeResponse {
  authed: boolean;
  id?: string;
  login?: string;
  display_name?: string;
  role?: string;
  perms?: Record<string, PermEntry>;
  departments?: string[];
  head_of?: string[];
  branches?: string[] | 'all';
  units?: OrgUnit[];
  access?: Record<string, Record<string, { scope: AccessScope }>>;
  subordinates?: string[];
  can_change_passwords?: boolean;
  ui_tips_enabled?: boolean;
  active_branch_id?: string | null;
  ui_theme?: string;
}

interface AuthState {
  ok: boolean | null;
  role: string;
  perms: Record<string, PermEntry>;
  display_name: string;
  departments: string[];
  head_of: string[];
  branches: string[] | 'all';
  units: OrgUnit[];
  access: Record<string, Record<string, { scope: AccessScope }>>;
  subordinates: string[];
  userId: string;
  canChangePasswords: boolean;
  tipsEnabled: boolean;
  login: string;
  active_branch_id: string | null;
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const [state, setState] = useState<AuthState>({
    ok: null, role: '', perms: {}, display_name: '', departments: [], head_of: [], branches: [], units: [], access: {}, subordinates: [], userId: '', canChangePasswords: false, tipsEnabled: true, login: '', active_branch_id: null,
  });

  useEffect(() => {
    const onFail = () => {
      if (isEmbedded) { setState({ ok: false, role: '', perms: {}, display_name: '', departments: [], head_of: [], branches: [], units: [], access: {}, subordinates: [], userId: '', canChangePasswords: false, tipsEnabled: true, login: '', active_branch_id: null }); }
      else { window.location.href = '/window?returnTo=' + encodeURIComponent('/kviz/'); }
    };
    fetch('/kviz/api/me', { credentials: 'include' })
      .then(r => r.json() as Promise<MeResponse>)
      .then(d => {
        if (d.authed) {
          if (d.ui_theme) {
            const root = document.documentElement;
            if (d.ui_theme === 'dark') root.setAttribute('data-theme', 'dark');
            else root.removeAttribute('data-theme');
            try { localStorage.setItem('sw-theme', d.ui_theme); } catch {}
          }
          setCurrentUser(d.id ?? '');
          setState({
            ok: true, role: d.role ?? '', perms: d.perms ?? {}, display_name: d.display_name ?? '',
            departments: d.departments ?? [], head_of: d.head_of ?? [],
            branches: d.branches ?? [], units: d.units ?? [],
            access: d.access ?? {}, subordinates: d.subordinates ?? [],
            userId: d.id ?? '', canChangePasswords: d.can_change_passwords ?? false,
            tipsEnabled: d.ui_tips_enabled !== false,
            login: d.login ?? '', active_branch_id: d.active_branch_id ?? null,
          });
        }
        else onFail();
      })
      .catch(onFail);
  }, [navigate]);

  // Prefetch priority chunks when idle after auth
  useEffect(() => {
    if (!state.ok) return;
    const cb = () => {
      void import('./pages/crm/SchedulePage');
      void import('./pages/crm/ClientsPage');
      void import('./pages/crm/KassaPage');
      void import('./pages/crm/FunnelPage');
    };
    if (typeof requestIdleCallback !== 'undefined') requestIdleCallback(cb, { timeout: 5000 });
    else setTimeout(cb, 2000);
  }, [state.ok]);

  if (state.ok === null) return null;
  if (state.ok === false) return (
    <div style={{ padding: '2rem', textAlign: 'center', color: '#666', fontFamily: 'sans-serif' }}>
      Войдите во вкладке Овчарка и обновите страницу
    </div>
  );
  function setTipsEnabled(val: boolean) {
    setState(s => ({ ...s, tipsEnabled: val }));
    fetch('/kviz/api/me/ui', { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ui_tips_enabled: val }) }).catch(() => {});
  }

  return (
    <TipsContext.Provider value={{ enabled: state.tipsEnabled, setEnabled: setTipsEnabled }}>
      <PermContext.Provider value={{ role: state.role, perms: state.perms, display_name: state.display_name, departments: state.departments, head_of: state.head_of, branches: state.branches, units: state.units, access: state.access, subordinates: state.subordinates, userId: state.userId, canChangePasswords: state.canChangePasswords, login: state.login, active_branch_id: state.active_branch_id }}>
        {children}
      </PermContext.Provider>
    </TipsContext.Provider>
  );
}

function MeasureLandingPage() {
  const [sp] = useSearchParams();
  const s = sp.get('section');
  if (s === 'measure') return <NewMeasurePage />;
  if (s === 'inbody')  return <InBodyScanPage />;
  return <MeasureLayout />;
}

function TeamChatPageWrapper() {
  const [sp] = useSearchParams();
  const initialChatId = sp.get('chat_id') ?? undefined;
  return (
    <TeamChatWindow open page initialChatId={initialChatId}
      onClose={() => { try { window.parent.postMessage({ type: 'sw-team-chat-close' }, '*'); } catch {} }} />
  );
}

export default function App() {
  const [checkinOpen, setCheckinOpen] = useState(false);
  const closeCheckin = useCallback(() => setCheckinOpen(false), []);
  const [openSaleId, setOpenSaleId] = useState<string | null>(null);
  const [openEntity, setOpenEntity] = useState<{ kind: string; id: string } | null>(null);
  const closeEntity = useCallback(() => setOpenEntity(null), []);

  // Signal shell that this iframe is ready to receive sw-open messages
  useEffect(() => {
    try { window.parent.postMessage({ type: 'sw-ready' }, '*'); } catch {}
  }, []);

  // Listen for theme change or tab-home navigation from parent shell
  const navigate = useNavigate();
  const [homeNonce, setHomeNonce] = useState(0);
  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (!e.data) return;
      if (e.data.type === 'sw-theme') {
        const _p = window.location.pathname;
        if (_p.startsWith('/kviz/results') || _p.startsWith('/kviz/r/')) return;
        const t = e.data.theme as string, root = document.documentElement;
        if (t === 'dark') root.setAttribute('data-theme', 'dark');
        else root.removeAttribute('data-theme');
        try { localStorage.setItem('sw-theme', t); } catch {}
      } else if (e.data.type === 'sw-nav-home') {
        // Shell clicked active tab — force full remount at tab's root route
        const home = (e.data.home as string) ?? '';
        const path = home.startsWith('/kviz') ? (home.slice(5) || '/') : (home || '/');
        // clear per-section UI state so pages start fresh
        try { sessionStorage.removeItem('crm-settings-section'); sessionStorage.removeItem('reports-section'); } catch {}
        navigate(path, { replace: true });
        setHomeNonce(n => n + 1);
      } else if (e.data.type === 'sw-navigate') {
        const dest = (e.data.path as string) ?? '';
        const stripped = dest.startsWith('/kviz') ? dest.slice(5) : dest;
        if (stripped) navigate(stripped);
      } else if (e.data.type === 'sw-nav') {
        // Settings navigate to section from search palette
        const sec = (e.data.section as string) ?? '';
        if (sec) {
          try { sessionStorage.setItem('crm-settings-section', sec); } catch {}
          navigate('/settings');
        }
      } else if (e.data.type === 'sw-checkin-open') {
        setCheckinOpen(true);
      } else if (e.data.type === 'sw-chat-open') {
        try { window.parent.postMessage(e.data, '*'); } catch {}
      } else if (e.data.type === 'sw-open' && e.data.kind === 'sale' && e.data.id) {
        setOpenSaleId(String(e.data.id));
        try { window.parent.postMessage({ type: 'sw-opened', kind: 'sale', id: e.data.id }, '*'); } catch {}
      }
    }
    function onKey(e: KeyboardEvent) {
      const isK = e.key === 'k' || e.key === 'к';
      const mod = /Mac/.test(navigator.platform || '') ? e.metaKey : e.ctrlKey;
      if (mod && isK && !e.shiftKey) {
        e.preventDefault();
        window.parent?.postMessage({ type: 'sw-search-open' }, '*');
      }
    }
    function onEntityOpen(e: Event) {
      const { kind, id } = (e as CustomEvent<{ kind: string; id: string }>).detail;
      setOpenEntity({ kind, id });
    }
    window.addEventListener('message', onMsg);
    window.addEventListener('keydown', onKey);
    window.addEventListener('app:open-entity', onEntityOpen);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('keydown', onKey); window.removeEventListener('app:open-entity', onEntityOpen); };
  }, [navigate]);

  // Scroll-hide top bar: notify parent shell of scroll direction
  useEffect(() => {
    let lastY = window.scrollY, ticking = false, lastDir = '';
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY;
        const dir = y > lastY ? 'down' : 'up';
        if (dir !== lastDir) { lastDir = dir; try { window.parent.postMessage({ type: 'scroll-dir', dir }, '*'); } catch {} }
        lastY = y;
        ticking = false;
      });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <ConfirmProvider>
    <VersionBanner />
    <Suspense fallback={<PageSkeleton />}>
    <Routes key={homeNonce}>
      <Route path="/results" element={<ResultsPage />} />
      <Route path="/r/:token" element={<SharePage />} />
      <Route path="/" element={<ErrorBoundary name="home"><RequireAuth><HomePage /></RequireAuth></ErrorBoundary>} />
      <Route path="/new" element={<RequireAuth><NewPage /></RequireAuth>} />
      <Route path="/q/:id/summary" element={<RequireAuth><SummaryPage /></RequireAuth>} />
      <Route path="/q/:id/:step" element={<RequireAuth><QuizPage /></RequireAuth>} />
      <Route path="/history" element={<RequireAuth><HistoryPage /></RequireAuth>} />
      <Route path="/measure" element={<ErrorBoundary name="measure"><RequireAuth><MeasureLandingPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/measure/new" element={<RequireAuth><NewMeasurePage /></RequireAuth>} />
      <Route path="/measure/reports" element={<Navigate to="/reports" replace />} />
      <Route path="/measure/client/:id" element={<RequireAuth><ClientPage /></RequireAuth>} />
      <Route path="/measure/print" element={<RequireAuth><PrintPage /></RequireAuth>} />
      <Route path="/measure/inbody" element={<RequireAuth><InBodyScanPage /></RequireAuth>} />
      <Route path="/measure/inbody-import" element={<RequireAuth><InBodyImportPage /></RequireAuth>} />
      <Route path="/manager" element={<ErrorBoundary name="manager"><RequireAuth><ManagerPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/manager/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
      <Route path="/reports" element={<ErrorBoundary name="reports"><RequireAuth><AdminReportsPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/dashboards" element={<ErrorBoundary name="dashboards"><RequireAuth><DashboardsPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/reports/client/:id" element={<RequireAuth><ClientPage /></RequireAuth>} />
      <Route path="/metrics" element={<Navigate to="/reports" replace />} />
      <Route path="/crm/clients" element={<ErrorBoundary name="clients"><RequireAuth><ClientsPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/settings" element={<ErrorBoundary name="settings"><RequireAuth><SettingsPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/schedule" element={<ErrorBoundary name="schedule"><RequireAuth><SchedulePage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/funnel" element={<ErrorBoundary name="funnel"><RequireAuth><FunnelPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/cashier" element={<ErrorBoundary name="cashier"><RequireAuth><KassaPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/chats" element={<ErrorBoundary name="chats"><RequireAuth><ChatsPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/bp/*" element={<ErrorBoundary name="bp"><RequireAuth><BpPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/sklad/*" element={<ErrorBoundary name="sklad"><RequireAuth><SkladPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/service/*" element={<ErrorBoundary name="service"><RequireAuth><ServicePage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/feed" element={<ErrorBoundary name="feed"><RequireAuth><FeedPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/ideas" element={<ErrorBoundary name="ideas"><RequireAuth><IdeasPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/tasks" element={<ErrorBoundary name="tasks"><RequireAuth><TasksPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/team-chat" element={<ErrorBoundary name="team-chat"><RequireAuth><TeamChatPageWrapper /></RequireAuth></ErrorBoundary>} />
      <Route path="/team-chat/join/:token" element={<ErrorBoundary name="team-chat-join"><RequireAuth><TeamChatJoinPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/profile/:userId" element={<ErrorBoundary name="profile"><RequireAuth><ProfilePage /></RequireAuth></ErrorBoundary>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    <Toaster />
    <Suspense fallback={null}><CheckinModal open={checkinOpen} onClose={closeCheckin} /></Suspense>
    {openSaleId && <Suspense fallback={null}><SaleViewModal id={openSaleId} onClose={() => setOpenSaleId(null)} /></Suspense>}
    {openEntity && <Suspense fallback={null}><EntityModalRouter kind={openEntity.kind} id={openEntity.id} onClose={closeEntity} onChanged={closeEntity} /></Suspense>}
    </ConfirmProvider>
  );
}
