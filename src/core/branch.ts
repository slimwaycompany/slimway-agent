import type { ExtendedSession } from '../http/auth';
import { supabase } from '../db/supabase';

let _sql176: boolean | null = null;
/** Returns true once SQL-176 has been run (crm_branch_contacts table exists). */
export async function checkSql176(): Promise<boolean> {
  if (_sql176 !== null) return _sql176;
  const { error } = await (supabase.from('crm_branch_contacts') as any).select('id').limit(1);
  _sql176 = !(error && String(error.message ?? '').includes('42P01'));
  return _sql176;
}

let _sql178: boolean | null = null;
/** Returns true once SQL-178 has been run (studio_results.branch_id column exists). */
export async function checkSql178(): Promise<boolean> {
  if (_sql178 !== null) return _sql178;
  const { error } = await (supabase.from('studio_results') as any).select('branch_id').limit(1);
  _sql178 = !error;
  return _sql178;
}

let _sql213: boolean | null = null;
/** Returns true once SQL-213 has been run (tv_slides.branch_ids column exists). */
export async function checkSql213(): Promise<boolean> {
  if (_sql213 !== null) return _sql213;
  const { error } = await (supabase.from('tv_slides') as any).select('branch_ids').limit(1);
  _sql213 = !error;
  return _sql213;
}

export const FIRST_BRANCH_ID = '00000000-0000-0000-0000-000000000001';

/** Returns allowed branch IDs from the session. */
export function getAllowedBranches(session: ExtendedSession): string[] | 'all' {
  if (session.role === 'admin') return 'all';
  return session.branches;
}

/**
 * Returns the currently active branch ID for this session.
 * Priority: 1) session.active_branch_id if allowed; 2) first allowed; 3) FIRST_BRANCH_ID.
 * Safe to call even when SQL-167 hasn't been run (active_branch_id = null).
 */
export function getActiveBranchId(session: ExtendedSession | null): string {
  if (!session) return FIRST_BRANCH_ID;
  const activeBranchId = (session as any).active_branch_id as string | null | undefined;
  const allowed = getAllowedBranches(session);

  if (activeBranchId) {
    if (allowed === 'all') return activeBranchId;
    if ((allowed as string[]).includes(activeBranchId)) return activeBranchId;
  }

  if (allowed !== 'all' && (allowed as string[]).length > 0) {
    return (allowed as string[])[0];
  }

  return FIRST_BRANCH_ID;
}

/**
 * For reports/filters: returns the branch scope from request query.
 * ?branch_id=<id> → that branch (only if user has city/network scope).
 * ?branch_scope=all → 'all' (only if user has city/network scope).
 * Otherwise → active branch.
 */
export function branchScope(
  session: ExtendedSession,
  req: { query: Record<string, string | string[] | undefined> },
): string | 'all' {
  if (session.role === 'admin') {
    const qs = req.query.branch_scope as string | undefined;
    if (qs === 'all') return 'all';
    const qb = req.query.branch_id as string | undefined;
    if (qb) return qb;
    return getActiveBranchId(session);
  }

  // Determine max scope from v3 access
  let hasWideScope = false;
  for (const item of Object.values(session.access)) {
    for (const { scope } of Object.values(item)) {
      if (scope === 'network' || scope === 'city') { hasWideScope = true; break; }
    }
    if (hasWideScope) break;
  }

  if (hasWideScope) {
    const qs = req.query.branch_scope as string | undefined;
    if (qs === 'all') return 'all';
    const qb = req.query.branch_id as string | undefined;
    if (qb) return qb;
  }

  return getActiveBranchId(session);
}
