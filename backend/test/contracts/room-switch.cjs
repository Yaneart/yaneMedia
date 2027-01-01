const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const bridge = require('./room-bridge.cjs');
const { writeFileSync, unlinkSync, renameSync } = require('node:fs');

module.exports = async ({ db, children, startNest, startOwner, origin, proxy, session, key }) => {
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  await rows('create extension pg_stat_statements');
  const pair = await bridge.seed(db);
  const devices = {};
  const ids = await require('./friend-users.cjs')(db, devices, session);
  await rows('insert into friendships(requester_id,recipient_id,accepted_at) values($1,$2,now())', [
    ids.a,
    ids.b,
  ]);
  const cookie = (user) => session + '=' + devices[user][session];
  const config = ['--config', 'test/contracts/Caddyfile'];
  const env = (pilot) => ({ ...process.env, AUTH_PROXY_KEY: key, PILOT: pilot });
  const list = '/rooms/watchlist/' + ids.b;
  const ref = 'work_00000000-0000-4000-8000-000000000001';
  const empty = { rooms: [], invitations: [] };
  let previous;
  for (const [i, name] of ['nest', 'axum', 'rollback'].entries()) {
    const owner = i === 1 ? 'axum' : 'nest';
    const options = { env: env(i === 1 ? 'room-web' : 'nest'), stdio: 'ignore' };
    if (!i) children.push(spawn('caddy', ['run', ...config], options));
    else {
      children[0] = i === 1 ? startOwner() : startNest();
      execFileSync('caddy', ['reload', ...config], options);
    }
    for (let j = 0; ; j++) {
      assert(j < 200 && children.every((c) => c.exitCode === null), 'owner startup');
      const r = await fetch(proxy + '/auth/me', { headers: { connection: 'close' } }).catch(
        () => null,
      );
      if (r?.ok && r.headers.get('x-pilot-owner') === owner) break;
      await wait(100);
    }
    const call = async (path, status = 200, body, user = 'a', csrf = true) => {
      const r = await fetch(proxy + path, {
        headers: {
          origin,
          ...(user && { cookie: cookie(user) }),
          ...(csrf && { 'x-yanemedia-csrf': '1' }),
          'content-type': 'application/json',
        },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      });
      assert.equal(r.status, status, path);
      assert.equal(r.headers.get('x-pilot-owner'), owner);
      if (status === 204) return;
      const json = await r.json();
      if (status === 429) assert.equal(r.headers.get('retry-after'), '10');
      if (status >= 400) {
        assert.equal(
          json.error.code,
          {
            401: 'AUTH_REQUIRED',
            403: 'ACTION_FORBIDDEN',
            404: 'RESOURCE_NOT_FOUND',
            429: 'RATE_LIMITED',
          }[status],
        );
        assert(!json.data && !JSON.stringify(json).includes(ref));
        return;
      }
      return json.data;
    };
    if (previous) await call(previous, 404);
    assert.deepEqual(await call('/rooms'), empty);
    const before = i === 1 ? [ref] : [];
    assert.deepEqual(await call(list), before);
    await call(list, 401, undefined, null);
    await call(list, 404, undefined, 'c');
    const update = { action: i === 1 ? 'remove' : 'add', mediaRef: ref };
    await call(list, 403, update, 'a', false);
    assert.deepEqual(await call(list), before);
    const after = i === 1 ? [] : [ref];
    assert.deepEqual(await call(list, 200, update), after);
    assert.deepEqual(await call(list, 200, update), after);
    assert.deepEqual(await call('/rooms/watchlist/' + ids.a, 200, undefined, 'b'), after);
    assert.deepEqual(
      (await rows('select watchlist from friendships where requester_id=$1', [ids.a]))[0].watchlist,
      after,
    );
    console.log(name, 'watchlist passed');
    await bridge(db, name, proxy, pair);
    await require('./measure.cjs')({
      rows,
      target: proxy,
      paths: ['/rooms', list],
      cookie: cookie('a'),
      origin,
      owner,
      name,
      pid: children[0].pid,
      verifyReplies: true,
    });
    const ws = new WebSocket(proxy.replace('http:', 'ws:') + '/friends/live', {
      origin,
      headers: { cookie: cookie('a') },
    });
    const frames = [];
    ws.on('message', (data) => frames.push(data.toString()));
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
    const now = Date.now();
    writeFileSync('/fixture/clock', String(now));
    const room = await call('/rooms', 201, { mediaRef: ref, episode: null, control: 'owner' });
    assert.equal(room.expiresAt, now + 180000);
    previous = '/rooms/' + room.id;
    const chat = previous + '/chat';
    for (let n = 0; n < 5; n++) await call(chat, 204, { text: 'message ' + n });
    await call(chat, 429, { text: 'overflow' });
    await call(chat, 404, { text: 'outsider' }, 'c');
    assert.deepEqual(
      (await call(chat)).map((m) => m.text),
      Array.from({ length: 5 }, (_, n) => 'message ' + n),
    );
    const checkFrames = async (expected) => {
      for (let j = 0; frames.length < expected.length && j < 80; j++) await wait(50);
      ws.ping();
      await once(ws, 'pong', { signal: AbortSignal.timeout(2000) });
      assert.deepEqual(frames, expected);
    };
    const events = ['rooms', ...Array(5).fill('chat:' + room.id)];
    await checkFrames(events);
    writeFileSync('/fixture/time', String(room.expiresAt));
    renameSync('/fixture/time', '/fixture/clock');
    events.push('rooms');
    await checkFrames(events); // A GET could itself clean up the room.
    assert.deepEqual(await call('/rooms'), empty);
    await call(chat, 404);
    await checkFrames(events);
    console.log(name, 'chat, expiry and WS passed');
    const stopped = Promise.all([
      once(children[0], 'exit'),
      once(ws, 'close', { signal: AbortSignal.timeout(5000) }),
    ]);
    assert(children[0].kill());
    await stopped;
    unlinkSync('/fixture/clock');
  }
};
