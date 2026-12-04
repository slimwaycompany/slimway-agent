import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { env } from '../config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SB = SupabaseClient<any>;

class Az5Error extends Error {
  constructor() { super('[AZ5] База данных недоступна'); }
}

let _live: SB | null = null;
let _az5Active = false;

function getClient(): SB {
  if (_az5Active || !_live) {
    // Proxy stub — any method/property access returns a function that throws
    return new Proxy({} as SB, {
      get(): () => never { return () => { throw new Az5Error(); }; },
    });
  }
  return _live;
}

// Initialize on first import based on startup env
if (env.SYS_AZ5) {
  _az5Active = true;
  console.warn('[supabase] SYS_AZ5=1 at startup — база недоступна');
} else {
  _live = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
}

// Exported client — Proxy always delegates to current _live (or stub if AZ5)
export const supabase: SB = new Proxy({} as SB, {
  get(_t, prop) {
    const client = getClient();
    const val = (client as unknown as Record<string | symbol, unknown>)[prop];
    if (typeof val === 'function') return (val as (...a: unknown[]) => unknown).bind(client);
    return val;
  },
});

export function activateAz5(): void {
  _az5Active = true;
  _live = null;
  console.log('[supabase] AZ5 activated');
}

export function restoreSupabase(url: string, key: string): void {
  _live = createClient(url, key, { auth: { persistSession: false } });
  _az5Active = false;
  console.log('[supabase] AZ5 restored');
}

export function isAz5Active(): boolean { return _az5Active; }
