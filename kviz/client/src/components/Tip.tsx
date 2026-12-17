import { useState, useId } from 'react';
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
  const uid = useId();

  if (!enabled || !tipText) return <>{children}</>;

  const bubblePos: React.CSSProperties = pos === 'top'
    ? { bottom: '100%', left: '50%', transform: 'translateX(-50%)', marginBottom: 7 }
    : pos === 'bottom'
    ? { top: '100%',    left: '50%', transform: 'translateX(-50%)', marginTop: 7 }
    : pos === 'left'
    ? { right: '100%',  top: '50%',  transform: 'translateY(-50%)', marginRight: 7 }
    : { left: '100%',   top: '50%',  transform: 'translateY(-50%)', marginLeft: 7 };

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      {children}
      <button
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
      {show && (
        <div
          id={uid}
          role="tooltip"
          style={{
            position: 'absolute',
            ...bubblePos,
            background: '#1e293b',
            color: '#f8fafc',
            borderRadius: 7,
            padding: '7px 11px',
            fontSize: 12,
            maxWidth: 240,
            lineHeight: 1.5,
            zIndex: 9000,
            whiteSpace: 'pre-wrap',
            boxShadow: '0 2px 12px rgba(0,0,0,.2)',
            pointerEvents: 'none',
            fontWeight: 400,
          }}
        >
          {tipText}
        </div>
      )}
    </span>
  );
}
