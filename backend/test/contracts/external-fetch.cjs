const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { mock } = require('node:test');
const { hash } = require('./catalog-fixture.cjs');

function install() {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T12:30:00Z') });
  Object.assign(process.env, {
    SEO_TEMPLATE_URL: 'http://template.test/',
    MEDIA_EGRESS_SOCKET: '/fixture/unused.sock',
    TMDB_API_KEY: 'fixture-only-key',
    COLLAPS_API_KEY: 'fixture-only-key',
  });

  global.fetch = fetchFixture;
}
module.exports = { answer, install };
function film(id) {
  const imdb_id = 'tt000000' + id;
  const title = id === 1 ? 'Север' : 'Юг';
  return {
    id,
    imdb_id,
    title,
    original_title: id === 1 ? 'North' : 'South',
    adult: false,
    genre_ids: [16],
    genres: [{ id: 16, name: 'Мультфильм' }],
    release_date: '2025-12-30',
    backdrop_path: '/sky.png',
    poster_path: '/north.png',
    overview: 'Описание',
    external_ids: { imdb_id },
    release_dates: {
      results: [{ iso_3166_1: 'RU', release_dates: [{ certification: id === 1 ? '6+' : '18+' }] }],
    },
  };
}

function anime(id) {
  return {
    id: String(id),
    malId: String(id),
    name: id === 13 ? 'Moon Part 2' : id === 14 ? 'Moon Season 2' : 'Moon',
    russian: id === 13 ? 'Луна Часть 2' : id === 14 ? 'Луна 2' : 'Луна',
    kind: id === 12 ? 'special' : 'tv',
    status: 'released',
    episodes: id === 13 ? 10 : 12,
    description: 'Описание',
    airedOn: { date: '2024-01-01', year: 2024 },
    poster: { originalUrl: 'https://shikimori.io/uploads/poster/1.jpg' },
    screenshots: [{ originalUrl: 'https://shikimori.io/system/screenshots/2.jpg' }],
  };
}
function answer({ hostname, pathname: path, searchParams: params }, body) {
  if (process.env.VIDEO_FIXTURE) {
    const video = require('./video-answers.cjs')(hostname, path, params);
    if (video) return video;
  }
  if (process.env.FEEDS_FIXTURE) {
    const result = require('./feed-answers.cjs')({ hostname, path, params, body, film, anime });
    if (result) return result;
  }
  switch (hostname) {
    case 'shikimori.io': {
      const n = Number(body?.variables?.ids || 11);
      return Response.json({ data: { animes: [anime(n)] } });
    }
    case 'graphql.anilist.co':
      return Response.json({
        data: {
          Page: {
            pageInfo: { hasNextPage: false },
            media: [
              {
                id: 111,
                idMal: 11,
                countryOfOrigin: 'JP',
                title: { romaji: 'Moon' },
                averageScore: 84,
              },
            ],
          },
        },
      });
    case 'shikimori.one': {
      const m = path.match(/animes\/(\d+)\/related$/);
      if (!m) break;
      const id = Number(m[1]);
      const rows = [];
      for (const n of [id - 1, id + 1]) {
        if (n < 11 || n > 15 || (n === 14 && id === 15)) continue;
        rows.push({
          relation: n > id ? 'Sequel' : 'Prequel',
          anime: { ...anime(n), id: n, aired_on: '2024-01-01' },
        });
      }
      return Response.json(rows);
    }
    case 'tmdb.stremio.ru':
    case 'v3-cinemeta.strem.io':
      if (path.includes('/meta/') && path.includes('7')) return new Response(null, { status: 503 });
      if (path.includes('Empty')) return Response.json({ metas: [] });
      if (path.includes('Partial') && hostname.startsWith('v3-'))
        return Response.json({
          metas: [
            {
              id: 'tt0000001',
              imdb_id: 'tt0000001',
              type: 'movie',
              name: 'Partial',
              year: 2025,
              poster: 'https://images.metahub.space/poster/north.jpg',
            },
          ],
        });
      break;
    case 'www.wikidata.org':
      if (params.get('search') === 'Empty') return Response.json({ search: [] });
      break;
    case 'template.test':
      if (process.env.PAGES_FIXTURE)
        return fs.existsSync('/fixture/offline')
          ? new Response(null, { status: 503 })
          : new Response(fs.readFileSync('/template.html'));
      return new Response(
        '<html><head><title>Test</title></head><body><div id="root"></div></body></html>',
        { headers: { 'content-type': 'text/html' } },
      );
    case 'image.tmdb.org':
      if (process.env.PAGES_FIXTURE) {
        const match = path.match(/\/(gif|jpeg|avif|webp|pixels)\.png$/);
        if (match)
          return new Response(fs.readFileSync('/fixture/' + match[1]), {
            headers: {
              'content-type': 'IMAGE/' + (match[1] === 'pixels' ? 'png' : match[1]) + '; a=b',
            },
          });
        if (path.endsWith('bad.png'))
          return new Response('bad', { headers: { 'content-type': 'image/png' } });
        if (path.endsWith('mime.png')) return new Response('bad');
        if (path.endsWith('missing.png')) return new Response(null, { status: 404 });
        if (path.endsWith('large.png'))
          return new Response(Buffer.alloc(10485761), { headers: { 'content-type': 'image/png' } });
        if (path.endsWith('redirect.png'))
          return Response.redirect('https://image.tmdb.org/t/p/north.png');
        if (path.endsWith('denied.png'))
          return Response.redirect('https://image.tmdb.org/not-allowed');
      }
      if (path.endsWith('limit.png'))
        return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
      return new Response(
        fs.readFileSync(
          '/fixture/originals/posters/' + fs.readdirSync('/fixture/originals/posters')[0],
        ),
        { headers: { 'content-type': 'image/png' } },
      );
    case 'api.themoviedb.org':
      if (params.get('query') === 'Empty') return Response.json({ results: [], total_pages: 1 });
      if (params.get('query') === 'Page')
        return Response.json({
          results: [
            { ...film(1), origin_country: ['FR'] },
            { ...film(2), origin_country: ['US'] },
            { ...film(1), origin_country: ['US'] },
          ],
          total_pages: 1,
        });
      if (path.endsWith('/tt0000008')) return Response.json({ movie_results: [], tv_results: [] });
      if (path.endsWith('/tt0000009') || path === '/3/movie/9' || path === '/3/movie/7')
        return new Response(null, { status: 503 });
      if (['Broken', 'Partial'].includes(params.get('query')))
        return new Response(null, { status: 503 });
      if (path === '/3/tv/3')
        return Response.json({
          ...film(3),
          name: 'East',
          original_name: 'East',
          first_air_date: '2022-01-01',
          number_of_seasons: 1,
          number_of_episodes: 5,
          seasons: [
            { season_number: 1, name: 'First', episode_count: 5, poster_path: '/north.png' },
          ],
        });
      if (path.startsWith('/3/find/'))
        return Response.json({ movie_results: [film(Number(path.at(-1)))], tv_results: [] });
      if (path.endsWith('/recommendations')) return Response.json({ results: [film(2)] });
      if (path === '/3/discover/tv') return Response.json({ results: [], total_pages: 1 });
      if (path === '/3/movie/1' && params.get('append_to_response') === 'external_ids')
        return Response.json({ ...film(1), genres: [{ id: 18, name: 'Драма' }] });
      if (params.get('append_to_response') === 'keywords')
        return Response.json({
          production_countries: [{ iso_3166_1: 'US' }],
          keywords: { keywords: [{ id: 5565 }] },
        });
      if (path.startsWith('/3/movie/')) return Response.json(film(Number(path.split('/')[3])));
      if (path === '/3/discover/movie')
        return Response.json({ results: [{ ...film(1), genre_ids: [18] }], total_pages: 1 });
      if (path === '/3/search/movie')
        return Response.json({ results: [film(1), film(2)], total_pages: 1 });
      if (path === '/3/search/tv') return Response.json({ results: [] });
      break;
    case 'plapi.cdnvideohub.com':
      return Response.json(
        path.endsWith('/playlist')
          ? { isSerial: false, items: [{ vkId: '55' }] }
          : { sources: { mpegHighUrl: 'https://cdn.test/a.mp4' } },
      );
    case 'apicollaps.cc':
      return Response.json({
        results: [
          {
            id: 42,
            kinopoisk_id: '2000001',
            imdb_id: '0000001',
            name: 'North',
            type: 'film',
            iframe_url: '//player.test/watch',
            quality: 'HD',
          },
        ],
      });
  }
  return new Response(null, { status: 404 });
}

