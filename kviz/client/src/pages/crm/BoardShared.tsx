// Shared board UI primitives used by FunnelPage, BpBoard and BpPage.

export function textColorForBg(hex: string | null): string {
  if (!hex || !hex.startsWith('#') || hex.length < 7) return '#ffffff';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55 ? '#1a1a2e' : '#ffffff';
}

const DEFAULT_COL_COLOR = '#94a3b8';

/** 38px sticky colored arrow header for kanban columns. */
export function StageArrowHeader({
  name, color, count, onAdd,
}: {
  name: string;
  color: string | null;
  count: number;
  onAdd?: () => void;
}) {
  const bg = color ?? DEFAULT_COL_COLOR;
  const tc = textColorForBg(color);
  return (
    <div style={{ display: 'flex', height: 38, position: 'sticky', top: 0, zIndex: 2, flexShrink: 0 }}>
      {/* Colored band */}
      <div style={{ flex: 1, background: bg, display: 'flex', alignItems: 'center', padding: '0 4px 0 10px', overflow: 'hidden', minWidth: 0 }}>
        <span style={{ flex: 1, fontWeight: 700, fontSize: 12, color: tc, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', letterSpacing: '0.02em' }}>
          {name}
        </span>
        <span style={{ fontSize: 11, color: tc, opacity: 0.8, flexShrink: 0, marginLeft: 4 }}>{count}</span>
        {onAdd && (
          <button
            onClick={onAdd}
            title="Создать"
            style={{ background: 'none', border: 'none', color: tc, opacity: 0.8, cursor: 'pointer', padding: '0 2px 0 6px', fontSize: 16, lineHeight: 1, flexShrink: 0 }}
          >
            +
          </button>
        )}
      </div>
      {/* Arrow tip */}
      <svg width="12" height="38" viewBox="0 0 12 38" preserveAspectRatio="none" style={{ flexShrink: 0, display: 'block' }}>
        <polygon points="0,0 12,19 0,38" fill={bg} />
      </svg>
    </div>
  );
}
