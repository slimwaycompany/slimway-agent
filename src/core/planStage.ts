import { supabase } from '../db/supabase';

const BRANCH_ID = '00000000-0000-0000-0000-000000000001';

export interface PlanStageResult {
  stage: 1 | 2 | 3 | 4 | 5 | 6 | null; // null = no plan
  sessions_left: number;
  sessions_total: number;
  sessions_used: number;
  valid_until: string | null;
  extra_until: string | null;
  // CSS token name, e.g. '--stage-1-bg'
  bg_var: string;
  sat_var: string;
}

export const STAGE_DEFAULTS = {
  // [bg_light, sat_light, bg_dark, sat_dark]
  1: { bg: '#EDE9FE', sat: '#7C3AED' }, // purple (extra period)
  2: { bg: '#FEE2E2', sat: '#DC2626' }, // red (1 session left)
  3: { bg: '#FFEDD5', sat: '#EA580C' }, // orange (≤4 sessions)
  4: { bg: '#DBEAFE', sat: '#1D4ED8' }, // blue (beginning ≤2 used)
  5: { bg: '#FEF3C7', sat: '#D97706' }, // yellow (≤60% remaining)
  6: { bg: '#DCFCE7', sat: '#16A34A' }, // green (rest)
};

// New key-based stage system (used by schedule/day)
export type StageKey = 'last' | 'extra' | 'ending' | 'start' | 'middle' | 'active';

export interface StageConfig {
  key: StageKey;
  name: string;
  bg: string;
  sat: string;
  threshold?: number; // sessions count for ending/start, percent for middle
  enabled?: boolean;
}

export interface StageResult {
  key: StageKey;
  name: string;
  bg: string;
  sat: string;
}

export const STAGE_DEFAULTS_BY_KEY: Record<StageKey, { name: string; bg: string; sat: string }> = {
  last:   { name: 'Последний сеанс',  bg: '#FEE2E2', sat: '#DC2626' },
  extra:  { name: 'Доп. период',      bg: '#EDE9FE', sat: '#7C3AED' },
  ending: { name: 'Заканчивается',    bg: '#FFEDD5', sat: '#EA580C' },
  start:  { name: 'Начало',           bg: '#DBEAFE', sat: '#1D4ED8' },
  middle: { name: 'В процессе',       bg: '#FEF3C7', sat: '#D97706' },
  active: { name: 'Активен',          bg: '#DCFCE7', sat: '#16A34A' },
};

/** Human-readable description of a stage's matching rule (for tooltip). */
export function stageRuleDesc(key: string, stages?: StageConfig[] | null): string {
  const s = stages?.find(c => c.key === key);
  const thresh = (s as StageConfig & { threshold?: number } | undefined)?.threshold;
  switch (key) {
    case 'last':   return 'Последний сеанс';
    case 'extra':  return 'Доп. период (после срока абонемента)';
    case 'ending': return `Осталось ≤ ${thresh ?? 4} сеансов`;
    case 'start':  return `Использовано ≤ ${thresh ?? 2} сеансов`;
    case 'middle': return `Осталось ≤ ${thresh ?? 60}%`;
    case 'active': return 'Всё остальное';
    default:       return '';
  }
}

/** Compute stage by session number within the plan. */
export function calcStageBySessionNo(
  n: number,
  total: number,
  bookingDate: string,
  validUntil: string | null,
  extraUntil: string | null,
  stages?: StageConfig[] | null,
): StageResult | null {
  if (total <= 0 || n <= 0) return null;
  const cfg = new Map<StageKey, StageConfig>(stages?.map(s => [s.key, s]) ?? []);

  function resolve(key: StageKey): StageResult | null {
    const c = cfg.get(key);
    if (c?.enabled === false) return null;
    const def = STAGE_DEFAULTS_BY_KEY[key];
    return { key, name: c?.name ?? def.name, bg: c?.bg ?? def.bg, sat: c?.sat ?? def.sat };
  }

  const R = total - n;

  // 1. Last session
  if (n >= total) return resolve('last');

  // 2. Extra period
  if (validUntil && extraUntil && bookingDate > validUntil && bookingDate <= extraUntil) {
    const r = resolve('extra');
    if (r) return r;
  }

  // 3. Ending (R ≤ threshold, default 4)
  const endingThresh = cfg.get('ending')?.threshold ?? 4;
  if (R <= endingThresh) {
    const r = resolve('ending');
    if (r) return r;
  }

  // 4. Start (n ≤ threshold, default 2)
  const startThresh = cfg.get('start')?.threshold ?? 2;
  if (n <= startThresh) {
    const r = resolve('start');
    if (r) return r;
  }

  // 5. Middle (R/T ≤ threshold%, default 60%)
  const middleThresh = cfg.get('middle')?.threshold ?? 60;
  if ((R / total) * 100 <= middleThresh) {
    const r = resolve('middle');
    if (r) return r;
  }

  // 6. Active
  return resolve('active') ?? { key: 'active', ...STAGE_DEFAULTS_BY_KEY.active };
}

