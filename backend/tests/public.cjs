const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:https');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { generateVAPIDKeys } = require('web-push');
const generateToken = () => randomBytes(32).toString('base64url');
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const { prepare, connected } = require('./postgres.cjs');

const vapid = generateVAPIDKeys();
const origin = 'https://example.org';
const base = 'http://127.0.0.1:3100/api/v1';
const env = {
  ...process.env,
  PORT: '3100',
  NODE_ENV: 'production',
  FRONTEND_ORIGIN: origin,
  MEDIA_ASSETS_ROOT: '/fixture/media',
  PROFILE_ASSETS_ROOT: '/fixture/profile',
  PLAYBACK_AD_VIDEOS_ROOT: '/fixture/ads',
  SSL_CERT_FILE: '/tls/cert.pem',
  WEB_PUSH_PUBLIC_KEY: vapid.publicKey,
  WEB_PUSH_PRIVATE_KEY: vapid.privateKey,
  WEB_PUSH_CONTACT: 'mailto:test@example.org',
  TELEGRAM_BOT_TOKEN: '123:fixture_only_contract_bot_token',
  TELEGRAM_BOT_USERNAME: 'ExampleBot',
  TELEGRAM_BOT_SITE_ORIGIN: origin,
  TELEGRAM_BOT_WEBHOOK_SECRET: 'test-only-webhook-secret-not-for-production',
  TELEGRAM_BOT_UPDATES: 'polling',
};

function reject(changes, reason) {
  const result = spawnSync('/usr/local/bin/yanemedia-public', [], {
    env: { ...env, PORT: '3200', ...changes },
    timeout: 8000,
    encoding: 'utf8',
  });
  assert(result.status > 0 && result.stderr.includes(reason), result.stderr || reason);
}

async function until(done, seconds = 6) {
  for (let i = 0; !(await done()); i++) {
    assert(i < seconds * 10, String(done));
    await wait(100);
  }
}

