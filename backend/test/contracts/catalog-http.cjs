const assert = require('node:assert/strict');
const { run, registry } = require('./catalog.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { seed } = require('./catalog-fixture.cjs');

async function record(db) {
  const requests = [];
  async function get(path, status = 200) {
    const response = await fetch('http://127.0.0.1:3100/api/v1/media/' + path, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const json = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(json).slice(0, 200));
    requests.push({ path, status, json, contentType: response.headers.get('content-type') });
    return json.data;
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
  await get('catalog?type=movie&offset=1e19&limit=1', 500);
  const after = await registry(db);
  await db.query("update catalog_revisions set status='staging' where status='published'");
  await get('catalog?type=movie&offset=0&limit=3', 503);
  await get(picks + '?limit=3', 503);
  await get('catalog/south', 404);
  return { requests, after };
}

async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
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
  for (const mode of ['home', 'public']) {
    const nest = await run(mode, mode + '_1', record);
    const rust = await run(mode, mode + '_2', record, true);
    assert.deepEqual(rust, nest);
    console.log(mode, nest.requests.length, 'HTTP responses and registry match');
  }
}
main();
