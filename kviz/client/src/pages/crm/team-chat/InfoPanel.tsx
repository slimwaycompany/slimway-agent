import { useState, useEffect, useCallback } from 'react';
import { apiFetch, getSignedUrl, fmtTime, isOnlineAt, presenceText } from './helpers';
import { ChatAvatar } from './ui';
import { toast } from '../../../lib/toast';
import type { ChatItem, Member } from './helpers';

type InfoTab = 'media' | 'files' | 'voice' | 'links' | 'stats';

interface StatPost {
  id: string | number; body: string | null; kind: string; created_at: string;
  read_count: number; member_count: number;
  unread_members: { user_id: string; display_name: string }[];
}

type MediaMsg = {
  id: string | number; kind: string;
  file_path: string | null; file_name: string | null; file_size: number | null;
  sender_name: string; created_at: string;
};

type LinkMsg = { id: number; body: string | null; sender_name: string; created_at: string };

interface Props {
  chat: ChatItem;
  myRole: 'owner' | 'admin' | 'member';
  userId: string;
  onClose(): void;
  onLeave?(): void;
  onAddMember?(): void;
  onReload?(): void;
  onOpenSettings?(): void;
  onOpenScheduled?(): void;
  canSend?: boolean;
}

function fmtSize(b: number): string {
  if (b < 1024) return b + ' Б';
  if (b < 1_048_576) return (b / 1024).toFixed(1) + ' КБ';
  return (b / 1_048_576).toFixed(1) + ' МБ';
}

function MediaThumb({ chatId, filePath }: { chatId: string; filePath: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { getSignedUrl(chatId, filePath).then(setUrl); }, [chatId, filePath]);
  return (
    <img src={url ?? undefined} alt=""
      style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6 }} />
  );
}

