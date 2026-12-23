import crypto from 'crypto';
import express from 'express';
import { supabase } from '../db/supabase';
import { env } from '../config';
import { ACCESS_CATALOG, AccessScope, AccessAction, LEGACY_TO_V3, legacyPermsFromAccess } from '../core/permissions';

export const COOKIE_NAME  = 'swtoken';
export const COOKIE_MAX_S = 30 * 86400;

export interface TokenPayload {
  exp: number;
  id: string;
  login: string;
  display_name: string;
  role: string;
  v: number; // auth_version — tokens without v are invalid
  sid?: string; // app_sessions id — optional, old tokens without sid still work
}

export interface PermEntry {
  level: 'view' | 'edit';
  see_all: boolean;
  scope?: 'own' | 'branch' | 'all' | 'unit';
  branches?: string[] | 'all'; // only for tree-based users: which branches this perm covers
}

export interface ExtendedSession extends TokenPayload {
  perms: Record<string, PermEntry>;
  branch_id: string | null;
  all_branches: boolean;
  departments: string[];  // legacy dept codes (kept for transitional compat)
  head_of: string[];      // legacy dept heads (kept for transitional compat)
  branches: string[] | 'all'; // branch ids accessible
  units: Array<{ id: string; path: string; is_head: boolean }>; // org tree units
  // v3 access (populated when SQL-140.3 is executed and user is in org tree)
  access: Record<string, Record<string, { scope: AccessScope; branches: string[] | 'all' }>>;
  subordinates: string[]; // user IDs of subordinates (all subtree members when user is head)
  // SQL-154: undefined = column not yet added, false/true = actual value
  can_change_passwords?: boolean;
  // SQL-167: null = SQL not run or not set; string = active branch UUID
  active_branch_id: string | null;
}

// ── Org tree cache ──────────────────────────────────────────────────────────────

export interface OrgNode {
  id: string; parent_id: string | null; branch_id: string | null;
  head_user_id: string | null; kind: string; is_archived: boolean;
  name: string; short_name: string | null;
  children: string[];
}

let _orgTree: { nodes: Map<string, OrgNode>; exp: number } | null = null;

export async function loadOrgTree(): Promise<Map<string, OrgNode>> {
  if (_orgTree && Date.now() < _orgTree.exp) return _orgTree.nodes;
  const { data } = await supabase.from('app_org_units')
    .select('id, parent_id, branch_id, head_user_id, kind, is_archived, name, short_name');
  const nodes = new Map<string, OrgNode>();
  for (const r of (data || []) as any[]) {
    nodes.set(r.id, {
      id: r.id, parent_id: r.parent_id, branch_id: r.branch_id,
      head_user_id: r.head_user_id, kind: r.kind, is_archived: Boolean(r.is_archived),
      name: r.name || '', short_name: r.short_name || null, children: [],
    });
  }
  for (const [, n] of nodes) {
    if (n.parent_id && nodes.has(n.parent_id)) nodes.get(n.parent_id)!.children.push(n.id);
  }
  _orgTree = { nodes, exp: Date.now() + 60_000 };
  return nodes;
}

export function invalidateOrgCache(): void { _orgTree = null; }

function unitBranches(unitId: string, nodes: Map<string, OrgNode>): string[] | 'all' {
  const set = new Set<string>();
  const dfs = (id: string) => {
    const n = nodes.get(id); if (!n || n.is_archived) return;
    if (n.branch_id) set.add(n.branch_id);
    for (const c of n.children) dfs(c);
  };
  dfs(unitId);
  if (set.size > 0) return [...set];
  let cur = nodes.get(unitId)?.parent_id ?? null;
  while (cur) {
    const p = nodes.get(cur); if (!p) break;
    if (p.branch_id) return [p.branch_id];
    cur = p.parent_id;
  }
  return 'all';
}

// ── v3 access helpers ──────────────────────────────────────────────────────────

let _v3Available: boolean | null = null;

export async function checkV3Available(): Promise<boolean> {
  if (_v3Available !== null) return _v3Available;
  try {
    const { error } = await supabase.from('app_org_unit_access').select('unit_id').limit(0);
    if (error?.code === '42P01') {
      console.warn('[auth] SQL-140.3 не выполнен, работаем по правам 140.2');
      _v3Available = false;
    } else {
      _v3Available = true;
    }
  } catch { _v3Available = false; }
  return _v3Available;
}

