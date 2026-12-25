import { MessageBubble } from './MessageBubble';
import { TopicsBar } from './TopicsBar';
import { fmtDate } from './helpers';
import type { Message, ChatKind, MemberRole, Topic } from './helpers';

interface Props {
  messages: Message[];
  loadingMsgs: boolean;
  hasMore: boolean;
  chatId: string;
  chatKind: ChatKind;
  myRole: MemberRole;
  userId: string;
  typingText: string;
  msgsEndRef: React.RefObject<HTMLDivElement>;
  topics?: Topic[];
  selectedTopic?: string | null;
  onTopicSelect?(topicId: string | null): void;
  onScrollMessages(e: React.UIEvent<HTMLDivElement>): void;
  onLoadMore(): void;
  onReply(m: Message): void;
  onEdit(m: Message): void;
  onDelete(id: string, forAll: boolean): void;
  onPin(m: Message): void;
  onForward(m: Message): void;
  onReact(chatId: string, msgId: string, emoji: string): void;
  onImageClick(url: string): void;
  onComment?(m: Message): void;
  onPollChanged?(msgId: string): void;
  onRemind?(msgId: string): void;
}

export function Conversation({
  messages, loadingMsgs, hasMore, chatId, chatKind, myRole, userId, typingText,
  msgsEndRef, topics, selectedTopic, onTopicSelect, onScrollMessages, onLoadMore,
  onReply, onEdit, onDelete, onPin, onForward, onReact, onImageClick,
  onComment, onPollChanged, onRemind,
}: Props) {
  const showName = chatKind === 'group' || chatKind === 'channel';

  const nodes: React.ReactNode[] = [];
  let lastDate = '';
  for (const msg of messages) {
    const d = fmtDate(msg.created_at);
    if (d !== lastDate) {
      lastDate = d;
      nodes.push(
        <div key={'sep-' + d + msg.id} style={{ textAlign: 'center', margin: '10px 0' }}>
          <span style={{ background: 'var(--border)', color: 'var(--text-2)', borderRadius: 12, padding: '3px 12px', fontSize: 11 }}>{d}</span>
        </div>,
      );
    }
    nodes.push(
      <MessageBubble key={msg.id} msg={msg} isMine={msg.sender_id === userId}
        chatId={chatId} chatKind={chatKind} myRole={myRole} showName={showName} userId={userId}
        onReply={onReply} onEdit={onEdit} onDelete={onDelete}
        onPin={onPin} onForward={onForward} onReact={onReact} onImageClick={onImageClick}
        onComment={onComment} onPollChanged={onPollChanged} onRemind={onRemind} />,
    );
  }

  return (
    <>
      {topics && onTopicSelect && (
        <TopicsBar topics={topics} selectedTopic={selectedTopic ?? null} onSelect={onTopicSelect} />
      )}
      <div style={{ flex: 1, overflowY: 'auto', position: 'relative',
        backgroundImage: 'radial-gradient(var(--border) 1.2px, transparent 1.3px)',
        backgroundSize: '18px 18px' }}
        onScroll={onScrollMessages}>
        {loadingMsgs && !messages.length && (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>
        )}
        {hasMore && (
          <div style={{ textAlign: 'center', padding: '8px 0' }}>
            <button onClick={onLoadMore}
              style={{ background: 'var(--border)', border: 'none', borderRadius: 20, padding: '5px 16px',
                fontSize: 12, cursor: 'pointer', color: 'var(--text-2)' }}>
              Загрузить ранее
            </button>
          </div>
        )}
        <div style={{ maxWidth: 800, margin: '0 auto', padding: '8px 0' }}>
          {nodes}
        </div>
        {typingText && (
          <div style={{ maxWidth: 800, margin: '0 auto', padding: '2px 16px', fontSize: 12, color: 'var(--text-2)', fontStyle: 'italic' }}>
            {typingText}
          </div>
        )}
        <div ref={msgsEndRef} />
      </div>
    </>
  );
}
