import { createPortal } from 'react-dom';
import { useState, useRef, useEffect } from 'react';
import { showConfirm } from '../../../lib/confirm';
import { DocLinkText } from '../../../components/DocLinkChip';
import type { Message, MemberRole, ChatKind } from './helpers';
import { fmtMsgTime, nameToColor, apiFetch } from './helpers';
import { ChatAvatar, SignedMedia } from './ui';
import { PollCard } from './PollCard';

const QUICK_EMOJI = ['👍', '❤️', '🔥', '👏', '😁', '🙏'];
const EMOJI_LIST = ['😀','😂','🥰','😎','🤔','😢','😡','👍','👎','❤️','🔥','🎉','👏','🙏','✅','❌','💯','🚀','⭐','💪','😁','🫡','🤝','👀','💬'];


interface Props {
  msg: Message;
  isMine: boolean;
  isFirst: boolean;  // first in consecutive group
  isLast: boolean;   // last in consecutive group
  chatId: string;
  chatKind: ChatKind;
  myRole: MemberRole;
  userId: string;
  othersReadId?: number;
  onReply(m: Message): void;
  onEdit(m: Message): void;
  onDelete(id: number, forAll: boolean): void;
  onPin(m: Message): void;
  onForward(m: Message): void;
  onReact(chatId: string, msgId: number, emoji: string): void;
  onImageClick(url: string): void;
  onComment?(m: Message): void;
  onPollChanged?(msgId: number): void;
  onRemind?(msgId: number): void;
}

