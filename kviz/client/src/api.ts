// Rewrite /api/... → /kviz/api/... so the same paths work in dev (proxied) and prod
const pfx = (path: string) => path.startsWith('/api') ? '/kviz' + path : path;

async function req(path: string, opts?: RequestInit) {
  const r = await fetch(pfx(path), { credentials: 'include', ...opts });
  if (r.status === 401) { (window.top || window).location.href = '/login'; throw new Error('Unauthorized'); }
  return r;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiGet<T = any>(path: string): Promise<T> {
  const r = await req(path);
  return r.json();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiPost<T = any>(path: string, body: unknown): Promise<T> {
  const r = await req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiPatch<T = any>(path: string, body: unknown): Promise<T> {
  const r = await req(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiDelete<T = any>(path: string): Promise<T> {
  const r = await req(path, { method: 'DELETE' });
  return r.json();
}
