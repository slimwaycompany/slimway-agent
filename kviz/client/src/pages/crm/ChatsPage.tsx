import { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePerm } from '../../lib/permContext';
import { useLive } from '../../lib/live';
import { toast } from '../../lib/toast';
import { compressImage } from '../../lib/compressImage';
import { Card } from '../../components/ui/Card';
import { PageFrame } from '../../components/ui/PageFrame';

// ── Types ──────────────────────────────────────────────────────────────────────

interface Chat {
  id: string;
  contact_name: string | null;
  phone: string;
  avatar_url: string | null;
  unread_count: number;
  last_message_preview: string | null;
  last_message_at: string | null;
  last_direction: 'in' | 'out' | null;
  client_id: string | null;
  lead_id: string | null;
  client?: { id: string; full_name: string; phone: string | null } | null;
  lead?: { id: string; stage_id: string | null; funnel_id: string | null; crm_funnel_stages?: { name: string } | null } | null;
}

interface Message {
  id: string;
  direction: 'in' | 'out';
  type: string;
  text: string | null;
  content_url: string | null;
  storage_path: string | null;
  mime_type: string | null;
  file_name: string | null;
  status: string | null;
  error_text: string | null;
  is_auto: boolean;
  author_name: string | null;
  author_user_id: string | null;
  sent_at: string;
  is_echo: boolean;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Сегодня';
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

function fmtListTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return fmtTime(iso);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

function clientName(chat: Chat): string {
  if (chat.client) return chat.client.full_name || chat.contact_name || chat.phone;
  return chat.contact_name || chat.phone;
}

function formatPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length === 11) return `+${d[0]} (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9)}`;
  return phone;
}

async function api(method: string, url: string, body?: unknown) {
  const opts: RequestInit = { method, credentials: 'include' };
  if (body instanceof FormData) {
    opts.body = body;
  } else if (body) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: d };
}

function mediaUrl(msg: Message): string {
  return `/kviz/api/chats/media/${msg.id}`;
}

// ── Message bubble ─────────────────────────────────────────────────────────────

function MessageBubble({ msg, onImageClick, onRetry }: { msg: Message; onImageClick: (url: string) => void; onRetry?: () => void }) {
  const isOut = msg.direction === 'out';
  const bubbleStyle: React.CSSProperties = {
    maxWidth: '72%',
    padding: '8px 12px',
    borderRadius: isOut ? '14px 14px 2px 14px' : '14px 14px 14px 2px',
    background: isOut ? 'var(--primary)' : 'var(--surface)',
    color: isOut ? 'var(--on-primary)' : 'var(--text)',
    border: isOut ? 'none' : '1px solid var(--border)',
    fontSize: 14,
    lineHeight: 1.5,
    wordBreak: 'break-word' as const,
    position: 'relative' as const,
  };

  function renderContent() {
    if (msg.type === 'image' && (msg.storage_path || msg.content_url)) {
      return (
        <div>
          <img
            src={mediaUrl(msg)}
            alt="фото"
            style={{ maxWidth: '100%', maxHeight: 300, borderRadius: 8, display: 'block', cursor: 'pointer' }}
            onClick={() => onImageClick(mediaUrl(msg))}
            onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }}
          />
          {msg.text && <div style={{ marginTop: 6 }}>{msg.text}</div>}
        </div>
      );
    }
    if (msg.type === 'video' && msg.content_url) {
      return (
        <video
          src={msg.content_url}
          controls
          style={{ maxWidth: '100%', maxHeight: 300, borderRadius: 8, display: 'block' }}
        />
      );
    }
    if (msg.type === 'audio' && (msg.storage_path || msg.content_url)) {
      return (
        <audio
          src={mediaUrl(msg)}
          controls
          style={{ width: '100%', minWidth: 240 }}
        />
      );
    }
    if (msg.type === 'document' && (msg.storage_path || msg.content_url)) {
      return (
        <a href={mediaUrl(msg)} target="_blank" rel="noopener noreferrer"
          style={{ color: isOut ? 'rgba(255,255,255,0.9)' : 'var(--primary)', textDecoration: 'underline', fontSize: 13 }}>
          {msg.file_name || 'Документ'}
        </a>
      );
    }
    if (msg.type === 'sticker' && (msg.storage_path || msg.content_url)) {
      return (
        <img src={mediaUrl(msg)} alt="стикер" style={{ maxWidth: 120, maxHeight: 120, display: 'block' }}
          onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
      );
    }
    return <span style={{ whiteSpace: 'pre-wrap' as const }}>{msg.text || ''}</span>;
  }

  const statusIcon = isOut ? (msg.status === 'read' ? '✓✓' : msg.status === 'delivered' ? '✓✓' : msg.status === 'sent' ? '✓' : msg.status === 'error' ? '✕' : '…') : null;

  return (
    <div style={{ display: 'flex', justifyContent: isOut ? 'flex-end' : 'flex-start', marginBottom: 4, padding: '0 12px' }}>
      <div style={bubbleStyle}>
        {!isOut && msg.is_echo && msg.author_name && (
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)', marginBottom: 4 }}>{msg.author_name}</div>
        )}
        {renderContent()}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 4, marginTop: 4 }}>
          {msg.is_auto && (
            <span style={{ fontSize: 10, opacity: 0.65 }}>авто</span>
          )}
          <span style={{ fontSize: 11, opacity: 0.65 }}>{fmtTime(msg.sent_at)}</span>
          {statusIcon && (
            <span style={{ fontSize: 11, opacity: 0.75, color: msg.status === 'error' ? 'var(--danger)' : (msg.status === 'read' ? 'var(--primary)' : 'inherit') }}>
              {statusIcon}
            </span>
          )}
        </div>
        {msg.status === 'error' && onRetry && (
          <button onClick={onRetry} style={{ display: 'block', marginTop: 4, fontSize: 11, color: 'var(--danger)', background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontFamily: 'inherit', textDecoration: 'underline' }}>Повторить</button>
        )}
        {msg.error_text && (
          <div style={{ fontSize: 11, color: 'var(--danger)', marginTop: 2, opacity: 0.8 }}>{msg.error_text}</div>
        )}
      </div>
    </div>
  );
}

