import { ConfigService } from '@nestjs/config';
import { CountrySearchService } from '../../src/media/country-search.service';
import type { MediaEgress } from '../../src/media/media-egress';

describe('CountrySearchService', () => {
  const fetch = jest.fn<Promise<Response>, Parameters<MediaEgress['fetch']>>();
  const service = new CountrySearchService(new ConfigService({ TMDB_API_KEY: 'test' }), {
    fetch,
  } as unknown as MediaEgress);

  beforeEach(() => fetch.mockReset());

  it.each(['movie', 'series'] as const)(
    'sends country and the other filters to TMDB discover for %s',
    async (type) => {
      fetch.mockResolvedValueOnce(Response.json({ results: [], total_pages: 1 }));
      await expect(
        service.search({ type, country: 'KR', genre: 'Drama', year: 2024, minimumRating: 7 }),
      ).resolves.toEqual([]);
      const url = new URL(fetch.mock.calls[0][0]);
      expect(url.pathname).toBe(type === 'movie' ? '/3/discover/movie' : '/3/discover/tv');
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        with_origin_country: 'KR',
        with_genres: '18',
        [type === 'movie' ? 'primary_release_year' : 'first_air_date_year']: '2024',
        'vote_average.gte': '7',
      });
    },
  );

  it('counts only matching titles before applying the offset', async () => {
    const title = (id: number, country: string) => ({
      id,
      name: String(id),
      origin_country: [country],
    });
    fetch
      .mockResolvedValueOnce(
        Response.json({ results: [title(1, 'US'), title(2, 'FR')], total_pages: 2 }),
      )
      .mockResolvedValueOnce(
        Response.json({ results: [title(3, 'FR'), title(4, 'US')], total_pages: 2 }),
      );
    const results = await service.search({
      type: 'series',
      country: 'FR',
      title: 'test',
      offset: 1,
      limit: 1,
    });
    expect(results.map(({ ids }) => ids?.tmdb)).toEqual(['3']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('matches a Russian anime title by MAL ID and verifies the AniList origin', async () => {
    fetch
      .mockResolvedValueOnce(
        Response.json({
          data: {
            animes: [
              { id: '7', malId: '70', russian: 'Первый' },
              { id: '8', malId: '80', russian: 'Второй' },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: {
            Page: {
              pageInfo: { hasNextPage: false },
              media: [
                { id: 700, idMal: 70, countryOfOrigin: 'JP', title: { romaji: 'First' } },
                { id: 800, idMal: 80, countryOfOrigin: 'CN', title: { romaji: 'Second' } },
              ],
            },
          },
        }),
      );
    const results = await service.search({ type: 'anime', country: 'CN', title: 'тест' });
    expect(results).toEqual([
      expect.objectContaining({
        title: 'Второй',
        ids: { aniList: '800', myAnimeList: '80', shikimori: '8' },
      }),
    ]);
    const [, request] = fetch.mock.calls[1];
    expect(JSON.parse(String(request?.body)).variables).toMatchObject({
      country: 'CN',
      ids: [70, 80],
    });
  });
});
