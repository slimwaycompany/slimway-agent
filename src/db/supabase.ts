import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Agent, fetch as undiciFetch } from 'undici';
import { env } from '../config';
import { dbAls } from '../core/dbContext';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SB = SupabaseClient<any>;

class Az5Error extends Error {
  constructor() { super('[AZ5] База данных недоступна'); }
}

let _live: SB | null = null;
let _az5Active = false;

// One Agent for the process: keepAlive 60 s, pool up to 50 connections
const keepAliveAgent = new Agent({
  connections: 50,
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 300_000,
});

// Wraps undici fetch with ALS tracking and 20 s timeout
function sbFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const ctx = dbAls.getStore();
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 20_000);
  const signal = init?.signal
    ? combineSignals(init.signal as AbortSignal, controller.signal)
    : controller.signal;
  const t0 = Date.now();
  return (undiciFetch as unknown as typeof fetch)(input as string, {
    ...init,
    signal,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatcher: keepAliveAgent as any,
  } as RequestInit).then(
    (res) => {
      clearTimeout(tid);
      if (ctx) { ctx.calls++; ctx.ms += Date.now() - t0; }
      return res;
    },
    (err) => {
      clearTimeout(tid);
      if (ctx) { ctx.calls++; ctx.ms += Date.now() - t0; }
      throw err;
    },
  );
}

function combineSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  const c = new AbortController();
  const abort = () => c.abort();
  if (a.aborted || b.aborted) { c.abort(); return c.signal; }
  a.addEventListener('abort', abort, { once: true });
  b.addEventListener('abort', abort, { once: true });
  return c.signal;
}

function makeClient(url: string, key: string): SB {
  return createClient(url, key, {
    auth: { persistSession: false },
    global: { fetch: sbFetch as unknown as typeof fetch },
  });
}

function getClient(): SB {
  if (_az5Active || !_live) {
    return new Proxy({} as SB, {
      get(): () => never { return () => { throw new Az5Error(); }; },
    });
  }
  return _live;
}

if (env.SYS_AZ5) {
  _az5Active = true;
  console.warn('[supabase] SYS_AZ5=1 at startup — база недоступна');
} else {
  _live = makeClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
}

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
  _live = makeClient(url, key);
  _az5Active = false;
  console.log('[supabase] AZ5 restored');
}

export function isAz5Active(): boolean { return _az5Active; }
