import { useState, useEffect, useCallback, useRef, useContext } from 'react';
import { Tip } from '../../components/Tip';
import { CtxMenu, type CtxItem } from '../../components/ui/CtxMenu';
import { StageArrowHeader } from './BoardShared';
import { useOpenEntity } from '../../lib/useOpenEntity';
import {
  DndContext, DragEndEvent, DragOverlay, DragStartEvent,
  PointerSensor, TouchSensor, useSensor, useSensors,
  useDroppable, useDraggable,
} from '@dnd-kit/core';
import { UserCheck, UserX } from 'lucide-react';
import LeadDrawer from './LeadDrawer';
import StagePopup, { type PopupStage } from './StagePopup';
import ClientPickerModal from './ClientPickerModal';
import { useRole, usePerm, PermContext } from '../../lib/permContext';
import { useCachedApi } from '../../lib/useCachedApi';
import { useLive } from '../../lib/live';
import { dcGet, dcSet } from '../../lib/dataCache';
import { toast } from '../../lib/toast';

// ── Types ──────────────────────────────────────────────────────────────────────

interface StageItem {
  key: string; block: string;
  type: 'question' | 'check' | 'text' | 'comment' | 'multi' | 'number' | 'date' | 'select' | 'yesno' | 'rating' | 'heading' | 'info';
  label: string; hint?: string; required: boolean; options?: string[];
  who: 'human' | 'auto'; rule?: string | null;
  allow_other?: boolean; none_option?: string | null; min?: number; max?: number;
  show_if?: { key: string; op: string; value: unknown };
}

interface StageHelper { manager?: string | null; transition?: string | null; important?: string | null; agent?: string | null; }

interface Stage {
  id: string; name: string; kind: string; sort: number;
  is_archived: boolean; color: string | null; background_color: string | null;
  memo: string | null; action_label: string;
  checklist: StageItem[];
  helper?: StageHelper | null;
  require_comment?: boolean;
}

interface Funnel { id: string; name: string; is_active: boolean; stages: Stage[] }

const TEMP_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  hot:      { label: '🔥 Горячий',   color: '#e65100', bg: 'rgba(230,81,0,0.1)' },
  warm:     { label: '🌤 Тёплый',    color: '#d97706', bg: 'rgba(217,119,6,0.1)' },
  cold:     { label: '❄️ Холодный',  color: '#3b82f6', bg: 'rgba(59,130,246,0.1)' },
  stop:     { label: '⛔ Стоп',      color: '#dc2626', bg: 'rgba(220,38,38,0.1)' },
  postpone: { label: '⏸ Отложить',  color: '#6b7280', bg: 'rgba(107,114,128,0.1)' },
};

interface Lead {
  id: string; title: string | null; name: string | null; surname: string | null;
  phone: string | null; stage_id: string | null; funnel_id: string | null;
  budget: string | null; fb_created_at: string | null; fb_updated_at: string | null;
  is_archived: boolean; is_overdue: boolean; is_duplicate: boolean;
  tags: string[]; fitbase_manager_name: string | null; manager_user_id: string | null;
  ad_source_id: string | null; description: string | null; qualify_temperature?: string | null;
  notes: string | null; notes_updated_at: string | null; notes_updated_by: string | null;
  next_touch_at: string | null;
  client_id: string | null; client_name: string | null;
}

interface LostReason { id: string; name: string; }
interface AppUser    { id: string; display_name: string; }
interface AdSource   { id: string; name: string; }
interface LeadTag    { id: string; name: string; color: string; }

// ── Helpers ────────────────────────────────────────────────────────────────────

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); }
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function fmtDate(iso: string | null) {
  if (!iso) return '';
  return iso.slice(0, 10).split('-').reverse().join('.');
}

function formatPhone(raw: string | null) {
  if (!raw) return '';
  const d = raw.replace(/\D/g, '');
  if (d.length === 11) return `+7 (${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7,9)}-${d.slice(9)}`;
  return raw;
}

function leadTitle(l: Lead) {
  if (l.title) return l.title;
  const parts = [l.name, l.surname].filter(Boolean);
  if (parts.length) return parts.join(' ');
  if (l.phone) return l.phone;
  return 'Без имени';
}

function utc5Today(daysAgo = 0) {
  return new Date(Date.now() + 5 * 3600_000 - daysAgo * 86400_000).toISOString().slice(0, 10);
}

// ── Drag & Drop card ───────────────────────────────────────────────────────────

function DraggableCard({ lead, onClick, isDragging, onMoveClick, onArchive, onDelete, isAdmin }: { lead: Lead; onClick: () => void; isDragging?: boolean; onMoveClick?: () => void; onArchive?: () => void; onDelete?: () => void; isAdmin?: boolean }) {
  const { attributes, listeners, setNodeRef, transform } = useDraggable({ id: lead.id });
  const style: React.CSSProperties = {
    transform: transform ? `translate(${transform.x}px,${transform.y}px)` : undefined,
    opacity: isDragging ? 0.5 : 1,
    touchAction: 'none',
  };
  const ctxItems: CtxItem[] = [
    { label: 'Открыть', onClick },
    ...(onMoveClick ? [{ label: 'Сменить этап', onClick: onMoveClick }] : []),
    ...(lead.phone ? [{ label: 'Позвонить', onClick: () => { window.location.href = 'tel:' + lead.phone; } }] : []),
    ...(onArchive ? [{ label: 'В архив', separator: true, confirm: 'Переместить заявку в архив?', onClick: onArchive }] : []),
    ...(isAdmin && onDelete ? [{ label: 'Удалить', danger: true, confirm: 'Удалить заявку? Это действие необратимо.', onClick: onDelete }] : []),
  ];
  return (
    <CtxMenu items={ctxItems}>
      <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
        <LeadCard lead={lead} onClick={onClick} onMoveClick={onMoveClick} />
      </div>
    </CtxMenu>
  );
}