let _sql154Available: boolean | null = null;

export async function checkSql154Available(): Promise<boolean> {
  if (_sql154Available !== null) return _sql154Available;
  try {
    const { error } = await supabase.from('app_users').select('can_change_passwords').limit(0);
    _sql154Available = !error || error.code !== '42703';
  } catch { _sql154Available = false; }
  return _sql154Available;
}

export function resetV3Cache(): void { _v3Available = null; _cityExpanded = null; _sql154Available = null; _sql167Available = null; }

let _sql167Available: boolean | null = null;

export async function checkSql167Available(): Promise<boolean> {
  if (_sql167Available !== null) return _sql167Available;
  try {
    const { error } = await supabase.from('app_users').select('active_branch_id').limit(0);
    _sql167Available = !error || error.code !== '42703';
  } catch { _sql167Available = false; }
  return _sql167Available;
}

// Fix 176.1: active_branch_id may point to an archived/deleted branch → schedule, clients etc. go empty
let _activeBranchSet: { ids: Set<string>; exp: number } | null = null;
async function getActiveBranchIdSet(): Promise<Set<string> | null> {
  if (_activeBranchSet && Date.now() < _activeBranchSet.exp) return _activeBranchSet.ids;
  const { data, error } = await (supabase.from('crm_branches') as any).select('id, is_active');
  if (error || !data) return null; // unknown → do not filter
  const ids = new Set<string>(((data as any[]) || []).filter((b: any) => b.is_active !== false).map((b: any) => b.id as string));
  _activeBranchSet = { ids, exp: Date.now() + 60_000 };
  return ids;
}
export function resetActiveBranchSetCache(): void { _activeBranchSet = null; }

let _cityExpanded: { map: Map<string, string[]>; exp: number } | null = null;

async function cityExpandBranches(branchIds: string[] | 'all'): Promise<string[] | 'all'> {
  if (branchIds === 'all') return 'all';
  if (branchIds.length === 0) return [];
  if (!_cityExpanded || Date.now() >= _cityExpanded.exp) {
    const { data } = await supabase.from('crm_branches').select('id, city_id').not('city_id', 'is', null);
    const byCity = new Map<string, string[]>();
    const branchToCity = new Map<string, string>();
    for (const r of (data || []) as any[]) {
      if (!r.city_id) continue;
      branchToCity.set(r.id as string, r.city_id as string);
      if (!byCity.has(r.city_id)) byCity.set(r.city_id, []);
      byCity.get(r.city_id)!.push(r.id as string);
    }
    const expanded = new Map<string, string[]>();
    for (const [bid, cid] of branchToCity) expanded.set(bid, byCity.get(cid) ?? [bid]);
    _cityExpanded = { map: expanded, exp: Date.now() + 60_000 };
  }
  const result = new Set<string>();
  for (const bid of branchIds) {
    const city = _cityExpanded.map.get(bid);
    if (city) city.forEach(b => result.add(b));
    else result.add(bid);
  }
  return [...result];
}

export function scopeRank(scope: AccessScope): number {
  switch (scope) {
    case 'none':    return 0;
    case 'own':     return 1;
    case 'branch':  return 2;
    case 'city':    return 3;
    case 'network': return 4;
    default:        return 0;
  }
}

function mergeAccessEntry(
  access: Record<string, Record<string, { scope: AccessScope; branches: string[] | 'all' }>>,
  item: string, action: string,
  scope: AccessScope, branches: string[] | 'all',
): void {
  if (!access[item]) access[item] = {};
  const ex = access[item][action];
  if (!ex) { access[item][action] = { scope, branches }; return; }
  const maxScope = scopeRank(scope) > scopeRank(ex.scope) ? scope : ex.scope;
  let newBranches: string[] | 'all';
  if (branches === 'all' || ex.branches === 'all') newBranches = 'all';
  else newBranches = [...new Set([...ex.branches, ...branches])];
  access[item][action] = { scope: maxScope, branches: newBranches };
}

export function canDo(session: ExtendedSession | null, item: string, action: string, minScope: AccessScope = 'own'): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  const a = (session.access[item] as Record<string, { scope: AccessScope; branches: string[] | 'all' } | undefined> | undefined)?.[action];
  if (!a) return false;
  return scopeRank(a.scope) >= scopeRank(minScope);
}

