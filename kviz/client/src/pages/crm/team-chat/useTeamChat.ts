import { useState, useEffect, useRef, useCallback, useContext } from 'react';
import { PermContext } from '../../../lib/permContext';
import { getCurrentUser } from '../../../lib/currentUser';
import { toast } from '../../../lib/toast';
import { apiFetch, ChatItem, Message, MemberRole, Topic } from './helpers';

interface Opts { open: boolean; page?: boolean; initialPartnerId?: string | null; }

export function useTeamChat({ open, page, initialPartnerId }: Opts) {
  const { userId: ctxUserId } = useContext(PermContext);
  const userId = ctxUserId || getCurrentUser();

  const [chats, setChats] = useState<ChatItem[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [sqlMissing, setSqlMissing] = useState(false);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'all' | 'dm' | 'group' | 'channel'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [inputText, setInputText] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editMsg, setEditMsg] = useState<Message | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [typingText, setTypingText] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingVoice, setPendingVoice] = useState<Blob | null>(null);
  const [pendingVoiceUrl, setPendingVoiceUrl] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [mobileView, setMobileView] = useState<'list' | 'chat'>('list');
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selectedTopic, setSelectedTopicState] = useState<string | null>(null);
  const selectedTopicRef = useRef<string | null>(null);

  function setSelectedTopic(id: string | null) {
    selectedTopicRef.current = id;
    setSelectedTopicState(id);
  }

  const typingSignalRef = useRef<ReturnType<typeof setTimeout>>();
  const typingDisplayRef = useRef<ReturnType<typeof setTimeout>>();
  const msgsEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedChat = chats.find(c => c.id === selectedId) ?? null;
  const myRole: MemberRole = selectedChat?.role ?? 'member';
  const canSend = myRole === 'owner' || myRole === 'admin' || selectedChat?.kind !== 'channel';
  const isPhone = typeof window !== 'undefined' && window.innerWidth <= 640;

  const loadChats = useCallback(async () => {
    setLoadingChats(true);
    const { ok, data } = await apiFetch('/kviz/api/team-chat/chats');
    setLoadingChats(false);
    if (!ok) { if ((data as { sql?: boolean }).sql === false) setSqlMissing(true); return; }
    const chatList = (data.chats as ChatItem[]) ?? [];
    setChats(chatList);
    // Auto-create notes chat if user doesn't have one yet
    if (!chatList.some(c => c.kind === 'notes')) {
      apiFetch('/kviz/api/team-chat/chats', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'notes' }),
      }).then(({ ok: noteOk, data: nd }) => {
        if (noteOk && (nd as Record<string, unknown>).chat) setChats(cs => [
          (nd as Record<string, unknown>).chat as ChatItem,
          ...cs.filter(c => c.kind !== 'notes'),
        ]);
      }).catch(() => {});
    }
  }, []);

  useEffect(() => { if (open || page) loadChats(); }, [open, page, loadChats]);

  // Auto-select last updated chat on first load
  useEffect(() => {
    if (!selectedId && chats.length) {
      const sorted = [...chats].sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0) || (b.updated_at > a.updated_at ? 1 : -1));
      setSelectedId(sorted[0].id);
    }
  }, [chats, selectedId]);

  async function createDm(pid: string) {
    const { ok, data } = await apiFetch('/kviz/api/team-chat/chats', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'dm', member_ids: [pid] }),
    });
    if (ok && data.chat) {
      const chat = data.chat as ChatItem;
      setChats(cs => cs.find(c => c.id === chat.id) ? cs : [chat, ...cs]);
      setSelectedId(chat.id);
      if (isPhone) setMobileView('chat');
    }
  }

  useEffect(() => {
    if (!open || !initialPartnerId || loadingChats) return;
    void createDm(initialPartnerId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialPartnerId, loadingChats]);

  useEffect(() => {
    if (!page) return;
    function onMsg(e: MessageEvent) {
      if (e.data?.type === 'sw-chat-open' && e.data.partner_id) void createDm(e.data.partner_id as string);
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  const loadTopics = useCallback(async (chatId: string) => {
    const { ok, data } = await apiFetch(`/kviz/api/team-chat/chats/${chatId}/topics`);
    if (ok) setTopics((data.topics as Topic[]) ?? []);
    else setTopics([]);
  }, []);

  const loadMessages = useCallback(async (chatId: string, before?: string) => {
    setLoadingMsgs(true);
    const params: string[] = [];
    if (before) params.push(`before=${encodeURIComponent(before)}`);
    const topicId = selectedTopicRef.current;
    if (topicId) params.push(`topic_id=${encodeURIComponent(topicId)}`);
    const url = `/kviz/api/team-chat/chats/${chatId}/messages` + (params.length ? '?' + params.join('&') : '');
    const { ok, data } = await apiFetch(url);
    setLoadingMsgs(false);
    if (!ok) return;
    const msgs = (data.messages as Message[]) ?? [];
    if (before) setMessages(prev => [...msgs, ...prev]);
    else {
      setMessages(msgs);
      setHasMore(msgs.length >= 50);
      setTimeout(() => msgsEndRef.current?.scrollIntoView({ behavior: 'instant' as ScrollBehavior }), 50);
    }
    setHasMore(msgs.length >= 50);
  }, []);

  useEffect(() => {
    if (selectedId) {
      setMessages([]); setReplyTo(null); setEditMsg(null);
      setTopics([]); setSelectedTopic(null);
      loadMessages(selectedId); markRead(selectedId);
      void loadTopics(selectedId);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, loadMessages, loadTopics]);

  async function markRead(chatId: string) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/read`, { method: 'POST' });
    setChats(cs => cs.map(c => c.id === chatId ? { ...c, unread: 0 } : c));
  }

  useEffect(() => {
    if (!open && !page) return;
    function onMsg(e: MessageEvent) {
      if (!e.data || e.data.type !== 'live' || e.data.topic !== 'team-chat') return;
      const action = e.data.action as string | undefined;
      const chatId = e.data.id as string | undefined;
      const data = e.data.data as Record<string, unknown> | undefined;
      if (action === 'typing') {
        if (chatId === selectedId) {
          const name = (data?.name as string) || '';
          setTypingText(name ? name + ' печатает…' : 'печатает…');
          clearTimeout(typingDisplayRef.current);
          typingDisplayRef.current = setTimeout(() => setTypingText(''), 5000);
        }
      } else if (action === 'message' && data) {
        if (chatId === selectedId && data.id) {
          setMessages(prev => prev.find(m => String(m.id) === String(data.id)) ? prev : [...prev, data as unknown as Message]);
          setTimeout(() => msgsEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
          markRead(chatId);
        }
        loadChats();
      } else if (action === 'edit' && data && chatId === selectedId) {
        setMessages(prev => prev.map(m => String(m.id) === String(data.id) ? { ...m, ...(data as Partial<Message>) } : m));
      } else if (action === 'delete' && data && chatId === selectedId) {
        setMessages(prev => prev.map(m => String(m.id) === String(data.id) ? { ...m, is_deleted: true, body: null } : m));
      } else {
        loadChats();
        if (selectedId) loadMessages(selectedId);
      }
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [open, page, selectedId, loadChats, loadMessages]);

  function onInputChange(val: string) {
    setInputText(val);
    if (!selectedId || editMsg) return;
    clearTimeout(typingSignalRef.current);
    typingSignalRef.current = setTimeout(() => {
      apiFetch(`/kviz/api/team-chat/chats/${selectedId}/typing`, { method: 'POST' }).catch(() => {});
    }, 400);
  }

  // Reload messages when topic filter changes
  useEffect(() => {
    if (selectedId) { setMessages([]); loadMessages(selectedId); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTopic]);

  async function sendMessage(opts?: { isSilent?: boolean }) {
    if (!selectedId || sending) return;
    const text = inputText.trim();
    if (editMsg) {
      if (!text) return;
      setSending(true);
      await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${editMsg.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: text }),
      });
      setSending(false); setEditMsg(null); setInputText('');
      loadMessages(selectedId); return;
    }
    if (!text && !pendingVoice) return;
    setSending(true);
    if (pendingVoice) {
      await uploadAndSend(selectedId, pendingVoice, 'voice.webm', pendingVoice.type || 'audio/webm');
      if (pendingVoiceUrl) URL.revokeObjectURL(pendingVoiceUrl);
      setPendingVoice(null); setPendingVoiceUrl(null);
    }
    if (text) {
      await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          body: text, kind: 'text', reply_to: replyTo?.id ?? undefined,
          topic_id: selectedTopicRef.current ?? undefined,
          is_silent: opts?.isSilent ? true : undefined,
        }),
      });
    }
    setSending(false); setInputText(''); setReplyTo(null);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    loadMessages(selectedId); markRead(selectedId);
  }

  async function uploadAndSend(chatId: string, file: Blob | File, name: string, mime: string) {
    const fd = new FormData();
    fd.append('file', new File([file], name, { type: mime }), name);
    fd.append('chatId', chatId);
    const r = await fetch('/kviz/api/team-chat/upload', { method: 'POST', credentials: 'include', body: fd });
    if (!r.ok) { toast.error('Не удалось загрузить файл'); return; }
    const up = await r.json() as { path: string; kind: string; file_name: string; file_size: number; file_mime: string };
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: up.kind, file_path: up.path, file_name: up.file_name, file_size: up.file_size, file_mime: up.file_mime }),
    });
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length || !selectedId) return;
    setSending(true);
    for (const f of Array.from(files)) await uploadAndSend(selectedId, f, f.name, f.type || 'application/octet-stream');
    setSending(false); loadMessages(selectedId); markRead(selectedId);
  }

  async function deleteMessage(id: string, forAll: boolean) {
    if (!selectedId) return;
    if (forAll) await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${id}`, { method: 'DELETE' });
    else await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${id}/hide`, { method: 'POST' });
    loadMessages(selectedId);
  }

  async function pinMessage(msg: Message) {
    if (!selectedId) return;
    await apiFetch(`/kviz/api/team-chat/chats/${selectedId}/messages/${msg.id}/pin`, { method: 'POST' });
    loadMessages(selectedId);
  }

  async function reactToMessage(chatId: string, msgId: string, emoji: string) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/messages/${msgId}/reactions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji }),
    });
    loadMessages(chatId);
  }

  async function pinChat(chat: ChatItem) {
    await apiFetch(`/kviz/api/team-chat/chats/${chat.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_pinned: !chat.is_pinned }),
    });
    loadChats();
  }

  async function leaveChat(chatId: string) {
    await apiFetch(`/kviz/api/team-chat/chats/${chatId}/members/${userId}`, { method: 'DELETE' });
    setSelectedId(null); setMobileView('list'); loadChats();
  }

  function onScrollMessages(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (el.scrollTop < 80 && hasMore && !loadingMsgs && selectedId && messages.length) {
      loadMessages(selectedId, messages[0].created_at);
    }
  }

  return {
    userId, chats, setChats, loadingChats, sqlMissing,
    search, setSearch, tab, setTab,
    selectedId, setSelectedId, selectedChat, myRole, canSend,
    messages, setMessages, loadingMsgs, hasMore,
    inputText, setInputText, onInputChange, replyTo, setReplyTo, editMsg, setEditMsg,
    lightboxUrl, setLightboxUrl, typingText,
    sending, pendingVoice, pendingVoiceUrl, setPendingVoice, setPendingVoiceUrl,
    showInfo, setShowInfo, mobileView, setMobileView, isPhone,
    msgsEndRef, textareaRef, fileInputRef,
    topics, selectedTopic, setSelectedTopic, loadTopics,
    loadChats, loadMessages, markRead, sendMessage, uploadAndSend, handleFiles,
    deleteMessage, pinMessage, reactToMessage, pinChat, leaveChat, onScrollMessages,
  };
}