function LeadCard({ lead, onClick, onMoveClick }: { lead: Lead; onClick: () => void; onMoveClick?: () => void }) {
  const isOverdue = lead.is_overdue;
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  return (
    <div
      style={{ background: isOverdue ? 'var(--danger-soft)' : 'var(--card-glass)', borderRadius: 'var(--r-card, 10px)', padding: '10px 12px', marginBottom: 8, boxShadow: 'var(--shadow)', cursor: 'pointer', border: `1px solid ${isOverdue ? 'var(--danger)' : 'var(--card-edge, var(--border))'}`, userSelect: 'none' }}
      onClick={onClick}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
        <div style={{ flex: 1, fontWeight: 600, fontSize: 13, color: 'var(--text)', marginBottom: 4, lineHeight: 1.3 }}>{leadTitle(lead)}</div>
        <span title={lead.client_name ?? 'Не связан'} style={{ flexShrink: 0, marginTop: 1, color: lead.client_id ? 'var(--primary)' : '#9ca3af', lineHeight: 0 }}>
          {lead.client_id ? <UserCheck size={13} strokeWidth={1.75} /> : <UserX size={13} strokeWidth={1.75} />}
        </span>
        {isMobile && onMoveClick && (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onMoveClick(); }}
            style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 5, fontSize: 11, padding: '2px 6px', cursor: 'pointer', color: 'var(--text-2)', flexShrink: 0, fontFamily: 'inherit', lineHeight: 1.4 }}
          >
            Этап ▾
          </button>
        )}
      </div>
      {lead.budget && Number(lead.budget) > 0 && <div style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 700, marginBottom: 4 }}>{Number(lead.budget).toLocaleString('ru-RU')} ₸</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {lead.fb_created_at && <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{fmtDate(lead.fb_created_at)}</span>}
        {lead.fitbase_manager_name && <span style={{ fontSize: 11, color: 'var(--text-2)', background: 'var(--surface-2)', borderRadius: 4, padding: '1px 5px' }}>{lead.fitbase_manager_name.split(' ')[0]}</span>}
        {lead.is_overdue && <span style={{ fontSize: 11, background: 'var(--danger-soft)', color: 'var(--danger)', borderRadius: 4, padding: '1px 5px', fontWeight: 700 }}>просрочено</span>}
        {lead.is_duplicate && <span style={{ fontSize: 11, background: 'var(--warning-soft)', color: '#b45309', borderRadius: 4, padding: '1px 5px' }}>дубль</span>}
        {lead.qualify_temperature && TEMP_BADGE[lead.qualify_temperature] && (
          <span style={{ fontSize: 11, borderRadius: 4, padding: '1px 5px', fontWeight: 600, background: TEMP_BADGE[lead.qualify_temperature].bg, color: TEMP_BADGE[lead.qualify_temperature].color }}>
            {TEMP_BADGE[lead.qualify_temperature].label}
          </span>
        )}
      </div>
      {lead.tags && lead.tags.length > 0 && (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
          {(lead.tags as string[]).slice(0, 3).map((t, i) => (
            <span key={i} style={{ fontSize: 10, background: 'rgba(2,189,182,0.12)', color: 'var(--primary)', borderRadius: 4, padding: '1px 5px' }}>{t}</span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Stage column ───────────────────────────────────────────────────────────────

function StageColumn({ stage, leads, onCardClick, onMoveClick, onAdd, overdueFilter, noTaskFilter, onToggleOverdue, onToggleNoTask, onArchiveLead, onDeleteLead, isAdmin }: {
  stage: Stage; leads: Lead[];
  onCardClick: (l: Lead) => void; onMoveClick: (l: Lead) => void;
  onAdd?: () => void;
  overdueFilter?: boolean; noTaskFilter?: boolean;
  onToggleOverdue?: () => void; onToggleNoTask?: () => void;
  onArchiveLead?: (l: Lead) => void; onDeleteLead?: (l: Lead) => void; isAdmin?: boolean;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: stage.id });
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  const budgetSum = leads.reduce((s, l) => s + (Number(l.budget) || 0), 0);
  const overdueCount = leads.filter(l => l.is_overdue).length;
  const noTaskCount  = leads.filter(l => !l.next_touch_at).length;

  return (
    <div
      ref={setNodeRef}
      style={{ minWidth: isMobile ? 'calc(100vw - 32px)' : 220, flex: '0 0 240px', display: 'flex', flexDirection: 'column', background: 'var(--col)', borderRadius: 'var(--r-lg)', transition: 'outline 0.15s', height: '100%', scrollSnapAlign: isMobile ? 'start' : undefined, outline: isOver ? '2px solid var(--primary)' : '2px solid transparent' }}
    >
      <StageArrowHeader name={stage.name} color={stage.color} count={leads.length} onAdd={onAdd} />
      {/* Budget sum + filter pills */}
      {(budgetSum > 0 || overdueCount > 0 || noTaskCount > 0) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 10px 4px', flexShrink: 0, flexWrap: 'wrap' }}>
          {budgetSum > 0 && (
            <span style={{ fontSize: 13, color: 'var(--text)', fontWeight: 800 }}>{budgetSum.toLocaleString('ru-RU')} ₸</span>
          )}
          {overdueCount > 0 && (
            <button onClick={onToggleOverdue} style={{ padding: '1px 7px', border: 'none', borderRadius: 10, fontSize: 10, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: overdueFilter ? 'var(--danger)' : 'var(--danger-soft)', color: overdueFilter ? 'var(--on-primary)' : 'var(--danger)' }}>
              🕐 {overdueCount}
            </button>
          )}
          {noTaskCount > 0 && (
            <button onClick={onToggleNoTask} style={{ padding: '1px 7px', border: 'none', borderRadius: 10, fontSize: 10, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: noTaskFilter ? 'var(--text-2)' : 'var(--surface-2)', color: noTaskFilter ? 'var(--on-primary)' : 'var(--text-3)' }}>
              ○ {noTaskCount}
            </button>
          )}
        </div>
      )}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px', minHeight: 60, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {leads.map(l => (
          <DraggableCard key={l.id} lead={l} onClick={() => onCardClick(l)} onMoveClick={() => onMoveClick(l)} onArchive={onArchiveLead ? () => onArchiveLead(l) : undefined} onDelete={onDeleteLead ? () => onDeleteLead(l) : undefined} isAdmin={isAdmin} />
        ))}
        {leads.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 12, textAlign: 'center', padding: '16px 0' }}>пусто</div>}
      </div>
    </div>
  );
}

// ── Mini drop zone (hidden terminal stages during drag) ────────────────────────

function MiniDropZone({ stage, leadCount }: { stage: Stage; leadCount: number }) {
  const { isOver, setNodeRef } = useDroppable({ id: stage.id });
  const isSuccess = stage.kind === 'success';
  const color = isSuccess ? 'var(--success)' : 'var(--danger)';
  return (
    <div ref={setNodeRef} style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      minWidth: 90, padding: '8px 14px', borderRadius: 10,
      border: `2px dashed ${isOver ? color : 'var(--border)'}`,
      background: isOver ? (isSuccess ? 'var(--success-soft)' : 'var(--danger-soft)') : 'transparent',
      transition: 'all 0.15s', cursor: 'copy', flexShrink: 0,
    }}>
      <span style={{ fontSize: 12, fontWeight: 700, color, whiteSpace: 'nowrap' }}>{stage.name}</span>
      {leadCount > 0 && <span style={{ fontSize: 10, color: 'var(--text-3)' }}>{leadCount}</span>}
    </div>
  );
}

function BottomDropZone({ stage }: { stage: Stage }) {
  const { isOver, setNodeRef } = useDroppable({ id: stage.id });
  const isSuccess = stage.kind === 'success';
  const color = isSuccess ? 'var(--success)' : 'var(--danger)';
  return (
    <div ref={setNodeRef} style={{
      flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: isOver ? (isSuccess ? 'rgba(22,163,74,0.18)' : 'rgba(220,38,38,0.18)') : (isSuccess ? 'rgba(22,163,74,0.07)' : 'rgba(220,38,38,0.07)'),
      borderLeft: isSuccess ? 'none' : '2px solid rgba(220,38,38,0.3)',
      transition: 'background 0.15s',
    }}>
      <span style={{ fontSize: 14, fontWeight: 700, color, letterSpacing: 0.3 }}>{isOver ? '✓ ' : ''}{stage.name}</span>
    </div>
  );
}

function BottomDropPanel({ stages }: { stages: Stage[] }) {
  return (
    <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, height: 72, display: 'flex', zIndex: 2000, boxShadow: '0 -4px 16px rgba(0,0,0,0.15)' }}>
      {stages.map(s => <BottomDropZone key={s.id} stage={s} />)}
    </div>
  );
}

// ── List mode table ────────────────────────────────────────────────────────────

