import { toChatItem, toMessage, ChatItem, Message, UserInfo } from './teamChatDto';

function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

console.log('teamChatDto tests');

function makeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chat_id: 'chat-1', kind: 'group', name: 'Test Chat', description: null, photo_path: null,
    settings: {}, audience: 'all', role: 'member', rights: {}, is_pinned: false,
    is_archived: false, is_muted: false, muted_until: null, marked_unread: false,
    last_read_id: 0, partner_id: null, member_count: 3, unread: 0, mentions: 0,
    last_id: 1234, last_kind: 'text', last_body: 'Hello', last_file_name: null,
    last_sender_id: 'user-1', last_at: '2026-01-01T12:00:00Z', others_read_id: 0,
    ...overrides,
  };
}

const userMap = new Map<string, UserInfo>([
  ['user-1', { display_name: 'Иван Иванов', photo_url: null, position: 'Менеджер' }],
  ['partner-1', { display_name: 'Мария Петрова', photo_url: 'https://photo.url', position: null }],
]);

const CHAT_ITEM_KEYS: (keyof ChatItem)[] = [
  'id', 'kind', 'display_name', 'description', 'photo_url', 'partner_id', 'role', 'rights',
  'settings', 'audience', 'is_pinned', 'is_archived', 'is_muted', 'muted_until', 'unread',
  'marked_unread', 'mentions', 'member_count', 'last_read_id', 'others_read_id', 'updated_at',
  'last_message',
];

test('toChatItem group: id not empty, display_name not empty', () => {
  const item = toChatItem(makeRow(), userMap);
  if (!item.id) throw new Error('id is empty');
  if (!item.display_name) throw new Error('display_name is empty');
});

test('toChatItem group: exact key set matches ChatItem', () => {
  const item = toChatItem(makeRow(), userMap);
  for (const k of CHAT_ITEM_KEYS) {
    if (!(k in item)) throw new Error(`missing key: ${k}`);
  }
  const extraKeys = Object.keys(item).filter(k => !CHAT_ITEM_KEYS.includes(k as keyof ChatItem));
  if (extraKeys.length) throw new Error(`extra keys: ${extraKeys.join(', ')}`);
});

test('toChatItem dm: display_name from partner', () => {
  const item = toChatItem(makeRow({ kind: 'dm', partner_id: 'partner-1', name: null }), userMap);
  if (item.display_name !== 'Мария Петрова') throw new Error(`expected Мария Петрова, got ${item.display_name}`);
  if (item.photo_url !== 'https://photo.url') throw new Error('expected partner photo_url');
});

test('toChatItem notes: display_name is «Заметки»', () => {
  const item = toChatItem(makeRow({ kind: 'notes', name: null }), userMap);
  if (item.display_name !== 'Заметки') throw new Error(`expected Заметки, got ${item.display_name}`);
});

test('toChatItem channel: display_name from name', () => {
  const item = toChatItem(makeRow({ kind: 'channel', name: 'Объявления' }), userMap);
  if (item.display_name !== 'Объявления') throw new Error(`expected Объявления, got ${item.display_name}`);
});

test('toChatItem group: empty name gives «Без названия»', () => {
  const item = toChatItem(makeRow({ kind: 'group', name: null }), userMap);
  if (item.display_name !== 'Без названия') throw new Error(`expected Без названия, got ${item.display_name}`);
});

test('toChatItem: marked_unread=true with unread=0 gives unread=1', () => {
  const item = toChatItem(makeRow({ marked_unread: true, unread: 0 }), userMap);
  if (item.unread !== 1) throw new Error(`expected unread=1, got ${item.unread}`);
});

test('toChatItem: marked_unread=true with unread>0 keeps original unread', () => {
  const item = toChatItem(makeRow({ marked_unread: true, unread: 5 }), userMap);
  if (item.unread !== 5) throw new Error(`expected unread=5, got ${item.unread}`);
});

test('toChatItem: last_id null gives null last_message', () => {
  const item = toChatItem(makeRow({ last_id: null }), userMap);
  if (item.last_message !== null) throw new Error('expected null last_message');
});

