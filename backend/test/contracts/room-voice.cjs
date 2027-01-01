const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { advance } = require('./room-life.cjs');

module.exports = async ({
  ids,
  get,
  pair,
  connect,
  post,
  roomPath,
  ticket,
  sockets,
  events,
  open,
  disconnect,
  frames,
  snapshot,
  before,
}) => {
  const create = () => post('a', '', { mediaRef: 'tmdb:123', episode: null, control: 'all' }, 201);
  const created = await create();
  const path = roomPath(created);
  const room = created.id;
  const send = (u, type, attempt, fields = {}) =>
    sockets[u].send(JSON.stringify({ room, type, attempt, ...fields }));
  const frame = (type, attempt, peer, fields = {}) => ({
    room,
    type,
    ...(attempt && { attempt }),
    ...(peer && { user: ids[peer] }),
    ...fields,
  });
  const ready = (u, attempt) => {
    const mac = (algorithm, value) => createHmac(algorithm, 'ab'.repeat(32)).update(value);
    const username =
      Math.floor(Number(readFileSync('/fixture/clock')) / 1000) +
      21600 +
      ':' +
      mac('sha256', ids[u]).digest('hex').slice(0, 24);
    return frame('ready', attempt, u, {
      turn: {
        urls: ['udp', 'tcp'].map((t) => 'turn:relay.test:3478?transport=' + t),
        username,
        credential: mac('sha1', username).digest('base64'),
      },
    });
  };
  const join = async () => {
    const t = ticket(await post('a', path + '/invite', { userId: ids.b }, 200));
    await post('b', path + '/join', t, 200);
  };
  await frames(1, 0);
  send('b', 'join', 'friend');
  send('c', 'join', 'outside');
  send('a', 'join', 'a');
  await frames([ready('a', 'a')], [frame('denied', 'friend')], [frame('denied', 'outside')]);
  await join();
  await frames(2, 2);
  events.tab = [];
  await open('tab', 'a');
  const check = (a = [], b = [], tab = []) => frames(a, b, [], tab);
  const enter = async (attempt) => {
    send('b', 'join', attempt);
    await check(
      [frame('offerTo', 'a', 'b', attempt ? { peerAttempt: attempt } : {})],
      [ready('b', attempt), frame('wait', attempt, 'a', { peerAttempt: 'a' })],
    );
  };
  await enter('b');
  send('tab', 'join', 'other');
  send('a', 'join', 'repeat');
  await check([frame('denied', 'repeat')], [], [frame('denied', 'other')]);
  const signal = (u, type, attempt, to, peerAttempt, value = 'private') =>
    send(u, type, attempt, { user: ids.c, to: ids[to], peerAttempt, value });
  signal('tab', 'offer', 'a', 'b', 'b');
  send('tab', 'leave', 'a');
  signal('a', 'offer', 'a', 'a', 'a');
  signal('a', 'offer', 'a', 'c', 'c');
  signal('a', 'offer', 'a', 'b', null);
  signal('a', 'offer', 'a', 'b', 'b', 42);
  signal('a', 'ended', 'a', 'b', 'b');
  signal('a', 'offer', 'a', 'b', 'b', 'sdp');
  await check([], [frame('offer', 'b', 'a', { value: 'sdp' })]);
  signal('b', 'answer', 'b', 'a', 'a', 'response');
  signal('b', 'ice', 'b', 'a', 'a', 'candidate');
  send('b', 'leave', 'b');
  await check([
    frame('answer', 'a', 'b', { value: 'response' }),
    frame('ice', 'a', 'b', { value: 'candidate' }),
    frame('left', 'a', 'b'),
  ]);
  for (const invalid of ['', null, 42, '😀'.repeat(33)]) send('b', 'join', invalid);
  const fresh = '😀'.repeat(32);
  await enter(fresh);
  send('b', 'leave', 'b');
  signal('b', 'ice', 'b', 'a', 'a');
  signal('a', 'ice', 'a', 'b', 'b');
  signal('a', 'ice', 'a', 'b', fresh, 'new');
  await check([], [frame('ice', fresh, 'a', { value: 'new' })]);
  await disconnect('b');
  await check([frame('left', 'a', 'b')]);
  await open('b');
  advance(5000);
  await enter();
  signal('b', 'offer', undefined, 'a', undefined, 'legacy');
  await check([frame('offer', 'a', 'b', { value: 'legacy' })]);
  await post('b', path + '/leave');
  await check(['rooms', frame('left', 'a', 'b')], ['rooms', frame('ended')], ['rooms']);
  send('b', 'join', 'removed');
  await check([], [frame('denied', 'removed')]);
  await join();
  await check(2, 2, 2);
  assert.deepEqual(await snapshot(), before);
  events.viewer = [];
  await open('viewer', 'b');
  for (const action of ['remove', 'block']) {
    send('b', 'join', action);
    await frames(
      [frame('offerTo', 'a', 'b', { peerAttempt: action })],
      [ready('b', action), frame('wait', action, 'a', { peerAttempt: 'a' })],
      [],
      [],
      [],
    );
    await pair('a', 'b', action);
    signal('b', 'ice', action, 'a', 'a');
    signal('a', 'offer', 'a', 'b', action);
    send('viewer', 'join', 'stale');
    await frames(
      ['rooms', frame('left', 'a', 'b')],
      ['rooms', frame('ended', action)],
      [],
      ['rooms'],
      ['rooms', frame('denied', 'stale')],
    );
    await get('b', '/rooms' + path + '/chat', 404);
    await post('b', path + '/reconnect', {}, 404);
    if (action === 'block') await pair('a', 'b', 'unblock');
    await connect('a', 'b');
    await join();
    await frames(2, 2, 0, 2, 2);
  }
  await disconnect('viewer');
  delete events.viewer;
  await enter('final');
  advance(190000);
  signal('a', 'ice', 'a', 'b', 'final');
  await check([frame('ended', 'a'), 'rooms'], [frame('ended', 'final'), 'rooms'], ['rooms']);

  const expired = await create();
  roomPath(expired);
  await check(1, 0, 1);
  advance(380000);
  send('a', 'join', 'expired', { room: expired.id });
  await check(
    ['rooms', frame('denied', 'expired', undefined, { room: expired.id })],
    [],
    ['rooms'],
  );
};
