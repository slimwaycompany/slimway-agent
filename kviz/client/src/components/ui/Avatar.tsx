import React from 'react';

interface AvatarProps {
  photoUrl?: string | null;
  name: string;
  size?: number;
  online?: boolean;
  onClick?: () => void;
}

function gradient(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xfffffff;
  const hue = h % 360;
  return `linear-gradient(135deg, hsl(${hue},60%,55%), hsl(${(hue + 40) % 360},60%,45%))`;
}

export function Avatar({ photoUrl, name, size = 36, online, onClick }: AvatarProps) {
  const initial = (name || '?')[0].toUpperCase();
  const style: React.CSSProperties = {
    width: size, height: size, borderRadius: '50%', flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: Math.round(size * 0.4), fontWeight: 700,
    color: '#fff', background: gradient(name), overflow: 'hidden', position: 'relative',
    cursor: onClick ? 'pointer' : undefined,
  };
  return (
    <div style={style} onClick={onClick} title={name}>
      {photoUrl
        ? <img src={photoUrl} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : initial}
      {online && (
        <span style={{
          position: 'absolute', bottom: 1, right: 1,
          width: Math.max(8, size * 0.22), height: Math.max(8, size * 0.22),
          borderRadius: '50%', background: 'var(--color-success, #22c55e)',
          border: '2px solid var(--surface-1, #fff)',
        }} />
      )}
    </div>
  );
}
