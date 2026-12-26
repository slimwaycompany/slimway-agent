import { useState, useEffect, useCallback, useRef } from 'react';
import { useRowSelect } from '../../lib/useRowSelect';
import { useLive } from '../../lib/live';
import { useNavigate, useLocation } from 'react-router-dom';
import { apiGet, apiPost, apiPatch, ApiError } from '../../api';
import { usePerm, useRole } from '../../lib/permContext';
import { Card } from '../../components/ui/Card';
import { PageFrame } from '../../components/ui/PageFrame';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { transferDocHtml } from '../../lib/print/transferDocHtml';
import { writeoffActHtml } from '../../lib/print/writeoffActHtml';
import { receiptDocHtml } from '../../lib/print/receiptDocHtml';
import { copyDocLink } from '../../components/DocLinkChip';
import { repriceActHtml } from '../../lib/print/repriceActHtml';
import { DocWindow } from '../../components/docs/DocWindow';
import { DocList } from '../../components/docs/DocList';
import type { DocListCol } from '../../components/docs/DocList';

type Warehouse = { id: string; code: string; kind: string; name: string; sort: number; label: string };
type Product = { id: string; name: string; barcode: string | null; nomenclature: string | null; unit: string | null; retail_price: number | null; purchase_price: number | null };
type SkladDoc = {
  id: string; kind: string; number: string; doc_date: string; status: string; comment: string | null;
  wh_id?: string; wh_from_id?: string; wh_to_id?: string; supplier_id?: string;
  from_branch_name?: string | null; from_wh_name?: string | null;
  to_branch_name?: string | null; to_wh_name?: string | null;
  created_by?: string | null; created_at?: string | null;
  posted_by?: string | null; posted_at?: string | null;
  accepted_by?: string | null; accepted_at?: string | null;
  deleted_by?: string | null; deleted_at?: string | null;
};
type DocLine = { id?: string; product_id: string; product_name?: string; qty: number; price_in?: number | null; price_out?: number | null; price_new?: number | null; unit?: string };

const KIND_LABEL: Record<string, string> = {
  receipt: 'Поступление', transfer: 'Перемещение',
  writeoff: 'Списание', reprice: 'Переоценка',
};
const KIND_PREFIX: Record<string, string> = {
  receipt: 'ПС', transfer: 'ПМ', writeoff: 'СП', reprice: 'ПЦ',
};
const STATUS_LABEL: Record<string, string> = { draft: 'Черновик', posted: 'Проведён', in_transit: 'В пути', deleted: 'Помечен на удаление' };