function NotesCell({ lead, onSaved }: { lead: Lead; onSaved: (l: Lead) => void }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(lead.notes ?? '');
  const [saving, setSaving] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  function startEdit(e: React.MouseEvent) { e.stopPropagation(); setVal(lead.notes ?? ''); setEditing(true); setTimeout(() => taRef.current?.focus(), 0); }

  async function save() {
    if (val === (lead.notes ?? '')) { setEditing(false); return; }
    setSaving(true);
    const r = await fetch(`/kviz/api/crm/leads/${lead.id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes: val || null }) });
    setSaving(false);
    if (r.ok) { const d = await r.json(); onSaved(d as Lead); }
    setEditing(false);
  }

  if (editing) {
    return (
      <textarea ref={taRef} value={val} onChange={e => setVal(e.target.value)}
        onBlur={save}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === 'Escape') { setEditing(false); } }}
        onClick={e => e.stopPropagation()}
        style={{ width: '100%', minHeight: 48, padding: '4px 6px', border: '1.5px solid var(--primary)', borderRadius: 6, fontSize: 12, resize: 'vertical', fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box' }}
        disabled={saving}
      />
    );
  }

  const short = (lead.notes ?? '').split('\n').slice(0, 2).join(' ');
  const meta = lead.notes_updated_by ? `изм. ${fmtDate(lead.notes_updated_at)}, ${lead.notes_updated_by.split(' ')[0]}` : '';
  return (
    <div onClick={startEdit} title={lead.notes ?? ''} style={{ cursor: 'text', minHeight: 24 }}>
      {short ? <span style={{ fontSize: 12, color: 'var(--text)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{short}</span>
              : <span style={{ fontSize: 12, color: 'var(--text-3)' }}>+ заметка</span>}
      {meta && <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 2 }}>{meta}</div>}
    </div>
  );
}

function TouchCell({ lead, onSaved }: { lead: Lead; onSaved: (l: Lead) => void }) {
  const [editing, setEditing] = useState(false);
  const today = utc5Today();
  const val = lead.next_touch_at ?? '';

  function startEdit(e: React.MouseEvent) { e.stopPropagation(); setEditing(true); }

  async function patch(date: string | null) {
    setEditing(false);
    if (date === val) return;
    const r = await fetch(`/kviz/api/crm/leads/${lead.id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ next_touch_at: date }) });
    if (r.ok) { const d = await r.json(); onSaved(d as Lead); }
  }

  const isOverdue = val && val < today;
  const isToday = val === today;

  if (editing) {
    return (
      <div onClick={e => e.stopPropagation()} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 160 }}>
        <input type="date" defaultValue={val} autoFocus
          onBlur={e => patch(e.target.value || null)}
          onKeyDown={e => { if (e.key === 'Escape') setEditing(false); }}
          style={{ border: '1.5px solid var(--primary)', borderRadius: 6, padding: '3px 6px', fontSize: 12, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }} />
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {[['Сег.', today], ['Завтра', utc5Today(-1)], ['+3', utc5Today(-3)], ['+7', utc5Today(-7)]].map(([lbl, d]) => (
            <button key={lbl} type="button" onMouseDown={() => patch(d)}
              style={{ fontSize: 10, padding: '2px 5px', border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface)', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>{lbl}</button>
          ))}
          <button type="button" onMouseDown={() => patch(null)}
            style={{ fontSize: 10, padding: '2px 5px', border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface)', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--danger)' }}>✕</button>
        </div>
      </div>
    );
  }

  return (
    <div onClick={startEdit} style={{ cursor: 'pointer', fontSize: 12, fontWeight: isOverdue || isToday ? 700 : 400, color: isOverdue ? 'var(--danger)' : isToday ? 'var(--primary)' : 'var(--text-2)', whiteSpace: 'nowrap' }}>
      {val ? fmtDate(val) : <span style={{ color: 'var(--text-3)' }}>—</span>}
      {isOverdue && <span style={{ marginLeft: 4, fontSize: 10 }}>⚠</span>}
    </div>
  );
}

