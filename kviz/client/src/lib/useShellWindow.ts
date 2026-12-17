import { useEffect, useRef } from 'react';

export interface WinMeta {
  id: string;
  section: string;
  kind: 'doc' | 'section';
  title: string;
  subtitle?: string;
  payload?: unknown;
}

const _origin = window.location.origin;
const _inShell = window.parent !== window;

export function useShellWindow(meta: WinMeta) {
  const metaRef = useRef(meta);
  metaRef.current = meta;

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!_inShell) return;
    window.parent.postMessage({ type: 'win:open', ...metaRef.current }, _origin);
    return () => {
      window.parent.postMessage({ type: 'win:close', id: metaRef.current.id }, _origin);
    };
  }, [meta.id]);

  function update(upd: Partial<Pick<WinMeta, 'title' | 'subtitle'>>) {
    if (!_inShell) return;
    window.parent.postMessage({ type: 'win:update', id: metaRef.current.id, ...upd }, _origin);
  }

  return { update };
}
