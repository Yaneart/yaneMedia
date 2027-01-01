const assert = require('node:assert/strict');
const { run, registry } = require('./catalog.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { seed } = require('./catalog-fixture.cjs');

function clock(iso) {
  require('node:fs').writeFileSync('/fixture/clock', String(Date.parse(iso)));
}

async function home(db, get) {
  const page = 'home/collections';
  for (const [time, slug, expires] of [
    ['12:59:59.999', 'south', '13'],
    ['13:00:00', 'east', '14'],
    ['14:00:00', 'south', '15'],
    ['15:00:00', 'south', '16'],
    ['23:59:59', 'south', '00'],
  ]) {
    clock('2026-01-01T' + time + 'Z');
    const feed = await get('home');
    const featured = await get('home/featured');
    assert.equal(feed.featured.slug, slug);
    assert.equal(
      feed.featuredExpiresAt,
      (expires === '00' ? '2026-01-02' : '2026-01-01') + 'T' + expires + ':00:00.000Z',
    );
    assert.deepEqual(feed, {
      ...featured,
      continueWatching: [],
      collections: (await get(page)).collections,
    });
    assert.deepEqual(
      feed.collections.map((c) => [c.id, c.total]),
      [
        ['home-editorial-picks', 4],
        ['edge-of-your-seat', 1],
      ],
    );
    assert.equal(feed.partial || feed.stale || feed.degraded, false);
  }
  for (const query of [
    'limit=1',
    'offset=1&limit=1',
    'offset=2',
    'offset=0&limit=24',
    'offset=1e19',
  ])
    await get(page + '?' + query);
  for (const query of ['offset=-1', 'limit=0', 'limit=25', 'limit=1&limit=2'])
    await get(page + '?' + query, 400);
  await db.query(
    "update media_catalog_items set backdrop_asset_id=null where title in ('South','East')",
  );
  await get('home?empty', 503);
  await get('home/featured?empty', 503);
  await db.query("update media_collections set active=false where stable_id='featured'");
  await get('home?missing', 503);
  await get('home/featured?missing', 503);
  await get(page + '?missing');
}

async function record(db, rust = false) {
  const requests = [];
  async function request(path, status, method = 'GET', extra = {}) {
    const response = await fetch('http://127.0.0.1:3100/api/v1/media/' + path, {
      method,
      headers: { Origin: 'http://localhost:5173', ...extra },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const raw = await response.text();
    const json = raw ? JSON.parse(raw) : null;
    const headers = Object.fromEntries(response.headers);
    for (const key of ['date', 'connection', 'keep-alive', 'x-powered-by']) delete headers[key];
    if (method === 'OPTIONS') {
      if (headers.allow) assert.equal(headers.allow, 'GET,HEAD');
      delete headers.allow;
      delete headers['content-length'];
    }
    if (status === 200 && method === 'GET')
      assert.equal(
        headers.etag,
        '"' + require('node:crypto').createHash('sha256').update(raw).digest('base64url') + '"',
        path,
      );
    assert.equal(response.status, status, path + ' ' + JSON.stringify(json).slice(0, 200));
    requests.push({
      path,
      status,
      json,
      method,
      headers,
      contentType: response.headers.get('content-type'),
    });
    if (method !== 'OPTIONS')
      assert.equal(
        headers['cache-control'],
        rust && status >= 400 ? 'no-store' : 'public, max-age=60, stale-while-revalidate=86400',
        path,
      );
    return { json, headers, raw };
  }
  async function get(path, status = 200) {
    return (await request(path, status)).json.data;
  }
  async function validators(path) {
    const { headers } = await request(path, 200);
    await request(path, 200, 'HEAD');
    for (const tag of [headers.etag, '*, "other"', '"other", W/' + headers.etag])
      await request(path, 304, 'GET', { 'If-None-Match': tag });
    await request(path, 304, 'HEAD', { 'If-None-Match': headers.etag });
    await request(path, 200, 'GET', { 'If-None-Match': '"other"' });
    await request(path, 204, 'OPTIONS', {
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'If-None-Match',
    });
  }
  // The published alias has no registry entry until this summary request.
  const first = await get('catalog/kinopoisk%3A2000002');
  assert.equal(first.slug, 'south');
  for (const type of ['movie', 'series', 'anime']) {
    const path = 'catalog?type=' + type;
    await get(path);
    for (const page of ['0&limit=1', '1&limit=1', '0&limit=2', '0&limit=20', '30&limit=20'])
      await get(path + '&offset=' + page);
  }
  const picks = 'collections/editorial-picks';
  const all = await get(picks);
  assert.deepEqual(
    all.items.map((item) => item.slug),
    ['south', 'east', 'west', 'north'],
  );
  for (const query of [
    'offset=1',
    'limit=1',
    'offset=0&limit=24',
    'offset=4&limit=24',
    'offset=1&limit=2',
    'offset=&limit=1e0',
  ])
    await get(picks + '?' + query);
  for (const ref of [
    'north',
    'legacy',
    'imdb:tt0000001',
    'kinopoisk:2000001',
    'work_00000000-0000-4000-8000-000000000005',
    all.items[3].mediaRef,
  ]) {
    assert.deepEqual(await get('catalog/' + encodeURIComponent(ref)), all.items[3]);
  }
  await get('catalog/unknown', 404);
  for (const query of [
    '',
    'type=tv',
    'type=series&type=anime',
    'type=movie&limit=2',
    'type=anime&offset=1',
    'type=movie&offset=0&limit=21',
  ])
    await get('catalog?' + query, 400);
  for (const query of [
    'offset=0&limit=0',
    'offset=-1&limit=1',
    'offset=1.5&limit=1',
    'offset=0&limit=abc',
    'offset=0&limit=0x-1',
    'offset=1&limit=2&limit=2',
  ]) {
    await get('catalog?type=series&' + query, 400);
    await get(picks + '?' + query, 400);
  }
  await get(picks + '?limit=25', 400);
  for (const offset of ['1e19', '0x8000000000000000']) {
    const page = await get(picks + '?offset=' + offset);
    assert.equal(page.offset, Number(offset));
  }
  await request('catalog/unknown', 404, 'HEAD', { 'If-None-Match': '*' });
  const boundary = [];
  for (const [offset, expected] of [
    ['9223372036854775807', 200],
    ['0x7fffffffffffffff', 200],
    ['9.223372036854775807e18', 200],
    ['9223372036854775808', 400],
    ['0x8000000000000000', 400],
    ['1e19', 400],
  ]) {
    const path = 'catalog?type=movie&offset=' + offset + '&limit=1';
    const status = rust ? expected : 500;
    const { json, raw } = await request(path, status);
    if (status === 200) {
      assert.match(raw, /"offset":9223372036854775807[,}]/);
      assert.deepEqual(json.data.items, []);
      assert.deepEqual(json.data.collections, []);
      assert.equal(json.data.total, 2);
    } else {
      assert.deepEqual(
        json.error,
        rust
          ? { code: 'VALIDATION_FAILED', message: 'Bad Request Exception' }
          : { code: 'INTERNAL_ERROR', message: 'Internal server error' },
      );
    }
    // Preserve the wire number beyond Node's safe integer range.
    const entry = requests.pop();
    delete entry.json;
    boundary.push({ ...entry, raw });
  }
  for (const path of [
    'catalog?type=movie',
    'catalog/north',
    picks,
    'home',
    'home/featured',
    'home/collections',
  ])
    await validators(path);
  await home(db, get);
  const after = await registry(db);
  await db.query("update catalog_revisions set status='staging' where status='published'");
  await get('catalog?type=movie&offset=0&limit=3', 503);
  await get(picks + '?limit=3', 503);
  await get('catalog/south', 404);
  for (const path of ['home', 'home/featured', 'home/collections'])
    await get(path + '?unpublished', 503);
  return { requests, boundary, after };
}

async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
    // Slot order: movie, series, anime, movie without a backdrop.
    await db.query(`
 delete from media_collection_items where collection_id in (select id from media_collections where stable_id='featured');
 insert into media_collection_items(revision_id,collection_id,media_ref,position)
 select revision_id,id,'imdb:tt000000'||n,pos from media_collections
 cross join unnest(array[2,3,4,1]) with ordinality as slots(n,pos) where stable_id='featured';
 insert into media_collections(revision_id,stable_id,scope,title,position)
 select id,'edge-of-your-seat','home','Edge',7 from catalog_revisions where status='published';
 insert into media_collection_items(revision_id,collection_id,media_ref,position)
 select revision_id,id,'imdb:tt0000004',1 from media_collections where stable_id='edge-of-your-seat';
 `);
    await db.query(`
 insert into media_catalog_identities(revision_id,media_ref,external_media_ref,provenance)
 select id,'imdb:tt0000002','kinopoisk:2000002','fixture' from catalog_revisions where status='published';
 insert into media_collections(revision_id,stable_id,scope,type,title,position)
 select id,'movie-repeat','catalog','movie','Repeat',6 from catalog_revisions where status='published';
 insert into media_collection_items(revision_id,collection_id,media_ref,position)
 select revision_id,id,'imdb:tt0000002',1 from media_collections where stable_id='movie-repeat';
 update media_catalog_items set rating=8.5,short_description='Fixture',original_title='Nord',backdrop_asset_id=null where title='North';
 update media_catalog_items set poster_asset_id=null,year=null where title='West';
 `);
  });
  const mode = 'public';
  clock('2026-01-01T12:30:00Z');
  const nest = await run(mode, mode + '_1', (db) => record(db, false));
  clock('2026-01-01T12:30:00Z');
  const rust = await run(mode, mode + '_2', (db) => record(db, true), true);
  assert.deepEqual(rust.after, nest.after);
  assert.deepEqual(
    rust.requests,
    nest.requests.map((r) =>
      r.status < 400
        ? r
        : {
            ...r,
            headers: { ...r.headers, 'cache-control': 'no-store' },
          },
    ),
  );
  console.log(mode, nest.requests.length, 'HTTP responses, bigint boundary and registry passed');
  const capture = (rust) => (db) => {
    clock('2026-01-02T12:00:00Z');
    return require('./catalog-cache.cjs').cache(db, rust, clock);
  };
  const before = await run(mode, mode + '_cache_nest', capture(false));
  const after = await run(mode, mode + '_cache_rust', capture(true), true);
  assert.deepEqual(after, before);
  console.log(mode, 'cache limits, retry, failed and successful publication, race and TTL passed');
}
main();
