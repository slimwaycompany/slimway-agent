import { Router, Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, canDo, getSession } from './auth';
import { salesInRange, refundsInRange, leadsInRange, getReportSource, crmContractsByFbClient } from '../lib/reportData';
import { classifyPurchase, crmSaleToOrder, asCBC, fetchAll, OrderRow } from './metrics';
import { computeTbuSummary } from './fin';
import { FIRST_BRANCH_ID } from '../core/branch';

const NON_EXPENSE_CODES = new Set(['safe_in', 'safe_out']);
const CACHE_TTL = 60_000;
const _cache = new Map<string, { data: unknown; ts: number }>();

function getCached(key: string): unknown | null {
  const e = _cache.get(key);
  return e && Date.now() - e.ts < CACHE_TTL ? e.data : null;
}
function setCache(key: string, data: unknown): void {
  _cache.set(key, { data, ts: Date.now() });
  // prune old entries to avoid unbounded growth
  if (_cache.size > 200) {
    const cutoff = Date.now() - CACHE_TTL * 2;
    for (const [k, v] of _cache) { if (v.ts < cutoff) _cache.delete(k); }
  }
}

function addDaysStr(d: string, n: number): string {
  const dt = new Date(d + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

function prevPeriod(from: string, to: string): { from: string; to: string } {
  const days = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400_000) + 1;
  const pTo = addDaysStr(from, -1);
  const pFrom = addDaysStr(pTo, -(days - 1));
  return { from: pFrom, to: pTo };
}

function yearAgoPeriod(from: string, to: string): { from: string; to: string } {
  const y = (s: string) => `${Number(s.slice(0, 4)) - 1}${s.slice(4)}`;
  return { from: y(from), to: y(to) };
}

interface KpiResult {
  period: { from: string; to: string };
  net_revenue: number;
  gross_revenue: number;
  refund_amount: number;
  refund_count: number;
  sales_count: number;
  avg_check: number;
  new_count: number; new_amount: number;
  renewal_count: number; renewal_amount: number;
  returned_count: number; returned_amount: number;
  goods_count: number; goods_amount: number;
  leads_count: number;
  leads_by_source: { source: string; count: number; bought: number }[];
  daily: { date: string; amount: number; plan_line?: number }[];
  by_seller: { name: string; sales: number; new: number; renewals: number; plan: number | null; pct: number | null }[];
  plan: { sales_plan: number; leads_plan: number | null; achieved_pct: number; forecast: number; today_target: number | null } | null;
  budget_total: number | null;
  budget_days_filled: number;
  budget_days_total: number;
  tbu?: unknown;
  expenses?: unknown;
  costs?: unknown;
  roas?: number | null;
  roi?: number | null;
  error?: string;
}

async function fetchKpis(from: string, to: string, branchId: string, canMoney: boolean): Promise<KpiResult> {
  const src = await getReportSource();
  if (src !== 'crm') return {
    period: { from, to }, net_revenue: 0, gross_revenue: 0, refund_amount: 0, refund_count: 0,
    sales_count: 0, avg_check: 0, new_count: 0, new_amount: 0, renewal_count: 0, renewal_amount: 0,
    returned_count: 0, returned_amount: 0, goods_count: 0, goods_amount: 0, leads_count: 0,
    leads_by_source: [], daily: [], by_seller: [], plan: null, budget_total: null,
    budget_days_filled: 0, budget_days_total: 0, error: 'Только для CRM-режима',
  };

  const [crmSales, crmRefunds, crmLeads] = await Promise.all([
    salesInRange(from, to, branchId),
    refundsInRange(from, to, branchId),
    leadsInRange(from, to, branchId),
  ]);

  const purCids = [...new Set(crmSales.map(s => s.client_fitbase_id).filter((x): x is number => x != null))];
  const contractsByClient = asCBC(await crmContractsByFbClient(purCids));
  const saleOrders = crmSales.map(crmSaleToOrder);
  const refundOrders: OrderRow[] = crmRefunds.map(r => ({
    amount: r.amount, cid: null, manager: null, cashier: r.original_cashier,
    item: null, date: r.date, clientName: null, itemType: null, itemId: null,
  }));

  const classify = (o: OrderRow) => classifyPurchase(o, contractsByClient);
  const refundAmt = refundOrders.reduce((s, o) => s + o.amount, 0);
  const newOrders      = saleOrders.filter(o => classify(o) === 'new');
  const renewOrders    = saleOrders.filter(o => classify(o) === 'renewal');
  const returnedOrders = saleOrders.filter(o => classify(o) === 'returned');
  const goodsOrders    = saleOrders.filter(o => classify(o) === 'goods');
  const totalSalesAmt  = saleOrders.reduce((s, o) => s + o.amount, 0);
  const netRevenue     = totalSalesAmt - refundAmt;
  const nonZeroSales   = saleOrders.filter(o => o.amount > 0);
  const avgCheck       = nonZeroSales.length > 0 ? Math.round(totalSalesAmt / nonZeroSales.length) : 0;

  // Daily breakdown
  const dailyMap = new Map<string, number>();
  for (const o of saleOrders) {
    if (o.date) dailyMap.set(o.date, (dailyMap.get(o.date) ?? 0) + o.amount);
  }
  const dailySorted = [...dailyMap.entries()].map(([date, amount]) => ({ date, amount })).sort((a, b) => a.date.localeCompare(b.date));

  // By seller (key = cashier)
  const sellerMap = new Map<string, { sales: number; new: number; renewals: number }>();
  for (const o of saleOrders) {
    const name = o.cashier || o.manager || '(нет)';
    if (!sellerMap.has(name)) sellerMap.set(name, { sales: 0, new: 0, renewals: 0 });
    const s = sellerMap.get(name)!;
    s.sales += o.amount;
    if (classify(o) === 'new') s.new += o.amount;
    if (classify(o) === 'renewal') s.renewals += o.amount;
  }

  // Leads by source
  const sourceMap = new Map<string, { count: number; bought: number }>();
  for (const l of crmLeads) {
    const src = l.source ?? '(без источника)';
    if (!sourceMap.has(src)) sourceMap.set(src, { count: 0, bought: 0 });
    sourceMap.get(src)!.count++;
    if (l.stage_kind === 'won') sourceMap.get(src)!.bought++;
  }

  // Plan
  const mo = from.slice(0, 7);
  const monthFrom = `${mo}-01`;
  const dimNum = new Date(Number(mo.slice(0, 4)), Number(mo.slice(5)), 0).getDate();
  const [planRes, dayInputRes, sellerPlanRes] = await Promise.all([
    supabase.from('metrics_month_plan').select('leads_plan,sales_plan').eq('month', monthFrom).eq('branch_id', branchId).maybeSingle(),
    supabase.from('metrics_day_input').select('day,budget,leads_plan,sales_plan').eq('branch_id', branchId).gte('day', from).lte('day', to),
    supabase.from('metrics_seller_plan').select('seller,sales_plan').eq('branch_id', branchId).eq('month', monthFrom),
  ]);

  const planSales = (planRes.data as Record<string,unknown> | null)?.sales_plan != null ? Number((planRes.data as Record<string,unknown>).sales_plan) : null;
  const planLeads = (planRes.data as Record<string,unknown> | null)?.leads_plan != null ? Number((planRes.data as Record<string,unknown>).leads_plan) : null;
  const dayInputRows = (dayInputRes.data ?? []) as Record<string, unknown>[];
  const sellerPlanRows = (sellerPlanRes.data ?? []) as Record<string, unknown>[];

  const totalBudget = dayInputRows.reduce((s, r) => s + Number(r.budget ?? 0), 0);
  const budgetDaysFilled = dayInputRows.filter(r => Number(r.budget ?? 0) > 0).length;
  const daysInPeriod = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400_000) + 1;

  const sellerPlanMap = new Map(sellerPlanRows.map(r => [String(r.seller), Number(r.sales_plan ?? 0)]));
  const bySeller = [...sellerMap.entries()].map(([name, v]) => ({
    name, ...v,
    plan: sellerPlanMap.has(name) ? sellerPlanMap.get(name)! : null,
    pct: sellerPlanMap.has(name) ? Math.round(100 * v.sales / (sellerPlanMap.get(name) || 1)) : null,
  })).sort((a, b) => b.sales - a.sales);

  const yekNow = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const daysPassed = Math.max(1, Math.round((new Date(yekNow).getTime() - new Date(from).getTime()) / 86400_000) + 1);
  const dailyRate  = daysPassed > 0 ? totalSalesAmt / daysPassed : 0;
  const forecast   = Math.round(dailyRate * daysInPeriod);
  const todayTarget = planSales ? Math.round(planSales * daysPassed / dimNum) : null;

  const planInfo = planSales ? {
    sales_plan: planSales, leads_plan: planLeads,
    achieved_pct: Math.round(100 * totalSalesAmt / planSales),
    forecast, today_target: todayTarget,
  } : null;

  const dailyPlanAmt = planSales ? planSales / dimNum : null;
  let cumPlan = 0;
  const dailyWithPlan = dailySorted.map((d) => {
    if (dailyPlanAmt) cumPlan += dailyPlanAmt;
    return { ...d, ...(dailyPlanAmt ? { plan_line: Math.round(cumPlan) } : {}) };
  });

  const result: KpiResult = {
    period: { from, to },
    net_revenue: netRevenue, gross_revenue: totalSalesAmt, refund_amount: refundAmt, refund_count: refundOrders.length,
    sales_count: nonZeroSales.length, avg_check: avgCheck,
    new_count: newOrders.length, new_amount: newOrders.reduce((s, o) => s + o.amount, 0),
    renewal_count: renewOrders.length, renewal_amount: renewOrders.reduce((s, o) => s + o.amount, 0),
    returned_count: returnedOrders.length, returned_amount: returnedOrders.reduce((s, o) => s + o.amount, 0),
    goods_count: goodsOrders.length, goods_amount: goodsOrders.reduce((s, o) => s + o.amount, 0),
    leads_count: crmLeads.length,
    leads_by_source: [...sourceMap.entries()].map(([source, v]) => ({ source, ...v })).sort((a, b) => b.count - a.count),
    daily: dailyWithPlan, by_seller: bySeller, plan: planInfo,
    budget_total: totalBudget > 0 ? totalBudget : null,
    budget_days_filled: budgetDaysFilled, budget_days_total: daysInPeriod,
  };

  if (canMoney) {
    // TBU
    if (branchId === FIRST_BRANCH_ID) {
      try {
        const tbu = await computeTbuSummary();
        const cumRev = dailySorted.reduce((acc, d, i) => { acc[i] = (acc[i - 1] ?? 0) + d.amount; return acc; }, [] as number[]);
        let milestoneDate: string | undefined;
        if (tbu.tbu_month) {
          for (let i = 0; i < dailySorted.length; i++) {
            if (cumRev[i] >= tbu.tbu_month) { milestoneDate = dailySorted[i].date; break; }
          }
        }
        result.tbu = {
          monthly_target: tbu.tbu_month, achieved: totalSalesAmt,
          achieved_pct: tbu.tbu_month ? Math.round(100 * totalSalesAmt / tbu.tbu_month) : null,
          remaining: tbu.tbu_month ? Math.max(0, tbu.tbu_month - totalSalesAmt) : null,
          milestone_date: milestoneDate, tbu_day: tbu.tbu_day,
        };
        result.costs = {
          total: tbu.tbu_month ? Math.round(tbu.fixed_costs * daysInPeriod / tbu.days_in_month) : null,
          staff_salary: Math.round(tbu.staff_salary * daysInPeriod / tbu.days_in_month),
          fixed_items: Math.round((tbu.fixed_costs - tbu.staff_salary) * daysInPeriod / tbu.days_in_month),
        };
      } catch (e) {
        result.tbu = null; result.costs = null;
      }
    } else {
      result.tbu = { error: 'Нет данных по филиалу' };
      result.costs = { error: 'Нет данных по филиалу' };
    }

    // Expenses from RKOs
    try {
      const rkoRes = await fetchAll((off, lim) =>
        supabase.from('finance_cash_docs')
          .select('id,amount,item_id')
          .eq('kind', 'rko').eq('status', 'posted').eq('branch_id', branchId)
          .gte('posted_at', from + 'T00:00:00+05:00').lte('posted_at', to + 'T23:59:59+05:00')
          .range(off, off + lim - 1)
      );
      const itemIds = [...new Set(rkoRes.map(d => String(d.item_id ?? '')).filter(Boolean))];
      const itemMap = new Map<string, { name: string; code: string }>();
      if (itemIds.length > 0) {
        const { data: itemRows } = await supabase.from('bp_expense_items').select('id,name,code').in('id', itemIds);
        for (const r of itemRows ?? []) itemMap.set(String((r as Record<string,unknown>).id), r as { name: string; code: string });
      }
      const expDocs = rkoRes.filter(d => {
        const item = itemMap.get(String(d.item_id ?? ''));
        return !item || !NON_EXPENSE_CODES.has(item.code ?? '');
      });
      const totalExp = expDocs.reduce((s, d) => s + Number(d.amount ?? 0), 0);
      const byItemMap = new Map<string, number>();
      for (const d of expDocs) {
        const item = itemMap.get(String(d.item_id ?? ''));
        const name = item?.name ?? 'Без статьи';
        byItemMap.set(name, (byItemMap.get(name) ?? 0) + Number(d.amount ?? 0));
      }
      result.expenses = { total: totalExp, by_item: [...byItemMap.entries()].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount) };
    } catch { result.expenses = null; }

    // ROI / ROAS
    if (result.budget_total && result.budget_total > 0) {
      result.roas = Math.round(10 * result.new_amount / result.budget_total) / 10;
    }
    const costs = result.costs as { total?: number | null } | null | undefined;
    if (costs?.total != null && costs.total > 0) {
      result.roi = Math.round(10 * (netRevenue - costs.total) / costs.total) / 10;
    }
  }

  return result;
}