// ── Chat list item ──────────────────────────────────────────────────────────────

function ChatListItem({ chat, active, onClick }: { chat: Chat; active: boolean; onClick: () => void }) {
  const name = clientName(chat);
  return (
    <button
      onClick={onClick}
      style={{
        width: '100%', background: active ? 'var(--primary-soft)' : 'none',
        border: 'none', borderBottom: '1px solid var(--border)', cursor: 'pointer',
        padding: '12px 14px', textAlign: 'left', fontFamily: 'inherit', display: 'flex', gap: 10, alignItems: 'flex-start',
      }}
    >
      <div style={{ width: 42, height: 42, borderRadius: '50%', flexShrink: 0, background: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 700, fontSize: 16 }}>
        {name.charAt(0).toUpperCase()}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4, marginBottom: 2 }}>
          <span style={{ fontWeight: 600, fontSize: 13, color: active ? 'var(--primary)' : 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
          <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{fmtListTime(chat.last_message_at)}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
            {chat.last_direction === 'out' ? '← ' : ''}{chat.last_message_preview || formatPhone(chat.phone)}
          </span>
          {chat.unread_count > 0 && (
            <span style={{ background: 'var(--primary)', color: '#fff', borderRadius: 10, fontSize: 11, fontWeight: 700, padding: '1px 6px', flexShrink: 0 }}>
              {chat.unread_count}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function ChatsPage() {
  const canView = usePerm('chats.main', 'view');
  const canEdit = usePerm('chats.main', 'edit');
  const [sp] = useSearchParams();

  const [chats, setChats]           = useState<Chat[]>([]);
  const [chatsBefore, setChatsBefore] = useState<string | null>(null);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsHasMore, setChatsHasMore] = useState(true);
  const [search, setSearch]         = useState('');
  const [filter, setFilter]         = useState<'all' | 'unread' | 'no_client'>('all');
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages]     = useState<Message[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [msgBefore, setMsgBefore]   = useState<string | null>(null);
  const [msgHasMore, setMsgHasMore] = useState(true);
  const [text, setText]             = useState('');
  const [sending, setSending]       = useState(false);
  const [lightbox, setLightbox]     = useState<string | null>(null);
  const [recording, setRecording]   = useState(false);
  const [mobileView, setMobileView] = useState<'list' | 'chat'>('list');

  const messagesEndRef  = useRef<HTMLDivElement>(null);
  const messagesTopRef  = useRef<HTMLDivElement>(null);
  const textareaRef     = useRef<HTMLTextAreaElement>(null);
  const fileInputRef    = useRef<HTMLInputElement>(null);
  const mediaRecRef     = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeChat      = chats.find(c => c.id === activeChatId) ?? null;

  // ── Load chats ────────────────────────────────────────────────────────────────

  const loadChats = useCallback(async (reset = false) => {
    if (chatsLoading) return;
    setChatsLoading(true);
    const before = reset ? null : chatsBefore;
    const params = new URLSearchParams({ limit: '50' });
    if (before) params.set('before', before);
    if (filter !== 'all') params.set('filter', filter);
    if (search.trim()) params.set('search', search.trim());
    const { ok, data } = await api('GET', `/kviz/api/chats?${params}`);
    setChatsLoading(false);
    if (!ok) return;
    const rows = data as Chat[];
    if (reset) {
      setChats(rows);
      setChatsBefore(rows.length ? rows[rows.length - 1].last_message_at : null);
    } else {
      setChats(prev => {
        const existing = new Set(prev.map(c => c.id));
        return [...prev, ...rows.filter(c => !existing.has(c.id))];
      });
      if (rows.length) setChatsBefore(rows[rows.length - 1].last_message_at);
    }
    setChatsHasMore(rows.length === 50);
  }, [search, filter, chatsBefore, chatsLoading]);

  // initial load + re-load on filter/search change
  useEffect(() => {
    setChats([]); setChatsBefore(null); setChatsHasMore(true);
    loadChats(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, filter]);

  // Live updates — merge without clearing to avoid list flash
  useLive(['chats'], () => {
    loadChats(true);
    const cid = activeChatIdRef.current;
    if (cid) loadNewMessages(cid);
  });

  // Open chat from URL param (?phone= or ?chat=)
  useEffect(() => {
    const phone = sp.get('phone');
    const chatId = sp.get('chat');
    if (chatId) { openChat(chatId); return; }
    if (phone) {
      api('GET', `/kviz/api/chats/by-phone?phone=${encodeURIComponent(phone)}`).then(({ ok, data }) => {
        if (ok && (data as { chat?: Chat }).chat) {
          openChat(((data as { chat: Chat }).chat).id);
        }
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Load messages ─────────────────────────────────────────────────────────────

  const loadMessages = useCallback(async (chatId: string, reset = false) => {
    setMessagesLoading(true);
    const before = reset ? null : msgBefore;
    const params = new URLSearchParams({ limit: '50' });
    if (before) params.set('before', before);
    const { ok, data } = await api('GET', `/kviz/api/chats/${chatId}/messages?${params}`);
    setMessagesLoading(false);
    if (!ok) return;
    const rows = (data as Message[]).reverse(); // server returns newest first; display oldest first
    if (reset) {
      setMessages(rows);
      setMsgBefore(rows.length ? rows[0].sent_at : null);
    } else {
      setMessages(prev => {
        const existing = new Set(prev.map(m => m.id));
        return [...rows.filter(m => !existing.has(m.id)), ...prev];
      });
      if (rows.length) setMsgBefore(rows[0].sent_at);
    }
    setMsgHasMore(rows.length === 50);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgBefore]);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length]);

  // ── Open chat ─────────────────────────────────────────────────────────────────

  function openChat(id: string) {
    setActiveChatId(id);
    setMessages([]); setMsgBefore(null); setMsgHasMore(true);
    setMobileView('chat');
    loadMessages(id, true);
    // Mark as read
    api('POST', `/kviz/api/chats/${id}/read`).then(() => {
      setChats(prev => prev.map(c => c.id === id ? { ...c, unread_count: 0 } : c));
    });
  }

  // ── Load new messages (after last) ───────────────────────────────────────────

  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  async function loadNewMessages(chatId: string) {
    const msgs = messagesRef.current;
    if (!msgs.length) { loadMessages(chatId, true); return; }
    const lastSentAt = msgs[msgs.length - 1].sent_at;
    const { ok, data } = await api('GET', `/kviz/api/chats/${chatId}/messages?after=${encodeURIComponent(lastSentAt)}`);
    if (!ok) return;
    const rows = data as Message[];
    if (!rows.length) return;
    setMessages(prev => {
      const existing = new Set(prev.map(m => m.id));
      return [...prev, ...rows.filter(m => !existing.has(m.id))];
    });
    api('POST', `/kviz/api/chats/${chatId}/read`).then(() => {
      setChats(prev => prev.map(c => c.id === chatId ? { ...c, unread_count: 0 } : c));
    });
  }

  // ── Send text message ─────────────────────────────────────────────────────────

  async function sendText(overrideText?: string) {
    const t = overrideText ?? text.trim();
    if (!activeChatId || !t || sending) return;
    setSending(true);
    const { ok, data } = await api('POST', '/kviz/api/chats/send', { chat_id: activeChatId, text: t });
    setSending(false);
    if (!ok) { toast.error((data as { error?: string }).error || 'Ошибка отправки'); return; }
    if (!overrideText) setText('');
    loadMessages(activeChatId, true);
  }

  // ── Send file (photo) ─────────────────────────────────────────────────────────

  async function sendFile(file: File) {
    if (!activeChatId) return;
    const compressed = await compressImage(file, 'photo');
    const fd = new FormData();
    fd.append('file', compressed);
    fd.append('chat_id', activeChatId);
    setSending(true);
    const { ok, data } = await api('POST', '/kviz/api/chats/send-media', fd);
    setSending(false);
    if (!ok) { toast.error((data as { error?: string }).error || 'Ошибка отправки файла'); return; }
    loadMessages(activeChatId, true);
  }

  // ── Voice recording ───────────────────────────────────────────────────────────

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm' });
      recordChunksRef.current = [];
      mr.ondataavailable = e => { if (e.data.size > 0) recordChunksRef.current.push(e.data); };
      mr.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(recordChunksRef.current, { type: mr.mimeType });
        const file = new File([blob], 'voice.webm', { type: mr.mimeType });
        await sendFile(file);
      };
      mr.start();
      mediaRecRef.current = mr;
      setRecording(true);
      // Auto-stop after 5 minutes
      recordTimerRef.current = setTimeout(() => stopRecording(), 5 * 60 * 1000);
    } catch {
      toast.error('Нет доступа к микрофону');
    }
  }

  function stopRecording() {
    if (recordTimerRef.current) { clearTimeout(recordTimerRef.current); recordTimerRef.current = null; }
    if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
      mediaRecRef.current.stop();
    }
    setRecording(false);
  }

  // ── Keyboard handler ──────────────────────────────────────────────────────────

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
  }

  if (!canView) return (
    <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-2)' }}>Нет доступа к чатам</div>
  );

  // ── Render ────────────────────────────────────────────────────────────────────

  const isDesktop = typeof window !== 'undefined' && window.innerWidth > 640;

  return (
    <PageFrame tone="open" style={{ height: '100dvh' as React.CSSProperties['height'], overflow: 'hidden', fontFamily: 'var(--font)' }}>
      <div style={{ display: 'flex', flex: 1, padding: '10px 12px 12px', gap: 10, minHeight: 0, alignItems: 'stretch', boxSizing: 'border-box', height: '100%' }}>

        {/* Left: chat list */}
        {(isDesktop || mobileView === 'list') && (
          <Card style={{
            width: isDesktop ? 320 : undefined,
            flex: isDesktop ? undefined : 1,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            padding: 0,
            overflow: 'hidden',
          }}>
            <div style={{ padding: '12px 16px 10px', fontWeight: 800, fontSize: 20, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
              Чаты
            </div>
            {/* Search */}
            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Поиск по имени или номеру"
                style={{ width: '100%', padding: '8px 12px', border: '1.5px solid var(--input-border)', borderRadius: 8, fontSize: 14, fontFamily: 'inherit', background: 'var(--input-bg)', color: 'var(--text)', boxSizing: 'border-box' }}
              />
            </div>
            {/* Filter tabs */}
            <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', padding: '0 12px', gap: 4, flexShrink: 0 }}>
              {(['all', 'unread', 'no_client'] as const).map(f => (
                <button key={f} onClick={() => setFilter(f)}
                  style={{ padding: '8px 10px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, fontFamily: 'inherit', color: filter === f ? 'var(--primary)' : 'var(--text-2)', borderBottom: filter === f ? '2px solid var(--primary)' : '2px solid transparent' }}>
                  {f === 'all' ? 'Все' : f === 'unread' ? 'Непрочитанные' : 'Без клиента'}
                </button>
              ))}
            </div>
            {/* Chat list */}
            <div style={{ flex: 1, overflowY: 'auto' }}>
              {chats.map(chat => (
                <ChatListItem key={chat.id} chat={chat} active={chat.id === activeChatId} onClick={() => openChat(chat.id)} />
              ))}
              {chatsHasMore && !chatsLoading && (
                <button onClick={() => loadChats()} style={{ width: '100%', padding: '10px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, color: 'var(--primary)', fontFamily: 'inherit' }}>
                  Загрузить ещё
                </button>
              )}
              {chatsLoading && <div style={{ padding: '12px', textAlign: 'center', fontSize: 13, color: 'var(--text-3)' }}>Загрузка…</div>}
              {!chatsLoading && chats.length === 0 && (
                <div style={{ padding: '24px', textAlign: 'center', fontSize: 13, color: 'var(--text-3)' }}>Чатов нет</div>
              )}
            </div>
          </Card>
        )}

        {/* Right: messages */}
        {(isDesktop || mobileView === 'chat') && (
          <Card style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden', minWidth: 0 }}>
            {activeChatId && activeChat ? (
              <>
                {/* Chat header */}
                <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                  {!isDesktop && (
                    <button onClick={() => setMobileView('list')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)', fontWeight: 600, fontSize: 14, fontFamily: 'inherit', padding: '0 8px 0 0' }}>← Назад</button>
                  )}
                  <div style={{ width: 36, height: 36, borderRadius: '50%', background: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 700, fontSize: 15, flexShrink: 0 }}>
                    {clientName(activeChat).charAt(0).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{clientName(activeChat)}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{formatPhone(activeChat.phone)}</div>
                  </div>
                </div>

                {/* Messages */}
                <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }}>
                  {msgHasMore && !messagesLoading && (
                    <button onClick={() => loadMessages(activeChatId)} style={{ display: 'block', margin: '8px auto', padding: '6px 16px', border: 'none', background: 'var(--surface)', borderRadius: 8, cursor: 'pointer', fontSize: 12, color: 'var(--primary)', fontFamily: 'inherit' }}>
                      Загрузить ещё
                    </button>
                  )}
                  {messagesLoading && <div style={{ padding: '12px', textAlign: 'center', fontSize: 12, color: 'var(--text-3)' }}>Загрузка…</div>}
                  <div ref={messagesTopRef} />
                  {messages.reduce((acc: React.ReactNode[], msg, i) => {
                    const prev = messages[i - 1];
                    const showDate = !prev || fmtDate(msg.sent_at) !== fmtDate(prev.sent_at);
                    if (showDate) {
                      acc.push(
                        <div key={`d-${msg.id}`} style={{ textAlign: 'center', margin: '12px 0', fontSize: 12, color: 'var(--text-3)' }}>
                          {fmtDate(msg.sent_at)}
                        </div>
                      );
                    }
                    const canRetry = msg.direction === 'out' && msg.status === 'error' && msg.type === 'text' && !!msg.text;
                    acc.push(<MessageBubble key={msg.id} msg={msg} onImageClick={setLightbox} onRetry={canRetry ? () => sendText(msg.text!) : undefined} />);
                    return acc;
                  }, [])}
                  <div ref={messagesEndRef} />
                </div>

                {/* Input */}
                {canEdit && (
                  <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'flex-end', flexShrink: 0 }}>
                    <input ref={fileInputRef} type="file" accept="image/*,video/*" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) sendFile(f); e.target.value = ''; }} />
                    <button onClick={() => fileInputRef.current?.click()} title="Прикрепить фото"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', padding: '6px', borderRadius: 8, flexShrink: 0, fontSize: 20 }}>
                      📎
                    </button>
                    <textarea
                      ref={textareaRef}
                      value={text}
                      onChange={e => setText(e.target.value)}
                      onKeyDown={onKeyDown}
                      rows={1}
                      placeholder="Сообщение…"
                      style={{ flex: 1, resize: 'none', padding: '9px 12px', border: '1.5px solid var(--input-border)', borderRadius: 10, fontSize: 14, fontFamily: 'inherit', background: 'var(--input-bg)', color: 'var(--text)', overflowY: 'auto', maxHeight: 120, lineHeight: 1.4 }}
                    />
                    {text.trim() ? (
                      <button onClick={() => sendText()} disabled={sending}
                        style={{ padding: '8px 16px', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
                        {sending ? '…' : '→'}
                      </button>
                    ) : (
                      <button
                        onMouseDown={startRecording}
                        onMouseUp={stopRecording}
                        onTouchStart={startRecording}
                        onTouchEnd={stopRecording}
                        title={recording ? 'Отпустите для отправки' : 'Удерживайте для записи голоса'}
                        style={{ padding: '8px 10px', background: recording ? 'var(--danger)' : 'var(--surface-2)', color: recording ? '#fff' : 'var(--text-2)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 20, cursor: 'pointer', flexShrink: 0 }}>
                        🎤
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 14 }}>
                Выберите чат слева
              </div>
            )}
          </Card>
        )}
      </div>

      {/* Lightbox */}
      {lightbox && (
        <div onClick={() => setLightbox(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={lightbox} alt="фото" style={{ maxWidth: '90vw', maxHeight: '90vh', borderRadius: 8 }} onClick={e => e.stopPropagation()} />
          <button onClick={() => setLightbox(null)} style={{ position: 'absolute', top: 20, right: 20, background: 'none', border: 'none', color: '#fff', fontSize: 28, cursor: 'pointer' }}>✕</button>
        </div>
      )}
    </PageFrame>
  );
}
