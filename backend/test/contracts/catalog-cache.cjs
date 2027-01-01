const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { Agent, interceptors } = require('undici');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  EditorialCatalogRepository,
} = require('../../src/media/catalog/editorial-catalog.repository');
const { connected } = require('./postgres.cjs');

async function read(path, status = 200, tag, method = 'GET') {
  const response = await fetch('http://127.0.0.1:3100/api/v1/media/' + path, {
    method,
    headers: tag ? { 'If-None-Match': tag } : {},
    signal: AbortSignal.timeout(5000),
  });
  const text = await response.text();
  assert.equal(response.status, status, path + ' ' + text.slice(0, 120));
  return { tag: response.headers.get('etag'), data: text ? JSON.parse(text).data : null };
}

async function blocked(db, pid) {
  for (let i = 0; i < 100; i++) {
    const { rows } = await db.query(
      'select pid from pg_stat_activity where $1=any(pg_blocking_pids(pid))',
      [pid],
    );
    if (rows.length) return rows.length;
    await sleep(10);
  }
  assert.fail('no SQL waiting for fixture lock');
}

async function cache(db, rust, clock) {
  const repo = new EditorialCatalogRepository({ db: drizzle(db) });
  const page = 'catalog?type=movie&offset=0&limit=2';
  const id = (await db.query("select id from catalog_revisions where status='staging'")).rows[0].id;
  const mediaRef = 'imdb:tt0000001';
  await repo.replaceStagingIdentities(id, [
    {
      mediaRef,
      identities: [mediaRef, 'kinopoisk:2000001', 'anilist:991'].map((mediaRef) => ({
        mediaRef,
        provenance: 'fixture',
      })),
    },
  ]);
  await repo.upsertStagingCollection(
    id,
    {
      stableId: 'movie-new',
      type: 'movie',
      scope: 'catalog',
      position: 1,
      title: 'New',
      active: true,
    },
    [{ mediaRef, position: 1 }],
  );
  const old = await read(page);
  assert.equal(old.data.total, 2);
  const north = old.data.items.find((i) => i.slug === 'north');
  assert.equal(north.title, 'North');
  // Retire a separate candidate while the Nest transaction is trying to promote it.
  const bad = await repo.createStagingRevision('failed');
  await connected(db.database, async (lock) => {
    await lock.query('begin');
    await lock.query("update catalog_revisions set status='retired' where id=$1", [bad]);
    const failure = assert.rejects(repo.publishRevision(bad), /not staging/);
    await connected(db.database, (monitor) => blocked(monitor, lock.processID));
    assert.deepEqual(await read(page + '&duringFailure'), old);
    await lock.query('commit');
    await failure;
    assert.deepEqual(await read(page + '&afterFailure'), old);

    // Block identity lookup after rows have been read. A second snapshot would
    // register the new alias against an old card. Nest is the publisher here.
    if (rust) {
      await lock.query('begin');
      await lock.query('lock media_catalog_identities in access exclusive mode');
      const readers = Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          read(page + '&race', i % 2 ? 304 : 200, i % 2 ? old.tag : null),
        ),
      );
      await blocked(db, lock.processID);
      await sleep(100);
      assert.equal(await blocked(db, lock.processID), 1);
      await repo.publishRevision(id);
      await lock.query('commit');
      for (const [i, r] of (await readers).entries())
        assert.deepEqual(r, i % 2 ? { tag: old.tag, data: null } : old);
      assert.equal(
        (await db.query("select from media_work_aliases where value='991'")).rowCount,
        0,
      );
    } else await repo.publishRevision(id);
  });

  const fresh = await read(page + '&cold', 200, old.tag);
  assert.notEqual(fresh.tag, old.tag);
  assert.equal(fresh.data.total, 1);
  assert.deepEqual(
    fresh.data.items.map((i) => i.title),
    ['Hidden'],
  );
  assert.equal((await read(page, 200, null, 'HEAD')).tag, fresh.tag);
  clock('2026-01-02T12:00:59.999Z');
  assert.deepEqual(await read(page), old);
  await read(page, 304, old.tag);
  clock('2026-01-02T12:01:00Z');
  assert.deepEqual(await read(page, 200, old.tag), fresh);
  await read(page, 304, fresh.tag);
  if (rust) assert.deepEqual(await read(page + '&race', 200, old.tag), fresh);
  for (const key of ['north', 'legacy', north.mediaRef, 'kinopoisk%3A2000001']) {
    assert.deepEqual((await read('catalog/' + key)).data, fresh.data.items[0]);
  }
  const poster = await fetch('http://127.0.0.1:3100' + north.poster.url);
  assert.equal(poster.status, 200);
  assert.ok((await poster.arrayBuffer()).byteLength);

  // Fill all 64 slots, refresh the oldest, then evict its neighbour.
  const key = (i) => 'catalog/north?slot=' + i;
  for (let i = 0; i < 64; i++) await read(key(i));
  await read(key(0));
  await read(key(64));
  await db.query(
    "update media_catalog_items set short_description=repeat('Я',262144) where revision_id=$1",
    [id],
  );
  assert.equal((await read(key(0))).data.shortDescription, undefined);
  assert.equal((await read(key(1))).data.shortDescription.length, 262144);
  await db.query('update media_catalog_items set short_description=null where revision_id=$1', [
    id,
  ]);
  assert.equal((await read(key(1))).data.shortDescription, undefined);
  const retry = 'catalog?type=movie&retry';
  await db.query("update catalog_revisions set status='staging' where id=$1", [id]);
  const client = new Agent().compose(interceptors.cache());
  const cached = () =>
    client.request({
      origin: 'http://127.0.0.1:3100',
      path: '/api/v1/media/' + retry,
      method: 'GET',
    });
  try {
    await read(retry, 503, '*');
    const failure = await cached();
    assert.equal(failure.statusCode, 503);
    await failure.body.dump();
    await repo.publishRevision(id);
    const repeat = await cached();
    assert.equal(repeat.statusCode, rust ? 200 : 503);
    const body = await repeat.body.json();
    if (rust) assert.deepEqual(body.data.items, fresh.data.items);
    else assert.ok(repeat.headers.age);
    const hit = await cached();
    assert.equal(hit.statusCode, repeat.statusCode);
    assert.ok(hit.headers.age);
    assert.deepEqual(await hit.body.json(), body);
  } finally {
    await client.close();
  }
  assert.deepEqual((await read(retry)).data.items, fresh.data.items);
  return { old, fresh };
}
module.exports = { cache };
