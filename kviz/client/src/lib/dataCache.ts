/* IndexedDB-based API response cache.
   Key format: "userId:branchId:url"
   Max 50 MB, 14 days. Falls back to no-op if IndexedDB unavailable. */

const DB_NAME = 'sw-cache';
const STORE   = 'api';
const MAX_AGE = 14 * 86_400_000;
const MAX_BYTES = 50 * 1024 * 1024;

// URL paths that must never be cached (security / privacy)
const NEVER_CACHE_RE = [
  /\/cash-reports\//,
  /\/reports\/variants/,
  /\/reports\/filter-options/,
  /\/z-report/,
  /\/salary/,
  /\/vault/,
  /\/me\/totp/,
  /\/anketa/,          // may contain IIN
  /\/chats\/.*\/messages/,
  /\/statement/,
  /\/finance\/reports/,
  /\/metrics\/branch-compare/,
  /\/reports\/sales/,
  /\/sklad\/moves/,
];

export function isCacheable(url: string): boolean {
  return !NEVER_CACHE_RE.some(r => r.test(url));
}

type Entry = { data: unknown; saved_at: number };
export type CacheHit<T> = { data: T; saved_at: number };

let _db: IDBDatabase | null = null;
let _open: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  if (_db)   return Promise.resolve(_db);
  if (_open) return _open;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  _open = new Promise(res => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess  = () => { _db = r.result; res(_db); };
    r.onerror    = () => res(null);
  });
  return _open;
}

export async function dcGet<T>(key: string): Promise<CacheHit<T> | null> {
  const d = await db();
  if (!d) return null;
  return new Promise(res => {
    const r = d.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    r.onsuccess = () => {
      const e = r.result as Entry | undefined;
      if (!e || Date.now() - e.saved_at > MAX_AGE) { res(null); return; }
      res({ data: e.data as T, saved_at: e.saved_at });
    };
    r.onerror = () => res(null);
  });
}

export async function dcSet(key: string, data: unknown): Promise<void> {
  const d = await db();
  if (!d) return;
  return new Promise(res => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ data, saved_at: Date.now() } as Entry, key);
    tx.oncomplete = () => res();
    tx.onerror    = () => res();
  });
}

export async function dcClear(prefix?: string): Promise<void> {
  const d = await db();
  if (!d) return;
  if (!prefix) {
    return new Promise(res => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => res();
      tx.onerror    = () => res();
    });
  }
  return new Promise(res => {
    const tx = d.transaction(STORE, 'readwrite');
    const s  = tx.objectStore(STORE);
    const rq = s.openCursor();
    rq.onsuccess = () => {
      const c = rq.result;
      if (!c) return;
      if ((c.key as string).startsWith(prefix)) c.delete();
      c.continue();
    };
    tx.oncomplete = () => res();
    tx.onerror    = () => res();
  });
}

export async function dcSize(): Promise<number> {
  const d = await db();
  if (!d) return 0;
  return new Promise(res => {
    let n = 0;
    const tx = d.transaction(STORE, 'readonly');
    const rq = tx.objectStore(STORE).openCursor();
    rq.onsuccess = () => {
      const c = rq.result;
      if (!c) return;
      try { n += JSON.stringify(c.value).length; } catch {}
      c.continue();
    };
    tx.oncomplete = () => res(n);
    tx.onerror    = () => res(0);
  });
}

// Call on startup — evict entries older than 14 days or when total exceeds 50 MB
export async function dcEvict(): Promise<void> {
  const d = await db();
  if (!d) return;
  const cut = Date.now() - MAX_AGE;
  return new Promise(res => {
    let total = 0;
    const tx = d.transaction(STORE, 'readwrite');
    const rq = tx.objectStore(STORE).openCursor();
    rq.onsuccess = () => {
      const c = rq.result;
      if (!c) return;
      const e = c.value as Entry;
      const size = JSON.stringify(e.data).length;
      if (e.saved_at < cut || total > MAX_BYTES) { c.delete(); }
      else { total += size; }
      c.continue();
    };
    tx.oncomplete = () => res();
    tx.onerror    = () => res();
  });
}
