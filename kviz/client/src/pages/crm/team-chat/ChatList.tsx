import { CtxMenu, type CtxItem } from '../../../components/ui/CtxMenu';
import { Tip } from '../../../components/Tip';
import type { ChatItem, ChatKind } from './helpers';
import { fmtTime, apiFetch } from './helpers';
import { ChatAvatar } from './ui';

type Tab = 'all' | ChatKind;

const TABS: { key: Tab; label: string }[] = [
  { key: 'all', label: 'Все' },
  { key: 'dm', label: 'Личные' },
  { key: 'group', label: 'Группы' },
  { key: 'channel', label: 'Каналы' },
];

interface Props {
  chats: ChatItem[];
  selectedId: string | null;
  search: string;
  tab: Tab;
  loadingChats: boolean;
  sqlMissing: boolean;
  onSearch(q: string): void;
  onTabChange(t: Tab): void;
  onSelect(id: string): void;
  onNew(): void;
  onPin(chat: ChatItem): void;
  onLeave(chatId: string): void;
  onReload(): void;
}

export function ChatList({ chats, selectedId, search, tab, loadingChats, sqlMissing,
  onSearch, onTabChange, onSelect, onNew, onPin, onLeave, onReload }: Props) {

  async function patchChat(chatId: string, body: Record<string, unknown>) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    onReload();
  }

  const filtered = chats.filter(c => {
    if (tab !== 'all' && c.kind !== tab) return false;
    if (!search) return true;
    const q = search.toLowerCase();
    return (c.display_name ?? '').toLowerCase().includes(q) || (c.last_message?.body ?? '').toLowerCase().includes(q);
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Search + New */}
      <div style={{ padding: '10px 10px 0', flexShrink: 0 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input value={search} onChange={e => onSearch(e.target.value)} placeholder="Поиск…"
            style={{ flex: 1, padding: '7px 12px', borderRadius: 20, border: '1px solid var(--border)',
              background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none' }} />
          <Tip id="team-chat.create">
            <button onClick={onNew}
              style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 20,
                padding: '7px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}>
              + Новый
            </button>
          </Tip>
        </div>
      </div>

      {/* Tabs */}
      <Tip id="team-chat.tabs">
        <div style={{ display: 'flex', gap: 4, padding: '8px 10px 0', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
          {TABS.map(t => {
            const count = t.key === 'all' ? chats.length : chats.filter(c => c.kind === t.key).length;
            return (
              <button key={t.key} onClick={() => onTabChange(t.key)}
                style={{ padding: '4px 10px', borderRadius: 20, border: 'none', fontSize: 12, cursor: 'pointer',
                  background: tab === t.key ? 'var(--accent)' : 'var(--border)',
                  color: tab === t.key ? '#fff' : 'var(--text-2)', fontWeight: tab === t.key ? 600 : 400,
                  whiteSpace: 'nowrap', flexShrink: 0 }}>
                {t.label}{count > 0 ? ` (${count})` : ''}
              </button>
            );
          })}
        </div>
      </Tip>

      {/* List */}
      <div style={{ flex: 1, overflowY: 'auto', marginTop: 6 }}>
        {sqlMissing && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>
            SQL не выполнен — чат недоступен
          </div>
        )}
        {loadingChats && !chats.length && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>
        )}
        {!loadingChats && !chats.length && !sqlMissing && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>
            Нет чатов.<br />Нажмите «+ Новый», чтобы начать.
          </div>
        )}
        {!loadingChats && chats.length > 0 && !filtered.length && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Ничего не найдено</div>
        )}
        {filtered.map(chat => {
          const isDmOrNotes = chat.kind === 'dm' || chat.kind === 'notes';
          const ctxItems: CtxItem[] = [
            { label: chat.is_pinned ? 'Открепить' : 'Закрепить', onClick: () => onPin(chat) },
            {
              label: chat.unread > 0 ? 'Отметить прочитанным' : 'Отметить непрочитанным',
              onClick: () => void patchChat(chat.id, { marked_unread: chat.unread === 0 }),
            },
            ...(chat.is_muted
              ? [{ label: 'Включить звук', separator: true, onClick: () => void patchChat(chat.id, { is_muted: false }) }]
              : [
                  { label: 'Без звука: 1 час', separator: true, onClick: () => void patchChat(chat.id, { is_muted: true, muted_until: new Date(Date.now() + 3_600_000).toISOString() }) },
                  { label: 'Без звука: 8 часов', onClick: () => void patchChat(chat.id, { is_muted: true, muted_until: new Date(Date.now() + 28_800_000).toISOString() }) },
                  { label: 'Без звука до завтра', onClick: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); void patchChat(chat.id, { is_muted: true, muted_until: d.toISOString() }); } },
                  { label: 'Без звука навсегда', onClick: () => void patchChat(chat.id, { is_muted: true }) },
                ]),
            {
              label: 'В архив', separator: !chat.is_muted,
              onClick: () => void patchChat(chat.id, { is_archived: true }),
            },
            {
              label: 'Очистить историю у себя',
              confirm: 'Очистить историю чата у себя?',
              onClick: () => void patchChat(chat.id, { clear_history: true }),
            },
            ...(isDmOrNotes
              ? [{
                  label: 'Удалить чат у себя', danger: true as const,
                  confirm: 'Удалить чат у себя? При новом сообщении он вернётся.',
                  onClick: () => void patchChat(chat.id, { is_hidden: true, clear_history: true }),
                }]
              : [{
                  label: 'Покинуть', danger: true as const,
                  confirm: 'Выйти из чата?',
                  onClick: () => onLeave(chat.id),
                }]),
          ];
          const lm = chat.last_message;
          const preview = lm
            ? (lm.kind === 'image' ? '📷 Фото' : lm.kind === 'file' ? '📎 Файл' : lm.kind === 'voice' ? '🎤 Голосовое'
                : (lm.sender_name ? lm.sender_name + ': ' : '') + (lm.body ?? ''))
            : '';
          const active = chat.id === selectedId;
          return (
            <CtxMenu key={chat.id} items={ctxItems}>
              <button onClick={() => onSelect(chat.id)}
                style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
                  padding: '8px 12px', border: 'none', minHeight: 60,
                  background: active ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                  borderLeft: '3px solid ' + (active ? 'var(--accent)' : 'transparent'),
                  cursor: 'pointer', borderBottom: '1px solid color-mix(in srgb, var(--border) 50%, transparent)' }}>
                <ChatAvatar name={chat.display_name ?? chat.kind} size={46} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {chat.is_pinned ? '📌 ' : ''}{chat.is_muted ? '🔇 ' : ''}{chat.display_name ?? '—'}
                    </span>
                    {lm && <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>{fmtTime(lm.created_at)}</span>}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginTop: 2 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                      {preview}
                    </span>
                    {chat.unread > 0 && (
                      <span style={{ background: chat.is_muted ? 'var(--border)' : 'var(--accent)', color: chat.is_muted ? 'var(--text-2)' : '#fff', borderRadius: 10,
                        padding: '1px 7px', fontSize: 11, fontWeight: 700, flexShrink: 0 }}>
                        {chat.unread > 99 ? '99+' : chat.unread}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            </CtxMenu>
          );
        })}
      </div>
    </div>
  );
}
