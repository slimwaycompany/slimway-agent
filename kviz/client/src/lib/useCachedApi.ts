import { useState, useEffect, useRef } from 'react';
import { dcGet, dcSet, dcClear, dcEvict, isCacheable } from './dataCache';

// One-time migration: remove legacy localStorage keys
function pruneLs(user: string, key: string) {
  try { localStorage.removeItem(`cca:${user}:${key}`); } catch {}
}

export function writeCache(user: string, key: string, data: unknown): void {
  void dcSet(`${user}:${key}`, data);
}

export function useCachedApi<T>(
  user: string,
  key: string,
  url: string,
): { data: T | null; refreshing: boolean; reload: () => void; savedAt: number | null; stale: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [rev, setRev] = useState(0);
  const evicted = useRef(false);

  useEffect(() => {
    if (!evicted.current) { evicted.current = true; void dcEvict(); }
  }, []);

  useEffect(() => {
    const cacheKey = `${user}:${key}`;
    pruneLs(user, key);
    let cancelled = false;
    setRefreshing(true);

    dcGet<T>(cacheKey).then(hit => {
      if (cancelled) return;
      if (hit) { setData(hit.data); setSavedAt(hit.saved_at); }
    });

    fetch(url, { credentials: 'include' })
      .then(r => {
        if (r.status === 401) {
          void dcClear();
          window.parent?.postMessage({ type: 'auth-required' }, '*');
          throw new Error('401');
        }
        return r.json();
      })
      .then((d: T) => {
        if (cancelled) return;
        setData(d);
        setSavedAt(Date.now());
        if (isCacheable(url)) void dcSet(cacheKey, d);
        setRefreshing(false);
      })
      .catch(() => { if (!cancelled) setRefreshing(false); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, key, url, rev]);

  return { data, refreshing, reload: () => setRev(r => r + 1), savedAt, stale: refreshing && data !== null };
}
