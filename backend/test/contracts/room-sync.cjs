const assert = require('node:assert/strict');
const { roomPosition } = require('/web.cjs');
const { advance } = require('./room-life.cjs');

module.exports = async ({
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
}) => {
  const series = {
    mediaRef: 'tmdb:123',
    title: 'Series',
    control: 'owner',
    episode: { episodeNumber: 1 },
  };
  let path = roomPath(await post('a', '', series, 201));
  const join = ticket(await post('a', path + '/invite', { userId: ids.b }, 200));
  await post('b', path + '/join', join, 200);
  await frames(3, 2);
  const read = async () => (await get('a')).rooms[0];
  const stream = { provider: 'video', edition: 'cut', durationSeconds: 100, positionSeconds: 10 };
  const play = (u, action, version, patch = {}, code = 200) =>
    post(u, path + '/playback', { ...stream, action, version, ...patch }, code);
  const status = (u, status, generation = 0, code = 204) =>
    post(u, path + '/status', { status, generation }, code);
  const waiting = (u, action, version, code = 204) =>
    post(u, path + '/waiting', { action, version }, code);
  const episode = (version, binding, code = 200) =>
    post(
      'a',
      path + '/playback',
      { version, action: 'episode', episode: { episodeNumber: 2, ignored: true }, binding },
      code,
    );
  const initial = await read();
  await db.query('update users set banned_at=now() where id=$1', [ids.b]);
  await status('b', 'ready', 0, 401);
  await db.query('update users set banned_at=null where id=$1', [ids.b]);
  await play('guest', 'play', 0, {}, 401);
  await play('c', 'play', 0, {}, 404);
  await status('c', 'ready', 0, 404);
  await post('a', path + '/control', { control: 'all' }, 403, { noCsrf: true });
  await post('b', path + '/control', { control: 'all' }, 403);
  await play('b', 'play', 0, {}, 403);
  await waiting('b', 'pause', 0, 403);
  await waiting('a', 'skip', 0, 409);
  await waiting('a', 'wait', 1, 409);
  await status('b', 'offline', 0, 400);
  await status('a', 'ready', -1, 400);
  await play('a', 'timeline', 0, {}, 409);
  await play('a', 'play', 0, { provider: 'torrent' }, 409);
  for (const patch of [
    { provider: 'bad/' },
    { durationSeconds: 604801 },
    { edition: null },
    { positionSeconds: -1 },
    { version: '0' },
    { action: 'episode', episode: null },
    { binding: 'bad' },
  ])
    await play('a', 'play', 0, patch, 400);
  assert.deepEqual(await read(), initial);
  assert.deepEqual(await snapshot(), before);
  await frames(0, 0);
  await post('a', path + '/control', { control: 'all' }, 200);
  await waiting('b', 'wait', 0, 403);
  await waiting('a', 'wait', 0);
  await status('a', 'ready');
  await status('b', 'ad');
  await status('b', 'ad');
  const held = await play('b', 'play', 0);
  assert.equal(held.playback.version, 2);
  assert.equal(held.playback.playing, false);
  assert.deepEqual((await read()).waitingFor, [ids.b]);
  await frames(5, 5);
  await play('b', 'play', 0, {}, 409);
  await waiting('a', 'continue', 1, 409);
  for (const patch of [
    { edition: 'other' },
    { provider: 'other' },
    { durationSeconds: 101.01 },
    { positionSeconds: 101 },
  ])
    await play('b', 'seek', 2, patch, 409);
  await frames(0, 0);
  await status('b', 'ready');
  advance(1999);
  await status('b', 'watching');
  assert.equal((await read()).playback.playing, false);
  advance(2000);
  assert.equal((await read()).playback.version, 3);
  await play('b', 'seek', 3, { durationSeconds: 101, positionSeconds: 96.5 });
  await status('b', 'loading');
  advance(5999);
  assert.equal((await read()).playback.playing, true);
  advance(6000);
  const paused = await read();
  assert.equal(paused.playback.positionSeconds, 100);
  assert.equal(paused.playback.version, 5);
  await waiting('b', 'pause', 5);
  await status('b', 'ready');
  advance(8000);
  assert.equal((await read()).playback.playing, false);
  await frames(8, 8);
  await play('b', 'play', 6);
  await play('a', 'pause', 7);
  await play('b', 'seek', 8, { durationSeconds: 101, positionSeconds: 100.5 });
  const end = await read();
  assert.equal(end.playback.playing, false);
  assert.equal(end.playback.positionSeconds, 100.5);
  assert.equal(end.playback.timeline.durationSeconds, 100);
  assert.equal(roomPosition({ room: end, sampledAt: 0 }, 0), 100);
  await status('a', 'error');
  await play('a', 'play', 9);
  await waiting('a', 'skip', 11);
  assert.equal((await read()).playback.playing, true);
  await frames(6, 6);
  await post('b', '/requests', await watch('a', 'b', path.slice(1)), 409);
  await frames(0, 0);
  const next = await episode(12);
  assert.equal(next.playback.version, 14);
  assert.equal(next.playback.positionSeconds, 0);
  assert.equal(next.playback.timeline, undefined);
  const reset = await read();
  assert.equal(reset.generation, 1);
  assert.deepEqual(reset.waitingFor, [ids.a, ids.b]);
  await status('a', 'watching', 0, 409);
  await play('b', 'timeline', 14, {}, 409);
  advance(9000);
  const anchored = await play('a', 'timeline', 14, { positionSeconds: undefined });
  assert.equal(anchored.playback.updatedAt, next.playback.updatedAt);
  await play('a', 'timeline', 15, {}, 409);
  advance(18000);
  assert.equal((await read()).statuses[ids.b], 'offline');
  advance(37999);
  assert.equal((await read()).playback.playing, false);
  advance(38000);
  assert.equal((await read()).playback.version, 16);
  await frames(4, 4);
  await waiting('a', 'continue', 16);
  const race = await Promise.all(
    ['a', 'b'].map((u) =>
      http(base + '/rooms' + path + '/playback', {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: session + '=' + devices[u][session],
          'Content-Type': 'application/json',
          'X-YaneMedia-CSRF': '1',
        },
        body: JSON.stringify({ ...stream, action: 'seek', version: 16 }),
        signal: AbortSignal.timeout(3000),
      }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  await Promise.all(race.map((r) => r.text()));
  assert.equal((await read()).playback.version, 17);
  await post('b', path + '/leave');
  await frames(3, 3);
  await post('b', '/requests', await watch('a', 'b', path.slice(1)));
  const stale = await pending('a', true);
  await episode(17);
  await post('a', stale + '/approve', {}, 404);
  assert.equal((await get('b')).requested, undefined);
  await frames(3, 2);
  await post('a', path + '/end');
  await frames(1, 0);
  for (const [provider, binding, nextFile] of [
    ['torrent', 'torrent:' + 'a'.repeat(40) + ':1:123', 'torrent:' + 'a'.repeat(40) + ':2:456'],
    ['aniliberty-streaming', 'ani:12:' + ids.a, 'ani:12:' + ids.b],
  ]) {
    path = roomPath(await post('a', '', { ...series, binding, control: 'all' }, 201));
    await post(
      'b',
      path + '/join',
      ticket(await post('a', path + '/invite', { userId: ids.b }, 200)),
      200,
    );
    const local = { provider, edition: binding };
    await play('b', 'play', 0, local, 409);
    await play('a', 'play', 0, { ...local, edition: nextFile }, 409);
    await play('a', 'play', 0, local);
    await play('b', 'seek', 1, local);
    await episode(2, undefined, 409);
    await episode(2, binding, 409);
    await episode(2, nextFile.replace(/^([^:]+:)./, '$19'), 409);
    await episode(2, nextFile);
    await play('a', 'play', 3, local, 409);
    await play('a', 'timeline', 3, { provider, edition: nextFile });
    await waiting('a', 'wait', 4);
    await status('a', 'ready', 1);
    await play('b', 'play', 4, { provider, edition: nextFile });
    assert.deepEqual((await read()).waitingFor, [ids.b]);
    await waiting('a', 'continue', 6);
    assert.equal((await read()).playback.playing, true);
    await waiting('a', 'wait', 7);
    await play('b', 'play', 7, { provider, edition: nextFile });
    await play('b', 'pause', 9, { provider, edition: nextFile });
    assert.deepEqual((await read()).waitingFor, []);
    await play('b', 'play', 10, { provider, edition: nextFile });
    await post('b', path + '/leave');
    assert.equal((await read()).playback.playing, true);
    await post('a', path + '/end');
    await frames(18, 15);
  }
  path = roomPath(await post('a', '', series, 201));
  await db.query("update sessions set expires_at=now()-interval '1 minute' where user_id=$1", [
    ids.a,
  ]);
  await post('a', path + '/playback', { ...stream, action: 'play', version: 0 }, 401, {
    expiredUser: ids.a,
  });
  await frames(1, 0);
  assert.deepEqual(await snapshot(), before);
};
