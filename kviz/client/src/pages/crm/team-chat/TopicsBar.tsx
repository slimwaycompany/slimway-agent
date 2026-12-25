import { Tip } from '../../../components/Tip';
import type { Topic } from './helpers';

interface Props {
  topics: Topic[];
  selectedTopic: string | null;
  onSelect(topicId: string | null): void;
}

export function TopicsBar({ topics, selectedTopic, onSelect }: Props) {
  if (!topics.length) return null;

  return (
    <div style={{
      display: 'flex', overflowX: 'auto', gap: 6, padding: '6px 12px 6px',
      borderBottom: '1px solid var(--border)', flexShrink: 0,
      scrollbarWidth: 'none',
    }}>
      <Tip id="team-chat.topics-bar">
        <button onClick={() => onSelect(null)}
          style={{
            flexShrink: 0, padding: '4px 12px', borderRadius: 20, border: '1.5px solid var(--border)',
            background: selectedTopic === null ? 'var(--accent)' : 'var(--surface)',
            color: selectedTopic === null ? '#fff' : 'var(--text)', cursor: 'pointer', fontSize: 13,
            whiteSpace: 'nowrap',
          }}>
          Все темы
        </button>
      </Tip>
      {topics.map(t => (
        <button key={t.id} onClick={() => onSelect(t.id)}
          style={{
            flexShrink: 0, padding: '4px 12px', borderRadius: 20, border: '1.5px solid var(--border)',
            background: selectedTopic === t.id ? 'var(--accent)' : 'var(--surface)',
            color: selectedTopic === t.id ? '#fff' : t.is_closed ? 'var(--text-2)' : 'var(--text)',
            cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap',
            opacity: t.is_closed && selectedTopic !== t.id ? 0.7 : 1,
          }}>
          {t.name}
          {t.is_closed && <span style={{ marginLeft: 4, fontSize: 11 }}>🔒</span>}
          {(t.unread ?? 0) > 0 && (
            <span style={{ marginLeft: 5, background: 'var(--error, #ef4444)', color: '#fff',
              borderRadius: 10, padding: '0 5px', fontSize: 11, fontWeight: 700 }}>
              {t.unread}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
