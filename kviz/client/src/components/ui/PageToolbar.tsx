import { useState, useRef, useEffect } from 'react';

interface ActionMore { label: string; onClick: () => void }
interface Action { label: string; onClick: () => void; more?: ActionMore[] }
interface SearchFilter { id: string; label: string }
interface Search { value: string; onChange: (v: string) => void; placeholder?: string; filters?: Array<SearchFilter & { active: boolean; onToggle: () => void }> }
interface Pill { id: string; label: string; count?: number; active: boolean; onClick: () => void }

interface Props {
  title: string;
  titleCount?: number;
  action?: Action;
  search?: Search;
  pills?: Pill[];
  children?: React.ReactNode;
  className?: string;
}

export function PageToolbar({ title, titleCount, action, search, pills, children, className }: Props) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const handler = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [moreOpen]);

  const hasFilters = search?.filters && search.filters.some(f => f.active);

  return (
    <div className={className} style={{ padding: '14px 16px 0', display: 'flex', flexDirection: 'column', gap: 10, fontFamily: 'var(--font)' }}>
      {/* Row 1: title + action + search */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const }}>
        <h1 style={{ fontSize: 25, fontWeight: 800, color: 'var(--on-app,var(--text))', margin: 0, lineHeight: 1.1, flex: '0 0 auto' }}>
          {title}
          {titleCount != null && (
            <span style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,.55)', marginLeft: 8 }}>{titleCount}</span>
          )}
        </h1>

        {action && (
          <div ref={moreRef} style={{ position: 'relative', flex: '0 0 auto' }}>
            <div style={{ display: 'flex', borderRadius: 11, overflow: 'hidden', boxShadow: '0 1px 6px rgba(0,0,0,.18)' }}>
              <button
                onClick={action.onClick}
                style={{ background: 'var(--act)', color: 'var(--on-act)', border: 'none', cursor: 'pointer',
                  fontFamily: 'var(--font)', fontWeight: 700, fontSize: 14,
                  minHeight: 44, padding: '0 16px', display: 'flex', alignItems: 'center', gap: 6 }}>
                {action.label}
              </button>
              {action.more && action.more.length > 0 && (
                <button
                  onClick={() => setMoreOpen(o => !o)}
                  aria-label="Ещё действия"
                  style={{ background: 'var(--act)', color: 'var(--on-act)', border: 'none', borderLeft: '1px solid rgba(0,0,0,.12)',
                    cursor: 'pointer', minHeight: 44, padding: '0 10px', display: 'flex', alignItems: 'center' }}>
                  <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
              )}
            </div>
            {moreOpen && action.more && (
              <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, background: 'var(--surface)',
                border: '1px solid var(--border)', borderRadius: 10, boxShadow: 'var(--sh-2)', zIndex: 200, minWidth: 180 }}>
                {action.more.map((item, i) => (
                  <button key={i} onClick={() => { item.onClick(); setMoreOpen(false); }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none',
                      padding: '10px 14px', fontSize: 14, color: 'var(--text)', cursor: 'pointer', fontFamily: 'var(--font)',
                      borderBottom: i < action.more!.length - 1 ? '1px solid var(--border)' : 'none' }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--row-hover)')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {search && (
          <div style={{ flex: '1 1 auto', maxWidth: 460, minWidth: 160, position: 'relative' }}>
            <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2}
              strokeLinecap="round" strokeLinejoin="round"
              style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', opacity: .6, pointerEvents: 'none', color: 'var(--on-app,var(--text-2))' }}>
              <circle cx={11} cy={11} r={8} /><line x1={21} y1={21} x2={16.65} y2={16.65} />
            </svg>
            <input
              value={search.value}
              onChange={e => search.onChange(e.target.value)}
              placeholder={search.placeholder ?? 'Поиск'}
              style={{ width: '100%', height: 44, paddingLeft: 36, paddingRight: search.value ? 36 : 12,
                background: 'var(--bar)', border: '1px solid rgba(255,255,255,.18)', borderRadius: 11,
                color: 'var(--on-app,var(--text))', fontFamily: 'var(--font)', fontSize: 14, outline: 'none',
                boxSizing: 'border-box' as const }} />
            {search.value && (
              <button onClick={() => search.onChange('')} aria-label="Сбросить"
                style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                  background: 'none', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,.6)', padding: 4 }}>
                <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round">
                  <line x1={18} y1={6} x2={6} y2={18} /><line x1={6} y1={6} x2={18} y2={18} />
                </svg>
              </button>
            )}
          </div>
        )}

        {children}
      </div>

      {/* Row 2: active filter chips */}
      {hasFilters && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const }}>
          {search!.filters!.filter(f => f.active).map(f => (
            <button key={f.id} onClick={f.onToggle}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--primary-soft)',
                border: '1px solid var(--primary)', borderRadius: 999, padding: '3px 10px',
                fontSize: 12, fontWeight: 600, color: 'var(--primary)', cursor: 'pointer', fontFamily: 'var(--font)' }}>
              {f.label}
              <svg viewBox="0 0 24 24" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round">
                <line x1={18} y1={6} x2={6} y2={18} /><line x1={6} y1={6} x2={18} y2={18} />
              </svg>
            </button>
          ))}
        </div>
      )}

      {/* Row 3: pills */}
      {pills && pills.length > 0 && (
        <div style={{ overflowX: 'auto', scrollbarWidth: 'none' }}>
          <div style={{ display: 'inline-flex', background: 'var(--bar)', borderRadius: 11, padding: 3, gap: 2, minWidth: 'max-content' }}>
            {pills.map(p => (
              <button key={p.id} onClick={p.onClick}
                style={{ background: p.active ? '#fff' : 'transparent',
                  color: p.active ? 'var(--text)' : 'rgba(255,255,255,.75)',
                  border: 'none', cursor: 'pointer', fontFamily: 'var(--font)', fontWeight: p.active ? 700 : 600,
                  fontSize: 13, height: 32, padding: '0 14px', borderRadius: 9,
                  display: 'flex', alignItems: 'center', gap: 5,
                  transition: 'background var(--dur-fast), color var(--dur-fast)', whiteSpace: 'nowrap' as const }}>
                {p.label}
                {p.count != null && (
                  <span style={{ fontSize: 11, opacity: .7 }}>{p.count}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
