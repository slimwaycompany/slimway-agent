import { useState } from 'react';
import { apiFetch } from './helpers';
import { toast } from '../../../lib/toast';

interface Props {
  chatId: string;
  onDone(): void;
  onCancel(): void;
}

export function CreatePoll({ chatId, onDone, onCancel }: Props) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [isMultiple, setIsMultiple] = useState(false);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function setOption(i: number, val: string) {
    setOptions(prev => prev.map((o, idx) => idx === i ? val : o));
  }

  function addOption() {
    if (options.length < 12) setOptions(prev => [...prev, '']);
  }

  function removeOption(i: number) {
    if (options.length <= 2) return;
    setOptions(prev => prev.filter((_, idx) => idx !== i));
  }

  async function submit() {
    setError('');
    if (!question.trim()) { setError('Введите вопрос'); return; }
    const filled = options.filter(o => o.trim());
    if (filled.length < 2) { setError('Нужно минимум 2 варианта'); return; }
    setLoading(true);
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/polls`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: question.trim(), options: filled, is_multiple: isMultiple, is_anonymous: isAnonymous }),
    });
    setLoading(false);
    if (!ok) { setError((data.error as string) ?? 'Ошибка'); return; }
    toast.success('Опрос создан');
    onDone();
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--overlay)', zIndex: 9500,
      display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 14, width: 'min(400px,96vw)',
        maxHeight: '80dvh', overflowY: 'auto', boxShadow: 'var(--shadow-modal)' }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '14px 16px 10px',
          borderBottom: '1px solid var(--border)', gap: 8 }}>
          <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Создать опрос</span>
          <button onClick={onCancel} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)' }}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input value={question} onChange={e => setQuestion(e.target.value)} placeholder="Вопрос"
            style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)',
              background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none', width: '100%', boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {options.map((opt, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input value={opt} onChange={e => setOption(i, e.target.value)} placeholder={`Вариант ${i + 1}`}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)',
                    background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none' }} />
                {options.length > 2 && (
                  <button onClick={() => removeOption(i)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18, lineHeight: 1, padding: 2 }}>✕</button>
                )}
              </div>
            ))}
            {options.length < 12 && (
              <button onClick={addOption}
                style={{ background: 'none', border: '1px dashed var(--border)', borderRadius: 8, padding: '6px 12px',
                  cursor: 'pointer', color: 'var(--text-2)', fontSize: 13 }}>
                + Добавить вариант
              </button>
            )}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14, color: 'var(--text)' }}>
            <input type="checkbox" checked={isMultiple} onChange={e => setIsMultiple(e.target.checked)} style={{ accentColor: 'var(--accent)' }} />
            Несколько ответов
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14, color: 'var(--text)' }}>
            <input type="checkbox" checked={isAnonymous} onChange={e => setIsAnonymous(e.target.checked)} style={{ accentColor: 'var(--accent)' }} />
            Анонимный опрос
          </label>
          {error && <div style={{ color: 'var(--error, #ef4444)', fontSize: 13 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button onClick={onCancel} style={{ flex: 1, padding: '9px 0', borderRadius: 8, border: '1px solid var(--border)',
              background: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--text)' }}>Отмена</button>
            <button onClick={() => void submit()} disabled={loading}
              style={{ flex: 2, padding: '9px 0', borderRadius: 8, border: 'none',
                background: 'var(--accent)', color: '#fff', cursor: loading ? 'not-allowed' : 'pointer',
                fontSize: 14, fontWeight: 600, opacity: loading ? .6 : 1 }}>
              {loading ? 'Создаём…' : 'Создать опрос'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
