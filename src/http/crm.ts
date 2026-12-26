import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { supabase } from '../db/supabase';
import { getSession, requireAuth, requireAdmin, getSessionWithPerms, can, canDo, requirePerm, seeAll, windowSecret, allow } from './auth';
import { startHistoryImport, runFitbaseHistoryImport, getHistoryImportJob, linkBodyClients, getLinkStats } from '../jobs/fitbaseHistoryImport';
import { ensureBodyClientForCrm, runClientsSync } from './measure';
import { fetchAll } from './metrics';
import { startBookingsImport, runBookingsImport, getBookingsImportJob, resetBookingsCheckpoint } from '../jobs/fitbaseBookingsImport';
import { batchAutoLabelsForDay, batchAutoLabelsToday, loadAutoLabelDefs, invalidateDefsCache, maybeRefreshLabelCache, refreshLabelCacheForClient, refreshLabelCacheFull } from '../core/clientAutoLabels';
import type { ClientExtraData } from '../core/clientAutoLabels';
import { runAutomation } from '../core/automation/engine';
import { buildOrParts } from '../lib/phoneSearch';
import { calcStageBySessionNo, stageRuleDesc } from '../core/planStage';
import type { StageConfig } from '../core/planStage';
import { emitLive } from '../core/liveBus';
import { cacheGet, cacheSet, cacheInvalidate, cacheInvalidatePrefix, getOrLoad } from '../lib/refCache';
import { notify } from '../lib/notify';
import { skladStockMap } from './sklad';
import { createZReportCard } from './bp';
import { createCard } from '../core/tasks';
import { invalidateReportSourceCache } from '../lib/reportData';
import { amountInWords } from '../lib/xlsxTemplate';
import { renderDoc } from './docs';
import { getActiveBranchId, FIRST_BRANCH_ID, checkSql176 } from '../core/branch';
import { resolveBranches, parseReportSettings } from '../core/reportFilter';
import { checkSql188, triggerEvaluate, evaluateDevices } from '../core/deviceService';
import { idempotent } from '../core/idempotency';
import { setMainPlan, refreshMainPlan, refreshAllMainPlans } from '../core/mainPlan';
import { assertShiftForMoney, ShiftError } from '../core/cashShift';
import { getRefundAvailable, validateRefundPayments, splitRefundProportional } from '../core/refundPayments';
import { freezeClient, unfreezeClient, runFreezeTick } from '../core/freeze';
import { getPlanBalances } from '../core/planBalance';
import { applyPromoCode } from '../core/promoCode';

const BRANCH_ID         = FIRST_BRANCH_ID; // legacy — being replaced per-handler; ASTANA-ONLY uses stay
const GENERIC_CRM_ERROR = 'Ошибка кассы, сообщите администратору';

/** Runs assertShiftForMoney BEFORE idempotent() so a shift error never gets cached. */
function shiftCheckMW(req: Request, res: Response, next: NextFunction) {
  const session = getSession(req);
  if (!session) return next();
  const branchId = getActiveBranchId(session as any);
  const body = req.body as Record<string, unknown>;
  const shiftId = typeof body.shift_id === 'string' ? body.shift_id : null;
  assertShiftForMoney(shiftId, branchId).then(() => next(), (e) => {
    if (e instanceof ShiftError) res.status(e.status).json(e.body);
    else next(e);
  });
}

let _sql219: boolean | null = null;
async function checkSql219(): Promise<boolean> {
  if (_sql219 !== null) return _sql219;
  const { error } = await (supabase.from('crm_client_label_cache') as any).select('client_id').limit(0);
  _sql219 = !error;
  return _sql219;
}

function refreshLabelCacheFull_safe(branchId: string): void {
  refreshLabelCacheFull(branchId).catch(e => console.error('[labelCache] full refresh error:', e));
}
const BCRYPT_RE         = /^\$2[aby]\$\d{2}\$.{53}$/;

/** Fire-and-forget bonus sync after a sale or refund. Errors are logged, not thrown. */
function bonusSyncFire(saleId: string, by: string): void {
  (supabase as any).rpc('crm_bonus_sync', { p_sale: saleId, p_by: by }).then(
    ({ error }: { error: any }) => { if (error && !error.message?.includes('does not exist')) console.error('[bonus-sync]', error.message); },
  );
}

let _sql155Available: boolean | null = null;
async function checkSql155Available(): Promise<boolean> {
  if (_sql155Available !== null) return _sql155Available;
  try {
    const { error } = await supabase.from('crm_refund_requests').select('rko_printed_at').limit(0);
    _sql155Available = !error || error.code !== '42703';
  } catch { _sql155Available = false; }
  return _sql155Available;
}

function isMasterConfigured(): boolean {
  const h = process.env.KASSA_MASTER_PASSWORD_HASH;
  return !!h && BCRYPT_RE.test(h);
}

// ── Kassa token (extra auth layer, stored only in React state) ─────────────────

interface KassaTokenPayload {
  branch_id: string;
  mode: 'sales' | 'full' | 'master';
  user_id: string;
  user_login: string;
  issued_at: number;
  exp: number;
  kv: 1;
}

function makeKassaToken(p: Omit<KassaTokenPayload, 'exp' | 'kv'>): string {
  const payload: KassaTokenPayload = { ...p, exp: Math.floor(Date.now() / 1000) + 12 * 3600, kv: 1 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', windowSecret()).update('kassa.' + encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function parseKassaToken(token: string | undefined): KassaTokenPayload | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', windowSecret()).update('kassa.' + encoded).digest('base64url');
  try {
    const eSig = Buffer.from(expected, 'base64url');
    const gSig = Buffer.from(sig, 'base64url');
    if (eSig.length !== gSig.length) return null;
    if (!crypto.timingSafeEqual(eSig, gSig)) return null;
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as KassaTokenPayload;
    if (data.exp <= Math.floor(Date.now() / 1000)) return null;
    if (data.kv !== 1) return null;
    return data;
  } catch { return null; }
}

// Returns mode on success, responds with 403 and returns null on failure.
// Pass allowedModes=[] to allow any mode.
function requireKassaToken(
  req: Request, res: Response,
  allowedModes: Array<'sales' | 'full' | 'master'> = []
): KassaTokenPayload | null {
  const token = req.headers['x-kassa-token'] as string | undefined;
  const payload = parseKassaToken(token);
  if (!payload) { res.status(403).json({ error: 'Требуется вход в кассу' }); return null; }
  if (allowedModes.length > 0 && !allowedModes.includes(payload.mode)) {
    res.status(403).json({ error: 'Недоступно в режиме продаж' }); return null;
  }
  return payload;
}
const VALID_PHASES   = new Set(['active', 'finishing']);
const VALID_STATUSES = new Set(['working', 'repair', 'disabled', 'broken']);
const VALID_PM_KIND  = new Set(['cash', 'cashless']);

// crm_* tables store phone as 7XXXXXXXXXX (no + prefix)
function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 11 && d[0] === '7') return d;
  return null;
}
function iinToDob(iin: string): string | null {
  if (!/^\d{12}$/.test(iin)) return null;
  const yy = iin.slice(0, 2), mm = iin.slice(2, 4), dd = iin.slice(4, 6);
  const c = parseInt(iin[6]);
  const century = c <= 2 ? '19' : c <= 4 ? '20' : '18';
  if (parseInt(mm) < 1 || parseInt(mm) > 12 || parseInt(dd) < 1 || parseInt(dd) > 31) return null;
  return `${century}${yy}-${mm}-${dd}`;
}
async function writeAudit(entity_type: string, entity_id: string, action: string, actor: string) {
  try { await supabase.from('crm_audit_log').insert({ entity_type, entity_id, action, actor, details: {} }); } catch {}
}

async function checkPlanTime(clientPlanId: string | null, date: string, time: string): Promise<{ code: string; error: string } | null> {
  if (!clientPlanId || !date || !time) return null;
  const startsAt = `${date}T${time.slice(0, 5)}:00+05:00`;
  const { data: cp, error: cpErr } = await supabase.from('crm_client_plans')
    .select('name,allowed_weekdays,time_from,time_to,crm_plans!plan_id(name)')
    .eq('id', clientPlanId).maybeSingle();
  if (cpErr) throw cpErr;
  const { data: code, error: rpcErr } = await supabase.rpc('crm_plan_time_error', { p_plan_id: clientPlanId, p_starts_at: startsAt, p_phase: 'active' });
  if (rpcErr) throw rpcErr;
  if (!code) return null;
  const cpR = cp as Record<string, unknown> | null;
  const planName = (cpR?.name as string) || ((cpR?.crm_plans as Record<string, unknown> | null)?.name as string) || 'Абонемент';
  const days = cpR?.allowed_weekdays as number[] | null;
  const tf = cpR?.time_from ? String(cpR.time_from).slice(0, 5) : null;
  const tt = cpR?.time_to ? String(cpR.time_to).slice(0, 5) : null;
  const DS = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
  const dow = new Date(date + 'T12:00:00').getDay();
  const wd = dow === 0 ? 7 : dow;
  const [, mm, dd] = date.split('-');
  const datePart = `${DS[wd]} ${dd}.${mm}`;
  const restriction = [
    days?.length && days.length < 7 ? days.map(d => DS[d]).join(', ') : null,
    tf && tt ? `${tf}–${tt}` : null,
  ].filter(Boolean).join(', ');
  return { code: String(code), error: `Абонемент «${planName}» действует ${restriction || 'без ограничений'}. На ${datePart}, ${time.slice(0, 5)} записать нельзя` };
}

export type CreateCrmClientResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; error: string; client_id?: string; client_full_name?: string; client_branch_id?: string; client_branch_name?: string };

export async function createCrmClient(
  b: Record<string, unknown>,
  session: { display_name: string; id: string },
  branchId = FIRST_BRANCH_ID,
): Promise<CreateCrmClientResult> {
  if (!b.full_name) return { ok: false, status: 400, error: 'Укажите ФИО клиента' };
  let phone: string | null = null;
  if (b.phone) {
    phone = normalizePhone(String(b.phone));
    if (!phone) return { ok: false, status: 400, error: 'Неверный формат телефона' };
    const { data: dup } = await supabase.from('crm_clients')
      .select('id,full_name,branch_id').eq('phone', phone).eq('is_deleted', false).maybeSingle();
    if (dup) {
      const d = dup as Record<string, unknown>;
      let dupBranchName: string | null = null;
      if (d.branch_id && d.branch_id !== branchId) {
        const { data: br } = await (supabase.from('crm_branches') as any).select('short_code,name').eq('id', d.branch_id).maybeSingle();
        dupBranchName = br ? `${(br as any).short_code ?? ''} ${(br as any).name ?? ''}`.trim() : null;
      }
      return { ok: false, status: 409, error: 'client_exists', client_id: d.id as string, client_full_name: d.full_name as string, client_branch_id: d.branch_id as string | undefined, client_branch_name: dupBranchName ?? undefined };
    }
  }
  const iin = b.iin ? String(b.iin).replace(/\D/g, '') : null;
  if (iin && iin.length !== 12) return { ok: false, status: 400, error: 'ИИН должен содержать 12 цифр' };
  let birth_date = b.birth_date ?? null;
  if (iin && !birth_date) birth_date = iinToDob(iin);
  const mergedForProfile = { full_name: b.full_name, phone, birth_date, iin,
    id_issued_by: b.id_issued_by, id_valid_until: b.id_valid_until,
    ad_source_id: b.ad_source_id, referrer_client_id: b.referrer_client_id };
  const profile_complete = await computeProfileComplete(mergedForProfile);
  const { data, error } = await supabase.from('crm_clients').insert({
    branch_id: branchId, full_name: String(b.full_name).trim(), phone, iin,
    birth_date: birth_date ?? null, ad_source_id: b.ad_source_id ?? null,
    referrer_client_id: b.referrer_client_id ?? null,
    id_issued_by: b.id_issued_by ?? null, id_valid_until: b.id_valid_until ?? null,
    contraindications: b.contraindications ?? null, notes: b.notes ?? null,
    gender: (b.gender === 'male' ? 'male' : 'female'),
    instagram: normSocial(b.instagram), tiktok: normSocial(b.tiktok),
    email: !b.email ? null : String(b.email).trim().toLowerCase() || null,
    profile_complete, source: 'manual',
    status: 'active', is_deleted: false, created_by: session.display_name,
    manager_user_id: (b.manager_user_id as string | undefined) ?? session.id,
  }).select().single();
  if (error) return { ok: false, status: 500, error: error.message };
  const row = data as Record<string, unknown>;
  await writeAudit('client', row.id as string, 'create', session.display_name);
  ensureBodyClientForCrm(row.id as string).catch(e => console.error('[crm] ensureBodyClient on create:', e));
  return { ok: true, data: row };
}

async function inChunks<T>(
  ids: string[],
  fn: (chunk: string[]) => Promise<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const CHUNK = 150;
  const results: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await fn(ids.slice(i, i + CHUNK));
    if (error) console.error('[inChunks]', error.message);
    if (data) results.push(...data);
  }
  return results;
}

let _cashPmIds: string[] | null = null;
async function getCashPmIds(): Promise<string[]> {
  if (_cashPmIds) return _cashPmIds;
  const { data } = await supabase.from('crm_payment_methods').select('id').in('kind', ['cash', 'cashless']);
  _cashPmIds = (data ?? []).map((m: Record<string,unknown>) => m.id as string);
  return _cashPmIds;
}
function maskPhone(p: string): string {
  return `+7 7•• ••• •• ${p.slice(-2)}`;
}
function n0(v: unknown): number { const x = Number(v); return isNaN(x) ? 0 : x; }
function nNull(v: unknown): number | null { if (v === '' || v == null) return null; const x = Number(v); return isNaN(x) ? null : x; }
function normSocial(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.replace(/^https?:\/\/[^/]+\//i, '').replace(/^@/, '').split('?')[0].replace(/\/$/, '') || null;
}

// Cash in open shift: opening + cashSales + movIn - cashRefunds - movOut
export async function shiftBalance(shiftId: string): Promise<{ cash: number; noncash: number }> {
  const { data: sh } = await supabase.from('crm_cash_shifts').select('opening_cash').eq('id', shiftId).single();
  const opening = Number((sh as Record<string, unknown> | null)?.opening_cash ?? 0);

  const { data: salesInShift } = await supabase.from('crm_sales').select('id').eq('shift_id', shiftId);
  const saleIds = (salesInShift ?? []).map((s: Record<string, unknown>) => s.id as string);
  const { data: refundsInShift } = await supabase.from('crm_refunds').select('id').eq('shift_id', shiftId);
  const refundIds = (refundsInShift ?? []).map((r: Record<string, unknown>) => r.id as string);

  const [movRes, salePays, refundPays] = await Promise.all([
    supabase.from('crm_cash_movements').select('type,amount').eq('shift_id', shiftId),
    saleIds.length ? supabase.from('crm_sale_payments').select('amount,crm_payment_methods(kind)').in('sale_id', saleIds) : { data: [] as unknown[] },
    refundIds.length ? supabase.from('crm_refund_payments').select('amount,crm_payment_methods(kind)').in('refund_id', refundIds) : { data: [] as unknown[] },
  ]);
  let cashSales = 0, noncashSales = 0, cashRefunds = 0, noncashRefunds = 0, movIn = 0, movOut = 0;
  for (const p of (salePays.data ?? []) as Array<Record<string, unknown>>) {
    const kind = (p.crm_payment_methods as Record<string, unknown> | null)?.kind;
    if (kind === 'cash') cashSales += Number(p.amount); else noncashSales += Number(p.amount);
  }
  for (const p of (refundPays.data ?? []) as Array<Record<string, unknown>>) {
    const kind = (p.crm_payment_methods as Record<string, unknown> | null)?.kind;
    if (kind === 'cash') cashRefunds += Number(p.amount); else noncashRefunds += Number(p.amount);
  }
  for (const m of (movRes.data ?? []) as Array<Record<string, unknown>>) {
    if (m.type === 'in') movIn += Number(m.amount); else movOut += Number(m.amount);
  }
  return {
    cash: opening + cashSales + movIn - cashRefunds - movOut,
    noncash: noncashSales - noncashRefunds,
  };
}

export async function cashInShift(shiftId: string): Promise<number> {
  return (await shiftBalance(shiftId)).cash;
}

// Asia/Yekaterinburg = UTC+5
function todayUtc5(): string {
  const d = new Date(Date.now() + 5 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

/** Distribute total discount across items proportionally (remainder on last). */
function applyDiscountToItems(items: Record<string, unknown>[], discountType: string, discountValue: number): void {
  if (!items.length || discountValue <= 0) return;
  const total = items.reduce((s, it) => s + Number(it.unit_price) * Number(it.qty || 1), 0);
  if (!total) return;
  const totalDiscount = discountType === 'percent'
    ? Math.round(total * discountValue / 100)
    : Math.min(discountValue, total);
  if (totalDiscount <= 0) return;
  let distributed = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const itemTotal = Number(it.unit_price) * Number(it.qty || 1);
    const isLast = i === items.length - 1;
    const share = isLast ? totalDiscount - distributed : Math.round(totalDiscount * itemTotal / total);
    it.discount = share;
    distributed += share;
  }
}

const RPC_ERROR_MAP: Record<string, string> = {
  SHIFT_NOT_OPEN:            'Смена не открыта',
  EMPTY_CART:                'Корзина пуста',
  CLIENT_REQUIRED:           'Для абонемента, услуги и депозита нужен клиент',
  CLIENT_NOT_FOUND:          'Клиент не найден',
  PAYMENT_MISMATCH:          'Сумма оплат не равна итогу',
  REASON_REQUIRED:           'Укажите причину',
  REFUND_EXCEEDS_SALE:       'Сумма возврата превышает сумму продажи',
  BAD_REFUND_QTY:            'Неверное количество для возврата',
  BAD_PAYMENT_METHOD:        'Недопустимый способ оплаты',
  BAD_QTY:                   'Неверное количество',
  PROMO_INACTIVE:            'Промокод неактивен',
  PROMO_EXPIRED:             'Срок действия промокода истёк',
  PROMO_LIMIT:               'Лимит использований промокода исчерпан',
  PROMO_CLIENT_LIMIT:        'Вы уже использовали этот промокод',
  PROMO_NEEDS_CLIENT:        'Для этого промокода нужен клиент',
  PLAN_ONLY_NEW:             'Только для новых клиентов',
  PLAN_ONLY_RETURNING:       'Только для вернувшихся: прошлый абонемент закончился больше месяца назад',
  PLAN_ONLY_NEW_OR_RETURNING:'Только для новых и вернувшихся',
  PLAN_LIMIT_CLIENT:         'Клиент уже покупал эту акцию',
  PLAN_LIMIT_TOTAL:          'Акция распродана',
  PLAN_SALE_NOT_STARTED:     'Продажа ещё не началась',
  PLAN_SALE_ENDED:           'Акция закончилась',
  PARTIAL_ONLY_PLANS:        'Предоплата и рассрочка доступны только для абонементов',
  PREPAY_TOO_SMALL:          'Первый взнос меньше минимальной суммы',
  PREPAY_NOT_PARTIAL:        'Для предоплаты первый взнос должен быть меньше суммы',
  INSTALLMENT_NOT_PARTIAL:   'Для рассрочки первый взнос должен быть меньше суммы',
  BAD_INSTALLMENT_MONTHS:    'Неверный срок рассрочки (3, 6, 12 или 24 месяца)',
  BAD_INSTALLMENT_DAY:       'День платежа рассрочки: 1–28',
  BAD_PAY_MODE:              'Неверный режим оплаты',
  NO_DEBT:                   'Долг по продаже не найден',
  OVERPAY:                   'Сумма превышает остаток долга',
};

function translateRpcError(msg: string): string {
  if (msg.includes('NO_SALE_WAREHOUSE')) return 'У филиала нет склада витрины 0090';
  if (msg.includes('OUT_OF_STOCK')) {
    const after = msg.split('OUT_OF_STOCK:')[1] ?? '';
    const m = after.match(/^(.+?)\s*\(на витрине (\d+(?:\.\d+)?)\)/);
    if (m) return `Недостаточно на витрине: ${m[1]}, есть ${m[2]}`;
    const name = after.split(/[\s,"]/)[0] ?? '';
    return `Недостаточно на витрине${name ? ': ' + name : ''}`;
  }
  if (msg.includes('INSUFFICIENT_BALANCE')) {
    const wallet = msg.split('INSUFFICIENT_BALANCE:')[1]?.split(/[\s,"]/)[0] ?? '';
    return wallet === 'deposit' ? 'Недостаточно на депозите' : 'Недостаточно бонусов';
  }
  for (const [code, text] of Object.entries(RPC_ERROR_MAP)) {
    if (msg.includes(code)) return text;
  }
  console.error('[crm rpc] unhandled error:', msg);
  return GENERIC_CRM_ERROR;
}

// Compute profile_complete from merged client fields
async function computeProfileComplete(fields: Record<string, unknown>): Promise<boolean> {
  if (!fields.full_name || !fields.phone || !fields.birth_date) return false;
  if (!fields.iin || !fields.id_issued_by || !fields.id_valid_until) return false;
  if (!fields.ad_source_id) return false;
  const { data: src } = await supabase.from('crm_ad_sources').select('requires_referrer').eq('id', fields.ad_source_id as string).single();
  if (!src) return false;
  if (src.requires_referrer && !fields.referrer_client_id) return false;
  return true;
}

export async function runCrmLifecycle(): Promise<Record<string, number>> {
  const today = todayUtc5();
  let activated = 0, expired = 0;

  // Step 1: shift all paused-by-main plan deadlines by +1 day for today
  await supabase.rpc('crm_plans_shift_paused', { p_client_id: null });

  // Step 2: activate not_activated plans whose start date has arrived
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const toActivateAll: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase.from('crm_client_plans')
      .select('id, plan_id, planned_start_date, auto_activate_on, client_id')
      .eq('status', 'not_activated')
      .or(`planned_start_date.lte.${today},auto_activate_on.lte.${today}`)
      .range(from, from + 999);
    toActivateAll.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }

  for (const cp of toActivateAll || []) {
    const startDate = cp.planned_start_date || today;
    const { data: plan } = await supabase.from('crm_plans')
      .select('validity_days, extra_days').eq('id', cp.plan_id).single();
    if (!plan) continue;
    const validUntil = plan.validity_days ? addDays(startDate, plan.validity_days - 1) : null;
    const extraUntil = validUntil && plan.extra_days ? addDays(validUntil, plan.extra_days) : null;
    const { error } = await supabase.from('crm_client_plans').update({
      status: 'active', activated_at: startDate,
      valid_until: validUntil, extra_until: extraUntil,
    }).eq('id', cp.id);
    if (!error) {
      await writeAudit('client_plan', cp.id, 'activated', 'system');
      activated++;
    }
  }

  // Step 3: expire active plans (skip paused_by_main=true — their deadline is shifted daily)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const toExpireAll: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase.from('crm_client_plans')
      .select('id, valid_until, extra_until')
      .eq('status', 'active')
      .eq('paused_by_main', false)
      .range(from, from + 999);
    toExpireAll.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }

  for (const cp of toExpireAll || []) {
    const deadline = cp.extra_until || cp.valid_until;
    if (!deadline || today <= deadline) continue;
    const { error } = await supabase.from('crm_client_plans').update({ status: 'expired' }).eq('id', cp.id);
    if (!error) {
      await writeAudit('client_plan', cp.id, 'expired', 'system');
      expired++;
    }
  }

  // Step 4: refresh all main plans via DB function (handles pause/unpause/next-main election)
  const unpaused = await refreshAllMainPlans();

  // Step 5: process planned/expired freezes via crm_freezes_tick
  const { started: freezeStarted, finished: freezeFinished } = await runFreezeTick();

  return { activated, expired, unpaused, freeze_started: freezeStarted, freeze_finished: freezeFinished };
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ── Fitbase import (background job, single instance) ─────────────────────────

interface ImportJob {
  status: 'running' | 'done' | 'error';
  total: number; processed: number;
  added: number; updated: number; skipped: number;
  errors: string[];
}
let fitbaseImportJob: ImportJob | null = null;

// Import (or link) a single Fitbase client into crm_clients. Returns crm_clients.id or null.
export async function importOneFitbaseClient(fitbaseClientId: number, actor = 'fitbase_import'): Promise<string | null> {
  const { data: cRow } = await supabase.from('fitbase_clients_cache')
    .select('fitbase_client_id,phone,name').eq('fitbase_client_id', fitbaseClientId).maybeSingle();
  if (!cRow) return null;

  const fitId = String(cRow.fitbase_client_id || '');
  const fullName = String(cRow.name || '').trim();
  const phone = cRow.phone ? (normalizePhone(cRow.phone) ?? null) : null;
  if (!fullName) return null;

  // 1. Already linked by fitbase_client_id?
  const { data: byFb } = await supabase.from('crm_clients')
    .select('id').eq('fitbase_client_id', fitbaseClientId).eq('is_deleted', false).maybeSingle();
  if (byFb) return (byFb as { id: string }).id;

  // 2. Phone match without fitbase_client_id → link
  if (phone) {
    const { data: byPhone } = await supabase.from('crm_clients')
      .select('id,fitbase_client_id').eq('phone', phone).eq('is_deleted', false).maybeSingle();
    if (byPhone) {
      const bp = byPhone as { id: string; fitbase_client_id: string | null };
      if (!bp.fitbase_client_id) {
        await supabase.from('crm_clients').update({ fitbase_client_id: fitId }).eq('id', bp.id);
        await writeAudit('client', bp.id, 'fitbase_link', actor);
        return bp.id;
      }
      // Different fitbase_client_id → conflict, return existing id but don't overwrite
      return bp.id;
    }
  }

  // 3. Create new
  const { data: newRow, error } = await supabase.from('crm_clients').insert({
    branch_id: FIRST_BRANCH_ID, // ASTANA-ONLY: Fitbase import always creates in first branch
    full_name: fullName, phone,
    fitbase_client_id: fitId || null,
    source: 'fitbase_import', status: 'active', is_deleted: false,
    profile_complete: false, created_by: actor,
  }).select('id').single();
  if (error) return null;
  return (newRow as { id: string }).id;
}

async function batchEnsureBodyClients(crmClientIds: string[]): Promise<void> {
  if (!crmClientIds.length) return;
  // 1. Load crm_clients data
  const crmClients = await fetchAll((off, lim) =>
    supabase.from('crm_clients').select('id,full_name,phone,fitbase_client_id')
      .in('id', crmClientIds).range(off, off + lim - 1),
  ) as Record<string,unknown>[];

  // 2. Load already-linked body_clients
  const { data: linked } = await supabase.from('body_clients')
    .select('id,crm_client_id,phone_digits,fitbase_client_id')
    .in('crm_client_id', crmClientIds);
  const linkedByCrm = new Map((linked || []).map((b: Record<string,unknown>) => [String(b.crm_client_id), b]));

  // 3. Load body_clients by phone and by fitbase_id for unlinked
  const unlinked = crmClients.filter(c => !linkedByCrm.has(String(c.id)));
  if (!unlinked.length) return;

  const phones = unlinked.map(c => c.phone as string | null).filter(Boolean) as string[];
  const fitIds = unlinked.map(c => c.fitbase_client_id as number | null).filter(Boolean) as number[];

  const [byPhoneRes, byFitRes] = await Promise.all([
    phones.length ? supabase.from('body_clients').select('id,phone_digits,crm_client_id,crm_link_method').in('phone_digits', phones).is('crm_client_id', null).neq('crm_link_method', 'manual') : Promise.resolve({ data: [] }),
    fitIds.length ? supabase.from('body_clients').select('id,fitbase_client_id,crm_client_id,crm_link_method').in('fitbase_client_id', fitIds).is('crm_client_id', null).neq('crm_link_method', 'manual') : Promise.resolve({ data: [] }),
  ]);

  const bcByPhone = new Map((byPhoneRes.data || []).map((b: Record<string,unknown>) => [String(b.phone_digits), b]));
  const bcByFit   = new Map((byFitRes.data   || []).map((b: Record<string,unknown>) => [Number(b.fitbase_client_id), b]));

  for (const crm of unlinked) {
    const crmId = String(crm.id);
    const crmPhone = crm.phone as string | null; // 7XXXXXXXXXX
    const fitId = crm.fitbase_client_id as number | null;

    let bcId: string | null = null;
    let method: 'phone' | 'fitbase_id' | null = null;

    if (crmPhone && bcByPhone.has(crmPhone)) {
      const b = bcByPhone.get(crmPhone)!;
      bcId = String(b.id); method = 'phone';
    } else if (fitId && bcByFit.has(fitId)) {
      const b = bcByFit.get(fitId)!;
      bcId = String(b.id); method = 'fitbase_id';
    }

    if (bcId && method) {
      await supabase.from('body_clients').update({ crm_client_id: crmId, crm_link_method: method }).eq('id', bcId);
    } else {
      // Create new body_clients record
      const { error: insErr } = await supabase.from('body_clients').insert({
        name: String(crm.full_name || '').trim(),
        phone: crmPhone ? '+' + crmPhone : null,
        fitbase_client_id: fitId,
        crm_client_id: crmId,
        crm_link_method: 'phone',
      });
      if (insErr) console.error('[batchEnsureBodyClients] insert error:', insErr.message);
    }
  }
}

async function runFitbaseImport(): Promise<void> {
  const job = fitbaseImportJob!;
  let cacheSyncWarning: string | undefined;
  try {
    // Step 1: refresh fitbase_clients_cache from Fitbase API
    job.status = 'running';
    try {
      await runClientsSync();
    } catch (syncErr) {
      cacheSyncWarning = String(syncErr);
      console.error('[import] Fitbase sync failed, using stale cache:', syncErr);
    }

    // Step 2: read cache (paginated — Supabase max 1000/request)
    const cache = await fetchAll((off, lim) =>
      supabase.from('fitbase_clients_cache')
        .select('fitbase_client_id,phone,name')
        .range(off, off + lim - 1),
    ) as Record<string, unknown>[];
    job.total = cache.length;

    const existing = await fetchAll((off, lim) =>
      supabase.from('crm_clients')
        .select('id,fitbase_client_id,phone')
        .eq('is_deleted', false)
        .range(off, off + lim - 1),
    ) as Record<string, unknown>[];
    const byFitId = new Map<string, string>();
    const byPhone = new Map<string, { id: string; fitbase_client_id: string | null }>();
    const existingPhones = new Set<string>();
    for (const c of existing) {
      if (c.fitbase_client_id) byFitId.set(String(c.fitbase_client_id), String(c.id));
      if (c.phone) {
        const ph = String(c.phone);
        existingPhones.add(ph);
        byPhone.set(ph, { id: String(c.id), fitbase_client_id: c.fitbase_client_id ? String(c.fitbase_client_id) : null });
      }
    }

    const toInsert: Record<string, unknown>[] = [];
    const newClientIds: string[] = [];
    for (const c of cache) {
      const fitId = String(c.fitbase_client_id || '');
      const fullName = String(c.name || '').trim();
      const phone = c.phone ? (normalizePhone(String(c.phone)) ?? null) : null;
      if (!fullName) {
        job.skipped++; job.processed++;
        if (job.errors.length < 20) job.errors.push(`${fitId}: пустое имя`);
        continue;
      }
      const existingId = fitId ? byFitId.get(fitId) : null;
      if (existingId) {
        await supabase.from('crm_clients').update({ fitbase_client_id: fitId || null }).eq('id', existingId);
        job.updated++; job.processed++;
      } else {
        if (phone && existingPhones.has(phone)) {
          const existingByPhone = byPhone.get(phone);
          if (existingByPhone && !existingByPhone.fitbase_client_id && fitId) {
            // Link by phone
            await supabase.from('crm_clients').update({ fitbase_client_id: fitId }).eq('id', existingByPhone.id);
            await writeAudit('client', existingByPhone.id, 'fitbase_link', 'fitbase_import');
            job.updated++; job.processed++;
          } else {
            job.skipped++; job.processed++;
            if (job.errors.length < 20) job.errors.push(`${fitId}: телефон уже привязан`);
          }
          continue;
        }
        toInsert.push({
          branch_id: FIRST_BRANCH_ID, // ASTANA-ONLY: Fitbase import batch
          full_name: fullName, phone,
          fitbase_client_id: fitId || null,
          source: 'fitbase_import', status: 'active', is_deleted: false,
          profile_complete: false, created_by: 'fitbase_import',
        });
        if (phone) existingPhones.add(phone);
      }
    }

    // Batch insert (100 at a time to stay within memory and Supabase limits)
    for (let i = 0; i < toInsert.length; i += 100) {
      const batch = toInsert.slice(i, i + 100);
      const { error, data: inserted } = await supabase.from('crm_clients').insert(batch).select('id');
      if (error) {
        job.skipped += batch.length;
        if (job.errors.length < 20) job.errors.push(error.message);
      } else {
        job.added += batch.length;
        for (const r of inserted || []) newClientIds.push(String((r as Record<string,unknown>).id));
      }
      job.processed += batch.length;
    }

    // Batch-create body_clients pairs for new CRM clients
    if (newClientIds.length > 0) {
      await batchEnsureBodyClients(newClientIds);
    }

    job.status = 'done';
    if (cacheSyncWarning) job.errors.unshift(`⚠ Кэш Fitbase не обновлён: ${cacheSyncWarning}`);
  } catch (e) {
    job.status = 'error';
    if (job.errors.length < 20) job.errors.push(String(e));
  }
}

async function batchEnrich(
  clients: Record<string,unknown>[],
  opts?: {
    adSourceMap?: Map<string,string>;
    preLtv?: Map<string,number>;
    preDeposit?: Map<string,number>;
  }
): Promise<Record<string,unknown>[]> {
  if (!clients.length) return clients;
  const ids = clients.map(c => c.id as string);
  const todayStr = todayUtc5();

  // Round 1: all independent data in parallel
  const [vhRes, bkRes, plansRes, salesRes, balancesRes, tagLinksRes, bodyClientsRes] = await Promise.all([
    supabase.from('crm_visit_history').select('client_id,visit_at').eq('status','attended').in('client_id', ids),
    supabase.from('crm_bookings').select('client_id,booking_date').eq('status','attended').in('client_id', ids),
    supabase.from('crm_client_plans').select('id,client_id,name,plan_id,status,valid_until,sessions_left,sessions_total,paused_by_main,paused_at,frozen_until').in('client_id', ids).in('status', ['active','not_activated','frozen']),
    opts?.preLtv ? Promise.resolve({ data: [] as Record<string,unknown>[] }) : supabase.from('crm_sales').select('id,client_id').in('client_id', ids),
    opts?.preDeposit ? Promise.resolve({ data: [] as Record<string,unknown>[] }) : supabase.from('crm_client_balances').select('client_id,deposit').in('client_id', ids),
    supabase.from('crm_client_tag_links').select('client_id,tag_id').in('client_id', ids),
    supabase.from('body_clients').select('id,crm_client_id').in('crm_client_id', ids),
  ]);

  const visitCountMap = new Map<string,number>();
  const lastVisitMap = new Map<string,string>();
  for (const v of (vhRes.data ?? []) as Record<string,unknown>[]) {
    const id = v.client_id as string;
    visitCountMap.set(id, (visitCountMap.get(id) ?? 0) + 1);
    const lv = lastVisitMap.get(id);
    if (!lv || (v.visit_at as string) > lv) lastVisitMap.set(id, v.visit_at as string);
  }
  for (const b of (bkRes.data ?? []) as Record<string,unknown>[]) {
    const id = b.client_id as string;
    visitCountMap.set(id, (visitCountMap.get(id) ?? 0) + 1);
    const lv = lastVisitMap.get(id);
    if (!lv || (b.booking_date as string) > lv) lastVisitMap.set(id, b.booking_date as string);
  }

  const plansData = (plansRes.data ?? []) as Record<string,unknown>[];
  const clientPlanIds = plansData.map(p => p.id as string).filter(Boolean);
  const planIds = [...new Set(plansData.map(p => p.plan_id as string).filter(Boolean))];
  const saleRows = (salesRes.data ?? []) as Record<string,unknown>[];
  const saleIds = saleRows.map(s => s.id as string);
  const tagLinks = (tagLinksRes.data ?? []) as Record<string,unknown>[];
  const allTagIds = [...new Set(tagLinks.map(l => l.tag_id as string))];
  const bodyClientRows = (bodyClientsRes.data ?? []) as Record<string,unknown>[];
  const bodyClientIds = bodyClientRows.map(b => b.id as string);
  const pmIds = opts?.preLtv ? [] : await getCashPmIds();

  // Round 2: dependent data in parallel
  const [planNamesRes, salePayRes, refundIdsRes, tagRowsRes, bodyMeasRes, planBalMap] = await Promise.all([
    planIds.length ? supabase.from('crm_plans').select('id,name').in('id', planIds) : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    saleIds.length && pmIds.length ? supabase.from('crm_sale_payments').select('sale_id,amount').in('sale_id', saleIds).in('payment_method_id', pmIds) : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    saleIds.length ? supabase.from('crm_refunds').select('id,sale_id').in('sale_id', saleIds) : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    allTagIds.length ? supabase.from('crm_client_tags').select('id,name,color').in('id', allTagIds).eq('is_active', true).eq('is_archived', false) : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    bodyClientIds.length ? supabase.from('body_measurements').select('client_id,measured_at').in('client_id', bodyClientIds).order('measured_at', { ascending: false }) : Promise.resolve({ data: [] as Record<string,unknown>[] }),
    clientPlanIds.length ? getPlanBalances(clientPlanIds) : Promise.resolve(new Map()),
  ]);

  // Round 3: refund payments
  const refundRows = (refundIdsRes.data ?? []) as Record<string,unknown>[];
  const refundIds = refundRows.map(r => r.id as string);
  let refPayData: Record<string,unknown>[] = [];
  if (refundIds.length && pmIds.length) {
    const { data: rfp } = await supabase.from('crm_refund_payments').select('refund_id,amount').in('refund_id', refundIds).in('payment_method_id', pmIds);
    refPayData = (rfp ?? []) as Record<string,unknown>[];
  }

  // ── Build lookup maps ──────────────────────────────────────────────────────
  const planNameMap = new Map<string,string>();
  for (const pn of (planNamesRes.data ?? []) as Record<string,unknown>[]) planNameMap.set(pn.id as string, pn.name as string);

  const plansByClient = new Map<string, Record<string,unknown>[]>();
  for (const p of plansData) {
    const cid = p.client_id as string;
    if (!plansByClient.has(cid)) plansByClient.set(cid, []);
    plansByClient.get(cid)!.push(p);
  }

  // LTV
  let ltvByClient: Map<string,number>;
  if (opts?.preLtv) {
    ltvByClient = opts.preLtv;
  } else {
    const clientBySaleId = new Map<string,string>(saleRows.map(s => [s.id as string, s.client_id as string]));
    const salesAmtByClient = new Map<string,number>();
    for (const p of (salePayRes.data ?? []) as Record<string,unknown>[]) {
      const cid = clientBySaleId.get(p.sale_id as string);
      if (cid) salesAmtByClient.set(cid, (salesAmtByClient.get(cid) ?? 0) + Number(p.amount ?? 0));
    }
    const clientByRefundId = new Map<string,string>(refundRows.map(r => [r.id as string, clientBySaleId.get(r.sale_id as string) ?? '']));
    const refundAmtByClient = new Map<string,number>();
    for (const p of refPayData) {
      const cid = clientByRefundId.get(p.refund_id as string);
      if (cid) refundAmtByClient.set(cid, (refundAmtByClient.get(cid) ?? 0) + Number(p.amount ?? 0));
    }
    ltvByClient = new Map(ids.map(id => [id, (salesAmtByClient.get(id) ?? 0) - (refundAmtByClient.get(id) ?? 0)]));
  }

  // Deposit
  const depositByClient: Map<string,number> = opts?.preDeposit ?? new Map(
    (balancesRes.data as Record<string,unknown>[] ?? []).map((b: Record<string,unknown>) => [b.client_id as string, Number(b.deposit ?? 0)])
  );

  // Personal tags
  const tagById = new Map<string,{id:string;name:string;color:string}>();
  for (const t of (tagRowsRes.data ?? []) as Record<string,unknown>[]) tagById.set(t.id as string, t as {id:string;name:string;color:string});
  const personalTagsByClient = new Map<string,{id:string;name:string;color:string}[]>();
  for (const link of tagLinks) {
    const cid = link.client_id as string;
    const tag = tagById.get(link.tag_id as string);
    if (!tag) continue;
    if (!personalTagsByClient.has(cid)) personalTagsByClient.set(cid, []);
    personalTagsByClient.get(cid)!.push(tag);
  }

  // Auto labels (replaces manual system_tags computation from task 86)
  const extrasMap = new Map<string, ClientExtraData>(
    clients.map(c => [c.id as string, { profile_complete: c.profile_complete as boolean, birth_date: c.birth_date as string | null }])
  );
  const autoLabelsMap = await batchAutoLabelsToday(ids, extrasMap);

  return clients.map(c => {
    const cid = c.id as string;
    const last_visit_at = lastVisitMap.get(cid) ?? null;
    const days_since_visit = last_visit_at
      ? Math.floor((new Date(todayStr+'T00:00:00+05:00').getTime() - new Date(last_visit_at.slice(0,10)+'T00:00:00+05:00').getTime()) / 86400000)
      : null;

    const activePlans = (plansByClient.get(cid) ?? []).sort((a: Record<string,unknown>, b: Record<string,unknown>) => {
      if (!a.valid_until) return 1; if (!b.valid_until) return -1;
      return (a.valid_until as string) < (b.valid_until as string) ? -1 : 1;
    });
    const mp = activePlans[0] ?? null;
    const plan_name = mp ? ((mp.name as string | null) ?? planNameMap.get(mp.plan_id as string) ?? null) : null;
    const extra_plans_count = activePlans.length > 1 ? activePlans.length - 1 : 0;
    const mpBal = mp ? (planBalMap as Map<string,{sessions_left:number;sessions_total:number;is_unlimited:boolean}>).get(mp.id as string) : null;
    const mpLeft = mpBal ? mpBal.sessions_left : (mp?.sessions_left as number | null);
    const mpTotal = mpBal ? mpBal.sessions_total : (mp?.sessions_total as number | null);
    const sessions_summary = mpBal?.is_unlimited ? 'безлимит' : (mpLeft != null ? (mpTotal != null ? `${mpLeft}/${mpTotal}` : String(mpLeft)) : null);

    return {
      ...c,
      last_visit_at,
      days_since_visit,
      plan_name,
      extra_plans_count,
      sessions_summary,
      personal_tags: personalTagsByClient.get(cid) ?? [],
      ltv: ltvByClient.get(cid) ?? 0,
      deposit: depositByClient.get(cid) ?? 0,
      source_name: c.ad_source_id ? (opts?.adSourceMap?.get(c.ad_source_id as string) ?? null) : null,
      auto_labels: autoLabelsMap.get(c.id as string) ?? [],
    };
  });
}

export function buildCrmRouter(): Router {
  const r = Router();

  // ── Device types ────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/device-types', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const cached = cacheGet<unknown[]>('device-types');
      if (cached) { res.json(cached); return; }
      const { data, error } = await supabase.from('crm_device_types').select('*').order('sort');
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet('device-types', data || []); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/device-types', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.code || !b.name) { res.status(400).json({ error: 'Укажите код и название' }); return; }
      const { data, error } = await supabase.from('crm_device_types')
        .insert({ code: b.code, name: b.name, sort: n0(b.sort) }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('device-types');
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/device-types/:code', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name !== undefined) upd.name = b.name;
      if (b.sort !== undefined) upd.sort = n0(b.sort);
      if (b.short_name !== undefined) {
        const sn = String(b.short_name).trim();
        if (sn.length > 12) { res.status(400).json({ error: 'Сокращение не более 12 символов' }); return; }
        upd.short_name = sn || null;
      }
      if (b.grid_step_minutes !== undefined) {
        const v = n0(b.grid_step_minutes);
        if (v < 10 || v > 180) { res.status(400).json({ error: 'Шаг сетки: 10–180 мин' }); return; }
        upd.grid_step_minutes = v;
      }
      const { data, error } = await supabase.from('crm_device_types')
        .update(upd).eq('code', req.params.code).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('device-types');
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/device-types/:code', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { count } = await supabase.from('crm_devices')
        .select('id', { count: 'exact', head: true }).eq('type_code', req.params.code);
      if (count && count > 0) {
        res.status(409).json({ error: `Тип используется ${count} аппаратами — сначала удалите их` }); return;
      }
      const { error } = await supabase.from('crm_device_types').delete().eq('code', req.params.code);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('device_type', req.params.code, 'delete', session.display_name);
      cacheInvalidate('device-types');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Devices ─────────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/devices/next-number', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const tc = req.query.type_code as string;
      if (!tc) { res.json({ next: 1 }); return; }
      const { data } = await supabase.from('crm_devices')
        .select('number').eq('branch_id', branchId).eq('type_code', tc).order('number', { ascending: false });
      const nums = (data || []).map(d => parseInt(String(d.number)) || 0).filter(n => n > 0);
      const max = nums.length ? Math.max(...nums) : 0;
      res.json({ next: max + 1 });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/devices', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_devices')
        .select('*').eq('branch_id', branchId).eq('is_virtual', false).order('type_code').order('number');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/devices', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.type_code) { res.status(400).json({ error: 'Выберите вид аппарата' }); return; }
      if (!b.number)    { res.status(400).json({ error: 'Укажите номер аппарата' }); return; }
      const phase  = b.default_phase ? String(b.default_phase) : null;
      const status = b.status ? String(b.status) : 'working';
      if (phase  && !VALID_PHASES.has(phase))   { res.status(400).json({ error: 'Укажите фазу: active или finishing' }); return; }
      if (!VALID_STATUSES.has(status))           { res.status(400).json({ error: 'Неверный статус аппарата' }); return; }
      // duplicate check
      const { count } = await supabase.from('crm_devices').select('id', { count: 'exact', head: true })
        .eq('branch_id', branchId).eq('type_code', String(b.type_code)).eq('number', String(b.number));
      if (count && count > 0) {
        const { data: dt } = await supabase.from('crm_device_types').select('name').eq('code', b.type_code).single();
        const typeName = dt?.name ?? String(b.type_code);
        res.status(409).json({ error: `Аппарат ${typeName} №${b.number} уже есть` }); return;
      }
      const { data, error } = await supabase.from('crm_devices').insert({
        branch_id: branchId, type_code: b.type_code, number: String(b.number),
        default_phase: phase, session_minutes: nNull(b.session_minutes),
        status, notes: b.notes ?? null,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('device', data.id, 'create', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/devices/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (b.type_code        !== undefined) upd.type_code        = b.type_code;
      if (b.number           !== undefined) upd.number           = String(b.number);
      if (b.session_minutes  !== undefined) upd.session_minutes  = nNull(b.session_minutes);
      if (b.notes            !== undefined) upd.notes            = b.notes;
      if (b.default_phase !== undefined) {
        const phase = b.default_phase ? String(b.default_phase) : null;
        if (phase && !VALID_PHASES.has(phase)) { res.status(400).json({ error: 'Неверная фаза' }); return; }
        upd.default_phase = phase;
      }
      if (b.status !== undefined) {
        const status = String(b.status);
        if (!VALID_STATUSES.has(status)) { res.status(400).json({ error: 'Неверный статус аппарата' }); return; }
        if (status !== 'disabled' && await checkSql188()) {
          const { data: cur } = await supabase.from('crm_devices').select('blocked_at').eq('id', req.params.id).maybeSingle();
          if ((cur as any)?.blocked_at) { res.status(400).json({ error: 'Сначала закройте метку обслуживания' }); return; }
        }
        if (status === 'disabled') upd.blocked_at = null;
        upd.status = status;
      }
      const { data, error } = await supabase.from('crm_devices')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('device', req.params.id, 'update', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/devices/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { error } = await supabase.from('crm_devices').delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('device', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Plans ────────────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/plans', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const sql176 = await checkSql176();
      if (sql176) {
        // Post-SQL-176: return plans from crm_plan_branches for this branch
        let pbQ = (supabase.from('crm_plan_branches') as any)
          .select('plan_id,price,is_active,sort,crm_plans(*, crm_plan_items(*))')
          .eq('branch_id', branchId);
        // Note: kind filter applied below after fetch
        const { data: pbData, error: pbErr } = await pbQ;
        if (pbErr) { res.status(500).json({ error: pbErr.message }); return; }
        const rows = ((pbData || []) as any[])
          .filter((pb: any) => {
            if (!pb.crm_plans) return false;
            if (req.query.kind && pb.crm_plans.kind !== req.query.kind) return false;
            return true;
          })
          .sort((a: any, b: any) => {
            const sa = a.sort ?? a.crm_plans?.sort ?? 0;
            const sb = b.sort ?? b.crm_plans?.sort ?? 0;
            return sa - sb || (a.crm_plans?.name ?? '').localeCompare(b.crm_plans?.name ?? '');
          })
          .map((pb: any) => {
            const { crm_plan_items, ...plan } = pb.crm_plans;
            return {
              ...plan,
              items: crm_plan_items || [],
              branch_price: pb.price,
              branch_active: pb.is_active,
              branch_sort: pb.sort,
              // Effective values for this branch
              price: pb.price ?? plan.price,
              is_active: pb.is_active,
            };
          });
        // Attach all-branch overrides so the UI can show/edit them
        const planIds = rows.map((r: any) => String(r.id));
        let allPbMap = new Map<string, { branch_id: string; is_active: boolean; price: number | null }[]>();
        if (planIds.length) {
          const { data: allPb } = await (supabase.from('crm_plan_branches') as any)
            .select('plan_id,branch_id,is_active,price').in('plan_id', planIds);
          for (const pb of (allPb ?? []) as any[]) {
            const key = String(pb.plan_id);
            if (!allPbMap.has(key)) allPbMap.set(key, []);
            allPbMap.get(key)!.push({ branch_id: pb.branch_id, is_active: pb.is_active, price: pb.price });
          }
        }
        res.json(rows.map((r: any) => ({ ...r, branches: allPbMap.get(String(r.id)) ?? [] })));
      } else {
        // Pre-SQL-176: legacy query by branch_id
        let q = supabase.from('crm_plans')
          .select('*, crm_plan_items(*)')
          .eq('branch_id', branchId).order('sort').order('name');
        if (req.query.kind) q = q.eq('kind', req.query.kind as string);
        const { data, error } = await q;
        if (error) { res.status(500).json({ error: error.message }); return; }
        res.json((data || []).map(({ crm_plan_items, ...p }) => ({ ...p, items: crm_plan_items || [] })));
      }
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  async function validateItems(items: unknown[]): Promise<string | null> {
    let poolCount = 0;
    const allCodes: string[] = [];
    for (const it of items as Record<string, unknown>[]) {
      const hasCode = typeof it.device_type_code === 'string' && it.device_type_code.trim().length > 0;
      const hasCodes = Array.isArray(it.device_type_codes) && (it.device_type_codes as unknown[]).length >= 2;
      if (hasCode && hasCodes) return 'Строка не может содержать и аппарат, и пул одновременно';
      if (!hasCode && !hasCodes) return 'Выберите тип аппарата или настройте пул (≥ 2 аппаратов)';
      if (hasCodes) {
        poolCount++;
        if (poolCount > 1) return 'В абонементе допустим только один пул';
        if (!VALID_PHASES.has(String(it.phase))) return 'Укажите фазу пула Cross';
        for (const c of it.device_type_codes as string[]) allCodes.push(c);
      } else {
        if (!VALID_PHASES.has(String(it.phase))) return 'Укажите фазу для каждой позиции';
        allCodes.push(String(it.device_type_code));
      }
      if (!it.is_unlimited) {
        if (!it.sessions || Number(it.sessions) < 1) return 'Укажите количество сеансов (не менее 1)';
      }
      if (it.daily_limit !== undefined && it.daily_limit !== null && Number(it.daily_limit) <= 0) {
        return 'Лимит в день должен быть > 0';
      }
    }
    const seen = new Set<string>();
    for (const c of allCodes) {
      if (seen.has(c)) return `Аппарат ${c} встречается несколько раз в составе`;
      seen.add(c);
    }
    if (allCodes.length > 0) {
      const { data } = await supabase.from('crm_device_types').select('code').in('code', allCodes);
      const validSet = new Set((data || []).map((d: Record<string,unknown>) => d.code as string));
      for (const c of allCodes) {
        if (!validSet.has(c)) return `Неизвестный тип аппарата: ${c}`;
      }
    }
    return null;
  }

  function validateRestriction(b: Record<string, unknown>): string | null {
    if (Array.isArray(b.allowed_weekdays) && (b.allowed_weekdays as number[]).length === 0) {
      return 'Выберите хотя бы один день недели';
    }
    const hasFrom = !!(b.time_from && String(b.time_from).trim());
    const hasTo   = !!(b.time_to   && String(b.time_to).trim());
    if (hasFrom !== hasTo) return 'Укажите и «с», и «до» для ограничения по времени';
    if (hasFrom && hasTo && String(b.time_from).slice(0,5) >= String(b.time_to).slice(0,5)) {
      return '«До» должно быть позже «с»';
    }
    return null;
  }

  r.post('/kviz/api/crm/plans', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.promo_plans', 'edit') && !canDo(session, 'settings.abonements', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.kind || !b.name) { res.status(400).json({ error: 'Укажите вид и название' }); return; }
      const items = Array.isArray(b.items) ? b.items as Record<string, unknown>[] : [];
      if (b.kind === 'abonement' && items.length === 0) {
        res.status(400).json({ error: 'Абонемент должен содержать хотя бы 1 аппарат в составе' }); return;
      }
      const itemErr = await validateItems(items);
      if (itemErr) { res.status(400).json({ error: itemErr }); return; }
      const restrictErr = validateRestriction(b);
      if (restrictErr) { res.status(400).json({ error: restrictErr }); return; }
      if (b.sale_from && b.sale_to && String(b.sale_from) > String(b.sale_to)) {
        res.status(400).json({ error: 'Дата «по» не может быть раньше «с»' }); return;
      }

      const { data: plan, error: planErr } = await supabase.from('crm_plans').insert({
        branch_id: branchId, kind: b.kind, name: String(b.name).trim(),
        description: b.description ?? null, price: n0(b.price),
        is_promo: Boolean(b.is_promo), is_free_booking: Boolean(b.is_free_booking),
        is_system: false,
        validity_days: nNull(b.validity_days), extra_days: n0(b.extra_days),
        freeze_days: n0(b.freeze_days), guest_visits: n0(b.guest_visits),
        auto_activate_days: nNull(b.auto_activate_days),
        max_deferred_start_days: n0(b.max_deferred_start_days),
        is_active: true, sort: n0(b.sort),
        allowed_weekdays: Array.isArray(b.allowed_weekdays) ? (b.allowed_weekdays as number[]).slice().sort((a,b)=>a-b) : null,
        time_from: b.time_from ? String(b.time_from).slice(0,5) : null,
        time_to: b.time_to ? String(b.time_to).slice(0,5) : null,
        max_per_client: b.max_per_client != null && b.max_per_client !== '' ? Number(b.max_per_client) : null,
        max_total:      b.max_total      != null && b.max_total      !== '' ? Number(b.max_total)      : null,
        rebuy_after_refund: b.rebuy_after_refund !== undefined ? Boolean(b.rebuy_after_refund) : true,
        only_new:       Boolean(b.only_new),
        only_returning: Boolean(b.only_returning),
        sale_from: b.sale_from || null,
        sale_to:   b.sale_to   || null,
      }).select().single();
      if (planErr) { res.status(500).json({ error: planErr.message }); return; }

      if (items.length > 0) {
        const rows = items.map((it, i) => {
          const isPool = Array.isArray(it.device_type_codes) && (it.device_type_codes as unknown[]).length >= 2;
          return {
            plan_id: plan.id,
            device_type_code: isPool ? null : it.device_type_code,
            device_type_codes: isPool ? it.device_type_codes : null,
            phase: String(it.phase),
            sessions: n0(it.sessions),
            is_unlimited: Boolean(it.is_unlimited),
            daily_limit: it.daily_limit != null ? Number(it.daily_limit) : null,
            sort: i,
          };
        });
        const { error: itemsErr } = await supabase.from('crm_plan_items').insert(rows);
        if (itemsErr) {
          await supabase.from('crm_plans').delete().eq('id', plan.id);
          res.status(500).json({ error: `Состав не сохранился: ${itemsErr.message}` }); return;
        }
      }
      // Post-SQL-176: also create crm_plan_branches row for active branch
      if (await checkSql176()) {
        await (supabase.from('crm_plan_branches') as any).insert({
          plan_id: plan.id, branch_id: branchId, price: null, is_active: true, sort: n0(b.sort),
        });
      }
      await writeAudit('plan', plan.id, 'create', session.display_name);
      res.json(plan);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/plans/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !canDo(session, 'settings.promo_plans', 'edit') && !canDo(session, 'settings.abonements', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (b.name            !== undefined) upd.name            = String(b.name).trim();
      if (b.description     !== undefined) upd.description     = b.description ?? null;
      if (b.price           !== undefined) upd.price           = n0(b.price);
      if (b.is_promo        !== undefined) upd.is_promo        = Boolean(b.is_promo);
      if (b.is_free_booking !== undefined) upd.is_free_booking = Boolean(b.is_free_booking);
      if (b.is_active       !== undefined) upd.is_active       = Boolean(b.is_active);
      if (b.sort            !== undefined) upd.sort            = n0(b.sort);
      if (b.max_per_client  !== undefined) upd.max_per_client  = b.max_per_client != null && b.max_per_client !== '' ? Number(b.max_per_client) : null;
      if (b.max_total       !== undefined) upd.max_total       = b.max_total      != null && b.max_total      !== '' ? Number(b.max_total)      : null;
      if (b.rebuy_after_refund !== undefined) upd.rebuy_after_refund = Boolean(b.rebuy_after_refund);
      if (b.only_new        !== undefined) upd.only_new        = Boolean(b.only_new);
      if (b.only_returning  !== undefined) upd.only_returning  = Boolean(b.only_returning);
      if (b.sale_from       !== undefined) upd.sale_from       = b.sale_from || null;
      if (b.sale_to         !== undefined) upd.sale_to         = b.sale_to   || null;
      if (b.sale_from !== undefined && b.sale_to !== undefined && b.sale_from && b.sale_to && String(b.sale_from) > String(b.sale_to)) {
        res.status(400).json({ error: 'Дата «по» не может быть раньше «с»' }); return;
      }
      if (b.validity_days        !== undefined) upd.validity_days        = nNull(b.validity_days);
      if (b.extra_days           !== undefined) upd.extra_days           = n0(b.extra_days);
      if (b.freeze_days          !== undefined) upd.freeze_days          = n0(b.freeze_days);
      if (b.guest_visits         !== undefined) upd.guest_visits         = n0(b.guest_visits);
      if (b.auto_activate_days   !== undefined) upd.auto_activate_days   = nNull(b.auto_activate_days);
      if (b.max_deferred_start_days !== undefined) upd.max_deferred_start_days = n0(b.max_deferred_start_days);
      if (b.allowed_weekdays !== undefined) {
        const restrictErr = validateRestriction(b);
        if (restrictErr) { res.status(400).json({ error: restrictErr }); return; }
        upd.allowed_weekdays = Array.isArray(b.allowed_weekdays) && (b.allowed_weekdays as number[]).length > 0
          ? (b.allowed_weekdays as number[]).slice().sort((a,b)=>a-b) : null;
        upd.time_from = b.time_from ? String(b.time_from).slice(0,5) : null;
        upd.time_to   = b.time_to   ? String(b.time_to).slice(0,5)   : null;
      }

      // Post-SQL-176: branch-specific overrides go to crm_plan_branches
      const sql176 = await checkSql176();
      if (sql176) {
        const pbUpd: Record<string, unknown> = {};
        if (b.branch_price !== undefined) pbUpd.price = b.branch_price === '' || b.branch_price === null ? null : n0(b.branch_price);
        if (b.branch_active !== undefined) pbUpd.is_active = Boolean(b.branch_active);
        if (b.branch_sort !== undefined) pbUpd.sort = n0(b.branch_sort);
        // Handle is_active from client (maps to branch_active in SQL-176 mode)
        if (b.is_active !== undefined && b.branch_active === undefined) pbUpd.is_active = Boolean(b.is_active);
        if (Object.keys(pbUpd).length) {
          const { error: pbErr } = await (supabase.from('crm_plan_branches') as any)
            .upsert({ plan_id: req.params.id, branch_id: branchId, ...pbUpd }, { onConflict: 'plan_id,branch_id' });
          if (pbErr) console.error('[crm plan branch upsert]', pbErr.message);
        }
        // Bulk-update all branches from UI edit form
        if (Array.isArray(b.branches)) {
          for (const br of b.branches as { branch_id: string; is_active: boolean; price: unknown }[]) {
            if (!br.branch_id) continue;
            await (supabase.from('crm_plan_branches') as any).upsert({
              plan_id: req.params.id,
              branch_id: br.branch_id,
              is_active: Boolean(br.is_active),
              price: br.price === '' || br.price == null ? null : n0(br.price),
            }, { onConflict: 'plan_id,branch_id' });
          }
        }
        // Remove branch-specific fields from plan update (shared plan fields only)
        delete upd.is_active; // plan.is_active is now managed via crm_plan_branches
      }

      // Validate items before making any writes (fix: was validated after plan update)
      if (Array.isArray(b.items)) {
        const itemErr = await validateItems(b.items as Record<string, unknown>[]);
        if (itemErr) { res.status(400).json({ error: itemErr }); return; }
      }

      // For SQL-176: plan is shared across branches (no branch_id filter on update)
      const planQ = sql176
        ? supabase.from('crm_plans').update(upd).eq('id', req.params.id).select().single()
        : supabase.from('crm_plans').update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      const { data, error } = await planQ;
      if (error) { res.status(500).json({ error: error.message }); return; }

      if (Array.isArray(b.items)) {
        const items = b.items as Record<string, unknown>[];
        // Check for duplicate device_type_code in new items before writing
        const codes = items.filter(it => !Array.isArray(it.device_type_codes) || (it.device_type_codes as unknown[]).length < 2).map(it => it.device_type_code as string).filter(Boolean);
        if (new Set(codes).size < codes.length) { res.status(400).json({ error: 'Один и тот же аппарат указан дважды' }); return; }
        // Fetch old items for rollback; delete first; then insert new (avoids duplicate key on plan_id+device_type_code)
        const { data: oldItemsData } = await supabase.from('crm_plan_items').select('*').eq('plan_id', req.params.id);
        const oldIds = ((oldItemsData || []) as Record<string, unknown>[]).map(r => r.id as string);
        if (oldIds.length > 0) {
          const { error: de } = await supabase.from('crm_plan_items').delete().in('id', oldIds);
          if (de) { res.status(500).json({ error: `Не удалось удалить старый состав: ${de.message}` }); return; }
        }
        if (items.length > 0) {
          const rows = items.map((it, i) => {
            const isPool = Array.isArray(it.device_type_codes) && (it.device_type_codes as unknown[]).length >= 2;
            return {
              plan_id: req.params.id,
              device_type_code: isPool ? null : it.device_type_code,
              device_type_codes: isPool ? it.device_type_codes : null,
              phase: String(it.phase),
              sessions: n0(it.sessions),
              is_unlimited: Boolean(it.is_unlimited),
              daily_limit: it.daily_limit != null ? Number(it.daily_limit) : null,
              sort: i,
            };
          });
          const { error: ie } = await supabase.from('crm_plan_items').insert(rows);
          if (ie) {
            // Roll back: re-insert old items
            if (oldItemsData && oldItemsData.length > 0) {
              await supabase.from('crm_plan_items').insert(oldItemsData as any[]);
            }
            res.status(500).json({ error: `Состав: ${ie.message}` }); return;
          }
        }
      }
      // apply_to_sold: propagate days/hours restrictions to already-sold plans
      let apply_to_sold_count = 0;
      if (b.apply_to_sold && b.allowed_weekdays !== undefined) {
        const soldUpd: Record<string, unknown> = {
          allowed_weekdays: upd.allowed_weekdays ?? null,
          time_from: upd.time_from ?? null,
          time_to: upd.time_to ?? null,
        };
        const { data: updatedSold } = await supabase.from('crm_client_plans').update(soldUpd)
          .eq('plan_id', req.params.id).eq('source', 'crm')
          .in('status', ['active', 'not_activated', 'frozen'])
          .select('id');
        apply_to_sold_count = ((updatedSold || []) as unknown[]).length;
      }
      await writeAudit('plan', req.params.id, `update${b.apply_to_sold ? '+sold' : ''}`, session.display_name);
      res.json({ ...data, apply_to_sold_count });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/plans/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { data: plan } = await supabase.from('crm_plans').select('name, is_system').eq('id', req.params.id).single();
      if (!plan) { res.status(404).json({ error: 'Не найден' }); return; }
      if (plan.is_system) { res.status(409).json({ error: `Системный план «${plan.name}» нельзя удалять` }); return; }
      // Check usage before deleting anything
      const [cpRes, siRes, bkRes] = await Promise.all([
        supabase.from('crm_client_plans').select('id', { head: true, count: 'exact' }).eq('plan_id', req.params.id),
        supabase.from('crm_sale_items').select('id', { head: true, count: 'exact' }).eq('plan_id', req.params.id),
        supabase.from('crm_bookings').select('id', { head: true, count: 'exact' }).eq('plan_id', req.params.id),
      ]);
      const used = (cpRes.count ?? 0) + (siRes.count ?? 0) + (bkRes.count ?? 0);
      if (used > 0) {
        res.status(409).json({ error: 'Абонемент уже продавали или записывали по нему. Его можно только убрать в архив', archived: false });
        return;
      }
      await supabase.from('crm_promo_targets').delete().eq('target_type', 'plan').eq('target_id', req.params.id);
      const { error } = await supabase.from('crm_plans').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('plan', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Plan buy-check (ТЗ 239) ───────────────────────────────────────────────────
  r.post('/kviz/api/crm/plans/buy-check', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const b = req.body as { client_id?: string; checks?: { plan_id: string; qty: number }[] };
      if (!b.client_id || !Array.isArray(b.checks) || b.checks.length === 0) {
        res.json({}); return;
      }
      const errors: Record<string, string> = {};
      await Promise.all(b.checks.map(async (c) => {
        try {
          const { data, error } = await (supabase as any).rpc('crm_plan_buy_error', {
            p_client_id: b.client_id, p_plan_id: c.plan_id, p_qty: c.qty ?? 1,
          });
          if (error?.message?.includes('does not exist')) return; // SQL-239 not yet run
          const code = data as string | null;
          if (code) errors[c.plan_id] = translateRpcError(code) || code;
        } catch {}
      }));
      res.json(errors);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Plan items (kept for direct use) ─────────────────────────────────────────
  r.get('/kviz/api/crm/plans/:id/items', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_plan_items').select('*').eq('plan_id', req.params.id).order('sort');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/plans/:id/items', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.device_type_code) { res.status(400).json({ error: 'Выберите тип аппарата' }); return; }
      const phase = b.phase ? String(b.phase) : null;
      if (phase && !VALID_PHASES.has(phase)) { res.status(400).json({ error: 'Укажите фазу' }); return; }
      if (!b.sessions || Number(b.sessions) < 1) { res.status(400).json({ error: 'Укажите количество сеансов' }); return; }
      const { data, error } = await supabase.from('crm_plan_items').insert({
        plan_id: req.params.id, device_type_code: b.device_type_code,
        phase, sessions: n0(b.sessions), sort: n0(b.sort),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/plan-items/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.device_type_code !== undefined) upd.device_type_code = b.device_type_code;
      if (b.sessions         !== undefined) upd.sessions         = n0(b.sessions);
      if (b.sort             !== undefined) upd.sort             = n0(b.sort);
      if (b.phase !== undefined) {
        const phase = b.phase ? String(b.phase) : null;
        if (phase && !VALID_PHASES.has(phase)) { res.status(400).json({ error: 'Укажите фазу' }); return; }
        upd.phase = phase;
      }
      const { data, error } = await supabase.from('crm_plan_items').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/plan-items/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { error } = await supabase.from('crm_plan_items').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Suppliers ────────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/suppliers', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_suppliers').select('*').order('name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/suppliers', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название поставщика' }); return; }
      const { data, error } = await supabase.from('crm_suppliers').insert({
        name: String(b.name).trim(), phone: b.phone ?? null,
        link: b.link ?? null, notes: b.notes ?? null, is_active: true,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('supplier', data.id, 'create', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/suppliers/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      for (const k of ['name', 'phone', 'link', 'notes', 'is_active']) if (b[k] !== undefined) upd[k] = b[k];
      const { data, error } = await supabase.from('crm_suppliers').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('supplier', req.params.id, 'update', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/suppliers/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { count } = await supabase.from('crm_product_supplies')
        .select('id', { count: 'exact', head: true }).eq('supplier_id', req.params.id);
      if (count && count > 0) {
        res.status(409).json({ error: `Поставщик использован в ${count} поставках — можно только отправить в архив` }); return;
      }
      const { error } = await supabase.from('crm_suppliers').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('supplier', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Products ──────────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/products', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      type Row = Record<string, unknown>;
      const [{ data: products, error: pe }, branchRes] = await Promise.all([
        supabase.from('crm_products').select('*').eq('branch_id', branchId).order('name'),
        supabase.from('crm_branches').select('short_code').eq('id', branchId).maybeSingle(),
      ]);
      if (pe) { res.status(500).json({ error: pe.message }); return; }
      const shortCode = String((branchRes.data as Row | null)?.short_code ?? '');

      // sklad tables may not exist yet (graceful fallback)
      let warehouses: Row[] = [];
      const moveMap = new Map<string, Map<string, number>>(); // product_id → wh_code → qty
      let lockedSet = new Set<string>(); // product_ids that appear in posted docs
      let saleWhCode = ''; // code of the sale warehouse (kind='sale')
      try {
        const [whRes, stock] = await Promise.all([
          supabase.from('sklad_warehouses').select('id,code,kind,name,sort').eq('branch_id', branchId).order('sort'),
          skladStockMap(),
        ]);
        warehouses = (whRes.data as Row[] | null) ?? [];
        const whCodeMap = new Map((warehouses).map(w => [String(w.id), String(w.code)]));
        saleWhCode = String((warehouses as Row[]).find((w: Row) => w.kind === 'sale')?.code ?? '');
        for (const [pid, byWh] of stock) {
          const m = new Map<string, number>();
          for (const [wid, qty] of byWh) m.set(whCodeMap.get(wid) ?? wid, qty);
          moveMap.set(pid, m);
        }
        // find product_ids in posted docs
        const { data: postedDocs } = await supabase.from('sklad_docs').select('id').eq('branch_id', branchId).eq('status', 'posted');
        if (postedDocs?.length) {
          const docIds = (postedDocs as Row[]).map(d => String(d.id));
          const { data: lines } = await supabase.from('sklad_doc_lines').select('product_id').in('doc_id', docIds);
          lockedSet = new Set(((lines as Row[] | null) ?? []).map(l => String(l.product_id)));
        }
      } catch { /* sklad tables not ready */ }

      res.json({
        products: (products ?? []).map(p => {
          const byWh: Record<string, number> = {};
          const whMap = moveMap.get(p.id);
          if (whMap) for (const [code, qty] of whMap) byWh[code] = qty;
          return { ...p, stock_by_wh: byWh, stock: saleWhCode ? (byWh[saleWhCode] ?? 0) : 0, prices_locked: lockedSet.has(p.id) };
        }),
        warehouses,
        short_code: shortCode,
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/products', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название товара' }); return; }
      const ins: Record<string, unknown> = {
        branch_id: branchId, name: String(b.name).trim(),
        barcode: b.barcode ?? null, is_active: b.is_active !== false,
      };
      for (const k of ['nomenclature', 'unit', 'purchase_price', 'retail_price']) if (b[k] !== undefined) ins[k] = b[k];
      const { data, error } = await supabase.from('crm_products').insert(ins).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('product', data.id, 'create', session!.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/products/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const k of ['name', 'barcode', 'is_active', 'nomenclature', 'unit', 'purchase_price', 'retail_price']) if (b[k] !== undefined) upd[k] = b[k];
      const { data, error } = await supabase.from('crm_products')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('product', req.params.id, 'update', session!.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/products/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { count } = await supabase.from('crm_product_supplies')
        .select('id', { count: 'exact', head: true }).eq('product_id', req.params.id);
      if (count && count > 0) {
        res.status(409).json({ error: `Товар имеет ${count} поставок — можно только отправить в архив` }); return;
      }
      const { error } = await supabase.from('crm_products').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('product', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Product supplies ──────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/products/:id/supplies', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_product_supplies')
        .select('*').eq('product_id', req.params.id).order('supplied_at', { ascending: false });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/products/:id/supplies', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.supplier_id)    { res.status(400).json({ error: 'Выберите поставщика' }); return; }
      if (!b.quantity)       { res.status(400).json({ error: 'Укажите количество' }); return; }
      if (!b.purchase_price) { res.status(400).json({ error: 'Укажите закупочную цену' }); return; }
      if (!b.retail_price)   { res.status(400).json({ error: 'Укажите розничную цену' }); return; }
      if (!b.supplied_at)    { res.status(400).json({ error: 'Укажите дату поставки' }); return; }
      const qty = n0(b.quantity);
      const { data, error } = await supabase.from('crm_product_supplies').insert({
        product_id: req.params.id, supplier_id: b.supplier_id,
        quantity: qty, remaining: qty,
        purchase_price: n0(b.purchase_price), retail_price: n0(b.retail_price),
        supplied_at: b.supplied_at, notes: b.notes ?? null,
        created_by: session.display_name,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('supply', data.id, 'create', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/product-supplies/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { data: supply } = await supabase.from('crm_product_supplies')
        .select('quantity, remaining').eq('id', req.params.id).single();
      if (!supply) { res.status(404).json({ error: 'Поставка не найдена' }); return; }
      if (supply.remaining < supply.quantity) {
        res.status(409).json({ error: 'Из этой поставки уже продано — удаление невозможно' }); return;
      }
      const { error } = await supabase.from('crm_product_supplies').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('supply', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Promo codes ───────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/promo-codes', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_promo_codes').select('*').order('created_at', { ascending: false });
      if (error) { res.status(500).json({ error: error.message }); return; }
      // Attach targets to each promo for the settings UI
      const promoIds = (data as any[]).map((p: any) => p.id);
      const targets: any[] = promoIds.length
        ? (await supabase.from('crm_promo_targets').select('*').in('promo_id', promoIds)).data ?? []
        : [];
      const targetsByPromo: Record<string, any[]> = {};
      for (const t of targets) targetsByPromo[t.promo_id] = [...(targetsByPromo[t.promo_id] ?? []), t];
      res.json((data as any[]).map(p => ({ ...p, targets: targetsByPromo[p.id] ?? [] })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/promo-codes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'settings.promos', 'edit', 'settings.promos', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.code)          { res.status(400).json({ error: 'Укажите код промокода' }); return; }
      if (!b.discount_type) { res.status(400).json({ error: 'Укажите тип скидки' }); return; }
      const targetMode = String(b.target_mode ?? 'all'); // 'all' | 'kinds' | 'selected' | 'except'
      const appliesToAll = targetMode === 'all' || targetMode === 'kinds';
      const targetsExclude = targetMode === 'except';
      const rawTargets = Array.isArray(b.targets) ? b.targets as { target_type: string; target_id: string }[] : [];
      if ((targetMode === 'selected' || targetMode === 'except') && rawTargets.length === 0) {
        res.status(400).json({ error: 'Выберите хотя бы одну позицию' }); return;
      }
      const promoInsert: Record<string, unknown> = {
        code: String(b.code).toUpperCase().trim(),
        name: b.name ? String(b.name).trim() : null,
        discount_type: b.discount_type, discount_value: n0(b.discount_value),
        max_uses: b.max_uses != null && b.max_uses !== '' ? Number(b.max_uses) : null,
        max_uses_per_client: b.max_uses_per_client != null && b.max_uses_per_client !== '' ? Number(b.max_uses_per_client) : null,
        expires_at: b.expires_at || null,
        starts_at: b.starts_at || null,
        applies_to_all: appliesToAll,
        targets_exclude: targetsExclude,
        item_kinds: (targetMode === 'kinds' && Array.isArray(b.item_kinds)) ? b.item_kinds : null,
        only_new: Boolean(b.only_new),
        only_returning: Boolean(b.only_returning),
        min_total: b.min_total != null && b.min_total !== '' ? Number(b.min_total) : null,
        max_discount: b.max_discount != null && b.max_discount !== '' ? Number(b.max_discount) : null,
        weekdays: Array.isArray(b.weekdays) && (b.weekdays as number[]).length > 0 ? b.weekdays : null,
        branch_ids: Array.isArray(b.branch_ids) && (b.branch_ids as string[]).length > 0 ? b.branch_ids : null,
        allow_promo_plans: Boolean(b.allow_promo_plans),
        is_active: true, uses_count: 0, created_by: session.display_name,
      };
      const { data, error } = await supabase.from('crm_promo_codes').insert(promoInsert).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (rawTargets.length > 0) {
        await supabase.from('crm_promo_targets').insert(rawTargets.map(t => ({ promo_id: data.id, ...t })));
      }
      await writeAudit('promo_code', data.id, 'create', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/promo-codes/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'settings.promos', 'edit', 'settings.promos', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      for (const k of ['discount_type', 'discount_value', 'is_active', 'name', 'starts_at', 'expires_at',
        'applies_to_all', 'targets_exclude', 'item_kinds', 'only_new', 'only_returning',
        'allow_promo_plans', 'weekdays', 'branch_ids']) {
        if (b[k] !== undefined) upd[k] = b[k];
      }
      for (const k of ['max_uses', 'max_uses_per_client', 'min_total', 'max_discount']) {
        if (b[k] !== undefined) upd[k] = b[k] != null && b[k] !== '' ? Number(b[k]) : null;
      }
      if (b.target_mode !== undefined) {
        const tm = String(b.target_mode);
        upd.applies_to_all = tm === 'all' || tm === 'kinds';
        upd.targets_exclude = tm === 'except';
        upd.item_kinds = (tm === 'kinds' && Array.isArray(b.item_kinds)) ? b.item_kinds : null;
      }
      const { data, error } = await supabase.from('crm_promo_codes').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      // Update targets if provided
      if (Array.isArray(b.targets)) {
        await supabase.from('crm_promo_targets').delete().eq('promo_id', req.params.id);
        const rawTargets = b.targets as { target_type: string; target_id: string }[];
        if (rawTargets.length > 0) {
          await supabase.from('crm_promo_targets').insert(rawTargets.map(t => ({ promo_id: req.params.id, ...t })));
        }
      }
      await writeAudit('promo_code', req.params.id, 'update', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/promo-codes/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!allow(session, 'settings.promos', 'edit', 'settings.promos', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    try {
      const { data: promo } = await supabase.from('crm_promo_codes').select('uses_count').eq('id', req.params.id).single();
      if (!promo) { res.status(404).json({ error: 'Не найден' }); return; }
      if (promo.uses_count > 0) {
        res.status(409).json({ error: `Промокод использован ${promo.uses_count} раз — можно только деактивировать` }); return;
      }
      await supabase.from('crm_promo_targets').delete().eq('promo_id', req.params.id);
      const { error } = await supabase.from('crm_promo_codes').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('promo_code', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/promo-codes/:id/targets', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_promo_targets').select('*').eq('promo_id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/promo-codes/:id/targets', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.target_type || !b.target_id) { res.status(400).json({ error: 'target_type и target_id обязательны' }); return; }
      const { error } = await supabase.from('crm_promo_targets').insert({ promo_id: req.params.id, target_type: b.target_type, target_id: b.target_id });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/promo-codes/:id/targets/:ttype/:tid', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { error } = await supabase.from('crm_promo_targets').delete()
        .eq('promo_id', req.params.id).eq('target_type', req.params.ttype).eq('target_id', req.params.tid);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Payment methods ───────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/payment-methods', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const cacheKey = `payment-methods:${branchId}`;
    try {
      const cached = cacheGet<unknown[]>(cacheKey);
      if (cached) { res.json(cached); return; }
      // Try branch-scoped query (SQL-167-B); fall back to unfiltered for old schema
      const { data, error } = await (supabase.from('crm_payment_methods') as any).select('*').eq('branch_id', branchId).order('sort');
      if (error?.code === '42703') {
        // SQL-167-B not run yet — return all methods unfiltered
        const { data: all, error: allErr } = await supabase.from('crm_payment_methods').select('*').order('sort');
        if (allErr) { res.status(500).json({ error: allErr.message }); return; }
        cacheSet(cacheKey, all || []); res.json(all);
        return;
      }
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet(cacheKey, data || []); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/payment-methods', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название' }); return; }
      const kind = String(b.kind || '');
      if (!VALID_PM_KIND.has(kind)) { res.status(400).json({ error: 'Тип должен быть «Наличные» или «Безналичные»' }); return; }
      const { data, error } = await supabase.from('crm_payment_methods').insert({
        name: String(b.name).trim(), kind, is_system: false, is_active: true, sort: n0(b.sort),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('payment_method', data.id, 'create', session.display_name);
      cacheInvalidatePrefix('payment-methods:');
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/payment-methods/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const { data: existing } = await supabase.from('crm_payment_methods').select('is_system').eq('id', req.params.id).single();
      if (!existing) { res.status(404).json({ error: 'Не найден' }); return; }
      const upd: Record<string, unknown> = {};
      if (existing.is_system) {
        // system: only toggle active
        if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      } else {
        if (b.name      !== undefined) upd.name      = String(b.name).trim();
        if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
        if (b.sort      !== undefined) upd.sort      = n0(b.sort);
        if (b.kind !== undefined) {
          const kind = String(b.kind);
          if (!VALID_PM_KIND.has(kind)) { res.status(400).json({ error: 'Тип должен быть «Наличные» или «Безналичные»' }); return; }
          upd.kind = kind;
        }
      }
      if (!Object.keys(upd).length) { res.json(existing); return; }
      const { data, error } = await supabase.from('crm_payment_methods').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('payment_method', req.params.id, 'update', session.display_name);
      cacheInvalidatePrefix('payment-methods:');
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/payment-methods/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { data: pm } = await supabase.from('crm_payment_methods').select('name, is_system').eq('id', req.params.id).single();
      if (!pm) { res.status(404).json({ error: 'Не найден' }); return; }
      if (pm.is_system) { res.status(409).json({ error: `Системный вид оплаты «${pm.name}» нельзя удалять` }); return; }
      const { error } = await supabase.from('crm_payment_methods').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('payment_method', req.params.id, 'delete', session.display_name);
      cacheInvalidatePrefix('payment-methods:');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Ad sources ────────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/ad-sources', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const cached = cacheGet<unknown[]>('ad-sources');
      if (cached) { res.json(cached); return; }
      const { data, error } = await supabase.from('crm_ad_sources').select('*').order('sort');
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet('ad-sources', data || []); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/ad-sources', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название источника' }); return; }
      const { data, error } = await supabase.from('crm_ad_sources').insert({
        name: String(b.name).trim(), requires_referrer: Boolean(b.requires_referrer), is_active: true, sort: n0(b.sort),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('ad_source', data.id, 'create', session.display_name);
      cacheInvalidate('ad-sources'); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/ad-sources/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      for (const k of ['name', 'requires_referrer', 'is_active', 'sort']) if (b[k] !== undefined) upd[k] = b[k];
      const { data, error } = await supabase.from('crm_ad_sources').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('ad_source', req.params.id, 'update', session.display_name);
      cacheInvalidate('ad-sources'); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/ad-sources/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = getSession(req)!;
    try {
      const { error } = await supabase.from('crm_ad_sources').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('ad_source', req.params.id, 'delete', session.display_name);
      cacheInvalidate('ad-sources'); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Clients ───────────────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/clients', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const allBranches = req.query.all_branches === '1' && can(session, 'crm.clients_other_branches', 'view');
    const showPhone = can(session, 'clients.phone', 'view');
    const sortBy  = (req.query.sort as string) || 'last_visit';
    const sortDir = (req.query.dir  as string) === 'asc' ? 'asc' : 'desc';
    const minDays = req.query.min_days != null && req.query.min_days !== '' ? Number(req.query.min_days) : undefined;
    const limit   = Math.min(Number(req.query.limit ?? 100), 200);
    const offset  = Number(req.query.offset ?? 0);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function applyFilters(q: any): any {
      if (req.query.search) {
        const s = String(req.query.search);
        const digits = s.replace(/\D/g, '');
        const phoneFilter = digits.length >= 4 ? `phone.ilike.%${digits.slice(-10)}%` : `phone.ilike.%${s}%`;
        q = q.or(`full_name.ilike.%${s}%,${phoneFilter}`);
      }
      if (req.query.ad_source_id) q = q.eq('ad_source_id', req.query.ad_source_id as string);
      if (req.query.profile_complete === 'true')  q = q.eq('profile_complete', true);
      if (req.query.profile_complete === 'false') q = q.eq('profile_complete', false);
      if (req.query.status) q = q.eq('status', req.query.status as string);
      return q;
    }

    const ALL_SCAN_SORTS = new Set(['last_visit', 'days', 'days_without_visit', 'ltv', 'deposit', 'plan', 'sessions', 'source']);
    const DB_SORT_COLS: Record<string, string> = {
      name: 'full_name', created: 'created_at', birth: 'birth_date',
      profile: 'profile_complete', fitbase: 'fitbase_client_id',
    };

    try {
      // ── RPC path (SQL-219) ───────────────────────────────────────────────────
      if (await checkSql219()) {
        const { data: rpcRows, error: rpcErr } = await (supabase as any).rpc('crm_clients_list', {
          p_branch:           allBranches ? null : branchId,
          p_search:           (req.query.search as string) || null,
          p_ad_source:        (req.query.ad_source_id as string) || null,
          p_profile_complete: req.query.profile_complete === 'true' ? true : req.query.profile_complete === 'false' ? false : null,
          p_status:           (req.query.status as string) || null,
          p_min_days:         minDays ?? null,
          p_tag:              (req.query.filter_tag as string) || null,
          p_auto_label:       (req.query.filter_auto_label as string) || null,
          p_frozen:           req.query.filter_frozen === '1',
          p_sort:             sortBy,
          p_dir:              sortDir,
          p_limit:            limit,
          p_offset:           offset,
        });
        if (rpcErr) { res.status(500).json({ error: rpcErr.message }); return; }
        const rows: Record<string,unknown>[] = rpcRows ?? [];
        const total = rows.length > 0 ? (rows[0].total as number) : 0;
        const defs = await loadAutoLabelDefs();
        const minLabelsAt = rows.reduce<string | null>((m, r) => {
          const a = r.labels_at as string | null;
          return a && (!m || a < m) ? a : m;
        }, null);
        const items = rows.map(row => {
          const labelCodes = (row.label_codes as string[] | null) ?? [];
          const auto_labels = labelCodes.map(code => {
            const d = defs.get(code);
            if (!d) return null;
            return { code: d.code, name: d.name, short_name: d.short_name, color: d.color, sort: d.sort, emoji: d.emoji ?? null, card_style: d.card_style ?? null, description: d.description ?? null, appear_text: d.appear_text ?? null, disappear_text: d.disappear_text ?? null, params: d.params ?? null };
          }).filter(Boolean);
          const sessLeft = row.sessions_left as number | null;
          const sessTotal = row.sessions_total as number | null;
          return {
            id: row.id, full_name: row.full_name,
            phone: row.phone ? (showPhone ? row.phone : maskPhone(row.phone as string)) : null,
            birth_date: row.birth_date, ad_source_id: row.ad_source_id, source: row.source_name,
            profile_complete: row.profile_complete, status: row.status,
            fitbase_client_id: row.fitbase_client_id, created_at: row.created_at,
            is_deleted: row.is_deleted, branch_id: row.branch_id,
            last_visit_at: row.last_visit_at, days_since_visit: row.days_since_visit,
            ltv: row.ltv, deposit: row.deposit, plan_name: row.plan_name,
            extra_plans_count: row.extra_plans_count,
            sessions_left: sessLeft, sessions_total: sessTotal,
            sessions_summary: sessLeft != null && sessTotal != null ? `${sessLeft}/${sessTotal}` : null,
            personal_tags: row.personal_tags, auto_labels, labels_at: row.labels_at,
          };
        });
        maybeRefreshLabelCache(branchId);
        res.json({ items, total, labels_at: minLabelsAt });
        return;
      }

      const { data: adSrcRows } = await supabase.from('crm_ad_sources').select('id,name');
      const adSourceMap = new Map<string,string>((adSrcRows ?? []).map((s: Record<string,unknown>) => [s.id as string, s.name as string]));

      const filterTagId    = req.query.filter_tag as string | undefined;
      const filterAutoLabel = req.query.filter_auto_label as string | undefined;

      // Fetch branch names when showing all branches
      let branchNameMap: Map<string, string> | null = null;
      if (allBranches) {
        const { data: branchRows } = await (supabase.from('crm_branches') as any).select('id,short_code,name');
        branchNameMap = new Map((branchRows ?? []).map((b: any) => [b.id as string, `${b.short_code ?? ''} ${b.name ?? ''}`.trim()]));
      }

      if (ALL_SCAN_SORTS.has(sortBy) || minDays != null || filterTagId || filterAutoLabel) {
        // ── All-scan path ────────────────────────────────────────────────────
        let baseQ = supabase.from('crm_clients').select('id,ad_source_id,branch_id').eq('is_deleted', false);
        if (!allBranches) baseQ = (baseQ as any).eq('branch_id', branchId);
        const pqBase = applyFilters(baseQ) as any;
        const allClients: Record<string,unknown>[] = [];
        { let pg = 0; while (true) { const { data: pd } = await pqBase.range(pg*1000, pg*1000+999); if (!pd?.length) break; allClients.push(...pd); if (pd.length < 1000) break; pg++; } }
        const allIds = allClients.map(c => c.id as string);
        if (!allIds.length) { res.json({ items: [], total: 0 }); return; }

        const todayStr = todayUtc5();
        let preLtv: Map<string,number> | undefined;
        let preDeposit: Map<string,number> | undefined;
        let sortKeyFn: (id: string) => number | string = () => 0;

        const needVisits = minDays != null || sortBy === 'last_visit' || sortBy === 'days' || sortBy === 'days_without_visit';
        const needLtv     = sortBy === 'ltv';
        const needDeposit = sortBy === 'deposit';
        const needPlan    = sortBy === 'plan' || sortBy === 'sessions';

        const filterFrozen = req.query.filter_frozen === '1';
        let filteredIds = allIds;
        if (filterTagId) {
          const tagClientData = await inChunks<Record<string,unknown>>(allIds, (chunk) =>
            supabase.from('crm_client_tag_links').select('client_id').eq('tag_id', filterTagId).in('client_id', chunk) as any
          );
          const tagSet = new Set(tagClientData.map(r => r.client_id as string));
          filteredIds = allIds.filter(id => tagSet.has(id));
          if (!filteredIds.length) { res.json({ items: [], total: 0 }); return; }
        }
        if (filterFrozen) {
          const frozenData = await inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
            supabase.from('crm_client_plans').select('client_id').eq('status', 'frozen').in('client_id', chunk) as any
          );
          const frozenSet = new Set(frozenData.map(r => r.client_id as string));
          filteredIds = filteredIds.filter(id => frozenSet.has(id));
          if (!filteredIds.length) { res.json({ items: [], total: 0 }); return; }
        }

        const [vhAll, bkAll, ltvSalesRows, depRows, planAllRows] = await Promise.all([
          needVisits ? inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
            supabase.from('crm_visit_history').select('client_id,visit_at').eq('status','attended').in('client_id', chunk) as any
          ) : Promise.resolve([]),
          needVisits ? inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
            supabase.from('crm_bookings').select('client_id,booking_date').eq('status','attended').in('client_id', chunk) as any
          ) : Promise.resolve([]),
          needLtv ? inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
            supabase.from('crm_sales').select('id,client_id').in('client_id', chunk) as any
          ) : Promise.resolve([]),
          needDeposit ? inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
            supabase.from('crm_client_balances').select('client_id,deposit').in('client_id', chunk) as any
          ) : Promise.resolve([]),
          needPlan ? inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
            (supabase.from('crm_client_plans').select('id,client_id,name,plan_id,sessions_left,valid_until').in('client_id', chunk).in('status', ['active','not_activated'])) as any
          ) : Promise.resolve([]),
        ]);

        const lastVisitAll = new Map<string,string>();
        if (needVisits) {
          for (const v of vhAll) {
            const lv = lastVisitAll.get(v.client_id as string);
            if (!lv || (v.visit_at as string) > lv) lastVisitAll.set(v.client_id as string, v.visit_at as string);
          }
          for (const b of bkAll) {
            const lv = lastVisitAll.get(b.client_id as string);
            if (!lv || (b.booking_date as string) > lv) lastVisitAll.set(b.client_id as string, b.booking_date as string);
          }
        }

        function dwDays(id: string): number {
          const lv = lastVisitAll.get(id);
          if (!lv) return 9999;
          return Math.floor((new Date(todayStr+'T00:00:00+05:00').getTime() - new Date(lv.slice(0,10)+'T00:00:00+05:00').getTime()) / 86400000);
        }

        if (needLtv) {
          const pmIds = await getCashPmIds();
          const salesRows = ltvSalesRows;
          const saleIds = salesRows.map(s => s.id as string);
          const clientBySaleId = new Map<string,string>(salesRows.map(s => [s.id as string, s.client_id as string]));
          const salesAmtByClient = new Map<string,number>();
          const refundAmtByClient = new Map<string,number>();
          if (saleIds.length && pmIds.length) {
            const [spRes, riRes] = await Promise.all([
              supabase.from('crm_sale_payments').select('sale_id,amount').in('sale_id', saleIds).in('payment_method_id', pmIds),
              supabase.from('crm_refunds').select('id,sale_id').in('sale_id', saleIds),
            ]);
            if (spRes.error) console.error('[clients/ltv] sale_payments error:', spRes.error.message);
            if (riRes.error) console.error('[clients/ltv] refunds error:', riRes.error.message);
            for (const p of (spRes.data ?? []) as Record<string,unknown>[]) {
              const cid = clientBySaleId.get(p.sale_id as string);
              if (cid) salesAmtByClient.set(cid, (salesAmtByClient.get(cid) ?? 0) + Number(p.amount ?? 0));
            }
            const refRows = (riRes.data ?? []) as Record<string,unknown>[];
            const refIds = refRows.map(r => r.id as string);
            const clientByRefId = new Map<string,string>(refRows.map(r => [r.id as string, clientBySaleId.get(r.sale_id as string) ?? '']));
            if (refIds.length) {
              const { data: rfp, error: rfpErr } = await supabase.from('crm_refund_payments').select('refund_id,amount').in('refund_id', refIds).in('payment_method_id', pmIds);
              if (rfpErr) console.error('[clients/ltv] refund_payments error:', rfpErr.message);
              for (const p of (rfp ?? []) as Record<string,unknown>[]) {
                const cid = clientByRefId.get(p.refund_id as string);
                if (cid) refundAmtByClient.set(cid, (refundAmtByClient.get(cid) ?? 0) + Number(p.amount ?? 0));
              }
            }
          }
          preLtv = new Map(filteredIds.map(id => [id, (salesAmtByClient.get(id) ?? 0) - (refundAmtByClient.get(id) ?? 0)]));
          sortKeyFn = id => preLtv!.get(id) ?? 0;
        } else if (needDeposit) {
          preDeposit = new Map(depRows.map((b: Record<string,unknown>) => [b.client_id as string, Number(b.deposit ?? 0)]));
          sortKeyFn = id => preDeposit!.get(id) ?? 0;
        } else if (needPlan) {
          const plansAll = planAllRows;
          const planIds = [...new Set(plansAll.map(p => p.plan_id as string).filter(Boolean))];
          const planNameMap = new Map<string,string>();
          if (planIds.length) {
            const { data: pns, error: pnsErr } = await supabase.from('crm_plans').select('id,name').in('id', planIds);
            if (pnsErr) console.error('[clients/plan] plans error:', pnsErr.message);
            for (const pn of (pns ?? []) as Record<string,unknown>[]) planNameMap.set(pn.id as string, pn.name as string);
          }
          const primaryPlan = new Map<string,Record<string,unknown>>();
          for (const p of plansAll) {
            const cid = p.client_id as string;
            const ex = primaryPlan.get(cid);
            if (!ex || (!p.valid_until && ex.valid_until) ||
                (p.valid_until && ex.valid_until && (p.valid_until as string) < (ex.valid_until as string))) {
              primaryPlan.set(cid, p);
            }
          }
          if (sortBy === 'plan') {
            sortKeyFn = id => {
              const p = primaryPlan.get(id);
              if (!p) return '￿';
              return ((p.name as string | null) ?? planNameMap.get(p.plan_id as string) ?? '￿').toLowerCase();
            };
          } else {
            const allSortPlanIds = plansAll.map(p => p.id as string).filter(Boolean);
            const sortBalMap = allSortPlanIds.length ? await getPlanBalances(allSortPlanIds) : new Map();
            sortKeyFn = id => {
              const p = primaryPlan.get(id);
              if (!p) return 9999;
              const bal = sortBalMap.get(p.id as string);
              return bal ? bal.sessions_left : (p.sessions_left as number ?? 9999);
            };
          }
        } else if (sortBy === 'source') {
          const srcByClient = new Map<string,string>(allClients.map(c => [
            c.id as string,
            c.ad_source_id ? (adSourceMap.get(c.ad_source_id as string) ?? '￿').toLowerCase() : '￿',
          ]));
          sortKeyFn = id => srcByClient.get(id) ?? '￿';
        } else {
          // last_visit / days / days_without_visit
          sortKeyFn = id => dwDays(id);
        }

        // Auto-label filter (post-filter, runs batchAutoLabelsToday for filtered set)
        if (filterAutoLabel) {
          let extrasForFilter: Map<string, ClientExtraData> | undefined;
          if (filterAutoLabel === 'incomplete_profile' || filterAutoLabel === 'birthday') {
            const extrasData = await inChunks<Record<string,unknown>>(filteredIds, (chunk) =>
              supabase.from('crm_clients').select('id,profile_complete,birth_date').in('id', chunk) as any
            );
            extrasForFilter = new Map(extrasData.map(r => [r.id as string, { profile_complete: r.profile_complete as boolean, birth_date: r.birth_date as string | null }]));
          }
          const labelMap = await batchAutoLabelsToday(filteredIds, extrasForFilter);
          filteredIds = filteredIds.filter(id => (labelMap.get(id) ?? []).some(l => l.code === filterAutoLabel));
          if (!filteredIds.length) { res.json({ items: [], total: 0 }); return; }
        }

        let filtered = filteredIds;
        if (minDays != null) filtered = filteredIds.filter(id => dwDays(id) >= minDays!);

        const asc = sortDir === 'asc';
        filtered.sort((a, b) => {
          const ka = sortKeyFn(a), kb = sortKeyFn(b);
          if (ka < kb) return asc ? -1 : 1;
          if (ka > kb) return asc ? 1 : -1;
          return 0;
        });

        const count = filtered.length;
        const pageIds = filtered.slice(offset, offset + limit);
        if (!pageIds.length) { res.json({ items: [], total: count }); return; }

        const pageSelect = allBranches ? 'id,full_name,phone,birth_date,ad_source_id,profile_complete,status,fitbase_client_id,created_at,is_deleted,branch_id' : 'id,full_name,phone,birth_date,ad_source_id,profile_complete,status,fitbase_client_id,created_at,is_deleted';
        const { data: pageData, error: pe } = await supabase.from('crm_clients').select(pageSelect).in('id', pageIds);
        if (pe) { res.status(500).json({ error: pe.message }); return; }
        const byId = new Map(((pageData ?? []) as unknown as Record<string,unknown>[]).map((c) => [c.id, c]));
        const orderedPage = pageIds.map(id => byId.get(id)).filter(Boolean) as Record<string,unknown>[];
        const enriched = await batchEnrich(orderedPage, { adSourceMap, preLtv, preDeposit });
        const withBranch: Record<string,unknown>[] = allBranches && branchNameMap ? enriched.map(c => ({ ...c, branch_name: branchNameMap!.get(c.branch_id as string) ?? null })) : enriched;
        const items = showPhone ? withBranch : withBranch.map(c => ({ ...c, phone: c.phone ? maskPhone(c.phone as string) : null }));
        res.json({ items, total: count });
        return;
      }

      // ── DB sort path ───────────────────────────────────────────────────────
      const orderCol = DB_SORT_COLS[sortBy] ?? 'full_name';
      const dbSelect = allBranches ? 'id,full_name,phone,birth_date,ad_source_id,profile_complete,status,fitbase_client_id,created_at,is_deleted,branch_id' : 'id,full_name,phone,birth_date,ad_source_id,profile_complete,status,fitbase_client_id,created_at,is_deleted';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const filterFrozenDb = req.query.filter_frozen === '1';
      let dbIds: string[] | null = null;
      if (filterFrozenDb) {
        const { data: frozenPlans } = await (supabase.from('crm_client_plans').select('client_id').eq('status', 'frozen') as any);
        dbIds = [...new Set(((frozenPlans ?? []) as Record<string,unknown>[]).map(r => r.client_id as string))];
        if (!dbIds.length) { res.json({ items: [], total: 0 }); return; }
      }
      let q: any = supabase.from('crm_clients')
        .select(dbSelect, { count: 'exact' })
        .eq('is_deleted', false).order(orderCol, { ascending: sortDir !== 'desc', nullsFirst: false });
      if (!allBranches) q = q.eq('branch_id', branchId);
      if (dbIds) q = q.in('id', dbIds);
      q = applyFilters(q);
      q = q.range(offset, offset + limit - 1);
      const { data, count, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      const enriched = await batchEnrich(data as Record<string,unknown>[] ?? [], { adSourceMap });
      const withBranch: Record<string,unknown>[] = allBranches && branchNameMap ? enriched.map(c => ({ ...c, branch_name: branchNameMap!.get(c.branch_id as string) ?? null })) : enriched;
      const items = showPhone ? withBranch : withBranch.map(c => ({ ...c, phone: c.phone ? maskPhone(c.phone as string) : null }));
      res.json({ items, total: count ?? 0 });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/export', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'clients.export', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    const showPhone = can(session!, 'clients.phone', 'view');
    try {
      const minDaysExp = req.query.min_days != null && req.query.min_days !== '' ? Number(req.query.min_days) : undefined;
      const data: Record<string,unknown>[] = [];
      if (await checkSql219()) {
        const baseParams = {
          p_branch:           branchId,
          p_search:           (req.query.search as string) || null,
          p_ad_source:        (req.query.ad_source_id as string) || null,
          p_profile_complete: req.query.profile_complete === 'true' ? true : req.query.profile_complete === 'false' ? false : null,
          p_status:           (req.query.status as string) || null,
          p_min_days:         minDaysExp ?? null,
          p_tag:              (req.query.filter_tag as string) || null,
          p_auto_label:       (req.query.filter_auto_label as string) || null,
          p_frozen:           req.query.filter_frozen === '1',
          p_sort:             (req.query.sort as string) || 'last_visit',
          p_dir:              (req.query.dir as string) === 'asc' ? 'asc' : 'desc',
          p_limit:            200,
        };
        let pg = 0;
        while (true) {
          const { data: rd, error: rpcErr } = await (supabase as any).rpc('crm_clients_list', { ...baseParams, p_offset: pg * 200 });
          if (rpcErr) { console.error('[clients/export] rpc:', rpcErr.message); res.status(500).json({ error: 'Ошибка выгрузки' }); return; }
          if (!rd?.length) break;
          data.push(...rd as Record<string,unknown>[]);
          if (rd.length < 200) break;
          pg++;
        }
        const rows = data.map((r: Record<string,unknown>) => ({
          full_name: r.full_name,
          phone: r.phone ? (showPhone ? r.phone : maskPhone(r.phone as string)) : null,
          birth_date: r.birth_date ?? null, status: r.status,
          source: r.source_name ?? null,
          profile_complete: r.profile_complete ? 'Да' : 'Нет',
          fitbase_client_id: r.fitbase_client_id ?? null,
          created_at: (r.created_at as string)?.slice(0, 10) ?? null,
        }));
        await writeAudit('export', 'clients', 'export', session!.display_name);
        res.json(rows); return;
      }
      let q = supabase.from('crm_clients')
        .select('id,full_name,phone,birth_date,status,profile_complete,created_at,fitbase_client_id,ad_source_id')
        .eq('branch_id', branchId).eq('is_deleted', false);
      if (req.query.search) {
        const s = String(req.query.search);
        const digits = s.replace(/\D/g, '');
        q = (q as any).or(`full_name.ilike.%${s}%,${digits.length >= 4 ? `phone.ilike.%${digits.slice(-10)}%` : `phone.ilike.%${s}%`}`);
      }
      if (req.query.ad_source_id) q = q.eq('ad_source_id', req.query.ad_source_id as string);
      if (req.query.profile_complete === 'true')  q = q.eq('profile_complete', true);
      if (req.query.profile_complete === 'false') q = q.eq('profile_complete', false);
      if (req.query.status) q = q.eq('status', req.query.status as string);
      { let pg = 0; while (true) { const { data: pd, error: pgErr } = await q.range(pg*1000, pg*1000+999); if (pgErr) { console.error('[clients/export]', pgErr.message); res.status(500).json({ error: 'Ошибка выгрузки' }); return; } if (!pd?.length) break; data.push(...pd as Record<string,unknown>[]); if (pd.length < 1000) break; pg++; } }
      const { data: adSrcRows } = await supabase.from('crm_ad_sources').select('id,name');
      const adSrcMap = new Map<string,string>((adSrcRows ?? []).map((s: Record<string,unknown>) => [s.id as string, s.name as string]));
      const rows = data.map((c: Record<string,unknown>) => ({
        full_name: c.full_name,
        phone: c.phone ? (showPhone ? c.phone : maskPhone(c.phone as string)) : null,
        birth_date: c.birth_date ?? null,
        status: c.status,
        source: adSrcMap.get(c.ad_source_id as string) ?? null,
        profile_complete: c.profile_complete ? 'Да' : 'Нет',
        fitbase_client_id: c.fitbase_client_id ?? null,
        created_at: (c.created_at as string)?.slice(0, 10) ?? null,
      }));
      await writeAudit('export', 'clients', 'export', session!.display_name);
      res.json(rows);
    } catch (e) { console.error('[clients/export]', e); res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/clients/fitbase-import', (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (fitbaseImportJob?.status === 'running') {
      res.status(409).json({ error: 'Импорт уже идёт', ...fitbaseImportJob }); return;
    }
    fitbaseImportJob = { status: 'running', total: 0, processed: 0, added: 0, updated: 0, skipped: 0, errors: [] };
    res.json({ status: 'started' });
    runFitbaseImport().catch(e => {
      if (fitbaseImportJob) { fitbaseImportJob.status = 'error'; fitbaseImportJob.errors.push(String(e)); }
    });
  });

  r.get('/kviz/api/crm/clients/fitbase-import/status', (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!fitbaseImportJob) { res.json({ status: 'idle' }); return; }
    res.json(fitbaseImportJob);
  });

  r.get('/kviz/api/crm/clients/junk-report', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const junkQ = supabase.from('crm_clients').select('id,full_name,phone,created_at').eq('branch_id', branchId).eq('is_deleted', false);
      const allClients: Record<string,unknown>[] = [];
      { let pg = 0; while (true) { const { data: pd } = await junkQ.range(pg*1000, pg*1000+999); if (!pd?.length) break; allClients.push(...pd as Record<string,unknown>[]); if (pd.length < 1000) break; pg++; } }
      const junkRe = [/^[0-9+@_~]/, /заявка/i, /инст/i, /ватсап/i, /сайт/i, /клиент/i, /Тт/];
      const junk = ((allClients ?? []) as Record<string,unknown>[]).filter(c => junkRe.some(re => re.test(c.full_name as string)));
      if (!junk.length) { res.json({ total: 0, no_activity: 0, examples: [] }); return; }
      const junkIds = junk.map(c => c.id as string);
      const [salesRes, plansRes, visitsRes, bkRes] = await Promise.all([
        supabase.from('crm_sales').select('client_id').in('client_id', junkIds),
        supabase.from('crm_client_plans').select('client_id').in('client_id', junkIds),
        supabase.from('crm_visit_history').select('client_id').eq('status','attended').in('client_id', junkIds),
        supabase.from('crm_bookings').select('client_id').eq('status','attended').in('client_id', junkIds),
      ]);
      const hasActivity = new Set([
        ...(salesRes.data ?? []).map((r: Record<string,unknown>) => r.client_id as string),
        ...(plansRes.data ?? []).map((r: Record<string,unknown>) => r.client_id as string),
        ...(visitsRes.data ?? []).map((r: Record<string,unknown>) => r.client_id as string),
        ...(bkRes.data ?? []).map((r: Record<string,unknown>) => r.client_id as string),
      ]);
      const noActivity = junk.filter(c => !hasActivity.has(c.id as string));
      res.json({ total: junk.length, no_activity: noActivity.length, examples: junk.slice(0, 10).map(c => ({ id: c.id, full_name: c.full_name, phone: c.phone, created_at: c.created_at })) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/clients/fill-fitbase-data', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { data: adSrcs } = await supabase.from('crm_ad_sources').select('id,name');
      const srcByName = new Map<string, string>();
      for (const s of adSrcs ?? []) srcByName.set(String(s.name).toLowerCase(), s.id as string);

      const clientsQ = supabase.from('crm_clients').select('id,fitbase_client_id').eq('is_deleted', false).is('ad_source_id', null).not('fitbase_client_id', 'is', null);
      const clientsArr: Record<string,unknown>[] = [];
      { let pg = 0; while (true) { const { data: pd } = await clientsQ.range(pg*1000, pg*1000+999); if (!pd?.length) break; clientsArr.push(...pd as Record<string,unknown>[]); if (pd.length < 1000) break; pg++; } }
      const fitIds = clientsArr.map((c: Record<string,unknown>) => c.fitbase_client_id as string);
      if (!fitIds.length) { res.json({ updated: 0, not_found_sources: [] }); return; }

      const numIds = fitIds.map(Number).filter(n => !isNaN(n));
      const leadsArr: Record<string,unknown>[] = [];
      for (let i = 0; i < numIds.length; i += 1000) {
        const { data: pd } = await supabase.from('fitbase_leads').select('client_fitbase_id,source').in('client_fitbase_id', numIds.slice(i, i + 1000));
        if (pd) leadsArr.push(...pd as Record<string,unknown>[]);
      }
      const leads = leadsArr;
      const fitIdToSource = new Map<string, string>();
      for (const l of leads ?? []) {
        if (l.source && l.client_fitbase_id) fitIdToSource.set(String(l.client_fitbase_id), String(l.source));
      }

      const notFound: string[] = [];
      let updated = 0;
      for (const c of clientsArr) {
        const src = fitIdToSource.get(String(c.fitbase_client_id));
        if (!src) continue;
        const srcId = srcByName.get(src.toLowerCase());
        if (!srcId) { if (!notFound.includes(src)) notFound.push(src); continue; }
        await supabase.from('crm_clients').update({ ad_source_id: srcId }).eq('id', c.id as string);
        updated++;
      }
      res.json({ updated, not_found_sources: notFound });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/clients', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const result = await createCrmClient(req.body as Record<string, unknown>, session!, branchId);
      if (!result.ok) {
        if (result.error === 'client_exists') {
          res.status(result.status).json({
            error: result.client_branch_name
              ? `Клиент с таким телефоном уже есть в филиале ${result.client_branch_name}`
              : 'Клиент с таким телефоном уже существует',
            client_id: result.client_id,
            client_full_name: result.client_full_name,
            client_branch_id: result.client_branch_id,
            client_branch_name: result.client_branch_name,
          });
        } else {
          res.status(result.status).json({ error: result.error });
        }
        return;
      }
      res.json(result.data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/auto-labels', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const raw = String(req.query.ids ?? '');
      const ids = raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
      if (ids.length === 0) { res.json({}); return; }
      const { data: clientRows } = await supabase.from('crm_clients')
        .select('id,profile_complete,birth_date').in('id', ids);
      const extrasMap = new Map<string, ClientExtraData>(
        (clientRows ?? []).map((c: Record<string,unknown>) => [
          c.id as string,
          { profile_complete: c.profile_complete as boolean, birth_date: c.birth_date as string | null }
        ])
      );
      const labelsMap = await batchAutoLabelsToday(ids, extrasMap);
      const out: Record<string, unknown> = {};
      labelsMap.forEach((v, k) => { out[k] = v; });
      res.json(out);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data, error } = await supabase.from('crm_clients').select('*').eq('id', req.params.id).single();
      if (error) { res.status(404).json({ error: 'Клиент не найден' }); return; }
      if (data.iin && !can(session, 'clients.documents', 'view')) data.iin = data.iin.slice(0, 6) + '******';
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/clients/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (b.full_name !== undefined) upd.full_name = String(b.full_name).trim();
      if (b.phone !== undefined) {
        if (!b.phone) { upd.phone = null; } else {
          const p = normalizePhone(String(b.phone));
          if (!p) { res.status(400).json({ error: 'Неверный формат телефона' }); return; }
          const { data: dup } = await supabase.from('crm_clients').select('id')
            .eq('phone', p).eq('is_deleted', false).neq('id', req.params.id).maybeSingle();
          if (dup) { res.status(409).json({ error: 'Клиент с таким телефоном уже существует' }); return; }
          upd.phone = p;
        }
      }
      if (b.iin !== undefined) {
        const iin = b.iin ? String(b.iin).replace(/\D/g, '') : null;
        if (iin && iin.length !== 12) { res.status(400).json({ error: 'ИИН должен содержать 12 цифр' }); return; }
        upd.iin = iin;
        if (iin && !b.birth_date) upd.birth_date = iinToDob(iin);
      }
      if (b.gender !== undefined) {
        const g = b.gender === null || b.gender === '' ? null : String(b.gender);
        if (g && !['female', 'male'].includes(g)) { res.status(400).json({ error: 'Пол: female или male' }); return; }
        upd.gender = g;
      }
      if (b.height_cm !== undefined) {
        const h = b.height_cm ? Number(b.height_cm) : null;
        if (h !== null && (h < 100 || h > 230)) { res.status(400).json({ error: 'Рост: 100–230 см' }); return; }
        upd.height_cm = h;
      }
      if (b.instagram !== undefined) upd.instagram = normSocial(b.instagram);
      if (b.tiktok !== undefined) upd.tiktok = normSocial(b.tiktok);
      if (b.email !== undefined) upd.email = !b.email ? null : String(b.email).trim().toLowerCase() || null;
      for (const k of ['birth_date', 'ad_source_id', 'referrer_client_id', 'id_issued_by', 'id_valid_until', 'contraindications', 'notes', 'status', 'is_deleted', 'address', 'important_note', 'skirt_size']) {
        if (b[k] !== undefined) upd[k] = b[k];
      }
      // device_settings NOT NULL — never store null
      if (b.device_settings !== undefined) upd.device_settings = (b.device_settings && typeof b.device_settings === 'object') ? b.device_settings : {};
      // Dietitian assignment — requires clients.dietitian permission
      let dietitianChanged = false;
      if (b.dietitian_user_id !== undefined) {
        if (!can(session, 'clients.dietitian', 'edit')) { res.status(403).json({ error: 'Нет права назначать диетолога' }); return; }
        upd.dietitian_user_id = b.dietitian_user_id ?? null;
        upd.dietitian_assigned_at = b.dietitian_user_id ? new Date().toISOString() : null;
        dietitianChanged = true;
      }
      // Compute profile_complete from merged state
      const { data: cur } = await supabase.from('crm_clients').select('full_name,phone,birth_date,iin,id_issued_by,id_valid_until,ad_source_id,referrer_client_id').eq('id', req.params.id).single();
      if (cur) {
        const merged: Record<string, unknown> = { ...cur, ...upd };
        upd.profile_complete = await computeProfileComplete(merged);
      }
      const { data, error } = await supabase.from('crm_clients').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('client', req.params.id, b.is_deleted === true ? 'archive' : 'update', session.display_name);
      // Auto-archive active leads when client is archived
      if (b.is_deleted === true) {
        const { data: activeLeads } = await supabase.from('crm_leads')
          .select('id').eq('branch_id', branchId).eq('client_id', req.params.id).eq('is_archived', false);
        const leadIds = ((activeLeads ?? []) as Record<string,unknown>[]).map(l => l.id as string).filter(Boolean);
        if (leadIds.length > 0) {
          await supabase.from('crm_leads').update({ is_archived: true }).in('id', leadIds).eq('branch_id', branchId);
          const actRows = leadIds.map(lid => ({
            branch_id: branchId, lead_id: lid, kind: 'archive',
            text: 'Клиент в архиве — заявка архивирована', author: session.display_name, meta: {},
          }));
          await supabase.from('crm_lead_activity').insert(actRows);
        }
      }
      if (dietitianChanged) {
        const dietName = b.dietitian_user_id
          ? (await supabase.from('app_users').select('display_name').eq('id', b.dietitian_user_id).single()).data?.display_name ?? '—'
          : null;
        const text = dietName ? `Диетолог назначен: ${dietName}` : 'Диетолог снят';
        await supabase.from('crm_client_comments').insert({ client_id: req.params.id, kind: 'dietitian', text, author: session.display_name });
      }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Accept or ignore InBody QR gender for a client
  r.post('/kviz/api/crm/clients/:id/gender-from-inbody', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    const { accept, qr_gender } = req.body as Record<string,unknown>;
    if (typeof qr_gender !== 'string' || !['male', 'female'].includes(qr_gender)) {
      res.status(400).json({ error: 'qr_gender обязателен (male/female)' }); return;
    }
    try {
      if (accept) {
        await supabase.from('crm_clients').update({ gender: qr_gender }).eq('id', req.params.id);
        await writeAudit('client', req.params.id, 'gender_from_inbody', session.display_name);
      } else {
        await supabase.from('crm_clients').update({ gender_qr_ignored: qr_gender }).eq('id', req.params.id);
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/clients/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'clients.delete', 'edit', session)) return;
    try {
      const { data: client } = await supabase.from('crm_clients').select('photo_path').eq('id', req.params.id).single();
      if (client?.photo_path) {
        await supabase.storage.from('crm-client-photos').remove([client.photo_path]);
      }
      const { error } = await supabase.from('crm_clients').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('client', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client photo ──────────────────────────────────────────────────────────────
  r.post('/kviz/api/crm/clients/:id/photo', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.data || !b.mime) { res.status(400).json({ error: 'data и mime обязательны' }); return; }
      const base64 = String(b.data).replace(/^data:[^,]+,/, '');
      const buf = Buffer.from(base64, 'base64');
      if (buf.length > 5 * 1024 * 1024) { res.status(413).json({ error: 'Фото не более 5 МБ' }); return; }
      const ext = String(b.mime).includes('png') ? 'png' : 'jpg';
      const path = `${req.params.id}/photo.${ext}`;
      const { error: upErr } = await supabase.storage.from('crm-client-photos').upload(path, buf, { contentType: String(b.mime), upsert: true });
      if (upErr) { res.status(500).json({ error: upErr.message }); return; }
      await supabase.from('crm_clients').update({ photo_path: path, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      res.json({ path });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id/photo-url', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data: client } = await supabase.from('crm_clients').select('photo_path').eq('id', req.params.id).single();
      if (!client?.photo_path) { res.json({ url: null }); return; }
      const { data, error } = await supabase.storage.from('crm-client-photos').createSignedUrl(client.photo_path, 3600);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ url: data.signedUrl });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client anketa ─────────────────────────────────────────────────────────
  r.post('/kviz/api/crm/clients/:id/anketa', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'clients.anketa', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const signedAt = b.signed_at ? String(b.signed_at) : new Date().toISOString().slice(0,10);
      const upd: Record<string,unknown> = {
        anketa_signed_at: signedAt,
        anketa_signed_by: session!.display_name,
        updated_at: new Date().toISOString(),
      };
      if (b.scan_data && b.scan_mime) {
        const base64 = String(b.scan_data).replace(/^data:[^,]+,/, '');
        const buf = Buffer.from(base64, 'base64');
        if (buf.length > 10 * 1024 * 1024) { res.status(413).json({ error: 'Скан не более 10 МБ' }); return; }
        const scanPath = `clients/${req.params.id}/anketa_${signedAt}.jpg`;
        const { error: upErr } = await supabase.storage.from('bp-files').upload(scanPath, buf, { contentType: String(b.scan_mime), upsert: true });
        if (upErr) { console.error('[anketa] upload:', upErr); res.status(500).json({ error: 'Не удалось загрузить скан' }); return; }
        upd.anketa_scan_path = scanPath;
      }
      const { error } = await supabase.from('crm_clients').update(upd).eq('id', req.params.id);
      if (error) { console.error('[anketa] update:', error); res.status(500).json({ error: 'Не удалось сохранить' }); return; }
      await supabase.from('crm_audit_log').insert({ entity_type: 'crm_client', entity_id: req.params.id, action: 'anketa_sign', actor: session!.display_name, details: { signed_at: signedAt } });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/clients/:id/anketa', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'clients.anketa', 'edit', session)) return;
    try {
      const { error } = await supabase.from('crm_clients').update({
        anketa_signed_at: null, anketa_signed_by: null, anketa_scan_path: null, updated_at: new Date().toISOString(),
      }).eq('id', req.params.id);
      if (error) { console.error('[anketa] clear:', error); res.status(500).json({ error: 'Не удалось снять отметку' }); return; }
      await supabase.from('crm_audit_log').insert({ entity_type: 'crm_client', entity_id: req.params.id, action: 'anketa_unsign', actor: session!.display_name });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Recalculate profile_complete for all clients ───────────────────────────
  r.post('/kviz/api/crm/clients/recalculate-profiles', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { data: adSrcs } = await supabase.from('crm_ad_sources').select('id,requires_referrer');
      const srcMap = new Map((adSrcs || []).map((s: Record<string,unknown>) => [s.id, s.requires_referrer]));
      const profQ = supabase.from('crm_clients').select('id,full_name,phone,birth_date,iin,id_issued_by,id_valid_until,ad_source_id,referrer_client_id').eq('is_deleted', false);
      const clients: Record<string,unknown>[] = [];
      { let pg = 0; while (true) { const { data: pd } = await profQ.range(pg*1000, pg*1000+999); if (!pd?.length) break; clients.push(...pd as Record<string,unknown>[]); if (pd.length < 1000) break; pg++; } }
      let updated = 0;
      for (const c of clients) {
        const ok = !!(c.full_name && c.phone && c.birth_date && c.iin && c.id_issued_by && c.id_valid_until && c.ad_source_id);
        const requiresRef = c.ad_source_id ? srcMap.get(c.ad_source_id) : false;
        const pc = ok && !(requiresRef && !c.referrer_client_id);
        await supabase.from('crm_clients').update({ profile_complete: pc }).eq('id', c.id);
        updated++;
      }
      res.json({ updated });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Users (for manager dropdown) ─────────────────────────────────────────────
  r.get('/kviz/api/crm/users', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('app_users').select('id,display_name,role').order('display_name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Dietitian users list (for dietitian selector) ────────────────────────────
  r.get('/kviz/api/crm/users/dietitians', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const currentId = String(req.query.current_id ?? '');
      const { data: pos } = await supabase.from('app_positions').select('id').eq('code', 'dietitian').maybeSingle();
      const posId = (pos as Record<string,unknown> | null)?.id as string | null;
      // Users who are dietitians by flag OR by dietitian position
      const { data: users } = posId
        ? await supabase.from('app_users').select('id,display_name').eq('is_active', true)
            .or(`is_dietitian.eq.true,position_id.eq.${posId}`).order('display_name')
        : await supabase.from('app_users').select('id,display_name').eq('is_active', true)
            .eq('is_dietitian', true).order('display_name');
      let result = (users ?? []).map(u => ({ ...u, is_active_dietitian: true })) as Record<string,unknown>[];
      // Include current assigned even if no longer a dietitian
      if (currentId && !result.find(u => u.id === currentId)) {
        const { data: cur } = await supabase.from('app_users').select('id,display_name').eq('id', currentId).maybeSingle();
        if (cur) result = [...result, { ...cur, is_active_dietitian: false } as Record<string,unknown>];
      }
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Cash shifts ───────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/shifts/current', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_cash_shifts')
        .select('*').eq('branch_id', branchId).eq('status', 'open').maybeSingle();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (data) {
        const today = todayUtc5();
        res.json({ ...data, is_past_day: (data as any).shift_date !== today, server_today: today });
        return;
      }
      // No open shift — return last closed shift info for reference on "shift closed" screen
      const { data: last } = await supabase.from('crm_cash_shifts')
        .select('counted_cash,number,closed_at')
        .eq('branch_id', branchId).eq('status', 'closed')
        .order('closed_at', { ascending: false }).limit(1).maybeSingle();
      res.json({ last_closed: last ?? null });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/shifts', idempotent('crm.shift_open'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    if (!canDo(session, 'kassa.shift_open_close', 'create') && !can(session, 'kassa.shift', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!requireKassaToken(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      // Default opening_cash = counted_cash of last closed shift
      let opening_cash = 0;
      const { data: lastShift } = await supabase.from('crm_cash_shifts')
        .select('counted_cash').eq('branch_id', branchId).eq('status', 'closed')
        .order('closed_at', { ascending: false }).limit(1).maybeSingle();
      if (lastShift) opening_cash = n0(lastShift.counted_cash);

      const overridden = b.opening_cash !== undefined && session.role === 'admin';
      if (overridden) opening_cash = n0(b.opening_cash);
      else if (b.opening_cash !== undefined && session.role !== 'admin') {
        res.status(403).json({ error: 'Изменять остаток на открытие может только администратор' }); return;
      }

      const { data, error } = await supabase.from('crm_cash_shifts').insert({
        branch_id: branchId, shift_date: todayUtc5(),
        opened_by: session.display_name, opened_at: new Date().toISOString(),
        opening_cash, opening_cash_overridden: overridden, status: 'open',
      }).select().single();
      if (error) {
        if (error.code === '23505') { res.status(409).json({ error: 'Смена уже открыта' }); return; }
        res.status(500).json({ error: error.message }); return;
      }
      if (overridden && b.override_reason) {
        await writeAudit('shift', data.id, `opening_cash_override: ${b.override_reason}`, session.display_name);
      }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Close-check (guard before closing) ───────────────────────────────────────

  async function getCloseCheckData(shiftId: string, session: Awaited<ReturnType<typeof getSessionWithPerms>>, branchId: string) {
    const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' });
    const today = fmt.format(new Date());
    const nowISO = new Date().toISOString();
    const [guardFlag, refundsRes, bookingsRes] = await Promise.all([
      supabase.from('crm_settings').select('value').eq('key', 'kassa.close_guard_enabled').maybeSingle(),
      supabase.from('crm_refund_requests').select('id,number,amount,approved_amount,calc_amount,reason,crm_clients(full_name)')
        .eq('branch_id', branchId).eq('status', 'approved'),
      supabase.from('crm_bookings').select('id,group_id,starts_at,client_id,device_type_code,crm_clients(full_name)')
        .eq('branch_id', branchId).eq('booking_date', today)
        .in('status', ['booked', 'confirmed'])
        .lte('starts_at', nowISO),
    ]);
    const enabled = guardFlag?.data?.value !== false && guardFlag?.data?.value !== 'false';
    const can_override = !!(session && canDo(session, 'kassa.shift_close_override', 'edit'));
    const refunds = (refundsRes.data ?? []).map((r: Record<string,unknown>) => ({
      id: r.id, number: r.number,
      client_name: (r.crm_clients as Record<string,unknown> | null)?.full_name ?? '—',
      amount: Number(r.approved_amount ?? r.calc_amount ?? r.amount ?? 0),
      reason: r.reason,
    }));
    const seenGroups = new Set<string>();
    const bookings = [];
    for (const b of ((bookingsRes.data ?? []) as Record<string,unknown>[])) {
      const gid = b.group_id as string;
      if (!seenGroups.has(gid)) {
        seenGroups.add(gid);
        bookings.push({ id: b.id as string, group_id: gid, starts_at: b.starts_at as string, client_id: b.client_id as string, client_name: (b.crm_clients as Record<string,unknown> | null)?.full_name ?? '—', device_type_code: b.device_type_code as string });
      }
    }
    return { enabled, can_override, refunds, bookings };
  }

  r.get('/kviz/api/crm/shifts/:id/close-check', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    if (!canDo(session, 'kassa.shift_open_close', 'create') && !can(session, 'kassa.shift', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    try {
      res.json(await getCloseCheckData(req.params.id, session, branchId));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/shifts/:id/close', idempotent('crm.shift_close'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    if (!canDo(session, 'kassa.shift_open_close', 'create') && !can(session, 'kassa.shift', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!requireKassaToken(req, res)) return;
    try {
      const { data: shift } = await supabase.from('crm_cash_shifts').select('*').eq('id', req.params.id).single();
      if (!shift) { res.status(404).json({ error: 'Смена не найдена' }); return; }
      if (shift.status !== 'open') { res.status(409).json({ error: 'Смена уже закрыта' }); return; }

      // Guard check
      const b = req.body as Record<string, unknown>;
      const checkResult = await getCloseCheckData(req.params.id, session, branchId);
      if (checkResult.enabled && (checkResult.refunds.length || checkResult.bookings.length)) {
        if (!b.force) { res.status(409).json({ error: 'Есть незавершённые дела', ...checkResult }); return; }
        if (!checkResult.can_override) { res.status(403).json({ error: 'Нет права закрыть смену без проверки' }); return; }
        await writeAudit('shift', req.params.id, `close_override: ${String(b.override_comment ?? '')}`, session.display_name);
      }

      // Get expected cash from RPC
      const { data: expected, error: expErr } = await supabase.rpc('crm_shift_expected_cash', { p_shift: req.params.id });
      if (expErr) { res.status(500).json({ error: 'Не удалось рассчитать ожидаемые наличные' }); return; }
      const expected_cash = n0(expected);

      if (b.counted_cash === undefined) { res.status(400).json({ error: 'Укажите фактическую сумму' }); return; }
      const counted_cash = n0(b.counted_cash);
      const difference = counted_cash - expected_cash;

      const { data, error } = await supabase.from('crm_cash_shifts').update({
        status: 'closed', closed_by: session.display_name, closed_at: new Date().toISOString(),
        expected_cash, counted_cash, difference,
        close_comment: b.comment ?? null,
      }).eq('id', req.params.id).eq('status', 'open').select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (!data) { res.status(409).json({ error: 'Смена уже закрыта' }); return; }
      await writeAudit('shift', req.params.id, 'close', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/shifts/:id/expected-cash', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.rpc('crm_shift_expected_cash', { p_shift: req.params.id });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ expected_cash: n0(data) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Cash movements ────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/shifts/:id/balance', async (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!requireKassaToken(req, res)) return;
    try {
      res.json(await shiftBalance(req.params.id));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/shifts/:id/movements', async (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    try {
      const shiftId = req.params.id;
      const [movRes, refundRes] = await Promise.all([
        supabase.from('crm_cash_movements').select('*').eq('shift_id', shiftId).order('created_at'),
        supabase.from('crm_refunds')
          .select('id,sale_id,created_by,created_at,crm_sales(client_id,crm_clients(full_name)),crm_refund_payments(amount,crm_payment_methods(kind))')
          .eq('shift_id', shiftId),
      ]);
      if (movRes.error) { res.status(500).json({ error: movRes.error.message }); return; }

      const movements = (movRes.data ?? []).map((m: Record<string, unknown>) => ({ ...m, source: 'movement' }));

      const refundRows: Record<string, unknown>[] = [];
      for (const r of (refundRes.data ?? []) as Array<Record<string, unknown>>) {
        const pays = (r.crm_refund_payments as Array<Record<string, unknown>>) ?? [];
        const cashAmt = pays.reduce((s: number, p: Record<string, unknown>) => {
          return s + ((p.crm_payment_methods as Record<string, unknown> | null)?.kind === 'cash' ? Number(p.amount) : 0);
        }, 0);
        if (cashAmt <= 0) continue;
        const sale = r.crm_sales as Record<string, unknown> | null;
        const client = sale?.crm_clients as Record<string, unknown> | null;
        refundRows.push({
          id: r.id, source: 'refund', type: 'out', amount: cashAmt,
          comment: `Возврат: ${String(client?.full_name ?? 'Клиент')}`,
          created_by: String(r.created_by ?? ''),
          created_at: r.created_at,
        });
      }

      type MovRow = Record<string, unknown>;
      const all = [...movements as MovRow[], ...refundRows].sort((a, b) => {
        const ta = String(a['created_at'] ?? '');
        const tb = String(b['created_at'] ?? '');
        return ta < tb ? -1 : ta > tb ? 1 : 0;
      });
      res.json(all);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/shifts/:id/movements', async (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    const session = getSession(req)!;
    if (session.role !== 'admin') {
      res.status(403).json({ error: 'Внесение и изъятие теперь через ПКО/РКО (Отчёты → Отдел финансов)' }); return;
    }
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.type || !['in', 'out'].includes(String(b.type))) {
        res.status(400).json({ error: '"type" должен быть "in" или "out"' }); return;
      }
      if (!b.amount || n0(b.amount) <= 0) { res.status(400).json({ error: 'Укажите сумму' }); return; }
      if (!b.comment || !String(b.comment).trim()) { res.status(400).json({ error: 'Комментарий обязателен' }); return; }
      await assertShiftForMoney(req.params.id, getActiveBranchId(session as any));

      const { data, error } = await supabase.from('crm_cash_movements').insert({
        shift_id: req.params.id,
        type: b.type, amount: n0(b.amount),
        comment: String(b.comment).trim(), created_by: session.display_name,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) {
      if (e instanceof ShiftError) { res.status(e.status).json(e.body); return; }
      res.status(500).json({ error: String(e) });
    }
  });

  // ── Sales ─────────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/shifts/:id/sales', async (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    try {
      let q = supabase.from('crm_sales')
        .select('id,number,client_id,cashier,manager,total,paid_amount,debt_amount,pay_mode,discount_kind,status,created_at,crm_sale_payments(payment_method_id,amount)')
        .eq('shift_id', req.params.id).order('created_at', { ascending: false });
      if (req.query.date_from) q = q.gte('created_at', req.query.date_from as string);
      if (req.query.date_to)   q = q.lte('created_at', req.query.date_to as string);
      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/shifts/:id/payments', async (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    try {
      const { data, error } = await supabase.from('crm_sale_payments')
        .select('id,sale_id,amount,kind,paid_at,created_by,crm_sales!inner(number,client_id,crm_clients(full_name))')
        .eq('shift_id', req.params.id)
        .in('kind', ['topup', 'installment'])
        .order('paid_at', { ascending: false });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/sales', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      let q = supabase.from('crm_sales')
        .select('id,number,client_id,cashier,manager,total,status,created_at,crm_sale_payments(payment_method_id,amount)')
        .eq('branch_id', branchId).order('created_at', { ascending: false }).limit(200);
      if (req.query.client_id) q = q.eq('client_id', req.query.client_id as string);
      // Non-admins only see their own shift (current open shift)
      if (session.role !== 'admin' && req.query.shift_id) q = q.eq('shift_id', req.query.shift_id as string);
      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/sales/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    try {
      const { data, error } = await supabase.from('crm_sales')
        .select('*,crm_sale_items(*),crm_sale_payments(*)')
        .eq('id', req.params.id).single();
      if (error) { res.status(404).json({ error: 'Продажа не найдена' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Checkout ──────────────────────────────────────────────────────────────────

  r.post('/kviz/api/crm/checkout', shiftCheckMW, idempotent('crm.checkout'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.sale', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    if (!requireKassaToken(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (b.discount_kind === 'admin') {
        if (!requirePerm(req, res, 'kassa.discounts', 'edit', session)) return;
      }
      const payMode = String(b.pay_mode ?? 'full');
      if (payMode === 'prepay' && !can(session, 'kassa.sale_prepay', 'edit')) {
        res.status(403).json({ error: 'Нет права на продажу с предоплатой' }); return;
      }
      if (payMode === 'installment' && !can(session, 'kassa.sale_installment', 'edit')) {
        res.status(403).json({ error: 'Нет права на продажу в рассрочку' }); return;
      }

      const rawItems = Array.isArray(b.items) ? b.items as Record<string, unknown>[] : [];
      const planIds    = rawItems.filter(it => it.item_type === 'plan').map(it => String(it.plan_id)).filter(Boolean);
      const productIds = rawItems.filter(it => it.item_type === 'product').map(it => String(it.product_id)).filter(Boolean);

      const [planRes, stockRes] = await Promise.all([
        planIds.length ? supabase.from('crm_plans').select('id,price,is_free_booking,kind,is_promo').in('id', planIds) : { data: [] as any[], error: null },
        productIds.length ? supabase.from('crm_products').select('id,name,retail_price').in('id', productIds).eq('branch_id', branchId) : { data: [] as any[], error: null },
      ]);
      const planPriceMap    = new Map((planRes.data || []).map((p: any) => [String(p.id), n0(p.price)]));
      const planFreeMap     = new Map((planRes.data || []).map((p: any) => [String(p.id), Boolean(p.is_free_booking)]));
      const planKindMap     = new Map((planRes.data || []).map((p: any) => [String(p.id), String(p.kind ?? 'abonement')]));
      const planIsPromoMap  = new Map((planRes.data || []).map((p: any) => [String(p.id), Boolean(p.is_promo)]));
      const productPriceMap = new Map((stockRes.data || []).map((p: any) => [String(p.id), n0(p.retail_price)]));
      const productNameMap  = new Map((stockRes.data || []).map((p: any) => [String(p.id), String(p.name ?? '')]));

      // Post-SQL-176: validate branch-active and apply branch price
      if (planIds.length && await checkSql176()) {
        const { data: pbRows } = await (supabase.from('crm_plan_branches') as any)
          .select('plan_id,price,is_active').eq('branch_id', branchId).in('plan_id', planIds);
        const pbMap = new Map(((pbRows ?? []) as any[]).map((pb: any) => [String(pb.plan_id), pb]));
        for (const pid of planIds) {
          const pb = pbMap.get(pid);
          if (!pb || !pb.is_active) {
            planPriceMap.delete(pid); // triggers "Абонемент недоступен для продажи" check below
          } else if (pb.price !== null && pb.price !== undefined) {
            planPriceMap.set(pid, n0(pb.price));
          }
        }
      }

      // Pre-check 0090 stock before RPC
      if (productIds.length) {
        try {
          type Row = Record<string, unknown>;
          const { data: whRows } = await supabase.from('sklad_warehouses')
            .select('id').eq('branch_id', branchId).eq('kind', 'sale').eq('is_deleted', false).order('sort');
          const whSale = (whRows as Row[] | null)?.[0]?.id ? String(((whRows as Row[])[0]).id) : null;
          if (whSale) {
            const stock0090 = await skladStockMap([whSale]);
            for (const it of rawItems.filter(it => it.item_type === 'product')) {
              const pid = String(it.product_id || '');
              const qty = Math.max(1, Math.round(n0(it.qty)));
              const available = stock0090.get(pid)?.get(whSale) ?? 0;
              if (available < qty) {
                const name = productNameMap.get(pid) || 'товар';
                res.status(400).json({ error: `Недостаточно на витрине: ${name}, есть ${available}` }); return;
              }
            }
          }
        } catch { /* sklad tables not ready — RPC will check */ }
      }

      const items: Record<string, unknown>[] = [];
      for (const it of rawItems) {
        const itemType = String(it.item_type || '');
        if (itemType === 'plan') {
          const pid = String(it.plan_id || '');
          if (!planPriceMap.has(pid)) { res.status(400).json({ error: 'Абонемент недоступен для продажи' }); return; }
          if (planPriceMap.get(pid) === 0 && !planFreeMap.get(pid)) {
            res.status(400).json({ error: 'Продажа абонемента за 0 ₸ запрещена. Если запись бесплатная — отметьте это в настройках абонемента.' }); return;
          }
          const startDate = it.start_mode === 'date' ? (it.start_date || null) : null;
          items.push({ type: 'plan', plan_id: pid, qty: 1, unit_price: planPriceMap.get(pid), start_date: startDate, plan_kind: planKindMap.get(pid), plan_is_promo: planIsPromoMap.get(pid) });
        } else if (itemType === 'product') {
          const pid = String(it.product_id || '');
          if (!productPriceMap.has(pid)) { res.status(400).json({ error: 'Товар недоступен для продажи' }); return; }
          items.push({ type: 'product', product_id: pid, qty: Math.max(1, Math.round(n0(it.qty))), unit_price: productPriceMap.get(pid) });
        } else if (itemType === 'deposit') {
          const amount = n0(it.price);
          if (amount <= 0) { res.status(400).json({ error: 'Укажите сумму пополнения депозита' }); return; }
          items.push({ type: 'deposit', qty: 1, unit_price: amount });
        }
      }

      // Server-side discount: populate item.discount before RPC so total matches payments
      if (b.discount_kind === 'promo' && b.promo_code_id) {
        const [promoRow, targetsRow, usagesRow, clientKindRow] = await Promise.all([
          supabase.from('crm_promo_codes').select('*').eq('id', String(b.promo_code_id)).maybeSingle(),
          supabase.from('crm_promo_targets').select('target_type,target_id').eq('promo_id', String(b.promo_code_id)),
          b.client_id
            ? supabase.from('crm_promo_usages').select('id', { count: 'exact', head: true }).eq('promo_id', String(b.promo_code_id)).eq('client_id', String(b.client_id))
            : Promise.resolve({ count: 0, error: null }),
          b.client_id
            ? (supabase as any).rpc('crm_client_kind', { p_client_id: String(b.client_id) }).catch(() => ({ data: null }))
            : Promise.resolve({ data: null }),
        ]);
        const promo = promoRow.data as Record<string,unknown> | null;
        if (!promo) { res.status(400).json({ error: 'Промокод не найден' }); return; }
        const promoItems = items.map(it => ({
          type: it.type as 'plan' | 'product' | 'deposit',
          plan_id: it.plan_id as string | undefined,
          product_id: it.product_id as string | undefined,
          plan_kind: it.plan_kind as string | undefined,
          plan_is_promo: it.plan_is_promo as boolean | undefined,
          unit_price: Number(it.unit_price),
          qty: Number(it.qty ?? 1),
        }));
        const promoResult = applyPromoCode({
          promo: promo as any,
          targets: (targetsRow.data || []) as any[],
          usagesCount: usagesRow.count ?? 0,
          items: promoItems,
          clientId: b.client_id ? String(b.client_id) : null,
          clientKind: clientKindRow.data as any ?? null,
          branchId,
        });
        if (promoResult.error) {
          res.status(400).json({ error: promoResult.error }); return;
        }
        // Apply discounts from promoCode.ts result
        promoResult.discounts.forEach((disc, i) => { if (disc > 0) items[i].discount = disc; });
      } else if (b.discount_kind === 'admin' && b.admin_discount_type && Number(b.admin_discount_value) > 0) {
        const discountable = items.filter(it => it.type !== 'deposit');
        applyDiscountToItems(discountable, String(b.admin_discount_type), Number(b.admin_discount_value));
      }

      const rawPays = Array.isArray(b.payments) ? b.payments as Record<string, unknown>[] : [];
      const payments = rawPays
        .filter(p => p.method_id && Number(p.amount) > 0)
        .map(p => ({ method_id: Number(p.method_id), amount: Number(p.amount) }));

      // Bonus pay_max_percent validation (SQL-228 graceful: skip if table absent)
      const bonusPaid = payments.filter(p => String(p.method_id) !== '0').reduce((s, p) => {
        return s; // placeholder — real check below uses method kind
      }, 0);
      {
        const bonusMethods = await (supabase as any).from('crm_payment_methods').select('id').eq('kind', 'bonus').eq('is_active', true);
        const bonusIds = new Set(((bonusMethods.data ?? []) as any[]).map((m: any) => Number(m.id)));
        const bonusTotal = payments.filter(p => bonusIds.has(p.method_id)).reduce((s, p) => s + p.amount, 0);
        if (bonusTotal > 0) {
          const { data: bs, error: bsErr } = await (supabase as any).from('crm_bonus_settings')
            .select('pay_max_percent,is_enabled').eq('branch_id', branchId).maybeSingle();
          if (!bsErr && bs?.is_enabled) {
            const totalAfterDisc = items.reduce((s: number, it: any) => s + (Number(it.price) * Number(it.qty)), 0);
            const allowed = Math.floor(totalAfterDisc * Number(bs.pay_max_percent) / 100);
            if (bonusTotal > allowed) {
              res.status(409).json({ code: 'BONUS_LIMIT', allowed, error: `Максимально можно оплатить бонусами: ${allowed.toLocaleString('ru-KZ')} ₸` });
              return;
            }
          }
        }
      }

      // For prepay/installment: load min_first from settings if not provided
      let prepayMin: number | undefined;
      if (payMode === 'prepay') {
        const { data: minRow } = await supabase.from('crm_settings').select('value').eq('key', 'kassa.prepay_min_first').maybeSingle();
        prepayMin = minRow ? Number((minRow as Record<string,unknown>).value ?? 5000) : 5000;
      }

      const payload: Record<string, unknown> = {
        shift_id:             b.shift_id,
        client_id:            b.client_id ?? null,
        cashier:              session.display_name,
        manager:              b.manager ?? null,
        comment:              b.comment ?? null,
        discount_kind:        b.discount_kind ?? 'none',
        promo_code_id:        b.promo_code_id ?? null,
        admin_discount_type:  b.admin_discount_type ?? null,
        admin_discount_value: b.admin_discount_value ?? null,
        items,
        payments,
        pay_mode:             payMode,
      };
      if (payMode === 'prepay' && prepayMin !== undefined) payload.prepay_min = prepayMin;
      if (payMode === 'installment') {
        payload.installment_months = b.installment_months ? Number(b.installment_months) : 3;
        payload.installment_day    = b.installment_day    ? Number(b.installment_day)    : 1;
      }

      const { data, error } = await supabase.rpc('crm_checkout', { p: payload });
      if (error) {
        console.error('[checkout] rpc error:', error.message, JSON.stringify(payload));
        res.status(400).json({ error: translateRpcError(error.message) }); return;
      }
      const result = data as { sale_id: string; number: number; total: number };
      await writeAudit('sale', result.sale_id, 'checkout', session.display_name);

      // Ensure sale.branch_id matches shift (RPC defaults to FIRST_BRANCH_ID)
      supabase.from('crm_sales').update({ branch_id: branchId }).eq('id', result.sale_id).neq('branch_id', branchId).then(() => {});

      // Fill price/sale_id/sold_by in resulting crm_client_plans
      const planItem = items.find(it => it.type === 'plan');
      if (planItem && payload.client_id) {
        const { data: saleItems } = await supabase.from('crm_sale_items')
          .select('plan_id,unit_price').eq('sale_id', result.sale_id).eq('item_type', 'plan');
        for (const si of (saleItems ?? []) as Record<string,unknown>[]) {
          if (!si.plan_id || !si.unit_price) continue;
          await supabase.from('crm_client_plans')
            .update({ price: Number(si.unit_price), sale_id: result.sale_id, sold_by: session.display_name })
            .eq('client_id', payload.client_id as string)
            .eq('plan_id', si.plan_id as string)
            .is('price', null);
        }
      }

      if (payload.client_id) {
        runAutomation({ clientIds: [payload.client_id as string] }).catch(console.error);
        refreshMainPlan(payload.client_id as string, session.display_name).catch(() => {});
        refreshLabelCacheForClient(payload.client_id as string, branchId).catch(() => {});
      }
      bonusSyncFire(result.sale_id, session.display_name);
      res.json(result);
    } catch (e) {
      console.error('[checkout] unexpected:', e);
      res.status(500).json({ error: GENERIC_CRM_ERROR });
    }
  });

  // ── Доплата / платёж по рассрочке ─────────────────────────────────────────────

  r.post('/kviz/api/crm/sale-pay', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.sale_topup', 'edit', session)) return;
    if (!requireKassaToken(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const branchId = getActiveBranchId(session);
      await assertShiftForMoney(typeof b.shift_id === 'string' ? b.shift_id : null, branchId);
      const rawPays = Array.isArray(b.payments) ? b.payments as Record<string, unknown>[] : [];
      const payments = rawPays.filter(p => p.method_id && Number(p.amount) > 0)
        .map(p => ({ method_id: Number(p.method_id), amount: Number(p.amount) }));
      const payload = { shift_id: b.shift_id, sale_id: b.sale_id, cashier: session.display_name, payments };
      const { data, error } = await supabase.rpc('crm_sale_pay', { p: payload });
      if (error) {
        console.error('[sale-pay] rpc error:', error.message);
        res.status(400).json({ error: translateRpcError(error.message) }); return;
      }
      await writeAudit('sale', String(b.sale_id), 'topup', session.display_name);
      if (b.client_id) runAutomation({ clientIds: [String(b.client_id)] }).catch(console.error);
      bonusSyncFire(String(b.sale_id), session.display_name);
      res.json(data);
    } catch (e) {
      if (e instanceof ShiftError) { res.status(e.status).json(e.body); return; }
      res.status(500).json({ error: GENERIC_CRM_ERROR });
    }
  });

  // ── Рассрочки: список ─────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/installments', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.installments', 'view', session)) return;
    try {
      const settings = parseReportSettings(req.query.s as string | undefined, 'installments');
      if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
      const resolved = await resolveBranches(session, 'installments', settings);
      if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
      if (Array.isArray(resolved.branches) && resolved.branches.length === 0) { res.json([]); return; }
      const { from, to, status, client_id } = req.query as Record<string, string>;
      const p = settings.period ?? {};
      const dateFrom = from || p.from;
      const dateTo   = to   || p.to;
      const data = await fetchAll((off, lim) => {
        let q = supabase.from('crm_installments')
          .select('*,crm_sales!inner(branch_id,number,cashier,client_id,crm_clients(full_name,phone))')
          .order('due_date', { ascending: true })
          .range(off, off + lim - 1);
        if (resolved.branches !== 'all') q = (q as any).in('crm_sales.branch_id', resolved.branches);
        if (dateFrom) q = q.gte('due_date', dateFrom) as typeof q;
        if (dateTo)   q = q.lte('due_date', dateTo) as typeof q;
        if (status)   q = q.eq('status', status) as typeof q;
        if (client_id) q = (q as any).eq('crm_sales.client_id', client_id);
        return q;
      });
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Предоплаты: продажи с долгом ──────────────────────────────────────────────

  r.get('/kviz/api/crm/sales/with-debt', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.prepayments', 'view', session)) return;
    try {
      const settings = parseReportSettings(req.query.s as string | undefined, 'prepayments');
      if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
      const resolved = await resolveBranches(session, 'prepayments', settings);
      if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
      if (Array.isArray(resolved.branches) && resolved.branches.length === 0) { res.json([]); return; }
      const { from, to, client_id } = req.query as Record<string, string>;
      const p = settings.period ?? {};
      const dateFrom = from || p.from;
      const dateTo   = to   || p.to;
      const data = await fetchAll((off, lim) => {
        let q = supabase.from('crm_sales')
          .select('id,branch_id,number,total,paid_amount,debt_amount,pay_mode,cashier,manager,created_at,client_id,crm_clients(full_name,phone),crm_sale_payments(payment_method_id,amount,kind,paid_at)')
          .gt('debt_amount', 0)
          .order('created_at', { ascending: false })
          .range(off, off + lim - 1);
        if (resolved.branches !== 'all') q = q.in('branch_id', resolved.branches as string[]) as typeof q;
        if (dateFrom) q = q.gte('created_at', dateFrom) as typeof q;
        if (dateTo)   q = q.lte('created_at', dateTo + 'T23:59:59') as typeof q;
        if (client_id) q = q.eq('client_id', client_id) as typeof q;
        return q;
      });
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Refund ────────────────────────────────────────────────────────────────────

  r.post('/kviz/api/crm/refund', shiftCheckMW, idempotent('crm.refund'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.refunds', 'edit', session)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const openShift = await assertShiftForMoney(null, branchId);

      const rawItems = Array.isArray(b.items) ? b.items as Record<string, unknown>[] : [];
      const rawPays  = Array.isArray(b.payments) ? b.payments as Record<string, unknown>[] : [];

      const items = rawItems.map(it => ({
        sale_item_id: it.sale_item_id,
        qty:          Number(it.qty),
        amount:       Number(it.amount),
      }));

      const saleIdStr = typeof b.sale_id === 'string' ? b.sale_id : String(b.sale_id ?? '');
      const totalRefund = rawItems.reduce((s, it) => s + Number(it.amount), 0);
      const available = await getRefundAvailable(saleIdStr);
      let payments: { method_id: number; amount: number }[];
      if (!rawPays.length) {
        // Auto-split proportionally to available remainder
        payments = splitRefundProportional(available, totalRefund);
      } else {
        payments = rawPays.filter(p => p.method_id && Number(p.amount) > 0)
          .map(p => ({ method_id: Number(p.method_id), amount: Number(p.amount) }));
        const methodErr = validateRefundPayments(available, payments);
        if (methodErr) { res.status(409).json({ code: 'REFUND_METHOD', error: methodErr }); return; }
      }

      const payload: Record<string, unknown> = {
        sale_id:    b.sale_id,
        shift_id:   openShift.id,
        reason:     b.reason ?? null,
        created_by: session.display_name,
        items,
        payments,
      };

      // Check cash-negative: sum cash portion of this refund vs cash in shift
      const allowNegative = b.allow_negative === true;
      if (!allowNegative) {
        const { data: cashMethods } = await supabase.from('crm_payment_methods').select('id').eq('kind', 'cash');
        const cashMethodIds = new Set((cashMethods ?? []).map((m: Record<string, unknown>) => Number(m.id)));
        const cashRefundAmt = payments.filter(p => cashMethodIds.has(p.method_id)).reduce((s, p) => s + p.amount, 0);
        if (cashRefundAmt > 0) {
          const have = await cashInShift(openShift.id);
          if (cashRefundAmt > have) {
            const hasNegPerm = canDo(session, 'kassa.refund_minus', 'create') || can(session, 'kassa.refund_negative', 'edit');
            if (!hasNegPerm) {
              res.status(409).json({ code: 'CASH_NEGATIVE', have, need: cashRefundAmt,
                error: `В кассе ${have.toLocaleString('ru-KZ')} ₸, возврат наличными ${cashRefundAmt.toLocaleString('ru-KZ')} ₸. Нужно разрешение на возврат в минус` });
              return;
            }
          }
        }
      }

      const { data, error } = await supabase.rpc('crm_refund', { p: payload });
      if (error) {
        console.error('[refund] rpc error:', error.message, JSON.stringify(payload));
        res.status(400).json({ error: translateRpcError(error.message) }); return;
      }
      const result = data as { refund_id: string; amount: number };
      await writeAudit('refund', result.refund_id, 'refund', session.display_name);
      // Ensure refund.branch_id matches shift
      supabase.from('crm_refunds').update({ branch_id: branchId }).eq('id', result.refund_id).neq('branch_id', branchId).then(() => {});
      if (b.sale_id) bonusSyncFire(String(b.sale_id), session.display_name);
      if (b.sale_id) {
        supabase.from('crm_sales').select('client_id').eq('id', b.sale_id).maybeSingle().then(r => {
          const cid = (r.data as Record<string,unknown> | null)?.client_id as string | null;
          if (cid) {
            runAutomation({ clientIds: [cid] }).catch(console.error);
            refreshMainPlan(cid, session.display_name).catch(() => {});
            refreshLabelCacheForClient(cid, branchId).catch(() => {});
          }
        }, () => {});
      }
      res.json(result);
    } catch (e) {
      if (e instanceof ShiftError) { res.status(e.status).json(e.body); return; }
      console.error('[refund] unexpected:', e);
      res.status(500).json({ error: GENERIC_CRM_ERROR });
    }
  });

  // ── Client balance & plans ────────────────────────────────────────────────────

  r.get('/kviz/api/crm/clients/:id/balance', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const [balRes, debtRes] = await Promise.all([
        supabase.from('crm_client_balances').select('deposit,bonus').eq('client_id', req.params.id).maybeSingle(),
        supabase.from('crm_sales').select('debt_amount').eq('client_id', req.params.id).gt('debt_amount', 0),
      ]);
      if (balRes.error) { res.status(500).json({ error: balRes.error.message }); return; }
      const bal = balRes.data ?? { deposit: 0, bonus: 0 };
      const debt = (debtRes.data ?? []).reduce((s: number, r: { debt_amount: number }) => s + Number(r.debt_amount), 0);
      res.json({ ...bal, debt });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /clients/:id/card — fast parallel load of client + balance + plans (read-only) + lead + tags
  r.get('/kviz/api/crm/clients/:id/card', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const clientId = req.params.id;
    try {
      const today = todayUtc5();

      const [clientRes, balanceRes, plansRes, leadRes, tagsRes] = await Promise.all([
        supabase.from('crm_clients').select('*').eq('id', clientId).single(),
        supabase.from('crm_client_balances').select('deposit,bonus').eq('client_id', clientId).maybeSingle(),
        supabase.from('crm_client_plans')
          .select('id,plan_id,source,name,status,planned_start_date,auto_activate_on,valid_until,extra_until,activated_at,purchased_at,freeze_days_used,sessions_total,sessions_left,needs_split,allowed_weekdays,time_from,time_to,price,sale_id,sold_by,paused_by_main,paused_at,paused_days_total,frozen_until,crm_client_plan_items(*)')
          .eq('client_id', clientId).order('purchased_at', { ascending: false }),
        // lead: by client_id first, then phone fallback done below
        supabase.from('crm_leads').select('id,funnel_id,stage_id')
          .eq('branch_id', branchId).eq('client_id', clientId).eq('is_archived', false)
          .order('updated_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('crm_client_tags').select('tag_id,crm_tags(id,name,color)').eq('client_id', clientId),
      ]);

      if (clientRes.error) { res.status(404).json({ error: 'Клиент не найден' }); return; }
      const client = clientRes.data as Record<string, unknown>;
      if (client.iin && !can(session, 'clients.documents', 'view'))
        client.iin = (client.iin as string).slice(0, 6) + '******';

      // compute plan states in-memory (no writes)
      const { data: clientRow2 } = await supabase.from('crm_clients').select('main_client_plan_id').eq('id', clientId).maybeSingle();
      const mainPlanId = (clientRow2 as Record<string,unknown> | null)?.main_client_plan_id as string | null;
      const cps = plansRes.data || [];

      const planIds = [...new Set(cps.map((cp: Record<string,unknown>) => cp.plan_id as string).filter(Boolean))];
      const planDicts = await getOrLoad(`crm_plans_dict_${planIds.sort().join(',')}`, () =>
        planIds.length
          ? supabase.from('crm_plans').select('id,name,kind,freeze_days,extra_days').in('id', planIds).then(r => r.data ?? []) as Promise<Record<string,unknown>[]>
          : Promise.resolve([] as Record<string,unknown>[])
      );
      const planMap = new Map((planDicts as Record<string,unknown>[]).map(p => [p.id, p]));

      const computedPlans = cps.map((cp: Record<string,unknown>) => {
        let status = cp.status as string;
        if (status === 'not_activated') {
          const shouldActivate = (cp.planned_start_date && (cp.planned_start_date as string) <= today)
            || (cp.auto_activate_on && (cp.auto_activate_on as string) <= today);
          const mainIsActive = mainPlanId && mainPlanId !== cp.id
            && cps.some((c: Record<string,unknown>) => c.id === mainPlanId && (c.status === 'active' || c.status === 'not_activated'));
          if (shouldActivate && !mainIsActive) status = 'active';
        } else if (status === 'active') {
          const deadline = (cp.extra_until || cp.valid_until) as string | null;
          if (!cp.paused_by_main && deadline && today > deadline) status = 'expired';
        }
        return { ...cp, status, plan: cp.plan_id ? (planMap.get(cp.plan_id as string) ?? null) : null };
      });

      const ld = leadRes.data as Record<string,unknown> | null;
      let lead: Record<string,unknown> | null = ld ? { lead_id: ld.id, id: ld.id, funnel_id: ld.funnel_id, stage_id: ld.stage_id } : null;
      if (!lead) {
        const phone = (client as Record<string,unknown>).phone as string | undefined;
        if (phone) {
          const { data: lead2 } = await supabase.from('crm_leads').select('id,funnel_id,stage_id')
            .eq('branch_id', branchId).eq('phone', phone).eq('is_archived', false)
            .order('updated_at', { ascending: false }).limit(1).maybeSingle();
          if (lead2) lead = { lead_id: (lead2 as Record<string,unknown>).id, ...(lead2 as Record<string,unknown>) };
        }
      }

      res.json({
        client,
        balance: balanceRes.data ?? { deposit: 0, bonus: 0 },
        plans: computedPlans,
        lead,
        tags: (tagsRes.data ?? []).map((t: Record<string,unknown>) => t.crm_tags),
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id/plans', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      // Trigger lifecycle update for this client's plans
      const today = todayUtc5();
      const { data: cps } = await supabase.from('crm_client_plans')
        .select('id,plan_id,source,name,status,planned_start_date,auto_activate_on,valid_until,extra_until,activated_at,purchased_at,freeze_days_used,sessions_total,sessions_left,needs_split,allowed_weekdays,time_from,time_to,price,sale_id,sold_by,paused_by_main,paused_at,paused_days_total,frozen_until,crm_client_plan_items(*)')
        .eq('client_id', req.params.id).order('purchased_at', { ascending: false });

      // Need the client's main_client_plan_id to avoid activating secondary when main is alive
      const { data: clientRow } = await supabase.from('crm_clients').select('main_client_plan_id').eq('id', req.params.id).maybeSingle();
      const mainPlanId = (clientRow as Record<string, unknown> | null)?.main_client_plan_id as string | null;

      for (const cp of cps || []) {
        if (cp.status === 'not_activated') {
          const shouldActivate = (cp.planned_start_date && cp.planned_start_date <= today)
            || (cp.auto_activate_on && cp.auto_activate_on <= today);
          if (shouldActivate && cp.plan_id) {
            // Skip activation if there's a live main plan that isn't this plan
            const mainIsActive = mainPlanId && mainPlanId !== cp.id
              && (cps || []).some(c => c.id === mainPlanId && (c.status === 'active' || c.status === 'not_activated'));
            if (mainIsActive) continue;
            const startDate = cp.planned_start_date || today;
            const { data: plan } = await supabase.from('crm_plans')
              .select('validity_days,extra_days').eq('id', cp.plan_id).single();
            if (plan) {
              const validUntil = plan.validity_days ? addDays(startDate, plan.validity_days - 1) : null;
              const extraUntil = validUntil && plan.extra_days ? addDays(validUntil, plan.extra_days) : null;
              await supabase.from('crm_client_plans').update({
                status: 'active', activated_at: startDate, valid_until: validUntil, extra_until: extraUntil,
              }).eq('id', cp.id);
              cp.status = 'active'; cp.activated_at = startDate; cp.valid_until = validUntil; cp.extra_until = extraUntil;
            }
          }
        } else if (cp.status === 'active') {
          const deadline = cp.extra_until || cp.valid_until;
          // Don't expire plans paused by main — their deadline is extended daily
          if (!cp.paused_by_main && deadline && today > deadline) {
            await supabase.from('crm_client_plans').update({ status: 'expired' }).eq('id', cp.id);
            cp.status = 'expired';
          }
        }
      }

      // Join with plan names (only for plans with plan_id)
      const planIds = [...new Set((cps || []).map(cp => cp.plan_id).filter(Boolean))];
      const { data: plans } = planIds.length
        ? await supabase.from('crm_plans').select('id,name,kind,freeze_days,extra_days').in('id', planIds)
        : { data: [] };
      const planMap = new Map((plans || []).map((p: Record<string,unknown>) => [p.id, p]));

      res.json((cps || []).map(cp => ({ ...cp, plan: cp.plan_id ? (planMap.get(cp.plan_id) ?? null) : null })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id/visits', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const clientId = req.params.id;
      const limit = Math.min(Number(req.query.limit ?? 30), 100);
      const offset = Number(req.query.offset ?? 0);
      const status = req.query.status as string | undefined;

      const ATTENDED = ['attended'];
      const NO_SHOW  = ['no_show'];
      const CANCELLED = ['cancelled', 'late_cancel'];

      // Build status filter sets
      const bkStatuses =
        status === 'attended'  ? ATTENDED :
        status === 'no_show'   ? NO_SHOW :
        status === 'cancelled' ? CANCELLED :
        ['attended', 'no_show', 'cancelled', 'late_cancel'];

      const vhStatuses =
        status === 'attended'  ? ['attended'] :
        status === 'no_show'   ? ['no_show'] :
        status === 'cancelled' ? [] :
        ['attended', 'no_show'];

      const [bkRes, vhRes] = await Promise.all([
        supabase.from('crm_bookings')
          .select('id,booking_date,starts_at,status,device_type_code,fitbase_reg_id')
          .eq('client_id', clientId).in('status', bkStatuses)
          .order('booking_date', { ascending: false }).order('starts_at', { ascending: false }),
        vhStatuses.length
          ? supabase.from('crm_visit_history')
              .select('id,visit_at,status,training_name,fitbase_reg_id')
              .eq('client_id', clientId).in('status', vhStatuses)
              .order('visit_at', { ascending: false })
          : Promise.resolve({ data: [], error: null }),
      ]);

      if (bkRes.error) console.error('[visits] bookings error', clientId, bkRes.error.message);
      if ((vhRes as { error: { message: string } | null }).error) console.error('[visits] visit_history error', clientId, (vhRes as { error: { message: string } }).error.message);

      const bkData = (bkRes.data ?? []) as Record<string,unknown>[];
      const vhData = (((vhRes as { data: Record<string,unknown>[] | null }).data) ?? []);
      // Suppress history rows already represented by a booking (avoid duplicate display)
      const bkRegIds = new Set(bkData.map(r => r.fitbase_reg_id as number | null).filter((id): id is number => id != null));

      const bkRows = bkData.map(r => ({
        id: r.id as string, source: 'crm' as const,
        date: r.booking_date as string, time: r.starts_at ? (r.starts_at as string).slice(11, 16) : null,
        status: r.status as string,
        label: r.device_type_code as string | null,
      }));
      const vhRows = vhData
        .filter(r => { const rid = r.fitbase_reg_id as number | null; return rid == null || !bkRegIds.has(rid); })
        .map(r => ({
          id: r.id as string, source: 'fitbase' as const,
          date: (r.visit_at as string).slice(0, 10), time: (r.visit_at as string).slice(11, 16) || null,
          status: r.status as string,
          label: r.training_name as string | null,
        }));

      // Merge & sort by date+time desc
      const all = [...bkRows, ...vhRows].sort((a, b) => {
        const da = `${a.date}${a.time ?? '00:00'}`;
        const db = `${b.date}${b.time ?? '00:00'}`;
        return da < db ? 1 : da > db ? -1 : 0;
      });

      res.json({ items: all.slice(offset, offset + limit), total: all.length });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Bookings tab (full history incl. future, with group linkage) ─────────────

  // GET /clients/:id/lead — most recent active lead for this client
  r.get('/kviz/api/crm/clients/:id/lead', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      // Primary: by client_id column
      const { data: lead1 } = await supabase.from('crm_leads')
        .select('id,funnel_id,stage_id')
        .eq('branch_id', branchId).eq('client_id', req.params.id).eq('is_archived', false)
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
      if (lead1) {
        const l = lead1 as Record<string, unknown>;
        res.json({ lead_id: l.id, funnel_id: l.funnel_id, stage_id: l.stage_id });
        return;
      }
      // Fallback: by phone
      const { data: client } = await supabase.from('crm_clients')
        .select('phone').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
      if (!client || !(client as Record<string, unknown>).phone) { res.json(null); return; }
      const phone = (client as Record<string, unknown>).phone as string;
      const { data: lead2 } = await supabase.from('crm_leads')
        .select('id,funnel_id,stage_id')
        .eq('branch_id', branchId).eq('phone', phone).eq('is_archived', false)
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
      if (lead2) {
        const l = lead2 as Record<string, unknown>;
        res.json({ lead_id: l.id, funnel_id: l.funnel_id, stage_id: l.stage_id });
      } else { res.json(null); }
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id/bookings', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const clientId = req.params.id;
      const filter = req.query.filter as string | undefined; // all|future|attended|no_show|cancelled
      const page = Math.max(1, Number(req.query.page ?? 1));
      const PAGE_SIZE = 50;

      const todayUTC5 = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' }).format(new Date());

      // visit_history statuses to include
      const vhStatuses: string[] =
        filter === 'attended' ? ['attended'] :
        filter === 'no_show'  ? ['no_show'] :
        filter === 'future' || filter === 'cancelled' ? [] :
        ['attended', 'no_show'];

      let bkQ = supabase.from('crm_bookings')
        .select('id,booking_date,starts_at,status,kind,device_type_code,phase,group_id,client_plan_id,session_burned,fitbase_reg_id')
        .eq('client_id', clientId).eq('branch_id', branchId);

      if (filter === 'future') {
        bkQ = bkQ.in('status', ['booked', 'confirmed']).gte('booking_date', todayUTC5);
      } else if (filter === 'attended') {
        bkQ = bkQ.eq('status', 'attended');
      } else if (filter === 'no_show') {
        bkQ = bkQ.in('status', ['no_show', 'late_cancel']);
      } else if (filter === 'cancelled') {
        bkQ = bkQ.eq('status', 'cancelled');
      }

      const [bkRes, vhRes] = await Promise.all([
        bkQ.order('booking_date', { ascending: false }).order('starts_at', { ascending: false }).limit(500),
        vhStatuses.length
          ? supabase.from('crm_visit_history')
              .select('id,visit_at,status,training_name,fitbase_reg_id')
              .eq('client_id', clientId).in('status', vhStatuses)
              .order('visit_at', { ascending: false }).limit(300)
          : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      ]);

      if (bkRes.error) { console.error('[client-bookings]', clientId, bkRes.error.message); res.status(500).json({ error: 'Ошибка загрузки записей' }); return; }

      // Collect plan names
      const planIds = [...new Set((bkRes.data ?? []).map((b: Record<string,unknown>) => b.client_plan_id as string).filter(Boolean))];
      const planNames = new Map<string, string>();
      if (planIds.length) {
        const { data: plans } = await supabase.from('crm_client_plans')
          .select('id,plan_id,crm_plans(name)').in('id', planIds);
        for (const p of (plans ?? []) as Record<string,unknown>[]) {
          const name = (p.crm_plans as Record<string,unknown> | null)?.name as string ?? '';
          planNames.set(p.id as string, name);
        }
      }

      // Build set of fitbase_reg_ids present in bookings to suppress duplicate history rows
      const bkRegIds = new Set(
        (bkRes.data ?? []).map((b: Record<string,unknown>) => b.fitbase_reg_id as number | null).filter((id): id is number => id != null)
      );

      const bkRows = (bkRes.data ?? []).map((b: Record<string,unknown>) => {
        const starts = b.starts_at as string;
        const timeStr = starts ? starts.slice(11, 16) : null;
        const isBurned = !['booked','confirmed','attended'].includes(b.status as string) && b.session_burned !== true;
        return {
          id: b.id as string, booking_date: b.booking_date as string, time: timeStr,
          status: b.status as string, kind: b.kind as string, device_type_code: b.device_type_code as string | null,
          phase: b.phase as string | null, group_id: b.group_id as string | null,
          client_plan_id: b.client_plan_id as string | null,
          plan_name: b.client_plan_id ? (planNames.get(b.client_plan_id as string) ?? '') : null,
          is_burned: isBurned,
        };
      });

      const vhData = ((vhRes as { data: Record<string, unknown>[] | null }).data) ?? [];
      const vhRows = vhData
        .filter((h: Record<string,unknown>) => { const rid = h.fitbase_reg_id as number | null; return rid == null || !bkRegIds.has(rid); })
        .map((h: Record<string,unknown>) => ({
          id: `vh:${h.id as string}`, booking_date: (h.visit_at as string).slice(0, 10),
          time: (h.visit_at as string).slice(11, 16) || null,
          status: h.status as string, kind: 'fitbase', device_type_code: null,
          phase: null, group_id: null, client_plan_id: null,
          plan_name: (h.training_name as string | null) ?? null,
          is_burned: false,
        }));

      const all = [...bkRows, ...vhRows].sort((a, b) => {
        const da = `${a.booking_date}${a.time ?? '00:00'}`;
        const db = `${b.booking_date}${b.time ?? '00:00'}`;
        return da < db ? 1 : da > db ? -1 : 0;
      });

      const total = all.length;
      const items = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      res.json({ items, total, page, page_size: PAGE_SIZE });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Plan detail (sale + visits merged + freeze history) ───────────────────────

  r.get('/kviz/api/crm/client-plans/:id/detail', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const planId = req.params.id;

      const { data: cp } = await supabase.from('crm_client_plans')
        .select('id,client_id,sale_id,fitbase_contract_id').eq('id', planId).single();
      if (!cp) { res.status(404).json({ error: 'Абонемент не найден' }); return; }

      const cpR = cp as Record<string,unknown>;
      const saleId = cpR.sale_id as string | null;
      const contractId = cpR.fitbase_contract_id as number | null;
      const clientId = cpR.client_id as string;

      const [saleRes, itemsCntRes, paysRes, bookingsRes, historyRes, auditRes] = await Promise.all([
        saleId
          ? supabase.from('crm_sales').select('number,total,cashier,created_at').eq('id', saleId).single()
          : Promise.resolve({ data: null }),
        saleId
          ? supabase.from('crm_sale_items').select('id', { count: 'exact', head: true }).eq('sale_id', saleId)
          : Promise.resolve({ count: 0, data: null }),
        saleId
          ? supabase.from('crm_sale_payments').select('amount,payment_method_id').eq('sale_id', saleId)
          : Promise.resolve({ data: [] }),
        supabase.from('crm_bookings')
          .select('id,booking_date,starts_at,status,device_type_code')
          .eq('client_plan_id', planId)
          .in('status', ['attended', 'no_show', 'cancelled', 'late_cancel'])
          .order('booking_date', { ascending: false }).order('starts_at', { ascending: false })
          .limit(300),
        contractId
          ? supabase.from('crm_visit_history')
              .select('id,visit_at,status,training_name')
              .eq('fitbase_contract_id', contractId)
              .order('visit_at', { ascending: false }).limit(300)
          : Promise.resolve({ data: [] }),
        supabase.from('crm_audit_log')
          .select('id,action,actor,created_at')
          .eq('entity_type', 'client_plan').eq('entity_id', planId)
          .order('created_at', { ascending: false }).limit(100),
      ]);

      // Build sale object
      let sale = null;
      if (saleRes.data) {
        const s = saleRes.data as Record<string,unknown>;
        const pays = (paysRes.data ?? []) as Record<string,unknown>[];
        const pmIds = [...new Set(pays.map(p => p.payment_method_id as string).filter(Boolean))];
        let pmMap = new Map<string,{name:string,kind:string}>();
        if (pmIds.length) {
          const { data: pmRows } = await supabase.from('crm_payment_methods').select('id,name,kind').in('id', pmIds);
          for (const pm of pmRows ?? []) {
            const m = pm as Record<string,unknown>;
            pmMap.set(m.id as string, { name: m.name as string, kind: m.kind as string });
          }
        }
        sale = {
          number: s.number, created_at: s.created_at, cashier: s.cashier, total: s.total,
          items_count: (itemsCntRes as Record<string,unknown>).count ?? 0,
          payments: pays.map(p => {
            const pm = pmMap.get(p.payment_method_id as string);
            return { amount: p.amount, name: pm?.name ?? '', kind: pm?.kind ?? '' };
          }),
        };
      }

      // Merge visits
      const bkRows = ((bookingsRes.data ?? []) as Record<string,unknown>[]).map(b => ({
        id: `b:${b.id}`, date: b.booking_date as string,
        time: b.starts_at ? (b.starts_at as string).slice(11, 16) : null,
        status: b.status as string, device: b.device_type_code as string | null, source: 'crm' as const,
      }));
      const vhRows = ((historyRes.data ?? []) as Record<string,unknown>[]).map(h => {
        const vAt = h.visit_at as string;
        return {
          id: `h:${h.id}`, date: vAt ? vAt.slice(0, 10) : null,
          time: vAt ? vAt.slice(11, 16) : null,
          status: h.status as string, device: h.training_name as string | null, source: 'fitbase' as const,
        };
      });
      const visits = [...bkRows, ...vhRows].sort((a, b) =>
        `${b.date ?? ''}${b.time ?? ''}`.localeCompare(`${a.date ?? ''}${a.time ?? ''}`)
      );

      // Freeze history
      const freezeEntries = ((auditRes.data ?? []) as Record<string,unknown>[])
        .filter(a => typeof a.action === 'string' && ((a.action as string).startsWith('freeze:') || a.action === 'unfreeze'));
      const freezes = await Promise.all(freezeEntries.map(async a => {
        const action = a.action as string;
        const ts = new Date(a.created_at as string);
        let reason = '';
        if (action !== 'unfreeze') {
          const { data: cmts } = await supabase.from('crm_client_comments')
            .select('text').eq('client_id', clientId).eq('kind', 'freeze')
            .gte('created_at', new Date(ts.getTime() - 120000).toISOString())
            .lte('created_at', new Date(ts.getTime() + 120000).toISOString()).limit(1);
          reason = ((cmts as Record<string,unknown>[])?.[0]?.text as string) ?? '';
        }
        const dm = action.match(/^freeze:(\d+)d$/);
        return { at: a.created_at, kind: action === 'unfreeze' ? 'unfreeze' : 'freeze', days: dm ? Number(dm[1]) : null, reason, author: a.actor };
      }));

      const attended = visits.filter(v => v.status === 'attended').length;
      res.json({ sale, visits, freezes, counts: { attended, no_show: visits.filter(v => v.status === 'no_show').length, total: visits.length } });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Visits by plan ────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/client-plans/:id/visits', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const planId = req.params.id;
      const { data, error } = await supabase.from('crm_bookings')
        .select('id,booking_date,starts_at,status,device_type_code')
        .eq('client_plan_id', planId)
        .in('status', ['attended', 'no_show', 'cancelled', 'late_cancel'])
        .order('booking_date', { ascending: false }).order('starts_at', { ascending: false })
        .limit(100);
      if (error) { console.error('[plan-visits]', planId, error.message); res.status(500).json({ error: 'Ошибка загрузки посещений' }); return; }
      res.json((data ?? []).map((r: Record<string,unknown>) => ({
        id: r.id, date: r.booking_date, time: r.starts_at ? (r.starts_at as string).slice(11, 16) : null,
        status: r.status, label: r.device_type_code,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Plan freeze / unfreeze / split ────────────────────────────────────────────

  r.post('/kviz/api/crm/client-plans/:id/freeze', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'clients.freeze', 'create') && !can(session, 'clients.plans', 'edit')) {
      res.status(403).json({ error: 'Нет доступа: freeze — clients.plans' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const days = n0(b.days);
      const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
      if (!reason) { res.status(400).json({ error: 'Укажите причину заморозки' }); return; }
      const { data: cp } = await supabase.from('crm_client_plans').select('client_id').eq('id', req.params.id).single();
      if (!cp) { res.status(404).json({ error: 'Абонемент не найден' }); return; }
      const result = await freezeClient(String(cp.client_id), branchId, { days, reason, by: session.display_name });
      res.json({ ok: true, freeze_until: result.freeze_until, warning: result.stageWarning });
    } catch (e) { res.status(400).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/client-plans/:id/unfreeze', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'clients.freeze', 'create') && !can(session, 'clients.plans', 'edit')) {
      res.status(403).json({ error: 'Нет доступа: freeze — clients.plans' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
      if (!reason) { res.status(400).json({ error: 'Укажите причину разморозки' }); return; }
      const { data: cp } = await supabase.from('crm_client_plans').select('client_id').eq('id', req.params.id).single();
      if (!cp) { res.status(404).json({ error: 'Абонемент не найден' }); return; }
      await unfreezeClient(String(cp.client_id), branchId, { reason, by: session.display_name });
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/client-plans/:id/split', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const items = Array.isArray(b.items) ? b.items as { device_type_code?: string; device_type_codes?: string[]; is_pool?: boolean; sessions: number; phase?: string }[] : [];
      if (!items.length) { res.status(400).json({ error: 'Укажите распределение по аппаратам' }); return; }
      const { data: cp } = await supabase.from('crm_client_plans')
        .select('id,sessions_left').eq('id', req.params.id).single();
      if (!cp) { res.status(404).json({ error: 'Абонемент не найден' }); return; }
      const totalSessions = items.reduce((s, i) => s + Number(i.sessions ?? 0), 0);
      if (totalSessions !== Number(cp.sessions_left ?? 0)) {
        res.status(400).json({ error: `Сумма (${totalSessions}) должна равняться остатку (${cp.sessions_left})` }); return;
      }
      const allCodes = items.flatMap(i => i.is_pool && i.device_type_codes ? i.device_type_codes : [i.device_type_code as string]);
      const seen = new Set<string>();
      for (const c of allCodes) {
        if (!c) continue;
        if (seen.has(c)) { res.status(400).json({ error: `Аппарат ${c} встречается несколько раз` }); return; }
        seen.add(c);
      }
      const { data: dtypes } = await supabase.from('crm_device_types').select('code').in('code', allCodes);
      const validCodes = new Set((dtypes ?? []).map((d: Record<string,unknown>) => d.code as string));
      for (const code of allCodes) {
        if (!validCodes.has(code)) { res.status(400).json({ error: `Неизвестный тип аппарата: ${code}` }); return; }
      }
      const inserts = items.map(i => i.is_pool && i.device_type_codes ? {
        client_plan_id: req.params.id,
        device_type_code: null,
        device_type_codes: i.device_type_codes,
        sessions_total: Number(i.sessions),
        sessions_left: Number(i.sessions),
        phase: VALID_PHASES.has(String(i.phase)) ? String(i.phase) : 'active',
      } : {
        client_plan_id: req.params.id,
        device_type_code: i.device_type_code,
        sessions_total: Number(i.sessions),
        sessions_left: Number(i.sessions),
        phase: i.phase ?? 'active',
      });
      const { error: insertErr } = await supabase.from('crm_client_plan_items').insert(inserts);
      if (insertErr) { res.status(500).json({ error: insertErr.message }); return; }
      await supabase.from('crm_client_plans').update({ needs_split: false }).eq('id', req.params.id);
      await writeAudit('client_plan', req.params.id, 'split', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id/balance-ops', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_balance_ops')
        .select('*').eq('client_id', req.params.id)
        .order('created_at', { ascending: false }).limit(50);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client BP cards ───────────────────────────────────────────────────────────
  r.get('/kviz/api/crm/clients/:id/bp', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const clientId = req.params.id;
      // bp_cards where client_id or recipient_client_id matches
      const { data: cards } = await supabase.from('bp_cards')
        .select('id,process,title,stage,created_at,author_name,data,decided_name,decision_comment')
        .or(`data->>client_id.eq.${clientId},data->>recipient_client_id.eq.${clientId}`)
        .order('created_at', { ascending: false }).limit(100);
      // crm_refund_requests of this client
      const { data: refunds } = await supabase.from('crm_refund_requests')
        .select('id,amount,status,reason,created_at,created_by,card_id')
        .eq('client_id', clientId)
        .order('created_at', { ascending: false }).limit(50);
      res.json({
        cards: (cards ?? []) as Record<string,unknown>[],
        refunds: (refunds ?? []) as Record<string,unknown>[],
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/clients/:id/balance-ops', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!requireKassaToken(req, res, ['full', 'master'])) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.wallet || !['deposit', 'bonus'].includes(String(b.wallet))) {
        res.status(400).json({ error: 'wallet должен быть "deposit" или "bonus"' }); return;
      }
      if (!b.direction || !['in', 'out'].includes(String(b.direction))) {
        res.status(400).json({ error: 'direction должен быть "in" или "out"' }); return;
      }
      if (!b.amount || n0(b.amount) <= 0) { res.status(400).json({ error: 'Укажите сумму' }); return; }
      if (!b.reason || !String(b.reason).trim()) { res.status(400).json({ error: 'Причина обязательна' }); return; }
      const signedAmt = b.direction === 'out' ? -n0(b.amount) : n0(b.amount);
      const { data, error } = await supabase.from('crm_balance_ops').insert({
        client_id: req.params.id, wallet: b.wallet,
        amount: signedAmt, reason: String(b.reason).trim(),
        created_by: session.display_name,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('balance_op', data.id, `${b.direction} ${b.wallet}`, session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Promo validation ──────────────────────────────────────────────────────────

  r.post('/kviz/api/crm/promo-codes/validate', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const code = String(b.code || '').toUpperCase().trim();
      if (!code) { res.status(400).json({ error: 'Укажите промокод' }); return; }
      const { data: promo, error } = await supabase.from('crm_promo_codes').select('*').eq('code', code).maybeSingle();
      if (error || !promo) { res.status(404).json({ error: 'Промокод не найден' }); return; }

      const [targetsRow, usagesRow, clientKindRow] = await Promise.all([
        supabase.from('crm_promo_targets').select('target_type,target_id').eq('promo_id', promo.id),
        b.client_id
          ? supabase.from('crm_promo_usages').select('id', { count: 'exact', head: true }).eq('promo_id', promo.id).eq('client_id', String(b.client_id))
          : Promise.resolve({ count: 0, error: null }),
        b.client_id
          ? (supabase as any).rpc('crm_client_kind', { p_client_id: String(b.client_id) }).catch(() => ({ data: null }))
          : Promise.resolve({ data: null }),
      ]);

      // Validate without items (just the access conditions)
      const validateResult = applyPromoCode({
        promo: promo as any,
        targets: (targetsRow.data || []) as any[],
        usagesCount: usagesRow.count ?? 0,
        items: [{ type: 'plan', plan_id: 'dummy', unit_price: 99999, qty: 1, plan_kind: 'abonement', plan_is_promo: false }],
        clientId: b.client_id ? String(b.client_id) : null,
        clientKind: clientKindRow.data as any ?? null,
        branchId: b.branch_id ? String(b.branch_id) : FIRST_BRANCH_ID,
      });
      if (validateResult.error && !validateResult.error.includes('не распространяется')) {
        res.status(400).json({ error: validateResult.error }); return;
      }
      res.json({
        id: promo.id, code: promo.code,
        discount_type: promo.discount_type, discount_value: promo.discount_value,
        applies_to_all: promo.applies_to_all, targets_exclude: promo.targets_exclude,
        item_kinds: promo.item_kinds, min_total: promo.min_total, max_discount: promo.max_discount,
        allow_promo_plans: promo.allow_promo_plans,
        targets: (targetsRow.data || []) as any[],
        needs_client: !!(promo.only_new || promo.only_returning || promo.max_uses_per_client),
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client tags ───────────────────────────────────────────────────────────────

  const SYSTEM_TAG_DEFS = [
    { id: 'new_client',          name: 'Новый клиент',            color: '#6366f1', is_system: true },
    { id: 'incomplete_profile',  name: 'Анкета неполная',         color: '#f59e0b', is_system: true },
    { id: 'subscription_ending', name: 'Абонемент заканчивается', color: '#ef4444', is_system: true },
    { id: 'measure_soon',        name: 'Замер скоро',             color: '#10b981', is_system: true },
    { id: 'measure_overdue',     name: 'Замер просрочен',         color: '#dc2626', is_system: true },
    { id: 'birthday',            name: 'День рождения',           color: '#ec4899', is_system: true },
  ];

  r.get('/kviz/api/crm/client-tags', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_client_tags')
        .select('id,name,short_name,color,card_style,only_dietitian,sort,is_active,emoji,description,appear_text,disappear_text').eq('branch_id', branchId).eq('is_active', true).eq('is_archived', false).order('sort').order('name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/client-tags', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client_tags', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name || !String(b.name).trim()) { res.status(400).json({ error: 'Укажите название' }); return; }
      if (b.color && !/^#[0-9a-fA-F]{6}$/.test(String(b.color))) { res.status(400).json({ error: 'Цвет: #RRGGBB' }); return; }
      if (b.card_style !== undefined && !['none','fill','outline'].includes(String(b.card_style))) { res.status(400).json({ error: 'card_style: none|fill|outline' }); return; }
      const { data, error } = await supabase.from('crm_client_tags').insert({
        branch_id: branchId, name: String(b.name).trim(), is_active: true,
        emoji: b.emoji ? String(b.emoji).trim() : null,
        description: b.description ? String(b.description).trim() : null,
        appear_text: b.appear_text ? String(b.appear_text).trim() : null,
        disappear_text: b.disappear_text ? String(b.disappear_text).trim() : null,
        sort: b.sort !== undefined ? Number(b.sort) : 0,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/client-tags/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client_tags', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name !== undefined) upd.name = String(b.name).trim();
      if (b.emoji !== undefined) upd.emoji = b.emoji ? String(b.emoji).trim() : null;
      if (b.description !== undefined) upd.description = b.description ? String(b.description).trim() : null;
      if (b.appear_text !== undefined) upd.appear_text = b.appear_text ? String(b.appear_text).trim() : null;
      if (b.disappear_text !== undefined) upd.disappear_text = b.disappear_text ? String(b.disappear_text).trim() : null;
      if (b.sort !== undefined) upd.sort = Number(b.sort);
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.is_archived !== undefined) upd.is_archived = Boolean(b.is_archived);
      const { data, error } = await supabase.from('crm_client_tags').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/client-tags/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client_tags', 'edit', session)) return;
    try {
      const { count } = await supabase.from('crm_client_tag_links')
        .select('id', { count: 'exact', head: true }).eq('tag_id', req.params.id);
      if (count && count > 0) {
        res.status(400).json({ error: `Метка используется у ${count} клиентов. Сначала снимите её.` }); return;
      }
      const { error } = await supabase.from('crm_client_tags').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/clients/:id/tags', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data } = await supabase.from('crm_client_tag_links').select('tag_id').eq('client_id', req.params.id);
      const tagIds = (data ?? []).map((l: Record<string,unknown>) => l.tag_id as string);
      let tags: Record<string,unknown>[] = [];
      if (tagIds.length) {
        const { data: ts } = await supabase.from('crm_client_tags').select('id,name,color').in('id', tagIds).eq('is_active', true).eq('is_archived', false);
        tags = (ts ?? []) as Record<string,unknown>[];
      }
      res.json(tags);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/clients/:id/tags', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'clients.edit', 'edit') && !can(session, 'schedule.book', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав для добавления меток' }); return;
    }
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.tag_id) { res.status(400).json({ error: 'tag_id обязателен' }); return; }
      const { error } = await supabase.from('crm_client_tag_links').upsert(
        { client_id: req.params.id, tag_id: String(b.tag_id) }, { onConflict: 'client_id,tag_id' }
      );
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('client', req.params.id, `add_tag:${b.tag_id}`, session.display_name);
      emitLive({ topic: 'schedule' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/clients/:id/tags/:tagId', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'clients.edit', 'edit') && !can(session, 'schedule.book', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав для удаления меток' }); return;
    }
    try {
      const { error } = await supabase.from('crm_client_tag_links')
        .delete().eq('client_id', req.params.id).eq('tag_id', req.params.tagId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('client', req.params.id, `remove_tag:${req.params.tagId}`, session.display_name);
      emitLive({ topic: 'schedule' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client comments ───────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/clients/:id/comments', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_client_comments')
        .select('id,text,author,created_at,updated_at').eq('client_id', req.params.id)
        .order('created_at', { ascending: false }).limit(50);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/clients/:id/comments', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const text = String(b.text ?? '').trim();
      if (!text) { res.status(400).json({ error: 'Текст комментария обязателен' }); return; }
      const { data, error } = await supabase.from('crm_client_comments').insert({
        client_id: req.params.id, text, author: session.display_name,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/client-comments/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const text = String(b.text ?? '').trim();
      if (!text) { res.status(400).json({ error: 'Текст обязателен' }); return; }
      const { data: existing } = await supabase.from('crm_client_comments').select('author').eq('id', req.params.id).single();
      if ((existing as Record<string,unknown>)?.author !== session.display_name && session.role !== 'admin') {
        res.status(403).json({ error: 'Только свои комментарии' }); return;
      }
      const { data, error } = await supabase.from('crm_client_comments')
        .update({ text, updated_at: new Date().toISOString() }).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/client-comments/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    try {
      const { data: existing } = await supabase.from('crm_client_comments').select('author').eq('id', req.params.id).single();
      if ((existing as Record<string,unknown>)?.author !== session.display_name && session.role !== 'admin') {
        res.status(403).json({ error: 'Только свои комментарии' }); return;
      }
      const { error } = await supabase.from('crm_client_comments').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client feed ───────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/clients/:id/feed', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const clientId = req.params.id;
      const kind = (req.query.kind as string) || 'all';
      const before = (req.query.before as string) || new Date().toISOString();
      const LIMIT = 30;
      const items: { id: string; kind: string; at: string; text: string; author: string; extra?: Record<string,unknown> }[] = [];

      if (kind === 'all' || kind === 'comments') {
        const { data: comments } = await supabase.from('crm_client_comments')
          .select('id,text,author,created_at').eq('client_id', clientId)
          .lt('created_at', before).order('created_at', { ascending: false }).limit(LIMIT);
        for (const c of (comments ?? []) as Record<string,unknown>[])
          items.push({ id: c.id as string, kind: 'comment', at: c.created_at as string, text: c.text as string, author: c.author as string });
      }
      if (kind === 'all' || kind === 'tasks') {
        const TASK_STATUS_RU: Record<string, string> = { open: 'Открыта', done: 'Выполнена', overdue: 'Просрочена', cancelled: 'Отменена' };
        const { data: tasks } = await supabase.from('crm_lead_tasks')
          .select('id,description,status,due_at,created_by,created_at').eq('client_id', clientId)
          .lt('created_at', before).order('created_at', { ascending: false }).limit(LIMIT);
        for (const t of (tasks ?? []) as Record<string,unknown>[])
          items.push({ id: t.id as string, kind: 'task', at: t.created_at as string, text: t.description as string,
            author: (t.created_by as string) ?? '—', extra: { status: TASK_STATUS_RU[t.status as string] ?? (t.status as string), due_at: t.due_at as string | null } });
      }
      if (kind === 'all' || kind === 'actions' || kind === 'log') {
        // Human-readable actions: freeze/unfreeze comments + audit log
        const { data: actions } = await supabase.from('crm_client_comments')
          .select('id,kind,text,author,created_at').eq('client_id', clientId)
          .in('kind', ['freeze', 'unfreeze', 'break', 'agreement'])
          .lt('created_at', before).order('created_at', { ascending: false }).limit(LIMIT);
        for (const c of (actions ?? []) as Record<string,unknown>[]) {
          const kindLabel: Record<string, string> = { freeze: '❄ Заморозка', unfreeze: '▶ Разморозка', break: '⚡ Разбивка', agreement: '📋 Договор' };
          items.push({ id: `act-${c.id as string}`, kind: 'action', at: c.created_at as string,
            text: `${kindLabel[c.kind as string] ?? c.kind}: ${c.text as string}`, author: c.author as string });
        }
        const { data: logs } = await supabase.from('crm_audit_log')
          .select('id,action,actor,created_at,details').eq('entity_type', 'client').eq('entity_id', clientId)
          .lt('created_at', before).order('created_at', { ascending: false }).limit(LIMIT);
        const ACTION_LABEL: Record<string, string> = {
          checkout: 'Продажа', refund: 'Возврат', 'plan.freeze': 'Заморозка абонемента',
          'plan.unfreeze': 'Разморозка абонемента', 'plan.split': 'Распределение абонемента',
          'client.edit': 'Редактирование анкеты',
          refund_statement_print: 'Заявление на возврат напечатано',
        };
        for (const l of (logs ?? []) as Record<string,unknown>[]) {
          const label = ACTION_LABEL[l.action as string] ?? (l.action as string);
          items.push({ id: l.id as string, kind: kind === 'log' ? 'audit' : 'action',
            at: l.created_at as string, text: label, author: l.actor as string });
        }
      }

      items.sort((a, b) => b.at.localeCompare(a.at));
      res.json(items.slice(0, LIMIT));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── CRM lifecycle (plan activation/expiry) ────────────────────────────────────

  r.post('/kviz/api/crm/lifecycle', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const result = await runCrmLifecycle();
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Settings: classes ─────────────────────────────────────────────────────────

  const CLASSES_KEYS = ['schedule.day_start','schedule.day_end','lessons.early_cancel_minutes',
    'lessons.late_cancel_burns_session','lessons.no_show_burns_session','lessons.trial_minutes',
    'labels.renewal_sessions_left','kassa.prepay_min_first','kassa.installment_block_days',
    'schedule.noshow_popup_enabled','schedule.noshow_popup_minutes',
    'kassa.close_guard_enabled','schedule.reschedule_reasons',
    'schedule.trial_color','schedule.trial_enabled'];

  r.get('/kviz/api/crm/settings/classes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'auth' }); return; }
    // Allow anyone with schedule access (to read trial settings etc.)
    if (session.role !== 'admin' && !can(session, 'settings.classes', 'view') && !can(session, 'schedule.main', 'view')) {
      res.status(403).json({ error: 'Нет доступа' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await supabase.from('crm_settings').select('key,value').eq('branch_id', branchId).in('key', CLASSES_KEYS);
      const out: Record<string, unknown> = {};
      for (const row of data || []) out[row.key as string] = row.value;
      res.json(out);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/settings/classes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.classes', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      for (const k of Object.keys(b)) {
        if (!CLASSES_KEYS.includes(k)) { res.status(400).json({ error: `Неизвестный ключ: ${k}` }); return; }
      }
      const ds = b['schedule.day_start'] as string | undefined;
      const de = b['schedule.day_end']   as string | undefined;
      if (ds && !/^\d{2}:\d{2}$/.test(ds)) { res.status(400).json({ error: 'Неверный формат начала дня' }); return; }
      if (de && !/^\d{2}:\d{2}$/.test(de)) { res.status(400).json({ error: 'Неверный формат конца дня' }); return; }
      if (ds && de && ds >= de)             { res.status(400).json({ error: 'Начало дня должно быть раньше конца' }); return; }
      const ecm = b['lessons.early_cancel_minutes'];
      if (ecm !== undefined) {
        const v = Number(ecm);
        if (!Number.isInteger(v) || v < 0 || v > 10080) { res.status(400).json({ error: 'Минуты ранней отмены: 0–10080' }); return; }
      }
      const rsl = b['labels.renewal_sessions_left'];
      if (rsl !== undefined) {
        const v = Number(rsl);
        if (!Number.isInteger(v) || v < 0 || v > 20) { res.status(400).json({ error: 'Порог продления: 0–20' }); return; }
      }
      const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
      const tc = b['schedule.trial_color'];
      if (tc !== undefined && tc !== null && !COLOR_RE.test(String(tc))) { res.status(400).json({ error: 'trial_color: неверный цвет (#RRGGBB)' }); return; }
      const keyMap: Record<string, unknown> = {
        'schedule.day_start':             ds !== undefined ? ds : undefined,
        'schedule.day_end':               de !== undefined ? de : undefined,
        'lessons.early_cancel_minutes':   ecm !== undefined ? Number(ecm) : undefined,
        'lessons.late_cancel_burns_session': b['lessons.late_cancel_burns_session'] !== undefined ? Boolean(b['lessons.late_cancel_burns_session']) : undefined,
        'lessons.no_show_burns_session':  b['lessons.no_show_burns_session'] !== undefined ? Boolean(b['lessons.no_show_burns_session']) : undefined,
        'lessons.trial_minutes':          b['lessons.trial_minutes'] !== undefined ? Number(b['lessons.trial_minutes']) : undefined,
        'labels.renewal_sessions_left':   rsl !== undefined ? Number(rsl) : undefined,
        'kassa.prepay_min_first':              b['kassa.prepay_min_first'] !== undefined ? Number(b['kassa.prepay_min_first']) : undefined,
        'kassa.installment_block_days':        b['kassa.installment_block_days'] !== undefined ? Number(b['kassa.installment_block_days']) : undefined,
        'schedule.noshow_popup_enabled':       b['schedule.noshow_popup_enabled'] !== undefined ? Boolean(b['schedule.noshow_popup_enabled']) : undefined,
        'schedule.noshow_popup_minutes':       b['schedule.noshow_popup_minutes'] !== undefined ? (() => { const v = Number(b['schedule.noshow_popup_minutes']); return (Number.isInteger(v) && v >= 15 && v <= 240) ? v : undefined; })() : undefined,
        'kassa.close_guard_enabled':           b['kassa.close_guard_enabled'] !== undefined ? Boolean(b['kassa.close_guard_enabled']) : undefined,
        'schedule.reschedule_reasons':         b['schedule.reschedule_reasons'] !== undefined ? b['schedule.reschedule_reasons'] : undefined,
        'schedule.trial_color':                tc !== undefined ? (tc || null) : undefined,
        'schedule.trial_enabled':              b['schedule.trial_enabled'] !== undefined ? Boolean(b['schedule.trial_enabled']) : undefined,
      };
      for (const [key, value] of Object.entries(keyMap)) {
        if (value === undefined) continue;
        const { error } = await supabase.from('crm_settings').upsert({ branch_id: branchId, key, value }, { onConflict: 'branch_id,key' });
        if (error) { console.error('[crm settings] upsert', key, error.message); res.status(500).json({ error: `Ошибка сохранения ключа ${key}` }); return; }
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Progress stage colors ─────────────────────────────────────────────────────

  r.get('/kviz/api/crm/settings/progress-stages', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client-tags', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await supabase.from('crm_settings').select('value')
        .eq('branch_id', branchId).eq('key', 'labels.progress').maybeSingle();
      res.json((data as Record<string,unknown> | null)?.value ?? null);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/settings/progress-stages', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client-tags', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const body = req.body as { stages?: unknown[] };
      if (!Array.isArray(body.stages)) { res.status(400).json({ error: 'stages должны быть массивом' }); return; }
      const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
      const VALID_RULE_TYPES = new Set(['last','extra','session_no','left_count','left_pct','used_pct','else','trial']);
      for (const s of body.stages as Record<string,unknown>[]) {
        if (typeof s.key !== 'string' || !s.key.trim()) { res.status(400).json({ error: 'key обязателен' }); return; }
        if (typeof s.name !== 'string' || !s.name.trim()) { res.status(400).json({ error: 'Название обязательно' }); return; }
        if (!COLOR_RE.test(s.bg as string))  { res.status(400).json({ error: `bg: неверный цвет для ${s.key}` }); return; }
        if (!COLOR_RE.test(s.sat as string)) { res.status(400).json({ error: `sat: неверный цвет для ${s.key}` }); return; }
        if (s.rule != null) {
          const rule = s.rule as Record<string,unknown>;
          if (!VALID_RULE_TYPES.has(rule.type as string)) { res.status(400).json({ error: `rule.type неверный для ${s.key}` }); return; }
          if (rule.from != null && typeof rule.from !== 'number') { res.status(400).json({ error: 'rule.from должен быть числом' }); return; }
          if (rule.to != null && typeof rule.to !== 'number') { res.status(400).json({ error: 'rule.to должен быть числом' }); return; }
          if (rule.from != null && rule.to != null && (rule.from as number) > (rule.to as number)) {
            res.status(400).json({ error: `rule: from > to для ${s.key}` }); return;
          }
        }
      }
      const actor = session!.display_name;
      await supabase.from('crm_settings').upsert({ branch_id: branchId, key: 'labels.progress', value: body }, { onConflict: 'branch_id,key' });
      await supabase.from('crm_audit_log').insert({ entity_type: 'crm_settings', entity_id: 'labels.progress', action: 'update', actor, details: body });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Schedule name colors ─────────────────────────────────────────────────────

  r.get('/kviz/api/crm/settings/name-colors', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client-tags', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const cached = cacheGet<unknown>('name-colors');
      if (cached !== null) { res.json(cached); return; }
      const { data } = await supabase.from('crm_settings').select('value')
        .eq('branch_id', branchId).eq('key', 'schedule.name_colors').maybeSingle();
      const val = (data as Record<string,unknown> | null)?.value ?? null;
      cacheSet('name-colors', val); res.json(val);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/settings/name-colors', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client-tags', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
      for (const [k, v] of Object.entries(b)) {
        if (!COLOR_RE.test(String(v ?? ''))) { res.status(400).json({ error: `${k}: неверный цвет (#RRGGBB)` }); return; }
      }
      const actor = session!.display_name;
      await supabase.from('crm_settings').upsert({ branch_id: branchId, key: 'schedule.name_colors', value: b }, { onConflict: 'branch_id,key' });
      await supabase.from('crm_audit_log').insert({ entity_type: 'crm_settings', entity_id: 'schedule.name_colors', action: 'update', actor, details: b });
      cacheInvalidate('name-colors');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Booking labels ────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/booking-labels', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const cached = cacheGet<unknown[]>('booking-labels');
      if (cached) { res.json(cached); return; }
      const { data, error } = await supabase.from('crm_booking_labels').select('*').order('sort').order('id');
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet('booking-labels', data || []); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/booking-labels', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.classes', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название' }); return; }
      if (!b.color || !/^#[0-9a-fA-F]{6}$/.test(String(b.color))) { res.status(400).json({ error: 'Укажите цвет (#RRGGBB)' }); return; }
      const shortName = String(b.short_name ?? '').trim();
      if (!shortName) { res.status(400).json({ error: 'Укажите аббревиатуру (1–4 символа)' }); return; }
      if (shortName.length > 4) { res.status(400).json({ error: 'Аббревиатура не более 4 символов' }); return; }
      const { data, error } = await supabase.from('crm_booking_labels')
        .insert({ name: b.name, color: b.color, sort: n0(b.sort), short_name: shortName, is_active: true, is_system: false })
        .select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('booking-labels');
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/booking-labels/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.classes', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const { data: lbl } = await supabase.from('crm_booking_labels').select('is_system').eq('id', req.params.id).single();
      if (!lbl) { res.status(404).json({ error: 'Этикетка не найдена' }); return; }
      const upd: Record<string, unknown> = {};
      if (b.name !== undefined) upd.name = b.name;
      if (b.color !== undefined) {
        if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color))) { res.status(400).json({ error: 'Цвет должен быть #RRGGBB' }); return; }
        upd.color = b.color;
      }
      if (b.sort !== undefined) upd.sort = n0(b.sort);
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.short_name !== undefined) {
        const sn = String(b.short_name).trim();
        if (sn.length > 4) { res.status(400).json({ error: 'Аббревиатура не более 4 символов' }); return; }
        upd.short_name = sn;
      }
      if (lbl.is_system && b.code !== undefined) { res.status(400).json({ error: 'Код системной этикетки нельзя менять' }); return; }
      const { data, error } = await supabase.from('crm_booking_labels').update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('booking-labels');
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/booking-labels/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.classes', 'edit', session)) return;
    try {
      const { data: lbl } = await supabase.from('crm_booking_labels').select('is_system').eq('id', req.params.id).single();
      if (!lbl) { res.status(404).json({ error: 'Этикетка не найдена' }); return; }
      if (lbl.is_system) { res.status(409).json({ error: 'Системные этикетки удалять нельзя' }); return; }
      const { count } = await supabase.from('crm_booking_label_links').select('booking_id', { count: 'exact', head: true }).eq('label_id', req.params.id);
      if (count && count > 0) {
        const { error } = await supabase.from('crm_booking_labels').update({ is_active: false }).eq('id', req.params.id);
        if (error) { res.status(500).json({ error: error.message }); return; }
        cacheInvalidate('booking-labels');
        res.json({ ok: true, archived: true });
        return;
      }
      const { error } = await supabase.from('crm_booking_labels').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('booking-labels');
      res.json({ ok: true, archived: false });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Branch settings ───────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/branch', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.branch', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const [branchRes, hoursRes] = await Promise.all([
        supabase.from('crm_branches').select('*').eq('id', branchId).single(),
        supabase.from('crm_branch_hours').select('*').eq('branch_id', branchId).order('weekday'),
      ]);
      if (branchRes.error) { res.status(500).json({ error: branchRes.error.message }); return; }
      res.json({ branch: branchRes.data, hours: hoursRes.data || [] });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/branch', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.branch', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { branch, hours } = req.body as { branch: Record<string, unknown>; hours?: unknown[] };
      const allowed = ['name','legal_name','bin','country','city','address','phone','timezone','currency','language','socials','short_code','director_name','chief_accountant_name','work_hours'];
      const branchUpd: Record<string, unknown> = {};
      for (const k of allowed) if (branch && k in branch) branchUpd[k] = branch[k];

      // Validations
      if (branchUpd.bin) {
        if (!/^\d{12}$/.test(String(branchUpd.bin))) {
          res.status(400).json({ error: 'БИН должен содержать 12 цифр' }); return;
        }
      }
      if (branchUpd.phone) {
        const ph = normalizePhone(String(branchUpd.phone));
        if (!ph) { res.status(400).json({ error: 'Неверный формат телефона' }); return; }
        branchUpd.phone = ph;
      }
      // NOT NULL fields — skip if empty/null
      for (const k of ['timezone', 'currency', 'language']) {
        if (!branchUpd[k]) delete branchUpd[k];
      }
      // socials: ensure object, never null
      if ('socials' in branchUpd) {
        branchUpd.socials = (branchUpd.socials && typeof branchUpd.socials === 'object') ? branchUpd.socials : {};
      }

      // Hours validation
      const DAY_NAMES = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
      if (Array.isArray(hours)) {
        for (const h of hours) {
          const hr = h as Record<string, unknown>;
          if (hr.is_open && hr.open_time && hr.close_time) {
            if (String(hr.close_time) <= String(hr.open_time)) {
              const dn = DAY_NAMES[Number(hr.weekday) - 1] ?? '';
              res.status(400).json({ error: `Время закрытия должно быть позже открытия (${dn})` }); return;
            }
          }
        }
      }

      if (Object.keys(branchUpd).length > 0) {
        const { error } = await supabase.from('crm_branches').update(branchUpd).eq('id', branchId);
        if (error) { console.error('[branch] update:', error); res.status(500).json({ error: 'Не удалось сохранить, попробуйте ещё раз' }); return; }
      }
      if (Array.isArray(hours)) {
        const rows = hours.map((h: unknown) => {
          const hr = h as Record<string, unknown>;
          return { branch_id: branchId, weekday: Number(hr.weekday), is_open: Boolean(hr.is_open), open_time: hr.open_time || null, close_time: hr.close_time || null };
        });
        const { error } = await supabase.from('crm_branch_hours').upsert(rows, { onConflict: 'branch_id,weekday' });
        if (error) { console.error('[branch hours] upsert:', error); res.status(500).json({ error: 'Не удалось сохранить, попробуйте ещё раз' }); return; }
      }
      res.json({ ok: true });
    } catch (e) { console.error('[branch] put:', e); res.status(500).json({ error: 'Не удалось сохранить, попробуйте ещё раз' }); }
  });

  // ── Branch: special day exceptions ───────────────────────────────────────────

  r.get('/kviz/api/crm/branch/exceptions', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.branch', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_branch_hours_exceptions')
        .select('day,is_open,note').eq('branch_id', branchId).order('day');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/branch/exceptions', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.branch', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { day, is_open, note } = req.body as Record<string, unknown>;
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(String(day))) {
        res.status(400).json({ error: 'Неверный формат даты' }); return;
      }
      let conflict_count = 0;
      if (!is_open) {
        const { count } = await supabase.from('crm_bookings').select('id', { count: 'exact', head: true })
          .eq('branch_id', branchId).eq('booking_date', String(day)).in('status', ['booked', 'confirmed', 'attended']);
        conflict_count = count ?? 0;
      }
      const { error } = await supabase.from('crm_branch_hours_exceptions')
        .upsert({ branch_id: branchId, day: String(day), is_open: Boolean(is_open), note: note || null }, { onConflict: 'branch_id,day' });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true, conflict_count });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/branch/exceptions/:day', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.branch', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { error } = await supabase.from('crm_branch_hours_exceptions')
        .delete().eq('branch_id', branchId).eq('day', req.params.day);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Booking date lookup (for navigation) ────────────────────────────────────

  r.get('/kviz/api/crm/bookings/:id/date', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const { data, error } = await supabase.from('crm_bookings')
      .select('id, starts_at, booking_date').eq('id', req.params.id).maybeSingle();
    if (error || !data) { res.status(404).json({ error: 'Запись не найдена' }); return; }
    res.json(data as Record<string, unknown>);
  });

  // ── Schedule: day view ────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/schedule/day', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const dateStr = String(req.query.date || todayUtc5());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) { res.status(400).json({ error: 'Неверная дата' }); return; }

      const [settingsRows, deviceTypesRaw, devicesRaw, dayHoursRes, exRes, branchRes] = await Promise.all([
        supabase.from('crm_settings').select('key,value').in('key', ['schedule.day_start','schedule.day_end']),
        supabase.from('crm_device_types').select('code,name,short_name,sort,grid_step_minutes').order('sort'),
        supabase.from('crm_devices').select('id,type_code,number,status,session_minutes,is_virtual,blocked_at').eq('branch_id', branchId).not('status', 'eq', 'disabled').order('number'),
        supabase.rpc('crm_day_hours', { p_date: dateStr }),
        supabase.from('crm_branch_hours_exceptions').select('is_open,note').eq('branch_id', branchId).eq('day', dateStr).maybeSingle(),
        (supabase.from('crm_branches') as any).select('id,short_code,name,city,is_active').eq('id', branchId).maybeSingle(),
      ]);
      const br = (branchRes as { data: Record<string, unknown> | null }).data;
      const branch = { id: branchId, short_code: (br?.short_code as string | null) ?? null, name: (br?.name as string | null) ?? null, city: (br?.city as string | null) ?? null, is_active: br ? br.is_active !== false : false };

      const settingsMap: Record<string, string> = {};
      for (const s of settingsRows.data || []) settingsMap[s.key as string] = s.value as string;
      const fallbackStart = settingsMap['schedule.day_start'] ?? '07:00';
      const fallbackEnd   = settingsMap['schedule.day_end']   ?? '22:00';

      const dh = Array.isArray(dayHoursRes.data) ? (dayHoursRes.data as Record<string,unknown>[])[0] : dayHoursRes.data as Record<string,unknown> | null;
      const is_open  = dh ? Boolean(dh.is_open) : true; // null row = no config = open
      // slice to HH:MM — Postgres time type may return HH:MM:SS
      const dayStart = ((dh?.open_time  as string | null) ?? fallbackStart).slice(0, 5);
      const dayEnd   = ((dh?.close_time as string | null) ?? fallbackEnd).slice(0, 5);
      const exRow = exRes.data as { is_open: boolean; note: string | null } | null;
      const special_day = exRow ? { is_open: exRow.is_open, note: exRow.note } : null;

      if (!is_open) {
        res.json({ date: dateStr, day_start: dayStart, day_end: dayEnd, now: new Date().toISOString(), blocks: [], bookings: [], is_open: false, special_day, branch });
        return;
      }

      const realByType: Record<string, { id: string; number: string; status: string; session_minutes: number | null; blocked_at: string | null }[]> = {};
      const virtByType: Record<string, { id: string; number: string }[]> = {};
      for (const d of devicesRaw.data || []) {
        const isVirt = !!(d as Record<string,unknown>).is_virtual;
        if (isVirt) {
          if (!virtByType[d.type_code]) virtByType[d.type_code] = [];
          virtByType[d.type_code]!.push({ id: d.id, number: d.number });
        } else {
          if (!realByType[d.type_code]) realByType[d.type_code] = [];
          realByType[d.type_code]!.push({ id: d.id, number: d.number, status: d.status, session_minutes: d.session_minutes, blocked_at: (d as Record<string,unknown>).blocked_at as string | null ?? null });
        }
      }

      // Load firing device labels (guarded — absent before SQL-188)
      const labelsByDevice = new Map<string, Array<{id: string; color: string; name: string; emoji: string | null}>>();
      const snoozedLabelsByDevice = new Map<string, Array<{id: string; name: string; color: string; until: string}>>();
      if (await checkSql188()) {
        const realDeviceIds = Object.values(realByType).flat().map(d => d.id);
        if (realDeviceIds.length) {
          const nowIso = new Date().toISOString();
          const { data: firingLabels } = await (supabase as any).from('crm_device_labels')
            .select('id,device_id,snoozed_until,crm_device_label_types(name,color,emoji,is_active)')
            .in('device_id', realDeviceIds).not('due_since', 'is', null);
          for (const l of firingLabels ?? []) {
            const lt = l.crm_device_label_types as any;
            if (!lt?.is_active) continue;
            const isSnoozed = l.snoozed_until && l.snoozed_until > nowIso;
            if (isSnoozed) {
              if (!snoozedLabelsByDevice.has(l.device_id)) snoozedLabelsByDevice.set(l.device_id, []);
              snoozedLabelsByDevice.get(l.device_id)!.push({ id: l.id, name: lt.name, color: lt.color, until: l.snoozed_until });
            } else {
              if (!labelsByDevice.has(l.device_id)) labelsByDevice.set(l.device_id, []);
              labelsByDevice.get(l.device_id)!.push({ id: l.id, color: lt.color, name: lt.name, emoji: lt.emoji ?? null });
            }
          }
        }
        triggerEvaluate(branchId);
      }

      const blocks = (deviceTypesRaw.data || [])
        .filter(dt => realByType[dt.code]?.length)
        .map(dt => ({
          type_code: dt.code, name: dt.name, short_name: (dt as any).short_name ?? null,
          grid_step_minutes: dt.grid_step_minutes ?? 40,
          devices: (realByType[dt.code] || []).map(d => ({ ...d, labels: labelsByDevice.get(d.id) ?? [], snoozed_labels: snoozedLabelsByDevice.get(d.id) ?? [] })),
          virtual_devices: (virtByType[dt.code] || []),
        }));

      // Bookings for the day
      const { data: bookingsRaw } = await supabase.from('crm_bookings')
        .select('*').eq('branch_id', branchId).eq('booking_date', dateStr);
      const bookingIds = (bookingsRaw || []).map((b: Record<string, unknown>) => b.id as string);

      const clientIdsForDay = [...new Set((bookingsRaw || []).map((b: Record<string,unknown>) => b.client_id as string).filter(Boolean))];

      const clientPlanIdsForDay = [...new Set((bookingsRaw||[]).map((b:Record<string,unknown>) => b.client_plan_id as string).filter(Boolean))];
      const planItemIdsForDay   = [...new Set((bookingsRaw||[]).map((b:Record<string,unknown>) => b.client_plan_item_id as string).filter(Boolean))];

      // Parallel: clients, plans, items, booking-labels, client-tag-links, booking-tag-links,
      //           client plan validity, attended bookings (for session_no), progress stage settings
      const [clientsRes, plansRes, itemsRes, labelsRes, tagLinksRes, bookingTagLinksRes,
             clientPlansRes, attendedRes, progressSettingRes] = await Promise.all([
        clientIdsForDay.length ? supabase.from('crm_clients').select('id,full_name,phone,main_client_plan_id').in('id', clientIdsForDay) : Promise.resolve({ data: [] }),
        bookingIds.length ? supabase.from('crm_plans').select('id,name,is_free_booking').in('id', [...new Set((bookingsRaw||[]).map((b:Record<string,unknown>) => b.plan_id as string).filter(Boolean))]) : Promise.resolve({ data: [] }),
        planItemIdsForDay.length ? supabase.from('crm_client_plan_items').select('id,sessions_left,sessions_total').in('id', planItemIdsForDay) : Promise.resolve({ data: [] }),
        bookingIds.length ? supabase.from('crm_booking_label_links').select('booking_id,label_id,crm_booking_labels(id,name,color,sort,short_name)').in('booking_id', bookingIds) : Promise.resolve({ data: [] }),
        clientIdsForDay.length ? supabase.from('crm_client_tag_links').select('client_id,tag_id').in('client_id', clientIdsForDay) : Promise.resolve({ data: [] }),
        bookingIds.length ? supabase.from('crm_booking_tag_links').select('booking_id,tag_id').in('booking_id', bookingIds) : Promise.resolve({ data: [] }),
        clientPlanIdsForDay.length ? supabase.from('crm_client_plans').select('id,name,valid_until,extra_until,allowed_weekdays,time_from,time_to,paused_by_main').in('id', clientPlanIdsForDay) : Promise.resolve({ data: [] }),
        planItemIdsForDay.length ? supabase.from('crm_bookings').select('client_plan_item_id,starts_at').in('client_plan_item_id', planItemIdsForDay).eq('status', 'attended') : Promise.resolve({ data: [] }),
        supabase.from('crm_settings').select('value').eq('branch_id', branchId).eq('key', 'labels.progress').maybeSingle(),
      ]);

      const clientMap        = new Map((clientsRes.data||[]).map((c:Record<string,unknown>) => [c.id, c]));
      const clientMainPlanMap = new Map((clientsRes.data||[]).map((c:Record<string,unknown>) => [c.id as string, c.main_client_plan_id as string | null]));
      const planMap          = new Map((plansRes.data||[]).map((p:Record<string,unknown>) => [p.id, p]));
      const planFreeMap      = new Map((plansRes.data||[]).map((p:Record<string,unknown>) => [p.id as string, Boolean(p.is_free_booking)]));
      const itemMap          = new Map((itemsRes.data||[]).map((i:Record<string,unknown>) => [i.id, i]));
      const clientPlanMap    = new Map((clientPlansRes.data||[]).map((cp:Record<string,unknown>) => [cp.id as string, cp]));

      // Build attended-bookings index: itemId → sorted starts_at[]
      const attendedByItem = new Map<string, string[]>();
      for (const a of (attendedRes.data||[]) as Record<string,unknown>[]) {
        const id = a.client_plan_item_id as string;
        if (!attendedByItem.has(id)) attendedByItem.set(id, []);
        attendedByItem.get(id)!.push(a.starts_at as string);
      }
      for (const arr of attendedByItem.values()) arr.sort();

      const progressStages = ((progressSettingRes as { data: Record<string,unknown> | null }).data?.value as { stages?: StageConfig[] } | null)?.stages ?? null;
      const labelsMap: Record<string, unknown[]> = {};
      for (const ll of labelsRes.data || []) {
        const lid = (ll as Record<string,unknown>).booking_id as string;
        if (!labelsMap[lid]) labelsMap[lid] = [];
        const lbl = (ll as Record<string,unknown>).crm_booking_labels;
        if (lbl) labelsMap[lid].push(lbl);
      }

      // Build input list for auto-label computation
      const bookingsForLabel = (bookingsRaw || []).map((b: Record<string,unknown>) => {
        const item = b.client_plan_item_id ? (itemMap.get(b.client_plan_item_id as string) as Record<string,unknown> | undefined) : null;
        return {
          id: b.id as string,
          client_id: b.client_id as string,
          booking_date: b.booking_date as string,
          kind: b.kind as string,
          client_plan_id: b.client_plan_id as string | null,
          client_plan_item_id: b.client_plan_item_id as string | null,
          sessions_left: (item?.sessions_left as number | null) ?? null,
          starts_at: b.starts_at as string,
          status: b.status as string,
        };
      });

      // Collect all unique tag ids (client tags + booking-specific tags)
      const tagIds = [...new Set([
        ...(tagLinksRes.data || []).map((l: Record<string,unknown>) => l.tag_id as string),
        ...(bookingTagLinksRes.data || []).map((l: Record<string,unknown>) => l.tag_id as string),
      ])];

      // Second parallel: auto-labels + tag rows
      const [autoLabelsMap, tagRowsRes] = await Promise.all([
        batchAutoLabelsForDay(bookingsForLabel, branchId),
        tagIds.length ? supabase.from('crm_client_tags').select('id,name,short_name,color,card_style,only_dietitian,emoji,description,appear_text,disappear_text').in('id', tagIds).eq('is_active', true).eq('is_archived', false) : Promise.resolve({ data: [] as Record<string,unknown>[] }),
      ]);

      type TagRow = { id: string; name: string; short_name: string | null; color: string; card_style: string | null; only_dietitian: boolean | null; emoji?: string | null; description?: string | null; appear_text?: string | null; disappear_text?: string | null };
      const tagRowMap = new Map<string, TagRow>();
      for (const t of (tagRowsRes.data || []) as Record<string,unknown>[]) tagRowMap.set(t.id as string, t as TagRow);

      // client → tags map
      const clientTagsMap = new Map<string, TagRow[]>();
      for (const link of (tagLinksRes.data || []) as Record<string,unknown>[]) {
        const cid = link.client_id as string;
        const tag = tagRowMap.get(link.tag_id as string);
        if (!tag) continue;
        if (!clientTagsMap.has(cid)) clientTagsMap.set(cid, []);
        clientTagsMap.get(cid)!.push(tag);
      }

      // booking → booking-specific tags map
      const bookingTagsMap = new Map<string, TagRow[]>();
      for (const link of (bookingTagLinksRes.data || []) as Record<string,unknown>[]) {
        const bid = link.booking_id as string;
        const tag = tagRowMap.get(link.tag_id as string);
        if (!tag) continue;
        if (!bookingTagsMap.has(bid)) bookingTagsMap.set(bid, []);
        bookingTagsMap.get(bid)!.push(tag);
      }

      const bookings = (bookingsRaw || []).map((b: Record<string, unknown>) => {
        const itemId = b.client_plan_item_id as string | null;
        const item = itemId ? (itemMap.get(itemId) as Record<string,unknown> | undefined) : null;
        const clientTags = clientTagsMap.get(b.client_id as string) ?? [];
        const bookingTags = bookingTagsMap.get(b.id as string) ?? [];
        const clientTagIdSet = new Set(clientTags.map(t => t.id));
        const tags = [...clientTags, ...bookingTags.filter(t => !clientTagIdSet.has(t.id))];

        const sessTotal = (item?.sessions_total as number | null) ?? 0;
        const sessLeft  = (item?.sessions_left  as number | null) ?? 0;

        // Compute session number (1-based position in plan)
        const cp = b.client_plan_id ? clientPlanMap.get(b.client_plan_id as string) as Record<string,unknown> | undefined : undefined;
        const planValidUntil = (cp?.valid_until as string | null) ?? null;
        const planExtraUntil = (cp?.extra_until as string | null) ?? null;
        let sessionNo: number | null = null;
        let stageResult = null;
        // Trial: free-booking plan + active trial stage → show trial badge (no session_no)
        const isFreeBooking = b.plan_id ? (planFreeMap.get(b.plan_id as string) ?? false) : false;
        const trialStage = isFreeBooking && progressStages
          ? progressStages.find(s => s.rule?.type === 'trial' && s.enabled !== false) ?? null
          : null;
        if (trialStage) {
          stageResult = { key: trialStage.key, name: trialStage.name, bg: trialStage.bg, sat: trialStage.sat };
        } else if (sessTotal > 0 && itemId) {
          const attended = attendedByItem.get(itemId) ?? [];
          const attendedInCrm = attended.length;
          const preCrmOffset  = Math.max(0, sessTotal - sessLeft - attendedInCrm);
          const attendedBefore = attended.filter(sa => sa < (b.starts_at as string)).length;
          sessionNo = attendedBefore + 1 + preCrmOffset;
          stageResult = calcStageBySessionNo(
            sessionNo, sessTotal, b.booking_date as string,
            planValidUntil, planExtraUntil, progressStages,
          );
        }

        return {
          ...b,
          client: clientMap.get(b.client_id as string) ?? null,
          plan_name: (cp?.name as string | null) ?? (b.plan_id ? (planMap.get(b.plan_id as string) as Record<string,unknown>)?.name ?? null : null),
          sessions_left:  sessLeft,
          sessions_total: sessTotal,
          valid_until:  planValidUntil,
          extra_until:  planExtraUntil,
          session_no:   sessionNo,
          stage_key:    stageResult?.key    ?? null,
          stage_name:   stageResult?.name   ?? null,
          stage_bg:     stageResult?.bg     ?? null,
          stage_sat:    stageResult?.sat    ?? null,
          stage_rule_desc: stageResult ? stageRuleDesc(stageResult.key, progressStages) : null,
          labels: (labelsMap[b.id as string] || []).sort((a: unknown, b: unknown) => ((a as Record<string,unknown>).sort as number) - ((b as Record<string,unknown>).sort as number)),
          auto_labels: autoLabelsMap.get(b.id as string) ?? [],
          tags,
          booking_tag_ids: bookingTags.map(t => t.id),
          is_main_plan: !!b.client_plan_id && clientMainPlanMap.get(b.client_id as string) === b.client_plan_id,
          plan_paused_by_main: (cp?.paused_by_main as boolean) ?? false,
          plan_allowed_weekdays: (cp?.allowed_weekdays as number[] | null) ?? null,
          plan_time_from: (cp?.time_from as string | null) ?? null,
          plan_time_to: (cp?.time_to as string | null) ?? null,
        };
      });

      const now = new Date().toISOString();
      res.json({ date: dateStr, day_start: dayStart, day_end: dayEnd, now, blocks, bookings, is_open: true, special_day, branch });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Schedule: client upcoming bookings search ────────────────────────────────

  r.get('/kviz/api/crm/schedule/client-bookings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const search = String(req.query.search || '').trim();
      if (search.length < 2) { res.json([]); return; }
      const parts = buildOrParts(search, 'full_name', 'phone');
      const { data: clients } = await supabase.from('crm_clients')
        .select('id,full_name,phone').eq('branch_id', branchId).eq('is_deleted', false)
        .or(parts.join(',')).limit(20);
      if (!clients?.length) { res.json([]); return; }
      const clientIds = clients.map((c: Record<string,unknown>) => c.id as string);
      const { data: bookings } = await supabase.from('crm_bookings')
        .select('id,booking_date,starts_at,device_type_code,client_id,status')
        .eq('branch_id', branchId).in('client_id', clientIds)
        .gte('booking_date', todayUtc5()).in('status', ['booked', 'confirmed'])
        .order('starts_at').limit(10);
      const clientMap = new Map((clients || []).map((c: Record<string,unknown>) => [c.id as string, c]));
      res.json((bookings || []).map((b: Record<string,unknown>) => ({
        id: b.id, booking_date: b.booking_date, starts_at: b.starts_at,
        device_type_code: b.device_type_code, status: b.status,
        client: clientMap.get(b.client_id as string) ?? null,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Schedule: client options ──────────────────────────────────────────────────

  r.get('/kviz/api/crm/schedule/client-options', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    try {
      const clientId = req.query.client_id as string;
      if (!clientId) { res.status(400).json({ error: 'client_id обязателен' }); return; }

      const [plansRes, freeRes, bookedRes, clientRes] = await Promise.all([
        supabase.from('crm_client_plans')
          .select('id,plan_id,status,valid_until,extra_until,activated_at,allowed_weekdays,time_from,time_to,crm_plans!plan_id(id,name),crm_client_plan_items(id,device_type_code,device_type_codes,phase,sessions_left,sessions_total,is_unlimited,daily_limit)')
          .eq('client_id', clientId).in('status', ['active','not_activated']),
        supabase.from('crm_plans').select('id,name').eq('kind','service').eq('is_free_booking',true).eq('is_active',true),
        supabase.from('crm_bookings').select('client_plan_item_id').eq('client_id', clientId).in('status',['booked','confirmed']).not('client_plan_item_id','is',null),
        supabase.from('crm_clients').select('main_client_plan_id').eq('id', clientId).single(),
      ]);

      const bookedAhead: Record<string, number> = {};
      for (const b of bookedRes.data || []) {
        const iid = (b as Record<string,unknown>).client_plan_item_id as string;
        bookedAhead[iid] = (bookedAhead[iid] ?? 0) + 1;
      }

      const plans = (plansRes.data || []).map((cp: Record<string,unknown>) => ({
        ...cp,
        items: ((cp.crm_client_plan_items as Record<string,unknown>[]) || []).map((it: Record<string,unknown>) => ({
          ...it, booked_ahead: bookedAhead[it.id as string] ?? 0,
        })),
      }));

      const mainPlanId = (clientRes.data as Record<string,unknown> | null)?.main_client_plan_id as string | null ?? null;
      res.json({ plans, free_services: freeRes.data || [], main_plan_id: mainPlanId });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Main plan ─────────────────────────────────────────────────────────────────

  r.patch('/kviz/api/crm/clients/:id/main-plan', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    try {
      const b = req.body as Record<string, unknown>;
      const planId = b.plan_id ? String(b.plan_id) : null;
      if (planId) {
        const { data: cp } = await supabase.from('crm_client_plans').select('id,client_id').eq('id', planId).eq('client_id', req.params.id).single();
        if (!cp) { res.status(404).json({ error: 'Абонемент не найден' }); return; }
      }
      const result = await setMainPlan(req.params.id, planId, session.display_name);
      emitLive({ topic: 'schedule' });
      emitLive({ topic: 'clients', id: req.params.id });
      res.json({ ok: true, ...result });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('CLIENT_NOT_FOUND')) { res.status(404).json({ error: 'Клиент не найден' }); return; }
      if (msg.includes('PLAN_NOT_FOUND')) { res.status(404).json({ error: 'Абонемент не найден' }); return; }
      if (msg.includes('PLAN_INACTIVE')) { res.status(409).json({ error: 'Абонемент неактивен' }); return; }
      res.status(500).json({ error: msg });
    }
  });

  // ── Client-level freeze / unfreeze ───────────────────────────────────────────

  r.post('/kviz/api/crm/clients/:id/freeze', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'clients.freeze', 'create') && !can(session, 'clients.plans', 'edit')) {
      res.status(403).json({ error: 'Нет доступа: freeze — clients.plans' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const days = n0(b.days);
      if (!days || days < 1 || days > 365) { res.status(400).json({ error: 'Укажите дни заморозки (1–365)' }); return; }
      const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
      if (!reason) { res.status(400).json({ error: 'Укажите причину заморозки' }); return; }
      const from = typeof b.from === 'string' ? b.from : undefined;
      const result = await freezeClient(req.params.id, branchId, { days, from, reason, by: session.display_name });
      res.json({ ok: true, ...result });
    } catch (e) { res.status(400).json({ error: String(e).replace(/^Error: /, '') }); }
  });

  r.post('/kviz/api/crm/clients/:id/unfreeze', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'clients.freeze', 'create') && !can(session, 'clients.plans', 'edit')) {
      res.status(403).json({ error: 'Нет доступа: freeze — clients.plans' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
      if (!reason) { res.status(400).json({ error: 'Укажите причину разморозки' }); return; }
      await unfreezeClient(req.params.id, branchId, { reason, by: session.display_name });
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: String(e).replace(/^Error: /, '') }); }
  });

  // ── Schedule: free devices for a slot ────────────────────────────────────────

  r.get('/kviz/api/crm/schedule/free-devices', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { type, date, time, exclude_group } = req.query as Record<string,string>;
      if (!type || !date || !time) { res.status(400).json({ error: 'type, date, time обязательны' }); return; }

      const { data: dt } = await supabase.from('crm_device_types').select('grid_step_minutes').eq('code', type).single();
      const step = (dt as Record<string,unknown>)?.grid_step_minutes as number ?? 40;
      const startMs = new Date(`${date}T${time}:00+05:00`).getTime();
      const endMs   = startMs + step * 60_000;

      const includeVirtual = req.query.include_virtual === '1';
      let devQ = supabase.from('crm_devices').select('id,number,status,session_minutes').eq('branch_id', branchId).eq('type_code', type).eq('status', 'working');
      if (!includeVirtual) devQ = devQ.eq('is_virtual', false);
      const { data: devices } = await devQ;

      const startIso = new Date(startMs).toISOString();
      const endIso   = new Date(endMs).toISOString();
      const { data: busyBookings } = await supabase.from('crm_bookings')
        .select('device_id').in('status',['booked','confirmed','attended','no_show'])
        .eq('booking_date', date).eq('device_type_code', type)
        .gte('starts_at', startIso).lt('ends_at', endIso); // simplified overlap: same slot

      const busyDeviceIds = new Set((busyBookings || []).map((b:Record<string,unknown>) => b.device_id as string));
      // More precise overlap: ends_at > startIso AND starts_at < endIso
      const { data: busyOverlap } = await supabase.from('crm_bookings')
        .select('device_id').in('status',['booked','confirmed','attended','no_show'])
        .eq('device_type_code', type).lt('starts_at', endIso).gt('ends_at', startIso);
      const busyAll = new Set([...busyDeviceIds, ...(busyOverlap||[]).map((b:Record<string,unknown>) => b.device_id as string)]);
      if (exclude_group) {
        const { data: grpDevs } = await supabase.from('crm_bookings').select('device_id').eq('group_id', exclude_group);
        for (const g of grpDevs || []) busyAll.delete((g as Record<string,unknown>).device_id as string);
      }

      const free = (devices || []).filter((d:Record<string,unknown>) => !busyAll.has(d.id as string));
      res.json(free);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Schedule: suggest free slots ─────────────────────────────────────────────

  r.get('/kviz/api/crm/schedule/suggest', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { client_plan_id, type, date, time } = req.query as Record<string,string>;
      if (!type || !date) { res.status(400).json({ error: 'type, date обязательны' }); return; }

      const [settingsRes, dtRes, dayHoursSugRes] = await Promise.all([
        supabase.from('crm_settings').select('key,value').in('key',['schedule.day_start','schedule.day_end']),
        supabase.from('crm_device_types').select('code,grid_step_minutes').eq('code', type).single(),
        supabase.rpc('crm_day_hours', { p_date: date }),
      ]);
      const sm: Record<string,string> = {};
      for (const s of settingsRes.data || []) sm[s.key as string] = s.value as string;
      const dhSug = Array.isArray(dayHoursSugRes.data) ? (dayHoursSugRes.data as Record<string,unknown>[])[0] : dayHoursSugRes.data as Record<string,unknown> | null;
      const dayStart = (dhSug?.open_time  as string | null) ?? sm['schedule.day_start'] ?? '07:00';
      const dayEnd   = (dhSug?.close_time as string | null) ?? sm['schedule.day_end']   ?? '22:00';
      const step = (dtRes.data as Record<string,unknown>)?.grid_step_minutes as number ?? 40;

      // Find finishing type (if plan has finishing item for another type)
      let finishingType: string | null = null;
      let finishingStep = 0;
      if (client_plan_id) {
        const { data: items } = await supabase.from('crm_client_plan_items')
          .select('device_type_code,phase,sessions_left').eq('client_plan_id', client_plan_id);
        const finItem = (items || []).find((i:Record<string,unknown>) => i.phase === 'finishing' && (i.sessions_left as number) > 0);
        if (finItem) {
          finishingType = (finItem as Record<string,unknown>).device_type_code as string;
          const { data: fdt } = await supabase.from('crm_device_types').select('grid_step_minutes').eq('code', finishingType).single();
          finishingStep = (fdt as Record<string,unknown>)?.grid_step_minutes as number ?? 40;
        }
      }

      function slotMins(t: string): number {
        const [h, m] = t.split(':').map(Number); return h * 60 + m;
      }
      function minsToStr(m: number): string {
        return String(Math.floor(m / 60)).padStart(2,'0') + ':' + String(m % 60).padStart(2,'0');
      }

      const [sh, em] = [slotMins(dayStart), slotMins(dayEnd)];
      const afterMins = time ? slotMins(time) : sh;

      // Collect slots for today and tomorrow
      const dates = [date];
      const tomorrow = new Date(date + 'T00:00:00Z');
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      dates.push(tomorrow.toISOString().slice(0,10));

      // Load bookings for both dates
      const { data: allBookings } = await supabase.from('crm_bookings')
        .select('device_id,device_type_code,client_id,starts_at,ends_at,status,group_id')
        .in('booking_date', dates)
        .in('status',['booked','confirmed','attended','no_show']);

      // Load working devices
      const typeCodes = [type, ...(finishingType ? [finishingType] : [])];
      const { data: allDevices } = await supabase.from('crm_devices')
        .select('id,type_code,number').eq('branch_id', branchId).eq('status','working').in('type_code', typeCodes);

      const mainDevices = (allDevices || []).filter((d:Record<string,unknown>) => d.type_code === type);
      const finDevices  = finishingType ? (allDevices || []).filter((d:Record<string,unknown>) => d.type_code === finishingType) : [];

      function isBusy(devList: { id: string }[], startMs: number, endMs: number, clientId?: string): boolean {
        const slotStart = new Date(startMs).toISOString();
        const slotEnd   = new Date(endMs).toISOString();
        const devIds = new Set(devList.map(d => d.id));
        if (devIds.size === 0) return true; // no devices → can't book
        const busyDevIds = new Set<string>();
        for (const b of (allBookings || [])) {
          const bs = b as Record<string,unknown>;
          if (!devIds.has(bs.device_id as string)) continue;
          if ((bs.starts_at as string) < slotEnd && (bs.ends_at as string) > slotStart) {
            busyDevIds.add(bs.device_id as string);
          }
        }
        if (devIds.size === busyDevIds.size) return true; // all devices busy
        if (clientId && (allBookings || []).some((b:Record<string,unknown>) => {
          const bs = b as Record<string,unknown>;
          return bs.client_id === clientId && (bs.starts_at as string) < slotEnd && (bs.ends_at as string) > slotStart;
        })) return true;
        return false;
      }

      const suggestions: { date: string; time: string }[] = [];
      let clientId: string | undefined;
      let planWd: number[] | null = null;
      let planTf: string | null = null;
      let planTt: string | null = null;
      if (client_plan_id) {
        const { data: cp } = await supabase.from('crm_client_plans')
          .select('client_id,allowed_weekdays,time_from,time_to').eq('id', client_plan_id).single();
        if (cp) {
          clientId = (cp as Record<string,unknown>).client_id as string;
          planWd = (cp as Record<string,unknown>).allowed_weekdays as number[] | null;
          planTf = (cp as Record<string,unknown>).time_from as string | null;
          planTt = (cp as Record<string,unknown>).time_to   as string | null;
        }
      }

      outer: for (const d of dates) {
        // Skip dates that don't match plan weekday restriction
        if (planWd && planWd.length > 0 && planWd.length < 7) {
          const dow = new Date(d + 'T12:00:00').getDay();
          const wd  = dow === 0 ? 7 : dow;
          if (!planWd.includes(wd)) continue;
        }
        const isToday = d === date;
        const rStart = planTf ? Math.max(sh, slotMins(planTf.slice(0,5))) : sh;
        const rEnd   = planTt ? Math.min(em, slotMins(planTt.slice(0,5))) : em;
        for (let t = rStart; t <= rEnd; t += step) {
          if (isToday && t < afterMins + step) continue; // skip current and past slots
          const slotMs  = new Date(`${d}T${minsToStr(t)}:00+05:00`).getTime();
          const slotEndMs = slotMs + step * 60_000;
          if (isBusy(mainDevices, slotMs, slotEndMs, clientId)) continue;
          if (finishingType && finDevices.length) {
            const finMs    = slotEndMs;
            const finEndMs = finMs + finishingStep * 60_000;
            const dayEndMs = new Date(`${d}T${dayEnd}:00+05:00`).getTime();
            if (finEndMs > dayEndMs) continue;
            if (isBusy(finDevices, finMs, finEndMs, clientId)) continue;
          }
          suggestions.push({ date: d, time: minsToStr(t) });
          if (suggestions.length >= 3) break outer;
        }
      }

      res.json(suggestions);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Schedule: day notes ──────────────────────────────────────────────────────

  r.get('/kviz/api/crm/schedule/notes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { date } = req.query as Record<string, string>;
      if (!date) { res.status(400).json({ error: 'date обязателен' }); return; }
      const { data, error } = await supabase.from('crm_schedule_notes')
        .select('id,text,author,author_user_id,created_at,edited')
        .eq('branch_id', branchId).eq('note_date', date).eq('is_deleted', false)
        .order('created_at', { ascending: true });
      if (error) { console.error('notes get:', error); res.status(500).json({ error: 'Не удалось загрузить заметки' }); return; }
      const userId = session.id;
      res.json((data || []).map(n => ({ ...n, can_edit: n.author_user_id === userId || session.role === 'admin' })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/schedule/notes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { date, text } = req.body as Record<string, string>;
      if (!date) { res.status(400).json({ error: 'date обязателен' }); return; }
      const trimmed = (text ?? '').trim();
      if (!trimmed) { res.status(400).json({ error: 'Напишите текст заметки' }); return; }
      if (trimmed.length > 1000) { res.status(400).json({ error: 'Заметка длиннее 1000 символов' }); return; }
      const { data, error } = await supabase.from('crm_schedule_notes').insert({
        branch_id: branchId, note_date: date, text: trimmed,
        author: session.display_name, author_user_id: session.id,
      }).select().single();
      if (error) { console.error('notes post:', error); res.status(500).json({ error: 'Не удалось сохранить заметку' }); return; }
      await writeAudit('schedule_note', (data as Record<string,unknown>).id as string, 'create', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/schedule/notes/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    try {
      const trimmed = ((req.body as Record<string, string>).text ?? '').trim();
      if (!trimmed) { res.status(400).json({ error: 'Напишите текст заметки' }); return; }
      if (trimmed.length > 1000) { res.status(400).json({ error: 'Заметка длиннее 1000 символов' }); return; }
      const { data: existing } = await supabase.from('crm_schedule_notes').select('author_user_id').eq('id', req.params.id).eq('is_deleted', false).single();
      if (!existing) { res.status(404).json({ error: 'Заметка не найдена' }); return; }
      if ((existing as Record<string,unknown>).author_user_id !== session.id && session.role !== 'admin') {
        res.status(403).json({ error: 'Можно изменить только свою заметку' }); return;
      }
      const { error } = await supabase.from('crm_schedule_notes').update({ text: trimmed, edited: true }).eq('id', req.params.id);
      if (error) { console.error('notes patch:', error); res.status(500).json({ error: 'Не удалось обновить заметку' }); return; }
      await writeAudit('schedule_note', req.params.id, 'update', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/schedule/notes/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    try {
      const { data: existing } = await supabase.from('crm_schedule_notes').select('author_user_id').eq('id', req.params.id).eq('is_deleted', false).single();
      if (!existing) { res.status(404).json({ error: 'Заметка не найдена' }); return; }
      if ((existing as Record<string,unknown>).author_user_id !== session.id && session.role !== 'admin') {
        res.status(403).json({ error: 'Можно удалить только свою заметку' }); return;
      }
      const { error } = await supabase.from('crm_schedule_notes').update({ is_deleted: true }).eq('id', req.params.id);
      if (error) { console.error('notes delete:', error); res.status(500).json({ error: 'Не удалось удалить заметку' }); return; }
      await writeAudit('schedule_note', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client auto-labels settings ───────────────────────────────────────────────

  r.get('/kviz/api/crm/client-auto-labels', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client_tags', 'view', session)) return;
    try {
      const { data, error } = await supabase.from('crm_client_auto_labels')
        .select('code,name,short_name,color,sort,is_active,params,emoji,card_style,description,appear_text,disappear_text').eq('is_archived', false).order('sort');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/client-auto-labels/:code', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.client_tags', 'edit', session)) return;
    try {
      const code = req.params.code;
      const b = req.body as Record<string, unknown>;

      const upd: Record<string, unknown> = {};
      if (b.name !== undefined) {
        const name = String(b.name).trim();
        if (!name || name.length > 40) { res.status(400).json({ error: 'Укажите название (1–40 символов)' }); return; }
        upd.name = name;
      }
      if (b.short_name !== undefined) {
        const sn = String(b.short_name).trim();
        if (!sn || sn.length > 12) { res.status(400).json({ error: 'Короткое название: 1–12 символов' }); return; }
        upd.short_name = sn;
      }
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.color !== undefined) {
        if (!/^#[0-9a-fA-F]{6}$/.test(String(b.color))) { res.status(400).json({ error: 'Неверный формат цвета' }); return; }
        upd.color = String(b.color);
      }
      if (b.sort !== undefined) upd.sort = Number(b.sort);
      if (b.emoji !== undefined) upd.emoji = b.emoji ? String(b.emoji).trim() : null;
      if (b.card_style !== undefined) {
        if (!['none','fill','outline'].includes(String(b.card_style))) { res.status(400).json({ error: 'card_style: none|fill|outline' }); return; }
        upd.card_style = String(b.card_style);
      }
      if (b.description !== undefined) upd.description = b.description ? String(b.description).trim() : null;
      if (b.appear_text !== undefined) upd.appear_text = b.appear_text ? String(b.appear_text).trim() : null;
      if (b.disappear_text !== undefined) upd.disappear_text = b.disappear_text ? String(b.disappear_text).trim() : null;

      // Validate and merge params
      if (b.params !== undefined && typeof b.params === 'object') {
        const p = b.params as Record<string, unknown>;
        const limits: Record<string, [number, number]> = {
          days: [1, 365], visits: [1, 20], sessions: [0, 20],
          kg: [0.1, 5], per_week: [1, 7], weeks: [1, 8], min_plan_days: [1, 365],
          sessions_left: [0, 50], grams: [1, 5000],
        };
        for (const [key, val] of Object.entries(p)) {
          if (key === 'mode') {
            if (!['penultimate', 'last'].includes(String(val))) { res.status(400).json({ error: 'mode: penultimate|last' }); return; }
            continue;
          }
          const lim = limits[key];
          if (!lim) continue;
          const n = Number(val);
          if (!Number.isFinite(n) || n < lim[0] || n > lim[1]) {
            res.status(400).json({ error: `Параметр «${key}» должен быть от ${lim[0]} до ${lim[1]}` });
            return;
          }
        }
        upd.params = p;
      }

      if (Object.keys(upd).length === 0) { res.status(400).json({ error: 'Нечего обновлять' }); return; }

      const { error } = await supabase.from('crm_client_auto_labels').update(upd).eq('code', code);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('client_auto_label', code, 'update', session!.display_name);
      invalidateDefsCache();
      refreshLabelCacheFull_safe(getActiveBranchId(session));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Schedule: bookings ────────────────────────────────────────────────────────

  const SCHEDULE_RPC_ERRORS: Record<string, string> = {
    BAD_PARAMS:          'Не хватает данных для записи',
    CLIENT_NOT_FOUND:    'Клиент не найден',
    IN_PAST:             'Нельзя записать на прошедший день',
    BAD_DEVICE_TYPE:     'Неизвестный вид аппарата',
    OUT_OF_HOURS:        'Время вне рабочих часов',
    DEVICE_UNAVAILABLE:  'Этот аппарат сейчас не работает',
    NO_FREE_DEVICE:      'На это время все аппараты этого вида заняты',
    PLAN_NOT_FOUND:      'Абонемент не найден у этого клиента',
    PLAN_FROZEN:         'Абонемент заморожен',
    PLAN_INACTIVE:       'Абонемент закончился или возвращён',
    PLAN_EXPIRES:        'Абонемент закончится раньше этой даты',
    TYPE_NOT_IN_PLAN:    'Этого аппарата нет в абонементе',
    DAILY_LIMIT:         'Лимит посещений на сегодня исчерпан',
    NO_SESSIONS:         'Сеансы на этот аппарат закончились (с учётом будущих записей)',
    NO_FINISHING_SLOT:   'Нет места на завершающую фазу сразу после активной',
    NOT_FREE_SERVICE:    'Эта услуга не бесплатная',
    CLIENT_BUSY:         'Клиент уже записан на это время',
    DEVICE_BUSY:         'Аппарат уже занят на это время',
    BAD_STATUS:          'Неверный статус',
    BOOKING_NOT_FOUND:   'Запись не найдена',
    BOOKING_CANCELLED:   'Запись уже отменена',
    NOT_YET:             'Отметить «Пришёл / Не пришёл» можно только в день занятия или позже',
    NOTHING_TO_CANCEL:   'Нечего отменять',
    CANNOT_MOVE:         'Перенести нельзя: по записи уже отмечено посещение',
    CLOSED_DAY:          'Филиал в этот день не работает',
    PLAN_WRONG_DAY:      'Абонемент не действует в этот день',
    PLAN_WRONG_TIME:     'Абонемент не действует в это время',
  };

  function translateScheduleRpcError(msg: string): string {
    for (const [code, text] of Object.entries(SCHEDULE_RPC_ERRORS)) {
      if (msg.includes(code)) return text;
    }
    console.error('[schedule rpc] unhandled error:', msg);
    return 'Не удалось выполнить действие, попробуйте ещё раз';
  }

  r.post('/kviz/api/crm/schedule/bookings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      // Block booking if client has unpaid debt
      if (b.client_id) {
        const { data: debtSales } = await supabase.from('crm_sales')
          .select('id,debt_amount').eq('client_id', String(b.client_id)).eq('branch_id', branchId).gt('debt_amount', 0).limit(1);
        if ((debtSales ?? []).length > 0) {
          res.status(409).json({ error: 'У клиента есть неоплаченный долг. Запись невозможна до погашения.' });
          return;
        }
        // Block if client has overdue installments
        const { data: blockDaysRow } = await supabase.from('crm_settings').select('value').eq('key', 'kassa.installment_block_days').maybeSingle();
        const blockDays = blockDaysRow ? Number((blockDaysRow as Record<string,unknown>).value ?? 3) : 3;
        const cutoff = new Date(Date.now() - blockDays * 86400_000).toISOString().slice(0, 10);
        const { data: overdueInstallments } = await supabase.from('crm_installments')
          .select('id').eq('client_id', String(b.client_id)).in('status', ['pending', 'partial']).lt('due_date', cutoff).limit(1);
        if ((overdueInstallments ?? []).length > 0) {
          res.status(409).json({ error: `У клиента есть просроченный платёж по рассрочке (более ${blockDays} дн.). Запись невозможна.` });
          return;
        }
      }
      // Check plan time restrictions (no bypass for any role)
      if (b.client_plan_id && b.date && b.time && b.kind === 'plan') {
        const ptErr = await checkPlanTime(String(b.client_plan_id), String(b.date), String(b.time));
        if (ptErr) { res.status(409).json({ error: ptErr.error, code: ptErr.code }); return; }
      }

      // Check if main plan switch is needed before booking
      const clientId = b.client_id ? String(b.client_id) : null;
      if (clientId && b.client_plan_id && b.kind === 'plan' && b.make_main === undefined) {
        const { data: clientRow } = await supabase.from('crm_clients').select('main_client_plan_id').eq('id', clientId).maybeSingle();
        const existingMainId = (clientRow as Record<string, unknown> | null)?.main_client_plan_id as string | null;
        if (existingMainId && existingMainId !== String(b.client_plan_id)) {
          const { data: mainPlan } = await supabase.from('crm_client_plans')
            .select('id,name,sessions_left,valid_until').eq('id', existingMainId)
            .in('status', ['active', 'not_activated', 'frozen']).maybeSingle();
          if (mainPlan) {
            const mp = mainPlan as Record<string, unknown>;
            const todayStr = todayUtc5();
            const { count: futureCount } = await supabase.from('crm_bookings')
              .select('id', { count: 'exact', head: true })
              .eq('client_plan_id', existingMainId).gte('booking_date', todayStr)
              .not('status', 'in', '("cancelled","late_cancel")');
            const { data: chosenPlan } = await supabase.from('crm_client_plans')
              .select('name').eq('id', String(b.client_plan_id)).maybeSingle();
            const chosenName = (chosenPlan as Record<string, unknown> | null)?.name as string ?? '?';
            res.status(409).json({
              code: 'NEED_MAIN_CONFIRM',
              main: { id: mp.id, name: mp.name, sessions_left: mp.sessions_left, valid_until: mp.valid_until, future_bookings: futureCount ?? 0 },
              chosen: { id: String(b.client_plan_id), name: chosenName },
            });
            return;
          }
        }
      }

      const payload = { ...b, created_by: session.display_name };
      delete (payload as Record<string, unknown>).make_main;
      const { data, error } = await supabase.rpc('crm_booking_create', { p: payload });
      if (error) {
        const msg = translateScheduleRpcError(error.message);
        // For NO_FINISHING_SLOT / NO_FREE_DEVICE: client calls /suggest with same params
        res.status(409).json({ error: msg, needs_suggest: error.message.includes('NO_FINISHING_SLOT') || error.message.includes('NO_FREE_DEVICE') });
        return;
      }
      await writeAudit('booking', (data as Record<string,unknown>)?.group_id as string, 'create', session.display_name);

      // Set main plan: if no main exists or make_main=true was sent
      if (clientId && b.client_plan_id && b.kind === 'plan') {
        const { data: clientRow2 } = await supabase.from('crm_clients').select('main_client_plan_id').eq('id', clientId).maybeSingle();
        const hasMain = !!(clientRow2 as Record<string, unknown> | null)?.main_client_plan_id;
        if (!hasMain || b.make_main) {
          setMainPlan(clientId, String(b.client_plan_id), session.display_name).then(() => {
            (data as Record<string, unknown>).main_set = true;
          }).catch(me => console.warn('[bookings] setMainPlan:', me));
        }
      }

      emitLive({ topic: 'schedule', date: String(b.date ?? '') });
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/schedule/bookings/:id/status', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.attend', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const newStatus = String(b.status ?? '');

      // Guard: confirmed cannot be set from UI
      if (newStatus === 'confirmed') {
        res.status(400).json({ error: 'Статус «Подтверждено» не используется' }); return;
      }

      // Guard: no_show requires session to have started
      if (newStatus === 'no_show') {
        const { data: bk } = await supabase.from('crm_bookings').select('starts_at').eq('id', req.params.id).maybeSingle();
        if (bk && new Date((bk as Record<string,unknown>).starts_at as string).getTime() > Date.now()) {
          res.status(409).json({ error: 'Сеанс ещё не начался — нельзя поставить неявку до начала' }); return;
        }
      }

      const { data, error } = await supabase.rpc('crm_booking_set_status', {
        p: { booking_id: req.params.id, status: b.status, by: session.display_name, only_this: Boolean(b.only_this) },
      });
      if (error) { res.status(409).json({ error: translateScheduleRpcError(error.message) }); return; }
      const ids = (data as Record<string,unknown> | null)?.booking_ids as string[] | undefined;
      for (const id of (ids ?? [req.params.id])) {
        await writeAudit('booking', id, `status:${b.status}`, session.display_name);
      }
      const bookingStatusBranchId = getActiveBranchId(session);
      supabase.from('crm_bookings').select('id, client_id, starts_at, device_id').in('id', (ids ?? [req.params.id])).then(r => {
        const rows = (r.data || []) as Record<string,unknown>[];
        const cids = [...new Set(rows.map(row => row.client_id as string).filter(Boolean))];
        if (cids.length && ['attended','no_show'].includes(b.status as string)) runAutomation({ clientIds: cids }).catch(console.error);
        for (const cid of cids) refreshMainPlan(cid, session.display_name).catch(() => {});
        if (['attended','no_show'].includes(b.status as string))
          for (const cid of cids) refreshLabelCacheForClient(cid, bookingStatusBranchId).catch(() => {});
        const dates = [...new Set(rows.map(row => String(row.starts_at ?? '').slice(0, 10)).filter(d => d.length === 10))];
        for (const date of dates) emitLive({ topic: 'schedule', date });
        // After attended: re-evaluate device labels without throttle (counts new session)
        if (b.status === 'attended') {
          const devIds = [...new Set(rows.map(row => row.device_id as string).filter(Boolean))];
          if (devIds.length) {
            (supabase as any).from('crm_devices').select('branch_id').in('id', devIds).then((devR: any) => {
              const bids = [...new Set(((devR.data || []) as any[]).map((d: any) => d.branch_id as string).filter(Boolean))];
              for (const bid of bids) evaluateDevices(bid).catch(console.error);
            }).catch(console.error);
          }
        }
      }, () => {});
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/schedule/bookings/:id/cancel', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const isEarlyCancel = Boolean(b.early);
      const forceEarly = Boolean(b.force_early) && session.role === 'admin';
      if (isEarlyCancel) {
        if (!canDo(session, 'schedule.cancel_early', 'edit')) { res.status(403).json({ error: 'Нет права на раннюю отмену' }); return; }
        // Verify threshold server-side
        const { data: earlyMinFlag } = await supabase.from('crm_settings').select('value').eq('key', 'lessons.early_cancel_minutes').maybeSingle();
        const earlyMinutes = Number(earlyMinFlag?.value ?? 720);
        const { data: bk } = await supabase.from('crm_bookings').select('starts_at').eq('id', req.params.id).single();
        if (bk) {
          const startsAt = new Date((bk as Record<string,unknown>).starts_at as string).getTime();
          const minutesUntil = (startsAt - Date.now()) / 60_000;
          if (minutesUntil <= earlyMinutes) {
            res.status(409).json({ error: `Ранняя отмена возможна не позднее чем за ${Math.round(earlyMinutes / 60)} ч до начала` }); return;
          }
        }
      }
      const { data, error } = await supabase.rpc('crm_booking_cancel', { p: { booking_id: req.params.id, reason: b.reason, by: session.display_name, force_early: forceEarly || isEarlyCancel, only_this: false } });
      if (error) { res.status(409).json({ error: translateScheduleRpcError(error.message) }); return; }
      const cancelledIds = (data as Record<string,unknown> | null)?.booking_ids as string[] | undefined;
      await writeAudit('booking', req.params.id, `cancel${isEarlyCancel ? ':early' : ''}`, session.display_name);
      supabase.from('crm_bookings').select('id, client_id, starts_at').in('id', (cancelledIds ?? [req.params.id])).then(r => {
        const rows = (r.data || []) as Record<string,unknown>[];
        const cids = [...new Set(rows.map(row => row.client_id as string).filter(Boolean))];
        for (const cid of cids) refreshMainPlan(cid, session.display_name).catch(() => {});
        const dates = [...new Set(rows.map(row => String(row.starts_at ?? '').slice(0, 10)).filter(d => d.length === 10))];
        for (const date of dates) emitLive({ topic: 'schedule', date });
      }, () => {});
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  interface RescheduleEffectsResult {
    touch: 'set' | 'no_lead' | 'error';
    task: 'created' | 'updated' | 'none' | 'error';
  }

  async function applyRescheduleEffects(opts: {
    bookingId: string;
    clientId: string | null;
    phone?: string | null;
    origDate: string;
    newDate: string;
    newTime?: string | null;
    clientName?: string | null;
    withTask: boolean;
    reason?: string | null;
    comment?: string | null;
    session: NonNullable<Awaited<ReturnType<typeof getSessionWithPerms>>>;
    branchId: string;
    leadId?: string | null;
  }): Promise<RescheduleEffectsResult> {
    const { bookingId, clientId, phone, origDate, newDate, newTime, clientName, withTask, reason, comment, session, branchId, leadId: passedLeadId } = opts;
    const dateChanged = newDate !== origDate;

    // ── Touch ──────────────────────────────────────────────────────────────────
    let touch: RescheduleEffectsResult['touch'] = 'no_lead';
    let foundLeadId: string | null = passedLeadId ?? null;
    if (dateChanged && !foundLeadId) {
      try {
        const { data: failStages } = await supabase.from('crm_funnel_stages').select('id').eq('kind', 'fail');
        const failIds = ((failStages ?? []) as { id: string }[]).map(s => s.id);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const baseQ = (): any => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          let q: any = supabase.from('crm_leads').select('id').eq('is_archived', false);
          if (failIds.length) q = q.not('stage_id', 'in', `(${failIds.map((id: string) => `"${id}"`).join(',')})`);
          return q.order('fb_created_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(1);
        };
        if (clientId) {
          const { data: l1 } = await baseQ().eq('client_id', clientId).eq('branch_id', branchId).maybeSingle();
          foundLeadId = (l1 as { id: string } | null)?.id ?? null;
          if (!foundLeadId) {
            const { data: l2 } = await baseQ().eq('client_id', clientId).maybeSingle();
            foundLeadId = (l2 as { id: string } | null)?.id ?? null;
          }
        }
        if (!foundLeadId && phone) {
          const digits = phone.replace(/\D/g, '').slice(-10);
          if (digits.length >= 10) {
            const { data: l3 } = await baseQ().ilike('phone', `%${digits}`).is('client_id', null).eq('branch_id', branchId).maybeSingle();
            foundLeadId = (l3 as { id: string } | null)?.id ?? null;
            if (!foundLeadId) {
              const { data: l4 } = await baseQ().ilike('phone', `%${digits}`).is('client_id', null).maybeSingle();
              foundLeadId = (l4 as { id: string } | null)?.id ?? null;
            }
          }
        }
        if (foundLeadId) {
          const { error: upErr } = await supabase.from('crm_leads').update({ next_touch_at: newDate }).eq('id', foundLeadId);
          if (upErr) { console.error('[applyRescheduleEffects] touch update', upErr.message); touch = 'error'; }
          else { emitLive({ topic: 'funnel' }); touch = 'set'; }
        }
      } catch (e) { console.error('[applyRescheduleEffects] touch', e); touch = 'error'; }
    } else if (!dateChanged) { touch = 'no_lead'; }

    // ── Task ───────────────────────────────────────────────────────────────────
    let task: RescheduleEffectsResult['task'] = 'none';
    const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' });
    const todayUTC5 = fmt.format(new Date());
    const tomorrowUTC5 = fmt.format(new Date(Date.now() + 86400_000));
    const needTask = withTask || (dateChanged && newDate !== todayUTC5 && newDate !== tomorrowUTC5);
    if (needTask) {
      try {
        const name = clientName ?? 'Клиент';
        const timePart = newTime ? newTime.slice(0, 5) : '10:00';
        const dStr = newDate.slice(8, 10) + '.' + newDate.slice(5, 7);
        const title = `Перенос: ${name}, ${dStr} ${timePart}`;
        const descParts = [reason, comment].filter(Boolean);
        const description = descParts.length ? descParts.join(': ') : null;
        const dueAt = `${newDate}T10:00:00+05:00`;

        // Find existing open task for this booking
        const { data: existingTask } = await supabase.from('staff_cards')
          .select('id')
          .eq('booking_id', bookingId).eq('source', 'booking_move')
          .eq('is_done', false).eq('is_archived', false)
          .limit(1).maybeSingle() as { data: { id: string } | null, error: unknown };

        if (existingTask?.id) {
          const { error: upErr } = await supabase.from('staff_cards').update({ title, description, due_at: dueAt }).eq('id', existingTask.id);
          if (upErr) { console.error('[applyRescheduleEffects] task update', upErr.message); task = 'error'; }
          else { emitLive({ topic: 'tasks' }); task = 'updated'; }
        } else {
          const cardId = await createCard({
            title, description, due_at: dueAt,
            assignee_ids: [session.id], created_by: session.id,
            client_id: clientId, booking_id: bookingId, lead_id: foundLeadId,
            source: 'booking_move', branch_id: branchId,
          });
          if (cardId) { emitLive({ topic: 'tasks' }); task = 'created'; }
          else task = 'error';
        }
      } catch (e) { console.error('[applyRescheduleEffects] task', e); task = 'error'; }
    }

    return { touch, task };
  }

  r.post('/kviz/api/crm/schedule/bookings/:id/move', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' });
      const todayUTC5    = fmt.format(new Date());
      const tomorrowUTC5 = fmt.format(new Date(Date.now() + 86400_000));
      let origDate = todayUTC5;
      let clientIdForEffect: string | null = null;
      let origGroupId: string | null = null;
      let origMovesCount = 0;
      if (b.date || b.time) {
        const destDate = String(b.date ?? '');
        const { data: origBk } = await supabase.from('crm_bookings').select('starts_at, client_id, phone, client_plan_id, group_id, moves_count, crm_clients!client_id(full_name)').eq('id', req.params.id).single();
        clientIdForEffect = (origBk as Record<string,unknown> | null)?.client_id as string | null;
        origDate = origBk ? String((origBk as Record<string,unknown>).starts_at).slice(0, 10) : todayUTC5;
        origGroupId = (origBk as Record<string,unknown> | null)?.group_id as string | null;
        origMovesCount = Number((origBk as Record<string,unknown> | null)?.moves_count ?? 0);
        const isTodayOrTomorrow = (d: string) => d === todayUTC5 || d === tomorrowUTC5;
        const needsRight = !(isTodayOrTomorrow(destDate || origDate) && isTodayOrTomorrow(origDate));
        const hasRescheduleRight = allow(session, 'schedule.reschedule', 'edit', 'schedule.reschedule_future', 'edit');
        if (needsRight && !hasRescheduleRight) {
          res.status(403).json({ error: 'На другой день переносит управляющий. Нажмите «Перенести и поставить задачу»' });
          return;
        }
        if (origMovesCount >= 1 && !hasRescheduleRight) {
          res.status(409).json({ error: 'Запись уже переносили. Второй перенос делает управляющий' });
          return;
        }
        const moveCpId = (origBk as Record<string,unknown> | null)?.client_plan_id as string | null;
        const origTime = String((origBk as Record<string,unknown> | null)?.starts_at ?? '').slice(11, 16);
        const moveDate = b.date ? String(b.date) : origDate;
        const moveTime = b.time ? String(b.time) : origTime;
        if (moveCpId && moveDate && moveTime) {
          const ptErr = await checkPlanTime(moveCpId, moveDate, moveTime);
          if (ptErr) { res.status(409).json({ error: ptErr.error, code: ptErr.code }); return; }
        }
      }
      const { data, error } = await supabase.rpc('crm_booking_move', { p: { booking_id: req.params.id, date: b.date, time: b.time, device_id: b.device_id ?? null } });
      if (error) {
        res.status(409).json({ error: translateScheduleRpcError(error.message) }); return;
      }
      await writeAudit('booking', req.params.id, 'move', session.display_name);
      if (b.date || b.time) {
        if (origGroupId) {
          await supabase.from('crm_bookings').update({ moves_count: origMovesCount + 1 }).eq('group_id', origGroupId);
        } else {
          await supabase.from('crm_bookings').update({ moves_count: origMovesCount + 1 }).eq('id', req.params.id);
        }
      }
      const newDate = String(b.date ?? origDate);
      let effects: RescheduleEffectsResult = { touch: 'no_lead', task: 'none' };
      if (b.date) {
        const { data: bkForEffect } = await supabase.from('crm_bookings')
          .select('client_id, phone, crm_clients!client_id(full_name)').eq('id', req.params.id).maybeSingle();
        const bk2 = bkForEffect as Record<string,unknown> | null;
        const cid = bk2?.client_id as string | null;
        const ph  = bk2?.phone as string | null;
        const cname = (bk2?.crm_clients as Record<string,unknown> | null)?.full_name as string | null;
        effects = await applyRescheduleEffects({
          bookingId: req.params.id, clientId: cid, phone: ph, clientName: cname,
          origDate, newDate, newTime: b.time ? String(b.time) : null,
          withTask: false, branchId, session,
        });
      }
      emitLive({ topic: 'schedule', date: origDate });
      if (newDate !== origDate) emitLive({ topic: 'schedule', date: newDate });
      res.json({ ...(Array.isArray(data) ? { data } : (data ?? {})), touch: effects.touch, task: effects.task });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/schedule/bookings/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.note    !== undefined) upd.note    = b.note;
      if (b.trainer !== undefined) upd.trainer = b.trainer;
      if (!Object.keys(upd).length) { res.status(400).json({ error: 'Нечего обновлять' }); return; }
      const onlyThis = Boolean(b.only_this);
      const { data: bk } = await supabase.from('crm_bookings').select('group_id, starts_at').eq('id', req.params.id).single();
      const groupId = (bk as Record<string,unknown> | null)?.group_id as string | null;
      const bkDate  = String((bk as Record<string,unknown> | null)?.starts_at ?? '').slice(0, 10);
      let bookingIds = [req.params.id];
      if (!onlyThis && groupId) {
        const { data: grp } = await supabase.from('crm_bookings')
          .select('id').eq('group_id', groupId).not('status', 'in', '("cancelled","late_cancel")');
        if (grp?.length) bookingIds = (grp as { id: string }[]).map(bx => bx.id);
      }
      for (const bid of bookingIds) {
        const { error } = await supabase.from('crm_bookings').update(upd).eq('id', bid);
        if (error) { res.status(500).json({ error: error.message }); return; }
      }
      emitLive({ topic: 'schedule', date: bkDate });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/schedule/bookings/:id/move-with-task', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.date || !b.time) { res.status(400).json({ error: 'Укажите дату и время' }); return; }
      const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' });
      const origDate = fmt.format(new Date());
      const { data: origBk } = await supabase.from('crm_bookings')
        .select('starts_at, client_id, phone, client_plan_id, group_id, moves_count, crm_clients!client_id(full_name)').eq('id', req.params.id).single();
      const origBkR = origBk as Record<string,unknown> | null;
      const origDateActual = origBkR ? String(origBkR.starts_at).slice(0, 10) : origDate;
      const clientId = origBkR?.client_id as string | null;
      const phone    = origBkR?.phone as string | null;
      const clientName = (origBkR?.crm_clients as Record<string,unknown> | null)?.full_name as string | null;
      const mwtCpId = origBkR?.client_plan_id as string | null;
      const mwtGroupId = origBkR?.group_id as string | null;
      const mwtMovesCount = Number(origBkR?.moves_count ?? 0);
      const hasRescheduleRightMwt = allow(session, 'schedule.reschedule', 'edit', 'schedule.reschedule_future', 'edit');
      if (mwtMovesCount >= 1 && !hasRescheduleRightMwt) {
        res.status(409).json({ error: 'Запись уже переносили. Второй перенос делает управляющий' });
        return;
      }
      if (mwtCpId) {
        const ptErr = await checkPlanTime(mwtCpId, String(b.date), String(b.time));
        if (ptErr) { res.status(409).json({ error: ptErr.error, code: ptErr.code }); return; }
      }
      const { data, error } = await supabase.rpc('crm_booking_move', { p: { booking_id: req.params.id, date: b.date, time: b.time, device_id: b.device_id ?? null } });
      if (error) { res.status(409).json({ error: translateScheduleRpcError(error.message) }); return; }
      if (mwtGroupId) {
        await supabase.from('crm_bookings').update({ moves_count: mwtMovesCount + 1 }).eq('group_id', mwtGroupId);
      } else {
        await supabase.from('crm_bookings').update({ moves_count: mwtMovesCount + 1 }).eq('id', req.params.id);
      }
      const reason = b.reason ? String(b.reason) : null;
      const comment = b.comment ? String(b.comment) : null;
      const auditDetail = [reason, comment].filter(Boolean).join(': ');
      const effects = await applyRescheduleEffects({
        bookingId: req.params.id, clientId, phone, clientName,
        origDate: origDateActual, newDate: String(b.date), newTime: String(b.time),
        withTask: true, reason, comment, branchId, session,
      });
      await writeAudit('booking', req.params.id, `move_with_task${auditDetail ? ': ' + auditDetail : ''}`, session.display_name);
      emitLive({ topic: 'schedule', date: origDateActual });
      const newDate = String(b.date);
      if (newDate !== origDateActual) emitLive({ topic: 'schedule', date: newDate });
      res.json({ ...(Array.isArray(data) ? { data } : (data ?? {})), touch: effects.touch, task: effects.task });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Overdue bookings (для попапа неявки)
  r.get('/kviz/api/crm/schedule/overdue-bookings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.main', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { data: enabledFlag } = await supabase.from('crm_settings').select('value').eq('key', 'schedule.noshow_popup_enabled').maybeSingle();
      if (enabledFlag?.value === false || enabledFlag?.value === 'false') { res.json([]); return; }
      const { data: minFlag } = await supabase.from('crm_settings').select('value').eq('key', 'schedule.noshow_popup_minutes').maybeSingle();
      const popupMinutes = Number(minFlag?.value ?? 60);
      const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' });
      const today = fmt.format(new Date());
      const thresholdISO = new Date(Date.now() - popupMinutes * 60_000).toISOString();
      const { data: bkgs } = await supabase.from('crm_bookings')
        .select('id,group_id,starts_at,booking_date,client_id,device_type_code,client_plan_id,session_no,sessions_total,moves_count,crm_clients(full_name,phone)')
        .eq('branch_id', branchId).eq('booking_date', today)
        .in('status', ['booked', 'confirmed'])
        .lte('starts_at', thresholdISO)
        .order('starts_at', { ascending: true });
      const seenGroups = new Set<string>();
      const result: Record<string,unknown>[] = [];
      for (const b of ((bkgs ?? []) as Record<string,unknown>[])) {
        const gid = b.group_id as string;
        if (!seenGroups.has(gid)) { seenGroups.add(gid); result.push(b); }
      }
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/schedule/bookings/:id/labels', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'schedule.book', 'edit', session)) return;
    try {
      const { tag_ids } = req.body as { tag_ids: string[] };
      if (!Array.isArray(tag_ids)) { res.status(400).json({ error: 'tag_ids должен быть массивом' }); return; }
      // Apply to all non-cancelled bookings in the same group
      const { data: bk } = await supabase.from('crm_bookings').select('group_id, starts_at').eq('id', req.params.id).single();
      const groupId = (bk as Record<string,unknown> | null)?.group_id as string | null;
      const bkDate  = String((bk as Record<string,unknown> | null)?.starts_at ?? '').slice(0, 10);
      let bookingIds = [req.params.id];
      if (groupId) {
        const { data: grp } = await supabase.from('crm_bookings')
          .select('id').eq('group_id', groupId).not('status', 'in', '("cancelled","late_cancel")');
        if (grp?.length) bookingIds = (grp as { id: string }[]).map(b => b.id);
      }
      for (const bid of bookingIds) {
        await supabase.from('crm_booking_tag_links').delete().eq('booking_id', bid);
      }
      if (tag_ids.length) {
        const rows = bookingIds.flatMap(bid =>
          tag_ids.map(tid => ({ booking_id: bid, tag_id: tid }))
        );
        await supabase.from('crm_booking_tag_links').insert(rows);
      }
      emitLive({ topic: 'schedule', date: bkDate });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── CRM lifecycle (plan activation/expiry) ────────────────────────────────────

  r.post('/kviz/api/crm/lifecycle', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const result = await runCrmLifecycle();
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Fitbase history import (admin, from UI) ───────────────────────────────────

  r.post('/kviz/api/crm/fitbase-history-import', async (req, res) => {
    if (!requireAdmin(req, res)) return;

    // In-memory guard (fast path)
    if (getHistoryImportJob()?.status === 'running') {
      res.status(409).json({ error: 'Импорт уже идёт', ...getHistoryImportJob() }); return;
    }

    // DB guard: stale 'running' run from before server restart → mark as error
    const { data: staleRuns } = await supabase
      .from('crm_fitbase_import_runs').select('id').eq('status', 'running');
    if (staleRuns?.length) {
      await supabase.from('crm_fitbase_import_runs')
        .update({ status: 'error', finished_at: new Date().toISOString() })
        .eq('status', 'running');
      console.log(`[history-import] marked ${staleRuns.length} stale running run(s) as error`);
    }

    const kind = (req.body?.kind === 'nightly' ? 'nightly' : 'full') as 'full' | 'nightly';
    const rawIds = req.body?.client_ids;
    const clientIds: number[] | undefined = Array.isArray(rawIds) ? rawIds.map(Number).filter(Boolean) : undefined;
    const job = startHistoryImport(kind);
    if (!job) { res.status(409).json({ error: 'Импорт уже идёт', ...getHistoryImportJob() }); return; }
    console.log(`[history-import] started kind=${kind} client_ids=${clientIds?.join(',') ?? 'all'}`);
    res.json({ status: 'started', kind, client_ids: clientIds ?? null });
    runFitbaseHistoryImport(kind, clientIds).catch(e => {
      const j = getHistoryImportJob();
      if (j) { j.status = 'error'; j.errors.push(String(e)); }
      console.error('[history-import] unhandled rejection:', String(e));
    });
  });

  r.get('/kviz/api/crm/fitbase-history-import/status', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const job = getHistoryImportJob();
    if (job) { res.json(job); return; }
    // Server restarted — fall back to last DB run
    const { data } = await supabase
      .from('crm_fitbase_import_runs')
      .select('*')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    res.json(data ?? { status: 'idle' });
  });

  // ── FB Sync: bookings import ─────────────────────────────────────────────────

  r.post('/kviz/api/crm/fb-sync/bookings/start', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    if (getBookingsImportJob()?.status === 'running') {
      res.status(409).json({ error: 'Импорт уже идёт', ...getBookingsImportJob() }); return;
    }
    const job = startBookingsImport();
    if (!job) { res.status(409).json({ error: 'Импорт уже идёт' }); return; }
    console.log('[bookings-import] started from UI');
    res.json({ status: 'started' });
    runBookingsImport().catch(e => {
      const j = getBookingsImportJob();
      if (j) { j.status = 'error'; j.errors.push(String(e)); }
      console.error('[bookings-import] unhandled rejection:', String(e));
    });
  });

  r.get('/kviz/api/crm/fb-sync/bookings/status', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'view', session)) return;
    const job = getBookingsImportJob();
    res.json(job ?? { status: 'idle' });
  });

  r.post('/kviz/api/crm/fb-sync/bookings/reset-checkpoint', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    if (getBookingsImportJob()?.status === 'running') {
      res.status(409).json({ error: 'Нельзя сбросить во время импорта' }); return;
    }
    await resetBookingsCheckpoint();
    res.json({ ok: true });
  });

  // ── Fitbase disabled flag (Part 1) ───────────────────────────────────────────

  r.get('/kviz/api/crm/settings/fitbase-status', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'view', session)) return;
    const { data } = await supabase.from('crm_settings').select('value').eq('branch_id', BRANCH_ID /* ASTANA-ONLY */).eq('key', 'fitbase.disabled').maybeSingle();
    const { data: meta } = await supabase.from('crm_settings').select('value').eq('branch_id', BRANCH_ID /* ASTANA-ONLY */).eq('key', 'fitbase.disabled_meta').maybeSingle();
    res.json({
      disabled: data?.value === 'true' || data?.value === true,
      meta: meta?.value ?? null,
    });
  });

  r.post('/kviz/api/crm/settings/fitbase-disable', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    try {
      const actor = session!.display_name;
      const meta = { disabled_at: new Date().toISOString(), disabled_by: actor };
      await supabase.from('crm_settings').upsert({ branch_id: BRANCH_ID /* ASTANA-ONLY */, key: 'fitbase.disabled', value: 'true' }, { onConflict: 'branch_id,key' });
      await supabase.from('crm_settings').upsert({ branch_id: BRANCH_ID /* ASTANA-ONLY */, key: 'fitbase.disabled_meta', value: meta }, { onConflict: 'branch_id,key' });
      await writeAudit('crm_settings', BRANCH_ID /* ASTANA-ONLY */, 'fitbase.disabled=true', actor);
      const { invalidateFbDisabledCache } = await import('../core/featureFlags');
      invalidateFbDisabledCache();
      res.json({ ok: true, meta });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/settings/fitbase-enable', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    const b = req.body as Record<string, unknown>;
    if (!b.confirm) { res.status(400).json({ error: 'Требуется подтверждение (confirm: true)' }); return; }
    try {
      const actor = session!.display_name;
      await supabase.from('crm_settings').upsert({ branch_id: BRANCH_ID /* ASTANA-ONLY */, key: 'fitbase.disabled', value: 'false' }, { onConflict: 'branch_id,key' });
      await writeAudit('crm_settings', BRANCH_ID /* ASTANA-ONLY */, 'fitbase.disabled=false', actor);
      const { invalidateFbDisabledCache } = await import('../core/featureFlags');
      invalidateFbDisabledCache();
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Fitbase sales mirror (Part 3) ─────────────────────────────────────────────

  r.post('/kviz/api/crm/fb-sync/sales-mirror/start', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    const { mirrorFitbaseOpsToCrm } = await import('../jobs/fitbaseSalesMirror');
    res.json({ status: 'started' });
    mirrorFitbaseOpsToCrm().catch(console.error);
  });

  // ── Clients import (Part 4) ───────────────────────────────────────────────────

  r.post('/kviz/api/crm/fb-sync/clients/start', (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (fitbaseImportJob?.status === 'running') {
      res.status(409).json({ error: 'Импорт уже идёт', ...fitbaseImportJob }); return;
    }
    fitbaseImportJob = { status: 'running', total: 0, processed: 0, added: 0, updated: 0, skipped: 0, errors: [] };
    res.json({ status: 'started' });
    runFitbaseImport().catch(e => {
      if (fitbaseImportJob) { fitbaseImportJob.status = 'error'; fitbaseImportJob.errors.push(String(e)); }
    });
  });

  r.get('/kviz/api/crm/fb-sync/clients/status', (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!fitbaseImportJob) { res.json({ status: 'idle' }); return; }
    res.json(fitbaseImportJob);
  });

  // ── Client manager name (Part 7) ──────────────────────────────────────────────

  r.get('/kviz/api/crm/clients/:id/manager', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data: client } = await supabase.from('crm_clients')
        .select('manager_user_id').eq('id', req.params.id).maybeSingle();
      if (!client?.manager_user_id) { res.json({ manager_name: null }); return; }
      const { data: user } = await supabase.from('app_users')
        .select('display_name').eq('id', client.manager_user_id as string).maybeSingle();
      res.json({ manager_name: (user as Record<string,unknown> | null)?.display_name ?? null });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── InBody ↔ CRM client link ──────────────────────────────────────────────────

  r.get('/kviz/api/crm/inbody-link-stats', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const stats = await getLinkStats();
      res.json(stats);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/inbody-link-auto', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const result = await linkBodyClients();
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/body-clients/:id/link', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.crm_client_id) { res.status(400).json({ error: 'crm_client_id required' }); return; }
      const { data: client } = await supabase.from('crm_clients').select('id').eq('id', b.crm_client_id as string).eq('is_deleted', false).maybeSingle();
      if (!client) { res.status(404).json({ error: 'Клиент CRM не найден' }); return; }
      const { error } = await supabase.from('body_clients')
        .update({ crm_client_id: b.crm_client_id, crm_link_method: 'manual' })
        .eq('id', Number(req.params.id));
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/body-clients/:id/unlink', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { error } = await supabase.from('body_clients')
        .update({ crm_client_id: null, crm_link_method: null })
        .eq('id', Number(req.params.id));
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Backfill: create/link body_clients pairs for all CRM clients that don't have one
  r.post('/kviz/api/crm/body-clients/backfill', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const execute = (req.body as Record<string, unknown>).execute === true;

      // Find all crm_clients without a body_clients pair
      const allCrm = await fetchAll((off, lim) =>
        supabase.from('crm_clients').select('id,full_name,phone,fitbase_client_id')
          .eq('is_deleted', false).eq('branch_id', branchId).range(off, off + lim - 1),
      ) as Record<string, unknown>[];

      const { data: linked } = await supabase.from('body_clients')
        .select('crm_client_id').not('crm_client_id', 'is', null);
      const linkedIds = new Set((linked || []).map((b: Record<string,unknown>) => String(b.crm_client_id)));

      const unlinked = allCrm.filter(c => !linkedIds.has(String(c.id)));

      if (!execute) {
        // Preview only
        const phones = unlinked.map(c => c.phone as string | null).filter(Boolean) as string[];
        const fitIds = unlinked.map(c => c.fitbase_client_id as number | null).filter(Boolean) as number[];
        const [byPhone, byFit] = await Promise.all([
          phones.length ? supabase.from('body_clients').select('id,phone_digits').in('phone_digits', phones).is('crm_client_id', null).neq('crm_link_method', 'manual') : Promise.resolve({ data: [] }),
          fitIds.length ? supabase.from('body_clients').select('id,fitbase_client_id').in('fitbase_client_id', fitIds).is('crm_client_id', null).neq('crm_link_method', 'manual') : Promise.resolve({ data: [] }),
        ]);
        const matchedPhones = new Set((byPhone.data || []).map((b: Record<string,unknown>) => String(b.phone_digits)));
        const matchedFits   = new Set((byFit.data   || []).map((b: Record<string,unknown>) => Number(b.fitbase_client_id)));
        let byPhoneCount = 0, byFitCount = 0, newCount = 0;
        for (const c of unlinked) {
          if (c.phone && matchedPhones.has(String(c.phone))) byPhoneCount++;
          else if (c.fitbase_client_id && matchedFits.has(Number(c.fitbase_client_id))) byFitCount++;
          else newCount++;
        }
        res.json({ execute: false, total: unlinked.length, by_phone: byPhoneCount, by_fitbase_id: byFitCount, new_records: newCount });
        return;
      }

      await batchEnsureBodyClients(unlinked.map(c => String(c.id)));
      res.json({ execute: true, processed: unlinked.length });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Client summary (LTV, active plan, visits, tags, inbody, measures) ──────────

  r.get('/kviz/api/crm/clients/:id/summary', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const clientId = req.params.id;

      // Client base info
      const { data: client } = await supabase.from('crm_clients')
        .select('phone,profile_complete,birth_date,gender,height_cm,gender_qr_ignored').eq('id', clientId).single();

      // Cash/cashless payment method IDs for LTV
      const { data: pmRows } = await supabase.from('crm_payment_methods').select('id').in('kind', ['cash', 'cashless']);
      const pmIds = (pmRows ?? []).map((m: Record<string,unknown>) => m.id as string);

      // Sale IDs for client
      const { data: salesRows } = await supabase.from('crm_sales').select('id').eq('client_id', clientId);
      const saleIds = (salesRows ?? []).map((s: Record<string,unknown>) => s.id as string);

      // Parallel queries
      const [activePlanRes, visitsRes, bodyRes, salePayRes, refundIdRes, bookingsRes] = await Promise.all([
        supabase.from('crm_client_plans')
          .select('id,name,plan_id,status,valid_until,sessions_left,source,freeze_days_used')
          .eq('client_id', clientId).in('status', ['active', 'not_activated'])
          .order('purchased_at', { ascending: false }).limit(1),
        supabase.from('crm_visit_history').select('visit_at,status').eq('client_id', clientId),
        supabase.from('body_clients').select('id,phone_digits').eq('crm_client_id', clientId).limit(1),
        saleIds.length && pmIds.length
          ? supabase.from('crm_sale_payments').select('amount').in('sale_id', saleIds).in('payment_method_id', pmIds)
          : Promise.resolve({ data: [] as Record<string,unknown>[] }),
        saleIds.length
          ? supabase.from('crm_refunds').select('id').in('sale_id', saleIds)
          : Promise.resolve({ data: [] as Record<string,unknown>[] }),
        supabase.from('crm_bookings').select('booking_date,status').eq('client_id', clientId).eq('status','attended'),
      ]);

      // LTV: cash/cashless sale payments − refund payments
      const salesPayTotal = ((salePayRes as { data: Record<string,unknown>[] | null }).data ?? [])
        .reduce((s: number, r) => s + Number(r.amount ?? 0), 0);
      const refundIds = ((refundIdRes as { data: Record<string,unknown>[] | null }).data ?? []).map(r => r.id as string);
      let refundPayTotal = 0;
      if (refundIds.length && pmIds.length) {
        const { data: rfp } = await supabase.from('crm_refund_payments')
          .select('amount').in('refund_id', refundIds).in('payment_method_id', pmIds);
        refundPayTotal = (rfp ?? []).reduce((s: number, r: Record<string,unknown>) => s + Number(r.amount ?? 0), 0);
      }
      const ltv = salesPayTotal - refundPayTotal;

      // Active plan
      const activePlanRaw = (activePlanRes.data ?? [])[0] as Record<string,unknown> | null ?? null;
      let activePlanWithName: Record<string,unknown> | null = activePlanRaw;
      if (activePlanRaw?.plan_id) {
        const { data: planRow } = await supabase.from('crm_plans')
          .select('name,freeze_days').eq('id', activePlanRaw.plan_id as string).single();
        if (planRow) activePlanWithName = { ...activePlanRaw,
          plan_name: (planRow as Record<string,unknown>).name,
          freeze_days: (planRow as Record<string,unknown>).freeze_days };
      } else if (activePlanRaw?.name) {
        activePlanWithName = { ...activePlanRaw, plan_name: activePlanRaw.name };
      }
      if (activePlanRaw?.id) {
        const bal = (await getPlanBalances([activePlanRaw.id as string])).get(activePlanRaw.id as string);
        if (bal) activePlanWithName = { ...activePlanWithName!, sessions_left: bal.sessions_left, sessions_total: bal.sessions_total, sessions_used: bal.sessions_used, is_unlimited: bal.is_unlimited };
      }

      // Visits: crm_visit_history attended + crm_bookings attended
      const attendedHistory = (visitsRes.data ?? []).filter((v: Record<string,unknown>) => v.status === 'attended');
      const attendedBookings = (bookingsRes.data ?? []) as Record<string,unknown>[];
      const visits_attended_total = attendedHistory.length + attendedBookings.length;
      const historyDates = attendedHistory.map((v: Record<string,unknown>) => v.visit_at as string | null).filter(Boolean) as string[];
      const bookingDates = attendedBookings.map((v: Record<string,unknown>) => v.booking_date as string | null).filter(Boolean) as string[];
      const sortedDates = [...historyDates, ...bookingDates].sort();
      const last_visit_at = sortedDates.length ? sortedDates[sortedDates.length - 1] : null;

      // Body client
      const bodyClient = (bodyRes.data ?? [])[0] as Record<string,unknown> | undefined;
      const body_client_id = bodyClient?.id ?? null;
      const bodyPhoneDigits = bodyClient?.phone_digits as string | null ?? null;

      // InBody: query by phone_digits (fallback: use crm_client.phone directly)
      const phoneForInBody = bodyPhoneDigits ?? (client?.phone as string | null ?? null);
      let inbody_last: string | null = null;
      let inbody_latest: Record<string,unknown> | null = null;
      let inbody_prev: Record<string,unknown> | null = null;
      let inbody_count = 0;
      let inbody_first: string | null = null;
      if (phoneForInBody) {
        const { data: ibRows, error: ibErr } = await supabase.from('inbody_tests')
          .select('tested_at,weight,pbf,smm,ffm,vfl,bfm,bmi,bmr,whr,inbody_score,data,gender,age,height,source')
          .eq('phone_digits', phoneForInBody).order('tested_at', { ascending: false }).limit(2);
        if (ibErr) console.error('[summary] inbody_tests error client_id:', clientId, ibErr.message);
        inbody_count = (ibRows ?? []).length;
        if (ibRows?.[0]) { inbody_last = (ibRows[0] as Record<string,unknown>).tested_at as string; inbody_latest = ibRows[0] as Record<string,unknown>; }
        if (ibRows?.[1]) inbody_prev = ibRows[1] as Record<string,unknown>;
        if (ibRows && ibRows.length > 0) inbody_first = (ibRows[ibRows.length - 1] as Record<string,unknown>).tested_at as string;
      }

      // Measures: latest + first + all points via body_measurements (linked by body_clients.id)
      const ZONE_SEL = 'neck,chest,arm_l,arm_r,waist,belly,glutes,thigh_l,thigh_r,shin_l,shin_r';
      let measure_last: string | null = null;
      let measure_latest: Record<string,unknown> | null = null;
      let measure_first: Record<string,unknown> | null = null;
      let measure_count = 0;
      let measure_points: { measured_at: string; total_cm: number }[] = [];
      if (body_client_id) {
        const [mLatestRes, mFirstRes, mAllRes] = await Promise.all([
          supabase.from('body_measurements').select(`measured_at,total_cm,weight,${ZONE_SEL}`).eq('client_id', body_client_id as string).order('measured_at', { ascending: false }).limit(1),
          supabase.from('body_measurements').select(`measured_at,total_cm,weight,${ZONE_SEL}`).eq('client_id', body_client_id as string).order('measured_at', { ascending: true }).limit(1),
          supabase.from('body_measurements').select('measured_at,total_cm').eq('client_id', body_client_id as string).order('measured_at', { ascending: true }),
        ]);
        if (mLatestRes.data?.[0]) { measure_last = (mLatestRes.data[0] as Record<string,unknown>).measured_at as string; measure_latest = mLatestRes.data[0] as Record<string,unknown>; }
        if (mFirstRes.data?.[0] && measure_last && (mFirstRes.data[0] as Record<string,unknown>).measured_at !== measure_last) measure_first = mFirstRes.data[0] as Record<string,unknown>;
        measure_points = ((mAllRes.data ?? []) as Record<string,unknown>[]).map(r => ({ measured_at: r.measured_at as string, total_cm: Number(r.total_cm ?? 0) }));
        measure_count = measure_points.length;
      }

      // Auto labels
      const extrasForSummary = new Map<string, ClientExtraData>([
        [clientId, { profile_complete: client?.profile_complete as boolean, birth_date: client?.birth_date as string | null }],
      ]);
      const autoLabelsMap = await batchAutoLabelsToday([clientId], extrasForSummary);
      const auto_labels = autoLabelsMap.get(clientId) ?? [];

      // Personal tags
      const { data: tagLinks } = await supabase.from('crm_client_tag_links').select('tag_id').eq('client_id', clientId);
      const tagIds = (tagLinks ?? []).map((l: Record<string,unknown>) => l.tag_id as string);
      let personal_tags: Record<string,unknown>[] = [];
      if (tagIds.length) {
        const { data: ts } = await supabase.from('crm_client_tags').select('id,name,color').in('id', tagIds).eq('is_active', true).eq('is_archived', false);
        personal_tags = (ts ?? []) as Record<string,unknown>[];
      }

      // Compute gender conflict: last QR test gender differs from card gender and isn't ignored
      let gender_conflict: { card: string; qr: string } | null = null;
      if (inbody_latest) {
        const il = inbody_latest as Record<string,unknown>;
        const qrGender = il.gender as string | null;
        const qrSrc = il.source as string | null;
        const cl = client as Record<string,unknown> | null;
        const cardGender = cl?.gender as string | null;
        const genderQrIgnored = cl?.gender_qr_ignored as string | null;
        if (qrGender && cardGender && qrSrc === 'qr' && cardGender !== qrGender && genderQrIgnored !== qrGender)
          gender_conflict = { card: cardGender, qr: qrGender };
      }

      res.json({
        ltv, active_plan: activePlanWithName, visits_attended_total, last_visit_at,
        inbody_last, inbody_latest, inbody_prev, inbody_count, inbody_first,
        measure_last, measure_latest, measure_first, measure_count, measure_points, body_client_id,
        auto_labels, personal_tags,
        height_cm: (client as Record<string,unknown> | null)?.height_cm ?? null,
        gender_conflict,
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Kassa auth ────────────────────────────────────────────────────────────────

  // POST /kviz/api/crm/kassa/auth — verify kassa password, return mode token
  r.post('/kviz/api/crm/kassa/auth', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const { password } = req.body as { password?: string };
    if (!password) { res.status(400).json({ error: 'Укажите пароль' }); return; }

    try {
      const { data: branch } = await supabase
        .from('crm_branches')
        .select('kassa_sales_pass_hash,kassa_full_pass_hash,kassa_failed_attempts,kassa_locked_at')
        .eq('id', branchId).single();
      if (!branch) { res.status(500).json({ error: 'Ошибка конфигурации' }); return; }

      const isLocked = branch.kassa_locked_at != null;

      async function logEvent(mode: string | null, event: string) {
        try {
          await supabase.from('crm_kassa_auth_log').insert({
            branch_id: branchId, user_login: session!.login, user_name: session!.display_name,
            mode: mode ?? 'unknown', event,
          });
        } catch {}
      }

      // Try master password first (always bypasses lockout)
      const masterHash = process.env.KASSA_MASTER_PASSWORD_HASH;
      if (masterHash) {
        const isMaster = await bcrypt.compare(password, masterHash).catch(() => false);
        if (isMaster) {
          // Reset lockout on master login
          await supabase.from('crm_branches').update({ kassa_failed_attempts: 0, kassa_locked_at: null }).eq('id', branchId);
          const token = makeKassaToken({ branch_id: branchId, mode: 'master', user_id: session.id, user_login: session.login, issued_at: Math.floor(Date.now() / 1000) });
          await logEvent('master', 'login');
          res.json({ token, mode: 'master' }); return;
        }
      }

      // If locked, only master can unlock (checked above)
      if (isLocked) {
        await logEvent(null, 'fail');
        res.status(423).json({ error: 'Касса заблокирована после 5 неверных попыток. Обратитесь к администратору или введите полный пароль.' }); return;
      }

      // Try full password
      const fullHash = branch.kassa_full_pass_hash as string | null;
      if (fullHash) {
        const isFull = await bcrypt.compare(password, fullHash).catch(() => false);
        if (isFull) {
          await supabase.from('crm_branches').update({ kassa_failed_attempts: 0, kassa_locked_at: null }).eq('id', branchId);
          const token = makeKassaToken({ branch_id: branchId, mode: 'full', user_id: session.id, user_login: session.login, issued_at: Math.floor(Date.now() / 1000) });
          await logEvent('full', 'login');
          res.json({ token, mode: 'full' }); return;
        }
      }

      // Try sales password
      const salesHash = branch.kassa_sales_pass_hash as string | null;
      if (salesHash) {
        const isSales = await bcrypt.compare(password, salesHash).catch(() => false);
        if (isSales) {
          await supabase.from('crm_branches').update({ kassa_failed_attempts: 0, kassa_locked_at: null }).eq('id', branchId);
          const token = makeKassaToken({ branch_id: branchId, mode: 'sales', user_id: session.id, user_login: session.login, issued_at: Math.floor(Date.now() / 1000) });
          await logEvent('sales', 'login');
          res.json({ token, mode: 'sales' }); return;
        }
      }

      // No password matched — increment failure counter
      const attempts = (Number(branch.kassa_failed_attempts) || 0) + 1;
      const shouldLock = attempts >= 5;
      await supabase.from('crm_branches').update({
        kassa_failed_attempts: attempts,
        kassa_locked_at: shouldLock ? new Date().toISOString() : null,
      }).eq('id', branchId);
      await logEvent(null, shouldLock ? 'locked' : 'fail');

      if (shouldLock) {
        res.status(423).json({ error: 'Касса заблокирована после 5 неверных попыток.' }); return;
      }
      res.status(401).json({ error: `Неверный пароль. Попыток осталось: ${5 - attempts}` });
    } catch (e) { console.error('[kassa/auth]', e); res.status(500).json({ error: 'Ошибка' }); }
  });

  // POST /kviz/api/crm/kassa/set-password — set/clear kassa passwords
  r.post('/kviz/api/crm/kassa/set-password', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.kassa_passwords', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    const { kind, password } = req.body as { kind?: string; password?: string };
    if (kind !== 'sales' && kind !== 'full') { res.status(400).json({ error: 'kind: sales или full' }); return; }
    const field = kind === 'sales' ? 'kassa_sales_pass_hash' : 'kassa_full_pass_hash';
    try {
      const hash = password ? await bcrypt.hash(password, 10) : null;
      const { error } = await supabase.from('crm_branches').update({ [field]: hash }).eq('id', branchId);
      if (error) { res.status(500).json({ error: 'Не удалось сохранить' }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/crm/kassa/status — lockout status for settings page
  r.get('/kviz/api/crm/kassa/status', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.kassa_passwords', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await supabase
        .from('crm_branches')
        .select('kassa_failed_attempts,kassa_locked_at,kassa_sales_pass_hash,kassa_full_pass_hash')
        .eq('id', branchId).single();
      res.json({
        locked: data?.kassa_locked_at != null,
        locked_at: data?.kassa_locked_at ?? null,
        failed_attempts: data?.kassa_failed_attempts ?? 0,
        has_sales_password: !!data?.kassa_sales_pass_hash,
        has_full_password: !!data?.kassa_full_pass_hash,
        master_configured: isMasterConfigured(),
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/crm/kassa/unlock — admin unlock
  r.post('/kviz/api/crm/kassa/unlock', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.kassa_passwords', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      await supabase.from('crm_branches').update({ kassa_failed_attempts: 0, kassa_locked_at: null }).eq('id', branchId);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Kassa closings (Reports) ────────────────────────────────────────────────

  r.get('/kviz/api/crm/kassa/closings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.closings', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const limit = Math.min(Number(req.query.limit ?? 50), 100);
      const offset = Number(req.query.offset ?? 0);
      const { data, error } = await supabase.from('crm_cash_shifts')
        .select('id,shift_date,number,opened_by,opened_at,closed_by,closed_at,opening_cash,expected_cash,counted_cash,difference,closing_no,closing_doc,status')
        .eq('branch_id', branchId).eq('status', 'closed').not('closing_no', 'is', null)
        .order('closing_no', { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Shift: closing data for bill-counting form ─────────────────────────────

  r.get('/kviz/api/crm/shifts/:id/closing-data', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.shift', 'view', session)) return;
    if (!requireKassaToken(req, res)) return;
    const branchId = getActiveBranchId(session);
    try {
      const shiftId = req.params.id;
      const { data: shift } = await supabase.from('crm_cash_shifts')
        .select('id,shift_date,number,opened_by,opened_at,opening_cash,branch_id').eq('id', shiftId).single();
      if (!shift || (shift.branch_id as string) !== branchId) { res.status(404).json({ error: 'Смена не найдена' }); return; }

      // Cash sales and refunds (only shifts with this shift_id)
      const [movRes, salesPayRes, refundPayRes] = await Promise.all([
        supabase.from('crm_cash_movements').select('type,amount').eq('shift_id', shiftId),
        supabase.from('crm_sale_payments').select('amount,payment_method_id,crm_payment_methods(kind)')
          .eq('crm_sales.shift_id', shiftId)
          .in('crm_payment_methods.kind', ['cash', 'cashless'])
          // Note: joining through crm_sales isn't directly supported this way in Supabase
          // Using a different approach via crm_sales
          .neq('amount', -1), // placeholder; will re-query below
        Promise.resolve({ data: null }),
      ]);

      // Get all sales for this shift
      const { data: salesInShift } = await supabase.from('crm_sales').select('id').eq('shift_id', shiftId);
      const saleIds = (salesInShift ?? []).map((s: Record<string, unknown>) => s.id as string);

      const { data: salePays } = saleIds.length
        ? await supabase.from('crm_sale_payments').select('amount,payment_method_id,crm_payment_methods(kind)').in('sale_id', saleIds)
        : { data: [] as unknown[] };
      const { data: refundsInShift } = await supabase.from('crm_refunds').select('id').eq('shift_id', shiftId);
      const refundIds = (refundsInShift ?? []).map((r: Record<string, unknown>) => r.id as string);
      const { data: refundPays } = refundIds.length
        ? await supabase.from('crm_refund_payments').select('amount,payment_method_id,crm_payment_methods(kind)').in('refund_id', refundIds)
        : { data: [] as unknown[] };

      let cashSales = 0, cardSales = 0, cashRefunds = 0, cardRefunds = 0;
      for (const p of (salePays ?? []) as Array<Record<string, unknown>>) {
        const kind = (p.crm_payment_methods as Record<string, unknown> | null)?.kind as string ?? '';
        if (kind === 'cash') cashSales += Number(p.amount);
        else if (kind === 'cashless') cardSales += Number(p.amount);
      }
      for (const p of (refundPays ?? []) as Array<Record<string, unknown>>) {
        const kind = (p.crm_payment_methods as Record<string, unknown> | null)?.kind as string ?? '';
        if (kind === 'cash') cashRefunds += Number(p.amount);
        else if (kind === 'cashless') cardRefunds += Number(p.amount);
      }

      let movIn = 0, movOut = 0;
      for (const m of (movRes.data ?? []) as Array<Record<string, unknown>>) {
        if (m.type === 'in') movIn += Number(m.amount);
        else movOut += Number(m.amount);
      }

      const opening = Number(shift.opening_cash);
      const expectedCash = opening + cashSales + movIn - cashRefunds - movOut;

      // Next closing_no: max of crm_cash_shifts.closing_no and cash_closings.number
      const [crmMaxRes, oldMaxRes] = await Promise.all([
        supabase.from('crm_cash_shifts').select('closing_no').eq('branch_id', branchId).not('closing_no', 'is', null).order('closing_no', { ascending: false }).limit(1),
        supabase.from('cash_closings').select('number').order('number', { ascending: false }).limit(1),
      ]);
      const crmMax = Number((crmMaxRes.data?.[0] as Record<string, unknown> | undefined)?.closing_no ?? 0);
      const oldMax = Number((oldMaxRes.data?.[0] as Record<string, unknown> | undefined)?.number ?? 0);
      const nextClosingNo = Math.max(crmMax, oldMax) + 1;

      res.json({
        shift_date: shift.shift_date, opened_by: shift.opened_by, opened_at: shift.opened_at,
        opening, cash_sales: cashSales, card_sales: cardSales,
        cash_refunds: cashRefunds, card_refunds: cardRefunds,
        mov_in: movIn, mov_out: movOut, expected_cash: expectedCash,
        next_closing_no: nextClosingNo,
      });
    } catch (e) { console.error('[closing-data]', e); res.status(500).json({ error: String(e) }); }
  });

  // PATCH /kviz/api/crm/shifts/:id/close-with-doc
  r.patch('/kviz/api/crm/shifts/:id/close-with-doc', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'kassa.shift_open_close', 'create') && !can(session, 'kassa.shift', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!requireKassaToken(req, res)) return;
    const branchId = getActiveBranchId(session);
    try {
      const shiftId = req.params.id;
      const bodyRaw = req.body as { counted_cash: number; cash_count?: Record<string, number>; comment?: string; force?: boolean; override_comment?: string };
      const { counted_cash, cash_count, comment } = bodyRaw;
      if (counted_cash === undefined || counted_cash === null) { res.status(400).json({ error: 'counted_cash обязателен' }); return; }

      const { data: shift } = await supabase.from('crm_cash_shifts')
        .select('id,shift_date,number,opened_by,opened_at,opening_cash,status,branch_id').eq('id', shiftId).single();
      if (!shift) { res.status(404).json({ error: 'Смена не найдена' }); return; }
      if ((shift.branch_id as string) !== branchId) { res.status(403).json({ error: 'Нет доступа' }); return; }
      if ((shift.status as string) !== 'open') { res.status(400).json({ error: 'Смена уже закрыта' }); return; }

      // Guard check
      const checkResult = await getCloseCheckData(shiftId, session, branchId);
      if (checkResult.enabled && (checkResult.refunds.length || checkResult.bookings.length)) {
        if (!bodyRaw.force) { res.status(409).json({ error: 'Есть незавершённые дела', ...checkResult }); return; }
        if (!checkResult.can_override) { res.status(403).json({ error: 'Нет права закрыть смену без проверки' }); return; }
        await writeAudit('shift', shiftId, `close_override: ${String(bodyRaw.override_comment ?? '')}`, session.display_name);
      }

      // Build totals
      const { data: salesInShift } = await supabase.from('crm_sales').select('id').eq('shift_id', shiftId);
      const saleIds = (salesInShift ?? []).map((s: Record<string, unknown>) => s.id as string);
      const { data: refundsInShift } = await supabase.from('crm_refunds').select('id').eq('shift_id', shiftId);
      const refundIds = (refundsInShift ?? []).map((r: Record<string, unknown>) => r.id as string);

      const [movRes, salePays, refundPays] = await Promise.all([
        supabase.from('crm_cash_movements').select('type,amount').eq('shift_id', shiftId),
        saleIds.length ? supabase.from('crm_sale_payments').select('amount,payment_method_id,crm_payment_methods(kind)').in('sale_id', saleIds) : { data: [] as unknown[] },
        refundIds.length ? supabase.from('crm_refund_payments').select('amount,payment_method_id,crm_payment_methods(kind)').in('refund_id', refundIds) : { data: [] as unknown[] },
      ]);

      let cashSales = 0, cardSales = 0, cashRefunds = 0, cardRefunds = 0;
      for (const p of (salePays.data ?? []) as Array<Record<string, unknown>>) {
        const kind = (p.crm_payment_methods as Record<string, unknown> | null)?.kind as string ?? '';
        if (kind === 'cash') cashSales += Number(p.amount);
        else if (kind === 'cashless') cardSales += Number(p.amount);
      }
      for (const p of (refundPays.data ?? []) as Array<Record<string, unknown>>) {
        const kind = (p.crm_payment_methods as Record<string, unknown> | null)?.kind as string ?? '';
        if (kind === 'cash') cashRefunds += Number(p.amount);
        else if (kind === 'cashless') cardRefunds += Number(p.amount);
      }
      let movIn = 0, movOut = 0;
      for (const m of (movRes.data ?? []) as Array<Record<string, unknown>>) {
        if (m.type === 'in') movIn += Number(m.amount);
        else movOut += Number(m.amount);
      }

      const opening = Number(shift.opening_cash);
      const expectedCash = opening + cashSales + movIn - cashRefunds - movOut;
      const difference = Number(counted_cash) - expectedCash;

      // Determine closing_no
      const [crmMaxRes, oldMaxRes] = await Promise.all([
        supabase.from('crm_cash_shifts').select('closing_no').eq('branch_id', branchId).not('closing_no', 'is', null).order('closing_no', { ascending: false }).limit(1),
        supabase.from('cash_closings').select('number').order('number', { ascending: false }).limit(1),
      ]);
      const crmMax = Number((crmMaxRes.data?.[0] as Record<string, unknown> | undefined)?.closing_no ?? 0);
      const oldMax = Number((oldMaxRes.data?.[0] as Record<string, unknown> | undefined)?.number ?? 0);
      const closingNo = Math.max(crmMax, oldMax) + 1;

      const closedBy = session.display_name;
      const closedAt = new Date().toISOString();

      const { data: branch } = await supabase.from('crm_branches')
        .select('legal_name,bin,city,address').eq('id', branchId).single();
      const branchSnap = {
        legal_name: (branch as Record<string, unknown> | null)?.legal_name as string | null ?? null,
        bin:        (branch as Record<string, unknown> | null)?.bin        as string | null ?? null,
        city:       (branch as Record<string, unknown> | null)?.city       as string | null ?? null,
        address:    (branch as Record<string, unknown> | null)?.address    as string | null ?? null,
      };

      const closing_doc = {
        closing_no: closingNo, shift_date: shift.shift_date,
        opened_at: shift.opened_at, closed_at: closedAt,
        opened_by: shift.opened_by, closed_by: closedBy,
        opening_cash: opening,
        cash_sales: cashSales, card_sales: cardSales,
        cash_refunds: cashRefunds, card_refunds: cardRefunds,
        mov_in: movIn, mov_out: movOut,
        expected_cash: expectedCash,
        counted_cash: Number(counted_cash),
        difference,
        cash_count: cash_count ?? null,
        comment: comment ?? null,
        ...branchSnap,
      };

      const { error } = await supabase.from('crm_cash_shifts').update({
        status: 'closed', closed_by: closedBy, closed_at: closedAt,
        expected_cash: expectedCash, counted_cash: Number(counted_cash), difference,
        closing_no: closingNo, cash_count: cash_count ?? null,
        closing_doc, closing_doc_at: closedAt,
      }).eq('id', shiftId);

      if (error) { console.error('[close-with-doc]', error); res.status(500).json({ error: 'Не удалось закрыть смену' }); return; }
      createZReportCard(shiftId, closing_doc as Record<string, unknown>, closedBy, session.id).catch(e => console.error('[close-with-doc] createZReportCard:', e));
      res.json({ ok: true, closing_no: closingNo, closing_doc });
    } catch (e) { console.error('[close-with-doc]', e); res.status(500).json({ error: String(e) }); }
  });

  // ── Dietitian reports ────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/reports/dietitian/clients', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const q = String(req.query.q || '').trim();
      let clientQ = supabase.from('crm_clients')
        .select('id,full_name,phone,dietitian_user_id,manager_user_id')
        .eq('branch_id', branchId).eq('is_deleted', false)
        .not('dietitian_user_id', 'is', null);
      // Without see_all: only own clients
      if (!seeAll(session, 'reports.dietitian')) {
        clientQ = clientQ.eq('dietitian_user_id', session.id);
      }
      if (q) {
        const orParts = buildOrParts(q, 'full_name', 'phone');
        if (orParts.length) clientQ = clientQ.or(orParts.join(','));
      }
      const { data: clients, error } = await clientQ.order('full_name').limit(100);
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (!clients?.length) { res.json([]); return; }

      const clientIds = clients.map((c: Record<string,unknown>) => c.id as string);
      const userIds = [...new Set([
        ...(clients as Record<string,unknown>[]).map(c => c.dietitian_user_id as string | null).filter(Boolean) as string[],
        ...(clients as Record<string,unknown>[]).map(c => c.manager_user_id as string | null).filter(Boolean) as string[],
      ])];

      const [tagsRes, usersRes, plansRes, notesRes] = await Promise.all([
        supabase.from('crm_client_tag_links').select('client_id,crm_client_tags(id,name,color)').in('client_id', clientIds),
        userIds.length ? supabase.from('app_users').select('id,display_name').in('id', userIds) : Promise.resolve({ data: [] }),
        supabase.from('crm_client_plans').select('client_id,crm_plans(name)').in('client_id', clientIds).in('status', ['active']).limit(1),
        supabase.from('crm_dietitian_notes').select('client_id,created_at').in('client_id', clientIds).order('created_at', { ascending: false }),
      ]);

      const tagsByClient = new Map<string, { id: string; name: string; color: string }[]>();
      for (const tl of (tagsRes.data || []) as Record<string,unknown>[]) {
        const cid = tl.client_id as string;
        const tag = tl.crm_client_tags as Record<string,unknown> | null;
        if (!tag) continue;
        if (!tagsByClient.has(cid)) tagsByClient.set(cid, []);
        tagsByClient.get(cid)!.push({ id: tag.id as string, name: tag.name as string, color: tag.color as string });
      }
      const userMap = new Map<string, string>();
      for (const u of (usersRes.data || []) as Record<string,unknown>[]) userMap.set(u.id as string, u.display_name as string);
      const activePlanByClient = new Map<string, string>();
      for (const p of (plansRes.data || []) as Record<string,unknown>[]) {
        const cid = p.client_id as string;
        if (!activePlanByClient.has(cid)) activePlanByClient.set(cid, (p.crm_plans as Record<string,unknown>)?.name as string || '');
      }
      const lastNoteByClient = new Map<string, string>();
      for (const n of (notesRes.data || []) as Record<string,unknown>[]) {
        const cid = n.client_id as string;
        if (!lastNoteByClient.has(cid)) lastNoteByClient.set(cid, n.created_at as string);
      }

      res.json((clients as Record<string,unknown>[]).map(c => ({
        id: c.id,
        full_name: c.full_name,
        phone: c.phone,
        dietitian_name: c.dietitian_user_id ? (userMap.get(c.dietitian_user_id as string) ?? null) : null,
        manager_name: c.manager_user_id ? (userMap.get(c.manager_user_id as string) ?? null) : null,
        tags: tagsByClient.get(c.id as string) ?? [],
        last_note_at: lastNoteByClient.get(c.id as string) ?? null,
        active_plan: activePlanByClient.get(c.id as string) ?? null,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Single client by id (used when navigating from schedule with client_id param)
  r.get('/kviz/api/crm/reports/dietitian/clients/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      let clientQ = supabase.from('crm_clients')
        .select('id,full_name,phone,dietitian_user_id,manager_user_id')
        .eq('branch_id', branchId).eq('is_deleted', false).eq('id', req.params.id);
      if (!seeAll(session, 'reports.dietitian')) clientQ = clientQ.eq('dietitian_user_id', session.id);
      const { data: c, error } = await clientQ.maybeSingle();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (!c) { res.json(null); return; }
      const client = c as Record<string, unknown>;
      const userIds = [client.dietitian_user_id, client.manager_user_id].filter(Boolean) as string[];
      const [tagsRes, usersRes, plansRes, notesRes] = await Promise.all([
        supabase.from('crm_client_tag_links').select('crm_client_tags(id,name,color)').eq('client_id', req.params.id),
        userIds.length ? supabase.from('app_users').select('id,display_name').in('id', userIds) : Promise.resolve({ data: [] }),
        supabase.from('crm_client_plans').select('crm_plans(name)').eq('client_id', req.params.id).in('status', ['active']).limit(1),
        supabase.from('crm_dietitian_notes').select('created_at').eq('client_id', req.params.id).order('created_at', { ascending: false }).limit(1),
      ]);
      const userMap = new Map<string, string>();
      for (const u of (usersRes.data || []) as Record<string,unknown>[]) userMap.set(u.id as string, u.display_name as string);
      const tags = ((tagsRes.data || []) as Record<string,unknown>[]).map(tl => tl.crm_client_tags as Record<string,unknown>).filter(Boolean).map(t => ({ id: t.id as string, name: t.name as string, color: t.color as string }));
      const activePlan = ((plansRes.data || []) as Record<string,unknown>[])[0]?.crm_plans as Record<string,unknown> | null;
      res.json({
        id: client.id, full_name: client.full_name, phone: client.phone,
        dietitian_name: client.dietitian_user_id ? (userMap.get(client.dietitian_user_id as string) ?? null) : null,
        manager_name: client.manager_user_id ? (userMap.get(client.manager_user_id as string) ?? null) : null,
        tags, active_plan: activePlan?.name ?? null,
        last_note_at: ((notesRes.data || []) as Record<string,unknown>[])[0]?.created_at ?? null,
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/reports/dietitian/clients/:id/notes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian', 'view', session)) return;
    try {
      const { data, error } = await supabase.from('crm_dietitian_notes')
        .select('id,text,author_name,author_user_id,created_at').eq('client_id', req.params.id).eq('is_deleted', false)
        .order('created_at', { ascending: false });
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/reports/dietitian/clients/:id/notes', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { text } = req.body as { text: string };
      if (!text?.trim()) { res.status(400).json({ error: 'Текст обязателен' }); return; }
      const { data, error } = await supabase.from('crm_dietitian_notes').insert({
        client_id: req.params.id, text: String(text).trim(),
        author_name: session!.display_name, branch_id: branchId,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/reports/dietitian/clients/:id/notes/:noteId', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian', 'edit', session)) return;
    try {
      const { error } = await supabase.from('crm_dietitian_notes').delete()
        .eq('id', req.params.noteId).eq('client_id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/reports/dietitian/work', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian_work', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const from = String(req.query.from || '').slice(0, 10);
      const to   = String(req.query.to   || '').slice(0, 10);
      if (!from || !to) { res.status(400).json({ error: 'from и to обязательны' }); return; }

      const { data: clients } = await supabase.from('crm_clients')
        .select('id,dietitian_user_id').eq('branch_id', branchId).eq('is_deleted', false)
        .not('dietitian_user_id', 'is', null);
      if (!clients?.length) { res.json([]); return; }

      const dietitianIds = [...new Set((clients as Record<string,unknown>[]).map(c => c.dietitian_user_id as string))];
      const clientsByDietitian = new Map<string, string[]>();
      for (const c of clients as Record<string,unknown>[]) {
        const did = c.dietitian_user_id as string;
        if (!clientsByDietitian.has(did)) clientsByDietitian.set(did, []);
        clientsByDietitian.get(did)!.push(c.id as string);
      }

      const allClientIds = [...new Set([...clientsByDietitian.values()].flat())];

      const [usersRes, notesRes] = await Promise.all([
        supabase.from('app_users').select('id,display_name').in('id', dietitianIds),
        supabase.from('crm_dietitian_notes')
          .select('client_id,author_name,created_at')
          .eq('branch_id', branchId).eq('is_deleted', false)
          .in('client_id', allClientIds.length ? allClientIds : ['00000000-0000-0000-0000-000000000000'])
          .gte('created_at', from + 'T00:00:00+05:00')
          .lte('created_at', to   + 'T23:59:59+05:00'),
      ]);

      const userMap = new Map<string, string>();
      for (const u of (usersRes.data || []) as Record<string,unknown>[]) userMap.set(u.id as string, u.display_name as string);

      const notesByClientId = new Map<string, { created_at: string }[]>();
      for (const n of (notesRes.data || []) as Record<string,unknown>[]) {
        const cid = n.client_id as string;
        if (!notesByClientId.has(cid)) notesByClientId.set(cid, []);
        notesByClientId.get(cid)!.push({ created_at: n.created_at as string });
      }

      res.json(dietitianIds.map(did => {
        const cids = clientsByDietitian.get(did) || [];
        const notes = cids.flatMap(cid => notesByClientId.get(cid) || []);
        const sortedNotes = notes.sort((a, b) => b.created_at.localeCompare(a.created_at));
        const clientsWithWork = cids.filter(cid => (notesByClientId.get(cid)?.length ?? 0) > 0).length;
        return {
          dietitian_id: did,
          dietitian_name: userMap.get(did) ?? did,
          clients_count: cids.length,
          clients_with_work: clientsWithWork,
          notes_count: notes.length,
          last_note_at: sortedNotes[0]?.created_at ?? null,
        };
      }).sort((a, b) => b.notes_count - a.notes_count));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Dietitian work drill-down (per dietitian, per client notes) ───────────────
  r.get('/kviz/api/crm/reports/dietitian/work/:userId', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.dietitian_work', 'view', session)) return;
    // Without see_all perm: can only view own row
    const canSeeAll = session && can(session, 'reports.dietitian_work', 'edit');
    if (!canSeeAll && session && req.params.userId !== session.id) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const from = String(req.query.from || '').slice(0, 10);
      const to   = String(req.query.to   || '').slice(0, 10);
      if (!from || !to) { res.status(400).json({ error: 'from и to обязательны' }); return; }

      const { data: clients } = await supabase.from('crm_clients')
        .select('id,full_name,phone').eq('branch_id', branchId).eq('is_deleted', false)
        .eq('dietitian_user_id', req.params.userId);
      if (!clients?.length) { res.json([]); return; }

      const clientIds = (clients as Record<string,unknown>[]).map(c => c.id as string);
      const { data: notes } = await supabase.from('crm_dietitian_notes')
        .select('id,client_id,text,created_at,author_name')
        .eq('branch_id', branchId).eq('is_deleted', false)
        .in('client_id', clientIds)
        .gte('created_at', from + 'T00:00:00+05:00')
        .lte('created_at', to   + 'T23:59:59+05:00')
        .order('created_at', { ascending: false });

      const notesByClient = new Map<string, Record<string,unknown>[]>();
      for (const n of (notes || []) as Record<string,unknown>[]) {
        const cid = n.client_id as string;
        if (!notesByClient.has(cid)) notesByClient.set(cid, []);
        notesByClient.get(cid)!.push(n);
      }

      const result = (clients as Record<string,unknown>[])
        .filter(c => (notesByClient.get(c.id as string)?.length ?? 0) > 0)
        .map(c => {
          const cNotes = notesByClient.get(c.id as string) ?? [];
          const last = cNotes[0];
          return {
            client_id: c.id,
            client_name: c.full_name,
            client_phone: c.phone,
            notes_count: cNotes.length,
            last_note_at: last?.created_at ?? null,
            last_note_text: String(last?.text ?? '').slice(0, 120),
            notes: cNotes.map(n => ({ id: n.id, text: n.text, created_at: n.created_at, author_name: n.author_name })),
          };
        })
        .sort((a, b) => String(b.last_note_at ?? '').localeCompare(String(a.last_note_at ?? '')));

      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Booking details (for redesigned modal) ────────────────────────────────────
  r.get('/kviz/api/crm/schedule/bookings/:id/details', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const { data: booking } = await supabase.from('crm_bookings')
        .select('id,client_id,client_plan_id,plan_id,note').eq('id', req.params.id).single();
      if (!booking) { res.status(404).json({ error: 'Запись не найдена' }); return; }
      const clientId = (booking as Record<string,unknown>).client_id as string | null;
      if (!clientId) { res.json({ plan: null, inbody: null, measures: null, dietitian: null, lead_id: null }); return; }

      // Active plan
      const planRes = await supabase.from('crm_client_plans')
        .select('id,name,plan_id,status,valid_until,sessions_left,sessions_total,purchased_at,activated_at,source')
        .eq('client_id', clientId).in('status', ['active', 'not_activated'])
        .order('purchased_at', { ascending: false }).limit(1);
      const activePlanRaw = (planRes.data ?? [])[0] as Record<string,unknown> | undefined;
      let plan: Record<string,unknown> | null = null;
      if (activePlanRaw) {
        plan = { ...activePlanRaw };
        if (activePlanRaw.plan_id) {
          const { data: pr } = await supabase.from('crm_plans').select('name').eq('id', activePlanRaw.plan_id).single();
          if (pr) plan.name = (pr as Record<string,unknown>).name;
        }
      }

      // Body client for InBody + measures
      const bodyRes = await supabase.from('body_clients').select('id,phone_digits').eq('crm_client_id', clientId).limit(1);
      const bodyClient = (bodyRes.data ?? [])[0] as Record<string,unknown> | undefined;
      const bodyClientId = bodyClient?.id as string | null ?? null;
      const bodyPhone = bodyClient?.phone_digits as string | null ?? null;

      // Client phone fallback
      const { data: clientRow } = await supabase.from('crm_clients').select('phone,dietitian_user_id').eq('id', clientId).single();
      const phoneForInBody = bodyPhone ?? (clientRow?.phone as string | null ?? null);

      // InBody last + first within active plan period
      let inbody: Record<string,unknown> | null = null;
      if (phoneForInBody) {
        const activationDate = activePlanRaw?.activated_at as string | null ?? activePlanRaw?.purchased_at as string | null ?? null;
        const ibQuery = supabase.from('inbody_tests').select('tested_at,weight,pbf').eq('phone_digits', phoneForInBody).order('tested_at', { ascending: false });
        const { data: ibRows } = await ibQuery;
        if (ibRows?.length) {
          const last = ibRows[0] as Record<string,unknown>;
          const startRows = activationDate ? (ibRows as Record<string,unknown>[]).filter(r => (r.tested_at as string) >= activationDate.slice(0, 10)) : ibRows as Record<string,unknown>[];
          const first = startRows.length > 1 ? startRows[startRows.length - 1] : null;
          inbody = { last: { tested_at: last.tested_at, weight: last.weight, pbf: last.pbf }, first: first ? { tested_at: first.tested_at, weight: first.weight, pbf: first.pbf } : null };
        }
      }

      // Measures last + first
      let measures: Record<string,unknown> | null = null;
      if (bodyClientId) {
        const activationDate = activePlanRaw?.activated_at as string | null ?? activePlanRaw?.purchased_at as string | null ?? null;
        const { data: mAll } = await supabase.from('body_measurements').select('measured_at,total_cm').eq('client_id', bodyClientId).order('measured_at', { ascending: false });
        if (mAll?.length) {
          const last = mAll[0] as Record<string,unknown>;
          const startRows = activationDate ? (mAll as Record<string,unknown>[]).filter(r => (r.measured_at as string) >= activationDate.slice(0, 10)) : mAll as Record<string,unknown>[];
          const first = startRows.length > 1 ? startRows[startRows.length - 1] : null;
          measures = { last: { measured_at: last.measured_at, total_cm: last.total_cm }, first: first ? { measured_at: first.measured_at, total_cm: first.total_cm } : null };
        }
      }

      // Measure intervals
      const { data: alRows } = await supabase.from('crm_client_auto_labels').select('code,params').in('code', ['measure_inbody', 'measure_body']);
      const intervalMap: Record<string, number> = {};
      for (const row of alRows ?? []) intervalMap[(row as Record<string,unknown>).code as string] = Number(((row as Record<string,unknown>).params as Record<string,unknown>)?.days ?? 30);

      // Dietitian
      let dietitian: Record<string,unknown> | null = null;
      const dId = clientRow?.dietitian_user_id as string | null ?? null;
      if (dId) {
        const [dUserRes, dNoteRes] = await Promise.all([
          supabase.from('app_users').select('display_name').eq('id', dId).single(),
          supabase.from('crm_dietitian_notes').select('created_at').eq('client_id', clientId).eq('is_deleted', false).order('created_at', { ascending: false }).limit(1),
        ]);
        dietitian = { name: (dUserRes.data as Record<string,unknown> | null)?.display_name ?? null, last_note_at: (dNoteRes.data ?? [])[0]?.created_at ?? null };
      }

      // Lead
      const { data: lead } = await supabase.from('crm_leads').select('id').eq('client_id', clientId).eq('is_archived', false).order('created_at', { ascending: false }).limit(1);
      const lead_id = (lead ?? [])[0]?.id ?? null;

      res.json({ plan, inbody, measures, inbody_interval_days: intervalMap['measure_inbody'] ?? 30, body_interval_days: intervalMap['measure_body'] ?? 30, dietitian, lead_id });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Бизнес-процессы: заявки на возврат ──────────────────────────────────────

  function calcRefund(p: { paid_amount: number; fee_on: boolean; fee_percent: number; recount_visits: boolean; full_refund: boolean; visits_used: number; sessions_total: number; extra_amount?: number }): { fee_amount: number; visits_amount: number; calc_amount: number } {
    const fee_amount = (!p.full_refund && p.fee_on) ? Math.round(p.paid_amount * p.fee_percent / 100) : 0;
    const visits_amount = (!p.full_refund && p.recount_visits && p.sessions_total > 0) ? Math.round(p.paid_amount * p.visits_used / p.sessions_total) : 0;
    const extra = p.extra_amount ?? 0;
    return { fee_amount, visits_amount, calc_amount: Math.max(0, p.paid_amount - fee_amount - visits_amount - extra) };
  }

  // GET /kviz/api/crm/bp/sales — recent sales for creating refund requests
  r.get('/kviz/api/crm/bp/sales', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'bp.refunds', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { q, client_id } = req.query as Record<string, string>;
      let query = supabase.from('crm_sales')
        .select('id,number,total,cashier,created_at,client_id,crm_clients!inner(full_name,phone)')
        .eq('branch_id', branchId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (client_id) query = query.eq('client_id', client_id) as typeof query;
      if (q) query = query.ilike('crm_clients.full_name', `%${q}%`) as typeof query;
      const { data, error } = await query;
      if (error) { res.status(500).json({ error: 'Ошибка загрузки продаж' }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/crm/bp/sale/:id/items — items of a sale with plan info
  r.get('/kviz/api/crm/bp/sale/:id/items', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'bp.refunds', 'view', session)) return;
    try {
      const { data: saleData, error: saleErr } = await supabase.from('crm_sales')
        .select('id,total,client_id,crm_sale_items(*),crm_sale_payments(*)')
        .eq('id', req.params.id).single();
      if (saleErr || !saleData) { res.status(404).json({ error: 'Продажа не найдена' }); return; }
      const { data: existingRq } = await supabase.from('crm_refund_requests')
        .select('sale_item_id').eq('sale_id', req.params.id).not('status', 'in', '(cancelled,rejected)');
      const usedItemIds = new Set((existingRq ?? []).map(r => String((r as any).sale_item_id)));
      const items = ((saleData as any).crm_sale_items as Record<string,unknown>[]) ?? [];
      const enrichedItems = await Promise.all(items.map(async (item) => {
        let plan_name = null, sessions_total = 0, sessions_used = 0, client_plan_id: string | null = null;
        if ((item as any).plan_id) {
          const { data: cp } = await supabase.from('crm_client_plans')
            .select('id,name,sessions_total')
            .eq('sale_id', String(saleData.id)).eq('plan_id', String((item as any).plan_id)).single();
          if (cp) {
            client_plan_id = String((cp as any).id);
            plan_name = (cp as any).name;
            sessions_total = Number((cp as any).sessions_total ?? 0);
            const bal = (await getPlanBalances([client_plan_id])).get(client_plan_id);
            sessions_used = bal ? bal.sessions_used : 0;
            if (bal) sessions_total = bal.sessions_total;
          }
        }
        return { ...item, plan_name, sessions_total, sessions_used, client_plan_id, has_pending_request: usedItemIds.has(String(item.id)) };
      }));
      res.json({ id: (saleData as any).id, total: (saleData as any).total, client_id: (saleData as any).client_id, payments: (saleData as any).crm_sale_payments, items: enrichedItems });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/crm/refund-requests/count — badge count
  r.get('/kviz/api/crm/refund-requests/count', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'bp.refunds', 'view') && !can(session, 'bp.refunds_approve', 'view') && session.role !== 'admin') {
      res.json({ count: 0 }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const status = String((req.query as Record<string,string>).status || 'new');
      const { count, error } = await supabase.from('crm_refund_requests')
        .select('id', { count: 'exact', head: true }).eq('branch_id', branchId).eq('status', status);
      if (error) { res.status(500).json({ error: 'Ошибка' }); return; }
      res.json({ count: count ?? 0 });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/crm/refund-requests — list
  r.get('/kviz/api/crm/refund-requests', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; }
    const hasBp     = can(session, 'bp.refunds', 'view');
    const hasReport = can(session, 'reports.refunds', 'view');
    if (!hasBp && !hasReport) { res.status(403).json({ error: 'Нет доступа' }); return; }
    try {
      const { status, limit = '50', offset: off = '0', from, to,
              client_id, created_by, decided_by, pay_kind, q: textQ, staff,
              amount_min, amount_max, fee, stale_days } = req.query as Record<string, string>;

      function applyFilters(q: any) {
        if (status) {
          const statuses = status.split(',').map((s: string) => s.trim()).filter(Boolean);
          if (statuses.length === 1) q = q.eq('status', statuses[0]);
          else if (statuses.length > 1) q = q.in('status', statuses);
        }
        if (from)        q = q.gte('created_at', from);
        if (to)          q = q.lte('created_at', to + 'T23:59:59');
        if (client_id)   q = q.eq('client_id', client_id);
        if (created_by)  q = q.eq('created_by', created_by);
        if (decided_by)  q = q.eq('decided_by', decided_by);
        if (pay_kind)    q = q.eq('pay_kind', pay_kind);
        if (staff)       q = q.or(`created_by_name.ilike.%${staff}%,decided_by_name.ilike.%${staff}%,done_by_name.ilike.%${staff}%`);
        if (textQ)       q = q.or(`reason.ilike.%${textQ}%,crm_clients.full_name.ilike.%${textQ}%`);
        if (amount_min)  q = q.gte('calc_amount', Number(amount_min));
        if (amount_max)  q = q.lte('calc_amount', Number(amount_max));
        if (fee === 'true') q = q.eq('fee_on', true);
        if (stale_days)  q = q.eq('status', 'new').lte('created_at', new Date(Date.now() - Number(stale_days) * 86400_000).toISOString());
        return q;
      }

      if (req.query.s) {
        // Report mode: use resolveBranches, return all rows
        const settings = parseReportSettings(req.query.s as string, 'refunds');
        if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
        const resolved = await resolveBranches(session, 'refunds', settings);
        if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
        if (Array.isArray(resolved.branches) && resolved.branches.length === 0) { res.json([]); return; }
        const p = settings.period ?? {};
        const data = await fetchAll((off2, lim) => {
          let q = supabase.from('crm_refund_requests')
            .select('*,crm_clients(full_name,phone),crm_sales(number,created_at),crm_sale_items(name)')
            .order('created_at', { ascending: false }).range(off2, off2 + lim - 1);
          if (resolved.branches !== 'all') q = q.in('branch_id', resolved.branches as string[]) as typeof q;
          if (p.from) q = q.gte('created_at', p.from) as typeof q;
          if (p.to)   q = q.lte('created_at', p.to + 'T23:59:59') as typeof q;
          return applyFilters(q);
        });
        res.json(data);
      } else {
        // BP section mode: single branch, limit/offset
        const branchId = getActiveBranchId(session);
        let q = supabase.from('crm_refund_requests')
          .select('*,crm_clients(full_name,phone),crm_sales(number,created_at),crm_sale_items(name)')
          .eq('branch_id', branchId).order('created_at', { ascending: false })
          .range(Number(off), Number(off) + Number(limit) - 1);
        q = applyFilters(q);
        const { data, error } = await q;
        if (error) { res.status(500).json({ error: 'Ошибка загрузки заявок' }); return; }
        res.json(data ?? []);
      }
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/crm/refund-requests — create
  r.post('/kviz/api/crm/refund-requests', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'bp.refunds', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const { sale_id, sale_item_id, reason, fee_on = false, fee_percent = 30, recount_visits = false, full_refund = false } = b;
      if (!sale_id) { res.status(400).json({ error: 'sale_id обязателен' }); return; }
      if (sale_item_id) {
        const { data: existing } = await supabase.from('crm_refund_requests')
          .select('id').eq('sale_item_id', String(sale_item_id)).not('status', 'in', '(cancelled,rejected)');
        if ((existing ?? []).length > 0) { res.status(400).json({ error: 'Для этой позиции уже есть активная заявка на возврат' }); return; }
      }
      let paid_amount = 0, client_id_v = '', client_plan_id: string | null = null, visits_used = 0, sessions_total = 0;
      const { data: sale } = await supabase.from('crm_sales').select('client_id,total,paid_amount').eq('id', String(sale_id)).single();
      if (!sale) { res.status(404).json({ error: 'Продажа не найдена' }); return; }
      client_id_v = String((sale as any).client_id ?? '');
      if (sale_item_id) {
        const { data: item } = await supabase.from('crm_sale_items')
          .select('id,sale_id,item_type,plan_id,name,unit_price,total').eq('id', String(sale_item_id)).single();
        if (!item) { res.status(404).json({ error: 'Позиция продажи не найдена' }); return; }
        if (String((item as any).sale_id) !== String(sale_id)) { res.status(400).json({ error: 'Позиция не из этой продажи' }); return; }
        // For partial-pay sales, refund only the paid portion of this item
        const saleTotal = Number((sale as any).total ?? 0);
        const salePaid  = Number((sale as any).paid_amount ?? saleTotal);
        const itemTotal = Number((item as any).total ?? 0);
        paid_amount = saleTotal > 0 ? Math.round(itemTotal * (salePaid / saleTotal)) : itemTotal;
        if ((item as any).plan_id) {
          const { data: cp } = await supabase.from('crm_client_plans')
            .select('id').eq('sale_id', String(sale_id)).eq('plan_id', String((item as any).plan_id)).maybeSingle();
          if (cp) {
            client_plan_id = String((cp as any).id);
          } else {
            const { data: cp2 } = await supabase.from('crm_client_plans')
              .select('id').eq('client_id', client_id_v).eq('plan_id', String((item as any).plan_id))
              .order('created_at', { ascending: false }).limit(1).maybeSingle();
            if (cp2) client_plan_id = String((cp2 as any).id);
          }
        }
      } else {
        // Sale-level refund: use what was actually paid, not total price
        paid_amount = Number((sale as any).paid_amount ?? (sale as any).total ?? 0);
      }
      if (client_plan_id && recount_visits) {
        const bal = (await getPlanBalances([client_plan_id])).get(client_plan_id);
        if (bal) { sessions_total = bal.sessions_total; visits_used = bal.sessions_used; }
      }
      const calc = calcRefund({ paid_amount, fee_on: Boolean(fee_on), fee_percent: Number(fee_percent), recount_visits: Boolean(recount_visits), full_refund: Boolean(full_refund), visits_used, sessions_total });
      const { data: rq, error: rqErr } = await supabase.from('crm_refund_requests').insert({
        branch_id: branchId, sale_id: String(sale_id), sale_item_id: sale_item_id ? String(sale_item_id) : null,
        client_id: client_id_v, client_plan_id, status: 'new',
        fee_on: Boolean(fee_on), fee_percent: Number(fee_percent), recount_visits: Boolean(recount_visits), full_refund: Boolean(full_refund),
        paid_amount, ...calc, approved_amount: calc.calc_amount, visits_used,
        reason: String(reason ?? ''), created_by: session.id, created_by_name: session.display_name, created_at: new Date().toISOString(),
      }).select().single();
      if (rqErr) { console.error('[refund-request create]', rqErr); res.status(500).json({ error: 'Ошибка создания заявки на возврат' }); return; }
      await writeAudit('crm_refund_requests', String((rq as any).id), 'create', session.display_name);
      // notify approvers (admins + users with bp.refunds_approve)
      const { data: directPerms } = await supabase.from('app_user_permissions').select('user_id').eq('perm_key', 'bp.refunds_approve');
      const { data: admins } = await supabase.from('app_users').select('id').eq('role', 'admin').eq('is_active', true).is('fired_at', null);
      const approverIds = Array.from(new Set([
        ...(directPerms || []).map((r: any) => r.user_id as string),
        ...(admins || []).map((r: any) => r.id as string),
      ])).filter(id => id !== session.id);
      if (approverIds.length) {
        await notify(approverIds, { kind: 'refund_new', title: 'Новая заявка на возврат', body: `Создал: ${session.display_name}`, link: '#bp', entity_type: 'refund_request', entity_id: String((rq as any).id) });
      }
      res.json(rq);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/crm/refund-requests/preview — calc refund without saving
  r.post('/kviz/api/crm/refund-requests/preview', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const b = req.body as Record<string, unknown>;
      const paid_amount = Number(b.paid_amount ?? 0);
      const fee_on = Boolean(b.fee_on ?? true);
      const fee_percent = Number(b.fee_percent ?? 30);
      const recount_visits = Boolean(b.recount_visits ?? true);
      const full_refund = Boolean(b.full_refund);
      const extra_amount = Number(b.extra_amount ?? 0);
      let visits_used = Number(b.visits_used ?? 0);
      let sessions_total = Number(b.sessions_total ?? 0);
      if (b.client_plan_id && recount_visits) {
        const bal = (await getPlanBalances([String(b.client_plan_id)])).get(String(b.client_plan_id));
        if (bal) { sessions_total = bal.sessions_total; visits_used = bal.sessions_used; }
      }
      const calc = calcRefund({ paid_amount, fee_on, fee_percent, recount_visits, full_refund, visits_used, sessions_total, extra_amount });
      res.json({ ...calc, visits_used, sessions_total, paid_amount });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // PATCH /kviz/api/crm/refund-requests/:id/terms — edit fee terms before approval
  r.patch('/kviz/api/crm/refund-requests/:id/terms', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'bp.refund_terms', 'edit') && !canDo(session, 'bp.refunds.approved', 'status') && !can(session, 'bp.refunds_approve', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет права bp.refund_terms' }); return;
    }
    try {
      const { data: rq } = await supabase.from('crm_refund_requests').select('*').eq('id', req.params.id).single();
      if (!rq) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      if ((rq as any).status !== 'new') { res.status(400).json({ error: 'Изменить условия можно только у новой заявки' }); return; }
      const b = req.body as Record<string, unknown>;
      const fee_on = Boolean(b.fee_on ?? (rq as any).fee_on);
      const fee_percent = Number(b.fee_percent ?? (rq as any).fee_percent);
      const recount_visits = Boolean(b.recount_visits ?? (rq as any).recount_visits);
      const full_refund = Boolean(b.full_refund ?? (rq as any).full_refund);
      const extra_amount = Number(b.extra_amount ?? (rq as any).extra_amount ?? 0);
      const extra_comment = b.extra_comment !== undefined ? String(b.extra_comment) : ((rq as any).extra_comment ?? null);
      const paid_amount = Number((rq as any).paid_amount ?? 0);
      const visits_used = Number((rq as any).visits_used ?? 0);
      const sessions_total = Number((rq as any).sessions_total ?? 0);
      const calc = calcRefund({ paid_amount, fee_on, fee_percent, recount_visits, full_refund, visits_used, sessions_total, extra_amount });
      await supabase.from('crm_refund_requests').update({
        fee_on, fee_percent, recount_visits, full_refund, extra_amount: extra_amount || null, extra_comment,
        ...calc, approved_amount: calc.calc_amount,
      }).eq('id', req.params.id);
      await writeAudit('crm_refund_requests', req.params.id, 'terms_edit', session.display_name);
      const { data: updated } = await supabase.from('crm_refund_requests').select('*').eq('id', req.params.id).single();
      res.json(updated);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // PATCH /kviz/api/crm/refund-requests/:id — approve / reject / cancel
  r.patch('/kviz/api/crm/refund-requests/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: rq } = await supabase.from('crm_refund_requests').select('*').eq('id', req.params.id).single();
      if (!rq) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      const b = req.body as Record<string, unknown>;
      const newStatus = String(b.status ?? '');
      if (newStatus === 'approved' || newStatus === 'rejected') {
        if (!canDo(session, 'bp.refunds.approved', 'status') && !can(session, 'bp.refunds_approve', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права согласования возвратов' }); return; }
        if ((rq as any).status !== 'new') { res.status(400).json({ error: 'Можно изменить только новую заявку' }); return; }
        const approved_amount = newStatus === 'approved' ? (b.approved_amount !== undefined ? Number(b.approved_amount) : (rq as any).calc_amount) : null;
        // Validate payments_plan if explicitly provided
        if (newStatus === 'approved' && Array.isArray(b.payments_plan) && b.payments_plan.length > 0) {
          const avail = await getRefundAvailable(String((rq as any).sale_id));
          const proposed = (b.payments_plan as any[]).map((p: any) => ({ method_id: Number(p.method_id), amount: Number(p.amount) }));
          const methodErr = validateRefundPayments(avail, proposed);
          if (methodErr) { res.status(409).json({ code: 'REFUND_METHOD', error: methodErr }); return; }
        }
        await supabase.from('crm_refund_requests').update({
          status: newStatus, approved_amount, payments_plan: newStatus === 'approved' ? (Array.isArray(b.payments_plan) ? b.payments_plan : (rq as any).payments_plan) : null,
          decided_by: session.id, decided_by_name: session.display_name, decided_at: new Date().toISOString(), decision_comment: String(b.comment ?? ''),
        }).eq('id', req.params.id);
      } else if (newStatus === 'cancelled') {
        if ((rq as any).created_by !== session.id && session.role !== 'admin') { res.status(403).json({ error: 'Можно отменить только свою заявку' }); return; }
        if ((rq as any).status !== 'new') { res.status(400).json({ error: 'Нельзя отменить рассмотренную заявку' }); return; }
        await supabase.from('crm_refund_requests').update({ status: 'cancelled', decided_at: new Date().toISOString(), decided_by_name: session.display_name }).eq('id', req.params.id);
      } else { res.status(400).json({ error: 'Недопустимый статус' }); return; }
      await writeAudit('crm_refund_requests', req.params.id, newStatus, session.display_name);
      // notify creator about decision (approved/rejected)
      if ((newStatus === 'approved' || newStatus === 'rejected') && (rq as any).created_by && (rq as any).created_by !== session.id) {
        const statusMsg = newStatus === 'approved' ? 'Заявка на возврат одобрена' : 'Заявка на возврат отклонена';
        await notify([String((rq as any).created_by)], { kind: 'refund_decided', title: statusMsg, body: b.comment ? String(b.comment).slice(0, 80) : undefined, link: '#bp', entity_type: 'refund_request', entity_id: req.params.id });
      }
      const { data: updated } = await supabase.from('crm_refund_requests').select('*').eq('id', req.params.id).single();
      res.json(updated);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/crm/refund-requests/:id/print/:doc — print RKO / statement / receipt
  r.get('/kviz/api/crm/refund-requests/:id/print/:doc', async (req, res) => {
    const session = await getSessionWithPerms(req);
    const doc = req.params.doc as 'rko' | 'statement' | 'receipt' | 'buyer';
    if (!['rko', 'statement', 'receipt', 'buyer'].includes(doc)) { res.status(400).json({ error: 'doc must be rko|statement|receipt|buyer' }); return; }
    // print requires kassa.refunds print OR reports.refunds print (for reprint from Reports)
    const canPrint = canDo(session, 'kassa.refunds', 'print') || canDo(session, 'reports.refunds', 'print') || can(session, 'kassa.refunds', 'edit');
    if (!canPrint) { if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; } res.status(403).json({ error: 'Нет прав на печать' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const sql155 = await checkSql155Available();
      if (!sql155) { res.status(503).json({ error: 'Не выполнен SQL-155' }); return; }

      const { data: rq } = await supabase.from('crm_refund_requests')
        .select('*,crm_clients(full_name,phone,iin,address),crm_sales(number,created_at),crm_sale_items(name)')
        .eq('id', req.params.id).single();
      if (!rq) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      if (!['approved', 'done'].includes(String((rq as any).status))) {
        res.status(400).json({ error: 'Печать доступна только для согласованных или проведённых заявок' }); return;
      }

      const { data: branch } = await supabase.from('crm_branches')
        .select('legal_name,bin,city,address,director_name,chief_accountant_name').eq('id', branchId).single();
      const br = (branch as Record<string, unknown>) ?? {};
      const client = ((rq as any).crm_clients ?? {}) as Record<string, unknown>;
      const sale   = ((rq as any).crm_sales   ?? {}) as Record<string, unknown>;
      const amount = Math.round(Number((rq as any).approved_amount ?? (rq as any).calc_amount ?? 0));

      // Parse payments_plan to determine cash/card split
      const plan: Record<string, unknown>[] = Array.isArray((rq as any).payments_plan) ? (rq as any).payments_plan : [];
      let cashAmt = 0; let cardAmt = 0;
      if (plan.length) {
        const { data: methods } = await supabase.from('crm_payment_methods').select('id,kind');
        const kindMap = new Map((methods ?? []).map((m: any) => [Number(m.id), String(m.kind)]));
        for (const p of plan) {
          const kind2 = kindMap.get(Number(p.method_id)) ?? '';
          if (kind2 === 'cash') cashAmt += Number(p.amount); else cardAmt += Number(p.amount);
        }
      } else {
        const { data: salePays } = await supabase.from('crm_sale_payments').select('payment_method_id,amount,crm_payment_methods(kind)').eq('sale_id', (rq as any).sale_id);
        for (const p of (salePays ?? []) as any[]) {
          const k = p.crm_payment_methods?.kind ?? '';
          if (k === 'cash') cashAmt += Number(p.amount); else cardAmt += Number(p.amount);
        }
        // scale to refund amount
        const totalPaid = cashAmt + cardAmt || 1;
        cashAmt = Math.round(cashAmt / totalPaid * amount);
        cardAmt = amount - cashAmt;
      }

      const fmtDate = (d: string) => { const dt = new Date(d); return `${String(dt.getDate()).padStart(2,'0')}.${String(dt.getMonth()+1).padStart(2,'0')}.${dt.getFullYear()}`; };
      const docDate = fmtDate(new Date().toISOString());
      const saleDate = sale.created_at ? fmtDate(String(sale.created_at)) : '';
      const planName = (rq as any).crm_sale_items?.name ?? '';

      const refundMethod = cashAmt > 0 && cardAmt > 0
        ? `наличными ${cashAmt.toLocaleString('ru-KZ')} тенге и на карту ${cardAmt.toLocaleString('ru-KZ')} тенге`
        : cashAmt > 0 ? 'наличными' : 'на карту';

      let values: Record<string, string>;
      if (doc === 'rko') {
        values = {
          org_name:         String(br.legal_name ?? ''),
          bin:              String(br.bin ?? ''),
          doc_no:           String((rq as any).number ?? ''),
          doc_date:         docDate,
          doc_date_long:    docDate,
          amount:           amount.toLocaleString('ru-KZ'),
          amount_words:     amountInWords(amount),
          person_name:      String(client.full_name ?? ''),
          person_doc:       String(client.iin ?? ''),
          basis:            String((rq as any).reason ?? 'Возврат по заявке'),
          attachment:       '',
          corr_account:     '',
          purpose_code:     '',
          cash_account:     '1010',
          director:         String(br.director_name ?? ''),
          chief_accountant: String(br.chief_accountant_name ?? ''),
          cashier:          session!.display_name,
        };
      } else if (doc === 'statement') {
        values = {
          org_name:            String(br.legal_name ?? ''),
          client_fio:          String(client.full_name ?? ''),
          client_iin:          String(client.iin ?? ''),
          client_address:      String(client.address ?? ''),
          client_phone:        String(client.phone ?? ''),
          sale_date:           saleDate,
          plan_name:           planName,
          sale_price:          amount.toLocaleString('ru-KZ'),
          sale_no:             String(sale.number ?? ''),
          reason:              String((rq as any).reason ?? ''),
          refund_amount:       amount.toLocaleString('ru-KZ'),
          refund_amount_words: amountInWords(amount),
          refund_method:       refundMethod,
          doc_date:            docDate,
        };
      } else {
        // receipt or buyer — same structure
        values = {
          request_no:          String((rq as any).number ?? ''),
          doc_date:            docDate,
          org_name:            String(br.legal_name ?? ''),
          bin:                 String(br.bin ?? ''),
          client_fio:          String(client.full_name ?? ''),
          client_phone:        String(client.phone ?? ''),
          plan_name:           planName,
          refund_amount:       amount.toLocaleString('ru-KZ'),
          refund_amount_words: amountInWords(amount),
          cash_amount:         cashAmt.toLocaleString('ru-KZ'),
          card_amount:         cardAmt.toLocaleString('ru-KZ'),
          cashier:             session!.display_name,
        };
      }

      const docCode = doc === 'statement' ? 'refund_statement' : doc === 'receipt' ? 'refund_receipt' : doc === 'buyer' ? 'refund_buyer' : 'rko';
      const html = await renderDoc(docCode, values);

      // Mark printed_at on first print
      const col = `${doc}_printed_at` as const;
      if (!(rq as any)[col]) {
        await supabase.from('crm_refund_requests').update({
          [`${doc}_printed_at`]:       new Date().toISOString(),
          [`${doc}_printed_by_name`]:  session!.display_name,
        } as Record<string, unknown>).eq('id', req.params.id);
      }

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/crm/refund-requests/:id/execute — cashier executes approved refund
  r.post('/kviz/api/crm/refund-requests/:id/execute', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'kassa.refunds', 'post') && !can(session, 'kassa.refunds', 'edit')) { res.status(403).json({ error: 'Нет прав на проведение возврата' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: rq } = await supabase.from('crm_refund_requests').select('*').eq('id', req.params.id).single();
      if (!rq) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      if ((rq as any).status !== 'approved') { res.status(400).json({ error: 'Возврат можно провести только по согласованной заявке' }); return; }

      // ТЗ 155: RKO and receipt required; statement no longer required (ТЗ 194 — auto-linked at execute)
      const sql155 = await checkSql155Available();
      if (sql155) {
        const missing: string[] = [];
        if (!(rq as any).rko_printed_at)      missing.push('РКО');
        if (!(rq as any).receipt_printed_at)  missing.push('возвратный чек');
        if (missing.length) {
          res.status(409).json({ code: 'DOCS_NOT_PRINTED', missing, error: `Сначала напечатайте: ${missing.join(', ')}` }); return;
        }
      }
      const amount = Math.round(Number((rq as any).approved_amount ?? (rq as any).calc_amount ?? 0));
      if (!(amount > 0)) { res.status(400).json({ error: 'Сумма возврата по заявке равна 0' }); return; }
      const openShift = await assertShiftForMoney(null, branchId);

      // crm_refund ждёт тот же payload, что и POST /refund: shift_id, reason, created_by, items[], payments[]
      let itemsQ = supabase.from('crm_sale_items').select('id,qty,total').eq('sale_id', (rq as any).sale_id);
      if ((rq as any).sale_item_id) itemsQ = itemsQ.eq('id', (rq as any).sale_item_id);
      const { data: saleItems } = await itemsQ;
      const its = (saleItems ?? []) as Array<{ id: string; qty: number; total: number }>;
      if (!its.length) { res.status(400).json({ error: 'Позиции продажи для возврата не найдены' }); return; }

      // Сумма заявки делится по позициям и по способам оплаты пропорционально; остаток — в последнюю строку
      const split = <T>(rows: T[], weight: (r: T) => number): number[] => {
        const total = rows.reduce((s, r) => s + weight(r), 0);
        let left = amount;
        return rows.map((r, i) => {
          if (i === rows.length - 1) return left;
          const part = total > 0 ? Math.round(amount * weight(r) / total) : 0;
          left -= part; return part;
        });
      };
      const itemAmounts = split(its, r => Number(r.total ?? 0));
      const items = its.map((it, i) => ({ sale_item_id: it.id, qty: Number(it.qty ?? 1), amount: itemAmounts[i] }));

      // Возврат — тем способом, которым платили; план подтверждён при согласовании
      const plan: Record<string, unknown>[] = Array.isArray((rq as any).payments_plan) ? (rq as any).payments_plan : [];
      const available = await getRefundAvailable(String((rq as any).sale_id));
      let payments: { method_id: number; amount: number }[];
      if (plan.length) {
        payments = plan.map(p => ({ method_id: Number(p.method_id), amount: Number(p.amount) })).filter(p => p.method_id && p.amount > 0);
        const methodErr = validateRefundPayments(available, payments);
        if (methodErr) {
          res.status(409).json({ code: 'REFUND_METHOD', error: `${methodErr}. Пересогласуйте заявку.` }); return;
        }
      } else {
        if (!available.length) { res.status(400).json({ error: 'У продажи нет оплат — не понятно, каким способом вернуть деньги' }); return; }
        payments = splitRefundProportional(available, amount);
      }

      const rpcPayload = {
        sale_id: (rq as any).sale_id,
        shift_id: openShift.id,
        reason: String((rq as any).reason || 'Возврат по заявке'),
        created_by: session.display_name,
        items,
        payments,
      };

      // Check cash-negative
      const allowNeg = (req.body as Record<string, unknown>).allow_negative === true;
      const isAlreadyAllowed = !!(rq as any).minus_allowed_at;
      if (!allowNeg && !isAlreadyAllowed) {
        const { data: cashMethods } = await supabase.from('crm_payment_methods').select('id').eq('kind', 'cash');
        const cashMethodIds = new Set((cashMethods ?? []).map((m: Record<string, unknown>) => Number(m.id)));
        const cashAmt = payments.filter(p => cashMethodIds.has(p.method_id)).reduce((s, p) => s + p.amount, 0);
        if (cashAmt > 0) {
          const have = await cashInShift(openShift.id);
          if (cashAmt > have) {
            const hasNegPerm = canDo(session, 'kassa.refund_minus', 'create') || can(session, 'kassa.refund_negative', 'edit');
            if (!hasNegPerm) {
              res.status(409).json({ code: 'CASH_NEGATIVE', have, need: cashAmt,
                error: `В кассе ${have.toLocaleString('ru-KZ')} ₸, возврат наличными ${cashAmt.toLocaleString('ru-KZ')} ₸. Нужно разрешение на возврат в минус` });
              return;
            }
          }
        }
      }

      const { data: rpcResult, error: rpcErr } = await supabase.rpc('crm_refund', { p: rpcPayload });
      if (rpcErr) {
        console.error('[refund-execute] rpc error:', rpcErr.message, JSON.stringify(rpcPayload));
        res.status(400).json({ error: translateRpcError(rpcErr.message) }); return;
      }
      const refund_id = (rpcResult as any)?.refund_id ?? null;
      await supabase.from('crm_refund_requests').update({ status: 'done', refund_id, done_by_name: session.display_name, done_at: new Date().toISOString() }).eq('id', req.params.id);
      await writeAudit('crm_refund_requests', req.params.id, 'done', session.display_name);
      // ТЗ 194: auto-link statement if printed in last 30 days for this client
      if ((rq as any).client_id && !(rq as any).statement_printed_at) {
        const thirtyAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const { data: stmLog } = await supabase.from('crm_audit_log')
          .select('actor,created_at').eq('entity_type', 'client').eq('entity_id', String((rq as any).client_id))
          .eq('action', 'refund_statement_print').gte('created_at', thirtyAgo)
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (stmLog) {
          await supabase.from('crm_refund_requests').update({
            statement_printed_at: (stmLog as any).created_at, statement_printed_by_name: (stmLog as any).actor,
          }).eq('id', req.params.id);
        }
      }
      bonusSyncFire(String((rq as any).sale_id), session.display_name);
      if ((rq as any).client_id) {
        runAutomation({ clientIds: [String((rq as any).client_id)] }).catch(console.error);
        refreshLabelCacheForClient(String((rq as any).client_id), branchId).catch(() => {});
      }
      res.json({ ok: true, refund_id });
    } catch (e) {
      if (e instanceof ShiftError) { res.status(e.status).json(e.body); return; }
      res.status(500).json({ error: String(e) });
    }
  });

  // POST /kviz/api/crm/refund-requests/:id/allow-negative — allow cash-negative refund
  r.post('/kviz/api/crm/refund-requests/:id/allow-negative', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.refund_negative', 'edit', session)) return;
    try {
      const { data: rq } = await supabase.from('crm_refund_requests').select('id,status,approved_amount,calc_amount').eq('id', req.params.id).single();
      if (!rq) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      if (!['new', 'approved'].includes(String((rq as any).status))) { res.status(400).json({ error: 'Разрешить можно только для заявок «Новая» или «Согласована»' }); return; }
      const amount = Number((rq as any).approved_amount ?? (rq as any).calc_amount ?? 0);
      await supabase.from('crm_refund_requests').update({
        minus_allowed_by: session.id,
        minus_allowed_by_name: session.display_name,
        minus_allowed_at: new Date().toISOString(),
        minus_amount: amount,
      }).eq('id', req.params.id);
      await writeAudit('crm_refund_requests', req.params.id, 'allow_negative', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/crm/refund-statement/print — print refund statement from client card (ТЗ 194)
  r.post('/kviz/api/crm/refund-statement/print', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; }
    if (!can(session, 'kassa.refund_statement', 'edit')) { res.status(403).json({ error: 'Нет прав на печать заявления на возврат' }); return; }
    const branchId = getActiveBranchId(session);
    const { client_id, plan_ids, reason, amount, return_method, date } = req.body as Record<string, unknown>;
    if (!client_id) { res.status(400).json({ error: 'Не указан клиент' }); return; }
    try {
      const { data: client } = await supabase.from('crm_clients')
        .select('id,full_name,phone,iin,address,branch_id').eq('id', String(client_id)).single();
      if (!client) { res.status(404).json({ error: 'Клиент не найден' }); return; }
      if ((client as any).branch_id !== branchId) { res.status(403).json({ error: 'Клиент из другого филиала' }); return; }

      const { data: branch } = await supabase.from('crm_branches')
        .select('legal_name').eq('id', branchId).single();

      const planIdsArr = Array.isArray(plan_ids) ? (plan_ids as string[]) : [];
      let planNames: string[] = [];
      let saleNumber = '—'; let saleDate = ''; let salePrice = '';
      if (planIdsArr.length > 0) {
        const { data: cps } = await supabase.from('crm_client_plans')
          .select('name,crm_sales(number,created_at,total)').in('id', planIdsArr);
        if (cps && (cps as any[]).length > 0) {
          planNames = (cps as any[]).map(p => String(p.name ?? '')).filter(Boolean);
          const firstSale = (cps as any[])[0]?.crm_sales;
          if (firstSale) {
            saleNumber = String(firstSale.number ?? '—');
            const sd = new Date(String(firstSale.created_at));
            saleDate = `${String(sd.getDate()).padStart(2,'0')}.${String(sd.getMonth()+1).padStart(2,'0')}.${sd.getFullYear()}`;
            salePrice = amount ? String(amount) : Number(firstSale.total ?? 0).toLocaleString('ru-KZ');
          }
        }
      }
      const docDate = date ? String(date) : (() => { const d = new Date(); return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()}`; })();
      const amtNum = amount ? Number(amount) : 0;
      const values: Record<string, string> = {
        org_name:            String((branch as any)?.legal_name ?? ''),
        client_fio:          String((client as any).full_name ?? ''),
        client_iin:          String((client as any).iin ?? ''),
        client_address:      String((client as any).address ?? ''),
        client_phone:        String((client as any).phone ?? ''),
        sale_date:           saleDate,
        plan_name:           planNames.join(', ') || '—',
        sale_price:          salePrice,
        sale_no:             saleNumber,
        reason:              String(reason ?? ''),
        refund_amount:       amtNum > 0 ? amtNum.toLocaleString('ru-KZ') : '',
        refund_amount_words: amtNum > 0 ? amountInWords(amtNum) : '',
        refund_method:       String(return_method ?? ''),
        doc_date:            docDate,
      };
      const html = await renderDoc('refund_statement', values);
      await supabase.from('crm_audit_log').insert({
        entity_type: 'client', entity_id: String(client_id), action: 'refund_statement_print',
        actor: session.display_name, details: { plan_ids: planIdsArr, reason: String(reason ?? '') },
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/crm/refund-requests/:id
  r.get('/kviz/api/crm/refund-requests/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    const hasAccess = can(session, 'bp.refunds', 'view') || can(session, 'kassa.refunds', 'view') || can(session, 'reports.refunds', 'view');
    if (!hasAccess) { if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; } res.status(403).json({ error: 'Нет доступа' }); return; }
    try {
      const { data, error } = await supabase.from('crm_refund_requests')
        .select('*,crm_clients(full_name,phone,iin,address),crm_sales(number,created_at),crm_sale_items(name)').eq('id', req.params.id).single();
      if (error || !data) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Mirror history (ТЗ 145 Part 2) ───────────────────────────────────────────

  r.get('/kviz/api/crm/mirror-history', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'view', session)) return;
    const { isMirrorRunning } = await import('../jobs/fitbaseSalesMirror');
    const { data: last } = await supabase.from('job_runs')
      .select('id,started_at,finished_at,duration_ms,status,stats,error')
      .eq('job', 'fitbase-sales-mirror')
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    res.json({ running: isMirrorRunning(), last_run: last ?? null });
  });

  r.post('/kviz/api/crm/mirror-history', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    const { mirrorFitbaseOpsToCrm, isMirrorRunning } = await import('../jobs/fitbaseSalesMirror');
    if (isMirrorRunning()) { res.status(409).json({ error: 'Зеркалирование уже идёт' }); return; }
    res.json({ ok: true });
    mirrorFitbaseOpsToCrm().catch(console.error);
  });

  // ── Fitbase ↔ CRM reconcile (ТЗ 145 Part 5) ──────────────────────────────────

  r.get('/kviz/api/crm/fb-reconcile', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'view', session)) return;
    const month = String(req.query.month ?? '');
    if (!/^\d{4}-\d{2}$/.test(month)) { res.status(400).json({ error: 'Параметр month: YYYY-MM' }); return; }
    const from = `${month}-01`;
    const to   = `${month}-31`;
    try {
      const [fbOps, crmSales] = await Promise.all([
        fetchAll((off, lim) => supabase.from('fitbase_operations')
          .select('op_date,amount').eq('op_type', 'sale')
          .gte('op_date', from).lte('op_date', to).range(off, off + lim - 1)),
        fetchAll((off, lim) => supabase.from('crm_sales')
          .select('date,amount').eq('branch_id', BRANCH_ID /* ASTANA-ONLY */).eq('status', 'completed')
          .gte('date', from).lte('date', to).range(off, off + lim - 1)),
      ]);
      const fbByDate = new Map<string, number>();
      for (const op of fbOps) fbByDate.set(op.op_date as string, (fbByDate.get(op.op_date as string) ?? 0) + Number(op.amount));
      const crmByDate = new Map<string, number>();
      for (const s of crmSales) crmByDate.set(s.date as string, (crmByDate.get(s.date as string) ?? 0) + Number(s.amount));
      const dates = [...new Set([...fbByDate.keys(), ...crmByDate.keys()])].sort();
      const by_date = dates.map(date => {
        const fitbase = Math.round(fbByDate.get(date) ?? 0);
        const crm     = Math.round(crmByDate.get(date) ?? 0);
        return { date, fitbase, crm, diff: crm - fitbase };
      });
      const fitbase_total = by_date.reduce((s, r) => s + r.fitbase, 0);
      const crm_total     = by_date.reduce((s, r) => s + r.crm, 0);
      res.json({ month, fitbase_total, crm_total, diff: crm_total - fitbase_total, by_date });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Reports source switch (ТЗ 145 Part 6) ────────────────────────────────────

  r.get('/kviz/api/crm/reports-source', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'view', session)) return;
    const { data } = await supabase.from('crm_settings')
      .select('value').eq('branch_id', BRANCH_ID /* ASTANA-ONLY */).eq('key', 'reports.source').maybeSingle();
    res.json({ source: (data?.value === 'fitbase' ? 'fitbase' : 'crm') as 'crm' | 'fitbase' });
  });

  r.post('/kviz/api/crm/reports-source', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.fb_sync', 'edit', session)) return;
    const b = req.body as Record<string, unknown>;
    const src = b.source === 'fitbase' ? 'fitbase' : 'crm';
    try {
      await supabase.from('crm_settings').upsert(
        { branch_id: BRANCH_ID /* ASTANA-ONLY */, key: 'reports.source', value: src },
        { onConflict: 'branch_id,key' }
      );
      invalidateReportSourceCache();
      await writeAudit('crm_settings', BRANCH_ID /* ASTANA-ONLY */, `reports.source=${src}`, session!.display_name);
      res.json({ ok: true, source: src });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Kassa cards (ТЗ 227) ──────────────────────────────────────────────────────

  r.get('/kviz/api/crm/kassa-cards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const { data } = await supabase.from('crm_kassa_cards')
      .select('*').eq('branch_id', branchId).order('sort').order('title');
    res.json(data ?? []);
  });

  r.put('/kviz/api/crm/kassa-cards', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'settings.kassa_cards', 'edit') && !can(session, 'settings.kassa_cards', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const branchId = getActiveBranchId(session);
    const cards = req.body as Record<string, unknown>[];
    if (!Array.isArray(cards)) { res.status(400).json({ error: 'Ожидается массив' }); return; }
    try {
      await supabase.from('crm_kassa_cards').delete().eq('branch_id', branchId);
      if (cards.length) {
        const rows = cards.map((c, i) => ({ ...c, branch_id: branchId, sort: i, updated_by: session.display_name, updated_at: new Date().toISOString() }));
        await supabase.from('crm_kassa_cards').insert(rows);
      }
      await writeAudit('crm_kassa_cards', branchId, 'update', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/kassa/popular', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    const days = Number(req.query.days) || 30;
    try {
      const { data } = await supabase.rpc('crm_kassa_popular', { p_branch: branchId, p_days: days });
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Кешбэк: партии и операции клиента ────────────────────────────────────────

  r.get('/kviz/api/crm/clients/:id/bonus-lots', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const clientId = req.params.id;
    try {
      const [lotsR, opsR] = await Promise.all([
        (supabase as any).from('crm_bonus_lots').select('id,kind,amount,left_amount,expires_on,created_at,sale_id')
          .eq('client_id', clientId).gt('left_amount', 0).order('expires_on', { ascending: true }).limit(50),
        (supabase as any).from('crm_balance_ops').select('wallet,amount,reason,sale_id,created_by,created_at')
          .eq('client_id', clientId).eq('wallet', 'bonus').order('created_at', { ascending: false }).limit(50),
      ]);
      if (lotsR.error?.message?.includes('does not exist')) { res.json({ lots: [], ops: [] }); return; }
      res.json({ lots: lotsR.data ?? [], ops: opsR.data ?? [] });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Кешбэк: котировка ─────────────────────────────────────────────────────────

  r.post('/kviz/api/crm/bonus-quote', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      // Build items from cart using same logic as checkout (trust server prices)
      const rawItems = Array.isArray(b.items) ? b.items as Record<string, unknown>[] : [];
      const items = rawItems.map(it => ({
        type:       String(it.type ?? ''),
        plan_id:    it.plan_id ?? null,
        product_id: it.product_id ?? null,
        total:      Number(it.total ?? 0),
      }));
      const p = {
        branch_id:     branchId,
        discount_kind: b.discount_kind ?? 'none',
        promo_code:    b.promo_code ?? null,
        total:         items.reduce((s, it) => s + it.total, 0),
        bonus_paid:    Number(b.bonus_paid ?? 0),
        items,
      };
      const { data, error } = await (supabase as any).rpc('crm_bonus_quote', { p });
      if (error) {
        if (error.message?.includes('does not exist')) { res.json({ accrual: 0, lines: [] }); return; }
        res.status(400).json({ error: error.message }); return;
      }
      res.json(data ?? { accrual: 0, lines: [] });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Кешбэк: настройки ─────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/bonus-settings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.bonus_rules', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await (supabase as any).from('crm_bonus_settings').select('*').eq('branch_id', branchId).maybeSingle();
      res.json(data ?? {});
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/bonus-settings', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.bonus_rules', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const { data: existing } = await (supabase as any).from('crm_bonus_settings').select('is_enabled,enabled_at').eq('branch_id', branchId).maybeSingle();
      const wasEnabled = existing?.is_enabled ?? false;
      const nowEnabled = b.is_enabled === true;
      const update: Record<string, unknown> = {
        branch_id:      branchId,
        is_enabled:     nowEnabled,
        dry_run:        b.dry_run === true,
        pay_max_percent:Number(b.pay_max_percent ?? 50),
        accrue_when:    b.accrue_when ?? 'sale',
        shortage_mode:  b.shortage_mode ?? 'forgive',
        return_min_days:b.return_min_days != null ? Number(b.return_min_days) : null,
        updated_by:     session.display_name,
        updated_at:     new Date().toISOString(),
      };
      if (nowEnabled && !wasEnabled) update.enabled_at = new Date().toISOString();
      await (supabase as any).from('crm_bonus_settings').upsert(update, { onConflict: 'branch_id' });
      await writeAudit('crm_bonus_settings', branchId, 'update', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Кешбэк: правила ───────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/bonus-rules', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.bonus_rules', 'view', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await (supabase as any).from('crm_bonus_rules')
        .select('*').eq('branch_id', branchId).eq('is_deleted', false).order('sort');
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/bonus-rules', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.bonus_rules', 'edit', session)) return;
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const { data, error } = await (supabase as any).from('crm_bonus_rules').insert({
        branch_id:         branchId,
        name:              String(b.name ?? ''),
        is_enabled:        b.is_enabled !== false,
        sort:              Number(b.sort ?? 0),
        mode:              b.mode ?? 'percent',
        value:             Number(b.value ?? 0),
        scope:             b.scope ?? 'all',
        categories:        Array.isArray(b.categories) ? b.categories : [],
        auto_new_plans:    b.auto_new_plans === true,
        min_total:         b.min_total != null ? Number(b.min_total) : null,
        max_accrual:       b.max_accrual != null ? Number(b.max_accrual) : null,
        with_admin_discount: b.with_admin_discount === true,
        with_promo_code:   b.with_promo_code === true,
        with_promo_plan:   b.with_promo_plan === true,
        bonus_partial:     b.bonus_partial ?? 'none',
        bonus_full:        b.bonus_full === true,
        expires_days:      b.expires_days != null ? Number(b.expires_days) : null,
        valid_from:        b.valid_from ?? null,
        valid_to:          b.valid_to ?? null,
        is_deleted:        false,
        created_by:        session.display_name,
      }).select().single();
      if (error) { res.status(400).json({ error: error.message }); return; }
      await writeAudit('crm_bonus_rules', (data as any).id, 'create', session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/bonus-rules/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.bonus_rules', 'edit', session)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const before = await (supabase as any).from('crm_bonus_rules').select('*').eq('id', req.params.id).single();
      const fields: Record<string, unknown> = { updated_by: session.display_name, updated_at: new Date().toISOString() };
      const editable = ['name','is_enabled','sort','mode','value','scope','categories','auto_new_plans','min_total','max_accrual','with_admin_discount','with_promo_code','with_promo_plan','bonus_partial','bonus_full','expires_days','valid_from','valid_to'] as const;
      for (const k of editable) if (k in b) fields[k] = b[k];
      await (supabase as any).from('crm_bonus_rules').update(fields).eq('id', req.params.id);
      await writeAudit('crm_bonus_rules', req.params.id, 'update', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/bonus-rules/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'kassa.bonus_rules', 'edit', session)) return;
    try {
      await (supabase as any).from('crm_bonus_rules').update({ is_deleted: true, updated_by: session.display_name, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      await writeAudit('crm_bonus_rules', req.params.id, 'delete', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Кешбэк: отчёт ─────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/bonus-report', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'reports.bonuses', 'view', session)) return;
    try {
      const settings = parseReportSettings(req.query.s as string | undefined, 'bonuses');
      if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
      const resolved = await resolveBranches(session, 'bonuses', settings);
      if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
      const dateFrom = settings.period?.from;
      const dateTo   = settings.period?.to;
      let q = (supabase as any).from('crm_bonus_sales').select('*');
      if (dateFrom) q = q.gte('created_at', dateFrom);
      if (dateTo)   q = q.lte('created_at', dateTo + 'T23:59:59');
      if (resolved.branches !== 'all' && Array.isArray(resolved.branches)) q = q.in('branch_id', resolved.branches);
      const { data, error } = await q.order('created_at', { ascending: false }).limit(500);
      if (error) {
        if (error.message?.includes('does not exist')) { res.json([]); return; }
        res.status(500).json({ error: error.message }); return;
      }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