async function fetchFixture(input, init = {}) {
  const url = new URL(input);
  const call = {
    host: url.hostname,
    path: url.pathname,
    method: init.method ?? 'GET',
    query: [...url.searchParams].filter(([k]) => !/token|key/i.test(k)),
    userAgent: new Headers(init.headers).get('user-agent'),
    keyed: [...url.searchParams.keys()].some((k) => /token|key/i.test(k)),
    body: init.body && hash(init.body),
  };
  const log = (result) =>
    fs.appendFileSync(
      '/fixture/calls',
      JSON.stringify({ ...call, ...result }).replaceAll('fixture-only-key', '[redacted]') + '\n',
    );
  if (url.pathname.endsWith('/hang.png')) {
    log({ status: 'waiting' });
    return new Promise((_, reject) =>
      init.signal.addEventListener(
        'abort',
        () => {
          log({ status: 'aborted' });
          reject(init.signal.reason);
        },
        { once: true },
      ),
    );
  }
  const gate = process.env.STREAM_FIXTURE
    ? require('./stream-gate.cjs')(url)
    : url.hostname === 'plapi.cdnvideohub.com' && '/fixture/hold';
  if (gate && fs.existsSync(gate)) {
    log({ status: 'waiting' });
    while (fs.existsSync(gate)) await sleep(5, undefined, { signal: init.signal });
  }
  const response = answer(
    url,
    init.body && url.hostname === 'shikimori.io' ? JSON.parse(init.body) : undefined,
  );
  log({
    status: response.status,
    headers: Object.fromEntries(response.headers),
    sha256: hash(Buffer.from(await response.clone().arrayBuffer())),
  });
  return response;
}
