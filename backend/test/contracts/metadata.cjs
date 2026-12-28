const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { answer } = require('./external-fetch.cjs');
const { run, registry } = require('./catalog.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { seed } = require('./catalog-fixture.cjs');
async function record(db, rust) {
  const requests = [];
  async function request(path, mediaRefs, raw) {
    fs.writeFileSync('/fixture/calls', '');
    const res = await fetch('http://127.0.0.1:3100/api/v1/media/' + path, {
      method: mediaRefs || raw ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: raw ?? (mediaRefs && JSON.stringify({ mediaRefs })),
      signal: AbortSignal.timeout(15000),
    });
    const result = await res.json();
    const paths = fs
      .readFileSync('/fixture/calls', 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => (line.startsWith('{') ? JSON.parse(line).path : line));
    const calls = paths.length;
    if (path.includes('Partial'))
      assert.equal(paths.includes('/ru-RU/meta/movie/tt0000001.json'), calls === 7);
    assert.doesNotMatch(
      JSON.stringify(result),
      /"(?:ids|sources|origins|provider|providers|warnings|cache|tookMs|externalIds)"|fixture-only-key|api_key/i,
    );
    requests.push({
      path,
      mediaRefs,
      raw,
      status: res.status,
      cache: res.headers.get('cache-control'),
      result,
      calls,
    });
    return result.data;
  }
  const batch = (...refs) => request('summaries/resolve', refs);
  for (const q of [
    '',
    'type=movie',
    'query=a&query=b',
    'query=%20%20',
    'query=North&type=unknown',
    'query=North&offset=251',
    'query=North&minimumRating=10.1',
    'query=North&limit=1.5',
    'query=North&year=-1',
    'query=' + 'a'.repeat(101),
    'query=North&genre=Animation&year=2025&type=movie&limit=2',
    'type=movie&country=US&query=Page',
    'type=movie&country=US&query=Page&limit=1',
    'type=movie&country=US&query=North&genre=Biography',
    'type=movie&country=US&offset=20&limit=1',
    'query=North&limit=0',
    'country=US',
    'country=123&type=movie',
    'query=North&type=movie',
    'query=North&type=movie',
    'query=Empty&type=movie',
    'query=Empty&type=movie',
    'query=Partial&type=movie',
    'query=North&type=movie&offset=1&limit=1',
    'query=Broken&type=movie',
    'query=Broken&type=movie&country=us',
    'country=US&type=movie',
    'country=us&type=movie&query=Page&offset=1&limit=1',
    'country=US&type=movie&genre=Unknown',
    'type=movie&genre=Drama&minimumRating=6.5&year=2025&limit=2',
    'type=movie&query=North&offset=250',
  ])
    await request('search?' + q);
  for (const key of ['north', 'south', 'east', 'invalid', 'imdb:tt0000001', 'imdb:tt0000008'])
    await request(key);
  await batch(...Array.from({ length: 101 }, (_, i) => 'kinopoisk:' + (i + 1)));
  for (const raw of ['{}', '[]', '{"mediaRefs":[null]}', '{"mediaRefs":42}', '{'])
    await request('summaries/resolve', undefined, raw);
  await batch();
  await batch('north');
  await batch('imdb:tt0000001', 'imdb:tt0000001');
  await batch('kinopoisk:2000001', 'imdb:tt0000002', 'imdb:tt0000001');
  await request('legacy');
  await request('work_00000000-0000-4000-8000-000000000005');
  for (let i = 0; i < 2; i++) await batch('imdb:tt0000001', 'imdb:tt0000006', 'imdb:tt0000008');
  await batch('imdb:tt0000006');
  await batch('imdb:tt0000009');
  await batch('imdb:tt0000009', 'imdb:tt0000001');
  await request('search?country=JP&type=anime');
  await request('search?country=JP&type=anime&query=Луна');
  await request('moon11');
  await request('moon13');
  await request('moon12');
  await request('moon15');
  await request(rust ? 'shikimori:00016' : 'shikimori:16');
  await batch(rust ? 'shikimori:00017' : 'shikimori:17', 'imdb:tt0000001');
  await request('shikimori:0');
  await request('shikimori:11');
  await batch('shikimori:13', 'imdb:tt0000001', 'shikimori:12');
  await batch('tmdb:7');
  await batch('tmdb:7', 'imdb:tt0000001');
  await db.query("delete from media_work_aliases where namespace='imdb' and value='tt0000001'");
  await request('imdb:tt0000001');
  return { requests, ...(await registry(db)) };
}
async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
    await db.query("update media_catalog_items set year=2025 where media_ref='imdb:tt0000001'");
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('north','south','east')",
    );
    for (const n of [11, 12, 13, 14, 15, 16, 17]) {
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
      "delete from media_work_aliases where namespace='shikimori' and value in ('16','17')",
    );
    await db.query(
      "insert into media_works(media_ref,type,slug) values ('work_00000000-0000-4000-8000-000000000007','movie','missing')",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb','7','work_00000000-0000-4000-8000-000000000007')",
    );
    for (const n of [6, 8, 9]) {
      const ref = 'work_00000000-0000-4000-8000-00000000000' + n;
      await db.query("insert into media_works(media_ref,type,slug) values ($1,'movie',$2)", [
        ref,
        'external' + n,
      ]);
      await db.query(
        "insert into media_work_aliases(namespace,value,media_ref) values ('imdb',$1,$2),('tmdb',$3,$2)",
        ['tt000000' + n, ref, String(n)],
      );
    }
  });
  Object.assign(process.env, {
    EXTERNAL_FIXTURE: '1',
    MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
    TMDB_API_KEY: 'fixture-only-key',
    MEDIA_ENGINE_SHIKIMORI_USER_AGENT: 'yaneMedia',
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'https://' + req.headers.host);
    let body = '';
    for await (const chunk of req) body += chunk;
    const r = answer(url, body ? JSON.parse(body) : undefined);
    fs.appendFileSync('/fixture/calls', url.pathname + '\n');
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  server.listen(process.env.MEDIA_EGRESS_SOCKET);
  await once(server, 'listening');
  try {
    for (const mode of ['home', 'public']) {
      const nest = await run(mode, mode + '_1', (db) => record(db, false));
      const rust = await run(mode, mode + '_2', (db) => record(db, true), true);

      // Compare unregistered padded aliases against their normalized Nest requests.
      const locator = nest.requests.find((r) => r.path === 'shikimori:16');
      assert.equal(locator.status, 200);
      locator.path = 'shikimori:00016';
      const batch = nest.requests.find((r) => r.mediaRefs?.[0] === 'shikimori:17');
      assert.equal(batch.result.data.matches.length, 2);
      batch.mediaRefs[0] = 'shikimori:00017';
      const zero = (t) => t.requests.find((r) => r.path === 'shikimori:0');
      assert.equal(zero(nest).calls, 1);
      assert.equal(zero(rust).calls, 0);
      zero(nest).calls = 0;

      // Keep the parser diagnostic private, even for malformed requests.
      const malformed = (t) => t.requests.find((r) => r.raw === '{');
      assert.equal(malformed(nest).cache, null);
      assert.match(malformed(nest).result.error.message, /JSON/);
      malformed(nest).cache = 'no-store';
      malformed(nest).result.error.message = 'Invalid request body';
      // Cinemeta provides a numeric year without releaseInfo. Only Rust keeps it.
      const partial = (t) => t.requests.find((r) => r.path.includes('Partial'));
      assert.equal(partial(nest).result.data[0].year, undefined);
      assert.equal(partial(rust).result.data[0].year, 2025);
      assert.equal(partial(nest).calls, 7);
      assert.equal(partial(rust).calls, 6);
      partial(nest).result.data[0].year = 2025;
      partial(nest).calls = 6;
      const get = (path) => rust.requests.find((r) => r.path === path).result.data;
      assert.deepEqual(get('search?query=Empty&type=movie'), []);
      assert.deepEqual(
        get('moon11').animeSeasonChain.map((v) => [
          v.slug,
          v.number,
          v.seasonEpisodeOffset,
          v.absoluteEpisodeOffset,
        ]),
        [
          ['moon11', 1, 0, 0],
          ['moon13', 1, 12, 12],
          ['moon14', 2, 0, 22],
        ],
      );
      assert.deepEqual(get('moon13').animeSeasonChain, get('moon11').animeSeasonChain);
      assert.equal(get('moon12').animeSeasonChain, undefined);
      assert.equal(get('moon15').animeSeasonChain, undefined);
      assert.ok(get('moon11').animeSeasonChain.every((v) => v.canonicalMappingVerified === false));
      assert.deepEqual(
        get('search?type=movie&country=US&query=Page').map((v) => v.slug),
        ['south', 'north'],
      );
      const external = rust.requests.filter((r) => r.mediaRefs?.[1] === 'imdb:tt0000006');
      assert.deepEqual(
        external.map((r) => r.calls),
        [1, 0],
      );
      assert.deepEqual(
        external[0].result.data.matches.map((v) => [v.requestIndex, v.item.slug]),
        [
          [0, 'north'],
          [1, 'external6'],
          [2, 'external8'],
        ],
      );
      const unavailable = rust.requests.filter((r) => r.mediaRefs?.[0] === 'tmdb:7');
      assert.deepEqual(
        unavailable.map((r) => r.status),
        [503, 201],
      );
      assert.equal(unavailable[1].result.data.partial, true);
      assert.equal(unavailable[1].result.data.matches[0].requestIndex, 1);
      assert.equal(get('legacy').details.mediaRef, get('north').details.mediaRef);
      assert.equal(get('east').details.seasons[0].episodesCount, 5);
      assert.deepEqual(rust, nest);
      console.log(mode, nest.requests.length, 'DTOs and registry match');
    }
  } finally {
    server.close();
  }
}
main();
