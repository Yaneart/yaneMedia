const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Agent } = require('undici');
const { readFileSync } = require('node:fs');
const { promisify } = require('node:util');
const { execFile, spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { setTimeout: wait } = require('node:timers/promises');
const { answer } = require('./external-fetch.cjs');
const dispatcher = new Agent({ connect: { ca: readFileSync('/smtp/cert.pem') } });
const request = global.fetch;
exports.http = (url, init) => request(url, { ...init, dispatcher });
exports.settings = {
  TEST_DISCOVERY: '1',
  TMDB_API_KEY: 'fixture-only-key',
  MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
  JACRED_BASE_URL: 'http://127.0.0.1:3401',
  JACRED_FALLBACK_URLS: 'http://127.0.0.1:3402',
  KNABEN_BASE_URL: 'http://127.0.0.1:3403',
};
exports.proxy = (pilot, key) =>
  spawn(
    'caddy',
    ['run', '--config', 'test/contracts/Caddyfile.discovery', '--adapter', 'caddyfile'],
    {
      stdio: 'ignore',
      env: {
        ...process.env,
        OWNER: pilot ? '3200' : '3100',
        PILOT: pilot ? 'axum' : 'nest',
        AUTH_PROXY_KEY: key,
      },
    },
  );
exports.ready = async (origin) => {
  for (let i = 0; i < 200; i++) {
    if ((await exports.http(origin + '/api/v1/health').catch(() => null))?.ok) return;
    await wait(100);
  }
  assert.fail('discovery not ready');
};
exports.check = async (context) => {
  const { call, owner, origin, http, trace, mediaRef, cookies, web, signal, pilot, restart } =
    context;
  const calls = [];
  const hash = 'ab'.repeat(20);
  const magnet = 'magnet:?xt=urn:btih:' + hash;
  const row = {
    title: 'North 2025 WEB-DL 1080p DUB LostFilm',
    tracker: 'rutor',
    url: 'https://rutor.info/torrent/1',
    magnet,
    size: 1024 ** 3,
    sid: 2,
  };
  let mode = 'normal';
  let entered, closed;
  const servers = [
    createServer(async (req, res) => {
      const r = answer(new URL(req.url, 'https://' + req.headers.host));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    }).listen(exports.settings.MEDIA_EGRESS_SOCKET),
    ...[1, 2, 3].map((i) =>
      createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        const title = url.searchParams.get(i === 3 ? 'q' : 'search');
        assert.equal(req.method, 'GET');
        assert.equal(url.pathname, i === 3 ? '/v2/search' : '/api/v1.0/torrents');
        assert.deepEqual(
          Object.fromEntries(url.searchParams),
          i === 3 ? { q: title, o: 'seeders', s: '300', f: '0' } : { search: title, sort: 'sid' },
        );
        calls.push([i, title]);
        if (mode === 'slow') {
          res.on('close', closed);
          entered();
          return;
        }
        res.setHeader('content-type', 'application/json');
        if (mode === 'down') {
          if (i === 1) return res.writeHead(302, { location: '/must-not-follow' }).end();
          if (i === 2) return res.writeHead(200, { 'content-type': 'text/html' }).end('[]');
          return res.end(JSON.stringify({ hits: [], padding: 'x'.repeat(2 * 1024 ** 2) }));
        }
        if (mode === 'mirror' && i === 1) return;
        if (mode === 'fallback' && i < 3) return res.writeHead(503).end();
        if (i === 3)
          return res.end(
            JSON.stringify({
              hits: [
                {
                  ...row,
                  trackerId: 'other',
                  tracker: hash,
                  bytes: row.size,
                  hash,
                  magnetUrl: magnet,
                },
                {
                  ...row,
                  trackerId: 'rutor',
                  bytes: row.size,
                  seeders: 2,
                  hash,
                  magnetUrl: magnet,
                },
              ],
            }),
          );
        res.end(
          JSON.stringify(
            title === 'North'
              ? [
                  row,
                  row,
                  { ...row, title: magnet, magnet: magnet.replace(hash, 'ef'.repeat(20)) },
                  {
                    ...row,
                    magnet:
                      magnet.replace(hash, 'cd'.repeat(20)) +
                      '&tr=https://private.example/secret/announce',
                  },
                  { ...row, url: 'https://bad.example/topic' },
                ]
              : {},
          ),
        );
      }).listen(3400 + i, '127.0.0.1'),
    ),
  ];
  try {
    await Promise.all(servers.map((s) => once(s, 'listening')));
    const search = () => web.getTorrentCandidates(mediaRef, undefined, undefined, signal);
    const resolve = (ref) => () => web.resolveTorrentCandidate(ref, signal);
    const candidate = async (actor) => (await call(actor, 200, search)).candidates[0].candidateRef;
    if (context.handover)
      return await require('./playback-switch.cjs')({
        ...context,
        candidate,
        search,
        resolve,
        calls,
      });
    if (pilot) {
      for (const args of [[], ['--kind', 'series'], ['--rounds', '4'], ['--bad', 'x']]) {
        await assert.rejects(
          promisify(execFile)('/probe', args.length ? ['--query', 'North', ...args] : [], {
            env: exports.settings,
          }),
          { code: 1, stdout: '', stderr: /--query TITLE/ },
        );
      }
      const { stdout } = await promisify(execFile)('/probe', ['--query', 'North'], {
        env: exports.settings,
      });
      const reports = stdout
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s));
      assert.equal(reports.length, 2);
      for (const [i, { ms, ...report }] of reports.entries()) {
        assert(ms >= 0);
        assert.deepEqual(report, {
          round: i + 1,
          degraded: false,
          sources: { Rutor: 2 },
          catalogs: { JacRed: 2 },
        });
      }
      assert.deepEqual(calls, [[1, 'North']]);
      calls.length = 0;
    }
    const guest = await candidate('guest');
    assert.deepEqual(calls, [
      [1, 'North'],
      [1, 'Север'],
    ]);
    cookies.user += '; ' + cookies.guest;
    await call('user', 404, resolve(guest));
    await call('guest', 200, resolve(guest));
    const user = await candidate('user');
    assert.equal(calls.length, 2);
    await call('guest', 404, resolve(user));
    await call('user', 403, resolve(user), true);
    await call('user', 200, resolve(user));
    await assert.rejects(call('user', 200, resolve(user), false, true));
    await call('user', 200, resolve(user));
    for (const role of ['admin', 'sponsor', 'expired', 'banned']) {
      cookies[role] += '; ' + cookies.guest;
      await call(role, 404, resolve(user));
      await call(role, ['expired', 'banned'].includes(role) ? 200 : 404, resolve(guest));
    }
    const endpoint = owner + '/torrent-discovery/candidates?mediaRef=' + mediaRef;
    for (const extra of [{ origin: 'https://wrong.invalid' }, { referer: 'http://example.com/' }]) {
      const denied = await http(endpoint, { headers: extra });
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get('set-cookie'), null);
    }
    await call('user', 400, () => web.getTorrentCandidates(mediaRef, 1, 1, signal));
    await call('user', 400, () => web.getTorrentCandidates('bad', undefined, undefined, signal));
    for (let i = 0; i < 3; i++) await candidate('user');
    await call('user', 429, search);
    await restart();
    await call('user', 404, resolve(user));
    const abort = new AbortController();
    const start = new Promise((resolve) => {
      entered = resolve;
    });
    const stop = new Promise((resolve) => {
      closed = resolve;
    });
    mode = 'slow';
    const path = owner + '/torrent-discovery/candidates?mediaRef=' + mediaRef;
    const headers = { origin, cookie: cookies.user };
    const pending = http(path, { headers, signal: abort.signal }).catch((e) => e.name);
    await Promise.race([
      start,
      wait(3000).then(() => {
        throw Error('not started');
      }),
    ]);
    const busy = await http(path, { headers });
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get('retry-after'), '1');
    abort.abort();
    assert.equal(await pending, 'AbortError');
    assert(await Promise.race([stop.then(() => true), wait(1500).then(() => false)]));
    mode = 'fallback';
    calls.length = 0;
    const fallback = await call('user', 200, search);
    assert(fallback.degraded);
    assert.equal(fallback.candidates[0].catalog, 'Knaben');
    assert.deepEqual(calls, [
      [1, 'North'],
      [2, 'North'],
      [3, 'North'],
      [3, 'Север'],
    ]);
    await restart();
    mode = 'mirror';
    calls.length = 0;
    const mirror = await call('user', 200, search);
    assert(mirror.degraded);
    assert.equal(mirror.candidates[0].catalog, 'JacRed');
    assert.deepEqual(calls, [
      [1, 'North'],
      [2, 'North'],
      [2, 'Север'],
    ]);
    await restart();
    mode = 'down';
    calls.length = 0;
    await call('user', 503, search);
    await call('user', 503, search);
    assert.equal(calls.length, 3);
    if (pilot) {
      await assert.rejects(
        promisify(execFile)('/probe', ['--query', 'North', '--rounds', '1'], {
          env: exports.settings,
        }),
        (e) => e.code === 1 && JSON.parse(e.stdout).error === 'discovery_unavailable',
      );
    }
    return trace;
  } finally {
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
  }
};
