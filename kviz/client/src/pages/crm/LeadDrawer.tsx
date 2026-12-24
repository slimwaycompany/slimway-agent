import { useState, useEffect, useRef } from 'react';
import { useRole } from '../../lib/permContext';
import { postToParent } from '../../utils/iframe';
import { showConfirm } from '../../lib/confirm';
import { toast } from '../../lib/toast';
import StagePopup, { type PopupStage } from './StagePopup';
import ClientPickerModal from './ClientPickerModal';
import { Tip } from '../../components/Tip';
import { DocLinkText, copyDocLink } from '../../components/DocLinkChip';

// ── Types ──────────────────────────────────────────────────────────────────────

interface Stage {
  id: string; name: string; kind: string; sort: number; is_archived: boolean;
  memo: string | null; action_label: string;
  checklist: { key?: string; text?: string; type?: string; label?: string; block?: string; who: 'human' | 'auto'; required?: boolean; rule?: string | null }[];
  helper?: { manager?: string | null; transition?: string | null; important?: string | null; agent?: string | null } | null;
  require_comment?: boolean;
}
interface Funnel { id: string; name: string; is_active: boolean; stages: Stage[] }

interface LeadClient { id: string; full_name: string; phone: string | null; status: string; }

interface Lead {
  id: string; title: string | null; name: string | null; surname: string | null;
  patronymic: string | null; phone: string | null; email: string | null;
  instagram: string | null; telegram: string | null;
  description: string | null; budget: string | null;
  stage_id: string | null; funnel_id: string | null; ad_source_id: string | null;
  manager_user_id: string | null; fitbase_manager_name: string | null;
  tags: string[]; custom_fields: unknown[]; is_archived: boolean; is_duplicate: boolean;
  utm_campaign: string | null; utm_source: string | null; utm_medium: string | null;
  utm_term: string | null; utm_content: string | null;
  fb_created_at: string | null; fb_updated_at: string | null; origin: string;
  client_id: string | null; client: LeadClient | null;
}

interface Activity {
  id: string; kind: string; text: string | null; created_at: string; author: string | null;
  meta: Record<string, unknown> | null;
}

interface LeadTask {
  id: string; description: string; status: string; due_at: string | null;
  is_overdue: boolean; closed_at: string | null; closed_by: string | null;
  type_id: string | null; responsible_user_id: string | null;
  type?: { name: string } | null;
}

interface AdSource { id: string; name: string }
interface AppUser  { id: string; display_name: string }
interface TaskType { id: string; name: string }

interface Props {
  leadId: string;
  funnels: Funnel[];
  onClose: () => void;
  onSaved:    (lead: Lead) => void;
  onUpdated?: (lead: Lead) => void;
  onDeleted:  (id: string) => void;
  showStageHelper?: boolean;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  if (r.status === 401) { window.parent?.postMessage({ type: 'auth-required' }, '*'); throw new Error('401'); }
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function fmtDate(iso: string | null) {
  if (!iso) return '—';
  return iso.slice(0, 10).split('-').reverse().join('.');
}

function fmtDateTime(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatPhone(raw: string | null) {
  if (!raw) return '';
  const d = raw.replace(/\D/g, '');
  if (d.length === 11) return `+7 (${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7,9)}-${d.slice(9)}`;
  return raw;
}

const KIND_LABELS: Record<string, string> = { created: 'Создан', comment: 'Комментарий', stage_change: 'Смена этапа', field_change: 'Изменение поля', task: 'Задача', system: 'Система' };

// ── Task item ──────────────────────────────────────────────────────────────────

function TaskItem({ task, onToggle, onDelete }: { task: LeadTask; onToggle: () => void; onDelete: () => void }) {
  const done = task.status === 'done';
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
      <input type="checkbox" checked={done} onChange={onToggle} style={{ marginTop: 2, flexShrink: 0, accentColor: 'var(--primary)' }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, color: done ? 'var(--text-3)' : 'var(--text)', textDecoration: done ? 'line-through' : 'none', wordBreak: 'break-word' }}>{task.description}</div>
        {task.due_at && (
          <div style={{ fontSize: 11, color: task.is_overdue && !done ? 'var(--danger)' : 'var(--text-3)', marginTop: 2 }}>
            {fmtDate(task.due_at)}{task.is_overdue && !done ? ' — просрочено' : ''}
          </div>
        )}
        {task.type && <div style={{ fontSize: 11, color: 'var(--text-2)', marginTop: 1 }}>{task.type.name}</div>}
      </div>
      <button onClick={onDelete} style={{ background: 'none', border: 'none', color: 'var(--border)', cursor: 'pointer', fontSize: 14, padding: '0 2px', flexShrink: 0 }}>✕</button>
    </div>
  );
}

