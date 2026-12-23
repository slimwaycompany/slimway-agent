import { AsyncLocalStorage } from 'node:async_hooks';

export interface DbCtx { calls: number; ms: number; }
export const dbAls = new AsyncLocalStorage<DbCtx>();
