import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  FITBASE_TOKEN: z.string().min(1),
  FITBASE_CLUB: z.string().default('slimway'),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  CRON_SECRET: z.string().min(1),
  AGENT_USER_ID: z.coerce.number().default(40),
  TASK_RESPONSIBLE_IDS: z.string().default('33,39,35'),
  // "true" or any non-"false" string → dry run on
  TRIAL_AGENT_DRY_RUN:    z.string().transform(v => v !== 'false').default('true'),
  BUDGET_DRY_RUN:         z.string().transform(v => v !== 'false').default('true'),
  INACTIVE_DRY_RUN:       z.string().transform(v => v !== 'false').default('true'),
  LIFECYCLE_DRY_RUN:      z.string().transform(v => v !== 'false').default('true'),
  INACTIVE_DAYS_1:        z.coerce.number().default(7),
  INACTIVE_DAYS_2:        z.coerce.number().default(10),
  INACTIVE_DAYS_OWNER:    z.coerce.number().default(14),
  INACTIVE_DEADLINE_HOUR: z.coerce.number().default(20),
  BUDGET_DEFAULT:      z.coerce.number().default(69000),
  LTV_SOURCE:             z.enum(['purchase_amount', 'till_steps']).default('purchase_amount'),
  UNSORTED_DEFAULT_FUNNEL: z.coerce.number().default(1),
  ALERT_EMAIL: z.string().default('sergey.revnivcev@gmail.com'),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(1),
  WINDOW_PASSWORD: z.string().default(''),
  WINDOW_SECRET:   z.string().optional(),
  FITBASE_LEAD_URL_TEMPLATE:   z.string().optional(),
  FITBASE_CLIENT_URL_TEMPLATE: z.string().optional(),
  WATCH_REG_SCOPE: z.enum(['all', 'trial']).default('all'),
  SHIFTS_SHEET_WEBHOOK_URL: z.string().optional(),
  SHIFTS_SHEET_SECRET:      z.string().optional(),
  CONTROL_SHEET_URL:        z.string().optional(),
  CONTROL_SHEET_SECRET:     z.string().optional(),
  PBX_WEBHOOK_SECRET:       z.string().optional(),
  ONLINEPBX_DOMAIN:         z.string().optional(),
  ONLINEPBX_API_KEY:        z.string().optional(),
  FITBASE_OPS_SINCE: z.string().default('2026-01-01'),
  KASSA_MASTER_PASSWORD_HASH: z.string().optional(), // bcrypt hash; not set = master password disabled
  // ── Vault / security ──────────────────────────────────────────────────────
  ADMIN_VAULT_PASSWORD_HASH: z.string().optional(), // bcrypt hash; not set = vault disabled
  VAULT_PATH: z.string().optional(),               // secret live-link path ≥24 chars; not set = no live link
  RENDER_API_KEY: z.string().optional(),
  RENDER_SERVICE_ID: z.string().optional(),
  TOTP_ENC_KEY: z.string().optional(),             // 32 bytes hex for AES-256-GCM
  PUBLIC_BASE_URL: z.string().default('https://slimway-agent.onrender.com'),
  MAIL_RELAY_URL: z.string().optional(),           // Google Apps Script relay URL
  MAIL_RELAY_SECRET: z.string().optional(),        // shared secret for relay
  SYS_MAINTENANCE: z.string().transform(v => v === '1').default('0'),
  SYS_AZ5: z.string().transform(v => v === '1').default('0'),
  SYS_PZ1: z.string().transform(v => v === '1').default('0'),
  AZ5_DRY: z.string().transform(v => v === '1').default('0'),
  SCHEDULER_OFF: z.string().transform(v => v === '1').default('0'),
  RENDER: z.string().optional(), // set by Render platform
  HEALTH_SECRET: z.string().optional(),         // for GET /health/deep and POST /health/events
  APP_ENV: z.enum(['production', 'staging']).default('production'),
  PROD_SUPABASE_REF: z.string().optional(),     // staging guard: refuse to start if DB matches prod
  STAGING_MAIL_TO: z.string().optional(),       // staging: redirect all mail here
  SMOKE_URL: z.string().optional(),             // smoke-staging.ts target URL
  WATCH_RULES:                    z.string().default('NEW_LEAD,NEW_LEAD_NO_TASK,UNCONFIRMED_3H,NO_SHOW_UNCONFIRMED,NO_SHOW_NO_MARK,NO_SHOW_MARKED,CONTRACT_ENDING,CONTRACT_ENDED,AGENT_TASK,MANAGER_TASK_MISSED,SHIFT_LATE,SHIFT_NOT_CLOSED'),
  WATCH_NO_SHOW_EXCLUDE_TRAININGS: z.string().default('Аренда'),
  WATCH_EXCLUDE_CLIENT_IDS:        z.string().default('294'),
  CONTRACT_ENDED_DAYS:             z.coerce.number().default(14),
  WATCH_MAX_NEW_PER_RULE:          z.coerce.number().default(20),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('[Config] Missing or invalid env vars:');
  for (const [field, err] of Object.entries(parsed.error.flatten().fieldErrors)) {
    console.error(`  ${field}: ${(err as string[]).join(', ')}`);
  }
  process.exit(1);
}