export function canDoAny(session: ExtendedSession | null, item: string, actions: string[]): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  return actions.some(a => canDo(session, item, a));
}

/** True when session is on the v3 access system (has any access entry; not admin). */
export function isV3User(session: ExtendedSession | null): boolean {
  if (!session) return false;
  if (session.role === 'admin') return false;
  return Object.keys(session.access).length > 0;
}

/**
 * One permission = one action. For v3 users only `canDo(item, action)` counts;
 * for legacy users fall back to `can(legacyKey, legacyLevel)` if provided.
 */
export function allow(
  session: ExtendedSession | null,
  item: string,
  action: string,
  legacyKey?: string,
  legacyLevel: 'view' | 'edit' = 'edit',
): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  if (isV3User(session)) return canDo(session, item, action);
  if (!legacyKey) return false;
  return can(session, legacyKey, legacyLevel);
}

export function scopeOfAction(session: ExtendedSession | null, item: string, action: string): AccessScope {
  if (!session) return 'none';
  if (session.role === 'admin') return 'network';
  return ((session.access[item] as Record<string, { scope: AccessScope } | undefined> | undefined)?.[action]?.scope) ?? 'none';
}

export function accessFilter(
  session: ExtendedSession,
  item: string,
  action: string,
): { all: true } | { branchIds: string[]; ownerIds: string[] | null } {
  if (session.role === 'admin') return { all: true };
  const a = (session.access[item] as Record<string, { scope: AccessScope; branches: string[] | 'all' } | undefined> | undefined)?.[action];
  if (!a || a.scope === 'none') return { branchIds: [], ownerIds: null };
  if (a.scope === 'network' || a.branches === 'all') return { all: true };
  if (a.scope === 'own') return { branchIds: a.branches as string[], ownerIds: [session.id] };
  return { branchIds: a.branches as string[], ownerIds: null };
}

/** Returns true if the session's access scope covers the given document. For v3 users only;
 *  legacy users always return true (allow() already checked the perm). */
export function scopeCoversDoc(
  session: ExtendedSession | null,
  item: string,
  action: string,
  doc: { branch_id?: string | null; created_by_id?: string | null },
): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  if (!isV3User(session)) return true;
  const a = session.access[item]?.[action];
  if (!a || a.scope === 'none') return false;
  if (a.scope === 'own') return doc.created_by_id === session.id;
  if (a.scope === 'network' || a.branches === 'all') return true;
  if (!doc.branch_id) return true;
  return (a.branches as string[]).includes(doc.branch_id);
}

export function ownerFilterIds(session: ExtendedSession, item: string, action: string): string[] | null {
  if (session.role === 'admin') return null;
  const a = (session.access[item] as Record<string, { scope: AccessScope } | undefined> | undefined)?.[action];
  if (!a || a.scope !== 'own') return null;
  // "Личное" = только то, что создал сам пользователь (без подчинённых, task 140.4.2)
  return [session.id];
}

export function requireDo(
  req: express.Request, res: express.Response,
  item: string, action: string,
  session: ExtendedSession | null,
): session is ExtendedSession {
  if (!session) { res.status(401).json({ error: 'Unauthorized' }); return false; }
  if (canDo(session, item, action)) return true;
  const itemDef = ACCESS_CATALOG[item];
  const actionLabel = (itemDef?.actions as Record<string, string> | undefined)?.[action] ?? action;
  const itemLabel = itemDef?.label ?? item;
  res.status(403).json({ error: `Нет доступа: ${actionLabel} — ${itemLabel}` });
  return false;
}

export function buildUnitPath(unitId: string, nodes: Map<string, OrgNode>): string {
  const parts: string[] = [];
  let cur: string | null = unitId;
  while (cur) {
    const n = nodes.get(cur); if (!n) break;
    if (n.kind !== 'root') parts.unshift(n.short_name || n.name);
    cur = n.parent_id;
  }
  return parts.join(' › ');
}

function mergePermEntry(
  perms: Record<string, PermEntry>, key: string,
  level: string, scope: 'own' | 'unit', branches: string[] | 'all',
): void {
  const ex = perms[key];
  if (!ex) {
    perms[key] = { level: level as 'view' | 'edit', see_all: scope === 'unit', scope, branches };
    return;
  }
  const newLevel = (ex.level === 'edit' || level === 'edit') ? 'edit' : 'view';
  const newScope: 'own' | 'unit' = (ex.scope === 'unit' || scope === 'unit') ? 'unit' : 'own';
  let newBranches: string[] | 'all';
  const a = ex.branches, b = branches;
  if (a === 'all' || b === 'all') newBranches = 'all';
  else newBranches = [...new Set([...(a ?? []), ...(b ?? [])])];
  perms[key] = { level: newLevel, see_all: newScope === 'unit', scope: newScope, branches: newBranches };
}

