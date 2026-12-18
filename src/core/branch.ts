import type { ExtendedSession } from '../http/auth';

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
