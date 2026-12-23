// In-memory reference-data cache (TTL 5 min). Invalidated on mutation.
// Never use for reads before writes — only for read-heavy reference endpoints.

const TTL = 5 * 60 * 1000;

interface Entry { data: unknown; expiresAt: number; }
const store = new Map<string, Entry>();
const pending = new Map<string, Promise<unknown>>();

export function cacheGet<T>(key: string): T | null {
  const e = store.get(key);
  if (!e) return null;
  if (Date.now() > e.expiresAt) { store.delete(key); return null; }
  return e.data as T;
}

export function cacheSet<T>(key: string, data: T): void {
  store.set(key, { data, expiresAt: Date.now() + TTL });
}

export function cacheInvalidate(key: string): void {
  store.delete(key);
  pending.delete(key);
}

export function cacheInvalidatePrefix(prefix: string): void {
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k);
  }
  for (const k of pending.keys()) {
    if (k.startsWith(prefix)) pending.delete(k);
  }
}

/** Load once; concurrent callers share the same in-flight promise. Errors are not cached. */
export function getOrLoad<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const hit = cacheGet<T>(key);
  if (hit !== null) return Promise.resolve(hit);
  const inflight = pending.get(key) as Promise<T> | undefined;
  if (inflight) return inflight;
  const p = loader().then(data => { cacheSet(key, data); return data; }).finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}
