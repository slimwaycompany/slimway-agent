import { useState, useEffect } from 'react';
import { apiGet, apiPost, apiPatch, apiDelete } from '../../../api';
import Modal from '../../../components/ui/Modal';
import { Icon } from '../../../components/ui/Icon';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import { useCan } from '../../../lib/permContext';
import { Plus, Trash2 } from 'lucide-react';

export interface Board {
  id: string;
  name: string;
  background: string | null;
  member_ids: string[];
}

const BG_OPTIONS = [
  { id: 'green',  label: 'Зелёный',  color: '#16a34a' },
  { id: 'blue',   label: 'Синий',    color: '#2563eb' },
  { id: 'purple', label: 'Фиолетовый', color: '#7c3aed' },
  { id: 'orange', label: 'Оранжевый', color: '#d97706' },
  { id: 'red',    label: 'Красный',  color: '#dc2626' },
  { id: 'grey',   label: 'Серый',    color: '#6b7280' },
];

export function bgToColor(bg: string | null): string | null {
  return BG_OPTIONS.find(o => o.id === bg)?.color ?? null;
}

export default function BoardsModal({
  currentBoardId,
  onClose,
  onSelect,
}: {
  currentBoardId?: string;
  onClose: () => void;
  onSelect: (board: Board) => void;
}) {
  const canEdit = useCan('tasks.boards', 'edit');
  const [boards, setBoards] = useState<Board[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newBg, setNewBg] = useState<string>('');
  const [saving, setSaving] = useState(false);

  async function load() {
    const res = await apiGet<{ boards: Board[] }>('/api/tasks/boards');
    if (res) setBoards(res.boards);
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function create() {
    if (!newName.trim()) return;
    setSaving(true);
    const res = await apiPost<{ id: string }>('/api/tasks/boards', { name: newName.trim(), background: newBg || null });
    setSaving(false);
    if (res?.id) {
      setNewName(''); setNewBg(''); setCreating(false);
      load();
    } else {
      toast.error('Не удалось создать доску');
    }
  }

  async function deleteBoard(id: string) {
    const ok = await showConfirm('Удалить доску? Колонки и карточки останутся в базе.');
    if (!ok) return;
    const res = await apiDelete<{ ok: boolean }>(`/api/tasks/boards/${id}`);
    if (res?.ok) load(); else toast.error('Не удалось удалить');
  }

  const filtered = boards.filter(b => b.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <Modal title="Доски задач" onClose={onClose}>
      <div style={{ width: 'min(480px, 95vw)', display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 0 8px' }}>
        <input
          value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Поиск доски…"
          style={{ padding: '8px 12px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', outline: 'none' }}
        />

        {loading ? (
          <div style={{ padding: 16, color: 'var(--text-2)', textAlign: 'center' }}>Загрузка…</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
            {filtered.map(b => {
              const bgColor = bgToColor(b.background);
              const isActive = b.id === currentBoardId;
              return (
                <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, border: `1.5px solid ${isActive ? 'var(--primary)' : 'var(--border)'}`, background: isActive ? 'color-mix(in srgb, var(--primary) 8%, var(--surface))' : 'var(--surface)', cursor: 'pointer' }}
                  onClick={() => onSelect(b)}>
                  {bgColor && <span style={{ width: 16, height: 16, borderRadius: 4, background: bgColor, flexShrink: 0 }} />}
                  <span style={{ flex: 1, fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{b.name}</span>
                  {isActive && <span style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 700 }}>текущая</span>}
                  {canEdit && b.id !== 'default' && (
                    <button onClick={e => { e.stopPropagation(); deleteBoard(b.id); }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-3)', padding: 4, borderRadius: 6 }}>
                      <Icon icon={Trash2} size={14} />
                    </button>
                  )}
                </div>
              );
            })}
            {filtered.length === 0 && <div style={{ padding: 16, color: 'var(--text-3)', textAlign: 'center', fontSize: 13 }}>Доски не найдены</div>}
          </div>
        )}

        {canEdit && (
          creating ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', border: '1.5px solid var(--primary)', borderRadius: 10, background: 'var(--surface)' }}>
              <input
                autoFocus
                value={newName} onChange={e => setNewName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setCreating(false); }}
                placeholder="Название доски…"
                style={{ padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', outline: 'none' }}
              />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button onClick={() => setNewBg('')}
                  style={{ padding: '4px 10px', borderRadius: 6, border: `1.5px solid ${!newBg ? 'var(--primary)' : 'var(--border)'}`, background: 'var(--bg)', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' }}>
                  Без фона
                </button>
                {BG_OPTIONS.map(o => (
                  <button key={o.id} onClick={() => setNewBg(o.id)}
                    style={{ padding: '4px 10px', borderRadius: 6, border: `1.5px solid ${newBg === o.id ? 'var(--primary)' : 'transparent'}`, background: o.color, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', color: '#fff', fontWeight: 600 }}>
                    {o.label}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={create} disabled={saving || !newName.trim()}
                  style={{ padding: '7px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', opacity: saving || !newName.trim() ? 0.5 : 1 }}>
                  {saving ? 'Создаю…' : 'Создать'}
                </button>
                <button onClick={() => setCreating(false)}
                  style={{ padding: '7px 14px', background: 'none', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)' }}>
                  Отмена
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setCreating(true)}
              style={{ padding: '9px 14px', background: 'var(--bg)', border: '1.5px dashed var(--border)', borderRadius: 10, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text-2)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Icon icon={Plus} size={14} />
              Создать доску
            </button>
          )
        )}
      </div>
    </Modal>
  );
}
