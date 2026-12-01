import type { INestApplication } from '@nestjs/common';
import { ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EditorialCatalogRepository } from '../../../src/media/catalog/editorial-catalog.repository';
import { MediaCatalogService } from '../../../src/media/catalog/media-catalog.service';
import { HomeFeedService } from '../../../src/media/home/home-feed.service';
import { MediaController } from '../../../src/media/media.controller';
import { MediaService } from '../../../src/media/media.service';
import { MediaRegistryService } from '../../../src/media/registry/media-registry.service';
import { ApiResponseInterceptor } from '../../../src/platform/http/api-response/api-response.interceptor';
import { AppLogger } from '../../../src/platform/logging/app-logger';
import { canonicalMediaRef, createMediaRegistryStub } from '../media-registry.stub';

describe('editorial catalog HTTP', () => {
  let app: INestApplication;
  let origin: string;
  const frontendOrigin = 'http://localhost:5173';
  const searchMedia = jest.fn().mockResolvedValue([]);
  const getDetailsByRef = jest
    .fn()
    .mockRejectedValue(new ServiceUnavailableException('Provider unavailable'));
  const getAvailabilityByRef = jest.fn().mockResolvedValue({ sources: [] });

  beforeAll(async () => {
    const row = {
      collectionId: 'movie-editorial-picks',
      collectionTitle: 'Editorial picks',
      collectionPosition: 1,
      mediaPosition: 1,
      mediaRef: 'imdb:tt15239678',
      type: 'movie',
      title: 'Dune: Part Two',
      originalTitle: 'Dune: Part Two',
      year: 2024,
      shortDescription: 'A local editorial summary',
      genres: ['Science fiction'],
      rating: 8.5,
      posterObjectKey: `${'a'.repeat(64)}.jpg`,
      posterWidth: 600,
      posterHeight: 900,
      backdropObjectKey: `${'b'.repeat(64)}.jpg`,
      backdropWidth: 1600,
      backdropHeight: 900,
    };
    const module = await Test.createTestingModule({
      controllers: [MediaController],
      providers: [
        MediaCatalogService,
        {
          provide: MediaService,
          useValue: { searchMedia, getDetailsByRef, getAvailabilityByRef },
        },
        { provide: MediaRegistryService, useValue: createMediaRegistryStub() },
        {
          provide: EditorialCatalogRepository,
          useValue: {
            findPublishedItems: jest
              .fn()
              .mockImplementation((mediaRefs: string[]) =>
                Promise.resolve(mediaRefs.includes(row.mediaRef) ? [row] : []),
              ),
            findPublishedCollectionItems: jest
              .fn()
              .mockImplementation(({ offset }: { offset?: number }) =>
                Promise.resolve(offset === 2 ? [] : [row]),
              ),
            countPublishedCollections: jest.fn().mockResolvedValue(1),
            findPublishedIdentities: jest.fn().mockResolvedValue([
              {
                mediaRef: row.mediaRef,
                externalIds: { imdb: 'tt15239678' },
                provenance: ['test'],
              },
            ]),
          },
        },
        {
          provide: HomeFeedService,
          useValue: {
            getHomeFeed: jest.fn().mockResolvedValue({ featured: row, collections: [] }),
            getFeatured: jest.fn().mockResolvedValue({ featured: row }),
            getCollections: jest
              .fn()
              .mockResolvedValue({ collections: [], offset: 0, limit: 2, total: 0 }),
          },
        },
        { provide: AppLogger, useValue: { logPerformance: jest.fn() } },
      ],
    }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.enableCors({
      origin: frontendOrigin,
      credentials: true,
      exposedHeaders: ['Retry-After', 'ETag'],
    });
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves discovery while Media Engine is unavailable', async () => {
    const response = await fetch(`${origin}/api/v1/media/catalog?type=movie`);
    const body = (await response.json()) as {
      data: { items: Array<{ mediaRef: string; poster: { url: string } }> };
    };

    expect(response.status).toBe(200);
    expect(body.data.items).toEqual([
      expect.objectContaining({
        mediaRef: canonicalMediaRef('imdb:tt15239678'),
        poster: {
          url: `/api/v1/media/assets/poster/${'a'.repeat(64)}.jpg`,
          width: 600,
          height: 900,
        },
      }),
    ]);
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/media/home',
    '/api/v1/media/home/featured',
    '/api/v1/media/home/collections?offset=0&limit=2',
    '/api/v1/media/catalog?type=movie&offset=0&limit=2',
    `/api/v1/media/catalog/${encodeURIComponent('imdb:tt15239678')}`,
    '/api/v1/media/collections/editorial-picks?offset=0&limit=2',
  ])('sets the public metadata cache and CORS contract for %s', async (path) => {
    const response = await fetch(`${origin}${path}`, {
      headers: { Origin: frontendOrigin },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=86400',
    );
    expect(response.headers.get('etag')).toBeTruthy();
    expect(response.headers.get('vary')).toContain('Origin');
    expect(response.headers.get('access-control-allow-origin')).toBe(frontendOrigin);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-expose-headers')).toContain('ETag');
  });

  it('returns 304 for a matching public metadata ETag', async () => {
    const url = `${origin}/api/v1/media/catalog?type=movie&offset=0&limit=2`;
    const initial = await fetch(url, { headers: { Origin: frontendOrigin } });
    const etag = initial.headers.get('etag');

    expect(etag).toBeTruthy();

    const cached = await fetch(url, {
      headers: { Origin: frontendOrigin, 'If-None-Match': etag! },
    });

    expect(cached.status).toBe(304);
    expect(cached.headers.get('cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=86400',
    );
    expect(cached.headers.get('vary')).toContain('Origin');
    expect(await cached.text()).toBe('');
  });

  it('shares concurrent catalog reads and refreshes the response after 60 seconds', async () => {
    const repository = app.get(EditorialCatalogRepository);
    const reads = jest.mocked(repository.findPublishedCollectionItems);
    const url = `${origin}/api/v1/media/catalog?type=series&offset=0&limit=3`;
    const time = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const responses = await Promise.all(Array.from({ length: 8 }, () => fetch(url)));
      const bodies = await Promise.all(responses.map((response) => response.text()));
      expect(responses.every((response) => response.status === 200)).toBe(true);
      expect(new Set(bodies).size).toBe(1);
      expect(reads).toHaveBeenCalledTimes(1);

      time.mockReturnValue(1_059_999);
      expect(await (await fetch(url)).text()).toBe(bodies[0]);
      expect(reads).toHaveBeenCalledTimes(1);

      time.mockReturnValue(1_060_000);
      expect((await fetch(url)).status).toBe(200);
      expect(reads).toHaveBeenCalledTimes(2);
    } finally {
      time.mockRestore();
    }
  });

  it('retries an unsuccessful catalog response and keeps pagination keys separate', async () => {
    const reads = jest.mocked(app.get(EditorialCatalogRepository).findPublishedCollectionItems);
    reads.mockRejectedValueOnce(new ServiceUnavailableException('Database unavailable'));
    const url = `${origin}/api/v1/media/catalog?type=anime&limit=3&offset=`;

    expect((await fetch(url + '0')).status).toBe(503);
    expect((await fetch(url + '0')).status).toBe(200);
    const otherPage = await fetch(url + '2');
    expect(otherPage.status).toBe(200);
    expect(await otherPage.json()).toMatchObject({ data: { items: [], offset: 2 } });
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it('refreshes the featured title at its rotation time', async () => {
    const featured = jest.mocked(app.get(HomeFeedService).getFeatured);
    const start = Date.now();
    const time = jest.spyOn(Date, 'now').mockReturnValue(start);
    const featuredExpiresAt = new Date(start + 5_000).toISOString();
    featured.mockImplementationOnce(async () => ({
      ...(await featured.getMockImplementation()!()),
      featuredExpiresAt,
    }));

    try {
      const url = `${origin}/api/v1/media/home/featured?rotation-test`;
      expect(await (await fetch(url)).json()).toMatchObject({ data: { featuredExpiresAt } });
      time.mockReturnValue(start + 4_999);
      expect(await (await fetch(url)).json()).toMatchObject({ data: { featuredExpiresAt } });
      expect(featured).toHaveBeenCalledTimes(1);

      time.mockReturnValue(start + 5_000);
      expect((await fetch(url)).status).toBe(200);
      expect(featured).toHaveBeenCalledTimes(2);
    } finally {
      time.mockRestore();
    }
  });

  it.each([
    '/api/v1/media/search?query=Dune',
    `/api/v1/media/${encodeURIComponent('imdb:tt15239678')}`,
    `/api/v1/media/${encodeURIComponent('imdb:tt15239678')}/availability`,
  ])('prevents public caching for dynamic media route %s', async (path) => {
    const response = await fetch(`${origin}${path}`);

    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it.each(['movie', 'series', 'anime'])('accepts country alone for %s', async (type) => {
    const response = await fetch(`${origin}/api/v1/media/search?type=${type}&country=kr`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
    expect(searchMedia).toHaveBeenCalledWith(expect.objectContaining({ type, country: 'KR' }));
  });

  it.each(['type=movie&country=Russia', 'country=RU'])(
    'rejects an invalid country search (%s)',
    async (query) => {
      const response = await fetch(`${origin}/api/v1/media/search?${query}`);
      expect(response.status).toBe(400);
      expect(searchMedia).not.toHaveBeenCalled();
    },
  );

  it('serves one local summary while Media Engine is unavailable', async () => {
    const response = await fetch(
      `${origin}/api/v1/media/catalog/${encodeURIComponent('imdb:tt15239678')}`,
    );
    const body = (await response.json()) as {
      data: { mediaRef: string; title: string; backdrop: { url: string } };
    };

    expect(response.status).toBe(200);
    expect(body.data.mediaRef).toBe(canonicalMediaRef('imdb:tt15239678'));
    expect(body.data.title).toBe('Dune: Part Two');
    expect(body.data.backdrop.url).toContain('/backdrop/');
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('returns 404 for a summary outside the published catalog', async () => {
    const response = await fetch(
      `${origin}/api/v1/media/catalog/${encodeURIComponent('imdb:tt9999999')}`,
    );

    expect(response.status).toBe(404);
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('serves a bounded collection page and its total', async () => {
    const response = await fetch(`${origin}/api/v1/media/catalog?type=movie&offset=0&limit=2`);
    const body = (await response.json()) as {
      data: { collections: unknown[]; offset: number; limit: number; total: number };
    };

    expect(response.status).toBe(200);
    expect(body.data).toEqual(
      expect.objectContaining({ collections: [expect.any(Object)], offset: 0, limit: 2, total: 1 }),
    );
  });

  it('serves an empty page after the final collection', async () => {
    const response = await fetch(`${origin}/api/v1/media/catalog?type=movie&offset=2&limit=2`);
    const body = (await response.json()) as {
      data: {
        items: unknown[];
        collections: unknown[];
        offset: number;
        limit: number;
        total: number;
      };
    };

    expect(response.status).toBe(200);
    expect(body.data).toEqual(
      expect.objectContaining({ items: [], collections: [], offset: 2, limit: 2, total: 1 }),
    );
  });

  it.each([
    'type=movie&offset=0',
    'type=movie&limit=2',
    'type=movie&offset=-1&limit=2',
    'type=movie&offset=0&limit=21',
  ])('rejects invalid pagination: %s', async (query) => {
    const response = await fetch(`${origin}/api/v1/media/catalog?${query}`);

    expect(response.status).toBe(400);
  });
});
