const assert = require('node:assert/strict');
const { once } = require('node:events');
const { writeFileSync, renameSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const web = require('/web.cjs');

const http = global.fetch;
const start = Date.now();
function advance(ms) {
  writeFileSync('/fixture/time', String(start + ms));
  renameSync('/fixture/time', '/fixture/clock');
}
exports.advance = advance;
exports.setup = (settings) => {
  advance(0);
  settings.TEST_ROOMS = '1';
};

exports.run = async ({ db, call, devices, session, trace, base, origin }) => {
  const ids = await require('./friend-users.cjs')(db, devices, session);
  devices.tab = devices.a;
  const read = (user, path = '', status = 200) =>
    call(user, status, () => web.apiRequest('/rooms' + path, { credentials: 'include' }), {
      code: status === 404 ? 'RESOURCE_NOT_FOUND' : undefined,
    });
  const post = (user, path, body = {}, status = 204, options = {}) =>
    call(user, status, () => web.postRoom(path, body), {
      code: { 404: 'RESOURCE_NOT_FOUND', 409: 'RESOURCE_CONFLICT' }[status],
      ...options,
    });
  const state = async () =>
    (
      await db.query(
        `select
    (select jsonb_agg(f order by requester_id,recipient_id) from friendships f) pairs,
    (select jsonb_agg(u order by id) from users u where id=any($1::uuid[])) users,
    (select count(*) from sessions where user_id=any($1::uuid[])) sessions`,
        [Object.values(ids)],
      )
    ).rows;
  const sockets = [];
  const frames = [[], [], []];
  const events = async (count) => {
    for (let i = 0; i < 80 && frames.slice(0, 2).some((f) => f.length < count); i++) await wait(50);
    await Promise.all(
      sockets.map(async (ws) => {
        ws.ping();
        await once(ws, 'pong', { signal: AbortSignal.timeout(2000) });
      }),
    );
    const expected = Array(count).fill('rooms');
    assert.deepEqual(frames, [expected, expected, []]);
    trace.push({ events: frames.map((f) => f.splice(0)) });
  };
  const movie = { mediaRef: 'tmdb:123', control: 'owner', episode: null };
  const labels = new Map();
  const create = async (body = movie) => {
    const room = await post('a', '', body, 201);
    assert.match(room.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.match(room.code, /^[\w-]{8}$/);
    assert(!labels.has(room.id));
    labels.set(room.id, 'room-' + labels.size);
    labels.set(room.code, 'code-' + labels.size);
    assert.deepEqual(room.members, [ids.a]);
    assert.equal(room.expiresAt, room.serverTime + 180000);
    return room;
  };
  await read('guest', '', 401);
  await post('guest', '', movie, 401);
  await post('a', '', movie, 403, { noCsrf: true });
  await db.query(
    'insert into friendships(requester_id, recipient_id, accepted_at) values ($1,$2,now())',
    [ids.a, ids.c],
  );
  await db.query('update users set banned_at=now() where id=$1', [ids.b]);
  await post('b', '', movie, 401);
  await db.query('update users set banned_at=null where id=$1', [ids.b]);
  const before = await state();
  try {
    for (const [i, name] of ['a', 'tab', 'b'].entries()) {
      const ws = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
        origin,
        headers: { Cookie: session + '=' + devices[name][session] },
      });
      sockets.push(ws);
      ws.on('message', (data) => frames[i].push(data.toString()));
      await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
    }
    const head = await http(base + '/rooms', {
      method: 'HEAD',
      headers: { Cookie: session + '=' + devices.a[session] },
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('cache-control'), 'no-store');
    trace.push({ method: 'HEAD', path: '/rooms', status: head.status });
    await events(0);
    for (const patch of [
      { episode: undefined },
      { episode: { episodeNumber: -1 } },
      { control: 'guest' },
      { binding: 'bad' },
      { mediaRef: 'bad' },
      { title: '🎬'.repeat(301) },
      { replaceRoomId: ids.a.slice(1) },
    ])
      await post('a', '', { ...movie, ...patch }, 400);
    assert.deepEqual(await read('a'), { rooms: [], invitations: [] });
    await events(0);
    const room = await create();
    const path = '/' + room.id;
    await events(1);
    await post('tab', '', movie, 409);
    await post('a', '', { ...movie, replaceRoomId: ids.b }, 409);
    for (const user of ['b', 'c']) {
      assert.deepEqual(await read(user), { rooms: [], invitations: [] });
      await read(user, path, 404);
    }
    await post('c', path + '/reconnect', {}, 404);
    await post('c', path + '/end', {}, 404);
    await post('c', path + '/leave', {}, 404);
    for (const action of ['reconnect', 'leave', 'end']) {
      await post('b', path + '/' + action, {}, 404);
      await post('a', path + '/' + action, {}, 403, { noCsrf: true });
    }
    assert.deepEqual(await read('tab', path), room);
    assert.equal((await read('tab')).rooms[0].title, movie.mediaRef);
    await events(0);
    advance(10000);
    assert.equal((await read('a')).rooms[0].statuses[ids.a], 'offline');
    await events(1);
    for (const [user, ms] of [
      ['a', 179999],
      ['tab', 180000],
    ]) {
      advance(ms);
      const renewed = await post(user, path + '/reconnect', {}, 200);
      assert.equal(renewed.expiresAt, start + ms + 180000);
    }
    advance(359999);
    assert.equal((await read('a', path)).expiresAt, start + 360000);
    await events(0);
    advance(360000);
    await post('tab', path + '/reconnect', {}, 404);
    await read('a', path, 404);
    await events(1);
    const series = {
      mediaRef: 'anilist:7',
      title: '❤️'.repeat(300),
      binding: 'ani:7:' + ids.a,
      episode: { seasonNumber: 0, episodeNumber: 1, extra: true },
      control: 'all',
    };
    const second = await create(series);
    await read('tab');
    const replaced = { ...movie, replaceRoomId: second.id };
    const third = await create(replaced);
    await post('tab', '', replaced, 409);
    await post('tab', '/' + second.id + '/leave', {}, 404);
    await post('a', '/' + third.id + '/leave');
    await post('tab', '/' + third.id + '/leave', {}, 404);
    await events(4);
    const fourth = await create();
    await post('tab', '/' + fourth.id + '/end');
    await read('a', '/' + fourth.id, 404);
    await events(2);
    await create();
    await events(1);
    advance(540000);
    await events(1); // Only the timer can send this event.
    assert.deepEqual(await read('a'), { rooms: [], invitations: [] });
    await create();
    advance(720000);
    assert.deepEqual(await read('tab'), { rooms: [], invitations: [] });
    await events(2);
    assert.deepEqual(await state(), before);
    await db.query("update sessions set expires_at=now()-interval '1 minute' where user_id=$1", [
      ids.c,
    ]);
    await post('c', '', movie, 401, { expiredUser: ids.c });

    return JSON.parse(
      [...labels].reduce((s, [key, label]) => s.replaceAll(key, label), JSON.stringify(trace)),
    );
  } finally {
    for (const ws of sockets) ws.terminate();
  }
};