function LeadTable({ leads, stages, onRowClick, onMoveClick, onLeadUpdated }: {
  leads: Lead[]; stages: Stage[];
  onRowClick: (l: Lead) => void; onMoveClick: (l: Lead) => void;
  onLeadUpdated: (l: Lead) => void;
}) {
  const stageMap = new Map(stages.map(s => [s.id, s]));
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  const today = utc5Today();

  // Sort: overdue → today touch → new created
  const sorted = [...leads].sort((a, b) => {
    const aOver = a.next_touch_at && a.next_touch_at < today ? 0 : (a.next_touch_at === today ? 1 : (a.next_touch_at ? 2 : 3));
    const bOver = b.next_touch_at && b.next_touch_at < today ? 0 : (b.next_touch_at === today ? 1 : (b.next_touch_at ? 2 : 3));
    if (aOver !== bOver) return aOver - bOver;
    // within same group: newer created first
    return (b.fb_created_at ?? '').localeCompare(a.fb_created_at ?? '');
  });

  if (isMobile) {
    return (
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px' }}>
        {sorted.map(l => {
          const isOverdue = l.next_touch_at && l.next_touch_at < today;
          return (
            <div key={l.id} style={{ background: isOverdue ? 'var(--danger-soft)' : 'var(--surface)', borderRadius: 10, padding: '10px 12px', marginBottom: 8, border: '1px solid var(--border)', boxShadow: '0 1px 4px rgba(0,0,0,0.07)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ fontWeight: 600, fontSize: 13, cursor: 'pointer', color: 'var(--text)', display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => onRowClick(l)}>
                  {leadTitle(l)}
                  <span title={l.client_name ?? 'Не связан'} style={{ color: l.client_id ? 'var(--primary)' : '#9ca3af', lineHeight: 0 }}>
                    {l.client_id ? <UserCheck size={12} strokeWidth={1.75} /> : <UserX size={12} strokeWidth={1.75} />}
                  </span>
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{fmtDate(l.fb_created_at)}</span>
              </div>
              {l.phone && <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>{formatPhone(l.phone)}</div>}
              {l.stage_id && (() => { const s = stageMap.get(l.stage_id!); return s ? <span style={{ background: s.color ?? 'var(--surface-2)', borderRadius: 4, padding: '1px 7px', fontSize: 11, fontWeight: 600, color: '#fff', textShadow: '0 0 3px rgba(0,0,0,0.5)' }}>{s.name}</span> : null; })()}
              <div style={{ marginTop: 6, display: 'flex', gap: 8 }}>
                <TouchCell lead={l} onSaved={onLeadUpdated} />
              </div>
              {l.notes && <div style={{ marginTop: 4, fontSize: 12, color: 'var(--text-2)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{l.notes}</div>}
            </div>
          );
        })}
        {sorted.length === 0 && <div style={{ textAlign: 'center', color: 'var(--text-3)', padding: 32, fontSize: 14 }}>Нет заявок</div>}
      </div>
    );
  }

  const TH: React.CSSProperties = { textAlign: 'left', padding: '6px 10px', fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap', userSelect: 'none' };
  const TD: React.CSSProperties = { padding: '7px 10px', fontSize: 13, verticalAlign: 'top', borderBottom: '1px solid var(--border)' };

  return (
    <div style={{ flex: 1, overflowY: 'auto', overflowX: 'auto', padding: '12px 16px' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: "'Manrope',system-ui,sans-serif" }}>
        <thead style={{ position: 'sticky', top: 0, background: 'var(--surface-2)', zIndex: 1 }}>
          <tr>
            {[['fb_created_at','Создана'],['title','ФИО'],['stage_id','Этап'],['phone','Телефон'],['next_touch_at','Следующее касание'],['notes','Заметки']].map(([k, lbl]) => (
              <th key={k} style={TH}>{lbl}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map(l => {
            const stage = stageMap.get(l.stage_id ?? '');
            const isOverdue = l.next_touch_at && l.next_touch_at < today;
            return (
              <tr key={l.id} style={{ cursor: 'pointer', background: isOverdue ? 'var(--danger-soft)' : 'transparent' }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-2)')}
                onMouseLeave={e => (e.currentTarget.style.background = isOverdue ? 'var(--danger-soft)' : 'transparent')}
              >
                <td style={{ ...TD, whiteSpace: 'nowrap' }} onClick={() => onRowClick(l)}>{fmtDate(l.fb_created_at)}</td>
                <td style={TD} onClick={() => onRowClick(l)}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <b style={{ fontSize: 13 }}>{leadTitle(l)}</b>
                    <span title={l.client_name ?? 'Не связан'} style={{ color: l.client_id ? 'var(--primary)' : '#9ca3af', lineHeight: 0 }}>
                      {l.client_id ? <UserCheck size={12} strokeWidth={1.75} /> : <UserX size={12} strokeWidth={1.75} />}
                    </span>
                  </span>
                  {l.is_duplicate && <span style={{ marginLeft: 5, fontSize: 10, background: 'var(--warning-soft)', color: '#b45309', borderRadius: 4, padding: '1px 5px' }}>дубль</span>}
                </td>
                <td style={TD} onClick={() => onRowClick(l)}>
                  {stage && <span style={{ background: stage.color ?? 'var(--surface-2)', borderRadius: 4, padding: '2px 8px', fontSize: 12, fontWeight: 600, color: '#fff', textShadow: '0 0 3px rgba(0,0,0,0.5)', whiteSpace: 'nowrap' }}>{stage.name}</span>}
                </td>
                <td style={{ ...TD, whiteSpace: 'nowrap' }} onClick={() => onRowClick(l)}>{formatPhone(l.phone)}</td>
                <td style={{ ...TD, minWidth: 130 }}><TouchCell lead={l} onSaved={onLeadUpdated} /></td>
                <td style={{ ...TD, minWidth: 180, maxWidth: 300 }}><NotesCell lead={l} onSaved={onLeadUpdated} /></td>
              </tr>
            );
          })}
          {sorted.length === 0 && (
            <tr><td colSpan={6} style={{ textAlign: 'center', padding: 32, color: 'var(--text-3)', fontSize: 14 }}>Нет заявок</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ── Create lead modal ──────────────────────────────────────────────────────────

function CreateLeadModal({ funnels, onCreated, onClose }: { funnels: Funnel[]; onCreated: (lead: Lead) => void; onClose: () => void }) {
  const [name, setName]       = useState('');
  const [surname, setSurname] = useState('');
  const [phone, setPhone]     = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState('');
  const [dupId, setDupId]     = useState<string | null>(null);
  const [dupWarning, setDupWarning] = useState<{ leads: Lead[]; clients: { id: string; full_name: string }[] } | null>(null);
  const phoneCheckRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedClient, setSelectedClient] = useState<{ id: string; full_name: string } | null>(null);
  const [createClientAuto, setCreateClientAuto] = useState(false);
  const [showClientPicker, setShowClientPicker] = useState(false);

  function handlePhoneChange(val: string) {
    setPhone(val);
    setDupWarning(null);
    if (phoneCheckRef.current) clearTimeout(phoneCheckRef.current);
    const digits = val.replace(/\D/g, '');
    if (digits.length < 11) return;
    phoneCheckRef.current = setTimeout(() => {
      fetch(`/kviz/api/crm/leads/check-phone?phone=${encodeURIComponent(val)}`, { credentials: 'include' })
        .then(r => r.json())
        .then((d: { leads: Lead[]; clients: { id: string; full_name: string }[] }) => {
          if ((d.leads?.length || 0) + (d.clients?.length || 0) > 0) setDupWarning(d);
        })
        .catch(() => {});
    }, 400);
  }

  async function submit(force?: boolean) {
    setError(''); setDupId(null);
    if (!name.trim()) { setError('Укажите имя'); return; }
    if (!phone.trim()) { setError('Укажите телефон'); return; }
    setLoading(true);
    const { ok, status, data } = await api('POST', '/kviz/api/crm/leads', { name: name.trim(), surname: surname.trim() || undefined, phone: phone.trim(), ...(force ? { force: true } : {}) });
    if (ok) {
      let lead = data as Lead;
      if (selectedClient) {
        const r = await api('POST', `/kviz/api/crm/leads/${lead.id}/link-client`, { client_id: selectedClient.id });
        if (r.ok) lead = { ...lead, ...(r.data as Lead) };
      } else if (createClientAuto) {
        const r = await api('POST', `/kviz/api/crm/leads/${lead.id}/create-client`, {
          full_name: [name.trim(), surname.trim()].filter(Boolean).join(' '),
          phone: phone.trim() || undefined,
        });
        if (r.ok) lead = { ...lead, ...(r.data as Lead) };
      }
      setLoading(false);
      onCreated(lead);
      return;
    }
    setLoading(false);
    if (status === 409 && (data as Record<string, unknown>).error === 'duplicate') {
      setDupId((data as Record<string, unknown>).lead_id as string);
      setError('Уже есть заявка с таким телефоном.');
      return;
    }
    if (status === 422 && (data as Record<string, unknown>).error === 'funnel_not_found') {
      setError('Не найдена активная воронка «Новые заявки»'); return;
    }
    setError((data as Record<string, unknown>).error as string || 'Ошибка');
  }

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  const allStages = funnels.flatMap(f => f.stages);

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center' }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{ background: 'var(--surface)', borderRadius: isMobile ? '16px 16px 0 0' : 14, padding: '24px 20px 20px', width: isMobile ? '100%' : 380, maxWidth: 'calc(100vw - 32px)', boxSizing: 'border-box' }}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 16, color: 'var(--text)' }}>Новая заявка</div>
        <div style={{ marginBottom: 10 }}>
          <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Имя *</label>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Имя" style={{ width: '100%', padding: '8px 10px', marginTop: 4, border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)' }} />
        </div>
        <div style={{ marginBottom: 10 }}>
          <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Фамилия</label>
          <input value={surname} onChange={e => setSurname(e.target.value)} placeholder="Фамилия" style={{ width: '100%', padding: '8px 10px', marginTop: 4, border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)' }} />
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Телефон *</label>
          <input value={phone} onChange={e => handlePhoneChange(e.target.value)} placeholder="+7..." type="tel" style={{ width: '100%', padding: '8px 10px', marginTop: 4, border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)' }} />
        </div>
        {/* Client block */}
        <div style={{ marginBottom: 12 }}>
          {selectedClient ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', background: 'var(--surface-2)', borderRadius: 8, border: '1px solid var(--border)' }}>
              <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{selectedClient.full_name}</span>
              <button type="button" onClick={() => setSelectedClient(null)} style={{ background: 'none', border: 'none', color: 'var(--text-3)', cursor: 'pointer', fontSize: 14, padding: 0 }}>✕</button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" onClick={() => setShowClientPicker(true)}
                style={{ padding: '7px 12px', background: 'none', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' }}>
                Привязать карточку клиента
              </button>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, color: 'var(--text-2)', cursor: 'pointer' }}>
                <input type="checkbox" checked={createClientAuto} onChange={e => setCreateClientAuto(e.target.checked)} />
                Создать карточку
              </label>
            </div>
          )}
          {createClientAuto && !selectedClient && (
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-2)' }}>Карточка клиента будет создана автоматически</div>
          )}
        </div>

        {showClientPicker && (
          <ClientPickerModal
            initialPhone={phone}
            onSelect={c => { setSelectedClient(c); setCreateClientAuto(false); setShowClientPicker(false); }}
            onClose={() => setShowClientPicker(false)}
          />
        )}

        {dupWarning && ((dupWarning.leads?.length ?? 0) + (dupWarning.clients?.length ?? 0) > 0) && (
          <div style={{ background: 'rgba(245,158,11,0.1)', border: '1px solid #f59e0b', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10, color: '#92400e' }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>Найдены совпадения по телефону:</div>
            {dupWarning.leads.map(l => {
              const st = allStages.find(s => s.id === l.stage_id);
              return (
                <div key={l.id} style={{ marginBottom: 3 }}>
                  Заявка: «{leadTitle(l)}»{st ? ` — этап «${st.name}»` : ''}{l.fitbase_manager_name ? ` (${l.fitbase_manager_name.split(' ')[0]})` : ''}
                  {' · '}
                  <button type="button" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent('crm-open-lead', { detail: l.id })); }}
                    style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 13, padding: 0, textDecoration: 'underline', fontFamily: 'inherit' }}>Открыть</button>
                </div>
              );
            })}
            {dupWarning.clients.map(c => (
              <div key={c.id} style={{ marginBottom: 3 }}>Клиент CRM: «{c.full_name}»</div>
            ))}
          </div>
        )}
        {error && (
          <div style={{ background: 'var(--danger-soft)', color: 'var(--danger)', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10 }}>
            {error}
            {dupId && (
              <>
                {' '}
                <button type="button" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent('crm-open-lead', { detail: dupId })); }} style={{ background: 'none', border: 'none', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, padding: 0, textDecoration: 'underline' }}>Открыть</button>
                {' · '}
                <button type="button" onClick={() => submit(true)} style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 13, padding: 0, textDecoration: 'underline' }}>Создать всё равно</button>
              </>
            )}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} style={{ padding: '8px 16px', border: '1.5px solid var(--border)', borderRadius: 8, background: 'transparent', color: 'var(--text)', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Отмена</button>
          <button type="button" onClick={() => submit()} disabled={loading} style={{ padding: '8px 18px', border: 'none', borderRadius: 8, background: 'var(--primary)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: loading ? 'default' : 'pointer', fontFamily: 'inherit' }}>
            {loading ? 'Создание...' : 'Создать'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function FunnelPage() {
  const role = useRole();
  const isAdmin = role === 'admin';
  const canFunnelLost = usePerm('funnel.lost', 'view');
  const { display_name: userName } = useContext(PermContext);
  const userRef = useRef(userName);
  userRef.current = userName;

  const [funnels, setFunnels]           = useState<Funnel[]>([]);
  const [showStageHelper, setShowStageHelper] = useState(true);
  const [selFunnelId, setSelFunnelId]   = useState<string>('');
  const [leads, setLeads]               = useState<Lead[]>([]);
  const [lostReasons, setLostReasons]   = useState<LostReason[]>([]);
  const [appUsers, setAppUsers]         = useState<AppUser[]>([]);
  const [adSources, setAdSources]       = useState<AdSource[]>([]);
  const [allTags, setAllTags]           = useState<LeadTag[]>([]);

  // ── Cached reference data ────────────────────────────────────────────────────
  const { data: funnelsData,  refreshing: refRefreshing } = useCachedApi<Funnel[]>(userName, 'funnels',         '/kviz/api/crm/funnels');
  const { data: lostRData }                                = useCachedApi<LostReason[]>(userName, 'lost-reasons',  '/kviz/api/crm/lost-reasons');
  const { data: appUsersData }                             = useCachedApi<AppUser[]>(userName, 'app-users',       '/kviz/api/crm/app-users');
  const { data: adSrcData }                                = useCachedApi<AdSource[]>(userName, 'ad-sources',     '/kviz/api/crm/ad-sources');
  const { data: tagsData }                                 = useCachedApi<LeadTag[]>(userName, 'lead-tags',       '/kviz/api/crm/lead-tags');
  const { data: funnelCfg }                                = useCachedApi<Record<string,unknown>>(userName, 'funnel-settings', '/kviz/api/crm/settings/funnels');

  const freshLeadsRef = useRef(false); // prevents stale dcGet from overwriting fresh fetch result
  const funnelInitRef = useRef(false);
  useEffect(() => {
    if (!funnelsData) return;
    const active = (funnelsData as Funnel[]).filter(f => f.is_active);
    setFunnels(active);
    if (!funnelInitRef.current) {
      funnelInitRef.current = true;
      const urlFid = urlFunnelId.current;
      const saved  = sessionStorage.getItem('crm-funnel-id');
      const prefer = urlFid && active.find(f => f.id === urlFid) ? urlFid : saved;
      const first  = active[0]?.id ?? '';
      setSelFunnelId(prefer && active.find(f => f.id === prefer) ? prefer : first);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [funnelsData]);
  useEffect(() => { if (lostRData)    setLostReasons(lostRData);    }, [lostRData]);
  useEffect(() => { if (appUsersData) setAppUsers(appUsersData);     }, [appUsersData]);
  useEffect(() => { if (adSrcData)    setAdSources(adSrcData);       }, [adSrcData]);
  useEffect(() => { if (tagsData)     setAllTags(tagsData);           }, [tagsData]);
  useEffect(() => { if (funnelCfg)    setShowStageHelper(Boolean(funnelCfg.show_stage_helper)); }, [funnelCfg]);
  const [search, setSearch]             = useState('');
  const [dSearch, setDSearch]           = useState(''); // debounced search
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading]           = useState(false);
  const [dragging, setDragging]         = useState<Lead | null>(null);
  const [openLead, setOpenLead]         = useState<Lead | null>(null);
  useOpenEntity((kind, id) => { if (kind === 'lead') setOpenLead({ id } as Lead); });
  const [pendingMove, setPendingMove]   = useState<{ lead: Lead; stage: Stage } | null>(null);
  const [showCreate, setShowCreate]     = useState(false);
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [viewMode, setViewMode]         = useState<'board' | 'list'>(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('crm-funnel-view') : null;
    return (saved === 'list' || saved === 'board') ? saved as 'board' | 'list' : (typeof window !== 'undefined' && window.innerWidth <= 640 ? 'list' : 'board');
  });
  // Mobile move: pick stage first, then open StagePopup
  const [mobileMoveLead, setMobileMoveLead] = useState<Lead | null>(null);
  // Terminal stages (success/fail) hidden by default; persisted in localStorage
  const [showKinds, setShowKinds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('crm-funnel-show-kinds');
      return new Set(saved ? (JSON.parse(saved) as string[]) : []);
    } catch { return new Set(); }
  });
  function toggleKind(kind: string) {
    setShowKinds(prev => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind); else next.add(kind);
      try { localStorage.setItem('crm-funnel-show-kinds', JSON.stringify([...next])); } catch {}
      return next;
    });
  }

  // Board filters (persisted in localStorage)
  const [fManager,  setFManager]  = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-filter-manager')  ?? '' : ''));
  const [fAdSource, setFAdSource] = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-filter-adsource') ?? '' : ''));
  const [fTag,      setFTag]      = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-filter-tag')      ?? '' : ''));
  const [fDateFrom, setFDateFrom] = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-filter-from')     ?? '' : ''));
  const [fDateTo,   setFDateTo]   = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-filter-to')       ?? '' : ''));
  const [fDatePreset, setFDatePreset] = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-filter-preset') ?? '' : ''));
  const [fOnlyDuplicates, setFOnlyDuplicates] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // List-mode filters (separate state + localStorage keys)
  const lToday = utc5Today();
  const [lPreset,   setLPreset]   = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-list-preset')   ?? 'today' : 'today'));
  const [lFrom,     setLFrom]     = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-list-from')     ?? lToday  : lToday));
  const [lTo,       setLTo]       = useState(() => (typeof window !== 'undefined' ? localStorage.getItem('crm-list-to')       ?? lToday  : lToday));
  const [lOverdue,  setLOverdue]  = useState(() => { try { return localStorage.getItem('crm-list-overdue') !== '0'; } catch { return true; } });

  const autoRefreshRef  = useRef<ReturnType<typeof setInterval> | null>(null);
  const searchDebRef    = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortCtrl       = useRef<AbortController | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 150, tolerance: 5 } }),
  );

  const activeFilterCount = [fManager, fAdSource, fTag, fDateFrom, fDateTo, fOnlyDuplicates ? '1' : ''].filter(Boolean).length;

  const listFilterLabel = (() => {
    const parts: string[] = [];
    if (lPreset === 'today')     parts.push('Сегодня');
    else if (lPreset === 'yesterday') parts.push('Вчера');
    else if (lPreset === 'tomorrow')  parts.push('Завтра');
    else if (lPreset === 'custom')    parts.push(`${lFrom}–${lTo}`);
    if (lOverdue) parts.push('просроченные');
    if (fOnlyDuplicates) parts.push('только дубли');
    return parts.length ? parts.join(' и ') : 'Все заявки';
  })();

  // Persist filter changes (board)
  useEffect(() => { localStorage.setItem('crm-filter-manager',  fManager);  }, [fManager]);
  useEffect(() => { localStorage.setItem('crm-filter-adsource', fAdSource); }, [fAdSource]);
  useEffect(() => { localStorage.setItem('crm-filter-tag',      fTag);      }, [fTag]);
  useEffect(() => { localStorage.setItem('crm-filter-from',     fDateFrom); }, [fDateFrom]);
  useEffect(() => { localStorage.setItem('crm-filter-to',       fDateTo);   }, [fDateTo]);
  useEffect(() => { localStorage.setItem('crm-filter-preset',   fDatePreset); }, [fDatePreset]);
  useEffect(() => { localStorage.setItem('crm-funnel-view',     viewMode);  }, [viewMode]);
  // Persist list-mode filters
  useEffect(() => { localStorage.setItem('crm-list-preset',  lPreset);  }, [lPreset]);
  useEffect(() => { localStorage.setItem('crm-list-from',    lFrom);    }, [lFrom]);
  useEffect(() => { localStorage.setItem('crm-list-to',      lTo);      }, [lTo]);
  useEffect(() => { localStorage.setItem('crm-list-overdue', lOverdue ? '1' : '0'); }, [lOverdue]);

  // URL params for direct navigation from schedule (e.g. openClientLead)
  const urlFunnelId = useRef(new URLSearchParams(window.location.search).get('funnel_id') ?? '');
  const urlLeadId   = useRef(new URLSearchParams(window.location.search).get('lead_id')   ?? '');

  // Open lead from duplicate link or from URL param
  useEffect(() => {
    const handleOpenLead = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      setOpenLead({ id } as Lead);
    };
    window.addEventListener('crm-open-lead', handleOpenLead);
    return () => window.removeEventListener('crm-open-lead', handleOpenLead);
  }, []);

  // Open lead from URL param once funnel is selected
  useEffect(() => {
    const lid = urlLeadId.current;
    if (!lid || !selFunnelId) return;
    urlLeadId.current = ''; // consume once
    setOpenLead({ id: lid } as Lead);
    // Clean URL params without navigation
    const url = new URL(window.location.href);
    url.searchParams.delete('funnel_id');
    url.searchParams.delete('lead_id');
    window.history.replaceState(null, '', url.toString());
  }, [selFunnelId]);

  const loadLeads = useCallback(() => {
    if (!selFunnelId) return;
    setLoading(true);
    if (abortCtrl.current) abortCtrl.current.abort();
    abortCtrl.current = new AbortController();
    setLoadError(null);
    const params = new URLSearchParams({ funnel_id: selFunnelId });
    if (fOnlyDuplicates) params.set('only_duplicates', '1');
    if (viewMode === 'list') {
      // List-mode: use touch-period filters
      if (lFrom)    params.set('touch_from', lFrom);
      if (lTo)      params.set('touch_to',   lTo);
      if (lOverdue) params.set('include_overdue', '1');
      if (dSearch)  params.set('search', dSearch);
    } else {
      // Board-mode: use classic filters
      const noFilters = !dSearch && !showArchived && !fManager && !fAdSource && !fTag && !fDateFrom && !fDateTo && !fOnlyDuplicates;
      if (dSearch)    params.set('search',          dSearch);
      if (showArchived) params.set('is_archived',   '1');
      if (fManager)   params.set('manager_user_id', fManager);
      if (fAdSource)  params.set('ad_source_id',    fAdSource);
      if (fTag)       params.set('tag',             fTag);
      if (fDateFrom)  params.set('created_from',    fDateFrom);
      if (fDateTo)    params.set('created_to',      fDateTo);
      // Show stale cached leads immediately (unfiltered board view only)
      if (noFilters) {
        freshLeadsRef.current = false;
        const cacheKey = `${userRef.current}:leads:${selFunnelId}`;
        dcGet<Lead[]>(cacheKey).then(hit => {
          if (hit && !freshLeadsRef.current) setLeads(hit.data);
        }).catch(() => {});
        // Remove legacy localStorage entry
        try { localStorage.removeItem(`cca:${userRef.current}:leads:${selFunnelId}`); } catch {}
      }
      // Cache only when no filters (board mode)
      const noFiltersRef = noFilters;
      const funnelIdForCache = selFunnelId;
      fetch(`/kviz/api/crm/leads?${params}`, { credentials: 'include', signal: abortCtrl.current.signal })
        .then(r => { if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); } return r.json(); })
        .then(data => {
          if (Array.isArray(data)) {
            freshLeadsRef.current = true;
            setLeads(data as Lead[]);
            if (noFiltersRef) {
              void dcSet(`${userRef.current}:leads:${funnelIdForCache}`, data);
            }
          }
          setLoading(false);
        })
        .catch(e => { if ((e as Error).name !== 'AbortError') { setLoading(false); setLoadError((e as Error).message || 'Ошибка загрузки'); } });
      return;
    }
    fetch(`/kviz/api/crm/leads?${params}`, { credentials: 'include', signal: abortCtrl.current.signal })
      .then(r => { if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); } return r.json(); })
      .then(data => { if (Array.isArray(data)) setLeads(data as Lead[]); setLoading(false); })
      .catch(e => { if ((e as Error).name !== 'AbortError') { setLoading(false); setLoadError((e as Error).message || 'Ошибка загрузки'); } });
  }, [selFunnelId, dSearch, showArchived, fManager, fAdSource, fTag, fDateFrom, fDateTo, viewMode, lFrom, lTo, lOverdue, fOnlyDuplicates]);

  useEffect(() => { loadLeads(); }, [loadLeads]);

  // SSE realtime refresh; 5-min fallback poll when no popup/drag
  const liveLoadLeads = useCallback(() => {
    if (!pendingMove && !dragging && !openLead && !showCreate && !mobileMoveLead && !document.hidden) loadLeads();
  }, [pendingMove, dragging, openLead, showCreate, mobileMoveLead, loadLeads]);
  useLive(['leads', 'funnels', 'lead_tasks'], liveLoadLeads);

  useEffect(() => {
    if (pendingMove || dragging || openLead || showCreate || mobileMoveLead) {
      if (autoRefreshRef.current) { clearInterval(autoRefreshRef.current); autoRefreshRef.current = null; }
      return;
    }
    autoRefreshRef.current = setInterval(() => {
      if (!document.hidden) loadLeads();
    }, 5 * 60_000);
    return () => { if (autoRefreshRef.current) { clearInterval(autoRefreshRef.current); autoRefreshRef.current = null; } };
  }, [pendingMove, dragging, openLead, showCreate, mobileMoveLead, loadLeads]);

  function handleSearchChange(val: string) {
    setSearch(val);
    if (searchDebRef.current) clearTimeout(searchDebRef.current);
    if (val.length === 0 || val.length >= 2) {
      searchDebRef.current = setTimeout(() => setDSearch(val), 300);
    }
  }

  function applyDatePreset(preset: string) {
    setFDatePreset(preset);
    if (preset === 'today')     { setFDateFrom(utc5Today());    setFDateTo(utc5Today()); }
    else if (preset === 'yesterday') { setFDateFrom(utc5Today(1)); setFDateTo(utc5Today(1)); }
    else if (preset === '7d')   { setFDateFrom(utc5Today(7));   setFDateTo(''); }
    else if (preset === '30d')  { setFDateFrom(utc5Today(30));  setFDateTo(''); }
    else if (preset === '')     { setFDateFrom('');              setFDateTo(''); }
    // 'custom' — keep existing inputs
  }

  function resetFilters() {
    setFManager(''); setFAdSource(''); setFTag('');
    setFDateFrom(''); setFDateTo(''); setFDatePreset('');
    setFOnlyDuplicates(false);
  }

  function showAll() {
    resetFilters();
    setDSearch('');
    setLPreset('');
    setLOverdue(false);
  }

  function applyListPreset(preset: string) {
    setLPreset(preset);
    const t = utc5Today();
    if (preset === 'today')     { setLFrom(t);            setLTo(t); }
    else if (preset === 'yesterday') { const y = utc5Today(1); setLFrom(y); setLTo(y); }
    else if (preset === 'tomorrow')  { const tm = utc5Today(-1); setLFrom(tm); setLTo(tm); }
    else if (preset === '')     { setLFrom(''); setLTo(''); }
  }

  function selectFunnel(id: string) {
    setSelFunnelId(id);
    try { sessionStorage.setItem('crm-funnel-id', id); } catch {}
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) { setDragging(null); return; }
    const lead = leads.find(l => l.id === active.id);
    if (!lead) { setDragging(null); return; }
    const targetStageId = over.id as string;
    if (lead.stage_id === targetStageId) { setDragging(null); return; }
    const funnel = funnels.find(f => f.id === selFunnelId);
    const targetStage = funnel?.stages.find(s => s.id === targetStageId);
    if (!targetStage) { setDragging(null); return; }
    setDragging(null);
    setPendingMove({ lead, stage: targetStage });
  }

  function handleDragStart(event: DragStartEvent) {
    const lead = leads.find(l => l.id === event.active.id);
    setDragging(lead ?? null);
  }

  async function confirmMove(params: { comment?: string; lost_reason_id?: string; answers?: unknown[] }) {
    if (!pendingMove) return;
    const { lead, stage } = pendingMove;
    setPendingMove(null);
    setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, stage_id: stage.id } : l));
    const body: Record<string, unknown> = { stage_id: stage.id };
    if (params.comment)        body.comment        = params.comment;
    if (params.lost_reason_id) body.lost_reason_id = params.lost_reason_id;
    if (params.answers?.length) body.answers       = params.answers;
    const { ok } = await api('POST', `/kviz/api/crm/leads/${lead.id}/move`, body);
    if (!ok) setLeads(prev => prev.map(l => l.id === lead.id ? { ...l, stage_id: lead.stage_id } : l));
    else loadLeads(); // refresh to pick up auto-moves
  }

  async function archiveLead(lead: Lead) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/leads/${lead.id}`, { is_archived: true });
    if (ok) setLeads(prev => prev.filter(l => l.id !== lead.id));
    else toast.error((data as { error?: string })?.error || 'Ошибка');
  }

  async function deleteLead(lead: Lead) {
    const { ok, data } = await api('DELETE', `/kviz/api/crm/leads/${lead.id}`);
    if (ok) setLeads(prev => prev.filter(l => l.id !== lead.id));
    else toast.error((data as { error?: string })?.error || 'Ошибка');
  }

  const funnel = funnels.find(f => f.id === selFunnelId);
  const stages = (funnel?.stages ?? [])
    .filter(s => !s.is_archived)
    .sort((a, b) => {
      const rank = (s: Stage) => s.kind === 'inbox' ? -2 : s.kind === 'fail' ? 2 : s.kind === 'success' ? 1 : 0;
      const dr = rank(a) - rank(b);
      return dr !== 0 ? dr : a.sort - b.sort;
    });
  const terminalStages  = stages.filter(s => s.kind === 'success' || (s.kind === 'fail' && canFunnelLost));
  const boardStages     = stages.filter(s => s.kind !== 'success' && s.kind !== 'fail' || showKinds.has(s.kind));
  const hiddenTerminal  = terminalStages.filter(s => !showKinds.has(s.kind));

  // Per-column filter pills (overdue / no-task)
  const [colOverdueFilter, setColOverdueFilter] = useState<Record<string, boolean>>({});
  const [colNoTaskFilter,  setColNoTaskFilter]  = useState<Record<string, boolean>>({});

  function getStageLeads(stageId: string) {
    let result = leads.filter(l => l.stage_id === stageId);
    if (colOverdueFilter[stageId]) result = result.filter(l => l.is_overdue);
    if (colNoTaskFilter[stageId])  result = result.filter(l => !l.next_touch_at);
    return result;
  }

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--surface-2)', overflow: 'hidden', position: 'relative' }}>
      {refRefreshing && <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 2, background: 'var(--primary)', zIndex: 1000 }} />}
      {/* Header */}
      <div style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        <select
          value={selFunnelId} onChange={e => selectFunnel(e.target.value)}
          style={{ padding: '7px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', fontWeight: 600, color: 'var(--text)', background: 'var(--surface)', cursor: 'pointer', outline: 'none' }}
        >
          {funnels.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <input
          type="text" placeholder="Поиск..." value={search}
          onChange={e => handleSearchChange(e.target.value)}
          style={{ flex: 1, minWidth: 120, padding: '7px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', background: 'var(--surface)', color: 'var(--text)' }}
        />
        {/* View toggle */}
        <div style={{ display: 'flex', border: '1.5px solid var(--input-border)', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
          {(['board', 'list'] as const).map(m => (
            <button key={m} onClick={() => setViewMode(m)}
              style={{ padding: '5px 10px', border: 'none', background: viewMode === m ? 'var(--primary)' : 'var(--surface)', color: viewMode === m ? '#fff' : 'var(--text-2)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600 }}>
              {m === 'board' ? '⊞' : '☰'}
            </button>
          ))}
        </div>
        {/* Terminal stage visibility chips */}
        {!isMobile && terminalStages.map(s => {
          const active = showKinds.has(s.kind);
          const col = s.kind === 'success' ? 'var(--success)' : 'var(--danger)';
          return (
            <button key={s.id} onClick={() => toggleKind(s.kind)}
              style={{ padding: '5px 10px', border: `1.5px solid ${col}`, borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0, background: active ? col : 'var(--surface)', color: active ? '#fff' : col }}>
              {s.name}
            </button>
          );
        })}
        {/* Filters button */}
        <button
          onClick={() => setShowFilterPanel(v => !v)}
          style={{ padding: '7px 14px', background: activeFilterCount > 0 ? 'var(--primary)' : 'var(--surface)', color: activeFilterCount > 0 ? '#fff' : 'var(--text-2)', border: '1.5px solid ' + (activeFilterCount > 0 ? 'var(--primary)' : 'var(--input-border)'), borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}
        >
          Фильтры{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, color: 'var(--text-2)', cursor: 'pointer', flexShrink: 0 }}>
          <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
          Архив
        </label>
        <button
          onClick={() => setShowCreate(true)}
          style={{ padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}
        >
          + Заявка
        </button>
        {loading && <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Загрузка...</span>}
        <span style={{ fontSize: 12, color: 'var(--text-3)', flexShrink: 0 }}>{leads.length} заявок</span>
      </div>

      {/* Filter panel */}
      {showFilterPanel && (
        <div style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', padding: '10px 16px', display: 'flex', flexWrap: 'wrap', gap: 10, flexShrink: 0 }}>
          <select value={fManager} onChange={e => setFManager(e.target.value)}
            style={{ padding: '5px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }}>
            <option value="">Все менеджеры</option>
            {appUsers.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
          </select>
          <select value={fAdSource} onChange={e => setFAdSource(e.target.value)}
            style={{ padding: '5px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }}>
            <option value="">Все источники</option>
            {adSources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={fTag} onChange={e => setFTag(e.target.value)}
            style={{ padding: '5px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }}>
            <option value="">Все теги</option>
            {allTags.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
          </select>
          <select value={fDatePreset} onChange={e => applyDatePreset(e.target.value)}
            style={{ padding: '5px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }}>
            <option value="">Любая дата</option>
            <option value="today">Сегодня</option>
            <option value="yesterday">Вчера</option>
            <option value="7d">7 дней</option>
            <option value="30d">30 дней</option>
            <option value="custom">Свой период</option>
          </select>
          {fDatePreset === 'custom' && (
            <>
              <input type="date" value={fDateFrom} onChange={e => setFDateFrom(e.target.value)}
                style={{ padding: '5px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }} />
              <input type="date" value={fDateTo} onChange={e => setFDateTo(e.target.value)}
                style={{ padding: '5px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }} />
            </>
          )}
          <Tip id="funnel.only_duplicates">
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, color: fOnlyDuplicates ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontWeight: fOnlyDuplicates ? 700 : 400 }}>
              <input type="checkbox" checked={fOnlyDuplicates} onChange={e => setFOnlyDuplicates(e.target.checked)} />
              Только дубли
            </label>
          </Tip>
          {activeFilterCount > 0 && (
            <button onClick={resetFilters}
              style={{ padding: '5px 12px', border: '1.5px solid var(--border)', borderRadius: 7, background: 'transparent', color: 'var(--danger)', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
              Сбросить
            </button>
          )}
        </div>
      )}

      {/* Stage names strip for mobile board scroll */}
      {viewMode === 'board' && isMobile && boardStages.length > 1 && (
        <div style={{ display: 'flex', overflowX: 'auto', gap: 6, padding: '6px 12px', flexShrink: 0, background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
          {boardStages.map(s => (
            <button key={s.id} onClick={() => {
              document.getElementById('stage-' + s.id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
            }} style={{ flexShrink: 0, padding: '3px 10px', border: 'none', borderRadius: 10, background: s.color ?? 'var(--surface-2)', color: '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
              {s.name}
            </button>
          ))}
        </div>
      )}

      {/* Load error banner */}
      {loadError && (
        <div style={{ padding: '10px 16px', background: 'var(--danger-soft)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <span style={{ color: 'var(--danger)', fontSize: 13 }}>Ошибка загрузки: {loadError}</span>
          <button onClick={loadLeads} style={{ padding: '4px 12px', border: '1.5px solid var(--danger)', borderRadius: 6, background: 'transparent', color: 'var(--danger)', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Повторить</button>
        </div>
      )}

      {/* Board */}
      {viewMode === 'board' ? (
        <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
          <div style={{ flex: 1, overflowX: 'auto', overflowY: 'hidden', display: 'flex', gap: 10, padding: '12px 16px', alignItems: 'stretch', scrollSnapType: isMobile ? 'x mandatory' : undefined }}>
            {boardStages.map(stage => (
              <div key={stage.id} id={'stage-' + stage.id} style={{ display: 'flex', flex: '0 0 auto' }}>
                <StageColumn
                  stage={stage}
                  leads={getStageLeads(stage.id)}
                  onCardClick={l => setOpenLead(l)}
                  onMoveClick={l => setMobileMoveLead(l)}
                  onAdd={() => setShowCreate(true)}
                  overdueFilter={!!colOverdueFilter[stage.id]}
                  noTaskFilter={!!colNoTaskFilter[stage.id]}
                  onToggleOverdue={() => setColOverdueFilter(prev => ({ ...prev, [stage.id]: !prev[stage.id] }))}
                  onToggleNoTask={() => setColNoTaskFilter(prev => ({ ...prev, [stage.id]: !prev[stage.id] }))}
                  onArchiveLead={archiveLead}
                  onDeleteLead={deleteLead}
                  isAdmin={isAdmin}
                />
              </div>
            ))}
            {boardStages.length === 0 && !loading && (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 14 }}>
                {funnel ? 'Нет этапов в этой воронке' : 'Выберите воронку'}
              </div>
            )}
            {/* Full-width bottom drop panel for terminal stages during drag */}
            {dragging && hiddenTerminal.length > 0 && (
              <BottomDropPanel stages={hiddenTerminal} />
            )}
          </div>
          <DragOverlay>
            {dragging ? <LeadCard lead={dragging} onClick={() => {}} /> : null}
          </DragOverlay>
        </DndContext>
      ) : (
        <>
          {/* List-mode filter bar */}
          <div style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', padding: '8px 16px', display: 'flex', flexWrap: 'wrap', gap: 8, flexShrink: 0, alignItems: 'center' }}>
            {[['today','Сегодня'],['yesterday','Вчера'],['tomorrow','Завтра'],['','Любой период']].map(([v,lbl]) => (
              <button key={v} onClick={() => applyListPreset(v)}
                style={{ padding: '4px 10px', border: '1.5px solid ' + (lPreset === v ? 'var(--primary)' : 'var(--input-border)'), borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: lPreset === v ? 'var(--primary)' : 'var(--surface)', color: lPreset === v ? '#fff' : 'var(--text-2)' }}>
                {lbl}
              </button>
            ))}
            <button onClick={() => setLPreset('custom')}
              style={{ padding: '4px 10px', border: '1.5px solid ' + (lPreset === 'custom' ? 'var(--primary)' : 'var(--input-border)'), borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: lPreset === 'custom' ? 'var(--primary)' : 'var(--surface)', color: lPreset === 'custom' ? '#fff' : 'var(--text-2)' }}>
              Свой
            </button>
            {lPreset === 'custom' && (
              <>
                <input type="date" value={lFrom} onChange={e => setLFrom(e.target.value)} style={{ padding: '4px 8px', border: '1.5px solid var(--input-border)', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }} />
                <input type="date" value={lTo}   onChange={e => setLTo(e.target.value)}   style={{ padding: '4px 8px', border: '1.5px solid var(--input-border)', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)' }} />
              </>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-2)', cursor: 'pointer', marginLeft: 4 }}>
              <input type="checkbox" checked={lOverdue} onChange={e => setLOverdue(e.target.checked)} /> + просроченные
            </label>
            <Tip id="funnel.only_duplicates">
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: fOnlyDuplicates ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', marginLeft: 4, fontWeight: fOnlyDuplicates ? 700 : 400 }}>
                <input type="checkbox" checked={fOnlyDuplicates} onChange={e => setFOnlyDuplicates(e.target.checked)} />
                Только дубли
              </label>
            </Tip>
            <span style={{ fontSize: 12, color: 'var(--text-2)', marginLeft: 4, fontWeight: 500 }}>{listFilterLabel}</span>
            <Tip id="funnel.show_all">
              <button onClick={showAll}
                style={{ padding: '3px 10px', border: '1.5px solid var(--input-border)', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text-2)', marginLeft: 4 }}>
                Показать все
              </button>
            </Tip>
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-3)' }}>{leads.length} заявок</span>
          </div>
          <LeadTable
            leads={leads}
            stages={stages}
            onRowClick={l => setOpenLead(l)}
            onMoveClick={l => setMobileMoveLead(l)}
            onLeadUpdated={updated => setLeads(prev => prev.map(l => l.id === (updated as Lead).id ? { ...l, ...(updated as Lead) } : l))}
          />
        </>
      )}

      {/* Mobile stage picker */}
      {mobileMoveLead && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1050, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }} onClick={e => e.target === e.currentTarget && setMobileMoveLead(null)}>
          <div style={{ background: 'var(--surface)', borderRadius: '16px 16px 0 0', width: '100%', maxHeight: '70vh', overflowY: 'auto', padding: '20px 16px 24px' }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14, color: 'var(--text)' }}>Выберите этап</div>
            {stages.map(s => (
              <button key={s.id} onClick={() => {
                const lead = mobileMoveLead;
                setMobileMoveLead(null);
                setPendingMove({ lead, stage: s });
              }} style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '11px 12px', marginBottom: 6, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 10, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
                {s.color && <span style={{ width: 8, height: 8, borderRadius: '50%', background: s.color, flexShrink: 0 }} />}
                <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{s.name}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-3)' }}>{getStageLeads(s.id).length}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Stage move confirmation popup */}
      {pendingMove && (
        <StagePopup
          mode="move"
          stage={pendingMove.stage as PopupStage}
          lostReasons={lostReasons}
          onConfirm={confirmMove}
          onCancel={() => setPendingMove(null)}
          leadId={pendingMove.lead.id}
          showStageHelper={showStageHelper}
        />
      )}

      {/* Create lead modal */}
      {showCreate && (
        <CreateLeadModal
          funnels={funnels}
          onCreated={lead => { setLeads(prev => [lead, ...prev]); setShowCreate(false); setOpenLead(lead); }}
          onClose={() => setShowCreate(false)}
        />
      )}

      {/* Lead Drawer */}
      {openLead && (
        <LeadDrawer
          leadId={openLead.id}
          funnels={funnels as unknown as Parameters<typeof LeadDrawer>[0]['funnels']}
          onClose={() => setOpenLead(null)}
          onSaved={updated => {
            setLeads(prev => prev.map(l => l.id === (updated as Lead).id ? { ...l, ...(updated as Lead) } : l));
            setOpenLead(null);
          }}
          onUpdated={updated => {
            setLeads(prev => prev.map(l => l.id === (updated as Lead).id ? { ...l, ...(updated as Lead) } : l));
          }}
          onDeleted={id => {
            setLeads(prev => prev.filter(l => l.id !== id));
            setOpenLead(null);
          }}
          showStageHelper={showStageHelper}
        />
      )}
    </div>
  );
}
