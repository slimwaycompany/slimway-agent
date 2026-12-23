import { createContext, useContext } from 'react';

export interface PermEntry { level: 'view' | 'edit'; see_all: boolean; scope?: 'own' | 'branch' | 'all' | 'unit' }

export interface OrgUnit { id: string; path: string; is_head: boolean }

export type AccessScope = 'none' | 'own' | 'branch' | 'city' | 'network';

interface PermContextValue {
  role: string;
  perms: Record<string, PermEntry>;
  display_name: string;
  departments: string[];
  head_of: string[];
  branches: string[] | 'all';
  units: OrgUnit[];
  access: Record<string, Record<string, { scope: AccessScope }>>;
  subordinates: string[];
  userId: string;
  canChangePasswords: boolean;
  login: string;
  active_branch_id: string | null;
}

export const PermContext = createContext<PermContextValue>({
  role: '', perms: {}, display_name: '',
  departments: [], head_of: [], branches: [], units: [],
  access: {}, subordinates: [],
  userId: '', canChangePasswords: false,
  login: '', active_branch_id: null,
});

export function usePerm(key: string, level: 'view' | 'edit' = 'view'): boolean {
  const { role, perms, access } = useContext(PermContext);
  if (role === 'admin') return true;
  const p = perms[key];
  if (p !== undefined) return level === 'view' ? true : p.level === 'edit';
  // v3 fallback — только для view (вкладки). Edit-проверки действий должны идти
  // через useCan(item, action) — "одно право = одно действие" (task 140.4.2).
  if (level !== 'view') return false;
  const ia = access[key];
  if (!ia) return false;
  return (ia['view']?.scope ?? 'none') !== 'none';
}

/** True when user is on the v3 access system (has any access entry; not admin). */
export function useIsV3(): boolean {
  const { role, access } = useContext(PermContext);
  if (role === 'admin') return false;
  return Object.keys(access).length > 0;
}

/** Одно право = одно действие: v3 → useCan; legacy → usePerm(legacyKey, legacyLevel). */
export function useAllow(item: string, action: string, legacyKey?: string, legacyLevel: 'view' | 'edit' = 'edit'): boolean {
  const { role, perms, access } = useContext(PermContext);
  if (role === 'admin') return true;
  const isV3 = Object.keys(access).length > 0;
  if (isV3) return (access[item]?.[action]?.scope ?? 'none') !== 'none';
  if (!legacyKey) return false;
  const p = perms[legacyKey];
  if (!p) return false;
  return legacyLevel === 'view' ? true : p.level === 'edit';
}

export function useSeeAll(key: string): boolean {
  const { role, perms, access } = useContext(PermContext);
  if (role === 'admin') return true;
  if (perms[key] !== undefined) return Boolean(perms[key]?.see_all);
  // fallback: v3 view scope is non-'own' and non-'none'
  const viewScope = access[key]?.['view']?.scope ?? 'none';
  return viewScope !== 'none' && viewScope !== 'own';
}

export function useRole(): string {
  return useContext(PermContext).role;
}

export function useDepartments(): string[] {
  return useContext(PermContext).departments;
}

export function useCan(item: string, action: string): boolean {
  const { role, access } = useContext(PermContext);
  if (role === 'admin') return true;
  return (access[item]?.[action]?.scope ?? 'none') !== 'none';
}

export function useScope(item: string, action: string): AccessScope {
  const { role, access } = useContext(PermContext);
  if (role === 'admin') return 'network';
  return access[item]?.[action]?.scope ?? 'none';
}

export function useUserId(): string { return useContext(PermContext).userId; }
export function useCanChangePasswords(): boolean { return useContext(PermContext).canChangePasswords; }
export function useLogin(): string { return useContext(PermContext).login; }
export function useActiveBranchId(): string | null { return useContext(PermContext).active_branch_id; }

/** Check both permission and document-level scope in one call.
 *  For v3 users: scope 'own' requires doc.created_by_id === current userId.
 *  branch/city/network: allow (server enforces branches; client can't). */
export function useCanOnDoc(
  item: string, action: string,
  legacyKey: string, legacyLevel: 'view' | 'edit',
  doc: { branch_id?: string | null; created_by_id?: string | null } | null,
): boolean {
  const { role, access, perms, userId } = useContext(PermContext);
  if (role === 'admin') return true;
  if (!doc) return false;
  const isV3 = Object.keys(access).length > 0;
  if (!isV3) {
    const p = perms[legacyKey];
    if (!p) return false;
    return legacyLevel === 'view' ? true : p.level === 'edit';
  }
  const a = access[item]?.[action];
  if (!a || a.scope === 'none') return false;
  if (a.scope === 'own') return doc.created_by_id === userId;
  return true; // branch/city/network: server enforces, client shows button
}
