import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  DndContext, DragEndEvent, DragOverlay, DragStartEvent,
  PointerSensor, TouchSensor, useSensor, useSensors,
  useDraggable, useDroppable,
} from '@dnd-kit/core';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { useLive } from '../../lib/live';
import { Icon } from '../../components/ui/Icon';
import { SlidersHorizontal } from 'lucide-react';
import StageWindowEditor from './StageWindowEditor';
import { useRole } from '../../lib/permContext';
import { Tip } from '../../components/Tip';

// ── Types ─────────────────────────────────────────────────────────────────────

interface CrmStage {
  id: string; name: string; kind: string; sort: number;
  is_archived: boolean; color: string | null; funnel_id: string | null;
  leads_count?: number;
}

interface CrmFunnel {
  id: string; name: string; sort: number; is_active: boolean;
  hidden_system_kinds: string[];
  stages: CrmStage[];
}

// ── API helper ─────────────────────────────────────────────────────────────────

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); }
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

// ── Color presets ──────────────────────────────────────────────────────────────

const COLORS = ['#02BDB6', '#263CD9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#6b7280', '#0ea5e9', '#84cc16'];

function ColorDot({ color, onClick }: { color: string | null; onClick?: () => void }) {
  return (
    <span
      onClick={onClick}
      style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: color ?? 'var(--border)', border: '1.5px solid rgba(0,0,0,0.1)', cursor: onClick ? 'pointer' : 'default', flexShrink: 0 }}
    />
  );
}

