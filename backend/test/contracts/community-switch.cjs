const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { generateToken, hashToken } = require('../../src/auth/token');
const { subscription, decodePush } = require('./notifications.cjs');
const web = require('/web.cjs');

module.exports = async function switchCommunity({
  db,
  children,
  startNest,
  startOwner,
  settings,
  origin,
  base,
  proxy,
  root,
  session,
  http,
}) {
  const rows = async (q, args) => (await db.query(q, args)).rows;
  await rows('create extension pg_stat_statements');
  fs.mkdirSync(root, { recursive: true });
  async function user(handle) {
    const token = generateToken();
    const [{ id }] = await rows(
      'insert into users(handle,display_name,email,email_verified_at) values($1,$1,$2,now()) returning id',
      [handle, handle + '@example.org'],
    );
    await rows(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), id],
    );
    return { id, cookie: session + '=' + token };
  }
  const a = await user('owner_a'),
    b = await user('owner_b');
  const pushed = [];
  const provider = (_req, res) =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        title: 'Movie',
        release_date: new Date(Date.now() + 3 * 86400000 + 10800000).toISOString().slice(0, 10),
      }),
    );
  const servers = [
    require('./auth-gate.cjs')(rows, origin).listen(3300, '127.0.0.1'),
    createServer(provider).listen(3305, '127.0.0.1'),
    createServer(provider).listen('/fixture/providers.sock'),
    createServer(async (req, res) => {
      assert.equal(req.url, '/push/tab');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      pushed.push(decodePush(req, Buffer.concat(chunks)));
      res.writeHead(201).end();
    }).listen(3303, '127.0.0.1'),
  ];
  let owner = 'nest',
    proc = children[0];
  const config = ['--config', 'test/contracts/Caddyfile'];
  const env = (pilot) => ({ ...process.env, PILOT: 'switch-' + pilot });
  const ready = async (url, child) => {
    for (let i = 0; i < 200; i++) {
      assert.equal(child.exitCode, null);
      if ((await http(url, { headers: { connection: 'close' } }).catch(() => null))?.ok) return;
      await wait(100);
    }
    assert.fail(url);
  };
  const stop = async (child) => {
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
    assert(child.kill('SIGKILL'));
    await exited;
  };
  async function change(pilot) {
    await stop(proc);
    if (!pilot) {
      children.pop(); // Axum was started last.
      await stop(children[0]);
    }
    if (pilot) Object.assign(settings, { TEST_AXUM_SOCKET: '1', TEST_MANUAL_HEARTBEAT: '1' });
    else delete settings.TEST_AXUM_SOCKET;
    children[0] = startNest();
    await ready(base + '/health', children[0]);
    owner = pilot ? 'axum' : 'nest';
    proc = children[0];
    if (pilot) {
      proc = startOwner();
      children.push(proc);
      await ready(base.replace(':3100/', ':3200/') + '/auth/me', proc);
    }
    execFileSync('caddy', ['reload', ...config], {
      env: env(pilot ? 'community' : 'nest'),
      stdio: 'pipe',
    });
  }
  async function call(actor, status, action, { noCsrf, drop } = {}) {
    global.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      if (actor) headers.set('cookie', actor.cookie);
      headers.set('origin', origin);
      headers.set('connection', 'close');
      if (noCsrf) headers.delete('x-yanemedia-csrf');
      const res = await http(proxy + url.slice(base.length), { ...init, headers });
      assert.equal(res.status, status, url + ' ' + res.status);
      assert.equal(res.headers.get('x-pilot-owner'), status === 429 ? 'gate' : owner);
      assert.equal(
        res.headers.get('cache-control'),
        url.endsWith('/settings') && status === 200 ? 'private, no-store' : 'no-store',
      );
      assert(!res.headers.has('set-cookie'));
      if (status === 429) assert(Number(res.headers.get('retry-after')) > 0);
      if (drop) {
        await res.arrayBuffer();
        throw Error('lost response');
      }
      return res;
    };
    try {
      if (status >= 400)
        return await assert.rejects(
          action,
          (e) =>
            e.status === status &&
            (status !== 429 || (e.retryAfterMs > 0 && e.retryAfterMs <= 600000)),
        );
      return await action();
    } finally {
      global.fetch = http;
    }
  }
  const api =
    (path, method = 'GET', body) =>
    () =>
      web.apiRequest(path, {
        credentials: 'include',
        method,
        headers: { 'X-YaneMedia-CSRF': '1', ...(body && { 'content-type': 'application/json' }) },
        body: JSON.stringify(body),
      });
  const upload = async () => {
    const png = await require('sharp')({
      create: {
        width: 64,
        height: 64,
        channels: 3,
        background: owner === 'nest' ? '#3580cc' : '#cc8035',
      },
    })
      .png()
      .toBuffer();
    return web.updateProfileAvatar(new File([png], 'avatar.png', { type: 'image/png' }));
  };
  const files = async () => [
    fs.readdirSync(root).sort(),
    await rows('select id,avatar_asset_id,avatar_frame from users order by id'),
    await rows('select id from profile_assets order by id'),
  ];
  async function replaceAvatar() {
    const { avatarUrl: url } = await call(a, 200, upload);
    return { url, bytes: fs.readFileSync(root + '/' + url.split('/').pop()) };
  }
  async function readAvatar({ url, bytes }) {
    assert.equal((await call(a, 200, web.getPrivateProfile)).avatarUrl, url);
    const key = url.split('/').pop();
    const res = await http(proxy + '/profile-assets/' + key);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-pilot-owner'), owner);
    assert.equal(res.headers.get('cache-control'), 'public, no-cache');
    assert.deepEqual(fs.readFileSync(root + '/' + key), bytes);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  }
  async function check() {
    const before = await files();
    await call(null, 401, upload);
    await call(a, 403, upload, { noCsrf: true });
    await call(b, 403, () => web.updateAvatarFrame('gold'));
    assert.deepEqual(await files(), before);
    return require('./measure.cjs')({
      rows,
      target: proxy,
      paths: [
        '/friends/directory',
        '/friends/inbox',
        '/push-notifications/settings',
        '/release-notifications/settings',
      ],
      cookie: a.cookie,
      origin,
      owner,
      name: db.database,
      pid: proc.pid,
      verifyReplies: true,
    });
  }
  const tick = async (name) => {
    const res = await http('http://127.0.0.1:3302/' + name, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.status, 204);
  };
  const queue = () => rows('select notification_id from push_deliveries');
  async function transfer(i) {
    const ref = 'work_99999999-0000-4000-8000-00000000000' + i;
    await rows("insert into media_works(media_ref,type,slug) values($1,'movie',$2)", [
      ref,
      'movie-' + i,
    ]);
    await rows("insert into media_work_aliases(media_ref,namespace,value) values($1,'tmdb',$2)", [
      ref,
      String(90000 + i),
    ]);
    await rows('insert into favorites(user_id,media_ref) values($1,$2)', [a.id, ref]);
    const ws = new WebSocket(proxy.replace('http:', 'ws:') + '/friends/live', {
      origin,
      headers: { cookie: a.cookie },
    });
    const frames = [];
    ws.on('message', (data) => frames.push(data.toString()));
    await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
    ws.send('focused');
    ws.ping();
    await once(ws, 'pong', { signal: AbortSignal.timeout(3000) });
    const scan = tick('scan').catch((e) => e);
    for (let j = 0; !frames.some((f) => f.startsWith('notice:')); j++) {
      assert(j < 300, JSON.stringify(frames));
      await wait(10);
    }
    const notice = JSON.parse(frames.find((f) => f.startsWith('notice:')).slice(7));
    assert.equal(notice.path, '/media/movie-' + i);
    assert.deepEqual(
      frames.map((f) => f.split(':')[0]),
      ['releases', 'notice'],
    );
    const pending = [{ notification_id: notice.id }];
    assert.deepEqual(await queue(), pending);
    const closed = once(ws, 'close', { signal: AbortSignal.timeout(5000) });
    await Promise.all([change(i === 1), closed]);
    assert((await scan) instanceof TypeError);
    assert.deepEqual(await queue(), pending);
    await rows("update push_deliveries set available_at=now()-interval '1 second'");
    await tick('deliver');
    await tick('deliver');
    assert.deepEqual(await queue(), []);
    assert.equal(pushed.length, i);
    assert.equal(pushed.at(-1).tag, notice.id);
  }
  try {
    await Promise.all(servers.filter((s) => !s.listening).map((s) => once(s, 'listening')));
    const caddy = spawn('caddy', ['run', ...config], { env: env('nest'), stdio: 'ignore' });
    children.push(caddy);
    await ready(proxy + '/health', caddy);
    const push = await call(a, 200, api('/push-notifications/settings'));
    await call(
      a,
      204,
      api('/push-notifications/subscription', 'PUT', {
        ...subscription,
        sessionKey: push.sessionKey,
      }),
    );
    await call(a, 200, upload);
    const first = await replaceAvatar();
    await call(b, 204, api('/friends/' + a.id + '/request', 'POST'));
    for (let j = 0; !pushed.length; j++) {
      assert(j < 300);
      await wait(10);
    }
    assert.equal(pushed.shift().title, 'Заявка в друзья');
    const requested = await check();
    assert.deepEqual(
      requested[0].map((p) => [p.userId, p.status]),
      [[b.id, 'incoming']],
    );
    await transfer(1);
    await readAvatar(first);
    assert.deepEqual(await check(), requested);
    const inbox = await call(a, 200, api('/friends/inbox'));
    assert.equal(inbox.items.length, 1);
    await call(a, 204, api('/friends/' + b.id + '/accept', 'POST'));
    await call(a, 200, upload);
    await call(a, 200, upload);
    const last = await replaceAvatar();
    assert.notEqual(last.url, first.url);
    assert(!last.bytes.equals(first.bytes));
    const before = await files();
    await call(a, 429, upload);
    const mute = () => web.setNotificationChannel({ channel: 'request.push', enabled: false });
    await assert.rejects(call(a, 200, mute, { drop: true }), /lost response/);
    const accepted = await check();
    assert.deepEqual(
      accepted[0].map((p) => [p.userId, p.status]),
      [[b.id, 'friends']],
    );
    assert.deepEqual(accepted[3].muted, ['request.push']);
    await transfer(2);
    await readAvatar(last);
    await call(a, 429, upload);
    assert.deepEqual(await files(), before);
    assert.deepEqual(await check(), accepted);
    assert.deepEqual(await call(a, 200, mute), accepted[3]);
    assert.equal((await call(b, 200, api('/friends/inbox'))).items.length, 1);
    await call(b, 200, upload);
    console.log(
      'Public community handover and rollback passed',
      pushed.length,
      'recovered Push jobs',
    );
  } finally {
    for (const s of servers) s.close();
  }
};
