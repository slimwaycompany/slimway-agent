import type { Topic } from './helpers';

interface Props {
  topics: Topic[];
  selectedTopic: string | null;
  onSelect(topicId: string | null): void;
}

export function TopicsBar({ topics, selectedTopic, onSelect }: Props) {
  if (!topics.length) return null;

  return (
    <div className="tc-top">
      <button className={selectedTopic === null ? 'tc-on' : ''}
        title="Все темы" aria-label="Все темы"
        onClick={() => onSelect(null)}>
        Все темы
      </button>
      {topics.map(t => (
        <button key={t.id}
          className={selectedTopic === t.id ? 'tc-on' : ''}
          title={t.name} aria-label={t.name}
          onClick={() => onSelect(t.id)}>
          {t.name}
          {t.is_closed ? ' (закрыта)' : ''}
          {(t.unread ?? 0) > 0 ? ` ${t.unread}` : ''}
        </button>
      ))}
    </div>
  );
}