export function windowSecret(): string {
  return env.WINDOW_SECRET || env.CRON_SECRET;
}

export function makeToken(user: Omit<TokenPayload, 'exp'>): string {
  const exp     = Math.floor(Date.now() / 1000) + COOKIE_MAX_S;
  const payload = Buffer.from(JSON.stringify({ exp, ...user })).toString('base64url');
  const sig     = crypto.createHmac('sha256', windowSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function parseToken(token: string): TokenPayload | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload  = token.slice(0, dot);
  const sig      = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', windowSecret()).update(payload).digest('base64url');
  try {
    const eSig = Buffer.from(expected, 'base64url');
    const gSig = Buffer.from(sig,      'base64url');
    if (eSig.length !== gSig.length) return null;
    if (!crypto.timingSafeEqual(eSig, gSig)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as TokenPayload;
    if (data.exp <= Math.floor(Date.now() / 1000)) return null;
    if (!data.id || !data.login) return null;
    if (data.v === undefined || data.v === null) return null; // reject old tokens without auth_version
    return data;
  } catch { return null; }
}

export function getSession(req: express.Request): TokenPayload | null {
  const header = req.headers.cookie || '';
  const part   = header.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE_NAME + '='));
  const cookieToken = part ? part.slice(COOKIE_NAME.length + 1) : null;
  if (cookieToken) { const s = parseToken(cookieToken); if (s) return s; }
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return parseToken(auth.slice(7));
  return null;
}

// ── Permission cache (120 s TTL) ─────────────────────────────────────────────

interface CacheEntry { session: ExtendedSession; exp: number }
const permCache = new Map<string, CacheEntry>();
const permPending = new Map<string, Promise<ExtendedSession | null>>();

// Track last last_seen_at update per session (once per 60s)
const lastSeenUpdates = new Map<string, number>();

export async function getSessionWithPerms(req: express.Request): Promise<ExtendedSession | null> {
  const base = getSession(req);
  if (!base) return null;

  const cached = permCache.get(base.id);
  if (cached && Date.now() < cached.exp && cached.session.v === base.v) {
    // Even with cache hit, still update last_seen_at for active sessions
    if (base.sid) {
      const last = lastSeenUpdates.get(base.sid) ?? 0;
      if (Date.now() - last > 60_000) {
        lastSeenUpdates.set(base.sid, Date.now());
        void Promise.resolve(supabase.from('app_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', base.sid)).catch(() => {});
      }
    }
    return cached.session;
  }

  const pendingKey = `${base.id}:${base.v}`;
  const inFlight = permPending.get(pendingKey);
  if (inFlight) return inFlight;
  const p = _loadPerms(base).finally(() => permPending.delete(pendingKey));
  permPending.set(pendingKey, p);
  return p;
}

