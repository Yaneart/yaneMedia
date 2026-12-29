const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');

module.exports = async function community({
  mode,
  db,
  call,
  devices,
  session,
  trace,
  base,
  origin,
  messages,
}) {
  const ids = {};
  for (const [i, name] of ['sender', 'target', 'admin'].entries()) {
    const token = generateToken();
    devices[name] = { [session]: token };
    ids[name] = '10000000-0000-4000-8000-00000000000' + (i + 1);
    await db.query(
      `insert into users(id,handle,display_name,role,email,email_verified_at,favorites_public,ratings_public)
       values($1,$2,$2,$3,$4,now(),false,false)`,
      [ids[name], 'user_' + name, name === 'admin' ? 'admin' : 'user', name + '@example.org'],
    );
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), ids[name]],
    );
  }
  const pairs = async () => (await db.query('select * from friendships')).rows;
  const reports = () => web.getAdminReports('open', null);
  const profile = await call('guest', 200, () => web.getPublicProfile('USER_TARGET'));
  assert.equal(trace.at(-1).location, '/api/v1/profiles/user_target');
  assert.deepEqual(profile, {
    handle: 'user_target',
    displayName: 'user_target',
    isAdmin: false,
    avatarUrl: null,
    bio: '',
    joinedAt: profile.joinedAt,
    visibility: { favorites: false, ratings: false },
    counts: { reviews: 0, comments: 0, favorites: null, ratings: null },
  });
  for (const handle of ['user_target', 'user_absent'])
    await call('guest', 404, () => web.getPublicFavorites(handle, null, 20), {
      code: 'PROFILE_NOT_FOUND',
    });
  assert.deepEqual(trace.at(-1).body, trace.at(-2).body);
  await call('guest', 401, reports);
  await call('sender', 403, reports);
  assert.deepEqual(await call('admin', 200, reports), { items: [], nextCursor: null });

  const list = () => web.apiRequest('/rooms/watchlist/' + ids.target, { credentials: 'include' });
  if (mode === 'home') await call('guest', 404, list, { code: 'RESOURCE_NOT_FOUND' });
  else await call('guest', 401, list);

  // useFriendAction and useFriendInbox call apiRequest directly inside React hooks.
  const request = () =>
    web.apiRequest('/friends/' + ids.target + '/request', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-YaneMedia-CSRF': '1' },
    });
  const inbox = () => web.apiRequest('/friends/inbox', { credentials: 'include' });
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
    origin,
    headers: { Cookie: session + '=' + devices.target[session] },
  });
  const next = (event) => once(socket, event, { signal: AbortSignal.timeout(3000) });
  const frames = [];
  socket.on('message', (data) => frames.push(data.toString()));
  try {
    await next('open');
    socket.send('focused');
    socket.ping();
    await next('pong');
    await call('sender', 403, () => web.setAdminAccountBan(ids.target, true, 'fixture'));
    await call('sender', 403, request, { noCsrf: true });
    await call('sender', 403, request, { cross: true });
    assert.deepEqual(await pairs(), []);
    assert.deepEqual(frames, []);
    assert.deepEqual(messages, []);
    trace.at(-1).events = [];
    trace.at(-1).pairs = [];

    await call('sender', 204, request);
    while (frames.length < 2) await next('message');
    assert.equal(frames[0], 'refresh');
    assert(frames[1].startsWith('notice:'));
    const notice = JSON.parse(frames[1].slice(7));
    assert.match(notice.id, /^[0-9a-f-]{36}$/);
    const tag = notice.id;
    socket.send('received:' + tag);
    notice.id = 'notice';
    assert.deepEqual(notice, {
      id: 'notice',
      title: 'Заявка в друзья',
      path: '/#notifications',
      sender: {
        userId: ids.sender,
        handle: 'user_sender',
        displayName: 'user_sender',
        avatarUrl: null,
      },
    });
    const sent = trace.at(-1);
    const saved = await pairs();
    assert.equal(saved.length, 1);
    const { notification_id, requested_at, ...pair } = saved[0];
    assert.deepEqual(pair, {
      requester_id: ids.sender,
      recipient_id: ids.target,
      accepted_at: null,
      notification_read: false,
      watchlist: [],
    });
    trace.at(-1).pairs = [pair];
    // Retry as if the first response was lost.
    await call('sender', 409, request, { code: 'RESOURCE_CONFLICT' });
    assert.deepEqual(await pairs(), saved);
    assert.deepEqual((await call('sender', 200, inbox)).items, []);
    const result = await call('target', 200, inbox);
    assert.deepEqual(result.items, [
      {
        id: notification_id,
        userId: ids.sender,
        handle: 'user_sender',
        displayName: 'user_sender',
        read: false,
        acceptedAt: null,
        requestedAt: requested_at.toISOString(),
      },
    ]);
    Object.assign(trace.at(-1).body.data.items[0], { id: 'friendship', requestedAt: 'date' });
    const closed = next('close');
    await call('target', 200, web.logout);
    const [code] = await closed;
    assert.equal(code, 4001);
    assert.equal(frames.length, 2);
    const events = messages.filter((m) => m.kind);
    assert.deepEqual(events, [{ user: ids.target, actor: ids.sender, kind: 'request' }]);
    assert.deepEqual(
      messages.filter((m) => m.tag),
      [{ user: ids.target, tag, received: true }],
    );
    sent.events = ['focused', ...events, 'refresh', notice, 'received:notice', { received: true }];
    trace.at(-1).changes = ['session cleared'];
    trace.at(-1).events = [{ code }];
    return trace;
  } finally {
    socket.terminate();
  }
};
