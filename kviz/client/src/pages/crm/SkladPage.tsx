import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { apiGet, apiPost, apiPatch } from '../../api';
import { usePerm, useRole } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { transferDocHtml } from '../../lib/print/transferDocHtml';
import { writeoffActHtml } from '../../lib/print/writeoffActHtml';

type Warehouse = { id: string; code: string; kind: string; name: string; sort: number; label: string };
type Product = { id: string; name: string; barcode: string | null; nomenclature: string | null; unit: string | null; retail_price: number | null; purchase_price: number | null };
type SkladDoc = { id: string; kind: string; number: string; doc_date: string; status: string; comment: string | null; wh_id?: string; wh_from_id?: string; wh_to_id?: string; supplier_id?: string };
type DocLine = { id?: string; product_id: string; product_name?: string; qty: number; price_in?: number | null; price_out?: number | null; price_new?: number | null; unit?: string };

const KIND_LABEL: Record<string, string> = {
  receipt: 'Поступление', transfer: 'Перемещение', surplus: 'Оприходование',
  writeoff: 'Списание', reprice: 'Переоценка', branch_transfer: 'Межфилиальное',
};
const KIND_PREFIX: Record<string, string> = {
  receipt: 'ПС', transfer: 'ПМ', surplus: 'ОП', writeoff: 'СП', reprice: 'ПЦ', branch_transfer: 'МФ',
};
const STATUS_LABEL: Record<string, string> = { draft: 'Черновик', posted: 'Проведён', deleted: 'Помечен на удаление' };

const SECTIONS = [
  { key: 'receipt', label: 'Поступление' },
  { key: 'transfer', label: 'Перемещение' },
  { key: 'surplus', label: 'Оприходование' },
  { key: 'writeoff', label: 'Списание' },
  { key: 'reprice', label: 'Переоценка' },
  { key: 'branch_transfer', label: 'Межфилиальное', stub: true },
];

function yekMonth(): [string, string] {
  const d = new Date(Date.now() + 5 * 3600_000);
  const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return [`${y}-${m}-01`, `${y}-${m}-${day}`];
}

// ── Journal ───────────────────────────────────────────────────────────────────

function usePrintDoc() {
  const ifrRef = useRef<HTMLIFrameElement>(null);
  function printHtml(html: string) {
    if (!ifrRef.current) return;
    const ifr = ifrRef.current;
    ifr.srcdoc = html;
    ifr.onload = () => { ifr.contentWindow?.print(); ifr.onload = null; };
  }
  const iframe = <iframe ref={ifrRef} style={{ display: 'none' }} title="print" />;
  return { printHtml, iframe };
}