async function _loadPerms(base: TokenPayload): Promise<ExtendedSession | null> {
  const [sql154, sql167] = await Promise.all([checkSql154Available(), checkSql167Available()]);
  const { data: user, error: userErr } = await (supabase.from('app_users') as any)
    .select(`auth_version, is_active, fired_at, position_id, custom_permissions, branch_id, all_branches, is_dietitian, full_name${sql154 ? ', can_change_passwords' : ''}${sql167 ? ', active_branch_id' : ''}`)
    .eq('id', base.id)
    .maybeSingle();

  if (userErr) throw new Error(`[auth] DB error loading user: ${(userErr as { message: string }).message}`);
  if (!user || !user.is_active || user.fired_at || user.auth_version !== base.v) return null;

  // Check session revocation (sid present = new login with session tracking)
  if (base.sid) {
    const { data: sess } = await supabase
      .from('app_sessions').select('revoked_at').eq('id', base.sid).maybeSingle();
    if (sess?.revoked_at) return null;
    // Update last_seen_at once per 60s
    const last = lastSeenUpdates.get(base.sid) ?? 0;
    if (Date.now() - last > 60_000) {
      lastSeenUpdates.set(base.sid, Date.now());
      void Promise.resolve(supabase.from('app_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', base.sid)).catch(() => {});
    }
  }

  let perms: Record<string, PermEntry> = {};
  let departments: string[] = [];
  let head_of: string[] = [];
  let branches: string[] | 'all' = Boolean(user.all_branches) ? 'all' : [];
  let units: Array<{ id: string; path: string; is_head: boolean }> = [];
  let access: Record<string, Record<string, { scope: AccessScope; branches: string[] | 'all' }>> = {};
  let subordinates: string[] = [];

  if (base.role !== 'admin') {
    // Load org tree and check if user is in it
    const orgNodes = await loadOrgTree();
    const [memberRes, headRes, branchRows] = await Promise.all([
      supabase.from('app_org_unit_members').select('unit_id').eq('user_id', base.id),
      supabase.from('app_org_units').select('id').eq('head_user_id', base.id).eq('is_archived', false),
      supabase.from('app_user_branches').select('branch_id').eq('user_id', base.id),
    ]);
    const memberUnitIds = (memberRes.data || []).map((r: any) => r.unit_id as string);
    const headUnitIds   = (headRes.data  || []).map((r: any) => r.id as string);
    const userBranchIds = (branchRows.data || []).map((r: any) => r.branch_id as string);
    const inTree = memberUnitIds.length > 0 || headUnitIds.length > 0;

    if (inTree) {
      // ── Tree-based permission calculation ──────────────────────────────────────
      const allUnitIds = [...new Set([...memberUnitIds, ...headUnitIds])];
      const { data: unitPerms } = await supabase
        .from('app_org_unit_permissions')
        .select('unit_id, for_role, perm_key, level, scope')
        .in('unit_id', allUnitIds);

      for (const unitId of allUnitIds) {
        const isHead   = headUnitIds.includes(unitId);
        const isMember = memberUnitIds.includes(unitId);
        const ub = unitBranches(unitId, orgNodes);

        for (const perm of (unitPerms || []) as any[]) {
          if (perm.unit_id !== unitId) continue;
          const role = perm.for_role as string;
          if (role === 'head' && !isHead) continue;
          if (role === 'member' && !isMember) continue;
          // head: scope always 'unit'; member: use stored scope
          const scope: 'own' | 'unit' = (role === 'head' || perm.scope === 'unit') ? 'unit' : 'own';
          mergePermEntry(perms, perm.perm_key, perm.level, scope, ub);
        }

        units.push({ id: unitId, path: buildUnitPath(unitId, orgNodes), is_head: isHead });
      }

      // Personal exceptions on top (additive only)
      if (user.custom_permissions) {
        const { data: custom } = await supabase
          .from('app_user_permissions').select('perm_key, level, see_all, scope').eq('user_id', base.id);
        for (const r of (custom || []) as any[]) {
          const sc = r.scope as 'own' | 'branch' | 'all' | undefined;
          const mapped: 'own' | 'unit' = (sc === 'all' || sc === 'branch') ? 'unit' : 'own';
          mergePermEntry(perms, r.perm_key, r.level, mapped, 'all');
        }
      }

      // Compute session branches = union of all unit branches (for 'own' scope filtering)
      let allOwnBranches: string[] = [];
      let allBranchesFlag = false;
      for (const uid of allUnitIds) {
        const ub = unitBranches(uid, orgNodes);
        if (ub === 'all') { allBranchesFlag = true; break; }
        allOwnBranches = [...new Set([...allOwnBranches, ...ub])];
      }
      branches = allBranchesFlag ? 'all' : allOwnBranches;

      // ── v3 access ─────────────────────────────────────────────────────────
      if (await checkV3Available()) {
        const [v3Res, memberAllRes] = await Promise.all([
          supabase.from('app_org_unit_access').select('unit_id, item_key, action, scope').in('unit_id', allUnitIds),
          headUnitIds.length > 0
            ? supabase.from('app_org_unit_members').select('unit_id, user_id')
            : Promise.resolve({ data: [] }),
        ]);

        // Build access from unit rules
        for (const rule of (v3Res.data || []) as any[]) {
          // Skip rules whose action is not defined in the catalog for this item
          const catalogItem = ACCESS_CATALOG[rule.item_key as string];
          if (catalogItem && !(catalogItem.actions as Record<string, string>)[rule.action as string]) continue;
          const ruleScope = rule.scope as AccessScope;
          const ub = unitBranches(rule.unit_id as string, orgNodes);
          let ruleBranches: string[] | 'all';
          if (ruleScope === 'network') ruleBranches = 'all';
          else if (ruleScope === 'city') ruleBranches = await cityExpandBranches(ub === 'all' ? 'all' : ub);
          else ruleBranches = ub;
          mergeAccessEntry(access, rule.item_key as string, rule.action as string, ruleScope, ruleBranches);
        }

        // Apply "not wider than view" rule
        for (const item of Object.keys(access)) {
          const viewScope = access[item]['view']?.scope;
          if (!viewScope || viewScope === 'network') continue;
          for (const action of Object.keys(access[item])) {
            if (action === 'view') continue;
            const a = access[item][action];
            if (a && scopeRank(a.scope) > scopeRank(viewScope)) {
              access[item][action] = { ...a, scope: viewScope };
            }
          }
        }

        // Parent-scope constraint: bp.<proc>.<stage> not wider than bp.<proc>.view
        for (const item of Object.keys(access)) {
          const p = item.split('.');
          if (p.length === 3 && p[0] === 'bp') {
            const parentViewScope = access[`${p[0]}.${p[1]}`]?.['view']?.scope;
            if (parentViewScope && parentViewScope !== 'network') {
              for (const action of Object.keys(access[item])) {
                const a = access[item][action];
                if (a && scopeRank(a.scope) > scopeRank(parentViewScope)) {
                  access[item][action] = { ...a, scope: parentViewScope };
                }
              }
            }
          }
        }

        // Apply personal overrides
        const { data: personalRules } = await supabase
          .from('app_user_access').select('item_key, action, scope').eq('user_id', base.id);
        const userOwnBranches: string[] | 'all' = Boolean(user.all_branches) ? 'all' : userBranchIds;
        for (const rule of (personalRules || []) as any[]) {
          const pScope = rule.scope as AccessScope;
          if (!access[rule.item_key]) access[rule.item_key] = {};
          let pBranches: string[] | 'all';
          if (pScope === 'none') pBranches = [];
          else if (pScope === 'network') pBranches = 'all';
          else if (pScope === 'city') pBranches = await cityExpandBranches(userOwnBranches === 'all' ? 'all' : userOwnBranches);
          else pBranches = userOwnBranches === 'all' ? 'all' : userOwnBranches;
          access[rule.item_key as string][rule.action as string] = { scope: pScope, branches: pBranches };
        }

        // Compute subordinates (members of entire subtree of head units)
        if (headUnitIds.length > 0) {
          const membersByUnit = new Map<string, string[]>();
          for (const r of (memberAllRes.data || []) as any[]) {
            if (!membersByUnit.has(r.unit_id)) membersByUnit.set(r.unit_id, []);
            membersByUnit.get(r.unit_id)!.push(r.user_id as string);
          }
          const subSet = new Set<string>();
          const dfsSubtree = (nodeId: string) => {
            const node = orgNodes.get(nodeId);
            if (!node || node.is_archived) return;
            for (const m of (membersByUnit.get(nodeId) ?? [])) { if (m !== base.id) subSet.add(m); }
            if (node.head_user_id && node.head_user_id !== base.id) subSet.add(node.head_user_id);
            for (const childId of node.children) dfsSubtree(childId);
          };
          for (const hid of headUnitIds) dfsSubtree(hid);
          subordinates = [...subSet];
        }

        // Derive legacy perms from v3 access so canTab/can/usePerm work for tree users.
        // Old table app_org_unit_permissions is ignored for v3 users.
        perms = legacyPermsFromAccess(access) as Record<string, PermEntry>;
      }

    } else {
      // ── Transitional mode: position/dept-based (old system) ───────────────────
      let rows: Array<{ perm_key: string; level: string; see_all: boolean; scope?: string | null }> | null = null;
      if (user.custom_permissions) {
        const { data } = await supabase
          .from('app_user_permissions').select('perm_key, level, see_all, scope').eq('user_id', base.id);
        rows = data;
      } else if (user.position_id) {
        const { data } = await supabase
          .from('app_position_permissions').select('perm_key, level, see_all, scope').eq('position_id', user.position_id);
        rows = data;
      }
      for (const r of rows || []) {
        const sc = (r.scope as 'own' | 'branch' | 'all' | null) ?? 'branch';
        perms[r.perm_key] = { level: r.level as 'view' | 'edit', see_all: Boolean(r.see_all), scope: sc };
      }
      // is_dietitian: only grants rights to non-tree users
      if (user.is_dietitian) {
        const rd = perms['reports.dietitian'];
        if (!rd || rd.level !== 'edit') perms['reports.dietitian'] = { level: 'edit', see_all: rd?.see_all ?? false, scope: rd?.scope ?? 'branch' };
        const cm = perms['chats.main'];
        if (!cm || cm.level !== 'edit') perms['chats.main'] = { level: 'edit', see_all: cm?.see_all ?? false, scope: cm?.scope ?? 'branch' };
      }
      // Legacy dept head scope boost
      const { data: headDepts } = await supabase
        .from('app_departments').select('code, perm_blocks').eq('head_user_id', base.id).eq('is_archived', false);
      head_of = (headDepts || []).map((d: any) => d.code as string);
      if (head_of.length > 0) {
        for (const dept of headDepts || []) {
          const blocks = ((dept as any).perm_blocks as string[] | null) ?? [];
          for (const blockKey of blocks) {
            for (const key of Object.keys(perms)) {
              if (key === blockKey || key.startsWith(blockKey + '.')) {
                if (perms[key].scope !== 'all') perms[key] = { ...perms[key], scope: 'all', see_all: true };
              }
            }
          }
        }
      }
      branches = Boolean(user.all_branches) ? 'all' : userBranchIds;
    }
  }

  // Ignore an active branch that no longer exists or is archived; put live branches first
  const liveBranches = await getActiveBranchIdSet();
  let activeBranchIdChecked: string | null = sql167 ? ((user as any).active_branch_id as string | null) ?? null : null;
  if (activeBranchIdChecked && liveBranches && !liveBranches.has(activeBranchIdChecked)) {
    console.warn(`[auth] user ${base.id}: active_branch_id ${activeBranchIdChecked} is archived/missing — ignored`);
    activeBranchIdChecked = null;
  }
  if (liveBranches && Array.isArray(branches) && branches.length > 1) {
    branches = [...branches].sort((a, b) => Number(liveBranches.has(b)) - Number(liveBranches.has(a)));
  }

  const extended: ExtendedSession = {
    ...base,
    perms,
    branch_id: (user.branch_id as string | null) ?? null,
    all_branches: Boolean(user.all_branches),
    departments,
    head_of,
    branches,
    units,
    access,
    subordinates,
    can_change_passwords: sql154 ? Boolean((user as any).can_change_passwords) : undefined,
    active_branch_id: activeBranchIdChecked,
  };
  permCache.set(base.id, { session: extended, exp: Date.now() + 120_000 });
  return extended;
}

