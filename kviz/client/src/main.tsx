import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { installClientErrorHandlers } from './lib/clientErrors';

installClientErrorHandlers();

window.addEventListener('load', () => {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const load_ms = nav ? Math.round(nav.loadEventEnd - nav.startTime) : Math.round(performance.now());
  if (load_ms > 0 && load_ms < 60_000) {
    fetch('/kviz/api/monitor/page', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: window.location.pathname, load_ms, screen_w: window.innerWidth }),
    }).catch(() => {});
  }
});

if (window.self !== window.top) { document.documentElement.classList.add('embed'); }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
  <BrowserRouter basename={window.location.pathname === '/results' || window.location.pathname.startsWith('/r/') ? '/' : '/kviz'}>
      <App />
    </BrowserRouter>
  </StrictMode>
);
