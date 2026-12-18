import type { LucideIcon } from 'lucide-react';
import type { CSSProperties } from 'react';

interface IconProps {
  icon: LucideIcon;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export function Icon({ icon: Ic, size = 20, className, style }: IconProps) {
  return <Ic size={size} strokeWidth={1.75} className={className} style={style} />;
}
