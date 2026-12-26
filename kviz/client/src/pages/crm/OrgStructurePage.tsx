import { useState, useEffect, useCallback } from 'react';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { usePerm } from '../../lib/permContext';
import { ACTION_COLUMNS } from '../../lib/accessLabels';
import { Tip } from '../../components/Tip';

// ── Types ──────────────────────────────────────────────────────────────────────

interface OrgUnit {
  id: string; parent_id: string | null; kind: string; name: string; short_name: string | null;
  branch_id: string | null; branch_name: string | null; head_user_id: string | null;
  head_name: string | null; is_archived: boolean; member_count: number; children: OrgUnit[];
  path?: string;
}

interface CrmBranch { id: string; name: string; short_code: string | null; city: string | null }

interface StaffOption { id: string; display_name: string; position_name: string | null }

type AccessScope = 'none' | 'own' | 'branch' | 'city' | 'network';
interface AccessBlockDef { key: string; label: string; icon: string }
interface AccessItemDef { label: string; block: string; actions: Record<string, string>; parent?: string }
interface AccessRule { item_key: string; action: string; scope: AccessScope }
interface AccessTemplate { id: string; name: string }
interface PreviewRule { item_key: string; action: string; scope: AccessScope; source: 'unit' | 'personal'; unit_name?: string }

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, data: d };
}

const KIND_LABELS: Record<string, string> = {
  root: 'Компания', department: 'Отдел', branch: 'Филиал', group: 'Группа',
};
const KIND_OPTS = [
  { value: 'department', label: 'Отдел' },
  { value: 'branch', label: 'Филиал' },
  { value: 'group', label: 'Группа' },
];