export function invalidateUserCache(userId: string): void {
  permCache.delete(userId);
}

export async function invalidatePositionCache(positionId: string): Promise<void> {
  const { data } = await supabase
    .from('app_users')
    .select('id')
    .eq('position_id', positionId)
    .eq('custom_permissions', false);
  for (const u of data || []) permCache.delete(u.id as string);
}

export function requirePerm(
  req: express.Request, res: express.Response,
  key: string, level: 'view' | 'edit' = 'view',
  session: ExtendedSession | null,
): session is ExtendedSession {
  if (!session) { res.status(401).json({ error: 'Unauthorized' }); return false; }
  if (can(session, key, level)) return true;
  res.status(403).json({ error: 'Нет доступа' });
  return false;
}

export function can(session: ExtendedSession | null, permKey: string, level: 'view' | 'edit' = 'view'): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  // Fast path: old perms (transitional mode users have session.perms populated)
  const p = session.perms[permKey];
  if (p) return level === 'view' ? true : p.level === 'edit';
  // v3 fallback — only for tab visibility (`level=view`). Edit checks on action-ключах
  // должны идти через canDo(item, action), иначе "Печать" даёт "Изменить"
  // (task 140.4.2: одно право = одно действие).
  if (Object.keys(session.access).length === 0) return false;
  if (level !== 'view') return false;
  const direct = session.access[permKey];
  if (direct) return !!(direct['view'] && direct['view'].scope !== 'none');
  const mapping = LEGACY_TO_V3[permKey];
  if (!mapping) return false;
  const itemAccess = session.access[mapping.item];
  if (!itemAccess) return false;
  return mapping.viewActions.some(a => { const e = itemAccess[a]; return e && e.scope !== 'none'; });
}

