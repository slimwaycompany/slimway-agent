import { useState } from 'react';
import { apiFetch } from './helpers';
import { ChatAvatar } from './ui';
import { toast } from '../../../lib/toast';
import type { ChatItem, Message } from './helpers';

interface Props {
  msg: Message;
  chats: ChatItem[];
  onClose(): void;
  onDone(): void;
}

export function ForwardModal({ msg, chats, onClose, onDone }: Props) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const filtered = chats.filter(c => !c.is_archived && c.id !== msg.chat_id && (
    !search || (c.display_name ?? '').toLowerCase().includes(search.toLowerCase())
  ));

  function toggle(id: string) {
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  }

  async function send() {
    if (!selected.length) return;
    setSending(true);
    const { ok, data } = await apiFetch('/kviz/api/team-chat/forward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_chat_id: msg.chat_id, message_id: msg.id, target_chat_ids: selected }),
    });
    setSending(false);
    if (!ok) { toast.error((data as { error?: string }).error ?? 'Не удалось переслать'); return; }
    toast.success('Переслано');
    onDone();
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9500, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.4)' }} onClick={onClose} />
      <div className="tc" style={{ position: 'relative', width: 320, maxHeight: '80dvh', display: 'flex', flexDirection: 'column',
        borderRadius: 'var(--r-card, 12px)', background: 'var(--panel)', boxShadow: '0 8px 32px rgba(0,0,0,.2)' }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <b style={{ fontSize: 15 }}>Переслать сообщение</b>
          <button className="tc-ic" aria-label="Закрыть" onClick={onClose}>
            <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <label className="tc-find" style={{ margin: '8px 12px' }}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск чатов" />
        </label>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {filtered.map(c => (
            <button key={c.id} className={`tc-row${selected.includes(c.id) ? ' tc-on' : ''}`}
              style={{ paddingRight: 12 }} onClick={() => toggle(c.id)}>
              <ChatAvatar name={c.display_name ?? c.kind} size={36} className="tc-av" />
              <span style={{ flex: 1 }}><span className="tc-n"><s>{c.display_name ?? '—'}</s></span></span>
              {selected.includes(c.id) && (
                <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
              )}
            </button>
          ))}
          {!filtered.length && <div className="tc-empty">Нет чатов</div>}
        </div>
        <div style={{ padding: '10px 12px', borderTop: '1px solid var(--line)' }}>
          <button className="tc-ic tc-p" disabled={!selected.length || sending}
            style={{ width: '100%', borderRadius: 8, height: 40, fontSize: 14 }}
            onClick={send}>
            {sending ? 'Отправка…' : `Переслать${selected.length ? ` (${selected.length})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
