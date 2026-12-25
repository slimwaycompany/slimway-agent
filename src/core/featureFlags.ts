import { supabase } from '../db/supabase';
import { FIRST_BRANCH_ID } from './branch';
import { isStaging } from './appEnv';

export const KVIZ_TAB_VISIBLE = false;

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: Fitbase disabled flag

let _fbDisabledCache: { value: boolean; at: number } | null = null;

export function invalidateFbDisabledCache(): void { _fbDisabledCache = null; }

export async function isFitbaseDisabled(): Promise<boolean> {
  if (isStaging) return true; // all external channels off in staging
  const now = Date.now();
  if (_fbDisabledCache && now - _fbDisabledCache.at < 60_000) return _fbDisabledCache.value;
  try {
    const { data } = await supabase
      .from('crm_settings')
      .select('value')
      .eq('branch_id', BRANCH_ID)
      .eq('key', 'fitbase.disabled')
      .maybeSingle();
    const value = data?.value === 'true' || data?.value === true;
    _fbDisabledCache = { value, at: now };
    return value;
  } catch {
    return _fbDisabledCache?.value ?? false;
  }
}
