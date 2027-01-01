const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const web = require('/web.cjs');
const { generateToken, hashToken } = require('../../src/auth/token');

module.exports = async function friends({
  heartbeat,
  db,
  call,
  devices,
  session,
  trace,
  http,
  base,
  proxy,
  origin,
  pilot,
  messages,
}) {
  const ids = await require('./friend-users.cjs')(db, devices, session);
  const list = (name) => '/rooms/watchlist/' + ids[name];
  const friend = (name, action) => '/friends/' + ids[name] + '/' + action;
  // Only the first work is published in catalog-fixture.cjs.
  const ref = (n) =>
    n === 1
      ? 'work_00000000-0000-4000-8000-000000000001'
      : 'work_bbbbbbbb-0000-4000-8000-' + String(n).padStart(12, '0');
  const add = (n) => ({ action: 'add', mediaRef: ref(n) });
  const state = async () =>
    (
      await db.query(`select
    (select jsonb_agg(f order by requester_id,recipient_id) from friendships f) pairs,
    (select jsonb_agg(b order by blocker_id,blocked_id) from user_blocks b) blocks,
    (select jsonb_agg(user_id order by user_id) from hidden_presence) hidden,
    (select jsonb_agg(user_id order by user_id) from shared_watching) sharing`)
    ).rows[0];
  const labels = new Map();
  const send = async (
    user,
    path,
    body,
    status = body === undefined || path.startsWith('/rooms') ? 200 : 204,
    options = {},
  ) => {
    const before = status >= 400 ? await state() : null;
    const init = { credentials: 'include' };
    if (body !== undefined) {
      init.method = 'POST';
      init.headers = { 'X-YaneMedia-CSRF': '1' };
      if (body !== null) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
    }
    const result = await call(user, status, () => web.apiRequest(path, init), {
      code: { 404: 'RESOURCE_NOT_FOUND', 409: 'RESOURCE_CONFLICT' }[status],
      ...options,
    });
    if (before) assert.deepEqual(await state(), before);
    const record = trace.at(-1);
    if (body !== undefined && status < 400) {
      record.db = await state();
      for (const row of record.db.pairs ?? []) {
        if (!labels.has(row.notification_id))
          labels.set(row.notification_id, 'notice' + labels.size);
        row.requested_at = 'time';
        if (row.accepted_at) row.accepted_at = 'time';
      }
    }
    if (path === '/friends/inbox' && result) {
      for (const item of record.body.data.items) {
        for (const field of ['requestedAt', 'acceptedAt'])
          if (item[field] !== null) {
            assert.equal(new Date(item[field]).toISOString(), item[field]);
            item[field] = 'time';
          }
        assert.match(item.id, /^[0-9a-f-]{36}$/);
        if (!labels.has(item.id)) labels.set(item.id, 'notice' + labels.size);
      }
    }
    return result;
  };
  const act = (user, peer, action, status = 204, tag) =>
    send(user, friend(peer, action) + (tag ? '?notificationId=' + tag : ''), null, status);
  const inbox = (user) => send(user, '/friends/inbox');
  const directory = (user) => send(user, '/friends/directory');
  const watch = (visible) => send('a', '/friends/watching', { visible });
  const visible = (visible) => send('a', '/friends/visibility', { visible });
  const read = (user, id) => send(user, '/friends/read', { ids: [id] });
  async function raw(server, user, path, body, status = 200) {
    const response = await http(server + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        cookie: session + '=' + devices[user][session],
        origin,
        'X-YaneMedia-CSRF': '1',
        'Content-Type': 'application/json',
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, status, path + ' ' + response.status);
    if (status === 200 || status === 201) return (await response.json()).data;
  }
  for (const [path, body] of [
    ['/friends'],
    ['/friends/directory'],
    ['/friends/inbox'],
    [list('b')],
    [friend('b', 'request'), null],
    ['/friends/read', { ids: [] }],
    ['/friends/visibility', { visible: false }],
    ['/friends/watching', { visible: true }],
    [list('b'), add(1)],
  ]) {
    await send('guest', path, body, 401);
    if (body !== undefined) {
      await send('a', path, body, 403, { noCsrf: true });
      await send('a', path, body, 403, { cross: true });
    }
  }
  await send('a', '/friends/directory?handles=Bad', undefined, 400);
  await send(
    'a',
    '/friends/directory?handles=' + Array(21).fill('peer_a').join(','),
    undefined,
    400,
  );
  await send('a', '/friends/read', { ids: ['no'] }, 400);
  await send('a', '/friends/visibility', { visible: 'false' }, 400);
  await send('a', list('b'), { ...add(1), mediaRef: 'tmdb:1' }, 400);
  await send('a', '/rooms/watchlist/no', undefined, 400);
  await act('a', 'a', 'request', 400);
  await act('a', 'b', 'unexpected', 400);
  await act('a', 'b', 'accept', 400, 'no');
  await send('a', '/friends/aaaaaaaa-0000-4000-8000-000000000009/request', null, 404);
  await send('a', friend('b', 'request').replace(ids.b, ids.b.toUpperCase()), null, 204, {
    trailing: true,
  });
  await act('a', 'b', 'request', 409);
  await act('b', 'a', 'request', 409);
  await act('a', 'b', 'accept', 404);
  await act('b', 'a', 'cancel', 404);
  await send('a', list('b'), undefined, 404);
  await send('b', list('a'), add(1), 404);
  await send('a', '/friends');
  await directory('b');
  const old = (await inbox('b')).items[0].id;
  await act('a', 'b', 'cancel', 204, old);
  await act('a', 'b', 'request');
  await act('b', 'a', 'decline', 404, old);
  await act('b', 'a', 'decline');
  await act('a', 'b', 'request');
  await act('c', 'b', 'request');
  const pending = await inbox('b');
  assert.deepEqual(
    pending.items.map((i) => i.userId),
    [ids.c, ids.a],
  );
  const tag = pending.items[1].id;
  await read('c', tag);
  assert.equal((await inbox('b')).items[1].read, false);
  await read('b', tag);
  assert.equal((await inbox('b')).items[1].read, true);
  await act('b', 'a', 'accept', 404, old);
  await act('b', 'a', 'accept', 204, tag);
  await act('b', 'a', 'accept', 404, tag);
  const accepted = (await inbox('a')).items[0];
  assert.notEqual(accepted.id, tag);
  assert.equal(accepted.read, false);
  await read('a', accepted.id);
  assert.deepEqual((await inbox('a')).items, []);
  await act('b', 'c', 'decline');
  assert.equal((await directory('b'))[0].online, false);
  const peer = await require('./friends-socket.cjs')({
    db,
    devices,
    ids,
    heartbeat,
    raw,
    base,
    server: pilot ? proxy : base,
    origin,
    session,
    trace,
  });
  const ws = new WebSocket((pilot ? proxy : base).replace('http:', 'ws:') + '/friends/live', {
    origin,
    headers: { Cookie: session + '=' + devices.a[session] },
  });
  const next = (event) => once(ws, event, { signal: AbortSignal.timeout(3000) });
  try {
    await next('open');
    ws.frames = [];
    ws.on('message', (frame) => ws.frames.push(frame.toString()));
    const drain = async (socket = ws) => {
      socket.ping();
      await once(socket, 'pong', { signal: AbortSignal.timeout(3000) });
      return socket.frames.splice(0);
    };
    const expectBoth = async (events) => {
      assert.deepEqual(await drain(), events);
      assert.deepEqual(await drain(peer), events);
    };
    const publish = async () => {
      ws.send('watching:Film\nprivate-room');
      ws.ping();
      await next('pong');
    };
    await publish();
    assert.equal((await directory('b'))[0].online, true);
    await watch(true);
    assert.equal((await directory('b'))[0].watching, undefined);
    await publish();
    await watch(true);
    await visible(false);
    const [card] = await directory('b');
    assert.equal(card.online, undefined);
    assert.equal(card.watching, 'Film');
    assert.match(card.watchId, /^[a-f0-9-]{36}$/);
    labels.set(card.watchId, 'watch');
    const [stranger] = await send('c', '/friends/directory?handles=peer_a,peer_c');
    for (const key of ['online', 'watching', 'watchId']) assert(!(key in stranger));
    await inbox('a');
    await watch(false);
    assert.equal((await directory('b'))[0].watching, undefined);
    await visible(true);
    assert.deepEqual(await drain(), Array(5).fill('refresh'));
    await drain(peer);
    await send('c', list('b'), undefined, 404);
    await send('c', list('b'), add(1), 404);
    await send('b', list('a'), add(1), 403, { noCsrf: true });
    await expectBoth([]);
    assert.deepEqual(await send('a', list('b'), add(1)), [ref(1)]);
    await expectBoth(['refresh']);
    // SessionGuard deletes an expired session, so isolate it from the active device.
    const saved = await state();
    for (const body of [undefined, add(2)]) {
      const token = generateToken();
      devices.expired = { [session]: token };
      await db.query(
        "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()-interval '1 day')",
        [hashToken(token), ids.b],
      );
      await raw(pilot ? proxy : base, 'expired', list('a'), body, 401);
      assert.equal(
        (await db.query('select from sessions where token_hash=$1', [hashToken(token)])).rowCount,
        0,
      );
      assert.deepEqual(await state(), saved);
    }
    await db.query('update users set banned_at=now() where id=$1', [ids.b]);
    await send('b', list('a'), undefined, 401);
    await send('b', list('a'), add(2), 401);
    await expectBoth([]);
    await db.query('update users set banned_at=null where id=$1', [ids.b]);
    assert.deepEqual(await send('b', list('a')), [ref(1)]);
    assert.deepEqual(await send('b', list('a'), add(2)), [ref(2), ref(1)]);
    await expectBoth(['refresh']);
    assert.deepEqual(await send('a', list('b'), add(1)), [ref(2), ref(1)]);
    await expectBoth(['refresh']);
    const mediaRefs = await raw(base, 'b', list('a'));
    assert.deepEqual(mediaRefs, [ref(2), ref(1)]);
    const direct = pilot ? base.replace(':3100', ':3200') : base;
    const cards = await raw(direct, 'b', '/media/summaries/resolve', { mediaRefs }, 201);
    assert.equal(cards.partial, true);
    assert.equal(cards.degraded, true);
    assert.deepEqual(
      cards.items.map((item) => item.mediaRef),
      [ref(1)],
    );
    assert.deepEqual(
      cards.matches.map(({ requestIndex, item }) => [requestIndex, item.mediaRef, item.title]),
      [[1, ref(1), 'North']],
    );
    const missing = await raw(
      direct,
      'b',
      '/media/summaries/resolve',
      { mediaRefs: [ref(2).toUpperCase()] },
      201,
    );
    assert.deepEqual(missing.matches, []);
    assert.equal(missing.partial, true);
    await raw(direct, 'b', '/media/catalog/' + ref(2), undefined, 404);
    // Discard the first response, then retry from the same device.
    const remove = { action: 'remove', mediaRef: ref(1) };
    await send('b', list('a'), remove);
    await expectBoth(['refresh']);
    assert.deepEqual(await send('b', list('a'), remove), [ref(2)]);
    await expectBoth(['refresh']);
    assert.deepEqual(await send('a', list('b')), [ref(2)]);
    await expectBoth([]);
    const before = await state();
    for (const [payload, status] of [
      ['{', 400],
      ['null', 400],
      [' '.repeat(102400) + '{}', 413],
    ]) {
      await raw(pilot ? proxy : base, 'b', friend('a', 'remove'), payload, status);
      assert.deepEqual(await state(), before);
    }
    assert.deepEqual(await drain(), []);
    const owner = pilot ? proxy : base;
    for (const [action, joined] of [
      ['remove', false],
      ['block', false],
      ['remove', true],
      ['block', true],
    ]) {
      const room = await raw(
        owner,
        'a',
        '/rooms',
        { control: 'owner', mediaRef: 'imdb:tt1234567', episode: null },
        201,
      );
      const path = '/rooms/' + room.id;
      const { invitationId } = await raw(owner, 'a', path + '/invite', { userId: ids.b });
      if (joined) {
        await raw(owner, 'b', path + '/join', { invitationId });
        assert.equal((await raw(owner, 'b', path)).members.length, 2);
      } else {
        assert.equal((await raw(owner, 'b', '/rooms')).invitations[0].invitationId, invitationId);
      }
      assert.deepEqual(await send('a', list('b'), add(2)), [ref(2)]);
      await act('b', 'a', action);
      assert.equal((await state()).pairs, null);
      assert.deepEqual((await raw(owner, 'b', '/rooms')).invitations, []);
      await raw(owner, 'b', path, undefined, 404);
      await raw(owner, 'b', path + '/join', { invitationId }, 404);
      await send('a', list('b'), undefined, 404);
      await send('b', list('a'), add(1), 404);
      await raw(owner, 'a', path + '/end', {}, 204);
      if (!joined || action === 'remove') {
        if (action === 'block') await act('b', 'a', 'unblock');
        await act('b', 'a', 'request');
        await act('a', 'b', 'accept');
        assert.deepEqual(await send('b', list('a')), []);
      }
    }
    assert.equal((await directory('b'))[0].status, 'blocked');
    assert.equal((await send('a', '/friends/directory?handles=peer_b'))[0].status, 'unavailable');
    await act('a', 'b', 'block');
    await act('b', 'a', 'unblock');
    await act('b', 'a', 'request', 409);
    await act('a', 'b', 'unblock');
    assert.deepEqual(await directory('a'), []);
    assert.deepEqual((await state()).pairs, null);
    trace.at(-1).events = messages.filter((m) => m.kind);
    assert.deepEqual(
      trace.at(-1).events.map((m) => m.kind),
      [
        'request',
        'request',
        'request',
        'request',
        'accept',
        'remove',
        'request',
        'accept',
        'block',
        'request',
        'accept',
        'remove',
        'request',
        'accept',
        'block',
        'block',
      ],
    );
    await require('./friends-races.cjs')({ db, raw, base, proxy, pilot, friend, list, ref, add });
    assert.equal(messages.filter((m) => m.kind === 'request').length, 9);
    return JSON.parse(
      [...labels].reduce((s, [key, label]) => s.replaceAll(key, label), JSON.stringify(trace)),
    );
  } finally {
    peer.terminate();
    ws.terminate();
  }
};
