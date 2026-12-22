import { useEffect, useState } from 'react';
import { Routes, Route, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { MeasureLayout } from './pages/measure/MeasureLayout';
import HomePage from './pages/HomePage';
import QuizPage from './pages/QuizPage';
import SummaryPage from './pages/SummaryPage';
import HistoryPage from './pages/HistoryPage';
import NewPage from './pages/NewPage';
import NewMeasurePage from './pages/measure/NewMeasurePage';
import ClientPage from './pages/measure/ClientPage';
import PrintPage from './pages/measure/PrintPage';
import ManagerPage from './pages/manager/ManagerPage';
import AdminPage from './pages/manager/AdminPage';
import AdminReportsPage from './pages/reports/ReportsPage';
import ResultsPage from './pages/ResultsPage';
import SharePage from './pages/measure/SharePage';
import InBodyImportPage from './pages/measure/InBodyImportPage';
import InBodyScanPage from './pages/measure/InBodyScanPage';
import PlaceholderPage from './pages/crm/PlaceholderPage';
import SchedulePage from './pages/crm/SchedulePage';
import SettingsPage from './pages/crm/SettingsPage';
import ClientsPage from './pages/crm/ClientsPage';
import KassaPage from './pages/crm/KassaPage';
import FunnelPage from './pages/crm/FunnelPage';
import ChatsPage from './pages/crm/ChatsPage';
import BpPage from './pages/crm/BpPage';
import SkladPage from './pages/crm/SkladPage';
import FeedPage from './pages/crm/FeedPage';
import IdeasPage from './pages/crm/IdeasPage';
import TasksPage from './pages/crm/tasks/TasksPage';
import ProfilePage from './pages/crm/ProfilePage';
import { isEmbedded } from './utils/iframe';
import { PermContext } from './lib/permContext';
import type { PermEntry, OrgUnit, AccessScope } from './lib/permContext';
import { TipsContext } from './lib/tipsContext';
import { Toaster } from './components/ui/Toaster';
import { ConfirmProvider } from './components/ui/ConfirmProvider';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import './index.css';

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
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const [state, setState] = useState<AuthState>({
    ok: null, role: '', perms: {}, display_name: '', departments: [], head_of: [], branches: [], units: [], access: {}, subordinates: [], userId: '', canChangePasswords: false, tipsEnabled: true,
  });

  useEffect(() => {
    const onFail = () => {
      if (isEmbedded) { setState({ ok: false, role: '', perms: {}, display_name: '', departments: [], head_of: [], branches: [], units: [], access: {}, subordinates: [], userId: '', canChangePasswords: false, tipsEnabled: true }); }
      else { window.location.href = '/window?returnTo=' + encodeURIComponent('/kviz/'); }
    };
    fetch('/kviz/api/me', { credentials: 'include' })
      .then(r => r.json() as Promise<MeResponse>)
      .then(d => {
        if (d.authed) setState({
          ok: true, role: d.role ?? '', perms: d.perms ?? {}, display_name: d.display_name ?? '',
          departments: d.departments ?? [], head_of: d.head_of ?? [],
          branches: d.branches ?? [], units: d.units ?? [],
          access: d.access ?? {}, subordinates: d.subordinates ?? [],
          userId: d.id ?? '', canChangePasswords: d.can_change_passwords ?? false,
          tipsEnabled: d.ui_tips_enabled !== false,
        });
        else onFail();
      })
      .catch(onFail);
  }, [navigate]);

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
      <PermContext.Provider value={{ role: state.role, perms: state.perms, display_name: state.display_name, departments: state.departments, head_of: state.head_of, branches: state.branches, units: state.units, access: state.access, subordinates: state.subordinates, userId: state.userId, canChangePasswords: state.canChangePasswords }}>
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

export default function App() {
  // Sync theme from server on initial load (corrects localStorage cache if stale)
  useEffect(() => {
    const p = window.location.pathname;
    if (p.startsWith('/kviz/results') || p.startsWith('/kviz/r/')) return;
    fetch('/kviz/api/me', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then((d: { ui_theme?: string } | null) => {
        if (!d?.ui_theme) return;
        const root = document.documentElement;
        if (d.ui_theme === 'dark') root.setAttribute('data-theme', 'dark');
        else root.removeAttribute('data-theme');
        try { localStorage.setItem('sw-theme', d.ui_theme); } catch {}
      })
      .catch(() => {});
  }, []);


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
    window.addEventListener('message', onMsg);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('keydown', onKey); };
  }, [navigate]);

  return (
    <ConfirmProvider>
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
      <Route path="/crm/feed" element={<ErrorBoundary name="feed"><RequireAuth><FeedPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/ideas" element={<ErrorBoundary name="ideas"><RequireAuth><IdeasPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/tasks" element={<ErrorBoundary name="tasks"><RequireAuth><TasksPage /></RequireAuth></ErrorBoundary>} />
      <Route path="/crm/profile/:userId" element={<ErrorBoundary name="profile"><RequireAuth><ProfilePage /></RequireAuth></ErrorBoundary>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    <Toaster />
    </ConfirmProvider>
  );
}