export function buildDashboardsRouter(): Router {
  const router = Router();

  // ── Data endpoint ─────────────────────────────────────────────────────────

  router.get('/kviz/api/dashboards/data', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const isAdmin = session.role === 'admin';
    if (!isAdmin && !canDo(session, 'dashboards.main', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const canMoney = isAdmin || canDo(session, 'dashboards.money', 'view');
    try {
      const from     = String(req.query.from || new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10));
      const to       = String(req.query.to   || new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10));
      const branchId = String(req.query.branch || FIRST_BRANCH_ID);
      const compare  = String(req.query.compare || '');

      const cacheKey = `${from}:${to}:${branchId}:${canMoney}`;
      const cached = getCached(cacheKey);
      if (cached) { res.json(cached); return; }

      const data = await fetchKpis(from, to, branchId, canMoney) as unknown as Record<string, unknown>;

      if (compare === 'prev' || compare === 'year') {
        const cp = compare === 'prev' ? prevPeriod(from, to) : yearAgoPeriod(from, to);
        const compKey = `${cp.from}:${cp.to}:${branchId}:${canMoney}`;
        const compCached = getCached(compKey);
        const compData = compCached ?? await fetchKpis(cp.from, cp.to, branchId, canMoney);
        if (!compCached) setCache(compKey, compData);
        data.compare_period = cp;
        data.compare_data = compData;
      }

      setCache(cacheKey, data);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── app_dashboards CRUD ───────────────────────────────────────────────────

  router.get('/kviz/api/app-dashboards', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data, error } = await supabase.from('app_dashboards')
        .select('*')
        .or(`owner_user_id.eq.${session.id},is_shared.eq.true`)
        .order('sort').order('created_at');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data ?? []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.post('/kviz/api/app-dashboards', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { name, layout, is_shared } = req.body as Record<string, unknown>;
      if (!name || !String(name).trim()) { res.status(400).json({ error: 'Укажите название' }); return; }
      const isAdmin = session.role === 'admin';
      const canShared = isAdmin || canDo(session, 'dashboards.shared', 'edit');
      const { data: maxSort } = await supabase.from('app_dashboards').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle();
      const sort = ((maxSort as Record<string,unknown> | null)?.sort as number ?? 0) + 1;
      const { data, error } = await supabase.from('app_dashboards').insert({
        name: String(name).trim(), owner_user_id: session.id,
        is_shared: canShared && Boolean(is_shared),
        layout: layout ?? [], sort,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.put('/kviz/api/app-dashboards/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: existing, error: fetchErr } = await supabase.from('app_dashboards').select('owner_user_id,is_shared').eq('id', req.params.id).maybeSingle();
      if (fetchErr || !existing) { res.status(404).json({ error: 'Не найдено' }); return; }
      const isOwner = (existing as Record<string,unknown>).owner_user_id === session.id;
      const isAdmin = session.role === 'admin';
      const canEdit = isOwner || isAdmin;
      const canShared = isAdmin || canDo(session, 'dashboards.shared', 'edit');
      if (!canEdit && !((existing as Record<string,unknown>).is_shared && canShared)) {
        res.status(403).json({ error: 'Нет прав' }); return;
      }
      const b = req.body as Record<string, unknown>;
      const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (b.name !== undefined) payload.name = String(b.name).trim();
      if (b.layout !== undefined) payload.layout = b.layout;
      if (b.sort !== undefined) payload.sort = Number(b.sort);
      if (b.is_shared !== undefined && canShared) payload.is_shared = Boolean(b.is_shared);
      const { data, error } = await supabase.from('app_dashboards').update(payload).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  router.delete('/kviz/api/app-dashboards/:id', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: existing } = await supabase.from('app_dashboards').select('owner_user_id').eq('id', req.params.id).maybeSingle();
      if (!existing) { res.status(404).json({ error: 'Не найдено' }); return; }
      const isOwner = (existing as Record<string,unknown>).owner_user_id === session.id;
      if (!isOwner && session.role !== 'admin') { res.status(403).json({ error: 'Нет прав' }); return; }
      await supabase.from('app_dashboards').delete().eq('id', req.params.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return router;
}
