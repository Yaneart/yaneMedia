const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, rmSync } = require('node:fs');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  EditorialCatalogRepository,
} = require('../../src/media/catalog/editorial-catalog.repository');
const { MediaCatalogService } = require('../../src/media/catalog/media-catalog.service');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { Pool } = require('pg');
const { connected, prepare, snapshot, url } = require('./postgres.cjs');
const { seed } = require('./catalog-fixture.cjs');

const north = 'imdb:tt0000001';
const alias = 'kinopoisk:2000001';
const refs = [
  alias,
  'legacy',
  'work_00000000-0000-4000-8000-000000000005',
  'missing',
  north,
  'imdb:tt0000002',
  alias,
  'imdb:tt0000003',
];
const movie = { scope: 'catalog', type: 'movie' };
const home = { scope: 'home', type: null };

async function nest(client, options) {
  const db = drizzle(client);
  const repo = new EditorialCatalogRepository({ db });
  const pool = new Pool({ connectionString: url + 'catalog_nest' });
  const registry = new MediaRegistryService({ db: drizzle(pool) });
  const writes = [];
  const merge = registry.resolveOrMergeVerified.bind(registry);
  registry.resolveOrMergeVerified = (input) => {
    const pending = merge(input);
    writes.push(pending);
    return pending;
  };
  const service = new MediaCatalogService(null, repo, registry);
  try {
    const rows = await repo.findPublishedCollectionItems(options);
    const count = await repo.countPublishedCollections(options);
    const total = await repo.countPublishedItems();
    const matches = (await repo.findPublishedItemMatches(refs)).map(
      ({ requestedMediaRef, item }) => [requestedMediaRef, item],
    );
    if (!options.kids) service.assertPublishedCatalog(options.limit ? count : rows.length);
    const routes = [...(await service.registerPublishedRows(rows))];
    const links = [...(await registry.resolveRoutes(refs))];
    return { rows, count, total, matches, routes, links };
  } catch (error) {
    if (!error.getStatus && !error.message.startsWith('Stored catalog identity')) throw error;
    return { status: error.getStatus?.() ?? 500, message: error.message };
  } finally {
    // Promise.all rejects as soon as one registration fails.
    await Promise.allSettled(writes);
    await pool.end();
  }
}

function rust(options) {
  rmSync('/fixture/result.json', { force: true });
  execFileSync('/probe', ['--ignored', '--exact', 'catalog::tests::compare', '--nocapture'], {
    env: { INPUT: JSON.stringify({ ...options, refs }) },
    timeout: 15000,
  });
  return JSON.parse(readFileSync('/fixture/result.json'));
}

async function plans(db) {
  const result = {};
  for (const [file, params] of Object.entries({
    collections: ['catalog', 'movie', false, 1, 0],
    matches: [refs],
    identities: [[north, alias]],
    count_items: [],
    count_collections: ['catalog', 'movie'],
  })) {
    const sql = readFileSync('/catalog/' + file + '.sql', 'utf8');
    const { rows } = await db.query('explain (analyze,buffers,format json) ' + sql, params);
    const plan = rows[0]['QUERY PLAN'][0];
    assert.ok(plan.Plan['Actual Rows'] > 0 && plan.Plan['Shared Hit Blocks'] > 0);
    result[file] = plan;
  }
  writeFileSync('/output/plans.json', JSON.stringify(result, null, 2));
}

