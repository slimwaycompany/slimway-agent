import { useState, useEffect, useRef, useContext } from 'react';
import { DocForm as CashDocForm, DocFormProps as CashDocFormProps } from '../pages/finance/CashDocsJournal';
import { SkladDocModal } from '../pages/crm/SkladPage';
import SaleViewModal from './SaleViewModal';
import Modal from './ui/Modal';
import { toast } from '../lib/toast';
import { PermContext, useAllow } from '../lib/permContext';
import { copyDocLink } from './DocLinkChip';

// ── RefundRq types (shared with ReportsPage) ──────────────────────────────────
export interface RefundRq {
  id: string; number: number; status: string;
  approved_amount: number | null; calc_amount: number; paid_amount: number;
  reason: string | null; created_by_name: string; created_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_comment: string | null;
  done_by_name: string | null; done_at: string | null;
  rko_printed_at: string | null; rko_printed_by_name: string | null;
  statement_printed_at: string | null; statement_printed_by_name: string | null;
  receipt_printed_at: string | null; receipt_printed_by_name: string | null;
  payments_plan: Record<string, unknown>[] | null;
  crm_clients: { full_name: string; phone: string; iin?: string | null } | null;
  crm_sales: { number: number; created_at: string } | null;
  crm_sale_items: { name: string } | null;
}

const STATUS_LABEL: Record<string, string> = { new: 'Новая', approved: 'Согласована', rejected: 'Отклонена', done: 'Проведена', cancelled: 'Отменена' };
const STATUS_COLOR: Record<string, string> = { new: '#F59E0B', approved: '#3B82F6', rejected: '#EF4444', done: '#10B981', cancelled: '#9CA3AF' };

function fmtRefundDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('ru', { timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function RefundDocModal({ rq, onClose }: { rq: RefundRq; onClose: () => void }) {
  const { role, access } = useContext(PermContext);
  const canReprint = role === 'admin' || (access['reports.refunds']?.['print']?.scope ?? 'none') !== 'none';
  const printFrame = useRef<HTMLIFrameElement>(null);
  const [rqFull, setRqFull] = useState<RefundRq>(rq);

  async function printDoc(doc: 'rko' | 'statement' | 'receipt') {
    const r = await fetch(`/kviz/api/crm/refund-requests/${rq.id}/print/${doc}`, { credentials: 'include' });
    if (!r.ok) { const d = await r.json().catch(() => ({})) as Record<string, string>; toast.error(d.error || 'Ошибка печати'); return; }
    const html = await r.text();
    if (printFrame.current) {
      printFrame.current.srcdoc = html;
      printFrame.current.onload = () => {
        printFrame.current?.contentWindow?.print();
        setTimeout(() => fetch(`/kviz/api/crm/refund-requests/${rq.id}`, { credentials: 'include' }).then(r2 => r2.json()).then((d: RefundRq) => { if (d?.id) setRqFull(d); }), 500);
      };
    }
  }

  const amount = Math.round(Number(rqFull.approved_amount ?? rqFull.calc_amount));
  const fmtM = (n: number) => n.toLocaleString('ru') + ' ₸';
  const fmtPrint = (at: string | null, by: string | null) => at
    ? `✓ ${new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}${by ? `, ${by}` : ''}` : null;

  return (
    <Modal onClose={onClose} title={`Заявка на возврат #${rq.number}`}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, minWidth: 320 }}>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button onClick={() => void copyDocLink('refund', rq.id).then(() => toast.success('Ссылка скопирована'))}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--text-3)', fontFamily: 'inherit' }}>🔗 Копировать ссылку</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 16px' }}>
          <div><span style={{ color: 'var(--text-2)' }}>Статус</span>
            <div style={{ fontWeight: 600, color: STATUS_COLOR[rqFull.status] ?? 'var(--text)' }}>{STATUS_LABEL[rqFull.status] ?? rqFull.status}</div>
          </div>
          <div><span style={{ color: 'var(--text-2)' }}>Сумма</span><div style={{ fontWeight: 700 }}>{fmtM(amount)}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Клиент</span><div>{rqFull.crm_clients?.full_name ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Телефон</span><div>{rqFull.crm_clients?.phone ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Абонемент</span><div>{rqFull.crm_sale_items?.name ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Продажа</span><div>{rqFull.crm_sales ? `#${rqFull.crm_sales.number}` : '—'}</div></div>
          <div style={{ gridColumn: '1/-1' }}><span style={{ color: 'var(--text-2)' }}>Причина</span><div>{rqFull.reason ?? '—'}</div></div>
          <div><span style={{ color: 'var(--text-2)' }}>Создал</span><div>{rqFull.created_by_name} · {fmtRefundDate(rqFull.created_at)}</div></div>
          {rqFull.decided_by_name && <div><span style={{ color: 'var(--text-2)' }}>Решение</span><div>{rqFull.decided_by_name}{rqFull.decision_comment ? `: ${rqFull.decision_comment}` : ''}</div></div>}
          {rqFull.done_by_name && <div><span style={{ color: 'var(--text-2)' }}>Провёл</span><div>{rqFull.done_by_name} · {fmtRefundDate(rqFull.done_at)}</div></div>}
        </div>
        {canReprint && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 8 }}>ПОВТОРНАЯ ПЕЧАТЬ</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['rko', 'statement', 'receipt'] as const).map(doc => {
                const atKey = `${doc}_printed_at` as keyof RefundRq;
                const byKey = `${doc}_printed_by_name` as keyof RefundRq;
                const label = { rko: 'РКО', statement: 'Заявление', receipt: 'Возвратный чек' }[doc];
                const printed = fmtPrint(rqFull[atKey] as string | null, rqFull[byKey] as string | null);
                return (
                  <div key={doc} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <button onClick={() => printDoc(doc)}
                      style={{ padding: '7px 8px', borderRadius: 7, border: `1.5px solid ${printed ? 'var(--success)' : 'var(--border)'}`, background: 'var(--surface-2)', fontWeight: 600, fontSize: 11, cursor: 'pointer', fontFamily: 'inherit' }}>
                      {label}
                    </button>
                    {printed && <div style={{ fontSize: 10, color: 'var(--text-2)', textAlign: 'center' }}>{printed}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <iframe ref={printFrame} style={{ display: 'none' }} title="refund-reprint" />
    </Modal>
  );
}

function RefundDocByIdModal({ id, onClose }: { id: string; onClose: () => void }) {
  const [rq, setRq] = useState<RefundRq | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    fetch(`/kviz/api/crm/refund-requests/${id}`, { credentials: 'include' })
      .then(r => r.json()).then((d: RefundRq & { error?: string }) => { if (d?.error) setErr(d.error); else setRq(d); })
      .catch(() => setErr('Ошибка загрузки'));
  }, [id]);
  if (err) return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={onClose}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 24, maxWidth: 400, fontSize: 13 }} onClick={e => e.stopPropagation()}>
        <div style={{ color: 'var(--danger)', marginBottom: 12 }}>{err}</div>
        <button onClick={onClose} style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', fontFamily: 'inherit' }}>Закрыть</button>
      </div>
    </div>
  );
  if (!rq) return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>
    </div>
  );
  return <RefundDocModal rq={rq} onClose={onClose} />;
}