export function MessageBubble({ msg, isMine, isFirst, isLast, chatId, chatKind, myRole, userId, othersReadId,
  onReply, onEdit, onDelete, onPin, onForward, onReact, onImageClick, onComment, onPollChanged, onRemind }: Props) {
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [delMode, setDelMode] = useState(false);
  const [readers, setReaders] = useState<{ user_id: string; display_name: string }[] | null>(null);
  const longTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const touchMovedRef = useRef(false);
  const touchStartRef = useRef({ x: 0, y: 0 });

  const canDeleteForAll = isMine || ['owner', 'admin'].includes(myRole);
  const canEdit = isMine && msg.kind === 'text' && !msg.is_deleted;
  const isGroup = chatKind === 'group' || chatKind === 'channel';

  useEffect(() => {
    if (!menuPos) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenuPos(null); setDelMode(false); } };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [menuPos]);

  function openMenu(x: number, y: number) { setMenuPos({ x, y }); setDelMode(false); }

  function onTouchStart(e: React.TouchEvent) {
    if (e.touches.length !== 1) return;
    touchMovedRef.current = false;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    longTimerRef.current = setTimeout(() => {
      if (!touchMovedRef.current) openMenu(touchStartRef.current.x, touchStartRef.current.y);
    }, 500);
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchMovedRef.current) return;
    const dx = e.touches[0].clientX - touchStartRef.current.x;
    const dy = e.touches[0].clientY - touchStartRef.current.y;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      touchMovedRef.current = true;
      clearTimeout(longTimerRef.current);
    }
  }
  function onTouchEnd() { clearTimeout(longTimerRef.current); }

  if (msg.kind === 'system') return (
    <div className="tc-day" style={{ margin: '6px 0' }}>{msg.body}</div>
  );

  const cls = ['tc-m', isFirst ? 'tc-f' : '', isLast ? 'tc-l' : '', isMine ? 'tc-me' : ''].filter(Boolean).join(' ');

  return (
    <div className={cls} data-msg-id={msg.id}
      onContextMenu={e => { const tag = (e.target as HTMLElement).tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement).isContentEditable) return; e.preventDefault(); openMenu(e.clientX, e.clientY); }}
      onDoubleClick={() => { if (!msg.is_deleted) onReply(msg); }}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
      {!isMine && chatKind === 'group' && <ChatAvatar name={msg.sender_name} size={32} className="tc-av" />}
      <div className="tc-b">
        {!isMine && isFirst && (
          <div className="tc-who" style={{ color: `color-mix(in srgb,${nameToColor(msg.sender_name)} 72%,var(--ink))` }}>
            {msg.sender_name}
            {msg.sender_position && <small>{msg.sender_position}</small>}
          </div>
        )}
        {msg.is_deleted
          ? <span className="tc-tx" style={{ fontStyle: 'italic', opacity: .6 }}>Сообщение удалено</span>
          : <>
              {msg.fwd_sender_name && (
                <div style={{ fontSize: 12, color: 'var(--ink3)', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <svg viewBox="0 0 24 24" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg>
                  Переслано от {msg.fwd_sender_name}
                </div>
              )}
              {msg.reply_to_body != null && (
                <div className="tc-q">
                  <b>{msg.reply_to_sender ?? 'Вы'}</b>
                  <span>{msg.reply_to_body}</span>
                </div>
              )}
              {msg.kind === 'text' && (
                <span className="tc-tx"><DocLinkText text={msg.body ?? ''} /></span>
              )}
              {(msg.kind === 'image' || msg.kind === 'file' || msg.kind === 'voice') && msg.file_path && (
                <SignedMedia chatId={msg.chat_id || chatId} filePath={msg.file_path} mime={msg.file_mime}
                  fileName={msg.file_name} onImageClick={onImageClick} />
              )}
              {msg.kind === 'poll' && msg.poll && (
                <PollCard poll={msg.poll} messageId={msg.id} chatId={chatId} isMine={isMine}
                  myRole={myRole} onChanged={() => onPollChanged?.(msg.id)} />
              )}
              {msg.body && msg.kind !== 'text' && msg.kind !== 'poll' && (
                <span className="tc-tx">{msg.body}</span>
              )}
            </>
        }
        <span className="tc-mt">
          {msg.is_edited && 'изм. '}
          {fmtMsgTime(msg.created_at)}
          {isMine && !msg.is_deleted && (
            <span style={{ marginLeft: 3, opacity: .7, lineHeight: 1 }}>
              {(othersReadId ?? 0) >= msg.id
                ? <svg viewBox="0 0 16 10" width={16} height={10} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polyline points="1 5 4 8 9 2"/><polyline points="6 5 9 8 14 2"/></svg>
                : <svg viewBox="0 0 12 9" width={12} height={9} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 4 7 10 1"/></svg>
              }
            </span>
          )}
        </span>
        {msg.reactions && Object.keys(msg.reactions).length > 0 && (
          <div className="tc-rx" style={{ clear: 'both' }}>
            {Object.entries(msg.reactions).map(([emoji, r]) => (
              <button key={emoji} className={r.mine ? 'tc-on' : ''}
                onClick={() => onReact(chatId, msg.id, emoji)}>
                {emoji} {r.count}
              </button>
            ))}
          </div>
        )}
        {chatKind === 'channel' && onComment && !msg.is_deleted && (
          <div style={{ clear: 'both', height: 1 }} />
        )}
        {chatKind === 'channel' && onComment && !msg.is_deleted && (
          <button className="tc-cm" onClick={() => onComment(msg)}>
            {(msg.comment_count ?? 0) > 0 ? `Комментарии: ${msg.comment_count}` : 'Комментировать'}
          </button>
        )}
      </div>

      {readers !== null && createPortal(
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 9998 }} onClick={() => setReaders(null)} />
          <div className="tc tc-menu" role="dialog" style={{ position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', zIndex: 9999, minWidth: 200, padding: '10px 0' }}>
            <div style={{ padding: '4px 14px 8px', fontSize: 12, color: 'var(--ink3)', fontWeight: 600 }}>Прочитали</div>
            {readers.length === 0
              ? <div className="tc-i" style={{ color: 'var(--ink3)' }}>Никто не прочитал</div>
              : readers.map(r => <div key={r.user_id} className="tc-i">{r.display_name}</div>)
            }
          </div>
        </>,
        document.body,
      )}
      {menuPos && createPortal(
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
            onClick={() => { setMenuPos(null); setDelMode(false); }}
            onContextMenu={e => { e.preventDefault(); setMenuPos(null); setDelMode(false); }} />
          <div className="tc tc-menu" role="menu"
            style={{ position: 'fixed', left: menuPos.x, top: menuPos.y, zIndex: 9999 }}>
            {delMode ? (
              <>
                <div style={{ padding: '8px 14px 4px', fontSize: 12, color: 'var(--ink3)', fontWeight: 600 }}>Удалить сообщение</div>
                <button className="tc-i tc-bad" onClick={() => { setMenuPos(null); setDelMode(false); onDelete(msg.id, true); }}>У всех</button>
                <button className="tc-i" onClick={() => { setMenuPos(null); setDelMode(false); onDelete(msg.id, false); }}>У себя</button>
              </>
            ) : (
              <>
                {!msg.is_deleted && (
                  <div className="tc-e">
                    {QUICK_EMOJI.map(e => (
                      <button key={e} onClick={() => { setMenuPos(null); onReact(chatId, msg.id, e); }}>{e}</button>
                    ))}
                  </div>
                )}
                {!msg.is_deleted && (
                  <>
                    <button className="tc-i" onClick={() => { setMenuPos(null); onReply(msg); }}>Ответить</button>
                    <button className="tc-i" onClick={() => { setMenuPos(null); onForward(msg); }}>Переслать</button>
                    {msg.kind === 'text' && (
                      <button className="tc-i" onClick={() => { setMenuPos(null); navigator.clipboard?.writeText(msg.body ?? '').catch(() => {}); }}>Копировать текст</button>
                    )}
                    {canEdit && <button className="tc-i" onClick={() => { setMenuPos(null); onEdit(msg); }}>Изменить</button>}
                    <button className="tc-i" onClick={() => { setMenuPos(null); onPin(msg); }}>{msg.is_pinned ? 'Открепить' : 'Закрепить'}</button>
                    {isMine && (
                      <button className="tc-i" onClick={async () => {
                        setMenuPos(null);
                        const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/messages/${msg.id}/readers`);
                        setReaders(ok ? (data as { readers?: { user_id: string; display_name: string }[] }).readers ?? [] : []);
                      }}>Кто прочитал</button>
                    )}
                    {chatKind === 'channel' && onRemind && (myRole === 'admin' || myRole === 'owner') && (
                      <button className="tc-i" onClick={() => { setMenuPos(null); onRemind(msg.id); }}>Напомнить непрочитавшим</button>
                    )}
                  </>
                )}
                {!msg.is_deleted && canDeleteForAll && (
                  <button className="tc-i tc-bad" onClick={() => setDelMode(true)}>Удалить</button>
                )}
                {!msg.is_deleted && !canDeleteForAll && (
                  <button className="tc-i tc-bad" onClick={async () => {
                    setMenuPos(null);
                    const ok = await showConfirm('Удалить сообщение у себя?', { okText: 'Удалить', danger: true });
                    if (ok) onDelete(msg.id, false);
                  }}>Удалить у себя</button>
                )}
              </>
            )}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
