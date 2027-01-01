const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const web = require('/web.cjs');
const { setup, advance } = require('./room-life.cjs');
const http = global.fetch;
exports.setup = setup;

exports.run = async ({
  db,
  call,
  devices,
  session,
  trace,
  base,
  origin,
  roomVoice,
  roomChat,
  roomSync,
}) => {
  const ids = await require('./friend-users.cjs')(db, devices, session);
  const labels = new Map();
  const label = (id) => {
    assert(id);
    if (!labels.has(id)) labels.set(id, 'unique-' + labels.size);
    return id;
  };
  const get = (user, path = '/rooms', status = 200, options = {}) =>
    call(user, status, () => web.apiRequest(path, { credentials: 'include' }), {
      code: status === 404 ? 'RESOURCE_NOT_FOUND' : undefined,
      ...options,
    });
  const post = (user, path, body = {}, status = 204, options = {}) =>
    call(user, status, () => web.postRoom(path, body), {
      code: { 404: 'RESOURCE_NOT_FOUND', 409: 'RESOURCE_CONFLICT' }[status],
      ...options,
    });
  const pair = (user, peer, action) =>
    call(user, 204, () =>
      web.apiRequest('/friends/' + ids[peer] + '/' + action, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-YaneMedia-CSRF': '1' },
      }),
    );
  const connect = (a, b) =>
    db.query('insert into friendships(requester_id,recipient_id,accepted_at) values($1,$2,now())', [
      ids[a],
      ids[b],
    ]);
  const snapshot = async () =>
    (
      await db.query(`select
 (select jsonb_agg(f order by requester_id,recipient_id) from friendships f) pairs,
 (select jsonb_agg(b order by blocker_id,blocked_id) from user_blocks b) blocks`)
    ).rows;
  const sockets = {};
  const events = { a: [], b: [], c: [] };
  const next = (ws, event) => once(ws, event, { signal: AbortSignal.timeout(3000) });
  const flush = async () =>
    Promise.all(
      Object.values(sockets).map((ws) => {
        ws.ping();
        return next(ws, 'pong');
      }),
    );
  async function frames(a, b, c = 0, ...extra) {
    const expected = [a, b, c, ...extra].map((n) =>
      Array.isArray(n) ? n : Array(n).fill('rooms'),
    );
    for (
      let i = 0;
      i < 60 && Object.values(events).some((v, j) => v.length < expected[j].length);
      i++
    )
      await wait(25);
    await flush();
    const actual = Object.values(events).map((v) =>
      v.splice(0).map((s) => (s.startsWith('{') ? JSON.parse(s) : s)),
    );
    assert.deepEqual(actual, expected);
    trace.push({ rooms: actual });
  }
  const movie = { mediaRef: 'tmdb:123', title: 'Film', episode: null, control: 'all' };
  const roomPath = (room) => {
    label(room.code);
    return '/' + label(room.id);
  };
  const ticket = (t) => ({ invitationId: label(t.invitationId) });
  const watch = async (target, sender, suffix) => {
    sockets[target].send('watching:Film\n' + suffix);
    await flush();
    const card = (await get(sender, '/friends/directory')).find((p) => p.userId === ids[target]);
    return { userId: ids[target], watchId: label(card.watchId) };
  };
  const pending = async (owner, existing) => {
    const [r] = (await get(owner)).requests;
    assert.equal(r.existing, existing);
    return '/requests/' + label(r.id);
  };
  await connect('a', 'b');
  await db.query('insert into shared_watching(user_id) values($1),($2)', [ids.a, ids.b]);
  const before = await snapshot();
  async function open(u, account = u) {
    const ws = (sockets[u] = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
      origin,
      headers: { Cookie: session + '=' + devices[account][session] },
    }));
    ws.on('message', (data) => {
      if (data.toString() !== 'refresh') events[u].push(data.toString());
    });
    await next(ws, 'open');
  }
  async function disconnect(u) {
    const ws = sockets[u];
    delete sockets[u];
    ws.close();
    await next(ws, 'close');
  }
  try {
    for (const u of Object.keys(ids)) await open(u);
    if (roomVoice)
      await require('./room-voice.cjs')({
        get,
        pair,
        connect,
        ids,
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
      });
    else if (roomChat)
      await require('./room-chat.cjs')({
        db,
        ids,
        get,
        post,
        roomPath,
        ticket,
        frames,
        snapshot,
        before,
        label,
        pair,
        open,
        disconnect,
      });
    else if (roomSync) {
      await require('./room-sync.cjs')({
        db,
        ids,
        get,
        post,
        roomPath,
        ticket,
        watch,
        pending,
        frames,
        snapshot,
        before,
        base,
        devices,
        session,
        origin,
        http,
      });
    } else await access();
    return JSON.parse(
      [...labels].reduce((s, [key, value]) => s.replaceAll(key, value), JSON.stringify(trace)),
    );
  } finally {
    for (const ws of Object.values(sockets)) ws.terminate();
  }

  async function access() {
    await post('guest', '/requests', {}, 401);
    await post('b', '/requests', { userId: ids.a, watchId: 'bad' }, 400);
    await post('b', '/requests', { userId: ids.a, watchId: ids.b }, 404);
    const previous = await watch('a', 'b', '\n{}');
    await post('b', '/requests', previous);
    const invalid = await pending('a', false);
    await post('a', invalid + '/approve', {}, 409);
    const solo = await watch('a', 'b', '\n' + JSON.stringify(movie));
    await post('a', invalid + '/approve', {}, 404);
    assert.deepEqual(await get('a'), { rooms: [], invitations: [] });
    await frames(2, 2);
    await post('c', '/requests', solo, 403);
    await post('b', '/requests', solo, 403, { noCsrf: true });
    await frames(0, 0);
    await post('b', '/requests', solo);
    await post('b', '/requests', solo, 409);
    assert.deepEqual((await get('b')).requested, [solo.watchId]);
    const first = await pending('a', false);
    await post('c', first + '/approve', {}, 404);
    await post('b', first + '/reject', {}, 404);
    await post('a', first + '/reject');
    await post('a', first + '/approve', {}, 404);
    await frames(2, 2);
    await post('b', '/requests', solo);
    const stale = await pending('a', false);
    advance(120000);
    await post('a', stale + '/approve', {}, 404);
    assert.equal((await get('b')).requested, undefined);
    await frames(2, 2);
    await post('b', '/requests', solo);
    const approve = (await pending('a', false)) + '/approve';
    await post('a', approve);
    await post('a', approve, {}, 404);
    const [invite] = (await get('b')).invitations;
    const path = roomPath(invite);
    const personal = ticket(invite);
    const [room] = (await get('a')).rooms;
    assert.equal(room.control, 'owner');
    assert.equal(invite.expiresAt, room.serverTime + 600000);
    await frames(4, 3);
    const send = (peer, status = 200) => post('a', path + '/invite', { userId: ids[peer] }, status);
    assert.deepEqual(ticket(await send('b')), personal);
    await send('a', 409);
    await send('c', 403);
    await post('c', path + '/link', {}, 404);
    await post('c', path + '/join', personal, 404);
    await post('b', path + '/decline', { ...personal, replaceRoomId: null }, 400);
    await frames(0, 0);
    await post('b', path + '/decline', personal);
    await post('b', path + '/decline', personal, 404);
    assert.equal((await get('a')).rooms[0].outcomes[ids.b], 'declined');
    await frames(1, 1);
    const link = () => post('a', path + '/link', {}, 200);
    const old = await link();
    assert.deepEqual(await link(), old);
    await post('c', path + '/join', ticket(old), 403);
    await post('a', path + '/revoke');
    await post('b', path + '/join', ticket(old), 404);
    await frames(2, 0);
    const shared = ticket(await link());
    const direct = ticket(await send('b'));
    for (const ms of [270000, 420000, 570000, 719999]) {
      advance(ms);
      await post('a', path + '/reconnect', {}, 200);
    }
    assert.equal((await get('b')).invitations.length, 1);
    advance(720000);
    await post('b', path + '/join', shared, 404);
    await post('b', path + '/join', direct, 404);
    assert.equal((await get('a')).rooms[0].outcomes[ids.b], 'expired');
    assert.deepEqual(await get('b'), { rooms: [], invitations: [] });
    assert.deepEqual(await snapshot(), before);
    await frames(5, 2);
    const other = roomPath(await post('b', '', movie, 201));
    const join = ticket(await send('b'));
    await db.query('update users set banned_at=now() where id=$1', [ids.b]);
    await post('b', path + '/join', join, 401);
    await db.query('update users set banned_at=null where id=$1', [ids.b]);
    await post('b', path + '/join', join, 403, { noCsrf: true });
    await post('b', path + '/join', join, 409);
    await post('b', path + '/join', { ...join, replaceRoomId: other.slice(1) }, 200);
    await post('b', path + '/join', join, 404);
    await get('b', '/rooms' + other, 404);
    await post('b', path + '/link', {}, 403);
    await post('b', path + '/revoke', {}, 403);
    await post('b', path + '/invite', { userId: ids.c }, 403);
    await post('b', path + '/end', {}, 403);
    await send('b', 409);
    await frames(2, 4);
    await connect('b', 'c');
    const viaGuest = await watch('b', 'c', room.id);
    await post('c', '/requests', viaGuest, 403);
    await connect('a', 'c');
    await post('c', '/requests', viaGuest);
    const revoked = await pending('a', true);
    await pair('a', 'c', 'remove');
    await post('a', revoked + '/approve', {}, 404);
    assert.deepEqual(await get('c'), { rooms: [], invitations: [] });
    await frames(3, 1, 2);
    await connect('a', 'c');
    await post('c', '/requests', viaGuest);
    const decision = await pending('a', true);
    await post('b', decision + '/approve', {}, 404);
    await post('a', decision + '/approve');
    const third = ticket((await get('c')).invitations[0]);
    await frames(3, 0, 3);
    await pair('b', 'c', 'block');
    await frames(2, 1, 1);
    assert.equal((await get('a')).rooms[0].outcomes[ids.c], 'unavailable');
    await post('c', path + '/join', third, 404);
    const latest = ticket(await link());
    await post('c', path + '/join', latest, 403);
    await pair('b', 'c', 'unblock');
    await post('c', path + '/join', latest, 200);
    await post('c', path + '/join', latest, 200);
    await pair('a', 'c', 'remove');
    await get('c', '/rooms' + path, 404);
    await post('c', path + '/join', latest, 403);
    await connect('a', 'c');
    const raw = (u, url, signal = AbortSignal.timeout(5000)) =>
      http(base + url, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: session + '=' + devices[u][session],
          'Content-Type': 'application/json',
          'X-YaneMedia-CSRF': '1',
        },
        body: JSON.stringify(latest),
        signal,
      });
    const [entry, block] = await Promise.all([
      raw('c', '/rooms' + path + '/join'),
      raw('b', '/friends/' + ids.c + '/block'),
    ]);
    assert.equal(block.status, 204);
    assert([200, 403, 409].includes(entry.status));
    await get('c', '/rooms' + path, 404);
    assert.deepEqual((await get('a', '/rooms' + path)).members, [ids.a, ids.b]);
    assert.equal((await snapshot())[0].blocks.length, 1);
    await post('c', path + '/join', latest, 403);
    await post('b', path + '/leave');
    // Two friends of the owner, blocked with each other, race for the same link.
    const entrants = ['b', 'c'];
    const results = await Promise.all(entrants.map((u) => raw(u, '/rooms' + path + '/join')));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 403]);
    const winner = entrants[results.findIndex((r) => r.ok)];
    const admitted = await get('a', '/rooms' + path, 200, { difference: true });
    assert.deepEqual(admitted.members, [ids.a, ids[winner]]);
    await post(winner, path + '/leave', {}, 204, { difference: true });
    await post('b', path + '/join', latest, 200);
    await db.query("update sessions set expires_at=now()-interval '1 minute' where user_id=$1", [
      ids.c,
    ]);
    await post('c', path + '/join', latest, 401, { expiredUser: ids.c });
    await flush();
    for (const group of Object.values(events)) group.length = 0;
    // Pause COMMIT after the write. The client disappears before PostgreSQL replies.
    await db.query(`
      create function pause_block() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(904); return new; end $$;
      create constraint trigger pause_block after insert on user_blocks
      deferrable initially deferred for each row execute function pause_block();
      select pg_advisory_lock(904)`);
    const abort = new AbortController();
    const disconnected = raw('b', '/friends/' + ids.a + '/block', abort.signal).catch(
      (e) => e.name,
    );
    try {
      for (let i = 0; ; i++) {
        const waiting = await db.query(
          "select 1 from pg_locks where locktype='advisory' and objid=904 and not granted",
        );
        if (waiting.rowCount) break;
        assert(i < 100);
        await wait(20);
      }
      abort.abort();
      assert.equal(await disconnected, 'AbortError');
      await wait(150);
    } finally {
      await db.query('select pg_advisory_unlock(904)');
    }
    for (let i = 0; ; i++) {
      const committed = await db.query(
        'select 1 from user_blocks where blocker_id=$1 and blocked_id=$2',
        [ids.b, ids.a],
      );
      if (committed.rowCount) break;
      assert(i < 100);
      await wait(20);
    }
    await frames(1, 1);
    await get('b', '/rooms' + path, 404);
    await post('a', path + '/end');
  }
};
