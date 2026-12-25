import { useState, useEffect, useRef, useCallback } from 'react';

export interface ClientSearchResult {
  id: string | null;
  crm_client_id?: string | null;
  fitbase_client_id?: number | null;
  name: string;
  phone: string | null;
  source?: string;
  measure_count?: number;
}

type FetchFn = (q: string, signal: AbortSignal) => Promise<ClientSearchResult[]>;

/**
 * Hook for client search with:
 * - 250 ms debounce
 * - AbortController per request (cancels previous in-flight requests)
 * - Shows previous results while loading (no blank flash)
 * - On clear → empty list immediately
 */
export function useClientSearch(fetchFn: FetchFn) {
  const [query, setQuery]       = useState('');
  const [results, setResults]   = useState<ClientSearchResult[]>([]);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Abort in-flight request immediately on query change
    if (abortRef.current) { abortRef.current.abort(); abortRef.current = null; }
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }

    const q = query.trim();
    if (!q) { setResults([]); setLoading(false); setError(null); return; }

    timerRef.current = setTimeout(async () => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      setError(null);
      try {
        const data = await fetchFn(q, ctrl.signal);
        if (!ctrl.signal.aborted) { setResults(data); setLoading(false); }
      } catch (e: unknown) {
        if ((e as { name?: string }).name === 'AbortError') return;
        setError('Не удалось найти — повторите');
        setLoading(false);
      }
    }, 250);

    return () => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [query, fetchFn]);

  const clear = useCallback(() => {
    setQuery('');
    setResults([]);
    setError(null);
    if (abortRef.current) abortRef.current.abort();
  }, []);

  return { query, setQuery, results, loading, error, clear };
}

/**
 * Default fetch function for /kviz/api/measure/clients
 */
export async function fetchMeasureClients(q: string, signal: AbortSignal): Promise<ClientSearchResult[]> {
  const res = await fetch(`/kviz/api/measure/clients?q=${encodeURIComponent(q)}`, { credentials: 'include', signal });
  if (!res.ok) throw new Error('http ' + res.status);
  return res.json() as Promise<ClientSearchResult[]>;
}

/**
 * Default fetch function for /kviz/api/crm/clients (CRM client search)
 */
export async function fetchCrmClients(q: string, signal: AbortSignal): Promise<ClientSearchResult[]> {
  const res = await fetch(`/kviz/api/crm/clients?search=${encodeURIComponent(q)}&limit=20`, { credentials: 'include', signal });
  if (!res.ok) throw new Error('http ' + res.status);
  const raw = await res.json() as { items?: Array<{ id: string; full_name: string; phone: string | null }> } | Array<{ id: string; full_name: string; phone: string | null }>;
  const items = Array.isArray(raw) ? raw : (raw.items ?? []);
  return items.map(c => ({ id: c.id, name: c.full_name, phone: c.phone }));
}