// ── Styles ──────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  root: { display: 'flex', height: '100%', fontFamily: "'Manrope',system-ui,sans-serif", fontSize: 14 },
  tree: { width: 280, flexShrink: 0, borderRight: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', flexDirection: 'column', overflowY: 'auto' },
  treeHead: { padding: '12px 14px 10px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  treeTitle: { fontSize: 14, fontWeight: 700, color: 'var(--text)' },
  addBtn: { padding: '5px 10px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' },
  treeScroll: { flex: 1, overflowY: 'auto', padding: '8px 0' },
  treeItem: { display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px', cursor: 'pointer', borderLeft: '3px solid transparent', userSelect: 'none' as const },
  treeItemActive: { background: 'rgba(2,189,182,0.1)', borderLeft: '3px solid var(--primary)' },
  treeItemArchived: { opacity: 0.45 },
  kindDot: { width: 8, height: 8, borderRadius: '50%', flexShrink: 0 },
  content: { flex: 1, overflowY: 'auto', padding: '20px 24px' },
  empty: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 },
  title: { fontSize: 18, fontWeight: 700, color: 'var(--text)', margin: 0 },
  badge: { padding: '3px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 11, color: 'var(--text-2)' },
  tabs: { display: 'flex', gap: 2, marginBottom: 16, borderBottom: '1px solid var(--border)' },
  tab: { padding: '8px 14px', border: 'none', borderBottom: '2px solid transparent', background: 'transparent', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' },
  tabActive: { color: 'var(--primary)', borderBottom: '2px solid var(--primary)' },
  section: { marginBottom: 20 },
  sectionTitle: { fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 8 },
  row: { display: 'flex', gap: 10, marginBottom: 10, alignItems: 'flex-end', flexWrap: 'wrap' as const },
  label: { fontSize: 12, color: 'var(--text-2)', marginBottom: 4, display: 'block' },
  input: { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const, background: 'var(--surface)' },
  select: { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', background: 'var(--surface)', outline: 'none', boxSizing: 'border-box' as const },
  btn: { padding: '7px 14px', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 },
  btnPrimary: { background: 'var(--primary)', color: 'var(--surface)' },
  btnSecondary: { background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' },
  btnDanger: { background: 'var(--danger,#e53e3e)', color: '#fff' },
  err: { color: 'var(--danger,#e53e3e)', fontSize: 12, marginTop: 4 },
  divider: { height: 1, background: 'var(--border)', margin: '16px 0' },
  chip: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', background: 'var(--primary-soft,rgba(2,189,182,0.1))', border: '1px solid var(--primary)', borderRadius: 6, fontSize: 12 },
  chipRemove: { cursor: 'pointer', color: 'var(--text-2)', fontSize: 14, lineHeight: 1 },
  memberRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 7, marginBottom: 6 },
  permRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 6, marginBottom: 2 },
};

const KIND_COLORS: Record<string, string> = {
  root: '#263CD9', department: '#02BDB6', branch: '#6366f1', group: '#f59e0b',
};

// ── Tree node component ───────────────────────────────────────────────────────

function TreeNode({ node, depth, selectedId, onSelect, showArchived }: {
  node: OrgUnit; depth: number; selectedId: string | null; onSelect: (id: string) => void; showArchived: boolean;
}) {
  const [expanded, setExpanded] = useState(depth < 2);
  const visibleChildren = (node.children ?? []).filter(c => showArchived || !c.is_archived);
  const hasChildren = visibleChildren.length > 0;
  return (
    <div>
      <div style={{ ...S.treeItem, ...(selectedId === node.id ? S.treeItemActive : {}), ...(node.is_archived ? S.treeItemArchived : {}), paddingLeft: 10 + depth * 16 }}
        onClick={() => onSelect(node.id)}>
        {hasChildren && (
          <span style={{ width: 14, textAlign: 'center', fontSize: 11, color: 'var(--text-3)', cursor: 'pointer' }}
            onClick={e => { e.stopPropagation(); setExpanded(v => !v); }}>
            {expanded ? '▼' : '▶'}
          </span>
        )}
        {!hasChildren && <span style={{ width: 14 }} />}
        <span style={{ ...S.kindDot, background: KIND_COLORS[node.kind] ?? '#888' }} />
        <span style={{ flex: 1, fontSize: 13, fontWeight: selectedId === node.id ? 700 : 500, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>
          {node.short_name || node.name}
        </span>
        {node.member_count > 0 && <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{node.member_count}</span>}
      </div>
      {expanded && visibleChildren.map(c => (
        <TreeNode key={c.id} node={c} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} showArchived={showArchived} />
      ))}
    </div>
  );
}

// ── Basic tab ─────────────────────────────────────────────────────────────────

function BasicTab({ node, canEdit, allUnits, crmBranches, onRefresh, onDeleted }: {
  node: OrgUnit; canEdit: boolean; allUnits: OrgUnit[]; crmBranches: CrmBranch[];
  onRefresh: () => void; onDeleted: (parentId: string | null) => void;
}) {
  const [form, setForm] = useState({
    name: node.name, short_name: node.short_name ?? '',
    kind: node.kind, head_user_id: node.head_user_id ?? '', branch_id: node.branch_id ?? '',
  });
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    setForm({ name: node.name, short_name: node.short_name ?? '', kind: node.kind, head_user_id: node.head_user_id ?? '', branch_id: node.branch_id ?? '' });
  }, [node.id]);

  useEffect(() => {
    api('GET', '/api/org/staff').then(r => { if (r.ok) setStaff(r.data as StaffOption[]); });
  }, []);

  async function save() {
    setSaving(true); setErr('');
    const r = await api('PATCH', `/api/org/units/${node.id}`, {
      name: form.name.trim(), short_name: form.short_name.trim() || null,
      kind: form.kind, head_user_id: form.head_user_id || null, branch_id: form.branch_id || null,
    });
    setSaving(false);
    if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
    toast.success('Сохранено'); onRefresh();
  }

  async function archive() {
    if (!await showConfirm(`Перенести «${node.name}» в архив?`)) return;
    const r = await api('POST', `/api/org/units/${node.id}/archive`);
    if (!r.ok) { toast.error(r.data.error || 'Нельзя архивировать'); return; }
    toast.success('В архиве'); onRefresh();
  }

  async function restore() {
    const r = await api('POST', `/api/org/units/${node.id}/restore`);
    if (!r.ok) { toast.error(r.data.error || 'Нельзя восстановить'); return; }
    toast.success('Восстановлен'); onRefresh();
  }

  async function deleteNode() {
    const infoR = await api('GET', `/api/org/units/${node.id}/delete-info`);
    if (!infoR.ok) { toast.error('Не удалось получить информацию об узле'); return; }
    const info = infoR.data as { name: string; child_count: number; member_count: number; perm_count: number; has_department_code: boolean };
    const parts = [`Удалить узел «${info.name}»? Вместе с ним:`];
    if (info.child_count > 0) parts.push(`подузлов — ${info.child_count}`);
    parts.push(`сотрудников в узлах — ${info.member_count} (учётки сотрудников останутся)`);
    if (info.perm_count > 0) parts.push(`наборов прав — ${info.perm_count}`);
    if (info.has_department_code) parts.push('Это отдел ОП: колонка отчётов отдела перестанет подсвечиваться.');
    parts.push('Отменить нельзя.');
    if (!await showConfirm(parts.join('\n'), { okText: 'Удалить', danger: true })) return;
    const r = await api('DELETE', `/api/org/units/${node.id}`);
    if (!r.ok) { toast.error(r.data.error || 'Нельзя удалить'); return; }
    toast.success('Удалено'); onDeleted(node.parent_id);
  }

  const isRoot = node.kind === 'root';
  const showBranchPicker = form.kind === 'branch' && crmBranches.length > 0;

  function handleBranchChange(branchId: string) {
    const br = crmBranches.find(b => b.id === branchId);
    setForm(f => ({ ...f, branch_id: branchId, name: br ? br.name : f.name, short_name: br ? (br.short_code ?? '') : f.short_name }));
  }

  return (
    <div>
      <div style={S.section}>
        <div style={S.row}>
          <div style={{ flex: 2 }}>
            <label style={S.label}>Название *</label>
            <input style={S.input} value={form.name} disabled={!canEdit || isRoot}
              onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
          </div>
          <div style={{ flex: 1 }}>
            <label style={S.label}>Краткое</label>
            <input style={S.input} value={form.short_name} disabled={!canEdit}
              onChange={e => setForm(f => ({ ...f, short_name: e.target.value }))} placeholder="Опционально" />
          </div>
        </div>
        {!isRoot && (
          <div style={{ marginBottom: 10 }}>
            <label style={S.label}>Тип узла</label>
            <select style={S.select} value={form.kind} disabled={!canEdit}
              onChange={e => setForm(f => ({ ...f, kind: e.target.value }))}>
              {KIND_OPTS.filter(o => o.value !== 'branch' || crmBranches.length > 0).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        )}
        {showBranchPicker && (
          <div style={{ marginBottom: 10 }}>
            <label style={S.label}>Филиал CRM *</label>
            <select style={S.select} value={form.branch_id} disabled={!canEdit}
              onChange={e => handleBranchChange(e.target.value)}>
              <option value="">— выбрать филиал —</option>
              {crmBranches.map(b => <option key={b.id} value={b.id}>{b.short_code ? `${b.short_code} — ` : ''}{b.name}{b.city ? ` (${b.city})` : ''}</option>)}
            </select>
          </div>
        )}
        <div style={{ marginBottom: 10 }}>
          <label style={S.label}>Руководитель</label>
          <select style={S.select} value={form.head_user_id} disabled={!canEdit}
            onChange={e => setForm(f => ({ ...f, head_user_id: e.target.value }))}>
            <option value="">— не задан —</option>
            {staff.map(s => <option key={s.id} value={s.id}>{s.display_name}{s.position_name ? ` (${s.position_name})` : ''}</option>)}
          </select>
        </div>
        {err && <div style={S.err}>{err}</div>}
        {canEdit && <button style={{ ...S.btn, ...S.btnPrimary }} onClick={save} disabled={saving}>{saving ? 'Сохраняем…' : 'Сохранить'}</button>}
      </div>

      {!isRoot && canEdit && (
        <>
          <div style={S.divider} />
          <div style={S.section}>
            <div style={S.sectionTitle}>Перемещение</div>
            <MoveNodeForm node={node} allUnits={allUnits} onRefresh={onRefresh} />
          </div>
          <div style={S.divider} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
            {node.is_archived ? (
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={restore}>Вернуть из архива</button>
            ) : (
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={archive}>В архив</button>
            )}
            <button style={{ ...S.btn, ...S.btnDanger }} onClick={deleteNode}>Удалить узел</button>
          </div>
        </>
      )}
    </div>
  );
}

function MoveNodeForm({ node, allUnits, onRefresh }: { node: OrgUnit; allUnits: OrgUnit[]; onRefresh: () => void }) {
  const [parentId, setParentId] = useState(node.parent_id ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const eligible = allUnits.filter(u => u.id !== node.id && !u.is_archived);

  async function move() {
    if (!parentId) { setErr('Выберите новый родительский узел'); return; }
    setSaving(true); setErr('');
    const r = await api('POST', `/api/org/units/${node.id}/move`, { parent_id: parentId });
    setSaving(false);
    if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
    toast.success('Перемещено'); onRefresh();
  }

  return (
    <div style={S.row}>
      <div style={{ flex: 1 }}>
        <label style={S.label}>Переместить в</label>
        <select style={S.select} value={parentId} onChange={e => setParentId(e.target.value)}>
          <option value="">— выбрать родителя —</option>
          {eligible.map(u => <option key={u.id} value={u.id}>{u.path || u.name} ({KIND_LABELS[u.kind] ?? u.kind})</option>)}
        </select>
      </div>
      <button style={{ ...S.btn, ...S.btnSecondary }} onClick={move} disabled={saving}>{saving ? '…' : 'Переместить'}</button>
      {err && <div style={{ ...S.err, width: '100%' }}>{err}</div>}
    </div>
  );
}

// ── Members tab ───────────────────────────────────────────────────────────────

function MembersTab({ node, canEdit, onRefresh }: { node: OrgUnit; canEdit: boolean; onRefresh: () => void }) {
  const [members, setMembers] = useState<Array<{ id: string; display_name: string; position_name: string | null; is_head: boolean }>>([]);
  const [allStaff, setAllStaff] = useState<StaffOption[]>([]);
  const [addId, setAddId] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    const [rm, rs] = await Promise.all([
      api('GET', `/api/org/units/${node.id}/members`),
      api('GET', '/api/org/staff'),
    ]);
    if (rm.ok) setMembers(rm.data as typeof members);
    if (rs.ok) setAllStaff(rs.data as StaffOption[]);
  }, [node.id]);

  useEffect(() => { load(); }, [load]);

  async function addMember() {
    if (!addId) return;
    const next = members.find(m => m.id === addId) ? members : [...members, { id: addId, display_name: '', position_name: null, is_head: false }];
    await save(next.map(m => m.id));
    setAddId('');
  }

  async function removeMember(id: string) {
    await save(members.filter(m => m.id !== id).map(m => m.id));
  }

  async function save(ids: string[]) {
    setSaving(true); setErr('');
    const r = await api('PUT', `/api/org/units/${node.id}/members`, { user_ids: ids });
    setSaving(false);
    if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
    toast.success('Сохранено'); load(); onRefresh();
  }

  const memberIds = new Set(members.map(m => m.id));
  const available = allStaff.filter(s => !memberIds.has(s.id));

  return (
    <div>
      {node.head_name && (
        <div style={{ padding: '8px 12px', background: 'rgba(2,189,182,0.08)', borderRadius: 8, marginBottom: 12, fontSize: 13 }}>
          Руководитель: <strong>{node.head_name}</strong>
          <span style={{ fontSize: 11, color: 'var(--text-2)', marginLeft: 8 }}>Задаётся в «Основное»</span>
        </div>
      )}
      <div style={S.section}>
        <div style={S.sectionTitle}>Участники ({members.length})</div>
        {members.map(m => (
          <div key={m.id} style={S.memberRow}>
            <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{m.display_name || m.id}</span>
            <span style={{ fontSize: 11, color: 'var(--text-2)' }}>{m.position_name ?? '—'}</span>
            {canEdit && (
              <button style={{ ...S.btn, ...S.btnSecondary, padding: '3px 8px', fontSize: 11 }}
                onClick={() => removeMember(m.id)} disabled={saving}>✕</button>
            )}
          </div>
        ))}
        {members.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 12, marginBottom: 8 }}>Нет участников</div>}
        {canEdit && (
          <div style={{ ...S.row, marginTop: 8 }}>
            <div style={{ flex: 1 }}>
              <select style={S.select} value={addId} onChange={e => setAddId(e.target.value)}>
                <option value="">— добавить сотрудника —</option>
                {available.map(s => <option key={s.id} value={s.id}>{s.display_name}{s.position_name ? ` (${s.position_name})` : ''}</option>)}
              </select>
            </div>
            <button style={{ ...S.btn, ...S.btnPrimary }} onClick={addMember} disabled={saving || !addId}>Добавить</button>
          </div>
        )}
        {err && <div style={S.err}>{err}</div>}
      </div>
    </div>
  );
}

