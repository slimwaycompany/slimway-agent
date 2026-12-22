import { supabase } from '../db/supabase';

export async function writeAuditLog(opts: {
  entity_type: string;
  entity_id: string;
  action: string;
  actor: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await supabase.from('crm_audit_log').insert({
      entity_type: opts.entity_type,
      entity_id:   opts.entity_id,
      action:      opts.action,
      actor:       opts.actor,
      details:     opts.details ?? {},
    });
  } catch (e) {
    console.warn('[audit]', e);
  }
}
