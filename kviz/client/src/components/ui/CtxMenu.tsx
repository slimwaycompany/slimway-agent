import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { showConfirm } from '../../lib/confirm';

export interface CtxItem {
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  confirm?: string;
  disabled?: boolean;
  separator?: boolean; // show separator line before this item
  onClick: () => void;
}

/** Generic context menu: right-click on desktop, 500 ms long press on touch.
 *  Pass className="tc tc-menu" to render in tc-* style (team chat). */
export function CtxMenu({ children, items, className, topSlot }: {
  children: React.ReactNode; items: CtxItem[];
  className?: string; topSlot?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const posRef = useRef({ x: 0, y: 0 });
  const menuRef = useRef<HTMLDivElement>(null);
  const longTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchMovedRef = useRef(false);
  const touchStartRef = useRef({ x: 0, y: 0 });

  function openAt(x: number, y: number) {
    posRef.current = { x, y };
    setOpen(true);
  }

  function handleContextMenu(e: React.MouseEvent) {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement).isContentEditable) return;
    e.preventDefault();
    openAt(e.clientX, e.clientY);
  }

  function onTouchStart(e: React.TouchEvent) {
    if (e.touches.length !== 1) return;
    touchMovedRef.current = false;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    longTimerRef.current = setTimeout(() => {
      if (!touchMovedRef.current) openAt(touchStartRef.current.x, touchStartRef.current.y);
    }, 500);
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchMovedRef.current) return;
    const dx = e.touches[0].clientX - touchStartRef.current.x;
    const dy = e.touches[0].clientY - touchStartRef.current.y;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      touchMovedRef.current = true;
      if (longTimerRef.current) { clearTimeout(longTimerRef.current); longTimerRef.current = null; }
    }
  }
  function onTouchEnd() {
    if (longTimerRef.current) { clearTimeout(longTimerRef.current); longTimerRef.current = null; }
  }

  // Keep menu within viewport
  useEffect(() => {
    if (!open || !menuRef.current) return;
    const el = menuRef.current;
    const rect = el.getBoundingClientRect();
    let { x, y } = posRef.current;
    if (x + rect.width  > window.innerWidth  - 8) x = window.innerWidth  - rect.width  - 8;
    if (y + rect.height > window.innerHeight - 8) y = y - rect.height;
    if (x < 8) x = 8;
    if (y < 8) y = 8;
    el.style.left = `${x}px`;
    el.style.top  = `${y}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [open]);

  if (!items.length) return <>{children}</>;

  return (
    <>
      <div style={{ display: 'contents' }}
        onContextMenu={handleContextMenu}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}>
        {children}
      </div>
      {open && createPortal(
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
            onClick={() => setOpen(false)}
            onContextMenu={e => { e.preventDefault(); setOpen(false); }} />
          {className ? (
            <div ref={menuRef} className={className} role="menu"
              style={{ position: 'fixed', top: posRef.current.y, left: posRef.current.x }}>
              {topSlot}
              {items.map((item, i) => (
                <button key={i} disabled={item.disabled}
                  className={`tc-i${item.danger ? ' tc-bad' : ''}`}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setOpen(false);
                    if (item.confirm) { if (!await showConfirm(item.confirm)) return; }
                    item.onClick();
                  }}>
                  {item.icon}{item.label}
                </button>
              ))}
            </div>
          ) : (
            <div ref={menuRef}
              style={{ position: 'fixed', top: posRef.current.y, left: posRef.current.x, zIndex: 9999, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '4px 0', minWidth: 180, boxShadow: '0 4px 16px rgba(0,0,0,.14)', fontFamily: "'Manrope',system-ui,sans-serif", fontSize: 13, color: 'var(--text)' }}>
              {topSlot}
              {items.map((item, i) => (
                <div key={i}>
                  {item.separator && <div style={{ height: 1, background: 'var(--border)', margin: '3px 0' }} />}
                  <button disabled={item.disabled}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setOpen(false);
                      if (item.confirm) { if (!await showConfirm(item.confirm)) return; }
                      item.onClick();
                    }}
                    style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', textAlign: 'left', padding: '7px 14px', background: 'none', border: 'none', borderRadius: 0, cursor: item.disabled ? 'default' : 'pointer', fontSize: 13, fontFamily: 'inherit', color: item.danger ? 'var(--danger,#ef4444)' : item.disabled ? 'var(--text-3)' : 'var(--text)', opacity: item.disabled ? 0.5 : 1 }}>
                    {item.icon}{item.label}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>,
        document.body
      )}
    </>
  );
}
