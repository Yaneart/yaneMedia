const assert = require('node:assert/strict');
const { spawn, fork, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { existsSync, readFileSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const { connect } = require('node:tls');
const { Agent } = require('undici');
const { WebSocket } = require('ws');
const { prepare, connected } = require('./postgres.cjs');
const web = require('/web.cjs');
const { provider } = require('./telegram.cjs');

const rollback = process.argv[2] === '--rollback' && require('./rollback.cjs');
const origin = 'https://127.0.0.1:8443';
const base = origin + '/api/v1';
const ca = readFileSync('/smtp/cert.pem');
const clients = [2, 3].map((n) => new Agent({ connect: { ca }, localAddress: '127.0.0.' + n }));
const env = {
  ...process.env,
  NODE_ENV: 'production',
  FRONTEND_ORIGIN: origin,
  PORT: '3100',
  MEDIA_ASSETS_ROOT: '/fixture/media',
  PROFILE_ASSETS_ROOT: '/fixture/profile',
  PLAYBACK_AD_VIDEOS_ROOT: '/fixture/ads',
  AUTH_PROXY_KEY: randomBytes(32).toString('hex'),
  TELEGRAM_CLIENT_ID: '123',
  TELEGRAM_CLIENT_SECRET: 'fixture',
  TELEGRAM_REDIRECT_URI: base + '/auth/telegram/callback',
  SSL_CERT_FILE: '/smtp/cert.pem',
  NODE_EXTRA_CA_CERTS: '/smtp/cert.pem',
};
// Open only the paths exercised here while ten-minute write limits drain.
const short =
  '/api/v1/auth/* /api/v1/rooms /api/v1/rooms/* /api/v1/friends/live /api/v1/favorites /api/v1/media/north/availability/stream';
const config = ['--config', 'test/contracts/Ingress.Caddyfile', '--adapter', 'caddyfile'];
const csrf = { 'x-yanemedia-csrf': '1', 'content-type': 'application/json' };
const timeout = () => ({ signal: AbortSignal.timeout(8000) });
async function until(fn) {
  for (let i = 0; !(await fn()); i++) {
    assert(i < 200, String(fn));
    await wait(100);
  }
}
async function call(
  path,
  status,
  cookie = '',
  body,
  headers = {},
  client = 0,
  method = body ? 'POST' : 'GET',
) {
  const r = await fetch(base + path, {
    ...timeout(),
    method,
    redirect: 'manual',
    dispatcher: clients[client],
    headers: { connection: 'close', origin, cookie, ...(body && csrf), ...headers },
    body: JSON.stringify(body),
  });
  assert.equal(r.status, status, path + ' ' + r.status);
  if (status === 503 || (path.startsWith('/auth/') && method !== 'OPTIONS'))
    assert.equal(r.headers.get('cache-control'), 'no-store', path);
  if (status === 429 || status === 503) assert(Number(r.headers.get('retry-after')) > 0);
  return r;
}
function secure(r, name) {
  const value = r.headers.getSetCookie().find((c) => c.startsWith(name + '='));
  assert(value, name);
  const [cookie, ...attributes] = value.split(/;\s*/);
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/'])
    assert(attributes.includes(flag), name + ' ' + flag);
  assert(!attributes.some((attribute) => /^domain\s*=/i.test(attribute)));
  return cookie;
}
async function socket(cookie) {
  const ws = new WebSocket(base.replace('https:', 'wss:') + '/friends/live', {
    origin,
    ca,
    headers: { cookie },
  });
  await once(ws, 'open', timeout());
  ws.ping();
  await once(ws, 'pong', timeout());
  return ws;
}

async function blockedLogin(status) {
  const http = global.fetch;
  global.fetch = (url, init) => {
    assert.equal(url, 'http://127.0.0.1:3100/api/v1/auth/login');
    assert.equal(init.credentials, 'include');
    return http(base + '/auth/login', {
      ...init,
      ...timeout(),
      headers: { ...init.headers, origin, connection: 'close' },
      dispatcher: clients[0],
    });
  };
  try {
    await assert.rejects(web.login({}), (e) => e.status === status && e.retryAfterMs > 0);
  } finally {
    global.fetch = http;
  }
}

async function slowRequest(body) {
  const socket = connect({ host: '127.0.0.1', port: 8443, ca });
  await once(socket, 'secureConnect', timeout());
  const start = performance.now();
  let reply = '';
  socket.on('data', (chunk) => {
    reply += chunk;
  });
  socket.write(
    'POST /api/v1/auth/login HTTP/1.1\r\nHost: 127.0.0.1:8443\r\nConnection: close\r\n' +
      (body
        ? 'X-YaneMedia-CSRF: 1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{'
        : 'X-Test: '),
  );
  await once(socket, 'close', { signal: AbortSignal.timeout(35000) });
  const elapsed = performance.now() - start;
  console.log('timeout ms', elapsed, reply.slice(0, 24));
  assert(Math.abs(elapsed - (body ? 30000 : 10000)) < 4000);
  assert(!reply.startsWith('HTTP/1.1 2'));
}

async function check(db) {
  const devices = {};
  const session = 'yanemedia_session';
  await require('./friend-users.cjs')(db, devices, session);
  const cookie = (k) => session + '=' + devices[k][session];
  const codes = new Map();
  const issuer = provider(origin, codes);
  await once(issuer, 'listening');
  let owner,
    flow,
    previous,
    oauth,
    resume = 0;
  const caddy = spawn('caddy', ['run', ...config], {
    env: { ...env, PHASE: 'initial', OPEN: '/unused' },
    stdio: 'inherit',
  });
  function reload(PHASE, OPEN) {
    execFileSync('caddy', ['reload', ...config], { env: { ...env, PHASE, OPEN }, stdio: 'pipe' });
  }
  try {
    if (rollback) await rollback.setup(db, env, origin, until);
    for (const [i, name] of ['nest', 'axum', 'rollback'].entries()) {
      const axum = i === 1;
      if (rollback) rollback.begin();
      owner = axum
        ? spawn('/public-server', [], { env, stdio: 'inherit' })
        : fork(require.resolve('../../src/main.ts'), [], { env });
      await until(async () => {
        assert(owner.exitCode === null && caddy.exitCode === null);
        return (
          await fetch('http://127.0.0.1:3100/api/v1/health', {
            headers: { connection: 'close' },
          }).catch(() => null)
        )?.ok;
      });
      if (axum) {
        // Linux encodes 127.0.0.1:3100 as 0100007F:0C1C.
        const listeners = ['/proc/net/tcp', '/proc/net/tcp6']
          .filter(existsSync)
          .flatMap((file) => readFileSync(file, 'utf8').trim().split('\n').slice(1))
          .map((line) => line.trim().split(/\s+/))
          .filter((cols) => cols[3] === '0A' && cols[1].endsWith(':0C1C'));
        assert.deepEqual(
          listeners.map((cols) => cols[1]),
          ['0100007F:0C1C'],
        );
      }
      const open = i
        ? short +
          (rollback
            ? ' /api/v1/media/assets/poster/* /api/v1/media/catalog/* /api/v1/media/unknown-work/availability/stream'
            : '')
        : '*';
      if (i) {
        await blockedLogin(503);
        await wait(resume - performance.now());
      }
      reload(name, open);
      if (i) {
        await call('/profile/settings', 503, cookie('a'), {}, {}, 0, 'PATCH');
        await call('/profile/avatar', 503, cookie('a'), {}, {}, 0, 'DELETE');
        await call('/media/north/reviews', 503, cookie('a'), {});
      }
      const me = async (c) => (await (await call('/auth/me', 200, c)).json()).data.user;
      if (flow) {
        const r = await call(
          '/auth/telegram/callback?code=' + i + '&state=' + flow.state,
          303,
          flow.cookie,
        );
        assert.equal(r.headers.get('location'), origin + '/movie');
        assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
        assert(!codes.has(String(i)));
        if (oauth) assert(await me(oauth));
        oauth = secure(r, session);
        assert(await me(oauth));
        await call(previous, 404, cookie('a'));
        assert.equal(await me(cookie(i === 1 ? 'b' : 'c')), null);
      }
      const pre = await call(
        '/auth/logout',
        204,
        '',
        undefined,
        {
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'x-yanemedia-csrf',
        },
        0,
        'OPTIONS',
      );
      assert.equal(pre.headers.get('access-control-allow-origin'), origin);
      assert.equal(pre.headers.get('access-control-allow-credentials'), 'true');
      assert.equal(pre.headers.get('access-control-allow-headers'), 'x-yanemedia-csrf');
      const head = await call('/auth/me', 200, cookie('a'), undefined, {}, 0, 'HEAD');
      assert.equal(await head.text(), '');
      assert.equal(head.headers.get('x-phase'), name);
      for (const h of [
        { 'x-yanemedia-csrf': '0' },
        { origin: 'https://other.test' },
        { 'sec-fetch-site': 'cross-site' },
      ])
        await call('/auth/logout', 403, cookie('a'), {}, h);
      assert(await me(cookie('a')));
      const start = await call('/auth/telegram/start', 200, '', {
        mode: 'login',
        returnTo: '/movie',
      });
      const params = new URL((await start.json()).data.url).searchParams;
      flow = { cookie: secure(start, '__Host-yanemedia_telegram'), state: params.get('state') };
      codes.set(String(i + 1), { challenge: params.get('code_challenge'), claims: {} });
      const login = (n, status, ip = 0) =>
        call(
          '/auth/login',
          status,
          '',
          {},
          { 'x-forwarded-for': '192.0.2.' + n, 'x-yanemedia-proxy': 'spoof' },
          ip,
        );
      for (let n = 1; n <= 5; n++) await login(n, 400);
      await login(6, 429);
      await login(7, axum ? 400 : 429, 1);
      console.log(name, 'TLS, OAuth, CSRF, HEAD, OPTIONS, limits passed');
      if (rollback) await rollback.phase(db, owner.pid, name, cookie('a'), clients[0], until);
      const ws = await socket(cookie('a'));
      const room = (
        await (
          await call('/rooms', 201, cookie('a'), {
            mediaRef: 'work_00000000-0000-4000-8000-000000000001',
            episode: null,
            control: 'owner',
          })
        ).json()
      ).data;
      previous = '/rooms/' + room.id;
      if (i < 2) {
        const victim = cookie(i ? 'c' : 'b');
        const revoke = await socket(victim);
        await db.query('begin; lock table media_works, favorites in access exclusive mode');
        const active = Promise.all([
          call('/favorites', 200, victim).then((r) => r.json()),
          call('/media/north/availability/stream', 200, victim).then((r) => {
            assert.match(r.headers.get('content-type'), /text\/event-stream/);
            assert.match(r.headers.get('cache-control'), /no-store/);
            return r.text();
          }),
        ]);
        await until(
          async () =>
            (
              await db.query(
                "select count(distinct relation)::int n from pg_locks where not granted and relation in ('media_works'::regclass,'favorites'::regclass)",
              )
            ).rows[0].n >= 2,
        );
        const closed = once(revoke, 'close', timeout());
        await call('/auth/logout', 200, victim, {});
        assert.equal((await closed)[0], 4001);
        assert.equal(await me(victim), null);
        await call('/favorites', 401, victim);
        const disconnected = once(ws, 'close', timeout());
        reload(name + '-reload', open);
        assert.equal((await disconnected)[0], 1001);
        await db.query('commit');
        const [http, sse] = await active;
        assert.deepEqual(http.data, { mediaRefs: [] });
        assert.match(sse, /event: error/);
        await call(previous, 200, cookie('a'));
        await blockedLogin(429);
        if (axum) await Promise.all([slowRequest(false), slowRequest(true)]);
        const next = await socket(cookie('a'));
        const end = once(next, 'close', timeout());
        if (rollback)
          await rollback.pause(ca, cookie('a'), () => reload(name + '-paused', '/unused'));
        else reload(name + '-paused', '/unused');
        assert.equal((await end)[0], 1001);
        await blockedLogin(503);
        await call('/rooms', 503, cookie('a'));
      } else ws.close();
      const stopped = once(owner, 'exit', { signal: AbortSignal.timeout(15000) });
      // Simulate process loss after the gate closed and the write committed.
      const crash = rollback && axum;
      owner.kill(crash ? 'SIGKILL' : 'SIGTERM');
      assert.deepEqual(
        await stopped,
        crash ? [null, 'SIGKILL'] : axum ? [0, null] : [null, 'SIGTERM'],
      );
      resume = performance.now() + 61000;
      console.log(name, 'stopped, room and connection checks passed');
    }
  } finally {
    if (rollback) rollback.close();
    owner?.kill('SIGKILL');
    caddy.kill();
    issuer.closeAllConnections();
    issuer.close();
    await Promise.all(clients.map((c) => c.destroy()));
  }
}
prepare().then(() => connected('pilot', check));
