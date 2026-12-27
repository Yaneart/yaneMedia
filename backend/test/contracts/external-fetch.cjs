const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { mock } = require('node:test');
const { hash } = require('./catalog-fixture.cjs');

mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T12:30:00Z') });
Object.assign(process.env, {
  SEO_TEMPLATE_URL: 'http://template.test/',
  MEDIA_EGRESS_SOCKET: '/fixture/unused.sock',
  TMDB_API_KEY: 'fixture-only-key',
  COLLAPS_API_KEY: 'fixture-only-key',
});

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

function answer({ hostname, pathname: path, searchParams: params }) {
  switch (hostname) {
    case 'template.test':
      return new Response(
        '<html><head><title>Test</title></head><body><div id="root"></div></body></html>',
        { headers: { 'content-type': 'text/html' } },
      );
    case 'image.tmdb.org':
      if (path.endsWith('limit.png'))
        return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
      return new Response(
        fs.readFileSync(
          '/fixture/originals/posters/' + fs.readdirSync('/fixture/originals/posters')[0],
        ),
        { headers: { 'content-type': 'image/png' } },
      );
    case 'api.themoviedb.org':
      if (params.get('query') === 'Broken') return new Response(null, { status: 503 });
      if (path.startsWith('/3/find/'))
        return Response.json({ movie_results: [film(Number(path.at(-1)))], tv_results: [] });
      if (path.endsWith('/recommendations')) return Response.json({ results: [film(2)] });
      if (path === '/3/discover/tv') return Response.json({ results: [], total_pages: 1 });
      if (path === '/3/movie/1' && params.get('append_to_response') === 'external_ids')
        return Response.json({ ...film(1), genres: [{ id: 18, name: 'Драма' }] });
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

global.fetch = async (input, init = {}) => {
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
  if (url.hostname === 'plapi.cdnvideohub.com' && fs.existsSync('/fixture/hold')) {
    log({ status: 'waiting' });
    while (fs.existsSync('/fixture/hold')) await sleep(5, undefined, { signal: init.signal });
  }
  const response = answer(url);
  log({
    status: response.status,
    headers: Object.fromEntries(response.headers),
    sha256: hash(Buffer.from(await response.clone().arrayBuffer())),
  });
  return response;
};
