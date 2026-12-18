import { supabase } from '../db/supabase';
import { acquireLock, releaseLock } from '../core/lock';
import { FIRST_BRANCH_ID } from '../core/branch';

export const JOB_NAME = 'fitbase-sales-mirror';
const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: Fitbase sales mirror

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// Re-use the same ITEM_TYPE_MAP and PM_SYNONYMS from fitbaseHistoryImport
const ITEM_TYPE_MAP: Record<string, 'plan' | 'product' | 'deposit'> = {
  contract: 'plan', subscription: 'plan', service: 'plan', ticket: 'plan',
  product: 'product', item: 'product', товар: 'product',
  deposit: 'deposit', prepayment: 'deposit',
};
const PM_SYNONYMS: Record<string, string> = {
  'нал': 'наличные', 'наличными': 'наличные', 'наличный': 'наличные', 'cash': 'наличные',
  'картой': 'карта', 'карточкой': 'карта', 'безнал': 'карта', 'безналичные': 'карта',
  'безналичный': 'карта', 'терминал': 'карта', 'terminal': 'карта', 'card': 'карта',
  'каспи': 'kaspi qr', 'kaspi': 'kaspi qr', 'каспи qr': 'kaspi qr', 'kaspi qr': 'kaspi qr',
  'kaspi gold': 'kaspi qr', 'kaspi gold qr': 'kaspi qr', 'kaspi gold карта': 'kaspi qr',
  'kaspi gold (qr / карта)': 'kaspi qr',
  'kaspi рассрочка': 'рассрочка kaspi 0-0-12', 'рассрочка kaspi': 'рассрочка kaspi 0-0-12',
  'рассрочка каспи': 'рассрочка kaspi 0-0-12',
  'halyk': 'рассрочка halyk', 'халык': 'рассрочка halyk',
  'депозит': 'с депозита', 'deposit': 'с депозита', 'с баланса': 'с депозита', 'баланс': 'с депозита',
  'бонус': 'бонусами', 'bonus': 'бонусами', 'бонусные': 'бонусами',
};
const PM_SYS_KIND: Record<string, string> = { cash: 'cash', deposit: 'deposit', bonus: 'bonus' };

function tsToIso(v: unknown): string | null {
  if (!v) return null;
  const n = Number(v);
  if (n > 0) return new Date(n * 1000).toISOString();
  if (typeof v === 'string') { const d = new Date(v); return isNaN(d.getTime()) ? null : d.toISOString(); }
  return null;
}

export interface SalesMirrorResult {
  sales_created: number;
  refunds_created: number;
  errors: string[];
}

let _running = false;

