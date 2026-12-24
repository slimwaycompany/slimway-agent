import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { useRole, useUserId, useCanChangePasswords, useCan } from '../../lib/permContext';
import { ACTION_COLUMNS } from '../../lib/accessLabels';
import { Avatar } from '../../components/ui/Avatar';

// ── Types ──────────────────────────────────────────────────────────────────────

interface StaffMember {
  id: string; login: string; display_name: string; full_name: string | null; role: 'admin' | 'manager';
  phone: string | null; iin: string | null; is_active: boolean; fired_at: string | null;
  last_login_at: string | null; created_at: string;
  position_id: string | null; position_name: string | null;
  custom_permissions: boolean; branch_id: string | null; all_branches: boolean; branch_ids: string[];
  is_dietitian: boolean; departments: string[]; units: Array<{ id: string; path: string }>; has_password_enc: boolean;
  can_change_passwords?: boolean; photo_path?: string | null; photo_url?: string | null;
}

interface Position {
  id: string; code: string | null; name: string; description: string | null;
  sort: number; is_archived: boolean; created_at: string; employee_count: number;
}

interface PermEntry { perm_key: string; level: 'view' | 'edit'; see_all: boolean; scope?: 'own' | 'branch' | 'all' }

interface PermRow { key: string; label: string; kind: 'row' | 'action'; hasSeeAll?: boolean; parent?: string }
interface PermBlock { key: string; label: string; icon: string; rows: PermRow[] }

interface LoginLogEntry { id: string; ok: boolean; reason: string | null; ip: string; user_agent: string; created_at: string }

type PermMap = Record<string, { level: 'view' | 'edit'; see_all: boolean; scope: 'own' | 'branch' | 'all' } | undefined>;

type V3Scope = 'none' | 'own' | 'branch' | 'city' | 'network';
interface V3BlockDef { key: string; label: string; icon: string }
interface V3ItemDef { label: string; block: string; actions: Record<string, string>; parent?: string }
interface OrgAccessData {
  user: { id: string; display_name: string; role: string };
  in_structure: boolean;
  items: Record<string, Record<string, { structure: { scope: V3Scope; sources: string[] } | null; own: V3Scope | null; effective: V3Scope }>>;
}


