import { useState, useEffect } from 'react';
import { apiFetch } from './helpers';

interface PinnedMsg { id: number; body: string | null; kind: string; sender_name: string; }

interface Props {
  chatId: string;
  onScrollTo(msgId: number): void;
}

export function PinnedBar({ chatId, onScrollTo }: Props) {
  const [pins, setPins] = useState<PinnedMsg[]>([]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
    apiFetch(`/kviz/api/team-chat/chats/${chatId}/pinned`)
      .then(({ ok, data }) => { if (ok) setPins((data as { pinned?: PinnedMsg[] }).pinned ?? []); });
  }, [chatId]);

  if (!pins.length) return null;
  const pin = pins[idx];

  return (
    <button type="button" className="tc-pin" onClick={() => onScrollTo(pin.id)}>
      <i />
      <div>
        <b>Закреплено{pins.length > 1 ? `, ${idx + 1} из ${pins.length}` : ''}</b>
        <span>{pin.body ?? `[${pin.kind}]`}</span>
      </div>
      {pins.length > 1 && (
        <button className="tc-ic" aria-label="Следующий закреп"
          onClick={e => { e.stopPropagation(); setIdx(i => (i + 1) % pins.length); }}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
      )}
    </button>
  );
}
