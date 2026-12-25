import { useState, useEffect, useCallback } from 'react';
import { apiFetch, getSignedUrl, fmtTime } from './helpers';
import { ChatAvatar } from './ui';
import { toast } from '../../../lib/toast';
import type { ChatItem, Member } from './helpers';

type InfoTab = 'members' | 'media' | 'files' | 'voice' | 'stats';

interface StatPost {
  id: string | number; body: string | null; kind: string; created_at: string;
  read_count: number; member_count: number;
  unread_members: { user_id: string; display_name: string }[];
}

type MediaMsg = {
  id: string | number;
  kind: string;
  file_path: string | null;
  file_name: string | null;
  file_size: number | null;
  sender_name: string;
  created_at: string;
};

interface Props {
  chat: ChatItem;
  myRole: 'owner' | 'admin' | 'member';
  userId: string;
  onClose(): void;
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
    <div style={{ aspectRatio: '1', background: 'var(--border)', borderRadius: 4, overflow: 'hidden' }}>
      {url && <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
    </div>
  );
}

function VoiceItem({ chatId, m }: { chatId: string; m: MediaMsg }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (m.file_path) getSignedUrl(chatId, m.file_path).then(setUrl); }, [chatId, m.file_path]);
  return (
    <div style={{ padding: '8px 0', borderBottom: '1px solid color-mix(in srgb, var(--border) 50%, transparent)' }}>
      <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>
        {m.sender_name} · {fmtTime(m.created_at)}
      </div>
      {url
        ? <audio src={url} controls style={{ width: '100%', height: 32 }} />
        : <div style={{ height: 32, background: 'var(--border)', borderRadius: 4 }} />}
    </div>
  );
}

