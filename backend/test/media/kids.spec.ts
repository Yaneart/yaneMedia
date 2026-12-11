import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { MediaCatalogService } from '../../src/media/catalog/media-catalog.service';
import type { MediaEgress } from '../../src/media/media-egress';
import { isKidsCertification, KidsService } from '../../src/media/kids/kids.service';
import type { MediaRegistryService } from '../../src/media/registry/media-registry.service';

describe('Kids catalog', () => {
  it('rotates through ten distinct movies with backdrops at the start of each hour', async () => {
    const artwork = { url: 'https://example.test/backdrop.jpg' };
    const collections = Array.from({ length: 5 }, (_, row) => ({
      items: [
        { mediaRef: `no-art-${row}` },
        { mediaRef: `first-${row}`, backdrop: artwork },
        { mediaRef: row === 0 ? 'first-0' : `second-${row}`, backdrop: artwork },
        { mediaRef: `third-${row}`, backdrop: artwork },
      ],
    }));
    const service = new KidsService(
      { getHomeCollections: async () => collections } as unknown as MediaCatalogService,
      {} as MediaRegistryService,
      {} as ConfigService,
      {} as MediaEgress,
    );

    const hourMs = 60 * 60 * 1_000;
    const slots = await Promise.all(
      Array.from({ length: 10 }, (_, hour) => service.getCollections(hour * hourMs)),
    );
    expect(slots.map(({ featured }) => featured.mediaRef)).toEqual([
      'first-0',
      'first-1',
      'second-1',
      'first-2',
      'second-2',
      'first-3',
      'second-3',
      'first-4',
      'second-4',
      'third-0',
    ]);
    await expect(service.getCollections(hourMs - 1)).resolves.toEqual(slots[0]);
    expect(slots[0].featuredExpiresAt).toBe('1970-01-01T01:00:00.000Z');
    expect(slots[1].featuredExpiresAt).toBe('1970-01-01T02:00:00.000Z');
    await expect(service.getCollections(10 * hourMs)).resolves.toMatchObject({
      featured: slots[0].featured,
    });
  });

  it.each([
    [['0+', '12+'], ['R'], true],
    [['12+', '16+'], ['PG'], false],
    [[' '], ['TV-Y7'], true],
    [[], ['PG-13'], false],
    [[], [], false],
  ] as const)('checks age ratings %j and %j', (russian, american, allowed) => {
    expect(isKidsCertification([...russian], [...american])).toBe(allowed);
  });

  it('searches movies and series, verifies ages and rejects unsupported titles', async () => {
    const movie = {
      id: 1,
      adult: false,
      title: 'Семейный мультфильм',
      original_language: 'en',
      genre_ids: [16, 10751],
    };
    const fetch = jest.fn((url: string) => {
      const path = new URL(url).pathname.replace('/3/', '');
      const data: Record<string, unknown> = {
        'search/movie': {
          results: [
            movie,
            { ...movie, id: 2, original_language: 'ja' },
            { ...movie, id: 3, adult: true },
            { ...movie, id: 4, genre_ids: [10751] },
            { ...movie, id: 5, title: 'Взрослая анимация' },
            { ...movie, id: 6 },
          ],
        },
        'search/tv': { results: [{ ...movie, id: 1, title: undefined, name: 'Мультсериал' }] },
        'movie/1': {
          external_ids: { imdb_id: 'tt0000001' },
          release_dates: {
            results: [{ iso_3166_1: 'RU', release_dates: [{ certification: '6+' }] }],
          },
        },
        'movie/5': {
          external_ids: { imdb_id: 'tt0000005' },
          release_dates: {
            results: [{ iso_3166_1: 'RU', release_dates: [{ certification: '18+' }] }],
          },
        },
        'tv/1': {
          external_ids: { imdb_id: 'tt0000006' },
          content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-Y' }] },
        },
      };
      return Promise.resolve(
        path in data ? Response.json(data[path]) : new Response(null, { status: 503 }),
      );
    });
    const resolveOrCreate = jest.fn(({ ids }: { ids: { imdb: string } }) => ({
      mediaRef: ids.imdb,
      slug: ids.imdb,
    }));
    const service = new KidsService(
      {} as MediaCatalogService,
      { resolveOrCreate } as unknown as MediaRegistryService,
      { get: () => 'fixture-key' } as unknown as ConfigService,
      { fetch } as unknown as MediaEgress,
    );

    await expect(service.search('мультфильм')).resolves.toMatchObject([
      { type: 'movie', mediaRef: 'tt0000001' },
      { type: 'series', mediaRef: 'tt0000006' },
    ]);
    await service.search('мульт');
    expect(fetch).toHaveBeenCalledTimes(9);
    expect(resolveOrCreate).toHaveBeenCalledTimes(4);
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(service.search('мульт')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
