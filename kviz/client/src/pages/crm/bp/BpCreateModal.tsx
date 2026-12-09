import { useState, useEffect, useContext } from 'react';
import { apiGet, apiPost } from '../../../api';
import { toast } from '../../../lib/toast';
import { PermContext } from '../../../lib/permContext';
import { type BpProcessConfig, DENOMINATIONS, formatMoney } from './BpConfig';
import { compressImage, fmtBytes } from '../../../lib/compressImage';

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

// ── Z-report form (new format per ТЗ 131 ch.3) ────────────────────────────────

type FileInput = { file: File; kind: string };
type SubmitFn = (body: Record<string, unknown>, files?: FileInput[]) => void;

function ZReportForm({ onSubmit, sending }: { onSubmit: SubmitFn; sending: boolean }) {
  const { display_name } = useContext(PermContext);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [users, setUsers] = useState<{ id: string; display_name: string }[]>([]);
  const [shiftId, setShiftId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [managerId, setManagerId] = useState('');
  const [cardDate, setCardDate] = useState(yekToday());
  const [cashReport, setCashReport] = useState(0);
  const [cashlessReport, setCashlessReport] = useState(0);
  const [cashInKassa, setCashInKassa] = useState('');
  const [cashTerminal, setCashTerminal] = useState('');
  const [cashHasDiff, setCashHasDiff] = useState(false);
  const [cashDiffReason, setCashDiffReason] = useState('');
  const [cashlessTerminal, setCashlessTerminal] = useState('');
  const [cashlessHasDiff, setCashlessHasDiff] = useState(false);
  const [cashlessDiffReason, setCashlessDiffReason] = useState('');
  const [fileZReport, setFileZReport] = useState<File | null>(null);
  const [fileTerminal, setFileTerminal] = useState<File | null>(null);

  useEffect(() => {
    apiGet('/api/bp/shifts/closed-last').then(d => { if (Array.isArray(d)) setShifts(d); });
    apiGet('/api/bp/users').then(d => {
      if (Array.isArray(d)) {
        setUsers(d as { id: string; display_name: string }[]);
        const me = (d as { id: string; display_name: string }[]).find(u => u.display_name === display_name);
        if (me) setSubjectId(me.id);
      }
    });
  }, [display_name]);

  useEffect(() => {
    if (!shiftId) { setCashReport(0); setCashlessReport(0); return; }
    fetch(`/kviz/api/bp/shifts/${shiftId}/totals`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (d) {
          setCashReport(Number(d.cash_report ?? 0));
          setCashlessReport(Number(d.cashless_report ?? 0));
        }
      }).catch(() => {});
  }, [shiftId]);

  // Auto-compute discrepancy flags whenever amounts change
  useEffect(() => {
    const inKassa = Number(cashInKassa) || 0;
    setCashHasDiff(cashInKassa !== '' && inKassa !== cashReport);
  }, [cashInKassa, cashReport]);

  useEffect(() => {
    const cl = Number(cashlessTerminal) || 0;
    setCashlessHasDiff(cashlessTerminal !== '' && cl !== cashlessReport);
  }, [cashlessTerminal, cashlessReport]);

  function handleSubmit() {
    if (!shiftId) { toast.error('Выберите смену'); return; }
    if (!fileZReport) { toast.error('Прикрепите Z-отчёт'); return; }
    if (!fileTerminal) { toast.error('Прикрепите отчёт с терминала'); return; }
    if (cashHasDiff && !cashDiffReason.trim()) { toast.error('Укажите причину расхождения по наличным'); return; }
    if (cashlessHasDiff && !cashlessDiffReason.trim()) { toast.error('Укажите причину расхождения по безналу'); return; }
    const hasDiscrep = cashHasDiff || cashlessHasDiff;
    onSubmit({
      process: 'z_report',
      cash_shift_id: shiftId,
      card_date: cardDate,
      subject_user_id: subjectId || undefined,
      subject_name: users.find(u => u.id === subjectId)?.display_name ?? display_name,
      manager_user_id: managerId || undefined,
      has_discrepancy: hasDiscrep,
      amount: cashReport || null,
      data: {
        cash_report: cashReport,
        cash_in_kassa: Number(cashInKassa) || 0,
        cash_terminal: Number(cashTerminal) || 0,
        cash_has_diff: cashHasDiff,
        cash_diff_reason: cashDiffReason.trim() || null,
        cashless_report: cashlessReport,
        cashless_terminal: Number(cashlessTerminal) || 0,
        cashless_has_diff: cashlessHasDiff,
        cashless_diff_reason: cashlessDiffReason.trim() || null,
      },
    }, [
      { file: fileZReport, kind: 'z_report' },
      { file: fileTerminal, kind: 'terminal' },
    ]);
  }

  const readonlyField: React.CSSProperties = { ...inputStyle, background: 'var(--bg)', color: 'var(--text-2)' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <FormField label="Кто сдаёт *" required>
        <select value={subjectId} onChange={e => setSubjectId(e.target.value)} style={inputStyle}>
          <option value="">— выберите —</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
      </FormField>
      <FormField label="Дата *" required>
        <input type="date" value={cardDate} onChange={e => setCardDate(e.target.value)} style={inputStyle} />
      </FormField>
      <FormField label="Смена (кассовая) *" required>
        <select value={shiftId} onChange={e => setShiftId(e.target.value)} style={inputStyle}>
          <option value="">— выберите —</option>
          {shifts.map(s => (
            <option key={String(s.id)} value={String(s.id)}>
              Смена №{String(s.number ?? s.closing_no ?? '?')} / {new Date(String(s.closed_at)).toLocaleDateString('ru')}
            </option>
          ))}
        </select>
      </FormField>
      {shiftId && (<>
        <FormField label="Наличных по отчёту">
          <input readOnly value={formatMoney(cashReport)} style={readonlyField} />
        </FormField>
        <FormField label="Наличных в кассе *" required>
          <input type="number" min={0} value={cashInKassa} onChange={e => setCashInKassa(e.target.value)} placeholder="0" style={inputStyle} />
        </FormField>
        <FormField label="Наличных по терминалу *" required>
          <input type="number" min={0} value={cashTerminal} onChange={e => setCashTerminal(e.target.value)} placeholder="0" style={inputStyle} />
        </FormField>
        <FormField label="Расхождение по наличным">
          <select value={cashHasDiff ? 'да' : 'нет'} onChange={e => setCashHasDiff(e.target.value === 'да')} style={inputStyle}>
            <option value="нет">Нет</option>
            <option value="да">Да</option>
          </select>
        </FormField>
        {cashHasDiff && (
          <FormField label="Причина расхождения по наличным *" required>
            <input value={cashDiffReason} onChange={e => setCashDiffReason(e.target.value)} style={inputStyle} />
          </FormField>
        )}
        <FormField label="Безнал по отчёту">
          <input readOnly value={formatMoney(cashlessReport)} style={readonlyField} />
        </FormField>
        <FormField label="Безнал по терминалу *" required>
          <input type="number" min={0} value={cashlessTerminal} onChange={e => setCashlessTerminal(e.target.value)} placeholder="0" style={inputStyle} />
        </FormField>
        <FormField label="Расхождение по безналу">
          <select value={cashlessHasDiff ? 'да' : 'нет'} onChange={e => setCashlessHasDiff(e.target.value === 'да')} style={inputStyle}>
            <option value="нет">Нет</option>
            <option value="да">Да</option>
          </select>
        </FormField>
        {cashlessHasDiff && (
          <FormField label="Причина расхождения по безналу *" required>
            <input value={cashlessDiffReason} onChange={e => setCashlessDiffReason(e.target.value)} style={inputStyle} />
          </FormField>
        )}
      </>)}
      <FormField label="Кто руководитель">
        <select value={managerId} onChange={e => setManagerId(e.target.value)} style={inputStyle}>
          <option value="">— выберите —</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
      </FormField>
      <FormField label="Z-отчёт (файл) *" required>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" onChange={e => setFileZReport(e.target.files?.[0] ?? null)}
          style={{ fontSize: 13, fontFamily: 'inherit' }} />
      </FormField>
      <FormField label="Отчёт с терминала (Kaspi) *" required>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" onChange={e => setFileTerminal(e.target.files?.[0] ?? null)}
          style={{ fontSize: 13, fontFamily: 'inherit' }} />
      </FormField>
      <button onClick={handleSubmit} disabled={sending || !shiftId}
        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
        {sending ? 'Отправка…' : 'Создать карточку'}
      </button>
    </div>
  );
}