export function InfoPanel({ chat, myRole, userId, onClose, onLeave, onAddMember, onReload,
  onOpenSettings, onOpenScheduled, canSend }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [mediaMessages, setMediaMessages] = useState<MediaMsg[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [activeTab, setActiveTab] = useState<InfoTab>('media');
  const [stats, setStats] = useState<StatPost[]>([]);
  const [loadingStats, setLoadingStats] = useState(false);
  const [reminding, setReminding] = useState<string | null>(null);
  const [links, setLinks] = useState<LinkMsg[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [chatConf, setChatConf] = useState<{
    audience?: string; topics?: boolean; comments?: boolean; open?: boolean;
    hasSql206?: boolean; hasSql222?: boolean;
  } | null>(null);

  const isGroupLike = chat.kind === 'group' || chat.kind === 'channel';
  const isChannelAdmin = chat.kind === 'channel' && (myRole === 'owner' || myRole === 'admin');
  const canEdit = myRole === 'owner' || myRole === 'admin';

  const load = useCallback(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}`)
      .then(({ data }) => setMembers((data.members as Member[]) ?? []));
  }, [chat.id]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!isGroupLike) return;
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}/settings`).then(({ ok, data }) => {
      if (!ok) return;
      const c = data.chat as Record<string, unknown>;
      const s = (c.settings as Record<string, unknown>) ?? {};
      setChatConf({
        audience: data.sql206 ? (c.audience as string) : undefined,
        topics: !!(s.topics), comments: !!(s.comments), open: !!(s.open),
        hasSql206: !!(data.sql206), hasSql222: !!(data.sql222),
      });
    });
  }, [chat.id, isGroupLike]);

  useEffect(() => {
    if (activeTab === 'stats' || activeTab === 'links') return;
    const kind = activeTab === 'media' ? 'image' : activeTab === 'files' ? 'file' : 'voice';
    setLoadingMedia(true);
    setMediaMessages([]);
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}/media?kind=${kind}`)
      .then(({ data }) => { setMediaMessages((data.messages as MediaMsg[]) ?? []); setLoadingMedia(false); });
  }, [chat.id, activeTab]);

  useEffect(() => {
    if (activeTab !== 'stats') return;
    setLoadingStats(true);
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}/stats`)
      .then(({ ok, data }) => { if (ok) setStats((data.stats as StatPost[]) ?? []); setLoadingStats(false); });
  }, [chat.id, activeTab]);

  useEffect(() => {
    if (activeTab !== 'links') return;
    setLoadingLinks(true);
    setLinks([]);
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}/search?q=http`)
      .then(({ ok, data }) => {
        if (ok) setLinks(((data as { messages?: LinkMsg[] }).messages ?? []));
        setLoadingLinks(false);
      });
  }, [chat.id, activeTab]);

  async function remind(msgId: string | number) {
    setReminding(String(msgId));
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chat.id}/messages/${msgId}/remind`, { method: 'POST' });
    setReminding(null);
    if (!ok) toast.error((data.error as string) ?? 'Ошибка');
    else toast.success(`Напомнили ${(data.reminded as number) ?? 0} участникам`);
  }

  const partner = chat.kind === 'dm' ? members.find(m => m.user_id !== userId) : null;
  const onlineCount = members.filter(m => isOnlineAt(m.last_seen_at)).length;

  const infoTitle = chat.kind === 'channel' ? 'О канале'
    : chat.kind === 'group' ? 'О группе'
    : chat.kind === 'notes' ? 'Заметки'
    : 'О сотруднике';

  const subtitle = isGroupLike
    ? `${members.length} участников${onlineCount ? `, ${onlineCount} в сети` : ''}`
    : partner
      ? [partner.status_text, presenceText(partner.last_seen_at)].filter(Boolean).join(', ')
      : '';

  const TABS: { key: InfoTab; label: string }[] = [
    { key: 'media', label: 'Медиа' },
    { key: 'files', label: 'Файлы' },
    { key: 'voice', label: 'Голосовые' },
    { key: 'links', label: 'Ссылки' },
    ...(isChannelAdmin ? [{ key: 'stats' as InfoTab, label: 'Статистика' }] : []),
  ];

  const showMembers = isGroupLike;
  const memberLabel = chat.kind === 'channel' ? 'Администраторы' : 'Участники';
  const displayedMembers = chat.kind === 'channel' ? members.filter(m => m.role !== 'member') : members;

  const audienceLabel = chatConf?.audience === 'units' ? 'По подразделениям'
    : chatConf?.audience === 'members' ? 'Только участники'
    : 'Все сотрудники';

  return (
    <aside className="tc-info">
      <div className="tc-ih">
        <span>{infoTitle}</span>
        <button className="tc-ic" aria-label="Закрыть" onClick={onClose}>
          <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>

      <div className="tc-prof">
        <ChatAvatar name={chat.display_name ?? chat.kind} size={58} className="tc-av" online={isGroupLike ? false : isOnlineAt(partner?.last_seen_at)} />
        <div>
          <b>{chat.display_name ?? '—'}</b>
          <small className={isGroupLike ? '' : 'tc-a'}>{subtitle}</small>
        </div>
      </div>

      <div className="tc-act">
        <button title={chat.is_muted ? 'Включить звук' : 'Без звука'}
          onClick={async () => {
            await apiFetch(`/kviz/api/team-chat/chats/${chat.id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ is_muted: !chat.is_muted }),
            });
            onReload?.();
          }}>
          {chat.is_muted
            ? <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
            : <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
          }
          {chat.is_muted ? 'Звук вкл.' : 'Звук выкл.'}
        </button>
        <button title="Поиск" disabled>
          <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          Поиск
        </button>
        {chat.kind === 'dm' ? (
          <>
            <button title="Профиль сотрудника" onClick={() => {
              if (partner) try { window.parent.postMessage({ type: 'sw-open-profile', userId: partner.user_id }, '*'); } catch {}
            }}>
              <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              Профиль
            </button>
            <button title="Поставить задачу" onClick={() => {
              if (partner) try { window.parent.postMessage({ type: 'sw-create-task', assignee_id: partner.user_id }, '*'); } catch {}
            }}>
              <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
              Задача
            </button>
          </>
        ) : (
          <>
            <button title="Добавить участника" onClick={() => onAddMember?.()}>
              <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>
              Добавить
            </button>
            <button title="Ссылка-приглашение" onClick={async () => {
              const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chat.id}/invite`, { method: 'POST' });
              if (!ok) { toast.error('Не удалось создать ссылку'); return; }
              const link = `${window.location.origin}/kviz/team-chat/join/${(data as { token?: string }).token ?? ''}`;
              try { await navigator.clipboard.writeText(link); toast.success('Ссылка скопирована'); }
              catch { toast.info(link); }
            }}>
              <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              Ссылка
            </button>
          </>
        )}
      </div>

      {chat.description && <div className="tc-kv">{chat.description}</div>}

      {/* Settings rows */}
      {isGroupLike && chatConf && (
        <>
          <div className="tc-sep" />
          {chatConf.hasSql206 && (
            <button className="tc-st" onClick={canEdit ? () => onOpenSettings?.() : undefined}
              style={{ cursor: canEdit ? 'pointer' : 'default' }}>
              <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
              <span>Кто видит</span>
              <small>{audienceLabel}</small>
            </button>
          )}
          <button className="tc-st" style={{ cursor: 'default' }}>
            <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            <span>Кто может писать</span>
            <small>{chat.kind === 'channel' ? 'Администраторы' : 'Все участники'}</small>
          </button>
          <button className="tc-st" style={{ cursor: 'default' }}>
            <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
            <span>Реакции</span>
            <small>Включено</small>
          </button>
          {chatConf.hasSql222 && chat.kind === 'group' && (
            <button className="tc-st" onClick={canEdit ? () => onOpenSettings?.() : undefined}
              style={{ cursor: canEdit ? 'pointer' : 'default' }}>
              <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
              <span>Темы</span>
              <small>{chatConf.topics ? 'Включено' : 'Выключено'}</small>
            </button>
          )}
        </>
      )}

      <div className="tc-sep" />

      <nav className="tc-tabs" style={{ paddingTop: 4 }}>
        {TABS.map(t => (
          <button key={t.key} className={activeTab === t.key ? 'tc-on' : ''} onClick={() => setActiveTab(t.key)}>
            {t.label}
          </button>
        ))}
      </nav>

      {activeTab === 'media' && (
        <div className="tc-media">
          {loadingMedia && <div style={{ gridColumn: '1/-1', padding: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Загрузка…</div>}
          {!loadingMedia && !mediaMessages.length && <div style={{ gridColumn: '1/-1', padding: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Нет фото</div>}
          {mediaMessages.map(m => m.file_path && (
            <MediaThumb key={String(m.id)} chatId={chat.id} filePath={m.file_path} />
          ))}
        </div>
      )}

      {activeTab === 'files' && (
        <div style={{ padding: '0 14px' }}>
          {loadingMedia && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Загрузка…</div>}
          {!loadingMedia && !mediaMessages.length && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Нет файлов</div>}
          {mediaMessages.map(m => (
            <div key={String(m.id)} className="tc-pr" style={{ padding: '8px 0' }}>
              <svg className="tc-pin-ic" viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L9.41 17.41a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
              <div>
                <b style={{ fontSize: 13, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.file_name ?? 'файл'}</b>
                <small>{m.file_size ? fmtSize(m.file_size) : ''} · {fmtTime(m.created_at)}</small>
              </div>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'voice' && (
        <div style={{ padding: '0 14px' }}>
          {loadingMedia && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Загрузка…</div>}
          {!loadingMedia && !mediaMessages.length && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Нет голосовых</div>}
          {mediaMessages.map(m => <VoiceRow key={String(m.id)} chatId={chat.id} m={m} />)}
        </div>
      )}

      {activeTab === 'links' && (
        <div style={{ padding: '0 14px' }}>
          {loadingLinks && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Загрузка…</div>}
          {!loadingLinks && !links.length && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Нет ссылок</div>}
          {links.map(m => (
            <div key={m.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
              <div style={{ fontSize: 12, color: 'var(--ink3)', marginBottom: 2 }}>{m.sender_name} · {fmtTime(m.created_at)}</div>
              <div style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.body}</div>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'stats' && (
        <div style={{ padding: '0 14px' }}>
          {loadingStats && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Загрузка…</div>}
          {!loadingStats && !stats.length && <div style={{ paddingTop: 12, textAlign: 'center', color: 'var(--ink3)', fontSize: 13 }}>Нет постов</div>}
          {stats.map(p => (
            <div key={String(p.id)} style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
              <div style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 4 }}>
                {p.body ?? `[${p.kind}]`}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--ink3)' }}>👁 {p.read_count} / {p.member_count}</span>
                {p.unread_members.length > 0 && (
                  <button onClick={() => void remind(p.id)} disabled={reminding === String(p.id)}
                    style={{ background: 'none', border: '1px solid var(--line)', borderRadius: 10, padding: '2px 8px',
                      fontSize: 11, cursor: 'pointer', color: 'var(--ink2)', opacity: reminding === String(p.id) ? .5 : 1 }}>
                    Напомнить ({p.unread_members.length})
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {showMembers && (
        <>
          <div className="tc-sep" />
          <div className="tc-kv" style={{ paddingTop: 9 }}><b>{memberLabel}</b></div>
          {displayedMembers.map(m => (
            <div key={m.user_id} className="tc-pr">
              <ChatAvatar name={m.display_name} size={36} className={`tc-av${isOnlineAt(m.last_seen_at) ? ' tc-on' : ''}`} />
              <div>
                <b>{m.display_name}</b>
                <small className={isOnlineAt(m.last_seen_at) ? 'tc-a' : ''}>
                  {m.status_text ? `${m.status_text}, ` : ''}{presenceText(m.last_seen_at)}
                </small>
              </div>
              <em>{m.role === 'owner' ? 'владелец' : m.role === 'admin' ? 'админ' : ''}</em>
            </div>
          ))}
        </>
      )}

      <div className="tc-sep" />

      {/* Navigation rows moved from header */}
      {isGroupLike && (
        <button className="tc-st" onClick={() => onAddMember?.()}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          <span>Участники</span>
          <small>{members.length}</small>
        </button>
      )}
      {canSend && (
        <button className="tc-st" onClick={() => onOpenScheduled?.()}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          <span>Отложенные</span>
          <small></small>
        </button>
      )}
      {isGroupLike && canEdit && (
        <button className="tc-st" onClick={() => onOpenSettings?.()}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
          <span>Настройки</span>
          <small></small>
        </button>
      )}

      {onLeave && (
        <button className="tc-st tc-bad" onClick={onLeave}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          <span>{chat.kind === 'channel' ? 'Покинуть канал' : 'Покинуть группу'}</span>
          <small></small>
        </button>
      )}
    </aside>
  );
}

function VoiceRow({ chatId, m }: { chatId: string; m: MediaMsg }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (m.file_path) getSignedUrl(chatId, m.file_path).then(setUrl); }, [chatId, m.file_path]);
  return (
    <div style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
      <div style={{ fontSize: 12, color: 'var(--ink3)', marginBottom: 4 }}>
        {m.sender_name} · {fmtTime(m.created_at)}
      </div>
      {url
        ? <audio src={url} controls style={{ width: '100%', height: 32 }} />
        : <div style={{ height: 32, background: 'var(--line)', borderRadius: 4 }} />}
    </div>
  );
}