function Journal({ kind, warehouses, canPost, canDelete, onNew }: {
  kind: string; warehouses: Warehouse[]; canPost: boolean; canDelete: boolean;
  onNew: () => void;
}) {
  const [from, to] = yekMonth();
  const [dateFrom, setDateFrom] = useState(from);
  const [dateTo, setDateTo] = useState(to);
  const [q, setQ] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [docs, setDocs] = useState<SkladDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [openDoc, setOpenDoc] = useState<string | null>(null);

  const { printHtml, iframe: printIframe } = usePrintDoc();

  const load = useCallback(async () => {
    setLoading(true);
    const data = await apiGet(`/api/sklad/docs?kind=${kind}&from=${dateFrom}&to=${dateTo}&q=${encodeURIComponent(q)}&deleted=${showDeleted ? 1 : 0}`);
    setLoading(false);
    if (Array.isArray(data)) setDocs(data);
    else if (data?.error) toast.error(data.error);
  }, [kind, dateFrom, dateTo, q, showDeleted]);

  const canPrintKind = kind === 'transfer' || kind === 'writeoff';
  async function printDoc(docId: string, e: React.MouseEvent) {
    e.stopPropagation();
    const full = await apiGet(`/api/sklad/docs/${docId}`);
    if (full?.error) { toast.error(full.error); return; }
    const branchRes = await apiGet('/api/crm/branch');
    const branchName = branchRes?.name ?? '';
    const branchAddr = branchRes?.address ?? '';
    const shortCode  = branchRes?.short_code ?? '';
    if (kind === 'transfer') {
      const whFrom = warehouses.find(w => w.id === full.wh_from_id);
      const whTo   = warehouses.find(w => w.id === full.wh_to_id);
      printHtml(transferDocHtml({
        number: full.number, doc_date: full.doc_date, created_at: full.created_at,
        created_by: full.created_by ?? '', wh_from_label: whFrom?.label ?? full.wh_from_id ?? '',
        wh_to_label: whTo?.label ?? full.wh_to_id ?? '', comment: full.comment,
        branch_name: branchName, branch_address: branchAddr, branch_short: shortCode,
        lines: (full.lines ?? []).map((l: Record<string, unknown>) => ({
          barcode: String(l.barcode ?? ''), name: String(l.product_name ?? ''),
          nomenclature: l.nomenclature ? String(l.nomenclature) : null,
          qty: Number(l.qty), price: l.price_out != null ? Number(l.price_out) : null,
          unit: l.unit ? String(l.unit) : null,
        })),
        is_draft: full.status !== 'posted',
      }));
    } else {
      const whLabel = warehouses.find(w => w.code === '0097')?.label ?? 'К списанию';
      printHtml(writeoffActHtml({
        number: full.number, doc_date: full.doc_date, created_by: full.created_by ?? '',
        wh_label: whLabel, reason: full.reason ?? full.comment ?? '',
        branch_name: branchName,
        lines: (full.lines ?? []).map((l: Record<string, unknown>) => ({
          name: String(l.product_name ?? ''), qty: Number(l.qty),
          cost_sum: l.cost_sum != null ? Number(l.cost_sum) : null,
          unit: l.unit ? String(l.unit) : null,
        })),
      }));
    }
  }

  useEffect(() => { load(); }, [load]);

  const whLabel = (id: string | undefined) => warehouses.find(w => w.id === id)?.label ?? id ?? '—';

  if (openDoc !== null) {
    return (
      <DocForm
        docId={openDoc || undefined}
        kind={kind}
        warehouses={warehouses}
        canPost={canPost}
        canDelete={canDelete}
        onClose={() => { setOpenDoc(null); load(); }}
      />
    );
  }

  return (
    <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>{KIND_LABEL[kind]}</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} style={inp} />
          <span style={{ color: 'var(--text-2)', fontSize: 13 }}>—</span>
          <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} style={inp} />
          <input placeholder="Поиск" value={q} onChange={e => setQ(e.target.value)} style={{ ...inp, width: 140 }} />
          <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={showDeleted} onChange={e => setShowDeleted(e.target.checked)} /> Помеченные
          </label>
          <button onClick={onNew} style={btnPrimary}>+ Новая</button>
        </div>
      </div>

      {loading && <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}

      {printIframe}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
              <th style={th}>Номер</th>
              <th style={th}>Дата</th>
              <th style={th}>Склад</th>
              <th style={th}>Комментарий</th>
              <th style={th}>Статус</th>
              {canPrintKind && <th style={th}></th>}
            </tr>
          </thead>
          <tbody>
            {docs.map(d => (
              <tr key={d.id} onClick={() => setOpenDoc(d.id)} style={{ cursor: 'pointer', borderBottom: '1px solid var(--border)', opacity: d.status === 'deleted' ? 0.5 : 1 }}>
                <td style={{ ...td, fontWeight: 600, textDecoration: d.status === 'deleted' ? 'line-through' : 'none' }}>{d.number}</td>
                <td style={td}>{d.doc_date}</td>
                <td style={td}>{d.wh_from_id ? `${whLabel(d.wh_from_id)} → ${whLabel(d.wh_to_id)}` : whLabel(d.wh_id)}</td>
                <td style={td}>{d.comment ?? '—'}</td>
                <td style={td}>
                  <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 4,
                    background: d.status === 'posted' ? '#D1FAE5' : d.status === 'deleted' ? '#F3F4F6' : '#FEF3C7',
                    color: d.status === 'posted' ? '#065F46' : d.status === 'deleted' ? '#6B7280' : '#92400E' }}>
                    {STATUS_LABEL[d.status] ?? d.status}
                  </span>
                </td>
                {canPrintKind && (
                  <td style={td}>
                    <button onClick={e => printDoc(d.id, e)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--text-2)', padding: '2px 4px', title: 'Печать' }}>🖨️</button>
                  </td>
                )}
              </tr>
            ))}
            {!docs.length && !loading && (
              <tr><td colSpan={5} style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-2)' }}>Документов нет</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <style>{`
        @media (max-width: 640px) {
          table { display: block; }
          thead { display: none; }
          tbody tr { display: flex; flex-direction: column; gap: 2; padding: 10px 0; border-bottom: 1px solid var(--border) !important; }
          tbody td { border: none !important; padding: 1px 0 !important; }
        }
      `}</style>
    </div>
  );
}

// ── Document form ─────────────────────────────────────────────────────────────

function DocForm({ docId, kind, warehouses, canPost, canDelete, onClose }: {
  docId?: string; kind: string; warehouses: Warehouse[]; canPost: boolean; canDelete: boolean;
  onClose: () => void;
}) {
  const { printHtml, iframe: printIframe } = usePrintDoc();
  const [doc, setDoc] = useState<Partial<SkladDoc>>({ kind, doc_date: new Date().toISOString().slice(0, 10) });
  const [lines, setLines] = useState<DocLine[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stockMap, setStockMap] = useState<Map<string, Record<string, number>>>(new Map());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    apiGet('/api/crm/products').then(r => {
      const list = Array.isArray(r) ? r : (r?.products ?? []);
      setProducts(list);
    });
    apiGet('/api/sklad/stock').then((r: { product_id: string; wh_code: string; qty: number }[]) => {
      if (!Array.isArray(r)) return;
      const m = new Map<string, Record<string, number>>();
      for (const s of r) { if (!m.has(s.product_id)) m.set(s.product_id, {}); m.get(s.product_id)![s.wh_code] = s.qty; }
      setStockMap(m);
    });
    if (docId) {
      setLoading(true);
      apiGet(`/api/sklad/docs/${docId}`).then(r => {
        setLoading(false);
        if (r?.error) { toast.error(r.error); return; }
        const { lines: ls, ...d } = r;
        setDoc(d);
        setLines((ls ?? []).map((l: DocLine & { product_name?: string }) => ({ ...l, product_name: l.product_name ?? '' })));
      });
    }
  }, [docId]);

  const isReadOnly = doc.status === 'posted' || doc.status === 'deleted';

  async function save(andPost = false, andClose = false) {
    setErr('');
    if (!validateDoc()) return;
    setSaving(true);
    const body = { ...doc, lines: lines.map(l => ({ product_id: l.product_id, qty: l.qty, price_in: l.price_in, price_out: l.price_out, price_new: l.price_new })) };
    const r = docId
      ? await apiPatch(`/api/sklad/docs/${docId}`, body)
      : await apiPost('/api/sklad/docs', body);
    if (r?.error) { setErr(r.error); setSaving(false); return; }
    const id = docId ?? r.id;
    if (andPost) {
      const rp = await apiPost(`/api/sklad/docs/${id}/post`, {});
      if (rp?.error) { setErr(rp.error); setSaving(false); return; }
    }
    setSaving(false);
    if (andClose || andPost) onClose();
    else if (!docId) onClose(); // new doc saved → go to journal
  }

  function validateDoc(): boolean {
    if (kind === 'transfer' && (!doc.wh_from_id || !doc.wh_to_id)) { setErr('Выберите оба склада'); return false; }
    if (kind === 'transfer' && doc.wh_from_id === doc.wh_to_id) { setErr('Склад источника и назначения совпадают'); return false; }
    if (kind === 'transfer' && !doc.comment?.trim()) { setErr('Комментарий обязателен для перемещения'); return false; }
    if (kind === 'writeoff' && !doc.comment?.trim()) { setErr('Причина обязательна для списания'); return false; }
    if (!lines.length) { setErr('Добавьте хотя бы одну строку'); return false; }
    for (const l of lines) {
      if (!l.product_id) { setErr('Выберите товар в строке'); return false; }
      if (!l.qty || l.qty <= 0) { setErr('Количество должно быть больше 0'); return false; }
      if (kind === 'receipt' && (!l.price_in || !l.price_out)) { setErr('Укажите цену закупа и реализации'); return false; }
      if (kind === 'reprice' && (!l.price_new || l.price_new <= 0)) { setErr('Укажите новую цену'); return false; }
    }
    return true;
  }

  async function markDelete() {
    if (!docId) return;
    setSaving(true);
    const r = await apiPost(`/api/sklad/docs/${docId}/delete`, {});
    setSaving(false);
    if (r?.error) { setErr(r.error); return; }
    onClose();
  }

  function addLine() {
    setLines(prev => [...prev, { product_id: '', qty: 1, price_in: null, price_out: null, price_new: null }]);
  }
  function removeLine(i: number) { setLines(prev => prev.filter((_, idx) => idx !== i)); }
  function setLine(i: number, patch: Partial<DocLine>) { setLines(prev => prev.map((l, idx) => idx === i ? { ...l, ...patch } : l)); }

  function pickProduct(i: number, pid: string) {
    const p = products.find(x => x.id === pid);
    if (!p) { setLine(i, { product_id: pid }); return; }
    const patch: Partial<DocLine> = { product_id: pid, product_name: p.name, unit: p.unit ?? 'шт' };
    if (kind === 'receipt') { patch.price_in = p.purchase_price ?? undefined; patch.price_out = p.retail_price ?? undefined; }
    if (kind === 'surplus') { patch.price_in = p.purchase_price ?? undefined; patch.price_out = p.retail_price ?? undefined; }
    if (kind === 'reprice') patch.price_out = p.retail_price ?? undefined;
    setLine(i, patch);
  }

  const srcWh = kind === 'transfer' ? warehouses.find(w => w.id === doc.wh_from_id) : kind === 'writeoff' ? warehouses.find(w => w.code === '0097') : kind === 'receipt' || kind === 'surplus' ? warehouses.find(w => w.code === '0092') : undefined;

  if (loading) return <div style={{ padding: 32, color: 'var(--text-2)' }}>Загрузка…</div>;

  return (
    <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 900 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--text-2)', padding: '4px 8px' }}>←</button>
        <span style={{ fontWeight: 700, fontSize: 15 }}>
          {docId ? `${KIND_PREFIX[kind] || kind}-${doc.number ?? '...'}` : `Новое: ${KIND_LABEL[kind]}`}
        </span>
        {doc.status && (
          <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 4,
            background: doc.status === 'posted' ? '#D1FAE5' : doc.status === 'deleted' ? '#F3F4F6' : '#FEF3C7',
            color: doc.status === 'posted' ? '#065F46' : doc.status === 'deleted' ? '#6B7280' : '#92400E' }}>
            {STATUS_LABEL[doc.status] ?? doc.status}
          </span>
        )}
      </div>

      {err && <div style={{ background: '#FEE2E2', color: '#991B1B', borderRadius: 8, padding: '8px 12px', fontSize: 13 }}>{err}</div>}

      {/* Header fields */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <label style={fldLabel}>Дата
          <input type="date" value={doc.doc_date ?? ''} disabled={isReadOnly} onChange={e => setDoc(d => ({ ...d, doc_date: e.target.value }))} style={{ ...inp, width: 140 }} />
        </label>
        {kind === 'receipt' && (
          <label style={fldLabel}>Склад
            <input value={warehouses.find(w => w.code === '0092')?.label ?? '0092'} disabled style={{ ...inp, width: 220 }} />
          </label>
        )}
        {kind === 'surplus' && (
          <label style={fldLabel}>Склад
            <input value={warehouses.find(w => w.code === '0092')?.label ?? '0092'} disabled style={{ ...inp, width: 220 }} />
          </label>
        )}
        {kind === 'writeoff' && (<>
          <label style={fldLabel}>Склад
            <input value={warehouses.find(w => w.code === '0097')?.label ?? '0097'} disabled style={{ ...inp, width: 220 }} />
          </label>
          <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Причина *
            <input value={doc.comment ?? ''} disabled={isReadOnly} placeholder="Причина списания" onChange={e => setDoc(d => ({ ...d, comment: e.target.value }))} style={{ ...inp, width: '100%' }} />
          </label>
        </>)}
        {kind === 'transfer' && (<>
          <label style={fldLabel}>Со склада *
            <select value={doc.wh_from_id ?? ''} disabled={isReadOnly} onChange={e => setDoc(d => ({ ...d, wh_from_id: e.target.value }))} style={{ ...inp, width: 180 }}>
              <option value="">— выбрать —</option>
              {warehouses.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
          </label>
          <label style={fldLabel}>На склад *
            <select value={doc.wh_to_id ?? ''} disabled={isReadOnly} onChange={e => setDoc(d => ({ ...d, wh_to_id: e.target.value }))} style={{ ...inp, width: 180 }}>
              <option value="">— выбрать —</option>
              {warehouses.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
          </label>
          <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Комментарий *
            <input value={doc.comment ?? ''} disabled={isReadOnly} placeholder="Обязателен" onChange={e => setDoc(d => ({ ...d, comment: e.target.value }))} style={{ ...inp, width: '100%' }} />
          </label>
        </>)}
        {(kind === 'receipt' || kind === 'surplus') && (
          <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Комментарий
            <input value={doc.comment ?? ''} disabled={isReadOnly} onChange={e => setDoc(d => ({ ...d, comment: e.target.value }))} style={{ ...inp, width: '100%' }} />
          </label>
        )}
        {kind === 'reprice' && (
          <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Комментарий
            <input value={doc.comment ?? ''} disabled={isReadOnly} onChange={e => setDoc(d => ({ ...d, comment: e.target.value }))} style={{ ...inp, width: '100%' }} />
          </label>
        )}
      </div>

      {/* Lines */}
      <div>
        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Строки товаров</div>
        {kind === 'writeoff' && (
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Сначала переместите товар на Б2_0097</div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {lines.map((l, i) => (
            <LinesRow key={i} line={l} kind={kind} products={products} stockMap={stockMap} srcWh={srcWh}
              readOnly={isReadOnly} onChange={patch => setLine(i, patch)} onPickProduct={pid => pickProduct(i, pid)}
              onRemove={() => removeLine(i)} />
          ))}
        </div>
        {!isReadOnly && (
          <button onClick={addLine} style={{ ...btnSecondary, marginTop: 8 }}>+ Строка</button>
        )}
        {kind === 'receipt' && lines.length > 0 && (
          <div style={{ marginTop: 8, fontWeight: 600, fontSize: 13, color: 'var(--text-2)' }}>
            Итого: {lines.reduce((s, l) => s + (l.qty || 0) * (l.price_in || 0), 0).toLocaleString('ru')} ₸
          </div>
        )}
      </div>

      {/* Buttons */}
      {!isReadOnly && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <button onClick={() => save(false, false)} disabled={saving} style={btnSecondary}>{saving ? '…' : 'Записать'}</button>
          {canPost && <button onClick={() => save(true, false)} disabled={saving} style={btnSecondary}>{saving ? '…' : 'Провести'}</button>}
          {canPost && <button onClick={() => save(true, true)} disabled={saving} style={btnPrimary}>{saving ? '…' : 'Провести и закрыть'}</button>}
        </div>
      )}
      {isReadOnly && doc.status === 'posted' && canDelete && (
        <div style={{ paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <button onClick={markDelete} disabled={saving} style={{ ...btnSecondary, color: '#DC2626', borderColor: '#DC2626' }}>{saving ? '…' : 'Пометить на удаление'}</button>
        </div>
      )}

      {/* Print button for transfer and writeoff */}
      {docId && (kind === 'transfer' || kind === 'writeoff') && (
        <div style={{ paddingTop: 8 }}>
          {printIframe}
          <button onClick={async () => {
            const full = await apiGet(`/api/sklad/docs/${docId}`);
            if (full?.error) { toast.error(full.error); return; }
            const branchRes = await apiGet('/api/crm/branch');
            const branchName = branchRes?.name ?? ''; const branchAddr = branchRes?.address ?? ''; const shortCode = branchRes?.short_code ?? '';
            if (kind === 'transfer') {
              const whFrom = warehouses.find(w => w.id === full.wh_from_id); const whTo = warehouses.find(w => w.id === full.wh_to_id);
              printHtml(transferDocHtml({ number: full.number, doc_date: full.doc_date, created_at: full.created_at, created_by: full.created_by ?? '', wh_from_label: whFrom?.label ?? '', wh_to_label: whTo?.label ?? '', comment: full.comment, branch_name: branchName, branch_address: branchAddr, branch_short: shortCode,
                lines: (full.lines ?? []).map((l: Record<string, unknown>) => ({ barcode: String(l.barcode ?? ''), name: String(l.product_name ?? ''), nomenclature: l.nomenclature ? String(l.nomenclature) : null, qty: Number(l.qty), price: l.price_out != null ? Number(l.price_out) : null, unit: l.unit ? String(l.unit) : null })),
                is_draft: doc.status !== 'posted' }));
            } else {
              const whLabel = warehouses.find(w => w.code === '0097')?.label ?? 'К списанию';
              printHtml(writeoffActHtml({ number: full.number, doc_date: full.doc_date, created_by: full.created_by ?? '', wh_label: whLabel, reason: full.reason ?? full.comment ?? '', branch_name: branchName,
                lines: (full.lines ?? []).map((l: Record<string, unknown>) => ({ name: String(l.product_name ?? ''), qty: Number(l.qty), cost_sum: l.cost_sum != null ? Number(l.cost_sum) : null, unit: l.unit ? String(l.unit) : null })) }));
            }
          }} style={btnSecondary}>🖨️ Печать {kind === 'writeoff' ? 'акта' : ''}</button>
        </div>
      )}

      <style>{`
        @media (max-width: 640px) {
          .sklad-line { flex-direction: column !important; }
        }
      `}</style>
    </div>
  );
}

function LinesRow({ line, kind, products, stockMap, srcWh, readOnly, onChange, onPickProduct, onRemove }: {
  line: DocLine; kind: string; products: Product[]; stockMap: Map<string, Record<string, number>>;
  srcWh?: Warehouse; readOnly: boolean; onChange: (p: Partial<DocLine>) => void;
  onPickProduct: (id: string) => void; onRemove: () => void;
}) {
  const stock = line.product_id && srcWh ? (stockMap.get(line.product_id)?.[srcWh.code] ?? 0) : null;

  return (
    <div className="sklad-line" style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 2, minWidth: 160 }}>
        <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Товар</label>
        <select value={line.product_id} disabled={readOnly}
          onChange={e => onPickProduct(e.target.value)}
          style={{ ...inp, width: '100%' }}>
          <option value="">— выбрать —</option>
          {products.map(p => <option key={p.id} value={p.id}>{p.name}{p.nomenclature ? ` (${p.nomenclature})` : ''}</option>)}
        </select>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 70 }}>
        <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Кол-во{stock !== null ? ` (ост. ${stock})` : ''}</label>
        <input type="number" min="0.001" step="0.001" value={line.qty} disabled={readOnly}
          onChange={e => onChange({ qty: Number(e.target.value) })} style={{ ...inp, width: 70 }} />
      </div>
      {kind === 'receipt' && (<>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 100 }}>
          <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Цена закупа</label>
          <input type="number" min="0" value={line.price_in ?? ''} disabled={readOnly} onChange={e => onChange({ price_in: Number(e.target.value) })} style={{ ...inp, width: 100 }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 100 }}>
          <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Цена реализации</label>
          <input type="number" min="0" value={line.price_out ?? ''} disabled={readOnly} onChange={e => onChange({ price_out: Number(e.target.value) })} style={{ ...inp, width: 100 }} />
        </div>
      </>)}
      {kind === 'surplus' && (<>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 100 }}>
          <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Цена закупа</label>
          <input type="number" value={line.price_in ?? ''} disabled style={{ ...inp, width: 100 }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 100 }}>
          <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Цена реализации</label>
          <input type="number" value={line.price_out ?? ''} disabled style={{ ...inp, width: 100 }} />
        </div>
      </>)}
      {kind === 'reprice' && (<>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 100 }}>
          <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Текущая цена</label>
          <input type="number" value={line.price_out ?? ''} disabled style={{ ...inp, width: 100 }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, width: 100 }}>
          <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Новая цена *</label>
          <input type="number" min="0" value={line.price_new ?? ''} disabled={readOnly} onChange={e => onChange({ price_new: Number(e.target.value) })} style={{ ...inp, width: 100 }} />
        </div>
        {line.price_new != null && line.price_out != null && (
          <div style={{ fontSize: 12, color: line.price_new > line.price_out ? '#059669' : '#DC2626', alignSelf: 'flex-end', paddingBottom: 7 }}>
            {line.price_new > line.price_out ? '+' : ''}{(line.price_new - (line.price_out ?? 0)).toLocaleString('ru')} ₸
          </div>
        )}
      </>)}
      {!readOnly && (
        <button onClick={onRemove} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#DC2626', fontSize: 18, padding: '2px 4px', alignSelf: 'flex-end', marginBottom: 2 }}>✕</button>
      )}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function SkladPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const role = useRole();
  const canSkladMain = usePerm('sklad.main', 'view') || role === 'admin';

  const activeKey = (() => {
    for (const s of SECTIONS) if (pathname.endsWith(`/${s.key}`) || pathname.includes(`/${s.key}/`)) return s.key;
    return '';
  })();

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [open, setOpen] = useState(false);
  const [showDoc, setShowDoc] = useState(false);

  useEffect(() => {
    if (!canSkladMain) return;
    apiGet('/api/sklad/warehouses').then(r => { if (Array.isArray(r)) setWarehouses(r); });
  }, [canSkladMain]);

  // Server checks permissions on every action; here we show/hide buttons optimistically
  const canPost = (_key: string) => role === 'admin';
  const canDelete = role === 'admin';

  if (!canSkladMain) {
    return <div style={{ padding: 32, color: 'var(--text-2)', fontFamily: "'Manrope',system-ui,sans-serif" }}>Нет доступа к складу</div>;
  }

  const activeSection = SECTIONS.find(s => s.key === activeKey);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)', color: 'var(--text)' }}>
      {/* Header with dropdown nav */}
      <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, position: 'relative' }}>
        <button onClick={() => setOpen(o => !o)}
          style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 6 }}>
          {activeSection?.label ?? 'Выберите раздел'} <span style={{ opacity: 0.6 }}>▾</span>
        </button>
        {open && (
          <div style={{ position: 'absolute', top: '100%', left: 16, zIndex: 200, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 0', boxShadow: 'var(--shadow)', minWidth: 200 }}>
            {SECTIONS.map(s => (
              <button key={s.key} onClick={() => { navigate(`/crm/sklad/${s.key}`); setOpen(false); setShowDoc(false); }}
                style={{ width: '100%', background: activeKey === s.key ? 'var(--primary-soft)' : 'none', border: 'none', padding: '10px 16px', textAlign: 'left', fontSize: 14, fontWeight: 600, cursor: 'pointer', color: activeKey === s.key ? 'var(--primary)' : 'var(--text)', fontFamily: 'inherit' }}>
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {!activeKey && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-2)', fontSize: 14 }}>Выберите раздел</div>
        )}
        {activeKey === 'branch_transfer' && (
          <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-2)' }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>🚧</div>
            <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>Межфилиальное перемещение</div>
            <div style={{ fontSize: 14 }}>Раздел в разработке</div>
          </div>
        )}
        {activeKey && activeKey !== 'branch_transfer' && (
          showDoc ? (
            <DocForm
              kind={activeKey}
              warehouses={warehouses}
              canPost={canPost(activeKey)}
              canDelete={canDelete}
              onClose={() => setShowDoc(false)}
            />
          ) : (
            <Journal
              kind={activeKey}
              warehouses={warehouses}
              canPost={canPost(activeKey)}
              canDelete={canDelete}
              onNew={() => setShowDoc(true)}
            />
          )
        )}
      </div>
    </div>
  );
}

// ── Shared styles ─────────────────────────────────────────────────────────────

const inp: React.CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 13,
  background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit',
};
const btnPrimary: React.CSSProperties = {
  background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8,
  padding: '7px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
};
const btnSecondary: React.CSSProperties = {
  background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8,
  padding: '7px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
};
const fldLabel: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-2)', fontWeight: 600 };
const th: React.CSSProperties = { padding: '8px 12px', textAlign: 'left', fontSize: 12, color: 'var(--text-2)', fontWeight: 600 };
const td: React.CSSProperties = { padding: '8px 12px' };