export async function mirrorFitbaseOpsToCrm(): Promise<SalesMirrorResult> {
  const result: SalesMirrorResult = { sales_created: 0, refunds_created: 0, errors: [] };

  const locked = await acquireLock(JOB_NAME, 10 * 60);
  if (!locked) return { ...result, errors: ['already_running'] };

  _running = true;
  const startedAt = new Date().toISOString();
  try {
    // Load payment methods
    const { data: pmData } = await supabase.from('crm_payment_methods').select('id, name, kind');
    const pmByName = new Map<string, number>();
    const pmByKind = new Map<string, number>();
    let depositPmId: number | null = null, bonusPmId: number | null = null;
    for (const pm of (pmData ?? []) as Array<{ id: number; name: string; kind: string }>) {
      pmByName.set(pm.name.toLowerCase().trim(), pm.id);
      pmByKind.set(pm.kind, pm.id);
      if (pm.kind === 'deposit') depositPmId = pm.id;
      if (pm.kind === 'bonus') bonusPmId = pm.id;
    }

    // Load all sale ops from fitbase_operations (op_type=sale or negative amounts = refunds)
    // We group positive steps by order_id; negative steps are refunds by step id
    let page = 0;
    const PAGE = 1000;
    const allOps: Record<string, unknown>[] = [];

    while (true) {
      const { data, error } = await supabase
        .from('fitbase_operations')
        .select('fitbase_id, op_type, cashier, manager, op_at, raw')
        .in('op_type', ['sale', 'refund'])
        .range(page * PAGE, (page + 1) * PAGE - 1);
      if (error) throw new Error(error.message);
      allOps.push(...(data ?? []));
      if ((data ?? []).length < PAGE) break;
      page++;
    }

    // Group sale-steps by order_id (from raw.order_id)
    const orderMap = new Map<number, Record<string, unknown>[]>();
    const refundSteps: Record<string, unknown>[] = [];

    for (const op of allOps) {
      const raw = op.raw as Record<string, unknown>;
      if (op.op_type === 'sale') {
        const orderId = raw.order_id != null ? Number(raw.order_id) : null;
        if (!orderId) continue;
        if (!orderMap.has(orderId)) orderMap.set(orderId, []);
        orderMap.get(orderId)!.push(raw);
      } else if (op.op_type === 'refund') {
        refundSteps.push(raw);
      }
    }

    // Find which order_ids are already in crm_sales
    const orderIds = [...orderMap.keys()];
    const { data: existingSalesData } = await supabase
      .from('crm_sales')
      .select('fitbase_order_id')
      .in('fitbase_order_id', orderIds);
    const existingOrderIds = new Set(
      (existingSalesData ?? []).map((r: Record<string,unknown>) => Number(r.fitbase_order_id))
    );

    // Find which refund step_ids are already in crm_refunds
    const refundFbIds = refundSteps.map(s => Number(s.id)).filter(Boolean);
    const { data: existingRefundsData } = refundFbIds.length
      ? await supabase.from('crm_refunds').select('fitbase_step_id').in('fitbase_step_id', refundFbIds)
      : { data: [] };
    const existingRefundIds = new Set(
      (existingRefundsData ?? []).map((r: Record<string,unknown>) => Number(r.fitbase_step_id))
    );

    // Load client lookup: fitbase_client_id → crm_clients.id
    const { data: crmClients } = await supabase
      .from('crm_clients')
      .select('id, fitbase_client_id')
      .not('fitbase_client_id', 'is', null)
      .eq('is_deleted', false);
    const clientByFbId = new Map<number, string>();
    for (const c of (crmClients ?? []) as Array<{ id: string; fitbase_client_id: number }>) {
      clientByFbId.set(c.fitbase_client_id, c.id);
    }

    // Process new orders
    for (const [orderId, steps] of orderMap) {
      if (existingOrderIds.has(orderId)) continue;

      const clientFbId = (steps[0].client as Record<string,unknown> | null)?.id != null
        ? Number((steps[0].client as Record<string,unknown>).id)
        : null;
      const clientId = clientFbId ? (clientByFbId.get(clientFbId) ?? null) : null;

      let orderValid = true;
      const itemInserts: Record<string, unknown>[] = [];
      const payInserts: Record<string, unknown>[] = [];

      for (const s of steps) {
        const rawItemType = String(s.item_type ?? '').toLowerCase().trim();
        const crmItemType = ITEM_TYPE_MAP[rawItemType];
        if (!crmItemType) {
          result.errors.push(`order ${orderId}: unknown item_type="${rawItemType}", skipped`);
          orderValid = false;
          break;
        }

        const itemName = (s.item as Record<string,unknown> | null)?.name as string ?? null;
        const stepAmt = Number(s.amount);
        const fbItemId = (s.item as Record<string,unknown> | null)?.id != null ? Number((s.item as Record<string,unknown>).id) : null;
        const fbContractId = (rawItemType === 'contract' || rawItemType === 'ticket')
          ? (s.contract_id != null ? Number(s.contract_id) : fbItemId)
          : (s.contract_id != null ? Number(s.contract_id) : null);

        itemInserts.push({ sale_id: '', item_type: crmItemType, name: itemName, qty: 1, unit_price: stepAmt, total: stepAmt, fitbase_contract_id: fbContractId, fitbase_item_id: fbItemId });

        if (stepAmt > 0) {
          const sysName = ((s.payment_method as Record<string,unknown> | null)?.system_name as string ?? '').toLowerCase().trim();
          const ptName = ((s.payment_type as Record<string,unknown> | null)?.name as string ?? '').toLowerCase().trim();
          const pmName = ((s.payment_method as Record<string,unknown> | null)?.name as string ?? '').toLowerCase().trim();
          const rawPmName = ptName || pmName;
          const priceDeposit = Number(s.priceDeposit ?? 0);
          const priceBonus = Number(s.priceBonus ?? 0);
          const cashAmt = stepAmt - priceDeposit - priceBonus;

          if (cashAmt > 0) {
            let pmId = (sysName && PM_SYS_KIND[sysName]) ? pmByKind.get(PM_SYS_KIND[sysName]) : undefined;
            if (pmId == null && rawPmName) pmId = pmByName.get(PM_SYNONYMS[rawPmName] ?? rawPmName);
            if (pmId == null) {
              result.errors.push(`order ${orderId}: pm="${rawPmName}" not found, skipped`);
              orderValid = false;
              break;
            }
            payInserts.push({ sale_id: '', payment_method_id: pmId, amount: cashAmt, fitbase_step_id: Number(s.id) });
          }
          if (priceDeposit > 0 && depositPmId !== null)
            payInserts.push({ sale_id: '', payment_method_id: depositPmId, amount: priceDeposit });
          if (priceBonus > 0 && bonusPmId !== null)
            payInserts.push({ sale_id: '', payment_method_id: bonusPmId, amount: priceBonus });
        }
      }
      if (!orderValid) continue;

      const total = steps.reduce((acc, s) => acc + Number(s.amount), 0);
      const cbu = steps[0].created_by_user as Record<string,unknown> | null;
      const cashier = ((cbu?.full_name ?? cbu?.name) as string | null) ?? null;
      const mgr = steps[0].manager as Record<string,unknown> | null;
      const manager = ((mgr?.full_name ?? mgr?.name) as string | null) ?? null;
      const paidAt = tsToIso(steps[0].pay_date ?? steps[0].created_at);

      const { data: saleRow, error: saleErr } = await supabase
        .from('crm_sales')
        .insert({
          branch_id: BRANCH_ID, client_id: clientId, fitbase_client_id: clientFbId,
          cashier, manager, subtotal: total, total,
          discount_kind: 'none', status: 'completed',
          source: 'fitbase', fitbase_order_id: orderId,
          paid_at: paidAt, shift_id: null,
        })
        .select('id').single();
      if (saleErr || !saleRow) {
        result.errors.push(`order ${orderId}: sale insert: ${saleErr?.message}`);
        continue;
      }
      const saleId = (saleRow as { id: string }).id;
      for (const it of itemInserts) it.sale_id = saleId;
      for (const p of payInserts) p.sale_id = saleId;

      if (itemInserts.length) {
        const { data: insertedItems, error: itemErr } = await supabase.from('crm_sale_items').insert(itemInserts).select('id, fitbase_contract_id, total');
        if (itemErr) {
          result.errors.push(`order ${orderId}: items: ${itemErr.message}`);
          await supabase.from('crm_sales').delete().eq('id', saleId);
          continue;
        }
        for (const item of (insertedItems ?? []) as Array<{ id: string; fitbase_contract_id: number | null; total: number }>) {
          if (!item.fitbase_contract_id || item.total <= 0) continue;
          const { data: planRow } = await supabase.from('crm_client_plans')
            .select('price').eq('fitbase_contract_id', item.fitbase_contract_id).maybeSingle();
          if (planRow && Number((planRow as Record<string,unknown>).price ?? 0) === 0)
            await supabase.from('crm_client_plans').update({ sale_id: saleId, sale_item_id: item.id, price: item.total }).eq('fitbase_contract_id', item.fitbase_contract_id);
          else
            await supabase.from('crm_client_plans').update({ sale_id: saleId, sale_item_id: item.id }).eq('fitbase_contract_id', item.fitbase_contract_id);
        }
      }
      if (payInserts.length) {
        const { error: payErr } = await supabase.from('crm_sale_payments').insert(payInserts);
        if (payErr) {
          result.errors.push(`order ${orderId}: payments: ${payErr.message}`);
          await supabase.from('crm_sale_items').delete().eq('sale_id', saleId);
          await supabase.from('crm_sales').delete().eq('id', saleId);
          continue;
        }
      }

      result.sales_created++;
      await sleep(50);
    }

    // Process new refunds
    for (const s of refundSteps) {
      const stepId = Number(s.id);
      if (existingRefundIds.has(stepId)) continue;

      const amount = Math.abs(Number(s.amount));
      if (amount < 1) continue;

      const clientFbId = (s.client as Record<string,unknown> | null)?.id != null
        ? Number((s.client as Record<string,unknown>).id)
        : null;
      const clientId = clientFbId ? (clientByFbId.get(clientFbId) ?? null) : null;
      if (!clientId) continue; // can't attribute refund without client

      const refFbItemId = (s.item as Record<string,unknown> | null)?.id != null ? Number((s.item as Record<string,unknown>).id) : null;
      const rawItemType = String(s.item_type ?? '').toLowerCase().trim();
      const crmItemType = ITEM_TYPE_MAP[rawItemType];
      const isContractRef = crmItemType === 'plan';
      const refContractId = isContractRef ? refFbItemId : null;

      // Find matching sale
      let saleId: string | null = null;
      if (refContractId) {
        const { data: si } = await supabase.from('crm_sale_items').select('sale_id').eq('fitbase_contract_id', refContractId).limit(1);
        saleId = (si?.[0] as Record<string,unknown>)?.sale_id as string ?? null;
      }
      if (!saleId) continue;

      const cbu = s.created_by_user as Record<string,unknown> | null;
      const refundBy = ((cbu?.full_name ?? cbu?.name) as string | null) ?? 'fitbase_import';

      const { error: refErr } = await supabase.from('crm_refunds').upsert({
        source: 'fitbase', fitbase_step_id: stepId,
        sale_id: saleId, shift_id: null, amount,
        reason: 'Возврат из Fitbase',
        created_by: refundBy,
        created_at: tsToIso(s.created_at),
      }, { onConflict: 'fitbase_step_id' });

      if (refErr) { result.errors.push(`refund step ${stepId}: ${refErr.message}`); continue; }
      result.refunds_created++;
    }

    await supabase.from('job_runs').insert({
      job: JOB_NAME, started_at: startedAt, finished_at: new Date().toISOString(), status: 'done',
      stats: { sales_created: result.sales_created, refunds_created: result.refunds_created, errors: result.errors.length },
    });
  } catch (e) {
    result.errors.push(String(e));
    try { await supabase.from('job_runs').insert({ job: JOB_NAME, started_at: startedAt, finished_at: new Date().toISOString(), status: 'error', stats: { error: String(e) } }); } catch {}
  } finally {
    _running = false;
    await releaseLock(JOB_NAME);
  }
  return result;
}

export function isMirrorRunning(): boolean { return _running; }
