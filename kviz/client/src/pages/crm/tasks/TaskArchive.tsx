import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../../../components/ui/Modal';
import { apiGet, apiPost } from '../../../api';
import { toast } from '../../../lib/toast';
import { Tip } from '../../../components/Tip';
import { Icon } from '../../../components/ui/Icon';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ArchivedCard {
  id: string;
  title: string;
  column_id: string;
  priority: string | null;
  is_done: boolean;
  done_at: string | null;
  archived_at: string | null;
  created_by: string;
}

interface Column { id: string; title: string; }

interface Props {
  onClose: () => void;
  onCardClick: (id: string) => void;
}

export function TaskArchive({ onClose, onCardClick }: Props) {
  const [cards, setCards] = useState<ArchivedCard[]>([]);
  const [columns, setColumns] = useState<Column[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [columnId, setColumnId] = useState('');
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  useEffect(() => {
    apiGet('/api/tasks/columns').then((r: { columns: Column[] }) => setColumns(r.columns ?? [])).catch(() => null);
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page) });
    if (q) params.set('q', q);
    if (columnId) params.set('column_id', columnId);
    apiGet(`/api/tasks/archive?${params}`)
      .then((r: { cards: ArchivedCard[]; total: number }) => { setCards(r.cards ?? []); setTotal(r.total ?? 0); })
      .catch(() => toast.error('Ошибка загрузки'))
      .finally(() => setLoading(false));
  }, [page, q, columnId]);

  useEffect(() => { load(); }, [load]);

  async function restore(id: string) {
    setRestoring(id);
    apiPost(`/api/tasks/cards/${id}/restore`, {})
      .then(() => { toast.success('Карточка восстановлена'); load(); })
      .catch(() => toast.error('Ошибка восстановления'))
      .finally(() => setRestoring(null));
  }

  function colName(id: string) { return columns.find(c => c.id === id)?.title ?? '—'; }

  return (
    <Modal title="Архив задач" onClose={onClose} size="wide">
      <div className="task-archive__filters">
        <input className="input-sm" placeholder="Поиск…" value={q}
          onChange={e => { setQ(e.target.value); setPage(1); }} />
        <select className="select-sm" value={columnId} onChange={e => { setColumnId(e.target.value); setPage(1); }}>
          <option value="">Все колонки</option>
          {columns.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
      </div>
      {loading ? <div className="task-archive__loading">Загрузка…</div> : (
        cards.length === 0
          ? <div className="task-archive__empty">Архив пуст</div>
          : (
            <div className="task-archive__list">
              {cards.map(c => (
                <div key={c.id} className="archive-item">
                  <div className="archive-item__info">
                    <span className={`archive-item__title${c.is_done ? ' archive-item__title--done' : ''}`}
                      onClick={() => onCardClick(c.id)}>{c.title}</span>
                    <span className="archive-item__col">{colName(c.column_id)}</span>
                    {c.archived_at && <span className="archive-item__date">
                      Архив: {c.archived_at.slice(0, 10)}
                    </span>}
                  </div>
                  <Tip id="tasks.archive.restore">
                    <button className="btn-sm btn-outline" disabled={restoring === c.id}
                      onClick={() => restore(c.id)}>
                      {restoring === c.id ? '…' : 'Вернуть'}
                    </button>
                  </Tip>
                </div>
              ))}
            </div>
          )
      )}
      {total > 50 && (
        <div className="task-archive__paging">
          <button className="btn-sm" disabled={page === 1} onClick={() => setPage(p => p - 1)}>
            <Icon icon={ChevronLeft} size={14} />
          </button>
          <span>{page} / {Math.ceil(total / 50)}</span>
          <button className="btn-sm" disabled={page >= Math.ceil(total / 50)} onClick={() => setPage(p => p + 1)}>
            <Icon icon={ChevronRight} size={14} />
          </button>
        </div>
      )}
      <style>{`
        .task-archive-modal { width: min(640px, 95vw); }
        .task-archive__filters { display:flex; gap:var(--sp-2); margin-bottom:var(--sp-3); flex-wrap:wrap; }
        .task-archive__filters .input-sm, .task-archive__filters .select-sm { flex:1; min-width:120px; }
        .task-archive__list { display:flex; flex-direction:column; gap:var(--sp-2); max-height:60vh; overflow-y:auto; }
        .archive-item { display:flex; align-items:center; gap:var(--sp-2); padding:var(--sp-2) var(--sp-3); border:1px solid var(--c-border); border-radius:var(--r-sm); }
        .archive-item__info { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
        .archive-item__title { font-size:.9rem; cursor:pointer; color:var(--c-primary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        .archive-item__title:hover { text-decoration:underline; }
        .archive-item__title--done { text-decoration:line-through; opacity:.6; color:var(--c-text); }
        .archive-item__col, .archive-item__date { font-size:.75rem; color:var(--c-text-muted); }
        .task-archive__paging { display:flex; align-items:center; gap:var(--sp-2); justify-content:center; padding-top:var(--sp-3); }
        .task-archive__loading, .task-archive__empty { text-align:center; color:var(--c-text-muted); padding:var(--sp-6); }
      `}</style>
    </Modal>
  );
}
