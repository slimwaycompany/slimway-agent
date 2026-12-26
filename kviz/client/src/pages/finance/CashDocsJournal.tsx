import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRowSelect } from '../../lib/useRowSelect';
import { useLive } from '../../lib/live';
import { apiGet, apiPost, apiPatch, ApiError } from '../../api';
import { usePerm, useAllow, useCanOnDoc, useScope } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { Tip } from '../../components/Tip';
import Modal from '../../components/ui/Modal';
import { copyDocLink } from '../../components/DocLinkChip';

type CashDoc = {
  id: string;
  kind: 'rko' | 'pko';
  number: string;
  created_at: string;
  amount: number;
  person_name: string;
  basis: string;
  status: 'draft' | 'posted' | 'deleted';
  posted_by?: string;
  expense_card_id?: string | null;
  created_by_id?: string;
  created_by?: string;
  branch_id?: string;
  crm_branches?: { name: string } | null;
};

const STATUS_LABEL: Record<string, string> = {
  draft: 'Черновик', posted: 'Проведён', deleted: 'Помечен на удаление',
};
const STATUS_COLOR: Record<string, string> = {
  draft: 'var(--text-2)', posted: 'var(--success)', deleted: 'var(--danger)',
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Header */}
      <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{title}</div>
          {current && (
            <span style={{ fontSize: 12, color: STATUS_COLOR[status] }}>{STATUS_LABEL[status]}</span>
          )}
        </div>
        {docId && <button onClick={() => void copyDocLink(kind, docId).then(() => toast.success('Ссылка скопирована'))}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--text-3)', fontFamily: 'inherit', padding: '4px 8px' }}>🔗</button>}
        <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1 }}>×</button>
      </div>

      {/* Form */}
      <form ref={form} style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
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
              <select style={Sf.inp} value={selectedItem} onChange={e => {
                setSelectedItem(e.target.value);
              }}>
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

      {/* Actions */}
      <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {isDraft && (canCreate || canEdit) && (
          <>
            <button disabled={saving} onClick={() => save(false)} style={Sf.btnOutline}>
              {saving ? 'Сохранение…' : 'Записать'}
            </button>
            {canPost && canPostDoc && (
              <>
                <button disabled={saving || posting} onClick={() => post(false)} style={Sf.btnPrimary}>
                  {posting ? 'Проведение…' : 'Провести'}
                </button>
                <button disabled={saving || posting} onClick={() => post(true)} style={Sf.btnPrimary}>
                  Провести и закрыть
                </button>
              </>
            )}
            {canPrint && doc && <button onClick={() => printDoc(doc.id)} style={Sf.btnOutline}>Печать</button>}
          </>
        )}
        {isDraft && canDelete && canDeleteDoc && doc && (
          <button onClick={deleteDoc} style={{ ...Sf.btnOutline, color: 'var(--danger)', borderColor: 'var(--danger)' }}>
            Удалить
          </button>
        )}
        {isPosted && (
          <>
            {canPrint && doc && <button onClick={() => printDoc(doc.id)} style={Sf.btnOutline}>Печать</button>}
            {canExport && doc && <button onClick={() => downloadXlsx(doc.id)} style={Sf.btnOutline}>Скачать Excel</button>}
            {canUnpost && canUnpostDoc && (
              <button onClick={unpost} style={{ ...Sf.btnOutline, color: 'var(--danger)', borderColor: 'var(--danger)' }}>
                Отменить проведение
              </button>
            )}
          </>
        )}
        {!isDraft && !isPosted && doc && (
          <>
            {canPrint && <button onClick={() => printDoc(doc.id)} style={Sf.btnOutline}>Печать</button>}
            {canExport && <button onClick={() => downloadXlsx(doc.id)} style={Sf.btnOutline}>Скачать Excel</button>}
            {canDelete && canDeleteDoc && (
              <button onClick={deleteDoc} style={{ ...Sf.btnOutline, color: 'var(--danger)', borderColor: 'var(--danger)' }}>
                Удалить
              </button>
            )}
          </>
        )}
        <button onClick={onClose} style={Sf.btnOutline}>Закрыть</button>
      </div>

      <iframe ref={printRef} style={{ display: 'none' }} title="print-cash-doc" />
    </div>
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

  const TH: React.CSSProperties = { padding: '7px 10px', textAlign: 'left', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', background: 'var(--surface)', borderBottom: '2px solid var(--border)', whiteSpace: 'nowrap', position: 'sticky', top: 0, zIndex: 1 };
  const TD: React.CSSProperties = { padding: '7px 10px', fontSize: 13, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, fontFamily: "'Manrope',system-ui,sans-serif" }}>
      {/* Filters */}
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', flexShrink: 0 }}>
        <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} style={Sf.inp} />
        <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} style={Sf.inp} />
        <input type="text" placeholder="Поиск…" value={q} onChange={e => setQ(e.target.value)} style={{ ...Sf.inp, minWidth: 120 }} />
        <select value={status} onChange={e => setStatus(e.target.value)} style={Sf.inp}>
          <option value="">Все (кроме удалённых)</option>
          <option value="draft">Черновики</option>
          <option value="posted">Проведённые</option>
          <option value="deleted">Удалённые</option>
        </select>
        {canCreate && <button onClick={() => setOpenDoc('new')} style={Sf.btnPrimary}>+ Новый</button>}
      </div>

      {/* Table */}
      <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
        {loading && <div style={{ padding: 20, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>}
        {!loading && docs.length === 0 && <div style={{ padding: 20, color: 'var(--text-2)', textAlign: 'center' }}>Нет документов</div>}
        {!loading && docs.length > 0 && (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                <th style={TH}>№</th>
                <th style={TH}>Дата</th>
                <th style={TH}>{kind === 'rko' ? 'Кому' : 'От кого'}</th>
                <th style={TH}>Основание</th>
                <th style={TH}>Статья</th>
                <th style={TH}>Филиал</th>
                <th style={TH}>Автор</th>
                <th style={{ ...TH, textAlign: 'right' }}>Сумма</th>
                <th style={TH}>Статус</th>
              </tr>
            </thead>
            <tbody>
              {docs.map(d => {
                const isSel = d.id === selId;
                const rowBg = isSel ? 'color-mix(in srgb, var(--primary) 10%, var(--surface))' : 'var(--surface)';
                return (
                  <tr key={d.id}
                    className="cdj-row"
                    onClick={() => setSelId(d.id)}
                    onDoubleClick={() => setOpenDoc(d.id)}
                    onMouseDown={e => { if (e.detail > 1) e.preventDefault(); }}
                    style={{ background: rowBg, cursor: 'pointer', textDecoration: d.status === 'deleted' ? 'line-through' : 'none' }}
                  >
                    <td style={{ ...TD, color: 'var(--primary)', fontWeight: 700 }}>{kindLabel} {d.number}</td>
                    <td style={TD}>{fmtDT(d.created_at)}</td>
                    <td style={TD}>{d.person_name}</td>
                    <td style={TD}>{d.basis}</td>
                    <td style={TD}>{d.expense_card_id ? (expenseMap[d.expense_card_id] ?? '') : ''}</td>
                    <td style={TD}>{(d.crm_branches as { name?: string } | null)?.name ?? ''}</td>
                    <td style={TD}>{d.created_by ?? ''}</td>
                    <td style={{ ...TD, textAlign: 'right', fontWeight: 600 }}>{fmtMoney(d.amount)} ₸</td>
                    <td style={{ ...TD, color: STATUS_COLOR[d.status] }}>{STATUS_LABEL[d.status]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer total */}
      {totalPosted > 0 && (
        <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border)', fontSize: 13, color: 'var(--text-2)', flexShrink: 0 }}>
          Итог проведённых: <strong>{fmtMoney(totalPosted)} ₸</strong>
        </div>
      )}

      {/* Modal overlay for DocForm */}
      {openDoc && (
        <Modal title={openDoc === 'new' ? `Новый ${kindLabel}` : kindLabel} onClose={() => { setOpenDoc(null); load(); }} wide>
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
        </Modal>
      )}

      <style>{`.cdj-row:hover td { background: var(--row-hover) !important; }`}</style>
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
