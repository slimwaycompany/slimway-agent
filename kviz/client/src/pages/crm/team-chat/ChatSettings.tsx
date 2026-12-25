import { useState, useEffect, useCallback } from 'react';
import { showConfirm } from '../../../lib/confirm';
import { toast } from '../../../lib/toast';
import { apiFetch } from './helpers';
import type { ChatItem, ChatKind, Member, Topic } from './helpers';

interface AppUser { id: string; display_name: string; }

// ── Create chat modal ─────────────────────────────────────────────────────────

export function CreateChatModal({ onClose, onCreated }: {
  onClose(): void;
  onCreated(chat: ChatItem): void;
}) {
  const [kind, setKind] = useState<ChatKind>('dm');
  const [name, setName] = useState('');
  const [users, setUsers] = useState<AppUser[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [userSearch, setUserSearch] = useState('');

  useEffect(() => {
    apiFetch('/kviz/api/team-chat/users')
      .then(({ data }) => setUsers((data.users as AppUser[]) ?? []));
  }, []);

  const filtered = users.filter(u => !userSearch || u.display_name.toLowerCase().includes(userSearch.toLowerCase()));

  async function create() {
    setError('');
    if (kind === 'dm' && selected.length !== 1) { setError('Выберите одного человека'); return; }
    if ((kind === 'group' || kind === 'channel') && !name.trim()) { setError('Укажите название'); return; }
    setLoading(true);
    const { ok, data } = await apiFetch('/kviz/api/team-chat/chats', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, name: name.trim() || undefined, member_ids: selected }),
    });
    setLoading(false);
    if (!ok) { setError((data.error as string) ?? 'Ошибка'); return; }
    onCreated(data.chat as ChatItem);
    onClose();
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9300,
      display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--surface)', borderRadius: 16, width: 'min(440px,96vw)',
        maxHeight: '80dvh', overflow: 'auto', boxShadow: '0 8px 40px rgba(0,0,0,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '14px 16px 10px',
          borderBottom: '1px solid var(--border)', gap: 8 }}>
          <span style={{ flex: 1, fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>Новый чат</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)', lineHeight: 1, padding: '2px 6px' }}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['dm', 'group', 'channel', 'notes'] as ChatKind[]).map(k => (
              <button key={k} onClick={() => setKind(k)}
                style={{ padding: '5px 12px', borderRadius: 20, border: '1px solid var(--border)',
                  background: kind === k ? 'var(--accent)' : 'var(--surface)',
                  color: kind === k ? '#fff' : 'var(--text)', cursor: 'pointer', fontSize: 13 }}>
                {k === 'dm' ? 'Личное' : k === 'group' ? 'Группа' : k === 'channel' ? 'Канал' : 'Заметки'}
              </button>
            ))}
          </div>
          {kind === 'notes' && <p style={{ fontSize: 14, color: 'var(--text-2)', margin: 0 }}>Личные заметки — только вы видите.</p>}
          {(kind === 'group' || kind === 'channel') && (
            <input value={name} onChange={e => setName(e.target.value)} placeholder="Название"
              style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)',
                background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none' }} />
          )}
          {kind !== 'notes' && <>
            <input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="Поиск сотрудников"
              style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)',
                background: 'var(--surface)', color: 'var(--text)', fontSize: 16, outline: 'none' }} />
            <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {filtered.map(u => {
                const sel = selected.includes(u.id);
                return (
                  <button key={u.id}
                    onClick={() => { if (kind === 'dm') { setSelected([u.id]); return; } setSelected(s => sel ? s.filter(x => x !== u.id) : [...s, u.id]); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
                      background: sel ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'none',
                      border: '1px solid ' + (sel ? 'var(--accent)' : 'transparent'),
                      borderRadius: 8, cursor: 'pointer', textAlign: 'left', color: 'var(--text)', fontSize: 14 }}>
                    <span style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--border)',
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 14, flexShrink: 0 }}>
                      {u.display_name[0]?.toUpperCase()}
                    </span>
                    {u.display_name}
                    {sel && <span style={{ marginLeft: 'auto', color: 'var(--accent)' }}>✓</span>}
                  </button>
                );
              })}
              {!filtered.length && <p style={{ color: 'var(--text-2)', fontSize: 13, padding: '8px 10px' }}>Нет сотрудников</p>}
            </div>
          </>}
          {error && <p style={{ color: 'var(--error, #ef4444)', fontSize: 13, margin: 0 }}>{error}</p>}
          <button onClick={create} disabled={loading}
            style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
              padding: '10px 0', fontSize: 15, fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? .6 : 1 }}>
            {loading ? 'Создаём…' : 'Создать'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Members panel ─────────────────────────────────────────────────────────────

export function MembersPanel({ chatId, myRole, onClose }: {
  chatId: string; myRole: 'owner' | 'admin' | 'member'; onClose(): void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [addIds, setAddIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chatId}`).then(({ data }) => setMembers((data.members as Member[]) ?? []));
  }, [chatId]);

  useEffect(() => {
    reload();
    apiFetch('/kviz/api/team-chat/users').then(({ data }) => setUsers((data.users as AppUser[]) ?? []));
  }, [reload]);

  const memberIds = members.map(m => m.user_id);
  const nonMembers = users.filter(u => !memberIds.includes(u.id));
  const canManage = myRole === 'owner' || myRole === 'admin';

  async function addMembers() {
    if (!addIds.length) return;
    setLoading(true);
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/members`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_ids: addIds }),
    });
    setAddIds([]); reload(); setLoading(false);
  }

  async function removeMember(userId: string) {
    const ok = await showConfirm('Удалить участника из чата?', { okText: 'Удалить', danger: true });
    if (!ok) return;
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/members/${userId}`, { method: 'DELETE' });
    reload();
  }

  return (
    <div style={{ position: 'absolute', inset: 0, background: 'var(--surface)', zIndex: 5,
      display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: 2 }}>←</button>
        <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Участники ({members.length})</span>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {members.map(m => (
          <div key={m.user_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8 }}>
            <span style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--border)',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700 }}>
              {m.display_name[0]?.toUpperCase()}
            </span>
            <span style={{ flex: 1, fontSize: 14, color: 'var(--text)' }}>{m.display_name}</span>
            <span style={{ fontSize: 11, color: 'var(--text-2)' }}>
              {m.role === 'owner' ? 'Владелец' : m.role === 'admin' ? 'Адм.' : 'Участник'}
            </span>
            {canManage && m.role !== 'owner' && (
              <button onClick={() => removeMember(m.user_id)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--error, #ef4444)', fontSize: 13, padding: '2px 6px' }}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>
      {canManage && nonMembers.length > 0 && (
        <div style={{ padding: 12, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Добавить участников</div>
          <div style={{ maxHeight: 120, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
            {nonMembers.map(u => {
              const sel = addIds.includes(u.id);
              return (
                <button key={u.id} onClick={() => setAddIds(s => sel ? s.filter(x => x !== u.id) : [...s, u.id])}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px',
                    background: sel ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'none',
                    border: 'none', borderRadius: 6, cursor: 'pointer', textAlign: 'left', color: 'var(--text)', fontSize: 13 }}>
                  {sel && <span style={{ color: 'var(--accent)' }}>✓</span>}
                  {u.display_name}
                </button>
              );
            })}
          </div>
          <button onClick={addMembers} disabled={!addIds.length || loading}
            style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8,
              padding: '7px 0', fontSize: 13, cursor: 'pointer', opacity: loading ? .6 : 1 }}>
            Добавить
          </button>
        </div>
      )}
    </div>
  );
}

// ── Settings panel ─────────────────────────────────────────────────────────────

type Audience = 'all' | 'units' | 'members';

export function SettingsPanel({ chatId, myRole, chatKind, onClose, onUpdated }: {
  chatId: string; myRole: 'owner' | 'admin' | 'member'; chatKind?: string; onClose(): void; onUpdated(name: string): void;
}) {
  const [name, setName] = useState('');
  const [audience, setAudience] = useState<Audience>('all');
  const [hasSql206, setHasSql206] = useState(false);
  const [hasSql222, setHasSql222] = useState(false);
  const [chatSettings, setChatSettings] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Topics management state
  const [topics, setTopics] = useState<Topic[]>([]);
  const [newTopicName, setNewTopicName] = useState('');
  const [addingTopic, setAddingTopic] = useState(false);

  const kind = chatKind ?? '';
  const topicsEnabled = !!(chatSettings.topics);
  const commentsEnabled = !!(chatSettings.comments);
  const isOpen = !!(chatSettings.open);

  useEffect(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chatId}/settings`).then(({ ok, data }) => {
      if (ok) {
        const chat = data.chat as Record<string, unknown>;
        setName((chat.name as string) ?? '');
        if (data.sql206 && chat.audience != null) { setAudience(chat.audience as Audience); setHasSql206(true); }
        if (data.sql222) { setHasSql222(true); setChatSettings((chat.settings as Record<string, unknown>) ?? {}); }
      }
      setLoading(false);
    });
    apiFetch(`/kviz/api/team-chat/chats/${chatId}/topics`)
      .then(({ ok, data }) => { if (ok) setTopics((data.topics as Topic[]) ?? []); });
  }, [chatId]);

  async function save() {
    setSaving(true); setError('');
    const body: Record<string, unknown> = { name: name.trim() };
    if (hasSql206) body.audience = audience;
    if (hasSql222) body.settings = chatSettings;
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    setSaving(false);
    if (!ok) { setError((data.error as string) ?? 'Ошибка'); return; }
    onUpdated(name.trim()); onClose();
  }

  async function addTopic() {
    if (!newTopicName.trim()) return;
    setAddingTopic(true);
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/topics`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newTopicName.trim() }),
    });
    setAddingTopic(false);
    if (!ok) { toast.error((data.error as string) ?? 'Ошибка'); return; }
    setTopics(prev => [...prev, data.topic as Topic]);
    setNewTopicName('');
  }

  async function toggleTopicClosed(t: Topic) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/topics/${t.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_closed: !t.is_closed }),
    });
    setTopics(prev => prev.map(x => x.id === t.id ? { ...x, is_closed: !t.is_closed } : x));
  }

  async function deleteTopic(id: string) {
    const ok = await showConfirm('Удалить тему? Сообщения в ней останутся.', { okText: 'Удалить', danger: true });
    if (!ok) return;
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/topics/${id}`, { method: 'DELETE' });
    setTopics(prev => prev.filter(x => x.id !== id));
  }

  function toggleSetting(key: string, val: boolean) {
    setChatSettings(prev => ({ ...prev, [key]: val }));
  }

  const canEdit = myRole === 'owner' || myRole === 'admin';

  return (
    <div style={{ position: 'absolute', inset: 0, background: 'var(--surface)', zIndex: 5,
      display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: 2 }}>←</button>
        <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Настройки чата</span>
      </div>
      {loading ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Название</div>
            <input value={name} onChange={e => setName(e.target.value)} disabled={!canEdit}
              style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)',
                background: 'var(--surface)', color: 'var(--text)', fontSize: 14, outline: 'none',
                boxSizing: 'border-box', opacity: canEdit ? 1 : .6 }} />
          </div>
          {hasSql206 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>Кто видит чат</div>
              {(['all', 'units', 'members'] as Audience[]).map(a => (
                <label key={a} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: canEdit ? 'pointer' : 'default',
                  padding: '8px 10px', borderRadius: 8, marginBottom: 4,
                  border: '1px solid ' + (audience === a ? 'var(--accent)' : 'var(--border)'),
                  background: audience === a ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent' }}>
                  <input type="radio" name="audience" value={a} checked={audience === a}
                    disabled={!canEdit} onChange={() => setAudience(a)}
                    style={{ accentColor: 'var(--accent)' }} />
                  <span style={{ fontSize: 14, color: 'var(--text)' }}>
                    {a === 'all' ? 'Все сотрудники' : a === 'units' ? 'По подразделениям' : 'Только участники'}
                  </span>
                </label>
              ))}
            </div>
          )}
          {hasSql222 && canEdit && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>Возможности</div>
              <Toggle label="Открытый — любой сотрудник может вступить" checked={isOpen} onChange={v => toggleSetting('open', v)} />
              {kind === 'group' && <Toggle label="Темы сообщений" checked={topicsEnabled} onChange={v => toggleSetting('topics', v)} />}
              {kind === 'channel' && <Toggle label="Комментарии к постам" checked={commentsEnabled} onChange={v => toggleSetting('comments', v)} />}
            </div>
          )}
          {error && <p style={{ color: 'var(--error, #ef4444)', fontSize: 13, margin: 0 }}>{error}</p>}
          {canEdit && (
            <button onClick={save} disabled={saving}
              style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
                padding: '10px 0', fontSize: 14, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? .6 : 1 }}>
              {saving ? 'Сохраняем…' : 'Сохранить'}
            </button>
          )}

          {/* Topics management — group only, admin only */}
          {hasSql222 && topicsEnabled && kind === 'group' && canEdit && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)', marginBottom: 8 }}>Темы</div>
              {topics.map(t => (
                <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 0', borderBottom: '1px solid color-mix(in srgb, var(--border) 40%, transparent)' }}>
                  <span style={{ flex: 1, fontSize: 13, color: t.is_closed ? 'var(--text-2)' : 'var(--text)' }}>
                    {t.is_closed ? '🔒 ' : ''}{t.name}
                  </span>
                  <button onClick={() => void toggleTopicClosed(t)}
                    style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 7px', fontSize: 11, cursor: 'pointer', color: 'var(--text-2)' }}>
                    {t.is_closed ? 'Открыть' : 'Закрыть'}
                  </button>
                  <button onClick={() => void deleteTopic(t.id)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--error, #ef4444)', fontSize: 15, padding: '2px 4px' }}>✕</button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <input value={newTopicName} onChange={e => setNewTopicName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') void addTopic(); }}
                  placeholder="Новая тема" maxLength={60}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)',
                    background: 'var(--surface)', color: 'var(--text)', fontSize: 13, outline: 'none' }} />
                <button onClick={() => void addTopic()} disabled={addingTopic || !newTopicName.trim()}
                  style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8,
                    padding: '7px 12px', fontSize: 13, cursor: 'pointer', opacity: !newTopicName.trim() ? .4 : 1 }}>+</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text)' }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} style={{ accentColor: 'var(--accent)', width: 16, height: 16 }} />
      {label}
    </label>
  );
}
