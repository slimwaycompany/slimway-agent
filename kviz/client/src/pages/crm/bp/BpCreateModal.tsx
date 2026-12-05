import { useState, useEffect } from 'react';
import { apiGet, apiPost } from '../../../api';
import { toast } from '../../../lib/toast';
import { type BpProcessConfig, DENOMINATIONS, formatMoney } from './BpConfig';

type Shift = Record<string, unknown>;

function yekToday() {
  const d = new Date(Date.now() + 5 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

// ── Denomination counter ──────────────────────────────────────────────────────

function DenomCounter({ counts, onChange }: { counts: Record<number, number>; onChange: (d: Record<number, number>) => void }) {
  const total = DENOMINATIONS.reduce((s, d) => s + d * (counts[d] ?? 0), 0);
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '80px 70px 90px', gap: 4, fontSize: 13, marginBottom: 4 }}>
        <span style={{ color: 'var(--text-2)', fontWeight: 600 }}>Номинал</span>
        <span style={{ color: 'var(--text-2)', fontWeight: 600 }}>Кол-во</span>
        <span style={{ color: 'var(--text-2)', fontWeight: 600 }}>Сумма</span>
      </div>
      {DENOMINATIONS.map(d => (
        <div key={d} style={{ display: 'grid', gridTemplateColumns: '80px 70px 90px', gap: 4, alignItems: 'center', marginBottom: 2 }}>
          <span style={{ fontSize: 13, color: 'var(--text)' }}>{d.toLocaleString('ru')}</span>
          <input type="number" min={0} value={counts[d] ?? ''} onChange={e => {
            const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
            onChange({ ...counts, [d]: v });
          }}
            style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '4px 6px', fontSize: 13, width: '100%', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }} />
          <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{((counts[d] ?? 0) * d).toLocaleString('ru')}</span>
        </div>
      ))}
      <div style={{ marginTop: 8, fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>
        Итого: {formatMoney(total)}
      </div>
    </div>
  );
}

// ── Shift selector for Z-report ───────────────────────────────────────────────

function ZReportForm({ onSubmit, sending }: { onSubmit: (body: Record<string, unknown>) => void; sending: boolean }) {
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [shiftId, setShiftId] = useState('');
  const [counts, setCounts] = useState<Record<number, number>>({});
  const [note, setNote] = useState('');

  useEffect(() => {
    apiGet('/api/bp/shifts/closed-last').then(d => { if (Array.isArray(d)) setShifts(d); });
  }, []);

  const shift = shifts.find(s => String(s.id) === shiftId);
  const expected = shift ? Number(shift.expected_cash ?? 0) : 0;
  const denTotal = DENOMINATIONS.reduce((s, d) => s + d * (counts[d] ?? 0), 0);
  const diff = denTotal - expected;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 4 }}>Смена (кассовая) *</label>
        <select value={shiftId} onChange={e => setShiftId(e.target.value)}
          style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 14, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}>
          <option value="">— Выберите смену —</option>
          {shifts.map(s => (
            <option key={String(s.id)} value={String(s.id)}>
              Смена №{String(s.number ?? s.closing_no ?? '?')} / ожидаем {formatMoney(Number(s.expected_cash ?? 0))}
            </option>
          ))}
        </select>
      </div>
      {shift && (
        <>
          <div style={{ background: 'var(--bg)', borderRadius: 8, padding: 12, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ color: 'var(--text-2)' }}>Ожидаемая сумма</span>
            <span style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>{formatMoney(expected)}</span>
          </div>
          <div>
            <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 6 }}>Купюрник</label>
            <DenomCounter counts={counts} onChange={setCounts} />
            {denTotal !== expected && (
              <div style={{ marginTop: 8, fontSize: 13, fontWeight: 600, color: diff > 0 ? '#10B981' : '#EF4444' }}>
                Расхождение: {diff > 0 ? '+' : ''}{formatMoney(diff)}
              </div>
            )}
          </div>
        </>
      )}
      <div>
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 4 }}>Примечание</label>
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
          style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: 8, fontSize: 14, resize: 'vertical', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }} />
      </div>
      <button onClick={() => {
        if (!shiftId) { toast.error('Выберите смену'); return; }
        onSubmit({
          process: 'z_report',
          cash_shift_id: shiftId,
          has_discrepancy: denTotal !== expected && denTotal > 0,
          amount: denTotal || null,
          data: {
            expected_cash: expected,
            counted_cash: denTotal,
            difference: diff,
            denomination_total: denTotal,
            denominations: counts,
            closing_no: shift?.closing_no ?? null,
            note: note.trim() || null,
          },
        });
      }} disabled={sending || !shiftId}
        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
        Создать карточку
      </button>
    </div>
  );
}

// ── Shift acceptance form ─────────────────────────────────────────────────────