export function seeAll(session: ExtendedSession | null, permKey: string): boolean {
  if (!session) return false;
  if (session.role === 'admin') return true;
  if (session.perms[permKey]) return Boolean(session.perms[permKey].see_all);
  if (Object.keys(session.access).length === 0) return false;
  const item = ACCESS_CATALOG[permKey] ? permKey : LEGACY_TO_V3[permKey]?.item;
  if (!item) return false;
  const sc = scopeOfAction(session, item, 'view');
  return sc === 'branch' || sc === 'city' || sc === 'network';
}

export function scopeOf(session: ExtendedSession | null, permKey: string): 'own' | 'branch' | 'all' | 'unit' {
  if (!session) return 'own';
  if (session.role === 'admin') return 'all';
  if (session.perms[permKey]) return session.perms[permKey].scope ?? 'branch';
  if (Object.keys(session.access).length === 0) return 'own';
  const item = ACCESS_CATALOG[permKey] ? permKey : LEGACY_TO_V3[permKey]?.item;
  if (!item) return 'own';
  const sc = scopeOfAction(session, item, 'view');
  if (sc === 'network' || sc === 'city') return 'all';
  if (sc === 'branch') return 'branch';
  return 'own';
}

export function allowedBranches(session: ExtendedSession, permKey: string): string[] | 'all' {
  if (session.role === 'admin') return 'all';
  const perm = session.perms[permKey];
  if (!perm) return session.branches === 'all' ? 'all' : (session.branches as string[]);
  // Tree-based: 'unit' scope has pre-computed branches per perm
  if (perm.scope === 'unit' && perm.branches !== undefined) return perm.branches;
  if (perm.scope === 'all' || session.all_branches) return 'all';
  return session.branches === 'all' ? 'all' : (session.branches as string[]);
}