async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
    await db.query(`
 insert into media_catalog_identities(revision_id,media_ref,external_media_ref,provenance)
 select id,'imdb:tt0000001','imdb:tt0000001','staging' from catalog_revisions where status='staging';
 insert into media_catalog_identities(revision_id,media_ref,external_media_ref,provenance)
 select id,'imdb:tt0000004','anilist:42','extra' from catalog_revisions where status='published';
 insert into users(id,handle,display_name) values('10000000-0000-4000-8000-000000000001','fixture_one','One');
 insert into history_items(user_id,media_ref) select '10000000-0000-4000-8000-000000000001',media_ref from media_works where slug='legacy';
 insert into media_catalog_items(revision_id,media_ref,type,title,status)
 select id,'kinopoisk:2000001','movie','Legacy','ready' from catalog_revisions where status='published';
 insert into media_collections(revision_id,stable_id,scope,type,title,position)
 select id,'movie-aaa','catalog','movie','Earlier',1 from catalog_revisions where status='published';
 insert into media_collection_items(revision_id,collection_id,media_ref,position)
 select revision_id,id,'kinopoisk:2000001',1 from media_collections where stable_id='movie-aaa';
 insert into media_collection_items(revision_id,collection_id,media_ref,position)
 select revision_id,id,'imdb:tt0000002',2 from media_collections where stable_id='movie-aaa';
 update media_catalog_items set rating=8.5,short_description='Fixture',original_title='Nord',backdrop_asset_id=null where title='North';
 update media_collections set stable_id='kids-test' where stable_id='home-editorial-picks';
 `);
    await plans(db);
  });
  await connected('postgres', async (db) => {
    for (const name of ['catalog_nest', 'catalog_rust'])
      await db.query('create database ' + name + ' template fixture');
  });
  await connected('catalog_nest', (a) =>
    connected('catalog_rust', async (b) => {
      const trace = [];
      async function change(sql) {
        await a.query(sql);
        await b.query(sql);
      }
      async function check(options, status) {
        const expected = await nest(a, options);
        assert.equal(expected.status, status);
        const actual = rust(options);
        const left = await snapshot(a),
          right = await snapshot(b);
        // A newly allocated work has a random UUID and wall-clock dates.
        function normalize(result, state) {
          const created = state.media_works.find((w) => w.slug === 'east-new');
          if (created) assert.match(created.media_ref, /^work_[\da-f-]{36}$/);
          for (const w of state.media_works) {
            if (w.slug === 'legacy' && w.redirect_media_ref) delete w.updated_at;
            if (w === created) {
              delete w.created_at;
              delete w.updated_at;
            }
          }
          for (const row of state.media_work_aliases)
            if (row.media_ref === created?.media_ref || row.namespace === 'aniList')
              delete row.created_at;
          const text = JSON.stringify({ result, state });
          return JSON.parse(created ? text.replaceAll(created.media_ref, 'new-work') : text);
        }
        const entry = normalize(expected, left);
        assert.deepEqual(normalize(actual, right), entry);
        trace.push({ options, ...entry });
        return expected;
      }
      await change(
        "insert into media_work_aliases(namespace,value,media_ref,created_at) select 'imdb','tt9999999',media_ref,created_at from media_works where slug='legacy'",
      );
      // The last registration fails synchronously before the earlier SQL conflict.
      await change(`insert into media_catalog_items(revision_id,media_ref,type,title,status)
        select id,'kinopoisk:0','movie','Zero','ready' from catalog_revisions where status='published';
        insert into media_collection_items(revision_id,collection_id,media_ref,position)
        select revision_id,id,'kinopoisk:0',3 from media_collections where stable_id='movie-editorial-picks'`);
      await check(movie, 404);
      await change("delete from media_catalog_items where media_ref='kinopoisk:0'");
      await check({ scope: 'catalog' }, 409);
      assert.ok(
        trace
          .at(-1)
          .state.media_work_aliases.some(
            (row) => row.namespace === 'aniList' && row.value === '42',
          ),
      );
      await change("delete from media_work_aliases where value='tt9999999'");
      const first = await check(movie);
      assert.equal(first.routes[0][1].slug, 'north');
      assert.equal(first.rows.length, 4);
      assert.equal(first.total, 5);
      assert.deepEqual(await check(movie), first);
      await check({ ...movie, offset: 1, limit: 1 });
      await check({ ...movie, offset: 2, limit: 1 });
      await check({ scope: 'catalog' });
      await check(home);
      await check({ ...home, kids: true });
      await change(`delete from media_works where slug='east';
 update media_catalog_items set original_title='East new' where title='East'`);
      await check({ scope: 'catalog', type: 'series' });
      await change(`update media_catalog_items set active=false where title='South';
 update media_catalog_items set status='pending' where title='East';
 update media_collections set active=false where type='anime'`);
      const filtered = await check({ scope: 'catalog' });
      assert.equal(filtered.total, 2);
      assert.ok(filtered.matches.some(([, item]) => item.title === 'South'));
      await change(
        "update media_catalog_identities set external_media_ref='imdb:tt0000009' where external_media_ref='kinopoisk:2000001'",
      );
      await check(movie, 500);
      await change(`insert into media_catalog_items(revision_id,media_ref,type,title,status)
        select id,'tmdb:123','series','Invalid','ready' from catalog_revisions where status='published';
        insert into media_collection_items(revision_id,collection_id,media_ref,position)
        select revision_id,id,'tmdb:123',2 from media_collections where type='series'`);
      await check({ scope: 'catalog', type: 'series' }, 404);
      await change("update catalog_revisions set status='retired' where status='published'");
      await check(movie, 503);
      await check({ ...home, kids: true });
      writeFileSync('/output/catalog.json', JSON.stringify(trace, null, 2));
      console.log(trace.length, 'catalog comparisons, 14 tables and 5 SQL plans passed');
    }),
  );
}
main();