function nowUTC5(): Date { return new Date(Date.now() + 5 * 3600_000); }

function calcStage(
  sessionsLeft: number, sessionsTotal: number,
  validUntil: string | null, extraUntil: string | null,
  thresholds?: Record<string, unknown>,
): PlanStageResult['stage'] {
  if (sessionsTotal <= 0) return null;
  const now = nowUTC5();
  const todayStr = now.toISOString().slice(0, 10);

  const extraUntilStr = extraUntil ?? null;
  const validUntilStr = validUntil ?? null;

  // Stage 1: extra period (today > valid_until AND ≤ extra_until)
  if (validUntilStr && extraUntilStr) {
    if (todayStr > validUntilStr && todayStr <= extraUntilStr) return 1;
  }

  const sessUsed = sessionsTotal - sessionsLeft;
  const pct = sessionsTotal > 0 ? sessionsLeft / sessionsTotal : 1;

  const th = (thresholds ?? {}) as Record<string, number>;
  const lastThresh   = th.last    ?? 1;
  const orangeThresh = th.orange  ?? 4;
  const blueThresh   = th.blue    ?? 2;
  const yellowPct    = th.yellow  ?? 0.6;

  // Stage 2: 1 session left (last)
  if (sessionsLeft <= lastThresh) return 2;
  // Stage 3: ≤ orange threshold sessions
  if (sessionsLeft <= orangeThresh) return 3;
  // Stage 4: ≤ blue threshold used (beginning)
  if (sessUsed <= blueThresh) return 4;
  // Stage 5: ≤ yellowPct remaining
  if (pct <= yellowPct) return 5;
  // Stage 6: rest
  return 6;
}

// Get plan stage for a single client plan (uses sessions from all items)
export async function getClientPlanStage(planId: string): Promise<PlanStageResult | null> {
  const { data: cp } = await supabase
    .from('crm_client_plans')
    .select('id,sessions_left,sessions_total,valid_until,extra_until,crm_client_plan_items(sessions_left,sessions_total)')
    .eq('id', planId)
    .single();
  if (!cp) return null;

  // Sum all items for total/left
  const items = (cp.crm_client_plan_items ?? []) as { sessions_left: number | null; sessions_total: number | null }[];
  const total = items.reduce((s, it) => s + (it.sessions_total ?? 0), 0) || (cp.sessions_total ?? 0);
  const left  = items.reduce((s, it) => s + (it.sessions_left  ?? 0), 0) || (cp.sessions_left  ?? 0);

  // Load thresholds from crm_settings
  const { data: setting } = await supabase
    .from('crm_settings')
    .select('value').eq('branch_id', BRANCH_ID).eq('key', 'labels.progress').maybeSingle();
  const thresholds = (setting?.value as Record<string, unknown>) ?? {};

  const stage = calcStage(left, total, cp.valid_until as string | null, cp.extra_until as string | null, thresholds);
  return {
    stage,
    sessions_left:  left,
    sessions_total: total,
    sessions_used:  total - left,
    valid_until:  cp.valid_until as string | null,
    extra_until:  cp.extra_until as string | null,
    bg_var:  stage ? `--stage-${stage}-bg`  : '',
    sat_var: stage ? `--stage-${stage}-sat` : '',
  };
}

// Batch: get stages for many plans at once (used in schedule/day)
export async function batchPlanStages(
  planIds: string[],
  thresholds?: Record<string, unknown>,
): Promise<Map<string, PlanStageResult>> {
  const result = new Map<string, PlanStageResult>();
  if (!planIds.length) return result;

  const { data: plans } = await supabase
    .from('crm_client_plans')
    .select('id,sessions_left,sessions_total,valid_until,extra_until,crm_client_plan_items(sessions_left,sessions_total)')
    .in('id', planIds);

  for (const cp of (plans ?? []) as Record<string, unknown>[]) {
    const items = ((cp.crm_client_plan_items ?? []) as { sessions_left: number | null; sessions_total: number | null }[]);
    const total = items.reduce((s, it) => s + (it.sessions_total ?? 0), 0) || (cp.sessions_total as number ?? 0);
    const left  = items.reduce((s, it) => s + (it.sessions_left  ?? 0), 0) || (cp.sessions_left  as number ?? 0);
    const stage = calcStage(left, total, cp.valid_until as string | null, cp.extra_until as string | null, thresholds);
    result.set(cp.id as string, {
      stage, sessions_left: left, sessions_total: total, sessions_used: total - left,
      valid_until:  cp.valid_until as string | null,
      extra_until:  cp.extra_until as string | null,
      bg_var:  stage ? `--stage-${stage}-bg`  : '',
      sat_var: stage ? `--stage-${stage}-sat` : '',
    });
  }
  return result;
}
