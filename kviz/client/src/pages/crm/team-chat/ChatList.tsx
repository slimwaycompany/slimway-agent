import { useState } from 'react';
import { CtxMenu, type CtxItem } from '../../../components/ui/CtxMenu';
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
  userId?: string;
  onSearch(q: string): void;
  onTabChange(t: Tab): void;
  onSelect(id: string): void;
  onNew(): void;
  onPin(chat: ChatItem): void;
  onLeave(chatId: string): void;
  onReload(): void;
  onClose?(): void;
}

export function ChatList({ chats, selectedId, search, tab, loadingChats, sqlMissing, userId,
  onSearch, onTabChange, onSelect, onNew, onPin, onLeave, onReload, onClose }: Props) {
  const [showArchive, setShowArchive] = useState(false);

  async function patchChat(chatId: string, body: Record<string, unknown>) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    onReload();
  }

  const archivedChats = chats.filter(c => c.is_archived);
  const filtered = chats.filter(c => {
    if (c.is_archived) return false;
    if (tab !== 'all' && c.kind !== tab) return false;
    if (!search) return true;
    const q = search.toLowerCase();
    return (c.display_name ?? '').toLowerCase().includes(q) || (c.last_message?.body ?? '').toLowerCase().includes(q);
  });

  return (
    <>
      <div className="tc-lh">
        {onClose && (
          <button className="tc-ic" aria-label="Закрыть" onClick={onClose}>
            <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        )}
        <label className="tc-find">
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input value={search} onChange={e => onSearch(e.target.value)}
            placeholder="Люди, чаты, сообщения" aria-label="Поиск" />
        </label>
        <button className="tc-ic tc-p" aria-label="Новый чат" title="Новый чат" onClick={onNew}>
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
      </div>

      <nav className="tc-tabs">
        {TABS.map(t => {
          const count = t.key === 'all'
            ? chats.filter(c => c.unread > 0).length
            : chats.filter(c => c.kind === t.key && c.unread > 0).length;
          return (
            <button key={t.key} className={tab === t.key ? 'tc-on' : ''} onClick={() => onTabChange(t.key)}>
              {t.label}{count > 0 ? <i>{count}</i> : null}
            </button>
          );
        })}
      </nav>

      <div className="tc-rows">
        {sqlMissing && (
          <div className="tc-empty">SQL не выполнен — чат недоступен</div>
        )}
        {loadingChats && !chats.length && (
          <>
            {[0,1,2,3].map(i => (
              <div key={i} className="tc-loading-row">
                <div className="tc-skel-av" />
                <div className="tc-skel" />
              </div>
            ))}
          </>
        )}
        {!loadingChats && !chats.length && !sqlMissing && (
          <div className="tc-empty">Нет чатов. Нажмите «+», чтобы начать.</div>
        )}
        {!loadingChats && chats.length > 0 && !filtered.length && (
          <div className="tc-empty">Ничего не найдено</div>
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
          const lmSender = lm?.sender_name ? lm.sender_name.split(' ')[0] : '';
          const draft = userId ? (() => { try { return localStorage.getItem(`tc-draft-${userId}-${chat.id}`) ?? ''; } catch { return ''; } })() : '';
          const lmText = !lm ? ''
            : lm.kind === 'image' ? 'Фото'
            : lm.kind === 'file' ? 'Файл'
            : lm.kind === 'voice' ? 'Голосовое'
            : (lm.body ?? '');
          const active = chat.id === selectedId;
          const muteClass = chat.is_muted ? ' tc-m' : '';
          return (
            <CtxMenu key={chat.id} items={ctxItems} className="tc tc-menu">
              <button className={`tc-row${active ? ' tc-on' : ''}`} onClick={() => onSelect(chat.id)}>
                <ChatAvatar name={chat.display_name ?? chat.kind} size={46} className="tc-av" />
                <span>
                  <span className="tc-n">
                    {chat.is_pinned && (
                      <svg viewBox="0 0 24 24" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>
                    )}
                    <s>{chat.display_name ?? '—'}</s>
                    {chat.is_muted && (
                      <svg viewBox="0 0 24 24" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
                    )}
                  </span>
                  <span className="tc-p" style={{ display: 'block' }}>
                    {draft
                      ? <><b style={{ color: 'var(--pri)' }}>Черновик: </b>{draft}</>
                      : <>{lmSender && <b>{lmSender}: </b>}{lmText}</>
                    }
                  </span>
                </span>
                <span className="tc-r">
                  <span>{lm ? fmtTime(lm.created_at) : ''}</span>
                  {(chat.unread > 0 || chat.marked_unread) ? (
                    <span className={`tc-cnt${muteClass}`}>
                      {chat.unread > 99 ? '99+' : chat.unread || ''}
                    </span>
                  ) : <span />}
                </span>
              </button>
            </CtxMenu>
          );
        })}
        {archivedChats.length > 0 && (
          <>
            <button className="tc-row" style={{ color: 'var(--ink3)', fontSize: 13 }}
              onClick={() => setShowArchive(v => !v)}>
              <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>
              <span style={{ flex: 1 }}>Архив ({archivedChats.length})</span>
              <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
                {showArchive ? <polyline points="18 15 12 9 6 15"/> : <polyline points="6 9 12 15 18 9"/>}
              </svg>
            </button>
            {showArchive && archivedChats.map(chat => (
              <button key={chat.id} className={`tc-row${chat.id === selectedId ? ' tc-on' : ''}`}
                onClick={() => onSelect(chat.id)}>
                <ChatAvatar name={chat.display_name ?? chat.kind} size={46} className="tc-av" />
                <span style={{ flex: 1 }}>
                  <span className="tc-n"><s>{chat.display_name ?? '—'}</s></span>
                </span>
                <button className="tc-ic" style={{ fontSize: 11, width: 'auto', padding: '0 6px' }}
                  onClick={e => { e.stopPropagation(); void patchChat(chat.id, { is_archived: false }); }}>
                  Из архива
                </button>
              </button>
            ))}
          </>
        )}
      </div>
    </>
  );
}
