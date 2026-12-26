import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRowSelect } from '../../lib/useRowSelect';
import { useLive } from '../../lib/live';
import { apiGet, apiPost, apiPatch, ApiError } from '../../api';
import { usePerm, useAllow, useCanOnDoc, useScope } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { Tip } from '../../components/Tip';
import { copyDocLink } from '../../components/DocLinkChip';
import { DocWindow } from '../../components/docs/DocWindow';
import { DocList } from '../../components/docs/DocList';
import type { DocListCol } from '../../components/docs/DocList';

type CashDoc = {
  id: string;
  kind: 'rko' | 'pko';
  number: string;
  created_at: string;
  amount: number;
  person_name: string;
  basis: string;
  status: 'draft' | 'posted' | 'deleted';
  posted_by?: string | null;
  posted_at?: string | null;
  deleted_by?: string | null;
  deleted_at?: string | null;
  expense_card_id?: string | null;
  created_by_id?: string;
  created_by?: string | null;
  branch_id?: string;
  crm_branches?: { name: string } | null;
};

const RKO_BASIS = ['Инкассация', 'Выдача под отчёт', 'Выплата заработной платы', 'Оплата поставщику', 'Расход по ЗРС', 'Прочее'];
const PKO_BASIS = ['Внесение (пополнение кассы)', 'Возврат подотчётных сумм', 'Прочее'];

function yekNow(): [string, string] {
  const d = new Date(Date.now() + 5 * 3600_000);
  const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return [`${y}-${m}-01`, `${y}-${m}-${String(d.getUTCDate()).padStart(2, '0')}`];
}