// ── Main drawer ────────────────────────────────────────────────────────────────

export default function LeadDrawer({ leadId, funnels, onClose, onSaved, onUpdated, onDeleted, showStageHelper = true }: Props) {
  const [lead, setLead]           = useState<Lead | null>(null);
  const [activity, setActivity]   = useState<Activity[]>([]);
  const [tasks, setTasks]         = useState<LeadTask[]>([]);
  const [adSources, setAdSources] = useState<AdSource[]>([]);
  const [appUsers, setAppUsers]   = useState<AppUser[]>([]);
  const [taskTypes, setTaskTypes] = useState<TaskType[]>([]);
  const [tab, setTab]             = useState<'main' | 'custom'>('main');
  const [saving, setSaving]       = useState(false);
  const [err, setErr]             = useState('');
  const [comment, setComment]     = useState('');
  const [taskDesc, setTaskDesc]   = useState('');
  const [taskDue, setTaskDue]     = useState('');
  const [taskTypeId, setTaskTypeId] = useState('');
  const [taskFormOpen, setTaskFormOpen] = useState(false);
  const isAdmin = useRole() === 'admin';
  const [origin, setOrigin]       = useState('');
  const [toastMsg, setToastMsg]   = useState('');
  const [memoStage, setMemoStage] = useState<Stage | null>(null);
  // Client block state
  const [showPicker, setShowPicker]       = useState(false);
  const [showCreateClient, setShowCreateClient] = useState(false);
  const [createName, setCreateName]       = useState('');
  const [createPhone, setCreatePhone]     = useState('');
  const [createGender, setCreateGender]   = useState<'female' | 'male'>('female');
  const [createAdSourceId, setCreateAdSourceId] = useState('');
  const [clientLoading, setClientLoading] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  // Custom field defs (from crm_custom_field_defs)
  const [fieldDefs, setFieldDefs] = useState<{ id: string; name: string; kind: string; options: string[] }[]>([]);
  const [customValues, setCustomValues] = useState<Record<string, unknown>>({});
  const [savingCustom, setSavingCustom] = useState(false);

  useEffect(() => {
    fetch('/kviz/api/crm/custom-field-defs', { credentials: 'include' })
      .then(r => r.ok ? r.json() : [])
      .then((defs: { id: string; name: string; kind: string; options: string[] }[]) => setFieldDefs(defs))
      .catch(() => {});
  }, []);

  // form fields (controlled)
  const [title, setTitle]         = useState('');
  const [name, setName]           = useState('');
  const [surname, setSurname]     = useState('');
  const [phone, setPhone]         = useState('');
  const [email, setEmail]         = useState('');
  const [instagram, setInstagram] = useState('');
  const [telegram, setTelegram]   = useState('');
  const [description, setDesc]    = useState('');
  const [budget, setBudget]       = useState('');
  const [funnelId, setFunnelId]   = useState('');
  const [stageId, setStageId]     = useState('');
  const [adSourceId, setAdSourceId] = useState('');
  const [managerUserId, setManagerUserId] = useState('');

  useEffect(() => {
    Promise.all([
      api('GET', `/kviz/api/crm/leads/${leadId}`),
      api('GET', `/kviz/api/crm/leads/${leadId}/activity`),
      api('GET', `/kviz/api/crm/lead-tasks?lead_id=${leadId}`),
      api('GET', '/kviz/api/crm/app-users'),
      api('GET', '/kviz/api/crm/task-types'),
    ]).then(([ld, act, tk, users, types]) => {
      if (ld.ok) {
        const l: Lead = ld.data;
        setLead(l);
        // Build customValues map from lead.custom_fields (our format: {field_id, value})
        const cfMap: Record<string, unknown> = {};
        if (Array.isArray(l.custom_fields)) {
          for (const cf of l.custom_fields as Record<string, unknown>[]) {
            if (cf.field_id) cfMap[String(cf.field_id)] = cf.value ?? '';
          }
        }
        setCustomValues(cfMap);
        setTitle(l.title ?? '');
        setName(l.name ?? '');
        setSurname(l.surname ?? '');
        setPhone(l.phone ?? '');
        setEmail(l.email ?? '');
        setInstagram(l.instagram ?? '');
        setTelegram(l.telegram ?? '');
        setDesc(l.description ?? '');
        setBudget(l.budget ?? '');
        setFunnelId(l.funnel_id ?? '');
        setStageId(l.stage_id ?? '');
        setAdSourceId(l.ad_source_id ?? '');
        setManagerUserId(l.manager_user_id ?? '');
        setCreateName([l.name, l.surname].filter(Boolean).join(' '));
        setCreatePhone(l.phone ?? '');
        setCreateAdSourceId(l.ad_source_id ?? '');
        // Show memo popup once per lead open if current stage has memo
        if (l.stage_id) {
          const allStages = funnels.flatMap(f => f.stages);
          const st = allStages.find(s => s.id === l.stage_id);
          if (st && st.memo) setMemoStage(st);
        }
      }
      if (act.ok) setActivity(Array.isArray(act.data) ? act.data : []);
      setOrigin((ld.data as Record<string, unknown>)?.origin as string ?? '');
      if (tk.ok) setTasks(Array.isArray(tk.data) ? tk.data : []);
      if (users.ok) setAppUsers(Array.isArray(users.data) ? users.data : []);
      if (types.ok) setTaskTypes(Array.isArray(types.data) ? types.data : []);
    });

    // Ad sources
    api('GET', '/kviz/api/crm/ad-sources').then(({ ok, data }) => {
      if (ok && Array.isArray(data)) setAdSources(data);
    });

    // Fitbase notes (shown as activity items)
    api('GET', `/kviz/api/crm/leads/${leadId}/notes`).then(({ ok, data }) => {
      if (ok && Array.isArray(data) && data.length > 0) {
        const notes = data.map((n: Record<string, unknown>) => ({
          id: `fb-note-${n.id ?? Math.random()}`,
          kind: 'comment',
          text: (n.text ?? n.content ?? n.body ?? '') as string,
          created_at: (n.created_at ?? n.date ?? new Date().toISOString()) as string,
          author: `Fitbase: ${n.author ?? n.user ?? ''}`,
          meta: {},
        }));
        setActivity(prev => [...prev, ...notes.filter(n => n.text)]);
      }
    }).catch(() => {});
  }, [leadId]);

  // Close on outside click
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function handleSave() {
    if (!lead) return;
    setSaving(true); setErr('');
    const body: Record<string, unknown> = { title, name, surname, phone, email, instagram, telegram, description, budget: budget || null, funnel_id: funnelId || null, stage_id: stageId || null, ad_source_id: adSourceId || null, manager_user_id: managerUserId || null };
    const { ok, data } = await api('PATCH', `/kviz/api/crm/leads/${lead.id}`, body);
    setSaving(false);
    if (!ok) { setErr(data?.error ?? 'Ошибка сохранения'); return; }
    onSaved({ ...lead, ...data });
  }

  async function reloadActivity() {
    if (!lead) return;
    const { ok, data } = await api('GET', `/kviz/api/crm/leads/${lead.id}/activity`);
    if (ok && Array.isArray(data)) setActivity(data);
  }

  function applyClientUpdate(d: Record<string, unknown>) {
    const updated = { ...lead!, ...(d as unknown as Lead) };
    setLead(updated);
    onUpdated?.(updated);
    reloadActivity();
  }

  async function handleLinkClient(clientId: string, force?: boolean) {
    if (!lead) return;
    setClientLoading(true);
    const { ok, status, data } = await api('POST', `/kviz/api/crm/leads/${lead.id}/link-client`, { client_id: clientId, ...(force ? { force: true } : {}) });
    setClientLoading(false);
    if (!ok) {
      if (status === 409 && (data as Record<string,unknown>).error === 'client_has_lead') {
        const d = data as { error: string; lead_id: string; title: string; stage_name: string | null };
        const confirmed = await showConfirm(`У клиента уже есть заявка «${d.title}»${d.stage_name ? ` (этап «${d.stage_name}»)` : ''}. Всё равно связать?`);
        if (confirmed) { handleLinkClient(clientId, true); }
        return;
      }
      toast.error((data as Record<string,unknown>).error as string || 'Ошибка привязки');
      return;
    }
    setShowPicker(false);
    applyClientUpdate(data as Record<string,unknown>);
  }

  async function handleUnlink() {
    if (!lead) return;
    const confirmed = await showConfirm('Отвязать карточку клиента от заявки?');
    if (!confirmed) return;
    setClientLoading(true);
    const { ok, data } = await api('POST', `/kviz/api/crm/leads/${lead.id}/unlink-client`, {});
    setClientLoading(false);
    if (!ok) { toast.error((data as Record<string,unknown>).error as string || 'Ошибка'); return; }
    applyClientUpdate(data as Record<string,unknown>);
  }

  async function handleCreateClient() {
    if (!lead || !createName.trim()) return;
    setClientLoading(true);
    const { ok, status, data } = await api('POST', `/kviz/api/crm/leads/${lead.id}/create-client`, {
      full_name: createName.trim(), phone: createPhone.trim() || undefined,
      gender: createGender, ad_source_id: createAdSourceId || undefined,
    });
    setClientLoading(false);
    if (!ok) {
      if (status === 409 && (data as Record<string,unknown>).error === 'client_exists') {
        const d = data as { error: string; client_id: string; full_name: string };
        toast.error(`Клиент с таким телефоном уже есть: ${d.full_name}`);
        return;
      }
      toast.error((data as Record<string,unknown>).error as string || 'Ошибка создания');
      return;
    }
    setShowCreateClient(false);
    applyClientUpdate(data as Record<string,unknown>);
  }

  async function handleArchive() {
    if (!lead) return;
    setSaving(true); setErr('');
    const { ok, data } = await api('PATCH', `/kviz/api/crm/leads/${lead.id}`, { is_archived: !lead.is_archived });
    setSaving(false);
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    onSaved({ ...lead, ...data });
  }

  async function handleDelete() {
    if (!lead) return;
    if (!await showConfirm('Удалить заявку? Это действие необратимо.')) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/leads/${lead.id}`);
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    onDeleted(lead.id);
  }

  async function handleComment() {
    if (!comment.trim() || !lead) return;
    const { ok, data } = await api('POST', `/kviz/api/crm/leads/${lead.id}/activity`, { text: comment });
    if (ok) { setActivity(prev => [data, ...prev]); setComment(''); }
  }

  async function handleTaskCreate() {
    if (!taskDesc.trim() || !lead) return;
    const body: Record<string, unknown> = { lead_id: lead.id, description: taskDesc };
    if (taskDue) body.due_at = taskDue + 'T00:00:00+05:00';
    if (taskTypeId) body.type_id = taskTypeId;
    const { ok, data } = await api('POST', '/kviz/api/crm/lead-tasks', body);
    if (ok) { setTasks(prev => [...prev, data]); setTaskDesc(''); setTaskDue(''); setTaskTypeId(''); }
  }

  async function handleTaskToggle(task: LeadTask) {
    const newStatus = task.status === 'done' ? 'open' : 'done';
    const { ok, data } = await api('PATCH', `/kviz/api/crm/lead-tasks/${task.id}`, { status: newStatus });
    if (ok) setTasks(prev => prev.map(t => t.id === task.id ? { ...t, ...data } : t));
  }

  async function handleTaskDelete(id: string) {
    const { ok } = await api('DELETE', `/kviz/api/crm/lead-tasks/${id}`);
    if (ok) setTasks(prev => prev.filter(t => t.id !== id));
  }

  const selFunnel = funnels.find(f => f.id === funnelId);
  const stages = (selFunnel?.stages ?? []).filter(s => !s.is_archived).sort((a, b) => a.sort - b.sort);

  return (
    <>
      {/* Client picker modal */}
      {showPicker && lead && (
        <ClientPickerModal
          initialPhone={lead.phone}
          onSelect={c => handleLinkClient(c.id)}
          onClose={() => setShowPicker(false)}
        />
      )}

      {/* Stage memo popup (shown once on open) */}
      {memoStage && (
        <StagePopup
          mode="memo"
          stage={memoStage as PopupStage}
          lostReasons={[]}
          onConfirm={() => setMemoStage(null)}
          onCancel={() => setMemoStage(null)}
          showStageHelper={showStageHelper}
        />
      )}

      {/* Overlay */}
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.3)', zIndex: 100 }} onClick={onClose} />

      {/* Drawer — height:100dvh fixes iOS keyboard jump on fixed elements */}
      <div
        ref={drawerRef}
        style={{
          position: 'fixed', top: 0, right: 0,
          width: 'min(96vw, 920px)',
          height: '100dvh',
          background: 'var(--surface)', zIndex: 101,
          display: 'flex', flexDirection: 'column',
          boxShadow: '-4px 0 24px rgba(0,0,0,0.12)',
          fontFamily: "'Manrope',system-ui,sans-serif",
          overflowY: 'auto',
        }}
      >
        {/* Drawer header */}
        <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0, gap: 8 }}>
          <div style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {lead ? (lead.title ?? [lead.name, lead.surname].filter(Boolean).join(' ') ?? 'Заявка') : 'Загрузка...'}
          </div>
          {lead && <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{lead.origin === 'manual' ? 'Вручную' : 'Fitbase'}</span>}
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, color: 'var(--text-2)', cursor: 'pointer', padding: '0 4px', flexShrink: 0 }}>✕</button>
        </div>

        {/* Tabs */}
        <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          {(['main', 'custom'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              style={{ flex: 1, padding: '9px 0', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: tab === t ? 700 : 500, color: tab === t ? 'var(--primary)' : 'var(--text-2)', borderBottom: tab === t ? '2px solid var(--primary)' : '2px solid transparent', marginBottom: -1 }}>
              {t === 'main' ? 'Основное' : 'Произвольные поля'}
            </button>
          ))}
        </div>

        {err && <div style={{ background: 'var(--danger-soft)', color: 'var(--danger)', fontSize: 13, padding: '8px 16px', flexShrink: 0 }}>{err}</div>}

        {!lead && <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)' }}>Загрузка...</div>}

        {lead && tab === 'custom' && (
          <div style={{ padding: 16, flex: 1, overflowY: 'auto' }}>
            {/* Fitbase-only fields (no matching field_id in our defs) */}
            {Array.isArray(lead.custom_fields) && (lead.custom_fields as Record<string, unknown>[]).some(f => !f.field_id) && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', marginBottom: 6 }}>Поля из Fitbase</div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <tbody>
                    {(lead.custom_fields as Record<string, unknown>[]).filter(f => !f.field_id).map((f, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '6px 10px 6px 0', fontWeight: 600, color: 'var(--text-2)', width: '40%' }}>{String(f.name ?? f.label ?? f.key ?? `Поле ${i + 1}`)}</td>
                        <td style={{ padding: '6px 0', color: 'var(--text)', wordBreak: 'break-word' }}>{String(f.value ?? f.val ?? '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {/* Our custom field defs */}
            {fieldDefs.length === 0 && (
              <div style={{ color: 'var(--text-3)', fontSize: 13, textAlign: 'center', marginTop: 24 }}>
                Поля не настроены.<br />
                <span style={{ fontSize: 12 }}>Добавьте поля в Настройки → Поля заявки.</span>
              </div>
            )}
            {fieldDefs.length > 0 && (
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase', marginBottom: 10 }}>Произвольные поля</div>
                {fieldDefs.map(def => (
                  <div key={def.id} style={{ marginBottom: 12 }}>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>{def.name}</label>
                    {def.kind === 'text' && (
                      <input style={S.inp} value={String(customValues[def.id] ?? '')} onChange={e => setCustomValues(v => ({ ...v, [def.id]: e.target.value }))} />
                    )}
                    {def.kind === 'number' && (
                      <input style={S.inp} type="number" value={String(customValues[def.id] ?? '')} onChange={e => setCustomValues(v => ({ ...v, [def.id]: e.target.value }))} />
                    )}
                    {def.kind === 'date' && (
                      <input style={S.inp} type="date" value={String(customValues[def.id] ?? '')} onChange={e => setCustomValues(v => ({ ...v, [def.id]: e.target.value }))} />
                    )}
                    {def.kind === 'checkbox' && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                        <input type="checkbox" checked={Boolean(customValues[def.id])} onChange={e => setCustomValues(v => ({ ...v, [def.id]: e.target.checked }))} />
                        <span style={{ fontSize: 13 }}>{def.name}</span>
                      </label>
                    )}
                    {def.kind === 'select' && (
                      <select style={S.inp} value={String(customValues[def.id] ?? '')} onChange={e => setCustomValues(v => ({ ...v, [def.id]: e.target.value }))}>
                        <option value="">— не выбрано —</option>
                        {(Array.isArray(def.options) ? def.options : []).map((opt: string) => <option key={opt} value={opt}>{opt}</option>)}
                      </select>
                    )}
                  </div>
                ))}
                <div style={{ marginTop: 16 }}>
                  <Tip id="lead.custom-fields.save">
                    <button onClick={async () => {
                      setSavingCustom(true);
                      const fields = fieldDefs.map(def => ({ field_id: def.id, name: def.name, value: customValues[def.id] ?? null }));
                      const r = await api('PATCH', `/kviz/api/crm/leads/${leadId}/custom-fields`, { fields });
                      setSavingCustom(false);
                      if (r.ok) toast.success('Сохранено');
                      else toast.error((r.data as Record<string, unknown>)?.error as string ?? 'Ошибка');
                    }} disabled={savingCustom} style={{ padding: '7px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 7, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
                      {savingCustom ? 'Сохранение...' : 'Сохранить поля'}
                    </button>
                  </Tip>
                </div>
              </div>
            )}
          </div>
        )}

        {lead && tab === 'main' && (
          <div style={{ display: 'flex', flex: 1, overflow: 'hidden', flexDirection: 'column' }}>
            {/* Two-column layout on wide screens, single column on mobile */}
            <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
              {/* Left — lead fields */}
              <div style={{ flex: 1, overflowY: 'auto', padding: '14px 16px', borderRight: '1px solid var(--border)', minWidth: 0 }}>
                {/* Client block */}
                <div style={{ marginBottom: 14, padding: '10px 12px', background: 'var(--surface-2)', borderRadius: 8, border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Клиент</div>
                  {!lead.client ? (
                    <>
                      <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 8 }}>Карточка клиента не связана</div>
                      {!showCreateClient && (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button onClick={() => setShowPicker(true)} disabled={clientLoading} style={{ ...S.addBtn, fontSize: 12 }}>Связать</button>
                          <button onClick={() => setShowCreateClient(true)} disabled={clientLoading} style={{ padding: '6px 12px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' }}>Создать карточку</button>
                        </div>
                      )}
                      {showCreateClient && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                          <input style={S.inp} placeholder="ФИО *" value={createName} onChange={e => setCreateName(e.target.value)} />
                          <input style={S.inp} placeholder="Телефон" value={createPhone} onChange={e => setCreatePhone(e.target.value)} type="tel" />
                          <select style={S.inp} value={createGender} onChange={e => setCreateGender(e.target.value as 'female' | 'male')}>
                            <option value="female">Женский</option>
                            <option value="male">Мужской</option>
                          </select>
                          <select style={S.inp} value={createAdSourceId} onChange={e => setCreateAdSourceId(e.target.value)}>
                            <option value="">Источник рекламы</option>
                            {adSources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                          </select>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button onClick={handleCreateClient} disabled={clientLoading || !createName.trim()} style={{ ...S.addBtn, fontSize: 12, flex: 1 }}>
                              {clientLoading ? 'Создание...' : 'Создать и связать'}
                            </button>
                            <button onClick={() => setShowCreateClient(false)} style={{ padding: '6px 12px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>Отмена</button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{lead.client.full_name}</span>
                        {lead.client.phone && <span style={{ fontSize: 11, color: 'var(--text-2)' }}>{formatPhone(lead.client.phone)}</span>}
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button onClick={() => postToParent({ type: 'open-clients', client_id: lead.client!.id })} style={{ ...S.addBtn, fontSize: 12 }}>Открыть карточку</button>
                        <button onClick={() => setShowPicker(true)} disabled={clientLoading} style={{ padding: '6px 12px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' }}>Сменить</button>
                        <button onClick={handleUnlink} disabled={clientLoading} style={{ padding: '6px 12px', background: 'none', border: '1.5px solid var(--danger)', borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--danger)' }}>Отвязать</button>
                      </div>
                    </>
                  )}
                </div>

                <Field label="Заголовок"><input style={S.inp} value={title} onChange={e => setTitle(e.target.value)} /></Field>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <Field label="Имя"><input style={S.inp} value={name} onChange={e => setName(e.target.value)} /></Field>
                  <Field label="Фамилия"><input style={S.inp} value={surname} onChange={e => setSurname(e.target.value)} /></Field>
                </div>
                <Field label="Телефон">
                  <input style={S.inp} value={phone} onChange={e => setPhone(e.target.value)} type="tel" />
                  {lead.phone && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{formatPhone(lead.phone)}</div>}
                </Field>
                <Field label="Instagram"><input style={S.inp} value={instagram} onChange={e => setInstagram(e.target.value)} /></Field>
                <Field label="Описание">
                  <textarea style={{ ...S.inp, minHeight: 60, resize: 'vertical' }} value={description} onChange={e => setDesc(e.target.value)} />
                </Field>
                <Field label="Бюджет (₸)"><input style={S.inp} value={budget} onChange={e => setBudget(e.target.value)} type="number" /></Field>

                <Field label="Воронка">
                  <select style={S.inp} value={funnelId} onChange={e => { setFunnelId(e.target.value); setStageId(''); }}>
                    <option value="">— не выбрана —</option>
                    {funnels.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </Field>
                <Field label="Этап">
                  <select style={S.inp} value={stageId} onChange={e => setStageId(e.target.value)}>
                    <option value="">— не выбран —</option>
                    {stages.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
                <Field label="Источник">
                  <select style={S.inp} value={adSourceId} onChange={e => setAdSourceId(e.target.value)}>
                    <option value="">— не выбран —</option>
                    {adSources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
                <Field label="Менеджер">
                  <select style={S.inp} value={managerUserId} onChange={e => setManagerUserId(e.target.value)}>
                    <option value="">— не назначен —</option>
                    {appUsers.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
                  </select>
                  {lead.fitbase_manager_name && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>FB: {lead.fitbase_manager_name}</div>}
                </Field>

                {(lead.utm_source || lead.utm_campaign) && (
                  <div style={{ marginTop: 12, padding: 10, background: 'var(--surface-2)', borderRadius: 8, border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase', marginBottom: 6 }}>UTM</div>
                    {lead.utm_source   && <div style={{ fontSize: 12, color: 'var(--text)' }}>source: {lead.utm_source}</div>}
                    {lead.utm_campaign && <div style={{ fontSize: 12, color: 'var(--text)' }}>campaign: {lead.utm_campaign}</div>}
                    {lead.utm_medium   && <div style={{ fontSize: 12, color: 'var(--text)' }}>medium: {lead.utm_medium}</div>}
                    {lead.utm_term     && <div style={{ fontSize: 12, color: 'var(--text)' }}>term: {lead.utm_term}</div>}
                    {lead.utm_content  && <div style={{ fontSize: 12, color: 'var(--text)' }}>content: {lead.utm_content}</div>}
                  </div>
                )}

                <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 12 }}>
                  Создан: {fmtDateTime(lead.fb_created_at)} · Обновлён: {fmtDateTime(lead.fb_updated_at)}
                </div>
              </div>

              {/* Right — tasks + activity */}
              <div style={{ width: 220, flexShrink: 0, overflowY: 'auto', padding: '14px 12px', display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Tasks */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Задачи</div>
                  {tasks.map(t => (
                    <TaskItem key={t.id} task={t} onToggle={() => handleTaskToggle(t)} onDelete={() => handleTaskDelete(t.id)} />
                  ))}
                  {/* New task form — toggled by "+ задача" button */}
                  {taskFormOpen ? (
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <input
                        style={{ ...S.inp, fontSize: 12 }} placeholder="Описание задачи" autoFocus
                        value={taskDesc} onChange={e => setTaskDesc(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { handleTaskCreate(); setTaskFormOpen(false); } if (e.key === 'Escape') setTaskFormOpen(false); }}
                      />
                      <input style={{ ...S.inp, fontSize: 12 }} type="date" value={taskDue} onChange={e => setTaskDue(e.target.value)} />
                      {taskTypes.length > 0 && (
                        <select style={{ ...S.inp, fontSize: 12 }} value={taskTypeId} onChange={e => setTaskTypeId(e.target.value)}>
                          <option value="">Тип задачи</option>
                          {taskTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                      )}
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button onClick={() => { handleTaskCreate(); setTaskFormOpen(false); }} style={{ ...S.addBtn, fontSize: 12, padding: '5px 10px', flex: 1 }}>Создать</button>
                        <button onClick={() => setTaskFormOpen(false)} style={{ padding: '5px 8px', background: 'none', border: '1px solid var(--border)', borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>✕</button>
                      </div>
                    </div>
                  ) : (
                    <Tip id="lead.task-add">
                      <button onClick={() => setTaskFormOpen(true)} style={{ ...S.addBtn, fontSize: 12, padding: '5px 10px', marginTop: 6 }}>+ задача</button>
                    </Tip>
                  )}
                </div>

                {/* Activity */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Лента</div>
                  <div style={{ display: 'flex', gap: 5, marginBottom: 6 }}>
                    <input
                      style={{ ...S.inp, flex: 1, fontSize: 12 }} placeholder="Комментарий..."
                      value={comment} onChange={e => setComment(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleComment(); }}
                    />
                    <button onClick={handleComment} style={{ ...S.addBtn, fontSize: 12, padding: '5px 10px', flexShrink: 0 }}>↵</button>
                  </div>
                  {activity.map(a => (
                    <div key={a.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
                      <div style={{ display: 'flex', gap: 5, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, color: 'var(--text)' }}>{KIND_LABELS[a.kind] ?? a.kind}</span>
                        <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{fmtDateTime(a.created_at)}</span>
                      </div>
                      {a.author && <div style={{ color: 'var(--text-2)', fontSize: 11 }}>{a.author}</div>}
                      {a.text && <div style={{ color: 'var(--text)', marginTop: 2, wordBreak: 'break-word' }}><DocLinkText text={a.text} /></div>}
                    </div>
                  ))}
                  {activity.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 12 }}>История пуста</div>}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer buttons */}
        {lead && (
          <>
            <div style={{ display: 'flex', gap: 8, padding: '10px 16px', borderTop: '1px solid var(--border)', flexShrink: 0, flexWrap: 'wrap' }}>
              <button onClick={handleSave} disabled={saving} style={{ ...S.saveBtn, flex: 1 }}>
                {saving ? 'Сохранение...' : 'Сохранить'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, padding: '0 16px 10px', flexShrink: 0, flexWrap: 'wrap' }}>
              <button
                onClick={() => {
                  if (origin === 'fitbase') { setToastMsg('Продажа доступна только для заявок в нашей CRM'); setTimeout(() => setToastMsg(''), 3000); return; }
                  postToParent({ type: 'open-cashier' });
                }}
                style={{ padding: '7px 14px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >
                Продать
              </button>
              <button
                onClick={() => {
                  if (origin === 'fitbase') { setToastMsg('Запись доступна только для заявок в нашей CRM'); setTimeout(() => setToastMsg(''), 3000); return; }
                  postToParent({ type: 'open-schedule' });
                }}
                style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--primary)', color: 'var(--primary)', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >
                Записать на пробное
              </button>
              {lead.phone && (
                <button
                  onClick={() => window.parent.postMessage({ type: 'open-chats', path: `/kviz/crm/chats?phone=${lead.phone}` }, '*')}
                  style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--border)', color: 'var(--text)', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                >
                  💬 Чат
                </button>
              )}
              <button onClick={() => void copyDocLink('lead', lead.id).then(() => toast.success('Ссылка скопирована'))}
                style={{ padding: '7px 14px', background: 'none', border: '1.5px solid var(--border)', color: 'var(--text-2)', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                🔗 Ссылка
              </button>
              {toastMsg && <div style={{ width: '100%', background: 'var(--warning-soft)', color: 'var(--warning)', borderRadius: 7, padding: '6px 10px', fontSize: 12, fontWeight: 500 }}>{toastMsg}</div>}
            </div>
          </>
        )}
      </div>
    </>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>{label}</label>
      {children}
    </div>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  inp:    { width: '100%', padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box', background: 'var(--surface)' },
  saveBtn:{ padding: '8px 18px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' },
  addBtn: { padding: '6px 12px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' },
};
