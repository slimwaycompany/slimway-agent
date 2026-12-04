import { useState, useEffect, useRef } from 'react';

function ck(user: string, key: string) { return `cca:${user}:${key}`; }

function readStale<T>(user: string, key: string): T | null {
  try {
    const s = localStorage.getItem(ck(user, key));
    return s ? (JSON.parse(s) as T) : null;
  } catch { return null; }
}

export function writeCache(user: string, key: string, data: unknown): void {
  try { localStorage.setItem(ck(user, key), JSON.stringify(data)); } catch {}
}

export function useCachedApi<T>(
  user: string,
  key: string,
  url: string,
): { data: T | null; refreshing: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(() => readStale<T>(user, key));
  const [refreshing, setRefreshing] = useState(true);
  const [rev, setRev] = useState(0);
  const prevCk = useRef(ck(user, key));

  useEffect(() => {
    const newCk = ck(user, key);
    if (prevCk.current !== newCk) {
      prevCk.current = newCk;
      const stale = readStale<T>(user, key);
      if (stale !== null) setData(stale);
    }
    setRefreshing(true);
    let cancelled = false;
    fetch(url, { credentials: 'include' })
      .then(r => {
        if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); }
        return r.json();
      })
      .then((d: T) => {
        if (cancelled) return;
        setData(d);
        try { localStorage.setItem(newCk, JSON.stringify(d)); } catch {}
        setRefreshing(false);
      })
      .catch(() => { if (!cancelled) setRefreshing(false); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, key, url, rev]);

  return { data, refreshing, reload: () => setRev(r => r + 1) };
}
