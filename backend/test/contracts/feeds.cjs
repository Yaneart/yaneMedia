const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { run, registry } = require('./catalog.cjs');
const { seed } = require('./catalog-fixture.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { answer } = require('./external-fetch.cjs');
const base = 'http://127.0.0.1:3100/api/v1/media/';
const start = Date.parse('2026-01-01T12:30:00Z');
const clock = (ms) => fs.writeFileSync('/fixture/clock', String(ms));
const schedule = 'releases?type=series&period=schedule';
async function record(db) {
  const requests = [];
  async function get(path, tag) {
    fs.writeFileSync('/fixture/calls', '');
    const r = await fetch(base + path, {
      headers: tag ? { 'If-None-Match': tag } : {},
      signal: AbortSignal.timeout(15000),
    });
    const result = r.status === 304 ? null : await r.json();
    const calls = fs
      .readFileSync('/fixture/calls', 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((s) => (s.startsWith('{') ? JSON.parse(s).path : s))
      .sort();
    const row = {
      path,
      status: r.status,
      cache: r.headers.get('cache-control'),
      etag: r.headers.get('etag'),
      result,
      calls,
    };
    assert.doesNotMatch(
      JSON.stringify(result),
      /fixture-only-key|api_key|"(?:popularity|providerId|imdb|ids)"/,
    );
    requests.push(row);
    return row;
  }
  for (const path of [
    'kids',
    'north/recommendations',
    'south/recommendations',
    'show11/recommendations',
    'releases',
    schedule,
  ]) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.ok(r.etag);
    assert.equal((await get(path, 'W/' + r.etag)).status, 304);
  }
  for (const path of [
    'kids/search',
    'kids/search?query=A',
    'kids/search?query=%EF%BB%BFA',
    'kids/details/show48',
    'kids/search?query=Mixed',
    'kids/search?query=North',
    'kids/search?query=Broken',
    'kids/details/south',
    'kids/details/imdb:tt0000002',
    'kids/details/show11',
    'kids/details/unknown',
    'kids/details/north',
    'unknown/recommendations',
    'east/recommendations',
    'releases?page=51',
    'releases?period=schedule',
    'releases?type=bad',
    'releases?page=1&page=2',
    'releases?period=upcoming',
    'releases?type=series',
    'releases?type=series&page=2',
    'releases?type=series&page=3',
    'releases?type=series&page=2',
    'releases?type=series&period=upcoming',
    schedule + '&page=2',
    'releases?type=anime',
    'releases?type=anime&period=upcoming',
    'releases?type=anime&period=schedule',
  ])
    await get(path);
  const fresh = await get('kids/search?query=New');
  const ref = fresh.result.data[0].mediaRef;
  assert.match(ref, /^work_[a-f0-9-]{36}$/);
  const state = await registry(db);
  assert.equal(
    state.aliases.find((a) => a.namespace === 'imdb' && a.value === 'tt9000060').media_ref,
    ref,
  );
  assert.equal(state.works.find((w) => w.media_ref === ref).slug, fresh.result.data[0].slug);
  // Only the newly allocated UUID differs between the independent databases.
  return JSON.parse(JSON.stringify({ requests, ...state }).replaceAll(ref, 'work_new'));
}
const sleep = require('node:timers/promises').setTimeout;
const fault = (value) => fs.writeFileSync('/fixture/fault', value);
const calls = () => fs.readFileSync('/fixture/calls', 'utf8').trim().split('\n');
async function waitFor(test, limit = 5000) {
  const end = Date.now() + limit;
  while (!test()) {
    assert.ok(Date.now() < end, 'timeout: ' + calls());
    await sleep(25);
  }
}
async function read() {
  const r = await fetch(base + schedule, { signal: AbortSignal.timeout(5000) });
  if (r.status >= 400) assert.equal(r.headers.get('cache-control'), 'no-store');
  const body = await r.json();
  return r.status === 200 ? body.data : r.status;
}
async function lifecycle(db, child) {
  // The first TMDB pass fails. Anime still warms, then the next tick retries TV.
  await waitFor(() => calls().filter((p) => p === '/api/graphql').length === 3);
  assert.equal(calls().filter((p) => p === '/3/discover/tv').length, 4);
  fault('');
  await waitFor(() => calls().includes('/3/tv/49'), 35000);
  await sleep(200);
  const normal = await read();
  assert.equal(normal.items[0].slug, 'show20');
  assert.equal(normal.partial, false);
  assert.equal(calls().filter((p) => p === '/api/graphql').length, 3);
  fs.writeFileSync('/fixture/calls', '');
  fault('partial');
  clock(start + 300000);
  const stale = await Promise.all(Array.from({ length: 10 }, read));
  assert.ok(stale.every((v) => v.items[0].slug === 'show20'));
  await waitFor(() => calls().includes('/3/tv/49'));
  await sleep(200);
  assert.deepEqual(await read(), normal);
  assert.equal(calls().filter((p) => p === '/3/discover/tv').length, 2);
  fault('down');
  clock(start + 330000);
  assert.deepEqual(await read(), normal);
  await waitFor(() => calls().filter((p) => p === '/3/discover/tv').length === 3);
  await sleep(200);
  clock(start + 3600000);
  const before = calls().length;
  const failed = await Promise.all(Array.from({ length: 10 }, read));
  assert.ok(failed.every((status) => status === 503));
  assert.equal(calls().length, before + 1);
  fault('');
  assert.deepEqual(await read(), normal);
  clock(Date.parse('2026-01-01T20:59:59Z'));
  assert.deepEqual(await read(), normal);
  clock(Date.parse('2026-01-01T21:00:00Z'));
  assert.deepEqual((await read()).items, []);
  const exit = once(child, 'exit');
  child.kill('SIGTERM');
  assert.deepEqual(await exit, [0, null]);
  console.log('Warmup retry, shared refresh, partial, expiry, Moscow midnight and SIGTERM passed');
  return calls();
}
async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
    await db.query("update media_catalog_items set year=2025 where media_ref='imdb:tt0000001'");
    await db.query(
      "update media_collections set stable_id='kids-test' where stable_id='home-editorial-picks'",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('north','south','east')",
    );
    for (let i = 11; i < 90; i++) {
      const ref = 'work_00000000-0000-4000-8000-0000000000' + i;
      await db.query('insert into media_works(media_ref,type,slug) values ($1,$2,$3)', [
        ref,
        i < 20 ? 'anime' : 'series',
        'show' + i,
      ]);
      await db.query(
        'insert into media_work_aliases(namespace,value,media_ref) values ($1,$2,$3)',
        [i < 20 ? 'shikimori' : 'tmdb', String(i), ref],
      );
    }
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'imdb','broken',media_ref from media_works where slug='show48'",
    );
  });
  Object.assign(process.env, {
    EXTERNAL_FIXTURE: '1',
    FEEDS_FIXTURE: '1',
    MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
    TMDB_API_KEY: 'fixture-only-key',
    MEDIA_ENGINE_SHIKIMORI_USER_AGENT: 'yaneMedia',
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'https://' + req.headers.host);
    let body = '';
    for await (const chunk of req) body += chunk;
    if (fs.existsSync('/fixture/hold')) {
      fs.appendFileSync('/fixture/calls', url.pathname + '\n');
      return;
    }
    const r = answer(url, body ? JSON.parse(body) : undefined);
    fs.appendFileSync('/fixture/calls', url.pathname + '\n');
    if (r.status === 503) await sleep(80);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  server.listen(process.env.MEDIA_EGRESS_SOCKET);
  await once(server, 'listening');
  try {
    const mode = 'public';
    clock(start);
    const nest = await run(mode, mode + '_1', record);
    const rust = await run(mode, mode + '_2', record, true);
    const get = (p) => rust.requests.find((r) => r.path === p);
    const slugs = (p) => get(p).result.data.items.map((v) => v.slug);
    assert.equal(get('kids/details/south').status, 404);
    assert.equal(get('kids/details/north').status, 200);
    assert.equal(get('kids/search?query=Mixed').result.data[0].slug, 'east');
    assert.equal(get('show11/recommendations').result.data[0].slug, 'show12');
    const second = rust.requests.filter((r) => r.path === 'releases?type=series&page=2');
    assert.equal(second[0].result.data.partial, false);
    assert.equal(get('releases?type=series&page=3').result.data.partial, true);
    assert.equal(second[0].etag, second[1].etag);
    assert.deepEqual(slugs('releases?type=series&page=2').slice(0, 5), [
      'show45',
      'show46',
      'show47',
      'show48',
      'show49',
    ]);
    assert.deepEqual(slugs(schedule).slice(0, 3), ['show20', 'show49', 'show48']);
    assert.deepEqual(slugs(schedule + '&page=2'), ['show26', 'show25', 'show22']);
    assert.deepEqual(slugs('releases?type=anime&period=schedule'), [
      'show15',
      'show11',
      'show16',
      'show13',
    ]);
    for (const row of nest.requests) {
      if (
        row.status >= 400 &&
        (row.path.endsWith('/recommendations') || row.path.startsWith('releases?'))
      ) {
        assert.equal(row.cache, 'public, max-age=60, stale-while-revalidate=86400');
        row.cache = 'no-store';
      }
    }
    assert.deepEqual(rust, nest);
    console.log(mode, nest.requests.length, 'feed requests and registry match');
    process.env.YANEMEDIA_RELEASE_WARMUP = '1';
    fs.writeFileSync('/fixture/calls', '');
    fs.writeFileSync('/fixture/hold', '');
    await run(
      'public',
      'interrupt',
      async (db, child) => {
        await waitFor(() => calls().length === 2);
        assert.deepEqual(calls(), ['/3/discover/tv', '/3/discover/tv']);
        const exit = once(child, 'exit');
        child.kill('SIGTERM');
        await waitFor(() => child.exitCode !== null, 3000);
        assert.deepEqual(await exit, [0, null]);
        return calls();
      },
      true,
    );
    fs.unlinkSync('/fixture/hold');
    fs.writeFileSync('/fixture/calls', '');
    fault('down');
    await run('public', 'warm', lifecycle, true);
  } finally {
    server.close();
  }
}
main();
