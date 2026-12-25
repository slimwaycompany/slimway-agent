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
  event: { id: string; title: string; starts_at: string | null; ends_at: string | null; place: string; description?: string | null; created_by?: string; created_by_name?: string };
  myId: string | null;
  isMod: boolean;
  canFeedEdit?: boolean;
  onClose: () => void;
  onChanged: () => void;
  onCongratulateFeed?: (text: string) => void;
}

export function EventDetailModal({ event, myId, isMod, canFeedEdit, onClose, onChanged, onCongratulateFeed }: DetailProps) {
  const canEdit = myId === event.created_by || isMod;
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [addingDesc, setAddingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState('');

  async function del() {
    setMenuOpen(false);
    if (!await showConfirm('Удалить событие?')) return;
    setBusy(true);
    const r = await fetch(`/kviz/api/feed/events/${event.id}`, { method: 'DELETE', credentials: 'include' });
    setBusy(false);
    if (!r.ok) { const d = await r.json().catch(() => ({})); toast.error((d as any).error || 'Ошибка удаления'); return; }
    onChanged();
    onClose();
  }

  async function saveDesc() {
    if (!descDraft.trim()) return;
    const r = await fetch(`/kviz/api/feed/events/${event.id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: descDraft.trim() }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); toast.error((d as any).error || 'Ошибка'); return; }
    toast.success('Описание добавлено');
    setAddingDesc(false);
    onChanged();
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, color: 'var(--accent)', fontWeight: 600 }}>
            {fmt(event.starts_at)}{event.ends_at ? ` — ${fmt(event.ends_at)}` : ''}
          </div>
          {canEdit && (
            <div style={{ position: 'relative' }}>
              <button onClick={() => setMenuOpen(o => !o)} disabled={busy}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: '0 6px', lineHeight: 1 }}>⋯</button>
              {menuOpen && (
                <div style={{ position: 'absolute', right: 0, top: '100%', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', boxShadow: 'var(--sh-2)', zIndex: 10, minWidth: 140 }}>
                  <button onClick={del} disabled={busy}
                    style={{ display: 'block', width: '100%', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: 13, color: 'var(--danger)', fontFamily: 'inherit' }}>
                    Удалить событие
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {event.place && <div style={{ color: 'var(--text-2)' }}>📍 {event.place}</div>}
        {event.description
          ? <div style={{ lineHeight: 1.5 }}>{event.description}</div>
          : addingDesc
            ? <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea autoFocus rows={3} value={descDraft} onChange={e => setDescDraft(e.target.value)} placeholder="Описание…"
                  style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, resize: 'vertical', fontFamily: 'inherit' }} />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={saveDesc} style={{ padding: '5px 12px', borderRadius: 'var(--r-sm)', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>Сохранить</button>
                  <button onClick={() => setAddingDesc(false)} style={{ padding: '5px 12px', borderRadius: 'var(--r-sm)', background: 'none', border: '1px solid var(--border)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit', color: 'var(--text-2)' }}>Отмена</button>
                </div>
              </div>
            : canEdit && <button onClick={() => setAddingDesc(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--accent)', padding: 0, fontFamily: 'inherit', textDecoration: 'underline' }}>
                Добавить описание
              </button>}
        {event.created_by_name && <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Создал: {event.created_by_name}</div>}
        {onCongratulateFeed && canFeedEdit && (
          <button onClick={() => onCongratulateFeed(`${event.title}! 🎉`)}
            style={{ marginTop: 4, padding: '7px 14px', background: 'var(--primary-soft)', border: '1px solid var(--primary)', borderRadius: 'var(--r-sm)', color: 'var(--primary)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: 600 }}>
            Поздравить в ленте
          </button>
        )}
      </div>
    </Modal>
  );
}
