import { MessageBubble } from './MessageBubble';
import { TopicsBar } from './TopicsBar';
import { fmtDate } from './helpers';
import type { Message, ChatKind, MemberRole, Topic } from './helpers';

interface Props {
  messages: Message[];
  loadingMsgs: boolean;
  hasMore: boolean;
  msgsError?: string | null;
  onRetry?(): void;
  chatId: string;
  chatKind: ChatKind;
  myRole: MemberRole;
  userId: string;
  typingText: string;
  lastReadId: number;
  othersReadId?: number;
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

const GROUP_GAP_MS = 10 * 60 * 1000;

export function Conversation({
  messages, loadingMsgs, hasMore, msgsError, onRetry, chatId, chatKind, myRole, userId, typingText, lastReadId, othersReadId,
  msgsEndRef, topics, selectedTopic, onTopicSelect, onScrollMessages, onLoadMore,
  onReply, onEdit, onDelete, onPin, onForward, onReact, onImageClick,
  onComment, onPollChanged, onRemind,
}: Props) {
  const showName = chatKind === 'group' || chatKind === 'channel';

  // Build grouped message nodes
  const nodes: React.ReactNode[] = [];
  let lastDate = '';
  let newDividerShown = false;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const prev = messages[i - 1];
    const next = messages[i + 1];

    // Date divider
    const d = fmtDate(msg.created_at);
    if (d !== lastDate) {
      lastDate = d;
      nodes.push(<span key={'day-' + d + msg.id} className="tc-day">{d}</span>);
    }

    // "New messages" divider: first unread message after last-read
    if (!newDividerShown && lastReadId > 0 && msg.sender_id !== userId && msg.id > lastReadId) {
      newDividerShown = true;
      nodes.push(<span key="tc-new" className="tc-new">Новые сообщения</span>);
    }

    // Grouping: same sender, same minute-block (within GROUP_GAP_MS)
    const sameAsPrev = prev && prev.kind !== 'system' && msg.kind !== 'system'
      && prev.sender_id === msg.sender_id
      && new Date(msg.created_at).getTime() - new Date(prev.created_at).getTime() < GROUP_GAP_MS;
    const sameAsNext = next && next.kind !== 'system' && msg.kind !== 'system'
      && next.sender_id === msg.sender_id
      && new Date(next.created_at).getTime() - new Date(msg.created_at).getTime() < GROUP_GAP_MS;

    const isFirst = !sameAsPrev;
    const isLast = !sameAsNext;

    nodes.push(
      <MessageBubble key={msg.id} msg={msg}
        isMine={msg.sender_id === userId}
        isFirst={isFirst} isLast={isLast}
        chatId={chatId} chatKind={chatKind} myRole={myRole} userId={userId}
        othersReadId={othersReadId}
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
      <div className="tc-msgs" onScroll={onScrollMessages}>
        {msgsError && (
          <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--err, #ef4444)' }}>
            {msgsError}
            {onRetry && <button className="tc-day" style={{ marginLeft: 8, cursor: 'pointer', background: 'var(--pop)' }} onClick={onRetry}>Повторить</button>}
          </div>
        )}
        {loadingMsgs && !messages.length && !msgsError && (
          <div className="tc-th">
            {[0,1,2,3].map(i => <div key={i} className="tc-skel-msg" />)}
          </div>
        )}
        {hasMore && (
          <div style={{ textAlign: 'center', padding: '8px 0' }}>
            <button onClick={onLoadMore} className="tc-day" style={{ cursor: 'pointer', background: 'var(--pop)' }}>
              Загрузить ранее
            </button>
          </div>
        )}
        <div className="tc-th">
          {nodes}
        </div>
        {typingText && (
          <div style={{ padding: '2px 16px', fontSize: 12, color: 'var(--ink3)', fontStyle: 'italic' }}>
            {typingText}
          </div>
        )}
        <div ref={msgsEndRef} />
      </div>
    </>
  );
}