// ── Access v3 tab ─────────────────────────────────────────────────────────────

const SCOPE_OPTS: { value: AccessScope; label: string; color: string }[] = [
  { value: 'none', label: 'Нет', color: 'var(--text-3)' },
  { value: 'own', label: 'Личное', color: '#3b82f6' },
  { value: 'branch', label: 'Филиал', color: '#22c55e' },
  { value: 'city', label: 'Город', color: '#8b5cf6' },
  { value: 'network', label: 'Сеть', color: '#f97316' },
];
const SCOPE_RANK: Record<AccessScope, number> = { none: 0, own: 1, branch: 2, city: 3, network: 4 };

function AccessTab({ node, canEdit, grantedItems }: { node: OrgUnit; canEdit: boolean; grantedItems: Set<string> }) {
  const [blocks, setBlocks] = useState<AccessBlockDef[]>([]);
  const [catalog, setCatalog] = useState<Record<string, AccessItemDef>>({});
  const [activeBlock, setActiveBlock] = useState('');
  const [rules, setRules] = useState<Record<string, AccessScope>>({});
  const [savedRules, setSavedRules] = useState<Record<string, AccessScope>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 640);
  const [templates, setTemplates] = useState<AccessTemplate[]>([]);
  const [showApplyTpl, setShowApplyTpl] = useState(false);
  const [saveTplName, setSaveTplName] = useState('');
  const [showSaveTpl, setShowSaveTpl] = useState(false);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [copyFrom, setCopyFrom] = useState(false);
  const [allUnits, setAllUnits] = useState<OrgUnit[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [previewUserId, setPreviewUserId] = useState('');
  const [previewData, setPreviewData] = useState<PreviewRule[] | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [staffForPreview, setStaffForPreview] = useState<StaffOption[]>([]);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    api('GET', '/api/access/catalog').then(r => {
      if (r.ok) {
        setBlocks(r.data.blocks);
        setCatalog(r.data.items);
        if (r.data.blocks.length > 0) setActiveBlock(r.data.blocks[0].key);
      }
    });
    api('GET', '/api/access/templates').then(r => { if (r.ok) setTemplates(r.data); });
  }, []);

  const loadAll = useCallback(async () => {
    const r = await api('GET', `/api/org/units/${node.id}/access`);
    if (r.ok) {
      const ruleMap: Record<string, AccessScope> = {};
      for (const row of (r.data as AccessRule[])) ruleMap[`${row.item_key}:${row.action}`] = row.scope;
      setRules(ruleMap);
      setSavedRules(ruleMap);
    }
  }, [node.id]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const blockItemKeys = Object.keys(catalog).filter(k => catalog[k]?.block === activeBlock);
  const isBlockKey = (k: string) => blockItemKeys.some(ik => k.startsWith(ik + ':'));
  const isDirty = [...new Set([...Object.keys(rules), ...Object.keys(savedRules)])]
    .filter(isBlockKey)
    .some(k => (rules[k] ?? 'none') !== (savedRules[k] ?? 'none'));

  async function switchBlock(key: string) {
    if (isDirty) {
      const ok = await showConfirm('Переключить блок без сохранения изменений?', { danger: false });
      if (!ok) return;
      setRules(prev => {
        const next = { ...prev };
        for (const k of blockItemKeys.flatMap(ik => Object.keys(prev).filter(r => r.startsWith(ik + ':')))) delete next[k];
        return { ...next, ...Object.fromEntries(Object.entries(savedRules).filter(([k]) => isBlockKey(k))) };
      });
    }
    setActiveBlock(key);
    setSearch('');
  }

  function setRowAll(itemKey: string, def: AccessItemDef, scope: AccessScope) {
    setRules(prev => {
      const next = { ...prev };
      for (const act of Object.keys(def.actions)) {
        if (scope === 'none') delete next[`${itemKey}:${act}`];
        else next[`${itemKey}:${act}`] = scope;
      }
      return next;
    });
  }

  function setBlockAll(scope: AccessScope) {
    setRules(prev => {
      const next = { ...prev };
      for (const ik of blockItemKeys) {
        const def = catalog[ik];
        if (!def) continue;
        for (const act of Object.keys(def.actions)) {
          if (scope === 'none') delete next[`${ik}:${act}`]; else next[`${ik}:${act}`] = scope;
        }
      }
      return next;
    });
  }

  async function openCopyFrom() {
    const r = await api('GET', '/api/org/units');
    if (r.ok) setAllUnits((r.data as OrgUnit[]).filter((u: OrgUnit) => u.id !== node.id));
    setCopyFrom(true);
  }

  async function doCopyFrom(sourceId: string) {
    const r = await api('GET', `/api/org/units/${sourceId}/access`);
    if (!r.ok) { toast.error('Не удалось загрузить права'); return; }
    const srcMap: Record<string, AccessScope> = {};
    for (const row of (r.data as AccessRule[])) srcMap[`${row.item_key}:${row.action}`] = row.scope;
    setRules(prev => {
      const next: Record<string, AccessScope> = {};
      for (const [k, s] of Object.entries(prev)) { if (!isBlockKey(k)) next[k] = s; }
      for (const [k, s] of Object.entries(srcMap)) { if (isBlockKey(k)) next[k] = s; }
      return next;
    });
    setCopyFrom(false);
    toast.info(`Скопировано — не забудьте сохранить`);
  }

  function setScope(itemKey: string, action: string, scope: AccessScope) {
    setRules(prev => {
      const next = { ...prev };
      const viewKey = `${itemKey}:view`;
      const viewScope = next[viewKey] ?? 'none';
      if (scope === 'none') { delete next[`${itemKey}:${action}`]; } else { next[`${itemKey}:${action}`] = scope; }
      if (action !== 'view') {
        if (scope !== 'none' && SCOPE_RANK[scope] > SCOPE_RANK[viewScope]) {
          next[viewKey] = scope;
          toast.info(`«Видеть» поднято до «${SCOPE_OPTS.find(o => o.value === scope)?.label}»`);
        }
      } else {
        const itemDef = catalog[itemKey];
        if (itemDef) {
          for (const act of Object.keys(itemDef.actions)) {
            if (act === 'view') continue;
            const actKey = `${itemKey}:${act}`;
            const actScope = next[actKey] ?? 'none';
            if (actScope !== 'none' && SCOPE_RANK[actScope] > SCOPE_RANK[scope]) {
              if (scope === 'none') { delete next[actKey]; } else { next[actKey] = scope; }
            }
          }
        }
      }
      return next;
    });
  }

  async function save() {
    setSaving(true); setErr('');
    const ruleArr: AccessRule[] = Object.entries(rules)
      .filter(([k]) => isBlockKey(k))
      .map(([k, scope]) => { const [item_key, action] = k.split(':'); return { item_key, action, scope }; });
    const r = await api('PUT', `/api/org/units/${node.id}/access`, { block: activeBlock, rules: ruleArr });
    setSaving(false);
    if (!r.ok) { setErr(r.data?.error || 'Ошибка'); return; }
    toast.success('Права сохранены');
    setSavedRules(prev => {
      const next = Object.fromEntries(Object.entries(prev).filter(([k]) => !isBlockKey(k)));
      return { ...next, ...Object.fromEntries(Object.entries(rules).filter(([k]) => isBlockKey(k))) };
    });
  }

  async function applyTemplate(tplId: string) {
    const ok = await showConfirm('Права узла будут заменены правами из шаблона. Продолжить?', { danger: false });
    if (!ok) return;
    const r = await api('POST', `/api/access/templates/${tplId}/apply`, { unit_id: node.id });
    if (!r.ok) { toast.error(r.data?.error || 'Ошибка'); return; }
    toast.success('Шаблон применён'); setShowApplyTpl(false); loadAll();
  }

  async function saveAsTemplate() {
    if (!saveTplName.trim()) return;
    const r1 = await api('POST', '/api/access/templates', { name: saveTplName.trim() });
    if (!r1.ok) { toast.error(r1.data?.error || 'Ошибка'); return; }
    const tplId = r1.data.id;
    const ruleArr = Object.entries(rules).map(([k, scope]) => { const [item_key, action] = k.split(':'); return { item_key, action, scope }; });
    if (ruleArr.length > 0) {
      const r2 = await api('PUT', `/api/access/templates/${tplId}`, { rules: ruleArr });
      if (!r2.ok) { toast.error('Шаблон создан, но не удалось сохранить правила'); return; }
    }
    toast.success('Шаблон создан'); setShowSaveTpl(false); setSaveTplName('');
    api('GET', '/api/access/templates').then(r2 => { if (r2.ok) setTemplates(r2.data); });
  }

  const blockItems = Object.entries(catalog).filter(([, def]) => def.block === activeBlock);
  const blockActionKeys = new Set(blockItems.flatMap(([, def]) => Object.keys(def.actions)));
  const visibleCols = ACTION_COLUMNS.filter(col => blockActionKeys.has(col.key));
  const parentKeySet = new Set(blockItems.map(([, def]) => def.parent).filter(Boolean) as string[]);
  const searchLow = search.toLowerCase();
  const displayItems = blockItems.filter(([itemKey, def]) => {
    if (def.parent && collapsed.has(def.parent)) return false;
    if (!searchLow) return true;
    return def.label.toLowerCase().includes(searchLow) || itemKey.toLowerCase().includes(searchLow);
  });

  function blockGrantedCount(bk: string): [number, number] {
    const items = Object.keys(catalog).filter(k => catalog[k]?.block === bk);
    const N = items.filter(ik => Object.keys(savedRules).some(r => r.startsWith(ik + ':'))).length;
    return [N, items.length];
  }

  async function openPreview() {
    if (staffForPreview.length === 0) {
      const r = await api('GET', '/api/org/staff');
      if (r.ok) setStaffForPreview(r.data as StaffOption[]);
    }
    setShowPreview(true);
    setPreviewData(null);
    setPreviewUserId('');
  }

  async function loadPreview(userId: string) {
    setPreviewUserId(userId);
    if (!userId) { setPreviewData(null); return; }
    setPreviewLoading(true);
    const r = await api('GET', `/api/access/preview/${userId}`);
    setPreviewLoading(false);
    if (r.ok) setPreviewData(r.data as PreviewRule[]);
    else toast.error('Не удалось загрузить права');
  }

  return (
    <div style={{ display: 'flex', gap: 16, minHeight: 300, flexDirection: isMobile ? 'column' : 'row' }}>
      {isMobile ? (
        <select value={activeBlock} onChange={e => switchBlock(e.target.value)} style={S.select}>
          {blocks.map(b => <option key={b.key} value={b.key}>{b.icon} {b.label}</option>)}
        </select>
      ) : (
        <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {blocks.map(b => {
            const [N, M] = blockGrantedCount(b.key);
            const isActive = b.key === activeBlock;
            return (
              <button key={b.key} title={sidebarCollapsed ? b.label : undefined}
                style={{ ...S.btn, textAlign: 'left' as const, padding: '6px 10px', fontSize: 12, width: sidebarCollapsed ? 36 : 150, display: 'flex', alignItems: 'center', gap: 6, ...(isActive ? S.btnPrimary : S.btnSecondary) }}
                onClick={() => switchBlock(b.key)}>
                <span>{b.icon}</span>
                {!sidebarCollapsed && <>
                  <span style={{ flex: 1 }}>{b.label}</span>
                  <Tip id="org.block_count">
                    <span style={{ fontSize: 10, opacity: 0.7, flexShrink: 0 }}>{N}/{M}</span>
                  </Tip>
                </>}
              </button>
            );
          })}
          <button title={sidebarCollapsed ? 'Развернуть' : 'Свернуть'}
            style={{ ...S.btn, ...S.btnSecondary, padding: '4px', fontSize: 11, width: sidebarCollapsed ? 36 : 150, marginTop: 4, textAlign: 'center' as const }}
            onClick={() => setSidebarCollapsed(v => !v)}>
            {sidebarCollapsed ? '▶' : '◀'}
          </button>
        </div>
      )}

      <div style={{ flex: 1, overflowX: 'auto', minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' as const }}>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск…"
            style={{ ...S.input, width: 150, padding: '4px 8px', fontSize: 12 }} />
          {canEdit && (<>
            <button style={{ ...S.btn, ...S.btnSecondary, padding: '4px 8px', fontSize: 11 }} onClick={() => setBlockAll('branch')}>Всё «Филиал»</button>
            <button style={{ ...S.btn, ...S.btnSecondary, padding: '4px 8px', fontSize: 11 }} onClick={() => setBlockAll('none')}>Сбросить</button>
            <button style={{ ...S.btn, ...S.btnSecondary, padding: '4px 8px', fontSize: 11 }} onClick={openCopyFrom}>Скопировать из…</button>
          </>)}
          <Tip id="org.preview_user">
            <button style={{ ...S.btn, ...S.btnSecondary, padding: '4px 8px', fontSize: 11 }} onClick={openPreview}>Проверить как сотрудник…</button>
          </Tip>
        </div>

        {displayItems.length === 0 ? (
          <div style={{ color: 'var(--text-3)', padding: 16, fontSize: 13 }}>Нет пунктов</div>
        ) : (
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', minWidth: 160 }}>Пункт</th>
                {visibleCols.map(col => (
                  <th key={col.key} style={{ padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' as const, textAlign: 'center' }}>
                    {col.label}
                  </th>
                ))}
                {canEdit && <th style={{ width: 28, borderBottom: '1px solid var(--border)' }} />}
              </tr>
            </thead>
            <tbody>
              {displayItems.map(([itemKey, def]) => {
                const isParent = parentKeySet.has(itemKey);
                const isChild = !!def.parent;
                const isCollapsed = collapsed.has(itemKey);
                return (
                  <tr key={itemKey} style={{ background: isChild ? 'var(--surface-2)' : undefined }}>
                    <td style={{ padding: '5px 8px', paddingLeft: isChild ? 24 : 8, color: 'var(--text)', fontWeight: isParent ? 600 : 500, borderBottom: '1px solid var(--border)' }}>
                      {isParent && (
                        <button onClick={() => setCollapsed(prev => { const s = new Set(prev); s.has(itemKey) ? s.delete(itemKey) : s.add(itemKey); return s; })}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0 4px 0 0', fontSize: 10, color: 'var(--text-3)', verticalAlign: 'middle' }}>
                          {isCollapsed ? '▶' : '▼'}
                        </button>
                      )}
                      <Tip text={itemKey}><span>{def.label}</span></Tip>
                      {!grantedItems.has(itemKey) && (
                        <Tip id="org.new_item">
                          <span style={{ marginLeft: 5, padding: '1px 5px', background: '#22c55e', color: '#fff', borderRadius: 4, fontSize: 10, fontWeight: 700, verticalAlign: 'middle' }}>новое</span>
                        </Tip>
                      )}
                    </td>
                    {visibleCols.map(col => {
                      if (!(col.key in def.actions)) return <td key={col.key} style={{ padding: '4px 8px', textAlign: 'center', color: 'var(--text-3)', borderBottom: '1px solid var(--border)' }}>—</td>;
                      const scope = rules[`${itemKey}:${col.key}`] ?? 'none';
                      const colorEntry = SCOPE_OPTS.find(o => o.value === scope)!;
                      return (
                        <td key={col.key} style={{ padding: '4px 8px', textAlign: 'center', borderBottom: '1px solid var(--border)' }}>
                          {canEdit ? (
                            <select value={scope} onChange={e => setScope(itemKey, col.key, e.target.value as AccessScope)}
                              style={{ padding: '3px 5px', fontSize: 11, border: `1px solid ${scope === 'none' ? 'var(--border)' : colorEntry.color}`, borderRadius: 5, background: scope === 'none' ? 'var(--surface-2)' : colorEntry.color + '22', color: scope === 'none' ? 'var(--text-3)' : colorEntry.color, cursor: 'pointer', outline: 'none', fontFamily: 'inherit', fontWeight: 600 }}>
                              {SCOPE_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          ) : (
                            <span style={{ color: scope === 'none' ? 'var(--text-3)' : colorEntry.color, fontWeight: 600 }}>{colorEntry.label}</span>
                          )}
                        </td>
                      );
                    })}
                    {canEdit && (
                      <td style={{ padding: '4px 2px', textAlign: 'center', borderBottom: '1px solid var(--border)' }}>
                        <select title="Всю строку"
                          onChange={e => { if (e.target.value) { setRowAll(itemKey, def, e.target.value as AccessScope); e.target.value = ''; } }}
                          style={{ padding: '2px', fontSize: 10, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface-2)', color: 'var(--text-2)', cursor: 'pointer', outline: 'none', maxWidth: 26 }}>
                          <option value="">≡</option>
                          {SCOPE_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {err && <div style={S.err}>{err}</div>}

        {canEdit && (
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' as const, alignItems: 'center' }}>
            <button style={{ ...S.btn, ...S.btnPrimary }} onClick={save} disabled={saving || !isDirty}>
              {saving ? 'Сохраняем…' : 'Сохранить'}
            </button>
            <div style={{ position: 'relative' }}>
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={() => { setShowApplyTpl(v => !v); setShowSaveTpl(false); }}>
                Применить шаблон…
              </button>
              {showApplyTpl && (
                <div style={{ position: 'absolute', top: '100%', left: 0, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 7, padding: 8, zIndex: 100, minWidth: 200, boxShadow: '0 4px 16px rgba(0,0,0,.12)', marginTop: 2 }}>
                  {templates.length === 0
                    ? <div style={{ color: 'var(--text-3)', fontSize: 12, padding: '4px 8px' }}>Шаблонов нет</div>
                    : templates.map(t => (
                      <div key={t.id} style={{ padding: '6px 8px', cursor: 'pointer', borderRadius: 5, fontSize: 12, color: 'var(--text)' }}
                        onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-2)')}
                        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                        onClick={() => applyTemplate(t.id)}>
                        {t.name}
                      </div>
                    ))
                  }
                </div>
              )}
            </div>
            {showSaveTpl ? (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input style={{ ...S.input, width: 180, padding: '5px 8px', fontSize: 12 }}
                  placeholder="Название шаблона…" value={saveTplName}
                  onChange={e => setSaveTplName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveAsTemplate(); if (e.key === 'Escape') { setShowSaveTpl(false); setSaveTplName(''); } }}
                  autoFocus />
                <button style={{ ...S.btn, ...S.btnPrimary, padding: '5px 10px' }} onClick={saveAsTemplate}>OK</button>
                <button style={{ ...S.btn, ...S.btnSecondary, padding: '5px 10px' }} onClick={() => { setShowSaveTpl(false); setSaveTplName(''); }}>✕</button>
              </div>
            ) : (
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={() => { setShowSaveTpl(true); setShowApplyTpl(false); }}>
                Сохранить как шаблон…
              </button>
            )}
          </div>
        )}

        {showPreview && (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => setShowPreview(false)}>
            <div style={{ background: 'var(--surface)', borderRadius: 10, padding: 20, width: 540, maxWidth: '95vw', maxHeight: '80vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,.2)' }}
              onClick={e => e.stopPropagation()}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)', marginBottom: 10 }}>Проверить как сотрудник</div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center' }}>
                <select style={{ ...S.select, flex: 1 }} value={previewUserId} onChange={e => loadPreview(e.target.value)}>
                  <option value="">— выбрать сотрудника —</option>
                  {staffForPreview.map(s => <option key={s.id} value={s.id}>{s.display_name}{s.position_name ? ` (${s.position_name})` : ''}</option>)}
                </select>
              </div>
              {previewLoading && <div style={{ color: 'var(--text-2)', fontSize: 12 }}>Загрузка…</div>}
              {previewData && (
                previewData.length === 0
                  ? <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Нет прав</div>
                  : (() => {
                    const byBlock: Record<string, PreviewRule[]> = {};
                    for (const rule of previewData) {
                      const blk = catalog[rule.item_key]?.block ?? 'other';
                      if (!byBlock[blk]) byBlock[blk] = [];
                      byBlock[blk].push(rule);
                    }
                    return blocks.filter(b => byBlock[b.key]).map(b => (
                      <div key={b.key} style={{ marginBottom: 12 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 4 }}>{b.icon} {b.label}</div>
                        {Object.entries(
                          byBlock[b.key].reduce<Record<string, PreviewRule[]>>((acc, r) => {
                            if (!acc[r.item_key]) acc[r.item_key] = [];
                            acc[r.item_key].push(r);
                            return acc;
                          }, {})
                        ).map(([ik, rows]) => (
                          <div key={ik} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
                            <span style={{ flex: 1, color: 'var(--text)', fontWeight: 500 }}>{catalog[ik]?.label ?? ik}</span>
                            <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' as const, justifyContent: 'flex-end' }}>
                              {rows.map(r => {
                                const col = SCOPE_OPTS.find(o => o.value === r.scope);
                                return (
                                  <span key={r.action} style={{ padding: '1px 5px', border: `1px solid ${col?.color ?? 'var(--border)'}`, borderRadius: 4, fontSize: 11, color: col?.color ?? 'var(--text-2)', background: (col?.color ?? '') + '18' }}>
                                    {ACTION_COLUMNS.find(c => c.key === r.action)?.label ?? r.action}: {col?.label}
                                    {r.source === 'personal' && <span title="личное право" style={{ marginLeft: 3, opacity: 0.6 }}>★</span>}
                                    {r.source === 'unit' && r.unit_name && <span title={r.unit_name} style={{ marginLeft: 3, opacity: 0.5 }}>({r.unit_name})</span>}
                                  </span>
                                );
                              })}
                            </span>
                          </div>
                        ))}
                      </div>
                    ));
                  })()
              )}
              <button style={{ ...S.btn, ...S.btnSecondary, marginTop: 12, width: '100%' }} onClick={() => setShowPreview(false)}>Закрыть</button>
            </div>
          </div>
        )}

        {copyFrom && (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => setCopyFrom(false)}>
            <div style={{ background: 'var(--surface)', borderRadius: 10, padding: 20, minWidth: 280, maxHeight: '70vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,.2)' }}
              onClick={e => e.stopPropagation()}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)', marginBottom: 8 }}>Скопировать блок из узла</div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>Правила блока «{blocks.find(b => b.key === activeBlock)?.label}» будут заменены.</div>
              {allUnits.length === 0
                ? <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Нет других узлов</div>
                : allUnits.map(u => (
                  <div key={u.id} style={{ padding: '7px 10px', cursor: 'pointer', borderRadius: 6, fontSize: 12, color: 'var(--text)', marginBottom: 2 }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-2)')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                    onClick={() => doCopyFrom(u.id)}>
                    {u.name}
                  </div>
                ))
              }
              <button style={{ ...S.btn, ...S.btnSecondary, marginTop: 10, width: '100%' }} onClick={() => setCopyFrom(false)}>Отмена</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Create node form ──────────────────────────────────────────────────────────

function CreateNodeForm({ parentId, crmBranches, onDone, onCancel }: {
  parentId: string | null; crmBranches: CrmBranch[]; onDone: () => void; onCancel: () => void;
}) {
  const [form, setForm] = useState({ name: '', short_name: '', kind: 'department', branch_id: '' });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  async function save() {
    if (!form.name.trim()) { setErr('Название обязательно'); return; }
    if (form.kind === 'branch' && !form.branch_id) { setErr('Выберите филиал CRM'); return; }
    setSaving(true); setErr('');
    const r = await api('POST', '/api/org/units', {
      name: form.name.trim(), short_name: form.short_name.trim() || null,
      kind: form.kind, parent_id: parentId, branch_id: form.branch_id || null,
    });
    setSaving(false);
    if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
    toast.success('Узел создан'); onDone();
  }

  function handleBranchChange(branchId: string) {
    const br = crmBranches.find(b => b.id === branchId);
    setForm(f => ({ ...f, branch_id: branchId, name: br ? br.name : f.name, short_name: br ? (br.short_code ?? '') : f.short_name }));
  }

  const opts = KIND_OPTS.filter(o => o.value !== 'branch' || crmBranches.length > 0);
  const showBranch = form.kind === 'branch' && crmBranches.length > 0;
  const canSave = !!form.name.trim() && (form.kind !== 'branch' || !!form.branch_id);

  return (
    <div style={{ padding: '12px 14px', background: 'var(--surface-2)', borderRadius: 8, margin: '8px 8px 0' }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8 }}>
        {parentId ? 'Дочерний узел' : 'Корневой узел'}
      </div>
      <div style={{ marginBottom: 8 }}>
        <label style={S.label}>Название *</label>
        <input style={{ ...S.input, fontSize: 13 }} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Название узла" />
      </div>
      <div style={{ marginBottom: 8 }}>
        <label style={S.label}>Краткое</label>
        <input style={{ ...S.input, fontSize: 13 }} value={form.short_name} onChange={e => setForm(f => ({ ...f, short_name: e.target.value }))} placeholder="Опционально" />
      </div>
      {parentId && (
        <div style={{ marginBottom: 8 }}>
          <label style={S.label}>Тип</label>
          <select style={{ ...S.select, fontSize: 13 }} value={form.kind}
            onChange={e => setForm(f => ({ ...f, kind: e.target.value, branch_id: '' }))}>
            {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      )}
      {showBranch && (
        <div style={{ marginBottom: 8 }}>
          <label style={S.label}>Филиал CRM *</label>
          <select style={{ ...S.select, fontSize: 13 }} value={form.branch_id} onChange={e => handleBranchChange(e.target.value)}>
            <option value="">— выбрать —</option>
            {crmBranches.map(b => <option key={b.id} value={b.id}>{b.short_code ? `${b.short_code} — ` : ''}{b.name}{b.city ? ` (${b.city})` : ''}</option>)}
          </select>
        </div>
      )}
      {err && <div style={S.err}>{err}</div>}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 12 }} onClick={save} disabled={saving || !canSave}>{saving ? '…' : 'Создать'}</button>
        <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={onCancel}>Отмена</button>
      </div>
    </div>
  );
}

// ── Flatten tree for move picker ──────────────────────────────────────────────

function flattenTree(nodes: OrgUnit[], parentPath = ''): OrgUnit[] {
  if (!Array.isArray(nodes)) return [];
  const result: OrgUnit[] = [];
  for (const n of nodes) {
    const path = parentPath ? `${parentPath} › ${n.short_name || n.name}` : (n.short_name || n.name);
    result.push({ ...n, path });
    result.push(...flattenTree(n.children ?? [], path));
  }
  return result;
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function OrgStructurePage() {
  const canView = usePerm('settings.org', 'view');
  const canEdit = usePerm('settings.org', 'edit');
  const [tree, setTree] = useState<OrgUnit[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'basic' | 'members' | 'perms'>('basic');
  const [showCreate, setShowCreate] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [crmBranches, setCrmBranches] = useState<CrmBranch[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [grantedItems, setGrantedItems] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    const r = await api('GET', '/api/org/tree');
    setLoading(false);
    if (!r.ok) { setErr(r.data.error || 'Ошибка загрузки'); return; }
    if (!Array.isArray(r.data)) { setErr('Не удалось загрузить структуру'); return; }
    setTree(r.data as OrgUnit[]);
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api('GET', '/api/org/branches').then(r => { if (r.ok) setCrmBranches(r.data as CrmBranch[]); });
    api('GET', '/api/access/granted-items').then(r => { if (r.ok) setGrantedItems(new Set(r.data as string[])); });
  }, []);

  const allFlat = flattenTree(tree);
  const selectedNode = allFlat.find(n => n.id === selectedId) ?? null;

  function handleDeleted(parentId: string | null) {
    setSelectedId(parentId);
    load();
  }

  if (!canView) {
    return <div style={{ padding: 24, color: 'var(--text-2)' }}>Нет доступа к разделу «Структура компании»</div>;
  }

  if (loading) return <div style={{ padding: 24, color: 'var(--text-2)' }}>Загрузка…</div>;
  if (err) return <div style={{ padding: 24, color: 'var(--danger,#e53e3e)' }}>{err}</div>;

  return (
    <div style={{ ...S.root, flexDirection: typeof window !== 'undefined' && window.innerWidth <= 640 ? 'column' : 'row' }}>
      {/* Left: tree */}
      <div style={{ ...S.tree, width: typeof window !== 'undefined' && window.innerWidth <= 640 ? '100%' : 280, flexShrink: 0 }}>
        <div style={S.treeHead}>
          <span style={S.treeTitle}>Структура</span>
          {canEdit && (
            <button style={S.addBtn} onClick={() => setShowCreate(v => !v)}>
              {showCreate ? '✕' : '+ Узел'}
            </button>
          )}
        </div>
        {showCreate && (
          <CreateNodeForm parentId={selectedId} crmBranches={crmBranches} onDone={() => { setShowCreate(false); load(); }} onCancel={() => setShowCreate(false)} />
        )}
        <div style={{ padding: '6px 14px', borderBottom: '1px solid var(--border)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-2)', cursor: 'pointer' }}>
            <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
            Показывать архив
          </label>
        </div>
        <div style={S.treeScroll}>
          {tree.length === 0 && (
            <div style={{ padding: '16px 14px', color: 'var(--text-3)', fontSize: 12 }}>
              {canEdit ? 'Нажмите «+ Узел», чтобы создать корень структуры' : 'Структура не настроена'}
            </div>
          )}
          {tree.filter(n => showArchived || !n.is_archived).map(n => (
            <TreeNode key={n.id} node={n} depth={0} selectedId={selectedId}
              onSelect={id => { setSelectedId(id); setActiveTab('basic'); }} showArchived={showArchived} />
          ))}
        </div>
      </div>

      {/* Right: node card */}
      {selectedNode ? (
        <div style={S.content}>
          <div style={S.header}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--text-2)', marginBottom: 4 }}>
                {KIND_LABELS[selectedNode.kind] ?? selectedNode.kind}
                {selectedNode.path && <span> · {selectedNode.path}</span>}
              </div>
              <h2 style={S.title}>{selectedNode.name}</h2>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const }}>
              {selectedNode.is_archived && <span style={S.badge}>Архив</span>}
              <span style={S.badge}>{selectedNode.member_count} участн.</span>
            </div>
          </div>

          <div style={S.tabs}>
            {(['basic', 'members', 'perms'] as const).map(t => (
              <button key={t} style={{ ...S.tab, ...(activeTab === t ? S.tabActive : {}) }} onClick={() => setActiveTab(t)}>
                {t === 'basic' ? 'Основное' : t === 'members' ? 'Участники' : 'Права'}
              </button>
            ))}
          </div>

          {activeTab === 'basic' && (
            <BasicTab key={selectedNode.id + '-basic'} node={selectedNode} canEdit={canEdit}
              allUnits={allFlat} crmBranches={crmBranches} onRefresh={load} onDeleted={handleDeleted} />
          )}
          {activeTab === 'members' && (
            <MembersTab key={selectedNode.id + '-members'} node={selectedNode} canEdit={canEdit} onRefresh={load} />
          )}
          {activeTab === 'perms' && (
            <AccessTab key={selectedNode.id + '-perms'} node={selectedNode} canEdit={canEdit} grantedItems={grantedItems} />
          )}
        </div>
      ) : (
        <div style={S.empty}>Выберите узел структуры</div>
      )}
    </div>
  );
}
