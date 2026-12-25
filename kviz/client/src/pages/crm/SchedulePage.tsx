import { useState, useEffect, useCallback, useContext, useRef, useMemo } from 'react';
import { useOpenEntity } from '../../lib/useOpenEntity';
import { CalendarPlus, SlidersHorizontal } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import * as ContextMenu from '@radix-ui/react-context-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import { PermContext, usePerm, useCan } from '../../lib/permContext';
import { toast } from '../../lib/toast';
import { showConfirm } from '../../lib/confirm';
import { itemLabel } from '../../utils/planItemLabel';
import { planMatchesSlot, formatPlanRestriction } from '../../lib/planRestriction';
import { ClientPopup } from './ClientsPage';
import { useCachedApi } from '../../lib/useCachedApi';
import { useLive } from '../../lib/live';
import { BirthdayBalloons } from '../../components/BirthdayBalloons';
import { Tip } from '../../components/Tip';
import { copyDocLink } from '../../components/DocLinkChip';

// ── Types ─────────────────────────────────────────────────────────────────────

interface AdSource { id: string; name: string; requires_referrer: boolean; is_active: boolean }
interface DeviceInfo { id: string; number: string; status: string; session_minutes: number | null; blocked_at?: string | null; labels?: Array<{id: string; color: string; name: string; emoji?: string | null}>; snoozed_labels?: Array<{id: string; name: string; color: string; until: string}> }
interface VirtualDevice { id: string; number: string }
interface DayBlock {
  type_code: string; name: string; short_name?: string | null; grid_step_minutes: number;
  devices: DeviceInfo[];
  virtual_devices?: VirtualDevice[];
}
interface BookingLabel { id: number; name: string; color: string; sort: number; short_name?: string | null }
interface AutoLabelData { code: string; name: string; short_name: string; color: string; sort: number; emoji: string | null; card_style: string | null; description?: string | null; appear_text?: string | null; disappear_text?: string | null; params?: Record<string,unknown> | null }
interface ClientTagData { id: string; name: string; short_name: string | null; color: string; card_style: string | null; only_dietitian: boolean | null; emoji?: string | null; description?: string | null; appear_text?: string | null; disappear_text?: string | null }
interface BookingData {
  id: string; group_id: string; booking_date: string;
  starts_at: string; ends_at: string;
  device_id: string; device_type_code: string;
  client_id: string; kind: string;
  client_plan_id: string | null; client_plan_item_id: string | null;
  plan_id: string | null; phase: string | null; status: string;
  session_burned: boolean; note: string | null; trainer: string | null;
  cancel_reason: string | null;
  client: { full_name: string; phone: string | null } | null;
  plan_name: string | null;
  valid_until: string | null; extra_until: string | null;
  sessions_left: number | null; sessions_total: number | null;
  session_no: number | null;
  stage_key: string | null; stage_name: string | null;
  stage_bg: string | null; stage_sat: string | null;
  stage_rule_desc: string | null;
  labels: BookingLabel[];
  auto_labels: AutoLabelData[];
  tags: ClientTagData[];
  booking_tag_ids: string[];
  moves_count?: number;
  is_main_plan?: boolean;
  plan_paused_by_main?: boolean;
  plan_allowed_weekdays?: number[] | null;
  plan_time_from?: string | null;
  plan_time_to?: string | null;
}
interface NearbyBooking {
  id: string; booking_date: string; starts_at: string;
  device_type_code: string; status: string;
  client: { full_name: string; phone: string | null } | null;
}
interface DayData {
  date: string; day_start: string; day_end: string; now: string;
  blocks: DayBlock[]; bookings: BookingData[]; is_open?: boolean;
  special_day?: { is_open: boolean; note: string | null } | null;
  branch?: { id: string; short_code: string | null; name: string | null; city: string | null; is_active: boolean } | null;
}
interface DayNote { id: string; text: string; author: string; author_user_id: string; created_at: string; edited: boolean; can_edit: boolean }
interface ClientOption {
  id: string; plan_id: string; status: string;
  valid_until: string | null; extra_until: string | null;
  allowed_weekdays?: number[] | null; time_from?: string | null; time_to?: string | null;
  crm_plans: { id: string; name: string } | null;
  items: { id: string; device_type_code: string | null; device_type_codes?: string[] | null; phase: string; sessions_left: number | null; sessions_total: number | null; is_unlimited?: boolean; daily_limit?: number | null; booked_ahead: number }[];
}
type ClientOptionsResp = { plans: ClientOption[]; free_services: { id: string; name: string }[]; main_plan_id?: string | null };

// ── Helpers ───────────────────────────────────────────────────────────────────

function todayISO():    string { return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10); }
function tomorrowISO(): string { return new Date(Date.now() + 5 * 3600_000 + 86400_000).toISOString().slice(0, 10); }
function pad2(n: number): string { return String(n).padStart(2, '0'); }
function minsToStr(m: number): string { return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); }
function strToMins(s: string): number { const [h, m] = s.split(':').map(Number); return h * 60 + m; }
function getSlots(start: string, end: string, step: number): string[] {
  const s = strToMins(start), e = strToMins(end);
  const r: string[] = [];
  for (let t = s; t + step <= e; t += step) r.push(minsToStr(t));
  return r;
}
function bookingSlotTime(startsAt: string): string {
  const d = new Date(new Date(startsAt).getTime() + 5 * 3600_000);
  return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}
function bookingTimeMins(isoStr: string): number {
  const d = new Date(new Date(isoStr).getTime() + 5 * 3600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
function bookingDurationMins(b: BookingData): number {
  return Math.round((new Date(b.ends_at).getTime() - new Date(b.starts_at).getTime()) / 60_000);
}
function nowLineOffset(dayStart: string): number | null {
  const d = new Date(Date.now() + 5 * 3600_000);
  const nowMins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const startMins = strToMins(dayStart);
  if (nowMins < startMins) return null;
  return (nowMins - startMins) * PX_PER_MIN;
}
function textOnHex(hex: string | null): string {
  if (!hex) return 'var(--text)';
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255) > 0.4 ? '#1a202c' : '#ffffff';
}
function labelParamsText(params: Record<string,unknown> | null | undefined): string {
  if (!params) return '';
  return Object.entries(params).map(([k, v]) => `${k}: ${v}`).join(', ');
}

function LabelTooltip({ emoji, name, description, appear_text, disappear_text, params, isAuto, children }: {
  emoji: string | null; name: string; description?: string | null;
  appear_text?: string | null; disappear_text?: string | null; params?: Record<string,unknown> | null;
  isAuto?: boolean; children: React.ReactNode;
}) {
  const extra = labelParamsText(params);
  return (
    <Tooltip.Provider delayDuration={1000}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild><span style={{ cursor: 'default', fontSize: 'inherit', lineHeight: 1 }}>{children}</span></Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={4} style={{
            background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
            padding: '8px 12px', boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
            width: 300, maxWidth: '90vw', zIndex: 9999, color: 'var(--text)', fontSize: 13,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              {emoji && <span style={{ fontSize: 28, lineHeight: 1 }}>{emoji}</span>}
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{name}</div>
                {isAuto !== undefined && (
                  <span style={{
                    display: 'inline-block', fontSize: 11, padding: '1px 6px', borderRadius: 10,
                    background: isAuto ? 'var(--accent-soft)' : 'var(--surface-2)',
                    color: isAuto ? 'var(--accent, #263CD9)' : 'var(--text-2)',
                    marginTop: 2,
                  }}>{isAuto ? 'Автоматическая' : 'Ручная'}</span>
                )}
              </div>
            </div>
            {description && <p style={{ margin: '4px 0', color: 'var(--text-2)', fontSize: 12, lineHeight: 1.4 }}>{description}</p>}
            {appear_text && <p style={{ margin: '4px 0', fontSize: 12 }}><b>Появляется:</b> {appear_text}</p>}
            {disappear_text && <p style={{ margin: '4px 0', fontSize: 12 }}><b>Исчезает:</b> {disappear_text}</p>}
            {extra && <p style={{ margin: '4px 0', fontSize: 11, color: 'var(--text-3)' }}>{extra}</p>}
            <Tooltip.Arrow style={{ fill: 'var(--border)' }} />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

function fmtWeekday(iso: string): string {
  const d = new Date(iso + 'T12:00:00+05:00');
  const days = ['воскресенье','понедельник','вторник','среда','четверг','пятница','суббота'];
  const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  return days[d.getDay()] + ', ' + d.getDate() + ' ' + months[d.getMonth()];
}
async function apiJ(method: string, url: string, body?: unknown) {
  const o: RequestInit = { method, credentials: 'include' };
  if (body) { o.headers = { 'Content-Type': 'application/json' }; o.body = JSON.stringify(body); }
  const r = await fetch(url, o);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, data: d };
}

const STATUS_ICON: Record<string, string> = {
  booked: '?', confirmed: '✓', attended: '✓✓', no_show: '×', late_cancel: '×', cancelled: '×',
};
const STATUS_LABEL: Record<string, string> = {
  booked: 'Записан', confirmed: 'Подтверждено', attended: 'Пришёл',
  no_show: 'Не пришёл', late_cancel: 'Поздняя отмена', cancelled: 'Отменена',
};
const STATUS_RU: Record<string, string> = { active: 'активен', not_activated: 'не активирован' };

// ── Layout constants ──────────────────────────────────────────────────────────

const PX_PER_MIN = 2.47; // 1.9 × 1.3 per task 120
const TIME_W = 44;
const DEV_W  = 96;
const WIDE_DEV_W = Math.max(220, Math.round(DEV_W * 1.4)); // 220px min per ТЗ 120.3
const HDR_H  = 26;
const BLK_H  = 32;

// ── BookingCard ───────────────────────────────────────────────────────────────

function fmtDateDMY(iso: string | null): string | null {
  if (!iso) return null;
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

function BookingCard({ b, showTime, isWide, showPlan, onStatusChange, trialColor }: {
  b: BookingData; showTime?: boolean; isWide?: boolean; showPlan?: boolean;
  onStatusChange?: () => void; trialColor?: string | null;
}) {
  // Name color by status
  const nameColor = b.status === 'attended'
    ? 'var(--status-ok-text)'
    : ['no_show','cancelled','late_cancel'].includes(b.status)
    ? 'var(--status-bad-text)'
    : 'var(--text)';

  // Color from server-computed stage (never from status)
  const cardBg    = b.stage_bg  ?? 'var(--surface)';
  const leftStripe = b.stage_sat ?? null;

  const name2 = (b.client?.full_name ?? '—').trim().split(/\s+/).slice(0, 2).join(' ');
  const autoLabels = b.auto_labels || [];
  const tagLabels  = b.tags || [];
  const hasBirthday = autoLabels.some(a => a.code === 'birthday');
  const autoWithEmoji = autoLabels.filter(a => a.emoji);
  const tagWithEmoji  = tagLabels.filter(t => t.emoji);

  // Plan row content
  const planNT = (b.session_no != null && b.sessions_total != null && b.sessions_total > 0)
    ? `${b.session_no}/${b.sessions_total}` : null;

  // Stage tooltip content (shown when hovering stripe or card background)
  const hasStage = !!(b.stage_key && b.stage_name);
  const stageTooltip = hasStage ? (() => {
    const n = b.session_no, T = b.sessions_total;
    const sesLine = (n != null && T != null && T > 0)
      ? `Сеанс ${n} из ${T}, после него останется ${T - n}`
      : null;
    const dateParts: string[] = [];
    if (b.valid_until) dateParts.push(`срок до ${fmtDateDMY(b.valid_until)}`);
    if (b.extra_until) dateParts.push(`доп. срок до ${fmtDateDMY(b.extra_until)}`);
    return { sesLine, dateLine: dateParts.join(', ') || null };
  })() : null;

  // Emoji grid: fixed-size cells, no wrap, overflow +N
  const MAX_EMOJI   = 6;
  const cellSize    = isWide ? 22 : 20;
  const emojiFont   = isWide ? 18 : 16;
  const autoVisible = autoWithEmoji.slice(0, MAX_EMOJI);
  const autoHidden  = autoWithEmoji.length > MAX_EMOJI ? autoWithEmoji.slice(MAX_EMOJI) : [];
  const tagVisible  = tagWithEmoji.slice(0, MAX_EMOJI);
  const tagHidden   = tagWithEmoji.length > MAX_EMOJI ? tagWithEmoji.slice(MAX_EMOJI) : [];
  const hasAuto = autoWithEmoji.length > 0;
  const hasTags = tagWithEmoji.length > 0;

  // Grid rows: 4 equal rows; short cards (<64px) merge rows 3+4
  const cardHeight = bookingDurationMins(b) * PX_PER_MIN;
  const isShort = cardHeight < 64;

  const cellSty: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    width: cellSize, height: cellSize, fontSize: emojiFont, lineHeight: 1, flexShrink: 0,
  };
  const emojiRowSty: React.CSSProperties = {
    display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden',
  };
  const rowSty: React.CSSProperties = {
    display: 'flex', alignItems: 'center', overflow: 'hidden', minHeight: 0,
  };

  function EmojiRow({ items, hidden, isAuto }: { items: (AutoLabelData | ClientTagData)[]; hidden: (AutoLabelData | ClientTagData)[]; isAuto: boolean }) {
    return (
      <div style={emojiRowSty}>
        {(items as (AutoLabelData & ClientTagData)[]).map((a, i) => (
          <LabelTooltip key={i} emoji={a.emoji ?? null} name={a.name} description={a.description} appear_text={a.appear_text} disappear_text={a.disappear_text} params={(a as AutoLabelData).params} isAuto={isAuto}>
            <span style={cellSty}>{a.emoji}</span>
          </LabelTooltip>
        ))}
        {hidden.length > 0 && (
          <LabelTooltip emoji={null} name={(hidden as (AutoLabelData & ClientTagData)[]).map(a => (a.emoji ?? '') + ' ' + a.name).join(', ')} isAuto={isAuto}>
            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: cellSize, height: cellSize, fontSize: 10, color: 'var(--text-2)', flexShrink: 0 }}>+{hidden.length}</span>
          </LabelTooltip>
        )}
      </div>
    );
  }

  const isTrial = !!trialColor && b.kind === 'free' && !!(b.plan_name?.toLowerCase().includes('проб'));
  const cardEl = (
    <div className="booking-card" style={{
      '--card-bg': cardBg, '--card-sat': leftStripe ?? 'transparent',
      background: 'color-mix(in srgb, var(--card-bg) 85%, transparent)',
      backdropFilter: 'blur(6px)',
      borderRadius: 9, border: isTrial ? `2px solid ${trialColor}` : '1px solid var(--glass-border)',
      boxShadow: 'var(--sh-1)', height: '100%', boxSizing: 'border-box' as const,
      overflow: 'hidden', cursor: 'pointer', position: 'relative',
    } as React.CSSProperties}>
      {hasBirthday && <BirthdayBalloons seed={b.client_id ?? b.id} bg={typeof cardBg === 'string' && cardBg.startsWith('#') ? cardBg : '#02BDB6'} />}
      {/* Left stripe */}
      {leftStripe && (
        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: leftStripe, borderRadius: '9px 0 0 9px', zIndex: 1 }} />
      )}
      {/* Grid content */}
      <div style={{
        display: 'grid',
        gridTemplateRows: isShort ? 'repeat(3, 1fr)' : 'repeat(4, 1fr)',
        height: '100%', boxSizing: 'border-box',
        padding: `3px 5px 3px ${leftStripe ? 9 : 5}px`,
        overflow: 'hidden', position: 'relative', zIndex: 1,
      }}>
        {/* Row 1: Name (uppercase, color by status) */}
        <div style={{ ...rowSty, fontWeight: 700, fontSize: isWide ? 16 : 14, color: nameColor, textTransform: 'uppercase' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
            {name2}
          </span>
          {showTime && <span style={{ fontWeight: 400, opacity: 0.7, textTransform: 'none', flexShrink: 0, marginLeft: 3 }}>{bookingSlotTime(b.starts_at)}</span>}
        </div>
        {/* Row 2: Plan name left + n/T right */}
        <div style={{ ...rowSty, fontSize: 12, color: 'var(--text-2)', gap: 2, minWidth: 0 }}>
          {showPlan && b.plan_name && (
            <>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {b.plan_name}{b.is_main_plan ? ' осн.' : ''}
              </span>
              {planNT && <span style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{planNT}</span>}
            </>
          )}
        </div>
        {/* Row 3: auto-labels (or merged auto+tag on short card) */}
        {isShort ? (
          <div style={rowSty}>
            {hasAuto && <EmojiRow items={autoVisible} hidden={autoHidden} isAuto={true} />}
            {hasTags && <div style={{ marginLeft: hasAuto ? 4 : 0, ...emojiRowSty }}><EmojiRow items={tagVisible} hidden={tagHidden} isAuto={false} /></div>}
          </div>
        ) : (
          <div style={rowSty}>
            {hasAuto && <EmojiRow items={autoVisible} hidden={autoHidden} isAuto={true} />}
          </div>
        )}
        {/* Row 4: manual tags (tall cards only) */}
        {!isShort && (
          <div style={rowSty}>
            {hasTags && <EmojiRow items={tagVisible} hidden={tagHidden} isAuto={false} />}
          </div>
        )}
      </div>
    </div>
  );

  if (!stageTooltip) return cardEl;

  return (
    <Tooltip.Provider delayDuration={1000}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{cardEl}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content sideOffset={6} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 12, zIndex: 9999, maxWidth: 260, boxShadow: '0 4px 16px rgba(0,0,0,.12)', fontFamily: "'Manrope',system-ui,sans-serif" }}>
            {/* Stage name with color dot */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 700, marginBottom: 3 }}>
              <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: b.stage_sat ?? b.stage_bg ?? '#ccc', flexShrink: 0 }} />
              {b.stage_name}
            </div>
            {stageTooltip.sesLine && <div style={{ color: 'var(--text)', marginBottom: 3 }}>{stageTooltip.sesLine}</div>}
            {b.plan_name && (
              <div style={{ color: 'var(--text-2)', marginBottom: 3 }}>
                {b.plan_name}{stageTooltip.dateLine ? ` · ${stageTooltip.dateLine}` : ''}
              </div>
            )}
            {b.stage_rule_desc && (
              <div style={{ color: 'var(--text-3)', borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 4 }}>
                Почему этот цвет: {b.stage_rule_desc}
              </div>
            )}
            <Tooltip.Arrow style={{ fill: 'var(--border)' }} />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

