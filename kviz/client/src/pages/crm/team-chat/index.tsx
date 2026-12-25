import { useState, useEffect } from 'react';
import { useTeamChat } from './useTeamChat';
import { ChatList } from './ChatList';
import { Conversation } from './Conversation';
import { Composer } from './Composer';
import { InfoPanel } from './InfoPanel';
import { CreateChatModal, MembersPanel, SettingsPanel } from './ChatSettings';
import { CommentThread } from './CommentThread';
import { ScheduledList, SchedulePicker } from './ScheduledList';
import { CreatePoll } from './CreatePoll';
import { ChatAvatar } from './ui';
import { Tip } from '../../../components/Tip';
import { apiFetch } from './helpers';
import type { Message } from './helpers';

interface Props { open: boolean; onClose(): void; initialPartnerId?: string | null; page?: boolean; }

export default function TeamChatWindow({ open, onClose, initialPartnerId, page }: Props) {
  const tc = useTeamChat({ open, page, initialPartnerId });
  const [showCreate, setShowCreate] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [commentPost, setCommentPost] = useState<Message | null>(null);
  const [showScheduled, setShowScheduled] = useState(false);
  const [scheduledPayload, setScheduledPayload] = useState<Record<string, unknown> | null>(null);
  const [showCreatePoll, setShowCreatePoll] = useState(false);

  // Esc to close
  useEffect(() => {
    if (!open && !page) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, page, onClose]);

  if (!open && !page) return null;

  const {
    userId, chats, setChats, loadingChats, sqlMissing,
    search, setSearch, tab, setTab, selectedId, setSelectedId,
    selectedChat, myRole, canSend,
    messages, loadingMsgs, hasMore,
    inputText, setInputText, onInputChange, replyTo, setReplyTo, editMsg, setEditMsg,
    lightboxUrl, setLightboxUrl, typingText,
    sending, pendingVoice, pendingVoiceUrl, setPendingVoice, setPendingVoiceUrl,
    showInfo, setShowInfo, mobileView, setMobileView, isPhone,
    msgsEndRef, textareaRef, fileInputRef,
    topics, selectedTopic, setSelectedTopic, loadChats, loadMessages, sendMessage, handleFiles,
    deleteMessage, pinMessage, reactToMessage, pinChat, leaveChat, onScrollMessages,
  } = tc;

  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1180;
  const showList = !isPhone || mobileView === 'list';
  const showChatPanel = !isPhone || mobileView === 'chat';
  // Comment thread replaces info panel when open; on phone it's a separate view
  const rightPanel: 'info' | 'comments' | null = commentPost ? 'comments' : showInfo ? 'info' : null;
  const infoOverlay = rightPanel !== null && isNarrow;
  const infoColumn = rightPanel !== null && !isNarrow;

  function handleSelect(id: string) {
    setSelectedId(id);
    if (isPhone) setMobileView('chat');
  }

  const windowStyle = page
    ? { position: 'fixed' as const, inset: 0, background: 'var(--surface)', display: 'flex', overflow: 'hidden' }
    : { position: 'fixed' as const, top: '2%', left: '2%', width: '96%', height: '96%',
        background: 'var(--surface)', borderRadius: 18, zIndex: 9201, display: 'flex',
        overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,.35)' };

  return (
    <>
      {!page && <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9200 }} onClick={onClose} />}

      <div style={windowStyle}>

        {/* Left: chat list (320px) */}
        {showList && (
          <div style={{
            width: isPhone ? '100%' : 320,
            flexShrink: 0,
            borderRight: isPhone ? 'none' : '1px solid var(--border)',
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
          }}>
            <ChatList
              chats={chats} selectedId={selectedId} search={search}
              tab={tab as 'all' | 'dm' | 'group' | 'channel'}
              loadingChats={loadingChats} sqlMissing={sqlMissing}
              onSearch={setSearch} onTabChange={setTab}
              onSelect={handleSelect} onNew={() => setShowCreate(true)}
              onPin={pinChat} onLeave={leaveChat} onReload={loadChats}
            />
          </div>
        )}

        {/* Center: conversation */}
        {showChatPanel && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative', minWidth: 0 }}>

            {/* Chat header */}
            <div style={{ display: 'flex', alignItems: 'center', padding: '8px 12px',
              borderBottom: '1px solid var(--border)', gap: 8, flexShrink: 0 }}>
              {isPhone && mobileView === 'chat' && (
                <button onClick={() => setMobileView('list')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: '2px 6px 2px 0' }}>
                  ←
                </button>
              )}
              {selectedChat ? (
                <Tip id="team-chat.info-btn">
                <button onClick={() => setShowInfo(v => !v)}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 'none',
                    cursor: 'pointer', flex: 1, minWidth: 0, textAlign: 'left', padding: 0 }}>
                  <ChatAvatar name={selectedChat.display_name ?? selectedChat.kind} size={34} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {selectedChat.display_name ?? '—'}
                    </div>
                    {typingText && (
                      <div style={{ fontSize: 12, color: 'var(--accent)', fontStyle: 'italic' }}>{typingText}</div>
                    )}
                  </div>
                </button>
                </Tip>
              ) : (
                <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Чат сотрудников</span>
              )}

              {selectedChat && (myRole === 'owner' || myRole === 'admin') && (selectedChat.kind === 'group' || selectedChat.kind === 'channel') && (
                <button onClick={() => setShowMembers(v => !v)}
                  style={{ background: 'none', border: '1px solid var(--border)', cursor: 'pointer',
                    color: 'var(--text-2)', fontSize: 13, padding: '4px 8px', borderRadius: 6 }}>
                  👥 {selectedChat.member_count}
                </button>
              )}
              {selectedChat && canSend && (
                <button onClick={() => setShowScheduled(v => !v)} title="Отложенные сообщения"
                  style={{ background: 'none', border: '1px solid var(--border)', cursor: 'pointer',
                    color: 'var(--text-2)', fontSize: 13, padding: '4px 8px', borderRadius: 6 }}>
                  ⏰
                </button>
              )}
              {selectedChat && (myRole === 'owner' || myRole === 'admin') && (selectedChat.kind === 'group' || selectedChat.kind === 'channel') && (
                <button onClick={() => setShowSettings(v => !v)}
                  style={{ background: 'none', border: '1px solid var(--border)', cursor: 'pointer',
                    color: 'var(--text-2)', fontSize: 13, padding: '4px 8px', borderRadius: 6 }}>
                  ⚙
                </button>
              )}

              <button onClick={onClose}
                style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: '2px 6px', flexShrink: 0 }}>
                ✕
              </button>
            </div>

            {/* Messages or placeholder */}
            {!selectedId ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexDirection: 'column', gap: 12, color: 'var(--text-2)',
                backgroundImage: 'radial-gradient(var(--border) 1.2px, transparent 1.3px)', backgroundSize: '18px 18px' }}>
                <span style={{ fontSize: 40 }}>💬</span>
                <span style={{ fontSize: 15 }}>Выберите чат</span>
              </div>
            ) : (
              <>
                <Conversation
                  messages={messages} loadingMsgs={loadingMsgs} hasMore={hasMore}
                  chatId={selectedId} chatKind={selectedChat?.kind ?? 'dm'} myRole={myRole}
                  userId={userId} typingText={typingText}
                  msgsEndRef={msgsEndRef} onScrollMessages={onScrollMessages}
                  onLoadMore={() => { if (messages.length) void loadMessages(selectedId, messages[0].created_at); }}
                  onReply={setReplyTo}
                  onEdit={m => { setEditMsg(m); setInputText(m.body ?? ''); textareaRef.current?.focus(); }}
                  onDelete={deleteMessage} onPin={pinMessage}
                  onForward={m => setInputText('[Переслано] ' + (m.body ?? ''))}
                  onReact={reactToMessage} onImageClick={url => setLightboxUrl(url)}
                  topics={topics} selectedTopic={selectedTopic} onTopicSelect={setSelectedTopic}
                  onComment={setCommentPost}
                  onPollChanged={() => { if (selectedId) void loadMessages(selectedId); }}
                  onRemind={msgId => void apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${msgId}/remind`, { method: 'POST' })}
                />

                {canSend && (
                  <Composer
                    inputText={inputText} replyTo={replyTo} editMsg={editMsg}
                    pendingVoiceUrl={pendingVoiceUrl} sending={sending}
                    textareaRef={textareaRef} fileInputRef={fileInputRef} isPhone={isPhone}
                    onChange={onInputChange} onSend={() => void sendMessage()} onFiles={handleFiles}
                    onSendSilent={() => void sendMessage({ isSilent: true })}
                    onSchedule={() => {
                      const payload: Record<string, unknown> = { body: inputText.trim(), kind: 'text' };
                      if (selectedTopic) payload.topic_id = selectedTopic;
                      setScheduledPayload(payload);
                    }}
                    onCreatePoll={() => setShowCreatePoll(true)}
                    onPaste={e => { const files = e.clipboardData?.files; if (files?.length) { e.preventDefault(); void handleFiles(files); } }}
                    onDrop={e => { e.preventDefault(); void handleFiles(e.dataTransfer.files); }}
                    onCancelReply={() => setReplyTo(null)}
                    onCancelEdit={() => { setEditMsg(null); setInputText(''); }}
                    onVoiceDone={blob => { setPendingVoice(blob); setPendingVoiceUrl(URL.createObjectURL(blob)); }}
                    onCancelVoice={() => {
                      setPendingVoice(null);
                      if (pendingVoiceUrl) URL.revokeObjectURL(pendingVoiceUrl);
                      setPendingVoiceUrl(null);
                    }}
                  />
                )}
                {!canSend && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '10px 16px',
                    textAlign: 'center', color: 'var(--text-2)', fontSize: 13, flexShrink: 0 }}>
                    Только владелец и администраторы могут писать в этот канал
                  </div>
                )}

                {showMembers && selectedId && (
                  <MembersPanel chatId={selectedId} myRole={myRole} onClose={() => setShowMembers(false)} />
                )}
                {showSettings && selectedId && (
                  <SettingsPanel chatId={selectedId} myRole={myRole} chatKind={selectedChat?.kind} onClose={() => setShowSettings(false)}
                    onUpdated={newName => setChats(cs => cs.map(c => c.id === selectedId ? { ...c, display_name: newName || c.display_name } : c))} />
                )}
                {showScheduled && selectedId && (
                  <ScheduledList chatId={selectedId} onClose={() => setShowScheduled(false)} />
                )}
              </>
            )}

            {/* Right panel overlay on narrow screens */}
            {infoOverlay && selectedChat && (
              <div style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: 300, zIndex: 4,
                boxShadow: '-4px 0 20px rgba(0,0,0,.12)' }}>
                {rightPanel === 'comments' && commentPost
                  ? <CommentThread post={commentPost} chatId={selectedChat.id} userId={userId} myRole={myRole} isPhone={isPhone} onClose={() => setCommentPost(null)} />
                  : <InfoPanel chat={selectedChat} myRole={myRole} userId={userId} onClose={() => setShowInfo(false)} />
                }
              </div>
            )}
          </div>
        )}

        {/* Right: info panel / comment thread (3rd column, wide screens only) */}
        {infoColumn && selectedChat && (
          <div style={{ width: 300, flexShrink: 0, overflow: 'hidden' }}>
            {rightPanel === 'comments' && commentPost
              ? <CommentThread post={commentPost} chatId={selectedChat.id} userId={userId} myRole={myRole} isPhone={false} onClose={() => setCommentPost(null)} />
              : <InfoPanel chat={selectedChat} myRole={myRole} userId={userId} onClose={() => setShowInfo(false)} />
            }
          </div>
        )}
      </div>

      {/* Lightbox */}
      {lightboxUrl && (
        <div onClick={() => setLightboxUrl(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', zIndex: 9400,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={lightboxUrl} alt="фото" style={{ maxWidth: '95vw', maxHeight: '95dvh', borderRadius: 8, objectFit: 'contain' }} />
        </div>
      )}

      {showCreate && (
        <CreateChatModal onClose={() => setShowCreate(false)}
          onCreated={chat => { setChats(cs => [chat, ...cs]); setSelectedId(chat.id); if (isPhone) setMobileView('chat'); }} />
      )}
      {scheduledPayload && selectedId && (
        <SchedulePicker chatId={selectedId} payload={scheduledPayload}
          onDone={() => { setScheduledPayload(null); setInputText(''); textareaRef.current && (textareaRef.current.style.height = 'auto'); }}
          onCancel={() => setScheduledPayload(null)} />
      )}
      {showCreatePoll && selectedId && (
        <CreatePoll chatId={selectedId}
          onDone={() => { setShowCreatePoll(false); void loadMessages(selectedId); }}
          onCancel={() => setShowCreatePoll(false)} />
      )}
    </>
  );
}
