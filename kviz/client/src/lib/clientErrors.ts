// Client-side error reporter: catches JS errors and sends to /kviz/api/monitor/client-error.
// Rate limits: same fingerprint once per 60s, max 10 per minute total from this tab.

let perMinCount = 0;
let perMinTs = Date.now();
const sentRecently = new Set<string>();

function fingerprint(message: string, source: string): string {
  return `${message.slice(0, 100)}|${source.slice(0, 60)}`;
}

function sanitize(s: string): string {
  return s
    .replace(/[?&][^=&\s]*=([^&\s]+)/g, (m, v) => m.replace(v, '***'))
    .replace(/\b7\d{10}\b/g, '***phone***')
    .replace(/[\w.+-]+@[\w-]+\.\w+/g, '***email***')
    .slice(0, 2000);
}

function sendError(params: {
  message: string; stack: string; page: string;
}) {
  const now = Date.now();
  if (now - perMinTs > 60_000) { perMinCount = 0; perMinTs = now; }
  if (perMinCount >= 10) return;

  const fp = fingerprint(params.message, params.stack.slice(0, 80));
  if (sentRecently.has(fp)) return;
  sentRecently.add(fp);
  setTimeout(() => sentRecently.delete(fp), 60_000);
  perMinCount++;

  const body = JSON.stringify({
    fingerprint: fp,
    message: sanitize(params.message),
    stack: sanitize(params.stack),
    page: sanitize(params.page),
    app_version: String((window as Record<string, unknown>).__APP_VERSION__ ?? ''),
    user_agent: navigator.userAgent.slice(0, 300),
  });

  fetch('/kviz/api/monitor/client-error', {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body,
  }).catch(() => {});
}

export function installClientErrorHandlers(): void {
  window.addEventListener('error', (e) => {
    sendError({ message: e.message || 'Unknown error', stack: e.error?.stack || `${e.filename}:${e.lineno}`, page: location.pathname });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const err = e.reason;
    const message = err instanceof Error ? err.message : String(err ?? 'Unhandled rejection');
    sendError({ message, stack: err instanceof Error ? (err.stack ?? '') : '', page: location.pathname });
  });
}
