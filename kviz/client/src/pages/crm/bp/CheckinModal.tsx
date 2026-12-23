import CheckinShiftBar from './CheckinShiftBar';

interface Props { open: boolean; onClose: () => void }

export default function CheckinModal({ open, onClose }: Props) {
  if (!open) return null;
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', display: 'flex',
        alignItems: 'center', justifyContent: 'center', zIndex: 9100 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: 'min(440px,96vw)',
        maxHeight: '90dvh', overflow: 'auto', boxShadow: '0 8px 40px rgba(0,0,0,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '14px 16px 10px',
          borderBottom: '1px solid var(--border)', gap: 8 }}>
          <span style={{ flex: 1, fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>Отметка на смене</span>
          <button onClick={onClose}
            style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer',
              color: 'var(--text-2)', lineHeight: 1, padding: '2px 6px' }}>✕</button>
        </div>
        <CheckinShiftBar onRefresh={onClose} embedded />
      </div>
    </div>
  );
}
