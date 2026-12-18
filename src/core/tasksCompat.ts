import { supabase } from '../db/supabase';

export async function hasOpenTask(leadId: string): Promise<boolean> {
  const [{ count: kanban }, { count: legacy }] = await Promise.all([
    supabase.from('staff_cards').select('id', { count: 'exact', head: true })
      .eq('lead_id', leadId).eq('is_done', false).eq('is_archived', false),
    supabase.from('crm_lead_tasks').select('id', { count: 'exact', head: true })
      .eq('lead_id', leadId).eq('status', 'open'),
  ]);
  return (kanban ?? 0) > 0 || (legacy ?? 0) > 0;
}

export async function openTasksForLead(leadId: string): Promise<{ id: string; text: string; due_date: string | null; source: 'kanban' | 'legacy' }[]> {
  const [{ data: k }, { data: l }] = await Promise.all([
    supabase.from('staff_cards').select('id, title, due_at').eq('lead_id', leadId).eq('is_done', false).eq('is_archived', false),
    supabase.from('crm_lead_tasks').select('id, text, due_date').eq('lead_id', leadId).eq('status', 'open'),
  ]);
  return [
    ...(k ?? []).map(r => ({ id: r.id as string, text: r.title as string, due_date: (r.due_at as string | null), source: 'kanban' as const })),
    ...(l ?? []).map(r => ({ id: r.id as string, text: r.text as string, due_date: (r.due_date as string | null), source: 'legacy' as const })),
  ];
}
