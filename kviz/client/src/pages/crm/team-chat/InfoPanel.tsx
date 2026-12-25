import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from './helpers';
import { ChatAvatar } from './ui';
import type { ChatItem, Member } from './helpers';

interface Props {
  chat: ChatItem;
  myRole: 'owner' | 'admin' | 'member';
  onClose(): void;
}

export function InfoPanel({ chat, myRole, onClose }: Props) {
  const [members, setMembers] = useState<Member[]>([]);

  const load = useCallback(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}`)
      .then(({ data }) => setMembers((data.members as Member[]) ?? []));
  }, [chat.id]);

  useEffect(() => { load(); }, [load]);

  const isGroupLike = chat.kind === 'group' || chat.kind === 'channel';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%',
      borderLeft: '1px solid var(--border)', background: 'var(--surface)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px',
        borderBottom: '1px solid var(--border)', gap: 8, flexShrink: 0 }}>
        <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Информация</span>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: 2 }}>✕</button>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginBottom: 20 }}>
          <ChatAvatar name={chat.display_name ?? chat.kind} size={72} />
          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', textAlign: 'center' }}>{chat.display_name ?? '—'}</div>
          {isGroupLike && (
            <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
              {members.length} участник{members.length % 10 === 1 && members.length !== 11 ? '' : members.length % 10 >= 2 && members.length % 10 <= 4 && (members.length < 12 || members.length > 14) ? 'а' : 'ов'}
            </div>
          )}
        </div>
        {isGroupLike && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 8 }}>Участники</div>
            {members.map(m => (
              <div key={m.user_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0',
                borderBottom: '1px solid color-mix(in srgb, var(--border) 50%, transparent)' }}>
                <ChatAvatar name={m.display_name} size={30} />
                <span style={{ flex: 1, fontSize: 14, color: 'var(--text)' }}>{m.display_name}</span>
                {m.role !== 'member' && (
                  <span style={{ fontSize: 11, color: 'var(--text-2)' }}>
                    {m.role === 'owner' ? 'Владелец' : 'Адм.'}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
