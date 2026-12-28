const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { prepare, connected, url } = require('./postgres.cjs');
const { seed, root, hash } = require('./catalog-fixture.cjs');

const origin = 'http://localhost:5173';
const base = 'http://127.0.0.1:3100/api/v1/';
async function run(mode, name, capture, rust = false, reuseMedia = false, restart = false) {
  if (!restart)
    await connected('postgres', (db) => db.query('create database ' + name + ' template fixture'));
  const media = '/fixture/media';
  if (!reuseMedia) {
    fs.rmSync(media, { recursive: true, force: true });
    fs.cpSync(root, media, { recursive: true });
  }
  const log = fs.openSync('/output/' + name + '.log', restart ? 'a' : 'w');
  const child = spawn(
    rust ? '/' + mode + '-server' : process.execPath,
    rust
      ? []
      : [
          '-r',
          'ts-node/register/transpile-only',
          'test/contracts/nest.cjs',
          mode,
          '--catalog',
          name,
        ],
    {
      stdio: ['ignore', log, log],
      env: {
        ...process.env,
        ...(rust && { LD_LIBRARY_PATH: '/backend/node_modules/@img/sharp-libvips-linux-x64/lib' }),
        DATABASE_URL: url + name,
        PORT: '3100',
        FRONTEND_ORIGIN: origin,
        TORRENT_STREAMING_ENABLED: 'false',
        MEDIA_ASSETS_ROOT: media,
        PROFILE_ASSETS_ROOT: '/fixture/profile',
        PLAYBACK_AD_VIDEOS_ROOT: '/fixture/ads',
      },
    },
  );
  fs.closeSync(log);
  const exited = once(child, 'exit');
  try {
    for (let i = 0; i < 100; i++) {
      assert.equal(child.exitCode, null, name + ' exited');
      const response = await fetch(base + (rust ? 'health' : 'rooms/watchlist/guest'), {
        signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      if (response) {
        assert.equal(response.status, rust ? 200 : mode === 'home' ? 404 : 401);
        await response.arrayBuffer();
        const trace = await connected(name, (db) => capture(db, child));
        fs.writeFileSync('/output/' + name + '.json', JSON.stringify(trace, null, 2));
        return trace;
      }
      await sleep(200);
    }
    throw Error(name + ' startup timeout');
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
}

async function main() {
  await prepare();
  execFileSync(
    'npm',
    [
      'test',
      '--',
      '--runInBand',
      '--runTestsByPath',
      'test/media/catalog/editorial-catalog-postgres.integration.spec.ts',
      'test/media/catalog/media-catalog-http.spec.ts',
      '--json',
      '--outputFile=/output/jest.json',
    ],
    { stdio: 'inherit', env: { ...process.env, EDITORIAL_CATALOG_POSTGRES_TEST: '1' } },
  );
  const report = require('/output/jest.json');
  assert.equal(report.numPassedTestSuites, 2);
  assert.equal(report.numPassedTests, report.numTotalTests);
  const assets = await connected('fixture', seed);
  let baseline;
  for (const mode of ['home', 'public']) {
    for (const n of [1, 2]) {
      const name = mode + '_' + n;
      const trace = await run(mode, name, async (db) => {
        const result = await record(db, assets);
        if (name === 'public_2') await negatives(result);
        return result;
      });
      // Keep execution order in the artifact. Only parallel reads can interleave.
      for (const { path, sql } of trace.requests) {
        if (path === 'home') sql.sort();
        if (path.startsWith('catalog?')) sql.splice(0, 3, ...sql.slice(0, 3).sort());
      }
      console.log(name, trace.requests.length, 'requests');
      baseline ??= trace;
      compare(trace, baseline);
    }
  }
  const digest = hash(JSON.stringify(baseline));
  console.log('4 mutations detected. SHA256', digest);
  assert.equal(digest, '97e340e706c0ed50ab631cfd5a3dc7467a3cee53394c114e8b61d5dd827fab4e');
}
async function registry(db) {
  return {
    works: (
      await db.query(
        'select media_ref,type,slug,redirect_media_ref from media_works order by media_ref',
      )
    ).rows,
    aliases: (
      await db.query(
        'select namespace,value,media_ref from media_work_aliases order by namespace,value',
      )
    ).rows,
  };
}

async function record(db, { poster, backdrop }) {
  const requests = [];
  const before = await registry(db);
  let current = before;
  async function request(path, method = 'GET', status = 200, extra = {}) {
    fs.writeFileSync('/fixture/sql', '');
    const headers = { Origin: origin, ...extra };
    const response = await fetch(base + 'media/' + path, {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(
      response.status,
      status,
      method + ' ' + path + ' ' + bytes.toString('utf8', 0, 180),
    );
    const fields = Object.fromEntries(response.headers);
    for (const name of ['date', 'connection', 'keep-alive']) delete fields[name];
    assert.equal(fields['access-control-allow-origin'], origin);
    const sql = fs.readFileSync('/fixture/sql', 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    const result = { method, path, headers, status, fields, sql };
    if (method !== 'GET' || status === 304) assert.equal(bytes.length, 0);
    else if (fields['content-type'].startsWith('image/')) {
      assert.ok(bytes.length);
      result.sha256 = hash(bytes);
    } else result.json = JSON.parse(bytes);
    const after = await registry(db);
    if (JSON.stringify(after) !== JSON.stringify(current)) result.registry = current = after;
    requests.push(result);
    return result;
  }
  async function check(path) {
    const cold = await request(path);
    const warm = await request(path);
    const etag = cold.fields.etag;
    assert.ok(etag);
    assert.equal(warm.fields.etag, etag);
    assert.deepEqual(warm.json, cold.json);
    assert.equal(warm.sha256, cold.sha256);
    assert.deepEqual(warm.sql, []);
    assert.equal(cold.sql.length > 0, !path.startsWith('assets/'));
    await request(path, 'GET', 304, { 'If-None-Match': etag });
    await request(path, 'HEAD');
    await request(path, 'OPTIONS', 204, {
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'If-None-Match',
    });
    return cold.json?.data;
  }
  const movie = await check('catalog?type=movie&offset=0&limit=2');
  assert.deepEqual(
    movie.items.map((item) => item.slug),
    ['south', 'north'],
  );
  assert.equal(current.works[4].redirect_media_ref, current.works[0].media_ref);
  assert.equal(
    current.aliases.find((a) => a.namespace === 'kinopoisk').media_ref,
    current.works[0].media_ref,
  );
  for (const type of ['series', 'anime']) await check('catalog?type=' + type + '&offset=0&limit=2');
  const home = await check('home');
  assert.equal(home.featuredExpiresAt, '2026-01-01T13:00:00.000Z');
  assert.deepEqual((await check('home/featured')).featured, home.featured);
  await check('home/collections?offset=0&limit=2');
  await check('collections/editorial-picks?offset=0&limit=24');
  for (const ref of ['north', 'legacy', 'imdb%3Att0000001', movie.items[1].mediaRef]) {
    assert.deepEqual(await check('catalog/' + ref), movie.items[1]);
  }
  for (const path of [
    'catalog?type=movie&limit=2',
    'home/collections?limit=0',
    'collections/editorial-picks?limit=25',
  ])
    await request(path, 'GET', 400);
  await request('catalog/unknown', 'GET', 404);
  for (const variant of [
    'backdrop/' + backdrop + '/card',
    'backdrop/' + backdrop + '/player-v1/1280',
    'backdrop/' + backdrop + '/hero-v1/960',
    'poster/' + poster + '/card-v1/384',
    'poster/' + poster + '/telegram-v1.jpg',
  ]) {
    await check('assets/' + variant);
    await request('assets/' + variant.replace(/\w{64}/, '0'.repeat(64)), 'GET', 404);
  }
  assert.deepEqual(
    requests.filter((r) => r.registry).map((r) => r.path),
    [requests[0].path],
  );
  return { poster, backdrop, before, requests };
}

function compare(trace, baseline) {
  assert.deepEqual(trace, baseline);
}
async function negatives(baseline) {
  // Change one byte on disk without changing the cache key, ETag or size.
  const file = '/fixture/media/backdrops/' + baseline.backdrop + '.card-v1.webp';
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(file, bytes);
  const card = baseline.requests.find((row) => row.path.endsWith('/card'));
  const response = await fetch(base + 'media/' + card.path, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('etag'), card.fields.etag);
  const changed = hash(Buffer.from(await response.arrayBuffer()));
  assert.equal(changed, hash(bytes));

  for (const change of [
    (rows) => rows[0].json.data.items.reverse(),
    (rows) => (rows[0].json.data.items[0].slug = 'wrong'),
    (rows) => (rows[0].fields.etag = '"wrong"'),
    (rows) => (rows.find((row) => row.path === card.path).sha256 = changed),
  ]) {
    const copy = structuredClone(baseline);
    change(copy.requests);
    assert.throws(() => compare(copy, baseline), assert.AssertionError);
  }
}

if (require.main === module) main();
module.exports = { run, registry };
