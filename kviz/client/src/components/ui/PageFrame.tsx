import type { CSSProperties, ReactNode } from 'react';

interface Props {
  tone?: 'solid' | 'open';
  children: ReactNode;
  style?: CSSProperties;
  className?: string;
}

/** Wraps a tab page. solid = white/surface sheet; open = transparent (gradient shows from shell). */
export function PageFrame({ tone = 'solid', children, style, className }: Props) {
  return (
    <div
      className={className}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100%',
        background: tone === 'solid' ? 'var(--surface)' : 'transparent',
        ...style,
      }}
    >
      {children}
    </div>
  );
}