function fmtMoney(n: number): string {
  return n.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function fmtDT(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

// ── DocForm ───────────────────────────────────────────────────────────────────

export interface DocFormProps {
  kind: 'rko' | 'pko';
  docId: string | null;        // null = new
  initialData?: Partial<CashDoc> & Record<string, unknown>;
  canCreate: boolean;
  canEdit: boolean;
  canPost: boolean;
  canUnpost: boolean;
  canDelete: boolean;
  canPrint: boolean;
  canExport: boolean;
  onSaved: (doc: CashDoc) => void;
  onClose: () => void;
}

export function DocForm({ kind, docId, initialData, canCreate, canEdit, canPost, canUnpost, canDelete, canPrint, canExport, onSaved, onClose }: DocFormProps) {
  const [doc, setDoc] = useState<(CashDoc & Record<string, unknown>) | null>(null);
  const [loading, setLoading] = useState(!!docId);
  const [saving, setSaving] = useState(false);
  const [posting, setPosting] = useState(false);
  const [showExtra, setShowExtra] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [expenseItems, setExpenseItems] = useState<{ id: string; name: string; code?: string | null }[]>([]);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [selectedItem, setSelectedItem] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedSource, setSelectedSource] = useState<'cash' | 'safe'>('cash');
  const printRef = useRef<HTMLIFrameElement>(null);

  const canSafe = usePerm('kassa.safe', 'view');
  const scope = useScope(`finance.${kind}`, 'create');
  const showBranchSelect = (scope === 'city' || scope === 'network') && branches.length > 1;

  const canPostDoc   = useCanOnDoc(`finance.${kind}`, 'post',   `finance.${kind}_post`, 'edit', doc);
  const canUnpostDoc = useCanOnDoc(`finance.${kind}`, 'unpost', `finance.${kind}_post`, 'edit', doc);
  const canDeleteDoc = useCanOnDoc(`finance.${kind}`, 'delete', `finance.${kind}_post`, 'edit', doc);
  const canNeg = useAllow('kassa.refund_minus', 'create');

  const basisOptions = kind === 'rko' ? RKO_BASIS : PKO_BASIS;

  useEffect(() => {
    const itemKind = kind === 'rko' ? 'expense' : 'income';
    apiGet(`/api/bp/expense-items?kind=${itemKind}`).then(d => {
      if (Array.isArray(d)) setExpenseItems(d);
    });
    if (scope === 'city' || scope === 'network') {
      apiGet('/api/finance/branches').then(d => { if (Array.isArray(d)) setBranches(d); });
    }
  }, [kind, scope]);

  async function load() {
    if (!docId) { setDoc(null); setLoading(false); return; }
    setLoading(true);
    const data = await apiGet(`/api/finance/cash-docs/${docId}`);
    setLoading(false);
    if (data?.error) { toast.error(data.error); onClose(); return; }
    setDoc(data);
    setIsDirty(false);
  }

  useEffect(() => { load(); }, [docId]);

  const current = doc ?? (initialData as (CashDoc & Record<string, unknown>) | null) ?? null;
  const status = current?.status ?? 'draft';
  const isDraft = status === 'draft';
  const isPosted = status === 'posted';

  async function save(andPost = false): Promise<CashDoc | null> {
    if (!form.current) return null;
    const fd = new FormData(form.current);
    const body: Record<string, unknown> = {
      kind,
      amount:       Number(fd.get('amount') || 0),
      person_name:  String(fd.get('person_name') || '').trim(),
      person_doc:   String(fd.get('person_doc') || '').trim() || null,
      basis:        String(fd.get('basis') || '').trim(),
      attachment:   String(fd.get('attachment') || '').trim() || null,
      corr_account: String(fd.get('corr_account') || '').trim() || null,
      purpose_code: String(fd.get('purpose_code') || '').trim() || null,
      comment:      String(fd.get('comment') || '').trim() || null,
    };
    if (!body.amount || Number(body.amount) <= 0) { toast.error('Укажите сумму > 0'); return null; }
    if (!body.person_name) { toast.error(kind === 'rko' ? 'Укажите «Кому выдать»' : 'Укажите «От кого принято»'); return null; }
    if (!body.basis) { toast.error('Укажите основание'); return null; }
    if (current?.expense_card_id) body.expense_card_id = current.expense_card_id;
    if (selectedItem) body.item_id = selectedItem;
    if (selectedBranch && showBranchSelect) body.branch_id = selectedBranch;
    if (canSafe) body.source = selectedSource;

    setSaving(true);
    let saved: CashDoc;
    try {
      saved = docId
        ? await apiPatch(`/api/finance/cash-docs/${docId}`, body)
        : await apiPost('/api/finance/cash-docs', body);
    } catch (e) {
      setSaving(false);
      toast.error(e instanceof ApiError ? e.message : String(e));
      return null;
    }
    setSaving(false);
    setDoc(saved as CashDoc & Record<string, unknown>);
    setIsDirty(false);
    if (!andPost) { toast.success('Сохранено'); onSaved(saved); }
    return saved;
  }

  async function post(andClose = false) {
    let d = doc;
    if (!docId || isDraft) {
      d = await save(true);
      if (!d) return;
    }
    const id = d!.id;
    setPosting(true);
    let r;
    try {
      r = await apiPost(`/api/finance/cash-docs/${id}/post`, {});
    } catch (e) {
      setPosting(false);
      if (e instanceof ApiError && e.code === 'INSUFFICIENT_CASH') {
        if (!canNeg) { toast.error(e.message); return; }
        const neg = await showConfirm(
          { title: e.message, message: 'Провести в минус?', confirmText: 'Провести в минус', okText: 'Провести в минус' },
          { okText: 'Провести в минус' },
        );
        if (!neg) return;
        setPosting(true);
        let r2;
        try {
          r2 = await apiPost(`/api/finance/cash-docs/${id}/post`, { allow_negative: true });
        } catch (e2) {
          setPosting(false);
          toast.error(e2 instanceof ApiError ? e2.message : String(e2));
          return;
        }
        setPosting(false);
        toast.success('Проведён');
        onSaved(r2);
        if (andClose) { onClose(); return; }
        setDoc(r2);
        const printNow = await showConfirm('Документ проведён. Распечатать?');
        if (printNow) printDoc(r2.id);
        return;
      }
      toast.error(e instanceof ApiError ? e.message : String(e)); return;
    }
    setPosting(false);
    toast.success('Проведён');
    onSaved(r);
    if (andClose) { onClose(); return; }
    setDoc(r);
    const printNow = await showConfirm('Документ проведён. Распечатать?');
    if (printNow) printDoc(r.id);
  }

  async function unpost() {
    if (!doc) return;
    const ok = await showConfirm('Отменить проведение? Движение денег будет аннулировано.');
    if (!ok) return;
    try {
      await apiPost(`/api/finance/cash-docs/${doc.id}/unpost`, {});
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : String(e)); return;
    }
    toast.success('Проведение отменено');
    onSaved({ ...doc, status: 'deleted' });
    load();
  }

  async function deleteDoc() {
    if (!doc) return;
    const ok = await showConfirm('Удалить без возможности восстановить?');
    if (!ok) return;
    const resp = await fetch(`/kviz/api/finance/cash-docs/${doc.id}`, { method: 'DELETE', credentials: 'include' });
    const r = await resp.json().catch(() => ({}));
    if (!resp.ok) { toast.error(r?.error ?? 'Ошибка удаления'); return; }
    toast.success('Удалён');
    onClose();
  }

  async function printDoc(id: string) {
    if (!printRef.current) return;
    const iframe = printRef.current;
    const resp = await fetch(`/kviz/api/finance/cash-docs/${id}/print?format=html`, { credentials: 'include' });
    if (!resp.ok) { toast.error('Ошибка печати'); return; }
    const html = await resp.text();
    iframe.srcdoc = html;
    iframe.onload = () => { iframe.contentWindow?.print(); iframe.onload = null; };
  }

  async function downloadXlsx(id: string) {
    const resp = await fetch(`/kviz/api/finance/cash-docs/${id}/print?format=xlsx`, { credentials: 'include' });
    if (!resp.ok) { toast.error('Ошибка скачивания'); return; }
    const blob = await resp.blob();
    const cd = resp.headers.get('Content-Disposition') ?? '';
    const nameMatch = cd.match(/filename="?([^";]+)"?/);
    const name = nameMatch ? decodeURIComponent(nameMatch[1]) : `${kind.toUpperCase()}.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  }

  const form = useRef<HTMLFormElement>(null);

  if (loading) return <div style={{ padding: 24, color: 'var(--text-2)' }}>Загрузка…</div>;

  const title = kind === 'rko'
    ? `РКО ${current ? `№ ${current.number}` : '— новый'}`
    : `ПКО ${current ? `№ ${current.number}` : '— новый'}`;

  const busy = saving || posting;
  const docIdStr = docId ?? undefined;

  return (
    <DocWindow
      title={title}
      status={status}
      saving={busy}
      isDirty={isDirty}
      onSaveAndClose={isDraft && canPost && canPostDoc ? () => post(true) : undefined}
      onSave={isDraft && (canCreate || canEdit) ? async () => { await save(false); } : undefined}
      onPost={isDraft && canPost && canPostDoc ? () => post(false) : undefined}
      onUnpost={isPosted && canUnpost && canUnpostDoc ? unpost : undefined}
      onHardDelete={!isPosted && canDelete && canDeleteDoc && doc ? deleteDoc : undefined}
      onPrint={canPrint && doc ? () => void printDoc(doc.id) : undefined}
      onExport={canExport && doc ? () => void downloadXlsx(doc.id) : undefined}
      onCopyLink={docId ? () => void copyDocLink(kind, docId).then(() => toast.success('Ссылка скопирована')) : undefined}
      onClose={onClose}
      docType="cash_doc"
      docId={docIdStr}
      movementsUrl={docId ? `/api/finance/cash-docs/${docId}/movements` : undefined}
      movementsKind="cash"
      createdBy={current?.created_by}
      createdAt={current?.created_at}
      postedBy={current?.posted_by}
      postedAt={current?.posted_at}
      deletedBy={current?.deleted_by}
      mainTabLabel="Основание"
    >
      {/* Form fields — no header/footer here, DocWindow provides those */}
      <form ref={form} onChange={() => setIsDirty(true)}
        style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {current?.created_at && (
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Дата: {fmtDT(String(current.created_at))}</div>
        )}
        {isDraft && showBranchSelect && (
          <Tip id="finance.doc.branch">
            <label style={Sf.label}>
              Филиал
              <select style={Sf.inp} value={selectedBranch} onChange={e => setSelectedBranch(e.target.value)}>
                <option value="">— текущий филиал —</option>
                {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          </Tip>
        )}
        {isDraft && expenseItems.length > 0 && (
          <Tip id="finance.doc.item">
            <label style={Sf.label}>
              Статья
              <select style={Sf.inp} value={selectedItem} onChange={e => setSelectedItem(e.target.value)}>
                <option value="">— выберите —</option>
                {expenseItems.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            </label>
          </Tip>
        )}
        {isDraft && canSafe && (
          <Tip id="finance.doc.source">
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>Источник</div>
              <div style={{ display: 'flex', gap: 16 }}>
                {(['cash', 'safe'] as const).map(s => (
                  <label key={s} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                    <input type="radio" name="source" value={s} checked={selectedSource === s} onChange={() => setSelectedSource(s)} />
                    {s === 'cash' ? 'Касса' : 'Сейф'}
                  </label>
                ))}
              </div>
            </div>
          </Tip>
        )}
        <label style={Sf.label}>
          Сумма, ₸ <span style={{ color: 'var(--danger)' }}>*</span>
          <input name="amount" type="number" min="0.01" step="0.01" required
            defaultValue={current?.amount ?? ''}
            readOnly={!isDraft}
            style={{ ...Sf.inp, ...(isDraft ? {} : Sf.inpReadonly) }} />
        </label>
        <label style={Sf.label}>
          {kind === 'rko' ? 'Кому выдать' : 'От кого принято'} <span style={{ color: 'var(--danger)' }}>*</span>
          <input name="person_name" type="text" required
            defaultValue={String(current?.person_name ?? '')}
            readOnly={!isDraft}
            style={{ ...Sf.inp, ...(isDraft ? {} : Sf.inpReadonly) }} />
        </label>
        {kind === 'rko' && (
          <label style={Sf.label}>
            Документ, удостоверяющий личность
            <input name="person_doc" type="text"
              defaultValue={String((current as Record<string, unknown>)?.person_doc ?? '')}
              readOnly={!isDraft}
              style={{ ...Sf.inp, ...(isDraft ? {} : Sf.inpReadonly) }} />
          </label>
        )}
        <label style={Sf.label}>
          Основание <span style={{ color: 'var(--danger)' }}>*</span>
          {isDraft ? (
            <select name="basis" required style={Sf.inp}
              defaultValue={String(current?.basis ?? '')}
              onChange={e => {
                const other = form.current?.querySelector('[name="basis_custom"]') as HTMLInputElement | null;
                if (other) other.style.display = e.target.value === 'Прочее' ? '' : 'none';
              }}>
              <option value="">— выберите —</option>
              {basisOptions.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input name="basis" readOnly defaultValue={String(current?.basis ?? '')} style={{ ...Sf.inp, ...Sf.inpReadonly }} />
          )}
        </label>
        <label style={Sf.label}>
          Комментарий
          <textarea name="comment" rows={2} readOnly={!isDraft}
            defaultValue={String((current as Record<string, unknown>)?.comment ?? '')}
            style={{ ...Sf.inp, resize: 'vertical', ...(isDraft ? {} : Sf.inpReadonly) }} />
        </label>

        {/* Extra fields */}
        {isDraft && (
          <button type="button" onClick={() => setShowExtra(v => !v)}
            style={{ background: 'none', border: 'none', color: 'var(--primary)', fontSize: 13, cursor: 'pointer', textAlign: 'left', padding: 0 }}>
            {showExtra ? '▾' : '▸'} Дополнительно
          </button>
        )}
        {showExtra && isDraft && (
          <>
            <label style={Sf.label}>Приложение<input name="attachment" type="text" style={Sf.inp}
              defaultValue={String((current as Record<string, unknown>)?.attachment ?? '')} /></label>
            <label style={Sf.label}>Корр. счёт<input name="corr_account" type="text" style={Sf.inp}
              defaultValue={String((current as Record<string, unknown>)?.corr_account ?? '')} /></label>
            <label style={Sf.label}>Код назначения<input name="purpose_code" type="text" style={Sf.inp}
              defaultValue={String((current as Record<string, unknown>)?.purpose_code ?? '')} /></label>
          </>
        )}
      </form>

      <iframe ref={printRef} style={{ display: 'none' }} title="print-cash-doc" />
    </DocWindow>
  );
}

// ── Main journal component ─────────────────────────────────────────────────────

export default function CashDocsJournal({ kind, initialNew }: { kind: 'rko' | 'pko'; initialNew?: Partial<CashDoc> & Record<string, unknown> }) {
  const canView   = usePerm(`finance.${kind}`, 'view');
  const canCreate = useAllow(`finance.${kind}`, 'create', `finance.${kind}`, 'edit');
  const canEdit   = useAllow(`finance.${kind}`, 'edit',   `finance.${kind}`, 'edit');
  const canPost   = useAllow(`finance.${kind}`, 'post',   `finance.${kind}_post`, 'edit');
  const canUnpost = useAllow(`finance.${kind}`, 'unpost', `finance.${kind}_post`, 'edit');
  const canDelete = useAllow(`finance.${kind}`, 'delete', `finance.${kind}_post`, 'edit');
  const canPrint  = useAllow(`finance.${kind}`, 'print',  `finance.${kind}`, 'view');
  const canExport = useAllow(`finance.${kind}`, 'export', `finance.${kind}`, 'view');

  const [from, to] = yekNow();
  const [dateFrom, setDateFrom] = useState(from);
  const [dateTo, setDateTo] = useState(to);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [docs, setDocs] = useState<CashDoc[]>([]);
  const [expenseMap, setExpenseMap] = useState<Record<string, string>>({});
  const [totalPosted, setTotalPosted] = useState(0);
  const [loading, setLoading] = useState(false);
  const { selRow: selId, setSelRow: setSelId } = useRowSelect();
  const [openDoc, setOpenDoc] = useState<string | null | 'new'>(initialNew ? 'new' : null);
  const [quickFilter, setQuickFilter] = useState<{ col: string; val: string; mode: 'eq' | 'ne' } | null>(null);

  const load = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    const params = new URLSearchParams({ kind, from: dateFrom, to: dateTo, q, ...(status ? { status } : {}) });
    const data = await apiGet(`/api/finance/cash-docs?${params}`);
    setLoading(false);
    if (data?.error) { toast.error(data.error); return; }
    setDocs(data.docs ?? []);
    setTotalPosted(data.total_posted ?? 0);
  }, [kind, dateFrom, dateTo, q, status, canView]);

  useEffect(() => { load(); }, [load]);
  useLive(['finance.changed'], load);

  useEffect(() => {
    const itemKind = kind === 'rko' ? 'expense' : 'income';
    apiGet(`/api/bp/expense-items?kind=${itemKind}`).then((d: { id: string; name: string }[]) => {
      if (Array.isArray(d)) {
        const m: Record<string, string> = {};
        d.forEach(it => { m[it.id] = it.name; });
        setExpenseMap(m);
      }
    });
  }, [kind]);

  if (!canView) return <div style={{ padding: 24, color: 'var(--text-2)' }}>Нет прав на просмотр</div>;

  const kindLabel = kind === 'rko' ? 'РКО' : 'ПКО';

  // Apply quick filter client-side (server endpoint doesn't support col filters yet)
  const visibleDocs = quickFilter
    ? docs.filter(d => {
        const val = String((d as Record<string, unknown>)[quickFilter.col] ?? '');
        return quickFilter.mode === 'eq' ? val === quickFilter.val : val !== quickFilter.val;
      })
    : docs;

  const cols: DocListCol<CashDoc>[] = [
    {
      key: 'number',
      label: '№',
      render: d => <span style={{ color: 'var(--primary)', fontWeight: 700 }}>{kindLabel} {d.number}</span>,
      getValue: d => d.number,
      width: '80px',
    },
    {
      key: 'created_at',
      label: 'Дата',
      render: d => fmtDT(d.created_at),
      getValue: d => fmtDT(d.created_at),
      width: '90px',
    },
    {
      key: 'person_name',
      label: kind === 'rko' ? 'Кому' : 'От кого',
      render: d => d.person_name,
      getValue: d => d.person_name,
    },
    {
      key: 'basis',
      label: 'Основание',
      render: d => d.basis,
      getValue: d => d.basis,
    },
    {
      key: 'expense_card_id',
      label: 'Статья',
      render: d => d.expense_card_id ? (expenseMap[d.expense_card_id] ?? '') : '',
      getValue: d => d.expense_card_id ? (expenseMap[d.expense_card_id] ?? '') : '',
    },
    {
      key: 'branch',
      label: 'Филиал',
      render: d => (d.crm_branches as { name?: string } | null)?.name ?? '',
      getValue: d => (d.crm_branches as { name?: string } | null)?.name ?? '',
    },
    {
      key: 'created_by',
      label: 'Автор',
      render: d => d.created_by ?? '',
      getValue: d => d.created_by ?? '',
    },
    {
      key: 'amount',
      label: 'Сумма',
      render: d => <span style={{ fontWeight: 600 }}>{fmtMoney(d.amount)} ₸</span>,
      getValue: d => String(d.amount),
      align: 'right',
      width: '110px',
    },
  ];

  const printIfrRef = useRef<HTMLIFrameElement>(null);
  function printRow(id: string) {
    const iframe = printIfrRef.current;
    if (!iframe) return;
    fetch(`/kviz/api/finance/cash-docs/${id}/print?format=html`, { credentials: 'include' })
      .then(r => r.ok ? r.text() : Promise.reject())
      .then(html => { iframe.srcdoc = html; iframe.onload = () => { iframe.contentWindow?.print(); iframe.onload = null; }; })
      .catch(() => toast.error('Ошибка печати'));
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, fontFamily: "'Manrope',system-ui,sans-serif" }}>
      <DocList
        rows={visibleDocs}
        cols={cols}
        loading={loading}
        selectedId={selId}
        onSelect={setSelId}
        onOpen={id => setOpenDoc(id)}
        onPrint={canPrint ? printRow : undefined}
        onFilterBy={(col, val) => setQuickFilter({ col, val, mode: 'eq' })}
        onExclude={(col, val) => setQuickFilter({ col, val, mode: 'ne' })}
        onClearFilter={() => setQuickFilter(null)}
        hasActiveFilter={!!quickFilter}
        header={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} style={Sf.inp} />
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} style={Sf.inp} />
            <input type="text" placeholder="Поиск…" value={q} onChange={e => setQ(e.target.value)} style={{ ...Sf.inp, minWidth: 120 }} />
            <select value={status} onChange={e => setStatus(e.target.value)} style={Sf.inp}>
              <option value="">Все (кроме удалённых)</option>
              <option value="draft">Черновики</option>
              <option value="posted">Проведённые</option>
              <option value="deleted">Удалённые</option>
            </select>
            {quickFilter && (
              <button onClick={() => setQuickFilter(null)} style={{ ...Sf.btnOutline, fontSize: 12, padding: '4px 10px', color: 'var(--primary)' }}>
                Снять отбор ✕
              </button>
            )}
            {canCreate && (
              <Tip id="finance.journal.new">
                <button onClick={() => setOpenDoc('new')} style={Sf.btnPrimary}>+ Новый</button>
              </Tip>
            )}
          </div>
        }
        footer={totalPosted > 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            Итог проведённых: <strong>{fmtMoney(totalPosted)} ₸</strong>
          </div>
        ) : undefined}
      />

      {/* Doc overlay */}
      {openDoc && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => { setOpenDoc(null); load(); }}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, width: 860, maxWidth: '95vw', maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
            onClick={e => e.stopPropagation()}>
            <DocForm
              kind={kind}
              docId={openDoc === 'new' ? null : openDoc}
              initialData={openDoc === 'new' ? initialNew : undefined}
              canCreate={canCreate}
              canEdit={canEdit}
              canPost={canPost}
              canUnpost={canUnpost}
              canDelete={canDelete}
              canPrint={canPrint}
              canExport={canExport}
              onSaved={saved => { setOpenDoc(saved.id); load(); }}
              onClose={() => { setOpenDoc(null); load(); }}
            />
          </div>
        </div>
      )}

      <iframe ref={printIfrRef} style={{ display: 'none' }} title="print-cash-doc-list" />

      <style>{`
        @media (max-width: 640px) {
          .cdj-overlay > div { max-height: 100dvh !important; border-radius: 16px 16px 0 0 !important; }
        }
      `}</style>
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const Sf = {
  inp: {
    display: 'block', width: '100%', border: '1px solid var(--border)',
    borderRadius: 8, padding: '7px 10px', fontSize: 14,
    background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit',
    boxSizing: 'border-box' as const,
  },
  inpReadonly: { background: 'var(--surface-2)', color: 'var(--text-2)', cursor: 'default' } as React.CSSProperties,
  label: { display: 'flex', flexDirection: 'column' as const, gap: 4, fontSize: 13, color: 'var(--text-2)', fontWeight: 600 },
  btnPrimary: {
    background: 'var(--primary)', color: 'var(--surface)', border: 'none',
    borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700,
    cursor: 'pointer', fontFamily: 'inherit',
  },
  btnOutline: {
    background: 'none', color: 'var(--text)', border: '1px solid var(--border)',
    borderRadius: 8, padding: '7px 14px', fontSize: 13, fontWeight: 600,
    cursor: 'pointer', fontFamily: 'inherit',
  },
};