function ColorPicker({ value, onChange, onClose }: { value: string | null; onChange: (c: string | null) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function outside(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); }
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [onClose]);

  return (
    <div ref={ref} style={{ position: 'absolute', zIndex: 50, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', display: 'flex', flexWrap: 'wrap', gap: 6, width: 148 }}>
      {COLORS.map(c => (
        <span key={c} onClick={() => { onChange(c); onClose(); }}
          style={{ width: 18, height: 18, borderRadius: '50%', background: c, cursor: 'pointer', border: value === c ? '2.5px solid var(--text)' : '2px solid transparent', boxSizing: 'border-box' }} />
      ))}
      <span onClick={() => { onChange(null); onClose(); }}
        style={{ width: 18, height: 18, borderRadius: '50%', background: 'var(--border)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, border: !value ? '2.5px solid var(--text)' : '2px solid transparent', boxSizing: 'border-box' }}>✕</span>
    </div>
  );
}

// ── Drag handle ────────────────────────────────────────────────────────────────

function DragHandle({ dragRef, attrs, listeners }: { dragRef: (n: HTMLElement | null) => void; attrs: Record<string,unknown>; listeners: Record<string,unknown> | undefined }) {
  return (
    <span ref={dragRef as (n: HTMLSpanElement | null) => void} {...attrs} {...(listeners ?? {})}
      style={{ cursor: 'grab', color: 'var(--text-3)', fontSize: 14, padding: '0 4px', flexShrink: 0, touchAction: 'none', userSelect: 'none' }}
      title="Перетащить">⠿</span>
  );
}

// ── SortableItem (draggable + droppable on same id) ────────────────────────────

function SortableFunnelItem({ funnel, isSelected, activeId, onSelect, onRename, onToggleActive, onResetContent, onDelete, onReloadContent, onFbImport }: {
  funnel: CrmFunnel; isSelected: boolean; activeId: string | null;
  onSelect: () => void; onRename: (name: string) => void; onToggleActive: () => void;
  onResetContent: () => void; onDelete: () => void; onReloadContent: () => void; onFbImport: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(funnel.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const { attributes, listeners, setNodeRef: setDragRef, transform } = useDraggable({ id: funnel.id });
  const { isOver, setNodeRef: setDropRef } = useDroppable({ id: funnel.id });

  const setRef = useCallback((node: HTMLDivElement | null) => { setDropRef(node); }, [setDropRef]);

  useEffect(() => {
    function outside(e: MouseEvent) { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); }
    if (menuOpen) document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [menuOpen]);

  const style: React.CSSProperties = {
    transform: transform ? `translate(${transform.x}px,${transform.y}px)` : undefined,
    opacity: activeId === funnel.id ? 0.4 : 1,
    background: isSelected ? 'rgba(2,189,182,0.08)' : isOver ? 'var(--surface-2)' : 'var(--surface)',
    borderRadius: 8,
    border: isSelected ? '1.5px solid var(--primary)' : '1px solid var(--border)',
    padding: '8px 10px',
    marginBottom: 4,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    transition: 'background 0.1s',
    position: 'relative',
    zIndex: activeId === funnel.id ? 10 : undefined,
  };

  function commitRename() {
    const name = editName.trim();
    if (name && name !== funnel.name) onRename(name);
    setEditing(false);
  }

  return (
    <div ref={setRef} style={style} onClick={() => { if (!editing) onSelect(); }}>
      <DragHandle dragRef={setDragRef} attrs={attributes as Record<string,unknown>} listeners={listeners as Record<string,unknown>} />
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: funnel.is_active ? 'var(--primary)' : 'var(--border)', flexShrink: 0 }} />
      {editing ? (
        <input
          autoFocus value={editName}
          onChange={e => setEditName(e.target.value)}
          onBlur={commitRename}
          onKeyDown={e => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setEditing(false); }}
          onClick={e => e.stopPropagation()}
          style={{ flex: 1, fontSize: 13, fontWeight: 600, border: 'none', outline: '1.5px solid var(--primary)', borderRadius: 4, padding: '1px 4px', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}
        />
      ) : (
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}
          onDoubleClick={e => { e.stopPropagation(); setEditing(true); setEditName(funnel.name); }}>
          {funnel.name}
        </span>
      )}
      <div ref={menuRef} style={{ position: 'relative' }}>
        <button onClick={e => { e.stopPropagation(); setMenuOpen(v => !v); }}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--text-3)', padding: '0 2px', lineHeight: 1 }}>⋯</button>
        {menuOpen && (
          <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', minWidth: 170, padding: 4 }}>
            {(['Переименовать', funnel.is_active ? 'Деактивировать' : 'Активировать', 'Загрузить из таблицы', 'Перенести заявки из Fitbase', 'Удалить'] as const).map(label => (
              <div key={label}
                onClick={e => { e.stopPropagation(); setMenuOpen(false);
                  if (label === 'Переименовать') { setEditing(true); setEditName(funnel.name); }
                  else if (label === 'Активировать' || label === 'Деактивировать') onToggleActive();
                  else if (label === 'Загрузить из таблицы') onResetContent();
                  else if (label === 'Перенести заявки из Fitbase') onFbImport();
                  else onDelete();
                }}
                style={{ padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderRadius: 5, color: label === 'Удалить' ? 'var(--danger)' : 'var(--text)', userSelect: 'none' }}>
                {label}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── SortableStageItem ──────────────────────────────────────────────────────────

function SortableStageItem({ stage, funnel, otherStages, activeId, onRename, onToggleArchived, onDelete, onColorChange, onToggleHidden, onOpenEditor }: {
  stage: CrmStage; funnel: CrmFunnel; otherStages: CrmStage[]; activeId: string | null;
  onRename: (name: string) => void; onToggleArchived: () => void; onDelete: () => void;
  onColorChange: (c: string | null) => void; onToggleHidden: () => void; onOpenEditor: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(stage.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const { attributes, listeners, setNodeRef: setDragRef, transform } = useDraggable({ id: stage.id });
  const { isOver, setNodeRef: setDropRef } = useDroppable({ id: stage.id });
  const setRef = useCallback((node: HTMLDivElement | null) => { setDropRef(node); }, [setDropRef]);

  useEffect(() => {
    function outside(e: MouseEvent) { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); }
    if (menuOpen) document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [menuOpen]);

  const isSystem = stage.kind !== 'normal';
  const isHidden = isSystem && (funnel.hidden_system_kinds ?? []).includes(stage.kind);

  const style: React.CSSProperties = {
    transform: transform ? `translate(${transform.x}px,${transform.y}px)` : undefined,
    opacity: activeId === stage.id ? 0.4 : stage.is_archived ? 0.5 : isHidden ? 0.4 : 1,
    background: isOver ? 'var(--surface-2)' : 'var(--surface)',
    borderRadius: 7,
    border: '1px solid var(--border)',
    padding: '7px 10px',
    marginBottom: 3,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    position: 'relative',
    zIndex: activeId === stage.id ? 10 : undefined,
  };

  function commitRename() {
    const name = editName.trim();
    if (name && name !== stage.name) onRename(name);
    setEditing(false);
  }

  return (
    <div ref={setRef} style={style}>
      {!isSystem && <DragHandle dragRef={setDragRef} attrs={attributes as Record<string,unknown>} listeners={listeners as Record<string,unknown>} />}
      {isSystem && <span style={{ width: 20, flexShrink: 0 }} />}
      <div style={{ position: 'relative' }}>
        <ColorDot color={stage.color} onClick={() => setColorOpen(v => !v)} />
        {colorOpen && <div style={{ position: 'absolute', left: 0, top: 20, zIndex: 50 }}><ColorPicker value={stage.color} onChange={onColorChange} onClose={() => setColorOpen(false)} /></div>}
      </div>
      {editing ? (
        <input
          autoFocus value={editName}
          onChange={e => setEditName(e.target.value)}
          onBlur={commitRename}
          onKeyDown={e => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setEditing(false); }}
          style={{ flex: 1, fontSize: 13, border: 'none', outline: '1.5px solid var(--primary)', borderRadius: 4, padding: '1px 4px', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}
        />
      ) : (
        <span style={{ flex: 1, fontSize: 13, color: 'var(--text)' }}
          onDoubleClick={() => { if (!isSystem) { setEditing(true); setEditName(stage.name); } }}>
          {stage.name}
        </span>
      )}
      {stage.leads_count != null && stage.leads_count > 0 && (
        <span style={{ fontSize: 11, background: 'var(--surface-2)', borderRadius: 10, padding: '1px 6px', color: 'var(--text-2)', fontWeight: 600 }}>{stage.leads_count}</span>
      )}
      {isSystem && (
        <span style={{ fontSize: 10, color: 'var(--text-3)', background: 'var(--surface-2)', padding: '1px 5px', borderRadius: 4 }}>{stage.kind}</span>
      )}
      <button onClick={e => { e.stopPropagation(); onOpenEditor(); }}
        title="Окно этапа"
        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: '0 3px', display: 'flex', alignItems: 'center' }}>
        <Icon icon={SlidersHorizontal} size={16} />
      </button>
      <div ref={menuRef} style={{ position: 'relative' }}>
        <button onClick={() => setMenuOpen(v => !v)}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--text-3)', padding: '0 2px', lineHeight: 1 }}>⋯</button>
        {menuOpen && (
          <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', minWidth: 160, padding: 4 }}>
            {!isSystem && (
              <div onClick={() => { setMenuOpen(false); setEditing(true); setEditName(stage.name); }}
                style={{ padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderRadius: 5, color: 'var(--text)', userSelect: 'none' }}>
                Переименовать
              </div>
            )}
            {isSystem && (
              <div onClick={() => { setMenuOpen(false); onToggleHidden(); }}
                style={{ padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderRadius: 5, color: 'var(--text)', userSelect: 'none' }}>
                {isHidden ? 'Показать в этой воронке' : 'Скрыть в этой воронке'}
              </div>
            )}
            {!isSystem && (
              <div onClick={() => { setMenuOpen(false); onToggleArchived(); }}
                style={{ padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderRadius: 5, color: 'var(--text)', userSelect: 'none' }}>
                {stage.is_archived ? 'Восстановить' : 'В архив'}
              </div>
            )}
            {!isSystem && (
              <div onClick={() => { setMenuOpen(false); onDelete(); }}
                style={{ padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderRadius: 5, color: 'var(--danger)', userSelect: 'none' }}>
                Удалить
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Fitbase import modal ───────────────────────────────────────────────────────

interface PreviewGroup {
  fb_funnel: string; fb_stage: string; fb_stage_id: number; count: number; target_stage_id: string | null;
}

// ── ReconcileLeadsModal ───────────────────────────────────────────────────────

interface RecLeadInfo { id: string; name: string; phone: string | null; fitbase_id: number | null; stage_id: string | null; group: string; fb_stage_name?: string; fb_funnel_name?: string; target_stage_id?: string | null; target_kind?: string; d_original?: 'a' | 'b' }
interface ReconcilePreview { a: RecLeadInfo[]; b: RecLeadInfo[]; c: RecLeadInfo[]; d: RecLeadInfo[]; fetch_ok: boolean; error?: string }

const G_META: Record<string, { title: string; color: string }> = {
  a: { title: 'А — Закрыты в Fitbase, у нас открыты', color: 'var(--warning)' },
  b: { title: 'Б — Нет в Fitbase, у нас открыты', color: 'var(--danger)' },
  c: { title: 'В — Есть в Fitbase, нет у нас', color: 'var(--success)' },
  d: { title: 'Г — Наши правки (выберите вручную)', color: 'var(--primary)' },
};

function RecGroupSection({ g, items, tip }: { g: string; items: RecLeadInfo[]; tip: string }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const { title, color } = G_META[g] ?? { title: g, color: 'var(--text)' };
  return (
    <div style={{ marginBottom: 10, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
      <Tip id={`reconcile.group.${g}`}>
        <button onClick={() => setOpen(o => !o)} style={{ width: '100%', textAlign: 'left', padding: '8px 12px', background: 'var(--surface-2)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'inherit' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', flex: 1 }}>{title}</span>
          <span style={{ fontSize: 13, fontWeight: 700, color }}>{items.length}</span>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{tip}</span>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{open ? '▲' : '▼'}</span>
        </button>
      </Tip>
      {open && (
        <div style={{ maxHeight: 200, overflowY: 'auto', padding: '4px 0' }}>
          {items.slice(0, 50).map((l, i) => (
            <div key={l.id || i} style={{ padding: '5px 12px', fontSize: 12, borderBottom: '1px solid var(--border)', display: 'flex', gap: 8 }}>
              <span style={{ flex: 1, fontWeight: 600 }}>{l.name}</span>
              <span style={{ color: 'var(--text-2)', flexShrink: 0 }}>{l.phone ?? '—'}</span>
              {l.fb_stage_name && <span style={{ color: 'var(--text-3)', flexShrink: 0 }}>{l.fb_stage_name}</span>}
            </div>
          ))}
          {items.length > 50 && <div style={{ padding: '4px 12px', fontSize: 11, color: 'var(--text-3)' }}>...ещё {items.length - 50}</div>}
        </div>
      )}
    </div>
  );
}

function RecGroupD({ items, selected, onToggle }: { items: RecLeadInfo[]; selected: Set<string>; onToggle: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const { title, color } = G_META.d;
  return (
    <div style={{ marginBottom: 10, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
      <Tip id="reconcile.group.d">
        <button onClick={() => setOpen(o => !o)} style={{ width: '100%', textAlign: 'left', padding: '8px 12px', background: 'var(--surface-2)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'inherit' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', flex: 1 }}>{title}</span>
          <span style={{ fontSize: 13, fontWeight: 700, color }}>{items.length}</span>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>есть наши правки</span>
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{open ? '▲' : '▼'}</span>
        </button>
      </Tip>
      {open && (
        <div style={{ maxHeight: 240, overflowY: 'auto', padding: '4px 0' }}>
          {items.map((l, i) => (
            <label key={l.id || i} style={{ padding: '5px 12px', fontSize: 12, borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, cursor: 'pointer', alignItems: 'center' }}>
              <input type="checkbox" checked={selected.has(l.id)} onChange={() => onToggle(l.id)} />
              <span style={{ flex: 1, fontWeight: 600 }}>{l.name}</span>
              <span style={{ color: 'var(--text-2)', flexShrink: 0 }}>{l.phone ?? '—'}</span>
              <span style={{ color: 'var(--text-3)', flexShrink: 0, fontSize: 11 }}>{l.d_original === 'a' ? 'закрыть' : 'архив'}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// ── PhoneDuplicates tab ───────────────────────────────────────────────────────

interface DupLead { id: string; display_name: string; phone: string; origin: string; updated_at: string }
interface DupGroup { phone: string; leads: DupLead[] }

function PhoneDuplicatesTab() {
  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [keepMap, setKeepMap] = useState<Record<string, string>>({}); // phone → kept lead id
  const [merging, setMerging] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    const r = await api('GET', '/kviz/api/crm/leads/phone-duplicates');
    setLoading(false);
    if (r.ok) {
      const gs = r.data as DupGroup[];
      setGroups(gs);
      const init: Record<string, string> = {};
      for (const g of gs) init[g.phone] = g.leads[0]?.id ?? '';
      setKeepMap(init);
    } else toast.error(r.data?.error ?? 'Ошибка');
  }

  useEffect(() => { load(); }, []);

  async function merge(phone: string) {
    const group = groups.find(g => g.phone === phone);
    if (!group) return;
    const keepId = keepMap[phone];
    if (!keepId) { toast.error('Выберите оставляемую заявку'); return; }
    const archiveIds = group.leads.filter(l => l.id !== keepId).map(l => l.id);
    if (!archiveIds.length) { toast.info('Нечего объединять'); return; }
    if (!await showConfirm(`Объединить дубли по ${phone}? ${archiveIds.length} заявка(ок) уйдёт в архив, задачи и комментарии перенесутся.`)) return;
    setMerging(phone);
    const r = await api('POST', '/kviz/api/crm/leads/phone-duplicates/merge', { keep_id: keepId, archive_ids: archiveIds });
    setMerging(null);
    if (r.ok) { toast.success('Объединено'); load(); }
    else toast.error(r.data?.error ?? 'Ошибка');
  }

  if (loading) return <div style={{ textAlign: 'center', padding: 32, color: 'var(--text-2)', fontSize: 14 }}>Загрузка...</div>;

  if (!groups.length) return (
    <div style={{ textAlign: 'center', padding: 32, color: 'var(--text-3)', fontSize: 14 }}>
      Дублей по телефону не найдено
    </div>
  );

  return (
    <div style={{ flex: 1, overflowY: 'auto' }}>
      {groups.map(g => (
        <div key={g.phone} style={{ marginBottom: 12, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
          <div style={{ padding: '8px 12px', background: 'var(--surface-2)', display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border)' }}>
            <span style={{ fontSize: 13, fontWeight: 700, flex: 1 }}>{g.phone}</span>
            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{g.leads.length} заявки</span>
          </div>
          {g.leads.map(l => (
            <label key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: '1px solid var(--border)', cursor: 'pointer', fontSize: 13 }}>
              <input type="radio" name={`dup-${g.phone}`} checked={keepMap[g.phone] === l.id} onChange={() => setKeepMap(m => ({ ...m, [g.phone]: l.id }))} />
              <span style={{ flex: 1 }}>{l.display_name}</span>
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{l.origin === 'manual' ? 'Вручную' : 'Fitbase'}</span>
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{new Date(l.updated_at).toLocaleDateString('ru-RU')}</span>
            </label>
          ))}
          <div style={{ padding: '8px 12px', display: 'flex', justifyContent: 'flex-end' }}>
            <button onClick={() => merge(g.phone)} disabled={merging === g.phone}
              style={{ padding: '6px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit' }}>
              {merging === g.phone ? 'Объединяем...' : 'Объединить'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ReconcileLeadsModal({ onClose }: { onClose: () => void }) {
  const [modalTab, setModalTab] = useState<'reconcile' | 'duplicates'>('reconcile');
  const [phase, setPhase] = useState<'idle' | 'loading' | 'preview' | 'applying' | 'done' | 'error'>('idle');
  const [preview, setPreview] = useState<ReconcilePreview | null>(null);
  const [applyA, setApplyA] = useState(true);
  const [applyB, setApplyB] = useState(true);
  const [applyC, setApplyC] = useState(false);
  const [selectedD, setSelectedD] = useState<Set<string>>(new Set());
  const [err, setErr] = useState('');
  const [result, setResult] = useState<{ changed_a: number; changed_b: number; added_c: number } | null>(null);

  async function loadPreview() {
    setPhase('loading'); setErr('');
    const r = await api('POST', '/kviz/api/crm/leads/reconcile/preview');
    if (!r.ok) { setPhase('error'); setErr(r.data?.error ?? 'Ошибка загрузки Fitbase'); return; }
    setPreview(r.data as ReconcilePreview);
    setPhase('preview');
  }

  async function apply() {
    if (!preview) return;
    setPhase('applying');
    const r = await api('POST', '/kviz/api/crm/leads/reconcile/apply', {
      apply_a: applyA, apply_b: applyB, apply_c: applyC,
      apply_d_ids: [...selectedD],
    });
    if (!r.ok) { setPhase('preview'); setErr(r.data?.error ?? 'Ошибка применения'); return; }
    setResult(r.data as { changed_a: number; changed_b: number; added_c: number });
    setPhase('done');
  }

  async function undo() {
    if (!await showConfirm('Отменить последнюю сверку? Все изменения вернутся назад.')) return;
    const r = await api('POST', '/kviz/api/crm/leads/reconcile/undo');
    if (!r.ok) { toast.error(r.data?.error ?? 'Нет сверки для отмены'); return; }
    toast.success(`Сверка отменена (${(r.data as Record<string,unknown>)?.reversed ?? 0} операций)`);
    onClose();
  }

  async function exportXlsx() {
    if (!preview) return;
    try {
      const resp = await fetch('/kviz/api/crm/leads/reconcile/export.xlsx', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ a: preview.a, b: preview.b, c: preview.c, d: preview.d }),
      });
      if (!resp.ok) { toast.error('Ошибка экспорта'); return; }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = 'reconcile.xlsx'; link.click();
      URL.revokeObjectURL(url);
    } catch { toast.error('Ошибка экспорта'); }
  }

  const toggleD = (id: string) => setSelectedD(prev => { const s = new Set(prev); if (s.has(id)) s.delete(id); else s.add(id); return s; });

  const modalStyle: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 };
  const boxStyle: React.CSSProperties = { background: 'var(--surface)', borderRadius: 14, padding: 24, width: '100%', maxWidth: 600, maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' };

  return (
    <div style={modalStyle} onClick={onClose}>
      <div style={boxStyle} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, flex: 1 }}>Сверка и дубли</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--text-2)' }}>✕</button>
        </div>
        <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', marginBottom: 14 }}>
          {(['reconcile', 'duplicates'] as const).map(t => (
            <button key={t} onClick={() => setModalTab(t)}
              style={{ padding: '8px 16px', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: modalTab === t ? 700 : 500, color: modalTab === t ? 'var(--primary)' : 'var(--text-2)', borderBottom: modalTab === t ? '2px solid var(--primary)' : '2px solid transparent', marginBottom: -1 }}>
              {t === 'reconcile' ? 'Сверка с Fitbase' : 'Дубли по телефону'}
            </button>
          ))}
        </div>

        {modalTab === 'duplicates' && <PhoneDuplicatesTab />}

        {modalTab === 'reconcile' && (<>
        {err && <div style={{ background: 'var(--danger-soft,#fee2e2)', color: 'var(--danger)', padding: '8px 12px', borderRadius: 8, fontSize: 13, marginBottom: 12 }}>{err}</div>}

        {phase === 'idle' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)' }}>
              Загрузит все заявки из Fitbase и сравнит с нашей базой. Предпросмотр не меняет данные.
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between' }}>
              <button onClick={undo} style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--text)' }}>
                Отменить последнюю сверку
              </button>
              <button onClick={loadPreview} style={{ padding: '7px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
                Загрузить предпросмотр
              </button>
            </div>
          </div>
        )}

        {phase === 'loading' && <div style={{ textAlign: 'center', padding: 32, fontSize: 14, color: 'var(--text-2)' }}>Загружаем заявки из Fitbase...</div>}
        {phase === 'applying' && <div style={{ textAlign: 'center', padding: 32, fontSize: 14, color: 'var(--text-2)' }}>Применяем изменения...</div>}

        {phase === 'error' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--danger)' }}>Ошибка: {err}</p>
            <button onClick={() => setPhase('idle')} style={{ alignSelf: 'flex-start', padding: '7px 14px', border: '1.5px solid var(--border)', borderRadius: 7, background: 'var(--surface)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>← Назад</button>
          </div>
        )}

        {phase === 'done' && result && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ background: 'var(--success-soft,#dcfce7)', color: 'var(--success)', padding: '12px 16px', borderRadius: 8, fontSize: 14, fontWeight: 600 }}>
              Готово! Закрыто: {result.changed_a}, в архив: {result.changed_b}, добавлено: {result.added_c}
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={undo} style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Отменить</button>
              <button onClick={onClose} style={{ padding: '7px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>Закрыть</button>
            </div>
          </div>
        )}

        {phase === 'preview' && preview && (
          <>
            <div style={{ flex: 1, overflowY: 'auto', marginBottom: 14 }}>
              <RecGroupSection g="a" items={preview.a} tip="→ закрыть" />
              <RecGroupSection g="b" items={preview.b} tip="→ в архив" />
              <RecGroupSection g="c" items={preview.c} tip="→ добавить" />
              <RecGroupD items={preview.d} selected={selectedD} onToggle={toggleD} />
              {!preview.a.length && !preview.b.length && !preview.c.length && !preview.d.length && (
                <div style={{ textAlign: 'center', padding: 24, fontSize: 14, color: 'var(--text-3)' }}>Расхождений не найдено</div>
              )}
            </div>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyA} onChange={e => setApplyA(e.target.checked)} />
                  <span>А — закрыть ({preview.a.length})</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyB} onChange={e => setApplyB(e.target.checked)} />
                  <span>Б — в архив ({preview.b.length})</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyC} onChange={e => setApplyC(e.target.checked)} />
                  <span>В — добавить ({preview.c.length})</span>
                </label>
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', alignItems: 'center' }}>
                <button onClick={exportXlsx} style={{ padding: '7px 12px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
                  Скачать xlsx
                </button>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button onClick={() => setPhase('idle')} style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Отмена</button>
                  <button onClick={apply} style={{ padding: '7px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>Применить</button>
                </div>
              </div>
            </div>
          </>
        )}
        </>)}
      </div>
    </div>
  );
}

export function FbImportModal({ funnels, onClose }: { funnels: CrmFunnel[]; onClose: () => void }) {
  const [phase, setPhase] = useState<'loading' | 'mapping' | 'running' | 'done' | 'error'>('loading');
  const [preview, setPreview] = useState<PreviewGroup[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [runInfo, setRunInfo] = useState<{ total?: number; inserted?: number; skipped?: number; failed?: number; errors?: string[] }>({});
  const [loadErr, setLoadErr] = useState('');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  // Build flat stage options from funnels state
  const stageOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    // System stages first (once)
    for (const f of funnels) {
      for (const s of f.stages.filter(s => s.kind !== 'normal')) {
        if (!seen.has(s.id)) { seen.add(s.id); opts.push({ value: s.id, label: `Системный / ${s.name}` }); }
      }
    }
    // Normal stages per funnel
    for (const f of funnels) {
      for (const s of f.stages.filter(s => s.kind === 'normal' && !s.is_archived)) {
        if (!seen.has(s.id)) { seen.add(s.id); opts.push({ value: s.id, label: `${f.name} / ${s.name}` }); }
      }
    }
    return opts;
  }, [funnels]);

  useEffect(() => {
    api('POST', '/kviz/api/crm/fitbase-leads-import/preview')
      .then(r => {
        if (!r.ok) { setLoadErr((r.data as Record<string,unknown>)?.error as string ?? 'Ошибка загрузки'); setPhase('error'); return; }
        const groups = r.data as PreviewGroup[];
        setPreview(groups);
        const m: Record<string, string> = {};
        for (const g of groups) if (g.target_stage_id) m[String(g.fb_stage_id)] = g.target_stage_id;
        setMapping(m);
        setPhase('mapping');
      })
      .catch(e => { setLoadErr(String(e)); setPhase('error'); });
  }, []);

  useEffect(() => {
    if (phase !== 'running') { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } return; }
    pollRef.current = setInterval(() => {
      api('GET', '/kviz/api/crm/fitbase-leads-import/status').then(r => {
        if (!r.ok) return;
        const s = r.data as { status: string; total?: number; inserted?: number; skipped?: number; failed?: number; errors?: string[] };
        setRunInfo(s);
        if (s.status === 'done' || s.status === 'error') { setPhase(s.status as 'done' | 'error'); clearInterval(pollRef.current!); pollRef.current = null; }
      });
    }, 2000);
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [phase]);

  async function startImport() {
    const r = await api('POST', '/kviz/api/crm/fitbase-leads-import/run', { mapping });
    if (r.ok) { setPhase('running'); } else { setLoadErr((r.data as Record<string,unknown>)?.error as string ?? 'Ошибка'); }
  }

  const willImport = preview.filter(g => mapping[String(g.fb_stage_id)]).reduce((s, g) => s + g.count, 0);
  const willSkip   = preview.reduce((s, g) => s + g.count, 0) - willImport;

  const inpStyle: React.CSSProperties = { padding: '5px 8px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)', width: '100%', boxSizing: 'border-box' };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 300, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center' }}>
      <div style={{ background: 'var(--surface)', borderRadius: isMobile ? '12px 12px 0 0' : 12, padding: 20, width: isMobile ? '100%' : 680, maxWidth: '100vw', maxHeight: isMobile ? '90vh' : '80vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14, gap: 8 }}>
          <span style={{ flex: 1, fontWeight: 700, fontSize: 15 }}>Перенести заявки из Fitbase</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-3)', lineHeight: 1 }}>✕</button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', marginBottom: 14 }}>
          {phase === 'loading' && <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загружаем из Fitbase…</div>}
          {phase === 'error' && <div style={{ color: 'var(--danger)', fontSize: 13, padding: '12px 0' }}>{loadErr || 'Ошибка'}</div>}

          {phase === 'mapping' && preview.length === 0 && <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Нет заявок в Fitbase.</div>}

          {phase === 'mapping' && preview.length > 0 && (isMobile ? (
            /* Mobile: cards */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {preview.map(g => (
                <div key={g.fb_stage_id} style={{ padding: 10, background: !mapping[String(g.fb_stage_id)] ? 'rgba(245,158,11,0.08)' : 'var(--surface-2)', borderRadius: 8, border: `1px solid ${!mapping[String(g.fb_stage_id)] ? 'rgba(245,158,11,0.3)' : 'var(--border)'}` }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{g.fb_funnel} · {g.fb_stage} <span style={{ fontWeight: 400, color: 'var(--text-2)' }}>({g.count})</span></div>
                  <select value={mapping[String(g.fb_stage_id)] ?? ''} onChange={e => setMapping(prev => ({ ...prev, [String(g.fb_stage_id)]: e.target.value }))} style={{ ...inpStyle, fontSize: 16 }}>
                    <option value="">— не переносить</option>
                    {stageOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
              ))}
            </div>
          ) : (
            /* Desktop: table */
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--surface-2)' }}>
                  <th style={{ padding: '7px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)' }}>Воронка Fitbase</th>
                  <th style={{ padding: '7px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)' }}>Этап Fitbase</th>
                  <th style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)' }}>Заявок</th>
                  <th style={{ padding: '7px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text-2)', borderBottom: '1px solid var(--border)' }}>Наш этап</th>
                </tr>
              </thead>
              <tbody>
                {preview.map(g => (
                  <tr key={g.fb_stage_id} style={{ background: !mapping[String(g.fb_stage_id)] ? 'rgba(245,158,11,0.06)' : undefined, borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '6px 10px', color: 'var(--text-2)' }}>{g.fb_funnel}</td>
                    <td style={{ padding: '6px 10px' }}>{g.fb_stage}</td>
                    <td style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--text-2)' }}>{g.count}</td>
                    <td style={{ padding: '6px 10px' }}>
                      <select value={mapping[String(g.fb_stage_id)] ?? ''} onChange={e => setMapping(prev => ({ ...prev, [String(g.fb_stage_id)]: e.target.value }))} style={inpStyle}>
                        <option value="">— не переносить</option>
                        {stageOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}

          {phase === 'running' && (
            <div style={{ padding: '24px 0', textAlign: 'center' }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Идёт импорт…</div>
              <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                Перенесено: {runInfo.inserted ?? 0} · Пропущено: {runInfo.skipped ?? 0}
                {runInfo.total ? ` / ${runInfo.total}` : ''}
              </div>
            </div>
          )}

          {phase === 'done' && (
            <div style={{ padding: '24px 0', textAlign: 'center' }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--success,#10b981)', marginBottom: 8 }}>Готово!</div>
              <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                Перенесено: {runInfo.inserted ?? 0} · Пропущено: {runInfo.skipped ?? 0}
                {runInfo.failed ? ` · Ошибок: ${runInfo.failed}` : ''}
              </div>
              {(runInfo.errors?.length ?? 0) > 0 && (
                <details style={{ marginTop: 10, textAlign: 'left', fontSize: 11, color: 'var(--danger)' }}>
                  <summary>Ошибки ({runInfo.errors!.length})</summary>
                  <pre style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{runInfo.errors!.join('\n')}</pre>
                </details>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {phase === 'mapping' && preview.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <span style={{ flex: 1, fontSize: 12, color: 'var(--text-2)' }}>Будет перенесено <b>{willImport}</b>, пропущено {willSkip}</span>
            <button onClick={() => onClose()} style={{ padding: '7px 14px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Отмена</button>
            <button onClick={startImport} disabled={willImport === 0} style={{ padding: '7px 16px', border: 'none', borderRadius: 7, background: 'var(--primary)', color: '#fff', cursor: willImport === 0 ? 'default' : 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit', opacity: willImport === 0 ? 0.5 : 1 }}>Перенести</button>
          </div>
        )}
        {(phase === 'done' || phase === 'error') && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
            <button onClick={onClose} style={{ padding: '7px 16px', border: 'none', borderRadius: 7, background: 'var(--primary)', color: '#fff', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Закрыть</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export function FunnelsSettings() {
  const [funnels, setFunnels] = useState<CrmFunnel[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');
  const [err, setErr] = useState('');
  const [newFunnelName, setNewFunnelName] = useState('');
  const [newStageName, setNewStageName] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [deleteMigrateStageId, setDeleteMigrateStageId] = useState<string | null>(null);
  const [deleteMigrateTo, setDeleteMigrateTo] = useState('');
  const [deleteStageLeadCount, setDeleteStageLeadCount] = useState(0);
  const [deleteFunnelId, setDeleteFunnelId] = useState<string | null>(null);
  const [deleteFunnelMigrateTo, setDeleteFunnelMigrateTo] = useState('');
  const [deleteFunnelLeadCount, setDeleteFunnelLeadCount] = useState(0);
  const [fbImportOpen, setFbImportOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [showStageHelper, setShowStageHelper] = useState(false);
  const [editorStage, setEditorStage] = useState<CrmStage | null>(null);

  const role = useRole();

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  );

  const load = useCallback(async () => {
    const r = await api('GET', '/kviz/api/crm/funnels');
    if (r.ok && Array.isArray(r.data)) {
      setFunnels(r.data as CrmFunnel[]);
      if (!selId && (r.data as CrmFunnel[]).length > 0) setSelId((r.data as CrmFunnel[])[0].id);
    }
  }, [selId]);

  useEffect(() => {
    load();
    api('GET', '/kviz/api/crm/settings/funnels').then(r => {
      if (r.ok) setShowStageHelper(Boolean((r.data as Record<string,unknown>).show_stage_helper));
    });
  }, []);
  useLive(['funnels'], load);

  async function toggleShowHelper(val: boolean) {
    setShowStageHelper(val);
    await api('PUT', '/kviz/api/crm/settings/funnels', { show_stage_helper: val });
  }

  const selFunnel = funnels.find(f => f.id === selId) ?? null;

  const normalStages = (selFunnel?.stages ?? []).filter(s => s.kind === 'normal');
  const systemStages = (selFunnel?.stages ?? []).filter(s => s.kind !== 'normal');
  const hiddenKinds = selFunnel?.hidden_system_kinds ?? [];
  const visibleSystemStages = systemStages.filter(s => !hiddenKinds.includes(s.kind));
  const hiddenSystemStages = systemStages.filter(s => hiddenKinds.includes(s.kind));
  const visibleNormal = showArchived ? normalStages : normalStages.filter(s => !s.is_archived);
  const sortedNormal = [...visibleNormal].sort((a, b) => a.sort - b.sort);

  // ── Funnel actions ───────────────────────────────────────────────────────────

  async function createFunnel() {
    const name = newFunnelName.trim();
    if (!name) return;
    const { ok, data } = await api('POST', '/kviz/api/crm/funnels', { name });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setNewFunnelName('');
    await load();
    setSelId((data as Record<string,unknown>).id as string);
    if (isMobile) setMobileView('detail');
  }

  async function renameFunnel(id: string, name: string) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnels/${id}`, { name });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setFunnels(prev => prev.map(f => f.id === id ? { ...f, name } : f));
  }

  async function toggleFunnelActive(f: CrmFunnel) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnels/${f.id}`, { is_active: !f.is_active });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setFunnels(prev => prev.map(x => x.id === f.id ? { ...x, is_active: !x.is_active } : x));
  }

  async function resetFunnelContent(id: string) {
    if (!await showConfirm('Загрузить содержимое из таблицы? Настройки всех этапов этой воронки (пункты, подсказки) будут заменены.')) return;
    const { ok, data } = await api('POST', `/kviz/api/crm/funnels/${id}/reset-content`);
    if (ok) { toast.success('Содержимое загружено'); load(); }
    else setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
  }

  async function deleteFunnel(id: string) {
    // Check lead count first
    const f = funnels.find(x => x.id === id);
    if (!f) return;
    // Try to delete; if 409 show migration dialog
    const { ok, status, data } = await api('DELETE', `/kviz/api/crm/funnels/${id}`);
    if (ok) {
      setFunnels(prev => prev.filter(x => x.id !== id));
      if (selId === id) setSelId(funnels.filter(x => x.id !== id)[0]?.id ?? null);
      return;
    }
    if (status === 409) {
      const d = data as Record<string,unknown>;
      setDeleteFunnelId(id);
      setDeleteFunnelLeadCount((d.leads_count as number) ?? 0);
      setDeleteFunnelMigrateTo('');
      return;
    }
    setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка удаления воронки');
  }

  async function confirmDeleteFunnel() {
    if (!deleteFunnelId) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/funnels/${deleteFunnelId}`, { move_funnel_id: deleteFunnelMigrateTo || undefined });
    if (ok) {
      setFunnels(prev => prev.filter(x => x.id !== deleteFunnelId));
      if (selId === deleteFunnelId) setSelId(funnels.filter(x => x.id !== deleteFunnelId)[0]?.id ?? null);
      setDeleteFunnelId(null);
    } else {
      setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
    }
  }

  async function handleFunnelDragEnd({ active, over }: DragEndEvent) {
    setActiveDragId(null);
    if (!over || active.id === over.id) return;
    const ids = funnels.map(f => f.id);
    const from = ids.indexOf(active.id as string), to = ids.indexOf(over.id as string);
    if (from < 0 || to < 0) return;
    const newOrder = [...ids]; newOrder.splice(from, 1); newOrder.splice(to, 0, active.id as string);
    setFunnels(prev => newOrder.map(id => prev.find(f => f.id === id)!).filter(Boolean));
    api('PATCH', '/kviz/api/crm/funnels/reorder', { order: newOrder }).catch(() => load());
  }

  // ── Stage actions ────────────────────────────────────────────────────────────

  async function createStage() {
    const name = newStageName.trim();
    if (!name || !selId) return;
    const { ok, data } = await api('POST', '/kviz/api/crm/funnel-stages', { name, funnel_id: selId });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setNewStageName('');
    load();
  }

  async function renameStage(id: string, name: string) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnel-stages/${id}`, { name });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setFunnels(prev => prev.map(f => ({ ...f, stages: f.stages.map(s => s.id === id ? { ...s, name } : s) })));
  }

  async function toggleStageArchived(stage: CrmStage) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnel-stages/${stage.id}`, { is_archived: !stage.is_archived });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setFunnels(prev => prev.map(f => ({ ...f, stages: f.stages.map(s => s.id === stage.id ? { ...s, is_archived: !s.is_archived } : s) })));
  }

  async function changeStageColor(id: string, color: string | null) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnel-stages/${id}`, { color });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setFunnels(prev => prev.map(f => ({ ...f, stages: f.stages.map(s => s.id === id ? { ...s, color } : s) })));
  }

  async function deleteStage(stage: CrmStage) {
    const { ok, status, data } = await api('DELETE', `/kviz/api/crm/funnel-stages/${stage.id}`);
    if (ok) { load(); return; }
    if (status === 409) {
      const d = data as Record<string,unknown>;
      if (d.leads_count) {
        setDeleteMigrateStageId(stage.id);
        setDeleteStageLeadCount(d.leads_count as number);
        setDeleteMigrateTo('');
        return;
      }
      setErr(d.error as string ?? 'Нельзя удалить');
      return;
    }
    setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка удаления');
  }

  async function confirmDeleteStage() {
    if (!deleteMigrateStageId) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/funnel-stages/${deleteMigrateStageId}`, { move_to: deleteMigrateTo || undefined });
    if (ok) { setDeleteMigrateStageId(null); load(); }
    else setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка');
  }

  async function toggleHiddenSystemKind(kind: string) {
    if (!selFunnel) return;
    const current = selFunnel.hidden_system_kinds ?? [];
    const next = current.includes(kind) ? current.filter(k => k !== kind) : [...current, kind];
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnels/${selFunnel.id}`, { hidden_system_kinds: next });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setFunnels(prev => prev.map(f => f.id === selFunnel.id ? { ...f, hidden_system_kinds: next } : f));
  }

  async function handleStageDragEnd({ active, over }: DragEndEvent) {
    setActiveDragId(null);
    if (!over || active.id === over.id || !selFunnel) return;
    const ids = sortedNormal.map(s => s.id);
    const from = ids.indexOf(active.id as string), to = ids.indexOf(over.id as string);
    if (from < 0 || to < 0) return;
    const newOrder = [...ids]; newOrder.splice(from, 1); newOrder.splice(to, 0, active.id as string);
    // Optimistic update
    setFunnels(prev => prev.map(f => {
      if (f.id !== selFunnel.id) return f;
      const sortMap = new Map(newOrder.map((id, i) => [id, i]));
      return { ...f, stages: f.stages.map(s => s.kind !== 'normal' ? s : { ...s, sort: sortMap.get(s.id) ?? s.sort }) };
    }));
    api('PATCH', '/kviz/api/crm/funnel-stages/reorder', { order: newOrder }).catch(() => load());
  }

  // ── Render ───────────────────────────────────────────────────────────────────

  const leftVisible = !isMobile || mobileView === 'list';
  const rightVisible = !isMobile || mobileView === 'detail';

  const S = {
    panel: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', display: 'flex', flexDirection: 'column' as const },
    panelHeader: { padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: 13, fontWeight: 700, color: 'var(--text)', background: 'var(--surface-2)', display: 'flex', alignItems: 'center', gap: 8 },
    panelBody: { flex: 1, overflowY: 'auto' as const, padding: '8px 10px' },
    inp: { padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', outline: 'none', background: 'var(--surface)', color: 'var(--text)', width: '100%', boxSizing: 'border-box' as const },
    addBtn: { padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 as const },
  };

  return (
    <div>
      {err && (
        <div style={{ marginBottom: 10, padding: '8px 14px', background: 'var(--danger-soft,#fee2e2)', borderRadius: 8, color: 'var(--danger)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1 }}>{err}</span>
          <button style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, color: 'var(--danger)' }} onClick={() => setErr('')}>✕</button>
        </div>
      )}

      {/* Global setting: show helper panel to managers */}
      <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: 'pointer', userSelect: 'none', flex: 1 }}>
          <input type="checkbox" checked={showStageHelper} onChange={e => toggleShowHelper(e.target.checked)} />
          Показывать панель «Подсказка» менеджерам при смене этапа
        </label>
        {role === 'admin' && (
          <Tip id="funnel.reconcile">
            <button onClick={() => setReconcileOpen(true)}
              style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--primary)', borderRadius: 7, color: 'var(--primary)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
              Сверить с Fitbase
            </button>
          </Tip>
        )}
      </div>

      {/* Delete stage migration dialog */}
      {deleteMigrateStageId && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 24, maxWidth: 380, width: '100%', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>Удалить этап</div>
            <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14 }}>В этапе {deleteStageLeadCount} заявок. Выберите куда перенести перед удалением:</div>
            <select value={deleteMigrateTo} onChange={e => setDeleteMigrateTo(e.target.value)}
              style={{ ...S.inp, marginBottom: 14 }}>
              <option value="">— выберите этап —</option>
              {(selFunnel?.stages ?? []).filter(s => s.id !== deleteMigrateStageId && !s.is_archived).map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button style={{ padding: '7px 16px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }} onClick={() => setDeleteMigrateStageId(null)}>Отмена</button>
              <button style={{ padding: '7px 16px', border: 'none', borderRadius: 7, background: 'var(--danger)', color: '#fff', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700 }} onClick={confirmDeleteStage} disabled={!deleteMigrateTo}>Удалить и перенести</button>
            </div>
          </div>
        </div>
      )}

      {/* Delete funnel migration dialog */}
      {deleteFunnelId && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 24, maxWidth: 380, width: '100%', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>Удалить воронку</div>
            <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14 }}>В воронке {deleteFunnelLeadCount} активных заявок. Выберите воронку для переноса:</div>
            <select value={deleteFunnelMigrateTo} onChange={e => setDeleteFunnelMigrateTo(e.target.value)}
              style={{ ...S.inp, marginBottom: 14 }}>
              <option value="">— выберите воронку —</option>
              {funnels.filter(f => f.id !== deleteFunnelId).map(f => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button style={{ padding: '7px 16px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }} onClick={() => setDeleteFunnelId(null)}>Отмена</button>
              <button style={{ padding: '7px 16px', border: 'none', borderRadius: 7, background: 'var(--danger)', color: '#fff', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700 }} onClick={confirmDeleteFunnel} disabled={!deleteFunnelMigrateTo}>Удалить и перенести</button>
            </div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: isMobile ? 'wrap' : undefined }}>

        {/* Left panel: funnel list */}
        {leftVisible && (
          <div style={{ ...S.panel, width: isMobile ? '100%' : 240, flexShrink: 0 }}>
            <div style={S.panelHeader}>
              Воронки
              <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-3)', fontWeight: 400 }}>перетащить для порядка</span>
            </div>
            <div style={S.panelBody}>
              <DndContext sensors={sensors}
                onDragStart={({ active }: DragStartEvent) => setActiveDragId(active.id as string)}
                onDragEnd={handleFunnelDragEnd}
                onDragCancel={() => setActiveDragId(null)}>
                {funnels.map(f => (
                  <SortableFunnelItem key={f.id} funnel={f} isSelected={selId === f.id} activeId={activeDragId}
                    onSelect={() => { setSelId(f.id); if (isMobile) setMobileView('detail'); }}
                    onRename={name => renameFunnel(f.id, name)}
                    onToggleActive={() => toggleFunnelActive(f)}
                    onResetContent={() => resetFunnelContent(f.id)}
                    onDelete={() => deleteFunnel(f.id)}
                    onReloadContent={() => load()}
                    onFbImport={() => setFbImportOpen(true)}
                  />
                ))}
                <DragOverlay>
                  {activeDragId && funnels.find(f => f.id === activeDragId) && (
                    <div style={{ background: 'var(--surface)', border: '1.5px solid var(--primary)', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontWeight: 600, boxShadow: '0 4px 12px rgba(0,0,0,0.15)' }}>
                      {funnels.find(f => f.id === activeDragId)?.name}
                    </div>
                  )}
                </DragOverlay>
              </DndContext>
            </div>
            <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', display: 'flex', gap: 6 }}>
              <input style={{ ...S.inp, flex: 1, fontSize: 12 }} placeholder="Новая воронка"
                value={newFunnelName} onChange={e => setNewFunnelName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && createFunnel()} />
              <button style={{ ...S.addBtn, fontSize: 12, padding: '7px 10px' }} onClick={createFunnel}>+</button>
            </div>
          </div>
        )}

        {/* Right panel: stages */}
        {rightVisible && (
          <div style={{ ...S.panel, flex: 1, minWidth: 0 }}>
            <div style={S.panelHeader}>
              {isMobile && (
                <button onClick={() => setMobileView('list')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--primary)', fontWeight: 700, padding: 0, fontFamily: 'inherit' }}>
                  ← Назад
                </button>
              )}
              <span style={{ flex: 1 }}>{selFunnel?.name ?? 'Выберите воронку'} — Этапы</span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-2)', cursor: 'pointer', fontWeight: 400 }}>
                <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
                Архив
              </label>
            </div>
            {selFunnel ? (
              <div style={S.panelBody}>
                {/* System stages */}
                {visibleSystemStages.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 4, paddingLeft: 2 }}>Системные</div>
                    {visibleSystemStages.map(s => (
                      <SortableStageItem key={s.id} stage={s} funnel={selFunnel} otherStages={[]} activeId={activeDragId}
                        onRename={() => {}} onToggleArchived={() => {}} onDelete={() => {}}
                        onColorChange={c => changeStageColor(s.id, c)}
                        onToggleHidden={() => toggleHiddenSystemKind(s.kind)}
                        onOpenEditor={() => setEditorStage(s)}
                      />
                    ))}
                  </div>
                )}

                {/* Normal stages */}
                {sortedNormal.length > 0 && (
                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 4, paddingLeft: 2 }}>Этапы воронки</div>
                    <DndContext sensors={sensors}
                      onDragStart={({ active }: DragStartEvent) => setActiveDragId(active.id as string)}
                      onDragEnd={handleStageDragEnd}
                      onDragCancel={() => setActiveDragId(null)}>
                      {sortedNormal.map(s => (
                        <SortableStageItem key={s.id} stage={s} funnel={selFunnel} otherStages={sortedNormal} activeId={activeDragId}
                          onRename={name => renameStage(s.id, name)}
                          onToggleArchived={() => toggleStageArchived(s)}
                          onDelete={() => deleteStage(s)}
                          onColorChange={c => changeStageColor(s.id, c)}
                          onToggleHidden={() => {}}
                          onOpenEditor={() => setEditorStage(s)}
                        />
                      ))}
                      <DragOverlay>
                        {activeDragId && sortedNormal.find(s => s.id === activeDragId) && (
                          <div style={{ background: 'var(--surface)', border: '1.5px solid var(--primary)', borderRadius: 7, padding: '7px 10px', fontSize: 13, boxShadow: '0 4px 12px rgba(0,0,0,0.15)' }}>
                            {sortedNormal.find(s => s.id === activeDragId)?.name}
                          </div>
                        )}
                      </DragOverlay>
                    </DndContext>
                  </div>
                )}

                {/* Hidden system stages */}
                {hiddenSystemStages.length > 0 && (
                  <details style={{ marginTop: 8 }}>
                    <summary style={{ fontSize: 12, color: 'var(--text-3)', cursor: 'pointer', userSelect: 'none', marginBottom: 4 }}>Скрытые ({hiddenSystemStages.length})</summary>
                    <div style={{ paddingLeft: 4 }}>
                      {hiddenSystemStages.map(s => (
                        <SortableStageItem key={s.id} stage={s} funnel={selFunnel} otherStages={[]} activeId={activeDragId}
                          onRename={() => {}} onToggleArchived={() => {}} onDelete={() => {}}
                          onColorChange={c => changeStageColor(s.id, c)}
                          onToggleHidden={() => toggleHiddenSystemKind(s.kind)}
                          onOpenEditor={() => setEditorStage(s)}
                        />
                      ))}
                    </div>
                  </details>
                )}

                {/* New stage input */}
                <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                  <input style={{ ...S.inp, flex: 1, fontSize: 12 }} placeholder="Новый этап"
                    value={newStageName} onChange={e => setNewStageName(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && createStage()} />
                  <button style={{ ...S.addBtn, fontSize: 12, padding: '7px 10px' }} onClick={createStage}>+</button>
                </div>
              </div>
            ) : (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)', fontSize: 14 }}>Выберите воронку слева</div>
            )}
          </div>
        )}
      </div>

      {fbImportOpen && <FbImportModal funnels={funnels} onClose={() => setFbImportOpen(false)} />}
      {reconcileOpen && <ReconcileLeadsModal onClose={() => setReconcileOpen(false)} />}

      {editorStage && selFunnel && (
        <StageWindowEditor
          stageId={editorStage.id}
          stageName={editorStage.name}
          funnelName={selFunnel.name}
          kind={editorStage.kind}
          allStages={(selFunnel.stages ?? []).map(s => ({ id: s.id, name: s.name }))}
          onClose={() => setEditorStage(null)}
          onSaved={() => { setEditorStage(null); load(); }}
        />
      )}
    </div>
  );
}
