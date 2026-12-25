import { useState, useEffect, useRef } from 'react';
import { Card } from '../../../components/ui/Card';
import { apiGet, apiPost, apiPatch, ApiError } from '../../../api';
import { usePerm, useRole } from '../../../lib/permContext';
import { Tip } from '../../../components/Tip';
import { showConfirm } from '../../../lib/confirm';
import { toast } from '../../../lib/toast';
import { type BpProcessConfig, type BpStage, type BpTransition, BP_STAGE_LABELS, BP_STAGE_COLORS, formatMoney } from './BpConfig';
import { compressImage } from '../../../lib/compressImage';
import FileThumbs, { type FileEntry } from '../../../components/FileThumbs';
import CashDocsJournal from '../../finance/CashDocsJournal';
import CashCounter from '../../../components/CashCounter';
import { DocLinkText, copyDocLink } from '../../../components/DocLinkChip';

interface BpRights {
  can_view: boolean; can_edit_fields: boolean;
  can_files_add: boolean; can_files_delete: boolean;
  moves: BpStage[]; editable_fields: string[];
}

type Card = Record<string, unknown>;
type Evt  = Record<string, unknown>;

function formatDT(iso: string) {
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth()+1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function EventRow({ evt }: { evt: Evt }) {
  const kind = String(evt.kind ?? '');
  const labels: Record<string, string> = {
    created: 'Создана', moved: 'Стадия изменена', edited: 'Отредактирована',
    comment: 'Комментарий', file_added: 'Файл добавлен', file_removed: 'Файл удалён',
  };
  return (
    <div style={{ display: 'flex', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
      <div style={{ color: 'var(--text-2)', minWidth: 120, fontSize: 12 }}>{String(evt.user_name ?? 'Система')}<br />{formatDT(String(evt.created_at))}</div>
      <div>
        <span style={{ fontWeight: 600, color: 'var(--text)' }}>{labels[kind] ?? kind}</span>
        {kind === 'moved' && <span style={{ color: 'var(--text-2)' }}> {BP_STAGE_LABELS[String(evt.from_stage) as BpStage]} → {BP_STAGE_LABELS[String(evt.to_stage) as BpStage]}</span>}
        {evt.text && kind !== 'comment' && <span style={{ color: 'var(--text-2)' }}> — {String(evt.text)}</span>}
        {kind === 'comment' && <div style={{ marginTop: 2, color: 'var(--text)', whiteSpace: 'pre-wrap' }}><DocLinkText text={String(evt.text ?? '')} /></div>}
      </div>
    </div>
  );
}

export default function BpCardModal({ cardId, initialCard, cfg, onClose, onRefresh }: {
  cardId: string; initialCard: Card | null;
  cfg: BpProcessConfig; onClose: () => void; onRefresh: () => void;
}) {
  const role = useRole();
  const canApprove = usePerm(cfg.approvePerm, 'edit');
  const canRko = usePerm('finance.rko', 'edit');
  const [card, setCard] = useState<Card | null>(initialCard);
  const [events, setEvents] = useState<Evt[]>([]);
  const [loading, setLoading] = useState(true);
  const [comment, setComment] = useState('');
  const [result, setResult] = useState<'even' | 'uneven' | null>(null);
  const [movingTo, setMovingTo] = useState<BpStage | null>(null);
  const [sending, setSending] = useState(false);
  const [showRko, setShowRko] = useState(false);
  const [fileKind, setFileKind] = useState<'z' | 'terminal' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [showZFix, setShowZFix] = useState(false);
  const [zCounts, setZCounts] = useState<Record<number, string>>({});
  const [zCashlessTerm, setZCashlessTerm] = useState('');
  const [zComment, setZComment] = useState('');
  const [zFixSaving, setZFixSaving] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [editFields, setEditFields] = useState<Record<string, unknown>>({});
  const [editSaving, setEditSaving] = useState(false);

  async function load() {
    setLoading(true);
    const data = await apiGet(`/api/bp/cards/${cardId}`);
    if (data?.error) { toast.error(data.error); onClose(); return; }
    setCard(data.card ?? null);
    setEvents(data.events ?? []);
    setLoading(false);
  }

  useEffect(() => { load(); }, [cardId]);

  async function move(tx: BpTransition) {
    if (tx.requireComment && !comment.trim()) { toast.error('Укажите комментарий'); return; }
    if (tx.requireResult && !result) { toast.error('Выберите итог: ровно или не ровно'); return; }
    if (tx.requireResult && result === 'uneven' && !comment.trim()) { toast.error('Опишите, что не сошлось'); return; }
    setSending(true);
    try { await apiPost(`/api/bp/cards/${cardId}/move`, { to_stage: tx.to, comment: comment.trim() || undefined, result: result ?? undefined }); }
    catch (e) { setSending(false); toast.error(e instanceof ApiError ? e.message : String(e)); return; }
    setSending(false);
    toast.success('Стадия обновлена');
    setComment(''); setResult(null); setMovingTo(null);
    await load(); onRefresh();
  }

  async function sendComment() {
    if (!comment.trim()) return;
    setSending(true);
    try { await apiPost(`/api/bp/cards/${cardId}/comment`, { text: comment.trim() }); }
    catch (e) { setSending(false); toast.error(e instanceof ApiError ? e.message : String(e)); return; }
    setSending(false);
    setComment('');
    await load(); onRefresh();
  }

  async function uploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const isZReport = cfg.key === 'z_report';
    if (isZReport && !fileKind) { toast.error('Выберите тип файла: Z-отчёт или Терминал'); return; }
    const mode = ['z_report', 'shift_accept'].includes(cfg.key) ? 'scan' : 'photo';
    const compressed = await compressImage(file, mode);
    const fd = new FormData(); fd.append('file', compressed);
    const url = isZReport ? `/kviz/api/bp/cards/${cardId}/files?kind=${fileKind}` : `/kviz/api/bp/cards/${cardId}/files`;
    setSending(true);
    const resp = await fetch(url, { method: 'POST', credentials: 'include', body: fd });
    const r = await resp.json().catch(() => ({}));
    setSending(false);
    if (!resp.ok) { toast.error(r?.error ?? 'Ошибка загрузки файла'); return; }
    toast.success('Файл прикреплён');
    await load(); onRefresh();
    if (fileRef.current) fileRef.current.value = '';
  }

  async function deleteFile(idx: number) {
    if (!await showConfirm('Удалить файл?')) return;
    const resp = await fetch(`/kviz/api/bp/cards/${cardId}/files/${idx}`, { method: 'DELETE', credentials: 'include' });
    const r = await resp.json().catch(() => ({}));
    if (!resp.ok) { toast.error(r?.error ?? 'Ошибка удаления'); return; }
    await load(); onRefresh();
  }

  async function submitZFix() {
    setZFixSaving(true);
    const cashCount: Record<string, number> = {};
    Object.entries(zCounts).forEach(([d, q]) => { if (Number(q) > 0) cashCount[d] = Number(q); });
    const counted = Object.entries(zCounts).reduce((s, [d, q]) => s + Number(d) * (Number(q) || 0), 0);
    const expectedCash = Number((card?.data as Record<string,unknown>)?.expected_cash ?? 0);
    try {
      await apiPost(`/api/bp/cards/${cardId}/z-fix`, {
        cash_count: cashCount,
        counted_cash: counted,
        difference: counted - expectedCash,
        cashless_terminal: zCashlessTerm ? Number(zCashlessTerm) : null,
        comment: zComment.trim() || null,
      });
    } catch (e) { setZFixSaving(false); toast.error(e instanceof ApiError ? e.message : String(e)); return; }
    setZFixSaving(false);
    toast.success('Суммы обновлены');
    setShowZFix(false); setZCounts({}); setZCashlessTerm(''); setZComment('');
    await load(); onRefresh();
  }

  function openEdit() {
    const data = (card?.data as Record<string, unknown>) ?? {};
    const init: Record<string, unknown> = {};
    for (const f of (rights?.editable_fields ?? [])) {
      if (f.startsWith('data.')) init[f] = data[f.slice(5)] ?? '';
      else init[f] = card?.[f] ?? '';
    }
    setEditFields(init);
    setShowEdit(true);
  }

  async function submitEdit() {
    if (!card) return;
    setEditSaving(true);
    const payload: Record<string, unknown> = { expected_updated_at: card.updated_at };
    const dataKeys = (rights?.editable_fields ?? []).filter(f => f.startsWith('data.'));
    if (dataKeys.length) {
      const d: Record<string, unknown> = {};
      dataKeys.forEach(f => { d[f.slice(5)] = editFields[f]; });
      payload.data = d;
    }
    for (const f of (rights?.editable_fields ?? [])) {
      if (!f.startsWith('data.')) payload[f] = editFields[f];
    }
    try { await apiPatch(`/api/bp/cards/${cardId}`, payload); }
    catch (e) { setEditSaving(false); toast.error(e instanceof ApiError ? e.message : String(e)); return; }
    setEditSaving(false);
    toast.success('Сохранено');
    setShowEdit(false);
    await load(); onRefresh();
  }

  const stage = String(card?.stage ?? 'new') as BpStage;
  const transitions = cfg.transitions[stage] ?? [];
  const rights = (card?.rights as BpRights | undefined) ?? null;
  const myMoveTargets = new Set<BpStage>(rights?.moves ?? []);
  const myTransitions = transitions.filter(tx => myMoveTargets.has(tx.to));
  const canFilesAdd = rights ? rights.can_files_add : ['new','rework','wait_docs','clarify'].includes(stage);
  const canFilesDelete = rights ? rights.can_files_delete : ['new','rework','wait_docs','clarify'].includes(stage);
  const showZFixBtn = cfg.key === 'z_report' && (canApprove || role === 'admin') && !cfg.terminalStages.includes(stage);

  const files = (card?.files as Record<string, unknown>[] ?? []);
  const fileEntries: FileEntry[] = files.map(f => ({
    name: String(f.name ?? 'файл'),
    url: String(f.url ?? ''),
    download_url: f.download_url ? String(f.download_url) : undefined,
    kind: f.kind ? String(f.kind) : undefined,
  }));
  const isZReport = cfg.key === 'z_report';
  const zFiles    = fileEntries.filter(f => !f.kind || f.kind === 'z');
  const termFiles = fileEntries.filter(f => f.kind === 'terminal');
  const cardData  = (card?.data as Record<string,unknown>) ?? {};
  const cashlessIsZero = cardData.cashless_report !== undefined && Number(cardData.cashless_report) === 0;

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 1000, display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ width: '100%', maxWidth: 520, height: '100%', background: 'var(--surface)', display: 'flex', flexDirection: 'column', boxShadow: '-4px 0 24px rgba(0,0,0,.2)', overflowY: 'auto' }}>
        {/* Header */}
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>
              Карточка №{String(card?.no ?? '…')}
            </div>
            {card && (
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ background: BP_STAGE_COLORS[stage] + '22', color: BP_STAGE_COLORS[stage], borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>
                  {BP_STAGE_LABELS[stage]}
                </span>
                {card.has_discrepancy && (
                  <span style={{ background: 'var(--warning-soft)', color: 'var(--warning)', borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>Расхождение</span>
                )}
                {(card.data as Record<string, unknown>)?.result && (
                  <span style={{ background: (card.data as Record<string, unknown>).result === 'even' ? 'var(--success-soft)' : 'var(--danger-soft)', color: (card.data as Record<string, unknown>).result === 'even' ? 'var(--status-ok-text)' : 'var(--status-bad-text)', borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>
                    {(card.data as Record<string, unknown>).result === 'even' ? 'Ровно' : 'Не ровно'}
                  </span>
                )}
              </div>
            )}
          </div>
          <button onClick={() => void copyDocLink('bp', cardId).then(() => toast.success('Ссылка скопирована'))}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--text-3)', fontFamily: 'inherit', padding: '4px 8px' }}>
            🔗 Ссылка
          </button>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: 4 }}>×</button>
        </div>

        {loading
          ? <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-2)' }}>Загрузка…</div>
          : (
            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
              {/* Rework comment banner */}
              {stage === 'rework' && (() => {
                const reworkEvt = [...events].reverse().find(e => String(e.to_stage) === 'rework' && e.text);
                return reworkEvt ? (
                  <div style={{ margin: '12px 20px 0', padding: '10px 14px', background: 'var(--warning-soft)', border: '1px solid var(--warning)', borderRadius: 8, fontSize: 13, color: 'var(--warning)' }}>
                    <span style={{ fontWeight: 700 }}>На доработке: </span>{String(reworkEvt.text)}
                  </div>
                ) : null;
              })()}

              {/* Fields */}
              <Card style={{ margin: '8px 12px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Field label="Процесс" value={cfg.label} />
                <Field label="Автор" value={String(card?.author_name ?? '—')} />
                {card?.subject_name !== card?.author_name && <Field label="Сотрудник" value={String(card?.subject_name ?? '—')} />}
                <Field label="Дата" value={String(card?.card_date ?? '—')} />
                {card?.amount ? <Field label="Сумма" value={formatMoney(Number(card.amount))} /> : null}
                {card?.title ? <Field label="Название" value={String(card.title)} /> : null}
                {card?.decision_comment && <Field label="Комментарий решения" value={String(card.decision_comment)} />}
                {card?.decided_name && <Field label="Решение принял" value={String(card.decided_name)} />}
                <BpDataFields process={cfg.key} data={card?.data as Record<string, unknown> ?? {}} card={card ?? {}} />
                {cfg.key === 'expense' && stage === 'approved' && (card?.data as Record<string,unknown>)?.pay_kind === 'cash' && canRko && (
                  <div style={{ marginTop: 8 }}>
                    <button onClick={() => setShowRko(true)}
                      style={{ background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                      Создать РКО
                    </button>
                  </div>
                )}
                {rights?.can_edit_fields && (
                  <div style={{ marginTop: 8 }}>
                    <Tip id="bp.card.edit">
                      <button onClick={openEdit}
                        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                        Изменить
                      </button>
                    </Tip>
                  </div>
                )}
                {showZFixBtn && (
                  <div style={{ marginTop: 8 }}>
                    <Tip id="bp.card.recount">
                      <button onClick={() => setShowZFix(true)}
                        style={{ background: 'var(--warning)', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                        Пересчёт купюр
                      </button>
                    </Tip>
                  </div>
                )}
              </Card>

              {/* Files */}
              <Card style={{ margin: '0 12px', padding: '12px 16px' }}>
                <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', marginBottom: 8 }}>Файлы ({files.length})</div>
                {isZReport ? (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 4 }}>Z-отчёт</div>
                    <FileThumbs files={zFiles} canDelete={canFilesDelete} onDelete={i => deleteFile(files.indexOf(files.filter(f => !f.kind || f.kind === 'z')[i]))} />
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginTop: 8, marginBottom: 4 }}>Терминал</div>
                    <FileThumbs files={termFiles} canDelete={canFilesDelete} onDelete={i => deleteFile(files.indexOf(files.filter(f => f.kind === 'terminal')[i]))} />
                    {cashlessIsZero && <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 6, fontStyle: 'italic' }}>Терминал не нужен — безналичных операций в смене не было</div>}
                  </>
                ) : (
                  <FileThumbs files={fileEntries} canDelete={canFilesDelete} onDelete={deleteFile} />
                )}
                {canFilesAdd && (
                  <>
                    {isZReport && (
                      <div style={{ display: 'flex', gap: 8, marginTop: 10, marginBottom: 4 }}>
                        <button type="button" onClick={() => setFileKind('z')}
                          style={{ padding: '5px 12px', borderRadius: 7, border: `2px solid ${fileKind === 'z' ? 'var(--primary)' : 'var(--border)'}`, background: fileKind === 'z' ? 'var(--primary-soft)' : 'var(--surface)', color: fileKind === 'z' ? 'var(--primary)' : 'var(--text)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                          Z-отчёт
                        </button>
                        <button type="button" onClick={() => setFileKind('terminal')}
                          style={{ padding: '5px 12px', borderRadius: 7, border: `2px solid ${fileKind === 'terminal' ? 'var(--primary)' : 'var(--border)'}`, background: fileKind === 'terminal' ? 'var(--primary-soft)' : 'var(--surface)', color: fileKind === 'terminal' ? 'var(--primary)' : 'var(--text)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                          Терминал
                        </button>
                      </div>
                    )}
                    <label style={{ display: 'inline-block', marginTop: isZReport ? 2 : 8, cursor: 'pointer', color: isZReport && !fileKind ? 'var(--text-3)' : 'var(--primary)', fontSize: 13, fontWeight: 600 }}>
                      + Прикрепить файл{isZReport && fileKind ? ` (${fileKind === 'z' ? 'Z-отчёт' : 'Терминал'})` : ''}
                      <input ref={fileRef} type="file" accept=".jpg,.jpeg,.png,.webp,.heic,.pdf" style={{ display: 'none' }} onChange={uploadFile} />
                    </label>
                  </>
                )}
              </Card>

              {/* Events */}
              <Card style={{ margin: '8px 12px', padding: '12px 16px', flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', marginBottom: 8 }}>История</div>
                {events.map((e, i) => <EventRow key={i} evt={e} />)}
              </Card>

              {/* Comment + actions */}
              {!cfg.terminalStages.includes(stage) && (
                <Card style={{ margin: '0 12px 12px', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <textarea
                    value={comment} onChange={e => setComment(e.target.value)}
                    placeholder="Комментарий…"
                    rows={3}
                    style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: 10, fontSize: 14, resize: 'vertical', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }}
                  />
                  {myTransitions.some(tx => tx.requireResult) && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 13, color: 'var(--text-2)' }}>Итог:</span>
                      <button onClick={() => setResult('even')} style={{ background: result === 'even' ? 'var(--success-soft)' : 'var(--border)', color: result === 'even' ? 'var(--status-ok-text)' : 'var(--text)', border: `2px solid ${result === 'even' ? 'var(--success)' : 'transparent'}`, borderRadius: 8, padding: '6px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Ровно</button>
                      <button onClick={() => setResult('uneven')} style={{ background: result === 'uneven' ? 'var(--danger-soft)' : 'var(--border)', color: result === 'uneven' ? 'var(--status-bad-text)' : 'var(--text)', border: `2px solid ${result === 'uneven' ? 'var(--danger)' : 'transparent'}`, borderRadius: 8, padding: '6px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Не ровно</button>
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button onClick={sendComment} disabled={!comment.trim() || sending}
                      style={{ background: 'var(--border)', border: 'none', borderRadius: 8, padding: '8px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit' }}>
                      Оставить комментарий
                    </button>
                    {myTransitions.map(tx => (
                      <button key={tx.to} onClick={() => {
                        if (tx.requireComment && !comment.trim()) { setMovingTo(tx.to); toast.info('Укажите комментарий выше'); return; }
                        if (tx.requireResult && !result) { toast.info('Выберите итог выше'); return; }
                        move(tx);
                      }}
                        disabled={sending}
                        style={{
                          background: BP_STAGE_COLORS[tx.to], color: '#fff', border: 'none',
                          borderRadius: 8, padding: '8px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
                          minHeight: 44,
                        }}>
                        → {BP_STAGE_LABELS[tx.to]}
                        {tx.requireComment && ' *'}
                        {tx.requireResult && ' ◇'}
                      </button>
                    ))}
                  </div>
                  {movingTo && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>* Для перехода необходим комментарий</div>}
                  {myTransitions.some(tx => tx.requireResult) && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>◇ Для перехода выберите итог</div>}
                </Card>
              )}
            </div>
          )}
      </div>
      <style>{`
        @media (max-width: 640px) {
          .bp-card-panel { max-width: 100% !important; }
        }
      `}</style>

      {showZFix && card && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={e => { if (e.target === e.currentTarget) setShowZFix(false); }}>
          <div style={{ width: '100%', maxWidth: 440, background: 'var(--card-glass)', border: '1px solid var(--card-edge)', borderRadius: 'var(--r-card)', padding: '20px', boxShadow: '0 8px 32px rgba(0,0,0,.3)', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 16, color: 'var(--text)' }}>Пересчёт купюр Z-отчёта</h3>
              <button onClick={() => setShowZFix(false)} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1 }}>×</button>
            </div>
            {(card.data as Record<string,unknown>)?.expected_cash !== undefined && (
              <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--text-2)' }}>
                Ожидаемые наличные: <strong style={{ color: 'var(--text)' }}>{formatMoney(Number((card.data as Record<string,unknown>).expected_cash))}</strong>
              </div>
            )}
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>Покупюрная ведомость</div>
            <CashCounter counts={zCounts} onChange={setZCounts} expectedCash={Number((card.data as Record<string,unknown>)?.expected_cash ?? 0)} />
            {(card.data as Record<string,unknown>)?.cashless_report !== undefined && Number((card.data as Record<string,unknown>).cashless_report) > 0 && (
              <div style={{ marginTop: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>
                  Безнал по терминалу (₸)
                </label>
                <input type="number" min="0" value={zCashlessTerm} onChange={e => setZCashlessTerm(e.target.value)}
                  style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }} />
              </div>
            )}
            <div style={{ marginTop: 12 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>Комментарий</label>
              <input value={zComment} onChange={e => setZComment(e.target.value)} placeholder="Причина правки…"
                style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginTop: 16, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowZFix(false)} style={{ padding: '9px 18px', background: 'var(--border)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit' }}>Отмена</button>
              <button onClick={submitZFix} disabled={zFixSaving}
                style={{ padding: '9px 18px', background: 'var(--warning)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', minHeight: 44 }}>
                {zFixSaving ? '…' : 'Сохранить'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showEdit && rights && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={e => { if (e.target === e.currentTarget) setShowEdit(false); }}>
          <div style={{ width: '100%', maxWidth: 440, background: 'var(--card-glass)', border: '1px solid var(--card-edge)', borderRadius: 'var(--r-card)', padding: '20px', boxShadow: '0 8px 32px rgba(0,0,0,.3)', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 16, color: 'var(--text)' }}>Изменить карточку</h3>
              <button onClick={() => setShowEdit(false)} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1 }}>×</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {rights.editable_fields.map(f => {
                const label: Record<string, string> = { amount: 'Сумма (₸)', title: 'Название', 'data.comment': 'Комментарий', 'data.note': 'Примечание', 'data.freeze_from': 'Дата заморозки', 'data.freeze_days': 'Дней заморозки', 'data.denominations': 'Покупюрная ведомость' };
                if (f === 'data.denominations') {
                  return (
                    <div key={f}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>Покупюрная ведомость</div>
                      <CashCounter counts={editFields[f] as Record<number,string> ?? {}} onChange={v => setEditFields(p => ({ ...p, [f]: v }))} />
                    </div>
                  );
                }
                return (
                  <label key={f} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>{label[f] ?? f}</span>
                    {(f === 'data.comment' || f === 'data.note')
                      ? <textarea value={String(editFields[f] ?? '')} onChange={e => setEditFields(p => ({ ...p, [f]: e.target.value }))} rows={3} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', resize: 'vertical' }} />
                      : <input type={f === 'data.freeze_from' ? 'date' : 'text'} value={String(editFields[f] ?? '')} onChange={e => setEditFields(p => ({ ...p, [f]: e.target.value }))} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }} />
                    }
                  </label>
                );
              })}
            </div>
            <div style={{ marginTop: 16, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowEdit(false)} style={{ padding: '9px 18px', background: 'var(--border)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit' }}>Отмена</button>
              <button onClick={submitEdit} disabled={editSaving} style={{ padding: '9px 18px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', minHeight: 44 }}>
                {editSaving ? '…' : 'Сохранить'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showRko && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 1100, display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}
          onClick={e => { if (e.target === e.currentTarget) setShowRko(false); }}>
          <div style={{ width: '100%', maxWidth: 520, height: '100%', background: 'var(--surface)', display: 'flex', flexDirection: 'column', boxShadow: '-4px 0 24px rgba(0,0,0,.2)', overflowY: 'auto' }}>
            <CashDocsJournal kind="rko" initialNew={{
              kind: 'rko',
              amount: Number(card?.amount ?? 0),
              person_name: String((card?.data as Record<string,unknown>)?.subject_name ?? ''),
              basis: `Расход по ЗРС № ${String(card?.no ?? '')}: ${String((card?.data as Record<string,unknown>)?.purpose ?? '')}`,
              expense_card_id: String(card?.id ?? ''),
            }} />
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
      <span style={{ color: 'var(--text-2)', minWidth: 120 }}>{label}</span>
      <span style={{ color: 'var(--text)', fontWeight: 500 }}>{value}</span>
    </div>
  );
}

function BpDataFields({ process, data, card }: { process: string; data: Record<string, unknown>; card: Card }) {
  if (process === 'checkin') {
    const photoUrl = card.shift_photo_url as string | null;
    const startedAt = card.shift_started_at as string | null;
    const endedAt = card.shift_ended_at as string | null;
    const photoRole = card.shift_role as string | null;
    // Detect shifts started 04-05.12 without photo (data migration gap)
    const isGapDate = startedAt && (startedAt.startsWith('2026-12-04') || startedAt.startsWith('2026-12-05'));
    return (
      <>
        {photoRole && <Field label="Должность" value={photoRole} />}
        {startedAt && <Field label="Начало" value={formatDT(startedAt)} />}
        {endedAt && <Field label="Конец" value={formatDT(endedAt)} />}
        {data.left_early_minutes ? <Field label="Ушёл раньше" value={`${data.left_early_minutes} мин`} /> : null}
        {data.auto_closed ? <Field label="Закрыта" value="Автоматически" /> : null}
        {photoUrl
          ? <div style={{ marginTop: 8 }}><FileThumbs files={[{ name: 'Фото отметки', url: photoUrl, kind: 'checkin_in' }]} /></div>
          : isGapDate
            ? <div style={{ marginTop: 8, fontSize: 13, color: 'var(--text-2)', fontStyle: 'italic' }}>Фото не сохранено (сбой 04.12)</div>
            : null}
      </>
    );
  }
  if (process === 'z_report') {
    // Auto-created by createZReportCard: has closing_no from closing_doc
    const isAuto = data.closing_no !== undefined;
    // Manual new format has cash_report key
    const isNew = !isAuto && data.cash_report !== undefined;
    if (isAuto) {
      return <ZReportAutoFields data={data} cardId={String(card.id ?? '')} />;
    }
    if (!isNew) {
      return (
        <div style={{ padding: '10px 12px', background: 'var(--bg)', borderRadius: 8, fontSize: 13, color: 'var(--text-2)' }}>
          Данные старого формата
          {data.expected_cash !== undefined && <div>Ожидаемая сумма: {formatMoney(Number(data.expected_cash))}</div>}
          {data.counted_cash !== undefined && <div>Подсчитано: {formatMoney(Number(data.counted_cash))}</div>}
          {data.difference !== undefined && <div>Расхождение: {formatMoney(Number(data.difference))}</div>}
          {data.note && <div>Примечание: {String(data.note)}</div>}
        </div>
      );
    }
    return (
      <>
        <Field label="Наличных по отчёту" value={formatMoney(Number(data.cash_report ?? 0))} />
        {data.cash_in_kassa !== undefined && <Field label="Наличных в кассе" value={formatMoney(Number(data.cash_in_kassa))} />}
        {data.cash_terminal !== undefined && <Field label="Наличных по терминалу" value={formatMoney(Number(data.cash_terminal))} />}
        {data.cash_has_diff && <Field label="Расх. наличные" value="Да" />}
        {data.cash_diff_reason && <Field label="Причина расх." value={String(data.cash_diff_reason)} />}
        <Field label="Безнал по отчёту" value={formatMoney(Number(data.cashless_report ?? 0))} />
        {data.cashless_terminal !== undefined && <Field label="Безнал по терминалу" value={formatMoney(Number(data.cashless_terminal))} />}
        {data.cashless_has_diff && <Field label="Расх. безнал" value="Да" />}
        {data.cashless_diff_reason && <Field label="Причина расх. безнал" value={String(data.cashless_diff_reason)} />}
      </>
    );
  }
  if (process === 'shift_accept') {
    const isNew = data.cash_report !== undefined || data.counted !== undefined;
    if (!isNew) {
      return (
        <div style={{ padding: '10px 12px', background: 'var(--bg)', borderRadius: 8, fontSize: 13, color: 'var(--text-2)' }}>
          Данные старого формата
          {data.denomination_total !== undefined && <div>Итого купюрник: {formatMoney(Number(data.denomination_total))}</div>}
          {data.note && <div>Примечание: {String(data.note)}</div>}
        </div>
      );
    }
    return (
      <>
        {data.cash_report !== undefined && <Field label="По отчёту" value={formatMoney(Number(data.cash_report))} />}
        {data.counted !== undefined && <Field label="Пересчитано" value={formatMoney(Number(data.counted))} />}
        {data.diff !== undefined && <Field label="Разница" value={formatMoney(Number(data.diff))} />}
        {data.comment && <Field label="Комментарий" value={String(data.comment)} />}
      </>
    );
  }
  if (process === 'expense') {
    const PAY_KIND_LABEL: Record<string, string> = { cash: 'Наличные', cashless: 'Безнал', accountant: 'Бухгалтер' };
    return (
      <>
        {data.subject_name && <Field label="На кого" value={String(data.subject_name)} />}
        {data.purpose && <Field label="Назначение" value={String(data.purpose)} />}
        {data.expense_item_name && <Field label="Статья расходов" value={String(data.expense_item_name)} />}
        {data.pay_kind && <Field label="Вид оплаты" value={PAY_KIND_LABEL[String(data.pay_kind)] ?? String(data.pay_kind)} />}
        {data.note && <Field label="Примечание" value={String(data.note)} />}
      </>
    );
  }
  if (process === 'client_statement') {
    return (
      <>
        {data.statement_type && <Field label="Тип заявления" value={String(data.statement_type)} />}
        {data.client_name && (
          <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)', minWidth: 120 }}>Клиент</span>
            {data.client_id ? (
              <button type="button"
                onClick={() => window.parent?.postMessage({ type: 'sw-navigate', tab: 'clients', client_id: data.client_id }, '*')}
                style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--primary)', fontWeight: 500, fontSize: 13, fontFamily: 'inherit', textDecoration: 'underline' }}>
                {String(data.client_name)}
              </button>
            ) : (
              <span style={{ color: 'var(--text)', fontWeight: 500 }}>{String(data.client_name)}</span>
            )}
          </div>
        )}
        {data.client_phone && <Field label="Телефон" value={String(data.client_phone)} />}
        {data.statement_type === 'Передача абонемента' && data.recipient_name && <Field label="Получатель" value={String(data.recipient_name)} />}
        {data.statement_type === 'Передача абонемента' && data.client_plan_name && <Field label="Абонемент" value={String(data.client_plan_name)} />}
        {data.statement_type === 'Заморозка' && data.freeze_from && <Field label="Заморозка с" value={String(data.freeze_from)} />}
        {data.statement_type === 'Заморозка' && data.freeze_days && <Field label="На дней" value={String(data.freeze_days)} />}
        {data.note && <Field label="Примечание" value={String(data.note)} />}
      </>
    );
  }
  return null;
}

function ZReportAutoFields({ data, cardId }: { data: Record<string, unknown>; cardId: string }) {
  const printRef = useRef<HTMLIFrameElement>(null);
  const diff = Number(data.difference ?? 0);

  async function handlePrint() {
    if (!printRef.current || !cardId) return;
    const r = await fetch(`/kviz/api/bp/cards/${cardId}/print/z_report`, { credentials: 'include' });
    if (!r.ok) return;
    const html = await r.text();
    const iframe = printRef.current;
    iframe.srcdoc = html;
    iframe.onload = () => { iframe.contentWindow?.print(); };
  }

  function fmtDT(iso: unknown) {
    if (!iso) return '—';
    return new Date(String(iso)).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
  }

  return (
    <>
      <Field label="№ закрытия" value={data.closing_no ? `#${data.closing_no}` : '—'} />
      <Field label="Открыл" value={data.opened_by ? `${data.opened_by}, ${fmtDT(data.opened_at)}` : '—'} />
      <Field label="Закрыл" value={data.closed_by ? `${data.closed_by}, ${fmtDT(data.closed_at)}` : '—'} />
      <Field label="Остаток на открытие" value={formatMoney(Number(data.opening_cash ?? 0))} />
      {data.cash_sales !== undefined && <Field label="Продажи нал." value={formatMoney(Number(data.cash_sales))} />}
      {data.card_sales !== undefined && <Field label="Продажи карта" value={formatMoney(Number(data.card_sales))} />}
      {data.cash_refunds !== undefined && <Field label="Возвраты нал." value={formatMoney(Number(data.cash_refunds))} />}
      {data.card_refunds !== undefined && Number(data.card_refunds) > 0 && <Field label="Возвраты карта" value={formatMoney(Number(data.card_refunds))} />}
      {data.mov_in !== undefined && <Field label="Внесения" value={formatMoney(Number(data.mov_in))} />}
      {data.mov_out !== undefined && <Field label="Изъятия" value={formatMoney(Number(data.mov_out))} />}
      <Field label="Ожидаемые наличные" value={formatMoney(Number(data.expected_cash ?? 0))} />
      <Field label="Фактически" value={formatMoney(Number(data.counted_cash ?? 0))} />
      <div style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'center' }}>
        <span style={{ color: 'var(--text-2)', minWidth: 120 }}>Разница</span>
        <span style={{ fontWeight: 700, color: diff >= 0 ? 'var(--success)' : 'var(--danger)' }}>
          {diff >= 0 ? '+' : ''}{formatMoney(diff)}
        </span>
      </div>
      <div style={{ marginTop: 10 }}>
        <button onClick={handlePrint}
          style={{ padding: '7px 16px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
          Печать
        </button>
      </div>
      <iframe ref={printRef} style={{ display: 'none' }} title="print-closing" />
    </>
  );
}
