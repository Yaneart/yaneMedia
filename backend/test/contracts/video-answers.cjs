const fs = require('node:fs');
module.exports = (host, path, params) => {
  const phase = fs.readFileSync('/fixture/phase', 'utf8');
  if (path.endsWith('/animes/14/external_links'))
    return Response.json([
      {
        entry_type: 'Anime',
        entry_id: 14,
        kind: 'kinopoisk',
        url: 'https://kinopoisk.ru/series/43/',
      },
    ]);
  if (host === 'apicollaps.cc' && params.get('kinopoisk_id') === '43')
    return Response.json({
      results: [
        {
          id: 43,
          kinopoisk_id: '43',
          name: 'Moon',
          type: 'anime-series',
          seasons: [
            {
              season: 1,
              episodes: Array.from({ length: 22 }, (_, i) => ({
                episode: i + 1,
                iframe_url: '//player.test/moon/' + (i + 1),
              })),
            },
          ],
        },
      ],
    });
  if (host === 'aniliberty.top') {
    const row = {
      id: 13,
      year: 2024,
      name: { main: phase === 'combined' ? 'Moon' : 'Moon 2nd Cour' },
    };
    if (path.endsWith('/13'))
      return Response.json({
        ...row,
        episodes: [1, 13].map((n) => ({
          id: 'ep' + n,
          name: 'Episode ' + n,
          ordinal: n,
          hls_720: 'https://cdn.test/' + n + '.m3u8',
        })),
      });
    return Response.json(params.get('query') === row.name.main ? [row] : []);
  }
  if (host === 'apicollaps.cc') {
    if (['down', 'partial'].includes(phase)) return new Response(null, { status: 503 });
    if (phase === 'denied' || phase === 'progress') return new Response(null, { status: 401 });
    if (params.get('imdb_id') === '0000003')
      return Response.json({
        results: [
          {
            id: 7,
            imdb_id: '0000003',
            name: 'East',
            type: 'series',
            iframe_url: '//player.test/east',
            seasons: [
              {
                season: 1,
                episodes: [1, 2].map((episode) => ({
                  episode,
                  iframe_url: '//player.test/east/' + episode,
                })),
              },
            ],
          },
        ],
      });
  }
  if (host === 'plapi.cdnvideohub.com') {
    if (phase === 'down') return new Response(null, { status: 503 });
    return Response.json(
      path.endsWith('/playlist')
        ? {
            isSerial: false,
            items: [
              { vkId: '55', voiceStudio: 'Studio', voiceType: 'Дубляж' },
              ...(phase === 'progress' ? [{ vkId: '56', voiceStudio: 'Other' }] : []),
            ],
          }
        : {
            sources: {
              mpegHighUrl: 'https://cdn.test/a.mp4',
              mpegMediumUrl: 'https://cdn.test/a.mp4',
              mpegFullHdUrl: 'https://cdn.test/b.mp4',
            },
          },
    );
  }
};
