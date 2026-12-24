// Rewrite /api/... → /kviz/api/... so the same paths work in dev (proxied) and prod
const pfx = (path: string) => path.startsWith('/api') ? '/kviz' + path : path;

async function req(path: string, opts?: RequestInit) {
  const r = await fetch(pfx(path), { credentials: 'include', ...opts });
  if (r.status === 401) { (window.top || window).location.href = '/login'; throw new Error('Unauthorized'); }
  return r;
}

async function parseJson(r: Response) {
  const ct = r.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) {
    if (r.status === 502 || r.status === 503 || r.status === 504)
      throw new Error('Сервер перезапускается, повторите через минуту');
    if (r.status === 404)
      throw new Error('Действие не найдено на сервере');
    throw new Error(`HTTP ${r.status}: сервер вернул не JSON`);
  }
  const json = await r.json();
  if (!r.ok) throw new Error(json?.error ?? `HTTP ${r.status}`);
  return json;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiGet<T = any>(path: string): Promise<T> {
  return parseJson(await req(path));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiPost<T = any>(path: string, body: unknown): Promise<T> {
  return parseJson(await req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiPatch<T = any>(path: string, body: unknown): Promise<T> {
  return parseJson(await req(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiDelete<T = any>(path: string): Promise<T> {
  return parseJson(await req(path, { method: 'DELETE' }));
}
