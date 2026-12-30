const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { createHmac } = require('node:crypto');
const { drizzle } = require('drizzle-orm/node-postgres');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { generateToken, hashToken } = require('../../src/auth/token');
const { run } = require('./catalog.cjs');
const { connected, prepare } = require('./postgres.cjs');
const { answer } = require('./external-fetch.cjs');
const { race } = require('./mixed.cjs');
const { callRust } = require('./registry.cjs');
const { apiRequest } = require('/web.cjs');
const base = 'http://127.0.0.1:3100/api/v1/telegram-bot';
const secret = 'test-only-webhook-secret-not-for-production';
const user = 'bbbbbbbb-0000-4000-8000-000000000001';
const sign = (data) =>
  data +
  ':' +
  createHmac('sha256', secret)
    .update(user + ':' + data)
    .digest('base64url')
    .slice(0, 12);
const from = { id: 123, is_bot: false };
const chat = { id: 123, type: 'private' };
const message = (text) => ({ message: { from, chat, text } });
const callback = (data) => ({
  callback_query: { id: 'query', data, from, message: { chat, message_id: 42 } },
});
const sent = [];
let reject, polls, failedAt, pendingPoll;
const receiver = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const method = req.url.slice(1);
  sent.push({ method, body });
  if (method === 'getUpdates') {
    polls++;
    if (polls >= 4) {
      pendingPoll = res;
      return;
    }
    const batch = [
      { update_id: 123, ...message('/menu') },
      { update_id: 124, ...message('/help') },
    ];
    return res.end(
      JSON.stringify({ ok: true, result: polls === 1 ? batch : polls === 2 ? batch.slice(1) : [] }),
    );
  }
  if (polls === 1 && sent.length === 3) {
    failedAt = Date.now();
    return res.writeHead(429).end(JSON.stringify({ parameters: { retry_after: 5 } }));
  }
  if (polls === 2) assert(Date.now() - failedAt >= 4950);
  const status = reject?.[0] === method ? reject[1] : 200;
  if (status !== 200) reject = null;
  res.writeHead(status).end(JSON.stringify({ ok: status === 200, result: true }));
});
const providers = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const r = answer(
    new URL(req.url, 'https://' + req.headers.host),
    body ? JSON.parse(body) : undefined,
  );
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});
async function capture(db, rust, mode) {
  const trace = [];
  const token = generateToken();
  const key = 'work_00000000-0000-4000-8000-000000000001';
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  await rows(
    "insert into users(id,handle,display_name,role,email,email_verified_at,release_notifications_enabled) values($1,'bot_test','Tester','user','bot@example.org',now(),true) on conflict do nothing",
    [user],
  );
  await rows(
    "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
    [hashToken(token), user],
  );
  const state = () =>
    rows(`select user_id,chat_id,link_hash is not null as pending,mode,enabled_at is not null as enabled,last_digest_on::text,
 array(select media_ref from telegram_bot_mutes order by media_ref) mutes,
 array(select media_ref from favorites order by media_ref) favorites,
 (select count(*)::int from telegram_bot_deliveries) delivered from telegram_bot_accounts order by user_id`);
  const web = async (method, status, body, deny) => {
    const before = await state();
    const http = global.fetch;
    let record;
    global.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      headers.set('origin', 'http://localhost:5173');
      if (deny !== 'session') headers.set('cookie', 'yanemedia_session=' + token);
      const res = await http(url, { ...init, headers });
      assert.equal(res.status, status, method + ' ' + deny + ' ' + res.status);
      const data = status === 204 ? null : await res.clone().json();
      if (data?.data?.url) data.data.url = data.data.url.replace(/start=.*/, 'start=TOKEN');
      assert(!/chat_id|chatId|linkHash|userId/.test(JSON.stringify(data)));
      const cache = res.headers.get('cache-control');
      const personal =
        (method === 'GET' && status === 200) ||
        (method === 'POST' && [201, 409, 503].includes(status));
      assert.equal(cache, personal ? 'private, no-store' : rust ? 'no-store' : null);
      const limit = res.headers.get('x-ratelimit-limit');
      if (status === 429) assert(+res.headers.get('retry-after') > 0);
      if (status === 201) assert.equal(limit, '5');
      record = { method, status, personal, limit, data };
      return res;
    };
    try {
      const value = await apiRequest(
        '/telegram-bot/settings' + (method === 'POST' ? '/link' : ''),
        {
          method,
          credentials: 'include',
          headers: {
            ...(deny !== 'csrf' && { 'X-YaneMedia-CSRF': '1' }),
            ...(body && { 'content-type': 'application/json' }),
          },
          body: JSON.stringify(body),
        },
      );
      assert(status < 400);
      return value;
    } catch (e) {
      if (!record || status < 400) throw e;
      assert.equal(e.status, status);
    } finally {
      global.fetch = http;
      if (record) {
        const after = await state();
        if (status >= 400) assert.deepEqual(after, before);
        trace.push({ ...record, after });
      }
    }
  };
  let n = 0;
  const update = async (data, status = 204, header = secret, id = ++n) => {
    const before = await state();
    const start = sent.length;
    const res = await fetch(base + '/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(header && { 'x-telegram-bot-api-secret-token': header }),
      },
      body: JSON.stringify({ update_id: id, ...data }),
      signal: AbortSignal.timeout(7000),
    });
    assert.equal(res.status, status, 'update ' + id + ' ' + res.status);
    const after = await state();
    const calls = sent.slice(start);
    if (status === 401) {
      assert.deepEqual(before, after);
      assert.deepEqual(calls, []);
    }
    const body = status === 204 ? await res.text() : await res.json();
    if (status === 204) assert.equal(body, '');
    trace.push({ status, body, calls, after });
    return calls;
  };
  if (mode === 'polling') {
    for (let i = 0; polls < 4 && i < 300; i++) await wait(30);
    assert.equal(polls, 4);
    if (rust)
      assert.equal((await rows('select pg_try_advisory_lock(700710) as free'))[0].free, false);
    assert.deepEqual(
      sent.map((x) => x.method),
      [
        'getUpdates',
        'sendMessage',
        'sendMessage',
        'getUpdates',
        'sendMessage',
        'getUpdates',
        'getUpdates',
      ],
    );
    assert.equal(sent[3].body.offset, 124);
    assert.equal(sent[5].body.offset, 125);
    assert.equal(sent[6].body.offset, undefined);
    trace.push(sent.slice());
    await update(message('/help'), 401);
    // Only the isolated Rust pilot holds this session lock. Drop its connection
    // during getUpdates, then give the stale reader an update it must ignore.
    if (rust) {
      const lost = await rows(`select pg_terminate_backend(pid, 2000) as stopped from pg_locks
         where database=(select oid from pg_database where datname=current_database())
         and locktype='advisory' and classid=0 and objid=700710 and objsubid=1 and granted`);
      assert.deepEqual(lost, [{ stopped: true }]);
      pendingPoll.end(
        JSON.stringify({ ok: true, result: [{ update_id: 200, ...message('/help') }] }),
      );
      for (let i = 0; polls < 5 && i < 300; i++) await wait(30);
      assert.equal(polls, 5);
      assert.equal(sent.length, 8);
      assert.equal(sent.at(-1).method, 'getUpdates');
      assert.equal((await rows('select pg_try_advisory_lock(700710) as free'))[0].free, false);
    }
    return trace;
  }
  assert.equal(polls, 0);
  await web('GET', 401, undefined, 'session');
  await web('GET', 200);
  await web('POST', 403, undefined, 'csrf');
  await update(message('/help'), 401, '');
  await update(message('/help'), 401, 'x' + secret.slice(1));
  if (mode === 'disabled') {
    await update(message('/help'), 401);
    await web('POST', 503);
    await web('PATCH', 503, { mode: 'instant' });
    await web('DELETE', 204);
    return trace;
  }
  await web('PATCH', 409, { mode: 'instant' });
  await web('PATCH', 400, { mode: 'bad' });
  const link = async () => {
    const { url } = await web('POST', 201);
    assert.match(url, /^https:\/\/t.me\/ExampleBot\?start=[\w-]{32}$/);
    const token = url.split('=')[1];
    assert.equal(
      (
        await rows(
          "select link_hash from telegram_bot_accounts where link_expires_at between now()+interval '599 seconds' and now()+interval '601 seconds'",
        )
      )[0].link_hash,
      hashToken(token),
    );
    return message('/start ' + token);
  };
  const old = await link();
  const invalid = [];
  for (const [method, body] of [
    ['POST', '{'],
    ['DELETE', 'null'],
  ]) {
    const before = await rows('select * from telegram_bot_accounts');
    const res = await fetch(base + '/settings' + (method === 'POST' ? '/link' : ''), {
      method,
      body,
      headers: {
        'content-type': 'application/json',
        'x-yanemedia-csrf': '1',
        origin: 'http://localhost:5173',
        cookie: 'yanemedia_session=' + token,
      },
    });
    const after = await rows('select * from telegram_bot_accounts');
    invalid.push([method, res.status, require('node:util').isDeepStrictEqual(before, after)]);
    await res.arrayBuffer();
  }
  assert.deepEqual(invalid, [
    ['POST', 400, true],
    ['DELETE', 400, true],
  ]);
  trace.push(...invalid);
  await rows('update telegram_bot_accounts set link_expires_at=now()');
  await update(old);
  const start = await link();
  await update(old);
  for (const msg of [
    { chat: { ...chat, type: 'group' } },
    { from: { ...from, is_bot: true } },
    { from: { ...from, id: 124 } },
  ]) {
    assert.deepEqual(await update({ message: { ...start.message, ...msg } }), []);
  }
  await rows('update users set banned_at=now() where id=$1', [user]);
  await update(start);
  assert.equal((await state())[0].chat_id, null);
  await rows('update users set banned_at=null where id=$1', [user]);
  await update(start);
  assert.equal((await state())[0].chat_id, '123');
  await update(start, 204, secret, n);
  await web('GET', 200);
  for (let i = 0; i < 3; i++) await web('POST', 409);
  await web('POST', 429);
  await web('PATCH', 403, { mode: 'daily' }, 'csrf');
  await web('PATCH', 200, { mode: 'daily' });
  for (const cmd of ['/help', '/menu', '/search', '/other', 'a', '/continue', '/notifications'])
    await update(message(cmd));
  for (const data of [
    'watch',
    'watch:movie:genres:0123456789abcdef',
    'watch:movie:0:0123456789abcdef',
    'watch:movie:9',
    'search',
    'menu',
    'card:bogus',
    'favorites:0',
    'notifications',
    'continue',
    sign('mode:instant') + 'x',
    sign('mode:instant'),
  ])
    await update(callback(data));
  for (const query of ['a', 'card:no', 'card:' + key, 'North', 'North (2025)'])
    await update({ inline_query: { id: 'inline', query, offset: '' } });
  await update(message('/search North'));
  await update(message('North'));
  await update({ inline_query: { id: 'next', query: 'North', offset: '10' } });
  await rows('update users set banned_at=now() where id=$1', [user]);
  await web('GET', 401);
  assert.deepEqual(
    (await update(callback(sign('mode:daily'))))[0].body.text,
    'Подключи бота в профиле.',
  );
  await rows('update users set banned_at=null where id=$1', [user]);
  const card = await update(callback('card:' + key));
  assert.equal(card.at(-1).method, 'sendPhoto');
  assert.equal(
    card.at(-1).body.reply_markup.inline_keyboard[1][0].callback_data,
    sign('save:' + key),
  );
  reject = ['sendPhoto', 400];
  await update(callback('card:' + key));
  reject = ['sendMessage', 403];
  await update(message('/menu'));
  reject = ['answerCallbackQuery', 502];
  await update(callback(sign('save:' + key)), 500);
  await update(callback(sign('save:' + key)), 204, secret, n);
  assert.deepEqual((await state())[0].favorites, [key]);
  await update(callback('card:' + key));
  await update(callback('favorites:0'));
  await rows(
    "insert into continue_watching_items(user_id,media_ref,source_ref,position_seconds,season_number,episode_number) values($1,$2,'test',12,0,2)",
    [user, key],
  );
  await update(message('/continue'));
  await delivery();
  await races();
  await web('DELETE', 403, undefined, 'csrf');
  await web('DELETE', 204);
  await web('DELETE', 204);
  await update(callback(sign('mode:daily')));
  await update(message('/continue'));
  await update(message('/notifications'));
  assert.deepEqual(await state(), []);
  return trace;
  async function delivery() {
    const tick = async (count, time = '17:00') => {
      const start = sent.length;
      const res = await fetch(rust ? base + '/_tick' : 'http://127.0.0.1:3304', {
        method: 'POST',
        body: '2030-01-01T' + time + ':00Z',
      });
      assert.equal(res.status, 204);
      const calls = sent.slice(start);
      assert.equal(calls.length, count, 'tick ' + trace.length);
      trace.push({ calls, after: await state() });
    };
    await rows(
      "insert into release_notifications(user_id,media_ref,event,event_key,title,release_date) values($1,$2,'movie-today','today','North 🎬','2030-01-01')",
      [user, key],
    );
    await rows("update users set muted_notifications=array['release.telegram'] where id=$1", [
      user,
    ]);
    await tick(0);
    await rows(
      "update users set muted_notifications=array['release.push','release.site'] where id=$1",
      [user],
    );
    await update(callback(sign('mute:' + key)));
    await tick(0);
    await update(message('/notifications'));
    await update(callback(sign('unmute:' + key)));
    await rows('update users set release_notifications_enabled=false where id=$1', [user]);
    await tick(0);
    await rows('update users set release_notifications_enabled=true,banned_at=now() where id=$1', [
      user,
    ]);
    await tick(0);
    await rows('update users set banned_at=null where id=$1', [user]);
    await rows('begin');
    try {
      await rows('select 1 from telegram_bot_accounts for update');
      await tick(0);
    } finally {
      await rows('rollback');
    }
    reject = ['sendMessage', 429];
    await tick(1);
    assert.equal((await state())[0].delivered, 0);
    await tick(1);
    await tick(0);
    assert.equal((await state())[0].delivered, 1);
    await web('PATCH', 200, { mode: 'daily' });
    await rows(
      "insert into release_notifications(user_id,media_ref,event,event_key,title,release_date,episode,season) values($1,$2,'episode-tomorrow','episode','North','2030-01-02',2,0)",
      [user, key],
    );
    await tick(0, '16:59');
    await tick(1);
    await tick(0);
    await web('PATCH', 200, { mode: 'instant' });
    await rows(
      "insert into release_notifications(user_id,media_ref,event,event_key,title,release_date) values($1,$2,'movie-soon','soon','North','2030-01-04')",
      [user, key],
    );
    reject = ['sendMessage', 403];
    await tick(1);
    await tick(0);
    assert.equal((await state())[0].mode, 'off');
  }
  async function races() {
    await connected(db.database, async (client) => {
      const registry = new MediaRegistryService({ db: drizzle(client) });
      let n = 0;
      for (const first of [false, true])
        for (const rollback of [false, true]) {
          n++;
          const target = 'work_aaaaaaaa-0000-4000-8000-00000000000' + n;
          const source = 'work_bbbbbbbb-0000-4000-8000-00000000000' + n;
          const ids = { tmdb: 500 + n, kinopoisk: 600 + n };
          await rows(
            "insert into media_works(media_ref,type,slug) values ($1,'movie',$1),($2,'movie',$2)",
            [target, source],
          );
          await rows(
            "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb',$1,$2),('kinopoisk',$3,$4)",
            [ids.tmdb, target, ids.kinopoisk, source],
          );
          await rows('insert into favorites(user_id,media_ref) values ($1,$2)', [user, source]);
          const bridge = { type: 'movie', title: 'Joined', ids };
          const merge = () =>
            rust
              ? registry.resolveOrMergeVerified(bridge)
              : callRust(bridge, 'resolveOrMergeVerified', db.database);
          const write = async () => {
            const fail = first && rollback;
            await update(callback(sign('mute:' + source)), fail ? 500 : 204);
            if (fail) return { status: 500, message: 'fixture failure' };
          };
          if (first)
            await race(
              db,
              'telegram_bot_mutes',
              rollback,
              write,
              merge,
              'ShareLock',
              'ExclusiveLock',
            );
          else await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'ShareLock');
          await rows('drop function gate() cascade');
          const final = first || !rollback ? target : source;
          const after = await state();
          trace.at(-1).after = after;
          assert(after[0].favorites.includes(final));
          assert.equal(after[0].mutes.includes(final), !(first && rollback));
          await update(callback(sign('unmute:' + source)));
          assert.deepEqual((await state())[0].mutes, []);
        }
    });
  }
}
async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await require('./catalog-fixture.cjs').seed(db);
    await db.query("update media_catalog_items set year=2025 where media_ref='imdb:tt0000001'");
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('north','south')",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select namespace,value,media_ref from media_works cross join (values ('shikimori','11'),('myAnimeList','11'),('anilist','111')) ids(namespace,value) where slug='west'",
    );
  });
  Object.assign(process.env, {
    TEST_BOT: '1',
    MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
    TMDB_API_KEY: 'fixture-only-key',
    MEDIA_ENGINE_SHIKIMORI_USER_AGENT: 'yaneMedia',
  });
  providers.listen(process.env.MEDIA_EGRESS_SOCKET);
  await once(providers, 'listening');
  receiver.listen(3303, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    for (const mode of ['webhook', 'polling', 'disabled']) {
      Object.assign(process.env, {
        TELEGRAM_BOT_TOKEN: '123:fixture_only_contract_bot_token',
        TELEGRAM_BOT_USERNAME: 'ExampleBot',
        TELEGRAM_BOT_SITE_ORIGIN: 'https://example.org',
        TELEGRAM_BOT_WEBHOOK_SECRET: secret,
        TELEGRAM_BOT_UPDATES: mode,
      });
      if (mode === 'disabled')
        for (const k of Object.keys(process.env))
          if (k.startsWith('TELEGRAM_BOT_')) delete process.env[k];
      const check = async (rust, owner) => {
        sent.length = 0;
        polls = 0;
        return run(
          'public',
          rust ? 'public_2' : 'public_1',
          async (db) => {
            if (owner) {
              const waiting = async () =>
                (
                  await owner.query(
                    "select 1 from pg_locks where locktype='advisory' and classid=0 and objid=700710 and not granted",
                  )
                ).rowCount;
              for (let i = 0; i < 100 && !(await waiting()); i++) await wait(20);
              assert.equal(await waiting(), 1);
              assert.equal(polls, 0);
              await owner.query('select pg_advisory_unlock(700710)');
            }
            return capture(db, rust, mode);
          },
          rust,
          false,
          mode !== 'webhook',
        );
      };
      const first = await check(false);
      console.log(mode, 'Nest passed');
      const second =
        mode === 'polling'
          ? await connected('public_2', async (owner) => {
              await owner.query('select pg_advisory_lock(700710)');
              return check(true, owner);
            })
          : await check(true);
      require('node:fs').writeFileSync('/output/' + mode + '.json', JSON.stringify(first, null, 2));
      assert.equal(first.length, second.length);
      for (let i = 0; i < first.length; i++) assert.deepEqual(second[i], first[i]);
      console.log(mode, first.length, 'checks per copy');
    }
  } finally {
    providers.close();
    receiver.close();
    receiver.closeAllConnections();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
