const fs = require('node:fs');
const ok = (results, total_pages = 1) => Response.json({ results, total_pages });
const fail = () => new Response(null, { status: 503 });
module.exports = ({ hostname, path, params, body, film, anime }) => {
  const fault = fs.existsSync('/fixture/fault') ? fs.readFileSync('/fixture/fault', 'utf8') : '';
  if (hostname === 'shikimori.io') {
    if (path.endsWith('/similar'))
      return Response.json([
        { ...anime(11), id: 11 },
        {
          ...anime(12),
          id: 12,
          score: '8.28',
          image: { original: '/system/animes/12.jpg' },
          aired_on: '2025-12-01',
        },
        anime(12),
      ]);
    const q = body?.query || '';
    const item = (n, day, extra) => ({
      ...anime(n),
      kind: 'tv',
      score: 7.35,
      airedOn: { year: 2026, month: 1, day },
      ...extra,
    });
    if (q.includes('premieres:')) {
      if (fault === 'graphql' || !q.includes('season: "fall_2025,winter_2026"'))
        return Response.json({ errors: [{}] });
      const ongoing = (n, nextEpisodeAt) => item(n, 1, { status: 'ongoing', nextEpisodeAt });
      return Response.json({
        data: {
          animes: [
            ongoing(11, '2025-12-31T21:00:00Z'),
            ongoing(12, '2025-12-31T20:59:59Z'),
            ongoing(13, '2026-01-31T20:59:59Z'),
            ongoing(14, '2026-01-31T21:00:00Z'),
          ],
          premieres: [item(15, 1, { status: 'anons' })],
          movies: [item(16, 2, { kind: 'movie' })],
        },
      });
    }
    if (q.includes('status: "anons"'))
      return Response.json({
        data: { animes: [item(11, undefined), item(12, 3), item(13, 1, { airedOn: null })] },
      });
    if (q.includes('ongoing:'))
      return Response.json({
        data: {
          animes: [item(11, 1), item(12, 1, { score: 6 }), item(13, 2)],
          ongoing: [item(14, 1, { score: 8.2 })],
        },
      });
  }
  if (hostname !== 'api.themoviedb.org') return;
  if (path === '/3/search/movie' && params.get('query') === 'New')
    return ok([{ ...film(60), title: 'Новинка', original_title: 'New' }]);
  if (path === '/3/movie/60')
    return Response.json({ ...film(1), external_ids: { imdb_id: 'tt9000060' } });
  if (path === '/3/search/movie' && params.get('query') === 'Mixed')
    return ok([film(2), { ...film(1), adult: true }, { ...film(1), original_language: 'ja' }]);
  if (path === '/3/search/tv' && params.get('query') === 'Mixed')
    return ok([{ ...film(3), name: 'Восток' }]);
  if (path === '/3/tv/3' && params.get('append_to_response')?.includes('content_ratings'))
    return Response.json({
      ...film(3),
      content_ratings: { results: [{ iso_3166_1: 'US', rating: ' TV-Y7 ' }] },
    });
  if (path === '/3/movie/2/recommendations')
    return ok([film(2), { ...film(1), adult: true }, null]);
  if (path === '/3/movie/2/similar') return ok([film(1), film(1)]);
  if (path === '/3/tv/3/recommendations') return fail();
  if (path === '/3/discover/movie' && params.get('sort_by') === 'popularity.desc')
    return ok([{ ...film(1), genre_ids: [], popularity: 5, release_date: '2026-01-02' }]);
  if (path === '/3/discover/tv') {
    if (fault === 'down') return fail();
    const schedule = params.get('vote_count.gte') === '20';
    const row = (id) => ({
      id,
      name: 'Сериал ' + id,
      original_name: 'Series ' + id,
      first_air_date: '2023-01-01',
      popularity: id,
      vote_count: 20,
      vote_average: 7.59,
      poster_path: '/show.jpg',
    });
    if (params.get('vote_count.gte') === '50' && fault !== 'down') {
      if (params.get('air_date.gte') === '2025-12-01')
        return params.get('page') === '1'
          ? ok(
              Array.from({ length: 20 }, (_, i) => row(20 + i)),
              2,
            )
          : ok(
              Array.from({ length: 9 }, (_, i) => row(40 + i)),
              2,
            );
      const page = Number(params.get('page'));
      return ok(
        Array.from({ length: page === 3 ? 1 : 20 }, (_, i) => row(49 + (page - 1) * 20 + i)),
        3,
      );
    }
    if (!schedule) return ok([row(20)]);
    if (params.get('air_date.gte') === '2026-01-02') return ok([]);
    if (params.get('air_date.gte') !== '2026-01-01' || params.get('air_date.lte') !== '2026-01-31')
      return fail();
    return params.get('page') === '1'
      ? ok(
          Array.from({ length: 20 }, (_, i) => row(i + 20)),
          2,
        )
      : ok(
          [
            ...Array.from({ length: 10 }, (_, i) => row(i + 40)),
            { ...row(50), vote_count: 19 },
            { ...row(51), name: 'Foreign' },
            { ...row(52), popularity: 19 },
          ],
          2,
        );
  }
  const n = Number(path.match(/^\/3\/tv\/(\d+)$/)?.[1]);
  if (n >= 20) {
    if (n === 89) return fail();
    if (n === 20 && fault === 'partial') return fail();
    const episode = {
      air_date: n === 21 ? '2026-02-01' : n === 22 ? '2026-01-31' : '2026-01-06',
      season_number: 2,
      episode_number: 2,
    };
    return Response.json({
      genres: [],
      keywords: { results: n === 23 ? [{ id: 6513 }] : [] },
      seasons: [
        {
          season_number: 2,
          air_date: n >= 49 ? '2025-11-30' : '2025-12-01',
          episode_count: n === 24 ? 53 : 52,
        },
        { season_number: 3, air_date: '2026-02-03' },
      ],
      next_episode_to_air: episode,
      last_episode_to_air: n === 20 ? { ...episode, air_date: '2026-01-01' } : null,
    });
  }
};
