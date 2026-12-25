import { Router, Request, Response, NextFunction } from 'express';
import { supabase } from '../db/supabase';
import { getSession, requireAdmin, getSessionWithPerms, canDo, can } from './auth';
import { getActiveBranchId as _getActiveBranchId } from '../core/branch';
import { resolveBranches, parseReportSettings } from '../core/reportFilter';
import { runFitbaseOps } from '../jobs/fitbaseOps';
import { getStaffMap } from './fin';
import { acquireLock, releaseLock } from '../core/lock';
import { getReportSource, visitsInRange } from '../lib/reportData';
import path from 'path';
import fs from 'fs';

const YEK_MS = 5 * 3600_000;
function yekToday() { return new Date(Date.now() + YEK_MS).toISOString().slice(0, 10); }

// Default shift end: weekday 22:00, weekend 20:00 (Asia/Yekaterinburg)
function defaultShiftEnd(today: string): string {
  const dow = new Date(today + 'T00:00:00Z').getUTCDay(); // 0=Sun, 6=Sat
  const endHour = (dow === 0 || dow === 6) ? 20 : 22;
  return `${today}T${String(endHour).padStart(2,'0')}:00:00+05:00`;
}

export function buildCashRouter(): Router {
  const r = Router();

  r.use('/kviz/api/cash', (req: Request, res: Response, next: NextFunction) => {
    if (!getSession(req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
    next();
  });

  // POST /kviz/api/cash/sync — trigger Fitbase ops sync (admin only)
  r.post('/kviz/api/cash/sync', async (_req, res) => {
    if (!requireAdmin(_req, res)) return;
    try {
      const locked = await acquireLock('fitbase-ops', 10 * 60);
      if (!locked) { res.json({ status: 'already_running' }); return; }
      const stats = await runFitbaseOps();
      await releaseLock('fitbase-ops');
      // Save sync time to DB
      supabase.from('sync_state').upsert({ key: 'fitbase_ops_synced_at', value: new Date().toISOString() }, { onConflict: 'key' });
      res.json({ ok: true, ...stats, synced_at: new Date().toISOString() });
    } catch (e) {
      await releaseLock('fitbase-ops').catch(() => {});
      res.status(500).json({ error: String(e) });
    }
  });

  // GET /kviz/api/cash/sync-time — last sync time (admin only)
  r.get('/kviz/api/cash/sync-time', async (_req, res) => {
    if (!requireAdmin(_req, res)) return;
    try {
      const { data } = await supabase.from('sync_state').select('value').eq('key', 'fitbase_ops_synced_at').maybeSingle();
      res.json({ synced_at: data?.value ?? null });
    } catch { res.json({ synced_at: null }); }
  });

  // GET today's ops from Supabase + shift times + last closing
  r.get('/kviz/api/cash/today', async (_req, res) => {
    const today = yekToday();
    try {
      const src = await getReportSource();
      let cash_in = 0, card_in = 0, cash_refund = 0, card_refund = 0, deposits = 0, withdrawals = 0;
      let mappedOps: Record<string,unknown>[] = [];

      if (src === 'crm') {
        const fromUtc = `${today}T00:00:00+05:00`;
        const toUtc   = `${today}T23:59:59+05:00`;
        const [{ data: pmRows }, { data: salesData }, { data: refData }] = await Promise.all([
          supabase.from('crm_payment_methods').select('id, name, kind'),
          supabase.from('crm_sales')
            .select('id, cashier, paid_at, crm_sale_items(item_type), crm_sale_payments(payment_method_id, amount)')
            .gte('paid_at', fromUtc).lte('paid_at', toUtc).eq('status', 'completed')
            .order('paid_at', { ascending: true }),
          supabase.from('crm_refunds').select('id, amount, created_at')
            .gte('created_at', fromUtc).lte('created_at', toUtc),
        ]);
        const pmKindById = new Map<number, string>();
        const pmNameById = new Map<number, string>();
        for (const pm of (pmRows ?? []) as Array<{ id: number; name: string; kind: string }>) {
          pmKindById.set(pm.id, pm.kind); pmNameById.set(pm.id, pm.name);
        }
        for (const sale of (salesData ?? []) as Record<string,unknown>[]) {
          const payments = (sale.crm_sale_payments as Record<string,unknown>[]) ?? [];
          const items    = (sale.crm_sale_items    as Record<string,unknown>[]) ?? [];
          let saleCash = 0, saleCard = 0;
          const pmNames: string[] = [];
          for (const p of payments) {
            const pmId = p.payment_method_id as number;
            const kind = pmKindById.get(pmId) ?? 'other';
            const amt  = Number(p.amount ?? 0);
            if (kind === 'deposit' || kind === 'bonus') continue;
            const pmName = pmNameById.get(pmId) ?? '';
            if (kind === 'cash') { saleCash += amt; cash_in += amt; } else { saleCard += amt; card_in += amt; }
            if (pmName && !pmNames.includes(pmName)) pmNames.push(pmName);
          }
          mappedOps.push({
            id: sale.id, pay_ts: sale.paid_at, amount: saleCash + saleCard,
            is_refund: false, op_type: 'sale',
            pay_method: saleCash > 0 && saleCard === 0 ? 'cash' : 'card',
            payment_type: pmNames.join(','),
            item_type: items.map((it: Record<string,unknown>) => it.item_type).join(','),
            cashier: sale.cashier ?? '', client: '',
          });
        }
        for (const r of (refData ?? []) as Record<string,unknown>[]) {
          const amt = Number(r.amount ?? 0);
          card_refund += amt;
          mappedOps.push({ id: r.id, pay_ts: r.created_at, amount: amt, is_refund: true, op_type: 'refund', pay_method: '', payment_type: '', item_type: '', cashier: '', client: '' });
        }
        mappedOps.sort((a, b) => String(a.pay_ts ?? '').localeCompare(String(b.pay_ts ?? '')));
      } else {
        // Fitbase branch
        const { data: opsData, error: opsErr } = await supabase
          .from('fitbase_operations')
          .select('fitbase_id,op_type,op_at,amount,pay_method,client_name,cashier,item')
          .eq('op_date', today).order('op_at', { ascending: true });
        if (opsErr) throw new Error(opsErr.message);
        const ops = (opsData || []);
        for (const op of ops) {
          const isCash = op.pay_method === 'cash';
          const amt = Number(op.amount ?? 0);
          if (op.op_type === 'sale')       { isCash ? (cash_in += amt) : (card_in += amt); }
          if (op.op_type === 'refund')     { isCash ? (cash_refund += amt) : (card_refund += amt); }
          if (op.op_type === 'deposit')    { deposits += amt; }
          if (op.op_type === 'withdrawal') { withdrawals += amt; }
        }
        mappedOps = ops.map(op => ({
          id: op.fitbase_id, pay_ts: op.op_at, amount: Number(op.amount ?? 0),
          is_refund: op.op_type === 'refund', op_type: op.op_type,
          pay_method: op.pay_method ?? '', payment_type: op.pay_method ?? '',
          item_type: op.item ?? '', cashier: op.cashier ?? '', client: op.client_name ?? '',
        }));
      }

      // Shared: shift times + closings
      const { data: shifts } = await supabase
        .from('staff_shifts').select('started_at, ended_at')
        .gte('started_at', today + 'T00:00:00+05:00').lt('started_at', today + 'T23:59:59+05:00')
        .order('started_at', { ascending: true });

      const shiftStart = (shifts ?? []).length > 0 ? shifts![0].started_at : `${today}T08:00:00+05:00`;
      const shiftEnds  = (shifts ?? []).filter(s => s.ended_at).map(s => s.ended_at!);
      const shiftEnd   = shiftEnds.length > 0 ? shiftEnds[shiftEnds.length - 1] : defaultShiftEnd(today);

      const [{ data: last }, { data: todayRec }, { data: syncState }] = await Promise.all([
        supabase.from('cash_closings').select('counted_cash,shift_date').lt('shift_date', today).order('shift_date', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('cash_closings').select('*').eq('shift_date', today).maybeSingle(),
        supabase.from('sync_state').select('value').eq('key', 'fitbase_ops_synced_at').maybeSingle(),
      ]);

      res.json({
        today,
        totals: { cash_in, card_in, cash_refund, card_refund, deposits, withdrawals },
        ops: mappedOps,
        opening_from_last: last?.counted_cash ?? null,
        last_closing_date: last?.shift_date ?? null,
        today_closing: todayRec ?? null,
        shift_start: shiftStart, shift_end: shiftEnd,
        synced_at: syncState?.value ?? null,
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET sales report from CRM tables (crm_sales + crm_refunds) for a date range
  r.get('/kviz/api/reports/sales', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin' && !can(session, 'reports.sales', 'view')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    const from = String(req.query.from || yekToday());
    const to   = String(req.query.to   || yekToday());
    const fromUtc = `${from}T00:00:00+05:00`;
    const toUtc   = `${to}T23:59:59+05:00`;
    const settings = parseReportSettings(req.query.s as string | undefined, 'sales');
    if ('error' in settings) { res.status(settings.status).json({ error: settings.error }); return; }
    const resolved = await resolveBranches(session, 'sales', settings);
    if (resolved.branches === null) { res.status(resolved.status).json({ error: resolved.error }); return; }
    if (Array.isArray(resolved.branches) && resolved.branches.length === 0) {
      res.json({ from, to, ops: [], totals: { cash_sale: 0, card_sale: 0, cash_refund: 0, card_refund: 0 }, by_manager: [], by_cashier: [], truncated: false }); return;
    }
    try {
      // Load payment methods for kind lookup (cash/cashless)
      const { data: pmRows } = await supabase.from('crm_payment_methods').select('id, name, kind');
      const pmKindById = new Map<number, string>();
      const pmNameById = new Map<number, string>();
      for (const pm of (pmRows ?? []) as Array<{ id: number; name: string; kind: string }>) {
        pmKindById.set(pm.id, pm.kind);
        pmNameById.set(pm.id, pm.name);
      }

      // Load branches for name lookup
      const { data: branchRows } = await supabase.from('crm_branches').select('id, name');
      const branchNameById = new Map<string, string>();
      for (const b of (branchRows ?? []) as Array<{ id: string; name: string }>) branchNameById.set(b.id, b.name);

      // Load sales with payments — paginate to avoid 1000-row default limit
      let salesQ = supabase.from('crm_sales')
        .select('id, number, branch_id, client_id, pay_mode, cashier, manager, total, paid_amount, debt_amount, paid_at, created_at, source, fitbase_order_id, crm_clients(full_name), crm_sale_items(item_type, name), crm_sale_payments(payment_method_id, amount)')
        .gte('paid_at', fromUtc).lte('paid_at', toUtc)
        .in('status', ['completed', 'refunded', 'partially_refunded'])
        .order('paid_at', { ascending: true });
      if (Array.isArray(resolved.branches)) salesQ = salesQ.in('branch_id', resolved.branches);

      let salesData: unknown[] = [];
      let truncated = false;
      { let pg = 0; const PG = 1000;
        while (true) {
          const { data, error } = await salesQ.range(pg * PG, (pg + 1) * PG - 1);
          if (error) throw new Error(error.message);
          salesData.push(...(data ?? []));
          if (!data || data.length < PG) break;
          if (salesData.length >= 20000) { truncated = true; break; }
          pg++;
        }
      }

      // Load refunds in range (with payment split from crm_refund_payments)
      let refundsQ = supabase.from('crm_refunds')
        .select('id, sale_id, amount, branch_id, created_at, crm_sales!inner(cashier, manager), crm_refund_payments(payment_method_id, amount)')
        .gte('created_at', fromUtc).lte('created_at', toUtc);
      if (Array.isArray(resolved.branches)) refundsQ = refundsQ.in('branch_id', resolved.branches);
      const { data: refundsData, error: refErr } = await refundsQ;
      if (refErr) throw new Error(refErr.message);

      const byManager: Record<string, number> = {};
      const byCashier: Record<string, number> = {};
      const byPayMethod: Record<string, number> = {};
      const byOpType: Record<string, number> = {};
      let cash_sale = 0, card_sale = 0, cash_refund = 0, card_refund = 0;

      type OpRow = {
        id: string; number: string; pay_ts: string; amount: number; is_refund: boolean; op_type: string;
        payment_type: string; item_type: string; items: string; cashier: string; manager: string;
        client: string; client_id: string | null; branch_name: string; branch_id: string | null; source: string;
        sale_id: string | null; pay_mode: string | null; has_plan: boolean;
        paid_amount: number | null; debt_amount: number | null;
      };
      const ops: OpRow[] = [];

      for (const sale of (salesData ?? []) as Array<Record<string, unknown>>) {
        const cashier = (sale.cashier as string) ?? '—';
        const manager = (sale.manager as string) ?? '—';
        const payTs   = (sale.paid_at as string) ?? (sale.created_at as string);
        const saleItems = (sale.crm_sale_items as Array<Record<string,unknown>>) ?? [];
        const salePayments = (sale.crm_sale_payments as Array<Record<string,unknown>>) ?? [];
        const source  = sale.source === 'fitbase' ? 'fitbase' : 'crm';

        // Sum by payment method (skip deposit/bonus from totals)
        let saleCash = 0, saleCard = 0;
        const pmNames: string[] = [];
        for (const p of salePayments) {
          const pmId = p.payment_method_id as number;
          const kind = pmKindById.get(pmId) ?? 'other';
          const pAmt = Number(p.amount ?? 0);
          const pmName = pmNameById.get(pmId) ?? 'other';
          if (kind === 'deposit' || kind === 'bonus') continue; // not counted as revenue
          if (kind === 'cash') { saleCash += pAmt; cash_sale += pAmt; }
          else { saleCard += pAmt; card_sale += pAmt; }
          byPayMethod[pmName] = (byPayMethod[pmName] ?? 0) + pAmt;
          if (!pmNames.includes(pmName)) pmNames.push(pmName);
        }
        const saleAmt = saleCash + saleCard;
        byManager[manager] = (byManager[manager] ?? 0) + saleAmt;
        byCashier[cashier] = (byCashier[cashier] ?? 0) + saleAmt;
        byOpType['sale'] = (byOpType['sale'] ?? 0) + saleAmt;

        const itemType = saleItems.map(it => it.item_type as string).join(',') || '';
        const itemNames = saleItems.map(it => it.name as string).filter(Boolean).join(', ');
        const clientRow = (sale.crm_clients as Record<string,unknown> | null) ?? null;
        const clientName = clientRow ? String(clientRow.full_name ?? '') : '';
        ops.push({
          id: sale.id as string,
          number: String(sale.number ?? ''),
          pay_ts: payTs, amount: saleAmt, is_refund: false, op_type: 'sale',
          payment_type: pmNames.join(','), item_type: itemType, items: itemNames,
          cashier, manager, client: clientName, source,
          sale_id: sale.id as string,
          client_id: (sale.client_id as string | null) ?? null,
          pay_mode: (sale.pay_mode as string | null) ?? null,
          branch_name: branchNameById.get(sale.branch_id as string) ?? '',
          branch_id: (sale.branch_id as string | null) ?? null,
          has_plan: saleItems.some(it => it.item_type === 'plan'),
          paid_amount: sale.paid_amount != null ? Number(sale.paid_amount) : null,
          debt_amount: sale.debt_amount != null ? Number(sale.debt_amount) : null,
        });
      }

      for (const refund of (refundsData ?? []) as Array<Record<string, unknown>>) {
        const origSale = (refund.crm_sales as Record<string,unknown> | null) ?? {};
        const cashier = (origSale.cashier as string) ?? '—';
        const manager = (origSale.manager as string) ?? '—';
        const amt = Number(refund.amount ?? 0);
        // Split refund into cash/card using crm_refund_payments
        const refPmts = (refund.crm_refund_payments as Array<Record<string,unknown>>) ?? [];
        let refCash = 0, refCard = 0;
        const refPmNames: string[] = [];
        for (const rp of refPmts) {
          const pmId = rp.payment_method_id as number;
          const kind = pmKindById.get(pmId) ?? 'other';
          const pAmt = Number(rp.amount ?? 0);
          if (kind === 'deposit' || kind === 'bonus') continue;
          if (kind === 'cash') refCash += pAmt; else refCard += pAmt;
          const pmName = pmNameById.get(pmId) ?? 'other';
          if (!refPmNames.includes(pmName)) refPmNames.push(pmName);
        }
        if (refCash === 0 && refCard === 0) refCard = amt; // fallback if no payment rows
        cash_refund += refCash; card_refund += refCard;
        byOpType['refund'] = (byOpType['refund'] ?? 0) + amt;
        ops.push({
          id: refund.id as string, number: '',
          pay_ts: refund.created_at as string,
          amount: amt, is_refund: true, op_type: 'refund',
          payment_type: refPmNames.join(','), item_type: '', items: '',
          cashier, manager, client: '', source: 'crm',
          sale_id: (refund.sale_id as string | null) ?? null,
          client_id: null, pay_mode: null,
          branch_name: branchNameById.get(refund.branch_id as string) ?? '',
          branch_id: (refund.branch_id as string | null) ?? null,
          has_plan: false,
          paid_amount: null, debt_amount: null,
        });
      }

      res.json({
        from, to, truncated,
        totals: { cash_sale, card_sale, cash_refund, card_refund },
        by_manager: Object.entries(byManager).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
        by_cashier: Object.entries(byCashier).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
        by_pay_method: Object.entries(byPayMethod).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
        by_op_type: Object.entries(byOpType).map(([name, amount]) => ({ name, amount })),
        ops: ops.sort((a, b) => a.pay_ts.localeCompare(b.pay_ts)),
      });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Кассиры для ручной правки: имена Fitbase из fin_staff (активные сотрудники)
  r.get('/kviz/api/reports/cashier-options', async (req, res) => {
    const session = getSession(req)!;
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }
    const staff = await getStaffMap();
    res.json({ names: [...staff.keys()].sort((a, b) => a.localeCompare(b, 'ru')) });
  });

  // Ручная смена кассира продажи (кассир провёл продажу под чужой учёткой Fitbase).
  // fitbase_operations.cashier_manual=true — синк Fitbase эту правку не затрёт.
  r.patch('/kviz/api/reports/sales/:id/cashier', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!canDo(session, 'reports.sales_cashier', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет доступа: cashier — reports.sales' }); return;
    }
    const cashier = String(req.body?.cashier ?? '').trim();
    const staff = await getStaffMap();
    if (!staff.has(cashier)) { res.status(400).json({ error: 'Выберите кассира из списка сотрудников' }); return; }
    try {
      const { data: sale, error: sErr } = await supabase.from('crm_sales')
        .select('id, cashier, fitbase_order_id').eq('id', req.params.id).maybeSingle();
      if (sErr) throw new Error(sErr.message);
      if (!sale) { res.status(404).json({ error: 'Продажа не найдена' }); return; }
      const { error: uErr } = await supabase.from('crm_sales').update({ cashier }).eq('id', sale.id);
      if (uErr) throw new Error(uErr.message);
      if (sale.fitbase_order_id != null) {
        const { error: oErr } = await supabase.from('fitbase_operations')
          .update({ cashier, cashier_manual: true })
          .eq('raw->>order_id', String(sale.fitbase_order_id)).eq('op_type', 'sale');
        if (oErr) throw new Error(oErr.message);
      }
      await supabase.from('crm_audit_log').insert({
        entity_type: 'crm_sale', entity_id: String(sale.id), action: 'cashier_change',
        actor: session.display_name, details: { from: sale.cashier, to: cashier, fitbase_order_id: sale.fitbase_order_id },
      });
      res.json({ ok: true, cashier });
    } catch (e) {
      console.error('[reports] cashier change:', e);
      res.status(500).json({ error: 'Не удалось сменить кассира, попробуйте ещё раз' });
    }
  });

  // GET occupancy report from fitbase_visits (admin only)
  r.get('/kviz/api/reports/occupancy', async (req, res) => {
    const session = getSession(req)!;
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только admin' }); return; }
    const from = String(req.query.from || yekToday());
    const to   = String(req.query.to   || yekToday());
    const COLS = 'fitbase_id,client_fitbase_id,client_name,client_phone,status,visit_at,visit_date,service,resource,abonement,is_trial';
    try {
      const src = await getReportSource();
      if (src === 'crm') {
        let visits = await visitsInRange(from, to);
        if (req.query.resource) visits = visits.filter(v => v.device_name === req.query.resource);
        if (req.query.status !== undefined && req.query.status !== '')
          visits = visits.filter(v => v.status_num === Number(req.query.status));
        const mapped = visits.map(v => ({
          fitbase_id: v.booking_id, client_fitbase_id: v.client_fitbase_id,
          client_name: v.client_name, client_phone: v.client_phone,
          status: v.status_num, visit_at: v.visit_at, visit_date: v.visit_date,
          service: v.trainer_name, resource: v.device_name, abonement: null, is_trial: v.is_trial,
        }));
        const resources  = [...new Set(mapped.map(v => v.resource).filter(Boolean))] as string[];
        const statuses   = [...new Set(mapped.map(v => String(v.status ?? '')).filter(Boolean))].sort();
        res.json({ visits: mapped, resources, abonements: [], statuses, total: mapped.length, unique_clients: new Set(mapped.map(v => v.client_fitbase_id).filter(Boolean)).size, from, to });
        return;
      }
      // Primary: filter by visit_date (populated after sync fix)
      let q = supabase.from('fitbase_visits').select(COLS)
        .gte('visit_date', from).lte('visit_date', to).order('visit_at', { ascending: true });
      if (req.query.resource) q = q.eq('resource', req.query.resource as string);
      if (req.query.abonement) q = q.eq('abonement', req.query.abonement as string);
      if (req.query.status !== undefined && req.query.status !== '') q = q.eq('status', Number(req.query.status));

      // Fallback: legacy rows where visit_date = NULL but visit_at is set
      let qNull = supabase.from('fitbase_visits').select(COLS)
        .is('visit_date', null).not('visit_at', 'is', null).order('visit_at', { ascending: true });
      if (req.query.resource) qNull = qNull.eq('resource', req.query.resource as string);
      if (req.query.abonement) qNull = qNull.eq('abonement', req.query.abonement as string);
      if (req.query.status !== undefined && req.query.status !== '') qNull = qNull.eq('status', Number(req.query.status));

      const [{ data, error }, { data: nullData }] = await Promise.all([q, qNull]);
      if (error) throw new Error(error.message);

      const yekDateOf = (iso: string) => new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString().slice(0, 10);
      const fallback = (nullData || []).filter(v => {
        if (!v.visit_at) return false;
        const d = yekDateOf(v.visit_at);
        return d >= from && d <= to;
      }).map(v => ({ ...v, visit_date: yekDateOf(v.visit_at!) }));

      const visits = [...(data || []), ...fallback];

      const resources  = [...new Set(visits.map(v => v.resource).filter(Boolean))] as string[];
      const abonements = [...new Set(visits.map(v => v.abonement).filter(Boolean))] as string[];
      const statuses   = [...new Set(visits.map(v => String(v.status ?? '')).filter(s => s !== ''))].sort();
      const total = visits.length;
      const uniqueClients = new Set(visits.map(v => v.client_fitbase_id).filter(Boolean)).size;

      res.json({ visits, resources, abonements, statuses, total, unique_clients: uniqueClients, from, to });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET closing Excel template (binary xlsx)
  r.get('/kviz/api/cash/closing-template', (_req, res) => {
    if (!getSession(_req)) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const tplPath = path.resolve('templates', 'zakrytie-smeny.xlsx');
    if (!fs.existsSync(tplPath)) { res.status(404).json({ error: 'Шаблон не найден' }); return; }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="zakrytie-smeny-template.xlsx"');
    res.sendFile(tplPath);
  });

  // POST upsert today's closing (one per day)
  r.post('/kviz/api/cash/closing', async (req, res) => {
    const session = getSession(req)!;
    const today = yekToday();
    const b = req.body as Record<string, unknown>;

    const row: Record<string, unknown> = {
      shift_date:             today,
      closed_by:              session.display_name,
      closed_at:              new Date().toISOString(),
      opening_cash:           Number(b.opening_cash      ?? 0),
      cash_in:                Number(b.cash_in           ?? 0),
      noncash_in:             Number(b.noncash_in        ?? 0),
      noncash_out:            Number(b.noncash_out       ?? 0),
      refunds:                Number(b.refunds           ?? 0),
      deposits:               Number(b.deposits          ?? 0),
      withdrawals:            Number(b.withdrawals       ?? 0),
      expenses:               b.expenses                 ?? [],
      cash_count:             b.cash_count               ?? {},
      counted_cash:           b.counted_cash  != null ? Number(b.counted_cash)  : null,
      expected_cash:          b.expected_cash != null ? Number(b.expected_cash) : null,
      discrepancy:            b.discrepancy   != null ? Number(b.discrepancy)   : null,
      crm_discrepancy_note:   b.crm_discrepancy_note     ?? null,
      other_discrepancy_note: b.other_discrepancy_note   ?? null,
      remarks:                b.remarks                  ?? null,
      shift_start:            b.shift_start              ?? null,
      shift_end:              b.shift_end                ?? null,
      fitbase_ops:            b.fitbase_ops              ?? [],
    };

    const { data, error } = await supabase
      .from('cash_closings')
      .upsert(row, { onConflict: 'shift_date' })
      .select('*').single();

    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data);
  });

  return r;
}
