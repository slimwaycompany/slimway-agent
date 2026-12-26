import { applyPollAnonymity, canSendInTopic, isMainFeedMessage, canWriteMsg, canPinMsg } from './teamChatLogic';

function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

console.log('teamChatLogic tests');

test('anonymous poll returns empty voter arrays', () => {
  const counts = [
    { option_no: 0, count: 2, voters: ['alice', 'bob'] },
    { option_no: 1, count: 1, voters: ['carol'] },
  ];
  const result = applyPollAnonymity(counts, true);
  for (const c of result) {
    if (c.voters.length !== 0) throw new Error(`expected empty voters, got ${JSON.stringify(c.voters)}`);
  }
});

test('non-anonymous poll keeps voter names', () => {
  const counts = [{ option_no: 0, count: 1, voters: ['alice'] }];
  const result = applyPollAnonymity(counts, false);
  if (result[0].voters[0] !== 'alice') throw new Error('voter name was removed');
});

test('canSendInTopic: open topic allows any role', () => {
  for (const role of ['member', 'admin', 'owner']) {
    if (!canSendInTopic(role, false)) throw new Error(`role ${role} blocked in open topic`);
  }
});

test('canSendInTopic: closed topic blocks member', () => {
  if (canSendInTopic('member', true)) throw new Error('member allowed in closed topic');
});

test('canSendInTopic: closed topic allows admin/owner', () => {
  if (!canSendInTopic('admin', true)) throw new Error('admin blocked in closed topic');
  if (!canSendInTopic('owner', true)) throw new Error('owner blocked in closed topic');
});

test('isMainFeedMessage: null comment_of is main feed', () => {
  if (!isMainFeedMessage({ comment_of: null })) throw new Error('null comment_of should be main feed');
  if (!isMainFeedMessage({})) throw new Error('missing comment_of should be main feed');
});

test('isMainFeedMessage: set comment_of is NOT main feed', () => {
  if (isMainFeedMessage({ comment_of: '123' })) throw new Error('comment should not be in main feed');
  if (isMainFeedMessage({ comment_of: 456 })) throw new Error('comment should not be in main feed');
});

test('canWriteMsg: settings.write=admins blocks member', () => {
  if (canWriteMsg('member', { write: 'admins' })) throw new Error('member should be blocked when write=admins');
});

test('canWriteMsg: settings.write=admins allows admin and owner', () => {
  if (!canWriteMsg('admin', { write: 'admins' })) throw new Error('admin should be allowed');
  if (!canWriteMsg('owner', { write: 'admins' })) throw new Error('owner should be allowed');
});

test('canWriteMsg: no restriction allows all roles', () => {
  for (const r of ['member', 'admin', 'owner']) {
    if (!canWriteMsg(r, {})) throw new Error(`${r} should be allowed with no restriction`);
  }
});

test('canPinMsg: dm allows member', () => {
  if (!canPinMsg('member', 'dm', {})) throw new Error('dm member should be allowed to pin');
});

test('canPinMsg: group member blocked without settings.pin=all', () => {
  if (canPinMsg('member', 'group', {})) throw new Error('group member without pin=all should be blocked');
});

test('canPinMsg: group member allowed when settings.pin=all', () => {
  if (!canPinMsg('member', 'group', { pin: 'all' })) throw new Error('group member with pin=all should be allowed');
});

test('canPinMsg: group admin and owner always allowed', () => {
  if (!canPinMsg('admin', 'group', {})) throw new Error('group admin should be allowed');
  if (!canPinMsg('owner', 'channel', {})) throw new Error('channel owner should be allowed');
});

console.log('all tests passed');
