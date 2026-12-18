import React, { useEffect, useState } from 'react';
import Modal from '../../../components/ui/Modal';
import { apiGet, apiPost, apiPatch } from '../../../api';
import { toast } from '../../../lib/toast';
import { showConfirm } from '../../../lib/confirm';
import { Tip } from '../../../components/Tip';
import { Icon } from '../../../components/ui/Icon';
import { CheckSquare, Plus, Trash2 } from 'lucide-react';

interface Template {
  id: string;
  title: string;
  description: string | null;
  template_name: string | null;
  label_ids: string[];
  assignee_ids: string[];
  checklists: { id: string; title: string; items: { id: string; title: string }[] }[];
}

interface Staff { id: string; display_name: string | null; login: string; }

interface Props {
  onClose: () => void;
  onCreated: (cardId: string) => void;
}

export function TaskTemplates({ onClose, onCreated }: Props) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState<string | null>(null); // template id being created from
  const [assignees, setAssignees] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string | null>(null);

  function load() {
    setLoading(true);
    Promise.all([
      apiGet('/api/tasks/templates'),
      apiGet('/api/tasks/staff'),
    ]).then(([tr, sr]) => {
      setTemplates((tr as { templates: Template[] }).templates ?? []);
      setStaff((sr as { staff: Staff[] }).staff ?? []);
    }).catch(() => toast.error('Ошибка загрузки')).finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  async function createFromTemplate(tmpl: Template) {
    setCreating(tmpl.id);
    setAssignees(tmpl.assignee_ids ?? []);
  }

  async function confirmCreate(tmpl: Template) {
    const { id } = await apiPost(`/api/tasks/templates/${tmpl.id}/create`, { assignee_ids: assignees })
      .catch(() => { toast.error('Ошибка создания'); return null; }) as { id: string } | null ?? { id: '' };
    if (id) {
      toast.success('Задача создана');
      setCreating(null);
      onCreated(id);
    }
  }

  async function del(tmpl: Template) {
    const ok = await showConfirm(`Удалить шаблон «${tmpl.template_name ?? tmpl.title}»?`);
    if (!ok) return;
    setDeleting(tmpl.id);
    await apiPatch(`/api/tasks/templates/${tmpl.id}`, { is_archived: true })
      .then(() => { toast.success('Шаблон удалён'); load(); })
      .catch(() => toast.error('Ошибка удаления'))
      .finally(() => setDeleting(null));
  }

  function staffName(id: string) {
    const s = staff.find(x => x.id === id);
    return s?.display_name ?? s?.login ?? id;
  }

  return (
    <Modal title="Шаблоны карточек" onClose={onClose} size="wide">
      {loading ? <div className="tmpl-loading">Загрузка…</div> : (
        templates.length === 0
          ? <div className="tmpl-empty">Шаблонов нет. Создайте шаблон из карточки через меню «Сохранить как шаблон».</div>
          : (
            <div className="tmpl-list">
              {templates.map(tmpl => (
                <div key={tmpl.id} className="tmpl-item">
                  <div className="tmpl-item__info">
                    <div className="tmpl-item__name">{tmpl.template_name ?? tmpl.title}</div>
                    {tmpl.checklists.length > 0 && (
                      <div className="tmpl-item__meta">
                        <Icon icon={CheckSquare} size={12} />
                        {tmpl.checklists.reduce((n, cl) => n + cl.items.length, 0)} пунктов
                      </div>
                    )}
                  </div>
                  <div className="tmpl-item__actions">
                    <Tip id="tasks.template.create">
                      <button className="btn-sm btn-primary" onClick={() => createFromTemplate(tmpl)}>
                        <Icon icon={Plus} size={14} /> Создать
                      </button>
                    </Tip>
                    <button className="btn-sm btn-outline btn-danger" disabled={deleting === tmpl.id}
                      onClick={() => del(tmpl)}>
                      <Icon icon={Trash2} size={14} />
                    </button>
                  </div>
                  {creating === tmpl.id && (
                    <div className="tmpl-assignee-picker">
                      <div className="tmpl-assignee-picker__label">Исполнители:</div>
                      <div className="tmpl-assignee-picker__list">
                        {staff.map(s => (
                          <label key={s.id} className="tmpl-assignee-option">
                            <input type="checkbox" checked={assignees.includes(s.id)}
                              onChange={e => setAssignees(prev => e.target.checked ? [...prev, s.id] : prev.filter(x => x !== s.id))} />
                            {staffName(s.id)}
                          </label>
                        ))}
                      </div>
                      <div className="tmpl-assignee-picker__btns">
                        <button className="btn-primary btn-sm" onClick={() => confirmCreate(tmpl)}>Создать задачу</button>
                        <button className="btn-sm" onClick={() => setCreating(null)}>Отмена</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
      )}
      <style>{`
        .task-templates-modal { width: min(540px, 95vw); }
        .tmpl-loading, .tmpl-empty { text-align:center; color:var(--c-text-muted); padding:var(--sp-6); }
        .tmpl-list { display:flex; flex-direction:column; gap:var(--sp-2); max-height:65vh; overflow-y:auto; }
        .tmpl-item { border:1px solid var(--c-border); border-radius:var(--r-sm); padding:var(--sp-3); display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:flex-start; }
        .tmpl-item__info { flex:1; min-width:0; }
        .tmpl-item__name { font-weight:600; font-size:.9rem; }
        .tmpl-item__meta { display:flex; align-items:center; gap:4px; font-size:.75rem; color:var(--c-text-muted); margin-top:2px; }
        .tmpl-item__actions { display:flex; gap:var(--sp-1); }
        .tmpl-assignee-picker { width:100%; background:var(--c-bg-alt); border-radius:var(--r-sm); padding:var(--sp-2); }
        .tmpl-assignee-picker__label { font-size:.8rem; font-weight:600; margin-bottom:var(--sp-1); }
        .tmpl-assignee-picker__list { display:flex; flex-wrap:wrap; gap:var(--sp-1); margin-bottom:var(--sp-2); max-height:160px; overflow-y:auto; }
        .tmpl-assignee-option { display:flex; align-items:center; gap:4px; font-size:.85rem; cursor:pointer; }
        .tmpl-assignee-picker__btns { display:flex; gap:var(--sp-1); }
      `}</style>
    </Modal>
  );
}