// ── BookingFormPanel ──────────────────────────────────────────────────────────

function BookingFormPanel({
  ctx, date, dayData, displayName, onClose, onDone,
}: {
  ctx: { type_code: string; slot?: string; device_id?: string; freeTime?: boolean; isVirtualDevice?: boolean };
  date: string; dayData: DayData; displayName: string;
  onClose: () => void; onDone: () => void;
}) {
  const [mode, setMode]           = useState<'plan' | 'free'>('plan');
  const [clientQ, setClientQ]     = useState('');
  const [clients, setClients]     = useState<{ id: string; full_name: string; phone: string | null }[]>([]);
  const [selClient, setSelClient] = useState<{ id: string; full_name: string } | null>(null);
  const [options, setOptions]     = useState<ClientOptionsResp | null>(null);
  const [planId, setPlanId]       = useState('');
  const [serviceId, setServiceId] = useState('');
  const [slot, setSlot]           = useState(ctx.slot ?? '');
  const [deviceTypeCode, setDeviceTypeCode] = useState(ctx.type_code);
  const [device, setDevice]       = useState(ctx.device_id ?? '');
  const [finDeviceTypeCode, setFinDeviceTypeCode] = useState('');
  const [note, setNote]           = useState('');
  const [trainer, setTrainer]     = useState(displayName);
  const [users, setUsers]         = useState<{ display_name: string }[]>([]);
  const [withFin, setWithFin]     = useState(true);
  const [suggestions, setSuggestions] = useState<{ date: string; time: string }[]>([]);
  const [saving, setSaving]       = useState(false);
  const [mainConfirm, setMainConfirm] = useState<null | { main: { id: string; name: string; sessions_left: number | null; valid_until: string | null; future_bookings: number }; chosen: { id: string; name: string } }>(null);
  const qRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const block = dayData.blocks.find(b => b.type_code === ctx.type_code)!;
  const slots = block ? getSlots(dayData.day_start, dayData.day_end, block.grid_step_minutes) : [];
  const freeTime = !!ctx.freeTime;

  useEffect(() => { fetch('/kviz/api/crm/users', { credentials: 'include' }).then(r => r.json()).then(setUsers).catch(() => {}); }, []);

  useEffect(() => {
    if (!selClient) { setOptions(null); setPlanId(''); return; }
    apiJ('GET', `/kviz/api/crm/schedule/client-options?client_id=${selClient.id}`)
      .then(({ ok, data }) => { if (ok) setOptions(data as ClientOptionsResp); });
  }, [selClient]);

  useEffect(() => {
    if (!options) return;
    const matchingForType = options.plans.filter(p =>
      p.items.some(it =>
        it.device_type_code === ctx.type_code ||
        (Array.isArray(it.device_type_codes) && it.device_type_codes.includes(ctx.type_code))
      )
    );
    // Prefer main plan if it matches, else auto-select if only one candidate
    const mainId = options.main_plan_id;
    const mainMatch = mainId ? matchingForType.find(p => p.plan_id === mainId || p.id === mainId) : null;
    if (mainMatch) setPlanId(mainMatch.id);
    else if (matchingForType.length === 1) setPlanId(matchingForType[0].id);
  }, [options]);

  function searchClients(q: string) {
    if (qRef.current) clearTimeout(qRef.current);
    if (!q.trim()) { setClients([]); return; }
    qRef.current = setTimeout(async () => {
      const { ok, data } = await apiJ('GET', `/kviz/api/crm/clients?search=${encodeURIComponent(q)}&limit=8`);
      if (ok) setClients((data as { items: typeof clients }).items ?? []);
    }, 300);
  }

  const dtNameMap = Object.fromEntries(dayData.blocks.map(b => [b.type_code, b.name]));
  const selPlan = options?.plans.find(p => p.id === planId);
  const matchItem = selPlan?.items.find(it =>
    it.device_type_code === deviceTypeCode ||
    (Array.isArray(it.device_type_codes) && it.device_type_codes.includes(deviceTypeCode)));
  const isCrossPool = !!matchItem && Array.isArray(matchItem.device_type_codes) && matchItem.device_type_codes.length > 0;
  const poolTypes = isCrossPool ? (matchItem?.device_type_codes ?? []) as string[] : [];
  const finishingItem = selPlan?.items.find(it => it.phase === 'finishing' && ((it.sessions_left ?? 0) > 0 || it.is_unlimited));
  const hasFinishing = !!finishingItem;
  const hasFinishingPool = hasFinishing && Array.isArray(finishingItem?.device_type_codes) && (finishingItem?.device_type_codes?.length ?? 0) > 0;
  const finPoolTypes = hasFinishingPool ? (finishingItem!.device_type_codes as string[]) : [];
  const matchingPlans = (options?.plans ?? []).filter(p =>
    p.items.some(it =>
      it.device_type_code === ctx.type_code ||
      (Array.isArray(it.device_type_codes) && it.device_type_codes.includes(ctx.type_code))
    )
  );

  // All device options for selector (real + virtual for this block type)
  const realDevices = (dayData.blocks.find(b => b.type_code === deviceTypeCode)?.devices ?? []).filter(d => d.status === 'working');
  const virtDevices = (dayData.blocks.find(b => b.type_code === ctx.type_code)?.virtual_devices ?? []);

  async function submit() {
    if (!selClient) { toast.error('Выберите клиента'); return; }
    if (!slot) { toast.error('Выберите время'); return; }
    if (mode === 'plan' && !planId) { toast.error('Выберите абонемент'); return; }
    if (mode === 'free' && !serviceId) { toast.error('Выберите услугу'); return; }

    // Validate free-time bounds
    if (freeTime) {
      const slotMins = strToMins(slot);
      const dayStartMins = strToMins(dayData.day_start);
      const dayEndMins = strToMins(dayData.day_end);
      const step = block?.grid_step_minutes ?? 40;
      if (slotMins < dayStartMins || slotMins + step > dayEndMins) {
        toast.error('Время вне рабочих часов');
        return;
      }
    }

    setSaving(true);
    const payload: Record<string, unknown> = {
      client_id: selClient.id,
      kind: mode,
      device_type_code: deviceTypeCode,
      date,
      time: slot,
      with_finishing: withFin,
      note: note || null,
      trainer: trainer || null,
    };
    if (device) payload.device_id = device;
    if (matchItem) payload.client_plan_item_id = matchItem.id;
    if (finDeviceTypeCode) payload.finishing_device_type_code = finDeviceTypeCode;
    if (mode === 'plan') { payload.client_plan_id = planId; }
    else { payload.plan_id = serviceId; }
    const { ok, data } = await apiJ('POST', '/kviz/api/crm/schedule/bookings', payload);
    setSaving(false);
    if (ok) { toast.success('Запись создана'); onDone(); }
    else if (!ok && (data as { code?: string }).code === 'NEED_MAIN_CONFIRM') {
      setMainConfirm(data as typeof mainConfirm);
    } else {
      const errMsg = (data as { error: string }).error;
      if (ctx.isVirtualDevice && errMsg?.includes('NO_FINISHING_SLOT')) {
        toast.error('Все реальные аппараты завершающей заняты — поставьте галочку "Без завершающей" и запишите завершающую отдельно (можно на доп. колонку)');
      } else if (errMsg?.includes('DEVICE_BLOCKED')) {
        toast.error('Аппарат закрыт: не сделано обслуживание. Выберите другой аппарат');
      } else {
        toast.error(errMsg);
      }
      if ((data as { needs_suggest?: boolean }).needs_suggest) {
        const sq = await apiJ('GET', `/kviz/api/crm/schedule/suggest?client_plan_id=${planId}&type=${ctx.type_code}&date=${date}&time=${slot}`);
        if (sq.ok) setSuggestions(sq.data as typeof suggestions);
      }
    }
  }

  async function submitWithMakeMain() {
    if (!selClient || !slot) return;
    setMainConfirm(null);
    setSaving(true);
    const payload: Record<string, unknown> = {
      client_id: selClient.id, kind: mode, device_type_code: deviceTypeCode,
      date, time: slot, with_finishing: withFin, note: note || null, trainer: trainer || null, make_main: true,
    };
    if (device) payload.device_id = device;
    if (matchItem) payload.client_plan_item_id = matchItem.id;
    if (finDeviceTypeCode) payload.finishing_device_type_code = finDeviceTypeCode;
    if (mode === 'plan') payload.client_plan_id = planId;
    else payload.plan_id = serviceId;
    const { ok, data } = await apiJ('POST', '/kviz/api/crm/schedule/bookings', payload);
    setSaving(false);
    if (ok) { toast.success('Запись создана'); onDone(); }
    else toast.error((data as { error: string }).error);
  }

  return (
  <>
    <div style={SS.panelOverlay} onClick={onClose}>
      <div className="sched-panel" style={SS.panel} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
            {freeTime ? '📅+ Запись · ' : 'Новая запись · '}{block?.name}
          </h3>
          <button style={SS.iconBtn} onClick={onClose}>✕</button>
        </div>

        {/* Client search */}
        <label style={SS.lbl}>Клиент</label>
        {selClient
          ? <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
              <span style={{ flex: 1, fontSize: 13 }}>{selClient.full_name}</span>
              <button style={SS.smallBtn} onClick={() => { setSelClient(null); setOptions(null); setPlanId(''); }}>Сменить</button>
            </div>
          : <div style={{ marginBottom: 10 }}>
              <input style={SS.inp} placeholder="Поиск по имени или телефону…" value={clientQ}
                onChange={e => { setClientQ(e.target.value); searchClients(e.target.value); }} />
              {clients.length > 0 && (
                <div style={SS.dropdown}>
                  {clients.map(c => (
                    <div key={c.id} style={SS.dropItem} onClick={() => { setSelClient(c); setClientQ(''); setClients([]); }}>
                      {c.full_name} {c.phone ? <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{c.phone}</span> : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
        }

        {/* Mode toggle */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          <button style={{ ...SS.tabBtn, ...(mode === 'plan' ? SS.tabBtnActive : {}) }} onClick={() => setMode('plan')}>По абонементу</button>
          <button style={{ ...SS.tabBtn, ...(mode === 'free' ? SS.tabBtnActive : {}) }} onClick={() => setMode('free')}>Бесплатно</button>
        </div>

        {/* Plan selection */}
        {mode === 'plan' && options && (
          <>
            {matchingPlans.length === 0
              ? <div style={SS.warn}>Нет абонемента с этим аппаратом. <a href="#" onClick={(e) => { e.preventDefault(); window.location.href = '/kviz/crm/cashier'; }}>Открыть Кассу</a></div>
              : <div style={{ marginBottom: 8, maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {matchingPlans.map(p => {
                    const pItem = p.items.find(it =>
                      it.device_type_code === ctx.type_code ||
                      (Array.isArray(it.device_type_codes) && it.device_type_codes.includes(ctx.type_code)));
                    const sessInfo = pItem
                      ? (pItem.is_unlimited ? '∞' : `${pItem.sessions_left ?? '?'} из ${pItem.sessions_total ?? '?'}`)
                      : '';
                    const reason = planMatchesSlot(p, date, slot);
                    const isSel  = planId === p.id;
                    return (
                      <div key={p.id} onClick={() => { if (!reason) setPlanId(p.id); }}
                        style={{ padding: '6px 10px', cursor: reason ? 'not-allowed' : 'pointer', borderBottom: '1px solid var(--border)',
                          background: isSel ? 'var(--primary-soft)' : 'transparent',
                          opacity: reason ? 0.5 : 1 }}>
                        <div style={{ fontSize: 13, fontWeight: isSel ? 600 : 400 }}>
                          {p.crm_plans?.name} · {STATUS_RU[p.status] ?? p.status} · {sessInfo}
                        </div>
                        {reason && <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{reason}</div>}
                      </div>
                    );
                  })}
                </div>
            }
            {slot && matchingPlans.length > 0 && matchingPlans.every(p => !!planMatchesSlot(p, date, slot)) && (
              <div style={SS.warn}>На это время у клиента нет подходящего абонемента</div>
            )}
            {hasFinishing && (
              <label style={SS.checkLabel}>
                <input type="checkbox" checked={withFin} onChange={e => setWithFin(e.target.checked)} />
                + завершающая (аппарат подберётся сам)
              </label>
            )}
          </>
        )}
        {mode === 'free' && options && (
          <select style={SS.inp} value={serviceId} onChange={e => setServiceId(e.target.value)}>
            <option value="">— выберите услугу —</option>
            {options.free_services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}

        {/* Time */}
        <label style={SS.lbl}>Время</label>
        {freeTime
          ? <input type="time" step={60} style={SS.inp} value={slot} onChange={e => setSlot(e.target.value)} />
          : <select style={SS.inp} value={slot} onChange={e => setSlot(e.target.value)}>
              <option value="">— время —</option>
              {slots.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
        }

        {/* Вид аппарата (Cross pool) */}
        {mode === 'plan' && isCrossPool && (
          <>
            <label style={SS.lbl}>Вид аппарата</label>
            <select style={SS.inp} value={deviceTypeCode} onChange={e => { setDeviceTypeCode(e.target.value); setDevice(''); }}>
              {poolTypes.map(tc => (
                <option key={tc} value={tc}>{dtNameMap[tc] ?? tc}</option>
              ))}
            </select>
          </>
        )}
        {/* Аппарат */}
        <label style={SS.lbl}>Аппарат (необязательно)</label>
        <select style={SS.inp} value={device} onChange={e => setDevice(e.target.value)}>
          <option value="">Автоматически</option>
          {realDevices.map(d => (
            <option key={d.id} value={d.id}>{dtNameMap[deviceTypeCode] ?? deviceTypeCode} {d.number}</option>
          ))}
          {virtDevices.map(d => (
            <option key={d.id} value={d.id}>Доп. {d.number} (сверх)</option>
          ))}
        </select>
        {/* Аппарат завершающей фазы */}
        {mode === 'plan' && hasFinishingPool && (
          <>
            <label style={SS.lbl}>Аппарат завершающей фазы</label>
            <select style={SS.inp} value={finDeviceTypeCode} onChange={e => setFinDeviceTypeCode(e.target.value)}>
              <option value="">Автоматически</option>
              {finPoolTypes.map(tc => (
                <option key={tc} value={tc}>{dtNameMap[tc] ?? tc}</option>
              ))}
            </select>
          </>
        )}

        {/* Trainer + Note */}
        <label style={SS.lbl}>Тренер</label>
        <select style={SS.inp} value={trainer} onChange={e => setTrainer(e.target.value)}>
          {users.map(u => <option key={u.display_name} value={u.display_name}>{u.display_name}</option>)}
        </select>
        <label style={SS.lbl}>Заметка</label>
        <input style={SS.inp} value={note} onChange={e => setNote(e.target.value)} placeholder="Необязательно" />

        {/* Suggestions */}
        {suggestions.length > 0 && (
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Ближайшие свободные слоты:</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {suggestions.map(s => (
                <button key={s.date+s.time} style={SS.smallBtn} onClick={() => { setSlot(s.time); setSuggestions([]); }}>
                  {s.date !== date ? s.date + ' ' : ''}{s.time}
                </button>
              ))}
            </div>
          </div>
        )}

        <button style={{ ...SS.submitBtn, opacity: saving ? 0.6 : 1 }} disabled={saving} onClick={submit}>
          {saving ? 'Создаём…' : 'Записать'}
        </button>
      </div>
    </div>

    {/* NEED_MAIN_CONFIRM modal */}
    {mainConfirm && (
      <div style={SS.overlay} onClick={() => setMainConfirm(null)}>
        <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 20, maxWidth: 440, width: '100%', boxShadow: '0 20px 60px rgba(0,0,0,.2)' }} onClick={e => e.stopPropagation()}>
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>Сменить основной абонемент?</div>
          <div style={{ fontSize: 13, marginBottom: 6 }}>
            Текущий основной: <strong>{mainConfirm.main.name}</strong>
            {mainConfirm.main.sessions_left !== null && ` · ${mainConfirm.main.sessions_left} сеансов`}
            {mainConfirm.main.valid_until && ` · до ${fmtDate(mainConfirm.main.valid_until)}`}
            {mainConfirm.main.future_bookings > 0 && ` · ${mainConfirm.main.future_bookings} буд. записей`}
          </div>
          <div style={{ fontSize: 13, marginBottom: 14, color: 'var(--text-2)' }}>
            Запись по: <strong>{mainConfirm.chosen.name}</strong>. Сделать его основным?
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={{ ...SS.submitBtn, flex: 1 }} onClick={submitWithMakeMain}>Сменить и записать</button>
            <button style={{ ...SS.smallBtn }} onClick={async () => { setMainConfirm(null); if (!selClient || !slot) return; setSaving(true); const p2: Record<string,unknown> = { client_id: selClient.id, kind: mode, device_type_code: deviceTypeCode, date, time: slot, with_finishing: withFin, note: note || null, trainer: trainer || null, make_main: false }; if (device) p2.device_id = device; if (matchItem) p2.client_plan_item_id = matchItem.id; if (mode === 'plan') p2.client_plan_id = planId; else p2.plan_id = serviceId; const { ok, data: d2 } = await apiJ('POST', '/kviz/api/crm/schedule/bookings', p2); setSaving(false); if (ok) { toast.success('Запись создана'); onDone(); } else toast.error((d2 as {error:string}).error); }}>Записать без смены</button>
          </div>
        </div>
      </div>
    )}
  </>
  );
}

// ── NoShowOutcome ─────────────────────────────────────────────────────────────

function NoShowOutcome({ bookingId, clientName, startsAt, onClose, onDone, movesCount, canReschedule }: {
  bookingId: string;
  clientName: string;
  startsAt: string;
  onClose: () => void;
  onDone: () => void;
  movesCount?: number;
  canReschedule?: boolean;
}) {
  const [moveDate, setMoveDate] = useState(todayISO());
  const [moveTime, setMoveTime] = useState('');
  const [reason, setReason]     = useState('');
  const [comment, setComment]   = useState('');
  const [busy, setBusy]         = useState('');
  const [reasons, setReasons]   = useState<string[]>(['Болезнь','Командировка/отъезд','Не успевает по времени','Передумал(а)','Не дозвонились','Другое']);

  useEffect(() => {
    apiJ('GET', '/kviz/api/crm/settings/classes').then(({ ok, data }) => {
      if (ok) {
        const r = (data as Record<string,unknown>)['schedule.reschedule_reasons'];
        if (Array.isArray(r) && r.length) setReasons(r as string[]);
      }
    });
  }, []);

  const timeStr = new Date(startsAt).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
  const isFutureDate = moveDate > tomorrowISO();
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  const blockedByMoves = (movesCount ?? 0) >= 1 && !canReschedule;

  async function doNoShow() {
    setBusy('no_show');
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${bookingId}/status`, { status: 'no_show', only_this: false });
    setBusy('');
    if (ok) { toast.success('Неявка зафиксирована'); onDone(); } else toast.error((data as { error: string }).error);
  }

  async function doMove() {
    if (!moveDate || !moveTime) { toast.error('Укажите дату и время'); return; }
    setBusy('move');
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${bookingId}/move`, { date: moveDate, time: moveTime });
    setBusy('');
    if (ok) { toast.success('Запись перенесена'); onDone(); } else toast.error((data as { error: string }).error);
  }

  async function doMoveTask() {
    if (!moveDate || !moveTime) { toast.error('Укажите дату и время'); return; }
    if (!reason) { toast.error('Укажите причину'); return; }
    if (reason === 'Другое' && !comment.trim()) { toast.error('Укажите комментарий'); return; }
    setBusy('moveTask');
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${bookingId}/move-with-task`, { date: moveDate, time: moveTime, reason, comment: comment || null });
    setBusy('');
    if (ok) { toast.success('Запись перенесена, касание поставлено'); onDone(); } else toast.error((data as { error: string }).error);
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 320,
      display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center',
      padding: isMobile ? 0 : 16 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{
        background: 'var(--surface)', borderRadius: isMobile ? '16px 16px 0 0' : 12,
        padding: 20, width: '100%', maxWidth: 420, boxShadow: '0 20px 60px rgba(0,0,0,.2)',
        fontFamily: "'Manrope',system-ui,sans-serif",
        ...(isMobile ? { maxHeight: '90dvh', overflowY: 'auto' as const } : {}),
      }}>
        <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 4 }}>Не пришёл</div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 14 }}>{clientName} · {timeStr}</div>

        {/* Неявка */}
        <Tip id="schedule.noshow">
          <button disabled={!!busy} onClick={doNoShow} style={{
            width: '100%', padding: '9px 12px', border: '1px solid var(--border)', borderRadius: 8,
            background: 'var(--surface)', fontSize: 13, cursor: 'pointer', textAlign: 'left' as const, marginBottom: 8,
          }}>
            <strong>Неявка</strong> — отметить «не пришёл», сессия не списывается
          </button>
        </Tip>

        {/* Перенести */}
        <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>Перенести на другое время</div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' as const }}>
            <div>
              <label style={SS.lbl}>Дата</label>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' as const }}>
                <button onClick={() => setMoveDate(todayISO())} style={{ ...SS.smallBtn, ...(moveDate === todayISO() ? { background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)' } : {}) }}>Сегодня</button>
                <button onClick={() => setMoveDate(tomorrowISO())} style={{ ...SS.smallBtn, ...(moveDate === tomorrowISO() ? { background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)' } : {}) }}>Завтра</button>
                <input type="date" value={moveDate} onChange={e => setMoveDate(e.target.value)} style={{ ...SS.inp, margin: 0, width: 130, fontSize: 12 }} />
              </div>
            </div>
            <div>
              <label style={SS.lbl}>Время</label>
              <input type="time" value={moveTime} onChange={e => setMoveTime(e.target.value)} style={{ ...SS.inp, margin: 0, width: 100, fontSize: 12 }} />
            </div>
          </div>
          {blockedByMoves ? (
            <div style={{ fontSize: 12, color: 'var(--text-2)', background: 'var(--bg)', padding: '8px 10px', borderRadius: 6 }}>
              Запись уже переносили. Второй перенос делает управляющий
            </div>
          ) : !isFutureDate ? (
            <button disabled={!moveDate || !moveTime || !!busy} onClick={doMove}
              style={{ padding: '6px 14px', border: 'none', borderRadius: 7, background: 'var(--primary)', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer', opacity: (!moveDate || !moveTime) ? 0.5 : 1 }}>
              {busy === 'move' ? '...' : 'Перенести'}
            </button>
          ) : (
            <div>
              <div style={{ marginBottom: 6 }}>
                <label style={SS.lbl}>Причина</label>
                <select value={reason} onChange={e => setReason(e.target.value)} style={{ ...SS.inp, margin: 0 }}>
                  <option value="">— выбрать —</option>
                  {reasons.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              {reason === 'Другое' && (
                <div style={{ marginBottom: 6 }}>
                  <label style={SS.lbl}>Комментарий</label>
                  <input value={comment} onChange={e => setComment(e.target.value)} style={{ ...SS.inp, margin: 0 }} placeholder="Укажите причину" />
                </div>
              )}
              <button disabled={!moveDate || !moveTime || !reason || (reason === 'Другое' && !comment.trim()) || !!busy} onClick={doMoveTask}
                style={{ padding: '6px 14px', border: 'none', borderRadius: 7, background: 'var(--accent)', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer', opacity: (!reason) ? 0.5 : 1 }}>
                {busy === 'moveTask' ? '...' : 'Перенести + задача менеджеру'}
              </button>
            </div>
          )}
        </div>

        <button onClick={onClose} style={SS.smallBtn}>← Закрыть</button>
      </div>
    </div>
  );
}

// ── BookingDetailModal ────────────────────────────────────────────────────────

type BookingDetails = {
  plan: { name: string; sessions_left: number | null; sessions_total: number | null; valid_until: string | null; source: string } | null;
  inbody: { last: { tested_at: string; weight: number | null; pbf: number | null }; first: { tested_at: string; weight: number | null; pbf: number | null } | null } | null;
  measures: { last: { measured_at: string; total_cm: number | null }; first: { measured_at: string; total_cm: number | null } | null } | null;
  inbody_interval_days: number; body_interval_days: number;
  dietitian: { name: string | null; last_note_at: string | null } | null;
  lead_id: string | null;
};

function daysAgo(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  return Math.floor(ms / 86400000);
}
function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  return Math.floor(ms / 86400000);
}
function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('ru', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

function BookingDetailModal({
  booking, allBookings, canBook, canAttend, canReschedule, canCancelEarly, isAdmin,
  onClose, onDone, onRefresh, onClientPopup, onOpenClientLead, onOpenDietReport,
}: {
  booking: BookingData; allBookings: BookingData[];
  canBook: boolean; canAttend: boolean; canReschedule: boolean; canCancelEarly: boolean; isAdmin: boolean;
  onClose: () => void; onDone: (changed: boolean) => void; onRefresh: () => void;
  onClientPopup: () => void;
  onOpenClientLead: (clientId: string) => void;
  onOpenDietReport: (clientId: string) => void;
}) {
  const navigate = useNavigate();
  const [det, setDet]             = useState<BookingDetails | null>(null);
  const [note, setNote]           = useState(booking.note ?? '');
  const [trainer, setTrainer]     = useState(booking.trainer ?? '');
  const [users, setUsers]         = useState<{ display_name: string }[]>([]);
  const [busy, setBusy]           = useState<string | null>(null);
  const [onlyThis, setOnlyThis]   = useState(false);
  const [showMove, setShowMove]   = useState(false);
  const [showNoShowOutcome, setShowNoShowOutcome] = useState(false);
  const [showMenu, setShowMenu]   = useState(false);
  const [moveDate, setMoveDate]   = useState(booking.booking_date);
  const [moveTime, setMoveTime]   = useState(bookingSlotTime(booking.starts_at));
  const [moveReason, setMoveReason] = useState('');
  const [moveComment, setMoveComment] = useState('');
  const [moveReasons, setMoveReasons] = useState<string[]>(['Болезнь','Командировка/отъезд','Не успевает по времени','Передумал(а)','Не дозвонились','Другое']);
  const [cancelReason, setCancelReason] = useState('');
  const [forceEarly, setForceEarly]     = useState(false);
  const [allTags, setAllTags]     = useState<ClientTagData[]>([]);
  const [selTagIds, setSelTagIds] = useState<Set<string>>(new Set(booking.booking_tag_ids ?? []));
  const [clientTagIds, setClientTagIds] = useState<Set<string>>(new Set((booking.tags ?? []).map(t => t.id)));

  const group = allBookings.filter(b => b.group_id === booking.group_id).sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  useEffect(() => {
    fetch(`/kviz/api/crm/schedule/bookings/${booking.id}/details`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null).then(d => { if (d) setDet(d); }).catch(() => {});
    fetch('/kviz/api/crm/client-tags', { credentials: 'include' })
      .then(r => r.json()).then((d: ClientTagData[]) => { if (Array.isArray(d)) setAllTags(d.filter(t => !t.only_dietitian && (t as Record<string,unknown>).is_active !== false)); }).catch(() => {});
    fetch('/kviz/api/crm/users', { credentials: 'include' }).then(r => r.json()).then(setUsers).catch(() => {});
    apiJ('GET', '/kviz/api/crm/settings/classes').then(({ ok, data }) => {
      if (ok) {
        const r = (data as Record<string,unknown>)['schedule.reschedule_reasons'];
        if (Array.isArray(r) && r.length) setMoveReasons(r as string[]);
      }
    });
  }, [booking.id]);

  useEffect(() => {
    if (!showMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowMenu(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showMenu]);

  async function setStatus(status: string) {
    setBusy(status);
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${booking.id}/status`, { status, only_this: onlyThis });
    setBusy(null);
    if (ok) { toast.success('Статус обновлён'); onDone(true); }
    else toast.error((data as { error: string }).error);
  }

  async function saveTagsForBooking(tagIds: string[]) {
    const { ok, data } = await apiJ('PUT', `/kviz/api/crm/schedule/bookings/${booking.id}/labels`, { tag_ids: tagIds, only_this: onlyThis });
    if (!ok) toast.error((data as { error: string }).error);
    else onRefresh();
  }

  async function toggleClientTag(tagId: string, checked: boolean) {
    if (checked) {
      const { ok, data } = await apiJ('POST', `/kviz/api/crm/clients/${booking.client_id}/tags`, { tag_id: tagId });
      if (ok) { setClientTagIds(s => new Set([...s, tagId])); onRefresh(); }
      else toast.error((data as { error: string }).error);
    } else {
      const { ok, data } = await apiJ('DELETE', `/kviz/api/crm/clients/${booking.client_id}/tags/${tagId}`);
      if (ok) { setClientTagIds(s => { const n = new Set(s); n.delete(tagId); return n; }); onRefresh(); }
      else toast.error((data as { error: string }).error);
    }
  }

  async function saveNote() {
    const { ok, data } = await apiJ('PATCH', `/kviz/api/crm/schedule/bookings/${booking.id}`, { note, trainer, only_this: onlyThis });
    if (ok) { onRefresh(); }
    else toast.error((data as { error: string }).error);
  }

  async function doMoveWithTask() {
    if (!moveReason) { toast.error('Укажите причину'); return; }
    if (moveReason === 'Другое' && !moveComment.trim()) { toast.error('Укажите комментарий'); return; }
    setBusy('moveTask');
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${booking.id}/move-with-task`, { date: moveDate, time: moveTime, reason: moveReason, comment: moveComment || null });
    setBusy(null);
    if (ok) { toast.success('Запись перенесена, касание поставлено'); onDone(true); }
    else toast.error((data as { error: string }).error);
  }

  async function doCancel() {
    if (!cancelReason.trim()) { toast.error('Укажите причину отмены'); return; }
    const confirmed = await showConfirm(`Отменить запись?${cancelReason ? `\nПричина: ${cancelReason}` : ''}`);
    if (!confirmed) return;
    setBusy('cancel');
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${booking.id}/cancel`, { reason: cancelReason, force_early: forceEarly });
    setBusy(null);
    if (ok) { toast.success('Запись отменена'); onDone(true); }
    else toast.error((data as { error: string }).error);
  }

  const isCancelled = ['cancelled', 'late_cancel'].includes(booking.status);
  const isAttended  = ['attended', 'no_show'].includes(booking.status);
  // «Не пришёл» only active after session has started (UTC+5)
  const isStarted = new Date(booking.starts_at).getTime() <= Date.now();

  const statusColors: Record<string, string> = {
    booked: '#94a3b8', confirmed: '#3b82f6', attended: '#22c55e',
    no_show: '#ef4444', late_cancel: '#f97316', cancelled: '#94a3b8',
  };
  const statusBg = statusColors[booking.status] ?? '#94a3b8';

  // Plan block — use booking row data (populated from schedule/day)
  const hasPlan = !!booking.client_plan_id;
  const planName = booking.plan_name ?? null;
  const sessLeft = booking.sessions_left;
  const sessTotal = booking.sessions_total;
  const sessNo = booking.session_no;
  const planValidUntil = booking.valid_until ?? booking.extra_until ?? null;
  const daysLeft = planValidUntil ? daysUntil(planValidUntil) : null;
  const isMainPlan = !!booking.is_main_plan;
  const isPausedByMain = !!booking.plan_paused_by_main;
  const planRestriction = booking.plan_allowed_weekdays || booking.plan_time_from
    ? formatPlanRestriction({ allowed_weekdays: booking.plan_allowed_weekdays ?? null, time_from: booking.plan_time_from ?? null, time_to: booking.plan_time_to ?? null })
    : null;

  // Progress block
  const ib = det?.inbody;
  const ms = det?.measures;
  const ibDaysAgo = ib?.last ? daysAgo(ib.last.tested_at) : null;
  const bodyDaysAgo = ms?.last ? daysAgo(ms.last.measured_at) : null;
  const ibDaysUntil = ibDaysAgo !== null ? (det!.inbody_interval_days - ibDaysAgo) : null;
  const bodyDaysUntil = bodyDaysAgo !== null ? (det!.body_interval_days - bodyDaysAgo) : null;

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  return (
    <div style={SS.overlay} onClick={onClose}>
      <div style={{
        background: 'var(--surface)', borderRadius: isMobile ? '16px 16px 0 0' : 12,
        padding: 20, width: '100%', maxWidth: 560, maxHeight: isMobile ? '92dvh' : '90vh',
        overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,.2)',
        boxSizing: 'border-box' as const, fontSize: 15,
        ...(isMobile ? { position: 'fixed', bottom: 0, left: 0, right: 0, maxWidth: '100%' } : {}),
      }} onClick={e => e.stopPropagation()}>

        {/* Block 1: Header */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
            <button style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: 0, fontFamily: 'inherit' }}
              onClick={onClientPopup}>
              <div style={{ fontSize: 22, fontWeight: 600, color: 'var(--text)', lineHeight: 1.2 }}>{booking.client?.full_name ?? '—'}</div>
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button onClick={() => void copyDocLink('booking', booking.id).then(() => toast.info('Ссылка скопирована'))}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--text-3)', fontFamily: 'inherit', padding: '4px 6px' }}>🔗</button>
              <button style={SS.iconBtn} onClick={onClose}>✕</button>
            </div>
          </div>
          {booking.client?.phone && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 14, color: 'var(--text-2)' }}>{booking.client.phone}</span>
              <button style={{ ...SS.smallBtn, fontSize: 12 }} onClick={() => { navigator.clipboard.writeText(booking.client!.phone!); toast.info('Скопировано'); }}>Копировать</button>
              <a href={`tel:${booking.client.phone}`} style={{ ...SS.smallBtn, fontSize: 12, textDecoration: 'none', color: 'inherit' }}>Позвонить</a>
              <a href={`https://wa.me/${booking.client.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer"
                style={{ ...SS.smallBtn, fontSize: 12, textDecoration: 'none', color: '#25D366', background: '#d1fae5' }}>WhatsApp</a>
            </div>
          )}
          {/* Emoji row (auto-labels) */}
          {(booking.auto_labels?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 18, marginBottom: 6 }}>
              {(booking.auto_labels || []).filter(a => a.emoji).map((a, i) => (
                <LabelTooltip key={i} emoji={a.emoji} name={a.name} description={a.description} appear_text={a.appear_text} disappear_text={a.disappear_text} params={a.params} isAuto={true}>
                  {a.emoji}
                </LabelTooltip>
              ))}
            </div>
          )}
          {/* Tag chips */}
          {(booking.tags?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {(booking.tags || []).map(t => (
                t.emoji ? (
                  <LabelTooltip key={t.id} emoji={t.emoji} name={t.name} description={t.description} appear_text={t.appear_text} disappear_text={t.disappear_text} isAuto={false}>
                    <span style={{ padding: '2px 8px', borderRadius: 20, fontSize: 12, fontWeight: 600,
                      background: (t.color ?? '#888') + '22', color: t.color ?? '#888' }}>
                      {t.emoji} {t.name}
                    </span>
                  </LabelTooltip>
                ) : (
                  <span key={t.id} style={{ padding: '2px 8px', borderRadius: 20, fontSize: 12, fontWeight: 600,
                    background: (t.color ?? '#888') + '22', color: t.color ?? '#888' }}>
                    {t.name}
                  </span>
                )
              ))}
            </div>
          )}
        </div>

        {/* Block 2: Status + time */}
        <div style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 8, background: statusBg + '18', border: `1px solid ${statusBg}44` }}>
          <div style={{ fontWeight: 700, color: statusBg, fontSize: 14, marginBottom: 4 }}>{STATUS_LABEL[booking.status] ?? booking.status}</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            {group.map(b => `${bookingSlotTime(b.starts_at)} ${b.device_type_code}`).join(' → ')}
          </div>
        </div>

        {/* Block 3: Package */}
        {hasPlan ? (
          <div style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4, gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{planName ?? '—'}</div>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                {isMainPlan && <span style={{ padding: '1px 7px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: 'var(--success-soft)', color: 'var(--success)' }}>Основной</span>}
                {isPausedByMain && <span style={{ padding: '1px 7px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: 'var(--warning-soft)', color: 'var(--warning)' }}>На паузе</span>}
              </div>
            </div>
            {sessNo !== null && sessTotal !== null && sessTotal > 0 && (
              <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 4 }}>Сеанс {sessNo} из {sessTotal}</div>
            )}
            {sessLeft !== null && sessTotal !== null && sessTotal > 0 && (
              <div style={{ marginBottom: 6 }}>
                <div style={{ fontSize: 13, color: sessLeft <= 3 ? 'var(--danger)' : 'var(--text-2)', marginBottom: 3 }}>
                  Осталось {sessLeft} из {sessTotal}
                  {sessLeft <= 3 && ' — мало'}
                </div>
                <div style={{ height: 4, background: 'var(--border)', borderRadius: 2, overflow: 'hidden' }}>
                  <div style={{ height: '100%', background: sessLeft <= 3 ? 'var(--danger)' : 'var(--primary)', width: `${Math.round((sessLeft / sessTotal) * 100)}%` }} />
                </div>
              </div>
            )}
            {planValidUntil && (
              <div style={{ fontSize: 13, color: daysLeft !== null && daysLeft <= 7 ? 'var(--danger)' : 'var(--text-2)' }}>
                до {fmtDate(planValidUntil)}{daysLeft !== null && ` (${daysLeft >= 0 ? `через ${daysLeft} дн.` : `просрочен на ${-daysLeft} дн.`})`}
              </div>
            )}
            {planRestriction && (
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>{planRestriction}</div>
            )}
          </div>
        ) : (
          <div style={{ marginBottom: 14, padding: '8px 12px', borderRadius: 8, background: 'var(--danger-soft)', border: '1px solid var(--danger)', fontSize: 13, color: 'var(--danger)', fontWeight: 600 }}>Нет оплаты</div>
        )}

        {/* Block 4: Progress */}
        <div style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)' }}>
          {!ib && !ms ? (
            <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Замеров нет</div>
          ) : (
            <>
              {ib?.last && (
                <div style={{ marginBottom: 4, fontSize: 13 }}>
                  <span style={{ fontWeight: 600 }}>InBody</span>
                  {` ${fmtDate(ib.last.tested_at)}: ${ib.last.weight ?? '—'} кг`}
                  {ib.first && ib.last.weight != null && ib.first.weight != null && (
                    <span style={{ color: (ib.last.weight - ib.first.weight) <= 0 ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                      {` ${(ib.last.weight - ib.first.weight) <= 0 ? '↓' : '↑'}${Math.abs(ib.last.weight - ib.first.weight).toFixed(1)}`}
                    </span>
                  )}
                  {ib.last.pbf != null && `, жир ${ib.last.pbf}%`}
                  {ibDaysUntil !== null && (
                    <div style={{ fontSize: 12, color: ibDaysUntil < 0 ? 'var(--danger)' : 'var(--text-3)' }}>
                      {ibDaysUntil >= 0 ? `Следующий через ${ibDaysUntil} дн.` : `Просрочено на ${-ibDaysUntil} дн.`}
                    </div>
                  )}
                </div>
              )}
              {ms?.last && (
                <div style={{ fontSize: 13 }}>
                  <span style={{ fontWeight: 600 }}>Замер</span>
                  {` ${fmtDate(ms.last.measured_at)}: Σ${ms.last.total_cm ?? '—'} см`}
                  {ms.first && ms.last.total_cm != null && ms.first.total_cm != null && (
                    <span style={{ color: (ms.last.total_cm - ms.first.total_cm) <= 0 ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                      {` ${(ms.last.total_cm - ms.first.total_cm) <= 0 ? '↓' : '↑'}${Math.abs(ms.last.total_cm - ms.first.total_cm)}`}
                    </span>
                  )}
                  {bodyDaysUntil !== null && (
                    <div style={{ fontSize: 12, color: bodyDaysUntil < 0 ? 'var(--danger)' : 'var(--text-3)' }}>
                      {bodyDaysUntil >= 0 ? `Следующий через ${bodyDaysUntil} дн.` : `Просрочено на ${-bodyDaysUntil} дн.`}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Block 5: Dietitian */}
        {det && (
          <div style={{ marginBottom: 14, fontSize: 13, color: 'var(--text-2)' }}>
            <span style={{ fontWeight: 600 }}>Диетолог: </span>
            {det.dietitian?.name ?? 'не назначен'}
            {det.dietitian?.last_note_at && (
              <span> · последняя работа {daysAgo(det.dietitian.last_note_at)} дн. назад</span>
            )}
          </div>
        )}

        {/* Note */}
        <div style={{ marginBottom: 14 }}>
          <label style={SS.lbl}>Заметка</label>
          <input style={SS.inp} value={note}
            onChange={e => setNote(e.target.value)}
            onBlur={saveNote}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveNote(); } }} />
        </div>

        {/* Action buttons */}
        {canAttend && !isCancelled && group.length >= 2 && (
          <label style={{ ...SS.checkLabel, marginBottom: 8, display: 'block' }}>
            <input type="checkbox" checked={onlyThis} onChange={e => setOnlyThis(e.target.checked)} />
            {' '}Только эта запись
          </label>
        )}
        {canAttend && !isCancelled && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {!isAttended && (
              <Tip id="schedule.status.attended"><button style={{ ...SS.smallBtn, background: 'var(--success)', color: '#fff' }} disabled={!!busy} onClick={() => setStatus('attended')}>Пришёл</button></Tip>
            )}
            {!isAttended && (
              <Tip id="schedule.noshow"><button style={{ ...SS.smallBtn, background: 'var(--danger)', color: '#fff' }} disabled={!!busy || !isStarted} title={!isStarted ? 'Доступно после начала сеанса' : ''} onClick={() => setShowNoShowOutcome(true)}>Не пришёл</button></Tip>
            )}
            {isAttended && (
              <Tip id="schedule.status.booked_return"><button style={SS.smallBtn} disabled={!!busy} onClick={() => setStatus('booked')}>Вернуть в «Записан»</button></Tip>
            )}
            {canBook && !isAttended && !isCancelled && (
              <Tip id="schedule.transfer"><button style={SS.smallBtn} onClick={() => { setShowMove(!showMove); setMoveReason(''); setMoveComment(''); }}>Перенести</button></Tip>
            )}
            {canBook && !isCancelled && (
              <Tip id="schedule.menu"><button style={SS.smallBtn} onClick={e => { e.stopPropagation(); setShowMenu(v => !v); }}>⋯</button></Tip>
            )}
          </div>
        )}

        {/* Move panel — always with task, any date, reason required */}
        {showMove && canBook && !isCancelled && !isAttended && (
          <div style={{ marginBottom: 10, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 8 }}>
              <div>
                <label style={SS.lbl}>Дата</label>
                <input type="date" style={SS.inp} value={moveDate} onChange={e => { setMoveDate(e.target.value); setMoveReason(''); setMoveComment(''); }} min={todayISO()} />
              </div>
              <div>
                <label style={SS.lbl}>Время</label>
                <input type="time" step={60} style={SS.inp} value={moveTime} onChange={e => setMoveTime(e.target.value)} />
              </div>
            </div>
            <div style={{ marginBottom: 6 }}>
              <label style={SS.lbl}>Причина</label>
              <select value={moveReason} onChange={e => setMoveReason(e.target.value)} style={{ ...SS.inp, margin: 0 }}>
                <option value="">— выбрать —</option>
                {moveReasons.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            {moveReason === 'Другое' && (
              <div style={{ marginBottom: 6 }}>
                <label style={SS.lbl}>Комментарий</label>
                <input value={moveComment} onChange={e => setMoveComment(e.target.value)} style={{ ...SS.inp, margin: 0 }} placeholder="Укажите причину" />
              </div>
            )}
            {(booking.moves_count ?? 0) >= 1 && !canReschedule && (
              <Tip id="schedule.transfer.second">
                <div style={{ fontSize: 12, color: 'var(--text-2)', background: 'var(--bg)', padding: '7px 10px', borderRadius: 6, marginBottom: 6 }}>
                  Запись уже переносили. Второй перенос делает управляющий
                </div>
              </Tip>
            )}
            <button style={{ ...SS.smallBtn, background: 'var(--accent)', color: '#fff' }}
              disabled={busy === 'moveTask' || !moveReason || (moveReason === 'Другое' && !moveComment.trim()) || ((booking.moves_count ?? 0) >= 1 && !canReschedule)}
              onClick={doMoveWithTask}>
              {busy === 'moveTask' ? '…' : 'Перенести + задача'}
            </button>
          </div>
        )}

        {/* Bottom navigation links */}
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 8, paddingTop: 12, borderTop: '1px solid var(--border)', fontSize: 13 }}>
          <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)', padding: 0, fontSize: 13, fontFamily: 'inherit' }}
            onClick={onClientPopup}>Карточка клиента</button>
          <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)', padding: 0, fontSize: 13, fontFamily: 'inherit' }}
            onClick={() => { onClose(); onOpenDietReport(booking.client_id); }}>Отчёт диетолога</button>
          <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)', padding: 0, fontSize: 13, fontFamily: 'inherit' }}
            onClick={() => { onClose(); onOpenClientLead(booking.client_id); }}>Заявка в воронке</button>
        </div>
      </div>
      {showMenu && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 201 }} onClick={() => setShowMenu(false)} />
          <div style={{ position: 'fixed', right: 0, top: 0, bottom: 0, width: isMobile ? '100%' : 320, background: 'var(--surface)', borderLeft: '1px solid var(--border)', zIndex: 202, overflowY: 'auto', boxSizing: 'border-box', padding: 16, fontFamily: "'Manrope',system-ui,sans-serif" }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <span style={{ fontWeight: 700, fontSize: 15 }}>Параметры записи</span>
              <button style={SS.iconBtn} onClick={() => setShowMenu(false)}>✕</button>
            </div>

            {/* Auto-labels — read-only */}
            {(booking.auto_labels?.length ?? 0) > 0 && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Авто-метки</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {(booking.auto_labels || []).map((a, i) => (
                    <span key={i} style={{ padding: '2px 8px', borderRadius: 20, fontSize: 11, fontWeight: 600, background: (a.color ?? '#888') + '22', color: a.color ?? '#888' }}>
                      {a.emoji ? `${a.emoji} ` : ''}{a.name}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Client tags */}
            {!!booking.client_id && (
              <div style={{ marginBottom: 14 }}>
                <Tip id="schedule.client_tags">
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Метки клиента</div>
                </Tip>
                {allTags.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Метки не заведены</div>}
                {allTags.map(t => (
                  <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, cursor: 'pointer', fontSize: 13 }}>
                    <input type="checkbox" checked={clientTagIds.has(t.id)} onChange={e => toggleClientTag(t.id, e.target.checked)} />
                    <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: t.color, flexShrink: 0 }} />
                    {t.name}
                  </label>
                ))}
              </div>
            )}

            {/* Booking labels */}
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Только эта запись</div>
              {allTags.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Метки не заведены</div>}
              {allTags.map(t => (
                <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, cursor: 'pointer', fontSize: 13 }}>
                  <input type="checkbox" checked={selTagIds.has(t.id)} onChange={e => {
                    const s = new Set(selTagIds);
                    e.target.checked ? s.add(t.id) : s.delete(t.id);
                    setSelTagIds(s);
                  }} />
                  <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: t.color, flexShrink: 0 }} />
                  {t.name}
                </label>
              ))}
              <button style={{ ...SS.smallBtn, marginTop: 4 }} onClick={async () => { await saveTagsForBooking([...selTagIds]); setShowMenu(false); }}>Сохранить</button>
            </div>

            {/* Trainer */}
            <div style={{ marginBottom: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6 }}>Тренер</div>
              <select style={SS.inp} value={trainer} onChange={e => setTrainer(e.target.value)}>
                <option value="">—</option>
                {users.map(u => <option key={u.display_name} value={u.display_name}>{u.display_name}</option>)}
              </select>
              <button style={SS.smallBtn} onClick={saveNote}>Сохранить тренера</button>
            </div>

            {/* Cancel */}
            <div style={{ paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--danger)', marginBottom: 6 }}>
                {canCancelEarly ? 'Отменить запись' : 'Отмена (поздняя)'}
              </div>
              <input style={SS.inp} placeholder="Причина (обязательно)" value={cancelReason} onChange={e => setCancelReason(e.target.value)} />
              {canCancelEarly && (
                <label style={SS.checkLabel}>
                  <input type="checkbox" checked={forceEarly} onChange={e => setForceEarly(e.target.checked)} />
                  {' '}Ранняя отмена (сеанс не сгорит)
                </label>
              )}
              <button style={{ ...SS.smallBtn, background: 'var(--danger)', color: '#fff', marginTop: 6 }}
                disabled={busy === 'cancel'} onClick={doCancel}>
                {busy === 'cancel' ? '…' : 'Подтвердить отмену'}
              </button>
            </div>
          </div>
        </>
      )}
      {showNoShowOutcome && (
        <NoShowOutcome
          bookingId={booking.id}
          clientName={booking.client?.full_name ?? '—'}
          startsAt={booking.starts_at}
          movesCount={booking.moves_count}
          canReschedule={canReschedule}
          onClose={() => setShowNoShowOutcome(false)}
          onDone={() => { setShowNoShowOutcome(false); onDone(true); }}
        />
      )}
    </div>
  );
}

// ── SmsDialog ─────────────────────────────────────────────────────────────────

function SmsDialog({ type_code, bookings, onClose }: { type_code: string; bookings: BookingData[]; onClose: () => void }) {
  return (
    <div style={SS.overlay} onClick={onClose}>
      <div style={SS.modal} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Клиенты блока {type_code.toUpperCase()}</h3>
          <button style={SS.iconBtn} onClick={onClose}>✕</button>
        </div>
        {bookings.length === 0
          ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>Нет записей</div>
          : bookings.map(b => (
            <div key={b.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
              <span style={{ flex: 1 }}>{bookingSlotTime(b.starts_at)} · {b.client?.full_name}</span>
              {b.client?.phone && (
                <a href={`https://wa.me/${b.client.phone}`} target="_blank" rel="noreferrer"
                  style={{ fontSize: 12, color: '#25D366', textDecoration: 'none', background: '#d1fae5', padding: '2px 8px', borderRadius: 4 }}>
                  WhatsApp
                </a>
              )}
            </div>
          ))
        }
      </div>
    </div>
  );
}

