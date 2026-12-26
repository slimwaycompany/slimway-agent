import { useState } from 'react';
import { apiFetch } from './helpers';
import type { Poll } from './helpers';

interface Props {
  poll: Poll;
  messageId: number;
  chatId: string;
  isMine: boolean;
  myRole: string;
  onChanged(): void;
}

export function PollCard({ poll, messageId, chatId, isMine, myRole, onChanged }: Props) {
  const [loading, setLoading] = useState(false);
  const [showVoters, setShowVoters] = useState<{ optionNo: number; names: string[] } | null>(null);

  const isClosed = !!poll.closed_at;
  const hasVoted = poll.my_votes.length > 0;
  const canVote = !isClosed;
  const canClose = isMine || myRole === 'admin' || myRole === 'owner';
  const total = poll.total_votes;

  async function vote(optionNo: number) {
    if (!canVote || loading) return;
    setLoading(true);
    const isRetract = poll.my_votes.includes(optionNo) && !poll.is_multiple;
    if (isRetract) {
      await apiFetch(`/kviz/api/team-chat/chats/${chatId}/polls/${messageId}/vote`, { method: 'DELETE' });
    } else {
      const newVotes = poll.is_multiple
        ? poll.my_votes.includes(optionNo) ? poll.my_votes.filter(n => n !== optionNo) : [...poll.my_votes, optionNo]
        : [optionNo];
      await apiFetch(`/kviz/api/team-chat/chats/${chatId}/polls/${messageId}/vote`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ option_nos: newVotes }),
      });
    }
    setLoading(false);
    onChanged();
  }

  async function closePoll() {
    if (!canClose || loading) return;
    setLoading(true);
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/polls/${messageId}/close`, { method: 'POST' });
    setLoading(false);
    onChanged();
  }

  async function fetchVoters(optionNo: number) {
    if (poll.is_anonymous) return;
    if (showVoters?.optionNo === optionNo) { setShowVoters(null); return; }
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/polls/${messageId}/voters/${optionNo}`);
    if (ok) setShowVoters({ optionNo, names: (data.voters as { display_name: string }[]).map(v => v.display_name) });
  }

  return (
    <div style={{ minWidth: 220, maxWidth: 340 }}>
      <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, color: 'var(--text)' }}>{poll.question}</div>
      {poll.options.map((opt, i) => {
        const vc = poll.vote_counts.find(v => v.option_no === i);
        const count = vc?.count ?? 0;
        const pct = total > 0 ? Math.round(count / total * 100) : 0;
        const isSelected = poll.my_votes.includes(i);
        const showBar = hasVoted || isClosed;
        return (
          <div key={i} style={{ marginBottom: 8 }}>
            <button onClick={() => void vote(i)} disabled={!canVote || loading}
              style={{
                width: '100%', textAlign: 'left', padding: '7px 10px', borderRadius: 8, cursor: canVote ? 'pointer' : 'default',
                border: isSelected ? '2px solid var(--accent)' : '1.5px solid var(--border)',
                background: isSelected ? 'color-mix(in srgb, var(--accent) 12%, var(--surface))' : 'var(--surface)',
                color: 'var(--text)', fontSize: 13, position: 'relative', overflow: 'hidden',
                transition: 'border-color .15s, background .15s',
              }}>
              {showBar && (
                <div style={{
                  position: 'absolute', inset: 0, width: `${pct}%`,
                  background: isSelected ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'color-mix(in srgb, var(--border) 60%, transparent)',
                  transition: 'width .3s', pointerEvents: 'none',
                }} />
              )}
              <span style={{ position: 'relative', zIndex: 1 }}>{opt}</span>
              {showBar && (
                <span style={{ position: 'relative', zIndex: 1, float: 'right', fontSize: 12, color: 'var(--text-2)', marginLeft: 8 }}>
                  {pct}%
                  {!poll.is_anonymous && count > 0 && (
                    <span role="button" onClick={e => { e.stopPropagation(); void fetchVoters(i); }}
                      style={{ marginLeft: 4, cursor: 'pointer', textDecoration: 'underline', textDecorationStyle: 'dotted' }}>
                      {count}
                    </span>
                  )}
                </span>
              )}
            </button>
            {showVoters?.optionNo === i && (
              <div style={{ fontSize: 12, color: 'var(--text-2)', padding: '4px 10px', background: 'var(--surface-muted, var(--surface))', borderRadius: 6, marginTop: 2 }}>
                {showVoters.names.join(', ') || '—'}
              </div>
            )}
          </div>
        );
      })}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
          {total} {total === 1 ? 'голос' : total >= 2 && total <= 4 ? 'голоса' : 'голосов'}
          {poll.is_anonymous && ' · анонимный'}
          {poll.is_multiple && ' · несколько вариантов'}
          {isClosed && ' · завершён'}
        </span>
        {canClose && !isClosed && (
          <button onClick={() => void closePoll()} disabled={loading}
            style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px', fontSize: 12, cursor: 'pointer', color: 'var(--text-2)' }}>
            Завершить
          </button>
        )}
      </div>
    </div>
  );
}
