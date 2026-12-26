import React, { useState, useEffect, useRef, useCallback } from 'react';
import { apiGet } from '../../api';
import { Tip } from '../Tip';

export type DocStatus = 'draft' | 'posted' | 'in_transit' | 'deleted';

export interface DocWindowProps {
  title: string;
  status: DocStatus | string;
  saving?: boolean;
  isDirty?: boolean;

  // Actions — only shown if provided
  onSaveAndClose?: () => Promise<void>;
  onSave?: () => Promise<void>;
  onPost?: () => Promise<void>;
  onUnpost?: () => Promise<void>;
  onMarkDeleted?: () => Promise<void>;
  onHardDelete?: () => Promise<void>;
  onAccept?: () => Promise<void>;   // перемещение между филиалами
  onPrint?: () => void;
  onExport?: () => void;
  onCreateCopy?: () => void;
  onCopyLink?: () => void;
  onClose: () => void;

  // For history / movements tabs
  docType?: string;    // 'cash_doc' | 'sklad_doc' | 'sale' | 'refund'
  docId?: string;
  movementsUrl?: string;   // e.g. '/api/finance/cash-docs/:id/movements'
  movementsKind?: 'cash' | 'sklad';  // determines column layout in movements tab

  // Author footer
  createdBy?: string | null;
  createdAt?: string | null;
  postedBy?: string | null;
  postedAt?: string | null;
  acceptedBy?: string | null;
  acceptedAt?: string | null;
  deletedBy?: string | null;

  mainTabLabel?: string;  // "Основание" or "Товары"
  children: React.ReactNode;
}

const STATUS_LABEL: Record<string, string> = {
  draft: 'Черновик', posted: 'Проведён', in_transit: 'В пути', deleted: 'Помечен',
};

function fmtDT(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, React.CSSProperties> = {
    draft:      { background: 'var(--warn-bg, #FEF3C7)', color: 'var(--warn-fg, #92400E)', border: '1px solid var(--warn-bg, #FEF3C7)' },
    posted:     { background: 'var(--ok-bg, #D1FAE5)',   color: 'var(--ok-fg, #065F46)',   border: '1px solid var(--ok-bg, #D1FAE5)' },
    in_transit: { background: 'var(--info-bg, #DBEAFE)', color: 'var(--info-fg, #1E40AF)', border: '1px solid var(--info-bg, #DBEAFE)' },
    deleted:    { background: 'var(--surface-2)',         color: 'var(--text-2)',            border: '1px solid var(--border)' },
  };
  const st = styles[status] ?? styles.draft;
  return (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 6, ...st }}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

type TabId = 'main' | 'movements' | 'history';

interface HistoryRow { id: string; label: string; actor: string; created_at: string; details?: Record<string, unknown> | null }
interface MovRow { id: string; source: string; type: string; amount: number; comment: string; created_by: string; created_at: string }
interface SkladMovRow { id: string; type: string; qty: number; crm_product_supplies?: { crm_products?: { name: string } | null } | null; sklad_warehouses?: { name: string } | null }

