import { useEffect, useRef } from 'react';

type LiveMsg = { topic: string; id?: string; action?: string; by?: string; date?: string };

// Receives live-event messages from the shell's SSE relay via postMessage
export function useLive(topics: string[], onChange: (e?: LiveMsg) => void): void {
  const cbRef = useRef(onChange);
  cbRef.current = onChange;
  const topicsKey = topics.join(',');

  useEffect(() => {
    const topicSet = new Set(topics.includes('*') ? [] : topics);

    let debTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEvent: LiveMsg | undefined;
    function schedule(event: LiveMsg) {
      lastEvent = event;
      if (debTimer) clearTimeout(debTimer);
      debTimer = setTimeout(() => { debTimer = null; cbRef.current(lastEvent); }, 400);
    }

    function handler(e: MessageEvent) {
      if (!e.data || e.data.type !== 'live') return;
      const msgTopic: string = e.data.topic ?? '';
      if (msgTopic === '*' || topicSet.size === 0 || topicSet.has(msgTopic)) {
        schedule(e.data as LiveMsg);
      }
    }

    window.addEventListener('message', handler);
    return () => {
      window.removeEventListener('message', handler);
      if (debTimer) clearTimeout(debTimer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicsKey]);
}
