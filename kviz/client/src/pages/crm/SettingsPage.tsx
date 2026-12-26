import { useState, useEffect, useRef, useCallback, useContext, useMemo, Suspense, lazy } from 'react';
import { FunnelsSettings } from './FunnelsSettings';
import AutomationSettings from './settings/AutomationSettings';
import FbSyncSettings from './settings/FbSyncSettings';
import PlanWindow, { type TPlan } from './PlanWindow';
import { itemLabel } from '../../utils/planItemLabel';
import { formatPlanRestriction } from '../../lib/planRestriction';
import { toast } from '../../lib/toast';
import { PermContext, usePerm } from '../../lib/permContext';
import { useTips } from '../../lib/tipsContext';
import { showConfirm } from '../../lib/confirm';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { parseLookinBodyCSV } from '../../utils/parseLookinBodyCSV';
import { Tip } from '../../components/Tip';
import { GroupedNav } from '../../components/ui/GroupedNav';
import type { GroupedNavGroup } from '../../components/ui/GroupedNav';
import { SETTINGS_SYNONYMS } from '../../lib/settingsSections';
import StaffPage from './StaffPage';
import OrgStructurePage from './OrgStructurePage';
import FreeSlide from '../../components/tv/FreeSlide';
import TvBackground from '../../components/tv/TvBackground';
import TvScreenEditor from '../../components/tv/TvScreenEditor';
import SlideTemplate from '../../components/tv/SlideTemplate';
import type { SlideTemplateData } from '../../components/tv/SlideTemplate';
import type { FreeLayout, ScreenLayout, SlideTemplate as SlideTemplateType, SlideTemplates, TemplateKind } from '../../lib/tvScreenLayout';
import { migrateFreeLayoutToV2, TEMPLATE_KIND_LABELS, defaultSlideTemplates, defaultScreenLayout, resolveScreenFx, CAROUSEL_ASPECT } from '../../lib/tvScreenLayout';
import { compressForUpload } from '../../lib/tvImage';
import { useBreakpoint } from '../../lib/useBreakpoint';
import { Tip } from '../../components/Tip';
import type { SheetModel } from '../../lib/sheetModel';
const SheetEditorLazy = lazy(() => import('./SheetEditor'));
import type { LucideIcon } from 'lucide-react';
import {
  Palette, Cpu, CalendarDays, Monitor, Ticket, Sparkles, Tag, Package, Truck,
  CreditCard, Banknote, Filter, Megaphone, XCircle, Hash, CheckSquare,
  MessageSquare, Users, CalendarCheck, BarChart2, Layers, Laptop, Link, Phone, Activity, Building2, Lock, RefreshCw, Shield, Receipt, Wrench, MapPin, FileText,
  Volume2, Sun, Bell,
} from 'lucide-react';

// ── Types ──────────────────────────────────────────────────────────────────────

interface DeviceType { code: string; name: string; short_name?: string | null; sort: number; grid_step_minutes?: number }
interface Device { id: string; branch_id: string; type_code: string; number: string; default_phase: string | null; session_minutes: number | null; status: string; notes: string | null }
interface PlanBranch { branch_id: string; is_active: boolean; price: number | null }
interface Plan { id: string; kind: string; name: string; description: string | null; price: number; is_promo: boolean; is_free_booking: boolean; validity_days: number | null; extra_days: number | null; freeze_days: number | null; guest_visits: number | null; auto_activate_days: number | null; max_deferred_start_days: number | null; is_active: boolean; is_system: boolean; sort: number; items?: PlanItem[]; allowed_weekdays?: number[] | null; time_from?: string | null; time_to?: string | null; branch_price?: number | null; branch_active?: boolean; branches?: PlanBranch[]; max_per_client?: number | null; max_total?: number | null; rebuy_after_refund?: boolean; only_new?: boolean; only_returning?: boolean; sale_from?: string | null; sale_to?: string | null }
interface PlanItem { id: string; plan_id: string; device_type_code: string | null; device_type_codes?: string[] | null; phase: string | null; sessions: number; is_unlimited?: boolean; daily_limit?: number | null; sort: number }
interface Supplier { id: string; name: string; phone: string | null; link: string | null; notes: string | null; is_active: boolean }
interface Warehouse { id: string; code: string; kind: string; name: string; sort: number }
interface Product { id: string; name: string; barcode: string | null; is_active: boolean; stock: number; retail_price: number | null; nomenclature: string | null; unit: string | null; purchase_price: number | null; stock_by_wh: Record<string, number>; prices_locked: boolean }
interface Supply { id: string; product_id: string; supplier_id: string | null; quantity: number; remaining: number; purchase_price: number; retail_price: number | null; supplied_at: string; notes: string | null; created_by: string }
interface PromoCode { id: string; code: string; name: string | null; discount_type: string; discount_value: number; max_uses: number | null; max_uses_per_client: number | null; uses_count: number; starts_at: string | null; expires_at: string | null; applies_to_all: boolean; targets_exclude: boolean | null; item_kinds: string[] | null; only_new: boolean; only_returning: boolean; min_total: number | null; max_discount: number | null; weekdays: number[] | null; branch_ids: string[] | null; allow_promo_plans: boolean; is_active: boolean; targets?: { target_type: string; target_id: string }[] }
interface PaymentMethod { id: string; name: string; kind: string; is_system: boolean; is_active: boolean; sort: number }
interface AdSource { id: string; name: string; requires_referrer: boolean; is_active: boolean; sort: number }

type Section = 'appearance' |'sounds' | 'summary' | 'staff' | 'departments' | 'org' | 'devices' | 'abonements' | 'services' | 'products' | 'suppliers' | 'warehouses' | 'promos' | 'promo_plans' | 'payments' | 'sources' | 'classes' | 'branch' | 'branches' | 'cities' | 'service' | 'finance' | 'funnels' | 'lead-tags' | 'client-tags' | 'labels' | 'task-types' | 'tasks' | 'lost-reasons' | 'expense-items' | 'fb-users' | 'fb-sync' | 'scriptolog' | 'control' | 'control-lines' | 'control-schedule' | 'control-devices' | 'pbx' | 'tv' | 'lead-rules' | 'kassa-passwords' | 'kassa-cards' | 'kassa-bonus' | 'automation' | 'aggregator' | 'vault' | 'security' | 'docs' | 'monitoring' | 'holidays' | 'important' | 'sounds-policy' | 'lead-fields';

// ── Helpers ────────────────────────────────────────────────────────────────────

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function fmtPrice(n: number) { return n.toLocaleString('ru-RU') + ' ₸'; }

const PHASE_LABELS: Record<string, string> = { active: 'Активная', finishing: 'Завершающая' };
const STATUS_LABELS: Record<string, string> = { working: 'Работает', repair: 'В ремонте', disabled: 'Отключен', broken: 'Неисправен' };
const STATUS_COLORS: Record<string, string> = { working: 'var(--success)', repair: 'var(--warning)', disabled: 'var(--text-3)', broken: 'var(--danger)' };
const PM_KIND_LABELS: Record<string, string> = { cash: 'нал', cashless: 'безнал', deposit: 'депозит', bonus: 'бонус' };

// ── Shared UI ──────────────────────────────────────────────────────────────────

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div style={S.overlay} onClick={onClose}>
      <div style={S.modal} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{title}</h3>
          <button style={S.iconBtn} onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const ConfirmModal = ConfirmDialog;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <label style={S.label}>{label}</label>
      {children}
    </div>
  );
}

function ArchiveToggle({ show, onToggle }: { show: boolean; onToggle: () => void }) {
  return (
    <button style={{ ...S.csvBtn, fontSize: 12, padding: '4px 10px' }} onClick={onToggle}>
      {show ? 'Скрыть архив' : 'Показать архив'}
    </button>
  );
}

// ── Device Types & Devices ─────────────────────────────────────────────────────

function DevicesSection() {
  const [types, setTypes]     = useState<DeviceType[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [editType, setEditType]     = useState<DeviceType | null | 'new'>(null);
  const [editDevice, setEditDevice] = useState<Device | null | 'new'>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [nextNum, setNextNum] = useState<number | null>(null);
  const [err, setErr]     = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const [t, d] = await Promise.all([
      fetch('/kviz/api/crm/device-types', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/devices', { credentials: 'include' }).then(r => r.json()),
    ]);
    setTypes(Array.isArray(t) ? t : []);
    setDevices(Array.isArray(d) ? d : []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function fetchNextNum(typeCode: string) {
    if (!typeCode) { setNextNum(null); return; }
    const r = await fetch(`/kviz/api/crm/devices/next-number?type_code=${typeCode}`, { credentials: 'include' }).then(r => r.json());
    setNextNum(r.next ?? null);
  }

  async function saveType(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = { code: fd.get('code'), name: fd.get('name'), short_name: fd.get('short_name') || null, sort: Number(fd.get('sort') || 0) };
    const { ok, data } = await api(editType === 'new' ? 'POST' : 'PATCH',
      editType === 'new' ? '/kviz/api/crm/device-types' : `/kviz/api/crm/device-types/${(editType as DeviceType).code}`, body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEditType(null); load();
  }

  async function saveDevice(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = {
      type_code: fd.get('type_code'), number: fd.get('number'),
      default_phase: fd.get('default_phase') || null,
      session_minutes: fd.get('session_minutes') || null,
      status: fd.get('status'), notes: fd.get('notes') || null,
    };
    const { ok, data } = await api(
      editDevice === 'new' ? 'POST' : 'PATCH',
      editDevice === 'new' ? '/kviz/api/crm/devices' : `/kviz/api/crm/devices/${(editDevice as Device).id}`,
      body,
    );
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEditDevice(null); setNextNum(null); load();
  }

  async function doDelete(kind: 'type' | 'device', id: string) {
    const url = kind === 'type' ? `/kviz/api/crm/device-types/${id}` : `/kviz/api/crm/devices/${id}`;
    const { ok, data } = await api('DELETE', url);
    if (!ok) { toast.error(data.error || 'Ошибка'); } else load();
    setConfirm(null);
  }

  const visibleDevices = showArchived ? devices : devices.filter(d => d.status !== 'disabled');

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Типы аппаратов</span>
        <button style={S.addBtn} onClick={() => setEditType('new')}>+ Добавить</button>
      </div>
      <div style={S.list}>
        {types.map(t => (
          <div key={t.code} style={S.row}>
            <span style={{ fontWeight: 600 }}>{t.name}</span>
            <span style={S.meta}>код: {t.code}</span>
            <div style={S.rowActions}>
              <button style={S.editBtn} onClick={() => setEditType(t)}>✎</button>
              <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить тип «${t.name}» навсегда?`, action: () => doDelete('type', t.code) })}>Удалить</button>
            </div>
          </div>
        ))}
        {!types.length && <div style={S.empty}>Типы не добавлены</div>}
      </div>

      <div style={{ ...S.subheader, marginTop: 24 }}>
        <span style={S.subTitle}>Аппараты</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => { setNextNum(null); setEditDevice('new'); }}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visibleDevices.map(d => {
          const typeName = types.find(t => t.code === d.type_code)?.name ?? d.type_code;
          const isArchived = d.status === 'disabled';
          return (
            <div key={d.id} style={{ ...S.row, opacity: isArchived ? 0.6 : 1 }}>
              <div>
                <span style={{ fontWeight: 600 }}>{typeName} №{d.number}</span>
                <span style={S.meta}>
                  {d.default_phase ? PHASE_LABELS[d.default_phase] ?? d.default_phase : '—'}
                  {d.session_minutes ? ` · ${d.session_minutes} мин` : ''}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: STATUS_COLORS[d.status] ?? 'var(--text-3)', padding: '2px 7px', borderRadius: 6, background: 'var(--surface-2)', border: `1px solid ${STATUS_COLORS[d.status] ?? 'var(--border)'}` }}>
                  {STATUS_LABELS[d.status] ?? d.status}
                </span>
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={() => setEditDevice(d)}>✎</button>
                  {!isArchived
                    ? <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/devices/${d.id}`, { status: 'disabled' }).then(load)}>В архив</button>
                    : <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/devices/${d.id}`, { status: 'working' }).then(load)}>Вернуть</button>
                  }
                  <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить аппарат «${typeName} №${d.number}» навсегда?`, action: () => doDelete('device', d.id) })}>Удалить</button>
                </div>
              </div>
            </div>
          );
        })}
        {!visibleDevices.length && <div style={S.empty}>Аппараты не добавлены</div>}
      </div>

      {editType && (
        <Modal title={editType === 'new' ? 'Новый тип' : 'Редактировать тип'} onClose={() => { setEditType(null); setErr(''); }}>
          <form onSubmit={saveType}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Код (уникальный)">
              <input style={S.inp} name="code" required defaultValue={editType === 'new' ? '' : (editType as DeviceType).code} readOnly={editType !== 'new'} />
            </Field>
            <Field label="Название">
              <input style={S.inp} name="name" required defaultValue={editType === 'new' ? '' : (editType as DeviceType).name} />
            </Field>
            <Tip id="service.device.short_name">
              <Field label="Сокращение (до 12 символов)">
                <input style={S.inp} name="short_name" maxLength={12} defaultValue={editType === 'new' ? '' : ((editType as DeviceType).short_name ?? '')} placeholder="напр. ваку" />
              </Field>
            </Tip>
            <Field label="Порядок">
              <input style={S.inp} name="sort" type="number" defaultValue={editType === 'new' ? 0 : (editType as DeviceType).sort} />
            </Field>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditType(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}

      {editDevice && (
        <Modal title={editDevice === 'new' ? 'Новый аппарат' : 'Редактировать аппарат'} onClose={() => { setEditDevice(null); setErr(''); setNextNum(null); }}>
          <form onSubmit={saveDevice}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Тип аппарата *">
              <select style={S.inp} name="type_code" required
                defaultValue={editDevice === 'new' ? '' : (editDevice as Device).type_code}
                onChange={e => { if (editDevice === 'new') fetchNextNum(e.target.value); }}>
                <option value="">— выбрать —</option>
                {types.map(t => <option key={t.code} value={t.code}>{t.name}</option>)}
              </select>
            </Field>
            <Field label={`Номер *${nextNum != null ? ` (следующий свободный: ${nextNum})` : ''}`}>
              <input style={S.inp} name="number" required
                defaultValue={editDevice === 'new' ? (nextNum ?? '') : (editDevice as Device).number}
                value={editDevice === 'new' && nextNum != null ? nextNum : undefined}
                onChange={() => {}} />
            </Field>
            <Field label="Фаза по умолчанию">
              <select style={S.inp} name="default_phase" defaultValue={editDevice === 'new' ? '' : ((editDevice as Device).default_phase ?? '')}>
                <option value="">— не указана —</option>
                <option value="active">Активная</option>
                <option value="finishing">Завершающая</option>
              </select>
            </Field>
            <Field label="Минут сеанса">
              <input style={S.inp} name="session_minutes" type="number" defaultValue={editDevice === 'new' ? '' : ((editDevice as Device).session_minutes ?? '')} />
            </Field>
            <Field label="Статус">
              <select style={S.inp} name="status" defaultValue={editDevice === 'new' ? 'working' : (editDevice as Device).status}>
                <option value="working">Работает</option>
                <option value="repair">В ремонте</option>
                <option value="disabled">Отключен</option>
                <option value="broken">Неисправен</option>
              </select>
            </Field>
            <Field label="Заметки">
              <input style={S.inp} name="notes" defaultValue={editDevice === 'new' ? '' : ((editDevice as Device).notes ?? '')} />
            </Field>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditDevice(null); setErr(''); setNextNum(null); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}

      {confirm && <ConfirmModal message={confirm.message} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Device Label Types (Метки обслуживания) ───────────────────────────────────

type LabelType = {
  id: string; code: string; name: string; color: string; emoji?: string | null;
  device_types: string[]; by_days: number | null; by_sessions: number | null;
  block_after_hours: number; sort: number; is_active: boolean;
};

function toCode(name: string): string {
  const tr: Record<string, string> = {
    а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'yo',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',
    н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',
    ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya',
  };
  const s = name.toLowerCase().split('').map(c => tr[c] ?? (c.match(/[a-z0-9]/) ? c : '_')).join('')
    .replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
  return s || `label_${Date.now()}`;
}

function labelFiresText(lt: LabelType): string {
  const parts: string[] = [];
  if (lt.by_days != null) parts.push(lt.by_days === 0 ? 'сразу' : `каждые ${lt.by_days} дн`);
  if (lt.by_sessions != null && lt.by_sessions >= 1) parts.push(`или после ${lt.by_sessions} сеансов`);
  return parts.length ? parts.join(' ') : 'правило не задано';
}

type DraftLT = Partial<LabelType> & { isNew?: boolean };

function LabelTypeRow({ lt, deviceTypes: _deviceTypes, onSaved }: {
  lt: LabelType | DraftLT;
  deviceTypes: { code: string; name: string }[];
  onSaved: () => void;
}) {
  const isNew = !('id' in lt);
  const [open, setOpen] = useState(isNew);
  const [name, setName] = useState(lt.name ?? '');
  const [color, setColor] = useState(lt.color ?? '#02BDB6');
  const [emoji, setEmoji] = useState(lt.emoji ?? '');
  const [sort, setSort] = useState(String(lt.sort ?? 0));
  const [isActive, setIsActive] = useState(lt.is_active ?? true);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!name.trim()) { toast.error('Укажите название'); return; }
    setSaving(true);
    const isExisting = 'id' in lt;
    const method = isExisting ? 'PATCH' : 'POST';
    const url = isExisting ? `/kviz/api/service/label-types/${(lt as LabelType).id}` : '/kviz/api/service/label-types';
    const body: Record<string, unknown> = {
      name: name.trim(), color, emoji: emoji.trim() || null,
      sort: Number(sort) || 0, is_active: isActive,
    };
    if (!isExisting) {
      body.code = toCode(name.trim());
      // POST still accepts rule defaults for new records
      body.by_days = null; body.by_sessions = null; body.block_after_hours = 24; body.device_types = [];
    }
    const r = await fetch(url, { method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    setSaving(false);
    if (!r.ok) { toast.error(j.error || 'Ошибка сохранения'); return; }
    toast.success('Сохранено');
    setOpen(false);
    onSaved();
  }

  async function toggleActive(val: boolean) {
    if (!('id' in lt)) return;
    setIsActive(val);
    const r = await fetch(`/kviz/api/service/label-types/${(lt as LabelType).id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: val }),
    });
    if (!r.ok) { setIsActive(!val); toast.error('Ошибка'); return; }
    onSaved();
  }

  const fireText = labelFiresText(lt as LabelType);

  return (
    <div style={{ ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 0, padding: 0 }}>
      {/* ── Header ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', cursor: 'pointer' }}
        onClick={() => setOpen(o => !o)}>
        <span style={{ width: 14, height: 14, borderRadius: '50%', background: color, flexShrink: 0, display: 'inline-block', border: '1px solid var(--border)' }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)', opacity: isActive ? 1 : 0.5 }}>{name || '—'}</div>
          <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {fireText}
          </div>
        </div>
        {!isNew && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', flexShrink: 0 }} onClick={e => e.stopPropagation()}>
            <input type="checkbox" checked={isActive} onChange={e => toggleActive(e.target.checked)} />
            {isActive ? 'Вкл' : 'Выкл'}
          </label>
        )}
        <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{open ? '▲' : '▼'}</span>
      </div>
      {/* ── Expanded ── */}
      {open && (
        <div style={{ padding: '0 12px 14px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: 3, minWidth: 160 }}>
              <label style={S.label}>Название</label>
              <input style={S.inp} value={name} onChange={e => setName(e.target.value)} placeholder="Название метки" />
            </div>
            <div style={{ minWidth: 60 }}>
              <label style={S.label}>Цвет <Tip id="settings.service.labels.color" /></label>
              <input type="color" value={color} onChange={e => setColor(e.target.value)} style={{ width: 44, height: 38, padding: 2, border: '1.5px solid var(--input-border)', borderRadius: 8, cursor: 'pointer' }} />
            </div>
            <div style={{ minWidth: 70 }}>
              <label style={S.label}>Эмодзи <Tip id="settings.service.labels.emoji" /></label>
              <input style={{ ...S.inp, width: 60, textAlign: 'center', fontSize: 20 }} value={emoji} onChange={e => setEmoji(e.target.value)} placeholder="—" maxLength={2} />
            </div>
            <div style={{ minWidth: 60 }}>
              <label style={S.label}>Порядок</label>
              <input style={S.inp} type="number" value={sort} onChange={e => setSort(e.target.value)} />
            </div>
          </div>
          <Tip id="service.rules_link">
            <div style={{ background: 'var(--soft,var(--surface-2))', borderRadius: 8, padding: '8px 10px', fontSize: 12, color: 'var(--text-2)' }}>
              <div><b>Когда появляется:</b> {fireText || 'правило не задано'}</div>
              <div style={{ marginTop: 4 }}><b>Когда исчезает:</b> нажали «Выполнено» или вручную</div>
              <div style={{ marginTop: 4, color: 'var(--accent)' }}>Сроки и аппараты — вкладка «Сервис» → «Правила ТО»</div>
            </div>
          </Tip>
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={{ ...S.saveBtn, minHeight: 44 }} onClick={save} disabled={saving}>
              {saving ? 'Сохранение…' : 'Сохранить'}
            </button>
            {isNew && <button style={{ ...S.cancelBtn, minHeight: 44 }} onClick={onSaved}>Отмена</button>}
          </div>
        </div>
      )}
    </div>
  );
}

function DeviceLabelTypesSection() {
  const [types, setTypes] = useState<LabelType[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<{ code: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [newDraft, setNewDraft] = useState<DraftLT | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [evalResult, setEvalResult] = useState<{ burning: number; blocked: number; tasks_created: number } | null>(null);

  async function load() {
    setLoading(true);
    try {
      const [lt, dt] = await Promise.all([
        fetch('/kviz/api/service/label-types', { credentials: 'include' }).then(r => r.json()),
        fetch('/kviz/api/crm/device-types', { credentials: 'include' }).then(r => r.json()),
      ]);
      if (lt?.error) { setErr(lt.error); setTypes([]); }
      else { setTypes(Array.isArray(lt) ? lt : []); setErr(''); }
      setDeviceTypes(Array.isArray(dt) ? dt : []);
    } catch { setErr('Ошибка загрузки'); }
    setLoading(false);
  }
  useEffect(() => { load(); }, []);

  async function runEvaluate() {
    setEvaluating(true); setEvalResult(null);
    try {
      const r = await fetch('/kviz/api/service/evaluate', { method: 'POST', credentials: 'include' });
      const j = await r.json();
      if (!r.ok) { toast.error(j.error || 'Ошибка'); }
      else { setEvalResult({ burning: j.burning, blocked: j.blocked, tasks_created: j.tasks_created }); }
    } catch { toast.error('Ошибка'); }
    setEvaluating(false);
  }

  return (
    <div style={S.section}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={S.subTitle}>Метки обслуживания</span>
        <Tip id="settings.service.labels" />
        <button style={{ ...S.addBtn, marginLeft: 'auto' }} onClick={() => setNewDraft({ isNew: true, is_active: true, sort: types.length })}>
          + Добавить метку
        </button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12 }}>
        Загораются на аппарате по правилам, снимаются кнопкой «Выполнено».
      </div>
      {err && <div style={S.errBox}>{err}</div>}
      {loading && <div>Загрузка…</div>}
      {!loading && !err && (
        <div style={S.list}>
          {types.length === 0 && !newDraft && <div style={S.empty}>Меток нет</div>}
          {types.map(lt => (
            <LabelTypeRow key={lt.id} lt={lt} deviceTypes={deviceTypes} onSaved={load} />
          ))}
          {newDraft && (
            <LabelTypeRow lt={newDraft} deviceTypes={deviceTypes} onSaved={() => { setNewDraft(null); load(); }} />
          )}
        </div>
      )}
      <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button style={{ ...S.editBtn, minHeight: 44 }} onClick={runEvaluate} disabled={evaluating}>
          {evaluating ? 'Проверка…' : '⟳ Проверить сейчас'}
        </button>
        {evalResult && (
          <span style={{ fontSize: 13, color: 'var(--text-2)' }}>
            горит: {evalResult.burning}, закрыто аппаратов: {evalResult.blocked}, задач создано: {evalResult.tasks_created}
          </span>
        )}
      </div>
    </div>
  );
}

// ── Plans (abonements or services) ─────────────────────────────────────────────

type LocalItem = { device_type_code: string; phase: string; sessions: number; is_cross: boolean; is_unlimited: boolean; daily_limit: number | null };

type BranchOverride = { branch_id: string; is_active: boolean; price: string };

function PlansSection({ kind }: { kind: 'abonement' | 'service' }) {
  const [plans, setPlans]     = useState<Plan[]>([]);
  const [types, setTypes]     = useState<DeviceType[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [allBranches, setAllBranches] = useState<{ id: string; name: string }[]>([]);
  const [editPlan, setEditPlan] = useState<Plan | null | 'new'>(null);
  const [localItems, setLocalItems] = useState<LocalItem[]>([]);
  const [crossSessions, setCrossSessions] = useState(16);
  const [confirm, setConfirm]  = useState<{ message: string; action: () => void; label?: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr]     = useState('');
  const [loading, setLoading] = useState(false);
  const [viewPlan, setViewPlan] = useState<Plan | null>(null);
  const [crossPhase, setCrossPhase] = useState('');
  const [weekdays, setWeekdays] = useState<Set<number>>(new Set([1,2,3,4,5,6,7]));
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo]     = useState('');
  const [applyToSold, setApplyToSold] = useState(false);
  const [branchOverrides, setBranchOverrides] = useState<BranchOverride[]>([]);
  // Promo tabs (ТЗ 239): tabs within abonement kind
  const [promoTab, setPromoTab] = useState<'base' | 'promo'>('base');

  const load = useCallback(async () => {
    const [p, t, d, br] = await Promise.all([
      fetch(`/kviz/api/crm/plans?kind=${kind}`, { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/device-types', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/devices', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/branches', { credentials: 'include' }).then(r => r.json()).catch(() => []),
    ]);
    setPlans(Array.isArray(p) ? p : []);
    setTypes(Array.isArray(t) ? t : []);
    setDevices(Array.isArray(d) ? d : []);
    setAllBranches(Array.isArray(br) ? br.filter((b: any) => b.is_active !== false) : []);
  }, [kind]);
  useEffect(() => { load(); }, [load]);

  function openEdit(plan: Plan | 'new') {
    setErr('');
    const initBranchOverrides = (planBranches: PlanBranch[] | undefined) =>
      allBranches.map(br => {
        const pb = planBranches?.find(b => b.branch_id === br.id);
        return { branch_id: br.id, is_active: pb?.is_active ?? false, price: pb?.price != null ? String(pb.price) : '' };
      });
    if (plan === 'new') {
      setLocalItems([]);
      setCrossSessions(16);
      setCrossPhase('');
      setWeekdays(new Set([1,2,3,4,5,6,7]));
      setTimeFrom('');
      setTimeTo('');
      setBranchOverrides(initBranchOverrides(undefined));
      // is_promo will be pre-checked in form based on promoTab
    } else {
      const expanded: LocalItem[] = [];
      let cs = 16;
      let csPhase = '';
      for (const it of (plan.items || [])) {
        if (it.device_type_codes && it.device_type_codes.length > 0) {
          cs = it.sessions;
          csPhase = it.phase ?? '';
          for (const code of it.device_type_codes) {
            expanded.push({ device_type_code: code, phase: '', sessions: it.sessions, is_cross: true, is_unlimited: it.is_unlimited ?? false, daily_limit: it.daily_limit ?? null });
          }
        } else {
          // Backfill phase for unlimited items that have none (server always requires phase)
          const phase = it.phase || (it.is_unlimited ? (defaultPhaseForType(it.device_type_code ?? '') || 'active') : '');
          expanded.push({ device_type_code: it.device_type_code ?? '', phase, sessions: it.sessions, is_cross: false, is_unlimited: it.is_unlimited ?? false, daily_limit: it.daily_limit ?? null });
        }
      }
      setCrossSessions(cs);
      setCrossPhase(csPhase);
      setLocalItems(expanded);
      setWeekdays(plan.allowed_weekdays?.length ? new Set(plan.allowed_weekdays) : new Set([1,2,3,4,5,6,7]));
      setTimeFrom(plan.time_from?.slice(0,5) ?? '');
      setTimeTo(plan.time_to?.slice(0,5) ?? '');
      setApplyToSold(false);
      setBranchOverrides(initBranchOverrides(plan.branches));
    }
    setEditPlan(plan);
  }

  function defaultPhaseForType(typeCode: string): string {
    const d = devices.find(dev => dev.type_code === typeCode && dev.default_phase);
    return d?.default_phase || 'active';
  }

  function addItem() {
    const firstType = types[0];
    if (!firstType) return;
    setLocalItems(prev => [...prev, { device_type_code: firstType.code, phase: '', sessions: 12, is_cross: false, is_unlimited: false, daily_limit: null }]);
  }

  function toggleCross(i: number) {
    setLocalItems(prev => {
      const next = [...prev];
      next[i] = { ...next[i], is_cross: !next[i].is_cross };
      return next;
    });
  }

  function updateItem(i: number, field: string, value: string | number) {
    setLocalItems(prev => {
      const next = [...prev];
      next[i] = { ...next[i], [field]: value };
      return next;
    });
  }

  function removeItem(i: number) {
    setLocalItems(prev => prev.filter((_, idx) => idx !== i));
  }

  async function savePlan(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);

    if (weekdays.size === 0) { setErr('Выберите хотя бы один день недели'); setLoading(false); return; }
    if ((timeFrom && !timeTo) || (!timeFrom && timeTo)) { setErr('Укажите и «с», и «до» для ограничения по времени'); setLoading(false); return; }
    if (timeFrom && timeTo && timeFrom >= timeTo) { setErr('«До» должно быть позже «с»'); setLoading(false); return; }

    const crossIdxs = localItems.map((_, i) => i).filter(i => localItems[i].is_cross);
    if (crossIdxs.length === 1) { setErr('В пуле Cross минимум 2 аппарата'); setLoading(false); return; }
    if (crossIdxs.length >= 2 && !crossPhase) { setErr('Укажите фазу пула Cross'); setLoading(false); return; }

    const hasEmptyPhase = localItems.some(it => !it.is_cross && !it.phase);
    if (hasEmptyPhase) { setErr('Укажите фазу для каждой позиции'); setLoading(false); return; }

    const crossCodes = crossIdxs.map(i => localItems[i].device_type_code);
    const regularCodes = localItems.filter(it => !it.is_cross).map(it => it.device_type_code);
    const allCodes = [...crossCodes, ...regularCodes];
    if (new Set(allCodes).size < allCodes.length) {
      setErr('Аппарат встречается в составе больше одного раза'); setLoading(false); return;
    }

    const poolItem = crossIdxs.length >= 2 ? [{
      device_type_code: null, device_type_codes: crossCodes,
      phase: crossPhase, sessions: crossSessions, is_unlimited: false, daily_limit: null,
    }] : [];
    const regularItems = localItems.filter(it => !it.is_cross).map(it => ({
      device_type_code: it.device_type_code, device_type_codes: null,
      phase: it.phase, sessions: it.sessions, is_unlimited: it.is_unlimited, daily_limit: it.daily_limit,
    }));

    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      kind, name: fd.get('name'), description: fd.get('description') || null,
      price: Number(fd.get('price') || 0),
      is_promo: fd.get('is_promo') === 'on', is_free_booking: fd.get('is_free_booking') === 'on',
      validity_days: fd.get('validity_days') || null,
      extra_days: Number(fd.get('extra_days') || 0),
      max_per_client: fd.get('max_per_client') || null,
      max_total: fd.get('max_total') || null,
      rebuy_after_refund: fd.get('rebuy_after_refund') === 'on',
      only_new: fd.get('only_new') === 'on',
      only_returning: fd.get('only_returning') === 'on',
      sale_from: fd.get('sale_from') || null,
      sale_to: fd.get('sale_to') || null,
      freeze_days: Number(fd.get('freeze_days') || 0),
      guest_visits: Number(fd.get('guest_visits') || 0),
      auto_activate_days: fd.get('auto_activate_days') || null,
      max_deferred_start_days: Number(fd.get('max_deferred_start_days') || 0),
      sort: Number(fd.get('sort') || 0),
      items: [...poolItem, ...regularItems],
      allowed_weekdays: weekdays.size < 7 ? [...weekdays].sort((a,b)=>a-b) : null,
      time_from: timeFrom || null,
      time_to: timeTo || null,
      ...(editPlan !== 'new' && applyToSold ? { apply_to_sold: true } : {}),
    };
    if (editPlan !== 'new') body.is_active = fd.get('is_active') === 'on';
    if (allBranches.length > 1 && branchOverrides.length > 0) {
      body.branches = branchOverrides.map(o => ({
        branch_id: o.branch_id,
        is_active: o.is_active,
        price: o.price === '' ? null : Number(o.price),
      }));
    }
    const url    = editPlan === 'new' ? '/kviz/api/crm/plans' : `/kviz/api/crm/plans/${(editPlan as Plan).id}`;
    const method = editPlan === 'new' ? 'POST' : 'PATCH';
    try {
      const { ok, data } = await api(method, url, body);
      if (!ok) { setErr(data.error || 'Ошибка'); return; }
      setEditPlan(null); load();
      const cnt = (data as any)?.apply_to_sold_count;
      if (applyToSold && cnt) toast.success(`Ограничение применено к ${cnt} абонементам`);
    } finally {
      setLoading(false);
    }
  }

  async function doArchive(plan: Plan) {
    await api('PATCH', `/kviz/api/crm/plans/${plan.id}`, { is_active: !plan.is_active });
    load();
  }

  async function doDelete(plan: Plan) {
    const { ok, data, status } = await api('DELETE', `/kviz/api/crm/plans/${plan.id}`);
    if (!ok) {
      if (status === 409) {
        setConfirm({ message: (data as { error?: string }).error || 'Нельзя удалить', label: 'В архив', action: () => { doArchive(plan); setConfirm(null); } });
      } else {
        toast.error((data as { error?: string }).error || 'Ошибка');
        setConfirm(null);
      }
    } else {
      load();
      setConfirm(null);
    }
  }

  const title = kind === 'abonement' ? (promoTab === 'promo' ? 'Акции' : 'Абонементы') : 'Услуги';
  const tabFiltered = kind !== 'abonement' ? plans : plans.filter(p => promoTab === 'promo' ? p.is_promo : !p.is_promo);
  const visible = showArchived ? tabFiltered : tabFiltered.filter(p => p.is_active);
  const dtNameMap = Object.fromEntries(types.map(t => [t.code, t.name]));

  const crossIdxs = localItems.map((_, i) => i).filter(i => localItems[i].is_cross);
  const regularIdxs = localItems.map((_, i) => i).filter(i => !localItems[i].is_cross);

  return (
    <div style={S.section}>
      {kind === 'abonement' && (
        <div style={{ display: 'flex', gap: 4, marginBottom: 12 }}>
          {(['base', 'promo'] as const).map(t => (
            <button key={t} type="button"
              style={{ padding: '5px 14px', borderRadius: 6, fontSize: 13, fontWeight: promoTab === t ? 700 : 400, border: '1px solid var(--border)', cursor: 'pointer', background: promoTab === t ? 'var(--primary)' : 'var(--surface)', color: promoTab === t ? '#fff' : 'var(--text)', fontFamily: 'inherit' }}
              onClick={() => setPromoTab(t)}>
              {t === 'base' ? 'Абонементы' : 'Акции'}
            </button>
          ))}
        </div>
      )}
      <div style={S.subheader}>
        <span style={S.subTitle}>{title}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => openEdit('new')}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visible.map(p => {
          const compStr = (p.items || []).map(it => itemLabel(it, dtNameMap)).join(' · ');
          const promoBadges: string[] = [];
          if (p.only_new && p.only_returning) promoBadges.push('Новые и вернувшиеся');
          else if (p.only_new) promoBadges.push('Только новым');
          else if (p.only_returning) promoBadges.push('Только вернувшимся');
          if (p.max_per_client === 1) promoBadges.push('1 на клиента');
          else if (p.max_per_client) promoBadges.push(`До ${p.max_per_client} на клиента`);
          if (p.max_total != null) promoBadges.push(`Осталось ${p.max_total}`);
          const today = new Date().toISOString().slice(0, 10);
          if (p.sale_to && p.sale_to < today) promoBadges.push(`Закончилась ${p.sale_to.slice(5).replace('-', '.')}`);
          else if (p.sale_from && p.sale_from > today) promoBadges.push(`С ${p.sale_from.slice(5).replace('-', '.')}`);
          return (
            <div key={p.id} className="cp-plan-row"
              style={{ ...S.row, opacity: p.is_active ? 1 : 0.6, flexDirection: 'column', alignItems: 'flex-start' }}
              onClick={() => setViewPlan(p)}>
              <div style={{ display: 'flex', width: '100%', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                <div>
                  <span style={{ fontWeight: 600 }}>{p.name}</span>
                  {!p.is_active && <span style={S.badge}>архив</span>}
                  {p.is_promo  && promoTab !== 'promo' && <span style={{ ...S.badge, background: 'var(--warning-soft)', color: 'var(--warning)' }}>Акция</span>}
                  <span style={S.meta}>{fmtPrice(p.price)}{p.validity_days ? ` · ${p.validity_days} дн` : ''}</span>
                  {promoBadges.map(b => <span key={b} style={{ ...S.badge, background: 'var(--accent-soft, var(--primary-soft))', color: 'var(--accent, var(--primary))' }}>{b}</span>)}
                </div>
                <div style={S.rowActions} onClick={e => e.stopPropagation()}>
                  {!p.is_system && <button style={S.editBtn} onClick={() => openEdit(p)}>✎</button>}
                  {!p.is_system && (
                    <button style={S.editBtn} onClick={() => doArchive(p)}>
                      {p.is_active ? 'В архив' : 'Восстановить'}
                    </button>
                  )}
                  {!p.is_system && (
                    <Tip id="settings.plan-delete">
                      <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить «${p.name}» навсегда?`, action: () => doDelete(p) })}>
                        Удалить
                      </button>
                    </Tip>
                  )}
                </div>
              </div>
              {compStr && <span style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>{compStr}</span>}
              {formatPlanRestriction(p) && <span style={{ fontSize: 11, color: 'var(--warning)', marginTop: 1 }}>{formatPlanRestriction(p)}</span>}
            </div>
          );
        })}
        {!visible.length && <div style={S.empty}>Нет записей</div>}
      </div>

      {viewPlan && (
        <PlanWindow
          mode="template"
          plan={viewPlan as TPlan}
          dtNameMap={dtNameMap}
          canEdit={!viewPlan.is_system}
          onEdit={() => { setViewPlan(null); openEdit(viewPlan); }}
          onClose={() => setViewPlan(null)}
        />
      )}

      {editPlan && (
        <Modal
          title={editPlan === 'new'
            ? (kind === 'abonement' ? 'Новый абонемент' : 'Новая услуга')
            : 'Редактировать'}
          onClose={() => { setEditPlan(null); setErr(''); }}
        >
          <form onSubmit={savePlan} style={{ maxHeight: '78vh', overflowY: 'auto', paddingRight: 4 }}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название *"><input style={S.inp} name="name" required defaultValue={editPlan === 'new' ? '' : (editPlan as Plan).name} /></Field>
            <Field label="Описание"><textarea style={{ ...S.inp, height: 56, resize: 'vertical' }} name="description" defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).description ?? '')} /></Field>
            <Field label="Цена (₸) *"><input style={S.inp} name="price" type="number" min="0" required defaultValue={editPlan === 'new' ? 0 : (editPlan as Plan).price} /></Field>
            <Field label="Срок действия (дней)"><input style={S.inp} name="validity_days" type="number" min="1" placeholder="не ограничен" defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).validity_days ?? '')} /></Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Доп. срок (дней)"><input style={S.inp} name="extra_days" type="number" min="0" defaultValue={editPlan === 'new' ? 0 : ((editPlan as Plan).extra_days ?? 0)} /></Field>
              <Field label="Заморозка (дней)"><input style={S.inp} name="freeze_days" type="number" min="0" defaultValue={editPlan === 'new' ? 0 : ((editPlan as Plan).freeze_days ?? 0)} /></Field>
              <Field label="Гостевых визитов"><input style={S.inp} name="guest_visits" type="number" min="0" defaultValue={editPlan === 'new' ? 0 : ((editPlan as Plan).guest_visits ?? 0)} /></Field>
              <Field label="Макс. отложенный старт (дн)"><input style={S.inp} name="max_deferred_start_days" type="number" min="0" defaultValue={editPlan === 'new' ? 0 : ((editPlan as Plan).max_deferred_start_days ?? 0)} /></Field>
            </div>
            <Field label="Автоактивация через (дней, пусто = по первому посещению)">
              <input style={S.inp} name="auto_activate_days" type="number" min="0" placeholder="пусто" defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).auto_activate_days ?? '')} />
            </Field>
            <div style={{ display: 'flex', gap: 16, marginBottom: 12, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                <input type="checkbox" name="is_promo" defaultChecked={editPlan === 'new' ? promoTab === 'promo' : (editPlan as Plan).is_promo} /> Акция
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                <input type="checkbox" name="is_free_booking" defaultChecked={editPlan !== 'new' && (editPlan as Plan).is_free_booking} /> Бесплатная — запись без кассы
              </label>
              {editPlan !== 'new' && allBranches.length <= 1 && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                  <input type="checkbox" name="is_active" defaultChecked={(editPlan as Plan).is_active} /> Активен
                </label>
              )}
            </div>
            <Field label="Порядок"><input style={S.inp} name="sort" type="number" defaultValue={editPlan === 'new' ? 0 : (editPlan as Plan).sort} /></Field>

            {/* Ограничения покупки (ТЗ 239) */}
            <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8 }}>Ограничения покупки</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                <Tip id="plans.max_per_client">
                  <Field label="Раз на клиента (пусто = ∞)">
                    <input style={S.inp} name="max_per_client" type="number" min="1" placeholder="без ограничений"
                      defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).max_per_client ?? '')} />
                  </Field>
                </Tip>
                <Field label="Всего можно продать (пусто = ∞)">
                  <input style={S.inp} name="max_total" type="number" min="1" placeholder="без ограничений"
                    defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).max_total ?? '')} />
                </Field>
              </div>
              <Tip id="plans.rebuy">
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: 6, cursor: 'pointer' }}>
                  <input type="checkbox" name="rebuy_after_refund"
                    defaultChecked={editPlan === 'new' ? true : ((editPlan as Plan).rebuy_after_refund !== false)} />
                  После возврата можно купить снова
                </label>
              </Tip>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 8 }}>Снято: возвращённая покупка тоже считается</div>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 8 }}>
                <Tip id="plans.only_new">
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" name="only_new"
                      defaultChecked={editPlan !== 'new' && Boolean((editPlan as Plan).only_new)} />
                    Только для новых
                  </label>
                </Tip>
                <Tip id="plans.only_returning">
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" name="only_returning"
                      defaultChecked={editPlan !== 'new' && Boolean((editPlan as Plan).only_returning)} />
                    Только для вернувшихся
                  </label>
                </Tip>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Field label="Продаётся с"><input style={S.inp} name="sale_from" type="date"
                  defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).sale_from ?? '')} /></Field>
                <Field label="Продаётся по"><input style={S.inp} name="sale_to" type="date"
                  defaultValue={editPlan === 'new' ? '' : ((editPlan as Plan).sale_to ?? '')} /></Field>
              </div>
            </div>

            {/* Состав */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <label style={{ ...S.label, margin: 0 }}>Состав{kind === 'abonement' ? ' *' : ''}</label>
                <button type="button" style={{ ...S.addBtn, fontSize: 12, padding: '3px 10px' }} onClick={addItem}>+ Аппарат</button>
              </div>

              {/* Cross pool block */}
              {crossIdxs.length > 0 && (
                <div style={{ background: 'var(--primary-soft)', border: '1px solid var(--primary)', borderRadius: 8, padding: 8, marginBottom: 8 }}>
                  <div style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 700, marginBottom: 6 }}>Cross-пул</div>
                  {crossIdxs.map(i => (
                    <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                      <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, whiteSpace: 'nowrap', cursor: 'pointer' }}>
                        <input type="checkbox" checked onChange={() => toggleCross(i)} /> Cross
                      </label>
                      <select style={{ ...S.inp, flex: 1, minWidth: 0, padding: '7px 8px' }} value={localItems[i].device_type_code}
                        onChange={e => updateItem(i, 'device_type_code', e.target.value)}>
                        {types.map(t => <option key={t.code} value={t.code}>{t.name}</option>)}
                      </select>
                      <button type="button" style={S.delBtn} onClick={() => removeItem(i)}>✕</button>
                    </div>
                  ))}
                  {crossIdxs.length >= 2 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 600, whiteSpace: 'nowrap' }}>Сеансов в пуле:</span>
                      <input style={{ ...S.inp, width: 80, padding: '5px 8px' }} type="number" min={1} value={crossSessions}
                        onChange={e => setCrossSessions(Number(e.target.value))} />
                      <select style={{ ...S.inp, width: 'auto', padding: '5px 8px' }} value={crossPhase} onChange={e => setCrossPhase(e.target.value)}>
                        <option value="">— фаза —</option>
                        <option value="active">Активная</option>
                        <option value="finishing">Завершающая</option>
                      </select>
                    </div>
                  )}
                  {crossIdxs.length === 1 && (
                    <div style={{ color: 'var(--warning)', fontSize: 12, marginTop: 4 }}>В пуле Cross минимум 2 аппарата</div>
                  )}
                </div>
              )}

              {/* Regular items */}
              {regularIdxs.map(i => (
                <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                  <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, whiteSpace: 'nowrap', cursor: 'pointer' }}>
                    <input type="checkbox" checked={false} onChange={() => toggleCross(i)} /> Cross
                  </label>
                  <select style={{ ...S.inp, flex: 1, minWidth: 0, padding: '7px 8px' }} value={localItems[i].device_type_code}
                    onChange={e => updateItem(i, 'device_type_code', e.target.value)}>
                    {types.map(t => <option key={t.code} value={t.code}>{t.name}</option>)}
                  </select>
                  {localItems[i].is_unlimited
                    ? <Tip id="settings.plan.unlimited_phase">
                        <select style={{ ...S.inp, width: 'auto', padding: '7px 8px' }} value={localItems[i].phase}
                          onChange={e => updateItem(i, 'phase', e.target.value)}>
                          <option value="">— фаза —</option>
                          <option value="active">Активная</option>
                          <option value="finishing">Завершающая</option>
                        </select>
                      </Tip>
                    : <select style={{ ...S.inp, width: 'auto', padding: '7px 8px' }} value={localItems[i].phase}
                        onChange={e => updateItem(i, 'phase', e.target.value)}>
                        <option value="">— фаза —</option>
                        <option value="active">Активная</option>
                        <option value="finishing">Завершающая</option>
                      </select>
                  }
                  {localItems[i].is_unlimited
                    ? <span style={{ fontSize: 11, color: 'var(--text-3)', padding: '0 8px', whiteSpace: 'nowrap' }}>безлимит</span>
                    : <input style={{ ...S.inp, width: 64, padding: '7px 8px', textAlign: 'center' }} type="number" min="1"
                        value={localItems[i].sessions} onChange={e => updateItem(i, 'sessions', Number(e.target.value))} />
                  }
                  <button type="button" style={S.delBtn} onClick={() => removeItem(i)}>✕</button>
                </div>
              ))}

              {localItems.length === 0 && (
                <div style={{ color: 'var(--text-3)', fontSize: 13 }}>
                  {kind === 'abonement' ? 'Добавьте хотя бы 1 аппарат' : 'Нет аппаратов (необязательно)'}
                </div>
              )}
            </div>

            {/* Филиалы */}
            {allBranches.length > 1 && (
              <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)' }}>
                    <Tip id="settings.plan.branches">Филиалы</Tip>
                  </div>
                  <button type="button" style={{ ...S.addBtn, fontSize: 11, padding: '3px 10px' }}
                    onClick={() => setBranchOverrides(prev => allBranches.map(br => {
                      const ex = prev.find(o => o.branch_id === br.id);
                      return ex ? { ...ex, is_active: true } : { branch_id: br.id, is_active: true, price: '' };
                    }))}>
                    Включить во все
                  </button>
                </div>
                {allBranches.map(br => {
                  const ov = branchOverrides.find(o => o.branch_id === br.id);
                  return (
                    <div key={br.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, flex: 1, minWidth: 140 }}>
                        <input type="checkbox" checked={ov?.is_active ?? false}
                          onChange={e => {
                            const checked = e.target.checked;
                            setBranchOverrides(prev => {
                              const has = prev.find(o => o.branch_id === br.id);
                              if (has) return prev.map(o => o.branch_id === br.id ? { ...o, is_active: checked } : o);
                              return [...prev, { branch_id: br.id, is_active: checked, price: '' }];
                            });
                          }} />
                        {br.name}
                      </label>
                      <input style={{ ...S.inp, width: 120, padding: '5px 8px', fontSize: 12 }}
                        type="number" min="0" placeholder="общая цена"
                        value={ov?.price ?? ''}
                        onChange={e => {
                          const v = e.target.value;
                          setBranchOverrides(prev => {
                            const has = prev.find(o => o.branch_id === br.id);
                            if (has) return prev.map(o => o.branch_id === br.id ? { ...o, price: v } : o);
                            return [...prev, { branch_id: br.id, is_active: false, price: v }];
                          });
                        }} />
                    </div>
                  );
                })}
              </div>
            )}

            {/* Когда действует */}
            <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Когда действует</div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 8 }}>Ограничение копируется в абонемент при продаже. Изменение шаблона не меняет уже проданные абонементы.</div>
              {/* Presets */}
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
                {[
                  { label: 'Весь день',  wd: [1,2,3,4,5,6,7], tf: '', tt: '' },
                  { label: 'Дневной',    wd: [1,2,3,4,5],     tf: '08:00', tt: '17:00' },
                  { label: 'Вечерний',   wd: [1,2,3,4,5],     tf: '17:00', tt: '22:00' },
                  { label: 'Выходные',   wd: [6,7],           tf: '', tt: '' },
                ].map(p => (
                  <button type="button" key={p.label}
                    style={{ ...S.addBtn, fontSize: 11, padding: '3px 10px', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}
                    onClick={() => { setWeekdays(new Set(p.wd)); setTimeFrom(p.tf); setTimeTo(p.tt); }}>
                    {p.label}
                  </button>
                ))}
              </div>
              {/* Day toggles */}
              <div style={{ display: 'flex', gap: 4, marginBottom: 8, flexWrap: 'wrap' }}>
                {([['пн',1],['вт',2],['ср',3],['чт',4],['пт',5],['сб',6],['вс',7]] as [string,number][]).map(([lbl, d]) => (
                  <button type="button" key={d}
                    style={{ padding: '4px 8px', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid var(--border)', minWidth: 32,
                      background: weekdays.has(d) ? 'var(--primary)' : 'var(--surface)', color: weekdays.has(d) ? '#fff' : 'var(--text)' }}
                    onClick={() => setWeekdays(prev => { const s = new Set(prev); s.has(d) ? s.delete(d) : s.add(d); return s; })}>
                    {lbl}
                  </button>
                ))}
              </div>
              {/* Time range */}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--text-2)' }}>с</span>
                <input type="time" step={600} style={{ ...S.inp, width: 110 }} value={timeFrom} onChange={e => setTimeFrom(e.target.value)} />
                <span style={{ fontSize: 12, color: 'var(--text-2)' }}>до</span>
                <Tip id="plans.time_to">
                  <input type="time" step={600} style={{ ...S.inp, width: 110 }} value={timeTo} onChange={e => setTimeTo(e.target.value)} />
                </Tip>
                {timeTo && <span style={{ fontSize: 11, color: 'var(--text-2)' }}>Последняя запись в {timeTo}</span>}
              </div>
              {editPlan !== 'new' && (
                <Tip id="settings.plans.apply_to_sold">
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" checked={applyToSold} onChange={e => setApplyToSold(e.target.checked)} />
                    Применить к проданным абонементам
                  </label>
                </Tip>
              )}
            </div>

            {err && <div style={{ ...S.errBox, marginBottom: 8 }}>{err}</div>}
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditPlan(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}

      {confirm && <ConfirmModal message={confirm.message} confirmLabel={confirm.label} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Suppliers ──────────────────────────────────────────────────────────────────

function SuppliersSection() {
  const [rows, setRows] = useState<Supplier[]>([]);
  const [edit, setEdit] = useState<Supplier | null | 'new'>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr]   = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const d = await fetch('/kviz/api/crm/suppliers', { credentials: 'include' }).then(r => r.json());
    setRows(Array.isArray(d) ? d : []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = { name: fd.get('name'), phone: fd.get('phone') || null, link: fd.get('link') || null, notes: fd.get('notes') || null };
    const { ok, data } = await api(edit === 'new' ? 'POST' : 'PATCH',
      edit === 'new' ? '/kviz/api/crm/suppliers' : `/kviz/api/crm/suppliers/${(edit as Supplier).id}`, body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEdit(null); load();
  }

  async function doDelete(id: string, name: string) {
    const { ok, data } = await api('DELETE', `/kviz/api/crm/suppliers/${id}`);
    if (!ok) toast.error(data.error || 'Ошибка'); else load();
    setConfirm(null);
  }

  const visible = showArchived ? rows : rows.filter(r => r.is_active);

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Поставщики</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => setEdit('new')}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visible.map(r => (
          <div key={r.id} style={{ ...S.row, opacity: r.is_active ? 1 : 0.6 }}>
            <div>
              <span style={{ fontWeight: 600 }}>{r.name}</span>
              {!r.is_active && <span style={S.badge}>архив</span>}
              {r.phone && <span style={S.meta}>{r.phone}</span>}
              {r.link && (
                <span style={S.meta}>
                  <a href={r.link} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)' }}>{r.link.length > 40 ? r.link.slice(0, 40) + '…' : r.link}</a>
                </span>
              )}
            </div>
            <div style={S.rowActions}>
              <button style={S.editBtn} onClick={() => setEdit(r)}>✎</button>
              <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/suppliers/${r.id}`, { is_active: !r.is_active }).then(load)}>
                {r.is_active ? 'В архив' : 'Восстановить'}
              </button>
              <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить поставщика «${r.name}» навсегда?`, action: () => doDelete(r.id, r.name) })}>Удалить</button>
            </div>
          </div>
        ))}
        {!visible.length && <div style={S.empty}>Поставщики не добавлены</div>}
      </div>
      {edit && (
        <Modal title={edit === 'new' ? 'Новый поставщик' : 'Редактировать'} onClose={() => { setEdit(null); setErr(''); }}>
          <form onSubmit={save}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название *"><input style={S.inp} name="name" required defaultValue={edit === 'new' ? '' : (edit as Supplier).name} /></Field>
            <Field label="Телефон"><input style={S.inp} name="phone" defaultValue={edit === 'new' ? '' : ((edit as Supplier).phone ?? '')} /></Field>
            <Field label="Ссылка (сайт / Instagram / WhatsApp)"><input style={S.inp} name="link" placeholder="https://…" defaultValue={edit === 'new' ? '' : ((edit as Supplier).link ?? '')} /></Field>
            <Field label="Заметки"><textarea style={{ ...S.inp, height: 56, resize: 'vertical' }} name="notes" defaultValue={edit === 'new' ? '' : ((edit as Supplier).notes ?? '')} /></Field>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEdit(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}
      {confirm && <ConfirmModal message={confirm.message} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Products & Stock ───────────────────────────────────────────────────────────

const UNITS = ['шт', 'уп', 'компл', 'г', 'кг', 'мл', 'л', 'м'] as const;

function warehouseLabel(w: Warehouse, shortCode: string): string {
  const prefix = shortCode ? `${shortCode}_` : '';
  return `${prefix}${w.code} · ${w.name}`;
}

function ProductsSection() {
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [shortCode, setShortCode] = useState('');
  const [editProd, setEditProd] = useState<Product | null | 'new'>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch('/kviz/api/crm/products', { credentials: 'include' }).then(d => d.json()) as { products?: Product[]; warehouses?: Warehouse[]; short_code?: string } | Product[];
    if (Array.isArray(r)) {
      setProducts(r); // backward compat
    } else {
      setProducts(r.products ?? []);
      setWarehouses(r.warehouses ?? []);
      setShortCode(r.short_code ?? '');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function saveProd(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      name: fd.get('name'),
      barcode: fd.get('barcode') || null,
      nomenclature: fd.get('nomenclature') || null,
      unit: fd.get('unit') || 'шт',
    };
    if (editProd !== 'new') {
      body.is_active = fd.get('is_active') === 'on';
      const p = editProd as Product;
      if (!p.prices_locked) {
        body.purchase_price = fd.get('purchase_price') ? Number(fd.get('purchase_price')) : null;
        body.retail_price = fd.get('retail_price') ? Number(fd.get('retail_price')) : null;
      }
    } else {
      body.purchase_price = fd.get('purchase_price') ? Number(fd.get('purchase_price')) : null;
      body.retail_price = fd.get('retail_price') ? Number(fd.get('retail_price')) : null;
    }
    const { ok, data } = await api(editProd === 'new' ? 'POST' : 'PATCH',
      editProd === 'new' ? '/kviz/api/crm/products' : `/kviz/api/crm/products/${(editProd as Product).id}`, body);
    setLoading(false);
    if (!ok) { setErr((data as { error?: string }).error || 'Ошибка'); return; }
    setEditProd(null); load();
  }

  const visible = showArchived ? products : products.filter(p => p.is_active);

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Товары</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => setEditProd('new')}>+ Товар</button>
        </div>
      </div>
      <div style={S.list}>
        {visible.map(p => (
          <div key={p.id} style={{ ...S.row, opacity: p.is_active ? 1 : 0.6, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <span style={{ fontWeight: 600 }}>{p.name}</span>
                {!p.is_active && <span style={S.badge}>архив</span>}
                {p.nomenclature && <span style={S.meta}> · {p.nomenclature}</span>}
                {p.retail_price != null && <span style={S.meta}> · {fmtPrice(p.retail_price)}</span>}
              </div>
              <div style={S.rowActions}>
                <button style={S.editBtn} onClick={() => setEditProd(p)}>✎</button>
                <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/products/${p.id}`, { is_active: !p.is_active }).then(load)}>
                  {p.is_active ? 'В архив' : 'Восстановить'}
                </button>
                <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить товар «${p.name}» навсегда?`, action: () => api('DELETE', `/kviz/api/crm/products/${p.id}`).then(r => { if (!r.ok) toast.error((r.data as { error?: string }).error || 'Ошибка'); else load(); setConfirm(null); }) })}>Удалить</button>
              </div>
            </div>
            {warehouses.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {warehouses.map(w => (
                  <span key={w.id} style={{ fontSize: 11, color: 'var(--text-2)', background: 'var(--border)', borderRadius: 4, padding: '1px 6px' }}>
                    {warehouseLabel(w, shortCode)}: {p.stock_by_wh?.[w.code] ?? 0} {p.unit ?? 'шт'}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        {!visible.length && <div style={S.empty}>Товары не добавлены</div>}
      </div>

      {editProd && (
        <Modal title={editProd === 'new' ? 'Новый товар' : 'Редактировать'} onClose={() => { setEditProd(null); setErr(''); }}>
          <form onSubmit={saveProd}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название *"><input style={S.inp} name="name" required defaultValue={editProd === 'new' ? '' : (editProd as Product).name} /></Field>
            <Field label="Артикул / номенклатура"><input style={S.inp} name="nomenclature" defaultValue={editProd === 'new' ? '' : ((editProd as Product).nomenclature ?? '')} /></Field>
            <Field label="Штрих-код"><input style={S.inp} name="barcode" defaultValue={editProd === 'new' ? '' : ((editProd as Product).barcode ?? '')} /></Field>
            <Field label="Единица">
              <select style={S.inp} name="unit" defaultValue={editProd === 'new' ? 'шт' : ((editProd as Product).unit ?? 'шт')}>
                {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </Field>
            {(editProd === 'new' || !(editProd as Product).prices_locked) ? (<>
              <Field label="Закупочная цена (₸)"><input style={S.inp} name="purchase_price" type="number" min="0" step="0.01" defaultValue={editProd === 'new' ? '' : ((editProd as Product).purchase_price ?? '')} /></Field>
              <Field label="Розничная цена (₸)"><input style={S.inp} name="retail_price" type="number" min="0" step="0.01" defaultValue={editProd === 'new' ? '' : ((editProd as Product).retail_price ?? '')} /></Field>
            </>) : (
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12 }}>Цены менять только через переоценку</div>
            )}
            {editProd !== 'new' && (
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: 12 }}>
                <input type="checkbox" name="is_active" defaultChecked={(editProd as Product).is_active} /> Активен
              </label>
            )}
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditProd(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}
      {confirm && <ConfirmModal message={confirm.message} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Warehouses ─────────────────────────────────────────────────────────────────

type WhRow = { id: string; code?: string; kind: string; name: string; sort: number; label?: string; stock_qty?: number };
const WH_KIND_LABELS: Record<string, string> = {
  sale: 'Витрина (продажа)', stock: 'Запасы', writeoff: 'К списанию',
  balance: 'Баланс (техника)', repair: 'Ремонт', temp: 'Временный', other: 'Другое',
};

function WarehousesSection() {
  const { role } = useContext(PermContext);
  const isAdmin = role === 'admin';
  const [rows, setRows] = useState<WhRow[]>([]);
  const [edit, setEdit] = useState<Partial<WhRow> | null>(null);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  async function load() {
    const r = await api('GET', '/kviz/api/sklad/warehouses');
    if (r.ok && Array.isArray(r.data)) setRows(r.data);
    else if (!r.ok) toast.error((r.data as { error?: string }).error || 'Ошибка загрузки складов');
  }
  useEffect(() => { void load(); }, []);

  async function save() {
    setErr(''); setSaving(true);
    if (!edit) return;
    const isNew = !edit.id;
    const r = isNew
      ? await api('POST', '/kviz/api/sklad/warehouses', edit)
      : await api('PATCH', `/kviz/api/sklad/warehouses/${edit.id}`, edit);
    setSaving(false);
    if (!r.ok) { setErr((r.data as { error?: string }).error || 'Ошибка'); return; }
    setEdit(null); void load();
  }

  async function del(id: string) {
    const ok = await showConfirm({ message: 'Удалить склад? Если есть история — он будет скрыт (мягкое удаление).', confirmText: 'Удалить' });
    if (!ok) return;
    const r = await api('DELETE', `/kviz/api/sklad/warehouses/${id}`);
    if (!r.ok) { toast.error((r.data as { error?: string }).error || 'Ошибка'); return; }
    void load();
  }

  return (
    <div style={{ padding: '20px 24px', maxWidth: 640 }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 16 }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>Склады</span>
        <button onClick={() => setEdit({ kind: 'stock', name: '', sort: (rows[rows.length - 1]?.sort ?? 0) + 10 })}
          style={{ marginLeft: 'auto', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '7px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>+ Добавить</button>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
            {isAdmin && <th style={{ padding: '8px 12px', textAlign: 'left', fontSize: 12, color: 'var(--text-2)' }}>Код</th>}
            <th style={{ padding: '8px 12px', textAlign: 'left', fontSize: 12, color: 'var(--text-2)' }}>Название</th>
            <th style={{ padding: '8px 12px', textAlign: 'left', fontSize: 12, color: 'var(--text-2)' }}>Назначение</th>
            <th style={{ padding: '8px 12px', textAlign: 'right', fontSize: 12, color: 'var(--text-2)' }}>Остаток, шт.</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map(w => (
            <tr key={w.id} style={{ borderBottom: '1px solid var(--border)' }}>
              {isAdmin && <td style={{ padding: '8px 12px' }}>{w.code ?? '—'}</td>}
              <td style={{ padding: '8px 12px', fontWeight: 600 }}>{w.name}</td>
              <td style={{ padding: '8px 12px', color: 'var(--text-2)' }}>{WH_KIND_LABELS[w.kind] ?? w.kind}</td>
              <td style={{ padding: '8px 12px', textAlign: 'right', color: 'var(--text-2)' }}>{w.stock_qty ?? 0}</td>
              <td style={{ padding: '8px 4px', textAlign: 'right' }}>
                <button onClick={() => setEdit({ ...w })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)', fontSize: 12, padding: '2px 8px' }}>Изм.</button>
                <button onClick={() => del(w.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--danger)', fontSize: 12, padding: '2px 8px' }}>Удал.</button>
              </td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={isAdmin ? 5 : 4} style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-2)' }}>Складов нет</td></tr>}
        </tbody>
      </table>

      {edit && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }} onClick={() => setEdit(null)}>
          <div style={{ background: 'var(--bg)', borderRadius: 16, padding: 24, width: 360, maxWidth: '95vw', boxShadow: '0 8px 32px rgba(0,0,0,.2)' }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>{edit.id ? 'Изменить склад' : 'Новый склад'}</div>
            {err && <div style={{ background: 'var(--danger-soft)', color: 'var(--status-bad-text)', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 12 }}>{err}</div>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600 }}>Название *
                <input value={edit.name ?? ''} onChange={e => setEdit(v => ({ ...v!, name: e.target.value }))}
                  style={{ display: 'block', marginTop: 4, border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', width: '100%', boxSizing: 'border-box' }} />
              </label>
              <label style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600 }}>Тип
                <select value={edit.kind ?? 'stock'} onChange={e => setEdit(v => ({ ...v!, kind: e.target.value }))}
                  style={{ display: 'block', marginTop: 4, border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', width: '100%' }}>
                  {Object.entries(WH_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              {isAdmin && (
                <label style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600 }}>Код (только для разработчика)
                  <input value={edit.code ?? ''} onChange={e => setEdit(v => ({ ...v!, code: e.target.value }))}
                    style={{ display: 'block', marginTop: 4, border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', width: '100%', boxSizing: 'border-box' }} />
                </label>
              )}
              <label style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600 }}>Порядок сортировки
                <input type="number" value={edit.sort ?? 0} onChange={e => setEdit(v => ({ ...v!, sort: Number(e.target.value) }))}
                  style={{ display: 'block', marginTop: 4, border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)', width: 90 }} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setEdit(null)} style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid var(--border)', background: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--text-2)' }}>Отмена</button>
              <button onClick={save} disabled={saving} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--primary)', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>{saving ? '…' : 'Сохранить'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Promo codes ────────────────────────────────────────────────────────────────

type TargetMode = 'all' | 'kinds' | 'selected' | 'except';
type ClientWho = 'all' | 'new' | 'returning';

function promoStatus(r: PromoCode): { label: string; color: string } {
  if (!r.is_active) return { label: 'Выключен', color: 'var(--text-3)' };
  const now = new Date().toISOString();
  if (r.starts_at && r.starts_at > now) return { label: 'Ещё не начался', color: 'var(--warning)' };
  if (r.expires_at && r.expires_at < now.slice(0, 10)) return { label: 'Закончился', color: 'var(--danger)' };
  if (r.max_uses != null && r.uses_count >= r.max_uses) return { label: 'Исчерпан', color: 'var(--danger)' };
  return { label: 'Действует', color: 'var(--success, #22c55e)' };
}

function PromoCodesSection() {
  const [rows, setRows]   = useState<PromoCode[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [edit, setEdit]   = useState<PromoCode | null | 'new'>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr]     = useState('');
  const [loading, setLoading] = useState(false);
  // Form state
  const [targetMode, setTargetMode] = useState<TargetMode>('all');
  const [selKinds, setSelKinds] = useState<Set<string>>(new Set(['abonement', 'service', 'product']));
  const [selTargets, setSelTargets] = useState<{ target_type: string; target_id: string }[]>([]);
  const [clientWho, setClientWho] = useState<ClientWho>('all');
  const [useStarts, setUseStarts] = useState(false);
  const [useExpires, setUseExpires] = useState(false);
  const [useWeekdays, setUseWeekdays] = useState(false);
  const [weekdays, setWeekdays] = useState<Set<number>>(new Set());
  const [useMaxUses, setUseMaxUses] = useState(false);
  const [useMaxPerClient, setUseMaxPerClient] = useState(false);
  const [useMinTotal, setUseMinTotal] = useState(false);
  const [useMaxDiscount, setUseMaxDiscount] = useState(false);
  const [allowPromoPlans, setAllowPromoPlans] = useState(false);

  const load = useCallback(async () => {
    const [d, p, pr] = await Promise.all([
      fetch('/kviz/api/crm/promo-codes', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/plans', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/products', { credentials: 'include' }).then(r => r.json()),
    ]);
    setRows(Array.isArray(d) ? d : []);
    setPlans(Array.isArray(p) ? p.filter((x: Plan) => x.is_active) : []);
    setProducts(Array.isArray(pr) ? (pr as any[]).filter((x: any) => x.is_active).map((x: any) => x) : (pr as any)?.products?.filter((x: any) => x.is_active) ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);

  function openEdit(r: PromoCode | 'new') {
    setErr('');
    if (r === 'new') {
      setTargetMode('all'); setSelKinds(new Set(['abonement', 'service', 'product']));
      setSelTargets([]); setClientWho('all');
      setUseStarts(false); setUseExpires(false); setUseWeekdays(false);
      setWeekdays(new Set()); setUseMaxUses(false); setUseMaxPerClient(false);
      setUseMinTotal(false); setUseMaxDiscount(false); setAllowPromoPlans(false);
    } else {
      const tm: TargetMode = !r.applies_to_all ? (r.targets_exclude ? 'except' : 'selected') : (r.item_kinds?.length ? 'kinds' : 'all');
      setTargetMode(tm);
      setSelKinds(r.item_kinds?.length ? new Set(r.item_kinds) : new Set(['abonement', 'service', 'product']));
      setSelTargets(r.targets ?? []);
      setClientWho(r.only_new && r.only_returning ? 'all' : r.only_new ? 'new' : r.only_returning ? 'returning' : 'all');
      setUseStarts(!!r.starts_at); setUseExpires(!!r.expires_at);
      setUseWeekdays(!!(r.weekdays?.length));
      setWeekdays(r.weekdays?.length ? new Set(r.weekdays) : new Set());
      setUseMaxUses(r.max_uses != null); setUseMaxPerClient(r.max_uses_per_client != null);
      setUseMinTotal(r.min_total != null); setUseMaxDiscount(r.max_discount != null);
      setAllowPromoPlans(r.allow_promo_plans);
    }
    setEdit(r);
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    if ((targetMode === 'selected' || targetMode === 'except') && selTargets.length === 0) {
      setErr('Выберите хотя бы одну позицию'); setLoading(false); return;
    }
    const body: Record<string, unknown> = {
      code: fd.get('code'), name: fd.get('name') || null,
      discount_type: fd.get('discount_type'),
      discount_value: Number(fd.get('discount_value') || 0),
      target_mode: targetMode,
      item_kinds: targetMode === 'kinds' ? [...selKinds] : null,
      targets: (targetMode === 'selected' || targetMode === 'except') ? selTargets : [],
      only_new: clientWho === 'new' || clientWho === 'all' && false,
      only_returning: clientWho === 'returning' || clientWho === 'all' && false,
      starts_at: useStarts ? (fd.get('starts_at') || null) : null,
      expires_at: useExpires ? (fd.get('expires_at') || null) : null,
      weekdays: useWeekdays && weekdays.size > 0 ? [...weekdays].sort((a,b)=>a-b) : null,
      max_uses: useMaxUses ? (fd.get('max_uses') || null) : null,
      max_uses_per_client: useMaxPerClient ? (fd.get('max_uses_per_client') || null) : null,
      min_total: useMinTotal ? (fd.get('min_total') || null) : null,
      max_discount: useMaxDiscount ? (fd.get('max_discount') || null) : null,
      allow_promo_plans: allowPromoPlans,
    };
    // Map clientWho
    body.only_new = clientWho === 'new';
    body.only_returning = clientWho === 'returning';
    if (edit !== 'new') body.is_active = fd.get('is_active') === 'on';
    const { ok, data } = await api(edit === 'new' ? 'POST' : 'PATCH',
      edit === 'new' ? '/kviz/api/crm/promo-codes' : `/kviz/api/crm/promo-codes/${(edit as PromoCode).id}`, body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEdit(null); load();
  }

  async function doDelete(id: string) {
    const { ok, data } = await api('DELETE', `/kviz/api/crm/promo-codes/${id}`);
    if (!ok) toast.error(data.error || 'Ошибка'); else load();
    setConfirm(null);
  }

  function toggleTarget(type: string, id: string) {
    const key = `${type}:${id}`;
    setSelTargets(prev => {
      const has = prev.some(t => t.target_type === type && t.target_id === id);
      return has ? prev.filter(t => !(t.target_type === type && t.target_id === id))
                 : [...prev, { target_type: type, target_id: id }];
    });
  }

  function promoSummary(): string {
    const parts: string[] = [];
    const dv = (edit && edit !== 'new') ? (edit as PromoCode).discount_value : 0;
    const dt = (edit && edit !== 'new') ? (edit as PromoCode).discount_type : 'percent';
    if (dv) parts.push(`Скидка ${dt === 'percent' ? dv + '%' : fmtPrice(dv)}`);
    if (targetMode === 'kinds') parts.push([...selKinds].map(k => k === 'abonement' ? 'абонементы' : k === 'service' ? 'услуги' : 'товары').join(', '));
    else if (targetMode === 'selected') parts.push(`${selTargets.length} позиций`);
    else if (targetMode === 'except') parts.push(`всё кроме ${selTargets.length} позиций`);
    if (clientWho === 'new') parts.push('только новым');
    else if (clientWho === 'returning') parts.push('только вернувшимся');
    if (useExpires && (edit && edit !== 'new' && (edit as PromoCode).expires_at)) parts.push(`до ${(edit as PromoCode).expires_at!.slice(0,10)}`);
    if (useMaxUses && edit !== 'new' && (edit as PromoCode).max_uses) parts.push(`${(edit as PromoCode).max_uses} раз`);
    return parts.join(', ');
  }

  const visible = showArchived ? rows : rows.filter(r => r.is_active);
  const tgStyle: React.CSSProperties = { padding: '4px 8px', borderRadius: 4, fontSize: 11, fontWeight: 600, cursor: 'pointer', border: '1px solid var(--border)', minWidth: 32, fontFamily: 'inherit' };

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Промокоды</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => openEdit('new')}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visible.map(r => {
          const st = promoStatus(r);
          return (
            <div key={r.id} style={{ ...S.row, opacity: r.is_active ? 1 : 0.6, flexDirection: 'column', alignItems: 'flex-start' }}>
              <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <span style={{ fontWeight: 700, letterSpacing: 1 }}>{r.code}</span>
                  {r.name && <span style={{ ...S.meta, fontWeight: 400 }}> — {r.name}</span>}
                  <span style={{ ...S.badge, color: st.color, background: 'transparent', border: `1px solid ${st.color}` }}>{st.label}</span>
                  <span style={S.meta}>
                    {r.discount_type === 'percent' ? `${r.discount_value}%` : fmtPrice(r.discount_value)}
                    {r.max_uses != null ? ` · ${r.uses_count}/${r.max_uses}` : (r.uses_count > 0 ? ` · ${r.uses_count} раз` : '')}
                    {r.expires_at ? ` · до ${r.expires_at.slice(0, 10)}` : ''}
                  </span>
                </div>
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={() => openEdit(r)}>✎</button>
                  <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/promo-codes/${r.id}`, { is_active: !r.is_active }).then(load)}>
                    {r.is_active ? 'В архив' : 'Восстановить'}
                  </button>
                  <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить «${r.code}» навсегда?`, action: () => doDelete(r.id) })}>Удалить</button>
                </div>
              </div>
            </div>
          );
        })}
        {!visible.length && <div style={S.empty}>Промокоды не добавлены</div>}
      </div>

      {edit && (
        <Modal title={edit === 'new' ? 'Новый промокод' : 'Редактировать'} onClose={() => { setEdit(null); setErr(''); }}>
          <form onSubmit={save} style={{ maxHeight: '80vh', overflowY: 'auto', paddingRight: 4 }}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Код *">
              <div style={{ display: 'flex', gap: 6 }}>
                <input style={{ ...S.inp, flex: 1 }} name="code" required placeholder="PROMO2025"
                  defaultValue={edit === 'new' ? '' : (edit as PromoCode).code}
                  readOnly={edit !== 'new'} />
                {edit === 'new' && (
                  <button type="button" style={{ ...S.addBtn, whiteSpace: 'nowrap' }}
                    onClick={() => {
                      const inp = document.querySelector<HTMLInputElement>('input[name="code"]');
                      if (inp) inp.value = Math.random().toString(36).slice(2, 8).toUpperCase();
                    }}>Сгенерировать</button>
                )}
              </div>
            </Field>
            <Field label="Название (необязательно)">
              <input style={S.inp} name="name" placeholder="Летняя акция"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).name ?? '')} />
            </Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Тип скидки">
                <select style={S.inp} name="discount_type" defaultValue={edit === 'new' ? 'percent' : (edit as PromoCode).discount_type}>
                  <option value="percent">Процент (%)</option>
                  <option value="fixed">Фиксированная (₸)</option>
                </select>
              </Field>
              <Field label="Размер скидки *">
                <input style={S.inp} name="discount_value" type="number" min="0" required
                  defaultValue={edit === 'new' ? '' : (edit as PromoCode).discount_value} />
              </Field>
            </div>

            {/* На что действует */}
            <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>
                <Tip id="promo.targets">На что действует</Tip>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {(['all', 'kinds', 'selected', 'except'] as TargetMode[]).map(m => (
                  <button key={m} type="button" style={{ ...tgStyle, background: targetMode === m ? 'var(--primary)' : 'var(--surface)', color: targetMode === m ? '#fff' : 'var(--text)' }}
                    onClick={() => setTargetMode(m)}>
                    {m === 'all' ? 'Всё' : m === 'kinds' ? 'Виды' : m === 'selected' ? 'Выбранные' : 'Всё кроме'}
                  </button>
                ))}
              </div>
              {targetMode === 'kinds' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {[['abonement', 'Абонементы'], ['service', 'Услуги'], ['product', 'Товары']].map(([k, lbl]) => (
                    <label key={k} style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                      <input type="checkbox" checked={selKinds.has(k)}
                        onChange={e => setSelKinds(prev => { const s = new Set(prev); e.target.checked ? s.add(k) : s.delete(k); return s; })} />
                      {lbl}
                    </label>
                  ))}
                </div>
              )}
              {(targetMode === 'selected' || targetMode === 'except') && (
                <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, padding: 6 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)', marginBottom: 4 }}>Абонементы и услуги</div>
                  {plans.map(p => {
                    const checked = selTargets.some(t => t.target_id === p.id);
                    return (
                      <label key={p.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, cursor: 'pointer', marginBottom: 3 }}>
                        <input type="checkbox" checked={checked} onChange={() => toggleTarget('plan', p.id)} />
                        {p.name}
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{fmtPrice(p.price)}</span>
                      </label>
                    );
                  })}
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)', marginTop: 6, marginBottom: 4 }}>Товары</div>
                  {products.map(p => {
                    const checked = selTargets.some(t => t.target_id === p.id);
                    return (
                      <label key={p.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, cursor: 'pointer', marginBottom: 3 }}>
                        <input type="checkbox" checked={checked} onChange={() => toggleTarget('product', p.id)} />
                        {p.name}
                      </label>
                    );
                  })}
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <button type="button" style={{ ...S.addBtn, fontSize: 11 }} onClick={() => setSelTargets([...plans.map(p => ({ target_type: 'plan', target_id: p.id })), ...products.map(p => ({ target_type: 'product', target_id: p.id }))])}>Выбрать все</button>
                    <button type="button" style={{ ...S.cancelBtn, fontSize: 11 }} onClick={() => setSelTargets([])}>Снять все</button>
                  </div>
                </div>
              )}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginTop: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={allowPromoPlans} onChange={e => setAllowPromoPlans(e.target.checked)} />
                Действует и на акции
              </label>
            </div>

            {/* Кому */}
            <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Кому</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(['all', 'new', 'returning'] as ClientWho[]).map(w => (
                  <button key={w} type="button" style={{ ...tgStyle, background: clientWho === w ? 'var(--primary)' : 'var(--surface)', color: clientWho === w ? '#fff' : 'var(--text)' }}
                    onClick={() => setClientWho(w)}>
                    {w === 'all' ? 'Всем' : w === 'new' ? 'Только новым' : 'Только вернувшимся'}
                  </button>
                ))}
              </div>
            </div>

            {/* Когда / Где */}
            <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8 }}>Когда</div>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: useStarts ? 6 : 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={useStarts} onChange={e => setUseStarts(e.target.checked)} /> С даты
              </label>
              {useStarts && <input style={{ ...S.inp, marginBottom: 10 }} name="starts_at" type="date"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).starts_at?.slice(0,10) ?? '')} />}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: useExpires ? 6 : 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={useExpires} onChange={e => setUseExpires(e.target.checked)} /> По дату
              </label>
              {useExpires && <input style={{ ...S.inp, marginBottom: 10 }} name="expires_at" type="date"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).expires_at?.slice(0,10) ?? '')} />}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={useWeekdays} onChange={e => setUseWeekdays(e.target.checked)} /> Дни недели
              </label>
              {useWeekdays && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {([['пн',1],['вт',2],['ср',3],['чт',4],['пт',5],['сб',6],['вс',7]] as [string,number][]).map(([lbl,d]) => (
                    <button key={d} type="button" style={{ ...tgStyle, background: weekdays.has(d) ? 'var(--primary)' : 'var(--surface)', color: weekdays.has(d) ? '#fff' : 'var(--text)' }}
                      onClick={() => setWeekdays(prev => { const s = new Set(prev); s.has(d) ? s.delete(d) : s.add(d); return s; })}>
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Сколько */}
            <div style={{ marginBottom: 12, background: 'var(--surface-2)', padding: 10, borderRadius: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8 }}>Сколько</div>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: useMaxUses ? 6 : 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={useMaxUses} onChange={e => setUseMaxUses(e.target.checked)} /> Всего использований
              </label>
              {useMaxUses && <input style={{ ...S.inp, marginBottom: 10 }} name="max_uses" type="number" min="1"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).max_uses ?? '')} />}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: useMaxPerClient ? 6 : 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={useMaxPerClient} onChange={e => setUseMaxPerClient(e.target.checked)} /> На одного клиента
              </label>
              {useMaxPerClient && <input style={{ ...S.inp, marginBottom: 10 }} name="max_uses_per_client" type="number" min="1"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).max_uses_per_client ?? '')} />}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: useMinTotal ? 6 : 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={useMinTotal} onChange={e => setUseMinTotal(e.target.checked)} /> Сумма корзины от (₸)
              </label>
              {useMinTotal && <input style={{ ...S.inp, marginBottom: 10 }} name="min_total" type="number" min="1"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).min_total ?? '')} />}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: useMaxDiscount ? 6 : 0, cursor: 'pointer' }}>
                <input type="checkbox" checked={useMaxDiscount} onChange={e => setUseMaxDiscount(e.target.checked)} /> Скидка не больше (₸)
              </label>
              {useMaxDiscount && <input style={{ ...S.inp }} name="max_discount" type="number" min="1"
                defaultValue={edit === 'new' ? '' : ((edit as PromoCode).max_discount ?? '')} />}
            </div>

            {edit !== 'new' && (
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: 12, cursor: 'pointer' }}>
                <input type="checkbox" name="is_active" defaultChecked={(edit as PromoCode).is_active} /> Активен
              </label>
            )}

            <Tip id="promo.summary">
              {promoSummary() && <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12, padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 6 }}>
                {promoSummary()}
              </div>}
            </Tip>

            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEdit(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}
      {confirm && <ConfirmModal message={confirm.message} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Payment methods ────────────────────────────────────────────────────────────

function PaymentMethodsSection() {
  const [rows, setRows] = useState<PaymentMethod[]>([]);
  const [edit, setEdit] = useState<PaymentMethod | null | 'new'>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr]   = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const d = await fetch('/kviz/api/crm/payment-methods', { credentials: 'include' }).then(r => r.json());
    setRows(Array.isArray(d) ? d : []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const isSystem = edit !== 'new' && (edit as PaymentMethod).is_system;
    const body: Record<string, unknown> = isSystem
      ? { is_active: fd.get('is_active') === 'on' }
      : { name: fd.get('name'), kind: fd.get('kind'), sort: Number(fd.get('sort') || 0), is_active: fd.get('is_active') === 'on' };
    const url = edit === 'new' ? '/kviz/api/crm/payment-methods' : `/kviz/api/crm/payment-methods/${(edit as PaymentMethod).id}`;
    const { ok, data } = await api(edit === 'new' ? 'POST' : 'PATCH', url, body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEdit(null); load();
  }

  async function doDelete(id: string, name: string) {
    const { ok, data } = await api('DELETE', `/kviz/api/crm/payment-methods/${id}`);
    if (!ok) toast.error(data.error || 'Ошибка'); else load();
    setConfirm(null);
  }

  const visible = showArchived ? rows : rows.filter(r => r.is_active || r.is_system);

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Виды оплаты</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => setEdit('new')}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visible.map(r => (
          <div key={r.id} style={{ ...S.row, opacity: r.is_active ? 1 : 0.6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600 }}>{r.name}</span>
              {r.is_system && <span style={{ ...S.badge, background: 'var(--info-soft)', color: 'var(--info)' }}>системный</span>}
              {!r.is_active && !r.is_system && <span style={S.badge}>архив</span>}
              <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 5, background: 'var(--surface-2)', color: 'var(--text-2)', fontWeight: 600 }}>
                {PM_KIND_LABELS[r.kind] ?? r.kind}
              </span>
            </div>
            <div style={S.rowActions}>
              <button style={S.editBtn} onClick={() => setEdit(r)}>✎</button>
              {!r.is_system && (
                <>
                  <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/payment-methods/${r.id}`, { is_active: !r.is_active }).then(load)}>
                    {r.is_active ? 'В архив' : 'Восстановить'}
                  </button>
                  <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить вид оплаты «${r.name}» навсегда?`, action: () => doDelete(r.id, r.name) })}>Удалить</button>
                </>
              )}
            </div>
          </div>
        ))}
        {!visible.length && <div style={S.empty}>Нет записей</div>}
      </div>
      {edit && (
        <Modal title={edit === 'new' ? 'Новый вид оплаты' : 'Редактировать'} onClose={() => { setEdit(null); setErr(''); }}>
          <form onSubmit={save}>
            {err && <div style={S.errBox}>{err}</div>}
            {/* system entries: only toggle active */}
            {edit !== 'new' && (edit as PaymentMethod).is_system ? (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>Системный вид оплаты — можно только включить или отключить.</div>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: 16 }}>
                  <input type="checkbox" name="is_active" defaultChecked={(edit as PaymentMethod).is_active} /> Активен
                </label>
              </>
            ) : (
              <>
                <Field label="Название *"><input style={S.inp} name="name" required defaultValue={edit === 'new' ? '' : (edit as PaymentMethod).name} /></Field>
                <Field label="Тип">
                  <select style={S.inp} name="kind" defaultValue={edit === 'new' ? 'cashless' : (edit as PaymentMethod).kind}>
                    <option value="cash">Наличные</option>
                    <option value="cashless">Безналичные</option>
                  </select>
                </Field>
                <Field label="Порядок"><input style={S.inp} name="sort" type="number" defaultValue={edit === 'new' ? 0 : (edit as PaymentMethod).sort} /></Field>
                {edit !== 'new' && (
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginBottom: 12 }}>
                    <input type="checkbox" name="is_active" defaultChecked={(edit as PaymentMethod).is_active} /> Активен
                  </label>
                )}
              </>
            )}
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEdit(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}
      {confirm && <ConfirmModal message={confirm.message} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Ad sources ─────────────────────────────────────────────────────────────────

function AdSourcesSection() {
  const [rows, setRows] = useState<AdSource[]>([]);
  const [edit, setEdit] = useState<AdSource | null | 'new'>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => void } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr]   = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const d = await fetch('/kviz/api/crm/ad-sources', { credentials: 'include' }).then(r => r.json());
    setRows(Array.isArray(d) ? d : []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { name: fd.get('name'), requires_referrer: fd.get('requires_referrer') === 'on', sort: Number(fd.get('sort') || 0) };
    if (edit !== 'new') body.is_active = fd.get('is_active') === 'on';
    const { ok, data } = await api(edit === 'new' ? 'POST' : 'PATCH',
      edit === 'new' ? '/kviz/api/crm/ad-sources' : `/kviz/api/crm/ad-sources/${(edit as AdSource).id}`, body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEdit(null); load();
  }

  async function doDelete(id: string) {
    const { ok, data } = await api('DELETE', `/kviz/api/crm/ad-sources/${id}`);
    if (!ok) toast.error(data.error || 'Ошибка'); else load();
    setConfirm(null);
  }

  const visible = showArchived ? rows : rows.filter(r => r.is_active);

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Рекламные источники</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => setEdit('new')}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visible.map(r => (
          <div key={r.id} style={{ ...S.row, opacity: r.is_active ? 1 : 0.6 }}>
            <div>
              <span style={{ fontWeight: 600 }}>{r.name}</span>
              {!r.is_active && <span style={S.badge}>архив</span>}
              {r.requires_referrer && <span style={{ ...S.badge, background: 'var(--warning-soft)', color: 'var(--warning)' }}>с реферером</span>}
            </div>
            <div style={S.rowActions}>
              <button style={S.editBtn} onClick={() => setEdit(r)}>✎</button>
              <button style={S.editBtn} onClick={() => api('PATCH', `/kviz/api/crm/ad-sources/${r.id}`, { is_active: !r.is_active }).then(load)}>
                {r.is_active ? 'В архив' : 'Восстановить'}
              </button>
              <button style={S.delBtn} onClick={() => setConfirm({ message: `Удалить источник «${r.name}» навсегда?`, action: () => doDelete(r.id) })}>Удалить</button>
            </div>
          </div>
        ))}
        {!visible.length && <div style={S.empty}>Источники не добавлены</div>}
      </div>
      {edit && (
        <Modal title={edit === 'new' ? 'Новый источник' : 'Редактировать'} onClose={() => { setEdit(null); setErr(''); }}>
          <form onSubmit={save}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название *"><input style={S.inp} name="name" required defaultValue={edit === 'new' ? '' : (edit as AdSource).name} /></Field>
            <Field label="Порядок"><input style={S.inp} name="sort" type="number" defaultValue={edit === 'new' ? 0 : (edit as AdSource).sort} /></Field>
            <div style={{ display: 'flex', gap: 16, marginBottom: 12 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                <input type="checkbox" name="requires_referrer" defaultChecked={edit !== 'new' && (edit as AdSource).requires_referrer} /> Требует реферера
              </label>
              {edit !== 'new' && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                  <input type="checkbox" name="is_active" defaultChecked={(edit as AdSource).is_active} /> Активен
                </label>
              )}
            </div>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEdit(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}
      {confirm && <ConfirmModal message={confirm.message} onConfirm={confirm.action} onClose={() => setConfirm(null)} />}
    </div>
  );
}

// ── Сервис (moved from Reports) ────────────────────────────────────────────────

async function safePost(url: string, body: unknown) {
  const r = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data: Record<string, unknown> = {};
  try { data = await r.json(); } catch { data = { error: `HTTP ${r.status}` }; }
  return { ok: r.ok, data };
}

interface IbPreview { total: number; new: number; duplicates: number; linked: number; unlinked: number; unlinked_ids: string[] }
interface IbImportResult { added: number; skipped: number; without_client: number }
interface IbTest { id: string; inbody_id: string; tested_at: string; phone: string | null; weight: number | null }

interface LinkStats { linked: number; no_crm_pair: number; disputed: Array<{ body_id: number; phone: string | null; crm_ids: string[] }> }
interface HiJob { status: string; kind?: string; total_clients?: number; processed?: number; plans_upserted?: number; sales_upserted?: number; refunds_upserted?: number; visits_upserted?: number; errors?: string[] }

function InBodySettingsSection() {
  type ParsedRows = ReturnType<typeof parseLookinBodyCSV>;
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows]         = useState<ParsedRows | null>(null);
  const [preview, setPreview]   = useState<IbPreview | null>(null);
  const [result, setResult]     = useState<IbImportResult | null>(null);
  const [recalc, setRecalc]     = useState<{ updated: number } | null>(null);
  const [unlinked, setUnlinked] = useState<IbTest[] | null>(null);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');

  // Link stats state
  const [linkStats, setLinkStats]   = useState<LinkStats | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError]   = useState('');
  const [linkResult, setLinkResult] = useState<{ linked_by_fb: number; linked_by_phone: number } | null>(null);

  // Backfill state
  const [backfillPreview, setBackfillPreview] = useState<{ total: number; by_phone: number; by_fitbase_id: number; new_records: number } | null>(null);
  const [backfillDone, setBackfillDone] = useState<{ processed: number } | null>(null);
  const [backfillLoading, setBackfillLoading] = useState(false);
  const [backfillError, setBackfillError] = useState('');

  // History import state
  const [hiJob, setHiJob]       = useState<HiJob | null>(null);
  const [hiError, setHiError]   = useState('');
  const hiTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (hiTimerRef.current) clearInterval(hiTimerRef.current); }, []);

  async function loadLinkStats() {
    setLinkLoading(true); setLinkError('');
    try {
      const r = await fetch('/kviz/api/crm/inbody-link-stats', { credentials: 'include' });
      if (!r.ok) { setLinkError('Ошибка загрузки'); return; }
      setLinkStats(await r.json());
    } catch (e) { setLinkError(String(e)); } finally { setLinkLoading(false); }
  }

  async function runLinkAuto() {
    setLinkLoading(true); setLinkError(''); setLinkResult(null);
    try {
      const r = await fetch('/kviz/api/crm/inbody-link-auto', { method: 'POST', credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { setLinkError(d.error || 'Ошибка'); return; }
      setLinkResult(d); await loadLinkStats();
    } catch (e) { setLinkError(String(e)); } finally { setLinkLoading(false); }
  }

  async function pollHiStatus() {
    try {
      const r = await fetch('/kviz/api/crm/fitbase-history-import/status', { credentials: 'include' });
      const d: HiJob = await r.json().catch(() => ({ status: 'error' }));
      setHiJob(d);
      if (d.status === 'done' || d.status === 'error') {
        if (hiTimerRef.current) clearInterval(hiTimerRef.current);
      }
    } catch {}
  }

  async function startHiImport(kind: 'full' | 'nightly') {
    setHiError('');
    try {
      const r = await fetch('/kviz/api/crm/fitbase-history-import', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok && r.status !== 409) { setHiError(d?.error || `Ошибка (${r.status})`); return; }
      hiTimerRef.current = setInterval(pollHiStatus, 2000);
      pollHiStatus();
    } catch { setHiError('Не удалось запустить импорт'); }
  }

  async function loadBackfillPreview() {
    setBackfillLoading(true); setBackfillError(''); setBackfillPreview(null); setBackfillDone(null);
    try {
      const r = await fetch('/kviz/api/crm/body-clients/backfill', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ execute: false }),
      }).then(x => x.json());
      if (r.error) { setBackfillError(r.error); return; }
      setBackfillPreview(r);
    } catch (e) { setBackfillError(String(e)); }
    finally { setBackfillLoading(false); }
  }

  async function runBackfill() {
    setBackfillLoading(true); setBackfillError('');
    try {
      const r = await fetch('/kviz/api/crm/body-clients/backfill', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ execute: true }),
      }).then(x => x.json());
      if (r.error) { setBackfillError(r.error); return; }
      setBackfillDone(r); setBackfillPreview(null);
    } catch (e) { setBackfillError(String(e)); }
    finally { setBackfillLoading(false); }
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    e.target.value = '';
    setLoading(true); setError(''); setPreview(null); setResult(null); setRows(null);
    try {
      const parsed = parseLookinBodyCSV(await file.text());
      if (!parsed.length) { setError('CSV не распарсился — 0 строк.'); setLoading(false); return; }
      setRows(parsed);
      const { ok, data } = await safePost('/kviz/api/inbody/csv-preview', { rows: parsed.map(r => ({ inbody_id: r.inbody_id, tested_at: r.tested_at, phone: r.phone })) });
      if (!ok) { setError(String(data.error || 'Ошибка')); return; }
      setPreview(data as unknown as IbPreview);
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  async function doImport() {
    if (!rows) return;
    setLoading(true); setError('');
    try {
      let added = 0, skipped = 0, without_client = 0;
      for (let i = 0; i < rows.length; i += 50) {
        const { ok, data } = await safePost('/kviz/api/inbody/csv-import', { rows: rows.slice(i, i + 50) });
        if (!ok) { setError(String(data.error || 'Ошибка')); return; }
        added += Number(data.added ?? 0); skipped += Number(data.skipped ?? 0); without_client += Number(data.without_client ?? 0);
      }
      setResult({ added, skipped, without_client });
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  async function doRecalculate() {
    setLoading(true); setError(''); setRecalc(null);
    try {
      const { ok, data } = await safePost('/kviz/api/inbody/recalculate', {});
      if (!ok) { setError(String(data.error || 'Ошибка')); return; }
      setRecalc({ updated: Number(data.updated ?? 0) });
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  async function loadUnlinked() {
    setLoading(true); setError('');
    try {
      const r = await fetch('/kviz/api/inbody/unlinked-tests', { credentials: 'include' });
      setUnlinked(r.ok ? await r.json() : []);
    } catch (e2) { setError(String(e2)); }
    finally { setLoading(false); }
  }

  const SS: Record<string, React.CSSProperties> = {
    block: { background: 'var(--surface)', borderRadius: 12, padding: '16px 20px', marginBottom: 16, boxShadow: '0 1px 4px rgba(0,0,0,0.06)' },
    title: { fontWeight: 700, fontSize: 15, marginBottom: 12, color: 'var(--text)' },
    btn: { padding: '10px 20px', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit', border: 'none', opacity: loading ? 0.7 : 1, width: '100%', marginBottom: 8 },
    tblKey: { padding: '4px 0', color: 'var(--text-2)', fontSize: 13 },
    tblVal: { padding: '4px 0', fontWeight: 700, fontSize: 13 },
  };

  return (
    <div style={{ ...S.section, maxWidth: 560 }}>
      {error && <div style={{ ...S.errBox, marginBottom: 16 }}>{error}</div>}
      <div style={SS.block}>
        <div style={SS.title}>Импорт InBody CSV</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>Загрузите <b>inbody270_data.csv</b> из LookinBody Web.</div>
        <button style={{ ...SS.btn, background: 'var(--primary)', color: 'var(--on-primary)' }} onClick={() => fileRef.current?.click()} disabled={loading}>
          {loading && !preview && !result ? 'Обработка…' : 'Выбрать файл CSV…'}
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={handleFile} />
        {preview && !result && (
          <div style={{ marginTop: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {[['Всего строк', preview.total, 'var(--text)'], ['Новых', preview.new, 'var(--success)'], ['Дублей', preview.duplicates, 'var(--text-3)'], ['С клиентом', preview.linked, 'var(--info)'], ['Без клиента', preview.unlinked, preview.unlinked > 0 ? 'var(--warning)' : 'var(--text-3)']].map(([label, val, color]) => (
                  <tr key={String(label)}><td style={SS.tblKey}>{label}</td><td style={{ ...SS.tblVal, color: String(color) }}>{val}</td></tr>
                ))}
              </tbody>
            </table>
            {preview.new > 0 && (
              <button style={{ ...SS.btn, background: 'var(--accent)', color: 'var(--on-primary)', marginTop: 12 }} onClick={doImport} disabled={loading}>
                {loading ? 'Импорт…' : `Импортировать ${preview.new} новых`}
              </button>
            )}
          </div>
        )}
        {result && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '12px 16px', marginTop: 12 }}>
            <div style={{ fontWeight: 700, color: 'var(--success)', marginBottom: 8 }}>✓ Импорт завершён</div>
            <table style={{ borderCollapse: 'collapse' }}>
              <tbody>
                {[['Добавлено', result.added, 'var(--success)'], ['Пропущено', result.skipped, 'var(--text-3)'], ['Без клиента', result.without_client, 'var(--warning)']].map(([l, v, c]) => (
                  <tr key={String(l)}><td style={SS.tblKey}>{l}</td><td style={{ ...SS.tblVal, color: String(c) }}>{v}</td></tr>
                ))}
              </tbody>
            </table>
            <button style={{ ...SS.btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', marginTop: 12 }} onClick={() => { setRows(null); setPreview(null); setResult(null); }}>Загрузить ещё</button>
          </div>
        )}
      </div>
      <div style={SS.block}>
        <div style={SS.title}>Пересчёт InBody</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>Пересчитывает числовые поля из raw CSV для всех тестов.</div>
        <button style={{ ...SS.btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' }} onClick={doRecalculate} disabled={loading}>Пересчитать InBody</button>
        {recalc && <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 8, padding: '8px 14px', fontSize: 14, color: 'var(--success)' }}>✓ Пересчитано: <b>{recalc.updated}</b></div>}
      </div>
      <div style={SS.block}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={SS.title}>InBody без клиента</div>
          <button style={{ padding: '6px 14px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }} onClick={loadUnlinked} disabled={loading}>{unlinked === null ? 'Загрузить' : '↺ Обновить'}</button>
        </div>
        {unlinked !== null && unlinked.length > 0 && unlinked.map(t => (
          <div key={t.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
            <span style={{ fontWeight: 600, color: 'var(--accent)' }}>{t.inbody_id}</span>
            <span style={{ color: 'var(--text-2)', marginLeft: 10 }}>{t.tested_at?.slice(0, 10)}</span>
            {t.phone && <span style={{ color: 'var(--text-2)', marginLeft: 10 }}>{t.phone}</span>}
          </div>
        ))}
        {unlinked !== null && !unlinked.length && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Все тесты привязаны</div>}
      </div>

      {/* ── Связь body_clients → crm_clients ──────────────────────────────── */}
      <div style={SS.block}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={SS.title}>Связь замеров с клиентами CRM</div>
          <button style={{ padding: '6px 14px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }} onClick={loadLinkStats} disabled={linkLoading}>{linkStats === null ? 'Загрузить' : '↺ Обновить'}</button>
        </div>
        {linkError && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{linkError}</div>}
        {linkResult && <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 8, padding: '8px 14px', fontSize: 13, marginBottom: 10 }}>✓ Привязано: по Fitbase ID <b>{linkResult.linked_by_fb}</b>, по телефону <b>{linkResult.linked_by_phone}</b></div>}
        {linkStats && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 12 }}>
              <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '10px 14px', textAlign: 'center' }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--primary)' }}>{linkStats.linked}</div>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Привязано</div>
              </div>
              <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '10px 14px', textAlign: 'center' }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--warning, #f59e0b)' }}>{linkStats.disputed.length}</div>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Спорных</div>
              </div>
              <div style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '10px 14px', textAlign: 'center' }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text-2)' }}>{linkStats.no_crm_pair}</div>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>Без пары CRM</div>
              </div>
            </div>
            {linkStats.disputed.length > 0 && (
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Спорные (несколько клиентов CRM на один телефон):</div>
                {linkStats.disputed.map(d => (
                  <div key={d.body_id} style={{ padding: '4px 0', fontSize: 12, color: 'var(--text-2)' }}>
                    body #{d.body_id} · {d.phone ?? '—'} → {d.crm_ids.length} клиента CRM
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <button style={{ ...SS.btn, background: 'var(--primary)', color: 'var(--on-primary)' }} onClick={runLinkAuto} disabled={linkLoading}>
          {linkLoading ? 'Привязываем…' : 'Автопривязка (по Fitbase ID + телефону)'}
        </button>
      </div>

      {/* ── Импорт истории из Fitbase ─────────────────────────────────────── */}
      <div style={SS.block}>
        <div style={SS.title}>Импорт истории из Fitbase</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>Загружает абонементы, продажи, возвраты и визиты всех клиентов CRM из Fitbase.</div>
        {hiError && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{hiError}</div>}
        {hiJob && hiJob.status === 'running' && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ background: 'var(--border)', borderRadius: 4, height: 6, overflow: 'hidden', marginBottom: 6 }}>
              <div style={{ background: 'var(--primary)', height: '100%', width: `${(hiJob.total_clients ?? 0) > 0 ? Math.round(((hiJob.processed ?? 0) / hiJob.total_clients!) * 100) : 0}%`, transition: 'width 0.5s' }} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
              {hiJob.processed ?? 0} / {hiJob.total_clients ?? 0} клиентов · планы {hiJob.plans_upserted ?? 0} · продажи {hiJob.sales_upserted ?? 0} · визиты {hiJob.visits_upserted ?? 0}
            </div>
          </div>
        )}
        {hiJob && hiJob.status === 'done' && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 8, padding: '8px 14px', fontSize: 13, marginBottom: 10 }}>
            ✓ Готово: {hiJob.processed ?? 0} клиентов · планы {hiJob.plans_upserted ?? 0} · продажи {hiJob.sales_upserted ?? 0} · возвраты {hiJob.refunds_upserted ?? 0} · визиты {hiJob.visits_upserted ?? 0}
            {(hiJob.errors?.length ?? 0) > 0 && <div style={{ color: 'var(--warning, #f59e0b)', marginTop: 4 }}>Ошибок: {hiJob.errors!.length}</div>}
          </div>
        )}
        {hiJob && hiJob.status === 'error' && (
          <div style={{ background: 'var(--danger-soft)', color: 'var(--danger)', borderRadius: 8, padding: '8px 14px', fontSize: 13, marginBottom: 10 }}>
            Ошибка: {hiJob.errors?.[0] ?? 'неизвестная'}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button style={{ ...SS.btn, background: 'var(--primary)', color: 'var(--on-primary)', flex: 1, minWidth: 160 }} onClick={() => startHiImport('full')} disabled={hiJob?.status === 'running'}>
            {hiJob?.status === 'running' ? 'Импорт идёт…' : 'Полный импорт'}
          </button>
          <button style={{ ...SS.btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', flex: 1, minWidth: 160 }} onClick={() => startHiImport('nightly')} disabled={hiJob?.status === 'running'}>
            Только активные
          </button>
        </div>
      </div>

      {/* ── Создать замеры для клиентов CRM ─────────────────────────────── */}
      <div style={SS.block}>
        <div style={SS.title}>Замеры для клиентов CRM</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
          Создаёт пары body_clients для клиентов CRM без замеров (по телефону, Fitbase ID или новые записи).
        </div>
        {backfillError && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{backfillError}</div>}
        {backfillDone && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 8, padding: '8px 14px', fontSize: 14, marginBottom: 12, color: 'var(--success)' }}>
            ✓ Обработано: <b>{backfillDone.processed}</b>
          </div>
        )}
        {backfillPreview && !backfillDone && (
          <div style={{ marginBottom: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
              <tbody>
                {([['По телефону', backfillPreview.by_phone], ['По Fitbase ID', backfillPreview.by_fitbase_id], ['Новых записей', backfillPreview.new_records], ['Итого', backfillPreview.total]] as [string, number][]).map(([l, v]) => (
                  <tr key={l}><td style={SS.tblKey}>{l}</td><td style={SS.tblVal}>{v}</td></tr>
                ))}
              </tbody>
            </table>
            <button style={{ ...SS.btn, background: 'var(--primary)', color: 'var(--on-primary)' }} onClick={runBackfill} disabled={backfillLoading}>
              {backfillLoading ? 'Создаём…' : `Создать (${backfillPreview.total})`}
            </button>
          </div>
        )}
        <button style={{ ...SS.btn, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' }} onClick={loadBackfillPreview} disabled={backfillLoading}>
          {backfillLoading ? 'Загрузка…' : backfillPreview ? '↺ Обновить предпросмотр' : 'Предпросмотр'}
        </button>
      </div>
    </div>
  );
}

function MigrateSection() {
  const [loading, setLoading] = useState(false);
  const [result, setResult]   = useState<{ added: number; already: number } | null>(null);
  const [error, setError]     = useState('');
  async function migrate() {
    setLoading(true); setError(''); setResult(null);
    try {
      const r = await fetch('/kviz/api/measure/migrate-inbody', { method: 'POST', credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { setError(d.error || 'Ошибка'); return; }
      setResult(d);
    } catch (e) { setError(String(e)); } finally { setLoading(false); }
  }
  return (
    <div style={{ ...S.section, maxWidth: 480 }}>
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>Перенести клиентов InBody в отчёт</div>
      <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14 }}>Для каждого телефона из inbody_tests: если клиент уже есть — пропустить; если нет — создать.</div>
      {error && <div style={S.errBox}>{error}</div>}
      {result && <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '12px 16px', marginBottom: 14, fontSize: 14 }}>Добавлено: <b>{result.added}</b> · Уже были: <b>{result.already}</b></div>}
      <button style={S.saveBtn} onClick={migrate} disabled={loading}>{loading ? 'Переносим…' : 'Перенести клиентов InBody'}</button>
    </div>
  );
}

function BulkResultsSection() {
  const [preview, setPreview]     = useState<{ will_add: number; will_update: number } | null>(null);
  const [result, setResult]       = useState<{ added: number; updated: number } | null>(null);
  const [loading, setLoading]     = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError]         = useState('');
  async function loadPreview() {
    setLoading(true); setError(''); setPreview(null); setResult(null);
    try {
      const r = await fetch('/kviz/api/measure/bulk-results/preview', { credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { setError(d.error || 'Ошибка'); return; }
      setPreview(d);
    } catch (e) { setError(String(e)); } finally { setLoading(false); }
  }
  async function confirm() {
    setConfirming(true); setError('');
    try {
      const r = await fetch('/kviz/api/measure/bulk-results', { method: 'POST', credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { setError(d.error || 'Ошибка'); return; }
      setResult(d); setPreview(null);
    } catch (e) { setError(String(e)); } finally { setConfirming(false); }
  }
  return (
    <div style={{ ...S.section, maxWidth: 520 }}>
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>Выгрузить все результаты в общий</div>
      {error && <div style={S.errBox}>{error}</div>}
      {result && <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '12px 16px', marginBottom: 14, fontSize: 14 }}>Добавлено: <b>{result.added}</b> · Обновлено: <b>{result.updated}</b></div>}
      {preview && (
        <div style={{ background: 'var(--info-soft)', border: '1px solid var(--info)', borderRadius: 10, padding: '14px 16px', marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>Предпросмотр</div>
          <div style={{ fontSize: 13 }}>Добавится: <b>{preview.will_add}</b> · Обновится: <b>{preview.will_update}</b></div>
          <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
            <button style={S.saveBtn} onClick={confirm} disabled={confirming}>{confirming ? 'Выгружаем…' : 'Подтвердить'}</button>
            <button style={S.cancelBtn} onClick={() => setPreview(null)}>Отмена</button>
          </div>
        </div>
      )}
      {!preview && !result && <button style={S.csvBtn} onClick={loadPreview} disabled={loading}>{loading ? '…' : 'Предпросмотр'}</button>}
    </div>
  );
}

function MissionSection() {
  const [mission, setMission] = useState('');
  const [tvUrl, setTvUrl]     = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);
  const [saved, setSaved]     = useState(false);
  const [error, setError]     = useState('');
  const [copied, setCopied]   = useState(false);
  useEffect(() => {
    fetch('/kviz/api/results/mission', { credentials: 'include' })
      .then(r => r.ok ? r.json() : {})
      .then((d: { mission?: string; display_url?: string }) => { setMission(d.mission ?? ''); if (d.display_url) setTvUrl(window.location.origin + d.display_url); })
      .catch(() => {}).finally(() => setLoading(false));
  }, []);
  async function save() {
    setSaving(true); setError(''); setSaved(false);
    try {
      const r = await fetch('/kviz/api/results/mission', { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mission }) });
      const d = await r.json();
      if (!r.ok) { setError(d.error || 'Ошибка'); return; }
      setSaved(true); setTimeout(() => setSaved(false), 2000);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }
  return (
    <div style={{ ...S.section, maxWidth: 480 }}>
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>Миссия студии</div>
      {loading && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Загрузка…</div>}
      {!loading && <>
        {error && <div style={S.errBox}>{error}</div>}
        <textarea style={{ ...S.inp, height: 120, resize: 'vertical', marginBottom: 12 }} value={mission} maxLength={500} onChange={e => setMission(e.target.value)} placeholder="Текст миссии студии (до 500 символов)" />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button style={S.saveBtn} onClick={save} disabled={saving}>{saving ? '…' : saved ? '✓ Сохранено' : 'Сохранить'}</button>
          {tvUrl && <button style={S.csvBtn} onClick={async () => { await navigator.clipboard.writeText(tvUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? '✓ Скопировано' : 'Скопировать ссылку ТВ'}</button>}
        </div>
      </>}
    </div>
  );
}

function ServiceSection() {
  type Sub = 'inbody' | 'migrate';
  const [sub, setSub] = useState<Sub>('inbody');
  const subs: { id: Sub; label: string }[] = [
    { id: 'inbody',  label: 'InBody: импорт, пересчёт' },
    { id: 'migrate', label: 'Перенести клиентов InBody' },
  ];
  return (
    <div style={S.section}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {subs.map(s => (
          <button key={s.id} style={{ ...S.subNavBtn, ...(sub === s.id ? S.subNavActive : {}) }} onClick={() => setSub(s.id)}>{s.label}</button>
        ))}
      </div>
      {sub === 'inbody'  && <InBodySettingsSection />}
      {sub === 'migrate' && <MigrateSection />}
    </div>
  );
}

// ── Finance section ────────────────────────────────────────────────────────────

interface FinStaff { id: string; fitbase_name: string; display_name: string; hidden_in_reports: boolean; in_payroll: boolean; is_active: boolean }
interface ExpenseGroup { id: string; name: string; level: string; sort: number; is_active: boolean; items?: ExpenseItem[] }
interface ExpenseItem { id: string; group_id: string; name: string; kind: string; amount_month: number|null; pct: number|null; pct_base: string|null; sort: number; note: string|null; is_active: boolean }

function FinanceSection() {
  const [tab, setTab] = useState<'staff'|'expenses'|'norms'>('staff');
  const [tbu, setTbu] = useState<{ tbu_month: number | null; tbu_week: number | null } | null>(null);

  useEffect(() => {
    fetch('/kviz/api/fin/tbu-summary', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null).then(d => { if (d) setTbu(d); }).catch(() => {});
  }, []);

  return (
    <div style={{ ...S.section, padding: 0, display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* TBU panel */}
      {tbu?.tbu_month != null && (
        <div style={{ padding: '10px 20px', background: 'var(--success-soft)', borderBottom: '1px solid var(--success)', display: 'flex', gap: 24, alignItems: 'center', flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: 'var(--success)', fontWeight: 700 }}>ТБУ:</span>
          <span style={{ fontWeight: 800, fontSize: 16, color: 'var(--success)' }}>{Math.round(tbu.tbu_month).toLocaleString('ru')} ₸/мес</span>
          {tbu.tbu_week != null && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>неделя: {Math.round(tbu.tbu_week).toLocaleString('ru')} ₸</span>}
        </div>
      )}
      {/* Tab bar */}
      <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', padding: '8px 20px 0', background: 'var(--surface)', flexShrink: 0 }}>
        {(['staff','expenses','norms'] as const).map(t => (
          <button key={t} onClick={() => setTab(t)} style={{ ...S.subNavBtn, ...(tab === t ? S.subNavActive : {}), marginRight: 6, borderRadius: '8px 8px 0 0', borderBottom: tab === t ? 'none' : undefined }}>
            {t === 'staff' ? 'Сотрудники' : t === 'expenses' ? 'Статьи расходов' : 'Нормативы'}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: '16px 20px' }}>
        {tab === 'staff'    && <FinStaffTab />}
        {tab === 'expenses' && <FinExpensesTab />}
        {tab === 'norms'    && (
          <div style={{ color: 'var(--text-2)', fontSize: 14, paddingTop: 20 }}>
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>Нормативы</div>
            Плановые ставки для отчёта ТБУ. Будет добавлено позже.
          </div>
        )}
      </div>
    </div>
  );
}

function FinStaffTab() {
  const [rows, setRows] = useState<FinStaff[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [edit, setEdit] = useState<FinStaff | 'new' | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; name: string } | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    const [r1, r2] = await Promise.all([
      fetch('/kviz/api/fin/staff', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/fin/fitbase-names', { credentials: 'include' }).then(r => r.json()),
    ]);
    if (Array.isArray(r1)) setRows(r1 as FinStaff[]);
    const names = (r2 as Record<string,unknown>)?.all;
    if (Array.isArray(names)) setSuggestions(names as string[]);
  }, []);
  useEffect(() => { load(); }, [load]);

  const draft: FinStaff = { id: '', fitbase_name: '', display_name: '', hidden_in_reports: false, in_payroll: true, is_active: true };
  const cur = edit === 'new' ? draft : edit;

  async function save() {
    if (!cur) return;
    setErr('');
    const body = { fitbase_name: cur.fitbase_name.trim(), display_name: cur.display_name.trim(), hidden_in_reports: cur.hidden_in_reports, in_payroll: cur.in_payroll, is_active: cur.is_active };
    if (!body.fitbase_name || !body.display_name) { setErr('Заполните оба поля имени'); return; }
    const { ok, data } = await api(edit === 'new' ? 'POST' : 'PUT', edit === 'new' ? '/kviz/api/fin/staff' : `/kviz/api/fin/staff/${cur.id}`, body);
    if (!ok) { setErr((data as Record<string,string>).error ?? 'Ошибка'); return; }
    setEdit(null); load();
  }

  async function del(id: string) {
    const { ok, data } = await api('DELETE', `/kviz/api/fin/staff/${id}`);
    if (!ok) { setErr((data as Record<string,string>).error ?? 'Ошибка'); }
    setConfirm(null); load();
  }

  return (
    <>
      <div style={S.subheader}>
        <span style={S.subTitle}>Список сотрудников</span>
        <button style={S.addBtn} onClick={() => setEdit('new')}>+ Добавить</button>
      </div>
      {err && <div style={S.errBox}>{err}</div>}
      <div style={S.list}>
        {rows.length === 0 && <div style={S.empty}>Нет сотрудников</div>}
        {rows.map(r => (
          <div key={r.id} style={S.row}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{r.display_name}</div>
              <span style={S.meta}>{r.fitbase_name}{r.hidden_in_reports ? ' · скрыт' : ''}{!r.in_payroll ? ' · без ЗП' : ''}{!r.is_active ? ' · неактивен' : ''}</span>
            </div>
            <div style={S.rowActions}>
              <button style={S.editBtn} onClick={() => { setErr(''); setEdit(r); }}>Изм.</button>
              <button style={S.delBtn} onClick={() => setConfirm({ id: r.id, name: r.display_name })}>Удалить</button>
            </div>
          </div>
        ))}
      </div>

      {cur && (
        <Modal title={edit === 'new' ? 'Новый сотрудник' : 'Редактировать'} onClose={() => setEdit(null)}>
          {err && <div style={S.errBox}>{err}</div>}
          <Field label="Имя в Fitbase (кассир)">
            <input style={S.inp} value={cur.fitbase_name} onChange={e => setEdit({ ...cur, fitbase_name: e.target.value })}
              list="fb-names-list" placeholder="Как в Fitbase" />
            <datalist id="fb-names-list">{suggestions.map(s => <option key={s} value={s} />)}</datalist>
          </Field>
          <Field label="Отображаемое имя">
            <input style={S.inp} value={cur.display_name} onChange={e => setEdit({ ...cur, display_name: e.target.value })} placeholder="Как показывать в отчётах" />
          </Field>
          <Field label="">
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" checked={cur.in_payroll} onChange={e => setEdit({ ...cur, in_payroll: e.target.checked })} />
              Включить в расчёт зарплаты
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer', marginTop: 6 }}>
              <input type="checkbox" checked={cur.hidden_in_reports} onChange={e => setEdit({ ...cur, hidden_in_reports: e.target.checked })} />
              Скрыть в метриках (итоги учитываются)
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer', marginTop: 6 }}>
              <input type="checkbox" checked={cur.is_active} onChange={e => setEdit({ ...cur, is_active: e.target.checked })} />
              Активен
            </label>
          </Field>
          <div style={S.mBtns}>
            <button style={S.cancelBtn} onClick={() => setEdit(null)}>Отмена</button>
            <button style={S.saveBtn} onClick={save}>Сохранить</button>
          </div>
        </Modal>
      )}
      {confirm && (
        <ConfirmModal message={`Удалить сотрудника «${confirm.name}»?`} onConfirm={() => del(confirm.id)} onClose={() => setConfirm(null)} />
      )}
    </>
  );
}

function FinExpensesTab() {
  const [groups, setGroups] = useState<ExpenseGroup[]>([]);
  const [editGroup, setEditGroup] = useState<ExpenseGroup | 'new' | null>(null);
  const [editItem, setEditItem] = useState<{ item: ExpenseItem | 'new'; groupId: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<{ type: 'group'|'item'; id: string; name: string } | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    const r = await fetch('/kviz/api/fin/expense-groups', { credentials: 'include' }).then(r => r.json());
    if (Array.isArray(r)) setGroups((r as ExpenseGroup[]).filter(g => g.is_active).sort((a, b) => a.sort - b.sort));
  }, []);
  useEffect(() => { load(); }, [load]);

  const LEVEL_LABELS: Record<string, string> = { revenue: 'Выручка', margin: 'Маржа', skd: 'СКД' };
  const KIND_LABELS: Record<string, string> = { fixed: 'фиксированная', pct: 'процент', manual: 'ручной ввод' };

  async function saveGroup() {
    setErr('');
    const cur = editGroup === 'new' ? { name: '', level: 'margin', sort: 0, id: '' } : editGroup!;
    const body = { name: (cur as ExpenseGroup).name?.trim(), level: (cur as ExpenseGroup).level, sort: (cur as ExpenseGroup).sort };
    if (!body.name) { setErr('Введите название группы'); return; }
    const { ok, data } = await api(editGroup === 'new' ? 'POST' : 'PUT', editGroup === 'new' ? '/kviz/api/fin/expense-groups' : `/kviz/api/fin/expense-groups/${(cur as ExpenseGroup).id}`, body);
    if (!ok) { setErr((data as Record<string,string>).error ?? 'Ошибка'); return; }
    setEditGroup(null); load();
  }

  async function saveItem() {
    if (!editItem) return;
    setErr('');
    const cur = editItem.item === 'new' ? { name: '', kind: 'fixed', amount_month: null, pct: null, pct_base: null, sort: 0, note: null, id: '', group_id: editItem.groupId } : editItem.item;
    const body = {
      group_id: editItem.groupId, name: (cur as ExpenseItem).name?.trim(), kind: (cur as ExpenseItem).kind,
      amount_month: (cur as ExpenseItem).amount_month || null, pct: (cur as ExpenseItem).pct || null,
      pct_base: (cur as ExpenseItem).pct_base || null, sort: (cur as ExpenseItem).sort,
      note: (cur as ExpenseItem).note || null,
    };
    if (!body.name) { setErr('Введите название статьи'); return; }
    const { ok, data } = await api(editItem.item === 'new' ? 'POST' : 'PUT', editItem.item === 'new' ? '/kviz/api/fin/expense-items' : `/kviz/api/fin/expense-items/${(cur as ExpenseItem).id}`, body);
    if (!ok) { setErr((data as Record<string,string>).error ?? 'Ошибка'); return; }
    setEditItem(null); load();
  }

  async function doDel() {
    if (!confirmDel) return;
    const url = confirmDel.type === 'group' ? `/kviz/api/fin/expense-groups/${confirmDel.id}` : `/kviz/api/fin/expense-items/${confirmDel.id}`;
    const { ok, data } = await api('DELETE', url);
    if (!ok) setErr((data as Record<string,string>).error ?? 'Ошибка');
    setConfirmDel(null); load();
  }

  const [gDraft, setGDraft] = useState<Partial<ExpenseGroup>>({});
  const [iDraft, setIDraft] = useState<Partial<ExpenseItem>>({});

  function openGroup(g: ExpenseGroup | 'new') { setEditGroup(g); setGDraft(g === 'new' ? { name: '', level: 'margin', sort: 0 } : { ...g }); }
  function openItem(item: ExpenseItem | 'new', groupId: string) {
    setEditItem({ item, groupId });
    setIDraft(item === 'new' ? { name: '', kind: 'fixed', sort: 0, group_id: groupId } : { ...item });
  }

  return (
    <>
      <div style={S.subheader}>
        <span style={S.subTitle}>Группы и статьи расходов</span>
        <button style={S.addBtn} onClick={() => openGroup('new')}>+ Группа</button>
      </div>
      {err && <div style={S.errBox}>{err}</div>}
      {groups.map(g => (
        <div key={g.id} style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{g.name}</span>
            <span style={{ fontSize: 11, color: 'var(--text-3)', background: 'var(--surface-2)', borderRadius: 4, padding: '1px 6px' }}>{LEVEL_LABELS[g.level] ?? g.level}</span>
            <button style={S.editBtn} onClick={() => openGroup(g)}>Изм.</button>
            <button style={S.delBtn} onClick={() => setConfirmDel({ type: 'group', id: g.id, name: g.name })}>Удалить</button>
            <button style={{ ...S.addBtn, fontSize: 12, padding: '3px 10px' }} onClick={() => openItem('new', g.id)}>+ Статья</button>
          </div>
          <div style={{ ...S.list, marginBottom: 0 }}>
            {(g.items ?? []).length === 0 && <div style={S.empty}>Нет статей</div>}
            {(g.items ?? []).map(it => (
              <div key={it.id} style={S.row}>
                <div>
                  <span style={{ fontWeight: 600, fontSize: 13 }}>{it.name}</span>
                  <span style={S.meta}>
                    {KIND_LABELS[it.kind]}
                    {it.kind === 'fixed' && it.amount_month != null && ` · ${it.amount_month.toLocaleString('ru')} ₸/мес`}
                    {it.kind === 'pct' && it.pct != null && ` · ${it.pct}% от ${it.pct_base ?? '?'}`}
                    {it.note && ` · ${it.note}`}
                  </span>
                </div>
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={() => openItem(it, g.id)}>Изм.</button>
                  <button style={S.delBtn} onClick={() => setConfirmDel({ type: 'item', id: it.id, name: it.name })}>Удалить</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {groups.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Нет групп расходов</div>}

      {/* Group modal */}
      {editGroup !== null && (
        <Modal title={editGroup === 'new' ? 'Новая группа' : 'Редактировать группу'} onClose={() => setEditGroup(null)}>
          {err && <div style={S.errBox}>{err}</div>}
          <Field label="Название"><input style={S.inp} value={gDraft.name ?? ''} onChange={e => setGDraft(d => ({ ...d, name: e.target.value }))} /></Field>
          <Field label="Уровень">
            <select style={{ ...S.inp, padding: '9px 12px' }} value={gDraft.level ?? 'margin'} onChange={e => setGDraft(d => ({ ...d, level: e.target.value }))}>
              {Object.entries(LEVEL_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Порядок (sort)"><input type="number" style={S.inp} value={gDraft.sort ?? 0} onChange={e => setGDraft(d => ({ ...d, sort: Number(e.target.value) }))} /></Field>
          <div style={S.mBtns}>
            <button style={S.cancelBtn} onClick={() => setEditGroup(null)}>Отмена</button>
            <button style={S.saveBtn} onClick={() => {
              api(editGroup === 'new' ? 'POST' : 'PUT', editGroup === 'new' ? '/kviz/api/fin/expense-groups' : `/kviz/api/fin/expense-groups/${(editGroup as ExpenseGroup).id}`, { name: gDraft.name, level: gDraft.level ?? 'margin', sort: gDraft.sort ?? 0 })
                .then(({ ok, data }) => { if (!ok) { setErr((data as Record<string,string>).error ?? 'Ошибка'); return; } setEditGroup(null); load(); });
            }}>Сохранить</button>
          </div>
        </Modal>
      )}

      {/* Item modal */}
      {editItem !== null && (
        <Modal title={editItem.item === 'new' ? 'Новая статья' : 'Редактировать статью'} onClose={() => setEditItem(null)}>
          {err && <div style={S.errBox}>{err}</div>}
          <Field label="Название"><input style={S.inp} value={iDraft.name ?? ''} onChange={e => setIDraft(d => ({ ...d, name: e.target.value }))} /></Field>
          <Field label="Вид">
            <select style={{ ...S.inp, padding: '9px 12px' }} value={iDraft.kind ?? 'fixed'} onChange={e => setIDraft(d => ({ ...d, kind: e.target.value }))}>
              <option value="fixed">Фиксированная (₸/мес)</option>
              <option value="pct">Процент от базы</option>
              <option value="manual">Ручной ввод по неделям</option>
            </select>
          </Field>
          {iDraft.kind === 'fixed' && (
            <Field label="Сумма в месяц, ₸">
              <input type="number" style={S.inp} value={iDraft.amount_month ?? ''} onChange={e => setIDraft(d => ({ ...d, amount_month: e.target.value ? Number(e.target.value) : null }))} />
            </Field>
          )}
          {iDraft.kind === 'pct' && (
            <>
              <Field label="Процент (%)"><input type="number" style={S.inp} value={iDraft.pct ?? ''} onChange={e => setIDraft(d => ({ ...d, pct: e.target.value ? Number(e.target.value) : null }))} /></Field>
              <Field label="База">
                <select style={{ ...S.inp, padding: '9px 12px' }} value={iDraft.pct_base ?? 'revenue'} onChange={e => setIDraft(d => ({ ...d, pct_base: e.target.value }))}>
                  <option value="revenue">Выручка</option>
                  <option value="margin">Маржинальный доход</option>
                  <option value="skd">СКД</option>
                </select>
              </Field>
            </>
          )}
          <Field label="Порядок (sort)"><input type="number" style={S.inp} value={iDraft.sort ?? 0} onChange={e => setIDraft(d => ({ ...d, sort: Number(e.target.value) }))} /></Field>
          <Field label="Заметка (необязательно)"><input style={S.inp} value={iDraft.note ?? ''} onChange={e => setIDraft(d => ({ ...d, note: e.target.value || null }))} /></Field>
          <div style={S.mBtns}>
            <button style={S.cancelBtn} onClick={() => setEditItem(null)}>Отмена</button>
            <button style={S.saveBtn} onClick={() => {
              const url = editItem.item === 'new' ? '/kviz/api/fin/expense-items' : `/kviz/api/fin/expense-items/${(editItem.item as ExpenseItem).id}`;
              api(editItem.item === 'new' ? 'POST' : 'PUT', url, { group_id: editItem.groupId, name: iDraft.name, kind: iDraft.kind, amount_month: iDraft.amount_month ?? null, pct: iDraft.pct ?? null, pct_base: iDraft.pct_base ?? null, sort: iDraft.sort ?? 0, note: iDraft.note ?? null })
                .then(({ ok, data }) => { if (!ok) { setErr((data as Record<string,string>).error ?? 'Ошибка'); return; } setEditItem(null); load(); });
            }}>Сохранить</button>
          </div>
        </Modal>
      )}

      {confirmDel && (
        <ConfirmModal message={`Удалить «${confirmDel.name}»? Это действие необратимо.`} onConfirm={doDel} onClose={() => setConfirmDel(null)} />
      )}
    </>
  );
}

// ── CRM: Custom Field Defs ───────────────────────────────────────────────────

interface CfdDef { id: string; name: string; kind: string; options: string[]; sort: number; is_archived: boolean }
const CFD_KIND_LABELS: Record<string, string> = { text: 'Текст', number: 'Число', date: 'Дата', select: 'Список', checkbox: 'Флажок' };

function CustomFieldDefsSection() {
  const [defs, setDefs] = useState<CfdDef[]>([]);
  const [err, setErr] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<CfdDef | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', kind: 'text', options: '', sort: '0' });

  async function load() {
    const r = await fetch('/kviz/api/crm/custom-field-defs', { credentials: 'include' });
    if (r.ok) setDefs(await r.json());
  }
  useEffect(() => { load(); }, []);

  function openEdit(d: CfdDef | 'new') {
    if (d === 'new') {
      setForm({ name: '', kind: 'text', options: '', sort: String(defs.length) });
    } else {
      setForm({ name: d.name, kind: d.kind, options: Array.isArray(d.options) ? d.options.join('\n') : '', sort: String(d.sort) });
    }
    setEditing(d); setErr('');
  }

  async function save() {
    const body = { name: form.name.trim(), kind: form.kind, options: form.kind === 'select' ? form.options.split('\n').map((s: string) => s.trim()).filter(Boolean) : [], sort: Number(form.sort) };
    if (!body.name) { setErr('Укажите название'); return; }
    const url = editing === 'new' ? '/kviz/api/crm/custom-field-defs' : `/kviz/api/crm/custom-field-defs/${(editing as CfdDef).id}`;
    const { ok, data } = await api(editing === 'new' ? 'POST' : 'PATCH', url, body);
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setEditing(null); load();
  }

  async function archive(d: CfdDef) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/custom-field-defs/${d.id}`, { is_archived: !d.is_archived });
    if (!ok) { toast.error((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    load();
  }

  const visible = showArchived ? defs : defs.filter(d => !d.is_archived);

  return (
    <div style={S.section}>
      <div style={S.subheader}>
        <span style={S.subTitle}>Поля заявки</span>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(s => !s)} />
          <button style={S.addBtn} onClick={() => openEdit('new')}>+ Поле</button>
        </div>
      </div>
      <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14 }}>
        Произвольные поля видны во вкладке «Произвольные поля» в окне заявки.
      </p>

      {!visible.length && <div style={S.empty}>Поля не заданы</div>}
      {visible.length > 0 && (
        <div style={S.list}>
          {visible.map((d) => (
            <div key={d.id} style={{ ...S.row, opacity: d.is_archived ? 0.5 : 1 }}>
              <div>
                <Tip id={`cfd.kind.${d.kind}`}>
                  <span style={{ fontWeight: 600, fontSize: 13 }}>{d.name}</span>
                </Tip>
                <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text-3)', background: 'var(--surface-2)', borderRadius: 4, padding: '1px 6px' }}>{CFD_KIND_LABELS[d.kind] ?? d.kind}</span>
                {d.kind === 'select' && Array.isArray(d.options) && d.options.length > 0 && (
                  <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-3)' }}>{d.options.join(', ')}</span>
                )}
              </div>
              <div style={S.rowActions}>
                <button style={S.editBtn} onClick={() => openEdit(d)}>Изменить</button>
                <button style={S.editBtn} onClick={() => archive(d)}>{d.is_archived ? 'Восстановить' : 'В архив'}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <Modal title={editing === 'new' ? 'Новое поле' : 'Изменить поле'} onClose={() => setEditing(null)}>
          {err && <div style={S.errBox}>{err}</div>}
          <Field label="Название">
            <input style={S.inp} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Например: Откуда узнали" />
          </Field>
          <Field label="Тип">
            <select style={S.inp} value={form.kind} onChange={e => setForm(f => ({ ...f, kind: e.target.value }))}>
              {Object.entries(CFD_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          {form.kind === 'select' && (
            <Field label="Варианты (каждый с новой строки)">
              <textarea style={{ ...S.inp, height: 80, resize: 'vertical' } as React.CSSProperties} value={form.options} onChange={e => setForm(f => ({ ...f, options: e.target.value }))} placeholder={'Вариант 1\nВариант 2'} />
            </Field>
          )}
          <Field label="Порядок сортировки">
            <input style={S.inp} type="number" value={form.sort} onChange={e => setForm(f => ({ ...f, sort: e.target.value }))} />
          </Field>
          <div style={S.mBtns}>
            <button style={S.cancelBtn} onClick={() => setEditing(null)}>Отмена</button>
            <button style={S.saveBtn} onClick={save}>Сохранить</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── CRM: Funnels & Stages ─────────────────────────────────────────────────────

function FunnelsSection() {
  return (
    <div style={S.section}>
      <FunnelsSettings />
    </div>
  );
}

// ── CRM: Lead Tags ─────────────────────────────────────────────────────────────

interface LeadTag { id: string; name: string; color: string | null; is_system: boolean; is_active: boolean }

function LeadTagsSection() {
  const [tags, setTags] = useState<LeadTag[]>([]);
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');

  async function load() {
    const { ok, data } = await api('GET', '/kviz/api/crm/lead-tags');
    if (ok && Array.isArray(data)) setTags(data);
  }
  useEffect(() => { load(); }, []);

  async function create() {
    if (!newName.trim()) return;
    const { ok, data } = await api('POST', '/kviz/api/crm/lead-tags', { name: newName.trim() });
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    setNewName(''); load();
  }

  async function del(tag: LeadTag) {
    if (tag.is_system) { setErr('Системные теги нельзя удалить'); return; }
    if (!await showConfirm(`Удалить тег «${tag.name}»?`)) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/lead-tags/${tag.id}`);
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    load();
  }

  return (
    <div style={S.section}>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <input style={{ ...S.inp, flex: 1 }} placeholder="Название тега" value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && create()} />
        <button style={S.addBtn} onClick={create}>+ Тег</button>
      </div>
      <div style={S.list}>
        {tags.map(t => (
          <div key={t.id} style={S.row}>
            <span style={{ fontSize: 13, color: 'var(--text)' }}>{t.name}{t.is_system && <span style={S.badge}>системный</span>}</span>
            {!t.is_system && <button style={S.delBtn} onClick={() => del(t)}>Удалить</button>}
          </div>
        ))}
        {tags.length === 0 && <div style={S.empty}>Теги не созданы</div>}
      </div>
    </div>
  );
}

// ── CRM: Client Tags ───────────────────────────────────────────────────────────

interface ClientTagRow {
  id: string; name: string; emoji: string | null;
  description: string | null; appear_text: string | null; disappear_text: string | null;
  sort: number; is_active: boolean;
}
interface AutoLabelRow {
  code: string; name: string; emoji: string | null; short_name: string; color: string; sort: number;
  is_active: boolean; params: Record<string, unknown>;
  description: string | null; appear_text: string | null; disappear_text: string | null;
}

const AL_PARAM_DEFS: Record<string, Array<{ key: string; label: string; type: 'number' | 'select'; opts?: [string, string][] }>> = {
  renewal_talk: [{ key: 'sessions_left', label: 'Порог (осталось сеансов)', type: 'number' }],
  weight_stuck: [{ key: 'grams', label: 'Порог разницы веса (г)', type: 'number' }],
  inbody_due:   [{ key: 'days', label: 'Интервал (дней)', type: 'number' }],
  partial_paid: [],
  body_due:     [{ key: 'days', label: 'Интервал (дней)', type: 'number' }],
  rare_visits:  [{ key: 'per_week', label: 'Порог визитов/нед', type: 'number' }],
  review_ask:   [{ key: 'mode', label: 'На каком сеансе', type: 'select', opts: [['penultimate', 'Предпоследнем'], ['last', 'Последнем']] }],
  no_plan: [
    { key: 'hour',   label: 'Час появления (UTC+5)',         type: 'number' },
    { key: 'months', label: 'Месяцев до «Реактивации»',      type: 'number' },
  ],
  has_result: [
    { key: 'kg',   label: 'Снижение веса (кг)',   type: 'number' },
    { key: 'cm',   label: 'Снижение объёмов (см)', type: 'number' },
    { key: 'mode', label: 'Условие',  type: 'select', opts: [['any', 'Хватает одного'], ['all', 'Нужны оба']] },
    { key: 'base', label: 'База',     type: 'select', opts: [['first', 'Первый и последний замер'], ['prev', 'Два последних']] },
  ],
};

function LabelsSection() {
  const [tags, setTags]           = useState<ClientTagRow[]>([]);
  const [autoLabels, setAutoLabels] = useState<AutoLabelRow[]>([]);
  // local editable text state per auto-label: { name, appear_text, disappear_text, description }
  const [alTexts, setAlTexts]     = useState<Record<string, { name: string; description: string; appear_text: string; disappear_text: string }>>({});
  // local param edits per auto-label
  const [alParams, setAlParams]   = useState<Record<string, Record<string, string>>>({});
  // expanded auto-label (shows detail fields)
  const [alOpen, setAlOpen]       = useState<string | null>(null);
  // create form
  const [newName, setNewName]     = useState('');
  const [newEmoji, setNewEmoji]   = useState('');
  const [newDesc, setNewDesc]     = useState('');
  // editing tag id
  const [editId, setEditId]       = useState<string | null>(null);
  const [editData, setEditData]   = useState<Partial<ClientTagRow>>({});
  const [err, setErr]             = useState('');

  async function load() {
    const [tagsR, alR] = await Promise.all([
      fetch('/kviz/api/crm/client-tags', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/client-auto-labels', { credentials: 'include' }).then(r => r.json()),
    ]);
    if (Array.isArray(tagsR)) setTags(tagsR as ClientTagRow[]);
    if (Array.isArray(alR)) {
      const rows = alR as AutoLabelRow[];
      setAutoLabels(rows);
      const texts: typeof alTexts = {};
      const params: typeof alParams = {};
      for (const r of rows) {
        texts[r.code] = { name: r.name, description: r.description ?? '', appear_text: r.appear_text ?? '', disappear_text: r.disappear_text ?? '' };
        params[r.code] = Object.fromEntries(Object.entries(r.params || {}).map(([k, v]) => [k, String(v)]));
      }
      setAlTexts(texts);
      setAlParams(params);
    }
  }
  useEffect(() => { load(); }, []);

  async function saveAL(code: string, patch: Record<string, unknown>) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/client-auto-labels/${code}`, patch);
    if (!ok) toast.error((data as { error?: string }).error || 'Ошибка');
    else { load(); toast.success('Сохранено'); }
  }

  async function saveALTexts(code: string) {
    const t = alTexts[code];
    if (!t || !t.name.trim()) { toast.error('Укажите название'); return; }
    await saveAL(code, { name: t.name.trim(), description: t.description || null, appear_text: t.appear_text || null, disappear_text: t.disappear_text || null });
  }

  async function saveALParams(code: string) {
    const defs = AL_PARAM_DEFS[code] || [];
    const params: Record<string, unknown> = {};
    for (const def of defs) {
      const val = alParams[code]?.[def.key] ?? '';
      if (def.type === 'select') { params[def.key] = val; }
      else {
        const n = Number(val);
        if (!Number.isFinite(n)) { toast.error(`Укажите значение для «${def.label}»`); return; }
        params[def.key] = n;
      }
    }
    await saveAL(code, { params });
  }

  async function createTag() {
    if (!newName.trim()) return;
    const { ok, data } = await api('POST', '/kviz/api/crm/client-tags', {
      name: newName.trim(), emoji: newEmoji.trim() || null, description: newDesc.trim() || null,
    });
    if (!ok) { setErr((data as { error?: string }).error ?? 'Ошибка'); return; }
    setNewName(''); setNewEmoji(''); setNewDesc(''); load();
  }

  async function archiveTag(id: string) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/client-tags/${id}`, { is_archived: true });
    if (!ok) { setErr((data as { error?: string }).error ?? 'Ошибка'); return; }
    load();
  }

  async function saveTagEdit(id: string) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/client-tags/${id}`, editData);
    if (!ok) { setErr((data as { error?: string }).error ?? 'Ошибка'); return; }
    setEditId(null); load();
  }

  const textaStyle: React.CSSProperties = { ...S.inp, width: '100%', resize: 'vertical' as const, minHeight: 44, padding: '6px 8px', fontSize: 12, lineHeight: 1.4 };

  return (
    <div style={S.section}>
      {/* ── Автоматические метки ── */}
      <div style={{ marginBottom: 28 }}>
        <div style={S.subTitle}>Автоматические</div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>Ставятся и снимаются автоматически по правилам.</div>
        <div style={S.list}>
          {autoLabels.map(row => {
            const defs = AL_PARAM_DEFS[row.code] || [];
            const isOpen = alOpen === row.code;
            const t = alTexts[row.code] || { name: row.name, description: '', appear_text: '', disappear_text: '' };
            const p = alParams[row.code] || {};
            return (
              <div key={row.code} style={{ ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 0, padding: 0 }}>
                {/* Header row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', cursor: 'pointer' }}
                  onClick={() => setAlOpen(isOpen ? null : row.code)}>
                  <span style={{ fontSize: 24, lineHeight: 1, flexShrink: 0, minWidth: 28 }}>{row.emoji ?? '🏷'}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)' }}>{row.name}</div>
                    {row.appear_text && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.appear_text}</div>}
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', flexShrink: 0 }} onClick={e => e.stopPropagation()}>
                    <input type="checkbox" checked={row.is_active} onChange={e => saveAL(row.code, { is_active: e.target.checked })} />
                    {row.is_active ? 'Вкл' : 'Выкл'}
                  </label>
                  <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{isOpen ? '▲' : '▼'}</span>
                </div>
                {/* Expanded */}
                {isOpen && (
                  <div style={{ padding: '0 12px 12px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                      <div style={{ flex: 1, minWidth: 120 }}>
                        <label style={S.label}>Эмодзи</label>
                        <input style={{ ...S.inp, width: 60, fontSize: 18, textAlign: 'center' }}
                          value={row.emoji ?? ''} placeholder="🏷"
                          onChange={e => setAutoLabels(prev => prev.map(r => r.code === row.code ? { ...r, emoji: e.target.value } : r))}
                          onBlur={e => saveAL(row.code, { emoji: e.target.value || null })} />
                      </div>
                      <div style={{ flex: 3, minWidth: 160 }}>
                        <label style={S.label}>Название</label>
                        <input style={{ ...S.inp, width: '100%' }} value={t.name}
                          onChange={e => setAlTexts(prev => ({ ...prev, [row.code]: { ...t, name: e.target.value } }))} />
                      </div>
                    </div>
                    <div>
                      <label style={S.label}>Что значит</label>
                      <textarea style={textaStyle} value={t.description}
                        onChange={e => setAlTexts(prev => ({ ...prev, [row.code]: { ...t, description: e.target.value } }))} />
                    </div>
                    <div>
                      <label style={S.label}>Когда появляется</label>
                      <textarea style={textaStyle} value={t.appear_text}
                        onChange={e => setAlTexts(prev => ({ ...prev, [row.code]: { ...t, appear_text: e.target.value } }))} />
                    </div>
                    <div>
                      <label style={S.label}>Когда исчезает</label>
                      <textarea style={textaStyle} value={t.disappear_text}
                        onChange={e => setAlTexts(prev => ({ ...prev, [row.code]: { ...t, disappear_text: e.target.value } }))} />
                    </div>
                    <button style={{ ...S.editBtn, alignSelf: 'flex-start' }} onClick={() => saveALTexts(row.code)}>Сохранить тексты</button>
                    {defs.length > 0 && (
                      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8, color: 'var(--text-2)' }}>Параметры правила</div>
                        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                          {defs.map(def => (
                            <div key={def.key} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <label style={S.label}>{def.label}</label>
                              {def.type === 'select' ? (
                                <select style={{ ...S.inp, width: 160 }} value={p[def.key] ?? ''}
                                  onChange={e => setAlParams(prev => ({ ...prev, [row.code]: { ...(prev[row.code] || {}), [def.key]: e.target.value } }))}>
                                  {(def.opts || []).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                </select>
                              ) : (
                                <input type="number" style={{ ...S.inp, width: 90 }} value={p[def.key] ?? ''}
                                  onChange={e => setAlParams(prev => ({ ...prev, [row.code]: { ...(prev[row.code] || {}), [def.key]: e.target.value } }))} />
                              )}
                            </div>
                          ))}
                          <button style={S.editBtn} onClick={() => saveALParams(row.code)}>Сохранить</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Ручные метки ── */}
      <div>
        <div style={S.subTitle}>Ручные</div>
        {err && <div style={{ ...S.errBox, marginTop: 8 }}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
        {/* Create form */}
        <div style={{ display: 'flex', gap: 8, marginTop: 10, marginBottom: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label style={S.label}>Эмодзи</label>
            <input style={{ ...S.inp, width: 60, fontSize: 18, textAlign: 'center' }} placeholder="🏷" value={newEmoji}
              onChange={e => setNewEmoji(e.target.value)} />
          </div>
          <div style={{ flex: 2, minWidth: 120 }}>
            <label style={S.label}>Название</label>
            <input style={{ ...S.inp, width: '100%' }} placeholder="Название метки" value={newName}
              onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && createTag()} />
          </div>
          <div style={{ flex: 3, minWidth: 160 }}>
            <label style={S.label}>Что значит (необязательно)</label>
            <input style={{ ...S.inp, width: '100%' }} placeholder="Описание" value={newDesc}
              onChange={e => setNewDesc(e.target.value)} />
          </div>
          <button style={{ ...S.addBtn, flexShrink: 0 }} onClick={createTag}>+ Метка</button>
        </div>
        <div style={S.list}>
          {tags.map(t => (
            <div key={t.id} style={{ ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 0, padding: 0 }}>
              {editId === t.id ? (
                <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <div>
                      <label style={S.label}>Эмодзи</label>
                      <input style={{ ...S.inp, width: 60, fontSize: 18, textAlign: 'center' }}
                        value={editData.emoji ?? ''} onChange={e => setEditData(d => ({ ...d, emoji: e.target.value || null }))} />
                    </div>
                    <div style={{ flex: 1, minWidth: 120 }}>
                      <label style={S.label}>Название</label>
                      <input style={{ ...S.inp, width: '100%' }} value={editData.name ?? ''}
                        onChange={e => setEditData(d => ({ ...d, name: e.target.value }))} />
                    </div>
                  </div>
                  <div>
                    <label style={S.label}>Что значит</label>
                    <textarea style={textaStyle} value={editData.description ?? ''}
                      onChange={e => setEditData(d => ({ ...d, description: e.target.value }))} />
                  </div>
                  <div>
                    <label style={S.label}>Когда появляется</label>
                    <textarea style={textaStyle} value={editData.appear_text ?? ''}
                      onChange={e => setEditData(d => ({ ...d, appear_text: e.target.value }))} />
                  </div>
                  <div>
                    <label style={S.label}>Когда исчезает</label>
                    <textarea style={textaStyle} value={editData.disappear_text ?? ''}
                      onChange={e => setEditData(d => ({ ...d, disappear_text: e.target.value }))} />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button style={S.editBtn} onClick={() => saveTagEdit(t.id)}>Сохранить</button>
                    <button style={S.editBtn} onClick={() => setEditId(null)}>Отмена</button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px' }}>
                  <span style={{ fontSize: 24, lineHeight: 1, flexShrink: 0, minWidth: 28 }}>{t.emoji ?? '🏷'}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)' }}>{t.name}</div>
                    {t.description && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 1 }}>{t.description}</div>}
                  </div>
                  <div style={S.rowActions}>
                    <button style={S.editBtn} onClick={() => { setEditId(t.id); setEditData({ name: t.name, emoji: t.emoji, description: t.description, appear_text: t.appear_text, disappear_text: t.disappear_text }); }}>Изменить</button>
                    <button style={S.delBtn} onClick={async () => { if (await showConfirm(`Перенести метку «${t.name}» в архив?`)) archiveTag(t.id); }}>В архив</button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {tags.length === 0 && <div style={S.empty}>Ручные метки не созданы</div>}
        </div>
      </div>
      <ProgressStagesSection />
      <NameColorsSection />
    </div>
  );
}

// ── CRM: Schedule Name Colors ─────────────────────────────────────────────────

function NameColorsSection() {
  const [colors, setColors] = useState<{ ok: string; bad: string; ok_dark: string; bad_dark: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const DEFAULTS = { ok: '#16a34a', bad: '#dc2626', ok_dark: '#4ade80', bad_dark: '#f87171' };

  useEffect(() => {
    fetch('/kviz/api/crm/settings/name-colors', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => setColors(d ?? DEFAULTS));
  }, []);

  async function save() {
    if (!colors) return;
    setSaving(true);
    const r = await fetch('/kviz/api/crm/settings/name-colors', {
      method: 'PUT', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(colors),
    });
    setSaving(false);
    if (r.ok) toast.success('Сохранено');
    else { const d = await r.json(); toast.error(d.error || 'Ошибка'); }
  }

  if (!colors) return null;
  const fields: { key: keyof typeof DEFAULTS; label: string }[] = [
    { key: 'ok',      label: 'Посещение (светлая тема)' },
    { key: 'bad',     label: 'Пропуск/отмена (светлая)' },
    { key: 'ok_dark', label: 'Посещение (тёмная тема)' },
    { key: 'bad_dark',label: 'Пропуск/отмена (тёмная)' },
  ];
  return (
    <div style={{ marginTop: 24 }}>
      <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>Цвет ФИО по статусу посещения</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12, marginBottom: 12 }}>
        {fields.map(({ key, label }) => (
          <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="color" value={colors[key]} onChange={e => setColors(c => ({ ...c!, [key]: e.target.value }))}
              style={{ width: 32, height: 28, padding: 1, border: '1px solid var(--border)', borderRadius: 5, cursor: 'pointer' }} />
            {label}
          </label>
        ))}
      </div>
      <button style={{ padding: '7px 16px', background: 'var(--primary,#02BDB6)', color: '#fff', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 13 }} disabled={saving} onClick={save}>
        {saving ? 'Сохраняем…' : 'Сохранить'}
      </button>
    </div>
  );
}

// ── CRM: Progress Stage Colors ────────────────────────────────────────────────

interface StageRule { type: 'last'|'extra'|'session_no'|'left_count'|'left_pct'|'used_pct'|'else'|'trial'; from: number|null; to: number|null }
interface ProgressStage { key: string; name: string; bg: string; sat: string; enabled?: boolean; sort?: number; rule: StageRule }

const BUILTIN_KEYS = new Set(['last','extra','ending','start','middle','active','trial']);

const STAGE_DEFAULTS_NEW: ProgressStage[] = [
  { key: 'last',   name: 'Последний сеанс',  bg: '#FEE2E2', sat: '#DC2626', enabled: true, sort: 0, rule: { type: 'last',       from: null, to: null } },
  { key: 'extra',  name: 'Доп. период',      bg: '#EDE9FE', sat: '#7C3AED', enabled: true, sort: 1, rule: { type: 'extra',      from: null, to: null } },
  { key: 'ending', name: 'Заканчивается',    bg: '#FFEDD5', sat: '#EA580C', enabled: true, sort: 2, rule: { type: 'left_count', from: 0,    to: 4    } },
  { key: 'start',  name: 'Начало',           bg: '#DBEAFE', sat: '#1D4ED8', enabled: true, sort: 3, rule: { type: 'session_no', from: 1,    to: 2    } },
  { key: 'middle', name: 'В процессе',       bg: '#FEF3C7', sat: '#D97706', enabled: true, sort: 4, rule: { type: 'left_pct',   from: 0,    to: 60   } },
  { key: 'active', name: 'Активен',          bg: '#DCFCE7', sat: '#16A34A', enabled: true, sort: 5, rule: { type: 'else',       from: null, to: null } },
  { key: 'trial',  name: 'Пробное занятие',  bg: '#F3E8FF', sat: '#263CD9', enabled: true, sort: 6, rule: { type: 'trial',      from: null, to: null } },
];

type OldStage = { key: string; name: string; bg: string; sat: string; threshold?: number|null; enabled?: boolean };
function migrateOldStage(s: OldStage): ProgressStage {
  const def = STAGE_DEFAULTS_NEW.find(d => d.key === s.key);
  if (def) return { ...def, name: s.name, bg: s.bg, sat: s.sat, enabled: s.enabled ?? true };
  return { key: s.key, name: s.name, bg: s.bg, sat: s.sat, enabled: s.enabled ?? true, rule: { type: 'else', from: null, to: null } };
}

const RULE_TYPE_OPTIONS: Array<{ value: StageRule['type']; label: string; hasRange: boolean }> = [
  { value: 'last',       label: 'Последний сеанс',  hasRange: false },
  { value: 'extra',      label: 'Доп. срок',        hasRange: false },
  { value: 'trial',      label: 'Пробный',          hasRange: false },
  { value: 'session_no', label: 'Номер сеанса',     hasRange: true  },
  { value: 'left_count', label: 'Осталось сеансов', hasRange: true  },
  { value: 'left_pct',   label: 'Осталось %',       hasRange: true  },
  { value: 'used_pct',   label: 'Использовано %',   hasRange: true  },
  { value: 'else',       label: 'Всё остальное',    hasRange: false },
];

function ruleDesc(rule: StageRule): string {
  const rng = (a: number|null, b: number|null) =>
    a != null && b != null ? `от ${a} до ${b}` : a != null ? `≥ ${a}` : b != null ? `≤ ${b}` : '';
  switch (rule.type) {
    case 'last':       return 'Последний сеанс (n = T)';
    case 'extra':      return 'Доп. период (после срока абонемента)';
    case 'trial':      return 'Пробное занятие (is_free_booking=true)';
    case 'session_no': return `Номер сеанса ${rng(rule.from, rule.to)}`.trim();
    case 'left_count': return `Осталось сеансов ${rng(rule.from, rule.to)}`.trim();
    case 'left_pct':   return `Осталось % ${rng(rule.from, rule.to)}`.trim();
    case 'used_pct':   return `Использовано % ${rng(rule.from, rule.to)}`.trim();
    case 'else':       return 'Всё остальное';
  }
}

function calcStageFull(n: number, total: number, isExtra: boolean, stages: ProgressStage[]): ProgressStage | null {
  const R = total - n;
  const leftPct = (R / total) * 100;
  const usedPct = (n / total) * 100;
  for (const s of stages) {
    if (s.enabled === false) continue;
    const rule = s.rule;
    let m = false;
    switch (rule.type) {
      case 'last':       m = n >= total; break;
      case 'extra':      m = isExtra; break;
      case 'trial':      m = false; break; // trial is plan-based, not shown in preview
      case 'session_no': m = (rule.from == null || n >= rule.from) && (rule.to == null || n <= rule.to); break;
      case 'left_count': m = (rule.from == null || R >= rule.from) && (rule.to == null || R <= rule.to); break;
      case 'left_pct':   m = (rule.from == null || leftPct >= rule.from) && (rule.to == null || leftPct <= rule.to); break;
      case 'used_pct':   m = (rule.from == null || usedPct >= rule.from) && (rule.to == null || usedPct <= rule.to); break;
      case 'else':       m = true; break;
    }
    if (m) return s;
  }
  return null;
}

const SB: React.CSSProperties = { padding: '2px 6px', background: 'none', border: '1px solid var(--border)', borderRadius: 4, fontSize: 11, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' };
const CHECK_PLANS = [8, 12, 20, 24];

function ProgressStagesSection() {
  const [stages, setStages] = useState<ProgressStage[]>([]);
  const [saving, setSaving] = useState(false);
  const [checkTotal, setCheckTotal] = useState(12);
  const [checkN, setCheckN] = useState(6);
  const [checkExtra, setCheckExtra] = useState(false);

  async function load() {
    const { ok, data } = await api('GET', '/kviz/api/crm/settings/progress-stages');
    if (ok && data && Array.isArray((data as { stages?: unknown }).stages)) {
      const raw = (data as { stages: Array<ProgressStage & OldStage> }).stages;
      setStages(raw.map((s, i) => s.rule ? { ...s, sort: s.sort ?? i } : migrateOldStage(s)));
    } else {
      setStages(STAGE_DEFAULTS_NEW.map((s, i) => ({ ...s, sort: i })));
    }
  }
  useEffect(() => { load(); }, []);

  function patch(key: string, field: Partial<ProgressStage>) {
    setStages(prev => prev.map(s => s.key === key ? { ...s, ...field } : s));
  }
  function patchRule(key: string, ruleField: Partial<StageRule>) {
    setStages(prev => prev.map(s => s.key === key ? { ...s, rule: { ...s.rule, ...ruleField } } : s));
  }
  function move(key: string, dir: -1 | 1) {
    setStages(prev => {
      const idx = prev.findIndex(s => s.key === key);
      if (idx < 0) return prev;
      const next = idx + dir;
      if (next < 0 || next >= prev.length) return prev;
      if (prev[idx].rule.type === 'else' || prev[next].rule.type === 'else') return prev;
      const arr = [...prev];
      [arr[idx], arr[next]] = [arr[next], arr[idx]];
      return arr.map((s, i) => ({ ...s, sort: i }));
    });
  }
  function addCustom() {
    setStages(prev => {
      const key = `custom_${Date.now()}`;
      const newStage: ProgressStage = { key, name: 'Новый этап', bg: '#F1F5F9', sat: '#94A3B8', enabled: true, rule: { type: 'session_no', from: 1, to: 1 } };
      const elseIdx = prev.findIndex(s => s.rule.type === 'else');
      const arr = elseIdx >= 0 ? [...prev.slice(0, elseIdx), newStage, ...prev.slice(elseIdx)] : [...prev, newStage];
      return arr.map((s, i) => ({ ...s, sort: i }));
    });
  }
  function del(key: string) {
    setStages(prev => prev.filter(s => s.key !== key).map((s, i) => ({ ...s, sort: i })));
  }
  async function save() {
    setSaving(true);
    const { ok, data } = await api('PUT', '/kviz/api/crm/settings/progress-stages', { stages });
    if (!ok) toast.error((data as { error?: string }).error ?? 'Ошибка');
    else toast.success('Сохранено');
    setSaving(false);
  }

  const checkResult = stages.length > 0 ? calcStageFull(checkN, checkTotal, checkExtra, stages) : null;

  return (
    <div style={{ marginBottom: 28 }}>
      <div style={S.subTitle}>Цвета сеансов</div>
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>Цвет карточки зависит от номера сеанса. Порядок важен — первое совпавшее правило побеждает.</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
        {stages.map((s, idx) => {
          const enabled = s.enabled !== false;
          const isBuiltin = BUILTIN_KEYS.has(s.key);
          const rTypeOpt = RULE_TYPE_OPTIONS.find(o => o.value === s.rule.type) ?? RULE_TYPE_OPTIONS[0];
          const isFirst = idx === 0;
          const isLast  = idx === stages.length - 1;
          const canMoveUp   = !isFirst && s.rule.type !== 'else';
          const canMoveDown = !isLast && s.rule.type !== 'else' && stages[idx + 1]?.rule.type !== 'else';
          return (
            <div key={s.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', opacity: enabled ? 1 : 0.5, background: 'var(--surface)' }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0 }}>
                  <button style={{ ...SB, opacity: canMoveUp ? 1 : 0.3 }} disabled={!canMoveUp} onClick={() => move(s.key, -1)}>↑</button>
                  <button style={{ ...SB, opacity: canMoveDown ? 1 : 0.3 }} disabled={!canMoveDown} onClick={() => move(s.key, 1)}>↓</button>
                </div>
                <div style={{ width: 32, height: 32, borderRadius: 4, background: s.bg, flexShrink: 0, position: 'relative', overflow: 'hidden', border: '1px solid var(--border)' }}>
                  <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: s.sat }} />
                </div>
                <input style={{ ...S.inp, flex: 1, minWidth: 80, padding: '5px 8px', fontSize: 13 }} value={s.name}
                  onChange={e => patch(s.key, { name: e.target.value })} />
                <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 12 }}>
                  Фон:
                  <input type="color" value={s.bg} style={{ width: 24, height: 24, padding: 1, border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', background: 'transparent' }}
                    onChange={e => patch(s.key, { bg: e.target.value })} />
                  <input style={{ ...S.inp, width: 68, fontFamily: 'monospace', fontSize: 11, padding: '3px 6px' }} value={s.bg}
                    onChange={e => { if (/^#[0-9a-fA-F]{0,6}$/.test(e.target.value)) patch(s.key, { bg: e.target.value }); }} />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 12 }}>
                  Плашка:
                  <input type="color" value={s.sat} style={{ width: 24, height: 24, padding: 1, border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', background: 'transparent' }}
                    onChange={e => patch(s.key, { sat: e.target.value })} />
                  <input style={{ ...S.inp, width: 68, fontFamily: 'monospace', fontSize: 11, padding: '3px 6px' }} value={s.sat}
                    onChange={e => { if (/^#[0-9a-fA-F]{0,6}$/.test(e.target.value)) patch(s.key, { sat: e.target.value }); }} />
                </label>
                {!isBuiltin && (
                  <button style={{ ...SB, color: '#ef4444', borderColor: '#ef4444' }} onClick={() => del(s.key)}>✕</button>
                )}
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, flexShrink: 0, cursor: 'pointer' }}>
                  <input type="checkbox" checked={enabled} onChange={e => patch(s.key, { enabled: e.target.checked })} />
                  {enabled ? 'Вкл' : 'Выкл'}
                </label>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--text-2)', flexShrink: 0 }}>Когда этот цвет:</span>
                <select style={{ ...S.inp, fontSize: 12, padding: '4px 8px', width: 'auto' }} value={s.rule.type}
                  onChange={e => {
                    const t = e.target.value as StageRule['type'];
                    const hasR = RULE_TYPE_OPTIONS.find(o => o.value === t)?.hasRange ?? false;
                    patchRule(s.key, { type: t, from: hasR ? (s.rule.from ?? 0) : null, to: hasR ? (s.rule.to ?? 10) : null });
                  }}>
                  {RULE_TYPE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                {rTypeOpt.hasRange && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 12 }}>
                      от <input type="number" style={{ ...S.inp, width: 52, padding: '3px 6px', fontSize: 12 }} value={s.rule.from ?? ''} placeholder="—"
                        onChange={e => patchRule(s.key, { from: e.target.value === '' ? null : Number(e.target.value) })} />
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 12 }}>
                      до <input type="number" style={{ ...S.inp, width: 52, padding: '3px 6px', fontSize: 12 }} value={s.rule.to ?? ''} placeholder="—"
                        onChange={e => patchRule(s.key, { to: e.target.value === '' ? null : Number(e.target.value) })} />
                    </label>
                  </>
                )}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 3 }}>{ruleDesc(s.rule)}</div>
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        <button style={S.editBtn} onClick={save} disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
        <button style={S.editBtn} onClick={addCustom}>+ Цвет</button>
        <button style={S.editBtn} onClick={() => setStages(STAGE_DEFAULTS_NEW.map((s, i) => ({ ...s, sort: i })))}>Сбросить</button>
      </div>

      {/* Проверить */}
      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '12px', background: 'var(--surface-2,#f8fafc)' }}>
        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>Проверить</div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            Всего: <input type="number" style={{ ...S.inp, width: 52, padding: '3px 6px', fontSize: 12 }} min={1} value={checkTotal}
              onChange={e => setCheckTotal(Math.max(1, Number(e.target.value)))} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            Сеанс №: <input type="number" style={{ ...S.inp, width: 52, padding: '3px 6px', fontSize: 12 }} min={1} value={checkN}
              onChange={e => setCheckN(Math.max(1, Number(e.target.value)))} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}>
            <input type="checkbox" checked={checkExtra} onChange={e => setCheckExtra(e.target.checked)} /> Доп. период
          </label>
          {checkResult ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <div style={{ width: 22, height: 22, borderRadius: 3, background: checkResult.bg, border: '1px solid var(--border)', position: 'relative', overflow: 'hidden', flexShrink: 0 }}>
                <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: checkResult.sat }} />
              </div>
              <span style={{ fontSize: 12, fontWeight: 600 }}>{checkResult.name}</span>
            </div>
          ) : <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Нет этапа</span>}
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 11 }}>
            <thead>
              <tr>
                <th style={{ padding: '2px 6px', textAlign: 'left', color: 'var(--text-2)', fontWeight: 600 }}>№</th>
                {CHECK_PLANS.map(p => <th key={p} style={{ padding: '2px 6px', color: 'var(--text-2)', fontWeight: 600 }}>{p}</th>)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: Math.max(...CHECK_PLANS) }, (_, i) => i + 1).map(n => (
                <tr key={n} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '2px 6px', color: 'var(--text-2)' }}>{n}</td>
                  {CHECK_PLANS.map(p => {
                    if (n > p) return <td key={p} />;
                    const r = calcStageFull(n, p, false, stages);
                    return (
                      <td key={p} style={{ padding: '2px 4px', textAlign: 'center' }}>
                        <div style={{ display: 'inline-flex', width: 16, height: 16, borderRadius: 2, background: r?.bg ?? 'var(--surface-muted,#f1f5f9)', border: '1px solid var(--border)', position: 'relative', overflow: 'hidden' }} title={r?.name ?? '—'}>
                          {r && <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 2, background: r.sat }} />}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ── CRM: Task Types ────────────────────────────────────────────────────────────

interface TaskTypeRow { id: string; name: string; is_active: boolean }

// ── Задачи (Канбан): Настройки колонок, меток, автоархив ─────────────────────
function TasksBoardSection() {
  const [columns, setColumns]     = useState<{id:string;name:string;color:string;sort:number;is_done:boolean;is_archived:boolean}[]>([]);
  const [labels, setLabels]       = useState<{id:string;name:string;color:string;sort:number;is_archived:boolean}[]>([]);
  const [autoArchiveDays, setAutoArchiveDays] = useState(0);
  const [loading, setLoading]     = useState(true);
  const [newColName, setNewColName]   = useState('');
  const [newLblName, setNewLblName]   = useState('');
  const [newLblColor, setNewLblColor] = useState('#02BDB6');
  const [saving, setSaving]       = useState(false);
  const [err, setErr]             = useState('');
  const [migrating, setMigrating] = useState(false);
  const [migrateResult, setMigrateResult] = useState<{added:number;already:number}|null>(null);
  const [migrateErr, setMigrateErr] = useState('');
  const { role } = useContext(PermContext);

  async function migrateChecklists() {
    setMigrating(true); setMigrateResult(null); setMigrateErr('');
    const r = await fetch('/kviz/api/manager/migrate-checklists', { method: 'POST', credentials: 'include' });
    const d = await r.json();
    setMigrating(false);
    if (!r.ok) { setMigrateErr(d.error || 'Ошибка'); return; }
    setMigrateResult(d);
  }

  async function load() {
    setLoading(true);
    const [colsRes, labelsRes, settingsRes] = await Promise.all([
      api('GET', '/kviz/api/tasks/columns'),
      api('GET', '/kviz/api/tasks/labels'),
      api('GET', '/kviz/api/tasks/settings'),
    ]);
    setColumns((colsRes.data as {columns:typeof columns}|null)?.columns ?? []);
    const rawLabels = labelsRes.data;
    setLabels((Array.isArray(rawLabels) ? rawLabels : []) as typeof labels);
    setAutoArchiveDays((settingsRes.data as {auto_archive_days?:number}|null)?.auto_archive_days ?? 0);
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function addColumn() {
    if (!newColName.trim()) return;
    setSaving(true);
    const r = await api('POST', '/kviz/api/tasks/columns', { name: newColName.trim() });
    setSaving(false);
    if (r.ok) { setNewColName(''); load(); } else setErr('Не удалось добавить');
  }

  async function addLabel() {
    if (!newLblName.trim()) return;
    setSaving(true);
    const r = await api('POST', '/kviz/api/tasks/labels', { name: newLblName.trim(), color: newLblColor });
    setSaving(false);
    if (r.ok) { setNewLblName(''); load(); } else setErr('Не удалось добавить');
  }

  async function archiveColumn(id: string) {
    await api('PATCH', `/kviz/api/tasks/columns/${id}`, { is_archived: true });
    load();
  }

  async function archiveLabel(id: string) {
    await api('PATCH', `/kviz/api/tasks/labels/${id}`, { is_archived: true });
    load();
  }

  async function saveAutoArchive(days: number) {
    await api('PATCH', '/kviz/api/tasks/settings', { auto_archive_days: days });
    setAutoArchiveDays(days);
  }

  if (loading) return <div style={{padding:16,color:'var(--text-2)'}}>Загрузка…</div>;

  const activeCols = columns.filter(c => !c.is_archived);
  const activeLbls = labels.filter(l => !l.is_archived);

  return (
    <div style={{display:'flex',flexDirection:'column',gap:24,maxWidth:640}}>
      {err && <div style={{color:'var(--danger,#EF4444)',fontSize:13}}>{err}</div>}

      {/* Columns */}
      <section>
        <h3 style={{margin:'0 0 8px',fontSize:14,fontWeight:700}}>
          Колонки доски
          <Tip id="tasks.settings.columns" style={{marginLeft:6}} />
        </h3>
        <div style={{display:'flex',flexDirection:'column',gap:6}}>
          {activeCols.map(c => (
            <div key={c.id} style={{display:'flex',alignItems:'center',gap:8,padding:'6px 10px',border:'1px solid var(--border)',borderRadius:8}}>
              <span style={{width:12,height:12,borderRadius:'50%',background:c.color||'var(--primary)',flexShrink:0}} />
              <span style={{flex:1,fontSize:13}}>{c.name}</span>
              {c.is_done && <span style={{fontSize:11,color:'var(--text-3)',background:'var(--border)',borderRadius:4,padding:'1px 5px'}}>Выполнено</span>}
              <button style={{background:'none',border:'none',cursor:'pointer',color:'var(--text-3)',padding:4}}
                onClick={() => archiveColumn(c.id)} title="Скрыть">✕</button>
            </div>
          ))}
        </div>
        <div style={{display:'flex',gap:8,marginTop:8,flexWrap:'wrap'}}>
          <input style={{flex:1,minWidth:140,padding:'6px 10px',border:'1.5px solid var(--border)',borderRadius:8,fontSize:13,fontFamily:'inherit',color:'var(--text)',background:'var(--input-bg)'}}
            placeholder="Название колонки" value={newColName} onChange={e=>setNewColName(e.target.value)}
            onKeyDown={e=>{if(e.key==='Enter')addColumn();}} />
          <button style={{padding:'6px 14px',background:'var(--primary)',color:'#fff',border:'none',borderRadius:8,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit',opacity:saving?0.5:1}}
            disabled={saving} onClick={addColumn}>+ Добавить</button>
        </div>
      </section>

      {/* Labels */}
      <section>
        <h3 style={{margin:'0 0 8px',fontSize:14,fontWeight:700}}>
          Метки
          <Tip id="tasks.settings.labels" style={{marginLeft:6}} />
        </h3>
        <div style={{display:'flex',flexDirection:'column',gap:6}}>
          {activeLbls.map(l => (
            <div key={l.id} style={{display:'flex',alignItems:'center',gap:8,padding:'6px 10px',border:'1px solid var(--border)',borderRadius:8}}>
              <span style={{width:12,height:12,borderRadius:4,background:l.color,flexShrink:0}} />
              <span style={{flex:1,fontSize:13}}>{l.name}</span>
              <button style={{background:'none',border:'none',cursor:'pointer',color:'var(--text-3)',padding:4}}
                onClick={() => archiveLabel(l.id)} title="Скрыть">✕</button>
            </div>
          ))}
        </div>
        <div style={{display:'flex',gap:8,marginTop:8,flexWrap:'wrap',alignItems:'center'}}>
          <input type="color" value={newLblColor} onChange={e=>setNewLblColor(e.target.value)}
            style={{width:32,height:32,border:'none',cursor:'pointer',borderRadius:4,padding:2}} />
          <input style={{flex:1,minWidth:120,padding:'6px 10px',border:'1.5px solid var(--border)',borderRadius:8,fontSize:13,fontFamily:'inherit',color:'var(--text)',background:'var(--input-bg)'}}
            placeholder="Название метки" value={newLblName} onChange={e=>setNewLblName(e.target.value)}
            onKeyDown={e=>{if(e.key==='Enter')addLabel();}} />
          <button style={{padding:'6px 14px',background:'var(--primary)',color:'#fff',border:'none',borderRadius:8,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit',opacity:saving?0.5:1}}
            disabled={saving} onClick={addLabel}>+ Добавить</button>
        </div>
      </section>

      {/* Auto-archive */}
      <section>
        <h3 style={{margin:'0 0 8px',fontSize:14,fontWeight:700}}>
          Автоархив
          <Tip id="tasks.settings.autoarchive" style={{marginLeft:6}} />
        </h3>
        <div style={{display:'flex',alignItems:'center',gap:12}}>
          <span style={{fontSize:13}}>Архивировать выполненные через</span>
          <input type="number" min={0} max={365} value={autoArchiveDays}
            onChange={e=>setAutoArchiveDays(Number(e.target.value))}
            onBlur={()=>saveAutoArchive(autoArchiveDays)}
            style={{width:60,padding:'4px 8px',border:'1.5px solid var(--border)',borderRadius:8,fontSize:13,fontFamily:'inherit',color:'var(--text)',background:'var(--input-bg)'}} />
          <span style={{fontSize:13}}>дней (0 — выключено)</span>
        </div>
      </section>

      {/* Migrate checklists — admin only */}
      {role === 'admin' && (
        <section>
          <h3 style={{margin:'0 0 6px',fontSize:14,fontWeight:700}}>
            Перенести чек-листы
            <Tip id="tasks.migrate_checklists" style={{marginLeft:6}} />
          </h3>
          <div style={{fontSize:13,color:'var(--text-2)',marginBottom:10}}>
            Создаёт повторяющиеся задачи из шаблонов чек-листа менеджера. Повторный запуск дублей не создаёт.
          </div>
          {migrateErr && <div style={{color:'var(--danger)',fontSize:13,marginBottom:8}}>{migrateErr}</div>}
          {migrateResult && (
            <div style={{background:'var(--success-soft)',border:'1px solid var(--success)',borderRadius:8,padding:'10px 14px',fontSize:13,marginBottom:10}}>
              Добавлено: <b>{migrateResult.added}</b> · Уже были: <b>{migrateResult.already}</b>
            </div>
          )}
          <button
            style={{padding:'7px 18px',background:'var(--primary)',color:'#fff',border:'none',borderRadius:8,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit',opacity:migrating?0.6:1}}
            disabled={migrating} onClick={migrateChecklists}>
            {migrating ? 'Переносим…' : 'Перенести чек-листы'}
          </button>
        </section>
      )}
    </div>
  );
}

function TaskTypesSection() {
  const [types, setTypes] = useState<TaskTypeRow[]>([]);
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<TaskTypeRow | null>(null);
  const [editName, setEditName] = useState('');

  async function load() {
    const { ok, data } = await api('GET', '/kviz/api/crm/task-types');
    if (ok && Array.isArray(data)) setTypes(data);
  }
  useEffect(() => { load(); }, []);

  async function create() {
    if (!newName.trim()) return;
    const { ok, data } = await api('POST', '/kviz/api/crm/task-types', { name: newName.trim() });
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    setNewName(''); load();
  }

  async function save() {
    if (!editing) return;
    const { ok, data } = await api('PATCH', `/kviz/api/crm/task-types/${editing.id}`, { name: editName });
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    setEditing(null); load();
  }

  async function del(id: string, name: string) {
    if (!await showConfirm(`Удалить тип «${name}»?`)) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/task-types/${id}`);
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    load();
  }

  return (
    <div style={S.section}>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <input style={{ ...S.inp, flex: 1 }} placeholder="Название типа задачи" value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && create()} />
        <button style={S.addBtn} onClick={create}>+ Тип</button>
      </div>
      <div style={S.list}>
        {types.map(t => (
          <div key={t.id} style={S.row}>
            {editing?.id === t.id ? (
              <>
                <input style={{ ...S.inp, flex: 1 }} value={editName} onChange={e => setEditName(e.target.value)} autoFocus onKeyDown={e => e.key === 'Enter' && save()} />
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={save}>Сохранить</button>
                  <button style={S.editBtn} onClick={() => setEditing(null)}>Отмена</button>
                </div>
              </>
            ) : (
              <>
                <span style={{ fontSize: 13, color: 'var(--text)' }}>{t.name}</span>
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={() => { setEditing(t); setEditName(t.name); }}>Изменить</button>
                  <button style={S.delBtn}  onClick={() => del(t.id, t.name)}>Удалить</button>
                </div>
              </>
            )}
          </div>
        ))}
        {types.length === 0 && <div style={S.empty}>Типы задач не созданы</div>}
      </div>
    </div>
  );
}

// ── CRM: Lost Reasons ──────────────────────────────────────────────────────────

interface LostReason { id: string; name: string; is_active: boolean }

function LostReasonsSection() {
  const [reasons, setReasons] = useState<LostReason[]>([]);
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<LostReason | null>(null);
  const [editName, setEditName] = useState('');

  async function load() {
    const { ok, data } = await api('GET', '/kviz/api/crm/lost-reasons');
    if (ok && Array.isArray(data)) setReasons(data);
  }
  useEffect(() => { load(); }, []);

  async function create() {
    if (!newName.trim()) return;
    const { ok, data } = await api('POST', '/kviz/api/crm/lost-reasons', { name: newName.trim() });
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    setNewName(''); load();
  }

  async function save() {
    if (!editing) return;
    const { ok, data } = await api('PATCH', `/kviz/api/crm/lost-reasons/${editing.id}`, { name: editName });
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    setEditing(null); load();
  }

  async function del(id: string, name: string) {
    if (!await showConfirm(`Удалить причину «${name}»?`)) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/lost-reasons/${id}`);
    if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    load();
  }

  return (
    <div style={S.section}>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <input style={{ ...S.inp, flex: 1 }} placeholder="Причина отказа" value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && create()} />
        <button style={S.addBtn} onClick={create}>+ Причина</button>
      </div>
      <div style={S.list}>
        {reasons.map(r => (
          <div key={r.id} style={S.row}>
            {editing?.id === r.id ? (
              <>
                <input style={{ ...S.inp, flex: 1 }} value={editName} onChange={e => setEditName(e.target.value)} autoFocus onKeyDown={e => e.key === 'Enter' && save()} />
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={save}>Сохранить</button>
                  <button style={S.editBtn} onClick={() => setEditing(null)}>Отмена</button>
                </div>
              </>
            ) : (
              <>
                <span style={{ fontSize: 13, color: 'var(--text)' }}>{r.name}</span>
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={() => { setEditing(r); setEditName(r.name); }}>Изменить</button>
                  <button style={S.delBtn}  onClick={() => del(r.id, r.name)}>Удалить</button>
                </div>
              </>
            )}
          </div>
        ))}
        {reasons.length === 0 && <div style={S.empty}>Причины не созданы</div>}
      </div>
    </div>
  );
}

// ── Expense Items (ЗРС) ───────────────────────────────────────────────────────

interface ExpenseItem { id: string; name: string; is_active: boolean; sort: number; kind?: string; code?: string | null; is_system?: boolean }

function ExpenseItemsSection() {
  const [items, setItems] = useState<ExpenseItem[]>([]);
  const [tab, setTab] = useState<'expense' | 'income'>('expense');
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<ExpenseItem | null>(null);
  const [editName, setEditName] = useState('');

  async function load() {
    const r = await fetch('/kviz/api/bp/expense-items?all=1', { credentials: 'include' });
    const d = await r.json() as ExpenseItem[] | { error: string };
    if (Array.isArray(d)) setItems(d);
    else if ('error' in d) setErr(d.error);
  }
  useEffect(() => { load(); }, []);

  async function create() {
    if (!newName.trim()) return;
    const r = await fetch('/kviz/api/bp/expense-items', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim(), kind: tab }),
    });
    const d = await r.json() as { error?: string };
    if (!r.ok) { setErr(d.error ?? 'Ошибка'); return; }
    setNewName(''); load();
  }

  async function save() {
    if (!editing) return;
    const r = await fetch(`/kviz/api/bp/expense-items/${editing.id}`, {
      method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: editName }),
    });
    const d = await r.json() as { error?: string };
    if (!r.ok) { setErr(d.error ?? 'Ошибка'); return; }
    setEditing(null); load();
  }

  async function archive(item: ExpenseItem) {
    if (item.is_system) { setErr('Системную статью нельзя архивировать'); return; }
    const r = await fetch(`/kviz/api/bp/expense-items/${item.id}`, {
      method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !item.is_active }),
    });
    if (!r.ok) { const d = await r.json() as { error?: string }; setErr(d.error ?? 'Ошибка'); return; }
    load();
  }

  // Show items matching current tab (fall back to all if kind not supported yet)
  const hasKind = items.some(i => i.kind);
  const visible = hasKind ? items.filter(i => (i.kind ?? 'expense') === tab) : items;

  return (
    <div style={S.section}>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      {hasKind && (
        <div style={{ display: 'flex', gap: 0, marginBottom: 12, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', width: 'fit-content' }}>
          {(['expense', 'income'] as const).map(k => (
            <button key={k} onClick={() => { setTab(k); setNewName(''); }} style={{ padding: '6px 20px', border: 'none', background: tab === k ? 'var(--primary)' : 'transparent', color: tab === k ? '#fff' : 'var(--text)', cursor: 'pointer', fontSize: 13, fontWeight: tab === k ? 600 : 400 }}>
              {k === 'expense' ? 'Расход (РКО)' : 'Приход (ПКО)'}
            </button>
          ))}
        </div>
      )}
      <Tip id="settings.items">
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <input style={{ ...S.inp, flex: 1 }} placeholder={tab === 'expense' ? 'Статья расхода' : 'Статья прихода'} value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && create()} />
          <button style={S.addBtn} onClick={create}>+ Статья</button>
        </div>
      </Tip>
      <div style={S.list}>
        {visible.map(item => (
          <div key={item.id} style={{ ...S.row, opacity: item.is_active ? 1 : 0.5 }}>
            {editing?.id === item.id ? (
              <>
                <input style={{ ...S.inp, flex: 1 }} value={editName} onChange={e => setEditName(e.target.value)} autoFocus onKeyDown={e => e.key === 'Enter' && save()} />
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={save}>Сохранить</button>
                  <button style={S.editBtn} onClick={() => setEditing(null)}>Отмена</button>
                </div>
              </>
            ) : (
              <>
                <span style={{ fontSize: 13, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  {item.is_system && <span title="Системная статья" style={{ color: 'var(--text-3)', fontSize: 11 }}>🔒</span>}
                  {item.name}{!item.is_active ? ' (архив)' : ''}
                </span>
                <div style={S.rowActions}>
                  {!item.is_system && <button style={S.editBtn} onClick={() => { setEditing(item); setEditName(item.name); }}>Изменить</button>}
                  {!item.is_system && <button style={S.editBtn} onClick={() => archive(item)}>{item.is_active ? 'В архив' : 'Восстановить'}</button>}
                </div>
              </>
            )}
          </div>
        ))}
        {visible.length === 0 && <div style={S.empty}>Статьи не созданы</div>}
      </div>
    </div>
  );
}

// ── CRM: Fitbase User Mapping ──────────────────────────────────────────────────

interface FbUser { id?: string; fitbase_user_id: number | null; fitbase_full_name: string | null; user_id: string | null }
interface AppUser { id: string; display_name: string }

function FbUsersSection() {
  const [fbNames, setFbNames]   = useState<string[]>([]);
  const [mapping, setMapping]   = useState<FbUser[]>([]);
  const [appUsers, setAppUsers] = useState<AppUser[]>([]);
  const [err, setErr]           = useState('');

  async function load() {
    const [n, m, u] = await Promise.all([
      api('GET', '/kviz/api/crm/fitbase-users'),
      api('GET', '/kviz/api/crm/fitbase-user-map'),
      api('GET', '/kviz/api/crm/app-users'),
    ]);
    if (n.ok) setFbNames(Array.isArray(n.data) ? n.data.map((x: { name: string }) => x.name) : []);
    if (m.ok) setMapping(Array.isArray(m.data) ? m.data : []);
    if (u.ok) setAppUsers(Array.isArray(u.data) ? u.data : []);
  }
  useEffect(() => { load(); }, []);

  async function setMap(fbName: string, appUserId: string) {
    const existing = mapping.find(m => m.fitbase_full_name === fbName);
    if (existing?.id) {
      const { ok, data } = await api('PATCH', `/kviz/api/crm/fitbase-user-map/${existing.id}`, { user_id: appUserId || null });
      if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    } else {
      const { ok, data } = await api('POST', '/kviz/api/crm/fitbase-user-map', { fitbase_full_name: fbName, user_id: appUserId || null });
      if (!ok) { setErr(data?.error ?? 'Ошибка'); return; }
    }
    load();
  }

  return (
    <div style={S.section}>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
        Сопоставьте менеджеров Fitbase с сотрудниками приложения.
      </div>
      <div style={S.list}>
        {fbNames.map(name => {
          const mapped = mapping.find(m => m.fitbase_full_name === name);
          return (
            <div key={name} style={S.row}>
              <span style={{ fontSize: 13, color: 'var(--text)', flex: 1 }}>{name}</span>
              <select
                style={{ padding: '5px 8px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', cursor: 'pointer' }}
                value={mapped?.user_id ?? ''}
                onChange={e => setMap(name, e.target.value)}
              >
                <option value="">— не назначен —</option>
                {appUsers.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
              </select>
            </div>
          );
        })}
        {fbNames.length === 0 && <div style={S.empty}>Нет менеджеров из Fitbase (выполните синхронизацию)</div>}
      </div>
    </div>
  );
}

// ── Scriptolog Settings ────────────────────────────────────────────────────────

interface ScriptPromo { id: string; name: string; valid_from: string | null; valid_to: string | null; is_active: boolean; rule_text: string | null; credit_text: string | null }
interface ScriptPackage { id: string; name: string; short_text: string | null; client_name: string | null; kind: string; price: number; visits: number; sessions_per_visit: number; tempo: number; validity_days: number | null; freeze_days: number; main_phase: string; mechanism: string[]; includes: string[]; excludes: string[]; payment_methods: string[]; goals: string[]; show_in_chat: boolean; sort: number; is_archived: boolean }
interface ScriptMaterial { key: string; kind: string; url: string | null; label: string | null }

const MATERIAL_LABELS: Record<string, string> = {
  video_trial: 'Видео пробного занятия', video_inbody: 'Видео InBody', memo: 'Памятка клиентки',
  gis2: 'Ссылка 2ГИС', guide_newbie: 'Гайд новичка', menu_pdf: 'Меню / питание', nutrition_chat: 'Чат по питанию',
};
const PAYMENT_OPTS = [{ v: 'cash', l: 'Нал' }, { v: 'card', l: 'Карта' }, { v: 'installment', l: 'Рассрочка' }, { v: 'bonus', l: 'Бонусы' }];
const GOAL_OPTS = [{ v: 'lose_weight', l: 'Похудеть' }, { v: 'zones', l: 'Зоны' }, { v: 'tone', l: 'Тонус' }, { v: 'cellulite', l: 'Целлюлит' }];

function ScriptMaterialsSub() {
  const [items, setItems] = useState<ScriptMaterial[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<ScriptMaterial>>({});
  const [err, setErr] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const load = useCallback(async () => {
    const r = await fetch('/api/scriptolog/settings/materials', { credentials: 'include' });
    if (r.ok) setItems(await r.json());
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!editing) return;
    setErr('');
    const { ok, data } = await api('PATCH', `/api/scriptolog/settings/materials/${editing}`, draft);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEditing(null); setDraft({}); load();
  }

  async function handleUpload(key: string, file: File) {
    setUploading(true); setErr('');
    try {
      const ab = await file.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const { ok, data } = await api('POST', `/api/scriptolog/settings/materials/${key}/upload`, {
        content_base64: btoa(binary), content_type: file.type, filename: file.name,
      });
      if (!ok) { setErr(data.error || 'Ошибка загрузки'); return; }
      load();
    } catch (e) { setErr(String(e)); } finally { setUploading(false); }
  }

  return (
    <div>
      {err && <div style={S.errBox}>{err}</div>}
      <div style={S.list}>
        {items.map(item => (
          <div key={item.key}>
            <div style={S.row}>
              <div>
                <span style={{ fontWeight: 600, fontSize: 13 }}>{MATERIAL_LABELS[item.key] ?? item.key}</span>
                <span style={S.meta}>{item.kind}{item.url ? ' · ' + item.url.slice(0, 50) + (item.url.length > 50 ? '…' : '') : ' · не задан'}</span>
              </div>
              <div style={S.rowActions}>
                <button style={S.editBtn} onClick={() => { setEditing(item.key); setDraft({ kind: item.kind, url: item.url ?? '', label: item.label ?? MATERIAL_LABELS[item.key] }); }}>✎</button>
                <button style={{ ...S.editBtn, fontSize: 11 }} onClick={() => fileRefs.current[item.key]?.click()} disabled={uploading}>↑ Файл</button>
                <input ref={el => { fileRefs.current[item.key] = el; }} type="file" style={{ display: 'none' }}
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(item.key, f); e.target.value = ''; }} />
              </div>
            </div>
            {editing === item.key && (
              <div style={{ padding: '10px 14px', background: 'var(--surface-2)', borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                  <Field label="Тип">
                    <select style={{ ...S.inp, padding: '7px 8px' }} value={draft.kind ?? 'link'} onChange={e => setDraft(d => ({ ...d, kind: e.target.value }))}>
                      <option value="link">Ссылка</option>
                      <option value="file">Файл</option>
                      <option value="video">Видео</option>
                    </select>
                  </Field>
                  <Field label="Подпись">
                    <input style={S.inp} value={draft.label ?? ''} onChange={e => setDraft(d => ({ ...d, label: e.target.value }))} />
                  </Field>
                </div>
                <Field label="URL / ссылка">
                  <input style={S.inp} value={draft.url ?? ''} onChange={e => setDraft(d => ({ ...d, url: e.target.value }))} placeholder="https://…" />
                </Field>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button style={S.saveBtn} onClick={save}>Сохранить</button>
                  <button style={S.cancelBtn} onClick={() => { setEditing(null); setDraft({}); }}>Отмена</button>
                </div>
              </div>
            )}
          </div>
        ))}
        {!items.length && <div style={S.empty}>Загрузка…</div>}
      </div>
    </div>
  );
}

function ScriptPromoSub() {
  const [promo, setPromo] = useState<ScriptPromo | null>(null);
  const [pkgs, setPkgs]   = useState<ScriptPackage[]>([]);
  const [editPromo, setEditPromo] = useState(false);
  const [editPkg, setEditPkg]     = useState<ScriptPackage | 'new' | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr]     = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const { ok, data } = await api('GET', '/api/scriptolog/settings/promo');
    if (ok) { setPromo(data.promo); setPkgs(Array.isArray(data.packages) ? data.packages : []); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function savePromo(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = {
      id: promo?.id,
      name: fd.get('name'), valid_from: fd.get('valid_from') || null, valid_to: fd.get('valid_to') || null,
      is_active: fd.get('is_active') === 'on', rule_text: fd.get('rule_text') || null, credit_text: fd.get('credit_text') || null,
    };
    const { ok, data } = await api('PUT', '/api/scriptolog/settings/promo', body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEditPromo(false); load();
  }

  async function savePkg(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const payments = PAYMENT_OPTS.map(o => o.v).filter(v => fd.get('pm_' + v) === 'on');
    const goals    = GOAL_OPTS.map(o => o.v).filter(v => fd.get('goal_' + v) === 'on');
    const toArr    = (s: FormDataEntryValue | null) => s ? String(s).split('\n').map(l => l.trim()).filter(Boolean) : [];
    const body = {
      name: fd.get('name'), short_text: fd.get('short_text') || null, client_name: fd.get('client_name') || null,
      kind: fd.get('kind'), price: fd.get('price'), visits: fd.get('visits'), sessions_per_visit: fd.get('sessions_per_visit'),
      tempo: fd.get('tempo'), validity_days: fd.get('validity_days') || null, freeze_days: fd.get('freeze_days') || 0,
      main_phase: fd.get('main_phase'),
      mechanism: toArr(fd.get('mechanism')), includes: toArr(fd.get('includes')), excludes: toArr(fd.get('excludes')),
      payment_methods: payments, goals, show_in_chat: fd.get('show_in_chat') === 'on', sort: fd.get('sort') || 0,
    };
    const isNew = editPkg === 'new';
    const url = isNew ? '/api/scriptolog/settings/packages' : `/api/scriptolog/settings/packages/${(editPkg as ScriptPackage).id}`;
    const { ok, data } = await api(isNew ? 'POST' : 'PATCH', url, body);
    setLoading(false);
    if (!ok) { setErr(data.error || 'Ошибка'); return; }
    setEditPkg(null); load();
  }

  const visiblePkgs = showArchived ? pkgs : pkgs.filter(p => !p.is_archived);

  return (
    <div>
      <div style={{ ...S.subheader, marginBottom: 10 }}>
        <span style={S.subTitle}>Текущая акция</span>
        <button style={S.editBtn} onClick={() => { setEditPromo(true); setErr(''); }}>✎ Изменить</button>
      </div>
      {promo ? (
        <div style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', padding: '12px 16px', marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>{promo.name}</div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
            {promo.valid_from ? promo.valid_from.slice(0, 10) : '—'} → {promo.valid_to ? promo.valid_to.slice(0, 10) : '∞'}
            {' · '}{promo.is_active ? <span style={{ color: 'var(--success)', fontWeight: 600 }}>Активна</span> : <span style={{ color: 'var(--text-3)' }}>Неактивна</span>}
          </div>
          {promo.rule_text && <div style={{ fontSize: 12, color: 'var(--text)', marginTop: 6 }}>{promo.rule_text}</div>}
        </div>
      ) : (
        <div style={{ ...S.empty, marginBottom: 16, background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)' }}>Акция не настроена</div>
      )}

      <div style={{ ...S.subheader, marginTop: 16 }}>
        <span style={S.subTitle}>Пакеты</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived(p => !p)} />
          <button style={S.addBtn} onClick={() => { setEditPkg('new'); setErr(''); }}>+ Добавить</button>
        </div>
      </div>
      <div style={S.list}>
        {visiblePkgs.map(p => (
          <div key={p.id} style={{ ...S.row, opacity: p.is_archived ? 0.6 : 1 }}>
            <div>
              <span style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</span>
              {p.is_archived && <span style={S.badge}>архив</span>}
              <span style={S.meta}>{p.kind.toUpperCase()} · {p.price.toLocaleString('ru')} ₸ · {p.visits} виз.</span>
            </div>
            <div style={S.rowActions}>
              <button style={S.editBtn} onClick={() => { setEditPkg(p); setErr(''); }}>✎</button>
              {!p.is_archived && <button style={S.editBtn} onClick={() => api('PATCH', `/api/scriptolog/settings/packages/${p.id}/archive`, {}).then(load)}>В архив</button>}
            </div>
          </div>
        ))}
        {!visiblePkgs.length && <div style={S.empty}>Нет пакетов</div>}
      </div>

      {editPromo && (
        <Modal title="Редактировать акцию" onClose={() => { setEditPromo(false); setErr(''); }}>
          <form onSubmit={savePromo}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название акции *"><input style={S.inp} name="name" required defaultValue={promo?.name ?? ''} /></Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Начало"><input style={S.inp} name="valid_from" type="date" defaultValue={promo?.valid_from?.slice(0, 10) ?? ''} /></Field>
              <Field label="Конец"><input style={S.inp} name="valid_to" type="date" defaultValue={promo?.valid_to?.slice(0, 10) ?? ''} /></Field>
            </div>
            <Field label="Текст правил"><textarea style={{ ...S.inp, height: 60, resize: 'vertical' }} name="rule_text" defaultValue={promo?.rule_text ?? ''} /></Field>
            <Field label="Текст рассрочки"><textarea style={{ ...S.inp, height: 60, resize: 'vertical' }} name="credit_text" defaultValue={promo?.credit_text ?? ''} /></Field>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 16 }}>
              <input type="checkbox" name="is_active" defaultChecked={promo?.is_active ?? true} /> Активна
            </label>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditPromo(false); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}

      {editPkg && (
        <Modal title={editPkg === 'new' ? 'Новый пакет' : 'Редактировать пакет'} onClose={() => { setEditPkg(null); setErr(''); }}>
          <form onSubmit={savePkg} style={{ maxHeight: '78vh', overflowY: 'auto', paddingRight: 4 }}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название *"><input style={S.inp} name="name" required defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).name} /></Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Короткая строка"><input style={S.inp} name="short_text" defaultValue={editPkg === 'new' ? '' : ((editPkg as ScriptPackage).short_text ?? '')} /></Field>
              <Field label="Название для клиента"><input style={S.inp} name="client_name" defaultValue={editPkg === 'new' ? '' : ((editPkg as ScriptPackage).client_name ?? '')} /></Field>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Тип">
                <select style={{ ...S.inp, padding: '9px 8px' }} name="kind" defaultValue={editPkg === 'new' ? 'vacu' : (editPkg as ScriptPackage).kind}>
                  <option value="vacu">VACU</option>
                  <option value="cross">CROSS</option>
                </select>
              </Field>
              <Field label="Основная фаза">
                <select style={{ ...S.inp, padding: '9px 8px' }} name="main_phase" defaultValue={editPkg === 'new' ? 'vacu_fixed' : (editPkg as ScriptPackage).main_phase}>
                  <option value="vacu_fixed">Фиксированная VACU</option>
                  <option value="choice">Выбор клиентки</option>
                </select>
              </Field>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <Field label="Цена ₸ *"><input style={S.inp} name="price" type="number" min="0" required defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).price} /></Field>
              <Field label="Визитов"><input style={S.inp} name="visits" type="number" min="0" defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).visits} /></Field>
              <Field label="Сеансов/визит"><input style={S.inp} name="sessions_per_visit" type="number" min="0" defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).sessions_per_visit} /></Field>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <Field label="Темп (нед)">
                <select style={{ ...S.inp, padding: '9px 8px' }} name="tempo" defaultValue={editPkg === 'new' ? '2' : String((editPkg as ScriptPackage).tempo)}>
                  <option value="2">2/нед</option>
                  <option value="3">3/нед</option>
                </select>
              </Field>
              <Field label="Срок (дн)"><input style={S.inp} name="validity_days" type="number" min="1" defaultValue={editPkg === 'new' ? '' : ((editPkg as ScriptPackage).validity_days ?? '')} /></Field>
              <Field label="Заморозка (дн)"><input style={S.inp} name="freeze_days" type="number" min="0" defaultValue={editPkg === 'new' ? '0' : (editPkg as ScriptPackage).freeze_days} /></Field>
            </div>
            <Field label="Механизм (каждое по новой строке)"><textarea style={{ ...S.inp, height: 56, resize: 'vertical' }} name="mechanism" defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).mechanism.join('\n')} /></Field>
            <Field label="Что включено"><textarea style={{ ...S.inp, height: 56, resize: 'vertical' }} name="includes" defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).includes.join('\n')} /></Field>
            <Field label="Что нельзя"><textarea style={{ ...S.inp, height: 56, resize: 'vertical' }} name="excludes" defaultValue={editPkg === 'new' ? '' : (editPkg as ScriptPackage).excludes.join('\n')} /></Field>
            <Field label="Оплата">
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' as const }}>
                {PAYMENT_OPTS.map(o => (
                  <label key={o.v} style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" name={'pm_' + o.v} defaultChecked={editPkg !== 'new' && (editPkg as ScriptPackage).payment_methods.includes(o.v)} /> {o.l}
                  </label>
                ))}
              </div>
            </Field>
            <Field label="Цели">
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' as const }}>
                {GOAL_OPTS.map(o => (
                  <label key={o.v} style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" name={'goal_' + o.v} defaultChecked={editPkg !== 'new' && (editPkg as ScriptPackage).goals.includes(o.v)} /> {o.l}
                  </label>
                ))}
              </div>
            </Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Порядок"><input style={S.inp} name="sort" type="number" defaultValue={editPkg === 'new' ? '0' : (editPkg as ScriptPackage).sort} /></Field>
              <div style={{ paddingTop: 20 }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" name="show_in_chat" defaultChecked={editPkg === 'new' ? true : (editPkg as ScriptPackage).show_in_chat} /> Показывать в чате
                </label>
              </div>
            </div>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditPkg(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn} disabled={loading}>{loading ? '…' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function TokenStatusBlock() {
  const [status, setStatus] = useState<{ has_token: boolean; updated_at: string | null; updated_by: string | null } | null>(null);
  const [showHint, setShowHint] = useState(false);

  useEffect(() => {
    fetch('/api/scriptolog/settings/token-status', { credentials: 'include' })
      .then(r => r.json()).then(setStatus).catch(() => {});
  }, []);

  const fmtDate = (iso: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleString('ru', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
  };

  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>EasyChat-токен</div>
      {status == null
        ? <span style={{ color: 'var(--text-3)' }}>загрузка…</span>
        : status.has_token
          ? <span style={{ color: 'var(--success)' }}>✅ есть, обновлён {fmtDate(status.updated_at)}{status.updated_by ? ` (${status.updated_by})` : ''}</span>
          : <span style={{ color: 'var(--danger)' }}>❌ не задан</span>
      }
      <button style={{ ...S.csvBtn, marginLeft: 12, fontSize: 12 }} onClick={() => setShowHint(!showHint)}>Обновить</button>
      {showHint && (
        <div style={{ marginTop: 8, padding: '8px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, color: 'var(--text-2)' }}>
          Откройте расширение «Скриптолог SlimWay» в Chrome, пока открыт чат EasyChat.<br/>
          Если токен не обновился — перезагрузите расширение: <b>chrome://extensions → ↺</b> рядом со «Скриптолог SlimWay».
        </div>
      )}
    </div>
  );
}

function ScriptologSection() {
  type Sub = 'token' | 'promo' | 'materials';
  const [sub, setSub] = useState<Sub>('token');
  return (
    <div style={S.section}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        <button style={{ ...S.subNavBtn, ...(sub === 'token'     ? S.subNavActive : {}) }} onClick={() => setSub('token')}>EasyChat-токен</button>
        <button style={{ ...S.subNavBtn, ...(sub === 'promo'     ? S.subNavActive : {}) }} onClick={() => setSub('promo')}>Акция и пакеты</button>
        <button style={{ ...S.subNavBtn, ...(sub === 'materials' ? S.subNavActive : {}) }} onClick={() => setSub('materials')}>Материалы</button>
      </div>
      {sub === 'token'     && <TokenStatusBlock />}
      {sub === 'promo'     && <ScriptPromoSub />}
      {sub === 'materials' && <ScriptMaterialsSub />}
    </div>
  );
}

// ── Control Settings ───────────────────────────────────────────────────────────

function NameMapEditor({ value, onChange }: { value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const entries = Object.entries(value);
  function set(idx: number, k: string, v: string) {
    const next = [...entries];
    next[idx] = [k, v];
    onChange(Object.fromEntries(next.filter(([key]) => key.trim())));
  }
  function remove(idx: number) {
    const next = entries.filter((_, i) => i !== idx);
    onChange(Object.fromEntries(next));
  }
  return (
    <div style={{ marginBottom: 12 }}>
      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>
        Карта имён (Fitbase → отображаемое)
      </label>
      {entries.map(([k, v], i) => (
        <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
          <input style={{ flex: 1, padding: '5px 8px', border: '1.5px solid var(--input-border)', borderRadius: 6, fontSize: 12 }}
            placeholder="Имя в Fitbase" value={k} onChange={e => set(i, e.target.value, v)} />
          <span style={{ alignSelf: 'center', color: 'var(--text-3)', fontSize: 14 }}>→</span>
          <input style={{ flex: 1, padding: '5px 8px', border: '1.5px solid var(--input-border)', borderRadius: 6, fontSize: 12 }}
            placeholder="Отображаемое" value={v} onChange={e => set(i, k, e.target.value)} />
          <button style={{ padding: '4px 8px', border: 'none', borderRadius: 6, background: 'var(--danger-soft)', color: 'var(--danger)', cursor: 'pointer', fontSize: 13 }}
            onClick={() => remove(i)}>✕</button>
        </div>
      ))}
      <button style={{ marginTop: 4, padding: '4px 10px', border: '1px dashed var(--border)', borderRadius: 6, background: 'none', color: 'var(--text-2)', cursor: 'pointer', fontSize: 12 }}
        onClick={() => onChange({ ...value, '': '' })}>+ Добавить</button>
    </div>
  );
}

interface ControlCfg {
  enabled: boolean; alerts_to_agent: boolean; show_to_managers: boolean;
  fix_rate: number; standard_price: number;
  open_time: string; close_time_weekday: string; close_time_weekend: string; fix_deadline_time: string;
  s1_enabled: boolean; s1_contact_minutes: number; s1_grace_count: number; s1_grace_max_minutes: number;
  s2_enabled: boolean; s2_random_per_shift: number; s2_unreviewed_counts: boolean;
  s3_enabled: boolean; s3_task_max_days: number; s3_booked_stage_ids: string[]; s3_checks: string[];
  staff_name_map: Record<string, string>; name_stop_words: string[];
  session_minutes: number; s3_after_minutes: number;
  s4_enabled: boolean; s4_sessions_left: number; s4_ended_contact_days: number; s4_no_visit_days: number; s4_retry_days: number; s4_checks: string[];
  s5_enabled: boolean; s5_mark_minutes: number; s5_checks: string[];
  show_my_shift: boolean;
  arrive_before_minutes: number;
  checkin_mobile_hidden_positions: string[];
}

const S3_CHECKS = ['s3_no_source','s3_no_manager','s3_no_task','s3_no_lost_reason','s3_bad_comment','s3_no_client_card','s3_no_booking','s3_no_next_step','s3_client_fields','s3_bad_name'];
const S3_LABELS: Record<string,string> = {
  s3_no_source: 'Нет источника', s3_no_manager: 'Нет менеджера',
  s3_no_task: 'Нет задачи', s3_no_lost_reason: 'Нет причины отказа', s3_bad_comment: 'Комментарий не по шаблону',
  s3_no_client_card: 'Нет карточки клиента в Fitbase', s3_no_booking: 'Нет записи и нет задачи',
  s3_no_next_step: 'Нет шага после пробного', s3_client_fields: 'Неполная карточка после покупки',
  s3_bad_name: 'Служебное/неполное имя',
};
const S4_CHECKS = ['s4_ending','s4_ended','s4_no_visits','s4_task_overdue'];
const S4_LABELS: Record<string,string> = {
  s4_ending: 'Заканчивается абонемент', s4_ended: 'Истёк абонемент',
  s4_no_visits: 'Нет визитов N дней', s4_task_overdue: 'Просроченные задачи',
};
const S5_CHECKS = ['s5_unmarked','s5_no_abonement','s5_expired_abonement'];
const S5_LABELS: Record<string,string> = {
  s5_unmarked: 'Не отмечены вовремя', s5_no_abonement: 'Без абонемента',
  s5_expired_abonement: 'По истёкшему абонементу',
};

function CheckList({ checks, labels, value, onChange }: {
  checks: string[]; labels: Record<string,string>; value: string[]; onChange: (v: string[]) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {checks.map(c => (
        <label key={c} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={value.includes(c)} onChange={e => {
            onChange(e.target.checked ? [...value, c] : value.filter(x => x !== c));
          }} />
          {labels[c] ?? c}
        </label>
      ))}
    </div>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, cursor: 'pointer', marginBottom: 10 }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} style={{ width: 16, height: 16 }} />
      {label}
    </label>
  );
}

function NumField({ label, value, onChange, min, max }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>{label}</label>
      <input type="number" value={value} min={min} max={max}
        onChange={e => onChange(Number(e.target.value))}
        style={{ width: '100%', padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }} />
    </div>
  );
}

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>{label}</label>
      <input type="time" value={value} onChange={e => onChange(e.target.value)}
        style={{ width: '100%', padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }} />
    </div>
  );
}

// ── Control 2.0 line versions constructor ─────────────────────────────────────

interface LineCheckCfg { key: string; type: string; params: Record<string, unknown>; enabled: boolean }
interface LinePointCfg { key: string; title: string; description: string; enabled: boolean; order: number; checks: LineCheckCfg[] }
interface LineConfig {
  fixed_pay: number; point_price: number; max_variable: number;
  formula: 'forgive_then_all' | 'per_point';
  forgive_count: number;
  finalize: 'next_morning' | 'after_review';
  review_auto_days: number;
  points: LinePointCfg[];
}
interface LineVersion { id: string; role: string; effective_from: string; config: LineConfig; created_at: string }
type C2Role = 'call_center' | 'consultant';

const ROLE_LABELS: Record<C2Role, string> = { call_center: 'Call center', consultant: 'Консультант' };
const FORMULA_LABELS: Record<string, string> = { forgive_then_all: 'Прощение + полный вычет', per_point: 'По пунктам' };
const FINALIZE_LABELS: Record<string, string> = { next_morning: 'Утром следующего дня', after_review: 'После проверки ОКК' };

function ControlLinesSection() {
  const [role, setRole] = useState<C2Role>('call_center');
  const [versions, setVersions] = useState<LineVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<LineConfig | null>(null);
  const [savingDate, setSavingDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  const tabStyle = (active: boolean): React.CSSProperties => ({
    padding: '8px 16px', border: 'none', background: 'none', cursor: 'pointer',
    fontSize: 13, fontWeight: active ? 700 : 500,
    color: active ? 'var(--primary)' : 'var(--text-2)',
    borderBottom: active ? '2px solid var(--primary)' : '2px solid transparent',
  });

  async function loadVersions(r: C2Role) {
    setLoading(true);
    const resp = await fetch(`/kviz/api/control2/versions/${r}`, { credentials: 'include' });
    const data = await resp.json();
    setVersions(Array.isArray(data) ? data : []);
    setLoading(false);
  }

  useEffect(() => { loadVersions(role); }, [role]);

  function startEdit(v?: LineVersion) {
    setErr(''); setOk('');
    if (v) {
      setDraft(JSON.parse(JSON.stringify(v.config)));
    } else if (versions.length > 0) {
      setDraft(JSON.parse(JSON.stringify(versions[0].config)));
    } else {
      setDraft({
        fixed_pay: 10000, point_price: 1000, max_variable: 5000,
        formula: 'per_point', forgive_count: 0,
        finalize: 'next_morning', review_auto_days: 7,
        points: [],
      });
    }
    setSavingDate(new Date().toISOString().slice(0, 10));
  }

  async function save() {
    if (!draft || !savingDate) return;
    setSaving(true); setErr(''); setOk('');
    const resp = await fetch(`/kviz/api/control2/versions/${role}`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ effective_from: savingDate, config: draft }),
    });
    const data = await resp.json();
    setSaving(false);
    if (!resp.ok) { setErr(data.error || 'Ошибка'); return; }
    setOk(`Версия от ${savingDate} сохранена`);
    setDraft(null);
    loadVersions(role);
  }

  function setDraftField<K extends keyof LineConfig>(key: K, val: LineConfig[K]) {
    setDraft(d => d ? { ...d, [key]: val } : d);
  }

  function togglePoint(idx: number) {
    if (!draft) return;
    const pts = [...draft.points];
    pts[idx] = { ...pts[idx], enabled: !pts[idx].enabled };
    setDraftField('points', pts);
  }

  function toggleCheck(pi: number, ci: number) {
    if (!draft) return;
    const pts = [...draft.points];
    const checks = [...pts[pi].checks];
    checks[ci] = { ...checks[ci], enabled: !checks[ci].enabled };
    pts[pi] = { ...pts[pi], checks };
    setDraftField('points', pts);
  }

  const fmtMoney = (n: number) => n.toLocaleString('ru-KZ') + ' ₸';

  return (
    <div style={S.section}>
      <div style={{ borderBottom: '1px solid var(--border)', display: 'flex', marginBottom: 20 }}>
        {(['call_center', 'consultant'] as C2Role[]).map(r => (
          <button key={r} style={tabStyle(role === r)} onClick={() => { setRole(r); setDraft(null); setErr(''); setOk(''); }}>
            {ROLE_LABELS[r]}
          </button>
        ))}
      </div>

      {/* Version list */}
      {loading && <div style={{ color: 'var(--text-3)', padding: '12px 0' }}>Загрузка…</div>}
      {!loading && versions.length === 0 && (
        <div style={{ color: 'var(--text-3)', fontSize: 13, marginBottom: 12 }}>Версий нет — будет создана версия по умолчанию при первом запуске движка.</div>
      )}
      {!loading && versions.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Версии</div>
          {versions.map((v, i) => (
            <div key={v.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 10px', background: i === 0 ? 'var(--success-soft)' : 'var(--surface-2)', borderRadius: 7, marginBottom: 6, border: '1px solid var(--border)', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, fontSize: 13 }}>с {v.effective_from}</span>
              {i === 0 && <span style={{ background: 'var(--primary)', color: 'var(--on-primary)', fontSize: 11, borderRadius: 4, padding: '1px 7px' }}>текущая</span>}
              <span style={{ color: 'var(--text-2)', fontSize: 12 }}>
                фикс {fmtMoney(v.config.fixed_pay)} · перем. {fmtMoney(v.config.max_variable)} · {FORMULA_LABELS[v.config.formula]}
              </span>
              <button style={{ ...S.editBtn, marginLeft: 'auto' }} onClick={() => startEdit(v)}>Редактировать</button>
            </div>
          ))}
        </div>
      )}

      <button style={S.addBtn} onClick={() => startEdit()}>+ Новая версия</button>

      {/* Draft editor */}
      {draft && (
        <div style={{ marginTop: 20, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>Редактор черновика</div>

          {err && <div style={S.errBox}>{err}</div>}
          {ok  && <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 7, padding: '8px 12px', fontSize: 13, color: 'var(--success)', marginBottom: 12 }}>{ok}</div>}

          {/* Money fields */}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
            {([['fixed_pay', 'Фикс (₸)'], ['max_variable', 'Макс. переменная (₸)'], ['point_price', 'Цена пункта (₸)']] as [keyof LineConfig, string][]).map(([k, label]) => (
              <div key={k} style={{ flex: '1 1 140px', minWidth: 120 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>{label}</label>
                <input type="number" min={0} style={{ ...S.inp, width: '100%' }}
                  value={String(draft[k])}
                  onChange={e => setDraftField(k as 'fixed_pay', Number(e.target.value))} />
              </div>
            ))}
          </div>

          {/* Formula */}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={{ flex: '1 1 180px' }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>Формула</label>
              <select style={{ ...S.inp, width: '100%' }} value={draft.formula} onChange={e => setDraftField('formula', e.target.value as 'forgive_then_all' | 'per_point')}>
                <option value="forgive_then_all">Прощение + полный вычет</option>
                <option value="per_point">По пунктам</option>
              </select>
            </div>
            {draft.formula === 'forgive_then_all' && (
              <div style={{ flex: '1 1 120px', minWidth: 100 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>Прощается нарушений</label>
                <input type="number" min={0} max={10} style={{ ...S.inp, width: '100%' }}
                  value={String(draft.forgive_count)}
                  onChange={e => setDraftField('forgive_count', Number(e.target.value))} />
              </div>
            )}
            <div style={{ flex: '1 1 180px' }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>Итог окончателен</label>
              <select style={{ ...S.inp, width: '100%' }} value={draft.finalize} onChange={e => setDraftField('finalize', e.target.value as 'next_morning' | 'after_review')}>
                <option value="next_morning">Утром следующего дня</option>
                <option value="after_review">После проверки ОКК</option>
              </select>
            </div>
            <div style={{ flex: '1 1 140px', minWidth: 100 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>Авто-зачёт ОКК (дней)</label>
              <input type="number" min={1} max={30} style={{ ...S.inp, width: '100%' }}
                value={String(draft.review_auto_days)}
                onChange={e => setDraftField('review_auto_days', Number(e.target.value))} />
            </div>
          </div>

          {/* Points list */}
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8 }}>Пункты</div>
            {draft.points.map((pt, pi) => (
              <div key={pt.key} style={{ background: 'var(--surface-2)', borderRadius: 8, border: '1px solid var(--border)', padding: '10px 14px', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <input type="checkbox" checked={pt.enabled} onChange={() => togglePoint(pi)}
                    style={{ width: 16, height: 16, accentColor: 'var(--primary)', cursor: 'pointer' }} />
                  <span style={{ fontWeight: 600, fontSize: 13, flex: 1 }}>{pt.title}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-3)' }}>#{pt.order}</span>
                </div>
                {pt.description && <div style={{ fontSize: 12, color: 'var(--text-2)', margin: '4px 0 6px 24px' }}>{pt.description}</div>}
                <div style={{ marginLeft: 24 }}>
                  {pt.checks.map((ch, ci) => (
                    <div key={ch.key} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2 }}>
                      <input type="checkbox" checked={ch.enabled} onChange={() => toggleCheck(pi, ci)}
                        style={{ width: 14, height: 14, accentColor: 'var(--accent)', cursor: 'pointer' }} />
                      <span style={{ fontSize: 12, color: 'var(--text)' }}>{ch.type}</span>
                      {Object.keys(ch.params).length > 0 && (
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          ({Object.entries(ch.params).map(([k, v]) => `${k}=${v}`).join(', ')})
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Save with date */}
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 3 }}>Действует с даты</label>
              <input type="date" style={{ ...S.inp, width: '100%' }} value={savingDate} onChange={e => setSavingDate(e.target.value)} />
            </div>
            <button style={{ ...S.addBtn, minWidth: 160 }} disabled={saving} onClick={save}>
              {saving ? 'Сохранение…' : 'Сохранить с даты…'}
            </button>
            <button style={{ ...S.delBtn, background: 'none', color: 'var(--text-2)', border: '1px solid var(--border)' }} onClick={() => { setDraft(null); setErr(''); setOk(''); }}>
              Отмена
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ControlSettingsSection() {
  const [cfg, setCfg] = useState<ControlCfg | null>(null);
  const [stages, setStages] = useState<{ id: string; name: string }[]>([]);
  const [positions, setPositions] = useState<{ id: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState(false);

  useEffect(() => {
    Promise.all([
      fetch('/kviz/api/control/settings', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/control/funnel-stages', { credentials: 'include' }).then(r => r.json()),
      fetch('/api/positions', { credentials: 'include' }).then(r => r.ok ? r.json() : []),
    ]).then(([c, s, p]) => {
      setCfg(c as ControlCfg);
      setStages(Array.isArray(s) ? s : []);
      setPositions(Array.isArray(p) ? (p as { id: string; name: string; is_archived?: boolean }[]).filter(x => !x.is_archived) : []);
    });
  }, []);

  async function save() {
    if (!cfg) return;
    setSaving(true); setErr(''); setOk(false);
    const { ok: success, data } = await api('PUT', '/kviz/api/control/settings', cfg);
    setSaving(false);
    if (!success) { setErr(data.error || 'Ошибка'); } else setOk(true);
  }

  if (!cfg) return <div style={S.section}><div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div></div>;

  function patch(p: Partial<ControlCfg>) { setCfg(prev => prev ? { ...prev, ...p } : prev); setOk(false); }

  const grpStyle: React.CSSProperties = { background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', padding: '14px 16px', marginBottom: 16 };
  const grpTitle: React.CSSProperties = { fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 12 };
  const twoCol: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' };

  return (
    <div style={{ ...S.section, maxWidth: 640 }}>
      {err && <div style={S.errBox}>{err}</div>}
      {ok  && <div style={{ ...S.errBox, background: 'var(--success-soft)', color: 'var(--success)' }}>Сохранено</div>}

      {/* General */}
      <div style={grpStyle}>
        <div style={grpTitle}>Общие</div>
        <ToggleRow label="Включено" checked={cfg.enabled} onChange={v => patch({ enabled: v })} />
        <ToggleRow label="Тревоги в овчарку (сейчас выкл)" checked={cfg.alerts_to_agent} onChange={v => patch({ alerts_to_agent: v })} />
        <ToggleRow label="Показывать результаты менеджерам (сейчас выкл)" checked={cfg.show_to_managers} onChange={v => patch({ show_to_managers: v })} />
        <div style={twoCol}>
          <NumField label="Фикс за смену ₸" value={cfg.fix_rate} onChange={v => patch({ fix_rate: v })} min={0} max={1000000} />
          <NumField label="Цена стандарта ₸" value={cfg.standard_price} onChange={v => patch({ standard_price: v })} min={0} max={100000} />
        </div>
        <div style={twoCol}>
          <TimeField label="Открытие" value={cfg.open_time} onChange={v => patch({ open_time: v })} />
          <TimeField label="Срок исправления" value={cfg.fix_deadline_time} onChange={v => patch({ fix_deadline_time: v })} />
        </div>
        <div style={twoCol}>
          <TimeField label="Закрытие пн–пт" value={cfg.close_time_weekday} onChange={v => patch({ close_time_weekday: v })} />
          <TimeField label="Закрытие сб–вс" value={cfg.close_time_weekend} onChange={v => patch({ close_time_weekend: v })} />
        </div>
      </div>

      {/* S1 */}
      <div style={grpStyle}>
        <div style={grpTitle}>№1 Скорость первого контакта</div>
        <ToggleRow label="Включён" checked={cfg.s1_enabled} onChange={v => patch({ s1_enabled: v })} />
        <div style={twoCol}>
          <NumField label="Минут на первый контакт" value={cfg.s1_contact_minutes} onChange={v => patch({ s1_contact_minutes: v })} min={1} max={240} />
          <NumField label="Опозданий прощается за смену" value={cfg.s1_grace_count} onChange={v => patch({ s1_grace_count: v })} min={0} max={10} />
        </div>
        <NumField label="Макс. мин. прощаемого опоздания" value={cfg.s1_grace_max_minutes} onChange={v => patch({ s1_grace_max_minutes: v })} min={1} max={240} />
      </div>

      {/* S2 */}
      <div style={grpStyle}>
        <div style={grpTitle}>№2 Качество диалога</div>
        <ToggleRow label="Включён" checked={cfg.s2_enabled} onChange={v => patch({ s2_enabled: v })} />
        <NumField label="Случайных диалогов за смену" value={cfg.s2_random_per_shift} onChange={v => patch({ s2_random_per_shift: v })} min={0} max={20} />
        <ToggleRow label="Не проверено = выполнено" checked={cfg.s2_unreviewed_counts} onChange={v => patch({ s2_unreviewed_counts: v })} />
      </div>

      {/* S3 */}
      <div style={grpStyle}>
        <div style={grpTitle}>№3 Карточка заявки</div>
        <ToggleRow label="Включён" checked={cfg.s3_enabled} onChange={v => patch({ s3_enabled: v })} />
        <NumField label="Макс. дней до срока задачи" value={cfg.s3_task_max_days} onChange={v => patch({ s3_task_max_days: v })} min={1} max={30} />
        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Этапы «Записан» (мультивыбор)</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {stages.map(st => (
              <label key={st.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox"
                  checked={cfg.s3_booked_stage_ids.includes(st.id)}
                  onChange={e => patch({ s3_booked_stage_ids: e.target.checked ? [...cfg.s3_booked_stage_ids, st.id] : cfg.s3_booked_stage_ids.filter(x => x !== st.id) })}
                />
                {st.name}
              </label>
            ))}
            {!stages.length && <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Этапы не загружены</span>}
          </div>
        </div>
        <div style={twoCol}>
          <NumField label="Минут сеанса (session_minutes)" value={cfg.session_minutes ?? 30} onChange={v => patch({ session_minutes: v })} min={5} max={240} />
          <NumField label="Минут после пробного (s3_after)" value={cfg.s3_after_minutes ?? 30} onChange={v => patch({ s3_after_minutes: v })} min={1} max={120} />
        </div>
        <div style={{ marginBottom: 8 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>Стоп-слова в именах (через запятую)</label>
          <input style={{ width: '100%', padding: '6px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 13, boxSizing: 'border-box' }}
            value={(cfg.name_stop_words ?? []).join(', ')}
            onChange={e => patch({ name_stop_words: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} />
        </div>
        <NameMapEditor value={cfg.staff_name_map ?? {}} onChange={v => patch({ staff_name_map: v })} />
        <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Проверки</div>
        <CheckList checks={S3_CHECKS} labels={S3_LABELS} value={cfg.s3_checks} onChange={v => patch({ s3_checks: v })} />
      </div>

      {/* S4 */}
      <div style={grpStyle}>
        <div style={grpTitle}>№4 База клиентов</div>
        <ToggleRow label="Включён" checked={cfg.s4_enabled} onChange={v => patch({ s4_enabled: v })} />
        <div style={twoCol}>
          <NumField label="Визитов осталось (порог)" value={cfg.s4_sessions_left} onChange={v => patch({ s4_sessions_left: v })} min={1} max={20} />
          <NumField label="Дней без контакта (истёк)" value={cfg.s4_ended_contact_days} onChange={v => patch({ s4_ended_contact_days: v })} min={1} max={30} />
        </div>
        <div style={twoCol}>
          <NumField label="Дней без визитов" value={cfg.s4_no_visit_days} onChange={v => patch({ s4_no_visit_days: v })} min={1} max={60} />
          <NumField label="Дней до повторной проверки" value={cfg.s4_retry_days} onChange={v => patch({ s4_retry_days: v })} min={1} max={30} />
        </div>
        <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Проверки</div>
        <CheckList checks={S4_CHECKS} labels={S4_LABELS} value={cfg.s4_checks} onChange={v => patch({ s4_checks: v })} />
      </div>

      {/* S5 */}
      <div style={grpStyle}>
        <div style={grpTitle}>№5 Посещения</div>
        <ToggleRow label="Включён" checked={cfg.s5_enabled} onChange={v => patch({ s5_enabled: v })} />
        <NumField label="Минут на отметку после начала сеанса" value={cfg.s5_mark_minutes} onChange={v => patch({ s5_mark_minutes: v })} min={5} max={240} />
        <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Проверки</div>
        <CheckList checks={S5_CHECKS} labels={S5_LABELS} value={cfg.s5_checks} onChange={v => patch({ s5_checks: v })} />
      </div>

      {/* Отметка на смене (check-in) */}
      <div style={grpStyle}>
        <div style={grpTitle}>Отметка на смене</div>
        <ToggleRow label="Показывать раздел «Моя смена» менеджеру" checked={cfg.show_my_shift ?? false} onChange={v => patch({ show_my_shift: v })} />
        <NumField label="Опоздание = приход позднее чем за N мин до смены" value={cfg.arrive_before_minutes ?? 15} onChange={v => patch({ arrive_before_minutes: v })} min={0} max={120} />
        {positions.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>
              Скрыть кнопку «Пришла» на мобильных для должностей
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {positions.map(p => (
                <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox"
                    checked={(cfg.checkin_mobile_hidden_positions ?? []).includes(p.id)}
                    onChange={e => {
                      const cur = cfg.checkin_mobile_hidden_positions ?? [];
                      patch({ checkin_mobile_hidden_positions: e.target.checked ? [...cur, p.id] : cur.filter(x => x !== p.id) });
                    }} />
                  {p.name}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button style={S.saveBtn} onClick={save} disabled={saving}>
          {saving ? 'Сохранение…' : 'Сохранить'}
        </button>
      </div>
    </div>
  );
}

// ── Control Schedule ──────────────────────────────────────────────────────────

const CYCLE_LABELS: Record<string, string> = { '5_2': '5/2', '6_1': '6/1', '2_2': '2/2', '1_2': '1/2', '3_1': '3/1' };
const CYCLE_DESCS: Record<string, string> = {
  '5_2': '5 рабочих / 2 выходных',
  '6_1': '6 рабочих / 1 выходной',
  '2_2': '2 рабочих / 2 выходных',
  '1_2': '1 рабочий / 2 выходных',
  '3_1': '3 рабочих / 1 выходной',
};
const CYCLE_CODES = Object.keys(CYCLE_LABELS);

type StaffWithRule = {
  id: string;
  display_name: string;
  flexible_schedule: boolean | null;
  position_id: string | null;
  app_positions: { name: string } | null;
  active_rule: Record<string, unknown> | null;
};

type PreviewDay = { date: string; time_from: string | null; time_to: string | null; role: string | null; is_day_off: boolean; source: string };
type ManualDay  = { shift_date: string; is_day_off: boolean; time_from: string | null; time_to: string | null; role: string | null };

function todayISO() { return new Date(Date.now() + 5*3600_000).toISOString().slice(0, 10); }

function addDaysClient(iso: string, n: number) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function monthStart(iso: string) { return iso.slice(0, 7) + '-01'; }

function ControlScheduleSection() {
  const [staff, setStaff]       = useState<StaffWithRule[]>([]);
  const [search, setSearch]     = useState('');
  const [selected, setSelected] = useState<StaffWithRule | null>(null);

  // Rule editor state
  const [ruleMode, setRuleMode] = useState('');
  const [cycleCode, setCycleCode] = useState('5_2');
  const [cycleStart, setCycleStart] = useState(todayISO);
  const [timeFrom, setTimeFrom] = useState('08:00');
  const [timeTo,   setTimeTo]   = useState('20:00');
  const [role,     setRole]     = useState('');
  const [savingRule, setSavingRule] = useState(false);

  // Calendar state
  const [calMonth, setCalMonth] = useState(() => todayISO().slice(0, 7));
  const [preview,  setPreview]  = useState<PreviewDay[]>([]);
  const [manDays,  setManDays]  = useState<ManualDay[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Day editor modal
  const [editDay,    setEditDay]    = useState<string | null>(null);
  const [dayOff,     setDayOff]     = useState(false);
  const [dayFrom,    setDayFrom]    = useState('08:00');
  const [dayTo,      setDayTo]      = useState('20:00');
  const [dayRole,    setDayRole]    = useState('');
  const [savingDay,  setSavingDay]  = useState(false);

  const [msg, setMsg] = useState('');
  const [importing, setImporting] = useState(false);

  async function loadStaff() {
    const r = await fetch('/kviz/api/staff-schedule/users', { credentials: 'include' });
    if (r.ok) setStaff(await r.json());
    else setMsg(`Не удалось загрузить сотрудников: ${r.status}`);
  }

  useEffect(() => { loadStaff(); }, []);

  function selectUser(u: StaffWithRule) {
    setSelected(u);
    setMsg('');
    const ar = u.active_rule;
    if (ar) {
      setRuleMode(String(ar.mode ?? 'cycle'));
      setCycleCode(String(ar.cycle_code ?? '5_2'));
      setCycleStart(String(ar.cycle_start ?? todayISO()));
      setTimeFrom(String(ar.time_from ?? '08:00'));
      setTimeTo(String(ar.time_to ?? '20:00'));
      setRole(String(ar.role ?? ''));
    } else {
      setRuleMode('cycle');
      setCycleCode('5_2');
      setCycleStart(todayISO());
      setTimeFrom('08:00');
      setTimeTo('20:00');
      setRole('');
    }
    loadCalendar(u.id, calMonth);
  }

  async function loadCalendar(userId: string, ym: string) {
    setPreviewLoading(true);
    const from = monthStart(ym + '-01');
    const to   = addDaysClient(from, 41); // ~6 weeks
    const toReal = to.slice(0, 7) > ym ? ym + '-' + String(new Date(ym + '-01T00:00:00Z').getUTCDate() - 1 + 31).padStart(2, '0') : to;
    // last day of month
    const lastDay = new Date(Number(ym.slice(0,4)), Number(ym.slice(5,7)), 0).getDate();
    const toISO = ym + '-' + String(lastDay).padStart(2, '0');

    const [pr, md] = await Promise.all([
      fetch(`/kviz/api/staff/${userId}/schedule/preview?from=${from}&to=${toISO}`, { credentials: 'include' }).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch(`/kviz/api/staff/${userId}/schedule?from=${from}&to=${toISO}`, { credentials: 'include' }).then(r => r.ok ? r.json().then((d: Record<string,unknown>) => d.days ?? []) : []).catch(() => []),
    ]);
    setPreview(pr);
    setManDays(md);
    setPreviewLoading(false);
    void toReal; // unused
  }

  function changeMonth(dir: number) {
    const [y, m] = calMonth.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + dir, 1));
    const ym = d.toISOString().slice(0, 7);
    setCalMonth(ym);
    if (selected) loadCalendar(selected.id, ym);
  }

  async function saveRule() {
    if (!selected) return;
    setSavingRule(true); setMsg('');
    const r = await api('PUT', `/kviz/api/staff/${selected.id}/schedule/rule`, {
      mode: 'cycle', cycle_code: cycleCode, cycle_start: cycleStart,
      time_from: timeFrom, time_to: timeTo, role: role || null,
      valid_from: todayISO(), replace_active: true,
    });
    setSavingRule(false);
    if (r.ok) {
      toast.success('График сохранён');
      if (r.data?.warn) toast.info(r.data.warn as string);
      await loadStaff(); await loadCalendar(selected.id, calMonth);
    } else toast.error(r.data?.error || 'Ошибка');
  }

  async function toggleFlexible() {
    if (!selected) return;
    const newVal = !selected.flexible_schedule;
    const r = await api('PATCH', `/kviz/api/staff/${selected.id}`, { flexible_schedule: newVal });
    if (r.ok) {
      const updated = { ...selected, flexible_schedule: newVal };
      setSelected(updated);
      setStaff(prev => prev.map(u => u.id === selected.id ? updated : u));
    } else setMsg(r.data?.error || 'Ошибка');
  }

  function openDayEdit(date: string) {
    const existing = manDays.find(d => d.shift_date === date);
    const prev     = preview.find(d => d.date === date);
    setEditDay(date);
    setDayOff(existing ? !!existing.is_day_off : (prev ? !!prev.is_day_off : false));
    setDayFrom(existing?.time_from ?? prev?.time_from ?? timeFrom);
    setDayTo(existing?.time_to     ?? prev?.time_to   ?? timeTo);
    setDayRole(existing?.role      ?? prev?.role      ?? role);
  }

  async function saveDay() {
    if (!selected || !editDay) return;
    setSavingDay(true);
    const r = await api('PUT', `/kviz/api/staff/${selected.id}/schedule/day`, {
      shift_date: editDay, is_day_off: dayOff,
      time_from: dayOff ? null : dayFrom, time_to: dayOff ? null : dayTo,
      role: dayOff ? null : (dayRole || null),
    });
    setSavingDay(false);
    if (r.ok) { setEditDay(null); await loadCalendar(selected.id, calMonth); }
    else setMsg(r.data?.error || 'Ошибка');
  }

  async function deleteDay(date: string) {
    if (!selected) return;
    const r = await api('DELETE', `/kviz/api/staff/${selected.id}/schedule/day/${date}`);
    if (r.ok) await loadCalendar(selected.id, calMonth);
    else setMsg(r.data?.error || 'Ошибка');
  }

  async function importLegacy() {
    setImporting(true);
    const r = await api('POST', '/kviz/api/staff-schedule/import-legacy');
    setImporting(false);
    setMsg(r.ok ? `Импортировано: ${r.data.imported ?? 0} записей` : r.data?.error || 'Ошибка');
  }

  const filtered = staff.filter(u =>
    !search || u.display_name.toLowerCase().includes(search.toLowerCase()) ||
    (u.app_positions?.name ?? '').toLowerCase().includes(search.toLowerCase())
  );

  // Calendar grid
  const calDays = (() => {
    const [y, m] = calMonth.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0=Sun
    const dow = (first + 6) % 7; // 0=Mon
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells: (string | null)[] = [];
    for (let i = 0; i < dow; i++) cells.push(null);
    for (let d = 1; d <= last; d++) cells.push(calMonth + '-' + String(d).padStart(2, '0'));
    return cells;
  })();

  const previewMap = Object.fromEntries(preview.map(d => [d.date, d]));
  const manMap     = Object.fromEntries(manDays.map(d => [d.shift_date, d]));

  return (
    <div style={S.section}>
      {!selected ? (
        <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <input style={{ ...S.inp, flex: 1, minWidth: 160 }} placeholder="Поиск сотрудника…"
              value={search} onChange={e => setSearch(e.target.value)} />
            <button style={S.csvBtn} onClick={loadStaff}>Обновить</button>
          </div>
          <div style={S.list}>
            {filtered.length === 0 && <div style={S.empty}>Нет сотрудников</div>}
            {filtered.map(u => {
              const ar = u.active_rule;
              const ruleDesc = u.flexible_schedule ? 'Ненормированный' :
                ar ? `${CYCLE_LABELS[String(ar.cycle_code)] ?? '?'} · ${String(ar.time_from ?? '')}–${String(ar.time_to ?? '')}` : 'Нет графика';
              return (
                <div key={u.id} style={{ ...S.row, cursor: 'pointer' }} onClick={() => selectUser(u)}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{u.display_name}</div>
                    <span style={S.meta}>{u.app_positions?.name ?? '—'} · {ruleDesc}</span>
                  </div>
                  <button style={S.editBtn}>Редактировать</button>
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
            <button style={{ ...S.csvBtn, fontSize: 12 }} onClick={importLegacy} disabled={importing}>
              {importing ? 'Импорт…' : 'Импорт из таблиц (разработчик)'}
            </button>
            {msg && <span style={{ marginLeft: 10, fontSize: 13, color: 'var(--text-2)' }}>{msg}</span>}
          </div>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
            <button style={S.csvBtn} onClick={() => { setSelected(null); setMsg(''); }}>← Назад</button>
            <span style={{ fontWeight: 700, fontSize: 15 }}>{selected.display_name}</span>
            <span style={{ color: 'var(--text-2)', fontSize: 13 }}>{selected.app_positions?.name ?? ''}</span>
          </div>

          {msg && <div style={{ marginBottom: 10, padding: '8px 12px', background: msg.startsWith('График') || msg.startsWith('Импорт') ? 'var(--success-soft)' : 'var(--danger-soft)', color: msg.startsWith('График') || msg.startsWith('Импорт') ? 'var(--success)' : 'var(--danger)', borderRadius: 7, fontSize: 13 }}>{msg}</div>}

          {/* Flexible toggle */}
          <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
              <input type="checkbox" checked={!!selected.flexible_schedule} onChange={toggleFlexible} style={{ width: 16, height: 16 }} />
              Ненормированный график (факт вводится вручную)
            </label>
          </div>

          {!selected.flexible_schedule && (
            <div style={{ background: 'var(--surface-2)', borderRadius: 10, padding: 14, marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-2)', marginBottom: 10 }}>Шаблон цикла</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                {CYCLE_CODES.map(c => (
                  <button key={c} onClick={() => setCycleCode(c)} style={{
                    padding: '6px 14px', borderRadius: 7, border: '1.5px solid', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                    borderColor: cycleCode === c ? 'var(--primary)' : 'var(--border)',
                    background: cycleCode === c ? 'var(--primary-soft, #e6faf9)' : 'var(--surface)',
                    color: cycleCode === c ? 'var(--primary)' : 'var(--text-1)',
                  }}>{CYCLE_LABELS[c]}</button>
                ))}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12 }}>{CYCLE_DESCS[cycleCode]}</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <label style={S.label}>Дата начала цикла</label>
                  <input type="date" style={{ ...S.inp, width: 150 }} value={cycleStart} onChange={e => setCycleStart(e.target.value)} />
                </div>
                <div>
                  <label style={S.label}>Начало смены</label>
                  <input type="time" style={{ ...S.inp, width: 100 }} value={timeFrom} onChange={e => setTimeFrom(e.target.value)} />
                </div>
                <div>
                  <label style={S.label}>Конец смены</label>
                  <input type="time" style={{ ...S.inp, width: 100 }} value={timeTo} onChange={e => setTimeTo(e.target.value)} />
                </div>
                <div>
                  <label style={S.label}>Должность (роль)</label>
                  <input style={{ ...S.inp, width: 140 }} placeholder="call_center / consultant" value={role} onChange={e => setRole(e.target.value)} />
                </div>
              </div>
              <div style={{ marginTop: 12 }}>
                <Tip id="staff_schedule.save"><button style={S.addBtn} onClick={saveRule} disabled={savingRule}>{savingRule ? 'Сохранение…' : 'Сохранить и применить'}</button></Tip>
              </div>
            </div>
          )}

          {/* Calendar */}
          <div style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <button style={S.iconBtn} onClick={() => changeMonth(-1)}>‹</button>
              <span style={{ fontWeight: 700, fontSize: 14 }}>
                {new Date(calMonth + '-15').toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}
              </span>
              <button style={S.iconBtn} onClick={() => changeMonth(1)}>›</button>
              {previewLoading && <span style={{ color: 'var(--text-3)', fontSize: 12 }}>загрузка…</span>}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3 }}>
              {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d => (
                <div key={d} style={{ textAlign: 'center', fontSize: 11, fontWeight: 700, color: 'var(--text-2)', padding: '4px 0' }}>{d}</div>
              ))}
              {calDays.map((date, i) => {
                if (!date) return <div key={i} />;
                const isManual = !!manMap[date];
                const p = previewMap[date];
                const isOff = p?.is_day_off;
                const bg = isManual ? 'var(--warning-soft)' : isOff ? 'var(--surface-2)' : 'var(--success-soft)';
                const color = isManual ? 'var(--warning)' : isOff ? 'var(--text-3)' : 'var(--success)';
                return (
                  <div key={date} onClick={() => openDayEdit(date)} style={{
                    padding: '6px 4px', borderRadius: 6, background: bg, color, cursor: 'pointer',
                    border: '1px solid ' + (isManual ? 'var(--warning)' : 'transparent'),
                    textAlign: 'center', fontSize: 12, minHeight: 44,
                  }}>
                    <div style={{ fontWeight: 700 }}>{date.slice(8)}</div>
                    {p && !p.is_day_off && <div style={{ fontSize: 10 }}>{String(p.time_from ?? '').slice(0,5)}–{String(p.time_to ?? '').slice(0,5)}</div>}
                    {isManual && <div style={{ fontSize: 9, fontWeight: 700 }}>вручную</div>}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* Day edit modal */}
      {editDay && (
        <div style={S.overlay} onClick={() => setEditDay(null)}>
          <div style={{ ...S.modal, minWidth: 280 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <span style={{ fontWeight: 700 }}>{editDay}</span>
              <button style={S.iconBtn} onClick={() => setEditDay(null)}>✕</button>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: 'pointer', fontSize: 14 }}>
              <input type="checkbox" checked={dayOff} onChange={e => setDayOff(e.target.checked)} style={{ width: 16, height: 16 }} />
              Выходной
            </label>
            {!dayOff && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                <div>
                  <label style={S.label}>Начало</label>
                  <input type="time" style={{ ...S.inp, width: 100 }} value={dayFrom} onChange={e => setDayFrom(e.target.value)} />
                </div>
                <div>
                  <label style={S.label}>Конец</label>
                  <input type="time" style={{ ...S.inp, width: 100 }} value={dayTo} onChange={e => setDayTo(e.target.value)} />
                </div>
                <div>
                  <label style={S.label}>Роль</label>
                  <input style={{ ...S.inp, width: 120 }} value={dayRole} onChange={e => setDayRole(e.target.value)} />
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={S.addBtn} onClick={saveDay} disabled={savingDay}>{savingDay ? '…' : 'Сохранить'}</button>
              {manMap[editDay] && (
                <button style={{ ...S.delBtn }} onClick={async () => { await deleteDay(editDay!); setEditDay(null); }}>
                  Удалить переопределение
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Trusted Devices ───────────────────────────────────────────────────────────

function TrustedDevicesSection() {
  const [devices, setDevices] = useState<Record<string, unknown>[]>([]);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  async function load() {
    const r = await fetch('/kviz/api/checkin/devices', { credentials: 'include' });
    if (r.ok) setDevices(await r.json());
  }

  useEffect(() => { load(); }, []);

  async function register() {
    if (!name.trim()) { setErr('Введите название'); return; }
    setAdding(true); setErr(''); setMsg('');
    const r = await api('POST', '/kviz/api/checkin/register', { name: name.trim() });
    setAdding(false);
    if (!r.ok) { setErr(r.data?.error || 'Ошибка'); return; }
    setMsg(`Компьютер «${name.trim()}» зарегистрирован и привязан к этому браузеру`);
    setName('');
    await load();
  }

  async function deactivate(id: string) {
    const r = await api('DELETE', `/kviz/api/checkin/devices/${id}`);
    if (r.ok) await load();
  }

  return (
    <div style={S.section}>
      <div style={{ marginBottom: 16, background: 'var(--warning-soft)', border: '1px solid var(--warning)', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--warning)' }}>
        Зарегистрируйте компьютеры, с которых сотрудники будут отмечаться. Эта страница должна быть открыта на нужном компьютере — cookie привяжется к этому браузеру.
      </div>
      {err && <div style={S.errBox}>{err}</div>}
      {msg && <div style={{ ...S.errBox, background: 'var(--success-soft)', color: 'var(--success)' }}>{msg}</div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <input style={{ ...S.inp, flex: 1 }} placeholder="Название компьютера (например: Ресепшн 1)"
          value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && register()} />
        <button style={S.addBtn} onClick={register} disabled={adding}>
          {adding ? 'Регистрация…' : 'Зарегистрировать этот компьютер'}
        </button>
      </div>
      <div style={S.list}>
        {devices.length === 0 && <div style={S.empty}>Нет доверенных компьютеров</div>}
        {devices.map(d => (
          <div key={String(d.id)} style={{ ...S.row }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                {String(d.name)}
                {!!d.is_current && <span style={{ fontSize: 11, background: 'var(--success-soft)', color: 'var(--success)', padding: '1px 6px', borderRadius: 5, fontWeight: 700 }}>этот компьютер</span>}
                {!d.is_active && <span style={{ fontSize: 11, background: 'var(--danger-soft)', color: 'var(--danger)', padding: '1px 6px', borderRadius: 5 }}>отключён</span>}
              </div>
              <span style={S.meta}>Добавил: {String(d.created_by ?? '—')} · Последний визит: {d.last_seen_at ? new Date(String(d.last_seen_at)).toLocaleString('ru-RU') : '—'}</span>
            </div>
            <div style={S.rowActions}>
              {!!d.is_active && <button style={S.delBtn} onClick={() => deactivate(String(d.id))}>Отключить</button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── PBX (АТС) ─────────────────────────────────────────────────────────────────

function PbxSection() {
  const [settings, setSettings] = useState<{ webhook_url: string | null; configured: boolean; extensions: Record<string, unknown>[] } | null>(null);
  const [calls,  setCalls]  = useState<Record<string, unknown>[]>([]);
  const [events, setEvents] = useState<Record<string, unknown>[]>([]);
  const [tab, setTab] = useState<'extensions' | 'calls' | 'events'>('extensions');
  const [extNum, setExtNum] = useState('');
  const [extUser, setExtUser] = useState('');
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  async function load() {
    const r = await api('GET', '/kviz/api/pbx/settings');
    if (r.ok) setSettings(r.data);
  }
  async function loadCalls()  { const r = await api('GET', '/kviz/api/pbx/calls');  if (r.ok) setCalls(r.data); }
  async function loadEvents() { const r = await api('GET', '/kviz/api/pbx/events'); if (r.ok) setEvents(r.data); }

  useEffect(() => { load(); }, []);
  useEffect(() => { if (tab === 'calls') loadCalls(); if (tab === 'events') loadEvents(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  async function addExt() {
    if (!extNum.trim() || !extUser.trim()) { setErr('Введите номер и сотрудника'); return; }
    setErr('');
    const r = await api('POST', '/kviz/api/pbx/extensions', { extension: extNum.trim(), user_name: extUser.trim() });
    if (!r.ok) { setErr(r.data?.error || 'Ошибка'); return; }
    setExtNum(''); setExtUser(''); await load();
  }

  async function delExt(ext: string) {
    const r = await api('DELETE', `/kviz/api/pbx/extensions/${encodeURIComponent(ext)}`);
    if (r.ok) await load();
  }

  const tabStyle = (active: boolean): React.CSSProperties => ({
    padding: '8px 16px', border: 'none', background: 'none', cursor: 'pointer',
    fontSize: 13, fontWeight: active ? 700 : 500,
    color: active ? 'var(--primary)' : 'var(--text-2)',
    borderBottom: active ? '2px solid var(--primary)' : '2px solid transparent',
  });

  return (
    <div style={S.section}>
      {!settings && <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>}
      {settings && (
        <>
          <div style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', padding: 16, marginBottom: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Webhook URL для OnlinePBX</div>
            {settings.configured && settings.webhook_url ? (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <code style={{ flex: 1, fontSize: 11, background: 'var(--surface-2)', padding: '6px 10px', borderRadius: 6, wordBreak: 'break-all', border: '1px solid var(--border)' }}>{settings.webhook_url}</code>
                <button style={S.editBtn} onClick={async () => { await navigator.clipboard.writeText(settings.webhook_url!); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                  {copied ? '✓' : 'Копировать'}
                </button>
              </div>
            ) : (
              <div style={{ color: 'var(--danger)', fontSize: 13 }}>PBX_WEBHOOK_SECRET не задан в Render Environment</div>
            )}
          </div>

          <div style={{ borderBottom: '1px solid var(--border)', display: 'flex', marginBottom: 16 }}>
            <button style={tabStyle(tab === 'extensions')} onClick={() => setTab('extensions')}>Внутренние номера</button>
            <button style={tabStyle(tab === 'calls')}      onClick={() => setTab('calls')}>Последние звонки</button>
            <button style={tabStyle(tab === 'events')}     onClick={() => setTab('events')}>События</button>
          </div>

          {tab === 'extensions' && (
            <>
              {err && <div style={S.errBox}>{err}</div>}
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                <input style={{ ...S.inp, width: 100 }} placeholder="Номер" value={extNum} onChange={e => setExtNum(e.target.value)} />
                <input style={{ ...S.inp, flex: 1, minWidth: 150 }} placeholder="Сотрудник (display_name)" value={extUser} onChange={e => setExtUser(e.target.value)} />
                <button style={S.addBtn} onClick={addExt}>Добавить</button>
              </div>
              <div style={S.list}>
                {settings.extensions.length === 0 && <div style={S.empty}>Нет привязанных номеров</div>}
                {settings.extensions.map(e => (
                  <div key={String(e.extension)} style={S.row}>
                    <div>
                      <span style={{ fontWeight: 600 }}>{String(e.extension)}</span>
                      <span style={{ marginLeft: 8, color: 'var(--text)' }}>{String(e.user_name)}</span>
                    </div>
                    <button style={S.delBtn} onClick={() => delExt(String(e.extension))}>Удалить</button>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'calls' && (
            <div style={S.list}>
              {calls.length === 0 && <div style={S.empty}>Нет звонков</div>}
              {calls.map((c, i) => (
                <div key={i} style={S.row}>
                  <div>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{String(c.client_phone ?? '—')}</span>
                    <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-2)' }}>{String(c.direction ?? '')} · {String(c.status ?? '')}</span>
                    {!!c.user_name && <span style={{ marginLeft: 8, fontSize: 12 }}>{String(c.user_name)}</span>}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{c.started_at ? new Date(String(c.started_at)).toLocaleString('ru-RU') : '—'}</span>
                </div>
              ))}
            </div>
          )}

          {tab === 'events' && (
            <div style={S.list}>
              {events.length === 0 && <div style={S.empty}>Нет событий</div>}
              {events.map((e, i) => (
                <div key={i} style={S.row}>
                  <div>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{String(e.event ?? '—')}</span>
                    <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-2)' }}>{String(e.call_uuid ?? '')}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {!!e.error && <span style={{ fontSize: 11, color: 'var(--danger)' }}>{String(e.error)}</span>}
                    <span style={{ fontSize: 11, background: e.processed ? 'var(--success-soft)' : 'var(--danger-soft)', color: e.processed ? 'var(--success)' : 'var(--danger)', padding: '1px 6px', borderRadius: 4 }}>{e.processed ? 'OK' : 'Ошибка'}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{e.received_at ? new Date(String(e.received_at)).toLocaleString('ru-RU') : '—'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── TV settings ───────────────────────────────────────────────────────────────

// TvSettingsLabels removed — text content lives in screen_layout (screen editor)
interface TvResult { id: string; title: string; before_path: string; after_path: string; position: number }
interface TvSlideRaw {
  id: string; position: number; kind: 'result1' | 'result2' | 'promo' | 'usp' | 'free';
  result_a: string | null; result_b: string | null; image_path: string | null;
  duration_sec: number; enabled: boolean;
  layout?: FreeLayout;
  slide_text?: string | null;
  branch_ids?: string[];
}

const KIND_LABELS: Record<string, string> = { result1: '1 результат', result2: '2 результата', promo: 'Акция', usp: 'USP', free: 'Свободный блок' };

function AddSlideModal({ results, branches, onAdd, onClose }: {
  results: TvResult[];
  branches: { id: string; name: string }[];
  onAdd: (d: { kind: string; result_a: string | null; result_b: string | null; file: File | null; duration_sec: number; slide_text: string | null; branch_ids: string[] }) => Promise<void>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<'result1' | 'result2' | 'promo' | 'usp' | 'free'>('result1');
  const [resultA, setResultA] = useState('');
  const [resultB, setResultB] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [slideText, setSlideText] = useState('');
  const [duration, setDuration] = useState(8);
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const INP: React.CSSProperties = { width: '100%', padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box' as const };

  async function submit() {
    setSaving(true); setErr('');
    try { await onAdd({ kind, result_a: resultA || null, result_b: resultB || null, file, duration_sec: duration, slide_text: (kind === 'promo' || kind === 'usp') ? (slideText || null) : null, branch_ids: selectedBranches }); }
    catch (e: unknown) { setErr(e instanceof Error ? e.message : String(e)); setSaving(false); }
  }

  return (
    <Modal title="Добавить слайд" onClose={onClose}>
      {err && <div style={S.errBox}>{err}</div>}
      <div style={{ marginBottom: 12 }}>
        <label style={S.label}>Тип</label>
        <select value={kind} onChange={e => setKind(e.target.value as typeof kind)} style={INP}>
          <option value="result1">1 результат (одна карточка)</option>
          <option value="result2">2 результата (две карточки)</option>
          <option value="promo">Акция (изображение)</option>
          <option value="usp">USP (изображение)</option>
          <option value="free">Свободный блок</option>
        </select>
      </div>
      {(kind === 'result1' || kind === 'result2') && (
        <div style={{ marginBottom: 12 }}>
          <label style={S.label}>Карточка {kind === 'result2' ? 'А' : ''}</label>
          <select value={resultA} onChange={e => setResultA(e.target.value)} style={INP}>
            <option value="">— выберите —</option>
            {results.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
          </select>
        </div>
      )}
      {kind === 'result2' && (
        <div style={{ marginBottom: 12 }}>
          <label style={S.label}>Карточка Б</label>
          <select value={resultB} onChange={e => setResultB(e.target.value)} style={INP}>
            <option value="">— выберите —</option>
            {results.filter(r => r.id !== resultA).map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
          </select>
        </div>
      )}
      {(kind === 'promo' || kind === 'usp') && (
        <>
          <div style={{ marginBottom: 12 }}>
            <label style={S.label}>Изображение</label>
            <label style={{ ...S.saveBtn, display: 'inline-block', cursor: 'pointer' }}>
              {file ? file.name : '📷 Выбрать файл'}
              <input type="file" accept="image/jpeg,image/png" style={{ display: 'none' }}
                onChange={e => setFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={S.label}>Подпись (необязательно, до 300 символов)</label>
            <input style={INP} value={slideText} maxLength={300}
              onChange={e => setSlideText(e.target.value)} placeholder="Например: Скидка 20% на первый месяц" />
          </div>
        </>
      )}
      <div style={{ marginBottom: 12 }}>
        <label style={S.label}>Длительность (сек)</label>
        <input type="number" min={2} max={300} value={duration}
          onChange={e => setDuration(+e.target.value)}
          style={{ width: 100, padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit' }} />
      </div>
      {branches.length > 1 && (
        <div style={{ marginBottom: 12 }}>
          <label style={S.label}><Tip id="tv.slide.branches">Показывать только в (пусто — везде)</Tip></label>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {branches.map(b => (
              <label key={b.id} style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox"
                  checked={selectedBranches.includes(b.id)}
                  onChange={e => setSelectedBranches(prev => e.target.checked ? [...prev, b.id] : prev.filter(x => x !== b.id))}
                />
                {b.name}
              </label>
            ))}
          </div>
        </div>
      )}
      <div style={S.mBtns}>
        <button style={S.cancelBtn} onClick={onClose}>Отмена</button>
        <button style={S.saveBtn} onClick={submit} disabled={saving}>{saving ? 'Добавляем…' : 'Добавить'}</button>
      </div>
    </Modal>
  );
}


function TvSection() {
  const [slides, setSlides] = useState<TvSlideRaw[]>([]);
  const [results, setResults] = useState<TvResult[]>([]);
  const [slideErr, setSlideErr] = useState<Record<string, string>>({});
  const [resultErr, setResultErr] = useState<Record<string, string>>({});
  const [confirmDelSlide, setConfirmDelSlide] = useState<string | null>(null);
  const [confirmDelResult, setConfirmDelResult] = useState<string | null>(null);
  const [addSlideOpen, setAddSlideOpen] = useState(false);
  const [uploading, setUploading] = useState('');
  const [newResultTitle, setNewResultTitle] = useState('');
  const [addingResult, setAddingResult] = useState(false);
  const [slideEditorState, setSlideEditorState] = useState<{ id: string; layout: FreeLayout } | null>(null);
  const [screenEditorOpen, setScreenEditorOpen] = useState(false);
  const [screenLayout, setScreenLayout] = useState<ScreenLayout | null>(null);
  const [screenMission, setScreenMission] = useState('');
  const [slideTemplates, setSlideTemplates] = useState<SlideTemplates>(defaultSlideTemplates());
  const [templateEditor, setTemplateEditor] = useState<{ kind: TemplateKind } | null>(null);
  interface TvLink { id: string; name: string; url: string | null; is_env: boolean }
  const [tvLinks, setTvLinks] = useState<TvLink[]>([]);
  const [tvLinksError, setTvLinksError] = useState<string | null>(null);
  const [tvLinkCopied, setTvLinkCopied] = useState<string | null>(null);
  const [tvLinkNewKey, setTvLinkNewKey] = useState<string | null>(null);
  const [rotateSec, setRotateSec] = useState(10);
  const [networkLabel, setNetworkLabel] = useState('Вся сеть SlimWay');
  const [tvSettingsSaving, setTvSettingsSaving] = useState(false);
  const [branchFilter, setBranchFilter] = useState<string | null>(null);
  const [branchEditSlide, setBranchEditSlide] = useState<string | null>(null);

  useEffect(() => {
    api('GET', '/kviz/api/tv/screen').then(r => { if (r.ok) { setScreenLayout(r.data.layout); setScreenMission(r.data.mission ?? ''); } });
    api('GET', '/kviz/api/tv/slides').then(r => { if (r.ok) setSlides(r.data); });
    api('GET', '/kviz/api/tv/results').then(r => { if (r.ok) setResults(r.data); });
    api('GET', '/kviz/api/tv/templates').then(r => { if (r.ok) setSlideTemplates(r.data); });
    api('GET', '/kviz/api/tv/links').then(r => { if (r.ok) setTvLinks(r.data); else setTvLinksError((r.data as { error?: string })?.error || 'Ошибка загрузки ссылок'); });
    api('GET', '/kviz/api/tv/settings').then(r => { if (r.ok) { setRotateSec(r.data.rotate_sec ?? 10); setNetworkLabel(r.data.network_label ?? 'Вся сеть SlimWay'); } });
  }, []);

  async function saveScreenLayout(layout: ScreenLayout, mission: string) {
    const r = await api('PUT', '/kviz/api/tv/screen', { layout, mission });
    if (!r.ok) throw new Error(r.data?.error || 'Ошибка сохранения');
    setScreenLayout(layout); setScreenMission(mission);
  }

  async function saveTemplate(kind: TemplateKind, template: SlideTemplateType) {
    const r = await api('PUT', `/kviz/api/tv/templates/${kind}`, template);
    if (!r.ok) throw new Error(r.data?.error || 'Ошибка сохранения шаблона');
    setSlideTemplates(prev => ({ ...prev, [kind]: template }));
  }

  async function rotateKey(branchId: string) {
    const ok = await showConfirm('Создать новый ключ? Старая ссылка этого филиала перестанет работать.');
    if (!ok) return;
    setTvLinkNewKey(branchId);
    const r = await api('POST', `/kviz/api/tv/branch-key/${branchId}`);
    setTvLinkNewKey(null);
    if (r.ok) {
      setTvLinks(prev => prev.map(l => l.id === branchId ? { ...l, url: r.data.url } : l));
      toast.success('Новый ключ создан');
    } else toast.error(r.data?.error || 'Ошибка');
  }

  async function saveTvSettings() {
    setTvSettingsSaving(true);
    const r = await api('PUT', '/kviz/api/tv/settings', { rotate_sec: rotateSec, network_label: networkLabel });
    setTvSettingsSaving(false);
    if (r.ok) toast.success('Сохранено'); else toast.error(r.data?.error || 'Ошибка');
  }

  async function refreshSlides() {
    const r = await api('GET', '/kviz/api/tv/slides');
    if (r.ok) setSlides(r.data);
  }

  async function patchSlide(id: string, upd: object, doRefresh = false) {
    setSlideErr(prev => { const n = { ...prev }; delete n[id]; return n; });
    const r = await api('PATCH', `/kviz/api/tv/slides/${id}`, upd);
    if (r.ok) { if (doRefresh) await refreshSlides(); else setSlides(prev => prev.map(s => s.id === id ? r.data : s)); }
    else setSlideErr(prev => ({ ...prev, [id]: r.data?.error || 'Ошибка' }));
  }

  async function deleteSlide(id: string) {
    const r = await api('DELETE', `/kviz/api/tv/slides/${id}`);
    if (!r.ok) { setSlideErr(prev => ({ ...prev, [id]: r.data?.error || 'Ошибка удаления' })); setConfirmDelSlide(null); return; }
    await refreshSlides();
    setConfirmDelSlide(null);
  }

  async function addSlide(d: { kind: string; result_a: string | null; result_b: string | null; file: File | null; duration_sec: number; slide_text: string | null; branch_ids: string[] }) {
    const payload: Record<string, unknown> = { kind: d.kind, duration_sec: d.duration_sec };
    if (d.result_a) payload.result_a = d.result_a;
    if (d.result_b) payload.result_b = d.result_b;
    if (d.file) payload.content_base64 = await compressForUpload(d.file);
    if (d.slide_text) payload.slide_text = d.slide_text;
    if (d.branch_ids.length) payload.branch_ids = d.branch_ids;
    const r = await api('POST', '/kviz/api/tv/slides', payload);
    if (!r.ok) throw new Error(r.data?.error || 'Ошибка добавления слайда');
    await refreshSlides();
    setAddSlideOpen(false);
    // Open editor immediately after creating a free slide
    if (d.kind === 'free' && r.data?.layout) {
      const sl = r.data as TvSlideRaw;
      setSlideEditorState({ id: sl.id, layout: migrateFreeLayoutToV2(sl.layout) });
    }
  }

  async function addResult() {
    if (!newResultTitle.trim()) return;
    setAddingResult(true);
    const r = await api('POST', '/kviz/api/tv/results', { title: newResultTitle.trim() });
    setAddingResult(false);
    if (r.ok) { setResults(prev => [...prev, r.data]); setNewResultTitle(''); }
  }

  async function deleteResult(id: string) {
    const r = await api('DELETE', `/kviz/api/tv/results/${id}`);
    if (r.ok) setResults(prev => prev.filter(x => x.id !== id));
    else setResultErr(prev => ({ ...prev, [id]: r.data?.error || 'Ошибка' }));
    setConfirmDelResult(null);
  }

  async function uploadImg(id: string, side: 'before' | 'after', file: File) {
    const key = `${id}-${side}`;
    setUploading(key);
    setResultErr(prev => { const n = { ...prev }; delete n[id]; return n; });
    try {
      const b64 = await compressForUpload(file);
      const r = await api('POST', `/kviz/api/tv/results/${id}/${side}-upload`, { content_base64: b64 });
      if (r.ok) setResults(prev => prev.map(x => x.id === id ? r.data : x));
      else setResultErr(prev => ({ ...prev, [id]: r.data?.error || 'Ошибка загрузки' }));
    } catch { setResultErr(prev => ({ ...prev, [id]: 'Ошибка обработки фото' })); }
    setUploading('');
  }

  const resMap = Object.fromEntries(results.map(r => [r.id, r.title]));
  const imgSrc = (path: string | null) => path ? `/kviz/api/tv/media?path=${encodeURIComponent(path)}` : null;
  const INP: React.CSSProperties = { width: '100%', padding: '7px 10px', border: '1.5px solid var(--input-border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const };
  const SEC: React.CSSProperties = { background: 'var(--surface-2)', borderRadius: 10, padding: 16, marginBottom: 16 };

  return (
    <div style={S.section}>
      {/* Header: title + screen editor */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', flex: 1 }}>ТВ-экран — настройки</div>
        <button style={S.addBtn} onClick={() => setScreenEditorOpen(true)}>✏️ Редактор экрана</button>
      </div>

      {/* Ссылки ТВ по филиалам */}
      <div style={SEC}>
        <Tip id="tv.links.table"><div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>Ссылки ТВ по филиалам</div></Tip>
        {tvLinksError && <p style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{tvLinksError}</p>}
        {/* Desktop table */}
        <div className="tv-links-desktop">
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
              <th style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--text-2)', fontWeight: 600 }}>Филиал</th>
              <th style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--text-2)', fontWeight: 600 }}>Ссылка</th>
              <th style={{ padding: '6px 10px', width: 120 }}></th>
            </tr></thead>
            <tbody>{tvLinks.map(l => (
              <tr key={l.id} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '8px 10px', color: 'var(--text)', fontWeight: 600 }}>{String(l.name)}</td>
                <td style={{ padding: '8px 10px', color: 'var(--text-3)', fontSize: 11, fontFamily: 'monospace', maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {l.url ? window.location.origin + l.url : <span style={{ color: 'var(--danger)' }}>нет ключа</span>}
                </td>
                <td style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    {l.url && <button style={S.csvBtn} onClick={async () => { await navigator.clipboard.writeText(window.location.origin + l.url!); setTvLinkCopied(l.id); setTimeout(() => setTvLinkCopied(null), 2000); }}>{tvLinkCopied === l.id ? '✓' : 'Копировать'}</button>}
                    {l.url && <a href={l.url} target="_blank" rel="noreferrer" style={{ ...S.csvBtn, textDecoration: 'none', display: 'inline-block' }}>Открыть</a>}
                    {!l.is_env
                      ? <button style={{ ...S.iconBtn, fontSize: 12, padding: '4px 8px', color: 'var(--accent)' }} disabled={tvLinkNewKey === l.id} onClick={() => rotateKey(l.id)}>{tvLinkNewKey === l.id ? '…' : l.url ? 'Новый ключ' : 'Создать ссылку'}</button>
                      : <Tip id="tv.links.env"><span style={{ fontSize: 11, color: 'var(--text-3)' }}>ключ в env</span></Tip>
                    }
                  </div>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {/* Mobile cards */}
        <div className="tv-links-mobile">
          {tvLinks.map(l => (
            <div key={l.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginBottom: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>{String(l.name)}</div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', fontFamily: 'monospace', marginBottom: 8, wordBreak: 'break-all' }}>
                {l.url ? window.location.origin + l.url : <span style={{ color: 'var(--danger)' }}>нет ключа</span>}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {l.url && <button style={S.csvBtn} onClick={async () => { await navigator.clipboard.writeText(window.location.origin + l.url!); setTvLinkCopied(l.id); setTimeout(() => setTvLinkCopied(null), 2000); }}>{tvLinkCopied === l.id ? '✓ Скопировано' : 'Копировать'}</button>}
                {l.url && <a href={l.url} target="_blank" rel="noreferrer" style={{ ...S.csvBtn, textDecoration: 'none', display: 'inline-block' }}>Открыть</a>}
                {!l.is_env
                  ? <button style={{ ...S.iconBtn, fontSize: 12, padding: '4px 8px', color: 'var(--accent)' }} disabled={tvLinkNewKey === l.id} onClick={() => rotateKey(l.id)}>{tvLinkNewKey === l.id ? '…' : l.url ? 'Новый ключ' : 'Создать ссылку'}</button>
                  : <span style={{ fontSize: 11, color: 'var(--text-3)' }}>ключ в env</span>
                }
              </div>
            </div>
          ))}
        </div>
        <style>{`.tv-links-desktop { display: block; } .tv-links-mobile { display: none; } @media (max-width: 640px) { .tv-links-desktop { display: none !important; } .tv-links-mobile { display: block !important; } }`}</style>
      </div>

      {/* Настройки чередования */}
      <div style={SEC}>
        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>Чередование студия / сеть</div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <Tip id="tv.rotate_sec">Смена студия/сеть, сек</Tip>
            <input type="number" min={5} max={60} value={rotateSec} onChange={e => setRotateSec(Math.max(5, Math.min(60, +e.target.value)))}
              style={{ ...INP, width: 80 }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: 1, minWidth: 160 }}>
            <Tip id="tv.network_label">Подпись сети</Tip>
            <input value={networkLabel} onChange={e => setNetworkLabel(e.target.value)} maxLength={100}
              style={INP} placeholder="Вся сеть SlimWay" />
          </label>
          <button style={S.saveBtn} onClick={saveTvSettings} disabled={tvSettingsSaving}>{tvSettingsSaving ? '…' : 'Сохранить'}</button>
        </div>
      </div>

      {/* Слайды */}
      <div style={SEC}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>Слайды ({slides.length}/20)</div>
          {slides.length < 20 && <button style={S.addBtn} onClick={() => setAddSlideOpen(true)}>+ Добавить слайд</button>}
        </div>
        {tvLinks.length > 1 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>Фильтр:</span>
            {[{ id: null, name: 'Все' }, ...tvLinks].map(b => (
              <button key={b.id ?? '_all'} onClick={() => setBranchFilter(b.id)}
                style={{ padding: '3px 10px', borderRadius: 20, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit',
                  background: branchFilter === b.id ? 'var(--accent)' : 'var(--surface-3)',
                  color: branchFilter === b.id ? '#fff' : 'var(--text)' }}>
                {b.name}
              </button>
            ))}
          </div>
        )}
        {slides.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Нет слайдов. Добавьте первый.</div>}
        {(branchFilter ? slides.filter(sl => !sl.branch_ids?.length || sl.branch_ids.includes(branchFilter)) : slides).map((sl) => {
          const isFirst = sl.position === 1;
          const isLast  = sl.position === slides.length;
          const name = sl.kind === 'result1'
            ? (resMap[sl.result_a ?? ''] || '—')
            : sl.kind === 'result2'
            ? [resMap[sl.result_a ?? ''], resMap[sl.result_b ?? '']].filter(Boolean).join(' / ') || '—'
            : '';
          return (
            <div key={sl.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ minWidth: 24, fontSize: 13, fontWeight: 700, color: 'var(--text-2)' }}>#{sl.position}</span>
                <span style={{ fontSize: 11, fontWeight: 600, background: 'var(--info-soft)', color: 'var(--info)', padding: '2px 7px', borderRadius: 5, whiteSpace: 'nowrap' }}>{KIND_LABELS[sl.kind]}</span>
                {sl.kind === 'free' && sl.layout
                  ? <div style={{ width: 60, height: 38, position: 'relative', overflow: 'hidden', borderRadius: 6, border: '1px solid var(--border)', flexShrink: 0 }}>
                      <FreeSlide layout={sl.layout} mediaUrl={p => imgSrc(p) ?? ''} />
                    </div>
                  : (sl.kind === 'promo' || sl.kind === 'usp') && sl.image_path
                    ? <img src={imgSrc(sl.image_path)!} alt="" style={{ height: 36, borderRadius: 4, objectFit: 'cover', border: '1px solid var(--border)' }} />
                    : <span style={{ fontSize: 13, color: 'var(--text)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
                }
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexShrink: 0, flexWrap: 'wrap' }}>
                  <input type="number" min={2} max={300} value={sl.duration_sec}
                    onChange={e => setSlides(prev => prev.map(s => s.id === sl.id ? { ...s, duration_sec: +e.target.value } : s))}
                    onBlur={e => patchSlide(sl.id, { duration_sec: +e.target.value })}
                    style={{ width: 54, padding: '4px 6px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: 'inherit' }}
                    title="Длительность (сек)" />
                  <span style={{ fontSize: 11, color: 'var(--text-3)' }}>сек</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={sl.enabled} onChange={e => patchSlide(sl.id, { enabled: e.target.checked })} />
                    показывать
                  </label>
                  {sl.kind === 'free' && (
                    <button style={{ ...S.editBtn, color: 'var(--accent)', borderColor: 'var(--accent)' }}
                      onClick={() => setSlideEditorState({ id: sl.id, layout: migrateFreeLayoutToV2(sl.layout) })}>Редактировать</button>
                  )}
                  <button style={S.iconBtn} disabled={isFirst} onClick={() => patchSlide(sl.id, { position: sl.position - 1 }, true)} title="Выше">↑</button>
                  <button style={S.iconBtn} disabled={isLast}  onClick={() => patchSlide(sl.id, { position: sl.position + 1 }, true)} title="Ниже">↓</button>
                  <button style={{ ...S.iconBtn, color: 'var(--danger)' }} onClick={() => setConfirmDelSlide(sl.id)} title="Удалить">✕</button>
                </div>
              </div>
              {(sl.kind === 'promo' || sl.kind === 'usp') && (
                <div style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>Подпись:</span>
                  <input
                    value={sl.slide_text ?? ''}
                    maxLength={300}
                    placeholder="Текст подписи (необязательно)"
                    style={{ ...INP, flex: 1, padding: '4px 8px', fontSize: 12 }}
                    onChange={e => setSlides(prev => prev.map(s => s.id === sl.id ? { ...s, slide_text: e.target.value } : s))}
                    onBlur={e => patchSlide(sl.id, { slide_text: e.target.value || null })}
                  />
                </div>
              )}
              {(tvLinks.length > 1 || (sl.branch_ids?.length ?? 0) > 0) && (
                <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>Студии:</span>
                  {branchEditSlide === sl.id ? (
                    <>
                      {tvLinks.map(b => (
                        <label key={b.id} style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, cursor: 'pointer' }}>
                          <input type="checkbox"
                            checked={(sl.branch_ids ?? []).includes(b.id)}
                            onChange={e => {
                              const newIds = e.target.checked
                                ? [...(sl.branch_ids ?? []), b.id]
                                : (sl.branch_ids ?? []).filter(x => x !== b.id);
                              setSlides(prev => prev.map(s => s.id === sl.id ? { ...s, branch_ids: newIds } : s));
                              patchSlide(sl.id, { branch_ids: newIds });
                            }}
                          />
                          {String(b.name)}
                        </label>
                      ))}
                      <button style={{ ...S.iconBtn, fontSize: 11, padding: '2px 8px' }} onClick={() => setBranchEditSlide(null)}>✓</button>
                    </>
                  ) : (
                    <>
                      <span style={{ fontSize: 11, background: 'var(--surface-3)', color: 'var(--text-2)', padding: '1px 7px', borderRadius: 4, whiteSpace: 'nowrap' }}>
                        {!sl.branch_ids?.length ? 'Все студии' : sl.branch_ids.map(id => tvLinks.find(b => b.id === id)?.name ?? '?').join(', ')}
                      </span>
                      <button style={{ ...S.iconBtn, fontSize: 11, padding: '2px 6px' }} onClick={() => setBranchEditSlide(sl.id)}>✏</button>
                    </>
                  )}
                </div>
              )}
              {slideErr[sl.id] && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{slideErr[sl.id]}</div>}
            </div>
          );
        })}
      </div>

      {/* Шаблоны слайдов */}
      <div style={SEC}>
        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>Шаблоны слайдов</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12 }}>
          {(Object.keys(TEMPLATE_KIND_LABELS) as TemplateKind[]).map(kind => {
            const firstSlide = slides.find(s => kind === 'image' ? (s.kind === 'promo' || s.kind === 'usp') : s.kind === kind);
            const realData: SlideTemplateData | null = firstSlide ? {
              result_a: firstSlide.result_a ? (results.find(r => r.id === firstSlide.result_a) ?? null) : null,
              result_b: firstSlide.result_b ? (results.find(r => r.id === firstSlide.result_b) ?? null) : null,
              image_path: firstSlide.image_path,
              slide_text: firstSlide.slide_text,
            } : null;
            return (
            <div key={kind} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
              <div style={{ position: 'relative', aspectRatio: String(CAROUSEL_ASPECT), overflow: 'hidden' }}>
                <TvBackground fx={resolveScreenFx(screenLayout ?? defaultScreenLayout())} staticOnly />
                <SlideTemplate
                  template={slideTemplates[kind]}
                  data={realData ?? { slide_text: kind === 'image' ? 'Акция / USP' : null }}
                  mediaUrl={p => `/kviz/api/tv/media?path=${encodeURIComponent(p)}`}
                  sample={!realData}
                />
              </div>
              <div style={{ padding: '8px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{TEMPLATE_KIND_LABELS[kind]}</span>
                <button style={S.editBtn} onClick={() => setTemplateEditor({ kind })}>Редактировать</button>
              </div>
            </div>
            );
          })}
        </div>
      </div>

      {/* Карточки */}
      <div style={SEC}>
        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>Карточки клиентов (библиотека)</div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14, alignItems: 'center' }}>
          <input value={newResultTitle} onChange={e => setNewResultTitle(e.target.value)} placeholder="Название карточки"
            style={{ ...INP, flex: 1 }} onKeyDown={e => e.key === 'Enter' && addResult()} />
          <button style={S.saveBtn} onClick={addResult} disabled={addingResult || !newResultTitle.trim()}>{addingResult ? '…' : '+ Добавить'}</button>
        </div>
        {results.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Нет карточек.</div>}
        {results.map(res => (
          <div key={res.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)' }}>{res.title || '—'}</div>
              <button style={{ ...S.iconBtn, color: 'var(--danger)' }} onClick={() => setConfirmDelResult(res.id)}>✕</button>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              {(['before', 'after'] as const).map(side => {
                const path = side === 'before' ? res.before_path : res.after_path;
                const label = side === 'before' ? 'До' : 'После';
                const uk = `${res.id}-${side}`;
                return (
                  <div key={side} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-2)' }}>{label}</div>
                    {path
                      ? <img src={imgSrc(path)!} alt={label} style={{ width: 72, height: 96, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
                      : <div style={{ width: 72, height: 96, background: 'var(--border)', borderRadius: 8, display: 'grid', placeItems: 'center', fontSize: 22, color: 'var(--text-3)' }}>📷</div>
                    }
                    <label style={{ fontSize: 11, color: 'var(--accent)', cursor: 'pointer', fontWeight: 600 }}>
                      {uploading === uk ? '…' : path ? 'Заменить' : 'Загрузить'}
                      <input type="file" accept="image/jpeg,image/png" style={{ display: 'none' }}
                        disabled={uploading === uk}
                        onChange={e => { const f = e.target.files?.[0]; if (f) uploadImg(res.id, side, f); e.target.value = ''; }} />
                    </label>
                  </div>
                );
              })}
            </div>
            {resultErr[res.id] && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{resultErr[res.id]}</div>}
          </div>
        ))}
      </div>

      <div style={{ borderTop: '1px solid var(--border)', marginTop: 8, paddingTop: 8 }}>
        <BulkResultsSection />
      </div>

      {addSlideOpen && <AddSlideModal results={results} branches={tvLinks} onAdd={addSlide} onClose={() => setAddSlideOpen(false)} />}
      {confirmDelSlide && <ConfirmModal message="Удалить слайд?" onConfirm={() => deleteSlide(confirmDelSlide)} onClose={() => setConfirmDelSlide(null)} />}
      {confirmDelResult && <ConfirmModal message="Удалить карточку? Убедитесь, что она не используется в слайдах." onConfirm={() => deleteResult(confirmDelResult)} onClose={() => setConfirmDelResult(null)} />}
      {slideEditorState && (
        <TvScreenEditor
          mode="slide"
          slideId={slideEditorState.id}
          initialLayout={{ v: 2, elements: slideEditorState.layout.elements }}
          initialFrame={slideEditorState.layout.frame}
          initialMission=""
          onClose={() => { refreshSlides(); setSlideEditorState(null); }}
        />
      )}
      {screenEditorOpen && screenLayout && (
        <TvScreenEditor
          initialLayout={screenLayout}
          initialMission={screenMission}
          onSave={saveScreenLayout}
          onClose={() => setScreenEditorOpen(false)}
        />
      )}
      {templateEditor && (
        <TvScreenEditor
          mode="template"
          templateKind={templateEditor.kind}
          initialTemplate={slideTemplates[templateEditor.kind]}
          initialLayout={screenLayout ?? defaultScreenLayout()}
          initialMission={screenMission}
          onTemplateSave={saveTemplate}
          onClose={() => setTemplateEditor(null)}
        />
      )}
    </div>
  );
}

// ── AppearanceSection (accessible to all users) ───────────────────────────────

function AppearanceSection() {
  const { enabled: tipsOn, setEnabled: setTipsOn } = useTips();
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
  );
  const [navMode, setNavMode] = useState<'tabs' | 'panel' | 'groups'>('panel');
  const [navMini, setNavMini] = useState(false);
  const [sideButtons, setSideButtons] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingNav, setSavingNav] = useState(false);

  // Load nav prefs from server (window.SW_NAV_PREFS is in the shell's window, not this iframe)
  useEffect(() => {
    fetch('/kviz/api/me/ui-prefs', { credentials: 'include' })
      .then(r => r.json())
      .then((d: { nav_mode?: string; nav_mini?: boolean; side_buttons?: boolean }) => {
        if (d.nav_mode && ['tabs','panel','groups'].includes(d.nav_mode)) setNavMode(d.nav_mode as 'tabs'|'panel'|'groups');
        if (typeof d.nav_mini === 'boolean') setNavMini(d.nav_mini);
        if (typeof d.side_buttons === 'boolean') setSideButtons(d.side_buttons);
      })
      .catch(() => {});
  }, []);

  // Listen for nav mode from shell and apply class to document root for CSS
  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (!e.data || e.data.type !== 'sw-nav-mode') return;
      if (e.data.nav_mode) {
        const m = e.data.nav_mode as string;
        setNavMode(m as 'tabs'|'panel'|'groups');
        document.documentElement.classList.remove('html-nav-tabs','html-nav-panel','html-nav-groups');
        document.documentElement.classList.add('html-nav-' + m);
      }
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  async function chooseTheme(val: 'light' | 'dark') {
    if (saving || val === theme) return;
    setSaving(true);
    const prev = theme;
    setTheme(val);
    if (val === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    try { localStorage.setItem('sw-theme', val); } catch {}
    try { window.parent.postMessage({ type: 'sw-theme', theme: val }, window.location.origin); } catch {}
    try {
      const r = await fetch('/kviz/api/me/theme', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ui_theme: val }),
      });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Ошибка'); }
    } catch {
      setTheme(prev);
      if (prev === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
      try { localStorage.setItem('sw-theme', prev); } catch {}
      toast.error('Не удалось сохранить тему. Попробуйте ещё раз.');
    } finally {
      setSaving(false);
    }
  }

  async function saveNavPrefs(nm: string, mini: boolean, sb: boolean) {
    setSavingNav(true);
    try {
      const r = await fetch('/kviz/api/me/ui-prefs', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nav_mode: nm, nav_mini: mini, side_buttons: sb }),
      });
      if (!r.ok) throw new Error('server');
      try { window.parent.postMessage({ type: 'sw-nav-mode', nav_mode: nm, nav_mini: mini, side_buttons: sb }, window.location.origin); } catch {}
    } catch {
      toast.error('Не удалось сохранить настройки меню. Попробуйте ещё раз.');
      // Revert to actual server values
      fetch('/kviz/api/me/ui-prefs', { credentials: 'include' })
        .then(r2 => r2.json())
        .then((d: { nav_mode?: string; nav_mini?: boolean; side_buttons?: boolean }) => {
          if (d.nav_mode && ['tabs','panel','groups'].includes(d.nav_mode)) setNavMode(d.nav_mode as 'tabs'|'panel'|'groups');
          if (typeof d.nav_mini === 'boolean') setNavMini(d.nav_mini);
          if (typeof d.side_buttons === 'boolean') setSideButtons(d.side_buttons);
        })
        .catch(() => {});
    }
    finally { setSavingNav(false); }
  }

  const NAV_MODES: { id: 'tabs' | 'panel' | 'groups'; label: string; preview: React.ReactNode }[] = [
    {
      id: 'tabs', label: 'Вкладки',
      preview: (
        <svg viewBox="0 0 80 54" width={80} height={54} style={{ display: 'block' }}>
          <rect width={80} height={54} rx={5} fill="var(--surface-2,#f2f4f7)" />
          <rect y={4} width={80} height={14} fill="var(--border,#e0e4ea)" />
          {[4,16,28,40,52].map((x, i) => <rect key={i} x={x} y={6} width={9} height={10} rx={2} fill={i===0 ? 'var(--primary)' : 'transparent'} />)}
          <rect x={4} y={22} width={72} height={6} rx={2} fill="var(--border,#e0e4ea)" />
          <rect x={4} y={30} width={50} height={5} rx={2} fill="var(--border,#e0e4ea)" />
        </svg>
      ),
    },
    {
      id: 'panel', label: 'Боковое',
      preview: (
        <svg viewBox="0 0 80 54" width={80} height={54} style={{ display: 'block' }}>
          <rect width={80} height={54} rx={5} fill="var(--surface-2,#f2f4f7)" />
          <rect width={18} height={54} fill="var(--border,#e0e4ea)" />
          <rect x={18} width={62} height={10} fill="var(--border,#e0e4ea)" />
          {[2,12,22,32,42].map((y, i) => <rect key={i} x={2} y={y+2} width={14} height={7} rx={2} fill={i===0 ? 'var(--primary)' : 'transparent'} />)}
          <rect x={22} y={1} width={12} height={8} rx={2} fill="var(--primary)" />
          <rect x={22} y={14} width={52} height={5} rx={2} fill="var(--border,#e0e4ea)" />
          <rect x={22} y={22} width={36} height={4} rx={2} fill="var(--border,#e0e4ea)" />
        </svg>
      ),
    },
    {
      id: 'groups', label: 'Группы',
      preview: (
        <svg viewBox="0 0 80 54" width={80} height={54} style={{ display: 'block' }}>
          <rect width={80} height={54} rx={5} fill="var(--surface-2,#f2f4f7)" />
          <rect width={22} height={54} fill="var(--border,#e0e4ea)" />
          <rect x={2} y={3} width={18} height={5} rx={2} fill="var(--text-3,#bbb)" />
          {[10,16,22].map((y, i) => <rect key={i} x={4} y={y} width={14} height={5} rx={2} fill={i===0 ? 'var(--primary)' : 'transparent'} />)}
          <rect x={2} y={30} width={18} height={5} rx={2} fill="var(--text-3,#bbb)" />
          {[37,43].map((y, i) => <rect key={i} x={4} y={y} width={14} height={5} rx={2} fill="transparent" />)}
          <rect x={26} y={4} width={48} height={5} rx={2} fill="var(--border,#e0e4ea)" />
          <rect x={26} y={12} width={34} height={4} rx={2} fill="var(--border,#e0e4ea)" />
        </svg>
      ),
    },
  ];

  return (
    <div style={S.section}>
      <div style={S.subheader}><div style={S.subTitle}>Оформление</div></div>

      <div style={{ marginBottom: 24 }}>
        <Tip id="settings.appearance.tips">
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' as const }}>
            <input type="checkbox" checked={tipsOn} onChange={e => setTipsOn(e.target.checked)} style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }} />
            <span style={{ fontSize: 14, color: 'var(--text)' }}>Показывать подсказки</span>
          </label>
        </Tip>
      </div>

      <div style={{ marginBottom: 28 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.07em', marginBottom: 12 }}>Тема</div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' as const }}>
          {(['light', 'dark'] as const).map(t => (
            <button key={t} onClick={() => chooseTheme(t)} disabled={saving} style={{
              width: 160, padding: '12px 12px 14px', borderRadius: 'var(--r-lg)',
              border: `2px solid ${theme === t ? 'var(--primary)' : 'var(--border)'}`,
              background: theme === t ? 'var(--primary-soft)' : 'var(--surface)',
              cursor: saving ? 'wait' : 'pointer', textAlign: 'left' as const,
              transition: 'border-color var(--dur-fast), background var(--dur-fast)', fontFamily: 'inherit',
            }}>
              <div style={{ borderRadius: 'var(--r-sm)', overflow: 'hidden', marginBottom: 10, background: t === 'dark' ? '#0b0f14' : '#f2f4f7', border: `1px solid ${t === 'dark' ? '#2a313b' : '#e5e8ec'}`, height: 80, padding: 8 }}>
                <div style={{ height: 10, width: '60%', borderRadius: 4, background: t === 'dark' ? '#151a21' : '#fff', marginBottom: 6 }} />
                <div style={{ height: 7, width: '80%', borderRadius: 3, background: t === 'dark' ? '#1c222b' : '#f1f5f9', marginBottom: 4 }} />
                <div style={{ height: 7, width: '50%', borderRadius: 3, background: t === 'dark' ? '#1c222b' : '#f1f5f9', marginBottom: 8 }} />
                <div style={{ height: 18, width: 56, borderRadius: 5, background: 'var(--primary)' }} />
              </div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>{t === 'light' ? 'Светлая' : 'Тёмная'}</div>
              {theme === t && <div style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 600 }}>Выбрана ✓</div>}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.07em', marginBottom: 12 }}>Меню</div>
        <Tip id="settings.appearance.nav-mode">
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' as const, marginBottom: 16 }}>
            {NAV_MODES.map(m => (
              <button key={m.id} onClick={async () => { if (savingNav || m.id === navMode) return; setNavMode(m.id); await saveNavPrefs(m.id, navMini, sideButtons); }} disabled={savingNav}
                style={{
                  width: 100, padding: '10px 10px 12px', borderRadius: 'var(--r-lg)',
                  border: `2px solid ${navMode === m.id ? 'var(--primary)' : 'var(--border)'}`,
                  background: navMode === m.id ? 'var(--primary-soft)' : 'var(--surface)',
                  cursor: savingNav ? 'wait' : 'pointer', fontFamily: 'inherit',
                  display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 8,
                  transition: 'border-color var(--dur-fast), background var(--dur-fast)',
                }}>
                {m.preview}
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{m.label}</div>
                {navMode === m.id && <div style={{ fontSize: 10, color: 'var(--primary)', fontWeight: 600 }}>Выбрано ✓</div>}
              </button>
            ))}
          </div>
        </Tip>
        {navMode !== 'tabs' && (
          <Tip id="settings.appearance.nav-mini">
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' as const, marginBottom: 10 }}>
              <input type="checkbox" checked={navMini} onChange={async e => { const v = e.target.checked; setNavMini(v); await saveNavPrefs(navMode, v, sideButtons); }} style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }} />
              <span style={{ fontSize: 14, color: 'var(--text)' }}>Компактное меню</span>
            </label>
          </Tip>
        )}
        <Tip id="settings.appearance.side-buttons">
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' as const }}>
            <input type="checkbox" checked={sideButtons} onChange={async e => { const v = e.target.checked; setSideButtons(v); await saveNavPrefs(navMode, navMini, v); }} style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }} />
            <span style={{ fontSize: 14, color: 'var(--text)' }}>Боковые кнопки (только на экране ≥1025px)</span>
          </label>
        </Tip>
      </div>

      <div style={{ marginTop: 28 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.07em', marginBottom: 4 }}>Фон</div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12 }}>Цветные фоны видны только в тёмной теме.</div>
        <AppBgPicker />
      </div>
    </div>
  );
}

const APP_BG_OPTIONS: { id: string; label: string; preview: string }[] = [
  { id: 'default', label: 'Стандартный', preview: 'radial-gradient(60% 70% at 8% 0%,#19a3a6 0,transparent 70%),radial-gradient(60% 80% at 100% 100%,#2a4fc4 0,transparent 70%),#14699b' },
  { id: 'lagoon',  label: 'Лагуна',      preview: 'radial-gradient(ellipse 100% 60% at 10% 100%,rgba(2,189,182,.4) 0,transparent 60%),radial-gradient(ellipse 60% 80% at 95% 5%,rgba(38,60,217,.5) 0,transparent 60%),linear-gradient(160deg,#0d4f6e 0%,#0c2340 60%,#071529 100%)' },
  { id: 'wave',    label: 'Волна',        preview: 'radial-gradient(ellipse 120% 30% at 50% 80%,rgba(2,189,182,.35) 0,transparent 55%),radial-gradient(ellipse 80% 50% at 0% 50%,rgba(38,60,217,.4) 0,transparent 60%),linear-gradient(170deg,#1e3a5f 0%,#0f1f33 100%)' },
  { id: 'dusk',    label: 'Сумерки',      preview: 'radial-gradient(ellipse 80% 60% at 80% 10%,rgba(150,100,230,.5) 0,transparent 60%),radial-gradient(ellipse 60% 80% at 10% 90%,rgba(38,60,217,.4) 0,transparent 60%),linear-gradient(160deg,#2d1b4e 0%,#1a1030 60%,#0a0a1f 100%)' },
];

function AppBgPicker() {
  const [current, setCurrent] = useState<string>(() => {
    try { const p = JSON.parse((window as Window & { SW_APP_BG?: string }).SW_APP_BG || '"lagoon"'); return typeof p === 'string' ? p : 'lagoon'; } catch { return 'lagoon'; }
  });
  const [saving, setSaving] = useState(false);

  async function choose(id: string) {
    if (saving || id === current) return;
    const prev = current;
    setCurrent(id);
    try { window.parent.postMessage({ type: 'sw-app-bg', app_bg: id }, window.location.origin); } catch {}
    setSaving(true);
    try {
      const r = await fetch('/kviz/api/me/ui-prefs', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_bg: id }),
      });
      if (!r.ok) throw new Error();
    } catch {
      setCurrent(prev);
      try { window.parent.postMessage({ type: 'sw-app-bg', app_bg: prev }, window.location.origin); } catch {}
      toast.error('Не удалось сохранить фон.');
    } finally { setSaving(false); }
  }

  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' as const }}>
      {APP_BG_OPTIONS.map(opt => (
        <button key={opt.id} onClick={() => choose(opt.id)} disabled={saving}
          style={{ width: 90, padding: '10px 10px 12px', borderRadius: 'var(--r-lg)',
            border: `2px solid ${current === opt.id ? 'var(--primary)' : 'var(--border)'}`,
            background: current === opt.id ? 'var(--primary-soft)' : 'var(--surface)',
            cursor: saving ? 'wait' : 'pointer', fontFamily: 'inherit',
            display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 8,
            transition: 'border-color var(--dur-fast), background var(--dur-fast)' }}>
          <div style={{ width: '100%', height: 50, borderRadius: 7, background: opt.preview, flexShrink: 0 }} />
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{opt.label}</div>
          {current === opt.id && <div style={{ fontSize: 10, color: 'var(--primary)', fontWeight: 600 }}>Выбран ✓</div>}
        </button>
      ))}
    </div>
  );
}

// ── SoundsSection ─────────────────────────────────────────────────────────────

const SOUND_EVENTS = [
  { key: 'new_lead',       label: 'Новая заявка' },
  { key: 'touch_due',      label: 'Касание на сегодня' },
  { key: 'task_due',       label: 'Задача просрочена' },
  { key: 'booking_missed', label: 'Запись без статуса' },
  { key: 'shift_start',    label: 'Начало смены' },
  { key: 'message',        label: 'Новое сообщение в чате' },
  { key: 'feed',           label: 'Новая публикация в ленте' },
  { key: 'notify',         label: 'Уведомление' },
  { key: 'summary_open',   label: 'Открытие сводки' },
  { key: 'achievement',    label: 'Достижение выдано' },
];

const MELODY_LABELS: Record<string, string> = {
  '2toon': 'Два тона', 'ok': 'ОК', 'classic': 'Классика', 'crash': 'Тарелки',
  'disck': 'Диск', 'error': 'Ошибка', 'hw': 'Сигнал', 'old': 'Ретро',
  'old2': 'Ретро 2', 'rim': 'Барабан', 'steam': 'Щелчок', 'toon': 'Мультяшный',
};
const ALL_MELODIES = ['2toon','ok','classic','crash','disck','error','hw','old','old2','rim','steam','toon'];

type SoundEventPrefs = { on?: boolean; sound?: string | null; volume?: number | null };
type SoundPrefs = { enabled?: boolean; volume?: number; events?: Record<string, SoundEventPrefs> };

function SoundsSection() {
  const [prefs, setPrefs] = useState<SoundPrefs>({ enabled: false, volume: 70, events: {} });
  const [policy, setPolicy] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/kviz/api/me/prefs/sounds', { credentials: 'include' })
      .then(r => r.ok ? r.json() : {})
      .then(d => {
        const data = d as { effective?: SoundPrefs; policy?: Record<string, unknown> };
        setPrefs(data.effective || (d as SoundPrefs));
        setPolicy(data.policy || null);
      })
      .catch(() => {});
  }, []);

  async function save(updated: SoundPrefs) {
    setPrefs(updated);
    setBusy(true);
    try {
      const r = await fetch('/kviz/api/me/prefs/sounds', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        toast.error((data as Record<string,string>).error || 'Ошибка сохранения');
      } else {
        const resp = await r.json().catch(() => ({})) as { effective?: SoundPrefs };
        if (resp.effective) setPrefs(resp.effective);
        if ((window as unknown as Record<string,unknown>).ui) {
          ((window as unknown as Record<string, { updateSoundPrefs?: (p: unknown) => void }>).ui).updateSoundPrefs?.(resp.effective);
        }
      }
    } catch { toast.error('Ошибка сохранения'); }
    finally { setBusy(false); }
  }

  function setEvent(key: string, patch: Partial<SoundEventPrefs>) {
    const events = { ...(prefs.events || {}) };
    events[key] = { ...(events[key] || {}), ...patch };
    save({ ...prefs, events });
  }

  function resetDefaults() {
    save({ enabled: prefs.enabled, volume: 70, events: {} });
  }

  const defSounds: Record<string,string> = (typeof window !== 'undefined' && (window as unknown as Record<string, Record<string,string>>).ui?.DEFAULT_SOUNDS) || {
    new_lead:'2toon', touch_due:'toon', task_due:'error', booking_missed:'disck',
    shift_start:'classic', message:'steam', feed:'ok', notify:'old', summary_open:'hw', achievement:'crash',
  };

  function testEv(key: string) {
    const ev = prefs.events?.[key] || {};
    const sound = ev.sound || defSounds[key] || 'ping';
    const vol = typeof ev.volume === 'number' ? ev.volume : (prefs.volume ?? 70);
    const ui = (window as unknown as Record<string, { testSound?: (a: string, b: string, c: number) => void }>).ui;
    ui?.testSound?.(key, sound, vol);
  }

  const lockedEvents: string[] = Array.isArray((policy as Record<string,unknown> | null)?.locked_events)
    ? ((policy as Record<string,string[]>).locked_events) : [];
  const policyEnabled = !!(policy as Record<string,unknown> | null)?.lock_enabled;

  const enabled = !!prefs.enabled;
  const masterVol = prefs.volume ?? 70;

  const rowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border)' };
  const selStyle: React.CSSProperties = { fontSize: 12, padding: '3px 6px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--input-bg,var(--surface))', color: 'var(--text)', fontFamily: 'inherit', cursor: 'pointer' };
  const btnStyle: React.CSSProperties = { fontSize: 11, padding: '3px 8px', border: '1px solid var(--border)', borderRadius: 6, background: 'none', color: 'var(--text-2)', cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 };

  return (
    <div style={S.section}>
      <div style={S.subheader}><div style={S.subTitle}>Звуки</div></div>
      <p style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 20 }}>CRM не управляет громкостью самого компьютера и колонок.</p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 480 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' }}>
          <input type="checkbox" checked={enabled} onChange={e => save({ ...prefs, enabled: e.target.checked })} disabled={busy}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }} />
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>Включить звуки</span>
        </label>

        {enabled && (<>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 13, color: 'var(--text-2)', minWidth: 120 }}>Общая громкость</span>
            <input type="range" min={0} max={100} value={masterVol}
              onChange={e => save({ ...prefs, volume: Number(e.target.value) })}
              style={{ flex: 1, accentColor: 'var(--primary)' as string }} disabled={busy} />
            <span style={{ fontSize: 12, color: 'var(--text-2)', minWidth: 32 }}>{masterVol}%</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 0, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
            {/* header row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', background: 'var(--surface-2,var(--surface))', fontSize: 11, fontWeight: 700, color: 'var(--text-3)', borderBottom: '1px solid var(--border)' }}>
              <span style={{ width: 20 }}></span>
              <span style={{ flex: 1 }}>Событие</span>
              <span style={{ width: 110 }}>Мелодия</span>
              <span style={{ width: 90 }}>Громкость</span>
              <span style={{ width: 68 }}></span>
            </div>
            {SOUND_EVENTS.map(ev => {
              const evPrefs = prefs.events?.[ev.key] || {};
              const isOn = evPrefs.on !== false;
              const curSound = evPrefs.sound || '';
              const curVol = typeof evPrefs.volume === 'number' ? evPrefs.volume : null;
              const locked = policyEnabled && lockedEvents.includes(ev.key);
              return (
                <div key={ev.key} style={{ ...rowStyle, padding: '6px 10px', background: locked ? 'var(--surface-2,var(--surface))' : undefined, opacity: locked ? 0.75 : 1 }}>
                  {locked
                    ? <span title={`Заблокировано политикой отдела`} style={{ fontSize: 14, cursor: 'default' }}>🔒</span>
                    : <input type="checkbox" checked={isOn} onChange={e => setEvent(ev.key, { on: e.target.checked })} disabled={busy}
                        style={{ width: 15, height: 15, cursor: 'pointer', accentColor: 'var(--primary)', flexShrink: 0 }} />
                  }
                  <span style={{ flex: 1, fontSize: 13, color: 'var(--text)' }}>{ev.label}</span>
                  <select value={curSound} onChange={e => setEvent(ev.key, { sound: e.target.value || null })}
                    disabled={busy || locked} style={{ ...selStyle, width: 110 }}>
                    <option value="">по умолчанию ({MELODY_LABELS[defSounds[ev.key]] || defSounds[ev.key]})</option>
                    {ALL_MELODIES.map(m => <option key={m} value={m}>{MELODY_LABELS[m] || m}</option>)}
                  </select>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, width: 90 }}>
                    <input type="range" min={0} max={100} value={curVol ?? masterVol}
                      onChange={e => setEvent(ev.key, { volume: Number(e.target.value) === masterVol ? null : Number(e.target.value) })}
                      disabled={busy || locked} style={{ width: 60, accentColor: 'var(--primary)' as string }} />
                    <span style={{ fontSize: 11, color: 'var(--text-3)', minWidth: 24 }}>{curVol ?? masterVol}%</span>
                  </div>
                  <button onClick={() => testEv(ev.key)} style={btnStyle} disabled={busy} title="Проверить звук">▶</button>
                </div>
              );
            })}
          </div>

          <button onClick={resetDefaults} disabled={busy}
            style={{ alignSelf: 'flex-start', fontSize: 13, padding: '6px 14px', border: '1px solid var(--border)', borderRadius: 8, background: 'none', cursor: 'pointer', color: 'var(--text-2)', fontFamily: 'inherit' }}>
            Вернуть по умолчанию
          </button>
        </>)}
      </div>
    </div>
  );
}

// ── SoundsPolicySection ────────────────────────────────────────────────────────

interface DeptRule { lock_enabled: boolean; min_volume: number; locked_events: string[] }
const EMPTY_RULE: DeptRule = { lock_enabled: false, min_volume: 0, locked_events: [] };
const LOCKABLE = SOUND_EVENTS.filter(e => e.key !== 'summary_open');

function SoundsPolicySection() {
  const canEdit = usePerm('settings.sounds', 'edit');
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  const [config, setConfig] = useState<Record<string, DeptRule>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/kviz/api/settings/sounds/policy', { credentials: 'include' })
      .then(r => r.ok ? r.json() : { departments: [], config: {} })
      .then((d: { departments?: { id: string; name: string }[]; config?: Record<string, DeptRule> }) => {
        setDepts(d.departments || []);
        setConfig(d.config || {});
      })
      .catch(() => {});
  }, []);

  async function saveConfig(updated: Record<string, DeptRule>) {
    setConfig(updated);
    setBusy(true);
    try {
      const r = await fetch('/kviz/api/settings/sounds/policy', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: updated }),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        toast.error((data as Record<string,string>).error || 'Ошибка сохранения');
      } else {
        toast.success('Сохранено');
      }
    } catch { toast.error('Ошибка сохранения'); }
    finally { setBusy(false); }
  }

  function patchDept(deptId: string, patch: Partial<DeptRule>) {
    const cur = config[deptId] || { ...EMPTY_RULE };
    saveConfig({ ...config, [deptId]: { ...cur, ...patch } });
  }

  function applyAll(deptId: string) {
    const rule = config[deptId] || { ...EMPTY_RULE };
    const next: Record<string, DeptRule> = {};
    for (const d of depts) next[d.id] = { ...rule };
    saveConfig(next);
  }

  if (!canEdit) {
    return (
      <div style={S.section}>
        <div style={S.subheader}><div style={S.subTitle}>Звуки по отделам</div></div>
        <p style={{ fontSize: 13, color: 'var(--text-3)' }}>Нет прав на редактирование.</p>
      </div>
    );
  }

  return (
    <div style={S.section}>
      <div style={S.subheader}><div style={S.subTitle}>Звуки по отделам</div></div>
      <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 20 }}>
        Настройте ограничения по отделам. На Разработчика запреты не действуют.
      </p>
      {depts.length === 0 && <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Отделы не найдены</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        {depts.map(dept => {
          const rule: DeptRule = config[dept.id] || { ...EMPTY_RULE };
          return (
            <div key={dept.id} style={{ background: 'var(--surface-2)', borderRadius: 12, padding: '14px 16px', border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>{dept.name}</span>
                <Tip id="settings.sounds-policy.apply-all">
                  <button className="btn-secondary btn-sm" disabled={busy} onClick={() => applyAll(dept.id)}>Применить ко всем</button>
                </Tip>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' }}>
                  <input type="checkbox" checked={rule.lock_enabled} disabled={busy}
                    onChange={e => patchDept(dept.id, { lock_enabled: e.target.checked })}
                    style={{ width: 15, height: 15, accentColor: 'var(--primary)', cursor: 'pointer' }} />
                  <span style={{ fontSize: 13, color: 'var(--text)' }}>Включить политику</span>
                </label>
                {rule.lock_enabled && (<>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-2)', minWidth: 140 }}>Мин. громкость</span>
                    <input type="range" min={0} max={100} value={rule.min_volume} disabled={busy}
                      onChange={e => setConfig(prev => ({ ...prev, [dept.id]: { ...(prev[dept.id] || EMPTY_RULE), min_volume: Number(e.target.value) } }))}
                      onMouseUp={e => patchDept(dept.id, { min_volume: Number((e.target as HTMLInputElement).value) })}
                      onTouchEnd={e => patchDept(dept.id, { min_volume: Number((e.target as HTMLInputElement).value) })}
                      style={{ flex: 1, accentColor: 'var(--primary)' as string }} />
                    <span style={{ fontSize: 12, color: 'var(--text-2)', minWidth: 32 }}>{rule.min_volume}%</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
                    {LOCKABLE.map(ev => {
                      const checked = rule.locked_events.includes(ev.key);
                      return (
                        <label key={ev.key} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none', fontSize: 12 }}>
                          <input type="checkbox" checked={checked} disabled={busy}
                            onChange={e => {
                              const next = e.target.checked
                                ? [...rule.locked_events, ev.key]
                                : rule.locked_events.filter(k => k !== ev.key);
                              patchDept(dept.id, { locked_events: next });
                            }}
                            style={{ width: 13, height: 13, accentColor: 'var(--primary)', cursor: 'pointer' }} />
                          <span style={{ color: 'var(--text)' }}>{ev.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </>)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── SummaryPrefsSection ───────────────────────────────────────────────────────

const ALL_SUMMARY_BLOCKS: { code: string; label: string }[] = [
  { code: 'my_bookings',       label: 'Расписание на сегодня' },
  { code: 'my_tasks',          label: 'Мои задачи' },
  { code: 'next_shift',        label: 'Следующая смена' },
  { code: 'my_sales_shift',    label: 'Мои продажи сегодня' },
  { code: 'branch_plan',       label: 'Продажи филиала' },
  { code: 'new_leads',         label: 'Новые заявки' },
  { code: 'birthdays',         label: 'Дни рождения' },
  { code: 'plans_ending',      label: 'Абонементы заканчиваются' },
  { code: 'cash_not_closed',   label: 'Касса не закрыта' },
  { code: 'shift_not_accepted',label: 'Смена не принята' },
  { code: 'cash_diff',         label: 'Расхождение кассы' },
];
const DEFAULT_BLOCKS = ['my_bookings', 'my_tasks', 'next_shift'];

function SummaryPrefsSection() {
  const [prefs, setPrefs] = useState<Record<string, unknown>>({ enabled: true, auto_open: true, blocks: DEFAULT_BLOCKS });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/kviz/api/me/prefs/summary', { credentials: 'include' })
      .then(r => r.ok ? r.json() : {})
      .then(d => setPrefs({ ...{ enabled: true, auto_open: true, blocks: DEFAULT_BLOCKS }, ...(d as Record<string, unknown>) }))
      .catch(() => {});
  }, []);

  async function update(patch: Record<string, unknown>) {
    const prev = { ...prefs };
    const updated = { ...prefs, ...patch };
    setPrefs(updated);
    setBusy(true);
    try {
      const r = await fetch('/kviz/api/me/prefs/summary', {
        method: 'PUT', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        toast.error((data as Record<string,string>).error || 'Ошибка сохранения');
        setPrefs(prev);
      }
    } catch { toast.error('Ошибка сохранения'); setPrefs(prev); }
    finally { setBusy(false); }
  }

  const blocks: string[] = Array.isArray(prefs.blocks) ? (prefs.blocks as string[]) : DEFAULT_BLOCKS;

  function toggleBlock(code: string) {
    const next = blocks.includes(code) ? blocks.filter(b => b !== code) : [...blocks, code];
    update({ blocks: next });
  }
  function moveBlock(code: string, dir: -1 | 1) {
    const idx = blocks.indexOf(code);
    if (idx < 0) return;
    const next = [...blocks];
    const swap = idx + dir;
    if (swap < 0 || swap >= next.length) return;
    [next[idx], next[swap]] = [next[swap], next[idx]];
    update({ blocks: next });
  }

  return (
    <div style={S.section}>
      <div style={S.subheader}><div style={S.subTitle}>Сводка</div></div>
      <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 20 }}>
        Показывает погоду, приветствие и блоки с данными при входе.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 420 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' as const }}>
          <input type="checkbox" checked={prefs.enabled !== false} onChange={e => update({ enabled: e.target.checked })} disabled={busy}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }} />
          <span style={{ fontSize: 14, color: 'var(--text)' }}>Показывать сводку</span>
        </label>
        {prefs.enabled !== false && (<>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' as const }}>
            <input type="checkbox" checked={prefs.auto_open !== false} onChange={e => update({ auto_open: e.target.checked })} disabled={busy}
              style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }} />
            <span style={{ fontSize: 14, color: 'var(--text)' }}>Открывать автоматически один раз в день</span>
          </label>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 10 }}>Блоки в сводке</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {ALL_SUMMARY_BLOCKS.map(b => {
                const active = blocks.includes(b.code);
                const idx = blocks.indexOf(b.code);
                return (
                  <div key={b.code} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, cursor: 'pointer', userSelect: 'none' as const }}>
                      <input type="checkbox" checked={active} onChange={() => toggleBlock(b.code)} disabled={busy}
                        style={{ width: 15, height: 15, cursor: 'pointer', accentColor: 'var(--primary)' }} />
                      <span style={{ fontSize: 13, color: 'var(--text)' }}>{b.label}</span>
                    </label>
                    {active && (
                      <div style={{ display: 'flex', gap: 2 }}>
                        <button onClick={() => moveBlock(b.code, -1)} disabled={busy || idx <= 0} title="Вверх"
                          style={{ background: 'none', border: 'none', cursor: idx > 0 ? 'pointer' : 'default', color: idx > 0 ? 'var(--text-2)' : 'var(--border)', fontSize: 12, padding: '2px 4px' }}>↑</button>
                        <button onClick={() => moveBlock(b.code, 1)} disabled={busy || idx >= blocks.length - 1} title="Вниз"
                          style={{ background: 'none', border: 'none', cursor: idx < blocks.length - 1 ? 'pointer' : 'default', color: idx < blocks.length - 1 ? 'var(--text-2)' : 'var(--border)', fontSize: 12, padding: '2px 4px' }}>↓</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>)}
      </div>
    </div>
  );
}

// ── Main SettingsPage ──────────────────────────────────────────────────────────

// ── CRM: Lead Rules ───────────────────────────────────────────────────────────

interface LeadRule { id: string; code: string; is_enabled: boolean; params: Record<string, unknown> }

const RULE_LABELS: Record<string, string> = {
  lead_first_contact: 'Первый контакт (при создании заявки)',
  stage_task: 'Задача при входе в этап',
};
const RULE_PARAM_FIELDS: Record<string, { key: string; label: string; type?: string }[]> = {
  lead_first_contact: [
    { key: 'funnel_name',    label: 'Воронка (содержит)',      type: 'text' },
    { key: 'task_type',      label: 'Тип задачи',              type: 'text' },
    { key: 'due_in_minutes', label: 'Срок через (мин)',        type: 'number' },
    { key: 'text',           label: 'Текст задачи',            type: 'text' },
  ],
  stage_task: [
    { key: 'funnel_name',    label: 'Воронка (содержит)',      type: 'text' },
    { key: 'stage_name',     label: 'Этап (содержит)',         type: 'text' },
    { key: 'task_type',      label: 'Тип задачи',              type: 'text' },
    { key: 'due_in_minutes', label: 'Срок через (мин, 0=без)', type: 'number' },
    { key: 'text',           label: 'Текст задачи',            type: 'text' },
  ],
};

function LeadRulesSection() {
  const [rules, setRules] = useState<LeadRule[]>([]);
  const [editId, setEditId] = useState<string | null>(null);
  const [params, setParams] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  async function load() {
    const { ok, data } = await api('GET', '/kviz/api/crm/lead-rules');
    if (ok && Array.isArray(data)) setRules(data);
  }
  useEffect(() => { load(); }, []);

  async function toggleEnabled(rule: LeadRule) {
    const { ok, data } = await api('PATCH', `/kviz/api/crm/lead-rules/${rule.id}`, { is_enabled: !rule.is_enabled });
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    load();
  }

  async function saveParams(rule: LeadRule) {
    setSaving(true); setErr('');
    const { ok, data } = await api('PATCH', `/kviz/api/crm/lead-rules/${rule.id}`, { params });
    setSaving(false);
    if (!ok) { setErr((data as Record<string,unknown>)?.error as string ?? 'Ошибка'); return; }
    setEditId(null); load();
  }

  return (
    <div style={S.section}>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      {rules.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Правила не настроены в базе данных</div>}
      {rules.map(rule => (
        <div key={rule.id} style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', padding: '10px 14px', gap: 8, background: 'var(--surface-2)', borderRadius: '10px 10px 0 0' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{RULE_LABELS[rule.code] ?? rule.code}</div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{rule.code}</div>
            </div>
            <button
              onClick={() => toggleEnabled(rule)}
              style={{ padding: '4px 12px', border: 'none', borderRadius: 6, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', background: rule.is_enabled ? 'var(--primary)' : 'var(--surface-2)', color: rule.is_enabled ? '#fff' : 'var(--text-2)' }}
            >
              {rule.is_enabled ? 'Включено' : 'Выключено'}
            </button>
            <button style={S.editBtn} onClick={() => { setEditId(editId === rule.id ? null : rule.id); setParams({ ...rule.params }); }}>
              {editId === rule.id ? 'Скрыть' : 'Параметры'}
            </button>
          </div>
          {editId === rule.id && (
            <div style={{ padding: '12px 14px' }}>
              {(RULE_PARAM_FIELDS[rule.code] ?? []).map(f => (
                <div key={f.key} style={{ marginBottom: 8 }}>
                  <label style={S.label}>{f.label}</label>
                  <input
                    style={S.inp} type={f.type ?? 'text'}
                    value={String(params[f.key] ?? '')}
                    onChange={e => setParams(p => ({ ...p, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value }))}
                  />
                </div>
              ))}
              <button style={S.saveBtn} disabled={saving} onClick={() => saveParams(rule)}>{saving ? 'Сохранение...' : 'Сохранить'}</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface NavSectionDef { id: Section; label: string; Icon: LucideIcon; permKey?: string; tip?: string; anyPermKeys?: string[] }
// ── KassaCardsSection ──────────────────────────────────────────────────────────

const KCARD_COLORS = ['teal','blue','violet','pink','orange','yellow','green','gray'] as const;
type KCardColor = typeof KCARD_COLORS[number];

interface KassaCard {
  id?: string; group_code: string; card_type: 'folder' | 'plan' | 'product';
  item_id: string | null; title: string; color: KCardColor;
  sort: number; is_hidden: boolean;
}

function KassaCardsSection() {
  const canEdit = usePerm('settings.kassa_cards', 'edit');
  const [cards, setCards] = useState<KassaCard[]>([]);
  const [plans, setPlans] = useState<{ id: string; name: string; kind: string }[]>([]);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    const [cr, pr, pdr] = await Promise.all([
      api('GET', '/kviz/api/crm/kassa-cards'),
      api('GET', '/kviz/api/crm/plans'),
      api('GET', '/kviz/api/crm/products'),
    ]);
    setPlans(Array.isArray(pr.data) ? pr.data : []);
    const rawPd = Array.isArray(pdr.data) ? pdr.data : ((pdr.data as { products?: unknown[] })?.products ?? []);
    setProducts(rawPd as { id: string; name: string }[]);
    if (Array.isArray(cr.data)) {
      setCards(cr.data as KassaCard[]);
    } else {
      // Build default from plans + products (not yet configured)
      setCards([]);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Build merged list: DB cards + unconfigured plans/products
  const merged = useMemo(() => {
    const configured = new Map(cards.filter(c => c.item_id).map(c => [c.item_id!, c]));
    const result: KassaCard[] = [...cards];
    // Add unconfigured plans
    for (const p of plans) {
      if (!configured.has(p.id)) {
        result.push({ group_code: p.kind === 'abonement' ? 'abonement' : 'service', card_type: 'plan', item_id: p.id, title: p.name, color: 'teal', sort: 9999, is_hidden: false });
      }
    }
    // Add unconfigured products
    for (const p of products) {
      if (!configured.has(p.id)) {
        result.push({ group_code: 'product', card_type: 'product', item_id: p.id, title: p.name, color: 'gray', sort: 9999, is_hidden: false });
      }
    }
    return result.sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title, 'ru'));
  }, [cards, plans, products]);

  function move(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= merged.length) return;
    const updated = [...merged];
    [updated[idx], updated[target]] = [updated[target], updated[idx]];
    setCards(updated.map((c, i) => ({ ...c, sort: i })));
  }

  function setColor(itemId: string | null, group: string, color: KCardColor) {
    setCards(cs => {
      const existing = cs.find(c => c.item_id === itemId && c.group_code === group);
      if (existing) return cs.map(c => c.item_id === itemId && c.group_code === group ? { ...c, color } : c);
      const tmpl = merged.find(c => c.item_id === itemId && c.group_code === group);
      if (!tmpl) return cs;
      return [...cs, { ...tmpl, color }];
    });
  }

  function toggleHide(itemId: string | null, group: string) {
    setCards(cs => {
      const existing = cs.find(c => c.item_id === itemId && c.group_code === group);
      if (existing) return cs.map(c => c.item_id === itemId && c.group_code === group ? { ...c, is_hidden: !c.is_hidden } : c);
      const tmpl = merged.find(c => c.item_id === itemId && c.group_code === group);
      if (!tmpl) return cs;
      return [...cs, { ...tmpl, is_hidden: true }];
    });
  }

  async function save() {
    setSaving(true); setMsg('');
    const { ok } = await api('PUT', '/kviz/api/crm/kassa-cards', merged.map((c, i) => ({ ...c, sort: i })));
    setSaving(false);
    if (ok) { setMsg('Сохранено'); load(); } else setMsg('Ошибка сохранения');
  }

  const groupLabel = (g: string) => ({ abonement: 'Абонементы', service: 'Услуги', product: 'Мерч' }[g] ?? g);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 700 }}>Карточки кассы</div>
        {canEdit && <button style={{ padding: '7px 16px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }} onClick={save} disabled={saving}>{saving ? '…' : 'Сохранить'}</button>}
      </div>
      {msg && <div style={{ marginBottom: 10, fontSize: 13, color: msg.startsWith('Ошибка') ? 'var(--danger)' : 'var(--success)' }}>{msg}</div>}
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 12 }}>Порядок, цвет и видимость позиций в кассе. Перетяните или используйте стрелки.</div>
      {merged.map((c, idx) => {
        const cardState = cards.find(x => x.item_id === c.item_id && x.group_code === c.group_code);
        const color: KCardColor = cardState?.color ?? c.color;
        const hidden = cardState?.is_hidden ?? c.is_hidden;
        return (
          <div key={`${c.group_code}-${c.item_id ?? c.title}-${idx}`} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '7px 10px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, marginBottom: 6, opacity: hidden ? 0.55 : 1 }}>
            <span style={{ fontSize: 11, color: 'var(--text-3)', width: 72, flexShrink: 0 }}>{groupLabel(c.group_code)}</span>
            <span style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>{c.title}</span>
            {/* Color swatch */}
            <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
              {KCARD_COLORS.map(clr => (
                <button key={clr} title={clr} onClick={() => canEdit && setColor(c.item_id, c.group_code, clr)}
                  style={{ width: 18, height: 18, borderRadius: 4, border: color === clr ? '2px solid var(--text)' : '1px solid var(--border)', background: `var(--kcard-${clr})`, cursor: canEdit ? 'pointer' : 'default', padding: 0 }} />
              ))}
            </div>
            {canEdit && (
              <>
                <button title={hidden ? 'Показать' : 'Скрыть'} onClick={() => toggleHide(c.item_id, c.group_code)}
                  style={{ padding: '2px 6px', background: 'none', border: '1px solid var(--border)', borderRadius: 4, fontSize: 12, cursor: 'pointer', color: hidden ? 'var(--warning)' : 'var(--text-2)', fontFamily: 'inherit' }}>
                  {hidden ? '👁 Скрыто' : '👁'}
                </button>
                <button onClick={() => move(idx, -1)} disabled={idx === 0} style={{ padding: '2px 5px', background: 'none', border: '1px solid var(--border)', borderRadius: 4, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>↑</button>
                <button onClick={() => move(idx, 1)} disabled={idx === merged.length - 1} style={{ padding: '2px 5px', background: 'none', border: '1px solid var(--border)', borderRadius: 4, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>↓</button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── KassaPasswordsSection ─────────────────────────────────────────────────────

function KassaPasswordsSection() {
  const [status, setStatus] = useState<{ locked: boolean; locked_at: string | null; failed_attempts: number; has_sales_password: boolean; has_full_password: boolean; master_configured: boolean } | null>(null);
  const [salesPass, setSalesPass] = useState('');
  const [salesPass2, setSalesPass2] = useState('');
  const [fullPass, setFullPass] = useState('');
  const [fullPass2, setFullPass2] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState('');

  const canEdit = usePerm('settings.kassa_passwords', 'edit');

  const load = useCallback(async () => {
    const { data } = await api('GET', '/kviz/api/crm/kassa/status');
    if (data && data.locked !== undefined) setStatus(data);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function setPassword(kind: 'sales' | 'full', password: string, password2: string) {
    if (password !== password2) { setErr('Пароли не совпадают'); return; }
    setSaving(kind); setErr(''); setMsg('');
    const { ok, data } = await api('POST', '/kviz/api/crm/kassa/set-password', { kind, password: password || undefined });
    setSaving('');
    if (ok) { setMsg(`Пароль ${kind === 'sales' ? 'продаж' : 'полного доступа'} сохранён`); setSalesPass(''); setSalesPass2(''); setFullPass(''); setFullPass2(''); load(); }
    else setErr((data as { error?: string }).error || 'Ошибка');
  }

  async function unlock() {
    setSaving('unlock'); setErr(''); setMsg('');
    const { ok, data } = await api('POST', '/kviz/api/crm/kassa/unlock');
    setSaving('');
    if (ok) { setMsg('Касса разблокирована'); load(); }
    else setErr((data as { error?: string }).error || 'Ошибка');
  }

  return (
    <div style={S.section}>
      <div style={S.subTitle}>Пароли кассы</div>
      <p style={{ fontSize: 13, color: 'var(--text-2)', margin: '8px 0 16px' }}>
        Пароль кассы запрашивается при каждом открытии вкладки «Касса». Режим «Продажи» — только продажи и закрытие смены. Режим «Полный» — всё.
      </p>
      {status && (
        <div style={{ background: status.locked ? 'var(--danger-soft)' : 'var(--success-soft,#e8f5e9)', color: status.locked ? 'var(--danger)' : 'var(--success)', padding: '8px 12px', borderRadius: 8, fontSize: 13, marginBottom: 16 }}>
          {status.locked
            ? `🔒 Касса заблокирована с ${new Date(status.locked_at!).toLocaleString('ru-RU')} · ${status.failed_attempts} неверных попыток`
            : `✓ Касса не заблокирована · неверных попыток: ${status.failed_attempts}`}
        </div>
      )}
      {status && (
        <div style={{ fontSize: 13, color: status.master_configured ? 'var(--success)' : 'var(--text-2)', marginBottom: 12 }}>
          Мастер-пароль: {status.master_configured ? '✓ настроен (env)' : 'не настроен — разблокировка только вручную через Render'}
        </div>
      )}
      {status?.locked && canEdit && (
        <button style={{ ...S.saveBtn, marginBottom: 16, background: 'var(--danger)' }} disabled={saving === 'unlock'} onClick={unlock}>
          {saving === 'unlock' ? '…' : 'Разблокировать кассу'}
        </button>
      )}
      {err && <div style={S.errBox}>{err}</div>}
      {msg && <div style={{ background: 'var(--success-soft,#e8f5e9)', color: 'var(--success)', padding: '8px 12px', borderRadius: 8, fontSize: 13, marginBottom: 12 }}>{msg}</div>}
      {canEdit && (
        <>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                Пароль «Продажи» {status?.has_sales_password ? '(установлен)' : '(не установлен)'}
              </div>
              <label style={S.label}>Новый пароль (пусто = удалить)</label>
              <input style={S.inp} type="password" value={salesPass} onChange={e => setSalesPass(e.target.value)} placeholder="Пароль режима продаж" />
              <label style={{ ...S.label, marginTop: 8 }}>Повторите пароль</label>
              <input style={S.inp} type="password" value={salesPass2} onChange={e => setSalesPass2(e.target.value)} placeholder="Повторите пароль" />
              <button style={{ ...S.saveBtn, marginTop: 10 }} disabled={saving === 'sales'} onClick={() => setPassword('sales', salesPass, salesPass2)}>
                {saving === 'sales' ? '…' : 'Сохранить'}
              </button>
            </div>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                Пароль «Полный доступ» {status?.has_full_password ? '(установлен)' : '(не установлен)'}
              </div>
              <label style={S.label}>Новый пароль (пусто = удалить)</label>
              <input style={S.inp} type="password" value={fullPass} onChange={e => setFullPass(e.target.value)} placeholder="Пароль полного доступа" />
              <label style={{ ...S.label, marginTop: 8 }}>Повторите пароль</label>
              <input style={S.inp} type="password" value={fullPass2} onChange={e => setFullPass2(e.target.value)} placeholder="Повторите пароль" />
              <button style={{ ...S.saveBtn, marginTop: 10 }} disabled={saving === 'full'} onClick={() => setPassword('full', fullPass, fullPass2)}>
                {saving === 'full' ? '…' : 'Сохранить'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

interface NavGroupDef   { id: string;  label: string; sections: NavSectionDef[] }

// ── Aggregator Section ─────────────────────────────────────────────────────────

interface AggSettings { has_key: boolean; channel_id: string | null; create_leads: boolean; greeting_enabled: boolean; greeting_text: string | null; offhours_enabled: boolean; offhours_text: string | null; repeat_gap_hours: number; webhook_set_at: string | null }
interface WzChannel { id: string; name: string; transport: string; state: string }
interface WzWebhookStatus { url_display: string | null; matches: boolean; last_inbound_at: string | null }

function AggregatorSection() {
  const canEdit = usePerm('settings.aggregator', 'edit');
  const [settings, setSettings] = useState<AggSettings | null>(null);
  const [channels, setChannels] = useState<WzChannel[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState<Partial<AggSettings & { channel_id: string | null }>>({});
  const [webhookStatus, setWebhookStatus] = useState<WzWebhookStatus | null>(null);
  const [checkingWh, setCheckingWh] = useState(false);

  async function load() {
    const [rs, rc] = await Promise.all([
      api('GET', '/kviz/api/crm/aggregator/settings'),
      api('GET', '/kviz/api/crm/aggregator/channels'),
    ]);
    let chList: WzChannel[] = [];
    if (rc.ok) { chList = rc.data.channels ?? []; setChannels(chList); }
    if (rs.ok) {
      setSettings(rs.data);
      // auto-select channel_id if empty and single WhatsApp channel exists
      let cid = rs.data.channel_id ?? null;
      if (!cid) {
        const wzChans = chList.filter((c: WzChannel) => c.transport?.toLowerCase().includes('whatsapp') || c.transport === 'waba');
        if (wzChans.length === 1) cid = wzChans[0].id;
      }
      setForm({ channel_id: cid, greeting_enabled: rs.data.greeting_enabled, greeting_text: rs.data.greeting_text ?? '', offhours_enabled: rs.data.offhours_enabled, offhours_text: rs.data.offhours_text ?? '', repeat_gap_hours: rs.data.repeat_gap_hours ?? 24 });
    }
  }
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function checkWebhook() {
    setCheckingWh(true);
    const r = await api('GET', '/kviz/api/crm/aggregator/webhook-status');
    setCheckingWh(false);
    if (r.ok) setWebhookStatus(r.data);
  }

  async function registerWebhook() {
    setBusy(true); setErr('');
    const r = await api('POST', '/kviz/api/crm/aggregator/webhook', {});
    setBusy(false);
    if (!r.ok) { setErr(r.data?.error || 'Ошибка'); return; }
    toast.success('Webhook зарегистрирован'); await load(); checkWebhook();
  }

  async function save() {
    setBusy(true); setErr('');
    const r = await api('PUT', '/kviz/api/crm/aggregator/settings', form);
    setBusy(false);
    if (!r.ok) { setErr(r.data?.error || 'Ошибка'); return; }
    setSaved(true); setTimeout(() => setSaved(false), 2000); await load();
  }

  const f = (k: keyof AggSettings, v: unknown) => setForm(p => ({ ...p, [k]: v }));

  if (!settings) return <div style={{ color: 'var(--text-3)', padding: 24 }}>Загрузка…</div>;

  const whatsappChannels = channels.filter(c => c.transport?.toLowerCase().includes('whatsapp') || c.transport === 'waba');

  return (
    <div style={S.section}>
      {/* Key status */}
      <div style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', padding: 16, marginBottom: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Wazzup API</div>
        <div style={{ fontSize: 13, color: settings.has_key ? 'var(--success, #22c55e)' : 'var(--danger)' }}>
          {settings.has_key ? '✓ Ключ задан в Render Environment' : '✗ WAZZUP_API_KEY не задан в Render Environment'}
        </div>
        <div style={{ fontSize: 12, marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' as const }}>
          <span style={{ color: settings.webhook_set_at ? 'var(--success, #22c55e)' : '#d97706' }}>
            {settings.webhook_set_at ? `Вебхук подключён ${new Date(settings.webhook_set_at).toLocaleDateString('ru-RU')}` : 'Вебхук не подключён'}
          </span>
          {canEdit && settings.has_key && (
            <button style={{ ...S.addBtn, fontSize: 12, padding: '3px 10px' }} onClick={registerWebhook} disabled={busy}>
              {busy ? 'Регистрация…' : 'Подключить вебхук'}
            </button>
          )}
          {settings.has_key && (
            <button style={{ ...S.addBtn, fontSize: 12, padding: '3px 10px', background: 'var(--surface-2, #f1f5f9)' }} onClick={checkWebhook} disabled={checkingWh}>
              {checkingWh ? 'Проверка…' : 'Проверить вебхук'}
            </button>
          )}
        </div>
        {webhookStatus && (
          <div style={{ marginTop: 10, padding: '8px 12px', background: 'var(--surface-2, #f8fafc)', borderRadius: 8, fontSize: 12, color: 'var(--text-2)' }}>
            <div>Адрес в Wazzup: <span style={{ fontFamily: 'monospace', color: 'var(--text-1, var(--text))' }}>{webhookStatus.url_display || '—'}</span></div>
            <div style={{ marginTop: 4 }}>Совпадает с нашим: <span style={{ color: webhookStatus.matches ? 'var(--success, #22c55e)' : '#d97706' }}>{webhookStatus.matches ? 'да ✓' : 'нет ✗'}</span></div>
            <div style={{ marginTop: 4 }}>Последнее входящее сообщение: {webhookStatus.last_inbound_at ? new Date(webhookStatus.last_inbound_at).toLocaleString('ru-RU') : 'нет данных'}</div>
          </div>
        )}
      </div>

      {/* Channels */}
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Каналы</div>
      {channels.length === 0
        ? <div style={{ color: 'var(--text-3)', fontSize: 13, marginBottom: 16 }}>{settings.has_key ? 'Нет каналов' : 'Ключ не задан'}</div>
        : <div style={{ ...S.list, marginBottom: 16 }}>
            {channels.map(ch => (
              <div key={ch.id} style={S.row}>
                <div>
                  <span style={{ fontWeight: 600 }}>{ch.name || ch.id}</span>
                  <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-2)' }}>{ch.transport}</span>
                </div>
                <span style={{ fontSize: 12, color: ch.state === 'active' ? 'var(--success, #22c55e)' : 'var(--danger)' }}>{ch.state}</span>
              </div>
            ))}
          </div>
      }

      {/* Channel selector */}
      {whatsappChannels.length > 1 && (
        <div style={{ marginBottom: 16 }}>
          <label style={S.label}>Канал для исходящих сообщений</label>
          <select style={S.inp} value={form.channel_id ?? ''} onChange={e => setForm(p => ({ ...p, channel_id: e.target.value || null }))} disabled={!canEdit}>
            <option value=''>— выбрать —</option>
            {whatsappChannels.map(ch => <option key={ch.id} value={ch.id}>{ch.name || ch.id}</option>)}
          </select>
        </div>
      )}

      {/* Bot settings */}
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 12 }}>Автоответы</div>
      {err && <div style={S.errBox}>{err}</div>}

      <div style={{ background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', padding: 16, marginBottom: 12 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, cursor: canEdit ? 'pointer' : 'default' }}>
          <input type="checkbox" checked={!!form.greeting_enabled} onChange={e => f('greeting_enabled', e.target.checked)} disabled={!canEdit} />
          <span style={{ fontSize: 13, fontWeight: 600 }}>Приветствие при первом сообщении</span>
        </label>
        <textarea style={{ ...S.inp, height: 80, resize: 'vertical' as const }} placeholder="Текст приветствия" value={form.greeting_text ?? ''} onChange={e => f('greeting_text', e.target.value)} disabled={!canEdit || !form.greeting_enabled} maxLength={1000} />

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '12px 0', cursor: canEdit ? 'pointer' : 'default' }}>
          <input type="checkbox" checked={!!form.offhours_enabled} onChange={e => f('offhours_enabled', e.target.checked)} disabled={!canEdit} />
          <span style={{ fontSize: 13, fontWeight: 600 }}>Ответ вне рабочего времени</span>
        </label>
        <textarea style={{ ...S.inp, height: 80, resize: 'vertical' as const }} placeholder="Текст вне рабочего времени" value={form.offhours_text ?? ''} onChange={e => f('offhours_text', e.target.value)} disabled={!canEdit || !form.offhours_enabled} maxLength={1000} />

        <div style={{ marginTop: 12 }}>
          <label style={S.label}>Повтор приветствия не чаще чем (часов)</label>
          <input type="number" style={{ ...S.inp, width: 100 }} min={1} max={48} value={form.repeat_gap_hours ?? 24} onChange={e => f('repeat_gap_hours', Number(e.target.value))} disabled={!canEdit} />
        </div>
      </div>

      {canEdit && (
        <button style={S.saveBtn} onClick={save} disabled={busy}>
          {busy ? 'Сохранение…' : saved ? '✓ Сохранено' : 'Сохранить'}
        </button>
      )}
    </div>
  );
}

// ── Announcement Section ───────────────────────────────────────────────────────

interface AnnData { on: boolean; text: string; tone: 'info' | 'warn' | 'urgent'; until: string | null; updated_by?: string; updated_at?: string }

function AnnouncementSection() {
  const { role } = useContext(PermContext);
  const [ann, setAnn] = useState<AnnData>({ on: false, text: '', tone: 'info', until: null });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [loaded, setLoaded] = useState(false);

  async function load() {
    const r = await api('GET', '/kviz/api/announcement');
    if (r.ok) {
      if (r.data) setAnn(r.data as AnnData);
      else {
        // Load even if inactive (need raw state) — re-fetch raw from server
        // If null, it's either off or never set; use defaults
      }
    }
    setLoaded(true);
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line

  async function save() {
    if (ann.on && !ann.text.trim()) { setMsg('Введите текст объявления'); return; }
    setBusy(true); setMsg('');
    const r = await api('PUT', '/kviz/api/announcement', ann);
    setBusy(false);
    if (r.ok) { setMsg('Сохранено'); setTimeout(() => setMsg(''), 2000); }
    else setMsg((r.data as { error?: string })?.error || 'Ошибка');
  }

  if (role !== 'admin') return null;
  if (!loaded) return <div style={{ padding: 20, color: 'var(--text-3)', fontSize: 14 }}>Загрузка…</div>;

  const toneOpts: { value: AnnData['tone']; label: string }[] = [
    { value: 'info',   label: '💙 Информация' },
    { value: 'warn',   label: '🟡 Предупреждение' },
    { value: 'urgent', label: '🔴 Срочно' },
  ];

  return (
    <div>
      <div style={S.sectionTitle}>Объявление для всех</div>
      <div style={S.list}>
        <div style={S.row}>
          <span style={{ fontWeight: 600 }}>Показывать</span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
            <input type="checkbox" checked={ann.on} onChange={e => setAnn(a => ({ ...a, on: e.target.checked }))} />
            {ann.on ? 'Включено' : 'Выключено'}
          </label>
        </div>
        <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label style={S.label}>Текст объявления ({ann.text.length}/500)</label>
            <textarea style={{ ...S.inp, minHeight: 60, resize: 'vertical' as const }}
              value={ann.text} maxLength={500}
              onChange={e => setAnn(a => ({ ...a, text: e.target.value }))}
              placeholder="Текст объявления…" />
          </div>
          <div>
            <label style={S.label}>Вид</label>
            <select style={S.inp} value={ann.tone} onChange={e => setAnn(a => ({ ...a, tone: e.target.value as AnnData['tone'] }))}>
              {toneOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label style={S.label}>Показывать до (или пусто — пока не выключу)</label>
            <input type="datetime-local" style={S.inp} value={ann.until ? ann.until.slice(0, 16) : ''} onChange={e => setAnn(a => ({ ...a, until: e.target.value ? new Date(e.target.value).toISOString() : null }))} />
          </div>
          {ann.text && (
            <div>
              <label style={S.label}>Предпросмотр</label>
              <div style={{ height: 28, display: 'flex', alignItems: 'center', padding: '0 12px', borderRadius: 4, fontSize: 13, fontWeight: 600,
                background: ann.tone === 'urgent' ? 'var(--danger-soft,#fee2e2)' : ann.tone === 'warn' ? 'var(--warn-bg,#fef9c3)' : 'var(--info-bg,#e8f4fd)',
                color: ann.tone === 'urgent' ? 'var(--danger,#dc2626)' : ann.tone === 'warn' ? 'var(--warn,#92400e)' : 'var(--info,#0369a1)',
              }}>{ann.text}</div>
            </div>
          )}
        </div>
        <div style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12 }}>
          <button style={S.saveBtn} onClick={save} disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить'}</button>
          {msg && <span style={{ fontSize: 13, color: msg === 'Сохранено' ? 'var(--success,#16a34a)' : 'var(--danger)' }}>{msg}</span>}
        </div>
      </div>
    </div>
  );
}

// ── Vault Section ─────────────────────────────────────────────────────────────

interface VaultStatus { maintenance: boolean; az5: boolean; pz1: boolean; has_render_api: boolean }
interface VaultSessionRow { id: string; created_at: string; last_seen_at: string; ip: string | null; app_users: { login: string; display_name: string | null } }
interface PasswordSnapshotRow { id: string; created_at: string; created_by: string; count: number; restored_at: string | null }

function VaultSection() {
  const { display_name: actorName } = useContext(PermContext);
  const [token, setToken] = useState('');
  const [pw, setPw]       = useState('');
  const [authErr, setAuthErr] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [tab, setTab] = useState<'status' | 'sessions' | 'actions'>('status');
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [sessions, setSessions] = useState<VaultSessionRow[]>([]);
  const [sessLoaded, setSessLoaded] = useState(false);
  const [snapshots, setSnapshots] = useState<PasswordSnapshotRow[]>([]);
  const [snapsLoaded, setSnapsLoaded] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [massConfirm, setMassConfirm] = useState('');
  const [mailTestBusy, setMailTestBusy] = useState(false);
  const [mailTestMsg, setMailTestMsg] = useState('');
  const [showAz5Enable, setShowAz5Enable] = useState(false);
  const [az5Word, setAz5Word]   = useState('');
  const [az5Pw, setAz5Pw]       = useState('');
  const [showAz5Restore, setShowAz5Restore] = useState(false);
  const [az5RestorePw, setAz5RestorePw] = useState('');

  function vapi(method: string, path: string, body?: unknown) {
    return fetch('/kviz/api/vault/' + path, {
      method, credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'x-vault-token': token },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }).then(async r => {
      const text = await r.text().catch(() => '');
      let data: Record<string, unknown> = {};
      try { data = JSON.parse(text); } catch { data = { error: `Ошибка сервера (код ${r.status})` }; }
      return { ok: r.ok, data };
    }).catch(() => ({ ok: false, data: { error: 'Нет связи' } as Record<string, unknown> }));
  }

  async function doAuth() {
    setAuthBusy(true); setAuthErr('');
    try {
      const r = await fetch('/kviz/api/vault/auth', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
      const d = await r.json();
      if (!r.ok) { setAuthErr(d.error || 'Ошибка'); return; }
      setToken(d.token); setPw('');
    } catch { setAuthErr('Нет связи'); } finally { setAuthBusy(false); }
  }

  async function loadStatus() {
    const r = await vapi('GET', 'status');
    if (r.ok) setStatus(r.data);
    else if (r.data?.error?.includes('авторизация')) setToken('');
  }

  async function loadSessions() {
    setSessLoaded(false);
    const r = await vapi('GET', 'sessions');
    if (r.ok) setSessions(r.data || []);
    setSessLoaded(true);
  }

  async function loadSnapshots() {
    setSnapsLoaded(false);
    const r = await vapi('GET', 'password-snapshots');
    if (r.ok) setSnapshots(r.data || []);
    setSnapsLoaded(true);
  }

  useEffect(() => { if (token) loadStatus(); }, [token]); // eslint-disable-line
  useEffect(() => { if (token && tab === 'sessions') loadSessions(); }, [token, tab]); // eslint-disable-line
  useEffect(() => { if (token && tab === 'actions') loadSnapshots(); }, [token, tab]); // eslint-disable-line

  async function toggleMode(mode: 'maintenance' | 'pz1', enable: boolean) {
    setStatusMsg('');
    const r = await vapi('POST', `${mode}/${enable ? 'enable' : 'disable'}`);
    if (r.ok) loadStatus(); else setStatusMsg(r.data?.error || 'Ошибка');
  }

  async function doAz5Enable() {
    if (az5Word !== 'АЗ5') { setStatusMsg('Введите «АЗ5»'); return; }
    if (!az5Pw) { setStatusMsg('Введите пароль сейфа'); return; }
    setActionBusy(true); setStatusMsg('');
    const r = await vapi('POST', 'az5/enable', { confirm_word: 'АЗ5', vault_password: az5Pw });
    setActionBusy(false);
    if (r.ok) { setShowAz5Enable(false); setAz5Word(''); setAz5Pw(''); loadStatus(); }
    else setStatusMsg(r.data?.error || 'Ошибка');
  }

  async function doAz5Restore() {
    if (!az5RestorePw) return;
    setActionBusy(true); setStatusMsg('');
    const r = await fetch('/kviz/api/vault/az5/restore', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault_password: az5RestorePw }) });
    const d = await r.json().catch(() => ({}));
    setActionBusy(false);
    if (r.ok) { setShowAz5Restore(false); setAz5RestorePw(''); loadStatus(); toast.success('База данных восстановлена'); }
    else setStatusMsg(d.error || 'Ошибка');
  }

  async function revokeSession(id: string) {
    const r = await vapi('DELETE', 'sessions/' + id);
    if (r.ok) setSessions(s => s.filter(x => x.id !== id));
    else toast.error(r.data?.error || 'Ошибка');
  }

  async function logoutAll() {
    if (!await showConfirm('Разлогинить всех сотрудников?')) return;
    setActionBusy(true); setActionMsg('');
    const r = await vapi('POST', 'logout-all', { except_me: false });
    setActionBusy(false);
    setActionMsg(r.ok ? '✓ Выполнено' : (r.data?.error || 'Ошибка'));
  }

  async function massInvite() {
    if (massConfirm !== 'ПРИГЛАСИТЬ') { setActionMsg('Введите «ПРИГЛАСИТЬ»'); return; }
    setActionBusy(true); setActionMsg('');
    const r = await vapi('POST', 'mass-invite', { confirm: 'ПРИГЛАСИТЬ' });
    setActionBusy(false);
    if (r.ok) { setMassConfirm(''); setActionMsg(`✓ Отправлено: ${r.data?.sent ?? 0}, пропущено: ${r.data?.skipped ?? 0}`); }
    else setActionMsg(r.data?.error || 'Ошибка');
  }

  async function restoreSnapshot(id: string) {
    if (!await showConfirm('Восстановить пароли из этого снимка?')) return;
    setActionBusy(true); setActionMsg('');
    const r = await vapi('POST', `password-snapshots/${id}/restore`, { actor_name: actorName });
    setActionBusy(false);
    setActionMsg(r.ok ? '✓ Пароли восстановлены' : (r.data?.error || 'Ошибка'));
    if (r.ok) void loadSnapshots();
  }

  if (!token) {
    return (
      <div style={S.section}>
        <div style={{ maxWidth: 360 }}>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 16 }}>Экстренный доступ</div>
          <label style={S.label}>Пароль сейфа</label>
          <input type="password" style={S.inp} value={pw} onChange={e => setPw(e.target.value)} onKeyDown={e => e.key === 'Enter' && void doAuth()} placeholder="••••••••" autoComplete="current-password" />
          {authErr && <div style={{ color: 'var(--danger)', fontSize: 13, marginTop: 6 }}>{authErr}</div>}
          <button style={{ ...S.addBtn, marginTop: 12 }} onClick={() => void doAuth()} disabled={authBusy || !pw}>{authBusy ? 'Проверка…' : 'Войти в сейф'}</button>
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-3)' }}>Токен действителен 15 мин · 5 неверных попыток → блок 30 мин + email-уведомление</div>
        </div>
      </div>
    );
  }

  const tabStyle = (t: string): React.CSSProperties => ({
    padding: '7px 16px', border: '1px solid var(--border)', borderRadius: 8,
    background: tab === t ? 'var(--primary)' : 'none',
    color: tab === t ? 'var(--on-primary)' : 'var(--text-2)',
    fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  });

  return (
    <div style={S.section}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' as const, alignItems: 'center' }}>
        <button style={tabStyle('status')}   onClick={() => setTab('status')}>Статус</button>
        <button style={tabStyle('sessions')} onClick={() => setTab('sessions')}>Сессии</button>
        <button style={tabStyle('actions')}  onClick={() => setTab('actions')}>Действия</button>
        <button style={{ marginLeft: 'auto', ...S.editBtn }} onClick={() => setToken('')}>Выйти из сейфа</button>
      </div>

      {/* ── Статус ── */}
      {tab === 'status' && (
        <div>
          {!status ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Загрузка…</div> : (
            <div style={S.list}>
              {([
                { key: 'maintenance', label: 'Обслуживание', onBtn: 'Запустить сервер',  offBtn: 'Остановить сервер' },
                { key: 'pz1',         label: 'ПЗ1',           onBtn: 'Снять ПЗ1',        offBtn: 'Включить ПЗ1' },
              ] as const).map(({ key, label, onBtn, offBtn }) => {
                const val = status[key];
                return (
                  <div key={key} style={S.row}>
                    <span style={{ fontWeight: 600 }}>{label}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ padding: '2px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, background: val ? 'var(--danger-soft)' : 'var(--success-soft,#dcfce7)', color: val ? 'var(--danger)' : 'var(--success,#16a34a)' }}>{val ? 'ВКЛ' : 'ВЫКЛ'}</span>
                      <button style={S.editBtn} onClick={() => void toggleMode(key, !val)}>{val ? onBtn : offBtn}</button>
                    </div>
                  </div>
                );
              })}
              {/* AZ5 */}
              <div style={S.row}>
                <span style={{ fontWeight: 600 }}>АЗ5 (отключение базы)</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ padding: '2px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, background: status.az5 ? 'var(--danger-soft)' : 'var(--success-soft,#dcfce7)', color: status.az5 ? 'var(--danger)' : 'var(--success,#16a34a)' }}>{status.az5 ? 'АКТИВЕН' : 'ВЫКЛ'}</span>
                  {status.az5
                    ? <button style={S.editBtn} onClick={() => { setShowAz5Restore(v => !v); setStatusMsg(''); }}>Восстановить</button>
                    : <button style={{ ...S.editBtn, borderColor: 'var(--danger)', color: 'var(--danger)' }} onClick={() => { setShowAz5Enable(v => !v); setStatusMsg(''); }}>Активировать</button>}
                </div>
              </div>
              {showAz5Enable && !status.az5 && (
                <div style={{ padding: 16, borderTop: '1px solid var(--border)', background: 'var(--surface-2,#f8fafc)' }}>
                  <div style={{ fontSize: 13, color: 'var(--danger)', fontWeight: 600, marginBottom: 8 }}>Опасно: отключает доступ к базе данных</div>
                  <input type="text" style={{ ...S.inp, marginBottom: 8 }} value={az5Word} onChange={e => setAz5Word(e.target.value)} placeholder='Введите «АЗ5» для подтверждения' />
                  <input type="password" style={S.inp} value={az5Pw} onChange={e => setAz5Pw(e.target.value)} placeholder="Пароль сейфа (для шифрования ключей)" />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button style={S.delBtn} onClick={() => void doAz5Enable()} disabled={actionBusy}>Активировать АЗ5</button>
                    <button style={S.editBtn} onClick={() => { setShowAz5Enable(false); setAz5Word(''); setAz5Pw(''); setStatusMsg(''); }}>Отмена</button>
                  </div>
                </div>
              )}
              {showAz5Restore && status.az5 && (
                <div style={{ padding: 16, borderTop: '1px solid var(--border)', background: 'var(--surface-2,#f8fafc)' }}>
                  <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 8 }}>Введите пароль сейфа для расшифровки ключей базы данных</div>
                  <input type="password" style={S.inp} value={az5RestorePw} onChange={e => setAz5RestorePw(e.target.value)} placeholder="Пароль сейфа" />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button style={S.addBtn} onClick={() => void doAz5Restore()} disabled={actionBusy}>Восстановить базу</button>
                    <button style={S.editBtn} onClick={() => { setShowAz5Restore(false); setAz5RestorePw(''); setStatusMsg(''); }}>Отмена</button>
                  </div>
                </div>
              )}
              <div style={S.row}>
                <span>Render API</span>
                <span style={{ fontSize: 13, color: status.has_render_api ? 'var(--success,#16a34a)' : 'var(--warning,#d97706)' }}>{status.has_render_api ? '✓ настроен' : 'не настроен — флаги не переживут перезапуск'}</span>
              </div>
            </div>
          )}
          {statusMsg && <div style={{ marginTop: 10, color: 'var(--danger)', fontSize: 13 }}>{statusMsg}</div>}
        </div>
      )}

      {/* ── Сессии ── */}
      {tab === 'sessions' && (
        <div>
          {!sessLoaded
            ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Загрузка…</div>
            : sessions.length === 0
            ? <div style={{ ...S.empty }}>Нет активных сессий за 30 дней</div>
            : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr>{['Сотрудник','Вход','Последняя активность','IP',''].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '6px 10px', borderBottom: '2px solid var(--border)', color: 'var(--text-3)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody>
                    {sessions.map(s => (
                      <tr key={s.id}>
                        <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>{s.app_users?.display_name || s.app_users?.login || '—'}</td>
                        <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{new Date(s.created_at).toLocaleDateString('ru-RU')}</td>
                        <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', color: 'var(--text-2)', whiteSpace: 'nowrap' }}>{new Date(s.last_seen_at).toLocaleString('ru-RU')}</td>
                        <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', color: 'var(--text-2)', fontSize: 12 }}>{s.ip || '—'}</td>
                        <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                          <button style={S.delBtn} onClick={() => void revokeSession(s.id)}>Завершить</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </div>
      )}

      {/* ── Действия ── */}
      {tab === 'actions' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={S.list}>
            <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', fontWeight: 700 }}>Разлогинить всех</div>
            <div style={{ padding: '10px 14px' }}>
              <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Завершает все активные сессии. Сотрудникам придётся войти заново.</div>
              <button style={{ ...S.editBtn, borderColor: 'var(--warning)', color: 'var(--warning)' }} onClick={() => void logoutAll()} disabled={actionBusy}>Разлогинить всех</button>
            </div>
          </div>

          <div style={S.list}>
            <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', fontWeight: 700 }}>Отправить ссылки для входа всем</div>
            <div style={{ padding: '10px 14px' }}>
              <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Отправляет ссылку для установки пароля всем активным сотрудникам с подтверждённой почтой.</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }}>
                <input type="text" style={{ ...S.inp, width: 220 }} value={massConfirm} onChange={e => setMassConfirm(e.target.value)} placeholder='Введите «ПРИГЛАСИТЬ»' />
                <button style={S.editBtn} onClick={() => void massInvite()} disabled={actionBusy}>Отправить ссылки</button>
              </div>
            </div>
          </div>

          <div style={S.list}>
            <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', fontWeight: 700 }}>Проверка отправки почты</div>
            <div style={{ padding: '10px 14px' }}>
              <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>Отправляет тестовое письмо на вашу подтверждённую почту (или на ALERT_EMAIL).</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }}>
                <button style={S.editBtn} onClick={async () => {
                  setMailTestBusy(true); setMailTestMsg('');
                  const r = await vapi('POST', 'mail-test', {});
                  setMailTestBusy(false);
                  setMailTestMsg(r.ok ? `✓ Отправлено на ${(r.data as { to?: string })?.to ?? ''}` : (r.data?.error || 'Ошибка'));
                }} disabled={mailTestBusy}>Отправить тест</button>
                {mailTestMsg && <span style={{ fontSize: 13, color: mailTestMsg.startsWith('✓') ? 'var(--success,#16a34a)' : 'var(--danger)' }}>{mailTestMsg}</span>}
              </div>
            </div>
          </div>

          <div style={S.list}>
            <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', fontWeight: 700 }}>Снимки паролей</div>
            {!snapsLoaded
              ? <div style={S.empty}>Загрузка…</div>
              : snapshots.length === 0
              ? <div style={S.empty}>Снимков нет</div>
              : snapshots.map(sn => (
                <div key={sn.id} style={S.row}>
                  <div>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{new Date(sn.created_at).toLocaleString('ru-RU')}</span>
                    <span style={{ marginLeft: 8, color: 'var(--text-2)', fontSize: 12 }}>{sn.created_by} · {sn.count} польз.</span>
                    {sn.restored_at && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--success,#16a34a)' }}>восстановлено {new Date(sn.restored_at).toLocaleDateString('ru-RU')}</span>}
                  </div>
                  <button style={S.editBtn} onClick={() => void restoreSnapshot(sn.id)} disabled={actionBusy}>Восстановить</button>
                </div>
              ))
            }
          </div>

          {actionMsg && <div style={{ color: actionMsg.startsWith('✓') ? 'var(--success,#16a34a)' : 'var(--danger)', fontSize: 13 }}>{actionMsg}</div>}
        </div>
      )}
    </div>
  );
}

// ── Security Section (2FA) ─────────────────────────────────────────────────────

interface TotpStatus { totp_enabled: boolean; totp_enabled_at: string | null; has_key: boolean }

function SecuritySection() {
  const [status, setStatus] = useState<TotpStatus | null>(null);
  const [setupData, setSetupData] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [showDisable, setShowDisable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function loadStatus() {
    const r = await api('GET', '/kviz/api/me/totp/status');
    if (r.ok) setStatus(r.data as TotpStatus);
  }
  useEffect(() => { void loadStatus(); }, []); // eslint-disable-line

  async function loadSetup() {
    setBusy(true); setMsg('');
    const r = await api('GET', '/kviz/api/me/totp/setup');
    setBusy(false);
    if (r.ok) setSetupData(r.data as { secret: string; qrDataUrl: string });
    else setMsg((r.data as { error?: string })?.error || 'Ошибка');
  }

  async function doEnable() {
    if (!setupData || setupCode.length < 6) return;
    setBusy(true); setMsg('');
    const r = await api('POST', '/kviz/api/me/totp/enable', { secret: setupData.secret, code: setupCode });
    setBusy(false);
    if (r.ok) { setSetupData(null); setSetupCode(''); toast.success('2FA включена'); void loadStatus(); }
    else setMsg((r.data as { error?: string })?.error || 'Неверный код');
  }

  async function doDisable() {
    if (!disableCode) return;
    setBusy(true); setMsg('');
    const r = await api('POST', '/kviz/api/me/totp/disable', { code: disableCode });
    setBusy(false);
    if (r.ok) { setDisableCode(''); setShowDisable(false); toast.success('2FA выключена'); void loadStatus(); }
    else setMsg((r.data as { error?: string })?.error || 'Неверный код');
  }

  if (!status) return <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 13 }}>Загрузка…</div>;

  return (
    <div style={S.section}>
      <div style={{ maxWidth: 480 }}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Двухфакторная аутентификация (2FA)</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 20 }}>Google Authenticator или любое TOTP-приложение</div>

        {!status.has_key ? (
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, color: 'var(--text-3)', fontSize: 13 }}>
            2FA недоступна — <code>TOTP_ENC_KEY</code> не задан в Render Environment.
          </div>
        ) : status.totp_enabled ? (
          <div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, background: 'var(--success-soft,#dcfce7)', color: 'var(--success,#16a34a)' }}>Включена</span>
                {status.totp_enabled_at && <span style={{ fontSize: 13, color: 'var(--text-2)' }}>с {new Date(status.totp_enabled_at).toLocaleDateString('ru-RU')}</span>}
              </div>
              {!showDisable && (
                <button style={{ ...S.editBtn, marginTop: 12, borderColor: 'var(--danger)', color: 'var(--danger)' }} onClick={() => { setShowDisable(true); setMsg(''); }}>Выключить 2FA</button>
              )}
              {showDisable && (
                <div style={{ marginTop: 12 }}>
                  <label style={S.label}>Код из приложения</label>
                  <input type="text" style={{ ...S.inp, width: 160, letterSpacing: 4, textAlign: 'center' as const }} value={disableCode} onChange={e => setDisableCode(e.target.value.replace(/\D/g,'').slice(0,6))} onKeyDown={e => e.key === 'Enter' && void doDisable()} placeholder="000000" inputMode="numeric" maxLength={6} />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button style={S.delBtn} onClick={() => void doDisable()} disabled={busy || !disableCode}>{busy ? '…' : 'Подтвердить'}</button>
                    <button style={S.editBtn} onClick={() => { setShowDisable(false); setDisableCode(''); setMsg(''); }}>Отмена</button>
                  </div>
                </div>
              )}
            </div>
            {msg && <div style={{ color: 'var(--danger)', fontSize: 13, marginTop: 8 }}>{msg}</div>}
          </div>
        ) : (
          <div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, marginBottom: 12 }}>
              <span style={{ padding: '3px 10px', borderRadius: 6, fontSize: 12, fontWeight: 700, background: 'var(--surface-2,#f1f5f9)', color: 'var(--text-3)' }}>Выключена</span>
              {!setupData && (
                <div style={{ marginTop: 12 }}>
                  <button style={S.addBtn} onClick={() => void loadSetup()} disabled={busy}>{busy ? 'Загрузка…' : 'Настроить 2FA'}</button>
                </div>
              )}
            </div>
            {setupData && (
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, marginBottom: 12 }}>
                <div style={{ fontWeight: 700, marginBottom: 12 }}>Настройка 2FA</div>
                <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>1. Отсканируйте QR-код в приложении (Google Authenticator, Authy и т. п.)</div>
                <img src={setupData.qrDataUrl} alt="QR" style={{ width: 160, height: 160, display: 'block', marginBottom: 12, borderRadius: 8 }} />
                <div style={{ fontSize: 12, color: 'var(--text-3)', fontFamily: 'monospace', marginBottom: 16, wordBreak: 'break-all' as const }}>{setupData.secret}</div>
                <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 8 }}>2. Введите код из приложения для активации</div>
                <input type="text" style={{ ...S.inp, width: 160, letterSpacing: 4, textAlign: 'center' as const }} value={setupCode} onChange={e => setSetupCode(e.target.value.replace(/\D/g,'').slice(0,6))} onKeyDown={e => e.key === 'Enter' && void doEnable()} placeholder="000000" inputMode="numeric" maxLength={6} />
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button style={S.addBtn} onClick={() => void doEnable()} disabled={busy || setupCode.length < 6}>{busy ? '…' : 'Активировать'}</button>
                  <button style={S.editBtn} onClick={() => { setSetupData(null); setSetupCode(''); setMsg(''); }}>Отмена</button>
                </div>
              </div>
            )}
            {msg && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{msg}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

// ── BranchesSection ────────────────────────────────────────────────────────────

interface BranchRow { id: string; short_code: string | null; name: string; city: string | null; city_id?: string | null; city_name?: string | null; address: string | null; sort: number; is_active: boolean; timezone: string | null }

function BranchesSection() {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [loading, setLoading]   = useState(true);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wForm, setWForm] = useState({ short_code: '', name: '', city_id: '', address: '', copy_plans: true, copy_payments: true, copy_settings: true });
  const [wSaving, setWSaving]   = useState(false);
  const [wErr, setWErr]         = useState('');
  const [cities, setCities]     = useState<{ id: string; name: string }[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetch('/kviz/api/branches', { credentials: 'include' });
    const d = await r.json().catch(() => []);
    setBranches(Array.isArray(d) ? d : []);
    setLoading(false);
  }, []);
  useEffect(() => {
    load();
    api('GET', '/api/settings/cities').then(({ ok, data }) => { if (ok && Array.isArray(data)) setCities(data); });
  }, [load]);

  async function toggleActive(b: BranchRow) {
    const r = await fetch(`/kviz/api/branches/${b.id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !b.is_active }),
    });
    if (!r.ok) { toast.error('Ошибка'); return; }
    await load();
  }

  async function runWizard(e: React.FormEvent) {
    e.preventDefault();
    if (!wForm.short_code.trim() || !wForm.name.trim()) { setWErr('Заполните код и название'); return; }
    setWSaving(true); setWErr('');
    const sourceBranches = branches.filter(b => b.is_active);
    const cityObj = cities.find(c => c.id === wForm.city_id);
    const body = {
      short_code: wForm.short_code.trim().toUpperCase(),
      name: wForm.name.trim(),
      city_id: wForm.city_id || null,
      city: cityObj?.name ?? null,
      address: wForm.address.trim() || null,
      source_branch_id: sourceBranches[0]?.id ?? null,
      copy_plans: wForm.copy_plans,
      copy_payments: wForm.copy_payments,
      copy_settings: wForm.copy_settings,
    };
    const r = await fetch('/kviz/api/branches/wizard', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    setWSaving(false);
    if (!r.ok) { setWErr((d as { error?: string }).error || 'Ошибка'); return; }
    toast.success('Филиал создан');
    setWizardOpen(false);
    setWForm({ short_code: '', name: '', city_id: '', address: '', copy_plans: true, copy_payments: true, copy_settings: true });
    await load();
  }

  return (
    <div style={{ padding: 20, maxWidth: 700 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Филиалы сети</h2>
        <button className="btn-primary" style={{ fontSize: 13 }} onClick={() => setWizardOpen(true)}>+ Добавить филиал</button>
      </div>

      {loading ? <div style={{ color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div> : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: '2px solid var(--border)' }}>
              <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600 }}>Код</th>
              <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600 }}>Название</th>
              <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600 }}>Город</th>
              <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600 }}>Статус</th>
            </tr>
          </thead>
          <tbody>
            {branches.map(b => (
              <tr key={b.id} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '8px 8px', fontFamily: 'monospace', fontWeight: 600 }}>{b.short_code ?? '—'}</td>
                <td style={{ padding: '8px 8px' }}>{b.name}</td>
                <td style={{ padding: '8px 8px', color: 'var(--text-2)' }}>{b.city ?? '—'}</td>
                <td style={{ padding: '8px 8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
                    <input type="checkbox" checked={b.is_active} onChange={() => toggleActive(b)} />
                    {b.is_active ? 'Активен' : 'Не активен'}
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {wizardOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setWizardOpen(false)}>
          <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 24, width: 400, maxWidth: '95vw' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Новый филиал</h3>
              <button style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--text-2)' }} onClick={() => setWizardOpen(false)}>✕</button>
            </div>
            <form onSubmit={runWizard}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label style={{ fontSize: 12, color: 'var(--text-2)' }}>Код (напр. Б2)<br />
                  <input required style={S.input} value={wForm.short_code} onChange={e => setWForm(f => ({ ...f, short_code: e.target.value }))} placeholder="Б2" maxLength={10} />
                </label>
                <label style={{ fontSize: 12, color: 'var(--text-2)' }}>Название<br />
                  <input required style={S.input} value={wForm.name} onChange={e => setWForm(f => ({ ...f, name: e.target.value }))} placeholder="Алматы, ул. Абая 10" />
                </label>
                <label style={{ fontSize: 12, color: 'var(--text-2)' }}>Город<br />
                  {cities.length > 0 ? (
                    <select style={S.input} value={wForm.city_id} onChange={e => setWForm(f => ({ ...f, city_id: e.target.value }))}>
                      <option value="">— не выбран —</option>
                      {cities.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  ) : (
                    <input style={S.input} value={wForm.city_id} onChange={e => setWForm(f => ({ ...f, city_id: e.target.value }))} placeholder="Астана" />
                  )}
                </label>
                <label style={{ fontSize: 12, color: 'var(--text-2)' }}>Адрес<br />
                  <input style={S.input} value={wForm.address} onChange={e => setWForm(f => ({ ...f, address: e.target.value }))} />
                </label>
                <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600, marginTop: 4 }}>Скопировать из текущего филиала:</div>
                {[
                  ['copy_plans', 'Абонементы'],
                  ['copy_payments', 'Виды оплаты'],
                  ['copy_settings', 'Настройки студии'],
                ].map(([key, label]) => (
                  <label key={key} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" checked={wForm[key as keyof typeof wForm] as boolean} onChange={e => setWForm(f => ({ ...f, [key]: e.target.checked }))} />
                    {label}
                  </label>
                ))}
                {wErr && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{wErr}</div>}
                <button type="submit" disabled={wSaving} className="btn-primary" style={{ marginTop: 4 }}>
                  {wSaving ? 'Создаём…' : 'Создать филиал'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ── ImportantSection ──────────────────────────────────────────────────────────

const IMP_KINDS: { code: string; label: string }[] = [
  { code: 'lead',           label: 'Лиды' },
  { code: 'touch',          label: 'Касания' },
  { code: 'task',           label: 'Задачи' },
  { code: 'booking',        label: 'Записи' },
  { code: 'no_show',        label: 'Неявки' },
  { code: 'plan_ending',    label: 'Абонементы' },
  { code: 'bp_waiting',     label: 'БП' },
  { code: 'refund_waiting', label: 'Возвраты' },
];

function ImportantSection() {
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  const [config, setConfig] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const canEdit = usePerm('settings.important', 'edit');

  useEffect(() => {
    api('GET', '/kviz/api/settings/important/kinds').then(({ ok, data }) => {
      if (ok) {
        setDepts((data as Record<string, unknown>).departments as { id: string; name: string }[]);
        setConfig((data as Record<string, unknown>).config as Record<string, string[]> ?? {});
      }
    });
  }, []);

  function getKinds(deptId: string): string[] {
    return config[deptId] ?? IMP_KINDS.filter(k => ['lead','touch','task','booking'].includes(k.code)).map(k => k.code);
  }

  async function toggle(deptId: string, kind: string) {
    if (!canEdit) return;
    const cur = getKinds(deptId);
    const next = cur.includes(kind) ? cur.filter(k => k !== kind) : [...cur, kind];
    const newConfig = { ...config, [deptId]: next };
    setConfig(newConfig);
    setBusy(true);
    const { ok, data } = await api('PUT', '/kviz/api/settings/important/kinds', { config: newConfig });
    setBusy(false);
    if (!ok) {
      setConfig(config);
      toast.error((data as Record<string,string>).error || 'Ошибка сохранения');
    }
  }

  const rows = [...depts, { id: 'none', name: 'Без отдела' }];

  return (
    <div style={S.section}>
      <div style={S.subheader}><div style={S.subTitle}>Важное — по отделам</div></div>
      <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 16 }}>
        Выберите, какие типы событий видит каждый отдел в панели «Важное».
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 13, minWidth: 500 }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '6px 12px 6px 0', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>Отдел</th>
              {IMP_KINDS.map(k => (
                <th key={k.code} style={{ padding: '6px 8px', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', textAlign: 'center', fontSize: 11 }}>
                  {k.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(dept => (
              <tr key={dept.id} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '8px 12px 8px 0', fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap' }}>{dept.name}</td>
                {IMP_KINDS.map(k => {
                  const enabled = getKinds(dept.id).includes(k.code);
                  return (
                    <td key={k.code} style={{ padding: '8px', textAlign: 'center' }}>
                      <input type="checkbox" checked={enabled} disabled={busy || !canEdit}
                        onChange={() => toggle(dept.id, k.code)}
                        style={{ width: 15, height: 15, cursor: canEdit ? 'pointer' : 'default', accentColor: 'var(--primary)' }} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!canEdit && <p style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 12 }}>Только просмотр. Для редактирования нужно право settings.important (edit).</p>}
    </div>
  );
}

// ── Monitor Section ────────────────────────────────────────────────────────────

interface MetricRow { bucket_at: string; req_count: number; rps: number; p50_ms: number; p95_ms: number; p99_ms: number; err_4xx: number; err_5xx: number; rss_mb: number; heap_mb: number; cpu_pct: number; loop_lag_ms: number; online_users: number }
interface ErrRow { at: string; route: string; method: string; status: number; ms: number; message: string }
interface SlowRow { at: string; route: string; method: string; ms: number }
interface SnapShot { online: number; p95: number; rps: number; count_5xx: number; mem_rss_mb: number; mem_heap_mb: number; req_count: number; el_lag_ms: number; db_ping_ms?: number }

function SparkLine({ data, color = 'var(--primary)' }: { data: number[]; color?: string }) {
  const clean = data.filter(v => !isNaN(v) && isFinite(v));
  if (clean.length < 2) return <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Мало данных</span>;
  const max = Math.max(...clean, 1);
  const w = 120; const h = 36;
  const pts = clean.map((v, i) => `${(i / (clean.length - 1)) * w},${h - (v / max) * h}`).join(' ');
  return (
    <svg width={w} height={h} style={{ display: 'block', overflow: 'visible' }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

interface SchedRow { job: string; slot: string; source: string; status: string; attempts: number; started_at: string; finished_at?: string | null; result?: unknown; error?: string | null }
interface UptimeRow { id: string; check_name: string; status: string; started_at: string; ended_at?: string | null; duration_s?: number | null; details?: unknown }
interface ClientErrRow { id: string; fingerprint: string; day: string; message: string; page: string; app_version?: string; hits: number; first_at: string; last_at: string }
interface BackupRow { status: string; started_at: string; ended_at?: string | null; duration_s?: number | null; details?: unknown }
const JOB_LABELS: Record<string, string> = { 'feed-auto': 'Автопосты', 'tasks-due': 'Задачи', 'device-maintenance': 'Аппараты' };
const SOURCE_LABELS: Record<string, string> = { server: 'Сервер', cron: 'Планировщик', manual: 'Вручную' };

function MonitorSection() {
  const { role } = useContext(PermContext);
  const [rows, setRows]     = useState<MetricRow[]>([]);
  const [snap, setSnap]     = useState<SnapShot | null>(null);
  const [errs, setErrs]     = useState<ErrRow[]>([]);
  const [slows, setSlows]   = useState<SlowRow[]>([]);
  const [hours, setHours]   = useState(24);
  const [threshold, setThreshold] = useState(1500);
  const [thInput, setThInput]     = useState('1500');
  const [thSaving, setThSaving]   = useState(false);
  const [alertSending, setAlertSending] = useState(false);
  const [alertMsg, setAlertMsg]   = useState('');
  const [swEnabled, setSwEnabled] = useState(true);
  const [swSaving, setSwSaving]   = useState(false);
  const [schedRows, setSchedRows] = useState<SchedRow[]>([]);
  const [runningJob, setRunningJob] = useState('');
  const [uptimeRows, setUptimeRows] = useState<UptimeRow[]>([]);
  const [clientErrRows, setClientErrRows] = useState<ClientErrRow[]>([]);
  const [backupRows, setBackupRows] = useState<BackupRow[]>([]);

  function load() {
    api('GET', `/kviz/api/monitor/summary?hours=${hours}`).then(({ data }) => {
      setRows((data.rows as MetricRow[]) ?? []);
      setSnap((data.current as SnapShot) ?? null);
    });
    api('GET', '/kviz/api/monitor/errors?limit=50').then(({ data }) => setErrs((data.rows as ErrRow[]) ?? []));
    api('GET', '/kviz/api/monitor/slow?limit=50').then(({ data }) => setSlows((data.rows as SlowRow[]) ?? []));
    api('GET', '/kviz/api/monitor/threshold').then(({ data }) => {
      const v = Number((data as Record<string,unknown>).value ?? 1500);
      setThreshold(v); setThInput(String(v));
    });
    api('GET', '/kviz/api/crm/settings/sw').then(({ data }) => {
      setSwEnabled((data as Record<string,unknown>).sw_enabled !== false);
    });
    api('GET', '/kviz/api/monitor/schedule').then(({ data }) => {
      setSchedRows((data as { rows: SchedRow[] }).rows ?? []);
    });
    api('GET', '/kviz/api/monitor/uptime').then(({ data }) => setUptimeRows((data as { rows: UptimeRow[] }).rows ?? []));
    api('GET', '/kviz/api/monitor/client-errors').then(({ data }) => setClientErrRows((data as { rows: ClientErrRow[] }).rows ?? []));
    api('GET', '/kviz/api/monitor/backup').then(({ data }) => setBackupRows((data as { rows: BackupRow[] }).rows ?? []));
  }
  useEffect(() => { load(); }, [hours]);

  async function saveSwEnabled(val: boolean) {
    setSwSaving(true);
    await api('PATCH', '/kviz/api/crm/settings/sw', { sw_enabled: val });
    setSwEnabled(val);
    setSwSaving(false);
  }

  async function triggerJob(job: string) {
    setRunningJob(job);
    try {
      const { ok, data } = await api('POST', '/kviz/api/monitor/schedule/run', { job });
      if (!ok) toast.error((data as Record<string, unknown>).error as string || 'Ошибка');
      else toast.success((data as Record<string, unknown>).skipped ? 'Уже выполнено в этом промежутке' : 'Запущено');
    } finally {
      setRunningJob('');
      api('GET', '/kviz/api/monitor/schedule').then(({ data }) => setSchedRows((data as { rows: SchedRow[] }).rows ?? []));
    }
  }

  async function saveThreshold() {
    setThSaving(true);
    await api('PATCH', '/kviz/api/monitor/threshold', { value: Number(thInput) });
    setThSaving(false); load();
  }

  async function sendTestAlert() {
    setAlertSending(true); setAlertMsg('');
    const { ok, data } = await api('POST', '/kviz/api/monitor/test-alert', {});
    setAlertSending(false);
    setAlertMsg(ok ? 'Письмо отправлено' : (data as Record<string,unknown>).error as string || 'Ошибка');
  }

  const p95data = rows.map(r => r.p95_ms);
  const rpsData = rows.map(r => r.rps);
  const rssData = rows.map(r => r.rss_mb);

  const statCard = (label: string, value: string | number, sub?: string) => (
    <div key={label} style={{ background: 'var(--surface-2)', borderRadius: 12, padding: '14px 18px', minWidth: 110 }}>
      <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{sub}</div>}
    </div>
  );

  return (
    <div style={{ maxWidth: 900 }}>
      <Tip id="settings-monitoring-title">Метрики собираются каждые 5 минут. Алерт отправляется, если p95 превышает порог два окна подряд.</Tip>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Мониторинг сервера</h2>
        <select value={hours} onChange={e => setHours(Number(e.target.value))} style={{ fontSize: 13, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}>
          {[1,3,6,12,24,48,72,168].map(h => <option key={h} value={h}>{h < 24 ? `${h} ч` : `${h/24} д`}</option>)}
        </select>
        <button onClick={load} style={{ fontSize: 12, padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', color: 'var(--text)' }}>↺ Обновить</button>
      </div>

      {snap && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 24 }}>
          {statCard('Онлайн', snap.online)}
          {statCard('p95 сейчас', `${snap.p95} мс`, snap.p95 > threshold ? '⚠ выше порога' : undefined)}
          {statCard('RPS', snap.rps)}
          {statCard('5xx', snap.count_5xx)}
          {statCard('RSS', `${snap.mem_rss_mb} МБ`)}
          {statCard('Heap', `${snap.mem_heap_mb} МБ`)}
          {statCard('EL lag', `${snap.el_lag_ms} мс`)}
          {snap.db_ping_ms != null && snap.db_ping_ms > 0 && (
            <Tip id="settings-monitoring-db-ping">
              {statCard('База отвечает за', `${snap.db_ping_ms} мс`, snap.db_ping_ms > 150 ? '⚠ медленно' : undefined)}
            </Tip>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 24 }}>
          <div style={{ background: 'var(--surface-2)', borderRadius: 12, padding: '14px 18px' }}>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>p95 латентность (мс)</div>
            <SparkLine data={p95data} color="var(--primary)" />
          </div>
          <div style={{ background: 'var(--surface-2)', borderRadius: 12, padding: '14px 18px' }}>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>RPS</div>
            <SparkLine data={rpsData} color="var(--accent)" />
          </div>
          <div style={{ background: 'var(--surface-2)', borderRadius: 12, padding: '14px 18px' }}>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>RAM RSS (МБ)</div>
            <SparkLine data={rssData} color="var(--warning)" />
          </div>
        </div>
      )}

      <Tip id="settings-monitoring-sw-cache">
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: swSaving ? 'wait' : 'pointer', userSelect: 'none', marginBottom: 20 }}>
          <input
            type="checkbox"
            checked={swEnabled}
            disabled={swSaving}
            onChange={e => saveSwEnabled(e.target.checked)}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }}
          />
          <span style={{ fontSize: 14, color: 'var(--text)' }}>Кэшировать статику в браузере (Service Worker)</span>
        </label>
      </Tip>

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-end', marginBottom: 24 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>Порог p95 (мс)</div>
          <input type="number" value={thInput} onChange={e => setThInput(e.target.value)} min={100} max={30000}
            style={{ width: 100, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 14 }} />
        </div>
        <button onClick={saveThreshold} disabled={thSaving}
          style={{ padding: '7px 16px', borderRadius: 8, background: 'var(--primary)', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 14 }}>
          {thSaving ? 'Сохранение…' : 'Сохранить'}
        </button>
        <button onClick={sendTestAlert} disabled={alertSending}
          style={{ padding: '7px 16px', borderRadius: 8, background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', cursor: 'pointer', fontSize: 14 }}>
          {alertSending ? 'Отправка…' : 'Тест алерта'}
        </button>
        {alertMsg && <span style={{ fontSize: 13, color: alertMsg.includes('отправлено') ? 'var(--success)' : 'var(--danger)' }}>{alertMsg}</span>}
      </div>

      {errs.length > 0 && (
        <div style={{ marginBottom: 24 }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 10px' }}>Последние ошибки 5xx</h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr>{['Время','Метод','Маршрут','Статус','мс'].map(h => <th key={h} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', color: 'var(--text-3)' }}>{h}</th>)}</tr></thead>
              <tbody>{errs.map((r, i) => (
                <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleTimeString('ru-RU')}</td>
                  <td style={{ padding: '5px 8px' }}>{r.method}</td>
                  <td style={{ padding: '5px 8px', fontFamily: 'monospace' }}>{r.route}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--danger)' }}>{r.status}</td>
                  <td style={{ padding: '5px 8px' }}>{r.ms}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}

      {slows.length > 0 && (
        <div>
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 10px' }}>Медленные запросы (&gt;500 мс)</h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead><tr>{['Время','Метод','Маршрут','мс'].map(h => <th key={h} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', color: 'var(--text-3)' }}>{h}</th>)}</tr></thead>
              <tbody>{slows.map((r, i) => (
                <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleTimeString('ru-RU')}</td>
                  <td style={{ padding: '5px 8px' }}>{r.method}</td>
                  <td style={{ padding: '5px 8px', fontFamily: 'monospace' }}>{r.route}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--warning)' }}>{r.ms}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}

      {rows.length === 0 && !snap && <p style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет данных за выбранный период.</p>}

      <Tip id="settings-monitoring-schedule">
        <h3 style={{ fontSize: 14, fontWeight: 600, margin: '24px 0 10px' }}>Расписание</h3>
      </Tip>
      {['feed-auto', 'tasks-due', 'device-maintenance'].map(job => {
        const last = schedRows.find(r => r.job === job);
        return (
          <div key={job} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', marginBottom: 6, background: 'var(--surface-2)', borderRadius: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 100, fontWeight: 600, fontSize: 13 }}>{JOB_LABELS[job] ?? job}</div>
            {last ? (
              <>
                <div style={{ fontSize: 12, color: last.status === 'error' ? 'var(--danger)' : last.status === 'running' ? 'var(--primary)' : 'var(--text-2)', minWidth: 70 }}>
                  {last.status === 'ok' ? '✓ ок' : last.status === 'running' ? '⟳ работает' : '✗ ошибка'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{SOURCE_LABELS[last.source] ?? last.source}</div>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{last.started_at ? new Date(last.started_at).toLocaleString('ru-RU') : '—'}</div>
                {last.status === 'error' && last.error && (
                  <div style={{ fontSize: 11, color: 'var(--danger)', flex: '1 1 100%', marginTop: 2 }}>{String(last.error).slice(0, 200)}</div>
                )}
              </>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Нет запусков</div>
            )}
            {role === 'admin' && (
              <button onClick={() => triggerJob(job)} disabled={!!runningJob}
                style={{ marginLeft: 'auto', padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', fontSize: 12, color: 'var(--text)' }}>
                {runningJob === job ? 'Запускаю…' : 'Запустить'}
              </button>
            )}
          </div>
        );
      })}

      {/* ── Uptime events ─────────────────────────────────────────────────────── */}
      <Tip id="settings-monitoring-uptime">Сбои сервера — данные пишет независимый мониторинг (Cloudflare Worker) через POST /health/events.</Tip>
      <h3 style={{ margin: '24px 0 10px', fontSize: 15, fontWeight: 700 }}>Сбои сервера</h3>
      {uptimeRows.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 12 }}>Сбоев нет</div>
      ) : uptimeRows.slice(0, 20).map(r => (
        <div key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 12px', marginBottom: 4, background: 'var(--surface-2)', borderRadius: 10, flexWrap: 'wrap', fontSize: 13 }}>
          <span style={{ fontWeight: 600, minWidth: 60, color: r.status === 'down' ? 'var(--danger)' : r.status === 'slow' ? 'var(--warning, #f59e0b)' : 'var(--success, #10b981)' }}>
            {r.status === 'down' ? '↓ Сбой' : r.status === 'slow' ? '⚠ Медленно' : '↑ Норма'}
          </span>
          <span style={{ color: 'var(--text-2)' }}>{r.check_name}</span>
          <span style={{ color: 'var(--text-3)' }}>{new Date(r.started_at).toLocaleString('ru-RU')}</span>
          {r.duration_s != null && <span style={{ color: 'var(--text-2)' }}>{r.duration_s < 60 ? `${r.duration_s}с` : `${Math.round(r.duration_s / 60)}м`}</span>}
        </div>
      ))}

      {/* ── Client errors ─────────────────────────────────────────────────────── */}
      <Tip id="settings-monitoring-client-errors">JS-ошибки браузера — собираются автоматически с вошедших пользователей, дедуплицированы по отпечатку за день.</Tip>
      <h3 style={{ margin: '24px 0 10px', fontSize: 15, fontWeight: 700 }}>Ошибки на экранах</h3>
      {clientErrRows.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 12 }}>Ошибок нет</div>
      ) : (
        <div style={{ overflowX: 'auto', marginBottom: 12 }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
            <thead>
              <tr>{['Текст', 'Страница', 'Версия', 'Раз', 'Последний'].map(h => (
                <th key={h} style={{ textAlign: 'left', padding: '5px 8px', color: 'var(--text-2)', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
              ))}</tr>
            </thead>
            <tbody>
              {clientErrRows.slice(0, 30).map(r => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--border)' }}>
                  <td style={{ padding: '5px 8px', color: 'var(--text)', maxWidth: 300 }} title={r.message}>{r.message.slice(0, 60)}{r.message.length > 60 ? '…' : ''}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--text-2)', maxWidth: 160, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.page}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--text-3)', whiteSpace: 'nowrap' }}>{r.app_version ?? '—'}</td>
                  <td style={{ padding: '5px 8px', color: r.hits > 10 ? 'var(--danger)' : 'var(--text)', fontWeight: r.hits > 10 ? 700 : 400 }}>{r.hits}</td>
                  <td style={{ padding: '5px 8px', color: 'var(--text-3)', whiteSpace: 'nowrap' }}>{new Date(r.last_at).toLocaleDateString('ru-RU')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Backup status ────────────────────────────────────────────────────── */}
      <Tip id="settings-monitoring-backup">Резервные копии базы создаются ночью через GitHub Actions и хранятся в Cloudflare R2.</Tip>
      <h3 style={{ margin: '24px 0 10px', fontSize: 15, fontWeight: 700 }}>Копии базы</h3>
      {backupRows.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 12 }}>Нет данных о копиях</div>
      ) : backupRows.slice(0, 5).map((r, i) => (
        <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 12px', marginBottom: 4, background: 'var(--surface-2)', borderRadius: 10, flexWrap: 'wrap', fontSize: 13 }}>
          <span style={{ fontWeight: 600, color: r.status === 'up' ? 'var(--success, #10b981)' : 'var(--danger)' }}>{r.status === 'up' ? '✓ Успех' : '✗ Ошибка'}</span>
          <span style={{ color: 'var(--text-3)' }}>{new Date(r.started_at).toLocaleString('ru-RU')}</span>
          {r.duration_s != null && <span style={{ color: 'var(--text-2)' }}>{r.duration_s < 60 ? `${r.duration_s}с` : `${Math.round(r.duration_s / 60)}м`}</span>}
        </div>
      ))}
    </div>
  );
}

const NAV_GROUPS_DEF: NavGroupDef[] = [
  { id: 'mine',   label: 'Моё',           sections: [
    { id: 'appearance', label: 'Оформление',   Icon: Palette },
    { id: 'sounds',     label: 'Звуки',        Icon: Volume2 },
    { id: 'summary',    label: 'Сводка',       Icon: Sun },
    { id: 'security',   label: 'Безопасность', Icon: Shield },
    { id: 'vault',         label: 'Сейф',         Icon: Lock,      permKey: 'settings.vault' },
    { id: 'announcement',  label: 'Объявление',   Icon: Megaphone, permKey: 'settings.vault', tip: 'Объявление для всех сотрудников — полоса сверху без перезагрузки страницы.' },
    { id: 'monitoring',    label: 'Мониторинг',   Icon: Activity,  permKey: 'infra.monitoring', tip: 'Производительность сервера: p50/p95/p99, RPS, память, медленные запросы, ошибки.' },
  ]},
  { id: 'studio', label: 'Студия',        sections: [
    { id: 'branch',    label: 'Филиал',                Icon: Building2,    permKey: 'settings.branch' },
    { id: 'branches',  label: 'Филиалы (сеть)',        Icon: Building2,    permKey: 'settings.branches' },
    { id: 'cities',   label: 'Города',                 Icon: MapPin,       permKey: 'settings.cities' },
    { id: 'devices',  label: 'Аппараты',               Icon: Cpu,          permKey: 'settings.devices' },
    { id: 'classes',  label: 'Занятия и расписание',   Icon: CalendarDays, permKey: 'settings.classes',   tip: 'Типы оборудования, аппараты, временная сетка и шаблоны расписания.' },
    { id: 'tv',       label: 'ТВ-экран',               Icon: Monitor,      permKey: 'settings.tv' },
    { id: 'docs',     label: 'Документы',              Icon: FileText,     permKey: 'settings.docs',      tip: 'Шаблоны договоров, анкет и актов; настройка полей и подписей.' },
    { id: 'holidays',      label: 'Праздники',              Icon: CalendarDays, permKey: 'feed.moderate',      tip: 'Даты праздников для автоматических поздравлений в ленте.' },
    { id: 'achievements',  label: 'Достижения',             Icon: Sparkles,     permKey: 'feed.achievements',  tip: 'Справочник видов достижений — значков, которые сотрудники выдают друг другу.' },
  ]},
  { id: 'sell',   label: 'Что продаём',   sections: [
    { id: 'abonements', label: 'Абонементы',    Icon: Ticket,   anyPermKeys: ['settings.abonements', 'settings.promo_plans'] },
    { id: 'services',   label: 'Услуги',         Icon: Sparkles, permKey: 'settings.services' },
    { id: 'promos',     label: 'Промокоды',      Icon: Tag,      permKey: 'settings.promos' },
    { id: 'products',      label: 'Товары',               Icon: Package,  permKey: 'settings.products' },
    { id: 'expense-items', label: 'Статьи РКО и ПКО', Icon: Receipt, permKey: 'settings.expense_items', tip: 'Справочник категорий для расходных и приходных ордеров.' },
    { id: 'suppliers',     label: 'Поставщики',            Icon: Truck,    permKey: 'settings.suppliers' },
    { id: 'warehouses',    label: 'Склады',                Icon: Package,  permKey: 'settings.sklad_warehouses' },
  ]},
  { id: 'money',  label: 'Деньги',        sections: [
    { id: 'payments',         label: 'Виды оплаты',  Icon: CreditCard, permKey: 'settings.payments' },
    { id: 'finance',          label: 'Финансы',       Icon: Banknote,   permKey: 'settings.finance' },
    { id: 'kassa-passwords',  label: 'Пароли кассы',  Icon: Lock,       permKey: 'settings.kassa_passwords' },
    { id: 'kassa-cards',      label: 'Карточки кассы', Icon: CreditCard, permKey: 'settings.kassa_cards', tip: 'Порядок, цвет и видимость позиций в кассе R-Keeper.' },
    { id: 'kassa-bonus',      label: 'Кешбэк',         Icon: Sparkles,   permKey: 'kassa.bonus_rules',    tip: 'Включить кешбэк, настроить правила начисления и максимальную долю оплаты бонусами.' },
  ]},
  { id: 'leads',  label: 'Заявки',        sections: [
    { id: 'funnels',       label: 'Воронки CRM',          Icon: Filter,        permKey: 'settings.funnels' },
    { id: 'lead-fields',   label: 'Поля заявки',          Icon: Hash,          permKey: 'settings.funnels', tip: 'Произвольные поля для заявок: текст, число, дата, список, флажок.' },
    { id: 'sources',       label: 'Рекламные источники',  Icon: Megaphone,     permKey: 'settings.sources' },
    { id: 'lost-reasons',  label: 'Причины отказа',       Icon: XCircle,       permKey: 'settings.lost_reasons' },
    { id: 'lead-tags',     label: 'Теги заявок',          Icon: Hash,          permKey: 'settings.lead_tags' },
    { id: 'labels',        label: 'Метки',                Icon: Tag,           anyPermKeys: ['settings.client_tags', 'settings.devices', 'settings.classes'], tip: 'Метки клиентов, метки обслуживания аппаратов и настройки пробных записей.' },
    /* task-types and lead-rules moved to TasksBoardSettingsPanel */
    { id: 'scriptolog',    label: 'Скриптолог',           Icon: MessageSquare, permKey: 'settings.scriptolog' },
  ]},
  { id: 'automate', label: 'Автоматизация', sections: [
    { id: 'automation',    label: 'Правила воронок',       Icon: Cpu,     permKey: 'settings.automation' },
    { id: 'important',     label: 'Важное по отделам',     Icon: Bell,    permKey: 'settings.important', tip: 'Настройте, какие типы событий отображаются в панели «Важное» для каждого отдела.' },
    { id: 'sounds-policy', label: 'Звуки по отделам',      Icon: Volume2, permKey: 'settings.sounds', tip: 'Минимальная громкость и список событий, которые нельзя отключить.' },
  ]},
  { id: 'team',   label: 'Команда',       sections: [
    { id: 'staff',            label: 'Сотрудники',           Icon: Users,         permKey: 'settings.staff' },
    { id: 'org',              label: 'Структура компании',   Icon: Building2,     permKey: 'settings.org',              tip: 'Подразделения, должности и оргчарт студии.' },
    { id: 'control-schedule', label: 'График смен',          Icon: CalendarCheck, permKey: 'settings.control_schedule', tip: 'Рабочие смены сотрудников, допуски опоздания и план-факт.' },
    { id: 'control',          label: 'Контроль менеджеров',  Icon: BarChart2,     permKey: 'settings.control' },
    { id: 'control-lines',    label: 'Линейки ролей',        Icon: Layers,        permKey: 'settings.control' },
    { id: 'control-devices',  label: 'Дов. компьютеры',      Icon: Laptop,        permKey: 'settings.control_devices' },
  ]},
  { id: 'data',   label: 'Связи и данные', sections: [
    { id: 'fb-users',    label: 'Сопоставление FB',    Icon: Link,           permKey: 'settings.fb_users' },
    { id: 'fb-sync',     label: 'Синк с Fitbase',      Icon: RefreshCw,      permKey: 'settings.fb_sync' },
    { id: 'pbx',         label: 'АТС',                 Icon: Phone,          permKey: 'settings.pbx' },
    { id: 'service',     label: 'Данные InBody',       Icon: Activity,       permKey: 'settings.service' },
    { id: 'aggregator',  label: 'Агрегатор WhatsApp',  Icon: MessageSquare,  permKey: 'settings.aggregator' },
    { id: 'bp-tools',    label: 'Инструменты БП',      Icon: Wrench,         permKey: 'settings.fb_sync' },
  ]},
];

const SYNONYMS = SETTINGS_SYNONYMS;

// All sections flat (for label lookup)
const ALL_SECTIONS = NAV_GROUPS_DEF.flatMap(g => g.sections);

// ── Trial Settings Block (used in LabelsAllSection) ────────────────────────────

function TrialSettingsBlock() {
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/kviz/api/crm/settings/classes', { credentials: 'include' })
      .then(r => r.json())
      .then(d => { if (d && !d.error) setSettings(d); });
  }, []);

  if (!settings) return <div style={{ padding: 16, color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>;

  const v = (key: string, def: unknown = '') => settings[key] !== undefined ? String(settings[key]) : String(def);
  const bool = (key: string, def = false) => settings[key] !== undefined ? Boolean(settings[key]) : def;

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setSaving(true);
    const fd = new FormData(e.currentTarget);
    const { ok, data } = await api('PUT', '/kviz/api/crm/settings/classes', {
      'schedule.trial_color':   (fd.get('trial_color') as string) || null,
      'schedule.trial_enabled': fd.get('trial_enabled') === 'on',
    });
    setSaving(false);
    if (ok) toast.success('Сохранено'); else toast.error((data as { error?: string }).error || 'Ошибка');
  }

  return (
    <div style={S.section}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <span style={S.subTitle}>Пробные записи</span>
      </div>
      <form onSubmit={save}>
        <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" name="trial_enabled" defaultChecked={bool('schedule.trial_enabled', true)} />
            Выделять пробные записи на расписании
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
            <Tip id="schedule.trial_color"><label style={{ ...S.label, marginBottom: 0 }}>Цвет рамки пробной записи</label></Tip>
            <input style={{ width: 44, height: 32, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' }}
              type="color" name="trial_color_pick"
              defaultValue={v('schedule.trial_color', '#02BDB6') || '#02BDB6'}
              onChange={e => { const inp = e.currentTarget.form?.elements.namedItem('trial_color') as HTMLInputElement | null; if (inp) inp.value = e.target.value; }} />
            <input style={{ ...S.inp, width: 100 }} name="trial_color"
              defaultValue={v('schedule.trial_color', '#02BDB6') || '#02BDB6'}
              placeholder="#02BDB6" pattern="#[0-9a-fA-F]{6}" />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-3,#94a3b8)' }}>Запись считается пробной, если абонемент содержит «проб» в названии.</div>
        </div>
        <button type="submit" style={{ ...S.saveBtn, marginTop: 16 }} disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
      </form>
    </div>
  );
}

// ── Labels All Section (Метки: клиентов + обслуживание + пробные) ───────────────

function LabelsAllSection() {
  const { role, perms } = useContext(PermContext);
  const showClientTags  = role === 'admin' || !!perms['settings.client_tags'];
  const showDeviceLabels = role === 'admin' || !!perms['settings.devices'];
  const showTrial       = role === 'admin' || !!perms['settings.classes'];
  return (
    <>
      {showClientTags  && <LabelsSection />}
      {showDeviceLabels && <DeviceLabelTypesSection />}
      {showTrial       && <TrialSettingsBlock />}
    </>
  );
}

// ── Classes Section ────────────────────────────────────────────────────────────

interface BookingLabelRow { id: number; name: string; short_name: string; color: string; sort: number; is_active: boolean; is_system: boolean }
interface AutoLabelRow { code: string; name: string; short_name: string; color: string; sort: number; is_active: boolean; params: Record<string, number> }

const AUTO_LABEL_PARAM_LABELS: Record<string, Record<string, string>> = {
  new_client:    { visits: 'Визитов до «нового»' },
  measure_inbody: { days: 'Дней без InBody' },
  measure_body:  { days: 'Дней без обмеров', min_plan_days: 'Мин. дней абонемента' },
  plan_ending:   { sessions: 'Осталось сеансов', days: 'Осталось дней' },
  no_visits:     { days: 'Дней без визитов' },
  weight_plateau: { kg: 'Порог разницы кг' },
  irregular:     { per_week: 'Визитов/нед', weeks: 'Недель' },
  birthday:      { days_before: 'Дней до ДР', days_after: 'Дней после ДР' },
};

function textOnHexSimple(hex: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return '#1a202c';
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255) > 0.4 ? '#1a202c' : '#ffffff';
}

function ClassesSection() {
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [types, setTypes]       = useState<DeviceType[]>([]);
  const [labels, setLabels]     = useState<BookingLabelRow[]>([]);
  const [saving, setSaving]     = useState(false);
  const [stepEdits, setStepEdits] = useState<Record<string, string>>({});
  const [editLabel, setEditLabel] = useState<BookingLabelRow | null | 'new'>(null);
  const [err, setErr] = useState('');
  const [rescheduleReasons, setRescheduleReasons] = useState<string[]>(['Болезнь','Командировка/отъезд','Не успевает по времени','Передумал(а)','Не дозвонились','Другое']);
  const [reasonInput, setReasonInput] = useState('');

  const load = useCallback(async () => {
    const [s, t, l] = await Promise.all([
      fetch('/kviz/api/crm/settings/classes', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/device-types', { credentials: 'include' }).then(r => r.json()),
      fetch('/kviz/api/crm/booking-labels', { credentials: 'include' }).then(r => r.json()),
    ]);
    const ss = s && typeof s === 'object' && !s.error ? s : {};
    setSettings(ss);
    if (Array.isArray(ss['schedule.reschedule_reasons']) && (ss['schedule.reschedule_reasons'] as unknown[]).length) {
      setRescheduleReasons(ss['schedule.reschedule_reasons'] as string[]);
    }
    if (Array.isArray(t)) {
      setTypes(t);
      const init: Record<string, string> = {};
      for (const dt of t) init[dt.code] = String(dt.grid_step_minutes ?? '');
      setStepEdits(init);
    }
    setLabels(Array.isArray(l) ? l : []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function saveSettings(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setSaving(true); setErr('');
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      'lessons.early_cancel_minutes':   Number(fd.get('early_cancel_minutes') || 12) * 60,
      'lessons.late_cancel_burns_session': fd.get('late_cancel_burns_session') === 'on',
      'lessons.no_show_burns_session':  fd.get('no_show_burns_session') === 'on',
      'lessons.trial_minutes':          Number(fd.get('trial_minutes') || 20),
      'labels.renewal_sessions_left':   Number(fd.get('renewal_sessions_left') || 2),
      'schedule.noshow_popup_enabled':  fd.get('noshow_popup_enabled') === 'on',
      'schedule.noshow_popup_minutes':  Number(fd.get('noshow_popup_minutes') || 60),
      'kassa.close_guard_enabled':      fd.get('close_guard_enabled') === 'on',
      'schedule.reschedule_reasons':    rescheduleReasons,
    };
    const { ok, data } = await api('PUT', '/kviz/api/crm/settings/classes', body);
    setSaving(false);
    if (ok) toast.success('Настройки сохранены');
    else setErr((data as { error?: string }).error || 'Ошибка');
  }

  async function saveStep(code: string) {
    const v = Number(stepEdits[code]);
    if (!v || v < 10 || v > 180) { toast.error('Шаг сетки: 10–180 мин'); return; }
    const { ok, data } = await api('PATCH', `/kviz/api/crm/device-types/${code}`, { grid_step_minutes: v });
    if (ok) { toast.success('Шаг сохранён'); load(); }
    else toast.error((data as { error?: string }).error || 'Ошибка');
  }

  async function saveLabel(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr('');
    const fd = new FormData(e.currentTarget);
    const shortName = String(fd.get('short_name') ?? '').trim();
    if (!shortName || shortName.length > 4) { setErr('Аббревиатура: 1–4 символа'); return; }
    const body = { name: fd.get('name'), short_name: shortName, color: fd.get('color'), sort: Number(fd.get('sort') || 0), is_active: fd.get('is_active') === 'on' };
    const isNew = editLabel === 'new';
    const { ok, data } = await api(isNew ? 'POST' : 'PATCH',
      isNew ? '/kviz/api/crm/booking-labels' : `/kviz/api/crm/booking-labels/${(editLabel as BookingLabelRow).id}`, body);
    if (ok) { setEditLabel(null); load(); }
    else setErr((data as { error?: string }).error || 'Ошибка');
  }

  async function deleteLabel(id: number, name: string) {
    const ok2 = await showConfirm(`Удалить этикетку «${name}»?`);
    if (!ok2) return;
    const { ok, data } = await api('DELETE', `/kviz/api/crm/booking-labels/${id}`);
    if (ok) load();
    else toast.error((data as { error?: string }).error || 'Ошибка');
  }

  const v =(key: string, def: unknown = '') => settings[key] !== undefined ? String(settings[key]) : String(def);
  const bool = (key: string, def = false) => settings[key] !== undefined ? Boolean(settings[key]) : def;

  return (
    <div style={S.section}>
      {/* Note about hours */}
      <div style={{ marginBottom: 16, padding: '10px 14px', background: 'var(--primary-soft,#e0faf9)', borderRadius: 8, fontSize: 13, color: 'var(--text,#1a202c)' }}>
        Часы работы студии — в <button type="button" style={{ background: 'none', border: 'none', padding: 0, color: 'var(--primary,#02BDB6)', cursor: 'pointer', fontWeight: 600, fontSize: 13, fontFamily: 'inherit' }}
          onClick={() => { try { sessionStorage.setItem('crm-settings-section','branch'); } catch {} window.location.reload(); }}>
          Настройки → Филиал
        </button>
      </div>

      {/* Lesson rules */}
      <form onSubmit={saveSettings}>
        <div style={{ marginBottom: 20 }}>
          <div style={S.subTitle}>Правила отмены</div>
          <div style={{ display: 'flex', gap: 16, marginTop: 10, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={S.label}>Ранняя отмена (не позднее, ч) — сеанс не списывается</label>
              <input style={S.inp} name="early_cancel_minutes" type="number" min={1} max={168} defaultValue={Math.round(Number(v('lessons.early_cancel_minutes', 720)) / 60)} />
            </div>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={S.label}>Пробное занятие (мин)</label>
              <input style={S.inp} name="trial_minutes" type="number" min={5} max={120} defaultValue={v('lessons.trial_minutes', 20)} />
            </div>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={S.label}>Порог продления (сеансов)</label>
              <input style={S.inp} name="renewal_sessions_left" type="number" min={0} max={20} defaultValue={v('labels.renewal_sessions_left', 2)} />
            </div>
          </div>
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" name="late_cancel_burns_session" defaultChecked={bool('lessons.late_cancel_burns_session', true)} />
              Поздняя отмена списывает сеанс
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" name="no_show_burns_session" defaultChecked={bool('lessons.no_show_burns_session', false)} />
              Неявка списывает сеанс
            </label>
          </div>
        </div>

        <div style={{ marginTop: 20, marginBottom: 20 }}>
          <div style={S.subTitle}>Окно неявки</div>
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" name="noshow_popup_enabled" defaultChecked={bool('schedule.noshow_popup_enabled', true)} />
              Показывать окно неявки в Расписании
            </label>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <label style={S.label}>Показывать через (мин после начала)</label>
              <input style={{ ...S.inp, width: 80 }} name="noshow_popup_minutes" type="number" min={15} max={240} defaultValue={v('schedule.noshow_popup_minutes', 60)} />
            </div>
          </div>
        </div>

        <div style={{ marginBottom: 20 }}>
          <div style={S.subTitle}>Защита закрытия смены</div>
          <div style={{ marginTop: 10 }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" name="close_guard_enabled" defaultChecked={bool('kassa.close_guard_enabled', true)} />
              Проверять записи без статуса и неисполненные возвраты при закрытии смены
            </label>
          </div>
        </div>

        {err && <div style={S.errBox}>{err}</div>}
        <button type="submit" style={S.saveBtn} disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить настройки'}</button>
      </form>

      {/* Reschedule reasons */}
      <div style={{ marginTop: 24 }}>
        <div style={S.subTitle}>Причины переноса записи</div>
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
          {rescheduleReasons.map((r, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13 }}>
              <span style={{ flex: 1 }}>{r}</span>
              {r !== 'Другое' && (
                <button type="button" onClick={() => setRescheduleReasons(prev => prev.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--danger,#ef4444)', fontSize: 15, padding: '0 4px' }}>✕</button>
              )}
            </div>
          ))}
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <input value={reasonInput} onChange={e => setReasonInput(e.target.value)} placeholder="Новая причина…"
              style={{ ...S.inp, flex: 1 }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (reasonInput.trim() && !rescheduleReasons.includes(reasonInput.trim())) { setRescheduleReasons(p => [...p.filter(r => r !== 'Другое'), reasonInput.trim(), 'Другое']); setReasonInput(''); } } }} />
            <button type="button" style={S.saveBtn}
              onClick={() => { if (reasonInput.trim() && !rescheduleReasons.includes(reasonInput.trim())) { setRescheduleReasons(p => [...p.filter(r => r !== 'Другое'), reasonInput.trim(), 'Другое']); setReasonInput(''); } }}>
              Добавить
            </button>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-3,#94a3b8)', marginTop: 2 }}>«Другое» нельзя удалить. Список сохраняется кнопкой выше.</div>
        </div>
      </div>

      {/* Grid step per device type */}
      {types.length > 0 && (
        <div style={{ marginTop: 28 }}>
          <div style={S.subTitle}>Шаг сетки по виду аппарата (мин)</div>
          <div style={S.list}>
            {types.map(dt => (
              <div key={dt.code} style={{ ...S.row, gap: 12 }}>
                <span style={{ flex: 1, fontSize: 13 }}>{dt.name}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="number" min={10} max={180} style={{ ...S.inp, width: 80, padding: '5px 8px' }}
                    value={stepEdits[dt.code] ?? ''}
                    onChange={e => setStepEdits(prev => ({ ...prev, [dt.code]: e.target.value }))} />
                  <button style={S.editBtn} onClick={() => saveStep(dt.code)}>Сохранить</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ marginTop: 20, padding: '12px 16px', background: 'var(--primary-soft,#e0faf9)', borderRadius: 8, fontSize: 13, color: 'var(--text,#1a202c)' }}>
        Цветовые этикетки брони и автометки клиента перенесены в раздел <strong>«Метки»</strong>.
      </div>

      {/* Label form modal */}
      {editLabel !== null && (
        <Modal title={editLabel === 'new' ? 'Новая этикетка' : 'Изменить этикетку'} onClose={() => { setEditLabel(null); setErr(''); }}>
          <form onSubmit={saveLabel}>
            {err && <div style={S.errBox}>{err}</div>}
            <Field label="Название">
              <input style={S.inp} name="name" required defaultValue={editLabel === 'new' ? '' : (editLabel as BookingLabelRow).name} />
            </Field>
            <Field label="Аббревиатура (1–4 символа)">
              <input style={S.inp} name="short_name" required maxLength={4}
                defaultValue={editLabel === 'new' ? '' : (editLabel as BookingLabelRow).short_name ?? ''} />
            </Field>
            <Field label="Цвет (hex)">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input style={{ width: 56, height: 36, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' }}
                  type="color" name="color_pick"
                  defaultValue={editLabel === 'new' ? '#02BDB6' : (editLabel as BookingLabelRow).color}
                  onChange={e => { const inp = e.currentTarget.form?.elements.namedItem('color') as HTMLInputElement | null; if (inp) inp.value = e.target.value; }} />
                <input style={{ ...S.inp, flex: 1 }} name="color" required pattern="#[0-9a-fA-F]{6}"
                  defaultValue={editLabel === 'new' ? '#02BDB6' : (editLabel as BookingLabelRow).color}
                  placeholder="#02BDB6" />
              </div>
            </Field>
            <Field label="Порядок">
              <input style={S.inp} name="sort" type="number" defaultValue={editLabel === 'new' ? labels.length : (editLabel as BookingLabelRow).sort} />
            </Field>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer', marginBottom: 16 }}>
              <input type="checkbox" name="is_active" defaultChecked={editLabel === 'new' ? true : (editLabel as BookingLabelRow).is_active} />
              Активна
            </label>
            <div style={S.mBtns}>
              <button type="button" style={S.cancelBtn} onClick={() => { setEditLabel(null); setErr(''); }}>Отмена</button>
              <button type="submit" style={S.saveBtn}>Сохранить</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// ── Branch Section ─────────────────────────────────────────────────────────────

const WEEKDAYS = ['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];

const TZ_OPTIONS = [
  { value: 'Asia/Yekaterinburg', label: 'UTC+5 · Астана (Asia/Yekaterinburg)' },
  { value: 'Asia/Almaty',        label: 'UTC+5 · Алматы (Asia/Almaty)' },
  { value: 'Asia/Aqtobe',        label: 'UTC+5 · Актобе (Asia/Aqtobe)' },
  { value: 'Asia/Atyrau',        label: 'UTC+5 · Атырау (Asia/Atyrau)' },
  { value: 'Asia/Oral',          label: 'UTC+5 · Уральск (Asia/Oral)' },
  { value: 'Asia/Qostanay',      label: 'UTC+5 · Костанай (Asia/Qostanay)' },
];

// ── Cities Section ─────────────────────────────────────────────────────────────

interface City { id: string; name: string }

function CitiesSection() {
  const [cities, setCities] = useState<City[]>([]);
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<City | null>(null);
  const [editName, setEditName] = useState('');

  async function load() {
    const { ok, data } = await api('GET', '/api/settings/cities');
    if (ok && Array.isArray(data)) setCities(data);
  }
  useEffect(() => { load(); }, []);

  async function create() {
    if (!newName.trim()) return;
    const { ok, data } = await api('POST', '/api/settings/cities', { name: newName.trim() });
    if (!ok) { setErr((data as { error?: string })?.error ?? 'Ошибка'); return; }
    setNewName(''); load();
  }

  async function save() {
    if (!editing) return;
    const { ok, data } = await api('PUT', `/api/settings/cities/${editing.id}`, { name: editName.trim() });
    if (!ok) { setErr((data as { error?: string })?.error ?? 'Ошибка'); return; }
    setEditing(null); load();
  }

  async function del(id: string, name: string) {
    if (!await showConfirm(`Удалить город «${name}»?`)) return;
    const { ok, data } = await api('DELETE', `/api/settings/cities/${id}`);
    if (!ok) { setErr((data as { error?: string })?.error ?? 'Нельзя удалить: город используется в филиалах'); return; }
    load();
  }

  return (
    <div style={S.section}>
      <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>
        Города используются для расширения прав по городу: сотрудник с охватом «Город» видит данные всех филиалов своего города.
      </p>
      {err && <div style={S.errBox}>{err}<button style={{ marginLeft: 8, background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setErr('')}>✕</button></div>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <input style={{ ...S.inp, flex: 1 }} placeholder="Название города" value={newName}
          onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && create()} />
        <button style={S.addBtn} onClick={create}>+ Город</button>
      </div>
      <div style={S.list}>
        {cities.map(c => (
          <div key={c.id} style={S.row}>
            {editing?.id === c.id ? (
              <>
                <input style={{ ...S.inp, flex: 1 }} value={editName} onChange={e => setEditName(e.target.value)}
                  autoFocus onKeyDown={e => e.key === 'Enter' && save()} />
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={save}>Сохранить</button>
                  <button style={S.editBtn} onClick={() => setEditing(null)}>Отмена</button>
                </div>
              </>
            ) : (
              <>
                <span style={{ fontSize: 13, color: 'var(--text)' }}>{c.name}</span>
                <div style={S.rowActions}>
                  <button style={S.editBtn} onClick={() => { setEditing(c); setEditName(c.name); }}>Изменить</button>
                  <button style={S.delBtn} onClick={() => del(c.id, c.name)}>Удалить</button>
                </div>
              </>
            )}
          </div>
        ))}
        {cities.length === 0 && <div style={S.empty}>Города не заданы</div>}
      </div>
    </div>
  );
}

// ── DocumentsSection ──────────────────────────────────────────────────────────

interface DocTpl { code: string; name: string; kind: string; group: string; version?: number; updated_by?: string | null; updated_at?: string | null }
interface DocVersion { version: number; html: string | null; sheet_json?: unknown; created_by: string | null; created_at: string | null }

// ── WYSIWYG HTML editor ──────────────────────────────────────────────────────
function HtmlEditor({ html, onChange, fields }: { html: string; onChange: (h: string) => void; fields: { key: string; label: string }[] }) {
  const [tab, setTab] = useState<'visual' | 'code'>('visual');
  const editorRef = useRef<HTMLDivElement>(null);
  const lastTabRef = useRef<'visual' | 'code'>('visual');

  // Load HTML into visual editor, replacing {{var}} with chips
  function htmlToEditor(raw: string): string {
    return raw.replace(/\{\{(\w+)\}\}/g,
      (_, k) => `<span class="doc-chip" contenteditable="false" data-key="${k}" style="background:#ede9fe;color:#7c3aed;border-radius:4px;padding:0 4px;font-size:11px;font-family:monospace;white-space:nowrap;cursor:default">{{${k}}}</span>`);
  }

  // Serialize visual editor back to raw HTML with {{var}}
  function editorToHtml(): string {
    if (!editorRef.current) return html;
    let content = editorRef.current.innerHTML;
    // Replace chip spans back with {{key}}
    content = content.replace(/<span[^>]*class="doc-chip"[^>]*data-key="(\w+)"[^>]*>[^<]*<\/span>/g, (_, k) => `{{${k}}}`);
    return content;
  }

  // Switch tab: sync content first
  function switchTab(next: 'visual' | 'code') {
    if (lastTabRef.current === 'visual' && editorRef.current) {
      onChange(editorToHtml());
    }
    lastTabRef.current = next;
    setTab(next);
  }

  useEffect(() => {
    if (tab === 'visual' && editorRef.current) {
      editorRef.current.innerHTML = htmlToEditor(html);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // Initial load
  useEffect(() => {
    if (editorRef.current && tab === 'visual') {
      editorRef.current.innerHTML = htmlToEditor(html);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function exec(cmd: string, val?: string) {
    document.execCommand(cmd, false, val);
    editorRef.current?.focus();
  }

  function insertVar(key: string) {
    if (tab === 'code') {
      onChange(html + `{{${key}}}`);
      return;
    }
    const chip = `<span class="doc-chip" contenteditable="false" data-key="${key}" style="background:#ede9fe;color:#7c3aed;border-radius:4px;padding:0 4px;font-size:11px;font-family:monospace;white-space:nowrap;cursor:default">{{${key}}}</span>`;
    document.execCommand('insertHTML', false, chip);
    editorRef.current?.focus();
  }

  function insertTableRow() {
    const sel = window.getSelection();
    const td = (sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement)?.closest('td, th') as HTMLElement | null;
    const tr = td?.closest('tr');
    if (!tr) return;
    const newRow = tr.cloneNode(true) as HTMLTableRowElement;
    newRow.querySelectorAll('td,th').forEach(cell => { (cell as HTMLElement).innerHTML = ' '; });
    tr.after(newRow);
    onChange(editorToHtml());
  }

  function deleteTableRow() {
    const sel = window.getSelection();
    const td = (sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement)?.closest('td, th') as HTMLElement | null;
    const tr = td?.closest('tr');
    if (!tr) return;
    tr.remove();
    onChange(editorToHtml());
  }

  const btnS = (active?: boolean): React.CSSProperties => ({
    padding: '2px 7px', background: active ? 'var(--primary)' : 'var(--surface-2)',
    color: active ? '#fff' : 'var(--text)', border: '1px solid var(--border)', borderRadius: 4,
    cursor: 'pointer', fontSize: 12, lineHeight: '20px',
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* Tab switch */}
      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <button style={btnS(tab === 'visual')} onClick={() => switchTab('visual')}>Визуальный</button>
        <button style={btnS(tab === 'code')} onClick={() => switchTab('code')}>Код</button>
      </div>

      {tab === 'visual' && (
        <>
          {/* Toolbar */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, padding: '4px 6px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}>
            <button style={btnS()} title="Жирный" onMouseDown={e => { e.preventDefault(); exec('bold'); }}><b>Ж</b></button>
            <button style={btnS()} title="Курсив" onMouseDown={e => { e.preventDefault(); exec('italic'); }}><i>К</i></button>
            <button style={btnS()} title="Подчёркнутый" onMouseDown={e => { e.preventDefault(); exec('underline'); }}><u>Ч</u></button>
            <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 2px', flexShrink: 0 }} />
            <select onChange={e => { e.preventDefault(); exec('fontSize', e.target.value); }} defaultValue="" style={{ padding: '1px 4px', fontSize: 12, border: '1px solid var(--border)', borderRadius: 4, background: 'var(--surface-2)' }} title="Размер">
              <option value="" disabled>Размер</option>
              {[1,2,3,4,5,6,7].map(s => <option key={s} value={String(s)}>{[8,10,12,14,18,24,36][s-1]}pt</option>)}
            </select>
            <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 2px', flexShrink: 0 }} />
            <button style={btnS()} title="Влево" onMouseDown={e => { e.preventDefault(); exec('justifyLeft'); }}>≡←</button>
            <button style={btnS()} title="По центру" onMouseDown={e => { e.preventDefault(); exec('justifyCenter'); }}>≡↔</button>
            <button style={btnS()} title="Вправо" onMouseDown={e => { e.preventDefault(); exec('justifyRight'); }}>≡→</button>
            <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 2px', flexShrink: 0 }} />
            <button style={btnS()} title="Маркер" onMouseDown={e => { e.preventDefault(); exec('insertUnorderedList'); }}>•—</button>
            <button style={btnS()} title="Нумерация" onMouseDown={e => { e.preventDefault(); exec('insertOrderedList'); }}>1.</button>
            <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 2px', flexShrink: 0 }} />
            <button style={btnS()} title="Добавить строку таблицы" onMouseDown={e => { e.preventDefault(); insertTableRow(); }}>+▤</button>
            <button style={btnS()} title="Удалить строку таблицы" onMouseDown={e => { e.preventDefault(); deleteTableRow(); }}>−▤</button>
          </div>
          {/* Editor area */}
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onBlur={() => onChange(editorToHtml())}
            style={{ minHeight: 440, padding: '12px 20px', border: '1px solid var(--border)', borderRadius: 8, background: '#fff', color: '#000', fontFamily: 'Arial, sans-serif', fontSize: 12, lineHeight: 1.5, overflowY: 'auto', maxHeight: 540 }}
          />
        </>
      )}

      {tab === 'code' && (
        <textarea
          value={html}
          onChange={e => onChange(e.target.value)}
          style={{ minHeight: 480, fontFamily: 'monospace', fontSize: 12, padding: 8, border: '1px solid var(--border)', borderRadius: 8, resize: 'vertical', background: 'var(--surface)', color: 'var(--text)', lineHeight: 1.5 }}
        />
      )}

      {/* Variables */}
      {fields.length > 0 && (
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Переменные — кликните, чтобы вставить</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {fields.map(f => (
              <button key={f.key} onClick={() => insertVar(f.key)} title={`{{${f.key}}}`}
                style={{ fontSize: 11, padding: '2px 8px', background: 'var(--accent-soft, #ede9fe)', color: 'var(--accent)', border: '1px solid var(--accent, #7c3aed)44', borderRadius: 20, cursor: 'pointer' }}>
                {f.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function DocumentsSection() {
  const [templates, setTemplates]   = useState<DocTpl[]>([]);
  const [selCode, setSelCode]       = useState<string | null>(null);
  const [html, setHtml]             = useState('');
  const [sheetModel, setSheetModel] = useState<SheetModel | null>(null);
  const [preview, setPreview]       = useState('');
  const [loading, setLoading]       = useState(false);
  const [saving, setSaving]         = useState(false);
  const [importing, setImporting]   = useState(false);
  const [versions, setVersions]     = useState<DocVersion[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [formFields, setFormFields] = useState<{ key: string; label: string }[]>([]);
  const [importResult, setImportResult] = useState<{ kind?: string; warnings: string[]; fields_found: string[]; fields_missing: string[]; fields_unknown: string[] } | null>(null);
  const previewIframeRef = useRef<HTMLIFrameElement>(null);
  const previewDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const savedModelRef = useRef<string>('');
  const savedHtmlRef = useRef<string>('');
  const bp = useBreakpoint();
  const isMobile = bp === 'phone';

  useEffect(() => {
    fetch('/kviz/api/docs/templates', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null).then((d: DocTpl[] | null) => { if (Array.isArray(d)) setTemplates(d); });
  }, []);

  async function loadTemplate(code: string) {
    setLoading(true); setSelCode(code); setVersions(null); setShowHistory(false); setFormFields([]); setSheetModel(null); setImportResult(null);
    try {
      const [tplRes, fieldsRes] = await Promise.all([
        fetch(`/kviz/api/docs/templates/${code}`, { credentials: 'include' }),
        fetch(`/kviz/api/docs/fields/${code}`, { credentials: 'include' }),
      ]);
      if (tplRes.ok) {
        const d = await tplRes.json() as { html: string; sheet_json?: SheetModel | null; kind?: string };
        if (d.kind === 'sheet') {
          if (d.sheet_json) {
            setSheetModel(d.sheet_json);
            savedModelRef.current = JSON.stringify(d.sheet_json);
          } else {
            savedModelRef.current = '';
            // Auto-import from xlsx on first open
            await importFromXlsx(code, false);
          }
        } else {
          setHtml(d.html ?? '');
          savedHtmlRef.current = d.html ?? '';
        }
      }
      if (fieldsRes.ok) { const f = await fieldsRes.json() as { key: string; label: string }[]; if (Array.isArray(f)) setFormFields(f); }
    } finally { setLoading(false); }
  }

  async function importFromXlsx(code: string, withConfirm: boolean) {
    if (withConfirm) {
      const confirmed = await showConfirm({ title: 'Загрузить из исходного бланка?', message: 'Текущие правки будут заменены исходником xlsx.' });
      if (!confirmed) return;
    }
    setImporting(true);
    try {
      // No file = restore from disk fallback
      const r = await fetch(`/kviz/api/docs/templates/${code}/import-xlsx`, { method: 'POST', credentials: 'include' });
      if (!r.ok) { const d = await r.json().catch(() => ({})) as { error?: string }; toast.error(d.error || 'Ошибка импорта'); return; }
      const d = await r.json() as { model: SheetModel };
      setSheetModel(d.model);
    } finally { setImporting(false); }
  }

  async function uploadFile(file: File) {
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch(`/kviz/api/docs/templates/${selCode}/import`, { method: 'POST', credentials: 'include', body: fd });
      if (!r.ok) { const d = await r.json().catch(() => ({})) as { error?: string }; toast.error(d.error || 'Ошибка импорта'); return; }
      const d = await r.json() as { kind: 'html' | 'sheet'; html?: string; model?: SheetModel; warnings?: string[]; fields_found?: string[]; fields_missing?: string[]; fields_unknown?: string[] };
      if (d.kind === 'sheet' && d.model) {
        setSheetModel(d.model); setHtml('');
      } else if (d.kind === 'html' && d.html) {
        setHtml(d.html); setSheetModel(null);
      }
      setImportResult({ kind: d.kind, warnings: d.warnings ?? [], fields_found: d.fields_found ?? [], fields_missing: d.fields_missing ?? [], fields_unknown: d.fields_unknown ?? [] });
    } finally { setImporting(false); }
  }

  // Live preview for HTML forms
  useEffect(() => {
    if (!selCode || effectiveIsSheet) return;
    if (previewDebounce.current) clearTimeout(previewDebounce.current);
    previewDebounce.current = setTimeout(async () => {
      const r = await fetch(`/kviz/api/docs/sample/${selCode}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html }),
      });
      if (r.ok) setPreview(await r.text());
    }, 400);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, selCode]);

  // Preview for sheet forms (triggered manually via button, or on model change with debounce)
  useEffect(() => {
    if (!selCode || !sheetModel) return;
    if (previewDebounce.current) clearTimeout(previewDebounce.current);
    previewDebounce.current = setTimeout(async () => {
      const r = await fetch(`/kviz/api/docs/sample/${selCode}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheet_json: sheetModel }),
      });
      if (r.ok) setPreview(await r.text());
    }, 600);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetModel, selCode]);

  useEffect(() => {
    const f = previewIframeRef.current;
    if (!f || !preview) return;
    f.srcdoc = preview;
  }, [preview]);

  function isSheetEmpty(m: SheetModel): boolean {
    for (const row of m.cells) {
      if (!row) continue;
      for (const cell of row) {
        if (!cell) continue;
        if (cell.v) return false;
        if (cell.bt || cell.br || cell.bb || cell.bl) return false;
      }
    }
    return true;
  }

  function checkUnknownKeys(): string[] {
    if (!sheetModel) return [];
    const known = new Set(formFields.map(f => f.key));
    if (known.size === 0) return [];
    const unknown = new Set<string>();
    for (const row of sheetModel.cells) {
      if (!row) continue;
      for (const cell of row) {
        if (!cell?.v) continue;
        const matches = cell.v.matchAll(/\{(\w+)\}/g);
        for (const m of matches) { if (!known.has(m[1])) unknown.add(m[1]); }
      }
    }
    return Array.from(unknown);
  }

  async function handleBack() {
    const hasChanges = effectiveIsSheet
      ? JSON.stringify(sheetModel) !== savedModelRef.current
      : html !== savedHtmlRef.current;
    if (hasChanges) {
      const confirmed = await showConfirm({ title: 'Есть несохранённые правки', message: 'Закрыть без сохранения?' });
      if (!confirmed) return;
    }
    setSelCode(null);
  }

  async function save() {
    if (!selCode) return;
    if (effectiveIsSheet) {
      if (!sheetModel || isSheetEmpty(sheetModel)) { toast.error('Форма пустая'); return; }
      const unknownKeys = checkUnknownKeys();
      if (unknownKeys.length > 0) {
        const ok = await showConfirm({ title: 'Неизвестные поля', message: `Поля {${unknownKeys.join('}, {')}} не будут заменены при печати. Сохранить всё равно?` });
        if (!ok) return;
      }
      setSaving(true);
      try {
        const r = await fetch(`/kviz/api/docs/templates/${selCode}`, {
          method: 'PUT', credentials: 'include',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheet_json: sheetModel }),
        });
        if (!r.ok) { const d = await r.json().catch(() => ({})) as { error?: string }; toast.error(d.error || 'Ошибка сохранения'); return; }
        toast.success('Шаблон сохранён');
        savedModelRef.current = JSON.stringify(sheetModel);
      } finally { setSaving(false); }
    } else {
      if (!html.trim()) { toast.error('Форма пустая'); return; }
      setSaving(true);
      try {
        const r = await fetch(`/kviz/api/docs/templates/${selCode}`, {
          method: 'PUT', credentials: 'include',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html }),
        });
        if (!r.ok) { const d = await r.json().catch(() => ({})) as { error?: string }; toast.error(d.error || 'Ошибка сохранения'); return; }
        toast.success('Шаблон сохранён');
        savedHtmlRef.current = html;
      } finally { setSaving(false); }
    }
    setImportResult(null);
    const updated = await fetch('/kviz/api/docs/templates', { credentials: 'include' }).then(res => res.ok ? res.json() : null) as DocTpl[] | null;
    if (Array.isArray(updated)) setTemplates(updated);
  }

  async function loadHistory() {
    if (!selCode) return;
    const r = await fetch(`/kviz/api/docs/templates/${selCode}/versions`, { credentials: 'include' });
    if (r.ok) { const d = await r.json() as DocVersion[]; if (Array.isArray(d)) { setVersions(d); setShowHistory(true); } }
  }

  async function restoreVersion(version: number) {
    if (!selCode) return;
    const confirmed = await showConfirm({ title: 'Вернуть эту версию?', message: `Текущий шаблон будет заменён версией ${version}.` });
    if (!confirmed) return;
    const r = await fetch(`/kviz/api/docs/templates/${selCode}/restore/${version}`, { method: 'POST', credentials: 'include' });
    if (!r.ok) { toast.error('Ошибка отката'); return; }
    toast.success(`Восстановлена версия ${version}`);
    await loadTemplate(selCode);
    setShowHistory(false);
  }

  async function resetToSource() {
    if (!selCode) return;
    const confirmed = await showConfirm({ title: 'Сбросить к исходнику?', message: 'Шаблон будет заменён исходником.' });
    if (!confirmed) return;
    const r = await fetch(`/kviz/api/docs/templates/${selCode}/reset`, { method: 'POST', credentials: 'include' });
    if (!r.ok) { toast.error('Ошибка сброса'); return; }
    toast.success('Сброшено к исходнику');
    await loadTemplate(selCode);
  }

  function printSample() {
    if (!selCode) return;
    if (effectiveIsSheet) {
      const unknownKeys = checkUnknownKeys();
      if (unknownKeys.length > 0) { toast.error(`Неизвестные поля: {${unknownKeys.join('}, {')}}`); return; }
      if (!sheetModel) { toast.error('Форма пустая'); return; }
      fetch(`/kviz/api/docs/sample/${selCode}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheet_json: sheetModel }),
      })
        .then(r => r.ok ? r.text() : Promise.reject())
        .then(h => { const f = document.createElement('iframe'); f.style.display='none'; f.srcdoc=h; document.body.appendChild(f); f.onload=()=>{ f.contentWindow?.print(); setTimeout(()=>f.remove(), 2000); }; })
        .catch(() => toast.error('Ошибка предпросмотра'));
      return;
    }
    fetch(`/kviz/api/docs/render/${selCode}`, { credentials: 'include' })
      .then(r => r.ok ? r.text() : Promise.reject())
      .then(h => { const f = document.createElement('iframe'); f.style.display='none'; f.srcdoc=h; document.body.appendChild(f); f.onload=()=>{ f.contentWindow?.print(); setTimeout(()=>f.remove(), 2000); }; })
      .catch(() => toast.error('Ошибка предпросмотра'));
  }

  const selTpl = templates.find(t => t.code === selCode);
  const isSheet = selTpl?.kind === 'sheet';
  // After file upload, kind may differ from stored template kind until saved
  const effectiveIsSheet = importResult ? importResult.kind === 'sheet' : isSheet;

  if (!selCode) {
    const groups = Array.from(new Map(templates.map(t => [t.group, true])).keys());
    return (
      <div>
        <Tip id="settings.docs.list"><div style={{ fontSize: 20, fontWeight: 700, marginBottom: 16 }}>Документы</div></Tip>
        {groups.map(g => (
          <div key={g} style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>{g}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 540 }}>
              {templates.filter(t => t.group === g).map(t => (
                <div key={t.code} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface)', borderRadius: 10, padding: '10px 16px', border: '1px solid var(--border)', cursor: 'pointer' }}
                  onClick={() => loadTemplate(t.code)}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 600 }}>{t.name}</span>
                      <Tip id="settings.docs.kind_badge">
                        <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 10, background: t.kind === 'sheet' ? 'var(--accent-soft, #ede9fe)' : 'var(--success-soft, #dcfce7)', color: t.kind === 'sheet' ? 'var(--accent)' : 'var(--success)' }}>{t.kind === 'sheet' ? 'Таблица' : 'Текст'}</span>
                      </Tip>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                      Версия {t.version ?? 1}{t.updated_by ? ` · ${t.updated_by}` : ''}{t.updated_at ? ` · ${new Date(t.updated_at).toLocaleDateString('ru')}` : ''}
                    </div>
                  </div>
                  <span style={{ color: 'var(--primary)', fontSize: 13 }}>Открыть →</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (loading) return <div style={{ padding: 20, color: 'var(--text-3)' }}>Загрузка…</div>;

  // Mobile: show preview only + "Edit on desktop" message for sheet forms
  if (isMobile && effectiveIsSheet) {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <button onClick={handleBack} style={{ background: 'none', border: 'none', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, padding: 0 }}>← Документы</button>
          <span style={{ color: 'var(--text-3)' }}>/</span>
          <span style={{ fontWeight: 600 }}>{selTpl?.name}</span>
        </div>
        <div style={{ padding: 16, background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', color: 'var(--text-2)', fontSize: 13, marginBottom: 12 }}>
          Редактирование табличных форм — с компьютера. Предпросмотр доступен.
        </div>
        <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13, marginBottom: 12 }} onClick={printSample}>Пробная печать</button>
        <iframe ref={previewIframeRef} style={{ width: '100%', minHeight: 400, border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }} title="doc-preview" />
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <button onClick={() => setSelCode(null)} style={{ background: 'none', border: 'none', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, padding: 0 }}>← Документы</button>
        <span style={{ color: 'var(--text-3)' }}>/</span>
        <span style={{ fontWeight: 600 }}>{selTpl?.name}</span>
        <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 10, background: effectiveIsSheet ? 'var(--accent-soft, #ede9fe)' : 'var(--success-soft, #dcfce7)', color: effectiveIsSheet ? 'var(--accent)' : 'var(--success)' }}>{effectiveIsSheet ? 'Таблица' : 'Текст'}</span>
        <span style={{ fontSize: 12, color: 'var(--text-3)', marginLeft: 'auto' }}>Версия {selTpl?.version ?? '—'}</span>
      </div>

      {/* Hidden file input — accepts both docx and xlsx */}
      <input ref={fileInputRef} type="file" accept=".docx,.xlsx" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) uploadFile(f); e.target.value = ''; }} />

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <Tip id="settings.docs.editor">
          <button style={{ padding: '6px 14px', background: 'var(--primary)', color: 'var(--on-primary, #fff)', border: 'none', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13 }} onClick={save} disabled={saving}>{saving ? 'Сохраняю…' : 'Сохранить'}</button>
        </Tip>
        <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13 }} onClick={printSample}>Пробная печать</button>
        <Tip id="settings.docs.history">
          <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13 }} onClick={loadHistory}>История</button>
        </Tip>
        <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13 }} onClick={resetToSource}>Сбросить</button>
        <Tip id="settings.docs.import-file">
          <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13 }} onClick={() => fileInputRef.current?.click()} disabled={importing}>
            {importing ? 'Импорт…' : 'Загрузить файл'}
          </button>
        </Tip>
        {isSheet && (
          <button style={{ padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontSize: 13 }} onClick={() => importFromXlsx(selCode!, true)} disabled={importing}>
            Вернуть исходный бланк
          </button>
        )}
      </div>

      {importResult && (importResult.warnings.length > 0 || importResult.fields_found.length > 0 || importResult.fields_missing.length > 0 || importResult.fields_unknown.length > 0) && (
        <div style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {importResult.warnings.map((w, i) => (
            <div key={i} style={{ padding: '8px 12px', background: 'var(--warn-soft, #fef9c3)', border: '1px solid var(--warn, #ca8a04)', borderRadius: 8, fontSize: 12, color: 'var(--warn, #92400e)' }}>
              ⚠ {w}
            </div>
          ))}
          {(importResult.fields_found.length > 0 || importResult.fields_missing.length > 0 || importResult.fields_unknown.length > 0) && (
            <div style={{ padding: '8px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, color: 'var(--text-2)' }}>
              {importResult.fields_found.length > 0 && <div>✓ Поля найдены: {importResult.fields_found.map(k => <code key={k} style={{ marginRight: 4 }}>{`{{${k}}}`}</code>)}</div>}
              {importResult.fields_missing.length > 0 && <div style={{ marginTop: 2, color: 'var(--warning, #ca8a04)' }}>Нет полей: {importResult.fields_missing.map(k => <code key={k} style={{ marginRight: 4 }}>{`{{${k}}}`}</code>)}</div>}
              {importResult.fields_unknown.length > 0 && <div style={{ marginTop: 2, color: 'var(--danger, #dc2626)' }}>Неизвестные: {importResult.fields_unknown.map(k => <code key={k} style={{ marginRight: 4 }}>{`{{${k}}}`}</code>)}
                <span style={{ color: 'var(--text-3)' }}> — не заменятся при печати</span></div>}
            </div>
          )}
          <button onClick={() => setImportResult(null)} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: 'var(--text-3)', textDecoration: 'underline', padding: 0 }}>Скрыть</button>
        </div>
      )}

      {showHistory && versions && (
        <div style={{ marginBottom: 16, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 12, maxWidth: 500 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>История версий</div>
          {versions.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Нет сохранённых версий</div>}
          {versions.map(v => (
            <div key={v.version} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
              <div style={{ fontSize: 13 }}>
                <strong>v{v.version}</strong>{v.created_by ? ` · ${v.created_by}` : ''}{v.created_at ? ` · ${new Date(v.created_at).toLocaleDateString('ru')}` : ''}
              </div>
              <Tip id="settings.docs.restore-version"><button onClick={() => restoreVersion(v.version)} style={{ fontSize: 12, padding: '2px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' }}>Вернуть</button></Tip>
            </div>
          ))}
          <button onClick={() => setShowHistory(false)} style={{ marginTop: 8, fontSize: 12, padding: '2px 8px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer' }}>Закрыть</button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 16, minHeight: 500, minWidth: 0 }}>
        {/* Editor (left) */}
        <div style={{ flex: effectiveIsSheet ? 2 : 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflowX: 'auto' }}>
          {effectiveIsSheet ? (
            importing ? (
              <div style={{ padding: 20, color: 'var(--text-3)' }}>Импорт xlsx…</div>
            ) : sheetModel ? (
              <Suspense fallback={<div style={{ padding: 20, color: 'var(--text-3)' }}>Загрузка редактора…</div>}>
                <SheetEditorLazy
                  model={sheetModel}
                  onChange={setSheetModel}
                  fields={formFields}
                />
              </Suspense>
            ) : (
              <div style={{ padding: 20, color: 'var(--text-3)' }}>
                Шаблон не найден. <button style={{ color: 'var(--primary)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => fileInputRef.current?.click()}>Загрузить файл</button> или <button style={{ color: 'var(--primary)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => importFromXlsx(selCode!, false)}>Вернуть исходный бланк</button>
              </div>
            )
          ) : (
            <HtmlEditor html={html} onChange={setHtml} fields={formFields} />
          )}
        </div>

        {/* Preview (right) */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>
            <Tip id="settings.docs.preview">Превью (тестовые данные)</Tip>
          </div>
          <iframe
            ref={previewIframeRef}
            style={{ flex: 1, minHeight: 500, border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}
            title="doc-preview"
          />
        </div>
      </div>
    </div>
  );
}

const CONTACT_KIND_LABELS: Record<string, string> = {
  phone: 'Телефон', whatsapp: 'WhatsApp', telegram: 'Telegram',
  instagram: 'Instagram', tiktok: 'TikTok', site: 'Сайт',
  '2gis': '2GIS', email: 'Email', other: 'Другое',
};
const CONTACT_KINDS = Object.keys(CONTACT_KIND_LABELS);

function BranchSection() {
  const [branch, setBranch]   = useState<Record<string, unknown>>({});
  const [hours, setHours]     = useState<{ weekday: number; is_open: boolean; open_time: string; close_time: string }[]>([]);
  const [saving, setSaving]   = useState(false);
  const [err, setErr]         = useState('');
  const [formKey, setFormKey] = useState(0);
  const [exceptions, setExceptions]   = useState<{ day: string; is_open: boolean; note: string | null }[]>([]);
  const [exDay, setExDay]             = useState('');
  const [exIsOpen, setExIsOpen]       = useState(true);
  const [exNote, setExNote]           = useState('');
  const [exSaving, setExSaving]       = useState(false);
  const [cities, setCities]           = useState<{ id: string; name: string }[]>([]);
  const [cityId, setCityId]           = useState('');
  const [contacts, setContacts]       = useState<{ id: string; kind: string; value: string; label: string | null; is_primary: boolean }[]>([]);
  const [addContactOpen, setAddContactOpen] = useState(false);
  const [cForm, setCForm]             = useState({ kind: 'phone', value: '', label: '', is_primary: false });
  const [cSaving, setCSaving]         = useState(false);

  const load = useCallback(async () => {
    const [r1, r2] = await Promise.all([
      fetch('/kviz/api/crm/branch', { credentials: 'include' }),
      fetch('/kviz/api/crm/branch/exceptions', { credentials: 'include' }),
    ]);
    const d = await r1.json();
    if (d.branch) {
      setBranch(d.branch as Record<string,unknown>);
      setCityId(String((d.branch as Record<string,unknown>).city_id ?? ''));
      // Load contacts for this branch
      const bid = String((d.branch as Record<string,unknown>).id ?? '');
      if (bid) {
        const cr = await fetch(`/kviz/api/branches/${bid}/contacts`, { credentials: 'include' });
        if (cr.ok) { const cd = await cr.json().catch(() => []); if (Array.isArray(cd)) setContacts(cd); }
      }
    }
    const rawHours: Record<string,unknown>[] = Array.isArray(d.hours) ? d.hours : [];
    setHours(Array.from({ length: 7 }, (_, i) => {
      const ex = rawHours.find(h => Number(h.weekday) === i + 1);
      return ex
        ? { weekday: i + 1, is_open: Boolean(ex.is_open), open_time: String(ex.open_time ?? '07:00'), close_time: String(ex.close_time ?? '22:00') }
        : { weekday: i + 1, is_open: true, open_time: '07:00', close_time: '22:00' };
    }));
    setFormKey(k => k + 1);
    try { const exData = await r2.json(); if (Array.isArray(exData)) setExceptions(exData as { day: string; is_open: boolean; note: string | null }[]); } catch {}
  }, []);
  useEffect(() => {
    load();
    api('GET', '/api/settings/cities').then(({ ok, data }) => { if (ok && Array.isArray(data)) setCities(data); });
  }, [load]);

  async function saveException() {
    if (!exDay || exSaving) return;
    setExSaving(true);
    const r = await fetch('/kviz/api/crm/branch/exceptions', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ day: exDay, is_open: exIsOpen, note: exNote.trim() || null }),
    });
    const d = await r.json() as { error?: string; conflict_count?: number };
    setExSaving(false);
    if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
    if (d.conflict_count) toast.info(`На этот день есть ${d.conflict_count} записей`);
    setExDay(''); setExNote(''); setExIsOpen(true);
    await load();
  }

  async function deleteException(day: string) {
    if (!await showConfirm(`Удалить особый день ${day}?`)) return;
    await fetch(`/kviz/api/crm/branch/exceptions/${day}`, { method: 'DELETE', credentials: 'include' });
    await load();
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setSaving(true); setErr('');
    const fd = new FormData(e.currentTarget);
    const branchBody: Record<string, unknown> = {};
    // nullable fields
    for (const k of ['name', 'legal_name', 'bin', 'country', 'address', 'phone', 'short_code', 'director_name', 'chief_accountant_name', 'work_hours']) {
      branchBody[k] = fd.get(k) || null;
    }
    // city: from dropdown (city_id) or text input
    if (cities.length > 0 && cityId) {
      branchBody.city_id = cityId;
      branchBody.city = cities.find(c => c.id === cityId)?.name ?? null;
    } else {
      branchBody.city = fd.get('city') as string || null;
      branchBody.city_id = null;
    }
    // NOT NULL fields — only send if non-empty
    for (const k of ['timezone', 'currency', 'language']) {
      const v = String(fd.get(k) ?? '').trim();
      if (v) branchBody[k] = v;
    }
    // Socials: 4 separate inputs → object
    const socials: Record<string, string> = {};
    for (const k of ['instagram', 'whatsapp', 'tiktok', 'telegram']) {
      const v = String(fd.get(`socials_${k}`) ?? '').trim();
      if (v) socials[k] = v;
    }
    branchBody.socials = socials;

    const { ok, data } = await api('PUT', '/kviz/api/crm/branch', { branch: branchBody, hours });
    setSaving(false);
    if (ok) { toast.success('Сохранено'); load(); }
    else setErr((data as { error?: string }).error || 'Ошибка');
  }

  function setHour(idx: number, field: string, val: unknown) {
    setHours(prev => prev.map((h, i) => i === idx ? { ...h, [field]: val } : h));
  }

  const sv = (key: string, def = '') => branch[key] !== undefined && branch[key] !== null ? String(branch[key]) : def;
  const socialsObj = (branch.socials && typeof branch.socials === 'object') ? branch.socials as Record<string, string> : {};
  const ss = (k: string) => socialsObj[k] ?? '';

  return (
    <div style={S.section}>
      <form key={formKey} onSubmit={save}>
        <div style={{ marginBottom: 20 }}>
          <div style={S.subTitle}>Карточка филиала</div>
          <div style={{ display: 'flex', gap: 16, marginTop: 10, flexWrap: 'wrap' }}>
            <div style={{ flex: 2, minWidth: 200 }}>
              <label style={S.label}>Название филиала *</label>
              <input style={S.inp} name="name" required defaultValue={sv('name')} />
            </div>
            <div style={{ flex: 2, minWidth: 200 }}>
              <label style={S.label}>Юридическое название</label>
              <input style={S.inp} name="legal_name" defaultValue={sv('legal_name')} />
            </div>
            <div style={{ flex: 1, minWidth: 140 }}>
              <label style={S.label}>БИН (12 цифр)</label>
              <input style={S.inp} name="bin" defaultValue={sv('bin')} maxLength={12} inputMode="numeric" />
            </div>
            <div style={{ flex: 1, minWidth: 80, maxWidth: 120 }}>
              <label style={S.label}>Сокращение</label>
              <input style={S.inp} name="short_code" defaultValue={sv('short_code')} maxLength={8} placeholder="Б2" />
            </div>
            <div style={{ flex: 2, minWidth: 200 }}>
              <label style={S.label}>Руководитель (ФИО для документов)</label>
              <input style={S.inp} name="director_name" defaultValue={sv('director_name')} placeholder="Иванов Иван Иванович" />
            </div>
            <div style={{ flex: 2, minWidth: 200 }}>
              <label style={S.label}>Главный бухгалтер (ФИО)</label>
              <input style={S.inp} name="chief_accountant_name" defaultValue={sv('chief_accountant_name')} placeholder="Петрова Мария Петровна" />
            </div>
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 140 }}>
              <label style={S.label}>Страна</label>
              <input style={S.inp} name="country" defaultValue={sv('country', 'Казахстан')} />
            </div>
            <div style={{ flex: 1, minWidth: 140 }}>
              <label style={S.label}>Город</label>
              {cities.length > 0 ? (
                <select style={S.inp} value={cityId} onChange={e => setCityId(e.target.value)}>
                  <option value="">— не выбран —</option>
                  {cities.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ) : (
                <input style={S.inp} name="city" defaultValue={sv('city', 'Астана')} />
              )}
            </div>
          </div>
          <div style={{ marginTop: 8 }}>
            <label style={S.label}>Адрес</label>
            <input style={S.inp} name="address" defaultValue={sv('address')} />
          </div>
          <div style={{ marginTop: 8 }}>
            <label style={S.label}>Часы работы (для договора)</label>
            <input style={S.inp} name="work_hours" defaultValue={sv('work_hours')} placeholder="ПН-СБ 08:00-22:00, ВС выходной" />
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={S.label}>Телефон</label>
              <input style={S.inp} name="phone" defaultValue={sv('phone')} inputMode="tel" />
            </div>
            <div style={{ flex: 2, minWidth: 200 }}>
              <label style={S.label}>Часовой пояс</label>
              <select style={S.inp} name="timezone" defaultValue={sv('timezone', 'Asia/Yekaterinburg')}>
                {TZ_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 120 }}>
              <label style={S.label}>Валюта</label>
              <select style={S.inp} name="currency" defaultValue={sv('currency', 'KZT')}>
                <option value="KZT">KZT — тенге</option>
                <option value="RUB">RUB — рубль</option>
                <option value="USD">USD — доллар</option>
              </select>
            </div>
            <div style={{ flex: 1, minWidth: 120 }}>
              <label style={S.label}>Язык</label>
              <select style={S.inp} name="language" defaultValue={sv('language', 'ru')}>
                <option value="ru">Русский</option>
                <option value="kk">Қазақша</option>
              </select>
            </div>
          </div>
        </div>

        <div style={{ marginBottom: 20 }}>
          <div style={S.subTitle}>Соцсети</div>
          <div style={{ display: 'flex', gap: 16, marginTop: 10, flexWrap: 'wrap' }}>
            {(['instagram','whatsapp','tiktok','telegram'] as const).map(k => (
              <div key={k} style={{ flex: 1, minWidth: 160 }}>
                <label style={S.label}>{k.charAt(0).toUpperCase() + k.slice(1)}</label>
                <input style={S.inp} name={`socials_${k}`} defaultValue={ss(k)} placeholder={k === 'whatsapp' ? '7XXXXXXXXXX' : '@username'} />
              </div>
            ))}
          </div>
        </div>

        <div style={{ marginBottom: 20 }}>
          <div style={S.subTitle}>Часы работы</div>
          <div style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
            {hours.map((h, i) => (
              <div key={h.weekday} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '8px 12px', flexWrap: 'wrap', borderBottom: i < 6 ? '1px solid var(--border)' : undefined }}>
                <span style={{ width: 110, fontSize: 13, flexShrink: 0 }}>{WEEKDAYS[i]}</span>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, flexShrink: 0 }}>
                  <input type="checkbox" checked={h.is_open} onChange={e => setHour(i, 'is_open', e.target.checked)} />
                  Открыто
                </label>
                {h.is_open && (
                  <>
                    <input type="time" style={{ ...S.inp, width: 100, marginBottom: 0 }} value={h.open_time} onChange={e => setHour(i, 'open_time', e.target.value)} />
                    <span style={{ fontSize: 13, color: 'var(--text-2)' }}>—</span>
                    <input type="time" style={{ ...S.inp, width: 100, marginBottom: 0 }} value={h.close_time} onChange={e => setHour(i, 'close_time', e.target.value)} />
                  </>
                )}
              </div>
            ))}
          </div>
        </div>

        {err && <div style={S.errBox}>{err}</div>}
        <button type="submit" style={S.saveBtn} disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
      </form>
      {/* Особые дни */}
      <div style={{ marginTop: 28, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
        <div style={S.subTitle}>Особые дни</div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10, marginBottom: 14 }}>
          <div>
            <label style={S.label}>Дата</label>
            <input type="date" style={{ ...S.inp, width: 148 }} value={exDay} onChange={e => setExDay(e.target.value)} />
          </div>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, flexShrink: 0, paddingBottom: 2 }}>
            <input type="checkbox" checked={exIsOpen} onChange={e => setExIsOpen(e.target.checked)} />
            Открыто
          </label>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label style={S.label}>Заметка</label>
            <input type="text" style={S.inp} placeholder="Например: короткий день" value={exNote} onChange={e => setExNote(e.target.value)} />
          </div>
          <button style={{ ...S.saveBtn, minWidth: 90 }} disabled={!exDay || exSaving} type="button" onClick={() => void saveException()}>
            {exSaving ? '…' : 'Добавить'}
          </button>
        </div>
        {exceptions.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Особых дней не задано</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {exceptions.map(ex => (
              <div key={ex.day} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 12px', background: 'var(--surface-2,#f8fafc)', borderRadius: 8, fontSize: 13 }}>
                <span style={{ fontWeight: 700, minWidth: 110 }}>{ex.day}</span>
                <span style={{ color: ex.is_open ? 'var(--success,#16a34a)' : 'var(--danger,#ef4444)', minWidth: 68 }}>{ex.is_open ? 'Открыто' : 'Закрыто'}</span>
                {ex.note && <span style={{ flex: 1, color: 'var(--text-2)' }}>{ex.note}</span>}
                <button style={{ ...S.iconBtn, marginLeft: 'auto' }} title="Удалить" onClick={() => void deleteException(ex.day)}>✕</button>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* Контакты филиала */}
      <div style={{ marginTop: 28, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={S.subTitle}>Контакты филиала</div>
          <button style={{ ...S.iconBtn, fontSize: 20, padding: '2px 8px' }} title="Добавить контакт" onClick={() => setAddContactOpen(o => !o)}>+</button>
        </div>
        {addContactOpen && (
          <div style={{ background: 'var(--surface-2,#f8fafc)', borderRadius: 8, padding: '12px 14px', marginBottom: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label style={{ ...S.label, fontSize: 11 }}>Тип</label>
              <select style={{ ...S.inp, width: 130 }} value={cForm.kind} onChange={e => setCForm(f => ({ ...f, kind: e.target.value }))}>
                {CONTACT_KINDS.map(k => <option key={k} value={k}>{CONTACT_KIND_LABELS[k]}</option>)}
              </select>
            </div>
            <div>
              <label style={{ ...S.label, fontSize: 11 }}>Значение *</label>
              <input style={{ ...S.inp, width: 180 }} value={cForm.value} onChange={e => setCForm(f => ({ ...f, value: e.target.value }))} placeholder={cForm.kind === 'phone' ? '7XXXXXXXXXX' : ''} />
            </div>
            <div>
              <label style={{ ...S.label, fontSize: 11 }}>Подпись</label>
              <input style={{ ...S.inp, width: 140 }} value={cForm.label} onChange={e => setCForm(f => ({ ...f, label: e.target.value }))} placeholder="Основной / Запись" />
            </div>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, flexShrink: 0, paddingBottom: 2 }}>
              <input type="checkbox" checked={cForm.is_primary} onChange={e => setCForm(f => ({ ...f, is_primary: e.target.checked }))} />
              Основной
            </label>
            <button style={{ ...S.saveBtn, minWidth: 90 }} disabled={cSaving || !cForm.value.trim()} type="button" onClick={async () => {
              const bid = String(branch.id ?? '');
              if (!bid) return;
              setCSaving(true);
              const r = await fetch(`/kviz/api/branches/${bid}/contacts`, {
                method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ kind: cForm.kind, value: cForm.value.trim(), label: cForm.label.trim() || null, is_primary: cForm.is_primary }),
              });
              setCSaving(false);
              const d = await r.json().catch(() => ({})) as { error?: string };
              if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
              toast.success('Контакт добавлен');
              setCForm({ kind: 'phone', value: '', label: '', is_primary: false });
              setAddContactOpen(false);
              await load();
            }}>{cSaving ? '…' : 'Добавить'}</button>
          </div>
        )}
        {contacts.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Контактов не добавлено</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {contacts.map(c => (
              <div key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 12px', background: 'var(--surface-2,#f8fafc)', borderRadius: 8, fontSize: 13, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, minWidth: 90, color: 'var(--primary)' }}>{CONTACT_KIND_LABELS[c.kind] ?? c.kind}</span>
                <span style={{ flex: 1 }}>{c.value}</span>
                {c.label && <span style={{ color: 'var(--text-2)' }}>{c.label}</span>}
                {c.is_primary && <span style={{ ...S.badge, background: 'var(--primary-soft)', color: 'var(--primary)' }}>Основной</span>}
                <button style={{ ...S.iconBtn, marginLeft: 'auto' }} title="Удалить" onClick={async () => {
                  if (!await showConfirm(`Удалить ${CONTACT_KIND_LABELS[c.kind] ?? c.kind}: ${c.value}?`)) return;
                  const bid = String(branch.id ?? '');
                  await fetch(`/kviz/api/branches/${bid}/contacts/${c.id}`, { method: 'DELETE', credentials: 'include' });
                  await load();
                }}>✕</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const { role, perms } = useContext(PermContext);

  const visibleGroups: GroupedNavGroup[] = useMemo(() => {
    const canSee = (s: NavSectionDef) => {
      if (role === 'admin') return true;
      if (s.permKey && !!perms[s.permKey]) return true;
      if (s.anyPermKeys && s.anyPermKeys.some(k => !!perms[k])) return true;
      return !s.permKey && !s.anyPermKeys;
    };
    return NAV_GROUPS_DEF
      .map(g => ({ id: g.id, label: g.label, items: g.sections.filter(s => canSee(s)).map(s => ({ id: s.id, label: s.label, Icon: s.Icon, tip: s.tip })) }))
      .filter(g => g.items.length > 0);
  }, [role, perms]);

  const totalSections = useMemo(() => visibleGroups.reduce((n, g) => n + g.items.length, 0), [visibleGroups]);

  const [section, setSection] = useState<Section>(() => {
    try { return (sessionStorage.getItem('crm-settings-section') as Section) || 'appearance'; } catch { return 'appearance'; }
  });
  const [mobileContent, setMobileContent] = useState(false);

  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (e.data?.type === 'sw-nav' && e.data.section) {
        const sec = e.data.section as Section;
        setSection(sec); setMobileContent(true);
        try { sessionStorage.setItem('crm-settings-section', sec); } catch {}
      }
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // Reset if current section is no longer accessible
  useEffect(() => {
    if (!visibleGroups.some(g => g.items.some(i => i.id === section))) {
      const first = (visibleGroups[0]?.items[0]?.id as Section) ?? 'appearance';
      setSection(first);
      setMobileContent(false);
      try { sessionStorage.setItem('crm-settings-section', first); } catch {}
    }
  }, [section, visibleGroups]);

  function nav(s: Section) {
    setSection(s);
    setMobileContent(true);
    try { sessionStorage.setItem('crm-settings-section', s); } catch {}
  }

  const activeLabel = ALL_SECTIONS.find(s => s.id === section)?.label ?? '';

  return (
    <div className="settings-wrap" style={{ display: 'flex', height: '100vh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)' }}>
      <div className={`settings-sidebar${mobileContent ? ' settings-sidebar--hidden' : ''}`} style={S.sidebar}>
        <div style={S.sidebarTitle}>Настройки</div>
        <GroupedNav
          groups={visibleGroups}
          activeId={section}
          onSelect={id => nav(id as Section)}
          storageKey="sw-settings-groups"
          synonyms={SYNONYMS}
          flat={totalSections <= 6}
        />
      </div>
      <div className={`settings-content${!mobileContent ? ' settings-content--hidden' : ''}`} style={S.content}>
        <div style={S.contentHeader}>
          <button className="settings-back-btn" style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 14, fontWeight: 600, padding: '0 12px 0 0', fontFamily: 'inherit' }}
            onClick={() => setMobileContent(false)}>← Назад</button>
          {activeLabel}
        </div>
        {section === 'appearance' && <AppearanceSection />}
        {section === 'sounds'     && <SoundsSection />}
        {section === 'summary'    && <SummaryPrefsSection />}
        {section === 'staff'      && <StaffPage />}
        {section === 'org'        && <OrgStructurePage />}
        {section === 'departments' && <OrgStructurePage />}
        {section === 'devices'    && <DevicesSection />}
        {section === 'device-labels' && <LabelsAllSection />}
        {section === 'abonements' && <PlansSection kind="abonement" />}
        {section === 'services'   && <PlansSection kind="service" />}
        {section === 'products'   && <ProductsSection />}
        {section === 'suppliers'  && <SuppliersSection />}
        {section === 'warehouses' && <WarehousesSection />}
        {section === 'promos'     && <PromoCodesSection />}
        {section === 'payments'   && <PaymentMethodsSection />}
        {section === 'sources'    && <AdSourcesSection />}
        {section === 'classes'    && <ClassesSection />}
        {section === 'branch'     && <BranchSection />}
        {section === 'branches'   && <BranchesSection />}
        {section === 'cities'     && <CitiesSection />}
        {section === 'service'    && <ServiceSection />}
        {section === 'finance'    && <FinanceSection />}
        {section === 'funnels'      && <FunnelsSection />}
        {section === 'lead-fields'  && <CustomFieldDefsSection />}
        {section === 'lead-tags'    && <LeadTagsSection />}
        {(section === 'client-tags' || section === 'labels') && <LabelsAllSection />}
        {section === 'lost-reasons'  && <LostReasonsSection />}
        {section === 'expense-items' && <ExpenseItemsSection />}
        {section === 'fb-users'   && <FbUsersSection />}
        {section === 'scriptolog' && <ScriptologSection />}
        {section === 'control'          && <ControlSettingsSection />}
        {section === 'control-lines'    && <ControlLinesSection />}
        {section === 'control-schedule' && <ControlScheduleSection />}
        {section === 'control-devices'  && <TrustedDevicesSection />}
        {section === 'pbx'              && <PbxSection />}
        {section === 'tv'               && <TvSection />}
        {section === 'kassa-passwords'  && <KassaPasswordsSection />}
        {section === 'kassa-cards'      && <KassaCardsSection />}
        {section === 'kassa-bonus'      && <BonusSection />}
        {section === 'automation'       && <AutomationSettings />}
        {section === 'fb-sync'          && <FbSyncSettings />}
        {section === 'bp-tools'         && <BpToolsSection />}
        {section === 'aggregator'       && <AggregatorSection />}
        {section === 'vault'            && <VaultSection />}
        {section === 'announcement'     && <AnnouncementSection />}
        {section === 'security'         && <SecuritySection />}
        {section === 'docs'             && <DocumentsSection />}
        {section === 'important'        && <ImportantSection />}
        {section === 'sounds-policy'    && <SoundsPolicySection />}
        {section === 'monitoring'       && <MonitorSection />}
        {section === 'holidays'         && <HolidaysSection />}
        {section === 'achievements'     && <AchievementsSection />}
      </div>
    </div>
  );
}

// ── BonusSection ─────────────────────────────────────────────────────────────

interface BonusSettings {
  is_enabled: boolean; dry_run: boolean; pay_max_percent: number;
  accrue_when: string; shortage_mode: string; return_min_days: number | null;
}

interface BonusRule {
  id: string; name: string; is_enabled: boolean; sort: number;
  mode: string; value: number; scope: string; categories: string[];
  auto_new_plans: boolean; min_total: number | null; max_accrual: number | null;
  with_admin_discount: boolean; with_promo_code: boolean; with_promo_plan: boolean;
  bonus_partial: string; bonus_full: boolean; expires_days: number | null;
  valid_from: string | null; valid_to: string | null;
}

const ACCRUE_WHEN_OPTS = [
  { v: 'sale',       l: 'Сразу при продаже' },
  { v: 'by_payment', l: 'По мере оплаты' },
  { v: 'full_paid',  l: 'После полной оплаты' },
];
const SHORTAGE_OPTS = [
  { v: 'forgive', l: 'Забрать сколько есть' },
  { v: 'deduct',  l: 'Удержать разницу из возврата' },
];

function BonusSection() {
  const canEdit = usePerm('kassa.bonus_rules', 'edit');
  const [settings, setSettings] = useState<BonusSettings>({ is_enabled: false, dry_run: false, pay_max_percent: 50, accrue_when: 'sale', shortage_mode: 'forgive', return_min_days: null });
  const [rules, setRules] = useState<BonusRule[]>([]);
  const [saving, setSaving] = useState(false);
  const [editRule, setEditRule] = useState<Partial<BonusRule> | null>(null);

  const load = useCallback(async () => {
    const [sr, rr] = await Promise.all([api('GET', '/kviz/api/crm/bonus-settings'), api('GET', '/kviz/api/crm/bonus-rules')]);
    if (sr.ok) setSettings(sr.data as BonusSettings);
    if (rr.ok && Array.isArray(rr.data)) setRules(rr.data as BonusRule[]);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function saveSettings() {
    setSaving(true);
    const r = await api('PUT', '/kviz/api/crm/bonus-settings', settings);
    setSaving(false);
    if (r.ok) toast.success('Настройки сохранены');
    else toast.error(r.data?.error ?? 'Ошибка');
  }

  async function saveRule(data: Partial<BonusRule>) {
    if (data.id) {
      const r = await api('PATCH', `/kviz/api/crm/bonus-rules/${data.id}`, data);
      if (!r.ok) { toast.error(r.data?.error ?? 'Ошибка'); return; }
    } else {
      const r = await api('POST', '/kviz/api/crm/bonus-rules', data);
      if (!r.ok) { toast.error(r.data?.error ?? 'Ошибка'); return; }
    }
    setEditRule(null);
    load();
    toast.success('Правило сохранено');
  }

  async function deleteRule(id: string) {
    if (!await showConfirm({ title: 'Удалить правило?', confirmText: 'Удалить' })) return;
    const r = await api('DELETE', `/kviz/api/crm/bonus-rules/${id}`);
    if (r.ok) { load(); toast.success('Удалено'); }
    else toast.error(r.data?.error ?? 'Ошибка');
  }

  async function toggleRule(rule: BonusRule) {
    await api('PATCH', `/kviz/api/crm/bonus-rules/${rule.id}`, { is_enabled: !rule.is_enabled });
    load();
  }

  function ch(patch: Partial<BonusSettings>) { setSettings(s => ({ ...s, ...patch })); }

  return (
    <div style={{ maxWidth: 680 }}>
      <Tip id="settings-bonus-info">Настройки кешбэка: включить, указать максимальную долю оплаты бонусами и создать правила начисления.</Tip>

      <div style={{ background: 'var(--card-glass)', border: '1px solid var(--card-edge)', borderRadius: 'var(--r-card)', padding: 20, marginBottom: 20 }}>
        <div style={{ display: 'flex', gap: 20, alignItems: 'center', marginBottom: 16 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 15, fontWeight: 600, cursor: canEdit ? 'pointer' : 'default' }}>
            <input type="checkbox" checked={settings.is_enabled} disabled={!canEdit} onChange={e => ch({ is_enabled: e.target.checked })} />
            Кешбэк включён
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, color: 'var(--text-2)', cursor: canEdit ? 'pointer' : 'default' }}>
            <input type="checkbox" checked={settings.dry_run} disabled={!canEdit} onChange={e => ch({ dry_run: e.target.checked })} />
            Только показывать (не начислять)
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Макс. доля оплаты бонусами, %</span>
            <input style={S.input} type="number" min={0} max={100} value={settings.pay_max_percent} disabled={!canEdit}
              onChange={e => ch({ pay_max_percent: Number(e.target.value) })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Мин. дней до возврата (не блокирует)</span>
            <input style={S.input} type="number" min={0} value={settings.return_min_days ?? ''} disabled={!canEdit}
              onChange={e => ch({ return_min_days: e.target.value ? Number(e.target.value) : null })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Начислять при предоплате / рассрочке</span>
            <select style={S.select} value={settings.accrue_when} disabled={!canEdit}
              onChange={e => ch({ accrue_when: e.target.value })}>
              {ACCRUE_WHEN_OPTS.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Если бонусы потрачены при возврате</span>
            <select style={S.select} value={settings.shortage_mode} disabled={!canEdit}
              onChange={e => ch({ shortage_mode: e.target.value })}>
              {SHORTAGE_OPTS.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
            </select>
          </label>
        </div>
        {canEdit && <button style={{ ...S.btn, ...S.btnPrimary }} onClick={saveSettings} disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить'}</button>}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div>
          <strong style={{ fontSize: 15 }}>Правила начисления</strong>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>На одну позицию действует одно правило — первое подходящее сверху.</div>
        </div>
        {canEdit && <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 13 }} onClick={() => setEditRule({})}>+ Правило</button>}
      </div>

      {rules.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Правил нет — добавьте первое.</div>}
      {rules.map(rule => (
        <div key={rule.id} style={{ background: 'var(--card-glass)', border: '1px solid var(--card-edge)', borderRadius: 'var(--r-card)', padding: '10px 14px', marginBottom: 8, display: 'flex', gap: 10, alignItems: 'center' }}>
          <input type="checkbox" checked={rule.is_enabled} disabled={!canEdit} onChange={() => toggleRule(rule)} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{rule.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
              {rule.mode === 'percent' ? `${rule.value}%` : `${rule.value} ₸`}
              {' · '}{rule.scope === 'all' ? 'на всё' : rule.scope === 'categories' ? rule.categories.join(', ') : 'конкретные позиции'}
              {rule.expires_days != null ? ` · ${rule.expires_days} дн.` : ' · бессрочно'}
              {!rule.is_enabled && <span style={{ color: 'var(--danger)', marginLeft: 6 }}>выключено</span>}
            </div>
          </div>
          {canEdit && <>
            <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setEditRule(rule)}>Изменить</button>
            <button style={{ ...S.btn, background: 'var(--danger-soft)', color: 'var(--danger)', border: 'none', fontSize: 12 }} onClick={() => deleteRule(rule.id)}>Удалить</button>
          </>}
        </div>
      ))}

      {editRule !== null && (
        <BonusRuleDialog
          rule={editRule}
          onClose={() => setEditRule(null)}
          onSave={saveRule}
        />
      )}
    </div>
  );
}

function BonusRuleDialog({ rule, onClose, onSave }: { rule: Partial<BonusRule>; onClose: () => void; onSave: (d: Partial<BonusRule>) => void }) {
  const [form, setForm] = useState<Partial<BonusRule>>({
    name: '', mode: 'percent', value: 5, scope: 'all', categories: [], auto_new_plans: false,
    min_total: null, max_accrual: null, with_admin_discount: false, with_promo_code: false, with_promo_plan: false,
    bonus_partial: 'none', bonus_full: false, expires_days: 30, valid_from: null, valid_to: null, is_enabled: true,
    ...rule,
  });
  function ch(patch: Partial<BonusRule>) { setForm(f => ({ ...f, ...patch })); }

  return (
    <div style={S.overlay} onClick={onClose}>
      <div style={{ ...S.modal, maxWidth: 540, maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 16 }}>{rule.id ? 'Изменить правило' : 'Новое правило'}</div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, marginBottom: 10 }}>
          <span style={{ color: 'var(--text-2)' }}>Название</span>
          <input style={S.input} value={form.name ?? ''} onChange={e => ch({ name: e.target.value })} />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Тип</span>
            <select style={S.select} value={form.mode ?? 'percent'} onChange={e => ch({ mode: e.target.value })}>
              <option value="percent">Процент</option>
              <option value="fixed">Фиксированная сумма</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>{form.mode === 'fixed' ? 'Сумма ₸' : 'Процент %'}</span>
            <input style={S.input} type="number" min={0} value={form.value ?? 0} onChange={e => ch({ value: Number(e.target.value) })} />
          </label>
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, marginBottom: 10 }}>
          <span style={{ color: 'var(--text-2)' }}>Область</span>
          <select style={S.select} value={form.scope ?? 'all'} onChange={e => ch({ scope: e.target.value })}>
            <option value="all">Все позиции</option>
            <option value="categories">Категории</option>
            <option value="items">Конкретные позиции</option>
          </select>
        </label>
        {form.scope === 'categories' && (
          <div style={{ marginBottom: 10, fontSize: 13 }}>
            <div style={{ color: 'var(--text-2)', marginBottom: 4 }}>Категории</div>
            {(['abonement','service','product'] as const).map(cat => (
              <label key={cat} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={(form.categories ?? []).includes(cat)}
                  onChange={e => ch({ categories: e.target.checked ? [...(form.categories ?? []), cat] : (form.categories ?? []).filter(c => c !== cat) })} />
                {cat === 'abonement' ? 'Абонементы' : cat === 'service' ? 'Услуги' : 'Товары'}
              </label>
            ))}
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Мин. сумма покупки ₸</span>
            <input style={S.input} type="number" min={0} value={form.min_total ?? ''} onChange={e => ch({ min_total: e.target.value ? Number(e.target.value) : null })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Макс. начисление ₸</span>
            <input style={S.input} type="number" min={0} value={form.max_accrual ?? ''} onChange={e => ch({ max_accrual: e.target.value ? Number(e.target.value) : null })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span style={{ color: 'var(--text-2)' }}>Срок действия, дней (пусто = бессрочно)</span>
            <input style={S.input} type="number" min={1} value={form.expires_days ?? ''} onChange={e => ch({ expires_days: e.target.value ? Number(e.target.value) : null })} />
          </label>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10, fontSize: 13 }}>
          {([
            ['with_admin_discount', 'Начислять при скидке администратора'],
            ['with_promo_code',     'Начислять при промокоде'],
            ['with_promo_plan',     'Начислять на акционные абонементы'],
            ['bonus_full',         'Начислять при оплате полностью бонусами'],
          ] as [keyof BonusRule, string][]).map(([k, l]) => (
            <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
              <input type="checkbox" checked={!!(form as any)[k]} onChange={e => ch({ [k]: e.target.checked } as any)} />
              {l}
            </label>
          ))}
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, marginBottom: 10 }}>
          <span style={{ color: 'var(--text-2)' }}>Частичная оплата бонусами</span>
          <select style={S.select} value={form.bonus_partial ?? 'none'} onChange={e => ch({ bonus_partial: e.target.value })}>
            <option value="none">Не начислять</option>
            <option value="money">Только на оплаченную деньгами часть</option>
            <option value="all">На всю сумму</option>
          </select>
        </label>
        <div style={S.mBtns}>
          <button style={S.cancelBtn} onClick={onClose}>Отмена</button>
          <button style={{ ...S.btn, ...S.btnPrimary }} onClick={() => onSave(form)}>Сохранить</button>
        </div>
      </div>
    </div>
  );
}

// ── Holidays Section ─────────────────────────────────────────────────────────

interface HolidayEntry { code: string; name: string; text: string; date: string; yearly: boolean; enabled: boolean }

function HolidaysSection() {
  const [hols, setHols] = useState<HolidayEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    api('GET', '/kviz/api/settings/holidays').then(r => {
      if (r.ok) { setHols(r.data as HolidayEntry[]); setLoaded(true); }
    });
  }, []);

  function update(idx: number, patch: Partial<HolidayEntry>) {
    setHols(prev => prev.map((h, i) => i === idx ? { ...h, ...patch } : h));
  }

  async function save() {
    setSaving(true);
    const r = await api('PUT', '/kviz/api/settings/holidays', hols);
    setSaving(false);
    if (r.ok) toast.success('Сохранено'); else toast.error((r.data as { error?: string }).error || 'Ошибка');
  }

  if (!loaded) return <div style={{ padding: 24, color: 'var(--text-2)', fontSize: 14 }}>Загрузка…</div>;

  const yearly = hols.filter(h => h.yearly);
  const oneTime = hols.filter(h => !h.yearly);

  function HolRow({ h, idx }: { h: HolidayEntry; idx: number }) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={h.enabled} onChange={e => update(idx, { enabled: e.target.checked })} style={{ flexShrink: 0 }} />
          <Tip id="settings.holiday.name">
            <input value={h.name} onChange={e => update(idx, { name: e.target.value })}
              style={{ ...S.inp, flex: 1, fontWeight: 600 }} placeholder="Название праздника" />
          </Tip>
          <Tip id="settings.holiday.date">
            <input value={h.date} onChange={e => update(idx, { date: e.target.value })}
              style={{ ...S.inp, width: h.yearly ? 70 : 110 }} placeholder={h.yearly ? 'ДД-ММ' : 'ГГГГ-ММ-ДД'} />
          </Tip>
        </div>
        <Tip id="settings.holiday.text">
          <input value={h.text} onChange={e => update(idx, { text: e.target.value })}
            style={{ ...S.inp, width: '100%' }} placeholder="Текст поздравления" />
        </Tip>
      </div>
    );
  }

  return (
    <div style={{ padding: 24, maxWidth: 640 }}>
      <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--text)', marginBottom: 8 }}>Праздники</div>
      <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 20 }}>
        Автоматические посты в ленте. Каждый год — повторяются автоматически. Разовые (Ораза айт, Құрбан айт) вводятся вручную, дата уточняется ежегодно.
      </p>

      <div style={{ ...S.subTitle, marginBottom: 8, marginTop: 4 }}>Ежегодные</div>
      <div style={{ marginBottom: 16 }}>
        {yearly.map(h => <HolRow key={h.code} h={h} idx={hols.indexOf(h)} />)}
      </div>

      <div style={{ ...S.subTitle, marginBottom: 8, marginTop: 4 }}>Разовые (айты и другие)</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>Формат даты: ГГГГ-ММ-ДД, например 2027-03-09. Даты айтов уточняйте ежегодно.</span>
      </div>
      <div style={{ marginBottom: 24 }}>
        {oneTime.map(h => <HolRow key={h.code} h={h} idx={hols.indexOf(h)} />)}
        <button onClick={() => setHols(prev => [...prev, { code: `custom_${Date.now()}`, name: '', text: '', date: '', yearly: false, enabled: true }])}
          style={{ marginTop: 8, fontSize: 13, color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 0', fontFamily: 'inherit' }}>
          + Добавить
        </button>
      </div>

      <button onClick={save} disabled={saving} style={{ ...S.btn, ...S.btnPrimary, opacity: saving ? 0.7 : 1 }}>
        {saving ? 'Сохранение…' : 'Сохранить'}
      </button>
    </div>
  );
}

// ── Departments Section ───────────────────────────────────────────────────────

interface DeptInfo {
  code: string; name: string; short_name: string | null; report_column: string | null;
  perm_blocks: string[] | null; head_user_id: string | null; sort: number; is_archived: boolean;
  employee_count: number; head_name: string | null;
}

function DepartmentsSection() {
  const { role, perms } = useContext(PermContext);
  const isAdmin = role === 'admin';
  const canEdit = isAdmin || perms['settings.departments']?.level === 'edit';
  const [depts, setDepts] = useState<DeptInfo[]>([]);
  const [positions, setPositions] = useState<Array<{ id: string; name: string }>>([]);
  const [grid, setGrid] = useState<Record<string, string[]>>({}); // position_id -> dept_codes[]
  const [staff, setStaff] = useState<Array<{ id: string; display_name: string; full_name: string | null }>>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<DeptInfo>>({});
  const [err, setErr] = useState('');
  const [gridSaving, setGridSaving] = useState(false);

  const load = useCallback(async () => {
    const r = await api('GET', '/api/departments');
    if (r.ok) setDepts(r.data as DeptInfo[]);
    if (isAdmin) {
      const rp = await api('GET', '/api/positions');
      if (rp.ok) setPositions((rp.data as Array<{ id: string; name: string; is_archived: boolean }>).filter(p => !p.is_archived));
      const rg = await api('GET', '/api/departments/grid');
      if (rg.ok) {
        const m: Record<string, string[]> = {};
        for (const row of rg.data as Array<{ position_id: string; dept_codes: string[] }>) m[row.position_id] = row.dept_codes;
        setGrid(m);
      }
    }
    const rs = await api('GET', '/api/staff');
    if (rs.ok) setStaff((rs.data as Array<{ id: string; display_name: string; full_name: string | null }>));
  }, [isAdmin]);

  useEffect(() => { load(); }, [load]);

  function startEdit(dept: DeptInfo) {
    setEditing(dept.code);
    setEditForm({ name: dept.name, short_name: dept.short_name ?? '', report_column: dept.report_column ?? '', head_user_id: dept.head_user_id ?? '', perm_blocks: dept.perm_blocks ?? [], is_archived: dept.is_archived });
    setErr('');
  }

  async function saveDept() {
    if (!editing) return;
    setErr('');
    const body: Record<string, unknown> = {};
    if (editForm.name !== undefined) body.name = editForm.name;
    if (editForm.short_name !== undefined) body.short_name = editForm.short_name;
    if (editForm.report_column !== undefined) body.report_column = editForm.report_column || null;
    if (editForm.head_user_id !== undefined) body.head_user_id = editForm.head_user_id || null;
    const r = await api('PATCH', `/api/departments/${editing}`, body);
    if (!r.ok) { setErr(r.data.error || 'Ошибка'); return; }
    setEditing(null);
    load();
  }

  function toggleGrid(posId: string, deptCode: string, checked: boolean) {
    setGrid(prev => {
      const cur = prev[posId] ?? [];
      return { ...prev, [posId]: checked ? [...cur, deptCode] : cur.filter(c => c !== deptCode) };
    });
  }

  async function saveGrid() {
    setGridSaving(true);
    const rows = positions.map(p => ({ position_id: p.id, dept_codes: grid[p.id] ?? [] }));
    const r = await api('PUT', '/api/departments/grid', { rows });
    setGridSaving(false);
    if (!r.ok) { toast.error(r.data.error || 'Ошибка сохранения'); return; }
    toast.success('Сетка сохранена');
  }

  const activeDepts = depts.filter(d => !d.is_archived);

  return (
    <div style={{ padding: '20px 24px', maxWidth: 900 }}>
      <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20, marginTop: 0 }}>Отделы</h2>

      {/* Department cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(220px,1fr))', gap: 12, marginBottom: 32 }}>
        {activeDepts.map(d => (
          <div key={d.code} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface)' }}>
            {editing === d.code ? (
              <>
                <div style={{ marginBottom: 8 }}>
                  <label style={S.label}>Название</label>
                  <input style={S.input} value={editForm.name ?? ''} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))} />
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={S.label}>Короткое</label>
                  <input style={S.input} value={editForm.short_name ?? ''} onChange={e => setEditForm(f => ({ ...f, short_name: e.target.value }))} />
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={S.label}>Руководитель</label>
                  <select style={S.select} value={editForm.head_user_id ?? ''} onChange={e => setEditForm(f => ({ ...f, head_user_id: e.target.value }))}>
                    <option value="">— не задан —</option>
                    {staff.map(s => <option key={s.id} value={s.id}>{s.full_name || s.display_name}</option>)}
                  </select>
                </div>
                {err && <div style={S.err}>{err}</div>}
                <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                  <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 12 }} onClick={saveDept}>Сохранить</button>
                  <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 12 }} onClick={() => setEditing(null)}>Отмена</button>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>{d.name}</div>
                {d.short_name && <div style={{ fontSize: 11, color: 'var(--text-2)', marginBottom: 2 }}>{d.short_name}</div>}
                <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 6 }}>{d.employee_count} сотр.{d.head_name ? ` · ${d.head_name}` : ''}</div>
                {canEdit && <button style={{ ...S.btn, ...S.btnSecondary, fontSize: 11 }} onClick={() => startEdit(d)}>Изменить</button>}
              </>
            )}
          </div>
        ))}
      </div>

      {/* Position↔Dept grid (admin only) */}
      {isAdmin && positions.length > 0 && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h3 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Должность → Отдел</h3>
            <button style={{ ...S.btn, ...S.btnPrimary, fontSize: 12 }} disabled={gridSaving} onClick={saveGrid}>
              {gridSaving ? 'Сохраняю…' : 'Сохранить сетку'}
            </button>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 400 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '6px 10px', borderBottom: '2px solid var(--border)', whiteSpace: 'nowrap' }}>Должность</th>
                  {activeDepts.map(d => (
                    <th key={d.code} style={{ padding: '6px 8px', borderBottom: '2px solid var(--border)', textAlign: 'center', whiteSpace: 'nowrap', fontSize: 11 }}>
                      {d.short_name || d.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {positions.map((p, i) => (
                  <tr key={p.id} style={{ background: i % 2 === 0 ? 'var(--surface)' : 'var(--surface-2)' }}>
                    <td style={{ padding: '5px 10px', whiteSpace: 'nowrap' }}>{p.name}</td>
                    {activeDepts.map(d => (
                      <td key={d.code} style={{ textAlign: 'center', padding: '5px 8px' }}>
                        <input type="checkbox"
                          checked={(grid[p.id] ?? []).includes(d.code)}
                          onChange={e => toggleGrid(p.id, d.code, e.target.checked)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ── BP Tools Section ──────────────────────────────────────────────────────────

function BpToolsSection() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveFound, setArchiveFound] = useState<number | null>(null);

  async function runBackfill() {
    if (!await showConfirm('Создать Z-карточки для старых закрытий? Существующие не будут дублироваться.')) return;
    setBusy(true); setResult(null);
    try {
      const r = await fetch('/kviz/api/bp/z-report/backfill', { method: 'POST', credentials: 'include' });
      const d = await r.json();
      if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
      setResult(`Создано: ${d.created ?? 0}, пропущено: ${d.skipped ?? 0}`);
      toast.success('Готово');
    } catch { toast.error('Ошибка сети'); }
    finally { setBusy(false); }
  }

  async function checkArchive() {
    setArchiveBusy(true); setArchiveFound(null);
    try {
      const r = await fetch('/kviz/api/crm/leads/backfill-archived-clients', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ execute: false }) });
      const d = await r.json();
      if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
      setArchiveFound(d.found ?? 0);
    } catch { toast.error('Ошибка сети'); }
    finally { setArchiveBusy(false); }
  }

  async function runArchive() {
    if (archiveFound === 0) return;
    if (!await showConfirm(`Архивировать ${archiveFound} заявок архивных клиентов? Операция необратима.`)) return;
    setArchiveBusy(true);
    try {
      const r = await fetch('/kviz/api/crm/leads/backfill-archived-clients', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ execute: true }) });
      const d = await r.json();
      if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
      setArchiveFound(null);
      toast.success(`Архивировано: ${d.archived ?? 0} заявок`);
    } catch { toast.error('Ошибка сети'); }
    finally { setArchiveBusy(false); }
  }

  return (
    <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 32 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Восстановление Z-карточек</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 16 }}>
          Создаёт карточки Z-отчётов для закрытий кассы, у которых их нет. Только для старых закрытий, до автоматического создания. Повторный запуск дублей не создаёт.
        </div>
        <button disabled={busy} onClick={runBackfill}
          style={{ padding: '9px 18px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: busy ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: busy ? 0.7 : 1 }}>
          {busy ? 'Загрузка…' : 'Создать Z-карточки для старых закрытий'}
        </button>
        {result && <div style={{ marginTop: 12, fontSize: 13, color: 'var(--success)', fontWeight: 600 }}>{result}</div>}
      </div>

      <div>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Архивировать заявки архивных клиентов</div>
        <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 16 }}>
          Архивирует активные заявки клиентов, которые уже в архиве. Для разовой очистки накопившихся заявок — новые заявки архивируются автоматически при архивировании клиента.
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button disabled={archiveBusy} onClick={checkArchive}
            style={{ padding: '9px 18px', background: 'var(--surface)', color: 'var(--text)', border: '1.5px solid var(--border)', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: archiveBusy ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: archiveBusy ? 0.7 : 1 }}>
            {archiveBusy ? 'Проверка…' : 'Проверить'}
          </button>
          {archiveFound !== null && (
            <>
              <span style={{ fontSize: 13, color: archiveFound > 0 ? 'var(--warning, #d97706)' : 'var(--success)' }}>
                {archiveFound > 0 ? `Найдено: ${archiveFound} заявок` : 'Всё в порядке'}
              </span>
              {archiveFound > 0 && (
                <button disabled={archiveBusy} onClick={runArchive}
                  style={{ padding: '9px 18px', background: '#dc2626', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: archiveBusy ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: archiveBusy ? 0.7 : 1 }}>
                  {archiveBusy ? 'Архивирование…' : `Архивировать ${archiveFound}`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Achievements Section ───────────────────────────────────────────────────────

interface AchievementDef { id: string; code: string; name: string; description: string | null; emoji: string; color: string | null; sort: number; is_active: boolean }

function AchievementsSection() {
  const [rows, setRows] = useState<AchievementDef[]>([]);
  const [edit, setEdit] = useState<AchievementDef | 'new' | null>(null);
  const [err, setErr] = useState('');

  async function load() {
    const r = await fetch('/kviz/api/achievements', { credentials: 'include' });
    const d = await r.json();
    if (Array.isArray(d)) setRows(d.sort((a: AchievementDef, b: AchievementDef) => a.sort - b.sort));
  }
  useEffect(() => { load(); }, []);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setErr('');
    const fd = new FormData(e.currentTarget);
    const body = {
      code: (fd.get('code') as string || '').trim(),
      name: (fd.get('name') as string || '').trim(),
      description: (fd.get('description') as string || '').trim() || null,
      emoji: (fd.get('emoji') as string || '').trim() || '🏆',
      color: (fd.get('color') as string) || null,
      sort: Number(fd.get('sort') || 0),
      is_active: fd.get('is_active') === 'on',
    };
    if (!body.name) { setErr('Введите название'); return; }
    const isNew = edit === 'new';
    const { ok, data } = await api(isNew ? 'POST' : 'PATCH',
      isNew ? '/kviz/api/achievements' : `/kviz/api/achievements/${(edit as AchievementDef).id}`, body);
    if (!ok) { setErr((data as { error?: string }).error || 'Ошибка'); return; }
    setEdit(null); load();
  }

  async function toggle(row: AchievementDef) {
    await api('PATCH', `/kviz/api/achievements/${row.id}`, { is_active: !row.is_active });
    load();
  }

  const cur = edit === 'new' ? { code: '', name: '', description: '', emoji: '🏆', color: '', sort: rows.length * 10, is_active: true } : edit;

  return (
    <div style={S.section}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={S.title}>Достижения</div>
        <button style={S.addBtn} onClick={() => setEdit('new')}>+ Добавить</button>
      </div>
      {err && <div style={S.errBox}>{err}</div>}
      {cur && (
        <form onSubmit={save} style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 10, padding: 14, marginBottom: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
            <div>
              <label style={S.label}>Эмодзи</label>
              <input name="emoji" defaultValue={cur.emoji} style={{ ...S.inp, width: 70 }} maxLength={4} />
            </div>
            <div>
              <label style={S.label}>Код (уникальный)</label>
              <input name="code" defaultValue={cur.code} style={S.inp} maxLength={40} required />
            </div>
            <div style={{ gridColumn: '1/-1' }}>
              <label style={S.label}>Название</label>
              <input name="name" defaultValue={cur.name} style={S.inp} maxLength={80} required />
            </div>
            <div style={{ gridColumn: '1/-1' }}>
              <label style={S.label}>Описание</label>
              <input name="description" defaultValue={cur.description || ''} style={S.inp} maxLength={200} />
            </div>
            <div>
              <label style={S.label}>Порядок</label>
              <input name="sort" type="number" defaultValue={cur.sort} style={{ ...S.inp, width: 80 }} />
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                <input name="is_active" type="checkbox" defaultChecked={cur.is_active} /> Активно
              </label>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" style={S.saveBtn}>Сохранить</button>
            <button type="button" style={S.cancelBtn} onClick={() => { setEdit(null); setErr(''); }}>Отмена</button>
          </div>
        </form>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {rows.map(row => (
          <div key={row.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 8, border: '1px solid var(--border)' }}>
            <span style={{ fontSize: 22, flexShrink: 0 }}>{row.emoji}</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{row.name}</div>
              {row.description && <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{row.description}</div>}
            </div>
            <span style={{ fontSize: 11, color: row.is_active ? 'var(--success)' : 'var(--text-3)' }}>{row.is_active ? 'Активно' : 'Выкл'}</span>
            <button style={{ ...S.iconBtn }} onClick={() => setEdit(row)} title="Изменить">✎</button>
            <button style={{ ...S.iconBtn }} onClick={() => toggle(row)} title={row.is_active ? 'Выключить' : 'Включить'}>{row.is_active ? '⏸' : '▶'}</button>
          </div>
        ))}
        {rows.length === 0 && <div style={{ color: 'var(--text-3)', fontSize: 14 }}>Нет достижений</div>}
      </div>
    </div>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  sidebar:       { width: 240, flexShrink: 0, background: 'var(--surface)', borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', overflowY: 'auto' },
  sidebarTitle:  { padding: '16px 16px 8px', fontSize: 11, fontWeight: 700, color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.06em' },
  navItem:       { display: 'flex', alignItems: 'center', width: '100%', background: 'none', border: 'none', padding: '10px 16px', fontSize: 13, fontWeight: 500, color: 'var(--text)', cursor: 'pointer', textAlign: 'left' as const, fontFamily: 'inherit', borderRadius: 0 },
  navActive:     { background: 'var(--primary-soft)', color: 'var(--primary)', fontWeight: 700 },
  content:       { flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column' },
  contentHeader: { padding: '12px 20px', background: 'var(--surface)', borderBottom: '1px solid var(--border)', fontSize: 16, fontWeight: 700, flexShrink: 0, position: 'sticky' as const, top: 0, zIndex: 1 },
  section:       { padding: '16px 20px 40px', flexGrow: 1 },
  subheader:     { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  subTitle:      { fontSize: 14, fontWeight: 700, color: 'var(--text)' },
  list:          { background: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden', marginBottom: 8 },
  row:           { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: '1px solid var(--border)', gap: 8 },
  rowActions:    { display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' as const },
  meta:          { display: 'block', fontSize: 12, color: 'var(--text-2)', marginTop: 2 },
  badge:         { display: 'inline-block', marginLeft: 6, padding: '1px 6px', fontSize: 11, borderRadius: 6, background: 'var(--danger-soft)', color: 'var(--danger)' },
  empty:         { padding: '12px 14px', color: 'var(--text-3)', fontSize: 13 },
  addBtn:        { padding: '6px 14px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' },
  editBtn:       { padding: '4px 10px', background: 'none', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' },
  delBtn:        { padding: '4px 10px', background: 'none', border: '1px solid var(--danger)', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--danger)' },
  iconBtn:       { background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--text-2)', padding: '2px 6px' },
  overlay:       { position: 'fixed', inset: 0, background: 'var(--overlay)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200 },
  modal:         { background: 'var(--surface)', borderRadius: 16, padding: 24, width: 'min(480px,96vw)', maxHeight: '90vh', overflow: 'auto' },
  label:         { display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4 },
  inp:           { width: '100%', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const, background: 'var(--input-bg)', color: 'var(--text)' },
  mBtns:         { display: 'flex', gap: 8, marginTop: 20, justifyContent: 'flex-end' },
  cancelBtn:     { padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 8, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' },
  saveBtn:       { padding: '8px 18px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' },
  csvBtn:        { padding: '8px 14px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' },
  errBox:        { background: 'var(--danger-soft)', color: 'var(--danger)', padding: '8px 12px', borderRadius: 8, fontSize: 13, marginBottom: 12 },
  subNavBtn:     { padding: '6px 14px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)', fontWeight: 500 },
  subNavActive:  { background: 'var(--primary)', color: 'var(--on-primary)', borderColor: 'var(--primary)' },
  // shared with DepartmentsSection and other inline-styled sections
  input:         { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const },
  select:        { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, fontFamily: 'inherit', background: 'var(--surface)', outline: 'none', boxSizing: 'border-box' as const },
  btn:           { padding: '7px 14px', border: 'none', borderRadius: 7, fontWeight: 600, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 },
  btnPrimary:    { background: 'var(--primary)', color: 'var(--surface)' },
  btnSecondary:  { background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)' },
  err:           { fontSize: 12, color: 'var(--danger)', marginTop: 5 },
};
