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
    const maxW = 240;
    let top = 0, left = 0;

    if (pos === 'top') {
      top = r.top - gap;
      left = r.left + r.width / 2;
    } else if (pos === 'bottom') {
      top = r.bottom + gap;
      left = r.left + r.width / 2;
    } else if (pos === 'left') {
      top = r.top + r.height / 2;
      left = r.left - gap;
    } else {
      top = r.top + r.height / 2;
      left = r.right + gap;
    }

    // Clamp left so bubble stays on screen
    const margin = 8;
    const clampedLeft = Math.min(Math.max(left, margin + maxW / 2), window.innerWidth - margin - maxW / 2);

    const s: React.CSSProperties = {
      position: 'fixed',
      zIndex: 10000,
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

    if (pos === 'top') {
      s.bottom = window.innerHeight - r.top + gap;
      s.left = clampedLeft;
      s.transform = 'translateX(-50%)';
    } else if (pos === 'bottom') {
      s.top = r.bottom + gap;
      s.left = clampedLeft;
      s.transform = 'translateX(-50%)';
    } else if (pos === 'left') {
      s.right = window.innerWidth - r.left + gap;
      s.top = r.top + r.height / 2;
      s.transform = 'translateY(-50%)';
    } else {
      s.left = r.right + gap;
      s.top = r.top + r.height / 2;
      s.transform = 'translateY(-50%)';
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
