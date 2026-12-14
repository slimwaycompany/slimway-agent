import { useState, useEffect, useRef } from 'react';

interface CrmClient {
  id: string; full_name: string; phone: string | null; status: string;
}

interface Props {
  initialPhone?: string | null;
  onSelect: (client: CrmClient) => void;
  onClose: () => void;
}

export default function ClientPickerModal({ initialPhone, onSelect, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CrmClient[]>([]);
  const [loading, setLoading] = useState(false);
  const [phoneMatch, setPhoneMatch] = useState<CrmClient | null>(null);
  const debRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;

  // On open: try to find phone match
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 50);
    if (!initialPhone) return;
    const digits = initialPhone.replace(/\D/g, '');
    if (digits.length < 11) return;
    fetch(`/kviz/api/crm/leads/check-phone?phone=${encodeURIComponent(initialPhone)}`, { credentials: 'include' })
      .then(r => r.json())
      .then((d: { clients: CrmClient[] }) => {
        if (d.clients?.length) setPhoneMatch(d.clients[0]);
      })
      .catch(() => {});
  }, [initialPhone]);

  function search(q: string) {
    setQuery(q);
    if (debRef.current) clearTimeout(debRef.current);
    if (!q.trim()) { setResults([]); setLoading(false); return; }
    setLoading(true);
    debRef.current = setTimeout(() => {
      fetch(`/kviz/api/crm/clients?search=${encodeURIComponent(q)}&limit=10`, { credentials: 'include' })
        .then(r => r.json())
        .then((d: { items?: CrmClient[] } | CrmClient[]) => {
          const items = Array.isArray(d) ? d : (d as { items?: CrmClient[] }).items ?? [];
          setResults(items.slice(0, 10));
          setLoading(false);
        })
        .catch(() => setLoading(false));
    }, 250);
  }

  const STATUS_LABEL: Record<string, string> = { active: 'Активен', archived: 'Архив', inactive: 'Неактивен' };

  function ClientRow({ c }: { c: CrmClient }) {
    return (
      <div
        onClick={() => onSelect(c)}
        style={{ padding: '9px 12px', cursor: 'pointer', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8 }}
        onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-2)')}
        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.full_name}</div>
          {c.phone && <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{c.phone}</div>}
        </div>
        <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{STATUS_LABEL[c.status] ?? c.status}</span>
      </div>
    );
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center' }}
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{ background: 'var(--surface)', borderRadius: isMobile ? '16px 16px 0 0' : 14, width: isMobile ? '100%' : 400, maxWidth: 'calc(100vw - 32px)', maxHeight: isMobile ? '80dvh' : 500, display: 'flex', flexDirection: 'column', boxSizing: 'border-box', overflow: 'hidden' }}>
        <div style={{ padding: '16px 16px 10px', flexShrink: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', marginBottom: 10 }}>Найти карточку клиента</div>
          <input
            ref={inputRef}
            value={query}
            onChange={e => search(e.target.value)}
            placeholder="ФИО или телефон..."
            style={{ width: '100%', padding: '8px 10px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--text)' }}
          />
        </div>
        <div style={{ flex: 1, overflowY: 'auto', borderTop: '1px solid var(--border)' }}>
          {phoneMatch && !query && (
            <div>
              <div style={{ padding: '6px 12px 2px', fontSize: 11, fontWeight: 700, color: 'var(--text-2)', background: 'var(--surface-2)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Совпадает телефон
              </div>
              <ClientRow c={phoneMatch} />
            </div>
          )}
          {loading && <div style={{ padding: 16, fontSize: 13, color: 'var(--text-3)', textAlign: 'center' }}>Поиск...</div>}
          {!loading && query && results.length === 0 && (
            <div style={{ padding: 16, fontSize: 13, color: 'var(--text-3)', textAlign: 'center' }}>Не найдено</div>
          )}
          {!loading && results.map(c => <ClientRow key={c.id} c={c} />)}
          {!query && !phoneMatch && (
            <div style={{ padding: 16, fontSize: 13, color: 'var(--text-3)', textAlign: 'center' }}>Введите ФИО или телефон</div>
          )}
        </div>
        <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border)', flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ padding: '7px 16px', border: '1.5px solid var(--border)', borderRadius: 8, background: 'transparent', color: 'var(--text)', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Отмена</button>
        </div>
      </div>
    </div>
  );
}
