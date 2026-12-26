import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { apiGet, apiPost, apiPatch, apiDelete } from '../../../api';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import { Icon } from '../../../components/ui/Icon';
import { Tip } from '../../../components/Tip';
import { DocLinkText, copyDocLink } from '../../../components/DocLinkChip';
import { getCurrentUser } from '../../../lib/currentUser';
import type { LucideIcon } from 'lucide-react';
import {
  Check, X, Send, Eye, EyeOff, Archive, Copy, Activity,
  MessageSquare, PlusCircle, Move, UserPlus, Calendar,
  Edit2, CheckSquare, CheckCircle, Paperclip, Tag,
  AlignLeft, ChevronDown, ChevronRight, Trash2, Link2, Image as ImageIcon,
} from 'lucide-react';

interface CardFile {
  path: string;
  name: string;
  mime: string;
  size: number;
  by: string;
  at: string;
}

interface CardDetail {
  id: string;
  column_id: string;
  column_title: string;
  board_id: string | null;
  title: string;
  description: string | null;
  priority: 'high' | 'medium' | 'low';
  due_at: string | null;
  start_at: string | null;
  remind_before_min: number | null;
  repeat_rule: Record<string, unknown> | null;
  is_done: boolean;
  is_archived: boolean;
  check_result: boolean;
  review_requested_at: string | null;
  lead_id: string | null;
  lead_name: string | null;
  created_by: string;
  created_by_name?: string;
  created_at?: string;
  source: string;
  files?: CardFile[];
  assignees: { id: string; name: string }[];
  labels: { id: string; title: string; color: string }[];
  checklists: Checklist[];
  events: CardEvent[];
  watchers: { id: string; name: string }[];
  watching: boolean;
}

interface Checklist {
  id: string;
  title: string;
  items: ChecklistItem[];
}

interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
  sort: number;
}

interface CardEvent {
  id: string;
  kind: string;
  text: string | null;
  created_at: string;
  user_name: string;
}

interface StaffMember {
  id: string;
  display_name: string | null;
  login: string;
}

interface ColItem {
  id: string;
  name: string;
  sort?: number;
  is_done?: boolean;
  is_archived?: boolean;
}

