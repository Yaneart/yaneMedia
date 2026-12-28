import assert from 'node:assert/strict';
import { getMediaDetails } from '../src/entities/media/api/getMediaDetails';
import { searchMedia } from '../src/entities/media/api/searchMedia';
import { resolveMediaSummaries } from '../src/entities/media/api/resolveMediaSummaries';
function key(path) {
  const url = new URL(path, 'http://localhost/');
  url.searchParams.sort();
  return url.pathname + url.search;
}

for (const mode of ['home', 'public']) {
  const { requests } = await Bun.file(Bun.argv[2] + '/' + mode + '_2.json').json();
  globalThis.fetch = async (url, init) => {
    const path = String(url).split('/api/v1/media/')[1];
    const row = requests.find(
      (r) =>
        key(r.path) === key(path) &&
        (r.mediaRefs
          ? JSON.stringify({ mediaRefs: r.mediaRefs }) === init.body
          : !r.raw && init.body === undefined),
    );
    assert.ok(row, path);
    return Response.json(row.result, { status: row.status });
  };
  assert.equal((await searchMedia('North', { type: 'movie' }))[0].title, 'Север');
  assert.deepEqual(
    (await searchMedia('Page', { type: 'movie', country: 'US' })).map((v) => v.slug),
    ['south', 'north'],
  );
  assert.equal((await searchMedia('Partial', { type: 'movie' }))[0].year, 2025);
  assert.deepEqual(await searchMedia('Empty', { type: 'movie' }), []);
  await assert.rejects(searchMedia('Broken', { type: 'movie' }), { status: 503 });
  assert.equal((await getMediaDetails('legacy')).details.slug, 'north');
  assert.equal((await getMediaDetails('east')).details.seasons[0].episodesCount, 5);
  assert.equal((await getMediaDetails('moon13')).animeSeasonChain[2].absoluteEpisodeOffset, 22);
  await assert.rejects(getMediaDetails('south'), { status: 404 });
  const batch = await resolveMediaSummaries([
    'kinopoisk:2000001',
    'imdb:tt0000002',
    'imdb:tt0000001',
  ]);
  assert.equal(batch.items.length, 2);
  assert.equal(batch.matches.length, 3);
  assert.equal(
    batch.canonicalMediaRefs.get('kinopoisk:2000001'),
    batch.canonicalMediaRefs.get('imdb:tt0000001'),
  );
  const partial = await resolveMediaSummaries(['imdb:tt0000009', 'imdb:tt0000001']);
  assert.ok(partial.partial && partial.degraded && !partial.stale);
  assert.equal((await resolveMediaSummaries(['imdb:tt0000006'])).items[0].slug, 'external6');
  await assert.rejects(resolveMediaSummaries(['tmdb:7']), { status: 503 });
  console.log(mode, 'Web search, details, summaries passed');
}
