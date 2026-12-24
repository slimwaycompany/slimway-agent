import { useState, useEffect, useRef } from 'react';
import { toast } from '../lib/toast';
import { copyDocLink } from './DocLinkChip';

interface SaleDetail {
  id: string; number: string; created_at: string; cashier: string | null; manager: string | null;
  branch_id: string; branch_name: string | null; client_id: string | null; status: string;
  total: number; paid_amount: number; debt_amount: number; pay_mode: string | null; has_plan: boolean;
  crm_clients: { full_name: string; phone: string | null } | null;
  crm_sale_items: Array<{ id: string; item_type: string; name: string; qty: number; unit_price: number; discount: number | null; total: number }>;
  payments: Array<{ payment_method_id: number; amount: number; kind: string; paid_at: string | null; method_name: string | null; method_kind: string | null }>;
  refunds: Array<{ id: string; number: number; status: string; calc_amount: number; created_at: string; created_by_name: string | null }>;
}

const STATUS_LABEL_SALE: Record<string, string> = { active: 'Активна', cancelled: 'Отменена', refunded: 'Возврат', debt: 'Долг' };
const REFUND_STATUS_LABEL: Record<string, string> = { new: 'Новая', approved: 'Одобрено', done: 'Выдано', rejected: 'Отказ', cancelled: 'Отменена' };

const actionBtn: React.CSSProperties = {
  padding: '6px 14px', fontSize: 13, borderRadius: 'var(--r-sm)',
  background: 'var(--surface-2)', border: '1px solid var(--border)',
  cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)',
};

