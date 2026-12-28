const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { answer } = require('./external-fetch.cjs');
const { run } = require('./catalog.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { seed } = require('./catalog-fixture.cjs');
const stream = process.argv[2] === '--stream' ? require('./stream.cjs') : null;
async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
    await db.query("delete from media_work_aliases where namespace='imdb' and value='tt0000004'");
    await db.query(
      "update media_work_aliases set media_ref=(select media_ref from media_works where slug='north') where namespace='kinopoisk'",
    );
    await db.query("update media_catalog_items set year=2025 where media_ref='imdb:tt0000001'");
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('north','south','east')",
    );
    for (const n of [11, 12, 13, 14, 15]) {
      const ref = 'work_00000000-0000-4000-8000-0000000000' + n;
      await db.query("insert into media_works(media_ref,type,slug) values ($1,'anime',$2)", [
        ref,
        'moon' + n,
      ]);
      await db.query(
        "insert into media_work_aliases(namespace,value,media_ref) values ('shikimori',$1,$2),('myAnimeList',$1,$2)",
        [String(n), ref],
      );
    }
    await db.query(
      "update media_work_aliases set value='9001' where namespace='myAnimeList' and value='14'",
    );
    await db.query(
      "insert into media_works(media_ref,type,slug) values ('work_00000000-0000-4000-8000-000000000007','movie','missing')",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb','7','work_00000000-0000-4000-8000-000000000007')",
    );
  });
  Object.assign(process.env, {
    EXTERNAL_FIXTURE: '1',
    VIDEO_FIXTURE: '1',
    COLLAPS_API_KEY: 'fixture-only-key',
    MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
    TMDB_API_KEY: 'fixture-only-key',
    MEDIA_ENGINE_SHIKIMORI_USER_AGENT: 'yaneMedia',
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'https://' + req.headers.host);
    let body = '';
    for await (const chunk of req) body += chunk;
    if (stream && (await stream.hold(url, res))) return;
    const r = answer(url, body ? JSON.parse(body) : undefined);
    fs.appendFileSync(
      '/fixture/calls',
      JSON.stringify({
        path: url.pathname,
        userAgent: req.headers['user-agent'],
        query: [...url.searchParams].filter(([k]) => !/token|key/i.test(k)),
      }) + '\n',
    );
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  server.listen(process.env.MEDIA_EGRESS_SOCKET);
  await once(server, 'listening');
  const proxy = await stream?.proxy();
  const capture = stream?.record ?? record;
  try {
    for (const mode of ['home', 'public']) {
      const nest = await run(mode, mode + '_1', () => capture(mode + '-nest'));
      const rust = await run(mode, mode + '_2', () => capture(mode + '-rust'), true);
      assert.deepEqual(rust, nest);
      console.log(mode, rust.length, stream ? 'SSE' : '', 'availability responses match');
    }
  } finally {
    proxy?.kill();
    server.close();
  }
}
async function record(name) {
  const trace = [];
  async function get(key = 'north', query = '', phase = 'normal', agent = 'Player/1') {
    fs.writeFileSync('/fixture/phase', phase);
    fs.writeFileSync('/fixture/calls', '');
    const path = key + '/availability' + query;
    const res = await fetch('http://127.0.0.1:3100/api/v1/media/' + path, {
      headers: { 'User-Agent': agent },
      signal: AbortSignal.timeout(20000),
    });
    const result = await res.json();
    const calls = fs
      .readFileSync('/fixture/calls', 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse);
    const row = {
      path,
      phase,
      agent,
      status: res.status,
      cache: res.headers.get('cache-control'),
      result,
      calls,
    };
    assert.doesNotMatch(JSON.stringify(row), /fixture-only-key/i);
    if (result.data) {
      assert.ok(Number.isFinite(Date.parse(result.data.checkedAt)));
      for (const source of result.data.sources.filter((s) => s.kind === 'mp4')) {
        const ttl = Date.parse(source.expiresAt) - Date.parse(result.data.checkedAt);
        assert.ok(ttl > 270000 && ttl <= 300000);
      }
    }
    const video = calls.filter((c) => c.path.includes('/player/sv/'));
    for (const c of video) assert.equal(c.userAgent, agent);
    trace.push(row);
    return result.data;
  }
  for (const q of [
    '?seasonNumber=1',
    '?episodeNumber=-1',
    '?episodeNumber=1.2',
    '?episodeNumber=1&episodeNumber=2',
    '?episodeNumber=0',
    '?absoluteEpisodeNumber=1',
  ])
    await get('north', q);
  await get('missing');
  await get('south');
  assert.deepEqual((await get('imdb:tt0000004')).sources, []);
  const cold = await get();
  assert.deepEqual(
    cold.sources.map((s) => s.quality.label),
    ['HD', '1080p', '720p'],
  );
  assert.equal(cold.sources[1].translation.type, 'dub');
  const videoCalls = () => trace.at(-1).calls.filter((c) => c.path.includes('/player/sv/')).length;
  assert.equal(videoCalls(), 2);
  assert.deepEqual((await get()).sources, cold.sources);
  assert.equal(videoCalls(), 0);
  const partial = await get('north', '', 'partial', 'Player/2');
  assert.equal(videoCalls(), 2);
  assert.deepEqual(
    partial.sources.map((s) => s.kind),
    ['mp4', 'mp4', 'embed'],
  );
  const fallback = await get('north', '', 'down', 'Player/3');
  assert.equal(fallback.degraded, true);
  assert.deepEqual(fallback.sources, [cold.sources[0]]);
  assert.deepEqual((await get('north', '?episodeNumber=1', 'down', 'Player/4')).sources, []);
  assert.deepEqual(
    (await get('north', '', 'denied', 'Player/5')).sources.map((s) => s.kind),
    ['mp4', 'mp4'],
  );
  await get('north', '', 'down', 'Player/6');
  assert.equal(trace.at(-1).status, 503);
  for (const q of [
    '',
    '?seasonNumber=1&episodeNumber=2',
    '?episodeNumber=0',
    '?seasonNumber=1&episodeNumber=2&absoluteEpisodeNumber=3',
  ])
    await get('east', q);
  const ep = '?seasonNumber=1&episodeNumber=13&absoluteEpisodeNumber=';
  const firstSource = (data) => data.episodes[0].sources[0];
  assert.equal(firstSource(await get('moon13', ep + '13')).url, 'https://cdn.test/1.m3u8');
  assert.equal(
    firstSource(await get('moon13', ep + '13', 'combined', 'Player/2')).url,
    'https://cdn.test/13.m3u8',
  );
  assert.deepEqual((await get('moon13', ep + '14')).episodes, []);
  await get('moon12', ep + '13');
  await get('moon15', ep + '13');
  const suffix = firstSource(
    await get('moon14', '?seasonNumber=2&episodeNumber=1&absoluteEpisodeNumber=23'),
  );
  assert.equal(suffix.url, 'https://player.test/moon/11');
  assert.deepEqual(suffix.episode, {
    seasonNumber: 2,
    episodeNumber: 1,
    absoluteEpisodeNumber: 23,
  });
  assert.ok(!trace.at(-1).calls.some((c) => c.path.includes('9001')));
  await get('tmdb:8');
  await get('imdb:tt0000008');
  fs.writeFileSync('/output/' + name + '.json', JSON.stringify(trace, null, 2));
  return trace.map(({ calls, ...row }) =>
    JSON.parse(
      JSON.stringify(
        {
          ...row,
          titles: calls
            .filter((c) => c.path.endsWith('/search/releases'))
            .map((c) => Object.fromEntries(c.query).query),
        },
        (k, v) => (['checkedAt', 'expiresAt'].includes(k) ? 'time' : v),
      ),
    ),
  );
}
main();