async function check(db) {
  const user = randomUUID(),
    actor = randomUUID(),
    token = generateToken(),
    peer = generateToken();
  const work = 'work_' + randomUUID();
  await db.query('create extension pg_stat_statements');
  for (const [id, name, key] of [
    [user, 'recipient', token],
    [actor, 'sender', peer],
  ]) {
    await db.query(
      "insert into users(id,handle,display_name,role,email,email_verified_at) values($1,$2,$2,'user',$3,now())",
      [id, name, name + '@example.org'],
    );
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(key), id],
    );
  }
  await db.query(
    "insert into telegram_bot_accounts(user_id,chat_id,mode,enabled_at) values($1,'123','instant',now())",
    [user],
  );
  await db.query("insert into media_works(media_ref,type,slug) values ($1,'movie','public-test')", [
    work,
  ]);
  await db.query('insert into favorites(user_id,media_ref) values ($1,$2)', [user, work]);
  // Telegram and Push both select by Moscow date. Keep the minute-long run on one day.
  const midnight = Date.now() + 3 * 3600000;
  const remaining = 86400000 - (midnight % 86400000);
  if (remaining < 90000) await wait(remaining + 100);
  await db.query(
    "insert into release_notifications(user_id,media_ref,event,event_key,title,release_date) values($1,$2,'movie-soon','soon','Public',(now() at time zone 'Europe/Moscow')::date+3)",
    [user, work],
  );
  await db.query(
    "insert into push_subscriptions(session_hash,endpoint,auth,p256dh,vapid_public_key) values($1,'https://fcm.googleapis.com/release',$2,$3,$4)",
    [
      hashToken(token),
      randomBytes(16).toString('base64url'),
      generateVAPIDKeys().publicKey,
      vapid.publicKey,
    ],
  );
  await db.query(
    'insert into push_deliveries(notification_id,session_hash,release_date) select id,$1,release_date from release_notifications',
    [hashToken(token)],
  );

  writeFileSync('/fixture/turn', 'static-auth-secret=' + randomBytes(32).toString('hex'));
  env.TURN_CONFIG_FILE = '/fixture/turn';
  env.TURN_HOST = 'relay.test';
  reject({ TURN_HOST: 'https://relay.test' }, 'TURN_HOST');
  reject({ PASSWORD_RESET_MIN_RESPONSE_MS: '5001' }, 'PASSWORD_RESET_MIN_RESPONSE_MS');
  reject({ NODE_ENV: 'test' }, 'NODE_ENV');
  reject({ DATABASE_URL: undefined }, 'DATABASE_URL');
  reject({ PROFILE_ASSETS_ROOT: '/dev/null' }, 'PROFILE_ASSETS_ROOT');
  reject({ SMTP_HOST: 'localhost' }, 'SMTP');
  reject({ WEB_PUSH_PRIVATE_KEY: '' }, 'Web Push');
  reject({ TELEGRAM_BOT_USERNAME: '' }, 'bot configuration');

  const calls = [],
    topics = [];
  let held;
  const receiver = createServer(
    { key: readFileSync('/tls/key.pem'), cert: readFileSync('/tls/cert.pem') },
    async (req, res) => {
      for await (const chunk of req) void chunk;
      const action = req.url.split('/').at(-1);
      calls.push(action);
      if (action === 'getUpdates') return;
      if (action === 'release') {
        topics.push(req.headers.topic);
        return res.writeHead(201).end();
      }
      if (calls.filter((a) => a === 'sendMessage').length === 2) held = res;
      else res.end('{"ok":true,"result":{}}');
    },
  );
  receiver.listen(443, '127.0.0.1');
  await once(receiver, 'listening');
  let logs = '';
  const child = spawn('/usr/local/bin/yanemedia-public', [], { env });
  child.stderr.on('data', (chunk) => {
    logs += chunk;
    process.stderr.write(chunk);
  });
  const exit = once(child, 'exit');
  const watchdog = setTimeout(() => child.kill('SIGKILL'), 85000);
  try {
    const get = (path) => fetch(base + path);
    await until(async () => {
      assert.equal(child.exitCode, null);
      return (await get('/health/ready').catch(() => null))?.ok;
    });
    reject({}, 'exclusive Public');
    const discovery = base + '/torrent-discovery';
    const denied = await fetch(discovery + '/candidates', { headers: { origin: 'https://foreign.test' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('cache-control'), 'private, no-store');
    const missing = await fetch(discovery + '/resolve', {
      method: 'POST',
      headers: { origin, 'X-YaneMedia-CSRF': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidateRef: 'unknown' }),
    });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'TORRENT_CANDIDATE_NOT_FOUND');
    assert.match(missing.headers.get('set-cookie'), /^yanemedia_discovery=/);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    for (const route of [
      '/rooms',
      '/friends/inbox',
      '/release-notifications',
      '/telegram-bot/settings',
      '/media-comments/notifications/replies',
    ]) {
      assert.equal((await get(route)).status, 401, route);
    }
    const post = (path) =>
      fetch(base + path, {
        method: 'POST',
        headers: {
          origin,
          cookie: 'yanemedia_session=' + peer,
          'X-YaneMedia-CSRF': '1',
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
    assert.equal((await post('/telegram-bot/_tick')).status, 404);
    await post('/release-notifications/clear/private-canary/undo');
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/friends/live', {
      origin,
      headers: { cookie: 'yanemedia_session=' + token },
    });
    const closed = once(socket, 'close');
    let pings = 0;
    socket.on('ping', () => pings++);
    await once(socket, 'open');
    await until(() => calls.includes('getUpdates'));
    await until(() => calls.includes('release'), 20);
    await until(async () => (await db.query('select 1 from telegram_bot_deliveries')).rowCount, 55);
    assert.equal((await db.query('select 1 from push_deliveries')).rowCount, 0);
    assert.equal(
      (
        await db.query(
          "select calls::int from pg_stat_statements where query like 'select w.media_ref%release_notification_checks%'",
        )
      ).rows[0]?.calls,
      1,
    );
    assert(pings >= 3 && pings <= 4);
    assert.equal((await post('/friends/' + user + '/request')).status, 204);
    await until(() => held);
    child.kill('SIGTERM');
    await wait(250);
    assert.equal(child.exitCode, null);
    held.end('{"ok":true,"result":{}}');
    assert.deepEqual(await exit, [0, null]);
    assert.equal((await closed)[0], 1001);
    assert.deepEqual(calls.sort(), [
      'getUpdates',
      'getUpdates',
      'release',
      'release',
      'sendMessage',
      'sendMessage',
    ]);
    // Two different notifications use the same endpoint. The background tab never confirmed receipt.
    const release = (await db.query('select id from release_notifications')).rows[0].id.replaceAll(
      '-',
      '',
    );
    assert.equal(topics[0], release);
    assert(topics[1] && topics[1] !== release);
    assert.match(logs, /Axum Public stopped/);
    assert.match(logs, /clear\/{token}\/undo/);
    assert(!logs.includes('private-canary'));
    assert.equal(
      (
        await db.query(
          'select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()',
        )
      ).rowCount,
      0,
    );
    console.log('Public timers, TLS receivers, WS, exclusive ownership and shutdown passed');
  } finally {
    clearTimeout(watchdog);
    child.kill('SIGKILL');
    receiver.closeAllConnections();
    receiver.close();
  }
}
prepare().then(() => connected('pilot', check));