const V3_SCOPE_OPTS: { value: V3Scope | 'structure'; label: string; color: string }[] = [
  { value: 'structure', label: 'Как в структуре', color: 'var(--text-3)' },
  { value: 'none', label: 'Нет — запрещено', color: '#ef4444' },
  { value: 'own', label: 'Личное', color: '#3b82f6' },
  { value: 'branch', label: 'Филиал', color: '#22c55e' },
  { value: 'city', label: 'Город', color: '#8b5cf6' },
  { value: 'network', label: 'Сеть', color: '#f97316' },
];
const V3_SCOPE_RANK: Record<V3Scope, number> = { none: 0, own: 1, branch: 2, city: 3, network: 4 };

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function fmtDate(s: string | null): string {
  if (!s) return '—';
  return new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function permArrayToMap(arr: PermEntry[]): PermMap {
  const m: PermMap = {};
  for (const p of arr) m[p.perm_key] = { level: p.level, see_all: p.see_all, scope: p.scope ?? 'branch' };
  return m;
}

function permMapToArray(m: PermMap): PermEntry[] {
  return Object.entries(m)
    .filter(([, v]) => v)
    .map(([k, v]) => ({ perm_key: k, level: v!.level, see_all: v!.see_all, scope: v!.scope }));
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  root: { display: 'flex', height: '100%', fontFamily: "'Manrope',system-ui,sans-serif", fontSize: 14 },
  list: { width: 260, flexShrink: 0, borderRight: '1px solid var(--border)', background: '#f9fafb', display: 'flex', flexDirection: 'column' },
  listHead: { padding: '12px 14px 10px', borderBottom: '1px solid var(--border)' },
  listTitle: { fontSize: 14, fontWeight: 700, color: 'var(--text)', marginBottom: 8 },
  tabs: { display: 'flex', gap: 2, marginBottom: 8 },
  tabBtn: { flex: 1, padding: '5px 8px', border: 'none', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' },
  addBtn: { width: '100%', padding: '7px 12px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' },
  search: { width: '100%', padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const },
  listItems: { flex: 1, overflowY: 'auto', padding: '4px 0' },
  listItem: { display: 'flex', alignItems: 'center', gap: 9, padding: '9px 14px', cursor: 'pointer', borderLeft: '3px solid transparent' },
  listItemActive: { background: 'rgba(2,189,182,0.08)', borderLeft: '3px solid var(--primary)' },
  avatar: { width: 32, height: 32, borderRadius: '50%', background: 'linear-gradient(135deg,#02BDB6,#263CD9)', color: 'var(--surface)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, flexShrink: 0 },
  itemName: { fontWeight: 600, color: 'var(--text)', fontSize: 13, whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis' },
  itemSub: { fontSize: 11, color: 'var(--text-2)', whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis' },
  content: { flex: 1, overflowY: 'auto', padding: '20px 24px' },
  empty: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)' },
  section: { marginBottom: 20 },
  sectionTitle: { fontSize: 11, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 8 },
  row: { display: 'flex', gap: 10, marginBottom: 10, alignItems: 'flex-end', flexWrap: 'wrap' as const },
  label: { fontSize: 12, color: 'var(--text-2)', marginBottom: 4, display: 'block' },
  input: { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const },
  select: { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', background: 'var(--surface)', outline: 'none', boxSizing: 'border-box' as const },
  btn: { padding: '7px 14px', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 },
  btnPrimary: { background: 'var(--primary)', color: 'var(--surface)' },
  btnDanger: { background: 'var(--danger-soft)', color: 'var(--danger)', border: '1px solid var(--danger)' },
  btnSecondary: { background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' },
  overlay: { position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 },
  modal: { background: 'var(--surface)', borderRadius: 14, padding: 20, width: 'min(480px,100%)', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.18)' },
  err: { fontSize: 12, color: 'var(--danger)', marginTop: 5 },
  divider: { height: 1, background: '#e5e7eb', margin: '16px 0' },
  permBlock: { marginBottom: 10, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' },
  permBlockHead: { padding: '9px 12px', background: 'var(--surface-2)', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' as const },
  seg: { display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden', flexShrink: 0 },
  segBtn: { padding: '3px 8px', border: 'none', fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: 'transparent', color: 'var(--text-2)' },
  segBtnActive: { background: 'var(--primary)', color: 'var(--surface)' },
};

// ── New PermTree (3-segment) ───────────────────────────────────────────────────

function PermTree({
  catalog, perms, onChange, disabled, search,
}: {
  catalog: PermBlock[]; perms: PermMap;
  onChange: (p: PermMap) => void; disabled?: boolean; search?: string;
}) {
  const [openBlocks, setOpenBlocks] = useState<Set<string>>(new Set());
  const q = (search || '').toLowerCase().trim();

  function toggleBlock(key: string) {
    setOpenBlocks(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }

  function setLevel(key: string, level: 'none' | 'view' | 'edit', row: PermRow) {
    const next = { ...perms };
    if (level === 'none') {
      delete next[key];
      if (row.kind === 'row') {
        const block = catalog.find(b => b.rows.some(r => r.key === key));
        if (block) for (const r of block.rows) { if (r.kind === 'action' && r.parent === key) delete next[r.key]; }
      }
    } else {
      const cur = perms[key];
      next[key] = { level, see_all: cur?.see_all ?? false, scope: cur?.scope ?? 'branch' };
    }
    onChange(next);
  }

  function setScope(key: string, scope: 'own' | 'branch' | 'all') {
    const cur = perms[key];
    if (!cur) return;
    onChange({ ...perms, [key]: { ...cur, scope, see_all: scope === 'all' } });
  }

  function setAction(key: string, checked: boolean) {
    const next = { ...perms };
    if (checked) next[key] = { level: 'edit', see_all: false, scope: 'branch' };
    else delete next[key];
    onChange(next);
  }

  function blockSetAll(block: PermBlock, mode: 'none' | 'view' | 'edit') {
    const next = { ...perms };
    for (const r of block.rows) {
      if (mode === 'none') delete next[r.key];
      else if (r.kind === 'row') next[r.key] = { level: mode, see_all: next[r.key]?.see_all ?? false, scope: next[r.key]?.scope ?? 'branch' };
      else if (r.kind === 'action') {
        if (mode === 'edit') next[r.key] = { level: 'edit', see_all: false, scope: 'branch' };
        else delete next[r.key];
      }
    }
    onChange(next);
  }

  return (
    <div>
      {catalog.map(block => {
        const rowRows = block.rows.filter(r => r.kind === 'row');
        const openCount = rowRows.filter(r => perms[r.key]).length;
        const matchRows = q ? block.rows.filter(r => r.label.toLowerCase().includes(q)) : block.rows;
        if (q && matchRows.length === 0) return null;
        const isOpen = q ? true : openBlocks.has(block.key);
        return (
          <div key={block.key} style={S.permBlock}>
            <div style={S.permBlockHead} onClick={() => !q && toggleBlock(block.key)}>
              <span>{block.icon}</span>
              <span style={{ fontWeight: 700, fontSize: 13, flex: 1 }}>{block.label}</span>
              <span style={{ fontSize: 11, color: 'var(--text-3)', marginRight: 6 }}>{openCount}/{rowRows.length}</span>
              {!disabled && (
                <div style={S.seg} onClick={e => e.stopPropagation()}>
                  <button style={{ ...S.segBtn }} onClick={() => blockSetAll(block, 'none')}>Нет</button>
                  <button style={{ ...S.segBtn }} onClick={() => blockSetAll(block, 'view')}>Всё V</button>
                  <button style={{ ...S.segBtn }} onClick={() => blockSetAll(block, 'edit')}>Всё E</button>
                </div>
              )}
              {!q && <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{isOpen ? '▲' : '▼'}</span>}
            </div>
            {isOpen && block.rows.map(row => {
              if (q && !row.label.toLowerCase().includes(q)) return null;
              if (row.kind === 'action') {
                const parentPerm = row.parent ? perms[row.parent] : null;
                const hasParent = Boolean(parentPerm);
                const isChecked = Boolean(perms[row.key]);
                return (
                  <div key={row.key} style={{ padding: '7px 12px 7px 36px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8, opacity: hasParent ? 1 : 0.4 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: disabled || !hasParent ? 'default' : 'pointer', minHeight: 40 }}>
                      <input type="checkbox" style={{ width: 15, height: 15 }} checked={isChecked}
                        disabled={disabled || !hasParent}
                        onChange={e => setAction(row.key, e.target.checked)} />
                      {row.label}
                    </label>
                  </div>
                );
              }
              // 'row' kind
              const cur = perms[row.key];
              const curLevel: 'none' | 'view' | 'edit' = cur ? cur.level : 'none';
              return (
                <div key={row.key} style={{ padding: '7px 12px', borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' as const }}>
                    <span style={{ fontSize: 13, flex: 1, minWidth: 100 }}>{row.label}</span>
                    {!disabled ? (
                      <div style={S.seg}>
                        {(['none', 'view', 'edit'] as const).map(lv => (
                          <button key={lv} style={{ ...S.segBtn, ...(curLevel === lv ? S.segBtnActive : {}) }}
                            onClick={() => setLevel(row.key, lv, row)}>
                            {lv === 'none' ? 'Нет' : lv === 'view' ? 'Просмотр' : 'Изменение'}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        {curLevel === 'none' ? 'Нет' : curLevel === 'view' ? 'Просмотр' : 'Изменение'}
                      </span>
                    )}
                    {row.hasSeeAll && cur && (
                      !disabled ? (
                        <div style={S.seg}>
                          {(['own', 'branch', 'all'] as const).map(sc => (
                            <button key={sc} style={{ ...S.segBtn, ...(cur.scope === sc ? S.segBtnActive : {}) }}
                              onClick={() => setScope(row.key, sc)}>
                              {sc === 'own' ? 'Своё' : sc === 'branch' ? 'Филиал' : 'Все'}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          {cur.scope === 'own' ? 'Своё' : cur.scope === 'all' ? 'Все' : 'Филиал'}
                        </span>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

// ── Position detail ────────────────────────────────────────────────────────────

function PositionDetail({ pos, catalog, allPositions, onRefresh, onClose }: {
  pos: Position | 'new'; catalog: PermBlock[]; allPositions: Position[];
  onRefresh: () => void; onClose?: () => void;
}) {
  const isNew = pos === 'new';
  const posObj = isNew ? null : pos as Position;
  const [name, setName] = useState(posObj?.name ?? '');
  const [desc, setDesc] = useState(posObj?.description ?? '');
  const [perms, setPerms] = useState<PermMap>({});
  const [search, setSearch] = useState('');
  const [err, setErr] = useState('');
  const [permsSaving, setPermsSaving] = useState(false);
  const [copyFrom, setCopyFrom] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);

  const loadPerms = useCallback(async () => {
    if (isNew || !posObj) return;
    const r = await api('GET', `/api/positions/${posObj.id}/permissions`);
    if (r.ok) setPerms(permArrayToMap(r.data as PermEntry[]));
  }, [isNew, posObj]);

  useEffect(() => { loadPerms(); }, [loadPerms]);

  async function save() {
    setErr('');
    if (!name.trim()) { setErr('Название обязательно'); return; }
    if (isNew) {
      const r = await api('POST', '/api/positions', { name: name.trim(), description: desc.trim() || undefined });
      if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
      onRefresh(); onClose?.();
    } else {
      const r = await api('PATCH', `/api/positions/${posObj!.id}`, { name: name.trim(), description: desc.trim() || null });
      if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
      onRefresh();
    }
  }

  async function savePerms() {
    if (!posObj) return;
    setPermsSaving(true);
    const r = await api('PUT', `/api/positions/${posObj.id}/permissions`, permMapToArray(perms));
    setPermsSaving(false);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
  }

  async function resetToPreset() {
    if (!posObj) return;
    const r = await api('POST', `/api/positions/${posObj.id}/reset`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    await loadPerms();
    setConfirm(null);
  }

  async function doCopy() {
    if (!copyFrom || !posObj) return;
    const r = await api('POST', `/api/positions/${posObj.id}/copy-perms`, { from_position_id: copyFrom });
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    await loadPerms(); setCopyFrom('');
  }

  async function archive(v: boolean) {
    if (!posObj) return;
    const r = await api('PATCH', `/api/positions/${posObj.id}`, { is_archived: v });
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    onRefresh();
  }

  async function del() {
    if (!posObj) return;
    if (!confirm) { setConfirm('delete'); return; }
    const r = await api('DELETE', `/api/positions/${posObj.id}`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); setConfirm(null); return; }
    onRefresh(); onClose?.();
  }

  return (
    <div style={S.content}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 2 }}>
            {isNew ? 'Новая должность' : posObj!.name}
            {!isNew && posObj!.code && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text-3)', fontWeight: 400 }}>готовая</span>}
            {!isNew && posObj!.is_archived && <span style={{ marginLeft: 8, fontSize: 11, background: 'var(--danger-soft)', color: 'var(--danger)', padding: '1px 6px', borderRadius: 10 }}>архив</span>}
          </div>
          {!isNew && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{posObj!.employee_count} сотр.</div>}
        </div>
        {onClose && <button style={{ ...S.btn, ...S.btnSecondary }} onClick={onClose}>✕</button>}
      </div>

      <div style={S.section}>
        <label style={S.label}>Название *</label>
        <input style={{ ...S.input, marginBottom: 8 }} value={name} onChange={e => setName(e.target.value)} />
        <label style={S.label}>Описание</label>
        <textarea style={{ ...S.input, height: 60, resize: 'vertical' }} value={desc} onChange={e => setDesc(e.target.value)} />
        {err && <div style={S.err}>{err}</div>}
        <button style={{ ...S.btn, ...S.btnPrimary, marginTop: 10 }} onClick={save}>
          {isNew ? 'Создать' : 'Сохранить название'}
        </button>
      </div>

      {!isNew && (
        <>
          <div style={S.divider} />
          <div style={S.section}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' as const, gap: 8 }}>
              <div style={S.sectionTitle}>Права должности</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const }}>
                <select style={{ ...S.select, width: 160, fontSize: 12, padding: '5px 8px' }}
                  value={copyFrom} onChange={e => setCopyFrom(e.target.value)}>
                  <option value="">Скопировать с…</option>
                  {allPositions.filter(p => p.id !== posObj!.id).map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                {copyFrom && <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={doCopy}>Скопировать</button>}
                {posObj!.code && (
                  confirm === 'reset'
                    ? <><button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={resetToPreset}>Да, сбросить</button>
                        <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setConfirm(null)}>Отмена</button></>
                    : <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setConfirm('reset')}>Сбросить к стандарту</button>
                )}
                <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 12 }} disabled={permsSaving} onClick={savePerms}>
                  {permsSaving ? 'Сохраняю…' : 'Сохранить права'}
                </button>
              </div>
            </div>
            <input style={{ ...S.search, marginBottom: 10 }} placeholder="Поиск…" value={search} onChange={e => setSearch(e.target.value)} />
            <PermTree catalog={catalog} perms={perms} onChange={setPerms} search={search} />
          </div>

          <div style={S.divider} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
            {posObj!.is_archived
              ? <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => archive(false)}>Вернуть из архива</button>
              : <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => archive(true)}>В архив</button>}
            {!posObj!.code && posObj!.employee_count === 0 && (
              confirm === 'delete'
                ? <><button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={del}>Да, удалить</button>
                    <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setConfirm(null)}>Отмена</button></>
                : <button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={del}>Удалить</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ── Staff v3 access tab ────────────────────────────────────────────────────────

function StaffAccessTab({ memberId }: { memberId: string }) {
  const [blocks, setBlocks] = useState<V3BlockDef[]>([]);
  const [catalog, setCatalog] = useState<Record<string, V3ItemDef>>({});
  const [activeBlock, setActiveBlock] = useState('');
  const [accessData, setAccessData] = useState<OrgAccessData | null>(null);
  const [loading, setLoading] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 640);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const loadAccess = useCallback(async () => {
    setLoading(true);
    const r = await api('GET', `/api/org/access/${memberId}`);
    setLoading(false);
    if (r.ok) setAccessData(r.data as OrgAccessData);
  }, [memberId]);

  useEffect(() => {
    api('GET', '/api/access/catalog').then(r => {
      if (r.ok) {
        setBlocks(r.data.blocks);
        setCatalog(r.data.items);
        if (r.data.blocks.length > 0) setActiveBlock(r.data.blocks[0].key);
      }
    });
    loadAccess();
  }, [loadAccess]);

  async function setOwnScope(itemKey: string, action: string, scope: V3Scope | 'structure') {
    if (scope === 'structure') {
      await api('DELETE', `/api/staff/${memberId}/access`, { item_key: itemKey, action });
    } else {
      await api('PUT', `/api/staff/${memberId}/access`, { item_key: itemKey, action, scope });
    }
    loadAccess();
  }

  async function rollbackBlock() {
    const blockLabel = blocks.find(b => b.key === activeBlock)?.label ?? activeBlock;
    const ok = await showConfirm(`Откатить все личные права блока «${blockLabel}» к структуре?`, { danger: true });
    if (!ok) return;
    const bItems = Object.keys(catalog).filter(k => catalog[k]?.block === activeBlock);
    for (const ik of bItems) await api('DELETE', `/api/staff/${memberId}/access`, { item_key: ik });
    loadAccess();
  }

  async function rollbackAll() {
    const ok = await showConfirm('Откатить все личные права к структуре?', { danger: true });
    if (!ok) return;
    await api('DELETE', `/api/staff/${memberId}/access`);
    loadAccess();
  }

  if (!accessData) return <div style={{ color: 'var(--text-3)', padding: 12, fontSize: 13 }}>Загрузка…</div>;

  if (!accessData.in_structure) {
    return <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: '#92400e' }}>
      Сотрудник не добавлен ни в один узел структуры — права задаются вручную во вкладке «Права».
    </div>;
  }

  // Counter
  const ownEntries = Object.entries(accessData.items).flatMap(([ik, actions]) =>
    Object.entries(actions).filter(([, v]) => v.own !== null).map(([action, v]) => ({ ik, action, v }))
  );
  const expanded = ownEntries.filter(({ v }) => {
    const ss = v.structure?.scope ?? 'none';
    const os = v.own!;
    return V3_SCOPE_RANK[os] > V3_SCOPE_RANK[ss] && os !== 'none';
  }).length;
  const restricted = ownEntries.filter(({ v }) => {
    const ss = v.structure?.scope ?? 'none';
    const os = v.own!;
    return V3_SCOPE_RANK[os] < V3_SCOPE_RANK[ss] || (os === 'none' && ss !== 'none');
  }).length;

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

  function blockHasOwn(bk: string) {
    return Object.keys(catalog).filter(k => catalog[k]?.block === bk)
      .some(ik => Object.values(accessData.items[ik] ?? {}).some(v => v.own !== null));
  }

  return (
    <div>
      {ownEntries.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10, padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 6 }}>
          Своих прав: {ownEntries.length}{(expanded > 0 || restricted > 0) ? ` (${[expanded > 0 ? `${expanded} расширяют` : '', restricted > 0 ? `${restricted} сужают` : ''].filter(Boolean).join(', ')})` : ''}
        </div>
      )}
      <div style={{ display: 'flex', gap: 16, minHeight: 200, flexDirection: isMobile ? 'column' : 'row' }}>
        {isMobile ? (
          <select value={activeBlock} onChange={e => setActiveBlock(e.target.value)} style={S.select}>
            {blocks.map(b => <option key={b.key} value={b.key}>{b.icon} {b.label}</option>)}
          </select>
        ) : (
          <div style={{ width: 150, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {blocks.map(b => (
              <button key={b.key}
                style={{ ...S.btn, textAlign: 'left' as const, padding: '6px 10px', fontSize: 12, width: '100%', display: 'flex', alignItems: 'center', gap: 6, ...(b.key === activeBlock ? S.btnPrimary : S.btnSecondary) }}
                onClick={() => { setActiveBlock(b.key); setSearch(''); }}>
                <span>{b.icon}</span>
                <span style={{ flex: 1 }}>{b.label}</span>
                {blockHasOwn(b.key) && <span style={{ width: 6, height: 6, borderRadius: '50%', background: b.key === activeBlock ? '#fff' : '#f97316', flexShrink: 0 }} />}
              </button>
            ))}
          </div>
        )}

        <div style={{ flex: 1, overflowX: 'auto', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 6, alignItems: 'center' }}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск…"
              style={{ ...S.input, width: 150, padding: '4px 8px', fontSize: 12 }} />
          </div>
          {loading && <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 4 }}>Обновление…</div>}
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', minWidth: 140 }}>Пункт</th>
                {visibleCols.map(col => (
                  <th key={col.key} style={{ padding: '5px 8px', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' as const, textAlign: 'center' }}>
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayItems.map(([itemKey, def]) => {
                const isParent = parentKeySet.has(itemKey);
                const isChild = !!def.parent;
                const isCollapsed = collapsed.has(itemKey);
                return (
                  <tr key={itemKey} style={{ background: isChild ? 'var(--surface-2)' : undefined }}>
                    <td style={{ padding: '4px 8px', paddingLeft: isChild ? 24 : 8, color: 'var(--text)', fontWeight: isParent ? 600 : 500, borderBottom: '1px solid var(--border)', fontSize: 11 }}>
                      {isParent && (
                        <button onClick={() => setCollapsed(prev => { const s = new Set(prev); s.has(itemKey) ? s.delete(itemKey) : s.add(itemKey); return s; })}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0 4px 0 0', fontSize: 10, color: 'var(--text-3)', verticalAlign: 'middle' }}>
                          {isCollapsed ? '▶' : '▼'}
                        </button>
                      )}
                      {def.label}
                    </td>
                    {visibleCols.map(col => {
                      if (!(col.key in def.actions)) return <td key={col.key} style={{ padding: '4px 6px', textAlign: 'center', color: 'var(--text-3)', borderBottom: '1px solid var(--border)' }}>—</td>;
                      const cell = accessData.items[itemKey]?.[col.key];
                      const structScope = cell?.structure?.scope ?? 'none';
                      const ownScope = cell?.own ?? null;
                      const sources = cell?.structure?.sources ?? [];
                      const ownEntry = ownScope !== null ? V3_SCOPE_OPTS.find(o => o.value === ownScope) : null;
                      return (
                        <td key={col.key} style={{ padding: '3px 6px', textAlign: 'center', borderBottom: '1px solid var(--border)' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                            <span title={sources.join('\n')} style={{ fontSize: 10, color: 'var(--text-3)', cursor: sources.length > 0 ? 'help' : 'default', fontWeight: 500 }}>
                              {V3_SCOPE_OPTS.find(o => o.value === structScope)?.label ?? 'Нет'}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                              <select value={ownScope ?? 'structure'}
                                onChange={e => setOwnScope(itemKey, col.key, e.target.value as V3Scope | 'structure')}
                                style={{ padding: '2px 3px', fontSize: 10, border: `1px solid ${ownScope === null ? 'var(--border)' : (ownEntry?.color ?? 'var(--border)')}`, borderRadius: 4, background: ownScope === null ? 'transparent' : ((ownEntry?.color ?? '') + '22'), color: ownScope === null ? 'var(--text-3)' : (ownEntry?.color ?? 'inherit'), cursor: 'pointer', outline: 'none', fontFamily: 'inherit', fontWeight: 600, maxWidth: 76 }}>
                                {V3_SCOPE_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                              </select>
                              {ownScope !== null && (
                                <button title="Откатить к структуре" onClick={() => setOwnScope(itemKey, col.key, 'structure')}
                                  style={{ padding: '1px 3px', fontSize: 10, border: '1px solid var(--border)', borderRadius: 3, background: 'var(--surface-2)', color: 'var(--text-2)', cursor: 'pointer' }}>↺</button>
                              )}
                            </div>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' as const }}>
            <button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={rollbackBlock}>Откатить блок</button>
            <button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={rollbackAll}>Откатить всё к структуре</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Staff detail ───────────────────────────────────────────────────────────────

function ActsPrintSection({ member, positions }: { member: StaffMember; positions: Position[] }) {
  const [act, setAct] = useState<'absence_act' | 'explanatory' | null>(null);
  const printRef = { current: null as HTMLIFrameElement | null };
  const ifrRef = (el: HTMLIFrameElement | null) => { printRef.current = el; };
  const today = new Date().toISOString().slice(0, 10);
  const posName = positions.find(p => p.id === member.position_id)?.name ?? '';
  const empName = member.full_name || member.display_name;

  const [f, setF] = useState({
    act_date: today, absence_date: today, time_from: '09:00', time_to: '18:00',
    reason: '', event_date: today, text: '', compiled_by: '',
  });

  async function handlePrint(code: 'absence_act' | 'explanatory') {
    const vars: Record<string, string> = {
      employee_name: empName, position: posName,
      act_date: f.act_date, compiled_by: f.compiled_by,
      ...(code === 'absence_act'
        ? { absence_date: f.absence_date, time_from: f.time_from, time_to: f.time_to, reason: f.reason }
        : { event_date: f.event_date, text: f.text }),
    };
    const r = await fetch(`/kviz/api/docs/render/${code}`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vars }),
    });
    if (!r.ok) { toast.error('Ошибка печати'); return; }
    const html = await r.text();
    if (!printRef.current) return;
    const ifr = printRef.current;
    ifr.srcdoc = html;
    ifr.onload = () => { ifr.contentWindow?.print(); ifr.onload = null; };
  }

  const inp = { style: { width: '100%', border: '1px solid var(--border)', borderRadius: 6, padding: '5px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box' as const } };

  return (
    <div style={{ marginBottom: 16 }}>
      <iframe ref={ifrRef} style={{ display: 'none' }} title="print-act" />
      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>Документы сотрудника</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, marginBottom: 8 }}>
        <button onClick={() => setAct(a => a === 'absence_act' ? null : 'absence_act')} style={{ padding: '5px 12px', background: act === 'absence_act' ? 'var(--primary-soft)' : 'var(--surface-2)', border: `1px solid ${act === 'absence_act' ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: act === 'absence_act' ? 'var(--primary)' : 'var(--text)' }}>Акт об отсутствии</button>
        <button onClick={() => setAct(a => a === 'explanatory' ? null : 'explanatory')} style={{ padding: '5px 12px', background: act === 'explanatory' ? 'var(--primary-soft)' : 'var(--surface-2)', border: `1px solid ${act === 'explanatory' ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: act === 'explanatory' ? 'var(--primary)' : 'var(--text)' }}>Объяснительная</button>
      </div>
      {act && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 14, maxWidth: 480 }}>
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Дата составления</label>
                <input {...inp} type="date" value={f.act_date} onChange={e => setF(x => ({ ...x, act_date: e.target.value }))} />
              </div>
              {act === 'absence_act' ? (
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Дата отсутствия</label>
                  <input {...inp} type="date" value={f.absence_date} onChange={e => setF(x => ({ ...x, absence_date: e.target.value }))} />
                </div>
              ) : (
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Дата события</label>
                  <input {...inp} type="date" value={f.event_date} onChange={e => setF(x => ({ ...x, event_date: e.target.value }))} />
                </div>
              )}
            </div>
            {act === 'absence_act' && (
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Время с</label>
                  <input {...inp} type="time" value={f.time_from} onChange={e => setF(x => ({ ...x, time_from: e.target.value }))} />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Время до</label>
                  <input {...inp} type="time" value={f.time_to} onChange={e => setF(x => ({ ...x, time_to: e.target.value }))} />
                </div>
              </div>
            )}
            <div>
              <label style={{ fontSize: 11, color: 'var(--text-2)' }}>{act === 'absence_act' ? 'Причина' : 'Текст объяснения'}</label>
              <textarea {...inp} rows={3} value={act === 'absence_act' ? f.reason : f.text}
                onChange={e => setF(x => act === 'absence_act' ? { ...x, reason: e.target.value } : { ...x, text: e.target.value })}
                style={{ ...inp.style, resize: 'vertical' }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: 'var(--text-2)' }}>Составил (ФИО)</label>
              <input {...inp} value={f.compiled_by} onChange={e => setF(x => ({ ...x, compiled_by: e.target.value }))} placeholder="Иванова В.А." />
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button onClick={() => handlePrint(act)} style={{ padding: '7px 16px', background: 'var(--primary)', color: 'var(--on-primary, #fff)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Печать</button>
              <button onClick={() => setAct(null)} style={{ padding: '7px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>Отмена</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StaffDetail({ member, catalog, allStaff, positions, positionsLoaded, onRefresh, isAdmin }: {
  member: StaffMember; catalog: PermBlock[]; allStaff: StaffMember[];
  positions: Position[]; positionsLoaded: boolean; onRefresh: () => void; isAdmin: boolean;
}) {
  const navigate = useNavigate();
  const currentUserId = useUserId();
  const canChangePasswords = useCanChangePasswords();
  const canPrintActs = useCan('staff.print_acts', 'print');
  const isAdminMember = member.role === 'admin';
  const isFired = !member.is_active;
  const [form, setForm] = useState({ display_name: member.display_name, full_name: member.full_name ?? '', iin: member.iin ?? '', phone: member.phone ?? '', login: member.login, role: member.role, position_id: member.position_id ?? '', is_dietitian: member.is_dietitian, is_active: member.is_active });
  const [customPerms, setCustomPerms] = useState(member.custom_permissions);
  const [perms, setPerms] = useState<PermMap>({});
  const [posPerms, setPosPerms] = useState<PermMap>({});
  const [branchIds, setBranchIds] = useState<string[]>(member.branch_ids ?? []);
  const [memberAllBranches, setMemberAllBranches] = useState(member.all_branches);
  const [availBranches, setAvailBranches] = useState<{ id: string; short_code: string | null; name: string }[]>([]);
  const [branchesSaving, setBranchesSaving] = useState(false);
  const [permsSaving, setPermsSaving] = useState(false);
  const [newPw, setNewPw] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [visiblePw, setVisiblePw] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState('');
  const [editErr, setEditErr] = useState('');
  const [logEntries, setLogEntries] = useState<LoginLogEntry[] | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [copyFrom, setCopyFrom] = useState('');
  const [permSearch, setPermSearch] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [permView, setPermView] = useState<'legacy' | 'v3'>(() => member.units.length > 0 ? 'v3' : 'legacy');

  const loadPerms = useCallback(async () => {
    // Load user's custom perms
    const r = await api('GET', `/api/staff/${member.id}/permissions`);
    if (r.ok) setPerms(permArrayToMap(r.data as PermEntry[]));
    // Load position perms for display when custom_permissions=false
    if (member.position_id) {
      const rp = await api('GET', `/api/positions/${member.position_id}/permissions`);
      if (rp.ok) setPosPerms(permArrayToMap(rp.data as PermEntry[]));
    } else {
      setPosPerms({});
    }
  }, [member.id, member.position_id]);

  useEffect(() => {
    setForm({ display_name: member.display_name, full_name: member.full_name ?? '', iin: member.iin ?? '', phone: member.phone ?? '', login: member.login, role: member.role, position_id: member.position_id ?? '', is_dietitian: member.is_dietitian, is_active: member.is_active });
    setCustomPerms(member.custom_permissions);
    setBranchIds(member.branch_ids ?? []);
    setMemberAllBranches(member.all_branches);
    setNewPw(''); setPwErr(''); setEditErr(''); setShowLog(false); setLogEntries(null); setConfirm(null); setVisiblePw(null);
    setPermView(member.units.length > 0 ? 'v3' : 'legacy');
    loadPerms();
  }, [member.id, loadPerms]);

  useEffect(() => {
    if (!isAdmin) return;
    fetch('/kviz/api/branches', { credentials: 'include' })
      .then(r => r.json()).then(d => { if (Array.isArray(d)) setAvailBranches(d); }).catch(() => {});
  }, [isAdmin]);


  async function saveProfile() {
    setEditErr('');
    const body: Record<string, unknown> = {
      display_name: form.display_name,
      full_name: form.full_name.trim() || null,
      iin: form.iin.replace(/\D/g, '') || null,
      phone: form.phone || null,
      login: form.login,
    };
    if (isAdmin) body.role = form.role;
    if (form.role !== 'admin' && positionsLoaded) body.position_id = form.position_id || null;
    const isDietitianByPos = positions.find(p => p.id === form.position_id)?.code === 'dietitian';
    if (!isDietitianByPos) body.is_dietitian = form.is_dietitian;
    const r = await api('PATCH', `/api/staff/${member.id}`, body);
    if (!r.ok) { setEditErr(r.data.error || 'Ошибка'); return; }
    onRefresh();
  }

  async function saveBranchAccess() {
    setBranchesSaving(true);
    const r = await api('PATCH', `/api/staff/${member.id}`, { branch_ids: branchIds, all_branches: memberAllBranches });
    setBranchesSaving(false);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    toast.success('Доступ к филиалам обновлён');
    onRefresh();
  }

  async function toggleActive(active: boolean) {
    if (!active && !confirm) { setConfirm('deactivate'); return; }
    setConfirm(null);
    const r = await api('PATCH', `/api/staff/${member.id}`, { is_active: active });
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    setForm(f => ({ ...f, is_active: active }));
    onRefresh();
  }

  async function viewPassword() {
    const r = await api('GET', `/api/staff/${member.id}/password`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    if (r.data.password) setVisiblePw(r.data.password as string);
    else toast.info(r.data.note || 'Нет пароля');
  }

  async function changePassword() {
    setPwErr('');
    if (!newPw) { setPwErr('Введите пароль'); return; }
    const r = await api('POST', `/api/staff/${member.id}/password`, { password: newPw });
    if (!r.ok) { setPwErr(r.data.error || 'Ошибка'); return; }
    setNewPw('');
  }

  async function toggleCanChangePasswords(val: boolean) {
    const r = await api('PATCH', `/api/staff/${member.id}`, { can_change_passwords: val });
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    onRefresh();
  }

  async function toggleCustomPerms(enable: boolean) {
    if (enable) {
      // Copy position perms to user perms and enable custom
      const r = await api('POST', `/api/staff/${member.id}/permissions/copy-from-position`);
      if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
      setCustomPerms(true); await loadPerms();
    } else {
      if (!confirm) { setConfirm('disable-custom'); return; }
      setConfirm(null);
      const r = await api('DELETE', `/api/staff/${member.id}/permissions`);
      if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
      setCustomPerms(false); await loadPerms();
    }
  }

  async function savePerms() {
    setPermsSaving(true);
    const r = await api('PUT', `/api/staff/${member.id}/permissions`, permMapToArray(perms));
    setPermsSaving(false);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
  }

  async function doCopyPerms() {
    if (!copyFrom) return;
    const r = await api('POST', `/api/staff/${member.id}/permissions/copy`, { from_user_id: copyFrom });
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    await loadPerms(); setCopyFrom('');
  }

  async function fire() {
    if (!confirm) { setConfirm('fire'); return; }
    setConfirm(null);
    const r = await api('POST', `/api/staff/${member.id}/fire`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    onRefresh();
  }

  async function restore() {
    const r = await api('DELETE', `/api/staff/${member.id}/fire`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    onRefresh();
  }

  async function del() {
    if (!confirm) { setConfirm('delete'); return; }
    setConfirm(null);
    const r = await api('DELETE', `/api/staff/${member.id}`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
    onRefresh();
  }

  async function logoutAll() {
    if (!confirm) { setConfirm('logout'); return; }
    setConfirm(null);
    const r = await api('POST', `/api/staff/${member.id}/logout-all`);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка'); return; }
  }

  async function loadLog() {
    if (logEntries) { setShowLog(v => !v); return; }
    const r = await api('GET', `/api/staff/${member.id}/login-log`);
    if (r.ok) { setLogEntries(r.data as LoginLogEntry[]); setShowLog(true); }
  }

  const posObj = positions.find(p => p.id === form.position_id);
  const displayPerms = customPerms ? perms : posPerms;
  const permsDisabled = !customPerms || isFired;

  return (
    <div style={S.content}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20, flexWrap: 'wrap' as const }}>
        <Avatar photoUrl={member.photo_url} name={member.display_name} size={40} />
        <div style={{ flex: 1, minWidth: 120 }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{member.display_name}</div>
          <div style={{ color: 'var(--text-2)', fontSize: 12 }}>
            @{member.login}
            {isFired && <span style={{ marginLeft: 8, fontSize: 11, background: 'var(--danger-soft)', color: 'var(--danger)', padding: '1px 6px', borderRadius: 10 }}>Уволен</span>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const }}>
          <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={() => navigate(`/crm/profile/${member.id}`)}>Профиль</button>
          <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={loadLog}>Журнал</button>
          {confirm === 'logout'
            ? <><button style={{ ...S.btn, ...S.btnDanger, fontSize: 11 }} onClick={logoutAll}>Да, завершить</button>
                <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={() => setConfirm(null)}>Отмена</button></>
            : <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={logoutAll}>Выйти со всех</button>}
          {isFired
            ? <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 11 }} onClick={restore}>Восстановить</button>
            : (confirm === 'fire'
              ? <><button style={{ ...S.btn, ...S.btnDanger, fontSize: 11 }} onClick={fire}>Да, уволить</button>
                  <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={() => setConfirm(null)}>Отмена</button></>
              : <button style={{ ...S.btn, ...S.btnDanger, fontSize: 11 }} onClick={fire}>Уволить</button>)}
        </div>
      </div>

      {showLog && logEntries && (
        <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: 10, marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6 }}>Журнал входов (последние 30)</div>
          {logEntries.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Нет записей</div>}
          {logEntries.map(e => (
            <div key={e.id} style={{ display: 'flex', gap: 8, fontSize: 11, padding: '3px 0', borderBottom: '1px solid var(--border)' }}>
              <span style={{ color: e.ok ? 'var(--success)' : 'var(--danger)', fontWeight: 700 }}>{e.ok ? '✓' : '✗'}</span>
              <span style={{ color: 'var(--text-2)' }}>{fmtDate(e.created_at)}</span>
              <span>{e.ip}</span>
              {e.reason && <span style={{ color: 'var(--danger)' }}>{e.reason}</span>}
            </div>
          ))}
        </div>
      )}

      <div style={S.section}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <div style={S.sectionTitle}>Профиль</div>
          {confirm === 'deactivate'
            ? <div style={{ display: 'flex', gap: 6 }}>
                <button style={{ ...S.btn, ...S.btnDanger, fontSize: 11 }} onClick={() => toggleActive(false)}>Да, заблокировать</button>
                <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={() => setConfirm(null)}>Отмена</button>
              </div>
            : <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer', userSelect: 'none' as const }}>
                <input type="checkbox" checked={form.is_active}
                  onChange={e => toggleActive(e.target.checked)} style={{ width: 14, height: 14 }} />
                Работает
              </label>}
        </div>
        <div style={S.row}>
          <div style={{ flex: 1, minWidth: 140 }}>
            <label style={S.label}>Имя (короткое) *</label>
            <input style={S.input} value={form.display_name} onChange={e => setForm(f => ({ ...f, display_name: e.target.value }))} />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label style={S.label}>Полное имя</label>
            <input style={S.input} value={form.full_name} onChange={e => setForm(f => ({ ...f, full_name: e.target.value }))} placeholder="Иванова Вера Алексеевна" />
          </div>
        </div>
        <div style={S.row}>
          <div style={{ flex: 1, minWidth: 120 }}>
            <label style={S.label}>Телефон</label>
            <input style={S.input} value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
          </div>
          <div style={{ flex: 1, minWidth: 140 }}>
            <label style={S.label}>ИИН (12 цифр)</label>
            <input style={S.input} value={form.iin} onChange={e => setForm(f => ({ ...f, iin: e.target.value }))} placeholder="Только цифры" maxLength={12} />
          </div>
        </div>
        <div style={S.row}>
          <div style={{ flex: 1, minWidth: 120 }}>
            <label style={S.label}>Логин</label>
            <input style={S.input} value={form.login} onChange={e => setForm(f => ({ ...f, login: e.target.value }))} />
          </div>
          {isAdmin && (
            <div style={{ flex: 1, minWidth: 120 }}>
              <label style={S.label}>Роль</label>
              <select style={S.select} value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value as 'admin' | 'manager' }))}>
                <option value="manager">Сотрудник</option>
                <option value="admin">Разработчик</option>
              </select>
            </div>
          )}
          {form.role !== 'admin' && (
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={S.label}>Должность</label>
              <select style={S.select} value={form.position_id} onChange={e => setForm(f => ({ ...f, position_id: e.target.value }))}>
                <option value="">— не задана —</option>
                {positions.filter(p => !p.is_archived || p.id === member.position_id).map(p => (
                  <option key={p.id} value={p.id}>{p.name}{p.is_archived ? ' (архив)' : ''}</option>
                ))}
              </select>
            </div>
          )}
        </div>
        {(() => {
          const isDietitianByPos = posObj?.code === 'dietitian';
          const checked = isDietitianByPos || form.is_dietitian;
          return (
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '10px 0', padding: '8px 10px', background: 'var(--surface-2)', borderRadius: 8, cursor: isDietitianByPos ? 'default' : 'pointer', userSelect: 'none' as const }}>
              <input type="checkbox" checked={checked} disabled={isDietitianByPos}
                onChange={e => !isDietitianByPos && setForm(f => ({ ...f, is_dietitian: e.target.checked }))}
                style={{ width: 15, height: 15, marginTop: 2, flexShrink: 0 }} />
              <span>
                <span style={{ fontSize: 13, fontWeight: 600, display: 'block' }}>Диетолог</span>
                <span style={{ fontSize: 11, color: 'var(--text-2)' }}>
                  {isDietitianByPos ? 'Диетолог по должности' : 'Можно назначать ответственным диетологом клиентов, работает «Отчёт диетолога» по своим клиентам'}
                </span>
              </span>
            </label>
          );
        })()}
        <div style={{ marginTop: 10 }}>
          <label style={S.label}>Узлы структуры</label>
          {member.units.length === 0
            ? <span style={{ display: 'inline-block', padding: '3px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, color: 'var(--text-2)' }}>Не в структуре</span>
            : <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 6 }}>
                {member.units.map(u => (
                  <span key={u.id} style={{ padding: '3px 8px', background: 'var(--primary-soft,rgba(2,189,182,0.1))', border: '1px solid var(--primary)', borderRadius: 6, fontSize: 12, color: 'var(--text)' }}>{u.path || '—'}</span>
                ))}
              </div>
          }
          <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>Управляется в «Настройки → Структура компании»</div>
        </div>
        {isAdmin && availBranches.length > 1 && (
          <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--surface-2)', borderRadius: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Доступ к филиалам</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer', marginBottom: 8 }}>
              <input type="checkbox" checked={memberAllBranches} onChange={e => setMemberAllBranches(e.target.checked)} />
              Все филиалы (без ограничений)
            </label>
            {!memberAllBranches && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
                {availBranches.map(b => (
                  <label key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox"
                      checked={branchIds.includes(b.id)}
                      onChange={e => setBranchIds(prev => e.target.checked ? [...prev, b.id] : prev.filter(id => id !== b.id))} />
                    {b.short_code ? `${b.short_code} · ` : ''}{b.name}
                  </label>
                ))}
              </div>
            )}
            <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} disabled={branchesSaving} onClick={saveBranchAccess}>
              {branchesSaving ? 'Сохраняем…' : 'Сохранить доступ'}
            </button>
          </div>
        )}
        {editErr && <div style={S.err}>{editErr}</div>}
        <button style={{ ...S.btn, ...S.btnPrimary, marginTop: 10 }} onClick={saveProfile}>Сохранить</button>
        <div style={{ color: 'var(--text-3)', fontSize: 11, marginTop: 6 }}>Последний вход: {fmtDate(member.last_login_at)}</div>
      </div>

      <div style={S.divider} />

      <div style={S.section}>
        <div style={S.sectionTitle}>Пароль</div>
        {isAdmin && !isAdminMember && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer', userSelect: 'none' as const }}>
            <input type="checkbox" checked={Boolean(member.can_change_passwords)}
              onChange={e => toggleCanChangePasswords(e.target.checked)} style={{ width: 14, height: 14 }} />
            <span>
              <span style={{ fontSize: 13, fontWeight: 600, display: 'block' }}>Может менять пароли</span>
              <span style={{ fontSize: 11, color: 'var(--text-2)' }}>Может задавать пароли другим сотрудникам (кроме Разработчика)</span>
            </span>
          </label>
        )}
        {(isAdmin || (canChangePasswords && !isAdminMember && member.id !== currentUserId)) && (
          <>
            <div style={S.row}>
              <div style={{ flex: 1 }}>
                <input style={{ ...S.input, fontFamily: 'inherit' }} type={showPw ? 'text' : 'password'} value={newPw}
                  onChange={e => setNewPw(e.target.value)} placeholder="Новый пароль (мин. 6 симв.)" />
              </div>
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={() => setShowPw(v => !v)}>{showPw ? '👁' : '👁‍🗨'}</button>
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={changePassword}>Задать</button>
            </div>
            {pwErr && <div style={S.err}>{pwErr}</div>}
          </>
        )}
        {isAdmin && member.has_password_enc && (
          <div style={{ marginTop: 8 }}>
            {visiblePw
              ? <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 6, fontSize: 13 }}>
                  <span style={{ fontFamily: 'monospace', flex: 1 }}>{visiblePw}</span>
                  <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={() => setVisiblePw(null)}>Скрыть</button>
                </div>
              : <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={viewPassword}>Показать сохранённый пароль</button>}
          </div>
        )}
      </div>

      <div style={S.divider} />

      {/* Permissions */}
      {!isAdminMember ? (
        <div style={S.section}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' as const, gap: 8 }}>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <div style={S.sectionTitle}>Права доступа</div>
              {member.units.length > 0 && (
                <div style={{ display: 'flex', gap: 2, marginLeft: 8 }}>
                  <button style={{ ...S.btn, padding: '3px 8px', fontSize: 11, ...(permView === 'v3' ? S.btnPrimary : S.btnSecondary) }} onClick={() => setPermView('v3')}>Доступ v3</button>
                  <button style={{ ...S.btn, padding: '3px 8px', fontSize: 11, ...(permView === 'legacy' ? S.btnPrimary : S.btnSecondary) }} onClick={() => setPermView('legacy')}>Права</button>
                </div>
              )}
            </div>
            {permView === 'legacy' && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' as const }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', userSelect: 'none' as const }}>
                  <input type="checkbox" checked={customPerms}
                    onChange={e => toggleCustomPerms(e.target.checked)} style={{ width: 14, height: 14 }} />
                  Свои права
                </label>
                {customPerms && (
                  <>
                    <select style={{ ...S.select, width: 150, fontSize: 12, padding: '5px 8px' }}
                      value={copyFrom} onChange={e => setCopyFrom(e.target.value)}>
                      <option value="">Скопировать с…</option>
                      {allStaff.filter(s => s.id !== member.id && s.role === 'manager').map(s => (
                        <option key={s.id} value={s.id}>{s.display_name}</option>
                      ))}
                    </select>
                    {copyFrom && <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={doCopyPerms}>Скопировать</button>}
                    <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 12 }} disabled={permsSaving || isFired} onClick={savePerms}>
                      {permsSaving ? 'Сохраняю…' : 'Сохранить'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {permView === 'v3' ? (
            <StaffAccessTab key={member.id} memberId={member.id} />
          ) : (
            <>
              {confirm === 'disable-custom' && (
                <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: 10, marginBottom: 10, fontSize: 13 }}>
                  Индивидуальные права будут удалены, сотрудник получит права должности.
                  <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                    <button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={() => toggleCustomPerms(false)}>Да, отключить</button>
                    <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setConfirm(null)}>Отмена</button>
                  </div>
                </div>
              )}
              {!customPerms && posObj && (
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8, padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 6 }}>
                  Права должности «{posObj.name}». Изменить — в Должностях или включите «Свои права».
                </div>
              )}
              {!customPerms && !posObj && (!form.position_id || positionsLoaded) && (
                <div style={{ fontSize: 12, color: 'var(--danger)', marginBottom: 8 }}>Должность не задана — нет доступа ни к чему.</div>
              )}
              {!customPerms && !posObj && form.position_id && !positionsLoaded && (
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Загрузка…</div>
              )}
              <input style={{ ...S.search, marginBottom: 8 }} placeholder="Поиск…" value={permSearch} onChange={e => setPermSearch(e.target.value)} />
              <PermTree catalog={catalog} perms={displayPerms} onChange={customPerms ? setPerms : () => {}} disabled={permsDisabled} search={permSearch} />
            </>
          )}
        </div>
      ) : (
        <div style={{ color: 'var(--text-2)', fontSize: 13, fontStyle: 'italic', marginBottom: 16 }}>Разработчик — полный доступ ко всему.</div>
      )}

      <div style={S.divider} />
      {canPrintActs && <ActsPrintSection member={member} positions={positions} />}

      <div style={S.divider} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
        {confirm === 'delete'
          ? <><button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={del}>Да, удалить навсегда</button>
              <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setConfirm(null)}>Отмена</button></>
          : <button style={{ ...S.btn, ...S.btnDanger, fontSize: 12 }} onClick={del}>Удалить</button>}
      </div>
    </div>
  );
}

// ── Main StaffPage ─────────────────────────────────────────────────────────────

export default function StaffPage() {
  const role = useRole();
  const isAdmin = role === 'admin';
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'staff' | 'positions'>('staff');
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [onlineIds, setOnlineIds] = useState<string[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [positionsLoaded, setPositionsLoaded] = useState(false);
  const [catalog, setCatalog] = useState<PermBlock[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedPos, setSelectedPos] = useState<string | 'new' | null>(null);
  const [showFired, setShowFired] = useState(false);
  const [staffSearch, setStaffSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ login: '', display_name: '', full_name: '', role: 'manager', phone: '', password: '', position_id: '' });
  const [createErr, setCreateErr] = useState('');
  const [creating, setCreating] = useState(false);

  const loadStaff = useCallback(async () => {
    const r = await api('GET', '/api/staff');
    if (r.ok) setStaff(r.data as StaffMember[]);
  }, []);

  const loadPositions = useCallback(async () => {
    const r = await api('GET', '/api/positions');
    if (r.ok) setPositions(r.data as Position[]);
    setPositionsLoaded(true);
  }, []);

  // Poll online presence every 30s
  useEffect(() => {
    async function poll() {
      try {
        const r = await fetch('/kviz/api/presence');
        if (r.ok) setOnlineIds(await r.json());
      } catch {}
    }
    poll();
    const id = setInterval(poll, 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    loadStaff();
    loadPositions(); // server enforces admin-only; non-admins get 403, positions stay []
    api('GET', '/api/permissions/catalog').then(r => { if (r.ok) setCatalog(r.data as PermBlock[]); });
  }, [loadStaff, loadPositions]);

  const visibleStaff = useMemo(() => {
    let list = staff.filter(s => showFired ? true : s.is_active);
    if (staffSearch.trim()) {
      const q = staffSearch.toLowerCase();
      list = list.filter(s => s.display_name.toLowerCase().includes(q) || s.login.toLowerCase().includes(q));
    }
    return list;
  }, [staff, showFired, staffSearch]);

  const selectedMember = staff.find(s => s.id === selected);
  const selectedPosition = selectedPos === 'new' ? 'new' : positions.find(p => p.id === selectedPos);

  async function doCreate() {
    setCreateErr('');
    if (!createForm.login || !createForm.display_name || !createForm.password) { setCreateErr('Заполните обязательные поля'); return; }
    setCreating(true);
    const r = await api('POST', '/api/staff', { ...createForm, full_name: createForm.full_name.trim() || undefined });
    setCreating(false);
    if (!r.ok) { setCreateErr(r.data.error || 'Ошибка'); return; }
    setShowCreate(false); setCreateForm({ login: '', display_name: '', full_name: '', role: 'manager', phone: '', password: '', position_id: '' });
    await loadStaff();
    setSelected(r.data.id);
  }

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  if (role === '') return <div style={{ padding: 24, color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>;

  return (
    <div style={{ ...S.root, flexDirection: isMobile ? 'column' : 'row' }}>
      {/* Left panel */}
      <div style={{ ...S.list, width: isMobile ? '100%' : 260, height: isMobile ? 'auto' : '100%', flexShrink: 0 }}>
        <div style={S.listHead}>
          <div style={S.listTitle}>Сотрудники</div>
          {isAdmin && (
            <div style={S.tabs}>
              <button style={{ ...S.tabBtn, background: activeTab === 'staff' ? 'var(--primary)' : 'var(--surface-2)', color: activeTab === 'staff' ? 'var(--surface)' : 'var(--text)' }}
                onClick={() => setActiveTab('staff')}>Сотрудники</button>
              <button style={{ ...S.tabBtn, background: activeTab === 'positions' ? 'var(--primary)' : 'var(--surface-2)', color: activeTab === 'positions' ? 'var(--surface)' : 'var(--text)' }}
                onClick={() => setActiveTab('positions')}>Должности</button>
            </div>
          )}
          <button style={{ ...S.addBtn, marginBottom: 8 }} onClick={() => activeTab === 'staff' ? setShowCreate(true) : setSelectedPos('new')}>
            {activeTab === 'staff' ? '+ Сотрудник' : '+ Должность'}
          </button>
          {activeTab === 'staff' && (
            <>
              <input style={{ ...S.search, marginBottom: 6 }} placeholder="Поиск…" value={staffSearch} onChange={e => setStaffSearch(e.target.value)} />
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-2)', cursor: 'pointer' }}>
                <input type="checkbox" checked={showFired} onChange={e => setShowFired(e.target.checked)} />
                Показать уволенных
              </label>
            </>
          )}
        </div>
        <div style={S.listItems}>
          {activeTab === 'staff' && visibleStaff.map(s => (
            <div key={s.id} style={{ ...S.listItem, ...(selected === s.id ? S.listItemActive : {}), opacity: s.is_active ? 1 : 0.5 }}
              onClick={() => { setSelected(s.id); setSelectedPos(null); }}>
              <Avatar photoUrl={s.photo_url} name={s.display_name} size={32} online={onlineIds.includes(s.id)} />
              <div style={{ overflow: 'hidden', flex: 1 }}>
                <div style={S.itemName}>{s.display_name}</div>
                <div style={S.itemSub}>{s.position_name || (s.role === 'admin' ? '⭐ Разработчик' : 'нет должности')}</div>
                {s.role !== 'admin' && s.units.length === 0 && (
                  <span style={{ fontSize: 10, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 5px', color: 'var(--text-3)' }}>Не в структуре</span>
                )}
              </div>
            </div>
          ))}
          {activeTab === 'staff' && visibleStaff.length === 0 && (
            <div style={{ padding: '16px 14px', color: 'var(--text-3)', fontSize: 12 }}>Нет сотрудников</div>
          )}
          {activeTab === 'positions' && positions.map(p => (
            <div key={p.id} style={{ ...S.listItem, ...(selectedPos === p.id ? S.listItemActive : {}), opacity: p.is_archived ? 0.5 : 1 }}
              onClick={() => { setSelectedPos(p.id); setSelected(null); }}>
              <span style={{ fontSize: 20 }}>💼</span>
              <div style={{ overflow: 'hidden', flex: 1 }}>
                <div style={S.itemName}>{p.name}{p.code ? ' ★' : ''}</div>
                <div style={S.itemSub}>{p.employee_count} сотр.{p.is_archived ? ' · архив' : ''}</div>
              </div>
            </div>
          ))}
          {activeTab === 'positions' && positions.length === 0 && (
            <div style={{ padding: '16px 14px', color: 'var(--text-3)', fontSize: 12 }}>Нет должностей</div>
          )}
        </div>
      </div>

      {/* Right panel */}
      {activeTab === 'staff' && selectedMember && (
        <StaffDetail key={selectedMember.id} member={selectedMember} catalog={catalog} allStaff={staff}
          positions={positions} positionsLoaded={positionsLoaded} onRefresh={loadStaff} isAdmin={isAdmin} />
      )}
      {activeTab === 'staff' && !selectedMember && (
        <div style={S.empty}>Выберите сотрудника</div>
      )}
      {activeTab === 'positions' && selectedPosition && (
        <PositionDetail key={selectedPos ?? 'new'} pos={selectedPosition}
          catalog={catalog} allPositions={positions}
          onRefresh={async () => { await loadPositions(); }}
          onClose={selectedPos === 'new' ? () => setSelectedPos(null) : undefined} />
      )}
      {activeTab === 'positions' && !selectedPosition && (
        <div style={S.empty}>Выберите должность</div>
      )}

      {/* Create staff modal */}
      {showCreate && (
        <div style={S.overlay} onClick={() => setShowCreate(false)}>
          <div style={S.modal} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 14px', fontSize: 15, fontWeight: 700 }}>Новый сотрудник</h3>
            {[
              ['Логин *', 'login', 'vera_ivanova', 'text'],
              ['Имя *', 'display_name', 'Вера', 'text'],
              ['Полное имя', 'full_name', 'Иванова Вера Алексеевна', 'text'],
              ['Телефон', 'phone', '+7…', 'text'],
              ['Пароль *', 'password', '', 'password'],
            ].map(([lbl, fld, ph, tp]) => (
              <div key={fld} style={{ marginBottom: 8 }}>
                <label style={S.label}>{lbl}</label>
                <input style={S.input} type={tp as string} placeholder={ph as string}
                  value={(createForm as any)[fld as string]}
                  onChange={e => setCreateForm(f => ({ ...f, [fld as string]: e.target.value }))}
                  autoFocus={fld === 'login'} />
              </div>
            ))}
            {isAdmin && (
              <div style={{ marginBottom: 8 }}>
                <label style={S.label}>Роль</label>
                <select style={S.select} value={createForm.role} onChange={e => setCreateForm(f => ({ ...f, role: e.target.value }))}>
                  <option value="manager">Сотрудник</option>
                  <option value="admin">Разработчик</option>
                </select>
              </div>
            )}
            {createForm.role !== 'admin' && (
              <div style={{ marginBottom: 8 }}>
                <label style={S.label}>Должность</label>
                <select style={S.select} value={createForm.position_id} onChange={e => setCreateForm(f => ({ ...f, position_id: e.target.value }))}>
                  <option value="">— не задана —</option>
                  {positions.filter(p => !p.is_archived).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            )}
            {createErr && <div style={S.err}>{createErr}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
              <button style={{ ...S.btn, ...S.btnSecondary }} onClick={() => setShowCreate(false)}>Отмена</button>
              <button style={{ ...S.btn, ...S.btnPrimary }} onClick={doCreate} disabled={creating}>
                {creating ? 'Создаю…' : 'Создать'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