export function CashDocModal({ kind, docId, onClose, onChanged }: { kind: 'rko' | 'pko'; docId: string | null; onClose: () => void; onChanged: () => void }) {
  const canCreate = useAllow(`finance.${kind}`, 'create', `finance.${kind}`, 'edit');
  const canEdit   = useAllow(`finance.${kind}`, 'edit',   `finance.${kind}`, 'edit');
  const canPost   = useAllow(`finance.${kind}`, 'post',   `finance.${kind}_post`, 'edit');
  const canUnpost = useAllow(`finance.${kind}`, 'unpost', `finance.${kind}_post`, 'edit');
  const canDelete = useAllow(`finance.${kind}`, 'delete', `finance.${kind}_post`, 'edit');
  const canPrint  = useAllow(`finance.${kind}`, 'print',  `finance.${kind}`, 'view');
  const canExport = useAllow(`finance.${kind}`, 'export', `finance.${kind}`, 'view');
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={onClose}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: 640, maxWidth: '95vw', maxHeight: '90vh', overflow: 'auto', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
        <CashDocForm kind={kind} docId={docId} canCreate={canCreate} canEdit={canEdit} canPost={canPost} canUnpost={canUnpost} canDelete={canDelete} canPrint={canPrint} canExport={canExport} onSaved={onChanged as CashDocFormProps['onSaved']} onClose={onClose} />
      </div>
    </div>
  );
}

const HANDLED_KINDS = ['rko', 'pko', 'sklad_doc', 'refund', 'sale'];

export function EntityModalRouter({ kind, id, onClose, onChanged }: { kind: string; id: string; onClose: () => void; onChanged: () => void }) {
  useEffect(() => {
    if (!HANDLED_KINDS.includes(kind)) {
      window.parent.postMessage({ type: 'open-entity', kind, id }, '*');
      onClose();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (kind === 'rko' || kind === 'pko') return <CashDocModal kind={kind} docId={id} onClose={onClose} onChanged={onChanged} />;
  if (kind === 'sklad_doc') return <SkladDocModal docId={id} onClose={onClose} onChanged={onChanged} />;
  if (kind === 'refund') return <RefundDocByIdModal id={id} onClose={onClose} />;
  if (kind === 'sale') return <SaleViewModal id={id} onClose={onClose} />;
  return null;
}
