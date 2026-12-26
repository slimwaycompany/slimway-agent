import { supabase } from '../db/supabase';

export interface RefundMethodAvail {
  method_id: number;
  amount: number;
  name: string;
}

/**
 * Paid and not-yet-refunded amounts per payment method for a sale.
 * Correctly handles second (and subsequent) partial refunds by using
 * the available remainder, not the original paid amounts.
 */
export async function getRefundAvailable(saleId: string): Promise<RefundMethodAvail[]> {
  const { data: salePays } = await supabase
    .from('crm_sale_payments')
    .select('payment_method_id, amount, crm_payment_methods(name)')
    .eq('sale_id', saleId);

  const paid = new Map<number, number>();
  const names = new Map<number, string>();
  for (const p of (salePays ?? []) as any[]) {
    const mid = Number(p.payment_method_id);
    paid.set(mid, (paid.get(mid) ?? 0) + Number(p.amount));
    if (!names.has(mid)) {
      names.set(mid, String((p.crm_payment_methods as any)?.name ?? `способ ${mid}`));
    }
  }

  const { data: refunds } = await supabase
    .from('crm_refunds')
    .select('id')
    .eq('sale_id', saleId);
  const refundIds = ((refunds ?? []) as any[]).map((r: any) => r.id as string);

  const refunded = new Map<number, number>();
  if (refundIds.length) {
    const { data: refPays } = await supabase
      .from('crm_refund_payments')
      .select('payment_method_id, amount')
      .in('refund_id', refundIds);
    for (const p of (refPays ?? []) as any[]) {
      const mid = Number(p.payment_method_id);
      refunded.set(mid, (refunded.get(mid) ?? 0) + Number(p.amount));
    }
  }

  const result: RefundMethodAvail[] = [];
  for (const [mid, totalPaid] of paid) {
    const avail = totalPaid - (refunded.get(mid) ?? 0);
    if (avail > 0.5) {
      result.push({ method_id: mid, amount: Math.round(avail), name: names.get(mid) ?? `способ ${mid}` });
    }
  }
  return result;
}

/** Returns error message or null if proposed payments are valid for the available. */
export function validateRefundPayments(
  available: RefundMethodAvail[],
  proposed: { method_id: number; amount: number }[],
): string | null {
  if (!proposed.length) return null;
  const avMap = new Map(available.map(a => [a.method_id, a.amount]));
  for (const p of proposed) {
    const avail = avMap.get(p.method_id);
    if (avail === undefined || p.amount > avail + 0.5) {
      const parts = available.map(a => `${a.name} до ${Math.round(a.amount).toLocaleString('ru-KZ')} ₸`);
      return `Можно вернуть: ${parts.length ? parts.join(', ') : 'ничего (уже возвращено)'}`;
    }
  }
  return null;
}

/**
 * Split `amount` proportionally across available methods.
 * Remainder goes to the last row that can absorb it.
 */
export function splitRefundProportional(
  available: RefundMethodAvail[],
  amount: number,
): { method_id: number; amount: number }[] {
  if (!available.length) return [];
  const totalAvail = available.reduce((s, a) => s + a.amount, 0);
  if (totalAvail <= 0) return [];
  let left = Math.round(amount);
  const result: { method_id: number; amount: number }[] = [];
  for (let i = 0; i < available.length; i++) {
    const a = available[i];
    if (i === available.length - 1) {
      const part = Math.min(left, a.amount);
      if (part > 0) result.push({ method_id: a.method_id, amount: part });
    } else {
      const part = Math.min(Math.round(amount * a.amount / totalAvail), a.amount, left);
      if (part > 0) { result.push({ method_id: a.method_id, amount: part }); left -= part; }
    }
  }
  return result;
}