const SECTIONS = [
  { key: 'receipt', label: 'Поступление' },
  { key: 'transfer', label: 'Перемещение' },
  { key: 'writeoff', label: 'Списание' },
  { key: 'reprice', label: 'Переоценка' },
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

type FullDoc = Record<string, unknown>;
function buildPrintHtml(full: FullDoc, kind: string, warehouses: Warehouse[]): string {
  const org = (full.org ?? {}) as Record<string, unknown>;
  const orgName    = String(org.legal_name ?? '');
  const orgAddress = String(org.address ?? '');
  const orgBin     = String(org.bin ?? '');
  const lines = (full.lines as Record<string, unknown>[] ?? []);
  if (kind === 'transfer') {
    const whFrom = warehouses.find(w => w.id === full.wh_from_id);
    const whTo   = warehouses.find(w => w.id === full.wh_to_id);
    return transferDocHtml({
      number: String(full.number), doc_date: String(full.doc_date), created_at: full.created_at as string | undefined,
      created_by: String(full.created_by ?? ''),
      wh_from_label: whFrom?.label ?? String(full.wh_from_id ?? ''),
      wh_to_label:   whTo?.label   ?? String(full.wh_to_id   ?? ''),
      comment: full.comment as string | null, org_name: orgName, org_address: orgAddress, org_bin: orgBin,
      lines: lines.map(l => ({ barcode: l.barcode != null ? String(l.barcode) : null, name: String(l.name ?? ''), nomenclature: l.nomenclature != null ? String(l.nomenclature) : null, qty: Number(l.qty), price: l.price_out != null ? Number(l.price_out) : null, unit: l.unit != null ? String(l.unit) : null })),
      is_draft: full.status !== 'posted',
    });
  }
  if (kind === 'writeoff') {
    const whLabel = warehouses.find(w => w.id === full.wh_id)?.label ?? warehouses.find(w => w.kind === 'writeoff')?.label ?? 'К списанию';
    return writeoffActHtml({
      number: String(full.number), doc_date: String(full.doc_date), created_by: String(full.created_by ?? ''),
      wh_label: whLabel, reason: String(full.reason ?? full.comment ?? ''),
      org_name: orgName, org_address: orgAddress, org_bin: orgBin,
      lines: lines.map(l => ({ barcode: l.barcode != null ? String(l.barcode) : null, name: String(l.name ?? ''), nomenclature: l.nomenclature != null ? String(l.nomenclature) : null, qty: Number(l.qty), cost_sum: l.cost_sum != null ? Number(l.cost_sum) : null, unit: l.unit != null ? String(l.unit) : null })),
    });
  }
  if (kind === 'receipt') {
    const whLabel = warehouses.find(w => w.id === full.wh_id)?.label ?? warehouses.find(w => w.kind === 'stock')?.label ?? 'Запасы';
    return receiptDocHtml({
      number: String(full.number), doc_date: String(full.doc_date), created_at: full.created_at as string | undefined,
      created_by: String(full.created_by ?? ''), wh_label: whLabel, comment: full.comment as string | null,
      org_name: orgName, org_address: orgAddress, org_bin: orgBin,
      lines: lines.map(l => ({ barcode: l.barcode != null ? String(l.barcode) : null, name: String(l.name ?? ''), nomenclature: l.nomenclature != null ? String(l.nomenclature) : null, qty: Number(l.qty), price: l.price_in != null ? Number(l.price_in) : null, unit: l.unit != null ? String(l.unit) : null })),
    });
  }
  if (kind === 'reprice') {
    const whId = String(full.wh_id ?? full.wh_from_id ?? '');
    const whLabel = warehouses.find(w => w.id === whId)?.label ?? 'Склад';
    const orgFull = (full.org ?? {}) as Record<string, unknown>;
    return repriceActHtml({
      number: String(full.number), doc_date: String(full.doc_date),
      created_by: String(full.created_by ?? ''), wh_label: whLabel,
      director_name: orgFull.director_name != null ? String(orgFull.director_name) : null,
      org_name: orgName, org_address: orgAddress, org_bin: orgBin,
      lines: lines.map(l => ({ barcode: l.barcode != null ? String(l.barcode) : null, name: String(l.name ?? ''), nomenclature: l.nomenclature != null ? String(l.nomenclature) : null, qty: Number(l.qty), unit: l.unit != null ? String(l.unit) : null, price_old: l.price_out != null ? Number(l.price_out) : null, price_new: l.price_new != null ? Number(l.price_new) : null })),
    });
  }
  throw new Error('Печать недоступна для этого типа документа');
}

function Journal({ kind, warehouses, allWarehouses, canPost, canDelete }: {
  kind: string; warehouses: Warehouse[]; allWarehouses: Warehouse[]; canPost: boolean; canDelete: boolean;
}) {
  const [from, to] = yekMonth();
  const [dateFrom, setDateFrom] = useState(from);
  const [dateTo, setDateTo] = useState(to);
  const [q, setQ] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [filterWh, setFilterWh] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterAuthor, setFilterAuthor] = useState('');
  const [docs, setDocs] = useState<SkladDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const [quickFilter, setQuickFilter] = useState<{ col: string; val: string; mode: 'eq' | 'ne' } | null>(null);
  const { selRow: selDocId, setSelRow: setSelDocId } = useRowSelect();

  const { printHtml, iframe: printIframe } = usePrintDoc();

  const load = useCallback(async () => {
    setLoading(true);
    let url = `/api/sklad/docs?kind=${kind}&from=${dateFrom}&to=${dateTo}&q=${encodeURIComponent(q)}&deleted=${showDeleted ? 1 : 0}`;
    if (filterWh) url += `&warehouse_id=${encodeURIComponent(filterWh)}`;
    if (filterStatus) url += `&status=${encodeURIComponent(filterStatus)}`;
    if (filterAuthor) url += `&created_by=${encodeURIComponent(filterAuthor)}`;
    const data = await apiGet(url);
    setLoading(false);
    if (Array.isArray(data)) setDocs(data);
    else if (data?.error) toast.error(data.error);
  }, [kind, dateFrom, dateTo, q, showDeleted, filterWh, filterStatus, filterAuthor]);

  const canPrintKind = kind === 'transfer' || kind === 'writeoff' || kind === 'receipt' || kind === 'reprice';
  async function printRow(docId: string) {
    if (kind === 'transfer' || kind === 'writeoff') {
      const r = await fetch(`/kviz/api/sklad/docs/${docId}/print`, { credentials: 'include' });
      if (!r.ok) { const d = await r.json().catch(() => ({})) as { error?: string }; toast.error(d.error || 'Ошибка печати'); return; }
      printHtml(await r.text()); return;
    }
    const full = await apiGet(`/api/sklad/docs/${docId}`);
    if (full?.error) { toast.error(full.error); return; }
    try { printHtml(buildPrintHtml(full, kind, warehouses)); } catch (ex) { toast.error(String(ex)); }
  }

  useEffect(() => { load(); }, [load]);
  useLive(['sklad.changed'], load);

  const whLabel = (id: string | undefined) => warehouses.find(w => w.id === id)?.label ?? id ?? '—';

  // Apply quick filter client-side
  const visibleDocs = quickFilter
    ? docs.filter(d => {
        const val = String((d as Record<string, unknown>)[quickFilter.col] ?? '');
        return quickFilter.mode === 'eq' ? val === quickFilter.val : val !== quickFilter.val;
      })
    : docs;

  const cols: DocListCol<SkladDoc>[] = [
    {
      key: 'number',
      label: '№',
      render: d => <span style={{ fontWeight: 700 }}>{KIND_PREFIX[d.kind] || d.kind}-{d.number}</span>,
      getValue: d => d.number,
      width: '80px',
    },
    {
      key: 'doc_date',
      label: 'Дата',
      render: d => d.doc_date,
      getValue: d => d.doc_date,
      width: '90px',
    },
    {
      key: 'from',
      label: kind === 'transfer' ? 'Откуда' : 'Склад',
      render: d => {
        const fromLabel = d.from_branch_name
          ? `${d.from_branch_name} · ${d.from_wh_name ?? ''}`
          : (d.wh_from_id ? whLabel(d.wh_from_id) : whLabel(d.wh_id));
        return fromLabel;
      },
      getValue: d => d.from_branch_name ?? (d.wh_from_id ? whLabel(d.wh_from_id) : whLabel(d.wh_id)),
    },
    ...(kind === 'transfer' ? [{
      key: 'to',
      label: 'Куда',
      render: (d: SkladDoc) => {
        const toLabel = d.to_branch_name
          ? `${d.to_branch_name} · ${d.to_wh_name ?? ''}`
          : (d.wh_to_id ? whLabel(d.wh_to_id) : '—');
        return toLabel;
      },
      getValue: (d: SkladDoc) => d.to_branch_name ?? (d.wh_to_id ? whLabel(d.wh_to_id) : '—'),
    } as DocListCol<SkladDoc>] : []),
    {
      key: 'comment',
      label: 'Комментарий',
      render: d => d.comment ?? '—',
      getValue: d => d.comment ?? '',
    },
    {
      key: 'created_by',
      label: 'Создал',
      render: d => d.created_by ?? '',
      getValue: d => d.created_by ?? '',
    },
    {
      key: 'actions',
      label: '',
      render: d => (
        <div style={{ display: 'flex', gap: 4 }} onClick={e => e.stopPropagation()}>
          {d.status === 'in_transit' && canPost && (
            <button onClick={async () => {
              try { await apiPost(`/api/sklad/docs/${d.id}/accept`, {}); toast.success('Принято'); load(); }
              catch (e) { toast.error(e instanceof ApiError ? e.message : String(e)); }
            }} style={{ ...btnPrimary, padding: '2px 8px', fontSize: 12 }}>Принять</button>
          )}
          {canPrintKind && (
            <button onClick={() => printRow(d.id)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--text-2)', padding: '2px 4px' }}>🖨️</button>
          )}
        </div>
      ),
      width: '90px',
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {printIframe}
      <DocList
        rows={visibleDocs}
        cols={cols}
        loading={loading}
        selectedId={selDocId}
        onSelect={setSelDocId}
        onOpen={id => setOpenDoc(id)}
        onPrint={canPrintKind ? printRow : undefined}
        onFilterBy={(col, val) => setQuickFilter({ col, val, mode: 'eq' })}
        onExclude={(col, val) => setQuickFilter({ col, val, mode: 'ne' })}
        onClearFilter={() => setQuickFilter(null)}
        hasActiveFilter={!!quickFilter}
        header={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} style={inp} />
            <span style={{ color: 'var(--text-2)', fontSize: 13 }}>—</span>
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} style={inp} />
            <input placeholder="Поиск" value={q} onChange={e => setQ(e.target.value)} style={{ ...inp, width: 140 }} />
            <select value={filterWh} onChange={e => setFilterWh(e.target.value)} style={{ ...inp, width: 150 }}>
              <option value="">Все склады</option>
              {warehouses.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
            <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{ ...inp, width: 130 }}>
              <option value="">Все статусы</option>
              <option value="draft">Черновик</option>
              <option value="posted">Проведён</option>
              {kind === 'transfer' && <option value="in_transit">В пути</option>}
              <option value="deleted">Помечен</option>
            </select>
            <input placeholder="Автор" value={filterAuthor} onChange={e => setFilterAuthor(e.target.value)} style={{ ...inp, width: 120 }} />
            <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={showDeleted} onChange={e => setShowDeleted(e.target.checked)} /> Помеченные
            </label>
            {quickFilter && (
              <button onClick={() => setQuickFilter(null)} style={{ ...btnSecondary, fontSize: 12, padding: '4px 10px', color: 'var(--primary)' }}>Снять отбор ✕</button>
            )}
            <button onClick={() => setOpenDoc('')} style={{ ...btnPrimary, background: 'var(--act)', color: 'var(--on-act)' }}>+ Новая</button>
          </div>
        }
      />

      {openDoc !== null && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => { setOpenDoc(null); load(); }}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, width: 900, maxWidth: '95vw', maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
            onClick={e => e.stopPropagation()}>
            <DocForm
              docId={openDoc || undefined}
              kind={kind}
              warehouses={warehouses}
              allWarehouses={allWarehouses}
              canPost={canPost}
              canDelete={canDelete}
              onClose={() => { setOpenDoc(null); load(); }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

// ── Document form ─────────────────────────────────────────────────────────────

function DocForm({ docId, kind, warehouses, allWarehouses, canPost, canDelete, onClose }: {
  docId?: string; kind: string; warehouses: Warehouse[]; allWarehouses: Warehouse[]; canPost: boolean; canDelete: boolean;
  onClose: () => void;
}) {
  const { printHtml, iframe: printIframe } = usePrintDoc();
  const loadedRef = useRef(false);
  const [doc, setDoc] = useState<Partial<SkladDoc>>(() => {
    const base: Partial<SkladDoc> = { kind, doc_date: new Date().toISOString().slice(0, 10) };
    if (!docId) {
      if (kind === 'receipt') base.wh_id = warehouses.find(w => w.kind === 'stock')?.id ?? '';
      if (kind === 'writeoff') base.wh_id = warehouses.find(w => w.kind === 'writeoff')?.id ?? '';
    }
    return base;
  });
  const [lines, setLines] = useState<DocLine[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stockMap, setStockMap] = useState<Map<string, Record<string, number>>>(new Map());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [err, setErr] = useState('');

  function markDirty() { if (loadedRef.current) setIsDirty(true); }
  function markClean() { setIsDirty(false); }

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
        const { lines: ls, ...d } = r;
        setDoc(d);
        setLines((ls ?? []).map((l: DocLine & { product_name?: string }) => ({ ...l, product_name: l.product_name ?? '' })));
        loadedRef.current = true;
      }).catch(e => { setLoading(false); toast.error(e instanceof ApiError ? e.message : String(e)); });
    } else {
      loadedRef.current = true;
    }
  }, [docId]);

  const isReadOnly = doc.status === 'posted' || doc.status === 'deleted' || doc.status === 'in_transit';

  async function save(andPost = false, andClose = false) {
    setErr('');
    if (!validateDoc()) return;
    setSaving(true);
    const body = { ...doc, lines: lines.map(l => ({ product_id: l.product_id, qty: l.qty, price_in: l.price_in, price_out: l.price_out, price_new: l.price_new })) };
    let r;
    try {
      r = docId
        ? await apiPatch(`/api/sklad/docs/${docId}`, body)
        : await apiPost('/api/sklad/docs', body);
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); setSaving(false); return; }
    const id = docId ?? r.id;
    if (andPost) {
      try { await apiPost(`/api/sklad/docs/${id}/post`, {}); }
      catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); setSaving(false); return; }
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
    try { await apiPost(`/api/sklad/docs/${docId}/delete`, {}); }
    catch (e) { setSaving(false); setErr(e instanceof ApiError ? e.message : String(e)); return; }
    setSaving(false);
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
    if (kind === 'reprice') patch.price_out = p.retail_price ?? undefined;
    setLine(i, patch);
  }

  const srcWh = kind === 'transfer' ? warehouses.find(w => w.id === doc.wh_from_id) : (kind === 'writeoff' || kind === 'receipt') ? warehouses.find(w => w.id === doc.wh_id) : undefined;

  if (loading) return <div style={{ padding: 32, color: 'var(--text-2)' }}>Загрузка…</div>;

  const title = docId
    ? `${KIND_PREFIX[kind] || kind}-${doc.number ?? '...'}`
    : `Новое: ${KIND_LABEL[kind]}`;

  const canPrint = docId != null && (kind === 'transfer' || kind === 'writeoff' || kind === 'receipt' || kind === 'reprice');

  async function doPrint() {
    if (kind === 'transfer' || kind === 'writeoff') {
      const r = await fetch(`/kviz/api/sklad/docs/${docId}/print`, { credentials: 'include' });
      if (!r.ok) { const d = await r.json().catch(() => ({})) as { error?: string }; toast.error(d.error || 'Ошибка печати'); return; }
      printHtml(await r.text()); return;
    }
    const full = await apiGet(`/api/sklad/docs/${docId}`);
    if (full?.error) { toast.error(full.error); return; }
    try { printHtml(buildPrintHtml(full, kind, warehouses)); } catch (ex) { toast.error(String(ex)); }
  }

  return (
    <DocWindow
      title={title}
      status={doc.status ?? 'draft'}
      saving={saving}
      isDirty={isDirty}
      onSaveAndClose={!isReadOnly && canPost ? () => save(true, true) : undefined}
      onSave={!isReadOnly ? async () => { await save(false, false); } : undefined}
      onPost={!isReadOnly && canPost ? () => save(true, false) : undefined}
      onAccept={doc.status === 'in_transit' && kind === 'transfer' && canPost && !!docId
        ? async () => {
            setSaving(true);
            try { await apiPost(`/api/sklad/docs/${docId}/accept`, {}); toast.success('Перемещение принято'); onClose(); }
            catch (e) { setSaving(false); setErr(e instanceof ApiError ? e.message : String(e)); }
            setSaving(false);
          }
        : undefined}
      onMarkDeleted={isReadOnly && doc.status === 'posted' && canDelete ? markDelete : undefined}
      onPrint={canPrint ? doPrint : undefined}
      onCopyLink={docId ? () => void copyDocLink('sklad_doc', docId).then(() => toast.success('Ссылка скопирована')) : undefined}
      onClose={onClose}
      docType="sklad_doc"
      docId={docId}
      movementsUrl={docId ? `/api/sklad/docs/${docId}/movements` : undefined}
      movementsKind="sklad"
      createdBy={doc.created_by}
      createdAt={doc.created_at}
      postedBy={doc.posted_by}
      postedAt={doc.posted_at}
      acceptedBy={doc.accepted_by}
      acceptedAt={doc.accepted_at}
      deletedBy={doc.deleted_by}
      mainTabLabel="Товары"
    >
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {err && <div style={{ background: 'var(--danger-bg, #FEE2E2)', color: 'var(--danger, #991B1B)', borderRadius: 8, padding: '8px 12px', fontSize: 13 }}>{err}</div>}

        {/* Header fields */}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <label style={fldLabel}>Дата
            <input type="date" value={doc.doc_date ?? ''} disabled={isReadOnly} onChange={e => { setDoc(d => ({ ...d, doc_date: e.target.value })); markDirty(); }} style={{ ...inp, width: 140 }} />
          </label>
          {kind === 'receipt' && (
            <label style={fldLabel}>На склад
              <select value={doc.wh_id ?? ''} disabled={isReadOnly} onChange={e => { setDoc(d => ({ ...d, wh_id: e.target.value })); markDirty(); }} style={{ ...inp, width: 220 }}>
                <option value="">— выбрать —</option>
                {warehouses.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
              </select>
            </label>
          )}
          {kind === 'writeoff' && (<>
            <label style={fldLabel}>Со склада
              <select value={doc.wh_id ?? ''} disabled={isReadOnly} onChange={e => { setDoc(d => ({ ...d, wh_id: e.target.value })); markDirty(); }} style={{ ...inp, width: 220 }}>
                <option value="">— выбрать —</option>
                {warehouses.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
              </select>
            </label>
            <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Причина *
              <input value={doc.comment ?? ''} disabled={isReadOnly} placeholder="Причина списания" onChange={e => { setDoc(d => ({ ...d, comment: e.target.value })); markDirty(); }} style={{ ...inp, width: '100%' }} />
            </label>
          </>)}
          {kind === 'transfer' && (<>
            <label style={fldLabel}>Со склада *
              <select value={doc.wh_from_id ?? ''} disabled={isReadOnly} onChange={e => { setDoc(d => ({ ...d, wh_from_id: e.target.value })); markDirty(); }} style={{ ...inp, width: 220 }}>
                <option value="">— выбрать —</option>
                {(allWarehouses.length ? allWarehouses : warehouses).map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
              </select>
            </label>
            <label style={fldLabel}>На склад *
              <select value={doc.wh_to_id ?? ''} disabled={isReadOnly} onChange={e => { setDoc(d => ({ ...d, wh_to_id: e.target.value })); markDirty(); }} style={{ ...inp, width: 220 }}>
                <option value="">— выбрать —</option>
                {(allWarehouses.length ? allWarehouses : warehouses).map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
              </select>
            </label>
            <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Комментарий *
              <input value={doc.comment ?? ''} disabled={isReadOnly} placeholder="Обязателен" onChange={e => { setDoc(d => ({ ...d, comment: e.target.value })); markDirty(); }} style={{ ...inp, width: '100%' }} />
            </label>
          </>)}
          {(kind === 'receipt' || kind === 'reprice') && (
            <label style={{ ...fldLabel, flex: 1, minWidth: 200 }}>Комментарий
              <input value={doc.comment ?? ''} disabled={isReadOnly} onChange={e => { setDoc(d => ({ ...d, comment: e.target.value })); markDirty(); }} style={{ ...inp, width: '100%' }} />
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
                readOnly={isReadOnly} onChange={patch => { setLine(i, patch); markDirty(); }} onPickProduct={pid => { pickProduct(i, pid); markDirty(); }}
                onRemove={() => { removeLine(i); markDirty(); }} />
            ))}
          </div>
          {!isReadOnly && (
            <button onClick={() => { addLine(); markDirty(); }} style={{ ...btnSecondary, marginTop: 8 }}>+ Строка</button>
          )}
          {kind === 'receipt' && lines.length > 0 && (
            <div style={{ marginTop: 8, fontWeight: 600, fontSize: 13, color: 'var(--text-2)' }}>
              Итого: {lines.reduce((s, l) => s + (l.qty || 0) * (l.price_in || 0), 0).toLocaleString('ru')} ₸
            </div>
          )}
        </div>
        {printIframe}
      </div>
    </DocWindow>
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

  // Auto-navigate to first section when no section selected (like BpPage)
  useEffect(() => {
    if (!pathname.endsWith('/sklad') && !pathname.endsWith('/sklad/')) return;
    const first = SECTIONS[0];
    if (first) navigate(`/crm/sklad/${first.key}`, { replace: true });
  }, [pathname, navigate]);

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [allWarehouses, setAllWarehouses] = useState<Warehouse[]>([]);

  useEffect(() => {
    if (!canSkladMain) return;
    apiGet('/api/sklad/warehouses').then(r => { if (Array.isArray(r)) setWarehouses(r); });
    apiGet('/api/sklad/warehouses?all=1').then(r => { if (Array.isArray(r)) setAllWarehouses(r); });
  }, [canSkladMain]);

  // Server checks permissions on every action; here we show/hide buttons optimistically
  const canPost = (_key: string) => role === 'admin';
  const canDelete = role === 'admin';

  if (!canSkladMain) {
    return <div style={{ padding: 32, color: 'var(--text-2)', fontFamily: "'Manrope',system-ui,sans-serif" }}>Нет доступа к складу</div>;
  }

  return (
    <PageFrame tone="open" style={{ height: '100dvh' as React.CSSProperties['height'], flexDirection: 'column' }}>
      {/* Section pills */}
      <div style={{ padding: '10px 12px 4px', overflowX: 'auto', scrollbarWidth: 'none' as const, flexShrink: 0 }}>
        <div style={{ display: 'inline-flex', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: 11, padding: 3, gap: 2, minWidth: 'max-content' }}>
          {SECTIONS.map(s => (
            <button key={s.key} onClick={() => navigate(`/crm/sklad/${s.key}`)}
              style={{ background: activeKey === s.key ? 'var(--seg-on-bg)' : 'transparent', color: activeKey === s.key ? 'var(--seg-on-text)' : 'var(--text-2)', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: activeKey === s.key ? 700 : 600, fontSize: 13, height: 32, padding: '0 14px', borderRadius: 9, whiteSpace: 'nowrap' as const, flexShrink: 0 }}>
              {s.label}
            </button>
          ))}
        </div>
      </div>
      <div style={{ flex: 1, padding: '4px 16px 16px', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0, overflow: 'auto' }}>
        {!activeKey && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, color: 'var(--text-2)', fontSize: 14 }}>Выберите раздел</div>
        )}
        {activeKey && (
          <Card style={{ flex: 1, padding: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
            <Journal
              kind={activeKey}
              warehouses={warehouses}
              allWarehouses={allWarehouses}
              canPost={canPost(activeKey)}
              canDelete={canDelete}
            />
          </Card>
        )}
      </div>
    </PageFrame>
  );
}

// ── SkladDocModal — overlay for opening a sklad doc from reports ──────────────

export function SkladDocModal({ docId, onClose, onChanged }: { docId: string; onClose: () => void; onChanged: () => void }) {
  const role = useRole();
  const canPost   = role === 'admin';
  const canDelete = role === 'admin';
  const [kind, setKind] = useState<string | null>(null);
  const [warehouses, setWarehouses]       = useState<Warehouse[]>([]);
  const [allWarehouses, setAllWarehouses] = useState<Warehouse[]>([]);

  useEffect(() => {
    apiGet(`/api/sklad/docs/${docId}`).then(r => { if (r?.kind) setKind(r.kind as string); });
    apiGet('/api/sklad/warehouses').then(r => { if (Array.isArray(r)) setWarehouses(r); });
    apiGet('/api/sklad/warehouses?all=1').then(r => { if (Array.isArray(r)) setAllWarehouses(r); });
  }, [docId]);

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={onClose}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: 900, maxWidth: '95vw', maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
        {!kind
          ? <div style={{ padding: 32, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>
          : <DocForm docId={docId} kind={kind} warehouses={warehouses} allWarehouses={allWarehouses} canPost={canPost} canDelete={canDelete} onClose={() => { onChanged(); onClose(); }} />
        }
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