// ── Shift acceptance form (new format per ТЗ 131 ch.4) ────────────────────────

function ShiftAcceptForm({ onSubmit, sending }: { onSubmit: SubmitFn; sending: boolean }) {
  const { display_name } = useContext(PermContext);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [users, setUsers] = useState<{ id: string; display_name: string }[]>([]);
  const [shiftId, setShiftId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [cardDate, setCardDate] = useState(yekToday());
  const [cashReport, setCashReport] = useState('');
  const [counts, setCounts] = useState<Record<number, number>>({});
  const [comment, setComment] = useState('');
  const [fileZReport, setFileZReport] = useState<File | null>(null);

  const counted = DENOMINATIONS.reduce((s, d) => s + d * (counts[d] ?? 0), 0);
  const diff = counted - (Number(cashReport) || 0);

  useEffect(() => {
    apiGet('/api/bp/shifts/closed-last').then(d => { if (Array.isArray(d)) setShifts(d); });
    apiGet('/api/bp/users').then(d => {
      if (Array.isArray(d)) {
        setUsers(d as { id: string; display_name: string }[]);
        const me = (d as { id: string; display_name: string }[]).find(u => u.display_name === display_name);
        if (me) setSubjectId(me.id);
      }
    });
  }, [display_name]);

  useEffect(() => {
    if (!shiftId) { setCashReport(''); return; }
    fetch(`/kviz/api/bp/shifts/${shiftId}/totals`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setCashReport(String(d.cash_report ?? '')); })
      .catch(() => {});
  }, [shiftId]);

  function handleSubmit() {
    if (!fileZReport) { toast.error('Прикрепите Z-отчёт'); return; }
    if (diff !== 0 && !comment.trim()) { toast.error('При расхождении укажите комментарий'); return; }
    onSubmit({
      process: 'shift_accept',
      cash_shift_id: shiftId || undefined,
      card_date: cardDate,
      subject_user_id: subjectId || undefined,
      subject_name: users.find(u => u.id === subjectId)?.display_name ?? display_name,
      amount: Number(cashReport) || null,
      has_discrepancy: diff !== 0,
      data: {
        cash_report: Number(cashReport) || 0,
        counted,
        diff,
        denominations: counts,
        comment: comment.trim() || null,
      },
    }, [{ file: fileZReport, kind: 'z_report' }]);
  }

  const readonlyField: React.CSSProperties = { ...inputStyle, background: 'var(--bg)', color: 'var(--text-2)' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <FormField label="Кто принимает *" required>
        <select value={subjectId} onChange={e => setSubjectId(e.target.value)} style={inputStyle}>
          <option value="">— выберите —</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
      </FormField>
      <FormField label="Когда *" required>
        <input type="date" value={cardDate} onChange={e => setCardDate(e.target.value)} style={inputStyle} />
      </FormField>
      <FormField label="Смена кассы">
        <select value={shiftId} onChange={e => setShiftId(e.target.value)} style={inputStyle}>
          <option value="">— выберите —</option>
          {shifts.map(s => (
            <option key={String(s.id)} value={String(s.id)}>
              Смена №{String(s.number ?? s.closing_no ?? '?')} / {new Date(String(s.closed_at)).toLocaleDateString('ru')}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label="Наличных по отчёту">
        <input type="number" min={0} value={cashReport} onChange={e => setCashReport(e.target.value)}
          placeholder="0 — ввести вручную, если смена не выбрана" style={inputStyle} />
      </FormField>
      <div>
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', display: 'block', marginBottom: 6 }}>Итого пересчитано (купюрник)</label>
        <DenomCounter counts={counts} onChange={setCounts} />
      </div>
      {counted > 0 && (
        <div style={{ padding: 12, borderRadius: 8, background: diff === 0 ? 'var(--success-soft,#d1fae5)' : 'var(--danger-soft,#fee2e2)', fontSize: 14 }}>
          Разница с отчётом: <strong style={{ color: diff === 0 ? '#10B981' : '#EF4444' }}>{diff > 0 ? '+' : ''}{formatMoney(diff)}</strong>
        </div>
      )}
      {diff !== 0 && counted > 0 && (
        <FormField label="Комментарий к расхождению *" required>
          <textarea value={comment} onChange={e => setComment(e.target.value)} rows={2}
            style={{ ...inputStyle, resize: 'vertical' }} />
        </FormField>
      )}
      <FormField label="Z-отчёт (файл) *" required>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" onChange={e => setFileZReport(e.target.files?.[0] ?? null)}
          style={{ fontSize: 13, fontFamily: 'inherit' }} />
      </FormField>
      <button onClick={handleSubmit} disabled={sending}
        style={{ background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
        {sending ? 'Отправка…' : 'Создать карточку'}
      </button>
    </div>
  );
}

// ── Expense form ──────────────────────────────────────────────────────────────

const PAY_KINDS = [{ key: 'cash', label: 'Наличные' }, { key: 'cashless', label: 'Безнал' }, { key: 'accountant', label: 'Бухгалтер' }];

function ExpenseForm({ onSubmit, sending }: { onSubmit: SubmitFn; sending: boolean }) {
  const { display_name } = useContext(PermContext);
  const [users, setUsers] = useState<{ id: string; display_name: string }[]>([]);
  const [expenseItems, setExpenseItems] = useState<{ id: string; name: string }[]>([]);
  const [subjectId, setSubjectId] = useState('');
  const [cardDate, setCardDate] = useState(yekToday());
  const [title, setTitle] = useState('');
  const [expenseItemId, setExpenseItemId] = useState('');
  const [payKind, setPayKind] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    apiGet('/api/bp/users').then(d => {
      if (Array.isArray(d)) {
        setUsers(d as { id: string; display_name: string }[]);
        const me = (d as { id: string; display_name: string }[]).find(u => u.display_name === display_name);
        if (me) setSubjectId(me.id);
      }
    });
    apiGet('/api/bp/expense-items').then(d => { if (Array.isArray(d)) setExpenseItems(d as { id: string; name: string }[]); });
  }, [display_name]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <FormField label="Кто заполняет">
        <input readOnly value={display_name} style={{ ...inputStyle, background: 'var(--bg)', color: 'var(--text-2)' }} />
      </FormField>
      <FormField label="На кого *" required>
        <select value={subjectId} onChange={e => setSubjectId(e.target.value)} style={inputStyle}>
          <option value="">— выберите —</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
      </FormField>
      <FormField label="Дата *" required>
        <input type="date" value={cardDate} onChange={e => setCardDate(e.target.value)} style={inputStyle} />
      </FormField>
      <FormField label="Цель (название заявки) *" required>
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="На что расход"
          style={inputStyle} />
      </FormField>
      <FormField label="Статья расходов">
        <select value={expenseItemId} onChange={e => setExpenseItemId(e.target.value)} style={inputStyle}>
          <option value="">— не выбрано —</option>
          {expenseItems.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
      </FormField>
      <FormField label="Вид оплаты *" required>
        <div style={{ display: 'flex', gap: 8 }}>
          {PAY_KINDS.map(pk => (
            <button key={pk.key} type="button" onClick={() => setPayKind(pk.key)} style={{
              flex: 1, padding: '8px 4px', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer', borderRadius: 8, border: '2px solid',
              background: payKind === pk.key ? 'var(--primary)' : 'var(--surface)',
              color: payKind === pk.key ? '#fff' : 'var(--text)',
              borderColor: payKind === pk.key ? 'var(--primary)' : 'var(--border)',
            }}>{pk.label}</button>
          ))}
        </div>
      </FormField>
      <FormField label="Сумма *" required>
        <input type="number" min={0} value={amount} onChange={e => setAmount(e.target.value)} placeholder="0"
          style={inputStyle} />
      </FormField>
      <FormField label="Примечание">
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
          style={{ ...inputStyle, resize: 'vertical' }} />
      </FormField>
      <button onClick={() => {
        if (!subjectId) { toast.error('Выберите, на кого заявка'); return; }
        if (!title.trim()) { toast.error('Укажите цель'); return; }
        if (!payKind) { toast.error('Выберите вид оплаты'); return; }
        if (!amount || Number(amount) <= 0) { toast.error('Укажите сумму'); return; }
        const selectedItem = expenseItems.find(i => i.id === expenseItemId);
        onSubmit({
          process: 'expense', title: title.trim(),
          card_date: cardDate,
          subject_user_id: subjectId,
          subject_name: users.find(u => u.id === subjectId)?.display_name ?? display_name,
          amount: Number(amount),
          data: {
            subject_name: users.find(u => u.id === subjectId)?.display_name ?? display_name,
            expense_item_id: expenseItemId || null,
            expense_item_name: selectedItem?.name ?? null,
            pay_kind: payKind,
            note: note.trim() || null,
          },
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

function ClientStatementForm({ onSubmit, sending }: { onSubmit: SubmitFn; sending: boolean }) {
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

  async function submitWithFiles(body: Record<string, unknown>, files: FileInput[] = []) {
    setSending(true);
    const r = await apiPost('/api/bp/cards', body);
    if (r?.error) { setSending(false); toast.error(r.error); return; }
    const cardId = String(r.id ?? r.card?.id ?? '');
    const proc = String(body.process ?? '');
    const scanKinds = new Set(['z_report', 'terminal']);
    for (const { file, kind } of files) {
      // scan mode for Z-report / shift acceptance files, photo for others
      const mode = scanKinds.has(kind) || proc === 'z_report' || proc === 'shift_accept' ? 'scan' : 'photo';
      const origSize = file.size;
      const compressed = await compressImage(file, mode);
      if (compressed.size < origSize) {
        console.log(`[compress] ${file.name}: ${fmtBytes(origSize)} → ${fmtBytes(compressed.size)}`);
      }
      const fd = new FormData();
      fd.append('file', compressed, compressed.name);
      const fr = await fetch(`/kviz/api/bp/cards/${cardId}/files?kind=${kind}`, {
        method: 'POST', credentials: 'include', body: fd,
      });
      if (!fr.ok) {
        const fe = await fr.json().catch(() => ({})) as Record<string, unknown>;
        toast.error(`Файл ${file.name}: ${String(fe.error ?? 'Ошибка загрузки')}`);
      }
    }
    setSending(false);
    toast.success('Карточка создана');
    onCreated(cardId);
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 520, maxHeight: '90dvh', overflowY: 'auto', boxShadow: 'var(--shadow)' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 20 }}>
          <div style={{ fontWeight: 700, fontSize: 17, color: 'var(--text)', flex: 1 }}>Новая карточка: {cfg.label}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: 4 }}>×</button>
        </div>
        {cfg.key === 'z_report'          && <ZReportForm onSubmit={submitWithFiles} sending={sending} />}
        {cfg.key === 'shift_accept'      && <ShiftAcceptForm onSubmit={submitWithFiles} sending={sending} />}
        {cfg.key === 'expense'           && <ExpenseForm onSubmit={submitWithFiles} sending={sending} />}
        {cfg.key === 'client_statement'  && <ClientStatementForm onSubmit={submitWithFiles} sending={sending} />}
        {cfg.key === 'checkin'           && <div style={{ color: 'var(--text-2)', fontSize: 14, padding: '12px 0' }}>Карточки отметки создаются автоматически при открытии смены.</div>}
      </div>
    </div>
  );
}