test('toChatItem: others_read_id null becomes 0', () => {
  const item = toChatItem(makeRow({ others_read_id: null }), userMap);
  if (item.others_read_id !== 0) throw new Error(`expected 0, got ${item.others_read_id}`);
});

test('toChatItem: last_message has id as number', () => {
  const item = toChatItem(makeRow({ last_id: '9007199254740991' }), userMap);
  if (typeof item.last_message?.id !== 'number') throw new Error('last_message.id should be number');
});

// ── toMessage tests ──────────────────────────────────────────────────────────

function makeMsgRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 42, chat_id: 'chat-1', sender_id: 'user-1', kind: 'text', body: 'Hello world',
    reply_to: null, fwd_chat_id: null, fwd_message_id: null, fwd_sender_name: null,
    file_path: null, file_name: null, file_size: null, file_mime: null,
    is_edited: false, is_deleted: false, is_pinned: false, is_silent: false,
    created_at: '2026-01-01T12:00:00Z', edited_at: null, client_key: null,
    duration_sec: null, mentions: null, comment_of: null, topic_id: null, comment_count: 0,
    ...overrides,
  };
}

const reactionsMap = new Map<number | string, Record<string, { count: number; mine: boolean; names: string[] }>>([
  [42, { '👍': { count: 2, mine: true, names: ['Иван', 'Мария'] } }],
]);

test('toMessage: id is a number', () => {
  const msg = toMessage(makeMsgRow(), userMap, reactionsMap, 'user-1');
  if (typeof msg.id !== 'number') throw new Error(`expected number id, got ${typeof msg.id}`);
  if (msg.id !== 42) throw new Error(`expected 42, got ${msg.id}`);
});

test('toMessage: reply_to is a number when set', () => {
  const msg = toMessage(makeMsgRow({ reply_to: '10' }), userMap, reactionsMap, 'user-1');
  if (typeof msg.reply_to !== 'number') throw new Error(`expected number reply_to`);
  if (msg.reply_to !== 10) throw new Error(`expected 10, got ${msg.reply_to}`);
});

test('toMessage: deleted message has null body, file_path, file_name', () => {
  const msg = toMessage(makeMsgRow({ is_deleted: true, body: 'secret', file_path: 'x', file_name: 'y' }), userMap, reactionsMap, 'user-1');
  if (msg.body !== null) throw new Error('body should be null for deleted');
  if (msg.file_path !== null) throw new Error('file_path should be null for deleted');
  if (msg.file_name !== null) throw new Error('file_name should be null for deleted');
});

test('toMessage: reactions map applied', () => {
  const msg = toMessage(makeMsgRow(), userMap, reactionsMap, 'user-1');
  if (!msg.reactions['👍']) throw new Error('missing reaction');
  if (msg.reactions['👍'].count !== 2) throw new Error('wrong count');
  if (!msg.reactions['👍'].mine) throw new Error('mine should be true');
  if (!Array.isArray(msg.reactions['👍'].names)) throw new Error('names should be array');
});

test('toMessage: no reactions gives empty object', () => {
  const msg = toMessage(makeMsgRow({ id: 99 }), userMap, reactionsMap, 'user-1');
  if (typeof msg.reactions !== 'object') throw new Error('reactions should be object');
  if (Object.keys(msg.reactions).length !== 0) throw new Error('reactions should be empty');
});

test('toMessage: sender_name and sender_position from userMap', () => {
  const msg = toMessage(makeMsgRow(), userMap, reactionsMap, 'user-1');
  if (msg.sender_name !== 'Иван Иванов') throw new Error(`expected Иван Иванов, got ${msg.sender_name}`);
  if (msg.sender_position !== 'Менеджер') throw new Error(`expected Менеджер, got ${msg.sender_position}`);
});

test('toMessage: mentions defaults to []', () => {
  const msg = toMessage(makeMsgRow({ mentions: null }), userMap, reactionsMap, 'user-1');
  if (!Array.isArray(msg.mentions)) throw new Error('mentions should be array');
  if (msg.mentions.length !== 0) throw new Error('mentions should be empty');
});

console.log('all tests passed');
