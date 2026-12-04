import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';

const SECTIONS = [
  { key: 'write-off',  label: 'Списание товаров',    path: '/crm/sklad/write-off'  },
  { key: 'posting',    label: 'Оприходование товаров', path: '/crm/sklad/posting'   },
  { key: 'receipt',    label: 'Поступление товаров',  path: '/crm/sklad/receipt'   },
  { key: 'revalue',    label: 'Переоценка товаров',   path: '/crm/sklad/revalue'   },
  { key: 'transfer',   label: 'Перемещение товаров',  path: '/crm/sklad/transfer'  },
];

export default function SkladPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const active = SECTIONS.find(s => pathname.startsWith(s.path)) ?? null;
  const [open, setOpen] = useState(false);

  return (
    <div style={{ display: 'flex', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)', color: 'var(--text)' }}>
      {/* Sidebar — desktop */}
      <nav style={{ width: 220, flexShrink: 0, borderRight: '1px solid var(--border)', padding: '16px 0', display: 'flex', flexDirection: 'column', gap: 2, overflowY: 'auto' }}>
        <div style={{ padding: '0 16px 12px', fontSize: 13, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Склад</div>
        {SECTIONS.map(s => (
          <button key={s.key} onClick={() => navigate(s.path)}
            style={{ background: active?.key === s.key ? 'var(--primary-soft)' : 'none', border: 'none', borderRadius: 8,
              padding: '9px 16px', textAlign: 'left', fontSize: 14, fontWeight: 600, cursor: 'pointer',
              color: active?.key === s.key ? 'var(--primary)' : 'var(--text)', margin: '0 8px', fontFamily: 'inherit' }}>
            {s.label}
          </button>
        ))}
      </nav>

      {/* Main area */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Mobile nav toggle */}
        <div style={{ display: 'none', padding: '12px 16px', borderBottom: '1px solid var(--border)', alignItems: 'center', gap: 10 }} className="sklad-mob-header">
          <button onClick={() => setOpen(o => !o)} style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: 'var(--text)', fontFamily: 'inherit' }}>
            {active?.label ?? 'Выберите раздел'} ▾
          </button>
        </div>
        {/* Mobile dropdown */}
        {open && (
          <div style={{ position: 'absolute', top: 52, left: 0, right: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, margin: '0 12px', padding: '6px 0', boxShadow: 'var(--shadow)' }}>
            {SECTIONS.map(s => (
              <button key={s.key} onClick={() => { navigate(s.path); setOpen(false); }}
                style={{ width: '100%', background: active?.key === s.key ? 'var(--primary-soft)' : 'none', border: 'none', padding: '10px 16px', textAlign: 'left', fontSize: 14, fontWeight: 600, cursor: 'pointer', color: active?.key === s.key ? 'var(--primary)' : 'var(--text)', fontFamily: 'inherit' }}>
                {s.label}
              </button>
            ))}
          </div>
        )}

        {/* Content */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {active ? (
            <div style={{ textAlign: 'center', color: 'var(--text-2)' }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>🚧</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>{active.label}</div>
              <div style={{ fontSize: 14 }}>Раздел в разработке</div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', color: 'var(--text-2)', fontSize: 14 }}>Выберите раздел слева</div>
          )}
        </div>
      </div>

      <style>{`
        @media (max-width: 640px) {
          nav { display: none !important; }
          .sklad-mob-header { display: flex !important; }
        }
      `}</style>
    </div>
  );
}
