const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');
const { Agent } = require('undici');
const { WebSocket } = require('ws');
const { hashPassword } = require('../../src/auth/password');
const web = require('/web.cjs');

module.exports = async function ({
  mode,
  rows,
  call,
  devices,
  session,
  cookie,
  children,
  key,
  proxy,
  origin,
  http,
}) {
  const otherIp = new Agent({ localAddress: '127.0.0.2' });
  const gate = require('./auth-gate.cjs')(rows, origin);
  gate.listen(3300, '127.0.0.1');
  await once(gate, 'listening');
  try {
    await rows('create extension pg_stat_statements');
    const email = 'user@example.org',
      password = 'fixture-password';
    const [{ id }] = await rows(
      `insert into users(email,email_verified_at,password_hash,handle,display_name)
    values ($1,now(),$2,'test_user','Test') returning id`,
      [email, await hashPassword(password)],
    );
    await rows(`insert into users(email,email_verified_at,password_hash,handle,display_name)
    select 'admin@example.org',now(),password_hash,'admin_user','Admin' from users`);
    let owner = 'nest';
    function reload(next) {
      execFileSync('caddy', ['reload', '--config', 'test/contracts/Caddyfile'], {
        env: { ...process.env, AUTH_PROXY_KEY: key, PILOT: 'switch-' + next },
        stdio: 'ignore',
      });
      owner = next;
    }
    const request = (device, fn, status = 200, options = {}) =>
      call(device, status, fn, { owner, ...options });
    const login = () => web.login({ email, password });
    const invalidPin = () => web.verifyKidsPin('9999', email);
    const settings = () => web.updateProfileSettings({ ratingsVisibility: 'public' });
    const handle = () =>
      web.apiRequest('/profile/handle-availability?handle=test_user', { credentials: 'include' });
    const me = (device) => request(device, web.me, 200, { denied: true });
    const socket = async () => {
      const ws = new WebSocket(proxy.replace('http:', 'ws:') + '/friends/live', {
        origin,
        headers: { cookie: cookie(devices.a) },
      });
      await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
      const pong = once(ws, 'pong', { signal: AbortSignal.timeout(3000) });
      ws.ping();
      await pong;
      return ws;
    };
    async function measure(phase) {
      const samples = [];
      for (let i = -3; i < 40; i++) {
        if (i === 0) await rows('select pg_stat_statements_reset()');
        const start = performance.now();
        const res = await http(proxy + '/auth/me', {
          headers: { origin, cookie: cookie(devices.a) },
          signal: AbortSignal.timeout(3000),
        });
        const body = await res.json();
        if (i >= 0) samples.push(performance.now() - start);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('x-pilot-owner'), owner);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.deepEqual(body.data, user);
      }
      const [{ calls }] = await rows(`select sum(calls)::int calls from pg_stat_statements
      where dbid=(select oid from pg_database where datname=current_database()) and query not like '%pg_stat_statements%'`);
      assert(calls >= 40);
      const pid = children[owner === 'nest' ? 0 : 1].pid;
      const rss = readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1];
      console.log(
        mode,
        phase,
        'me 40/40 p95 ms',
        samples.sort((a, b) => a - b)[37].toFixed(2),
        'RSS KiB',
        rss,
        'SQL',
        calls,
      );
    }
    reload('nest');
    const guestEmail = async () => {
      for (let i = 0; i < 2; i++)
        await request('guest', () => web.addEmail({ email, password }), 401);
      for (let i = 0; i < 3; i++)
        await request('guest', () => web.confirmAddedEmail({ token: 'x'.repeat(43) }), 401);
    };
    await guestEmail();
    const user = await request('a', login);
    assert.equal(user.user.email, email);
    await request('tg', () => web.login({ email: 'admin@example.org', password }));
    const ban = () =>
      web.apiRequest('/admin/users/' + id + '/account-ban', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body: JSON.stringify({ decision: 'fixture', banned: true }),
      });
    await request('tg', ban, 403);
    await request('a', () => web.setKidsPin('0123', password));
    for (let i = 0; i < 2; i++) await request('a', invalidPin, 403, { code: 'KIDS_PIN_INVALID' });
    await request('a', settings, 403, { noCsrf: true });
    for (let i = 0; i < 2; i++) await request('a', handle);
    for (let i = 0; i < 4; i++) await request('a', settings);
    await measure('before');
    const first = await socket();
    const closed = once(first, 'close', { signal: AbortSignal.timeout(5000) });
    reload('axum');
    await closed;
    assert.deepEqual(await me('a'), user);
    const second = await socket();
    await guestEmail();
    assert.deepEqual(await request('b', login), user);
    assert.notEqual(devices.a[session], devices.b[session]);
    await measure('pilot');
    await request('b', settings, 403, { noCsrf: true });
    for (let i = 0; i < 3; i++)
      await request('b', invalidPin, 403, { code: 'KIDS_PIN_INVALID', dispatcher: otherIp });
    await request('a', invalidPin, 429, { owner: 'gate' });
    for (let i = 0; i < 3; i++) await request('b', handle);
    await request('a', handle, 429, { owner: 'gate' });
    const token = devices.a[session];
    devices.a[session] = '"' + token + '"';
    assert.deepEqual(await me('a'), user);
    await request('a', handle, 429, { owner: 'gate' });
    devices.a[session] = token;
    await request('tg', handle);
    for (let i = 0; i < 5; i++) await request('b', settings);
    const old = devices.b[session];
    await request('b', web.logout, 200, { owner: 'nest' });
    devices.b[session] = old;
    assert.deepEqual(await me('b'), { user: null });
    assert.deepEqual(await request('guest', login), user);
    const disconnected = once(second, 'close', { signal: AbortSignal.timeout(5000) });
    reload('nest');
    await disconnected;
    assert.deepEqual(await me('b'), { user: null });
    assert.deepEqual(await me('guest'), user);
    assert.deepEqual(await me('a'), user);
    const third = await socket();
    const done = once(third, 'close', { signal: AbortSignal.timeout(3000) });
    third.close();
    await done;
    await measure('rollback');
    await request('guest', invalidPin, 429, { owner: 'gate' });
    await request('guest', settings, 403, { noCsrf: true });
    await request('a', settings);
    await request('guest', settings, 429, { owner: 'gate' });
    await request('guest', handle, 429, { owner: 'gate' });
    await request('b', login);
    await request('b', login, 429, { owner: 'gate', forwarded: '192.0.2.4' });
    await rows("update users set role='admin' where handle='admin_user'");
    await request('tg', ban, 204);
    assert.deepEqual(await rows('select action,subject_user_id from moderation_events'), [
      { action: 'account_ban', subject_user_id: id },
    ]);
    assert.deepEqual(await rows('select from sessions where user_id=$1', [id]), []);
    for (const device of ['a', 'b', 'guest']) assert.deepEqual(await me(device), { user: null });
    reload('axum');
    for (const device of ['a', 'b', 'guest']) assert.deepEqual(await me(device), { user: null });
    await request('a', web.getPrivateProfile, 401);
    await request('a', login, 403, { dispatcher: otherIp, code: 'ACCOUNT_BANNED' });
    reload('nest');
    assert.deepEqual(await me('a'), { user: null });
    const rust = children[1];
    const stopped = once(rust, 'exit', { signal: AbortSignal.timeout(5000) });
    assert(rust.kill());
    await stopped;
    assert.equal((await me('tg')).user.email, 'admin@example.org');
    console.log(mode, 'auth switch and rollback passed');
  } finally {
    gate.close();
    await otherIp.close();
  }
};