export default function SaleViewModal({ id, onClose }: { id: string; onClose: () => void }) {
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [err, setErr] = useState('');
  const printRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    setSale(null); setErr('');
    fetch(`/kviz/api/reports/sale/${id}`, { credentials: 'include' })
      .then(r => r.json()).then(d => { if (d?.error) setErr(d.error); else setSale(d as SaleDetail); })
      .catch(() => setErr('Ошибка загрузки'));
  }, [id]);

  function printDoc(src: string) {
    const iframe = printRef.current; if (!iframe) return;
    iframe.src = src;
    iframe.onload = () => { try { iframe.contentWindow?.print(); } catch {} };
  }
  const fmtDt = (iso: string) => {
    const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
    return `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${d.getUTCFullYear()}`;
  };
  const fmtDtTime = (iso: string) => {
    const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
    return `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
  };
  const fmtM = (n: number) => Number(n).toLocaleString('ru') + ' ₸';

  const openClient = () => { if (sale?.client_id) window.parent.postMessage({ type: 'open-entity', kind: 'client', id: sale.client_id }, '*'); };
  const openRefund = (rfId: string) => window.parent.postMessage({ type: 'open-entity', kind: 'refund', id: rfId }, '*');
  const contractCode = sale ? ((sale.pay_mode === 'prepay' || sale.pay_mode === 'installment') ? 'contract_partial' : 'contract') : 'contract';

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={onClose}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: 580, maxWidth: '95vw', maxHeight: '90vh', overflow: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }} onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>{sale ? `Продажа № ${sale.number}` : 'Продажа'}</div>
            {sale && (
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <span>{fmtDtTime(sale.created_at)}</span>
                {sale.branch_name && <span>· {sale.branch_name}</span>}
                <span style={{ color: sale.status === 'cancelled' ? 'var(--danger)' : sale.status === 'refunded' ? 'var(--warning)' : 'var(--success)' }}>
                  · {STATUS_LABEL_SALE[sale.status] ?? sale.status}
                </span>
              </div>
            )}
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: 0 }}>×</button>
        </div>

        {err && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{err}</div>}
        {!sale && !err && <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}

        {sale && (<>
          {/* Client row */}
          <div style={{ fontSize: 13, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <div style={{ color: 'var(--text-2)', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>КЛИЕНТ</div>
              {sale.client_id
                ? <button onClick={openClient} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--primary)', fontFamily: 'inherit', fontSize: 13, fontWeight: 600 }}>{sale.crm_clients?.full_name ?? '—'}</button>
                : <span>{sale.crm_clients?.full_name ?? '—'}</span>}
              {sale.crm_clients?.phone && <span style={{ color: 'var(--text-2)', marginLeft: 8 }}>{sale.crm_clients.phone}</span>}
            </div>
            {sale.manager && <div><div style={{ color: 'var(--text-2)', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>ПРОДАВЕЦ</div><div>{sale.manager}</div></div>}
            {sale.cashier && <div><div style={{ color: 'var(--text-2)', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>КАССИР</div><div>{sale.cashier}</div></div>}
          </div>

          {/* Summary row */}
          <div style={{ display: 'flex', gap: 16, fontSize: 13 }}>
            <div><div style={{ color: 'var(--text-2)', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>СУММА</div><div style={{ fontWeight: 700 }}>{fmtM(sale.total)}</div></div>
            <div><div style={{ color: 'var(--text-2)', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>ОПЛАЧЕНО</div><div>{fmtM(sale.paid_amount)}</div></div>
            {sale.debt_amount > 0 && <div><div style={{ color: 'var(--text-2)', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>ДОЛГ</div><div style={{ color: 'var(--danger)', fontWeight: 700 }}>{fmtM(sale.debt_amount)}</div></div>}
          </div>

          {/* Items */}
          {sale.crm_sale_items?.length > 0 && (<div>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>СОСТАВ</div>
            {sale.crm_sale_items.map((item, i) => (
              <div key={i} style={{ fontSize: 13, padding: '5px 0', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span style={{ flex: 1 }}>{item.name}</span>
                {item.discount ? <span style={{ color: 'var(--text-2)', fontSize: 12 }}>−{item.discount}%</span> : null}
                <span style={{ color: 'var(--text-2)', fontSize: 12 }}>{item.qty > 1 ? `${item.qty} × ${fmtM(item.unit_price)}` : fmtM(item.unit_price)}</span>
                <span style={{ fontWeight: 600, minWidth: 70, textAlign: 'right' }}>{fmtM(item.total)}</span>
              </div>
            ))}
          </div>)}

          {/* Payments */}
          {sale.payments?.length > 0 && (<div>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>ОПЛАТЫ</div>
            {sale.payments.map((p, i) => (
              <div key={i} style={{ fontSize: 13, display: 'flex', gap: 8, padding: '3px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ flex: 1 }}>{p.method_name ?? p.method_kind ?? '—'}</span>
                {p.paid_at && <span style={{ color: 'var(--text-2)', fontSize: 12 }}>{fmtDt(p.paid_at)}</span>}
                <span style={{ fontWeight: 600, minWidth: 70, textAlign: 'right' }}>{fmtM(p.amount)}</span>
              </div>
            ))}
          </div>)}

          {/* Refunds */}
          {sale.refunds?.length > 0 && (<div>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>ВОЗВРАТЫ</div>
            {sale.refunds.map((rf) => (
              <div key={rf.id} style={{ fontSize: 13, display: 'flex', gap: 8, padding: '3px 0', borderBottom: '1px solid var(--border)', alignItems: 'center' }}>
                <button onClick={() => openRefund(rf.id)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--primary)', fontFamily: 'inherit', fontSize: 13 }}>Возврат № {rf.number}</button>
                <span style={{ flex: 1 }} />
                <span style={{ color: 'var(--text-2)', fontSize: 12 }}>{fmtDt(rf.created_at)}</span>
                <span style={{ color: rf.status === 'done' ? 'var(--danger)' : 'var(--text-2)', fontSize: 12 }}>{REFUND_STATUS_LABEL[rf.status] ?? rf.status}</span>
                {rf.calc_amount > 0 && <span style={{ fontWeight: 600, minWidth: 70, textAlign: 'right', color: 'var(--danger)' }}>−{fmtM(rf.calc_amount)}</span>}
              </div>
            ))}
          </div>)}

          {/* Action buttons */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4, borderTop: '1px solid var(--border)' }}>
            <button onClick={() => printDoc(`/kviz/api/docs/render/receipt?sale_id=${id}`)} style={actionBtn}>Чек</button>
            {sale.has_plan && sale.client_id && (
              <button onClick={() => printDoc(`/kviz/api/docs/render/${contractCode}?sale_id=${id}&client_id=${sale.client_id}`)} style={actionBtn}>Договор</button>
            )}
            {sale.client_id && (
              <button onClick={() => window.parent.postMessage({ type: 'open-entity', kind: 'refund', id: `new:${id}` }, '*')} style={actionBtn}>Оформить возврат</button>
            )}
            <button onClick={() => void copyDocLink('sale', id).then(() => toast.success('Ссылка скопирована'))} style={actionBtn}>Копировать ссылку</button>
          </div>
        </>)}
        <iframe ref={printRef} style={{ display: 'none' }} title="receipt-print" />
      </div>
    </div>
  );
}
