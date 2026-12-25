// Rewrite /api/... → /kviz/api/... so the same paths work in dev (proxied) and prod
const pfx = (path: string) => path.startsWith('/api') ? '/kviz' + path : path;

export class ApiError extends Error {
  status: number;
  code: string | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(message: string, status: number, body: Record<string, any> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code as string | undefined;
    this.body = body;
  }
}

async function req(path: string, opts?: RequestInit) {
  const r = await fetch(pfx(path), { credentials: 'include', ...opts });
  if (r.status === 401) { (window.top || window).location.href = '/login'; throw new Error('Unauthorized'); }
  return r;
}

async function parseJson(r: Response) {
  const ct = r.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) {
    if (r.status === 502 || r.status === 503 || r.status === 504)
      throw new ApiError('Сервер перезапускается, повторите через минуту', r.status);
    if (r.status === 404)
      throw new ApiError('Действие не найдено на сервере', r.status);
    throw new ApiError(`HTTP ${r.status}: сервер вернул не JSON`, r.status);
  }
  const json = await r.json();
  if (!r.ok) throw new ApiError(json?.error ?? `HTTP ${r.status}`, r.status, json ?? {});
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
