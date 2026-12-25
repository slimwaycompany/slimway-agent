import { useState, useEffect } from 'react';
import { apiFetch } from './helpers';
import { showConfirm } from '../../../lib/confirm';
import { toast } from '../../../lib/toast';
import type { ScheduledMsg } from './helpers';

interface Props {
  chatId: string;
  onClose(): void;
}

export function ScheduledList({ chatId, onClose }: Props) {
  const [items, setItems] = useState<ScheduledMsg[]>([]);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/scheduled`);
    if (ok) setItems((data.scheduled as ScheduledMsg[]) ?? []);
    setLoading(false);
  }

  useEffect(() => { void load(); }, [chatId]);

  async function sendNow(id: string) {
    const ok2 = await showConfirm('Отправить сейчас?', { okText: 'Отправить' });
    if (!ok2) return;
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/scheduled/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ send_now: true }),
    });
    toast.success('Сообщение поставлено в очередь');
    void load();
  }

  async function cancel(id: string) {
    const ok2 = await showConfirm('Отменить отложенное сообщение?', { okText: 'Отменить' });
    if (!ok2) return;
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/scheduled/${id}`, { method: 'DELETE' });
    void load();
  }

  const fmtDt = (iso: string) => new Date(iso).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <div style={{ position: 'absolute', top: 56, right: 10, width: 'min(340px,96vw)', background: 'var(--surface)',
      borderRadius: 14, boxShadow: 'var(--shadow-panel)', zIndex: 100, overflow: 'hidden',
      border: '1px solid var(--border)' }}>
      <div style={{ padding: '12px 14px 8px', display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border)' }}>
        <span style={{ flex: 1, fontWeight: 700, fontSize: 14 }}>Отложенные ({items.length})</span>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)' }}>✕</button>
      </div>
      <div style={{ maxHeight: 320, overflowY: 'auto' }}>
        {loading && <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}
        {!loading && items.length === 0 && <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Нет отложенных</div>}
        {items.map(item => (
          <div key={item.id} style={{ padding: '8px 14px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>⏰ {fmtDt(item.send_at)}</div>
              <div style={{ fontSize: 13, color: 'var(--text)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.payload.body ?? `[${item.payload.kind}]`}
              </div>
              {item.status === 'failed' && (
                <div style={{ fontSize: 11, color: 'var(--error, #ef4444)', marginTop: 2 }}>Ошибка: {item.error}</div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <button onClick={() => void sendNow(item.id)}
                style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 6, padding: '4px 8px', fontSize: 12, cursor: 'pointer' }}>
                Сейчас
              </button>
              <button onClick={() => void cancel(item.id)}
                style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px', fontSize: 12, cursor: 'pointer', color: 'var(--text-2)' }}>
                Отменить
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Date/time picker modal for scheduling ──────────────────────────────────

interface PickerProps {
  chatId: string;
  payload: Record<string, unknown>;
  onDone(): void;
  onCancel(): void;
}

export function SchedulePicker({ chatId, payload, onDone, onCancel }: PickerProps) {
  // Default: now + 1h rounded to next 15min
  const defDate = (() => {
    const d = new Date(Date.now() + 3_600_000);
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    return d.toISOString().slice(0, 16); // "YYYY-MM-DDTHH:mm"
  })();
  const [dt, setDt] = useState(defDate);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function schedule() {
    setError('');
    const sendAt = new Date(dt).toISOString();
    if (new Date(sendAt) <= new Date()) { setError('Выберите время в будущем'); return; }
    setLoading(true);
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/scheduled`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload, send_at: sendAt }),
    });
    setLoading(false);
    if (!ok) { setError((data.error as string) ?? 'Ошибка'); return; }
    toast.success('Сообщение запланировано');
    onDone();
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 9500,
      display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 14, padding: 20, width: 'min(320px,94vw)' }}>
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14 }}>Запланировать отправку</div>
        <input type="datetime-local" value={dt} onChange={e => setDt(e.target.value)}
          style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1.5px solid var(--border)',
            background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none', boxSizing: 'border-box' }} />
        {error && <div style={{ color: 'var(--error, #ef4444)', fontSize: 13, marginTop: 6 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button onClick={onCancel} style={{ flex: 1, padding: '9px 0', borderRadius: 8, border: '1px solid var(--border)',
            background: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--text)' }}>Отмена</button>
          <button onClick={() => void schedule()} disabled={loading}
            style={{ flex: 2, padding: '9px 0', borderRadius: 8, border: 'none',
              background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 600,
              opacity: loading ? .6 : 1 }}>Запланировать</button>
        </div>
      </div>
    </div>
  );
}
