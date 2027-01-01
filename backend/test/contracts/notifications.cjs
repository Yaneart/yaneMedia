const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createECDH, randomBytes, createPublicKey, verify } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');
const vapid = require('web-push').generateVAPIDKeys();
exports.settings = {
  TEST_NOTIFICATIONS: '1',
  MEDIA_ENGINE_SHIKIMORI_USER_AGENT: 'yaneMedia',
  TMDB_API_KEY: 'fixture-only-key',
  MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
  WEB_PUSH_PUBLIC_KEY: vapid.publicKey,
  WEB_PUSH_PRIVATE_KEY: vapid.privateKey,
  WEB_PUSH_CONTACT: 'mailto:test@example.org',
  TELEGRAM_BOT_TOKEN: '123:fixture_only_contract_bot_token',
  TELEGRAM_BOT_USERNAME: 'ExampleBot',
  TELEGRAM_BOT_SITE_ORIGIN: 'https://example.org',
  TELEGRAM_BOT_WEBHOOK_SECRET: 'test-only-webhook-secret-not-for-production',
};
const point = Buffer.from(vapid.publicKey, 'base64url');
const signingKey = createPublicKey({
  format: 'jwk',
  key: {
    kty: 'EC',
    crv: 'P-256',
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url'),
  },
});
function checkVapid(header, path) {
  const [, token, publicKey] = header.match(/^vapid t=([^,]+), *k=(.+)$/);
  assert.equal(publicKey, vapid.publicKey);
  const [head, data, sig] = token.split('.');
  assert.equal(JSON.parse(Buffer.from(head, 'base64url')).alg, 'ES256');
  assert(
    verify(
      'sha256',
      Buffer.from(head + '.' + data),
      { key: signingKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig, 'base64url'),
    ),
  );
  const { aud, sub, exp } = JSON.parse(Buffer.from(data, 'base64url'));
  assert.equal(sub, exports.settings.WEB_PUSH_CONTACT);
  assert.equal(
    aud,
    {
      '/push/tab': 'https://fcm.googleapis.com',
      '/push/b': 'https://updates.push.services.mozilla.com',
      '/push/other': 'https://web.push.apple.com',
    }[path],
  );
  const now = Math.floor(Date.now() / 1000);
  assert(exp > now && exp <= now + 86400);
}
const key = createECDH('prime256v1');
const subscription = {
  endpoint: 'https://fcm.googleapis.com/tab',
  auth: randomBytes(16).toString('base64url'),
  p256dh: key.generateKeys().toString('base64url'),
};
exports.subscription = subscription;
exports.decodePush = (req, bytes) => {
  const { topic, authorization } = req.headers;
  checkVapid(authorization, req.url);
  const body = JSON.parse(
    require('http_ece').decrypt(bytes, {
      version: 'aes128gcm',
      privateKey: key,
      authSecret: Buffer.from(subscription.auth, 'base64url'),
    }),
  );
  assert.equal(topic, body.tag.replaceAll('-', ''));
  return body;
};
const api =
  (path, method = 'GET', data) =>
  () =>
    web.apiRequest(path, {
      method,
      credentials: 'include',
      ...(method !== 'GET' && {
        headers: { 'X-YaneMedia-CSRF': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
    });
async function until(done) {
  for (let i = 0; !done(); i++) {
    assert(i < 300);
    await wait(10);
  }
}
exports.run = async ({ db, call, devices, session, trace, origin, base, restart, http }) => {
  const ids = {},
    keys = {};
  for (const [i, d] of ['a', 'b', 'tg'].entries()) {
    const token = generateToken();
    devices[d][session] = token;
    ids[d] = 'aaaaaaaa-0000-4000-8000-00000000000' + (i + 1);
    if (d === 'tg') ids[d] = ids.a;
    else
      await db.query(
        "insert into users(id,handle,display_name,role,email,email_verified_at) values($1,$2,$2,'user',$3,now())",
        [ids[d], 'user_' + d, d + '@example.org'],
      );
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), ids[d]],
    );
    keys[d] = hashToken('push:' + token);
  }
  const state = async () =>
    (
      await db.query(
        `select
 (select jsonb_agg(jsonb_build_array(handle,push_notifications_enabled,release_notifications_enabled,muted_notifications) order by handle) from users) flags,
 (select jsonb_agg(jsonb_build_array(handle,session_hash=$1,endpoint,auth,p256dh,vapid_public_key) order by endpoint) from push_subscriptions join sessions on session_hash=token_hash join users on users.id=user_id) subs`,
        [hashToken(devices.a[session])],
      )
    ).rows;
  const check = async (d, status, fn, options = {}) => {
    const before = status >= 400 ? await state() : null;
    const result = await call(d, status, fn, {
      ...(status === 409 && { code: 'RESOURCE_CONFLICT' }),
      ...options,
    });
    if (before) assert.deepEqual(await state(), before);
    trace.at(-1).storage = await state();
    return result;
  };
  const settings = '/push-notifications/settings';
  const get = api(settings);
  const set = (enabled, sessionKey = keys.a) => api(settings, 'PATCH', { enabled, sessionKey });
  const put = (change = {}) =>
    api('/push-notifications/subscription', 'PUT', {
      ...subscription,
      sessionKey: keys.a,
      ...change,
    });
  const channel =
    (channel, enabled = false) =>
    () =>
      web.setNotificationChannel({ channel, enabled });
  const prefs = () => web.getReleaseNotificationSetting();
  if (db.database.startsWith('test_')) {
    const off = await check('a', 200, get);
    assert.equal(off.publicKey, null);
    assert.equal(off.subscribed, false);
    assert.equal(off.sessionKey, keys.a);
    trace.at(-1).body.data.sessionKey = 'a';
    await check('a', 503, put(), { code: 'UPSTREAM_UNAVAILABLE' });
    trace.at(-1).request.sessionKey = 'a';
    return trace;
  }
  for (const fn of [get, set(false), put(), prefs, channel('request.push')])
    await check('guest', 401, fn);
  for (const fn of [set(false), put(), channel('request.push')]) {
    await check('a', 403, fn, { noCsrf: true });
    await check('a', 403, fn, { cross: true });
  }
  const expected = {
    enabled: true,
    subscribed: false,
    accountKey: 'a@example.org',
    sessionKey: keys.a,
    publicKey: vapid.publicKey,
  };
  assert.deepEqual(await check('a', 200, get), expected);
  await check('a', 400, set(null));
  await check('a', 400, set(false, ''));
  await check('b', 409, set(false));
  await check('tg', 409, put());
  await check('a', 400, channel('invalid.site'));
  await check('a', 400, channel('request.push', 'false'));
  await check('a', 200, () => web.setReleaseNotificationSetting(false));
  await check('a', 200, channel('release.site'));
  await check('a', 200, channel('release.site'));
  assert.deepEqual(await check('a', 200, prefs), { enabled: false, muted: ['release.site'] });
  for (const endpoint of [
    'https://fcm.googleapis.com/bad\0path',
    'https://example.org',
    'https://fcm.googleapis.com.evil.org',
    'https://u@fcm.googleapis.com',
    'https://fcm.googleapis.com:8443',
    'https://fcm.googleapis.com/#a',
    'http://fcm.googleapis.com',
    'x'.repeat(2049),
  ])
    await check('a', 400, put({ endpoint }));
  await check('a', 400, put({ p256dh: 'a' }));
  await check('a', 400, put({ auth: 'x' }));
  await check('a', 200, set(false));
  await check('a', 204, put());
  await check('a', 204, put());
  assert.deepEqual(await check('a', 200, get), { ...expected, enabled: false, subscribed: true });
  await check(
    'b',
    204,
    put({ sessionKey: keys.b, endpoint: 'https://updates.push.services.mozilla.com/b' }),
  );
  await check('b', 409, put({ sessionKey: keys.b, auth: 'a'.repeat(22) }));
  await check('tg', 204, put({ sessionKey: keys.tg }));
  assert.equal((await check('a', 200, get)).subscribed, false);
  await check('a', 204, put());
  await check('a', 200, set(true));
  // Make a valid session expire while the write waits for its row lock.
  const hash = hashToken(devices.tg[session]);
  for (const action of [set(false, keys.tg), put({ sessionKey: keys.tg })]) {
    await db.query("update sessions set expires_at=now()+interval '1 second' where token_hash=$1", [
      hash,
    ]);
    await require('./postgres.cjs').connected(db.database, async (lock) => {
      await lock.query('begin');
      await lock.query('select from sessions where token_hash=$1 for update', [hash]);
      await Promise.all([
        check('tg', 409, action),
        (async () => {
          await lock.query('select pg_sleep(1.1)');
          const { rowCount } = await lock.query(
            'select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))',
          );
          await lock.query('commit');
          assert.equal(rowCount, 1);
        })(),
      ]);
    });
    await db.query("update sessions set expires_at=now()+interval '1 day' where token_hash=$1", [
      hash,
    ]);
  }
  const push = [],
    telegram = [],
    tabs = [];
  let hold,
    status = 201,
    botStatus = 200;
  const server = require('node:http').createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const bytes = Buffer.concat(parts);
    if (req.url === '/sendMessage') {
      telegram.push(JSON.parse(bytes));
      res.writeHead(botStatus).end('{"ok":true,"result":{}}');
      return;
    }
    const body = exports.decodePush(req, bytes);
    const { ttl } = req.headers;
    push.push({ url: req.url, ttl: Number(ttl), body });
    if (hold) await hold.promise;
    res.writeHead(status).end();
  });
  server.listen(3303, '127.0.0.1');
  await once(server, 'listening');
  const tab = async (d, state) => {
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
      origin,
      headers: { Cookie: session + '=' + devices[d][session] },
    });
    tabs.push(socket);
    socket.on('ping', () => assert.fail('Unexpected heartbeat during delivery'));
    const frames = [],
      notices = [];
    socket.on('message', (data) => {
      const s = data.toString();
      frames.push(s);
      if (s.startsWith('notice:')) notices.push(JSON.parse(s.slice(7)));
    });
    await once(socket, 'open');
    const send = async (s) => {
      socket.send(s);
      socket.ping();
      await once(socket, 'pong', { signal: AbortSignal.timeout(3000) });
    };
    await send(state);
    return { send, frames, notices };
  };
  try {
    await db.query(
      "insert into telegram_bot_accounts(user_id,chat_id,mode,enabled_at) values($1,'123','instant',now())",
      [ids.a],
    );
    const first = await tab('a', 'visible'),
      second = await tab('tg', 'focused');
    const request = api('/friends/' + ids.a + '/request', 'POST');
    await check('b', 403, request, { noCsrf: true });
    await check('b', 204, request);
    await until(() => second.notices.length === 1 && telegram.length === 1);
    const notice = second.notices[0];
    assert.equal(notice.title, 'Заявка в друзья');
    assert.equal(notice.sender.userId, ids.b);
    assert.deepEqual(first.frames, ['refresh']);
    await second.send('received:' + notice.id);
    await check('a', 204, api('/friends/' + ids.b + '/accept', 'POST'));
    await until(() => push.length === 1);
    assert.equal(push[0].body.title, 'Заявка в друзья принята');
    assert.equal(push[0].url, '/push/b');
    const movie = { mediaRef: 'tmdb:123', title: 'Movie', episode: null, control: 'all' };
    const command = async (d, path, body = {}, status = 204) => {
      const res = await http(base + '/rooms' + path, {
        method: 'POST',
        headers: {
          origin,
          Cookie: session + '=' + devices[d][session],
          'X-YaneMedia-CSRF': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, status);
      return status === 204 ? null : (await res.json()).data;
    };
    const room = async () => {
      const { id } = await command('b', '', movie, 201);
      await command('b', '/' + id + '/invite', { userId: ids.a }, 200);
      await command('b', '/' + id + '/end');
    };
    await db.query('insert into shared_watching(user_id) values($1)', [ids.a]);
    await second.send('watching:Movie\n\n' + JSON.stringify(movie));
    const read = async (d, path) =>
      (
        await (
          await http(base + path, {
            headers: { origin, Cookie: session + '=' + devices[d][session] },
          })
        ).json()
      ).data;
    const join = async () => {
      const { watchId } = (await read('b', '/friends/directory')).find((u) => u.userId === ids.a);
      await command('b', '/requests', { userId: ids.a, watchId });
      const [request] = (await read('a', '/rooms')).requests;
      await command('a', '/requests/' + request.id + '/reject');
    };
    await room();
    await until(() => second.notices.length === 2);
    const invite = second.notices[1];
    await first.send('received:' + invite.id);
    await second.send('received:other');
    await until(() => push.length === 2);
    assert.equal(push[1].body.tag, invite.id);
    assert(push[1].ttl > 0 && push[1].ttl <= 598);
    await second.send('received:' + invite.id);
    await first.send('hidden');
    await second.send('hidden');
    await join();
    await until(() => push.length === 3 && telegram.length === 3);
    assert.equal(push[2].body.title, 'Запрос на совместный просмотр');
    await check('a', 200, channel('invite.site'));
    await first.send('visible');
    await room();
    await until(() => telegram.length === 4);
    assert.equal(first.notices.length, 0);
    await first.send('hidden');
    await check('a', 200, channel('invite.push'));
    await room();
    await until(() => telegram.length === 5);
    await check('a', 200, channel('invite.push', true));
    // Delay the delivery lookup until the invitation has expired.
    await db.query('begin; lock table telegram_bot_accounts in access exclusive mode');
    await room();
    require('node:fs').writeFileSync('/fixture/clock', String(Date.now() + 601000));
    await db.query('commit');
    await until(() => telegram.length === 6);
    require('node:fs').unlinkSync('/fixture/clock');
    assert.equal(push.length, 3);
    await check('a', 200, set(false));
    await room();
    await until(() => telegram.length === 7);
    await check('a', 200, set(true));
    await check('a', 200, channel('invite.telegram'));
    status = 429;
    await room();
    await until(() => push.length === 4);
    assert.equal(push[3].url, '/push/tab');
    assert.equal(telegram.length, 7);
    await first.send('visible');
    await second.send('visible');
    const work = 'work_00000000-0000-4000-8000-000000000001';
    await require('./inbox.cjs')({
      db,
      check,
      ids,
      work,
      trace,
      http,
      base,
      origin,
      cookie: session + '=' + devices.a[session],
    });
    const root = await check('a', 201, () => web.createMediaComment(work, 'Root'));
    const reply = await check('b', 201, () =>
      web.createMediaComment(work, 'Reply', root.commentId),
    );
    await until(
      () =>
        first.notices.length === 1 && telegram.length === 8 && second.frames.includes('replies'),
    );
    const card = first.notices[0];
    await first.send('received:' + card.id);
    assert.equal(card.detail, 'Reply');
    assert(card.path.endsWith('#comment-' + reply.commentId));
    assert.equal(first.frames.at(-2), 'replies');
    assert.equal(second.notices.length, 2);
    assert.equal(
      (await db.query('select comment_id from comment_reply_notifications')).rows[0].comment_id,
      reply.commentId,
    );
    await first.send('hidden');
    await second.send('hidden');
    status = 410;
    hold = Promise.withResolvers();
    await room();
    await until(() => push.length === 5);
    await check('a', 204, put({ auth: Buffer.alloc(16, 1).toString('base64url') }));
    hold.resolve();
    hold = null;
    await wait(150);
    assert.equal((await check('a', 200, get)).subscribed, true);
    await check('a', 204, put());
    botStatus = 403;
    await join();
    await until(() => push.length === 6 && telegram.length === 9);
    await wait(150);
    assert.equal((await check('a', 200, get)).subscribed, false);
    assert.deepEqual((await db.query('select mode,enabled_at from telegram_bot_accounts')).rows, [
      { mode: 'off', enabled_at: null },
    ]);
    assert.equal((await db.query('select from push_deliveries')).rowCount, 0);
    assert.equal(push.length, 6);
    // Two hidden devices, one tag, no delivery to an expired session.
    status = 201;
    await check('a', 204, put());
    const other = 'https://web.push.apple.com/other';
    await check('tg', 204, put({ sessionKey: keys.tg, endpoint: other }));
    await room();
    await until(() => push.length === 8);
    assert.equal(push[6].body.tag, push[7].body.tag);
    assert.deepEqual(
      push
        .splice(6)
        .map((p) => p.url)
        .sort(),
      ['/push/other', '/push/tab'],
    );
    await db.query("update sessions set expires_at=now()-interval '1 second' where token_hash=$1", [
      hash,
    ]);
    await room();
    await until(() => push.length === 7);
    assert.equal(push[6].url, '/push/tab');
    assert.equal(telegram.length, 9);
    await check('a', 200, () => web.setReleaseNotificationSetting(true));
    await check('a', 200, channel('release.site', true));
    await require('./release-queue.cjs')({
      db,
      first,
      until,
      http,
      restart,
      trace,
      user: ids.a,
      push,
      status: (s) => (status = s),
    });
    trace.push({
      telegram,
      push: push.map(({ url, body, ttl }) => ({ url, body, ttl: ttl === 86400 ? ttl : 'room' })),
      notices: [notice, invite, card],
    });
  } finally {
    for (const ws of tabs) ws.terminate();
    server.close();
  }
  return JSON.parse(
    JSON.stringify(trace, (k, v) => {
      if (k === 'updatedAt') {
        assert(Number.isFinite(Date.parse(v)));
        return 'date';
      }
      if (k === 'sessionKey') return Object.keys(keys).find((d) => keys[d] === v) ?? 'invalid';
      if (k === 'tag' || k === 'id') return 'notice';
      if (typeof v === 'string') return v.replace(/media_comment_[a-f0-9-]+/g, 'comment');
      return v;
    }),
  );
};