function ShiftAcceptForm({ onSubmit, sending }: { onSubmit: (body: Record<string, unknown>) => void; sending: boolean }) {
  const [counts, setCounts] = useState<Record<number, number>>({});
  const [note, setNote] = useState('');
  const total = DENOMINATIONS.reduce((s, d) => s + d * (counts[d] ?? 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 6 }}>Купюрник — подсчёт принятой кассы</label>
        <DenomCounter counts={counts} onChange={setCounts} />
      </div>
      <div>
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 4 }}>Примечание</label>
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
          style={{ width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: 8, fontSize: 14, resize: 'vertical', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box' }} />
      </div>
      <button onClick={() => onSubmit({
        process: 'shift_accept',
        amount: total || null,
        data: { denomination_total: total, denominations: counts, note: note.trim() || null },
      })} disabled={sending}
        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
        Создать карточку
      </button>
    </div>
  );
}

// ── Expense form ──────────────────────────────────────────────────────────────

function ExpenseForm({ onSubmit, sending }: { onSubmit: (body: Record<string, unknown>) => void; sending: boolean }) {
  const [amount, setAmount] = useState('');
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <FormField label="Название заявки *" required>
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Коротко о расходе"
          style={inputStyle} />
      </FormField>
      <FormField label="Сумма *" required>
        <input type="number" min={0} value={amount} onChange={e => setAmount(e.target.value)} placeholder="0"
          style={inputStyle} />
      </FormField>
      <FormField label="Назначение">
        <input value={purpose} onChange={e => setPurpose(e.target.value)} placeholder="На что потратить"
          style={inputStyle} />
      </FormField>
      <FormField label="Примечание">
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
          style={{ ...inputStyle, resize: 'vertical' }} />
      </FormField>
      <button onClick={() => {
        if (!title.trim()) { toast.error('Укажите название'); return; }
        if (!amount || Number(amount) <= 0) { toast.error('Укажите сумму'); return; }
        onSubmit({
          process: 'expense', title: title.trim(),
          amount: Number(amount),
          data: { purpose: purpose.trim() || null, note: note.trim() || null },
        });
      }} disabled={sending}
        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
        Создать заявку
      </button>
    </div>
  );
}

// ── Client statement form ─────────────────────────────────────────────────────

const STATEMENT_TYPES = ['Возврат средств', 'Перенос занятий', 'Заморозка', 'Жалоба', 'Другое'];

function ClientStatementForm({ onSubmit, sending }: { onSubmit: (body: Record<string, unknown>) => void; sending: boolean }) {
  const [title, setTitle] = useState('');
  const [stType, setStType] = useState('');
  const [note, setNote] = useState('');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <FormField label="Тип заявления *" required>
        <select value={stType} onChange={e => setStType(e.target.value)} style={inputStyle}>
          <option value="">— Выберите —</option>
          {STATEMENT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </FormField>
      <FormField label="Клиент / описание *" required>
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Имя клиента или описание"
          style={inputStyle} />
      </FormField>
      <FormField label="Примечание">
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={3}
          style={{ ...inputStyle, resize: 'vertical' }} />
      </FormField>
      <button onClick={() => {
        if (!stType) { toast.error('Выберите тип заявления'); return; }
        if (!title.trim()) { toast.error('Заполните описание'); return; }
        onSubmit({
          process: 'client_statement', title: title.trim(),
          data: { statement_type: stType, note: note.trim() || null },
        });
      }} disabled={sending}
        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
        Создать карточку
      </button>
    </div>
  );
}

// ── Main modal ────────────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  width: '100%', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px',
  fontSize: 14, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', boxSizing: 'border-box',
};

function FormField({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 4 }}>
        {label}{required && <span style={{ color: 'var(--accent)' }}> *</span>}
      </label>
      {children}
    </div>
  );
}

export default function BpCreateModal({ cfg, onClose, onCreated }: {
  cfg: BpProcessConfig; onClose: () => void; onCreated: (id: string) => void;
}) {
  const [sending, setSending] = useState(false);

  async function submit(body: Record<string, unknown>) {
    setSending(true);
    const r = await apiPost('/api/bp/cards', body);
    setSending(false);
    if (r?.error) { toast.error(r.error); return; }
    toast.success('Карточка создана');
    onCreated(String(r.id ?? r.card?.id ?? ''));
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 480, maxHeight: '90vh', overflowY: 'auto', boxShadow: 'var(--shadow)' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 17, color: 'var(--text)', flex: 1 }}>Новая карточка: {cfg.label}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: 4 }}>×</button>
        </div>
        {cfg.key === 'z_report'          && <ZReportForm onSubmit={submit} sending={sending} />}
        {cfg.key === 'shift_accept'      && <ShiftAcceptForm onSubmit={submit} sending={sending} />}
        {cfg.key === 'expense'           && <ExpenseForm onSubmit={submit} sending={sending} />}
        {cfg.key === 'client_statement'  && <ClientStatementForm onSubmit={submit} sending={sending} />}
        {cfg.key === 'checkin'           && <div style={{ color: 'var(--text-2)', fontSize: 14, padding: '12px 0' }}>Карточки отметки создаются автоматически при открытии смены.</div>}
      </div>
    </div>
  );
}
