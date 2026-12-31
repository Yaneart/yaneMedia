const assert = require('node:assert/strict');
const { once } = require('node:events');
const { writeFileSync, renameSync } = require('node:fs');
const { WebSocket } = require('ws');
const web = require('/web.cjs');

module.exports = async function rooms({ db, call, devices, session, trace, base, origin }) {
  const http = global.fetch;
  const ids = await require('./friend-users.cjs')(db, devices, session);
  const mediaRef = 'work_bbbbbbbb-0000-4000-8000-000000000001';
  const get = (user, path, status = 200) =>
    call(user, status, () => web.apiRequest(path, { credentials: 'include' }), {
      code: status === 404 ? 'RESOURCE_NOT_FOUND' : undefined,
    });
  const post = (user, path, body = {}, status = 204, options = {}) =>
    call(user, status, () => web.postRoom(path, body), {
      code: { 404: 'RESOURCE_NOT_FOUND', 409: 'RESOURCE_CONFLICT' }[status],
      ...options,
    });
  const friend = (user, path, body = {}) =>
    call(user, 204, () =>
      web.apiRequest('/friends/' + path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-YaneMedia-CSRF': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const snapshot = async (phase) => {
    const { rows } = await db.query(
      'select requester_id,recipient_id,accepted_at is not null accepted,watchlist from friendships',
    );
    trace.push({ phase, rows });
    return rows;
  };
  await get('guest', '/rooms', 401);
  await friend('a', ids.b + '/request');
  await friend('b', ids.a + '/accept');
  await friend('a', 'watching', { visible: true });
  await post('a', '/watchlist/' + ids.b, { action: 'add', mediaRef }, 200);
  assert.deepEqual(await get('b', '/rooms/watchlist/' + ids.a), [mediaRef]);
  const before = await snapshot('friends');
  const sockets = {};
  const events = { a: [], b: [] };
  const next = (ws, event) => once(ws, event, { signal: AbortSignal.timeout(3000) });
  async function flush() {
    await Promise.all(
      Object.values(sockets).map((ws) => {
        ws.ping();
        return next(ws, 'pong');
      }),
    );
  }
  try {
    for (const user of ['a', 'b']) {
      const ws = (sockets[user] = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
        origin,
        headers: { Cookie: session + '=' + devices[user][session] },
      }));
      ws.on('message', (data) => {
        const raw = data.toString();
        const frame = raw.startsWith('{') ? JSON.parse(raw) : raw;
        if (frame.turn) {
          assert.deepEqual(
            frame.turn.urls,
            ['udp', 'tcp'].map((t) => 'turn:relay.test:3478?transport=' + t),
          );
          assert.match(frame.turn.username, /^\d+:[a-f0-9]{24}$/);
          assert.match(frame.turn.credential, /^[A-Za-z0-9+/]{27}=$/);
          frame.turn = true;
        }
        events[user].push(frame);
      });
      await next(ws, 'open');
    }
    const create = { mediaRef, episode: null, control: 'owner', title: 'Film' };
    await post('a', '', create, 403, { noCsrf: true });
    const room = await post('a', '', create, 201);
    const path = '/' + room.id;
    const state = (user, status) => get(user, '/rooms' + path, status);
    const list = (user) => get(user, '/rooms');
    await state('c', 404);
    await db.query('update users set banned_at=now() where id=$1', [ids.c]);
    await state('c', 401);
    await db.query('update users set banned_at=null where id=$1', [ids.c]);
    const link = await post('a', path + '/link', {}, 200);
    assert.deepEqual(await post('a', path + '/link', {}, 200), link);
    await post('a', path + '/revoke');
    await post('b', path + '/join', { invitationId: link.invitationId }, 404);
    sockets.a.send('watching:Film\n' + room.id);
    await flush();
    const [{ watchId }] = await get('b', '/friends/directory');
    assert(watchId);
    for (const decision of ['reject', 'approve']) {
      await post('b', '/requests', { userId: ids.a, watchId });
      const [request] = (await list('a')).requests;
      assert(request.existing);
      await post('a', '/requests/' + request.id + '/' + decision);
    }
    const [invite] = (await list('b')).invitations;
    await post('b', path + '/decline', { invitationId: invite.invitationId });
    const ticket = await post('a', path + '/invite', { userId: ids.b }, 200);
    await post('b', path + '/join', { invitationId: ticket.invitationId }, 200);
    await post('b', path + '/join', { invitationId: ticket.invitationId }, 404);
    assert.deepEqual((await state('b')).members, [ids.a, ids.b]);
    await post('b', path + '/end', {}, 403);
    await post('a', path + '/reconnect', {}, 200);
    await post('a', path + '/status', { generation: 0, status: 'ready' });
    await post('b', path + '/status', { generation: 0, status: 'ad' });
    await post('a', path + '/waiting', { version: 0, action: 'wait' });
    await post('a', path + '/control', { control: 'all' }, 200);
    const play = {
      action: 'play',
      version: 0,
      provider: 'direct',
      edition: 'test',
      durationSeconds: 90,
      positionSeconds: 5,
    };
    await post('b', path + '/playback', play, 200);
    await post('b', path + '/playback', play, 409);
    assert.deepEqual((await list('a')).rooms[0].waitingFor, [ids.b]);
    await post('b', path + '/chat', { text: ' hello ' });
    await post('a', path + '/reactions', { emoji: '🔥' });
    const [message] = await get('a', '/rooms' + path + '/chat');
    assert.equal(message.text, 'hello');
    assert.equal(message.mine, false);
    await flush();
    for (const frames of Object.values(events)) {
      assert(frames.includes('rooms'));
      assert.deepEqual(frames.slice(-2), ['chat:' + room.id, 'reaction:' + room.id + ':🔥']);
    }
    assert.deepEqual(await snapshot('active'), before);
    const signal = async (user, type, body = {}) => {
      sockets[user].send(JSON.stringify({ room: room.id, type, attempt: user, ...body }));
      await flush();
    };
    await signal('a', 'join');
    await signal('b', 'join');
    for (const [user, type] of [
      ['a', 'offer'],
      ['b', 'answer'],
      ['a', 'ice'],
    ]) {
      const peer = user === 'a' ? 'b' : 'a';
      const value = 'payload-' + type;
      await signal(user, type, { to: ids[peer], value, peerAttempt: peer });
      await flush();
      assert.deepEqual(events[peer].at(-1), {
        room: room.id,
        type,
        user: ids[user],
        value,
        attempt: peer,
      });
    }
    await post('b', path + '/leave');
    await signal('b', 'join');
    await post('a', path + '/end');
    await flush();
    const voice = (user) => events[user].filter((frame) => typeof frame === 'object');
    for (const user of ['a', 'b']) {
      assert.deepEqual(
        voice(user)
          .filter((f) => f.turn)
          .map((f) => f.type),
        ['ready'],
      );
      assert(voice(user).every((frame) => frame.attempt === user && frame.room === room.id));
    }
    assert.deepEqual(
      voice('a').map((f) => f.type),
      ['ready', 'offerTo', 'answer', 'left', 'ended'],
    );
    assert.deepEqual(
      voice('b').map((f) => f.type),
      ['ready', 'wait', 'offer', 'ice', 'ended', 'denied'],
    );
    assert.equal(voice('a')[1].peerAttempt, 'b');
    assert.equal(voice('b')[1].peerAttempt, 'a');
    await state('a', 404);
    await db.query("update sessions set expires_at=now()-interval '1 minute' where user_id=$1", [
      ids.c,
    ]);
    // SessionGuard deletes the expired row, unlike the denials checked by call().
    const expired = await http(base + '/rooms', {
      headers: { origin, Cookie: session + '=' + devices.c[session] },
    });
    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).error.code, 'AUTH_REQUIRED');
    trace.push({ device: 'c', method: 'GET', path: '/rooms', status: expired.status });
    assert.equal((await db.query('select from sessions where user_id=$1', [ids.c])).rowCount, 0);
    const nextRoom = await post('a', '', create, 201);
    const chat = '/' + nextRoom.id + '/chat';
    for (let i = 0; i < 5; i++) await post('a', chat, { text: 'test' });
    const response = await http(base + '/rooms' + chat, {
      method: 'POST',
      headers: {
        origin,
        Cookie: session + '=' + devices.a[session],
        'X-YaneMedia-CSRF': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: 'blocked' }),
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '10');
    assert.equal((await response.json()).error.code, 'RATE_LIMITED');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    trace.push({
      device: 'a',
      method: 'POST',
      path: '/rooms' + chat,
      status: response.status,
      retryAfter: response.headers.get('retry-after'),
    });
    assert.equal((await get('a', '/rooms' + chat)).length, 5);
    const advance = (ms) => {
      writeFileSync('/fixture/time', String(nextRoom.serverTime + ms));
      renameSync('/fixture/time', '/fixture/clock');
    };
    advance(10000);
    await post('a', chat, { text: 'again' });
    advance(179999);
    assert.equal((await list('a')).rooms.length, 1);
    advance(180000);
    for (const user of ['a', 'b'])
      assert.deepEqual(await list(user), { rooms: [], invitations: [] });
    assert.deepEqual(await snapshot('closed'), before);
    await flush();
    assert.equal(events.a.filter((frame) => frame === 'chat:' + nextRoom.id).length, 6);
    assert(!events.b.includes('chat:' + nextRoom.id));
    const routes = new Set(
      trace
        .filter((r) => r.path?.startsWith('/rooms') && r.status < 400)
        .map((r) => r.method + ' ' + r.path.replace(/[0-9a-f-]{36}/g, ':id')),
    );
    assert.equal(routes.size, 23);
    console.log(
      'Nest Public',
      routes.size,
      'room routes, WS frames',
      events.a.length,
      events.b.length,
      'chat Retry-After',
      response.headers.get('retry-after'),
    );
    writeFileSync('/output/rooms.json', JSON.stringify({ trace, events }, null, 2));
  } finally {
    for (const ws of Object.values(sockets)) ws.terminate();
  }
};
