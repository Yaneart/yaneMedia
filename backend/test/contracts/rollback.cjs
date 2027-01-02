const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { readFileSync, existsSync, mkdirSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:https');
const { createHash, randomBytes } = require('node:crypto');
const { Agent } = require('undici');
const web = require('/web.cjs');

let helper, bot, polls, grant, origin;
const expected = new Map();
const local = web.COMPANION_ORIGIN;
const control = '/tmp/desktop/.local/state/yanecompanion/control.json';
const poster = randomBytes(256 * 1024);
const posterKey = createHash('sha256').update(poster).digest('hex') + '.jpg';
const ref = 'work_00000000-0000-4000-8000-000000000001';

exports.setup = async (db, env, site, until) => {
  origin = site;
  mkdirSync(env.MEDIA_ASSETS_ROOT + '/posters', { recursive: true });
  writeFileSync(env.MEDIA_ASSETS_ROOT + '/posters/' + posterKey, poster);
  const large = env.MEDIA_ASSETS_ROOT + '/posters/' + 'f'.repeat(64) + '.jpg';
  writeFileSync(large, poster);
  require('node:fs').truncateSync(large, 128 * 1024 * 1024);
  await db.query(`
    create extension pg_stat_statements;
    insert into media_works(media_ref,type,slug)
      select case when n=1 then '${ref}' else 'work_'||gen_random_uuid() end, 'movie','sample-'||n from generate_series(1,18315) n;
    insert into media_work_aliases(namespace,value,media_ref)
      select 'imdb','tt'||(1000000+split_part(slug,'-',2)::int),media_ref from media_works;
    insert into media_work_aliases(namespace,value,media_ref)
      select 'kinopoisk',split_part(slug,'-',2),media_ref from media_works limit 13605;
    insert into catalog_revisions(source,status,published_at) values ('load','published',now());
    insert into media_catalog_items(revision_id,media_ref,type,title,status,short_description)
      select id,'imdb:tt'||(1000000+n),'movie','Sample '||n,'ready',repeat('Description ',30)
      from catalog_revisions, generate_series(1,200) n;
    insert into media_catalog_identities(revision_id,media_ref,external_media_ref,provenance) select revision_id,media_ref,media_ref,'fixture' from media_catalog_items;
    analyze;
  `);
  helper = spawn('/helper/yanecompanion', ['run', '--origin', origin], {
    env: { ...process.env, HOME: '/tmp/desktop' },
    uid: 1000,
    gid: 1000,
    stdio: 'inherit',
  });
  await until(() => existsSync(control));
  Object.assign(env, {
    TELEGRAM_BOT_TOKEN: '123:fixture_only_contract_bot_token',
    TELEGRAM_BOT_USERNAME: 'ExampleBot',
    TELEGRAM_BOT_SITE_ORIGIN: origin,
    TELEGRAM_BOT_WEBHOOK_SECRET: 'test-only-webhook-secret-not-for-production',
    TELEGRAM_BOT_UPDATES: 'polling',
  });
  bot = createServer(
    { key: readFileSync('/smtp/key.pem'), cert: readFileSync('/smtp/cert.pem') },
    (req, res) => {
      req.resume();
      assert(req.url.endsWith('/getUpdates'));
      polls++;
      if (polls === 1) res.writeHead(503).end('{"ok":false}');
      else if (polls === 2) res.end('{"ok":true,"result":[]}');
      else {
        const timer = setTimeout(() => res.end('{"ok":true,"result":[]}'), 10000);
        res.on('close', () => clearTimeout(timer));
      }
    },
  );
  bot.listen(443, '127.0.0.2');
};
exports.begin = () => {
  polls = 0;
};
exports.close = () => {
  helper?.kill();
  bot?.closeAllConnections();
  bot?.close();
};

async function approve(http, { requestId, code }) {
  const { token } = JSON.parse(readFileSync(control));
  const { managementToken } = await (
    await http(local + '/local/manage/open', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
    })
  ).json();
  const result = await http(local + '/local/manage/decision', {
    method: 'POST',
    headers: {
      origin: local,
      authorization: 'Bearer ' + managementToken,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ requestId, code, approve: true }),
  });
  assert.equal(result.status, 204);
}

async function client(name, cookie, dispatcher) {
  const http = global.fetch;
  global.fetch = (url, init) => {
    const companion = url.startsWith(local + '/');
    const headers = new Headers(init.headers);
    headers.set('origin', origin);
    if (companion) {
      assert.equal(init.credentials, 'omit');
      assert(!headers.has('cookie'));
      return http(url, { ...init, headers });
    }
    assert.equal(new URL(url).pathname, '/api/v1/favorites');
    headers.set('cookie', cookie);
    return http(origin + '/api/v1/favorites', { ...init, headers, dispatcher });
  };
  try {
    const signal = AbortSignal.timeout(8000);
    const hello = await web.hello(signal);
    if (!grant) {
      const pairing = await web.createPairing(signal);
      await approve(http, pairing);
      grant = (await web.pollPairing(pairing, signal)).pairingToken;
      assert(grant);
    }
    await web.checkPairing(grant, signal);
    if (name === 'axum') {
      assert.deepEqual((await web.getAccountFavorites()).mediaRefs, []);
      await web.addAccountFavorites([ref]);
    }
    assert.deepEqual((await web.getAccountFavorites()).mediaRefs, name === 'nest' ? [] : [ref]);
    if (name === 'rollback') {
      await web.addAccountFavorites([ref]);
      assert.deepEqual((await web.getAccountFavorites()).mediaRefs, [ref]);
      await web.revokePairing(grant, signal);
      await assert.rejects(web.checkPairing(grant, signal), (e) =>
        ['TOKEN_REVOKED', 'PAIRING_REQUIRED'].includes(e.code),
      );
    }
    console.log(name, 'Companion', hello.helperVersion, 'and favorites passed');
  } finally {
    global.fetch = http;
  }
}

