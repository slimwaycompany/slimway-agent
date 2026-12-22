import type { CSSProperties, ReactNode } from 'react';

interface Props {
  children: ReactNode;
  style?: CSSProperties;
  className?: string;
  onClick?: () => void;
}

/** Card block for open-tone pages: card-glass bg, card-edge border, 14px radius. */
export function Card({ children, style, className, onClick }: Props) {
  return (
    <div
      className={className}
      onClick={onClick}
      style={{
        background: 'var(--card-glass)',
        border: '1px solid var(--card-edge)',
        borderRadius: 'var(--r-card)',
        padding: 16,
        ...style,
      }}
    >
      {children}
    </div>
  );
}
