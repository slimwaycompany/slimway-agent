import { env } from '../config';

export const isStaging = env.APP_ENV === 'staging';
export const isProduction = env.APP_ENV === 'production';

/** Call once at startup before any external connections. */
export function checkStagingGuard(): void {
  if (!isStaging) return;
  if (env.PROD_SUPABASE_REF && env.SUPABASE_URL.includes(env.PROD_SUPABASE_REF)) {
    console.error('[appEnv] FATAL: staging сервер подключён к боевой базе! Задайте PROD_SUPABASE_REF или поменяйте SUPABASE_URL.');
    process.exit(1);
  }
}

/** Returns true when an external channel (Fitbase, Wazzup, mail relay, PBX, Google Sheets)
 *  should be silenced in staging mode. */
export function isExternalDisabled(): boolean {
  return isStaging;
}