export function DocWindow({
  title, status, saving, isDirty,
  onSaveAndClose, onSave, onPost, onUnpost, onMarkDeleted, onHardDelete, onAccept, onPrint, onExport, onCreateCopy, onCopyLink, onClose,
  docType, docId, movementsUrl, movementsKind = 'cash',
  createdBy, createdAt, postedBy, postedAt, acceptedBy, acceptedAt, deletedBy,
  mainTabLabel = 'Основание',
  children,
}: DocWindowProps) {
  const [tab, setTab] = useState<TabId>('main');
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [movements, setMovements] = useState<MovRow[]>([]);
  const [skladMovements, setSkladMovements] = useState<SkladMovRow[]>([]);
  const [movLoading, setMovLoading] = useState(false);
  const [movError, setMovError] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [dirtyOpen, setDirtyOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const busy = !!saving;
  const isPosted = status === 'posted';
  const isDraft  = status === 'draft';
  const isTransit = status === 'in_transit';
  const isDeleted = status === 'deleted';

  const loadHistory = useCallback(async () => {
    if (!docType || !docId) return;
    setHistLoading(true);
    const data = await apiGet(`/api/docs/${docType}/${docId}/history`).catch(() => []);
    setHistLoading(false);
    setHistory(Array.isArray(data) ? data : []);
  }, [docType, docId]);

  const loadMovements = useCallback(async () => {
    if (!movementsUrl) return;
    setMovLoading(true);
    setMovError(null);
    try {
      const data = await apiGet(movementsUrl);
      setMovLoading(false);
      if (!Array.isArray(data)) { setMovError(String((data as any)?.error ?? 'Ошибка загрузки')); return; }
      if (movementsKind === 'sklad') {
        setSkladMovements(data as SkladMovRow[]);
      } else {
        setMovements(data as MovRow[]);
      }
    } catch (e) {
      setMovLoading(false);
      setMovError(String(e));
    }
  }, [movementsUrl, movementsKind]);

  useEffect(() => {
    if (tab === 'history') loadHistory();
    if (tab === 'movements') loadMovements();
  }, [tab, loadHistory, loadMovements]);

  // Close "Ещё" dropdown on outside click
  useEffect(() => {
    if (!showMore) return;
    const h = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setShowMore(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [showMore]);

  // Keyboard shortcuts
  useEffect(() => {
    const h = async (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'TEXTAREA') return;
      if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); if (onSaveAndClose && !busy) await onSaveAndClose(); }
      else if (e.ctrlKey && e.key === 's') { e.preventDefault(); if (onSave && !busy) await onSave(); }
      else if (e.key === 'Escape') { e.preventDefault(); if (!dirtyOpen) handleClose(); }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSaveAndClose, onSave, busy, dirtyOpen]);

  function handleClose() {
    if (isDirty) { setDirtyOpen(true); return; }
    onClose();
  }

  const TAB_STYLE = (active: boolean): React.CSSProperties => ({
    padding: '7px 14px', fontSize: 13, fontWeight: active ? 700 : 500,
    color: active ? 'var(--primary)' : 'var(--text-2)',
    borderBottom: `2px solid ${active ? 'var(--primary)' : 'transparent'}`,
    background: 'none', border: 'none', borderBottomWidth: 2,
    borderBottomStyle: 'solid', borderBottomColor: active ? 'var(--primary)' : 'transparent',
    cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
  });

  const BTN: React.CSSProperties = {
    padding: '7px 14px', fontSize: 13, fontWeight: 600, fontFamily: 'inherit',
    borderRadius: 8, cursor: 'pointer', border: '1px solid var(--border)',
    background: 'var(--surface-2)', color: 'var(--text)',
  };
  const BTN_PRIMARY: React.CSSProperties = {
    ...BTN, background: 'var(--primary)', color: 'var(--on-primary, #fff)', border: 'none', fontWeight: 700,
  };
  const BTN_DANGER: React.CSSProperties = { ...BTN, color: 'var(--danger, #ef4444)', borderColor: 'var(--danger, #ef4444)' };

  const showTabs = !!(docId && (movementsUrl || docType));

  return (
    <div className="doc-window" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div style={{ padding: '12px 16px 10px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: 15, flex: 1, minWidth: 160 }}>{title}</span>
        <StatusBadge status={status} />
        <button onClick={handleClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 20, color: 'var(--text-2)', padding: '0 4px', lineHeight: 1 }} title="Закрыть (Esc)">×</button>
      </div>

      {/* ── Button row ──────────────────────────────────────────────────── */}
      <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 6, flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
        {isDraft && onSaveAndClose && (
          <Tip id="doc.btn.post-close">
            <button disabled={busy} onClick={onSaveAndClose} style={{ ...BTN_PRIMARY, opacity: busy ? 0.6 : 1 }}>
              {busy ? '…' : 'Провести и закрыть'}
            </button>
          </Tip>
        )}
        {isDraft && onSave && (
          <Tip id="doc.btn.save">
            <button disabled={busy} onClick={onSave} style={{ ...BTN, opacity: busy ? 0.6 : 1 }}>Записать</button>
          </Tip>
        )}
        {isDraft && onPost && (
          <Tip id="doc.btn.post">
            <button disabled={busy} onClick={onPost} style={{ ...BTN, opacity: busy ? 0.6 : 1 }}>Провести</button>
          </Tip>
        )}
        {isTransit && onAccept && (
          <button disabled={busy} onClick={onAccept} style={{ ...BTN_PRIMARY, opacity: busy ? 0.6 : 1 }}>Принять</button>
        )}
        {onPrint && (
          <Tip id="doc.btn.print">
            <button onClick={onPrint} style={BTN}>Печать</button>
          </Tip>
        )}
        {onExport && <button onClick={onExport} style={BTN}>Excel</button>}

        {/* Ещё → dropdown */}
        {(onUnpost || onMarkDeleted || onHardDelete || onCreateCopy || onCopyLink) && (
          <div ref={moreRef} style={{ position: 'relative' }}>
            <button onClick={() => setShowMore(v => !v)} style={BTN}>Ещё ▾</button>
            {showMore && (
              <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,.12)', minWidth: 220, padding: '4px 0', marginTop: 4 }}>
                {isPosted && onUnpost && (
                  <button onClick={async () => { setShowMore(false); await onUnpost(); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--danger, #ef4444)' }}>
                    Отменить проведение
                  </button>
                )}
                {isDraft && onMarkDeleted && (
                  <button onClick={async () => { setShowMore(false); await onMarkDeleted(); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--danger, #ef4444)' }}>
                    Пометить на удаление
                  </button>
                )}
                {!isPosted && onHardDelete && (
                  <button onClick={async () => { setShowMore(false); await onHardDelete(); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--danger, #ef4444)' }}>
                    Удалить
                  </button>
                )}
                {onCreateCopy && <button onClick={() => { setShowMore(false); onCreateCopy(); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Создать копию</button>}
                {onCopyLink && <button onClick={() => { setShowMore(false); onCopyLink(); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Копировать ссылку</button>}
              </div>
            )}
          </div>
        )}

        {isDeleted && onHardDelete && (
          <button disabled={busy} onClick={onHardDelete} style={{ ...BTN_DANGER, opacity: busy ? 0.6 : 1 }}>Удалить</button>
        )}

        <button onClick={handleClose} style={{ ...BTN, marginLeft: 'auto' }}>Закрыть</button>
      </div>

      {/* ── Tabs ────────────────────────────────────────────────────────── */}
      {showTabs && (
        <div style={{ padding: '0 16px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 0, flexShrink: 0, overflowX: 'auto' }}>
          <button style={TAB_STYLE(tab === 'main')} onClick={() => setTab('main')}>{mainTabLabel}</button>
          {movementsUrl && <button style={TAB_STYLE(tab === 'movements')} onClick={() => setTab('movements')}>Движения</button>}
          {docType && <button style={TAB_STYLE(tab === 'history')} onClick={() => setTab('history')}>История</button>}
        </div>
      )}
      {!showTabs && mainTabLabel !== 'Основание' && (
        <div style={{ padding: '0 16px', borderBottom: '1px solid var(--border)', display: 'flex', flexShrink: 0 }}>
          <button style={TAB_STYLE(true)}>{mainTabLabel}</button>
        </div>
      )}

      {/* ── Tab content ─────────────────────────────────────────────────── */}
      <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
        {tab === 'main' && children}

        {tab === 'movements' && (
          <div style={{ padding: '12px 16px' }}>
            {movLoading ? <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div> : movError ? <div style={{ color: 'var(--danger)', fontSize: 13 }}>{movError}</div> : movementsKind === 'sklad' ? (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--surface)', borderBottom: '2px solid var(--border)' }}>
                    <th style={TH}>Товар</th>
                    <th style={TH}>Склад</th>
                    <th style={{ ...TH, textAlign: 'right' }}>Количество</th>
                    <th style={TH}>Вид</th>
                  </tr>
                </thead>
                <tbody>
                  {skladMovements.map(m => (
                    <tr key={m.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={TD}>{m.crm_product_supplies?.crm_products?.name ?? '—'}</td>
                      <td style={TD}>{m.sklad_warehouses?.name ?? '—'}</td>
                      <td style={{ ...TD, textAlign: 'right', fontWeight: 600 }}>{m.qty}</td>
                      <td style={TD}>{m.type}</td>
                    </tr>
                  ))}
                  {!skladMovements.length && <tr><td colSpan={4} style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-2)' }}>Движений нет</td></tr>}
                </tbody>
              </table>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--surface)', borderBottom: '2px solid var(--border)' }}>
                    <th style={TH}>Дата и время</th>
                    <th style={TH}>Источник</th>
                    <th style={TH}>Вид</th>
                    <th style={{ ...TH, textAlign: 'right' }}>Сумма</th>
                    <th style={TH}>Комментарий</th>
                    <th style={TH}>Кто</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map(m => (
                    <tr key={m.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={TD}>{fmtDT(m.created_at)}</td>
                      <td style={TD}>{m.source === 'cash' ? 'Касса' : m.source === 'safe' ? 'Сейф' : m.source}</td>
                      <td style={TD}>{m.type === 'in' ? 'Приход' : 'Расход'}</td>
                      <td style={{ ...TD, textAlign: 'right', fontWeight: 600 }}>{Number(m.amount).toLocaleString('ru-RU')} ₸</td>
                      <td style={TD}>{m.comment ?? '—'}</td>
                      <td style={TD}>{m.created_by ?? '—'}</td>
                    </tr>
                  ))}
                  {!movements.length && <tr><td colSpan={6} style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-2)' }}>Движений нет</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        )}

        {tab === 'history' && (
          <div style={{ padding: '12px 16px' }}>
            {histLoading ? <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div> : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                {history.map(h => (
                  <div key={h.id} style={{ display: 'flex', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13, alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--text-2)', minWidth: 130, flexShrink: 0 }}>{fmtDT(h.created_at)}</span>
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>{h.label}</span>
                    <span style={{ color: 'var(--text-2)' }}>{h.actor}</span>
                  </div>
                ))}
                {!history.length && <div style={{ color: 'var(--text-2)', textAlign: 'center', padding: '24px 0' }}>История пуста</div>}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Author footer ───────────────────────────────────────────────── */}
      <div className="doc-footer" style={{ padding: '10px 16px', borderTop: '1px solid var(--border)', display: 'flex', gap: 24, flexWrap: 'wrap', flexShrink: 0, fontSize: 12, color: 'var(--text-2)' }}>
        {createdBy ? (
          <span>Создал: <strong style={{ color: 'var(--text)' }}>{createdBy}</strong>{createdAt ? `, ${fmtDT(createdAt)}` : ''}</span>
        ) : (
          <span style={{ fontStyle: 'italic' }}>Создал: не записано</span>
        )}
        {postedBy ? (
          <span>Провёл: <strong style={{ color: 'var(--text)' }}>{postedBy}</strong>{postedAt ? `, ${fmtDT(postedAt)}` : ''}</span>
        ) : isPosted ? null : (
          <span style={{ color: 'var(--text-3, var(--text-2))' }}>Не проведён</span>
        )}
        {acceptedBy && <span>Принял: <strong style={{ color: 'var(--text)' }}>{acceptedBy}</strong>{acceptedAt ? `, ${fmtDT(acceptedAt)}` : ''}</span>}
        {deletedBy && <span style={{ color: 'var(--danger, #ef4444)' }}>Отменил: <strong>{deletedBy}</strong></span>}
      </div>

      {/* Mobile styles */}
      <style>{`
        @media (max-width: 640px) {
          .doc-window { height: 100dvh !important; border-radius: 0 !important; }
          .doc-footer { gap: 8px !important; }
        }
      `}</style>

      {/* 3-button dirty-close confirm */}
      {dirtyOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'var(--surface)', borderRadius: 12, padding: '20px 24px', maxWidth: 380, width: '90vw', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: '0 8px 32px rgba(0,0,0,.18)' }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Данные изменены</div>
            <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Записать изменения перед закрытием?</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {onSave && (
                <button onClick={async () => { setDirtyOpen(false); await onSave(); onClose(); }} style={{ ...BTN_PRIMARY, flex: 1 }}>Записать</button>
              )}
              <button onClick={() => { setDirtyOpen(false); onClose(); }} style={{ ...BTN, flex: 1 }}>Не записывать</button>
              <button onClick={() => setDirtyOpen(false)} style={{ ...BTN, flex: 1 }}>Отмена</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const TH: React.CSSProperties = { padding: '7px 10px', textAlign: 'left', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', whiteSpace: 'nowrap' };
const TD: React.CSSProperties = { padding: '7px 10px', fontSize: 13, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