export function InfoPanel({ chat, myRole, userId, onClose }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [mediaMessages, setMediaMessages] = useState<MediaMsg[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(false);

  const isGroupLike = chat.kind === 'group' || chat.kind === 'channel';
  const isChannelAdmin = chat.kind === 'channel' && (myRole === 'owner' || myRole === 'admin');
  const tabs: { key: InfoTab; label: string }[] = [
    ...(isGroupLike ? [{ key: 'members' as InfoTab, label: 'Участники' }] : []),
    { key: 'media' as InfoTab, label: 'Медиа' },
    { key: 'files' as InfoTab, label: 'Файлы' },
    { key: 'voice' as InfoTab, label: 'Голосовые' },
    ...(isChannelAdmin ? [{ key: 'stats' as InfoTab, label: 'Статистика' }] : []),
  ];
  const [activeTab, setActiveTab] = useState<InfoTab>(isGroupLike ? 'members' : 'media');
  const [stats, setStats] = useState<StatPost[]>([]);
  const [loadingStats, setLoadingStats] = useState(false);
  const [reminding, setReminding] = useState<string | null>(null);

  const load = useCallback(() => {
    apiFetch(`/kviz/api/team-chat/chats/${chat.id}`)
      .then(({ data }) => setMembers((data.members as Member[]) ?? []));
  }, [chat.id]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (activeTab === 'members' || activeTab === 'stats') return;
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

  async function remind(msgId: string | number) {
    setReminding(String(msgId));
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chat.id}/messages/${msgId}/remind`, { method: 'POST' });
    setReminding(null);
    if (!ok) toast.error((data.error as string) ?? 'Ошибка');
    else toast.success(`Напомнили ${(data.reminded as number) ?? 0} участникам`);
  }

  const partner = chat.kind === 'dm' ? members.find(m => m.user_id !== userId) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%',
      borderLeft: '1px solid var(--border)', background: 'var(--surface)', overflow: 'hidden' }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px',
        borderBottom: '1px solid var(--border)', gap: 8, flexShrink: 0 }}>
        <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Информация</span>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--text-2)', padding: 2 }}>✕</button>
      </div>

      {/* Avatar + name */}
      <div style={{ padding: '16px 12px 12px', textAlign: 'center', flexShrink: 0 }}>
        <ChatAvatar name={chat.display_name ?? chat.kind} size={72} />
        <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', marginTop: 8 }}>
          {chat.display_name ?? '—'}
        </div>
        {partner?.status_text && (
          <div style={{ fontSize: 13, color: 'var(--accent)', marginTop: 4 }}>{partner.status_text}</div>
        )}
        {isGroupLike && (
          <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 4 }}>
            {members.length}{' '}
            {members.length % 10 === 1 && members.length !== 11
              ? 'участник'
              : members.length % 10 >= 2 && members.length % 10 <= 4 && (members.length < 12 || members.length > 14)
              ? 'участника'
              : 'участников'}
          </div>
        )}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', flexShrink: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
        {tabs.map(t => (
          <button key={t.key} onClick={() => setActiveTab(t.key)}
            style={{ flex: 1, padding: '8px 4px', border: 'none', background: 'none', cursor: 'pointer',
              fontSize: 12, fontWeight: activeTab === t.key ? 700 : 400,
              color: activeTab === t.key ? 'var(--accent)' : 'var(--text-2)',
              borderBottom: '2px solid ' + (activeTab === t.key ? 'var(--accent)' : 'transparent'),
              whiteSpace: 'nowrap' }}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: activeTab === 'media' ? 8 : '0 12px' }}>

        {activeTab === 'members' && members.map(m => (
          <div key={m.user_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0',
            borderBottom: '1px solid color-mix(in srgb, var(--border) 50%, transparent)' }}>
            <ChatAvatar name={m.display_name} size={30} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, color: 'var(--text)' }}>{m.display_name}</div>
              {m.status_text && (
                <div style={{ fontSize: 11, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {m.status_text}
                </div>
              )}
            </div>
            {m.role !== 'member' && (
              <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>
                {m.role === 'owner' ? 'Владелец' : 'Адм.'}
              </span>
            )}
          </div>
        ))}

        {activeTab === 'media' && (
          <>
            {loadingMedia && <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}
            {!loadingMedia && !mediaMessages.length && <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Нет медиафайлов</div>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2 }}>
              {mediaMessages.map(m => m.file_path && (
                <MediaThumb key={String(m.id)} chatId={chat.id} filePath={m.file_path} />
              ))}
            </div>
          </>
        )}

        {activeTab === 'files' && (
          <>
            {loadingMedia && <div style={{ paddingTop: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}
            {!loadingMedia && !mediaMessages.length && <div style={{ paddingTop: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Нет файлов</div>}
            {mediaMessages.map(m => (
              <div key={String(m.id)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0',
                borderBottom: '1px solid color-mix(in srgb, var(--border) 50%, transparent)' }}>
                <span style={{ fontSize: 24, flexShrink: 0 }}>📎</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.file_name ?? 'файл'}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-2)' }}>
                    {m.file_size ? fmtSize(m.file_size) : ''} · {fmtTime(m.created_at)}
                  </div>
                </div>
              </div>
            ))}
          </>
        )}

        {activeTab === 'voice' && (
          <>
            {loadingMedia && <div style={{ paddingTop: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}
            {!loadingMedia && !mediaMessages.length && <div style={{ paddingTop: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Нет голосовых</div>}
            {mediaMessages.map(m => (
              <VoiceItem key={String(m.id)} chatId={chat.id} m={m} />
            ))}
          </>
        )}

        {activeTab === 'stats' && (
          <>
            {loadingStats && <div style={{ paddingTop: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Загрузка…</div>}
            {!loadingStats && !stats.length && <div style={{ paddingTop: 16, textAlign: 'center', color: 'var(--text-2)', fontSize: 13 }}>Нет постов</div>}
            {stats.map(p => (
              <div key={String(p.id)} style={{ padding: '10px 0', borderBottom: '1px solid color-mix(in srgb, var(--border) 50%, transparent)' }}>
                <div style={{ fontSize: 13, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 4 }}>
                  {p.body ?? `[${p.kind}]`}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    👁 {p.read_count} / {p.member_count}
                  </span>
                  {p.unread_members.length > 0 && (
                    <button onClick={() => void remind(p.id)} disabled={reminding === String(p.id)}
                      style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 10, padding: '2px 8px',
                        fontSize: 11, cursor: 'pointer', color: 'var(--text-2)', opacity: reminding === String(p.id) ? .5 : 1 }}>
                      Напомнить ({p.unread_members.length})
                    </button>
                  )}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