interface LabelItem {
  id: string;
  title: string;
  color: string;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const PRIORITY_COLORS = { high: '#EF4444', medium: '#F59E0B', low: 'var(--text-3)' };
const PRIORITY_LABELS = { high: 'Высокий', medium: 'Средний', low: 'Низкий' };

const EVENT_KIND_ICONS: Record<string, LucideIcon> = {
  comment:    MessageSquare,
  created:    PlusCircle,
  moved:      Move,
  assigned:   UserPlus,
  due:        Calendar,
  edited:     Edit2,
  checklist:  CheckSquare,
  archived:   Archive,
  done:       CheckCircle,
  attachment: Paperclip,
  label:      Tag,
};

const DESC_COLLAPSE_LEN = 400;
type PickerType = 'assignee' | 'watcher' | 'label' | 'due' | 'move' | null;

export default function CardWindow({ cardId, canEdit, canStatus, canTemplates, onClose }: {
  cardId: string;
  canEdit: boolean;
  canStatus: boolean;
  canTemplates?: boolean;
  onClose: () => void;
}) {
  const [card, setCard] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [comment, setComment] = useState('');
  const [commenting, setCommenting] = useState(false);
  const [editTitle, setEditTitle] = useState(false);
  const [titleVal, setTitleVal] = useState('');
  const [editDesc, setEditDesc] = useState(false);
  const [descVal, setDescVal] = useState('');
  const [descExpanded, setDescExpanded] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [newChecklistTitle, setNewChecklistTitle] = useState('');
  const [addingChecklist, setAddingChecklist] = useState(false);
  const [showChecklistInput, setShowChecklistInput] = useState(false);
  const [newItemTexts, setNewItemTexts] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnComment, setReturnComment] = useState('');
  const [commentFiles, setCommentFiles] = useState<File[]>([]);
  const commentFileInputRef = useRef<HTMLInputElement>(null);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [allColumns, setAllColumns] = useState<ColItem[]>([]);
  const [allLabels, setAllLabels] = useState<LabelItem[]>([]);
  const [pickerType, setPickerType] = useState<PickerType>(null);
  const [tabView, setTabView] = useState<'comments' | 'history'>('comments');
  const [moreOpen, setMoreOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const descRef  = useRef<HTMLTextAreaElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function load(silent = false) {
    if (!silent) { setLoading(true); setLoadError(null); }
    try {
      const data = await apiGet<CardDetail>(`/api/tasks/cards/${cardId}`);
      if (data) {
        setCard(data);
        // Don't overwrite user's in-progress edits
        setTitleVal(prev => editTitle ? prev : data.title);
        setDescVal(prev => editDesc ? prev : (data.description ?? ''));
        if (data.board_id) {
          apiGet<{ columns: ColItem[] }>(`/api/tasks/columns?board_id=${data.board_id}`)
            .then(r => { if (r?.columns) setAllColumns(r.columns.filter(c => !c.is_archived)); })
            .catch(() => {});
        }
      } else if (!silent) {
        setLoadError('Не удалось загрузить задачу');
      }
    } catch (e) {
      if (!silent) setLoadError((e as Error).message || 'Ошибка загрузки');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    load();
    apiGet<{ staff: StaffMember[] }>('/api/tasks/staff')
      .then(r => { if (r?.staff) setStaff(r.staff); })
      .catch(() => {});
    apiGet<LabelItem[]>('/api/tasks/labels')
      .then(r => { if (Array.isArray(r)) setAllLabels(r); })
      .catch(() => {});
  }, [cardId]);

  useEffect(() => { if (editTitle && titleRef.current) titleRef.current.focus(); }, [editTitle]);
  useEffect(() => { if (editDesc && descRef.current) descRef.current.focus(); }, [editDesc]);

  // close pickers on outside click
  useEffect(() => {
    if (!pickerType && !moreOpen) return;
    function handler(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerType(null);
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [pickerType, moreOpen]);

  async function patch(body: Record<string, unknown>) {
    try {
      await apiPatch(`/api/tasks/cards/${cardId}`, body);
    } catch (e) { toast.error((e as Error).message || 'Не удалось сохранить'); return false; }
    await load(true);
    return true;
  }

  async function saveTitle() {
    if (!titleVal.trim()) return;
    await patch({ title: titleVal.trim() });
    setEditTitle(false);
  }

  async function saveDesc() {
    await patch({ description: descVal || null });
    setEditDesc(false);
  }

  async function toggleDone() {
    if (!canStatus) return;
    await patch({ is_done: !card!.is_done });
  }

  async function postComment() {
    if (!comment.trim() && commentFiles.length === 0) return;
    setCommenting(true);
    // Upload pending files first, collect names for comment text
    let text = comment.trim();
    for (const f of commentFiles) {
      await uploadFile(f);
      if (text) text += '\n';
      text += `📎 ${f.name}`;
    }
    setCommentFiles([]);
    if (!text) { setCommenting(false); return; }
    const res = await apiPost<{ ok: boolean }>(`/api/tasks/cards/${cardId}/events`, { kind: 'comment', body: text });
    setCommenting(false);
    if (res?.ok) { setComment(''); load(true); } else toast.error('Не удалось отправить');
  }

  async function deleteComment(eventId: string) {
    const ok = await showConfirm('Удалить комментарий?');
    if (!ok) return;
    const res = await apiDelete<{ ok: boolean }>(`/api/tasks/events/${eventId}`);
    if (res?.ok) load(true); else toast.error('Не удалось удалить');
  }

  async function toggleWatch() {
    if (!card) return;
    if (card.watching) {
      await apiDelete(`/api/tasks/cards/${cardId}/watch`);
    } else {
      await apiPost(`/api/tasks/cards/${cardId}/watch`, {});
    }
    load(true);
  }

  async function toggleCheckItem(clId: string, itemId: string, done: boolean) {
    // optimistic update
    setCard(c => c ? { ...c, checklists: c.checklists.map(cl =>
      cl.id === clId ? { ...cl, items: cl.items.map(it => it.id === itemId ? { ...it, done } : it) } : cl
    ) } : c);
    await apiPatch(`/api/tasks/items/${itemId}`, { done });
    load(true);
  }

  async function addChecklistItem(clId: string, extraTexts?: string[]) {
    const texts = extraTexts ?? [(newItemTexts[clId] ?? '').trim()];
    const valid = texts.map(t => t.trim()).filter(Boolean);
    if (!valid.length) return;
    if (!extraTexts) setNewItemTexts(p => ({ ...p, [clId]: '' }));
    await apiPost<{ ok: boolean; ids?: string[] }>(`/api/tasks/checklists/${clId}/items`,
      valid.length === 1 ? { text: valid[0] } : { texts: valid });
    load(true);
  }

  function handleItemPaste(clId: string, e: React.ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text');
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length <= 1) return; // let normal paste handle single-line
    e.preventDefault();
    void addChecklistItem(clId, lines);
  }

  async function addChecklist() {
    if (!newChecklistTitle.trim()) return;
    setAddingChecklist(true);
    const res = await apiPost<{ ok: boolean }>(`/api/tasks/cards/${cardId}/checklists`, { title: newChecklistTitle.trim() });
    setAddingChecklist(false);
    if (res?.ok) { setNewChecklistTitle(''); setShowChecklistInput(false); load(true); }
    else toast.error('Не удалось создать чеклист');
  }

  async function archiveCard() {
    const ok = await showConfirm('Перенести карточку в архив?');
    if (!ok) return;
    const res = await apiPatch<{ ok: boolean }>(`/api/tasks/cards/${cardId}`, { is_archived: true });
    if (res?.ok) { onClose(); } else toast.error('Не удалось архивировать');
  }

  async function saveAsTemplate() {
    await apiPost(`/api/tasks/cards/${cardId}/save-as-template`, { template_name: card!.title })
      .then(() => toast.success('Шаблон сохранён'))
      .catch(() => toast.error('Не удалось сохранить шаблон'));
  }

  async function startCard() {
    const sortedNonDone = [...allColumns].filter(c => !c.is_done).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
    const inProgressCol = sortedNonDone[1]; // second non-done column
    if (!inProgressCol || card!.column_id === inProgressCol.id) return;
    await patch({ column_id: inProgressCol.id, start_at: new Date().toISOString() });
  }

  async function finishCard() {
    // Server moves card to is_done column (or back to first) based on the PATCH
    await patch({ is_done: !card!.is_done });
  }

  async function toggleAssignee(staffId: string) {
    if (!card) return;
    const ids = card.assignees.map(a => a.id);
    const next = ids.includes(staffId) ? ids.filter(id => id !== staffId) : [...ids, staffId];
    await patch({ assignee_ids: next });
  }

  async function toggleWatcher(staffId: string) {
    if (!card) return;
    const ids = card.watchers.map(w => w.id);
    const next = ids.includes(staffId) ? ids.filter(id => id !== staffId) : [...ids, staffId];
    await patch({ watcher_ids: next });
  }

  async function toggleLabel(labelId: string) {
    if (!card) return;
    const ids = card.labels.map(l => l.id);
    const next = ids.includes(labelId) ? ids.filter(id => id !== labelId) : [...ids, labelId];
    await patch({ label_ids: next });
  }

  async function compressImage(file: File): Promise<File> {
    if (!file.type.startsWith('image/') || file.size < 800 * 1024) return file;
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const MAX = 1600;
        let { width, height } = img;
        if (width > MAX || height > MAX) {
          const scale = Math.min(MAX / width, MAX / height);
          width = Math.round(width * scale); height = Math.round(height * scale);
        }
        const c = document.createElement('canvas');
        c.width = width; c.height = height;
        c.getContext('2d')!.drawImage(img, 0, 0, width, height);
        c.toBlob(blob => {
          URL.revokeObjectURL(img.src);
          if (!blob || blob.size >= file.size) { resolve(file); return; }
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.82);
      };
      img.onerror = () => resolve(file);
      img.src = URL.createObjectURL(file);
    });
  }