export const env = parsed.data;

export const WATCH_RULES = new Set(
  env.WATCH_RULES.split(',').map(s => s.trim()).filter(Boolean),
);
export const WATCH_NO_SHOW_EXCLUDE = new Set(
  env.WATCH_NO_SHOW_EXCLUDE_TRAININGS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
);
export const WATCH_EXCLUDE_CLIENT_IDS_SET = new Set(
  env.WATCH_EXCLUDE_CLIENT_IDS.split(',').map(s => Number(s.trim())).filter(n => n > 0),
);

type Module = 'trial' | 'budget' | 'inactive' | 'lifecycle';
const DRY_FLAGS: Record<Module, boolean> = {
  trial:     env.TRIAL_AGENT_DRY_RUN,
  budget:    env.BUDGET_DRY_RUN,
  inactive:  env.INACTIVE_DRY_RUN,
  lifecycle: env.LIFECYCLE_DRY_RUN,
};
export function isDry(module: Module): boolean {
  return DRY_FLAGS[module];
}

// ── Funnel & stage constants (from Apps Script Config.js defaults) ──────────
export const AGENT_FUNNEL_ID = 1;
export const STAGE_BOOKED    = 3;   // Записался на пробную
export const STAGE_CONFIRMED = 52;  // Визит подтвержден
export const STAGE_DECISION  = 50;  // Принимает решение (Дожим)
export const STAGE_NOSHOW    = 55;  // Не пришел на пробную

export const TRIAL_TRAINING_ID  = 16; // event.training.id для пробного занятия
// Названия услуг/абонементов пробного — сравнение без учёта регистра/пробелов
export const TRIAL_SERVICE_NAMES: readonly string[] = [
  'Бесплатное пробное занятие',
  'Абонемент: Пробное занятие',
];
export function isTrialServiceName(name: string | null | undefined): boolean {
  if (!name) return false;
  const norm = name.trim().toLowerCase();
  return TRIAL_SERVICE_NAMES.some(t => norm === t.toLowerCase());
}
export const TRIAL_CHECK_HOURS  = 2;  // проверяем визит через N часов от начала
export const AGENT_TASK_DUE_HOURS = 2;

export const TASK_STATUS_OPEN      = 'O';
export const TASK_CATEGORY_CALL_ID = 2; // Звонок
export const TASK_CATEGORY_TASK_ID = 5; // Задание

// Registration statuses (string values from Fitbase — for trial.ts/watch.ts API calls)
export const REG_STATUS_BOOKED    = ['0'];
export const REG_STATUS_CONFIRMED = ['1'];
export const REG_STATUS_VISITED   = ['3'];
export const REG_STATUS_CANCELLED = ['2'];
export const REG_STATUS_NOSHOW    = ['4'];

// fitbase_visits.status numeric codes (for fitbaseCrmSync / metrics)
// 0 = записан, 1 = подтверждён, 2 = отказ/отмена, 3 = пришла, 4 = не пришла
export const VISIT_STATUS_BOOKED    = 0;
export const VISIT_STATUS_CONFIRMED = 1;
export const VISIT_STATUS_REFUSED   = 2;
export const VISIT_STATUS_VISITED   = 3;
export const VISIT_STATUS_NOSHOW    = 4;
// Статусы, при которых запись считается отменённой (excluded from "записи на пробное")
export const VISIT_CANCELLED_STATUSES = new Set([VISIT_STATUS_REFUSED]);

export function getResponsibleIds(): string[] {
  return env.TASK_RESPONSIBLE_IDS.split(',').map(s => s.trim()).filter(Boolean);
}

// Contracts where Fitbase has visits=null by mistake; key = normalized name (lower, single space)
export const VISITS_OVERRIDES: Record<string, number> = {
  'акция 12+12 — vacu activ + rollshape': 24,
};

export function lookupVisitsOverride(contractItemName: string): number | null {
  const key = contractItemName.toLowerCase().replace(/\s+/g, ' ').trim();
  return VISITS_OVERRIDES[key] ?? null;
}
