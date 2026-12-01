import { useState, useEffect, useCallback, useRef } from 'react';
import {
  DndContext, DragEndEvent, DragOverlay, DragStartEvent,
  PointerSensor, TouchSensor, useSensor, useSensors,
  useDraggable, useDroppable,
} from '@dnd-kit/core';
import type { LucideIcon } from 'lucide-react';
import {
  SquareCheck, CircleDot, List, ChevronsDown, ToggleLeft, Star,
  AlignLeft, MessageSquare, Hash, Calendar, Heading1, Info, Square,
} from 'lucide-react';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { Icon } from '../../components/ui/Icon';
import type { StageItem, ShowIf } from './StagePopup';

// ── Types ──────────────────────────────────────────────────────────────────────

type ItemType = StageItem['type'];

interface EditorItem extends StageItem {
  _id: string; // internal DnD id
}

interface FullStage {
  id: string; name: string; kind: string; funnel_id: string | null;
  action_label: string; require_comment: boolean;
  checklist: StageItem[] | null; helper: Record<string, string | null> | null;
}

interface Props {
  stageId: string;
  stageName: string;
  funnelName: string;
  kind: string;
  allStages: { id: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}

// ── Type metadata ──────────────────────────────────────────────────────────────

const TYPE_META: { type: ItemType; icon: LucideIcon; name: string; desc: string }[] = [
  { type: 'check',    icon: SquareCheck,   name: 'Чекбокс',     desc: 'Пункт выполнен / нет' },
  { type: 'question', icon: CircleDot,     name: 'Вопрос',       desc: 'Выбор одного (радио)' },
  { type: 'multi',    icon: List,          name: 'Несколько',    desc: 'Несколько из списка' },
  { type: 'select',   icon: ChevronsDown,  name: 'Выпадающий',   desc: 'Выбор из списка' },
  { type: 'yesno',    icon: ToggleLeft,    name: 'Да / Нет',     desc: 'Две кнопки' },
  { type: 'rating',   icon: Star,          name: 'Оценка',       desc: 'Шкала 1–5' },
  { type: 'text',     icon: AlignLeft,     name: 'Текст',        desc: 'Строка ввода' },
  { type: 'comment',  icon: MessageSquare, name: 'Комментарий',  desc: 'Многострочный ввод' },
  { type: 'number',   icon: Hash,          name: 'Число',        desc: 'Числовое поле' },
  { type: 'date',     icon: Calendar,      name: 'Дата',         desc: 'Выбор даты' },
  { type: 'heading',  icon: Heading1,      name: 'Заголовок',    desc: 'Раздел-разделитель' },
  { type: 'info',     icon: Info,          name: 'Информация',   desc: 'Серый текст' },
];

const OP_LABELS: Record<string, string> = {
  eq: 'равно', neq: 'не равно', contains: 'содержит', not_contains: 'не содержит',
  not_none: 'не пусто', in: 'одно из', gte: '≥', lte: '≤',
};

function typeIcon(type: ItemType): LucideIcon {
  return TYPE_META.find(m => m.type === type)?.icon ?? Square;
}
function typeName(type: ItemType): string {
  return TYPE_META.find(m => m.type === type)?.name ?? type;
}
function hasOptions(type: ItemType): boolean { return ['question', 'multi', 'select'].includes(type); }
function hasMinMax(type: ItemType): boolean { return ['number', 'rating'].includes(type); }
function noAnswer(type: ItemType): boolean { return type === 'heading' || type === 'info'; }

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); }
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function newItem(type: ItemType): EditorItem {
  const id = `item_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  return { _id: id, key: id, block: '', type, label: '', required: !noAnswer(type), who: 'human' };
}

function optionsToText(opts: StageItem['options']): string {
  if (!opts) return '';
  return opts.map(o => (typeof o === 'string' ? o : o.id)).join('\n');
}
function textToOptions(text: string): string[] {
  return text.split('\n').map(s => s.trim()).filter(Boolean);
}

// ── Sortable item row (DnD) ────────────────────────────────────────────────────

function SortableItemRow({ item, isExpanded, activeId, onToggle, onDelete, onDuplicate, onMoveUp, onMoveDown, onPatch, allItems, isMobile }: {
  item: EditorItem; isExpanded: boolean; activeId: string | null;
  onToggle: () => void; onDelete: () => void; onDuplicate: () => void;
  onMoveUp: () => void; onMoveDown: () => void;
  onPatch: (patch: Partial<EditorItem>) => void;
  allItems: EditorItem[]; isMobile: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { attributes, listeners, setNodeRef: setDragRef, transform } = useDraggable({ id: item._id });
  const { isOver, setNodeRef: setDropRef } = useDroppable({ id: item._id });
  const setRef = useCallback((n: HTMLDivElement | null) => { setDropRef(n); }, [setDropRef]);

  useEffect(() => {
    function outside(e: MouseEvent) { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); }
    if (menuOpen) document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [menuOpen]);

  const style: React.CSSProperties = {
    transform: transform ? `translate(${transform.x}px,${transform.y}px)` : undefined,
    opacity: activeId === item._id ? 0.4 : 1,
    background: isOver ? 'var(--surface-2)' : 'var(--surface)',
    border: `1px solid ${isExpanded ? 'var(--primary)' : 'var(--border)'}`,
    borderRadius: 8, marginBottom: 4, overflow: 'hidden',
  };

  const otherItems = allItems.filter(x => x._id !== item._id && !noAnswer(x.type));

  return (
    <div ref={setRef} style={style}>
      {/* Row header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px', cursor: 'pointer' }} onClick={onToggle}>
        {!isMobile && (
          <span ref={setDragRef as (n: HTMLSpanElement | null) => void} {...attributes} {...(listeners ?? {})}
            onClick={e => e.stopPropagation()}
            style={{ cursor: 'grab', color: 'var(--text-3)', fontSize: 13, padding: '0 2px', flexShrink: 0, touchAction: 'none', userSelect: 'none' }}
            title="Перетащить">⠿</span>
        )}
        <span style={{ display: 'inline-flex', color: 'var(--primary)', flexShrink: 0 }}><Icon icon={typeIcon(item.type)} size={16} /></span>
        <span style={{ flex: 1, fontSize: 13, color: item.label ? 'var(--text)' : 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {item.label || `(${typeName(item.type)})`}
        </span>
        {item.required && !noAnswer(item.type) && (
          <span style={{ fontSize: 10, color: '#fff', background: 'var(--primary)', borderRadius: 4, padding: '1px 5px', flexShrink: 0 }}>✱</span>
        )}
        <div ref={menuRef} style={{ position: 'relative' }} onClick={e => e.stopPropagation()}>
          <button onClick={() => setMenuOpen(v => !v)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--text-3)', padding: '0 2px', lineHeight: 1 }}>⋯</button>
          {menuOpen && (
            <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 200, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', minWidth: 150, padding: 4 }}>
              {isMobile && (
                <>
                  <div onClick={() => { setMenuOpen(false); onMoveUp(); }} style={mStyle}>↑ Вверх</div>
                  <div onClick={() => { setMenuOpen(false); onMoveDown(); }} style={mStyle}>↓ Вниз</div>
                </>
              )}
              <div onClick={() => { setMenuOpen(false); onDuplicate(); }} style={mStyle}>Дублировать</div>
              <div onClick={() => { setMenuOpen(false); onDelete(); }} style={{ ...mStyle, color: 'var(--danger)' }}>Удалить</div>
            </div>
          )}
        </div>
      </div>

      {/* Accordion */}
      {isExpanded && (
        <div style={{ padding: '0 12px 12px', borderTop: '1px solid var(--border)' }}>
          <FieldRow label="Название">
            <input value={item.label} onChange={e => onPatch({ label: e.target.value })}
              placeholder="Текст вопроса/пункта" style={inpStyle} />
          </FieldRow>
          {!noAnswer(item.type) && (
            <FieldRow label="Подсказка">
              <input value={item.hint ?? ''} onChange={e => onPatch({ hint: e.target.value || undefined })}
                placeholder="Пояснение под полем" style={inpStyle} />
            </FieldRow>
          )}
          {!noAnswer(item.type) && (
            <FieldRow label="">
              <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
                <input type="checkbox" checked={item.required} onChange={e => onPatch({ required: e.target.checked })} />
                Обязательное поле
              </label>
            </FieldRow>
          )}
          {hasOptions(item.type) && (
            <FieldRow label="Варианты (по строке)">
              <textarea rows={4} value={optionsToText(item.options)} style={{ ...inpStyle, minHeight: 72, resize: 'vertical' }}
                placeholder={'Вариант 1\nВариант 2'}
                onChange={e => onPatch({ options: textToOptions(e.target.value) })} />
            </FieldRow>
          )}
          {hasMinMax(item.type) && (
            <FieldRow label="Мин / Макс">
              <div style={{ display: 'flex', gap: 8 }}>
                <input type="number" value={item.min ?? ''} onChange={e => onPatch({ min: e.target.value ? Number(e.target.value) : undefined })}
                  placeholder="Мин" style={{ ...inpStyle, width: 80 }} />
                <input type="number" value={item.max ?? ''} onChange={e => onPatch({ max: e.target.value ? Number(e.target.value) : undefined })}
                  placeholder="Макс" style={{ ...inpStyle, width: 80 }} />
              </div>
            </FieldRow>
          )}

          {/* show_if */}
          <FieldRow label="Показывать, если">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <select value={item.show_if?.key ?? ''} style={{ ...inpStyle, flex: '1 1 140px' }}
                onChange={e => {
                  if (!e.target.value) { onPatch({ show_if: undefined }); return; }
                  onPatch({ show_if: { key: e.target.value, op: 'eq', value: '' } });
                }}>
                <option value="">— всегда —</option>
                {otherItems.map(x => <option key={x._id} value={x.key}>{x.label || x.key}</option>)}
              </select>
              {item.show_if && (
                <>
                  <select value={item.show_if.op} style={{ ...inpStyle, flex: '0 0 auto' }}
                    onChange={e => onPatch({ show_if: { ...item.show_if!, op: e.target.value as ShowIf['op'] } })}>
                    {Object.entries(OP_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                  <input value={String(item.show_if.value ?? '')} style={{ ...inpStyle, flex: '1 1 100px' }}
                    placeholder="значение"
                    onChange={e => onPatch({ show_if: { ...item.show_if!, value: e.target.value } })} />
                </>
              )}
            </div>
          </FieldRow>

          {/* Advanced */}
          <details style={{ marginTop: 8 }}>
            <summary style={{ fontSize: 12, color: 'var(--text-3)', cursor: 'pointer', userSelect: 'none' }}>Дополнительно</summary>
            <div style={{ marginTop: 6 }}>
              <FieldRow label="Блок (группировка)">
                <input value={item.block ?? ''} onChange={e => onPatch({ block: e.target.value })}
                  placeholder="Имя блока" style={inpStyle} />
              </FieldRow>
              <FieldRow label="Кто заполняет">
                <select value={item.who} onChange={e => onPatch({ who: e.target.value as 'human' | 'auto' })} style={inpStyle}>
                  <option value="human">Менеджер</option>
                  <option value="auto">Автоматика</option>
                </select>
              </FieldRow>
              {item.who === 'auto' && (
                <FieldRow label="Правило">
                  <select value={item.rule ?? ''} onChange={e => onPatch({ rule: e.target.value || null })} style={inpStyle}>
                    <option value="">Нет</option>
                    <option value="lead_first_contact">lead_first_contact</option>
                    <option value="stage_task">stage_task</option>
                  </select>
                </FieldRow>
              )}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

const mStyle: React.CSSProperties = { padding: '7px 12px', fontSize: 13, cursor: 'pointer', borderRadius: 5, color: 'var(--text)', userSelect: 'none' };
const inpStyle: React.CSSProperties = { width: '100%', padding: '7px 9px', border: '1px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)' };

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: 8 }}>
      {label && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>}
      {children}
    </div>
  );
}

// ── Preview ────────────────────────────────────────────────────────────────────

function StagePreview({ items, actionLabel, requireComment }: { items: EditorItem[]; actionLabel: string; requireComment: boolean }) {
  const humanItems = items.filter(it => it.who !== 'auto');
  const groups: Record<string, EditorItem[]> = {};
  for (const it of humanItems) { const k = it.block || '—'; (groups[k] ??= []).push(it); }

  return (
    <div style={{ fontSize: 13, color: 'var(--text)' }}>
      {Object.entries(groups).map(([block, its]) => (
        <div key={block} style={{ marginBottom: 14 }}>
          {block !== '—' && (
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>{block}</div>
          )}
          {its.map(it => (
            <div key={it._id} style={{ marginBottom: 10 }}>
              {it.type === 'heading' && (
                <div style={{ fontWeight: 700, fontSize: 14, borderBottom: '1.5px solid var(--border)', paddingBottom: 4 }}>{it.label || '(заголовок)'}</div>
              )}
              {it.type === 'info' && (
                <div style={{ fontSize: 12, color: 'var(--text-3)', background: 'var(--surface-2)', borderRadius: 6, padding: '7px 10px' }}>{it.label || '(информация)'}</div>
              )}
              {it.type === 'check' && (
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, opacity: 0.7 }}>
                  <input type="checkbox" disabled style={{ marginTop: 1 }} />
                  <span>{it.label || '(чекбокс)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</span>
                </label>
              )}
              {(it.type === 'question' || it.type === 'multi') && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(вопрос)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  {(it.options ?? []).slice(0, 4).map((o, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 3, opacity: 0.7 }}>
                      <input type={it.type === 'multi' ? 'checkbox' : 'radio'} disabled />
                      <span>{typeof o === 'string' ? o : o.label}</span>
                    </div>
                  ))}
                  {(it.options ?? []).length > 4 && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>ещё {(it.options ?? []).length - 4}...</div>}
                </div>
              )}
              {it.type === 'select' && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(выпадающий)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  <select disabled style={{ ...inpStyle, opacity: 0.7 }}><option>Выберите...</option></select>
                </div>
              )}
              {it.type === 'yesno' && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(да/нет)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {['Да', 'Нет'].map(v => <button key={v} disabled style={{ flex: 1, padding: '5px 0', border: '1.5px solid var(--input-border)', borderRadius: 7, background: 'var(--surface)', fontSize: 13, fontFamily: 'inherit', cursor: 'default', opacity: 0.6 }}>{v}</button>)}
                  </div>
                </div>
              )}
              {it.type === 'rating' && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(оценка)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  <div style={{ display: 'flex', gap: 5 }}>
                    {Array.from({ length: (it.max ?? 5) - (it.min ?? 1) + 1 }, (_, i) => (it.min ?? 1) + i).map(n => (
                      <div key={n} style={{ width: 32, height: 32, border: '1.5px solid var(--border)', borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, opacity: 0.6 }}>{n}</div>
                    ))}
                  </div>
                </div>
              )}
              {(it.type === 'text' || it.type === 'comment') && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(текст)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  <div style={{ border: '1.5px solid var(--input-border)', borderRadius: 7, padding: '6px 9px', minHeight: it.type === 'comment' ? 48 : 32, opacity: 0.5, background: 'var(--surface-2)' }} />
                </div>
              )}
              {it.type === 'number' && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(число)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  <div style={{ border: '1.5px solid var(--input-border)', borderRadius: 7, padding: '6px 9px', opacity: 0.5, background: 'var(--surface-2)', fontSize: 12, color: 'var(--text-3)' }}>{it.min != null && it.max != null ? `${it.min}–${it.max}` : '0'}</div>
                </div>
              )}
              {it.type === 'date' && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{it.label || '(дата)'}{it.required ? <span style={{ color: 'var(--danger)', marginLeft: 2 }}>*</span> : null}</div>
                  <div style={{ border: '1.5px solid var(--input-border)', borderRadius: 7, padding: '6px 9px', opacity: 0.5, background: 'var(--surface-2)', fontSize: 12, color: 'var(--text-3)' }}>дд.мм.гггг</div>
                </div>
              )}
              {it.hint && it.type !== 'heading' && it.type !== 'info' && (
                <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{it.hint}</div>
              )}
            </div>
          ))}
        </div>
      ))}
      {requireComment && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Комментарий <span style={{ color: 'var(--danger)' }}>*</span></div>
          <div style={{ border: '1.5px solid var(--input-border)', borderRadius: 7, padding: '6px 9px', minHeight: 48, opacity: 0.5, background: 'var(--surface-2)' }} />
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
        <div style={{ padding: '8px 18px', borderRadius: 8, background: 'var(--primary)', color: '#fff', fontSize: 13, fontWeight: 700, opacity: 0.7 }}>
          {actionLabel || 'Подтвердить'}
        </div>
      </div>
    </div>
  );
}

// ── Main editor ────────────────────────────────────────────────────────────────

export default function StageWindowEditor({ stageId, stageName, funnelName, allStages, onClose, onSaved }: Props) {
  const [items, setItems]             = useState<EditorItem[]>([]);
  const [actionLabel, setActionLabel] = useState('Подтвердить');
  const [reqComment, setReqComment]   = useState(false);
  const [loading, setLoading]         = useState(true);
  const [saving, setSaving]           = useState(false);
  const [err, setErr]                 = useState('');
  const [expandedId, setExpandedId]   = useState<string | null>(null);
  const [addTypeOpen, setAddTypeOpen] = useState(false);
  const [menuOpen, setMenuOpen]       = useState(false);
  const [copyFrom, setCopyFrom]       = useState('');
  const [copyOpen, setCopyOpen]       = useState(false);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [mobileTab, setMobileTab]     = useState<'edit' | 'preview'>('edit');

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  const menuRef  = useRef<HTMLDivElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 200, tolerance: 5 } }),
  );

  // Load full stage data
  useEffect(() => {
    api('GET', `/kviz/api/crm/funnel-stages/${stageId}`).then(({ ok, data }) => {
      if (!ok) { setErr('Не удалось загрузить этап'); setLoading(false); return; }
      const st = data as FullStage;
      setActionLabel(st.action_label || 'Подтвердить');
      setReqComment(st.require_comment ?? false);
      setItems((st.checklist ?? []).map(it => ({ ...it, _id: `${it.key}_${Math.random().toString(36).slice(2, 6)}` })));
      setLoading(false);
    }).catch(() => { setErr('Ошибка загрузки'); setLoading(false); });
  }, [stageId]);

  useEffect(() => {
    function outside(e: MouseEvent) { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); }
    if (menuOpen) document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [menuOpen]);

  function patchItem(id: string, patch: Partial<EditorItem>) {
    setItems(prev => prev.map(it => it._id === id ? { ...it, ...patch } : it));
  }

  function addItem(type: ItemType) {
    const item = newItem(type);
    setItems(prev => [...prev, item]);
    setExpandedId(item._id);
    setAddTypeOpen(false);
  }

  function deleteItem(id: string) {
    setItems(prev => prev.filter(it => it._id !== id));
    if (expandedId === id) setExpandedId(null);
  }

  function duplicateItem(id: string) {
    setItems(prev => {
      const idx = prev.findIndex(it => it._id === id);
      if (idx < 0) return prev;
      const src = prev[idx];
      const copy: EditorItem = { ...src, _id: `${src.key}_copy_${Date.now()}`, key: `${src.key}_copy` };
      return [...prev.slice(0, idx + 1), copy, ...prev.slice(idx + 1)];
    });
  }

  function moveItem(id: string, dir: -1 | 1) {
    setItems(prev => {
      const idx = prev.findIndex(it => it._id === id);
      const to  = idx + dir;
      if (to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[to]] = [next[to], next[idx]];
      return next;
    });
  }

  function handleDragEnd(e: DragEndEvent) {
    setActiveDragId(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    setItems(prev => {
      const from = prev.findIndex(it => it._id === active.id);
      const to   = prev.findIndex(it => it._id === over.id);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  async function save() {
    setSaving(true); setErr('');
    const checklist = items.map(({ _id: _, ...rest }) => rest);
    const { ok, data } = await api('PATCH', `/kviz/api/crm/funnel-stages/${stageId}`, {
      action_label: actionLabel, require_comment: reqComment, checklist,
    });
    setSaving(false);
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    toast.success('Сохранено');
    onSaved();
  }

  async function loadFromTable() {
    if (!await showConfirm(`Загрузить пункты этапа «${stageName}» из таблицы? Текущие пункты будут заменены.`)) return;
    const { ok, data } = await api('POST', `/kviz/api/crm/funnel-stages/${stageId}/reset-content`);
    if (!ok) { toast.error((data as Record<string,unknown>)?.error as string ?? 'Шаблон не найден'); return; }
    // Reload
    setLoading(true);
    const r = await api('GET', `/kviz/api/crm/funnel-stages/${stageId}`);
    if (r.ok) {
      const st = r.data as FullStage;
      setActionLabel(st.action_label || 'Подтвердить');
      setReqComment(st.require_comment ?? false);
      setItems((st.checklist ?? []).map(it => ({ ...it, _id: `${it.key}_${Math.random().toString(36).slice(2, 6)}` })));
    }
    setLoading(false);
    toast.success('Загружено из таблицы');
  }

  async function doCopyFrom() {
    if (!copyFrom) return;
    const { ok, data } = await api('GET', `/kviz/api/crm/funnel-stages/${copyFrom}`);
    if (!ok) { toast.error('Не удалось загрузить этап'); return; }
    const src = data as FullStage;
    const copied = (src.checklist ?? []).map(it => ({ ...it, _id: `${it.key}_${Math.random().toString(36).slice(2, 6)}` }));
    setItems(copied);
    setCopyOpen(false);
    setCopyFrom('');
    toast.success('Пункты скопированы');
  }

  async function clearItems() {
    if (!await showConfirm('Очистить все пункты этапа?')) return;
    setItems([]);
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  const overlay: React.CSSProperties = {
    position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.4)',
    display: 'flex', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'center',
    padding: isMobile ? 0 : 16,
  };

  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 1 }}>{funnelName}</div>
        <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stageName}</div>
      </div>
      <div ref={menuRef} style={{ position: 'relative' }}>
        <button onClick={() => setMenuOpen(v => !v)}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-3)', padding: '0 4px', lineHeight: 1 }}>⋯</button>
        {menuOpen && (
          <div style={{ position: 'absolute', right: 0, top: '100%', zIndex: 400, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', minWidth: 200, padding: 4 }}>
            <div onClick={() => { setMenuOpen(false); loadFromTable(); }} style={mStyle}>Загрузить из таблицы</div>
            <div onClick={() => { setMenuOpen(false); setCopyOpen(true); }} style={mStyle}>Скопировать из этапа...</div>
            <div onClick={() => { setMenuOpen(false); clearItems(); }} style={{ ...mStyle, color: 'var(--danger)' }}>Очистить пункты</div>
          </div>
        )}
      </div>
      <button onClick={onClose}
        style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 7, padding: '6px 14px', fontSize: 13, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit' }}>
        Отмена
      </button>
      <button onClick={save} disabled={saving}
        style={{ background: 'var(--primary)', border: 'none', borderRadius: 7, padding: '7px 18px', fontSize: 13, fontWeight: 700, cursor: saving ? 'default' : 'pointer', color: '#fff', fontFamily: 'inherit', opacity: saving ? 0.7 : 1 }}>
        {saving ? 'Сохранение...' : 'Сохранить'}
      </button>
    </div>
  );

  const stageSettings = (
    <div style={{ padding: '10px 0', borderBottom: '1px solid var(--border)', marginBottom: 10 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 180px' }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Кнопка действия</div>
          <input value={actionLabel} onChange={e => setActionLabel(e.target.value)} maxLength={30} style={inpStyle} placeholder="Подтвердить" />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, color: 'var(--text)', cursor: 'pointer', flexShrink: 0, paddingBottom: 8 }}>
          <input type="checkbox" checked={reqComment} onChange={e => setReqComment(e.target.checked)} />
          Комментарий обязателен
        </label>
      </div>
    </div>
  );

  const itemList = (
    <div style={{ flex: 1, overflowY: 'auto', paddingRight: 2 }}>
      {loading ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>Загрузка...</div>
      ) : (
        <>
          <DndContext sensors={sensors}
            onDragStart={({ active }: DragStartEvent) => setActiveDragId(active.id as string)}
            onDragEnd={handleDragEnd}
            onDragCancel={() => setActiveDragId(null)}>
            {items.map(it => (
              <SortableItemRow key={it._id} item={it} isExpanded={expandedId === it._id} activeId={activeDragId}
                onToggle={() => setExpandedId(prev => prev === it._id ? null : it._id)}
                onDelete={() => deleteItem(it._id)}
                onDuplicate={() => duplicateItem(it._id)}
                onMoveUp={() => moveItem(it._id, -1)}
                onMoveDown={() => moveItem(it._id, 1)}
                onPatch={patch => patchItem(it._id, patch)}
                allItems={items} isMobile={isMobile}
              />
            ))}
            <DragOverlay>
              {activeDragId && items.find(it => it._id === activeDragId) && (
                <div style={{ background: 'var(--surface)', border: '1.5px solid var(--primary)', borderRadius: 8, padding: '8px 12px', fontSize: 13, boxShadow: '0 4px 12px rgba(0,0,0,0.15)' }}>
                  {items.find(it => it._id === activeDragId)?.label || '...'}
                </div>
              )}
            </DragOverlay>
          </DndContext>

          {items.length < 40 && (
            <div style={{ position: 'relative', marginTop: 8 }}>
              <button onClick={() => setAddTypeOpen(v => !v)}
                style={{ width: '100%', padding: '8px', border: '1.5px dashed var(--border)', borderRadius: 8, background: 'transparent', cursor: 'pointer', fontSize: 13, fontWeight: 600, color: 'var(--primary)', fontFamily: 'inherit' }}>
                + Добавить пункт
              </button>
              {addTypeOpen && (
                <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', zIndex: 300, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, boxShadow: '0 6px 24px rgba(0,0,0,0.14)', padding: 12, marginTop: 4 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2,1fr)' : 'repeat(3,1fr)', gap: 6 }}>
                    {TYPE_META.map(tm => (
                      <button key={tm.type} onClick={() => addItem(tm.type)}
                        style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface)', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span style={{ display: 'inline-flex', color: 'var(--primary)', flexShrink: 0 }}><Icon icon={tm.icon} size={16} /></span>
                          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{tm.name}</span>
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{tm.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {items.length >= 40 && (
            <div style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'center', marginTop: 8 }}>Максимум 40 пунктов</div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div style={overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{
        background: 'var(--surface)', borderRadius: isMobile ? 0 : 14,
        width: isMobile ? '100%' : 'min(1100px, calc(100vw - 32px))',
        height: isMobile ? '100dvh' : 'min(90vh, 820px)',
        display: 'flex', flexDirection: 'column',
        boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
        fontFamily: "'Manrope',system-ui,sans-serif",
        overflow: 'hidden',
      }}>
        {header}

        {err && <div style={{ background: 'var(--danger)', color: '#fff', fontSize: 12, padding: '6px 18px', flexShrink: 0 }}>{err}</div>}

        {/* Mobile tabs */}
        {isMobile && (
          <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
            {(['edit', 'preview'] as const).map(t => (
              <button key={t} onClick={() => setMobileTab(t)}
                style={{ flex: 1, padding: '9px 0', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: mobileTab === t ? 700 : 500, color: mobileTab === t ? 'var(--primary)' : 'var(--text-2)', borderBottom: mobileTab === t ? '2px solid var(--primary)' : '2px solid transparent', marginBottom: -1 }}>
                {t === 'edit' ? 'Настройка' : 'Предпросмотр'}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', gap: 0, minHeight: 0 }}>
          {/* Left: editor */}
          {(!isMobile || mobileTab === 'edit') && (
            <div style={{ flex: isMobile ? 1 : '0 0 54%', display: 'flex', flexDirection: 'column', padding: '12px 18px', overflow: 'hidden', borderRight: isMobile ? 'none' : '1px solid var(--border)' }}>
              {stageSettings}
              {itemList}
            </div>
          )}
          {/* Right: preview */}
          {(!isMobile || mobileTab === 'preview') && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '12px 18px', overflow: 'hidden' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 10 }}>Предпросмотр</div>
              <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
                <div style={{ background: 'var(--surface-2)', borderRadius: 10, padding: '14px 16px', border: '1px solid var(--border)' }}>
                  <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12, color: 'var(--text)' }}>Перейти: {stageName}</div>
                  <StagePreview items={items} actionLabel={actionLabel} requireComment={reqComment} />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Copy-from dialog */}
      {copyOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1400, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 24, maxWidth: 360, width: '100%' }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>Скопировать пункты из этапа</div>
            <select value={copyFrom} onChange={e => setCopyFrom(e.target.value)} style={{ ...inpStyle, marginBottom: 14 }}>
              <option value="">— выберите этап —</option>
              {allStages.filter(s => s.id !== stageId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => { setCopyOpen(false); setCopyFrom(''); }} style={{ padding: '7px 16px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Отмена</button>
              <button onClick={doCopyFrom} disabled={!copyFrom} style={{ padding: '7px 16px', border: 'none', borderRadius: 7, background: 'var(--primary)', color: '#fff', cursor: copyFrom ? 'pointer' : 'default', fontFamily: 'inherit', fontSize: 13, fontWeight: 700, opacity: copyFrom ? 1 : 0.5 }}>Скопировать</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
