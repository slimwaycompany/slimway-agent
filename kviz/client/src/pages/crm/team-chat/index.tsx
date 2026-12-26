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
import { ForwardModal } from './ForwardModal';
import { PinnedBar } from './PinnedBar';
import { ChatAvatar } from './ui';
import { apiFetch } from './helpers';
import type { Message } from './helpers';
import './team-chat.css';

interface Props { open: boolean; onClose(): void; initialPartnerId?: string | null; initialChatId?: string; page?: boolean; }

export default function TeamChatWindow({ open, onClose, initialPartnerId, initialChatId, page }: Props) {
  const tc = useTeamChat({ open, page, initialPartnerId, initialChatId });
  const [showCreate, setShowCreate] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [commentPost, setCommentPost] = useState<Message | null>(null);
  const [showScheduled, setShowScheduled] = useState(false);
  const [scheduledPayload, setScheduledPayload] = useState<Record<string, unknown> | null>(null);
  const [showCreatePoll, setShowCreatePoll] = useState(false);
  const [forwardMsg, setForwardMsg] = useState<Message | null>(null);
  const [chatSearch, setChatSearch] = useState('');
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchResults, setChatSearchResults] = useState<{ id: number; body: string | null; sender_name: string; created_at: string }[]>([]);
  const [chatMembers, setChatMembers] = useState<{ user_id: string; display_name: string }[]>([]);

  useEffect(() => {
    if (!selectedId || !selectedChat || selectedChat.kind === 'dm' || selectedChat.kind === 'notes') {
      setChatMembers([]); return;
    }
    apiFetch(`/kviz/api/team-chat/chats/${selectedId}`)
      .then(({ ok, data }) => {
        if (ok) setChatMembers(((data.members as { user_id: string; display_name: string }[]) ?? []).filter(m => m.user_id !== userId));
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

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
    msgsEndRef, textareaRef, fileInputRef, msgsError,
    topics, selectedTopic, setSelectedTopic, loadChats, loadMessages, loadAround, sendMessage, handleFiles,
    deleteMessage, pinMessage, reactToMessage, pinChat, leaveChat, onScrollMessages,
  } = tc;

  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1180;
  const showList = !isPhone || mobileView === 'list';
  const showChatPanel = !isPhone || mobileView === 'chat';
  const rightPanel: 'info' | 'comments' | null = commentPost ? 'comments' : showInfo ? 'info' : null;
  const infoOverlay = rightPanel !== null && isNarrow;
  const infoColumn = rightPanel !== null && !isNarrow;

  // CSS modifier classes on tc-win
  const winMods = [
    infoColumn ? '' : 'tc-noinfo',
    infoOverlay ? 'tc-over' : '',
    (isPhone && mobileView === 'chat') ? 'tc-chat' : '',
  ].filter(Boolean).join(' ');

  function handleSelect(id: string) {
    setSelectedId(id);
    if (isPhone) setMobileView('chat');
  }

  const lastReadId = selectedChat?.last_read_id ?? 0;

  return (
    <>
      <div className={`tc tc-win ${winMods}`} style={{ height: '100dvh' }}>

        {/* Left: chat list */}
        {showList && (
          <aside className="tc-list">
            <ChatList
              chats={chats} selectedId={selectedId} search={search}
              tab={tab as 'all' | 'dm' | 'group' | 'channel'}
              loadingChats={loadingChats} sqlMissing={sqlMissing}
              userId={userId}
              onSearch={setSearch} onTabChange={setTab}
              onSelect={handleSelect} onNew={() => setShowCreate(true)}
              onPin={pinChat} onLeave={leaveChat} onReload={loadChats}
              onClose={isPhone ? onClose : undefined}
            />
          </aside>
        )}

        {/* Center: conversation */}
        {showChatPanel && (
          <main className="tc-conv">
            <header className="tc-ch">
              {isPhone && mobileView === 'chat' && (
                <button className="tc-ic tc-back" aria-label="Назад" onClick={() => setMobileView('list')}>
                  <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
                </button>
              )}
              {selectedChat ? (
                <>
                  <ChatAvatar name={selectedChat.display_name ?? selectedChat.kind} size={38}
                    className={`tc-av${rightPanel === 'info' ? ' tc-on' : ''}`} />
                  <button className="tc-t" onClick={() => setShowInfo(v => !v)}>
                    <b>{selectedChat.display_name ?? '—'}</b>
                    {typingText
                      ? <small className="tc-a">{typingText}</small>
                      : <small>{selectedChat.member_count > 0 ? `${selectedChat.member_count} участников` : ''}</small>
                    }
                  </button>
                </>
              ) : (
                <button className="tc-t" style={{ cursor: 'default' }}>
                  <b>Чат сотрудников</b>
                </button>
              )}

              {selectedChat && (
                <button className={`tc-ic${chatSearchOpen ? ' tc-on' : ''}`} aria-label="Поиск" title="Поиск в чате"
                  onClick={() => { setChatSearchOpen(v => !v); if (chatSearchOpen) { setChatSearch(''); setChatSearchResults([]); } }}>
                  <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                </button>
              )}
              {selectedChat && (myRole === 'owner' || myRole === 'admin') && (selectedChat.kind === 'group' || selectedChat.kind === 'channel') && (
                <button className="tc-ic tc-h" aria-label="Участники" title="Участники"
                  onClick={() => setShowMembers(v => !v)}>
                  <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                </button>
              )}
              {selectedChat && canSend && (
                <button className="tc-ic tc-h" aria-label="Отложенные" title="Отложенные сообщения"
                  onClick={() => setShowScheduled(v => !v)}>
                  <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                </button>
              )}
              {selectedChat && (myRole === 'owner' || myRole === 'admin') && (selectedChat.kind === 'group' || selectedChat.kind === 'channel') && (
                <button className="tc-ic tc-h" aria-label="Настройки" title="Настройки чата"
                  onClick={() => setShowSettings(v => !v)}>
                  <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
                </button>
              )}
              <button className={`tc-ic${rightPanel === 'info' ? ' tc-on' : ''}`} aria-label="Информация"
                onClick={() => { setCommentPost(null); setShowInfo(v => !v); }}>
                <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
              </button>
              <button className="tc-ic" aria-label="Закрыть" onClick={onClose}>
                <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </header>

            {!selectedId ? (
              <div className="tc-empty" style={{ flex: 1 }}>Выберите чат</div>
            ) : (
              <>
                <PinnedBar chatId={selectedId} onScrollTo={msgId => {
                  const el = document.querySelector(`[data-msg-id="${msgId}"]`);
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  else void loadAround(selectedId, msgId);
                }} />

                {chatSearchOpen && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', borderBottom: '1px solid var(--line)', background: 'var(--panel)' }}>
                    <label className="tc-find" style={{ flex: 1 }}>
                      <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                      <input autoFocus value={chatSearch} onChange={async e => {
                        const q = e.target.value; setChatSearch(q);
                        if (q.length < 2) { setChatSearchResults([]); return; }
                        const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/search?q=${encodeURIComponent(q)}`);
                        if (ok) setChatSearchResults((data as { messages?: { id: number; body: string | null; sender_name: string; created_at: string }[] }).messages ?? []);
                      }} placeholder="Поиск в чате" />
                    </label>
                    <button className="tc-ic" onClick={() => { setChatSearchOpen(false); setChatSearch(''); setChatSearchResults([]); }}>
                      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                  </div>
                )}
                {chatSearchOpen && chatSearchResults.length > 0 && (
                  <div style={{ maxHeight: 200, overflowY: 'auto', borderBottom: '1px solid var(--line)', background: 'var(--panel)' }}>
                    {chatSearchResults.map(r => (
                      <button key={r.id} className="tc-row" onClick={() => {
                        const el = document.querySelector(`[data-msg-id="${r.id}"]`);
                        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        else void loadAround(selectedId, r.id);
                        setChatSearchOpen(false); setChatSearch(''); setChatSearchResults([]);
                      }}>
                        <span style={{ flex: 1, overflow: 'hidden' }}>
                          <span className="tc-n"><s>{r.sender_name}</s></span>
                          <span style={{ display: 'block', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--ink2)' }}>{r.body}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <Conversation
                  messages={messages} loadingMsgs={loadingMsgs} hasMore={hasMore}
                  msgsError={msgsError} onRetry={() => void loadMessages(selectedId)}
                  chatId={selectedId} chatKind={selectedChat?.kind ?? 'dm'} myRole={myRole}
                  userId={userId} typingText={typingText} lastReadId={lastReadId}
                  othersReadId={selectedChat?.others_read_id ?? 0}
                  msgsEndRef={msgsEndRef} onScrollMessages={onScrollMessages}
                  onLoadMore={() => { if (messages.length) void loadMessages(selectedId, String(messages[0].id)); }}
                  onReply={setReplyTo}
                  onEdit={m => { setEditMsg(m); setInputText(m.body ?? ''); textareaRef.current?.focus(); }}
                  onDelete={deleteMessage} onPin={pinMessage}
                  onForward={m => setForwardMsg(m)}
                  onReact={reactToMessage} onImageClick={url => setLightboxUrl(url)}
                  topics={topics} selectedTopic={selectedTopic} onTopicSelect={setSelectedTopic}
                  onComment={setCommentPost}
                  onPollChanged={() => { if (selectedId) void loadMessages(selectedId); }}
                  onRemind={msgId => void apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${msgId}/remind`, { method: 'POST' })}
                />

                {canSend ? (
                  <Composer
                    inputText={inputText} replyTo={replyTo} editMsg={editMsg}
                    pendingVoiceUrl={pendingVoiceUrl} sending={sending}
                    textareaRef={textareaRef} fileInputRef={fileInputRef} isPhone={isPhone}
                    members={chatMembers}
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
                ) : (
                  <div className="tc-ro-ch">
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

                {/* Info/comments overlay on narrow screens */}
                {infoOverlay && selectedChat && (
                  <div style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: 300, zIndex: 4,
                    boxShadow: '-4px 0 20px rgba(0,0,0,.12)' }}>
                    {rightPanel === 'comments' && commentPost
                      ? <CommentThread post={commentPost} chatId={selectedChat.id} userId={userId} myRole={myRole} isPhone={isPhone} onClose={() => setCommentPost(null)} />
                      : <InfoPanel chat={selectedChat} myRole={myRole} userId={userId}
                          onClose={() => setShowInfo(false)}
                          onLeave={(selectedChat.kind === 'group' || selectedChat.kind === 'channel') ? () => leaveChat(selectedChat.id) : undefined}
                          onAddMember={() => setShowMembers(true)}
                          onReload={loadChats} />
                    }
                  </div>
                )}
              </>
            )}
          </main>
        )}

        {/* Right: info / comments column (wide screens) */}
        {infoColumn && selectedChat && (
          rightPanel === 'comments' && commentPost
            ? <CommentThread post={commentPost} chatId={selectedChat.id} userId={userId} myRole={myRole} isPhone={false} onClose={() => setCommentPost(null)} />
            : <InfoPanel chat={selectedChat} myRole={myRole} userId={userId}
                onClose={() => setShowInfo(false)}
                onLeave={(selectedChat.kind === 'group' || selectedChat.kind === 'channel') ? () => leaveChat(selectedChat.id) : undefined}
                onAddMember={() => setShowMembers(true)}
                onReload={loadChats} />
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
      {forwardMsg && (
        <ForwardModal msg={forwardMsg} chats={chats}
          onClose={() => setForwardMsg(null)}
          onDone={() => setForwardMsg(null)} />
      )}
    </>
  );
}
