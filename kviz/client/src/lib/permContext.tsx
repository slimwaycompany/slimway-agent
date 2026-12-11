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
}

export const PermContext = createContext<PermContextValue>({
  role: '', perms: {}, display_name: '',
  departments: [], head_of: [], branches: [], units: [],
  access: {}, subordinates: [],
});

export function usePerm(key: string, level: 'view' | 'edit' = 'view'): boolean {
  const { role, perms } = useContext(PermContext);
  if (role === 'admin') return true;
  const p = perms[key];
  if (!p) return false;
  return level === 'view' ? true : p.level === 'edit';
}

export function useSeeAll(key: string): boolean {
  const { role, perms } = useContext(PermContext);
  if (role === 'admin') return true;
  return Boolean(perms[key]?.see_all);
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
