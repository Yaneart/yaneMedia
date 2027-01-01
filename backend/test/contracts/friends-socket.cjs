const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { generateToken, hashToken } = require('../../src/auth/token');

module.exports = async function sockets({
  db,
  devices,
  ids,
  child,
  raw,
  base,
  server,
  origin,
  session,
  trace,
}) {
  const url = server.replace('http:', 'ws:') + '/friends/live';
  const events = [];
  const all = [];
  const next = (ws, event) => once(ws, event, { signal: AbortSignal.timeout(3000) });
  async function extra(name) {
    const token = generateToken();
    devices[name] = { [session]: token };
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), ids.a],
    );
  }
  function connect(token, site, suffix = '', autoPong = true) {
    const ws = new WebSocket(url + suffix, {
      origin: site,
      headers: token ? { cookie: session + '=' + token } : {},
      autoPong,
    });
    ws.on('error', () => {});
    all.push(ws);
    return ws;
  }
  async function denied(token, site, status, suffix) {
    const ws = connect(token, site, suffix);
    const [, response] = await next(ws, 'unexpected-response');
    assert.equal(response.statusCode, status);
    if (server !== base) assert.equal(response.headers['x-pilot-owner'], 'axum');
    events.push(status);
    response.resume();
    ws.terminate();
  }
  async function open(user, autoPong = true) {
    const ws = connect(devices[user][session], origin, '', autoPong);
    ws.frames = [];
    ws.on('message', (data) => ws.frames.push(data.toString()));
    await next(ws, 'open');
    await flush(ws);
    return ws;
  }
  async function flush(ws) {
    ws.ping();
    await next(ws, 'pong');
  }
  async function frame(ws, expected) {
    for (let i = 0; i < 100 && !ws.frames.includes(expected); i++) await wait(15);
    assert(ws.frames.includes(expected), expected);
    ws.frames.splice(ws.frames.indexOf(expected), 1);
    events.push(expected);
  }
  async function closed(ws, code) {
    const [actual] = await next(ws, 'close');
    assert.equal(actual, code);
    return actual;
  }
  const card = async () => (await raw(server, 'b', '/friends/directory'))[0];
  const share = (visible) => raw(server, 'a', '/friends/watching', { visible }, 204);
  try {
    const token = devices.a[session];
    await denied(token, undefined, 403);
    await denied(token, origin + '.invalid', 403);
    await denied(token, origin, 403, '?test');
    await denied(null, origin, 403);
    await denied('bad', origin, 403);
    await denied(generateToken(), origin, 401);
    assert.equal((await card()).online, false);
    await extra('expired');
    const expired = devices.expired[session];
    await db.query("update sessions set expires_at=now()-interval '1 minute' where token_hash=$1", [
      hashToken(expired),
    ]);
    await denied(expired, origin, 401);
    assert.equal(
      (await db.query('select from sessions where token_hash=$1', [hashToken(expired)])).rowCount,
      0,
    );
    await db.query('update users set banned_at=now() where id=$1', [ids.a]);
    await denied(token, origin, 401);
    await db.query('update users set banned_at=null where id=$1', [ids.a]);
    await extra('grace');
    const gone = await open('grace');
    const disconnected = next(gone, 'close');
    gone.terminate();
    await disconnected;
    await wait(100);
    assert.equal((await card()).online, true);
    await raw(base, 'grace', '/auth/logout', {});
    for (let i = 0; i < 20 && (await card()).online; i++) await wait(25);
    assert.equal((await card()).online, false, 'logout during reconnect grace');
    await extra('other');
    await extra('reset');
    await share(true);
    const friend = await open('b');
    const one = await open('other');
    await frame(friend, 'refresh');
    const two = await open('other');
    const independent = await open('reset');
    one.send('watching:\uFEFF Old ');
    await frame(friend, 'refresh');
    assert.equal((await card()).watching, 'Old');
    two.send('watching:New\n\nprivate-content');
    await frame(friend, 'refresh');
    const latest = await card();
    assert.equal(latest.watching, 'New');
    assert(!JSON.stringify(latest).includes('private-content'));
    two.send('watching:New\n\nprivate-content');
    two.send('watching:' + '😀'.repeat(151));
    two.send(Buffer.from('watching:binary'));
    await flush(two);
    assert.deepEqual(await card(), latest);
    await raw(server, 'b', '/rooms/requests', { userId: ids.a, watchId: latest.watchId }, 204);
    await frame(one, 'rooms');
    await frame(two, 'rooms');
    two.terminate();
    await frame(friend, 'refresh');
    assert.equal((await card()).watching, 'Old');
    await raw(server, 'b', '/rooms/requests', { userId: ids.a, watchId: latest.watchId }, 404);
    const reconnected = await open('other');
    const room = await raw(
      server,
      'a',
      '/rooms',
      { control: 'owner', mediaRef: 'imdb:tt1234567', episode: null },
      201,
    );
    const join = JSON.stringify({ room: room.id, type: 'join' });
    one.send(join);
    await frame(one, JSON.stringify({ room: room.id, type: 'ready', user: ids.a }));
    reconnected.send(join);
    await frame(reconnected, JSON.stringify({ room: room.id, type: 'denied' }));
    // Fail the deletion at COMMIT. Neither tab nor Voice may be revoked.
    await db.query(`create sequence failed_logout;
      create function reject_logout() returns trigger language plpgsql as $$
      begin perform nextval('failed_logout'); raise exception 'rollback'; end $$;
      create constraint trigger reject_logout after delete on sessions
      deferrable initially deferred for each row execute function reject_logout()`);
    await raw(base, 'other', '/auth/logout', {}, 500);
    await db.query('drop function reject_logout() cascade');
    assert((await db.query('select is_called from failed_logout')).rows[0].is_called);
    await flush(one);
    await flush(reconnected);
    assert(!one.frames.some((f) => f.includes('"ended"')));
    const logout = Promise.all([closed(one, 4001), closed(reconnected, 4001)]);
    await raw(base, 'other', '/auth/logout', {});
    events.push(...(await logout));
    assert(one.frames.includes(JSON.stringify({ room: room.id, type: 'ended' })));
    await raw(base, 'other', '/auth/logout', {});
    await denied(devices.other[session], origin, 401);
    await flush(independent);
    await raw(server, 'a', '/rooms/' + room.id + '/end', {}, 204);
    const sleeping = await open('a', false);
    const ping = Promise.all([
      next(sleeping, 'ping'),
      next(independent, 'ping'),
      next(friend, 'ping'),
    ]);
    child.send('heartbeat');
    await ping;
    await flush(independent);
    await flush(friend);
    await db.query('delete from sessions where token_hash=$1', [hashToken(devices.reset[session])]);
    const lost = Promise.all([closed(sleeping, 1006), closed(independent, 4001)]);
    child.send('heartbeat');
    events.push(...(await lost));
    await flush(friend);
    assert.equal((await card()).online, true);
    const back = await open('a');
    back.send('watching:Back');
    await flush(back);
    assert.equal((await card()).watching, 'Back');
    back.terminate();
    await wait(10500);
    assert.equal((await card()).online, false);
    assert.equal((await card()).watching, undefined);
    await share(false);
    const clean = await open('c');
    const normal = closed(clean, 1000);
    clean.close(1000);
    events.push(await normal);
    const fast = await open('c');
    const limited = closed(fast, 1008);
    for (let i = 0; i < 151; i++) fast.send('visible');
    events.push(await limited);
    const large = await open('c');
    const oversized = closed(large, 1009);
    large.send('x'.repeat(16385));
    events.push(await oversized);
    trace.push({
      socket: events.map((e) => (typeof e === 'string' ? e.replaceAll(room.id, 'room') : e)),
    });
    // Keep the peer online for the watchlist checks without a new presence event.
    all.splice(all.indexOf(friend), 1);
    return friend;
  } finally {
    for (const ws of all) ws.terminate();
  }
};
