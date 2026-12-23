import { useEffect, useRef } from 'react';

type Handler = (kind: string, id: string) => void;

export function useOpenEntity(handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;

  useEffect(() => {
    // Announce that this page is ready to receive sw-open
    window.parent?.postMessage({ type: 'sw-ready' }, window.location.origin);

    function onMsg(e: MessageEvent) {
      if (e.origin !== window.location.origin) return;
      if (!e.data || e.data.type !== 'sw-open') return;
      const { kind, id } = e.data as { kind: string; id: string };
      if (!kind || !id) return;
      ref.current(kind, id);
      // Confirm to shell that entity was opened
      window.parent?.postMessage({ type: 'sw-opened', kind, id }, window.location.origin);
    }

    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []); // register once; latest handler via ref
}
