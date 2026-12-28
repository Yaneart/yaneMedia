const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { hashToken, isToken } = require('../../src/auth/token');
const web = require('/web.cjs');

module.exports = async function ({
  changeAddress,
  sessions,
  pilot,
  mode,
  http,
  rows,
  child,
  messages,
  devices,
  cookie,
  call,
  trace,
  base,
  origin,
  session,
  flow,
}) {
  const email = 'user@example.org',
    password = 'fixture-password',
    next = 'updated-password';
  const login = () => web.login({ email, password });
  const guest = (status, fn, options) => call('guest', status, fn, options);
  const a = (fn, status = 200, options) => call('a', status, fn, options);
  const tg = (fn, status = 200, options) => call('tg', status, fn, options);
  const last = () => trace.at(-1);
  const mails = () => messages.filter((x) => x.to);
  async function letter(index, to, path = '/verify-email') {
    assert.equal(mails().length, index + 1);
    const mail = mails()[index];
    const reset = path === '/reset-password';
    assert.equal(mail.to, to);
    const link = new URL(mail.text.split('\n').find((line) => line.startsWith(origin)));
    assert.equal(link.origin + link.pathname + link.search, origin + path);
    const token = new URLSearchParams(link.hash.slice(1)).get('token');
    assert(isToken(token));
    const table = reset ? 'password_reset_tokens' : 'email_verification_tokens';
    assert.equal(
      (
        await rows('select from ' + table + ' where token_hash=$1 and expires_at>now()', [
          hashToken(token),
        ])
      ).length,
      1,
    );
    last().mail = { to, path, subject: mail.subject };
    return token;
  }
  const patch = () => web.updateProfile({ handle: 'test_user', displayName: '  Test   User ' });
  const settings = () => web.updateProfileSettings({ ratingsVisibility: 'public' });
  const handle = () =>
    web.apiRequest('/profile/handle-availability?handle=test_user', { credentials: 'include' });
  const add = () => web.addEmail({ email: 'tg@example.org', password });
  const pin = '0123';
  const set = () => web.setKidsPin(pin, password);
  const verify = () => web.verifyKidsPin(pin, email);
  const remove = () => web.removeKidsPin(password);
  assert.deepEqual(await guest(200, web.me), { user: null });
  await guest(200, web.logout);
  for (const fn of [
    web.getPrivateProfile,
    patch,
    web.getProfileSettings,
    settings,
    handle,
    web.getKidsPinStatus,
    set,
    verify,
    remove,
    add,
    () => web.confirmAddedEmail({ token: 'x'.repeat(43) }),
    () => web.startTelegram('link'),
  ])
    await guest(401, fn);
  for (const options of [{ noCsrf: true }, { origin: 'https://other.example' }, { cross: true }])
    await guest(403, login, options);
  const register = () => web.register({ email, password, displayName: 'Test' });
  await guest(400, () => web.register({ email: 'bad', password, displayName: 'Test' }));
  await guest(201, register, { origin: null });
  const first = await letter(0, email);
  await guest(409, register, { code: 'EMAIL_VERIFICATION_REQUIRED' });
  await guest(403, login, { direct: true });
  await rows("update email_verification_tokens set created_at=now()-interval '2 minutes'");
  await guest(200, () => web.resendVerification({ email }));
  const token = await letter(1, email);
  await guest(400, () => web.verifyEmail({ token: first }));
  await guest(200, () => web.verifyEmail({ token }));
  await guest(400, () => web.verifyEmail({ token }));
  await guest(401, () => web.login({ email, password: next }));
  const user = (await a(login)).user;
  assert.equal(user.email, email);
  assert(!('canManagePlaybackAds' in user));
  assert.deepEqual(await call('b', 200, login), { user });
  assert.deepEqual(await a(web.me), { user });
  const [{ id }] = await rows('select id from users');
  for (const jar of [devices.a, devices.b])
    assert.equal(
      (
        await rows('select from sessions where user_id=$1 and token_hash=$2', [
          id,
          hashToken(jar[session]),
        ])
      ).length,
      1,
    );
  assert.notEqual(devices.a[session], devices.b[session]);
  if (sessions) {
    assert.deepEqual(await a(web.me, 200, { direct: true }), { user });
    const current = devices.a[session];
    devices.a[session] = 'malformed';
    assert.deepEqual(await a(web.me, 200, { denied: true }), { user: null });
    devices.a[session] = current;
    assert.deepEqual(await a(web.me, 200, { origin: 'https://other.example' }), { user });
    await rows('update users set email_verified_at=null where id=$1', [id]);
    assert.deepEqual(await a(web.me, 200, { denied: true }), { user: null });
    await rows(
      "update users set email_verified_at=now(), banned_at=now(), banned_until=now()+interval '1 hour' where id=$1",
      [id],
    );
    assert.deepEqual(await a(web.me, 200, { denied: true }), { user: null });
    await rows("update users set banned_until=now()-interval '1 minute' where id=$1", [id]);
    assert.deepEqual(await a(web.me), { user });
    await rows('update users set banned_until=null where id=$1', [id]);
  }
  await rows('update users set banned_at=now() where id=$1', [id]);
  assert.equal((await a(web.me)).user, null);
  await a(patch, 401);
  await rows('update users set banned_at=null where id=$1', [id]);
  await a(patch, 403, { noCsrf: true });
  await a(() => web.updateProfile({ role: 'admin' }), 400);
  assert.equal((await a(patch)).handle, 'test_user');
  const profile = await a(web.getPrivateProfile);
  assert.equal(profile.displayName, 'Test User');
  assert.deepEqual(await a(handle), { handle: 'test_user', available: true });
  assert.deepEqual(profile.counts, { reviews: 0, comments: 0, ratings: 0, favorites: 0 });
  assert.deepEqual(profile.remainingChanges, { displayName: 1, handle: 1 });
  assert.equal((await a(web.getProfileSettings)).ratingsVisibility, 'private');
  await a(settings);
  assert.equal((await a(web.getProfileSettings)).ratingsVisibility, 'public');
  assert.equal((await a(web.getKidsPinStatus)).configured, false);
  assert.equal((await a(set)).configured, true);
  await a(() => web.verifyKidsPin('4567', email), 403, { code: 'KIDS_PIN_INVALID' });
  await a(verify);
  assert.equal((await a(remove)).configured, false);
  await require('./profile.cjs')({ a, rows, id, email, password, sessions, pilot });
  assert.deepEqual(await guest(200, web.getTelegramStatus), { enabled: true });
  async function telegram(device, kind, destination, invalid = false) {
    const { url } = await call(device, 200, () => web.startTelegram(kind, '/profile', 'profile'));
    const auth = new URL(url);
    assert.equal(auth.origin + auth.pathname, 'https://oauth.telegram.org/auth');
    assert.equal(auth.searchParams.get('redirect_uri'), origin + '/api/v1/auth/telegram/callback');
    const state = auth.searchParams.get('state');
    assert(isToken(state) && isToken(auth.searchParams.get('code_challenge')));
    assert(devices[device][flow]);
    last().body = { data: { provider: auth.origin } };
    const callback = (value, redirect) =>
      call(device, 303, () => fetch(base + '/auth/telegram/callback?code=fixture&state=' + value), {
        redirect,
        denied: redirect.includes('error') || redirect.includes('conflict'),
      });
    if (invalid) {
      await callback('invalid', '/login?telegram=error');
      assert.deepEqual(last().changes, []);
      assert.deepEqual(last().db, trace.at(-2).db);
    }
    await callback(state, destination);
    assert.deepEqual(
      last().changes,
      kind === 'login'
        ? [
            [flow, false],
            [session, true],
          ]
        : [[flow, false]],
    );
    assert(!devices[device][flow]);
  }
  await telegram('tg', 'login', '/profile?telegramIntent=profile', true);
  const account = (await tg(web.me)).user;
  assert.equal(account.email, null);
  assert.equal(
    account.accountKey,
    (await rows('select id from users where registered_with_telegram'))[0].id,
  );
  assert.equal((await tg(web.getKidsPinStatus)).email, null);
  if (sessions) {
    await tg(verify, pilot ? 401 : 429, { difference: true });
    console.log('second account behind proxy', pilot ? 401 : 429);
  }
  await tg(remove, 403, { code: 'KIDS_PASSWORD_INVALID' });
  await tg(set, 403, { code: 'KIDS_PASSWORD_INVALID' });
  await telegram('a', 'link', '/profile?telegram=conflict');
  await tg(add);
  const pending = await letter(2, 'tg@example.org', '/verify-email?add=1');
  const confirm = () => web.confirmAddedEmail({ token: pending });
  await a(confirm, 400);
  await tg(confirm);
  const linked = (await tg(web.me)).user;
  assert.equal(linked.email, 'tg@example.org');
  assert.equal(linked.accountKey, account.accountKey);
  assert.equal((await tg(handle)).available, false);
  await tg(patch, 409, { code: 'HANDLE_TAKEN' });
  if (sessions)
    await require('./profile.cjs').limits({
      a,
      rows,
      id,
      pilot,
      patch,
      settings,
      set,
      remove,
      handle,
    });
  const ban = () =>
    web.apiRequest('/admin/users/' + id + '/account-ban', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
      body: JSON.stringify({ decision: 'fixture', banned: true }),
    });
  await tg(ban, 403);
  await rows("update users set role='admin' where registered_with_telegram");
  assert.deepEqual((await tg(web.me)).user, { ...linked, canManagePlaybackAds: true });

  // Public has the real room and voice listeners. Keep invitation codes out of the trace.
  let room;
  if (mode === 'public') {
    const response = await http(base + '/rooms', {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie(devices.a),
        'X-YaneMedia-CSRF': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ control: 'owner', episode: null, mediaRef: 'tmdb:1' }),
    });
    assert.equal(response.status, 201);
    room = (await response.json()).data.id;
    assert(room);
  }
  const voice = [];
  async function socket(jar, join = false) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
      origin,
      headers: { cookie: cookie(jar) },
    });
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
    const closed = once(ws, 'close');
    if (room && join) {
      ws.on('message', (bytes) => {
        const event = JSON.parse(bytes.toString());
        if (event.room === room) voice.push(event.type);
      });
      ws.send(JSON.stringify({ room, type: 'join' }));
      await once(ws, 'message', { signal: AbortSignal.timeout(3000) });
      assert.equal(voice.at(-1), 'ready');
    }
    return { ws, closed };
  }
  let version = 1;
  async function stream() {
    if (mode === 'home')
      await rows(
        `insert into torrent_sessions(session_id,owner_id,state,expires_at,idle_expires_at)
      values('torrent_session_1234567890123456789012',$1,'ready',now()+interval '1 hour',now()+interval '1 hour')
      on conflict(session_id) do update set state='ready',cleanup_after=null`,
        [id],
      );
  }
  let disconnects = 0;
  async function revoked(sockets, remaining, logout = false) {
    // Logout is synchronous. Reset and ban rely on the next session check.
    if (!logout) child.send('heartbeat');
    for (const { ws, closed } of sockets) {
      if (ws.readyState !== WebSocket.CLOSED)
        await once(ws, 'close', { signal: AbortSignal.timeout(3000) });
      assert.equal((await closed)[0], 4001);
    }
    if (room) {
      assert.deepEqual(voice, ['ready', 'ended']);
      last().voice = voice.splice(0);
    }
    const signals = messages.filter((x) => x.hash);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].hash, logoutHash);
    // FriendsSocket.remove and the close handler both emit disconnect.
    disconnects += sockets.length * 2;
    for (let i = 0; i < 100 && messages.filter((x) => x.disconnect).length < disconnects; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    last().disconnects = messages.filter((x) => x.disconnect).length;
    assert.equal(last().disconnects, disconnects);
    last().signals = signals.length;
    assert.equal((await rows('select from sessions where user_id=$1', [id])).length, remaining);
    if (mode === 'home')
      assert.deepEqual(
        await rows('select state,version,cleanup_after is not null cleanup from torrent_sessions'),
        [{ state: 'stopping', version: ++version, cleanup: true }],
      );
  }
  // Fail at COMMIT, after the writes but before any logout signal can escape.
  const [operation, table] =
    mode === 'home' ? ['update', 'torrent_sessions'] : ['delete', 'sessions'];
  // nextval survives rollback, so an unrelated 500 cannot pass this check.
  await rows('create sequence revoke_failures');
  let failures = 0;
  await rows(`create function fail_revoke() returns trigger language plpgsql as $$
    begin
      perform nextval('revoke_failures');
      raise exception 'fixture rollback';
    end $$`);
  async function rollback(device, action, sockets) {
    await rows(`create constraint trigger fail_revoke after ${operation} on ${table}
      deferrable initially deferred for each row execute function fail_revoke()`);
    try {
      await call(device, 500, action);
    } finally {
      await rows('drop trigger fail_revoke on ' + table);
    }
    assert.deepEqual(await rows('select last_value::int from revoke_failures where is_called'), [
      { last_value: ++failures },
    ]);
    for (const { ws } of sockets) {
      const pong = once(ws, 'pong', { signal: AbortSignal.timeout(3000) });
      ws.ping();
      await pong;
    }
    assert.equal(messages.filter((x) => x.disconnect).length, disconnects);
    if (room) assert.deepEqual(voice, ['ready']);
    for (const owner of ['a', 'b'])
      assert.equal((await call(owner, 200, web.me)).user.email, email);
  }
  for (const options of [
    { origin: 'https://other.example', headers: { cookie: cookie(devices.a) } },
    { headers: { cookie: cookie(devices.a) } },
    { origin },
  ]) {
    const denied = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', options);
    const [, response] = await once(denied, 'unexpected-response', {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.statusCode, 403);
    response.resume();
  }
  const one = await socket(devices.a, true),
    two = await socket(devices.b);
  const oldCookie = devices.a[session];
  const logoutHash = hashToken(oldCookie);
  await stream();
  if (sessions) {
    for (const options of [
      { noCsrf: true },
      { origin: 'https://other.example' },
      { cross: true },
    ]) {
      await a(web.logout, 403, options);
      assert.equal(one.ws.readyState, WebSocket.OPEN);
      assert.equal(two.ws.readyState, WebSocket.OPEN);
      assert(!messages.some((x) => x.disconnect));
      if (room) assert.deepEqual(voice, ['ready']);
    }
  }
  await rollback('a', web.logout, [one, two]);
  await a(web.logout);
  await revoked([one], 1, true);
  assert.equal(two.ws.readyState, WebSocket.OPEN);
  assert.equal((await a(web.me)).user, null);
  if (sessions) {
    devices.a[session] = oldCookie;
    assert.deepEqual(await a(web.me, 200, { denied: true }), { user: null });
    delete devices.a[session];
  }
  assert.equal((await call('b', 200, web.me)).user.email, email);
  await a(login);
  const three = await socket(devices.a, true);
  async function request(email) {
    const start = performance.now();
    const result = await guest(200, () => web.requestPasswordReset({ email }));
    assert(performance.now() - start >= 490);
    return result;
  }
  const hidden = await request('nobody@example.org');
  assert.deepEqual(hidden, { success: true });
  assert.equal(mails().length, 3);
  assert.deepEqual(await request(email), hidden);
  const resetToken = await letter(3, email, '/reset-password');
  const reset = () => web.resetPassword({ token: resetToken, password: next });
  await stream();
  assert.deepEqual(await request(email), hidden);
  assert.equal(mails().length, 4);
  await rows("update password_reset_tokens set expires_at=now()-interval '1 second'");
  await guest(400, reset);
  await rows("update password_reset_tokens set expires_at=now()+interval '1 hour'");
  await rollback('guest', reset, [two, three]);
  await guest(200, reset);
  await revoked([two, three], 0);
  if (sessions) {
    for (const device of ['a', 'b'])
      assert.deepEqual(await call(device, 200, web.me, { denied: true }), { user: null });
  }
  await guest(400, reset);
  await a(web.getPrivateProfile, 401);
  await call('b', 401, web.getPrivateProfile);
  await guest(429, login);
  // The first source IP exhausted its five logins. Exercise a separate bucket.
  changeAddress();
  if (sessions) await guest(429, login, { forwarded: '192.0.2.1' });
  assert.deepEqual(await request('tg@example.org'), hidden);
  assert.deepEqual(await request('tg@example.org'), hidden);
  assert.equal(messages.filter((x) => x.rejected).length, 1);
  assert.equal(
    (
      await rows(
        'select from password_reset_tokens t join users u on u.id=t.user_id where u.registered_with_telegram',
      )
    ).length,
    1,
  );
  await guest(401, login);
  const updated = () => web.login({ email, password: next });
  await a(updated);
  await call('b', 200, updated);
  await rows("update sessions set expires_at=now()-interval '1 minute' where token_hash=$1", [
    hashToken(devices.b[session]),
  ]);
  assert.equal((await call('b', 200, web.me)).user, null);
  assert.equal((await rows('select from sessions where user_id=$1', [id])).length, 1);
  await call('b', 200, updated);
  const four = await socket(devices.a, true);
  await stream();
  const five = await socket(devices.b);
  await rollback('tg', ban, [four, five]);
  await tg(ban, 204);
  await revoked([four, five], 0);
  assert.deepEqual(await rows('select action, subject_user_id from moderation_events'), [
    { action: 'account_ban', subject_user_id: id },
  ]);
  for (const owner of ['a', 'b'])
    assert.deepEqual(await call(owner, 200, web.me, { denied: true }), { user: null });
  assert.deepEqual((await tg(web.me)).user, { ...linked, canManagePlaybackAds: true });
  await a(patch, 401);
  await guest(403, updated, { code: 'ACCOUNT_BANNED' });
  await guest(429, updated);
  assert.equal(mails().length, 4);
};