/** Invalidate all permission caches for users who are members or heads of an org unit. */
export async function invalidateUnitCache(unitId: string): Promise<void> {
  const [members, heads] = await Promise.all([
    supabase.from('app_org_unit_members').select('user_id').eq('unit_id', unitId),
    supabase.from('app_org_units').select('head_user_id').eq('id', unitId).maybeSingle(),
  ]);
  for (const m of (members.data || []) as any[]) invalidateUserCache(m.user_id as string);
  if (heads.data?.head_user_id) invalidateUserCache(heads.data.head_user_id as string);
  invalidateOrgCache();
}

// ── Auth helpers ──────────────────────────────────────────────────────────────

export function requireAuth(req: express.Request, res: express.Response): boolean {
  if (getSession(req)) return true;
  res.status(401).json({ error: 'Unauthorized' });
  return false;
}

export function requireAdmin(req: express.Request, res: express.Response): boolean {
  const session = getSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthorized' }); return false; }
  if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return false; }
  return true;
}

// ── Login log ─────────────────────────────────────────────────────────────────

export async function writeLoginLog(
  userId: string | null,
  login: string,
  ok: boolean,
  reason: string | null,
  ip: string,
  ua: string,
): Promise<void> {
  try {
    await supabase.from('app_login_log').insert({
      user_id: userId,
      login,
      ok,
      reason,
      ip,
      user_agent: ua,
    });
  } catch (e) {
    console.error('[writeLoginLog]', e);
  }
}

// ── DB-based rate limiter (replaces in-memory failMap) ────────────────────────

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX       = 10;

export async function checkLoginRate(login: string, ip: string): Promise<{ ok: boolean; waitMin: number }> {
  try {
    const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
    const { count } = await supabase
      .from('app_login_log')
      .select('*', { count: 'exact', head: true })
      .eq('login', login)
      .eq('ip', ip)
      .eq('ok', false)
      .gte('created_at', since);
    if ((count ?? 0) >= RATE_MAX) return { ok: false, waitMin: 15 };
    return { ok: true, waitMin: 0 };
  } catch {
    return { ok: true, waitMin: 0 }; // fail open if DB is unavailable
  }
}

// ── Legacy helpers — kept for callers not yet updated ─────────────────────────

export function getToken(req: express.Request): string | null {
  const header = req.headers.cookie || '';
  const part   = header.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE_NAME + '='));
  return part ? part.slice(COOKIE_NAME.length + 1) : null;
}

export function verifyToken(token: string): boolean {
  return parseToken(token) !== null;
}
