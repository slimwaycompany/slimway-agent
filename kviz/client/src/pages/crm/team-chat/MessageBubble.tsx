import { useState, useRef, useEffect } from 'react';
import { Tip } from '../../../components/Tip';
import { showConfirm } from '../../../lib/confirm';
import { DocLinkText } from '../../../components/DocLinkChip';
import type { Message, MemberRole, ChatKind } from './helpers';
import { fmtTime, nameToColor } from './helpers';
import { ChatAvatar, SignedMedia } from './ui';
import { PollCard } from './PollCard';

const QUICK_EMOJI = ['👍', '❤️', '🔥', '👏', '😁', '🙏'];

interface Props {
  msg: Message;
  isMine: boolean;
  chatId: string;
  chatKind: ChatKind;
  myRole: MemberRole;
  showName: boolean;
  userId: string;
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

export function MessageBubble({ msg, isMine, chatId, chatKind, myRole, showName, userId,
  onReply, onEdit, onDelete, onPin, onForward, onReact, onImageClick, onComment, onPollChanged, onRemind }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const longTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const touchMovedRef = useRef(false);

  const canDeleteForAll = isMine || ['owner', 'admin'].includes(myRole);
  const canEdit = isMine && msg.kind === 'text' && !msg.is_deleted;
  const isGroup = chatKind === 'group' || chatKind === 'channel';

  useEffect(() => {
    if (!menuOpen && !delOpen) return;
    function close(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false); setDelOpen(false);
      }
    }
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen, delOpen]);

  function handleTouchStart() {
    touchMovedRef.current = false;
    longTimerRef.current = setTimeout(() => { if (!touchMovedRef.current) setMenuOpen(true); }, 500);
  }
  function handleTouchMove() { touchMovedRef.current = true; clearTimeout(longTimerRef.current); }
  function handleTouchEnd() { clearTimeout(longTimerRef.current); }

  // Mine: soft teal, NOT solid accent with white text
  const bg = isMine ? 'color-mix(in srgb, var(--accent) 22%, var(--surface))' : 'var(--surface)';
  const br = isMine ? '18px 18px 4px 18px' : '18px 18px 18px 4px';

  if (msg.kind === 'system') return (
    <div style={{ textAlign: 'center', margin: '6px 0' }}>
      <span style={{ background: 'var(--border)', color: 'var(--text-2)', borderRadius: 12, padding: '3px 12px', fontSize: 12 }}>
        {msg.body}
      </span>
    </div>
  );

  return (
    <div style={{ display: 'flex', justifyContent: isMine ? 'flex-end' : 'flex-start',
      marginBottom: 2, padding: '1px 12px', gap: 6, alignItems: 'flex-end' }}>
      {!isMine && <ChatAvatar name={msg.sender_name} size={28} />}
      <div style={{ position: 'relative', maxWidth: '65%' }}>
        <div
          onContextMenu={e => { e.preventDefault(); setMenuOpen(true); setDelOpen(false); }}
          onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}
          style={{ background: bg, border: isMine ? 'none' : '1px solid var(--border)', borderRadius: br, padding: '8px 12px' }}>
          {!isMine && showName && (
            <div style={{ fontSize: 11, fontWeight: 700, color: nameToColor(msg.sender_name), marginBottom: 3 }}>
              {msg.sender_name}
            </div>
          )}
          {msg.is_deleted
            ? <span style={{ fontStyle: 'italic', color: 'var(--text-2)', fontSize: 13 }}>Сообщение удалено</span>
            : <>
                {msg.reply_to_body != null && (
                  <div style={{ borderLeft: '2px solid var(--accent)', paddingLeft: 8, marginBottom: 6, opacity: .8, overflow: 'hidden', borderRadius: '0 6px 6px 0', cursor: 'pointer' }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent)', marginBottom: 1 }}>{msg.reply_to_sender}</div>
                    <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--text-2)' }}>{msg.reply_to_body}</div>
                  </div>
                )}
                {msg.kind === 'text' && (
                  <div style={{ fontSize: 14, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--text)' }}>
                    <DocLinkText text={msg.body ?? ''} />
                  </div>
                )}
                {(msg.kind === 'image' || msg.kind === 'file' || msg.kind === 'voice') && msg.file_path && (
                  <SignedMedia chatId={chatId} filePath={msg.file_path} mime={msg.file_mime}
                    fileName={msg.file_name} onImageClick={onImageClick} />
                )}
                {msg.kind === 'poll' && msg.poll && (
                  <PollCard poll={msg.poll} messageId={msg.id} chatId={chatId} isMine={isMine}
                    myRole={myRole} onChanged={() => onPollChanged?.(msg.id)} />
                )}
                {msg.body && msg.kind !== 'text' && msg.kind !== 'poll' && (
                  <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 4 }}>{msg.body}</div>
                )}
              </>
          }
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3, justifyContent: 'flex-end' }}>
            {msg.is_edited && <span style={{ fontSize: 10, color: 'var(--text-2)' }}>изм.</span>}
            {msg.is_pinned && <span style={{ fontSize: 10 }}>📌</span>}
            <span style={{ fontSize: 10, color: 'var(--text-2)' }}>{fmtTime(msg.created_at)}</span>
          </div>
        </div>

        {/* Comments button (channel posts) */}
        {chatKind === 'channel' && onComment && !msg.is_deleted && (
          <div style={{ marginTop: 4 }}>
            <button onClick={() => onComment(msg)}
              style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 20, padding: '3px 10px',
                fontSize: 12, cursor: 'pointer', color: 'var(--text-2)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              💬 {(msg.comment_count ?? 0) > 0 ? `Комментарии: ${msg.comment_count}` : 'Комментировать'}
            </button>
          </div>
        )}

        {/* Reactions chips */}
        {msg.reactions && Object.keys(msg.reactions).length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
            {Object.entries(msg.reactions).map(([emoji, r]) => (
              <button key={emoji} onClick={() => onReact(chatId, msg.id, emoji)}
                style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '2px 8px',
                  borderRadius: 20, border: '1px solid ' + (r.mine ? 'var(--accent)' : 'var(--border)'),
                  background: r.mine ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'var(--surface)',
                  cursor: 'pointer', fontSize: 13, lineHeight: 1 }}>
                {emoji} <span style={{ fontSize: 11, color: 'var(--text-2)' }}>{r.count}</span>
              </button>
            ))}
          </div>
        )}

        {/* Context menu */}
        {(menuOpen || delOpen) && (
          <div ref={menuRef} style={{
            position: 'absolute', [isMine ? 'right' : 'left']: 0, bottom: '100%',
            background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12,
            boxShadow: '0 4px 20px rgba(0,0,0,.18)', zIndex: 10, minWidth: 180, overflow: 'hidden',
          }}>
            {delOpen ? <>
              <div style={{ padding: '10px 14px 6px', fontSize: 13, fontWeight: 600, color: 'var(--text-2)' }}>Удалить сообщение</div>
              <Btn danger onClick={() => { setDelOpen(false); onDelete(msg.id, true); }}>У всех</Btn>
              <Btn onClick={() => { setDelOpen(false); onDelete(msg.id, false); }}>У себя</Btn>
            </> : <>
              {/* Quick emoji row */}
              {!msg.is_deleted && (
                <div style={{ display: 'flex', gap: 2, padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                  {QUICK_EMOJI.map(e => (
                    <button key={e} onClick={() => { setMenuOpen(false); onReact(chatId, msg.id, e); }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 20, padding: '2px 3px', borderRadius: 6, lineHeight: 1 }}>
                      {e}
                    </button>
                  ))}
                </div>
              )}
              {!msg.is_deleted && <>
                <Tip id="team-chat.reply"><Btn onClick={() => { setMenuOpen(false); onReply(msg); }}>Ответить</Btn></Tip>
                <Btn onClick={() => { setMenuOpen(false); onForward(msg); }}>Переслать</Btn>
                {msg.kind === 'text' && (
                  <Btn onClick={() => { setMenuOpen(false); navigator.clipboard?.writeText(msg.body ?? '').catch(() => {}); }}>Копировать текст</Btn>
                )}
                {canEdit && <Btn onClick={() => { setMenuOpen(false); onEdit(msg); }}>Редактировать</Btn>}
                <Btn onClick={() => { setMenuOpen(false); onPin(msg); }}>{msg.is_pinned ? 'Открепить' : 'Закрепить'}</Btn>
                {isGroup && isMine && <Btn onClick={() => setMenuOpen(false)}>Кто прочитал</Btn>}
                {chatKind === 'channel' && onRemind && (myRole === 'admin' || myRole === 'owner') && (
                  <Btn onClick={() => { setMenuOpen(false); onRemind(msg.id); }}>Напомнить непрочитавшим</Btn>
                )}
              </>}
              {!msg.is_deleted && canDeleteForAll && (
                <Btn danger onClick={() => { setMenuOpen(false); setDelOpen(true); }}>Удалить</Btn>
              )}
              {!msg.is_deleted && !canDeleteForAll && (
                <Btn danger onClick={async () => {
                  setMenuOpen(false);
                  const ok = await showConfirm('Удалить сообщение у себя?', { okText: 'Удалить', danger: true });
                  if (ok) onDelete(msg.id, false);
                }}>Удалить у себя</Btn>
              )}
            </>}
          </div>
        )}
      </div>
    </div>
  );
}

function Btn({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} style={{
      display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px',
      background: 'none', border: 'none', borderBottom: '1px solid var(--border)',
      cursor: 'pointer', fontSize: 13, color: danger ? 'var(--danger,#ef4444)' : 'var(--text)',
    }}>{children}</button>
  );
}
