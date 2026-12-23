const NOTES = [20000, 10000, 5000, 2000, 1000, 500];
const COINS = [200, 100, 50, 20, 10, 5, 2, 1];
export const DENOMINATIONS = [...NOTES, ...COINS];

interface Props {
  counts: Record<number, string>;
  onChange: (counts: Record<number, string>) => void;
  expectedCash?: number;
  readOnly?: boolean;
}

function fmt(n: number) { return n.toLocaleString('ru-RU') + ' ₸'; }

export default function CashCounter({ counts, onChange, expectedCash, readOnly }: Props) {
  const counted = DENOMINATIONS.reduce((s, d) => s + d * (Number(counts[d]) || 0), 0);
  const diff = expectedCash !== undefined ? counted - expectedCash : null;

  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
      <thead>
        <tr>
          <th style={{ textAlign: 'left', padding: '3px 6px', borderBottom: '1px solid var(--border)', color: 'var(--text-2)', fontWeight: 600 }}>Номинал</th>
          <th style={{ width: 90, padding: '3px 6px', borderBottom: '1px solid var(--border)', color: 'var(--text-2)', fontWeight: 600 }}>Кол-во</th>
          <th style={{ width: 110, textAlign: 'right', padding: '3px 6px', borderBottom: '1px solid var(--border)', color: 'var(--text-2)', fontWeight: 600 }}>Сумма</th>
        </tr>
      </thead>
      <tbody>
        {DENOMINATIONS.map(d => (
          <tr key={d}>
            <td style={{ padding: '3px 6px', color: 'var(--text)' }}>{fmt(d)}</td>
            <td style={{ padding: '3px 6px' }}>
              {readOnly
                ? <span style={{ padding: '3px 6px', display: 'inline-block' }}>{counts[d] || '—'}</span>
                : <input
                    style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '3px 6px', fontSize: 13, width: 80, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit' }}
                    type="number" min="0" inputMode="numeric"
                    value={counts[d] ?? ''} onChange={e => onChange({ ...counts, [d]: e.target.value })} placeholder="0"
                  />}
            </td>
            <td style={{ padding: '3px 6px', textAlign: 'right', fontWeight: 500 }}>
              {d * (Number(counts[d]) || 0) > 0 ? fmt(d * (Number(counts[d]) || 0)) : '—'}
            </td>
          </tr>
        ))}
        <tr>
          <td colSpan={2} style={{ padding: '6px 6px', fontWeight: 700 }}>Итого подсчитано</td>
          <td style={{ padding: '6px 6px', textAlign: 'right', fontWeight: 700, fontSize: 15, color: 'var(--accent)' }}>{fmt(counted)}</td>
        </tr>
        {diff !== null && counted > 0 && (
          <tr>
            <td colSpan={2} style={{ padding: '3px 6px', fontWeight: 600, color: diff >= 0 ? 'var(--success)' : 'var(--danger)' }}>
              {diff >= 0 ? 'Излишек' : 'Недостача'}
            </td>
            <td style={{ padding: '3px 6px', textAlign: 'right', fontWeight: 700, color: diff >= 0 ? 'var(--success)' : 'var(--danger)' }}>
              {diff >= 0 ? '+' : ''}{fmt(diff)}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
