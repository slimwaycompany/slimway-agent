import { useEffect } from 'react';

type Handler = (kind: string, id: string) => void;

export function useOpenEntity(handler: Handler) {
  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (!e.data || e.data.type !== 'sw-open') return;
      const { kind, id } = e.data as { kind: string; id: string };
      if (kind && id) handler(kind, id);
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [handler]);
}
