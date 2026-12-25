import { useState, useEffect } from 'react';
import { apiGet } from '../api';

interface ResolvedItem { kind: string; id: string; label: string | null }
type Cache = Map<string, string | null>;

// module-level cache so chips across a session don't re-fetch
const resolveCache: Cache = new Map();

function postOpenEntity(kind: string, id: string) {
  // Try in-page modal first; EntityModalRouter falls back to shell postMessage for unknown kinds
  window.dispatchEvent(new CustomEvent('app:open-entity', { detail: { kind, id } }));
}

// Render text with ?open=kind:id chips and http/https URLs as links.
// Fetches labels from /api/links/resolve in one batch per unique set of links.
export function DocLinkText({ text }: { text: string }) {
  const regex = /\?open=([a-z_]+):([0-9a-f-]{36})/g;
  const matches: { kind: string; id: string; full: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    matches.push({ kind: m[1], id: m[2], full: m[0] });
  }

  const [labels, setLabels] = useState<Record<string, string | null>>({});

  useEffect(() => {
    const toFetch = matches.filter(({ kind, id }) => !resolveCache.has(`${kind}:${id}`));
    if (!toFetch.length) {
      const resolved: Record<string, string | null> = {};
      for (const { kind, id } of matches) resolved[`${kind}:${id}`] = resolveCache.get(`${kind}:${id}`) ?? null;
      setLabels(resolved);
      return;
    }
    const items = toFetch.map(x => `${x.kind}:${x.id}`).join(',');
    apiGet<{ items: ResolvedItem[] }>(`/api/links/resolve?items=${encodeURIComponent(items)}`)
      .then(r => {
        for (const item of r?.items ?? []) {
          resolveCache.set(`${item.kind}:${item.id}`, item.label);
        }
        const resolved: Record<string, string | null> = {};
        for (const { kind, id } of matches) resolved[`${kind}:${id}`] = resolveCache.get(`${kind}:${id}`) ?? null;
        setLabels(resolved);
      })
      .catch(() => {});
  }, [text]);

  // Split text into segments: plain, ?open chips, and http/https URLs
  const parts: React.ReactNode[] = [];
  // Combined regex: ?open=kind:uuid OR https?://url (strip trailing punctuation)
  const combined = /(?:\?open=([a-z_]+):([0-9a-f-]{36})|(https?:\/\/[^\s<>"')\]]+))/g;
  let last = 0;
  let idx = 0;
  let cm: RegExpExecArray | null;
  while ((cm = combined.exec(text)) !== null) {
    if (cm.index > last) parts.push(text.slice(last, cm.index));
    if (cm[1] && cm[2]) {
      // ?open chip
      const key = `${cm[1]}:${cm[2]}`;
      const lbl = labels[key];
      parts.push(
        <button key={idx++}
          onClick={() => postOpenEntity(cm![1], cm![2])}
          style={{
            display: 'inline-block', background: 'color-mix(in srgb, var(--primary) 12%, var(--bg))',
            color: 'var(--primary)', border: '1px solid color-mix(in srgb, var(--primary) 30%, transparent)',
            borderRadius: 6, padding: '1px 7px', fontSize: 11, fontWeight: 600,
            cursor: 'pointer', fontFamily: 'inherit', verticalAlign: 'middle', margin: '0 2px',
          }}
        >{lbl ?? (cm[1] + ':' + cm[2].slice(0, 8))}</button>
      );
    } else if (cm[3]) {
      // http/https URL — strip trailing punctuation
      const url = cm[3].replace(/[.,!?;:'")\]]+$/, '');
      const tail = cm[3].slice(url.length);
      parts.push(<a key={idx++} href={url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)' }}>{url}</a>);
      if (tail) parts.push(tail);
    }
    last = cm.index + cm[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

// Copy a ?open= link for a given kind:id to clipboard
export async function copyDocLink(kind: string, id: string): Promise<void> {
  const url = `${window.location.origin}${window.location.pathname}?open=${kind}:${id}`;
  await navigator.clipboard.writeText(url);
}