// ── NotesPanel ────────────────────────────────────────────────────────────────

function NotesPanel({ date, panelRef, onCountChange }: {
  date: string;
  panelRef: React.RefObject<HTMLDivElement>; onCountChange: (n: number) => void;
}) {
  const [notes, setNotes]       = useState<DayNote[]>([]);
  const [text, setText]         = useState('');
  const [editId, setEditId]     = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [saving, setSaving]     = useState(false);
  const listRef                 = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const { ok, data } = await apiJ('GET', `/kviz/api/crm/schedule/notes?date=${date}`);
    if (ok) { const ns = data as DayNote[]; setNotes(ns); onCountChange(ns.length); }
  }, [date, onCountChange]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);

  async function send() {
    if (!text.trim() || saving) return;
    setSaving(true);
    const { ok, data } = await apiJ('POST', '/kviz/api/crm/schedule/notes', { date, text: text.trim() });
    setSaving(false);
    if (!ok) { toast.error((data as { error: string }).error || 'Ошибка'); return; }
    setText('');
    await load();
    setTimeout(() => listRef.current?.scrollTo(0, listRef.current.scrollHeight), 50);
  }

  async function saveEdit(id: string) {
    if (!editText.trim() || saving) return;
    setSaving(true);
    const { ok, data } = await apiJ('PATCH', `/kviz/api/crm/schedule/notes/${id}`, { text: editText });
    setSaving(false);
    if (!ok) { toast.error((data as { error: string }).error || 'Ошибка'); return; }
    setEditId(null);
    await load();
  }

  async function del(id: string) {
    if (!await showConfirm('Удалить заметку?')) return;
    const { ok, data } = await apiJ('DELETE', `/kviz/api/crm/schedule/notes/${id}`);
    if (!ok) { toast.error((data as { error: string }).error || 'Ошибка'); return; }
    await load();
  }

  const dateLabel = (() => { const s = fmtWeekday(date); return s.charAt(0).toUpperCase() + s.slice(1); })();

  return (
    <div ref={panelRef} className="sched-notes" style={SS.notesBlock}>
      <div style={SS.notesHdr}>💬 Заметки на {dateLabel}</div>
      <div ref={listRef} style={SS.notesList}>
        {notes.length === 0 && (
          <div style={{ color: 'var(--text-3,#94a3b8)', fontSize: 13, padding: '12px 0', textAlign: 'center' }}>Заметок на этот день пока нет</div>
        )}
        {notes.map(n => {
          const mine = n.can_edit;
          const time = new Date(n.created_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
          return (
            <div key={n.id} style={{ ...SS.noteMsg, background: mine ? 'var(--primary-soft,#e0faf9)' : 'var(--surface-2,#f8fafc)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                <span style={{ fontWeight: 700, fontSize: 11 }}>{n.author}</span>
                <span style={{ fontSize: 10, color: 'var(--text-3,#94a3b8)' }}>{time}</span>
                {n.edited && <span style={{ fontSize: 9, color: 'var(--text-3,#94a3b8)', fontStyle: 'italic' }}>изменено</span>}
                {mine && (
                  <div style={{ marginLeft: 'auto', display: 'flex', gap: 2 }}>
                    <button style={SS.iconBtn} title="Редактировать" onClick={() => { setEditId(n.id); setEditText(n.text); }}>✏️</button>
                    <button style={SS.iconBtn} title="Удалить" onClick={() => del(n.id)}>🗑️</button>
                  </div>
                )}
              </div>
              {editId === n.id ? (
                <div>
                  <textarea style={{ ...SS.noteTextarea, marginBottom: 4 }} value={editText}
                    rows={3} onChange={e => setEditText(e.target.value)} />
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button style={{ ...SS.smallBtn, background: 'var(--primary)', color: '#fff' }}
                      onClick={() => saveEdit(n.id)} disabled={saving}>Сохранить</button>
                    <button style={SS.smallBtn} onClick={() => setEditId(null)}>Отмена</button>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{n.text}</div>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
        <textarea style={{ ...SS.noteTextarea, marginBottom: 4 }} value={text} placeholder="Написать заметку…" rows={2}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 10, color: text.length > 950 ? 'var(--error,#ef4444)' : 'var(--text-3,#94a3b8)' }}>{text.length}/1000</span>
          <button style={{ ...SS.smallBtn, background: 'var(--primary)', color: '#fff', minHeight: 40, padding: '0 16px' }}
            onClick={() => void send()} disabled={saving || !text.trim()}>Отправить</button>
        </div>
      </div>
    </div>
  );
}
// ── Main ──────────────────────────────────────────────────────────────────────

export default function SchedulePage() {
  const { display_name, role } = useContext(PermContext);
  const navigate    = useNavigate();
  const canBook              = usePerm('schedule.book', 'edit');
  const canAttend            = usePerm('schedule.attend', 'edit');
  const canRescheduleFuture  = usePerm('schedule.reschedule_future', 'edit');
  const canRescheduleTask    = usePerm('schedule.reschedule_task', 'edit');
  const canReschedule        = usePerm('schedule.reschedule', 'edit');
  const canCancelEarly       = usePerm('schedule.cancel_early', 'edit');
  const canMinimizeNoshow    = usePerm('schedule.noshow_popup_minimize', 'edit');
  const isAdmin              = role === 'admin';
  const canServiceView       = usePerm('service.labels') || isAdmin;
  const canServiceEdit       = usePerm('service.labels', 'edit') || isAdmin;
  const canServiceStatus     = useCan('service.labels', 'status') || isAdmin;

  // Noshow popup state
  interface OverdueBooking { id: string; group_id: string; starts_at: string; client_id: string; device_type_code: string; session_no: number | null; sessions_total: number | null; moves_count?: number; crm_clients: { full_name: string; phone: string | null } | null }
  const [overdueBookings, setOverdueBookings] = useState<OverdueBooking[]>([]);
  const [noshowOpen, setNoshowOpen]       = useState(false);
  const [noshowMinimized, setNoshowMinimized] = useState(false);
  const [noshowBusy, setNoshowBusy]       = useState<Record<string, string>>({});
  // second-level modal for «Не пришёл» — uses NoShowOutcome component
  const [noshowOutcomeBooking, setNoshowOutcomeBooking] = useState<OverdueBooking | null>(null);

  async function loadOverdueBookings() {
    const { ok, data } = await apiJ('GET', '/kviz/api/crm/schedule/overdue-bookings');
    if (ok) {
      const list = data as OverdueBooking[];
      setOverdueBookings(list);
      if (list.length > 0) { setNoshowOpen(true); setNoshowMinimized(false); }
    }
  }

  async function noshowSetStatus(booking: OverdueBooking, status: 'attended' | 'no_show') {
    setNoshowBusy(p => ({ ...p, [booking.group_id]: status }));
    const { ok, data } = await apiJ('POST', `/kviz/api/crm/schedule/bookings/${booking.id}/status`, { status, only_this: false });
    setNoshowBusy(p => { const n = { ...p }; delete n[booking.group_id]; return n; });
    if (ok) {
      setOverdueBookings(prev => prev.filter(b => b.group_id !== booking.group_id));
      loadDay(date);
    } else {
      toast.error((data as { error: string }).error || 'Ошибка');
    }
  }

  // Trigger overdue popup on mount
  useEffect(() => {
    loadOverdueBookings();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  type UiPrefs = { schedule_view: 'default' | 'dynamic' | 'wide'; card_style: 'fill' | 'stripe' | 'sticker'; progress_pos: 'top' | 'left'; show_plan?: boolean };
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>({ schedule_view: 'default', card_style: 'fill', progress_pos: 'top' });

  type NameColors = { ok: string; bad: string; ok_dark: string; bad_dark: string };
  const [nameColors, setNameColors] = useState<NameColors | null>(null);

  const { data: uiPrefsData } = useCachedApi<Partial<UiPrefs>>(display_name, 'ui-prefs', '/kviz/api/me/ui-prefs');
  const { data: nameColorsData } = useCachedApi<NameColors>(display_name, 'name-colors', '/kviz/api/crm/settings/name-colors');
  const { data: schedSettingsData } = useCachedApi<Record<string,unknown>>(display_name, 'sched-settings', '/kviz/api/crm/settings/classes');
  const [trialColor, setTrialColor] = useState<string | null>(null);
  useEffect(() => { if (uiPrefsData)     setUiPrefs(p => ({ ...p, ...uiPrefsData }));     }, [uiPrefsData]);
  useEffect(() => { if (nameColorsData)  setNameColors(nameColorsData);                    }, [nameColorsData]);
  useEffect(() => {
    if (schedSettingsData) {
      const enabled = schedSettingsData['schedule.trial_enabled'];
      const color   = schedSettingsData['schedule.trial_color'];
      setTrialColor(enabled !== false && typeof color === 'string' && color ? color : null);
    }
  }, [schedSettingsData]);

  const userNameRef = useRef(display_name);
  userNameRef.current = display_name;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--status-ok-text',  nameColors?.ok   ?? '');
    root.style.setProperty('--status-bad-text', nameColors?.bad  ?? '');
  }, [nameColors]);

  async function saveUiPref(patch: Partial<UiPrefs>) {
    setUiPrefs(p => ({ ...p, ...patch }));
    await apiJ('PUT', '/kviz/api/me/ui-prefs', patch);
  }

  const [date, setDate]           = useState(todayISO);
  const [dayData, setDayData]     = useState<DayData | null>(null);
  const [loading, setLoading]     = useState(false);
  const [nowTick, setNowTick]     = useState(0);
  const [adSources, setAdSources] = useState<AdSource[]>([]);
  const [clientPopupId, setClientPopupId] = useState<string | null>(null);
  const [notesCount, setNotesCount] = useState(0);
  const notesRef = useRef<HTMLDivElement>(null);
  const [blockCfg, setBlockCfg]   = useState<Record<string, { showCancelled: boolean; showRepair: boolean; extraVirtual: 0 | 1 | 2 | 3 | 4 | 5 }>>(() => {
    try { return JSON.parse(localStorage.getItem('sched-block-cfg') || '{}'); } catch { return {}; }
  });
  const [cfgOpen, setCfgOpen]     = useState<string | null>(null);
  const [smsBlock, setSmsBlock]   = useState<string | null>(null);
  const [formCtx, setFormCtx]     = useState<{ type_code: string; slot?: string; device_id?: string; freeTime?: boolean; isVirtualDevice?: boolean } | null>(null);
  const [detail, setDetail]       = useState<BookingData | null>(null);
  const [deviceLabelModal, setDeviceLabelModal] = useState<string | null>(null);
  const pendingBookingRef = useRef<string | null>(null);
  useOpenEntity((kind, id) => {
    if (kind !== 'booking') return;
    if (dayData) {
      const b = dayData.bookings.find(bk => bk.id === id);
      if (b) { setDetail(b); return; }
    }
    pendingBookingRef.current = id;
    // Fetch booking date and navigate there
    fetch(`/kviz/api/crm/bookings/${encodeURIComponent(id)}/date`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then((d: { starts_at?: string } | null) => {
        if (d?.starts_at) setDate(d.starts_at.slice(0, 10));
      })
      .catch(() => {});
  });
  // Open pending booking once dayData loads
  useEffect(() => {
    if (!pendingBookingRef.current || !dayData) return;
    const b = dayData.bookings.find(bk => bk.id === pendingBookingRef.current);
    if (b) { pendingBookingRef.current = null; setDetail(b); }
  }, [dayData]);
  const [searchQ, setSearchQ]         = useState('');
  const [labelFilter, setLabelFilter] = useState<Set<string>>(() => {
    try { const s = localStorage.getItem('sched-label-filter'); return s ? new Set(JSON.parse(s) as string[]) : new Set(); } catch { return new Set(); }
  });
  const [searchIdx, setSearchIdx]     = useState(0);
  const [nearbyBkgs, setNearbyBkgs]   = useState<NearbyBooking[]>([]);
  const [nearbyOpen, setNearbyOpen]   = useState(false);
  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const nearbyTimer = useRef<number | null>(null);
  const schedScrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRaf  = useRef<number | null>(null);

  // Create-lead modal state (Карточка клиента → воронка)
  const [leadModalClientId, setLeadModalClientId] = useState<string | null>(null);
  const [leadModalFunnels, setLeadModalFunnels]   = useState<{ id: string; name: string }[]>([]);
  const [leadModalSelFunnel, setLeadModalSelFunnel] = useState('');
  const [leadModalBusy, setLeadModalBusy]         = useState(false);

  // Assign-dietitian modal state (Отчёт диетолога)
  const [dietModalClientId, setDietModalClientId] = useState<string | null>(null);
  const [dietModalUsers, setDietModalUsers]       = useState<{ id: string; display_name: string }[]>([]);
  const [dietModalSelUser, setDietModalSelUser]   = useState('');
  const [dietModalBusy, setDietModalBusy]         = useState(false);

  async function openClientLead(clientId: string) {
    const { ok, data } = await apiJ('GET', `/kviz/api/crm/clients/${clientId}/lead`);
    if (ok && data && (data as { lead_id?: string }).lead_id) {
      const { lead_id, funnel_id } = data as { lead_id: string; funnel_id: string };
      window.parent?.postMessage({ type: 'open-funnel', path: `/kviz/crm/funnel?funnel_id=${funnel_id}&lead_id=${lead_id}` }, location.origin);
    } else {
      const { ok: fo, data: fd } = await apiJ('GET', '/kviz/api/crm/funnels');
      const funnels = (fo && Array.isArray(fd) ? (fd as { id: string; name: string; is_active: boolean }[]).filter(f => f.is_active) : []);
      setLeadModalFunnels(funnels);
      setLeadModalSelFunnel(funnels[0]?.id ?? '');
      setLeadModalClientId(clientId);
    }
  }

  async function openDietReport(clientId: string) {
    const { ok, data } = await apiJ('GET', `/kviz/api/crm/clients/${clientId}`);
    const hasDiet = ok && (data as Record<string,unknown>)?.dietitian_user_id;
    if (hasDiet) {
      window.parent?.postMessage({ type: 'open-reports', path: `/kviz/reports?section=dietitian&client_id=${clientId}` }, location.origin);
    } else {
      const { ok: uo, data: ud } = await apiJ('GET', '/kviz/api/crm/users/dietitians');
      const users = (uo && Array.isArray(ud)) ? ud as { id: string; display_name: string }[] : [];
      setDietModalUsers(users);
      setDietModalSelUser(users[0]?.id ?? '');
      setDietModalClientId(clientId);
    }
  }

  function startAutoScroll(dir: 1 | -1) {
    if (autoScrollRaf.current != null) return;
    function step() {
      schedScrollRef.current && (schedScrollRef.current.scrollLeft += dir * 8);
      autoScrollRaf.current = requestAnimationFrame(step);
    }
    autoScrollRaf.current = requestAnimationFrame(step);
  }
  function stopAutoScroll() {
    if (autoScrollRaf.current != null) { cancelAnimationFrame(autoScrollRaf.current); autoScrollRaf.current = null; }
  }
  function onSchedMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    if ('ontouchstart' in window || uiPrefs.schedule_view !== 'wide') { stopAutoScroll(); return; }
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    if (x > r.width - 60) startAutoScroll(1);
    else if (x < 60 && e.currentTarget.scrollLeft > 0) startAutoScroll(-1);
    else stopAutoScroll();
  }

  const allAutoLabels = useMemo(() => {
    const m = new Map<string, AutoLabelData>();
    for (const b of dayData?.bookings ?? []) for (const al of b.auto_labels) m.set(al.code, al);
    return [...m.values()].sort((a, b) => a.sort - b.sort);
  }, [dayData]);

  const allClientTags = useMemo(() => {
    const m = new Map<string, ClientTagData>();
    for (const b of dayData?.bookings ?? []) for (const ct of b.tags) m.set(ct.id, ct);
    return [...m.values()];
  }, [dayData]);

  const allBookingLabels = useMemo(() => {
    const m = new Map<number, BookingLabel>();
    for (const b of dayData?.bookings ?? []) for (const bl of b.labels) m.set(bl.id, bl);
    return [...m.values()].sort((a, b) => a.sort - b.sort);
  }, [dayData]);

  const matchedBids = useMemo(() => {
    if (!dayData || (searchQ.length < 2 && labelFilter.size === 0)) return null;
    const q = searchQ.toLowerCase();
    const qd = searchQ.replace(/\D/g, '');
    const matched = new Set<string>();
    for (const b of dayData.bookings) {
      const name = (b.client?.full_name ?? '').toLowerCase();
      const ph   = (b.client?.phone ?? '').replace(/\D/g, '');
      const ms = searchQ.length < 2 || name.includes(q) || (qd.length >= 2 && ph.includes(qd));
      const ml = labelFilter.size === 0 ||
        b.auto_labels.some(al => labelFilter.has(`al:${al.code}`)) ||
        (b.tags || []).some(ct => labelFilter.has(`ct:${ct.id}`)) ||
        b.labels.some(bl => labelFilter.has(`bl:${bl.id}`));
      if (ms && ml) matched.add(b.id);
    }
    return matched;
  }, [dayData, searchQ, labelFilter]);

  const matchedList = useMemo(() => {
    if (!matchedBids) return [];
    return dayData?.bookings.filter(b => matchedBids.has(b.id))
      .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()) ?? [];
  }, [matchedBids, dayData]);

  const dateRef = useRef(date);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  dateRef.current = date;

  const loadDay = useCallback(async (d: string, quiet = false) => {
    const cacheKey = `cca:${userNameRef.current}:schedule:${d}`;
    if (!quiet) {
      setLoading(true);
      try { const s = localStorage.getItem(cacheKey); if (s) setDayData(JSON.parse(s) as DayData); } catch {}
    }
    if (abortRef.current && !quiet) abortRef.current.abort();
    const ctrl = new AbortController();
    if (!quiet) abortRef.current = ctrl;
    try {
      const r = await fetch(`/kviz/api/crm/schedule/day?date=${d}`, { credentials: 'include', signal: ctrl.signal });
      const data = await r.json().catch(() => ({}));
      if (!quiet) setLoading(false);
      if (r.ok) {
        if (!quiet && d === dateRef.current) setDayData(data as DayData);
        try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch {}
      } else if (!quiet) {
        toast.error((data as { error: string }).error || 'Не удалось загрузить расписание');
      }
    } catch (e: unknown) {
      if (!quiet) setLoading(false);
      if (e instanceof Error && e.name !== 'AbortError') {
        if (!quiet) toast.error('Не удалось загрузить расписание');
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      loadDay(date);
      setNotesCount(0);
      const prev = new Date(new Date(date).getTime() - 86400_000).toISOString().slice(0, 10);
      const next = new Date(new Date(date).getTime() + 86400_000).toISOString().slice(0, 10);
      loadDay(prev, true);
      loadDay(next, true);
    }, 200);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [date, loadDay]);

  useLive(['schedule'], (e) => {
    const evDate = e?.date;
    if (!evDate || evDate === date) loadDay(date);
  });
  useLive(['service'], () => { loadDay(date); });
  useEffect(() => { const t = setInterval(() => setNowTick(n => n + 1), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => { const t = setInterval(loadOverdueBookings, 60_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    fetch('/kviz/api/crm/ad-sources', { credentials: 'include' }).then(r => r.json()).then(d => { if (Array.isArray(d)) setAdSources(d); }).catch(() => {});
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { setSearchQ(''); setNearbyOpen(false); setLabelMenuOpen(false); }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target || (e.target as HTMLElement).tagName === 'BODY') {
        if (e.key === 'ArrowLeft')  setDate(d => new Date(new Date(d).getTime() - 86400_000).toISOString().slice(0, 10));
        if (e.key === 'ArrowRight') setDate(d => new Date(new Date(d).getTime() + 86400_000).toISOString().slice(0, 10));
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (searchQ.length < 2) { setNearbyBkgs([]); setNearbyOpen(false); return; }
    if (nearbyTimer.current) clearTimeout(nearbyTimer.current);
    nearbyTimer.current = window.setTimeout(async () => {
      const r = await fetch(`/kviz/api/crm/schedule/client-bookings?search=${encodeURIComponent(searchQ)}`, { credentials: 'include' });
      if (r.ok) { const d = await r.json() as NearbyBooking[]; setNearbyBkgs(d); setNearbyOpen(d.length > 0); }
    }, 250);
    return () => { if (nearbyTimer.current) clearTimeout(nearbyTimer.current); };
  }, [searchQ]);

  function saveLabelFilter(next: Set<string>) {
    setLabelFilter(next);
    try { localStorage.setItem('sched-label-filter', JSON.stringify([...next])); } catch {}
  }

  function goMatch(dir: 1 | -1) {
    if (!matchedList.length) return;
    const idx = (searchIdx + dir + matchedList.length) % matchedList.length;
    setSearchIdx(idx);
    document.querySelector<HTMLElement>(`[data-bid="${matchedList[idx]!.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function saveBlockCfg(tc: string, cfg: Partial<{ showCancelled: boolean; showRepair: boolean; extraVirtual: 0 | 1 | 2 | 3 | 4 | 5 }>) {
    setBlockCfg(prev => {
      const defaults = { showCancelled: false, showRepair: false, extraVirtual: 0 as const };
      const next = { ...prev, [tc]: { ...defaults, ...prev[tc], ...cfg } };
      try { localStorage.setItem('sched-block-cfg', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  const today = todayISO();
  const isPast = date < today;
  const prevDateStr = new Date(new Date(date).getTime() - 86400_000).toISOString().slice(0, 10);
  const nextDateStr = new Date(new Date(date).getTime() + 86400_000).toISOString().slice(0, 10);
  function fmtNavDate(d: string) { const [,m,dd] = d.split('-'); return `${dd}.${m}`; }

  return (
    <div style={SS.page} onClick={() => { if (cfgOpen) setCfgOpen(null); if (labelMenuOpen) setLabelMenuOpen(false); }}>
      {/* Date navigation */}
      <div style={SS.dateNav}>
        <Tip id="schedule.nav.arrow"><button style={SS.navBtn} onClick={() => setDate(prevDateStr)}>← {fmtNavDate(prevDateStr)}</button></Tip>
        <button style={{ ...SS.navBtn, ...(date === today ? SS.navBtnActive : {}) }} onClick={() => setDate(today)}>Сегодня</button>
        <button style={SS.navBtn} onClick={() => setDate(nextDateStr)}>{fmtNavDate(nextDateStr)} →</button>
        <input type="date" value={date} onChange={e => setDate(e.target.value)} style={SS.dateInput} />
        <span style={SS.dateLabel}>{(() => { const s = fmtWeekday(date); return s.charAt(0).toUpperCase() + s.slice(1); })()}</span>
        {loading && <span style={{ fontSize: 12, color: 'var(--text-3)', marginLeft: 8 }}>загрузка…</span>}
        {/* Client search */}
        <div style={{ position: 'relative' }}>
          <input
            type="search" placeholder="Поиск клиента…" value={searchQ}
            onChange={e => { setSearchQ(e.target.value); setSearchIdx(0); }}
            onFocus={() => { if (nearbyBkgs.length > 0) setNearbyOpen(true); }}
            onBlur={() => window.setTimeout(() => setNearbyOpen(false), 200)}
            style={{ ...SS.dateInput, width: 170, paddingRight: searchQ ? 24 : 8 }}
          />
          {searchQ && (
            <button onClick={() => { setSearchQ(''); setNearbyOpen(false); }}
              style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 2, fontSize: 14, lineHeight: 1 }}>
              ✕
            </button>
          )}
          {nearbyOpen && nearbyBkgs.length > 0 && (
            <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,.12)', minWidth: 280, maxHeight: 320, overflowY: 'auto', marginTop: 4 }}>
              <div style={{ padding: '5px 12px', fontSize: 11, color: 'var(--text-3,#94a3b8)', fontWeight: 700, borderBottom: '1px solid var(--border)', textTransform: 'uppercase' }}>Ближайшие записи</div>
              {nearbyBkgs.map(b => (
                <div key={b.id}
                  style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--border)', fontSize: 13 }}
                  onMouseDown={() => { setDate(b.booking_date); setNearbyOpen(false); setSearchQ(b.client?.full_name ?? searchQ); }}>
                  <div style={{ fontWeight: 600 }}>{b.client?.full_name}</div>
                  <div style={{ color: 'var(--text-2)', fontSize: 12 }}>{b.booking_date} · {b.device_type_code}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        {matchedBids !== null && matchedList.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--text-2)' }}>
            <span>{Math.min(searchIdx + 1, matchedList.length)} из {matchedList.length}</span>
            <button style={SS.navBtn} title="Предыдущее" onClick={() => goMatch(-1)}>↑</button>
            <button style={SS.navBtn} title="Следующее" onClick={() => goMatch(1)}>↓</button>
          </div>
        )}
        {/* Label filter */}
        <div style={{ position: 'relative' }}>
          <button
            style={{ ...SS.navBtn, ...(labelFilter.size > 0 ? SS.navBtnActive : {}) }}
            onClick={e => { e.stopPropagation(); setLabelMenuOpen(o => !o); }}>
            Метки{labelFilter.size > 0 ? ` (${labelFilter.size})` : ' ▾'}
          </button>
          {labelMenuOpen && (
            <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,.12)', minWidth: 220, maxHeight: 400, overflowY: 'auto', marginTop: 4, padding: 8 }}
              onClick={e => e.stopPropagation()}>
              {/* Show-plan toggle */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 4px 6px', marginBottom: 4, borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                <span>Показывать пакет</span>
                <input type="checkbox" checked={uiPrefs.show_plan !== false}
                  onChange={e => void saveUiPref({ show_plan: e.target.checked })}
                  style={{ accentColor: 'var(--primary)' }} />
              </div>
              {allAutoLabels.length > 0 && (
                <>
                  <div style={{ fontSize: 10, color: 'var(--text-3,#94a3b8)', fontWeight: 700, padding: '2px 4px 4px', textTransform: 'uppercase' }}>Автометки</div>
                  {allAutoLabels.map(al => {
                    const key = `al:${al.code}`;
                    return (
                      <label key={key} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px', cursor: 'pointer', fontSize: 13 }}>
                        <input type="checkbox" checked={labelFilter.has(key)} onChange={e => { const n = new Set(labelFilter); e.target.checked ? n.add(key) : n.delete(key); saveLabelFilter(n); }} />
                        <span style={{ width: 10, height: 10, borderRadius: '50%', background: al.color, flexShrink: 0 }} />
                        {al.name}
                      </label>
                    );
                  })}
                </>
              )}
              {allClientTags.length > 0 && (
                <>
                  <div style={{ fontSize: 10, color: 'var(--text-3,#94a3b8)', fontWeight: 700, padding: '6px 4px 4px', textTransform: 'uppercase' }}>Теги клиентов</div>
                  {allClientTags.map(ct => {
                    const key = `ct:${ct.id}`;
                    return (
                      <label key={key} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px', cursor: 'pointer', fontSize: 13 }}>
                        <input type="checkbox" checked={labelFilter.has(key)} onChange={e => { const n = new Set(labelFilter); e.target.checked ? n.add(key) : n.delete(key); saveLabelFilter(n); }} />
                        <span style={{ width: 10, height: 10, borderRadius: '50%', background: ct.color, flexShrink: 0 }} />
                        {ct.name}
                      </label>
                    );
                  })}
                </>
              )}
              {allBookingLabels.length > 0 && (
                <>
                  <div style={{ fontSize: 10, color: 'var(--text-3,#94a3b8)', fontWeight: 700, padding: '6px 4px 4px', textTransform: 'uppercase' }}>Этикетки записи</div>
                  {allBookingLabels.map(bl => {
                    const key = `bl:${bl.id}`;
                    return (
                      <label key={key} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px', cursor: 'pointer', fontSize: 13 }}>
                        <input type="checkbox" checked={labelFilter.has(key)} onChange={e => { const n = new Set(labelFilter); e.target.checked ? n.add(key) : n.delete(key); saveLabelFilter(n); }} />
                        <span style={{ width: 10, height: 10, borderRadius: 2, background: bl.color, flexShrink: 0 }} />
                        {bl.name}
                      </label>
                    );
                  })}
                </>
              )}
              {labelFilter.size > 0 && (
                <button style={{ ...SS.smallBtn, width: '100%', marginTop: 8 }} onClick={() => saveLabelFilter(new Set())}>Сбросить фильтр</button>
              )}
            </div>
          )}
        </div>
        <select
          value={uiPrefs.schedule_view}
          onChange={e => void saveUiPref({ schedule_view: e.target.value as UiPrefs['schedule_view'] })}
          style={{ ...SS.dateInput, fontSize: 12, cursor: 'pointer' }}
          title="Вид расписания">
          <option value="default">Обычный</option>
          <option value="dynamic">Динамичный</option>
          <option value="wide">Широкий</option>
        </select>
        <button style={{ ...SS.navBtn, marginLeft: 'auto' }}
          onClick={() => notesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
          💬 Заметки{notesCount > 0 ? ` (${notesCount})` : ''}
        </button>
      </div>

      {/* Special day note (open but with note) */}
      {dayData && dayData.is_open !== false && dayData.special_day?.note && (
        <div style={{ padding: '5px 16px', background: 'var(--warning-soft,#fef9c3)', borderBottom: '1px solid var(--warning,#fbbf24)', fontSize: 13, color: 'var(--text)', flexShrink: 0 }}>
          {dayData.special_day.note}
        </div>
      )}
      {/* Closed day */}
      {dayData && dayData.is_open === false && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 15, color: 'var(--text-2)' }}>
          <span>Филиал в этот день не работает</span>
          {dayData.special_day?.note && <span style={{ fontSize: 13, color: 'var(--text-3,#94a3b8)' }}>{dayData.special_day.note}</span>}
        </div>
      )}

      {/* No devices in the active branch (wrong / archived branch selected) */}
      {dayData && dayData.is_open !== false && dayData.blocks.length === 0 && (
        <div style={{ padding: '10px 16px', background: 'var(--warning-soft,#fef9c3)', borderBottom: '1px solid var(--warning,#fbbf24)', fontSize: 13, color: 'var(--text)', flexShrink: 0 }}>
          В филиале «{dayData.branch ? [dayData.branch.short_code, dayData.branch.name].filter(Boolean).join(' ') || dayData.branch.id : '—'}» нет аппаратов{dayData.branch && !dayData.branch.is_active ? ' (филиал в архиве или удалён)' : ''}. Проверьте филиал в профиле (кружок справа вверху) или аппараты в Настройках.
        </div>
      )}

      {/* Blocks + Notes */}
      {dayData && dayData.is_open !== false && (
        <div className="sched-scroll" ref={schedScrollRef} style={SS.blocksWrap} onMouseMove={onSchedMouseMove} onMouseLeave={stopAutoScroll}>
          <div className="sched-blocks" style={SS.blocksRow}>
          {(() => {
            const isWide    = uiPrefs.schedule_view === 'wide';
            const isDynamic = uiPrefs.schedule_view === 'dynamic';
            const devW = isWide ? WIDE_DEV_W : DEV_W;
            return dayData.blocks.map(block => {
            const cfg = blockCfg[block.type_code] || { showCancelled: false, showRepair: false, extraVirtual: 0 };
            const slots = getSlots(dayData.day_start, dayData.day_end, block.grid_step_minutes);
            const dayStartMins = strToMins(dayData.day_start);
            const dayEndMins   = strToMins(dayData.day_end);
            const bodyH = (dayEndMins - dayStartMins) * PX_PER_MIN;
            const lastSlotEndMins = dayStartMins + slots.length * block.grid_step_minutes;
            const grayH = Math.max(0, (dayEndMins - lastSlotEndMins) * PX_PER_MIN);
            const rowH  = block.grid_step_minutes * PX_PER_MIN;
            const nowTop = date === today ? nowLineOffset(dayData.day_start) : null;
            void nowTick;

            const realDevices = block.devices.filter(d => d.status === 'working' || !!d.blocked_at || (cfg.showRepair && d.status !== 'disabled'));
            const virtDevices = block.virtual_devices ?? [];

            // Virtual columns: show extraVirtual, plus always show if has booking today
            const extraCount = cfg.extraVirtual as number;
            const hasBookingOnVirt = (vd: VirtualDevice) => dayData.bookings.some(b => b.device_id === vd.id);
            const shownVirtual = virtDevices.filter((vd, idx) => idx < extraCount || hasBookingOnVirt(vd));

            const bkgs = dayData.bookings.filter(b =>
              b.device_type_code === block.type_code &&
              (cfg.showCancelled || !['cancelled', 'late_cancel'].includes(b.status))
            );

            // Add extra time marks for bookings at non-grid times
            const slotSet = new Set(slots);
            const extraTimes = [...new Set(bkgs.map(b => minsToStr(bookingTimeMins(b.starts_at))))]
              .filter(t => { const m = strToMins(t); return !slotSet.has(t) && m >= dayStartMins && m < dayEndMins; });
            const allMarks = [...slots, ...extraTimes].sort((a, b) => strToMins(a) - strToMins(b));
            const getMarkH = (idx: number) => idx < allMarks.length - 1
              ? (strToMins(allMarks[idx + 1]) - strToMins(allMarks[idx])) * PX_PER_MIN
              : (dayEndMins - strToMins(allMarks[idx])) * PX_PER_MIN;

            const totalCols = realDevices.length + shownVirtual.length;
            const blockMinW = isDynamic ? 0 : TIME_W + totalCols * devW;
            // Dynamic mode: block weight = occupied columns (columns with bookings)
            const occupiedCols = [...realDevices, ...shownVirtual].filter(dev => bkgs.some(b => b.device_id === dev.id)).length;

            return (
              <div key={block.type_code} className="sched-block"
                style={{ ...SS.block, flex: isDynamic ? (occupiedCols > 0 ? `${occupiedCols} 1 0` : '0 0 auto') : isWide ? '0 0 auto' : `${totalCols} 1 0`, ...(isDynamic ? { minWidth: 0 } : isWide ? {} : { minWidth: blockMinW }) }}>
                {/* Header */}
                <div style={SS.blockHdr}>
                  <span style={{ ...SS.blockTitle, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{block.name.toUpperCase()}</span>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexShrink: 0 }}>
                    {/* Calendar+ for free-time booking */}
                    <button
                      style={{ ...SS.hdrBtn, opacity: (!canBook || isPast) ? 0.4 : 1, cursor: (!canBook || isPast) ? 'default' : 'pointer' }}
                      title={!canBook ? 'Нет права записи' : isPast ? 'Запись на прошедший день недоступна' : 'Запись на любое время'}
                      disabled={!canBook || isPast}
                      onClick={e => { e.stopPropagation(); if (canBook && !isPast) setFormCtx({ type_code: block.type_code, freeTime: true }); }}
                    >
                      <CalendarPlus size={14} />
                    </button>
                    {/* Settings */}
                    <div style={{ position: 'relative' }}>
                      <button style={SS.hdrBtn} title="Настройки блока" onClick={e => { e.stopPropagation(); setCfgOpen(cfgOpen === block.type_code ? null : block.type_code); }}>
                        <SlidersHorizontal size={14} />
                      </button>
                      {cfgOpen === block.type_code && (
                        <div style={SS.popover} onClick={e => e.stopPropagation()}>
                          {/* Virtual device columns */}
                          {virtDevices.length > 0 && (
                            <div style={{ marginBottom: 8 }}>
                              <div style={{ fontSize: 11, color: 'var(--text-2)', marginBottom: 4, fontWeight: 600 }}>Доп. аппараты:</div>
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {([1, 2, 3, 4, 5] as const).filter(n => n <= virtDevices.length).map(n => (
                                  <button key={n} style={{ ...SS.smallBtn, ...(extraCount === n ? { background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)' } : {}) }}
                                    onClick={() => saveBlockCfg(block.type_code, { extraVirtual: n })}>+{n}</button>
                                ))}
                                <button style={{ ...SS.smallBtn, ...(extraCount === 0 ? { background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)' } : {}) }}
                                  onClick={() => saveBlockCfg(block.type_code, { extraVirtual: 0 })}>Скрыть</button>
                              </div>
                            </div>
                          )}
                          <label style={SS.checkLabel}>
                            <input type="checkbox" checked={cfg.showCancelled} onChange={e => saveBlockCfg(block.type_code, { showCancelled: e.target.checked })} />
                            Показывать отменённые
                          </label>
                          <label style={SS.checkLabel}>
                            <input type="checkbox" checked={cfg.showRepair} onChange={e => saveBlockCfg(block.type_code, { showRepair: e.target.checked })} />
                            Аппараты в ремонте
                          </label>
                        </div>
                      )}
                    </div>
                    <button style={{ ...SS.hdrBtn, background: 'var(--danger)', color: '#fff', fontWeight: 700 }} title="Список клиентов" onClick={e => { e.stopPropagation(); setSmsBlock(block.type_code); }}>SMS</button>
                  </div>
                </div>

                {/* Grid — flex layout: time column + device columns */}
                <div style={{ overflow: 'visible' }}>
                  <div style={{ display: 'flex', ...(isDynamic ? {} : { minWidth: blockMinW }), position: 'relative' }}>

                    {/* Time column */}
                    <div style={{ width: TIME_W, flexShrink: 0, position: 'sticky', left: 0, zIndex: 3, background: 'var(--surface)' }}>
                      {/* Column header */}
                      <div style={{ ...SS.cellHdr, background: 'var(--surface-2,#f8fafc)', borderRight: '1px solid var(--border)', borderBottom: '1px solid var(--border)' }}>Время</div>
                      {/* Slot rows (includes extra time marks for non-grid bookings) */}
                      {allMarks.map((s, i) => (
                        <div key={s} style={{ height: getMarkH(i), display: 'flex', alignItems: 'flex-start', justifyContent: 'flex-start', paddingTop: 2, paddingLeft: 4, boxSizing: 'border-box', borderBottom: slotSet.has(s) ? '1px solid var(--border)' : '1px dashed var(--border)', borderRight: '1px solid var(--border)', fontSize: 10, color: slotSet.has(s) ? 'var(--text-2)' : 'var(--text-3,#94a3b8)', fontWeight: 600, background: 'var(--surface)' }}>
                          {s}
                        </div>
                      ))}
                      {/* Closing time label */}
                      <div style={{ height: HDR_H, display: 'flex', alignItems: 'center', justifyContent: 'flex-start', paddingLeft: 4, boxSizing: 'border-box', borderTop: '2px solid var(--border)', borderRight: '1px solid var(--border)', fontSize: 10, color: 'var(--text-2)', fontWeight: 700, background: 'var(--surface)' }}>
                        {dayData.day_end}
                      </div>
                    </div>

                    {/* Device columns (real + virtual) */}
                    {[
                      ...realDevices.map(d => ({ ...d, isVirtual: false })),
                      ...shownVirtual.map(d => ({ ...d, status: 'working' as const, session_minutes: null, isVirtual: true })),
                    ].map((dev, _devIdx) => {
                      const isVirt = dev.isVirtual;
                      const isRepair = !isVirt && dev.status !== 'working' && !dev.blocked_at;
                      const hasActiveLabels = (dev.labels ?? []).length > 0;
                      const hasSnoozedLabels = (dev.snoozed_labels ?? []).length > 0;
                      const isBlocked = !isVirt && !!dev.blocked_at && hasActiveLabels;
                      const isSnoozedOnly = !isVirt && !!dev.blocked_at && !hasActiveLabels && hasSnoozedLabels;
                      const devBookings = bkgs.filter(b => b.device_id === dev.id);
                      const colBg = isVirt
                        ? 'repeating-linear-gradient(45deg, var(--surface) 0px, var(--surface) 6px, var(--surface-muted) 6px, var(--surface-muted) 12px)'
                        : isBlocked
                          ? 'repeating-linear-gradient(45deg, var(--surface-3) 0px, var(--surface-3) 6px, var(--surface-2) 6px, var(--surface-2) 12px)'
                          : isRepair ? 'var(--surface-muted)' : 'var(--surface)';
                      const cellBorder = isVirt ? '1px dashed var(--border)' : '1px solid var(--border)';
                      const colNeedsWidth = devBookings.length > 0 || isBlocked || isSnoozedOnly;

                      return (
                        <div key={dev.id} style={{
                          flex: isDynamic
                            ? (colNeedsWidth ? '1 1 0' : '0 0 44px')
                            : isWide ? `0 0 ${devW}px` : `1 1 ${devW}px`,
                          minWidth: isDynamic ? (colNeedsWidth ? devW : 44) : undefined, position: 'relative',
                        }}>
                          {/* Column header */}
                          <div style={{
                            ...SS.cellHdr,
                            background: isBlocked ? 'var(--surface-3)' : (isRepair || isVirt) ? 'var(--surface-muted)' : 'var(--surface-2)',
                            color: (isRepair || isBlocked) ? 'var(--text-3)' : 'var(--text)',
                            borderRight: cellBorder,
                            borderBottom: '1px solid var(--border)',
                            gap: 2, overflow: 'hidden',
                          }}>
                            {isVirt
                              ? (isDynamic && !devBookings.length)
                                ? <span style={{ fontWeight: 700, fontSize: 9 }}>{dev.number}</span>
                                : <><span style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 1, minWidth: 0 }}>Доп. {dev.number}</span><span style={{ fontSize: 9, fontWeight: 400, color: 'var(--text-3)', flexShrink: 0 }}>сверх</span></>
                              : (isDynamic && !colNeedsWidth)
                                ? <>
                                    <span style={{ fontWeight: 700, fontSize: 9, flexShrink: 0 }} title={`${block.name} ${dev.number}`}>{dev.number}</span>
                                    {!isVirt && canServiceView && (dev.labels ?? []).length > 0 && (
                                      <span style={{ cursor: 'pointer', flexShrink: 0 }} onClick={e => { e.stopPropagation(); setDeviceLabelModal(dev.id); }} title={(dev.labels ?? []).map((lb: any) => lb.name).join(', ')}>
                                        {(dev.labels as any[])[0]?.emoji
                                          ? <span style={{ fontSize: 10, background: (dev.labels as any[])[0].color + '33', borderRadius: 3, padding: '0 1px' }}>{(dev.labels as any[])[0].emoji}</span>
                                          : <span style={{ width: 8, height: 8, borderRadius: '50%', background: (dev.labels as any[])[0].color, display: 'inline-block' }} />}
                                      </span>
                                    )}
                                  </>
                                : <>
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 1, minWidth: 0 }} title={`${block.name} ${dev.number}`}>{block.short_name || block.type_code.toLowerCase()} {dev.number}</span>
                                    {isRepair && <span style={{ fontSize: 9, fontWeight: 400, flexShrink: 0 }}>Ремонт</span>}
                                    {isBlocked && <Tip id="schedule.device_blocked"><span style={{ fontSize: 9, fontWeight: 600, color: 'var(--danger)', flexShrink: 0, cursor: 'pointer' }} onClick={e => { e.stopPropagation(); if (canServiceView) setDeviceLabelModal(dev.id); }}>🔒 ТО</span></Tip>}
                                    {isSnoozedOnly && (
                                      <Tip id="schedule.device_snooze">
                                        <span style={{ fontSize: 9, opacity: 0.6, flexShrink: 0, cursor: 'pointer' }}
                                          onClick={e => { e.stopPropagation(); if (canServiceView) setDeviceLabelModal(dev.id); }}
                                          title={(dev.snoozed_labels ?? []).map((sl: any) => `снято до ${new Date(sl.until).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`).join('; ')}>
                                          ⏰ до {new Date((dev.snoozed_labels ?? [])[0]?.until ?? 0).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                                        </span>
                                      </Tip>
                                    )}
                                    {!isVirt && canServiceView && (dev.labels ?? []).length > 0 && (
                                      <span style={{ display: 'flex', gap: 2, flexShrink: 0, cursor: 'pointer' }}
                                        onClick={e => { e.stopPropagation(); setDeviceLabelModal(dev.id); }}
                                        title={(dev.labels ?? []).map((lb: any) => lb.name).join(', ')}>
                                        {(dev.labels as any[]).slice(0, 2).map((lb: any) => (
                                          <Tip key={lb.id} id="schedule.device.label-dot">
                                            {lb.emoji
                                              ? <span style={{ fontSize: 11, background: lb.color + '33', borderRadius: 3, padding: '0 2px' }}>{lb.emoji}</span>
                                              : <span style={{ width: 8, height: 8, borderRadius: '50%', background: lb.color, display: 'inline-block' }} />}
                                          </Tip>
                                        ))}
                                        {(dev.labels as any[]).length > 2 && <span style={{ fontSize: 9, color: 'var(--text-3)' }}>+{(dev.labels as any[]).length - 2}</span>}
                                      </span>
                                    )}
                                  </>
                            }
                          </div>

                          {/* Slot click rows (includes extra time marks for non-grid bookings) */}
                          {allMarks.map((s, i) => (
                            <div key={s}
                              style={{ height: getMarkH(i), background: colBg, borderBottom: slotSet.has(s) ? cellBorder : `1px dashed ${isVirt ? 'var(--border)' : 'var(--border)'}`, borderRight: cellBorder, boxSizing: 'border-box', cursor: (!isRepair && canBook && !isPast) ? 'pointer' : 'default' }}
                              onClick={() => {
                                if (!isVirt && isBlocked) { toast.info('Аппарат закрыт на обслуживание'); return; }
                                if (!isRepair && canBook && !isPast) {
                                  setFormCtx({ type_code: block.type_code, slot: s, device_id: dev.id, isVirtualDevice: isVirt, freeTime: !slotSet.has(s) ? true : undefined });
                                }
                              }}
                            />
                          ))}

                          {/* Closing line */}
                          <div style={{ height: HDR_H, background: 'var(--surface-2,#f8fafc)', borderTop: '2px solid var(--border)', borderRight: cellBorder, boxSizing: 'border-box' }} />

                          {/* Booking overlay — absolute, starts right after column header */}
                          <div style={{ position: 'absolute', top: HDR_H, left: 0, right: 0, height: bodyH, pointerEvents: 'none', zIndex: 2 }}>
                            {devBookings.map(b => {
                              const startMins = bookingTimeMins(b.starts_at);
                              const dur = bookingDurationMins(b);
                              const top = (startMins - dayStartMins) * PX_PER_MIN;
                              const height = Math.max(18, dur * PX_PER_MIN - 1);
                              const isNonSlot = !slots.includes(minsToStr(startMins));
                              return (
                                <ContextMenu.Root key={b.id}>
                                  <ContextMenu.Trigger asChild>
                                    <div
                                      data-bid={b.id}
                                      style={{ position: 'absolute', top, left: 3, right: 3, height, zIndex: 1, pointerEvents: 'auto', cursor: 'pointer',
                                        ...(matchedBids !== null ? { opacity: matchedBids.has(b.id) ? 1 : 0.2, outline: matchedBids.has(b.id) ? '2px solid var(--primary)' : 'none', borderRadius: 4 } : {}),
                                      }}
                                      title="ЛКМ — открыть, ПКМ — меню"
                                      onClick={e => { e.stopPropagation(); setDetail(b); }}
                                    >
                                      <BookingCard b={b} showTime={isNonSlot} isWide={isWide} showPlan={uiPrefs.show_plan !== false} onStatusChange={() => loadDay(date)} trialColor={trialColor} />
                                    </div>
                                  </ContextMenu.Trigger>
                                  <ContextMenu.Portal>
                                    <ContextMenu.Content style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 4, minWidth: 200, boxShadow: '0 4px 16px rgba(0,0,0,.12)', zIndex: 2000, fontFamily: "'Manrope',system-ui,sans-serif", fontSize: 13, color: 'var(--text)' }}>
                                      <ContextMenu.Item style={SS.cmItem} onSelect={() => setClientPopupId(b.client_id)}>Карточка клиента</ContextMenu.Item>
                                      <ContextMenu.Item style={SS.cmItem} onSelect={() => openDietReport(b.client_id)}>Отчёт диетолога</ContextMenu.Item>
                                      <ContextMenu.Item style={SS.cmItem} onSelect={() => openClientLead(b.client_id)}>Заявка в воронке</ContextMenu.Item>
                                      <ContextMenu.Separator style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
                                      <ContextMenu.Item style={SS.cmItem} onSelect={() => setDetail(b)}>Открыть запись</ContextMenu.Item>
                                    </ContextMenu.Content>
                                  </ContextMenu.Portal>
                                </ContextMenu.Root>
                              );
                            })}
                          </div>

                          {/* Now line */}
                          {nowTop !== null && nowTop >= 0 && nowTop <= bodyH && (
                            <div style={{ position: 'absolute', left: 0, right: 0, top: HDR_H + nowTop, height: 2, background: 'var(--primary)', zIndex: 10, pointerEvents: 'none' }} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          }); })()}
          </div>
          <NotesPanel date={date} panelRef={notesRef} onCountChange={setNotesCount} />
        </div>
      )}

      {/* Panels / modals */}
      {formCtx && canBook && dayData && (
        <BookingFormPanel ctx={formCtx} date={date} dayData={dayData} displayName={display_name}
          onClose={() => setFormCtx(null)} onDone={() => { setFormCtx(null); loadDay(date); }} />
      )}
      {detail && dayData && (
        <BookingDetailModal booking={detail} allBookings={dayData.bookings}
          canBook={canBook} canAttend={canAttend} canReschedule={canReschedule} canCancelEarly={canCancelEarly} isAdmin={isAdmin}
          onClose={() => setDetail(null)}
          onDone={(ch) => { if (ch) loadDay(date); setDetail(null); }}
          onRefresh={() => loadDay(date)}
          onClientPopup={() => { setClientPopupId(detail.client_id); setDetail(null); }}
          onOpenClientLead={(cid) => { setDetail(null); openClientLead(cid); }}
          onOpenDietReport={(cid) => { setDetail(null); openDietReport(cid); }} />
      )}
      {smsBlock && dayData && (
        <SmsDialog type_code={smsBlock}
          bookings={dayData.bookings.filter(b => b.device_type_code === smsBlock && ['booked','confirmed','attended'].includes(b.status))}
          onClose={() => setSmsBlock(null)} />
      )}

      {/* Client popup (RMB or button) */}
      {clientPopupId && (
        <div style={SS.overlay} onClick={() => setClientPopupId(null)}>
          <div onClick={e => e.stopPropagation()} style={{ maxWidth: '95vw', maxHeight: '92vh', overflowY: 'auto', borderRadius: 12 }}>
            <ClientPopup
              clientId={clientPopupId}
              adSources={adSources}
              role={role}
              onClose={() => setClientPopupId(null)}
              onEdit={() => { setClientPopupId(null); navigate(`/crm/clients#client=${clientPopupId}`); }}
            />
          </div>
        </div>
      )}

      {/* Create lead modal */}
      {leadModalClientId && (
        <div style={SS.overlay} onClick={() => setLeadModalClientId(null)}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, padding: 24, minWidth: 300, maxWidth: 400, fontFamily: "'Manrope',system-ui,sans-serif" }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>У клиента нет карточки</div>
            {leadModalFunnels.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>Воронка</label>
                <select value={leadModalSelFunnel} onChange={e => setLeadModalSelFunnel(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, background: 'var(--surface)' }}>
                  {leadModalFunnels.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button style={{ ...SS.smallBtn }} onClick={() => setLeadModalClientId(null)}>Отмена</button>
              <button style={{ ...SS.smallBtn, background: 'var(--primary)', color: '#fff' }} disabled={leadModalBusy} onClick={async () => {
                setLeadModalBusy(true);
                const { ok, data } = await apiJ('POST', '/kviz/api/crm/leads', { client_id: leadModalClientId, funnel_id: leadModalSelFunnel });
                setLeadModalBusy(false);
                if (!ok) { toast.error((data as { error: string }).error || 'Ошибка'); return; }
                const newLead = data as { id: string; funnel_id: string };
                setLeadModalClientId(null);
                window.parent?.postMessage({ type: 'open-funnel', path: `/kviz/crm/funnel?funnel_id=${newLead.funnel_id}&lead_id=${newLead.id}` }, location.origin);
              }}>Создать карточку</button>
            </div>
          </div>
        </div>
      )}

      {/* Assign dietitian modal */}
      {dietModalClientId && (
        <div style={SS.overlay} onClick={() => setDietModalClientId(null)}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, padding: 24, minWidth: 300, maxWidth: 400, fontFamily: "'Manrope',system-ui,sans-serif" }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 16 }}>Диетолог не назначен</div>
            {dietModalUsers.length > 0 ? (
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>Диетолог</label>
                <select value={dietModalSelUser} onChange={e => setDietModalSelUser(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, background: 'var(--surface)' }}>
                  {dietModalUsers.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
                </select>
              </div>
            ) : <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 12 }}>Нет пользователей с ролью диетолога</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button style={{ ...SS.smallBtn }} onClick={() => setDietModalClientId(null)}>Отмена</button>
              {dietModalSelUser && (
                <button style={{ ...SS.smallBtn, background: 'var(--primary)', color: '#fff' }} disabled={dietModalBusy} onClick={async () => {
                  setDietModalBusy(true);
                  const { ok, data } = await apiJ('PATCH', `/kviz/api/crm/clients/${dietModalClientId}`, { dietitian_user_id: dietModalSelUser });
                  setDietModalBusy(false);
                  if (!ok) { toast.error((data as { error: string }).error || 'Ошибка'); return; }
                  const cid = dietModalClientId;
                  setDietModalClientId(null);
                  window.parent?.postMessage({ type: 'open-reports', path: `/kviz/reports?section=dietitian&client_id=${cid}` }, location.origin);
                }}>Назначить и открыть отчёт</button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Noshow popup: minimized badge ── */}
      {noshowMinimized && overdueBookings.length > 0 && (
        <div onClick={() => setNoshowMinimized(false)} style={{
          position: 'fixed', bottom: 20, right: 20, zIndex: 310,
          background: 'var(--primary)', color: '#fff',
          borderRadius: 24, padding: '8px 16px', fontSize: 13, fontWeight: 700,
          cursor: 'pointer', boxShadow: '0 4px 16px rgba(0,0,0,.2)', display: 'flex', gap: 6, alignItems: 'center',
        }}>
          ⏰ Без статуса: {overdueBookings.length}
        </div>
      )}

      {/* ── Noshow popup: main modal ── */}
      {noshowOpen && !noshowMinimized && overdueBookings.length > 0 && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 300, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '48px 16px 16px', overflowY: 'auto' }}>
          <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 500, fontFamily: "'Manrope',system-ui,sans-serif" }}>
            {/* header */}
            <div style={{ background: 'var(--surface)', borderRadius: '12px 12px 0 0', padding: '14px 16px 12px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 800, fontSize: 15 }}>⏰ Записи без статуса ({overdueBookings.length})</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {canMinimizeNoshow && (
                  <button onClick={() => setNoshowMinimized(true)} style={{ ...SS.smallBtn, fontSize: 11 }}>Свернуть</button>
                )}
                <button onClick={() => { setNoshowOpen(false); setNoshowMinimized(false); }} style={{ ...SS.smallBtn, fontSize: 11 }}>✕</button>
              </div>
            </div>
            {/* stacked cards */}
            {overdueBookings.map((bk, i) => {
              const timeStr = new Date(bk.starts_at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Yekaterinburg' });
              const name = bk.crm_clients?.full_name ?? '—';
              const sessInfo = bk.session_no != null && bk.sessions_total != null ? ` · сеанс ${bk.session_no}/${bk.sessions_total}` : '';
              const busy = noshowBusy[bk.group_id];
              return (
                <div key={bk.id} style={{ background: 'var(--surface)', borderTop: i > 0 ? '1px solid var(--border)' : undefined, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const }}>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{timeStr} · {bk.device_type_code}{sessInfo}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button disabled={!!busy} onClick={() => noshowSetStatus(bk, 'attended')}
                      style={{ padding: '5px 12px', border: 'none', borderRadius: 7, background: busy === 'attended' ? 'var(--border)' : 'var(--success)', color: '#fff', fontSize: 12, fontWeight: 700, cursor: busy ? 'default' : 'pointer' }}>
                      {busy === 'attended' ? '...' : 'Пришёл'}
                    </button>
                    <button disabled={!!busy} onClick={() => setNoshowOutcomeBooking(bk)}
                      style={{ padding: '5px 12px', border: 'none', borderRadius: 7, background: busy === 'no_show' ? 'var(--border)' : 'var(--danger)', color: '#fff', fontSize: 12, fontWeight: 700, cursor: busy ? 'default' : 'pointer' }}>
                      {busy === 'no_show' ? '...' : 'Не пришёл'}
                    </button>
                  </div>
                </div>
              );
            })}
            <div style={{ background: 'var(--surface)', borderRadius: '0 0 12px 12px', borderTop: '1px solid var(--border)', padding: '8px 16px', fontSize: 11, color: 'var(--text-3,#94a3b8)', textAlign: 'right' as const }}>
              Обновляется каждую минуту
            </div>
          </div>
        </div>
      )}

      {/* ── Noshow action modal (second level) — shared NoShowOutcome component ── */}
      {noshowOutcomeBooking && (
        <NoShowOutcome
          bookingId={noshowOutcomeBooking.id}
          clientName={noshowOutcomeBooking.crm_clients?.full_name ?? '—'}
          startsAt={noshowOutcomeBooking.starts_at}
          movesCount={noshowOutcomeBooking.moves_count}
          canReschedule={canReschedule}
          onClose={() => setNoshowOutcomeBooking(null)}
          onDone={() => { setNoshowOutcomeBooking(null); loadOverdueBookings(); loadDay(date); }}
        />
      )}

      {deviceLabelModal && (
        <DeviceLabelsModal
          deviceId={deviceLabelModal}
          canEdit={canServiceEdit}
          canStatus={canServiceStatus}
          onClose={() => setDeviceLabelModal(null)}
          onDone={() => { setDeviceLabelModal(null); loadDay(date); }}
        />
      )}
    </div>
  );
}

// ── Device Labels Modal ───────────────────────────────────────────────────────

interface DeviceLabelRow {
  id: string; type_name: string; color: string;
  due_since: string | null; snoozed_until: string | null;
  counted_from: string; days_elapsed: number; days_total: number | null;
  sessions_total: number | null; block_after_hours: number;
}

interface DeviceLabelsDevice {
  id: string; name: string; status: string; blocked_at: string | null; labels: DeviceLabelRow[];
}

function DeviceLabelsModal({ deviceId, canEdit, canStatus, onClose, onDone }: {
  deviceId: string; canEdit: boolean; canStatus: boolean; onClose: () => void; onDone: () => void;
}) {
  const [device, setDevice]           = useState<DeviceLabelsDevice | null>(null);
  const [unblockId, setUnblockId]     = useState<string | null>(null);
  const [unblockComment, setUnblockComment] = useState('');
  const [loading, setLoading]         = useState(false);

  useEffect(() => {
    fetch('/kviz/api/service/devices', { credentials: 'include' })
      .then(r => r.json())
      .then((arr: DeviceLabelsDevice[]) => setDevice(arr.find(d => d.id === deviceId) ?? null));
  }, [deviceId]);

  async function handleDone(labelId: string) {
    setLoading(true);
    const r = await fetch(`/kviz/api/service/labels/${labelId}/done`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    setLoading(false);
    if (r.ok) onDone(); else toast.error((await r.json()).error || 'Ошибка');
  }

  async function handleUnblock() {
    if (!unblockId || !unblockComment.trim()) return;
    setLoading(true);
    const r = await fetch(`/kviz/api/service/labels/${unblockId}/unblock`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment: unblockComment.trim() }),
    });
    setLoading(false);
    if (r.ok) onDone(); else toast.error((await r.json()).error || 'Ошибка');
  }

  if (!device) {
    return (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: 'var(--surface)', borderRadius: 12, padding: 32, fontSize: 14, color: 'var(--text-3)' }}>Загрузка…</div>
      </div>
    );
  }

  if (unblockId) {
    return (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 300, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
        <div style={{ background: 'var(--surface)', borderRadius: '12px 12px 0 0', padding: 20, width: '100%', maxWidth: 480, boxSizing: 'border-box', fontFamily: "'Manrope',system-ui,sans-serif" }}>
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 12 }}>Снять блокировку на 24 часа</div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>Укажите причину — обязательно</div>
          <input autoFocus value={unblockComment} onChange={e => setUnblockComment(e.target.value)}
            placeholder="Причина снятия…"
            style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 7, fontSize: 14, background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box', marginBottom: 12 }} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => { setUnblockId(null); setUnblockComment(''); }}
              style={{ flex: 1, padding: '9px', border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', cursor: 'pointer', fontSize: 13 }}>Отмена</button>
            <Tip id="schedule.device.unblock">
              <button onClick={handleUnblock} disabled={loading || !unblockComment.trim()}
                style={{ flex: 2, padding: '9px', border: 'none', borderRadius: 7, background: 'var(--warning,#f59e0b)', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700, opacity: unblockComment.trim() ? 1 : 0.5 }}>
                {loading ? '…' : 'Снять на сутки'}
              </button>
            </Tip>
          </div>
        </div>
      </div>
    );
  }

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 300, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center' }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: isMobile ? '12px 12px 0 0' : 12, padding: 20, width: '100%', maxWidth: 480, boxSizing: 'border-box', fontFamily: "'Manrope',system-ui,sans-serif", maxHeight: '80dvh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{device.name}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--text-3)' }}>✕</button>
        </div>
        {device.labels.length === 0 && (
          <div style={{ fontSize: 13, color: 'var(--text-3)', padding: '12px 0' }}>Горящих меток нет</div>
        )}
        {device.labels.map(lb => {
          const daysText = lb.days_total ? `${lb.days_elapsed} из ${lb.days_total} дн` : '';
          const isOverdue = !!lb.due_since;
          const isSnoozed = lb.snoozed_until && new Date(lb.snoozed_until) > new Date();
          return (
            <div key={lb.id} style={{ borderRadius: 8, border: `1.5px solid ${lb.color}`, padding: '10px 12px', marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <Tip id="schedule.device.label-dot">
                  <div style={{ width: 12, height: 12, borderRadius: '50%', background: lb.color, flexShrink: 0 }} />
                </Tip>
                <span style={{ fontWeight: 700, fontSize: 14 }}>{lb.type_name}</span>
                {isOverdue && <span style={{ fontSize: 11, color: 'var(--error,#e53e3e)', fontWeight: 600 }}>просрочено</span>}
                {isSnoozed && <span style={{ fontSize: 11, color: 'var(--warning,#f59e0b)', fontWeight: 600 }}>снято до {new Date(lb.snoozed_until!).toLocaleDateString('ru')}</span>}
              </div>
              {daysText && <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>{daysText}</div>}
              {(canEdit || canStatus) && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                  {canEdit && (
                    <Tip id="schedule.device.done">
                      <button onClick={() => handleDone(lb.id)} disabled={loading}
                        style={{ padding: '6px 14px', border: 'none', borderRadius: 6, background: 'var(--primary)', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
                        {loading ? '…' : 'Выполнено'}
                      </button>
                    </Tip>
                  )}
                  {canStatus && (
                    <button onClick={() => { setUnblockId(lb.id); setUnblockComment(''); }}
                      style={{ padding: '6px 14px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', cursor: 'pointer', fontSize: 12 }}>
                      Снять на сутки
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const SS: Record<string, React.CSSProperties> = {
  page:    { height: '100dvh' as unknown as React.CSSProperties['height'], display: 'flex', flexDirection: 'column', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)', overflow: 'hidden' },
  dateNav: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', flexShrink: 0, flexWrap: 'wrap' },
  navBtn:  { padding: '5px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer', fontSize: 13 },
  navBtnActive: { background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)' },
  dateInput: { border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px', fontSize: 13, background: 'var(--surface)', color: 'var(--text)' },
  dateLabel: { fontSize: 14, fontWeight: 600, color: 'var(--text)' },
  blocksWrap: { flex: 1, display: 'flex', flexDirection: 'column' as const, gap: 8, padding: '0 12px 12px', overflowX: 'auto', overflowY: 'auto' },
  blocksRow: { display: 'flex', gap: 8, alignItems: 'flex-start', flexShrink: 0, minWidth: 'max-content' },
  block:   { border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface)', display: 'flex', flexDirection: 'column' },
  blockHdr: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 10px', height: BLK_H, borderBottom: '1px solid var(--border)', background: 'var(--surface-2,#f8fafc)', position: 'sticky', top: 0, zIndex: 4, borderRadius: '10px 10px 0 0', boxSizing: 'border-box', flexShrink: 0 },
  blockTitle: { fontWeight: 800, fontSize: 12, color: 'var(--text)', letterSpacing: 0.5 },
  hdrBtn:  { padding: '0 6px', height: 24, border: '1px solid var(--border)', borderRadius: 5, background: 'var(--surface)', cursor: 'pointer', fontSize: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 2 },
  popover: { position: 'absolute', right: 0, top: '100%', zIndex: 20, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 10, minWidth: 220, boxShadow: '0 4px 16px rgba(0,0,0,.1)' },
  checkLabel: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, cursor: 'pointer', marginBottom: 6 },
  cellHdr: { height: HDR_H, background: 'var(--surface-2,#f8fafc)', fontWeight: 700, fontSize: 10, position: 'sticky', top: BLK_H, zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box' },
  loading: { padding: 40, textAlign: 'center', color: 'var(--text-3,#94a3b8)', fontSize: 14 },
  // Form panel
  panelOverlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 100, display: 'flex', justifyContent: 'flex-end' },
  panel:   { width: 360, maxWidth: '100vw', background: 'var(--surface)', height: '100%', overflowY: 'auto', padding: 16, boxSizing: 'border-box', borderLeft: '1px solid var(--border)' },
  inp:     { width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 14, background: 'var(--surface)', color: 'var(--text)', boxSizing: 'border-box', marginBottom: 6 },
  lbl:     { display: 'block', fontSize: 12, color: 'var(--text-2)', marginBottom: 2, fontWeight: 600 },
  dropdown: { border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', boxShadow: '0 4px 12px rgba(0,0,0,.08)', maxHeight: 200, overflowY: 'auto', marginBottom: 6 },
  dropItem: { padding: '8px 10px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--border)' },
  warn:    { fontSize: 12, color: 'var(--warning,#f59e0b)', background: 'var(--warning-soft,#fef3c7)', padding: '6px 10px', borderRadius: 6, marginBottom: 6 },
  tabBtn:  { padding: '5px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', cursor: 'pointer', fontSize: 12 },
  tabBtnActive: { background: 'var(--primary)', color: '#fff', borderColor: 'var(--primary)' },
  submitBtn: { width: '100%', padding: '10px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 700, cursor: 'pointer', marginTop: 8 },
  smallBtn: { padding: '4px 10px', border: '1px solid var(--border)', borderRadius: 5, background: 'var(--surface)', cursor: 'pointer', fontSize: 12 },
  iconBtn: { padding: '4px 8px', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: 'var(--text-2)' },
  // Modal
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
  modal:   { background: 'var(--surface)', borderRadius: 12, padding: 20, width: '100%', maxWidth: 480, boxShadow: '0 20px 60px rgba(0,0,0,.2)', boxSizing: 'border-box' },
  // Notes
  notesBlock: { border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface)', flexShrink: 0, minWidth: 'calc(100vw - 24px)' },
  notesHdr:   { padding: '8px 12px', borderBottom: '1px solid var(--border)', fontWeight: 700, fontSize: 13, background: 'var(--surface-2,#f8fafc)', borderRadius: '10px 10px 0 0' },
  notesList:  { padding: '8px 12px', maxHeight: 320, overflowY: 'auto' as const },
  noteMsg:    { borderRadius: 8, padding: '8px 10px', marginBottom: 8 },
  noteTextarea: { width: '100%', border: '1px solid var(--border)', borderRadius: 6, padding: '7px 10px', fontSize: 14, fontFamily: 'inherit', resize: 'vertical' as const, boxSizing: 'border-box' as const, minHeight: 54, background: 'var(--surface)', color: 'var(--text)' },
  cmItem: { padding: '7px 12px', borderRadius: 5, cursor: 'pointer', outline: 'none', userSelect: 'none' as const },
};
