import { useState, useId, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTips } from '../lib/tipsContext';
import { tips } from '../tips/tips';

interface Props {
  id?: string;
  text?: string;
  children: React.ReactNode;
  pos?: 'top' | 'bottom' | 'left' | 'right';
}

export function Tip({ id, text, children, pos = 'top' }: Props) {
  const { enabled } = useTips();
  const tipText = text ?? (id ? tips[id] : undefined);
  const [show, setShow] = useState(false);
  const [style, setStyle] = useState<React.CSSProperties>({});
  const btnRef = useRef<HTMLButtonElement>(null);
  const uid = useId();

  const computePos = useCallback(() => {
    if (!btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const gap = 7;
    const maxW = 260;
    const margin = 8;
    const topBar = 48; // shell header height

    // Auto-detect direction toward screen center when pos not specified
    const dir = pos ?? (r.top > window.innerHeight / 2 ? 'top' : 'bottom');

    const s: React.CSSProperties = {
      position: 'fixed',
      zIndex: 10001,
      background: '#1e293b',
      color: '#f8fafc',
      borderRadius: 7,
      padding: '7px 11px',
      fontSize: 12,
      maxWidth: maxW,
      lineHeight: 1.5,
      whiteSpace: 'pre-wrap',
      boxShadow: '0 2px 12px rgba(0,0,0,.2)',
      pointerEvents: 'none',
      fontWeight: 400,
    };

    if (dir === 'top' || dir === 'bottom') {
      // Align left edge of bubble with left edge of trigger, clamped to viewport
      const rawLeft = r.left;
      const left = Math.min(Math.max(rawLeft, margin), window.innerWidth - margin - maxW);
      s.left = left;
      if (dir === 'top') {
        const spaceAbove = r.top - topBar - gap;
        if (spaceAbove >= 0) {
          s.bottom = window.innerHeight - r.top + gap;
        } else {
          // Flip to bottom if not enough space above
          s.top = r.bottom + gap;
        }
      } else {
        const spaceBelow = window.innerHeight - r.bottom - gap;
        if (spaceBelow >= 0) {
          s.top = r.bottom + gap;
        } else {
          // Flip to top
          s.bottom = window.innerHeight - r.top + gap;
        }
      }
    } else if (dir === 'left') {
      s.right = window.innerWidth - r.left + gap;
      s.top = Math.min(Math.max(r.top, margin + topBar), window.innerHeight - margin);
    } else {
      s.left = r.right + gap;
      s.top = Math.min(Math.max(r.top, margin + topBar), window.innerHeight - margin);
    }
    setStyle(s);
  }, [pos]);

  useEffect(() => {
    if (show) computePos();
  }, [show, computePos]);

  if (!enabled || !tipText) return <>{children}</>;

  const bubble = show ? createPortal(
    <div id={uid} role="tooltip" style={style}>{tipText}</div>,
    document.body,
  ) : null;

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      {children}
      <button
        ref={btnRef}
        type="button"
        aria-describedby={show ? uid : undefined}
        onMouseEnter={() => setShow(true)}
        onMouseLeave={() => setShow(false)}
        onFocus={() => setShow(true)}
        onBlur={() => setShow(false)}
        onClick={e => { e.stopPropagation(); setShow(v => !v); }}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 14, height: 14, borderRadius: '50%',
          background: 'var(--border, #e5e8ec)', color: 'var(--text-2, #64748b)',
          border: 'none', cursor: 'pointer', padding: 0,
          fontSize: 9, fontWeight: 700, lineHeight: 1, flexShrink: 0,
          verticalAlign: 'middle',
        }}
      >
        ?
      </button>
      {bubble}
    </span>
  );
}
