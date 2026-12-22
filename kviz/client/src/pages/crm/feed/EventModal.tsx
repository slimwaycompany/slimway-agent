import { useState } from 'react';
import Modal from '../../../components/ui/Modal';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';

interface Props {
  onCreated: () => void;
  onClose: () => void;
}

/** Reusable event creation form; embedded in Composer tab and in Widgets «+» button. */
export function EventForm({ onCreated, onClose }: Props) {
  const [title,   setTitle]   = useState('');
  const [date,    setDate]    = useState('');
  const [timeS,   setTimeS]   = useState('');
  const [timeE,   setTimeE]   = useState('');
  const [place,   setPlace]   = useState('');
  const [desc,    setDesc]    = useState('');
  const [sending, setSending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) { toast.error('Укажите название'); return; }
    if (!date || !timeS) { toast.error('Укажите дату и время начала'); return; }
    setSending(true);

    const startsAt = `${date}T${timeS}:00`;
    const endsAt   = timeE ? `${date}T${timeE}:00` : null;

    const r = await fetch('/kviz/api/feed/events', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: title.trim(), starts_at: startsAt, ends_at: endsAt, place: place.trim(), description: desc.trim() }),
    });
    const d = await r.json();
    setSending(false);
    if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
    toast.success('Событие создано');
    onCreated();
    onClose();
  }

  const inp: React.CSSProperties = { padding: '7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' as const };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input required value={title} onChange={e => setTitle(e.target.value)} placeholder="Название *" style={inp} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--text-2)', marginBottom: 3 }}>Дата *</div>
          <input required type="date" value={date} onChange={e => setDate(e.target.value)} style={inp} />
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--text-2)', marginBottom: 3 }}>Начало *</div>
          <input required type="time" value={timeS} onChange={e => setTimeS(e.target.value)} style={inp} />
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--text-2)', marginBottom: 3 }}>Конец</div>
          <input type="time" value={timeE} onChange={e => setTimeE(e.target.value)} style={inp} />
        </div>
      </div>
      <input value={place} onChange={e => setPlace(e.target.value)} placeholder="Место" style={inp} />
      <textarea value={desc} onChange={e => setDesc(e.target.value)} placeholder="Описание" rows={3}
        style={{ ...inp, resize: 'vertical' }} />
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" onClick={onClose}
          style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
          Отмена
        </button>
        <button type="submit" disabled={sending}
          style={{ padding: '8px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: 600, opacity: sending ? 0.6 : 1 }}>
          {sending ? 'Сохраняем…' : 'Создать'}
        </button>
      </div>
    </form>
  );
}

/** Modal wrapper around EventForm for use from Widgets «+» button. */
export function EventModal({ onCreated, onClose }: Props) {
  return (
    <Modal title="Новое событие" onClose={onClose}>
      <EventForm onCreated={onCreated} onClose={onClose} />
    </Modal>
  );
}

/** Detail view of an event (read + edit/delete for author/moderator). */
interface DetailProps {
  event: { id: string; title: string; starts_at: string | null; ends_at: string | null; place: string; description: string; created_by: string; created_by_name: string };
  myId: string | null;
  isMod: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export function EventDetailModal({ event, myId, isMod, onClose, onChanged }: DetailProps) {
  const canEdit = myId === event.created_by || isMod;
  const [busy, setBusy] = useState(false);

  async function del() {
    if (!await showConfirm('Удалить событие?')) return;
    setBusy(true);
    await fetch(`/kviz/api/feed/events/${event.id}`, { method: 'DELETE', credentials: 'include' });
    setBusy(false);
    onChanged();
    onClose();
  }

  function fmt(iso: string | null) {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    const months = ['янв','фев','мар','апр','май','июн','июл','авг','сен','окт','ноя','дек'];
    return `${d.getDate()} ${months[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  return (
    <Modal title={event.title} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14, color: 'var(--text)' }}>
        <div style={{ color: 'var(--accent)', fontWeight: 600 }}>
          {fmt(event.starts_at)}{event.ends_at ? ` — ${fmt(event.ends_at)}` : ''}
        </div>
        {event.place && <div style={{ color: 'var(--text-2)' }}>📍 {event.place}</div>}
        {event.description && <div style={{ lineHeight: 1.5 }}>{event.description}</div>}
        <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Создал: {event.created_by_name}</div>
        {canEdit && (
          <button onClick={del} disabled={busy}
            style={{ marginTop: 4, padding: '7px 14px', background: 'none', border: '1px solid var(--danger)', borderRadius: 'var(--r-sm)', color: 'var(--danger)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
            {busy ? 'Удаляем…' : 'Удалить событие'}
          </button>
        )}
      </div>
    </Modal>
  );
}