// Exercise an idle keep-alive connection across reload. Only a GET is safe to retry here.
exports.pause = async (ca, cookie, reload) => {
  const agent = new Agent({ connections: 1, connect: { ca } });
  const read = async () => {
    const r = await fetch(origin + '/api/v1/favorites', {
      dispatcher: agent,
      headers: { cookie },
      signal: AbortSignal.timeout(5000),
    });
    await r.text();
    return r.status;
  };
  try {
    assert.equal(await read(), 200);
    reload();
    const status = await read().catch((e) => {
      if (!['UND_ERR_SOCKET', 'ECONNRESET'].includes(e.cause?.code)) throw e;
      return read();
    });
    assert.equal(status, 503);
    console.log('keep-alive GET behind gate', status);
  } finally {
    await agent.destroy();
  }
};

async function measure(kind, i, dispatcher) {
  const key = kind === 'hot' ? 1 : i + 1;
  const path =
    kind === 'poster'
      ? 'assets/poster/' + posterKey
      : kind === 'stream'
        ? 'unknown-work/availability/stream'
        : 'catalog/sample-' + key;
  const start = performance.now();
  const r = await fetch(origin + '/api/v1/media/' + path, {
    dispatcher,
    signal: AbortSignal.timeout(10000),
  });
  const body = kind === 'poster' ? Buffer.from(await r.arrayBuffer()) : await r.text();
  const ms = performance.now() - start;
  assert.equal(r.status, 200, body.slice(0, 160));
  if (kind === 'poster') assert(body.equals(poster));
  else if (kind === 'stream') {
    assert.match(body, /event: error/);
    assert.match(body, /Invalid media reference/);
    assert(!body.includes('event: complete'));
  } else {
    const data = JSON.parse(body).data;
    assert.equal(data.slug, 'sample-' + key);
    if (!expected.has(key)) expected.set(key, data);
    assert.deepEqual(data, expected.get(key));
  }
  return ms;
}

exports.phase = async (db, pid, name, cookie, dispatcher, until) => {
  const denied = await fetch(origin + '/api/v1/favorites', {
    dispatcher,
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: { origin, 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify({ mediaRefs: [ref] }),
  });
  assert.equal(denied.status, 401);
  await denied.text();
  await client(name, cookie, dispatcher);
  await until(() => polls >= 3);
  console.log(name, 'polling recovered');
  for (const kind of ['distinct', 'hot', 'stream', 'poster', 'poster', 'poster']) {
    if (kind === 'hot') {
      const warm = await fetch(origin + '/api/v1/media/catalog/sample-1', { dispatcher });
      assert.deepEqual((await warm.json()).data, expected.get(1));
    }
    await db.query('select pg_stat_statements_reset()');
    let pool = 0,
      active = 0,
      rss = 0;
    const sample = async () => {
      const {
        rows: [row],
      } = await db.query(`select count(*)::int n,count(*) filter(where state='active')::int busy
    from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()`);
      pool = Math.max(pool, row.n);
      active = Math.max(active, row.busy);
      rss = Math.max(
        rss,
        Number(/VmRSS:\s+(\d+)/.exec(readFileSync('/proc/' + pid + '/status', 'utf8'))[1]),
      );
    };
    await sample();
    let sampling = Promise.resolve();
    const timer = setInterval(() => {
      sampling = sampling.then(sample);
    }, 10);
    try {
      const times = await Promise.all(
        Array.from({ length: 96 }, (_, i) => measure(kind, i, dispatcher)),
      );
      clearInterval(timer);
      await sampling;
      await sample();
      const {
        rows: [sql],
      } = await db.query(
        `select coalesce(sum(calls),0)::int calls,round(coalesce(sum(total_exec_time),0))::int ms from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
         and query not like '%pg_stat_%'`,
      );
      assert(pool <= 10);
      console.log(name, kind, {
        p95: times.sort((a, b) => a - b)[Math.ceil(0.95 * times.length) - 1].toFixed(2),
        rss,
        pool,
        active,
        sql,
      });
    } finally {
      clearInterval(timer);
    }
  }

  console.log(name, 'cancel poster');
  const url = origin + '/api/v1/media/assets/poster/' + 'f'.repeat(64) + '.jpg';
  const response = await fetch(url, { dispatcher, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert(!(await reader.read()).done);
  await reader.cancel();
  const { readdirSync, readlinkSync } = require('node:fs');
  const dir = '/proc/' + pid + '/fd/';
  await until(
    () =>
      !readdirSync(dir).some((fd) => {
        try {
          return readlinkSync(dir + fd).endsWith('f'.repeat(64) + '.jpg');
        } catch (e) {
          if (e.code !== 'ENOENT') throw e;
          return false;
        }
      }),
  );
  console.log(name, 'cancelled poster released');
};
