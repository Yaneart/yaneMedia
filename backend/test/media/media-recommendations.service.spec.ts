import { ConfigService } from '@nestjs/config';
import type { MediaEgress } from '../../src/media/media-egress';
import { MediaRecommendationsService } from '../../src/media/media-recommendations.service';
import type { CanonicalMediaIdentity } from '../../src/media/registry/media-registry.service';

const movie: CanonicalMediaIdentity = {
  mediaRef: 'movie',
  slug: 'current',
  type: 'movie',
  ids: { tmdb: '1' },
  aliases: [],
};
const anime: CanonicalMediaIdentity = { ...movie, type: 'anime', ids: { shikimori: '1' } };

function setup(...responses: Response[]) {
  const fetch = jest.fn<Promise<Response>, [string, RequestInit]>();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  const service = new MediaRecommendationsService(new ConfigService({ TMDB_API_KEY: 'test' }), {
    fetch,
  } as unknown as MediaEgress);
  return { service, fetch };
}

describe('MediaRecommendationsService', () => {
  it('keeps valid movies in order and ignores malformed metadata', async () => {
    const { service, fetch } = setup(
      Response.json({
        results: [
          { id: 2, title: ' First ', vote_average: 8.1 },
          null,
          { id: 3, title: 42 },
          { id: '4', title: 'Invalid' },
          { id: 5, title: 'Adult', adult: true },
          {
            id: 6,
            title: 'Last',
            poster_path: 42,
            original_title: {},
            release_date: false,
            vote_average: '8.1',
          },
        ],
      }),
    );
    const items = await service.getRecommendations(movie);
    expect(items.map((item) => item.title)).toEqual(['First', 'Last']);
    expect(items[0].ratings).toEqual([{ source: 'tmdb', value: 8.1, max: 10 }]);
    expect(items[1]).toMatchObject({
      poster: undefined,
      originalTitle: undefined,
      year: undefined,
      ratings: undefined,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, 10.1, '8.1', [8]].map((vote_average) => ({ vote_average })))(
    'omits invalid TMDB rating %j',
    async ({ vote_average }) => {
      const { service } = setup(
        Response.json({ results: [{ id: 2, title: 'Movie', vote_average }] }),
      );
      const [item] = await service.getRecommendations(movie);
      expect(item.ratings).toBeUndefined();
    },
  );

  it.each([{ results: [] }, { results: [null, { id: 1, title: 'Current' }] }])(
    'falls back to similar for %j',
    async (body) => {
      const { service, fetch } = setup(
        Response.json(body),
        Response.json({ results: [null, { id: 2, title: 'Similar' }] }),
      );
      await expect(service.getRecommendations(movie)).resolves.toMatchObject([
        { title: 'Similar' },
      ]);
      expect(fetch.mock.calls[1][0]).toContain('/movie/1/similar?');
    },
  );

  it('uses the first valid TMDB match for an IMDb id', async () => {
    const { service, fetch } = setup(
      Response.json({ tv_results: [null, { id: 7 }] }),
      Response.json({ results: [{ id: 8, name: 'Series' }] }),
    );
    await expect(
      service.getRecommendations({ ...movie, type: 'series', ids: { imdb: 'tt123' } }),
    ).resolves.toMatchObject([{ title: 'Series' }]);
    expect(fetch.mock.calls[1][0]).toContain('/tv/7/recommendations?');
  });

  it('keeps anime with valid names and parses decimal scores only', async () => {
    const { service } = setup(
      Response.json([
        {
          id: 2,
          name: 'First',
          russian: ' ?????? ',
          score: '8.25',
          aired_on: '2020-01-01',
          image: { original: '/system/animes/2.jpg' },
        },
        null,
        { id: 1, name: 'Current' },
        { id: 3, name: 5 },
        { id: 4, name: 'Last', russian: 4, aired_on: [], image: { original: 1 }, score: true },
      ]),
    );
    const items = await service.getRecommendations(anime);
    expect(items.map((item) => item.title)).toEqual(['??????', 'Last']);
    expect(items[0]).toMatchObject({
      originalTitle: 'First',
      year: 2020,
      poster: { url: 'https://shikimori.io/system/animes/2.jpg' },
      ratings: [{ source: 'shikimori', value: 8.25, max: 10 }],
    });
    expect(items[1]).toMatchObject({ poster: undefined, year: undefined, ratings: undefined });
  });

  it.each([
    [movie, Response.json({ results: {} })],
    [movie, Response.json(null)],
    [anime, Response.json({ results: [] })],
    [movie, new Response(null, { status: 502 })],
    [anime, new Response('invalid json')],
  ] as const)('returns 503 for invalid responses %#', async (identity, response) => {
    const { service, fetch } = setup(response);
    await expect(service.getRecommendations(identity)).rejects.toMatchObject({
      status: 503,
      message: 'Media recommendations are unavailable',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