  async function uploadFile(file: File) {
    const toSend = await compressImage(file);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', toSend);
      const res = await fetch(`/kviz/api/tasks/cards/${cardId}/files`, { method: 'POST', body: fd, credentials: 'include' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: string };
        toast.error(err.error ?? 'Ошибка загрузки');
      } else {
        await load(true);
      }
    } catch { toast.error('Ошибка загрузки'); }
    finally { setUploading(false); }
  }

  async function uploadFiles(files: FileList | File[]) {
    const arr = Array.from(files).slice(0, 10);
    if (Array.from(files).length > 10) toast.error('Максимум 10 файлов за раз');
    for (const f of arr) await uploadFile(f);
  }

  async function acceptReview() {
    await patch({ review_accept: true });
  }

  async function returnReview() {
    if (!returnComment.trim()) return;
    const ok = await patch({ review_return: true, comment: returnComment.trim() });
    if (ok) { setReturnOpen(false); setReturnComment(''); }
  }

  async function downloadFile(filePath: string, name: string) {
    const fname = filePath.split('/').pop()!;
    const res = await apiGet<{ url: string }>(`/api/tasks/cards/${cardId}/files/${fname}`);
    if (res?.url) {
      const a = document.createElement('a');
      a.href = res.url;
      a.download = name;
      a.click();
    }
  }

  async function deleteFile(filePath: string, name: string) {
    const ok = await showConfirm(`Удалить файл «${name}»?`);
    if (!ok) return;
    const fname = filePath.split('/').pop()!;
    const res = await apiDelete<{ ok: boolean }>(`/api/tasks/cards/${cardId}/files/${fname}`);
    if (res?.ok) load(true); else toast.error('Не удалось удалить');
  }

  async function moveToColumn(colId: string) {
    if (!card || colId === card.column_id) { setPickerType(null); return; }
    setPickerType(null);
    await patch({ column_id: colId });
  }

  const togglePicker = useCallback((type: PickerType) => {
    setPickerType(prev => prev === type ? null : type);
  }, []);

  const dialogShell = (children: React.ReactNode) => (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 999 }} />
        <Dialog.Content style={{ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', zIndex: 1000, padding: 32, background: 'var(--surface)', borderRadius: 20, boxShadow: 'var(--shadow-modal)', color: 'var(--text-2)', textAlign: 'center', minWidth: 260 }}>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );

  if (loading) return dialogShell('Загрузка…');
  if (loadError || !card) return dialogShell(
    <>
      <div style={{ color: 'var(--danger,#ef4444)', marginBottom: 12 }}>{loadError || 'Задача не найдена'}</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
        <button className="btn-primary" onClick={load}>Повторить</button>
        <button className="btn-ghost" onClick={onClose}>Закрыть</button>
      </div>
    </>
  );

  const doneChk = card.checklists.flatMap(c => c.items).filter(i => i.done).length;
  const totalChk = card.checklists.flatMap(c => c.items).length;
  const comments = card.events.filter(e => e.kind === 'comment');
  const events = card.events.filter(e => e.kind !== 'comment');
  const descLong = (card.description?.length ?? 0) > DESC_COLLAPSE_LEN;
  const descDisplay = descLong && !descExpanded
    ? (card.description ?? '').slice(0, DESC_COLLAPSE_LEN) + '…'
    : (card.description ?? '');

  const sortedNonDoneCols = [...allColumns].filter(c => !c.is_done).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const firstCol = sortedNonDoneCols[0];
  const inProgressCol = sortedNonDoneCols[1];
  const isAlreadyDone = card.is_done;
  // Show "Начать" only when in first column and there is a second column to move to
  const showStart = !!inProgressCol && card.column_id === firstCol?.id && !isAlreadyDone && canStatus;

  const staffName = (s: StaffMember) => s.display_name ?? s.login;

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 999 }} />
        <Dialog.Content
          aria-label={card.title}
          onPaste={e => {
            if (!canEdit) return;
            const files = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith('image/'));
            if (files.length) { e.preventDefault(); uploadFiles(files); }
          }}
          style={window.innerWidth <= 640 ? {
            position: 'fixed', inset: 0,
            width: '100%', height: '100%', height: '100dvh' as string,
            borderRadius: 0, boxShadow: 'none',
            background: 'var(--surface)',
            display: 'flex', flexDirection: 'column',
            overflow: 'hidden', zIndex: 1000,
          } : {
            position: 'fixed', top: '50%', left: '50%',
            transform: 'translate(-50%,-50%)',
            width: 'min(1040px, 96vw)',
            height: 'min(780px, 92dvh)',
            borderRadius: 20,
            boxShadow: 'var(--shadow-modal)',
            background: 'var(--surface)',
            display: 'flex', flexDirection: 'column',
            overflow: 'hidden',
            zIndex: 1000,
          }}
        >
          {/* ── Header: title + close ── */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 20px 10px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              {editTitle ? (
                <input
                  ref={titleRef}
                  value={titleVal}
                  onChange={e => setTitleVal(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveTitle(); if (e.key === 'Escape') { setEditTitle(false); setTitleVal(card.title); } }}
                  onBlur={saveTitle}
                  style={{ width: '100%', fontSize: 20, fontWeight: 800, padding: '2px 6px', border: '1.5px solid var(--primary)', borderRadius: 7, background: 'var(--input-bg)', color: 'var(--text)', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
                />
              ) : (
                <h2
                  onClick={() => canEdit && setEditTitle(true)}
                  style={{ margin: 0, fontSize: 20, fontWeight: 800, color: card.is_done ? 'var(--text-3)' : 'var(--text)', cursor: canEdit ? 'pointer' : 'default', textDecoration: card.is_done ? 'line-through' : 'none', lineHeight: 1.3, wordBreak: 'break-word' }}
                >
                  {card.title}
                </h2>
              )}
              {card.lead_name && <div style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 500, marginTop: 3 }}>{card.lead_name}</div>}
              {card.review_requested_at && (
                <span style={{ display: 'inline-flex', alignItems: 'center', marginTop: 4, background: 'color-mix(in srgb, var(--warning, #f59e0b) 15%, transparent)', color: 'var(--warning, #f59e0b)', fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 20, border: '1px solid var(--warning, #f59e0b)' }}>
                  Ждёт проверки
                </span>
              )}
            </div>
            <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 4, borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Icon icon={X} size={18} />
            </button>
          </div>

          {/* ── Body ── */}
          <div className="card-window-body">
            {/* Left main column */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>

              {/* Description */}
              <section>
                <SectionHead icon={AlignLeft} label="Описание" extra={
                  canEdit ? (
                    <button onClick={() => setEditDesc(true)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 12, padding: '2px 6px', borderRadius: 5, fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Icon icon={Edit2} size={12} /> Изменить
                    </button>
                  ) : undefined
                } />
                {editDesc ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <textarea
                      ref={descRef}
                      value={descVal}
                      onChange={e => setDescVal(e.target.value)}
                      rows={5}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', resize: 'vertical', outline: 'none', boxSizing: 'border-box' }}
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button onClick={saveDesc} style={btnPrimary}>Сохранить</button>
                      <button onClick={() => { setEditDesc(false); setDescVal(card.description ?? ''); }} style={btnSecondary}>Отмена</button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div
                      onClick={() => canEdit && setEditDesc(true)}
                      style={{ fontSize: 13, color: card.description ? 'var(--text)' : 'var(--text-3)', cursor: canEdit ? 'pointer' : 'default', padding: '8px 10px', borderRadius: 8, border: '1px solid transparent', transition: 'border-color .15s', lineHeight: 1.6, whiteSpace: 'pre-wrap', minHeight: 36 }}
                      onMouseEnter={e => canEdit && (e.currentTarget.style.borderColor = 'var(--line)')}
                      onMouseLeave={e => (e.currentTarget.style.borderColor = 'transparent')}
                    >
                      {descDisplay || (canEdit ? 'Нажмите, чтобы добавить описание…' : '—')}
                    </div>
                    {descLong && (
                      <button onClick={() => setDescExpanded(v => !v)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 12, padding: '4px 10px', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Icon icon={ChevronDown} size={12} style={{ transform: descExpanded ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} />
                        {descExpanded ? 'Скрыть' : 'Показать больше'}
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Add checklist input */}
              {canEdit && (
                <div>
                  <button
                    onClick={() => setShowChecklistInput(v => !v)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontSize: 12, fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 5, padding: '4px 0' }}
                  >
                    <Icon icon={CheckSquare} size={13} />
                    + Добавить чек-лист
                  </button>
                  {showChecklistInput && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                      <input
                        autoFocus
                        value={newChecklistTitle}
                        onChange={e => setNewChecklistTitle(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') addChecklist(); if (e.key === 'Escape') setShowChecklistInput(false); }}
                        placeholder="Название чек-листа…"
                        style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none' }}
                      />
                      <button onClick={addChecklist} disabled={addingChecklist || !newChecklistTitle.trim()} style={{ ...btnSmall, opacity: addingChecklist || !newChecklistTitle.trim() ? 0.5 : 1 }}>Создать</button>
                    </div>
                  )}
                </div>
              )}

              {/* Checklists */}
              {card.checklists.map(cl => (
                <section key={cl.id}>
                  <SectionHead icon={CheckSquare} label={cl.title} extra={cl.items.length > 0 ? `${cl.items.filter(i => i.done).length}/${cl.items.length}` : undefined} />
                  {cl.items.length > 0 && (
                    <div style={{ marginBottom: 8, height: 4, borderRadius: 4, background: 'var(--line)', overflow: 'hidden' }}>
                      <div style={{ width: `${Math.round(cl.items.filter(i => i.done).length / cl.items.length * 100)}%`, height: '100%', background: 'var(--primary)', transition: 'width .3s' }} />
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {cl.items.map(item => (
                      <div key={item.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0' }}>
                        <input type="checkbox" checked={item.done} onChange={e => toggleCheckItem(cl.id, item.id, e.target.checked)} disabled={!canEdit} style={{ marginTop: 2, flexShrink: 0, accentColor: 'var(--primary)', cursor: canEdit ? 'pointer' : 'default' }} />
                        <span style={{ fontSize: 13, color: item.done ? 'var(--text-3)' : 'var(--text)', textDecoration: item.done ? 'line-through' : 'none' }}>{item.text}</span>
                      </div>
                    ))}
                    {canEdit && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                        <Tip id="tasks.checklist_paste">
                          <input
                            value={newItemTexts[cl.id] ?? ''}
                            onChange={e => setNewItemTexts(p => ({ ...p, [cl.id]: e.target.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') addChecklistItem(cl.id); }}
                            onPaste={e => handleItemPaste(cl.id, e)}
                            placeholder="Новый пункт…"
                            style={{ flex: 1, padding: '5px 10px', borderRadius: 7, border: '1px solid var(--line)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', outline: 'none' }}
                          />
                        </Tip>
                        <button onClick={() => addChecklistItem(cl.id)} style={btnSmall}>+</button>
                      </div>
                    )}
                  </div>
                </section>
              ))}

              {/* Вложения */}
              <Tip id="tasks.card.files">
                <section
                  onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={e => { e.preventDefault(); setDragOver(false); if (canEdit && e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files); }}
                  style={{ border: `2px dashed ${dragOver ? 'var(--primary)' : 'transparent'}`, borderRadius: 10, transition: 'border-color .15s', padding: dragOver ? 6 : 0 }}
                >
                  <SectionHead icon={Paperclip} label={`Вложения${(card.files?.length ?? 0) > 0 ? ` (${card.files!.length})` : ''}`} extra={
                    canEdit ? (
                      <button onClick={() => fileInputRef.current?.click()} disabled={uploading}
                        style={{ background: 'none', border: 'none', cursor: uploading ? 'default' : 'pointer', color: 'var(--primary)', fontSize: 12, padding: '2px 6px', borderRadius: 5, fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4, opacity: uploading ? 0.6 : 1 }}>
                        {uploading ? 'Загрузка…' : '+ Прикрепить'}
                      </button>
                    ) : undefined
                  } />
                  <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }} onChange={e => { if (e.target.files?.length) uploadFiles(e.target.files); e.target.value = ''; }} />
                  {(card.files ?? []).length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {(card.files ?? []).map(f => {
                        const isImg = f.mime.startsWith('image/');
                        return (
                          <div key={f.path} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '4px 6px', borderRadius: 7, background: 'var(--bg)' }}>
                            <Icon icon={isImg ? ImageIcon : Paperclip} size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                            <button onClick={() => downloadFile(f.path, f.name)}
                              style={{ flex: 1, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: 12, color: 'var(--primary)', fontFamily: 'inherit', padding: 0, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {f.name}
                            </button>
                            <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{formatBytes(f.size)}</span>
                            {canEdit && (
                              <button onClick={() => deleteFile(f.path, f.name)}
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 2, display: 'flex', borderRadius: 4 }}>
                                <Icon icon={Trash2} size={12} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-3)', padding: '2px 2px' }}>
                      {canEdit ? 'Перетащите, вставьте (Ctrl+V) или нажмите «+ Прикрепить»' : 'Нет вложений'}
                    </div>
                  )}
                </section>
              </Tip>

              {/* Action buttons: Начать / Завершить / Ещё */}
              {(canStatus || canEdit) && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, paddingTop: 4 }}>
                  {showStart && (
                    <Tip id="tasks.card.start">
                      <button onClick={startCard} style={{ ...btnPrimary, fontSize: 13, padding: '8px 18px' }}>
                        Начать
                      </button>
                    </Tip>
                  )}
                  {canStatus && (
                    <Tip id="tasks.card.done">
                      <button
                        onClick={finishCard}
                        style={{ ...btnPrimary, fontSize: 13, padding: '8px 18px', background: isAlreadyDone ? 'var(--text-2)' : 'var(--success, #22c55e)' }}
                      >
                        {isAlreadyDone ? 'Снять с готовых' : 'Завершить'}
                      </button>
                    </Tip>
                  )}
                  {canEdit && (
                    <div style={{ position: 'relative' }} ref={moreRef}>
                      <button
                        onClick={() => setMoreOpen(o => !o)}
                        style={{ ...btnSecondary, fontSize: 13, padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 4 }}
                      >
                        Ещё <Icon icon={ChevronDown} size={12} />
                      </button>
                      {moreOpen && (
                        <div style={{ ...pickerPanel, left: 0, minWidth: 200 }}>
                          <button onClick={() => { setMoreOpen(false); togglePicker('move'); }} style={pickerItemStyle}>
                            <Icon icon={Move} size={13} style={{ marginRight: 6 }} /> Переместить…
                          </button>
                          <button onClick={() => { setMoreOpen(false); void copyDocLink('task', cardId).then(() => toast.success('Ссылка скопирована')); }} style={pickerItemStyle}>
                            <Icon icon={Link2} size={13} style={{ marginRight: 6 }} /> Копировать ссылку
                          </button>
                          <button onClick={() => { setMoreOpen(false); void toggleWatch(); }} style={{ ...pickerItemStyle, color: card.watching ? 'var(--primary)' : 'var(--text)' }}>
                            <Icon icon={card.watching ? EyeOff : Eye} size={13} style={{ marginRight: 6 }} />
                            {card.watching ? 'Отписаться' : 'Следить'}
                          </button>
                          <button onClick={() => { setMoreOpen(false); void archiveCard(); }} style={pickerItemStyle}>
                            <Icon icon={Archive} size={13} style={{ marginRight: 6 }} /> В архив
                          </button>
                          {canTemplates && (
                            <button onClick={() => { setMoreOpen(false); void saveAsTemplate(); }} style={pickerItemStyle}>
                              <Icon icon={Copy} size={13} style={{ marginRight: 6 }} /> Сохранить как шаблон
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {/* Move picker popover (triggered from Ещё > Переместить) */}
                  {pickerType === 'move' && (
                    <div style={{ position: 'relative' }} ref={pickerRef}>
                      <div style={{ ...pickerPanel, top: 0, left: 0, position: 'absolute', zIndex: 60 }}>
                        {allColumns.filter(c => c.id !== card.column_id).map(c => (
                          <button key={c.id} onClick={() => moveToColumn(c.id)} style={pickerItemStyle}>
                            {c.name}
                            {c.is_done && <span style={{ fontSize: 10, color: 'var(--primary)', marginLeft: 4 }}>✓</span>}
                          </button>
                        ))}
                        {allColumns.filter(c => c.id !== card.column_id).length === 0 && (
                          <div style={{ fontSize: 12, color: 'var(--text-3)', padding: '6px 10px' }}>Нет других колонок</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Review result: accept / return for author */}
              {card.review_requested_at && card.created_by === getCurrentUser() && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, padding: '4px 0' }}>
                  <button onClick={acceptReview} style={{ ...btnPrimary, fontSize: 13, padding: '8px 18px', background: 'var(--success, #22c55e)' }}>
                    Принять
                  </button>
                  <button onClick={() => setReturnOpen(true)} style={{ ...btnSecondary, fontSize: 13, padding: '8px 18px' }}>
                    Вернуть…
                  </button>
                </div>
              )}
              {returnOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px', background: 'var(--bg)', borderRadius: 10, border: '1px solid var(--line)' }}>
                  <textarea
                    autoFocus
                    value={returnComment}
                    onChange={e => setReturnComment(e.target.value)}
                    placeholder="Причина возврата (обязательно)…"
                    rows={3}
                    style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--line)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', resize: 'none', outline: 'none', boxSizing: 'border-box' }}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={returnReview} disabled={!returnComment.trim()} style={{ ...btnPrimary, fontSize: 12, opacity: returnComment.trim() ? 1 : 0.5 }}>Вернуть</button>
                    <button onClick={() => { setReturnOpen(false); setReturnComment(''); }} style={{ ...btnSecondary, fontSize: 12 }}>Отмена</button>
                  </div>
                </div>
              )}

              {/* Tabs: Комментарии / История */}
              <div style={{ borderBottom: '2px solid var(--line)', display: 'flex', gap: 0, marginTop: 8 }}>
                {(['comments', 'history'] as const).map(t => (
                  <button key={t} onClick={() => setTabView(t)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                      fontWeight: 700, fontSize: 13, padding: '6px 14px', color: tabView === t ? 'var(--primary)' : 'var(--text-3)',
                      borderBottom: `2px solid ${tabView === t ? 'var(--primary)' : 'transparent'}`,
                      marginBottom: -2 }}>
                    {t === 'comments' ? `Комментарии${comments.length ? ` (${comments.length})` : ''}` : `История${events.length ? ` (${events.length})` : ''}`}
                  </button>
                ))}
              </div>

              {/* Comment/history content */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 60 }}>
                {tabView === 'comments' && <>
                  {comments.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'center', paddingTop: 12 }}>Нет комментариев</div>}
                  {comments.map(ev => (
                    <div key={ev.id} style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
                      <div style={{ width: 26, height: 26, borderRadius: '50%', background: 'color-mix(in srgb, var(--primary) 15%, var(--bg))', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <Icon icon={MessageSquare} size={12} style={{ color: 'var(--primary)' }} />
                      </div>
                      <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 8, padding: '7px 10px' }}>
                        <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3, display: 'flex', justifyContent: 'space-between' }}>
                          <b style={{ color: 'var(--text-2)' }}>{ev.user_name}</b>
                          <span>{formatDate(ev.created_at)}</span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text)', whiteSpace: 'pre-wrap' }}><DocLinkText text={ev.text ?? ''} /></div>
                        <button onClick={() => deleteComment(ev.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', fontSize: 11, padding: 0, fontFamily: 'inherit', marginTop: 4 }}>удалить</button>
                      </div>
                    </div>
                  ))}
                </>}
                {tabView === 'history' && <>
                  {events.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'center', paddingTop: 12 }}>Нет истории</div>}
                  {events.map(ev => (
                    <div key={ev.id} style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 11, color: 'var(--text-3)' }}>
                      <Icon icon={EVENT_KIND_ICONS[ev.kind] ?? Activity} size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                      <span><b style={{ color: 'var(--text-2)' }}>{ev.user_name}</b> · {ev.kind} · {formatDate(ev.created_at)}</span>
                    </div>
                  ))}
                </>}
              </div>

              {/* Comment input */}
              {tabView === 'comments' && (
                <Tip id="tasks.card.comment">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 4 }}>
                    {commentFiles.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 4 }}>
                        {commentFiles.map((f, i) => (
                          <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 6, padding: '2px 7px', fontSize: 11 }}>
                            <Icon icon={f.type.startsWith('image/') ? ImageIcon : Paperclip} size={10} style={{ color: 'var(--text-3)' }} />
                            {f.name}
                            <button onClick={() => setCommentFiles(p => p.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 0, display: 'flex' }}><Icon icon={X} size={10} /></button>
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 6 }}>
                      <textarea
                        ref={commentRef}
                        value={comment}
                        onChange={e => setComment(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) postComment(); }}
                        onPaste={e => {
                          const files = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith('image/'));
                          if (files.length) { e.preventDefault(); setCommentFiles(p => [...p, ...files].slice(0, 10)); }
                        }}
                        placeholder="Комментарий… (Ctrl+Enter)"
                        rows={2}
                        style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--line)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit', resize: 'none', outline: 'none' }}
                      />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignSelf: 'flex-end' }}>
                        <input ref={commentFileInputRef} type="file" multiple style={{ display: 'none' }} onChange={e => { if (e.target.files?.length) setCommentFiles(p => [...p, ...Array.from(e.target.files!)].slice(0, 10)); e.target.value = ''; }} />
                        <button onClick={() => commentFileInputRef.current?.click()} style={{ ...btnSmall, padding: '5px 8px', background: 'var(--bg)', border: '1px solid var(--line)', color: 'var(--text-3)' }}>
                          <Icon icon={Paperclip} size={13} />
                        </button>
                        <button onClick={postComment} disabled={commenting || (!comment.trim() && commentFiles.length === 0)} style={{ ...btnSmall, alignSelf: 'flex-end', opacity: commenting || (!comment.trim() && commentFiles.length === 0) ? 0.5 : 1 }}>
                          <Icon icon={Send} size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                </Tip>
              )}
            </div>

            {/* Right column: properties */}
            <div className="card-window-right" style={{ overflowY: 'auto', padding: '14px 0' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>

                {/* Status / колонка */}
                <PropRow label="Статус" onClick={() => canEdit && togglePicker('move')}
                  active={pickerType === 'move'}
                  pickerRef={pickerType === 'move' ? pickerRef : undefined}
                  picker={pickerType === 'move' ? (
                    <div style={pickerPanel}>
                      {allColumns.filter(c => c.id !== card.column_id).map(c => (
                        <button key={c.id} onClick={() => moveToColumn(c.id)} style={pickerItemStyle}>
                          {c.name}{c.is_done && <span style={{ fontSize: 10, color: 'var(--primary)', marginLeft: 4 }}>✓</span>}
                        </button>
                      ))}
                    </div>
                  ) : null}
                >
                  <span style={{ fontWeight: 600, color: isAlreadyDone ? 'var(--success, #22c55e)' : 'var(--text)' }}>{card.column_title}</span>
                </PropRow>

                {/* Срок */}
                <PropRow label="Срок" active={pickerType === 'due'} onClick={() => canEdit && togglePicker('due')}
                  pickerRef={pickerType === 'due' ? pickerRef : undefined}
                  picker={pickerType === 'due' ? (
                    <div style={{ ...pickerPanel, padding: 10, minWidth: 220 }}>
                      <input type="date" autoFocus defaultValue={card.due_at ? card.due_at.slice(0, 10) : ''}
                        onChange={e => { void patch({ due_at: e.target.value ? `${e.target.value}T23:59:00+05:00` : null }); setPickerType(null); }}
                        style={{ width: '100%', padding: '6px 10px', borderRadius: 8, border: '1.5px solid var(--primary)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }} />
                      {card.due_at && <button onClick={() => { void patch({ due_at: null }); setPickerType(null); }} style={{ marginTop: 6, ...btnSecondary, width: '100%', fontSize: 12, padding: '5px 0' }}>Убрать срок</button>}
                    </div>
                  ) : null}
                >
                  {card.due_at ? <span>{new Date(card.due_at).toLocaleDateString('ru-RU', { timeZone: 'Asia/Yekaterinburg', day: '2-digit', month: '2-digit', year: 'numeric' })}</span> : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                {/* Приоритет */}
                <PropRow label="Приоритет" onClick={() => {}} active={false}>
                  <Tip id="tasks.card.priority">
                    <select value={card.priority} onChange={e => canEdit && patch({ priority: e.target.value })} disabled={!canEdit}
                      style={{ padding: '3px 6px', borderRadius: 6, border: '1px solid var(--line)', background: 'transparent', color: PRIORITY_COLORS[card.priority] ?? 'var(--text)', fontSize: 12, fontFamily: 'inherit', cursor: canEdit ? 'pointer' : 'default', fontWeight: 700, outline: 'none' }}>
                      <option value="low">Низкий</option>
                      <option value="medium">Средний</option>
                      <option value="high">Высокий</option>
                    </select>
                  </Tip>
                </PropRow>

                {/* Постановщик */}
                {card.created_by_name && (
                  <PropRow label="Постановщик" onClick={() => {}} active={false}>
                    <span>{card.created_by_name}</span>
                  </PropRow>
                )}

                {/* Исполнители */}
                <PropRow label="Исполнители" active={pickerType === 'assignee'} onClick={() => canEdit && togglePicker('assignee')}
                  pickerRef={pickerType === 'assignee' ? pickerRef : undefined}
                  picker={pickerType === 'assignee' ? (
                    <div style={pickerPanel}>
                      {staff.map(s => {
                        const sel = card.assignees.some(a => a.id === s.id);
                        return <button key={s.id} onClick={() => toggleAssignee(s.id)} style={{ ...pickerItemStyle, fontWeight: sel ? 700 : 400, color: sel ? 'var(--primary)' : 'var(--text)' }}>
                          {sel && <Icon icon={Check} size={12} style={{ marginRight: 4, flexShrink: 0 }} />}{staffName(s)}
                        </button>;
                      })}
                    </div>
                  ) : null}
                >
                  {card.assignees.length > 0 ? card.assignees.map(a => a.name).join(', ') : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                {/* Наблюдатели */}
                <PropRow label="Наблюдатели" active={pickerType === 'watcher'} onClick={() => togglePicker('watcher')}
                  pickerRef={pickerType === 'watcher' ? pickerRef : undefined}
                  picker={pickerType === 'watcher' ? (
                    <div style={pickerPanel}>
                      {staff.map(s => {
                        const sel = card.watchers.some(w => w.id === s.id);
                        return <button key={s.id} onClick={() => toggleWatcher(s.id)} style={{ ...pickerItemStyle, fontWeight: sel ? 700 : 400, color: sel ? 'var(--primary)' : 'var(--text)' }}>
                          {sel && <Icon icon={Check} size={12} style={{ marginRight: 4, flexShrink: 0 }} />}{staffName(s)}
                        </button>;
                      })}
                    </div>
                  ) : null}
                >
                  {card.watchers.length > 0 ? card.watchers.map(w => w.name).join(', ') : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                {/* Метки */}
                <PropRow label="Метки" active={pickerType === 'label'} onClick={() => canEdit && togglePicker('label')}
                  pickerRef={pickerType === 'label' ? pickerRef : undefined}
                  picker={pickerType === 'label' ? (
                    <div style={pickerPanel}>
                      {allLabels.map(l => {
                        const sel = card.labels.some(cl => cl.id === l.id);
                        return <button key={l.id} onClick={() => toggleLabel(l.id)} style={{ ...pickerItemStyle, display: 'flex', alignItems: 'center', gap: 7, fontWeight: sel ? 700 : 400 }}>
                          <span style={{ width: 12, height: 12, borderRadius: 3, background: l.color, flexShrink: 0, display: 'inline-block' }} />{l.title}
                          {sel && <Icon icon={Check} size={12} style={{ marginLeft: 'auto', color: 'var(--primary)' }} />}
                        </button>;
                      })}
                    </div>
                  ) : null}
                >
                  {card.labels.length > 0
                    ? <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' as const }}>{card.labels.map(l => <span key={l.id} style={{ background: l.color, color: '#fff', borderRadius: 6, padding: '2px 8px', fontSize: 11, fontWeight: 700 }}>{l.title}</span>)}</div>
                    : <span style={{ color: 'var(--text-3)' }}>—</span>}
                </PropRow>

                {/* Дата создания */}
                <PropRow label="Создано" onClick={() => {}} active={false}>
                  <span style={{ fontSize: 12 }}>{formatDate(card.created_at ?? '')}</span>
                </PropRow>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PropRow({ label, children, onClick, active, picker, pickerRef }: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  active: boolean;
  picker?: React.ReactNode;
  pickerRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div style={{ position: 'relative' }} ref={pickerRef as React.RefObject<HTMLDivElement>}>
      <div
        onClick={onClick}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', cursor: 'pointer', borderRadius: 4, background: active ? 'color-mix(in srgb, var(--primary) 6%, transparent)' : 'transparent', transition: 'background .1s' }}
        onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'color-mix(in srgb, var(--text) 4%, transparent)'; }}
        onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
      >
        <span style={{ width: 100, flexShrink: 0, fontSize: 11, fontWeight: 600, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</span>
        <span style={{ flex: 1, fontSize: 13, color: 'var(--text)', minWidth: 0 }}>{children}</span>
        <Icon icon={ChevronRight} size={12} style={{ color: 'var(--text-3)', flexShrink: 0, opacity: active ? 1 : 0.5 }} />
      </div>
      {picker}
    </div>
  );
}

function SectionHead({ icon, label, extra }: { icon: LucideIcon; label: string; extra?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 8 }}>
      <Icon icon={icon} size={15} style={{ color: 'var(--text-2)' }} />
      <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-2)' }}>{label}</span>
      {extra && <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-3)' }}>{extra}</span>}
    </div>
  );
}

function formatBytes(n: number) {
  if (n < 1024) return n + ' Б';
  if (n < 1048576) return Math.round(n / 1024) + ' КБ';
  return (n / 1048576).toFixed(1) + ' МБ';
}

const pickerPanel: React.CSSProperties = {
  position: 'absolute', top: '100%', left: 0, zIndex: 50,
  background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 10,
  boxShadow: 'var(--shadow-card)', minWidth: 200, maxHeight: 240, overflowY: 'auto',
  padding: 4,
};

const pickerItemStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', width: '100%', padding: '7px 10px',
  background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
  borderRadius: 7, fontFamily: 'inherit', color: 'var(--text)', textAlign: 'left',
};

const btnPrimary: React.CSSProperties = {
  padding: '7px 14px', background: 'var(--primary)', color: '#fff', border: 'none',
  borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  display: 'flex', alignItems: 'center', gap: 4,
};
const btnSecondary: React.CSSProperties = {
  padding: '7px 14px', background: 'none', border: '1px solid var(--line)', borderRadius: 8,
  fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)',
};
const btnSmall: React.CSSProperties = {
  padding: '5px 10px', background: 'var(--primary)', color: '#fff', border: 'none',
  borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  display: 'flex', alignItems: 'center', gap: 4,
};
