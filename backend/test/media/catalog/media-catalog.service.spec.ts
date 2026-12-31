import type { DetailsResponse } from '@media-engine/core';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { EditorialCatalogRepository } from '../../../src/media/catalog/editorial-catalog.repository';
import { MediaCatalogService } from '../../../src/media/catalog/media-catalog.service';
import { resolveMediaRef } from '../../../src/media/media-ref';
import type { MediaService } from '../../../src/media/media.service';
import { canonicalMediaRef, createMediaRegistryStub } from '../media-registry.stub';

describe('MediaCatalogService', () => {
  const unknownCanonicalRef = 'work_99999999-9999-4999-8999-999999999999';
  const healthyMeta = {
    providers: { requested: ['provider'], successful: ['provider'], failed: [] },
    cached: false,
    tookMs: 1,
  } satisfies DetailsResponse['meta'];

  const createRow = (
    mediaRef: string,
    type: 'movie' | 'series' | 'anime',
    overrides: Record<string, unknown> = {},
  ) => ({
    mediaRef,
    type,
    title: mediaRef,
    originalTitle: null,
    year: 2026,
    shortDescription: null,
    genres: ['Drama'],
    rating: 8.1,
    posterObjectKey: `${'a'.repeat(64)}.jpg`,
    posterWidth: 600,
    posterHeight: 900,
    backdropObjectKey: `${'b'.repeat(64)}.webp`,
    backdropWidth: 1600,
    backdropHeight: 900,
    ...overrides,
  });

  const createCollectionRow = (
    mediaRef: string,
    type: 'movie' | 'series' | 'anime',
    collectionId: string,
    collectionPosition: number,
    mediaPosition: number,
  ) => ({
    collectionId,
    collectionTitle: collectionId,
    collectionPosition,
    mediaPosition,
    ...createRow(mediaRef, type),
  });

  function createService(options?: {
    publishedItems?: ReturnType<typeof createRow>[];
    publishedAliases?: Record<string, ReturnType<typeof createRow>>;
    collectionRows?: ReturnType<typeof createCollectionRow>[];
    collectionTotal?: number;
    getDetailsByRef?: jest.Mock;
  }) {
    const getDetailsByRef = options?.getDetailsByRef ?? jest.fn();
    const findPublishedItems = jest.fn().mockResolvedValue(options?.publishedItems ?? []);
    const findPublishedItemMatches = jest.fn().mockImplementation((mediaRefs: string[]) =>
      Promise.resolve(
        mediaRefs.flatMap((requestedMediaRef) => {
          const item =
            options?.publishedAliases?.[requestedMediaRef] ??
            (options?.publishedItems ?? []).find(({ mediaRef }) => mediaRef === requestedMediaRef);
          return item ? [{ requestedMediaRef, item }] : [];
        }),
      ),
    );
    const findPublishedCollectionItems = jest.fn().mockResolvedValue(options?.collectionRows ?? []);
    const countPublishedCollections = jest
      .fn()
      .mockResolvedValue(
        options?.collectionTotal ??
          new Set((options?.collectionRows ?? []).map(({ collectionId }) => collectionId)).size,
      );
    const repository = {
      findPublishedItems,
      findPublishedItemMatches,
      findPublishedCollectionItems,
      countPublishedCollections,
      countPublishedItems: jest.fn().mockResolvedValue(150),
      findPublishedIdentities: jest.fn().mockImplementation((mediaRefs: string[]) =>
        Promise.resolve(
          mediaRefs.flatMap((mediaRef) => {
            const externalIds = resolveMediaRef(mediaRef);
            return externalIds ? [{ mediaRef, externalIds, provenance: ['test'] }] : [];
          }),
        ),
      ),
    } as unknown as EditorialCatalogRepository;
    const mediaRegistry = createMediaRegistryStub();
    return {
      service: new MediaCatalogService(
        { getDetailsByRef } as unknown as MediaService,
        repository,
        mediaRegistry,
      ),
      mediaRegistry,
      getDetailsByRef,
      repository,
      findPublishedItems,
      findPublishedCollectionItems,
      countPublishedCollections,
    };
  }

  it('registers curated catalog identities as verified mappings', async () => {
    const row = createCollectionRow('anilist:199', 'anime', 'featured', 1, 1);
    const { service, mediaRegistry } = createService({ collectionRows: [row] });

    await expect(service.getHomeCollections()).resolves.toHaveLength(1);
    // Jest replaces both methods with context-free mock functions.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(mediaRegistry.resolveOrMergeVerified).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'anime', ids: { aniList: '199' } }),
    );
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(mediaRegistry.resolveOrCreate).not.toHaveBeenCalled();
  });

  it('serves a catalog from the published revision with local artwork URLs', async () => {
    const rows = [
      createCollectionRow('imdb:tt0000001', 'movie', 'movie-editorial-picks', 1, 1),
      createCollectionRow('imdb:tt0000002', 'movie', 'movie-classics', 2, 1),
    ];
    const { service, getDetailsByRef, findPublishedCollectionItems } = createService({
      collectionRows: rows,
    });

    await expect(service.getCatalog('movie')).resolves.toEqual({
      items: [
        expect.objectContaining({
          mediaRef: canonicalMediaRef('imdb:tt0000001'),
          poster: {
            url: `/api/v1/media/assets/poster/${'a'.repeat(64)}.jpg`,
            width: 600,
            height: 900,
          },
        }),
        expect.objectContaining({ mediaRef: canonicalMediaRef('imdb:tt0000002') }),
      ],
      collections: [
        {
          id: 'editorial-picks',
          title: 'movie-editorial-picks',
          mediaRefs: [canonicalMediaRef('imdb:tt0000001')],
        },
        {
          id: 'classics',
          title: 'movie-classics',
          mediaRefs: [canonicalMediaRef('imdb:tt0000002')],
        },
      ],
      partial: false,
      degraded: false,
      stale: false,
    });
    expect(findPublishedCollectionItems).toHaveBeenCalledWith({
      scope: 'catalog',
      type: 'movie',
    });
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('returns only the requested collection page with stable pagination metadata', async () => {
    const rows = [
      createCollectionRow('imdb:tt0000001', 'movie', 'movie-first', 1, 1),
      createCollectionRow('imdb:tt0000002', 'movie', 'movie-second', 2, 1),
    ];
    const { service, findPublishedCollectionItems, countPublishedCollections } = createService({
      collectionRows: rows,
      collectionTotal: 5,
    });

    const result = await service.getCatalog('movie', 0, 2);

    expect(result.collections.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(result.items.map(({ mediaRef }) => mediaRef)).toEqual([
      canonicalMediaRef('imdb:tt0000001'),
      canonicalMediaRef('imdb:tt0000002'),
    ]);
    expect(result).toEqual(expect.objectContaining({ offset: 0, limit: 2, total: 5 }));
    expect(findPublishedCollectionItems).toHaveBeenCalledWith({
      scope: 'catalog',
      type: 'movie',
      offset: 0,
      limit: 2,
    });
    expect(countPublishedCollections).toHaveBeenCalledWith({
      scope: 'catalog',
      type: 'movie',
    });
  });

  it('returns an empty page after the last published collection', async () => {
    const { service } = createService({ collectionTotal: 2 });

    await expect(service.getCatalog('movie', 2, 2)).resolves.toEqual({
      items: [],
      collections: [],
      offset: 2,
      limit: 2,
      total: 2,
      partial: false,
      degraded: false,
      stale: false,
    });
  });

  it('returns one published summary without calling Media Engine', async () => {
    const published = createRow('imdb:tt0000001', 'movie');
    const { service, getDetailsByRef, findPublishedItems } = createService({
      publishedItems: [published],
    });

    const result = await service.getPublishedSummary('imdb:tt0000001');

    expect(result.mediaRef).toBe(canonicalMediaRef('imdb:tt0000001'));
    expect(result.title).toBe('imdb:tt0000001');
    expect(result.poster?.url).toContain('/media/assets/poster/');
    expect(result.backdrop?.url).toContain('/media/assets/backdrop/');
    expect(findPublishedItems).toHaveBeenCalledWith(['imdb:tt0000001']);
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('does not resolve an unknown catalog summary through Media Engine', async () => {
    const { service, getDetailsByRef } = createService();

    await expect(service.getPublishedSummary('imdb:tt9999999')).rejects.toThrow(
      new NotFoundException('Media not found'),
    );
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('reuses 240 registered routes across editorial pages and keeps duplicate positions stable', async () => {
    const types = ['movie', 'series', 'anime'] as const;
    const rows = Array.from({ length: 240 }, (_, i) =>
      createCollectionRow('kinopoisk:' + (i + 1), types[i % 3], 'picks', 1, i + 1),
    );
    const { service, mediaRegistry } = createService({ collectionRows: [...rows, rows[0]] });
    const merge = jest.spyOn(mediaRegistry, 'resolveOrMergeVerified');
    const resolve = jest.spyOn(mediaRegistry, 'resolve');
    const batch = jest.spyOn(mediaRegistry, 'resolveRoutes');
    const first = await service.getCollection('editorial-picks', 0, 24);
    expect(merge).toHaveBeenCalledTimes(240);
    const routes = new Map(
      rows.map(({ mediaRef }) => [
        mediaRef,
        {
          mediaRef: canonicalMediaRef(mediaRef),
          slug: mediaRef.replace(':', '-'),
        },
      ]),
    );
    batch.mockResolvedValue(routes);
    for (const offset of [0, 24, 239, 240, 241]) {
      const page = await service.getCollection('editorial-picks', offset, 24);
      expect(page).toMatchObject({ total: 240, offset, limit: 24 });
      expect(page.items.map(({ title }) => title)).toEqual(
        rows.slice(offset, offset + 24).map(({ title }) => title),
      );
      if (offset === 0) expect(page).toEqual(first);
    }
    expect(batch).toHaveBeenCalledTimes(6);
    expect(merge).toHaveBeenCalledTimes(240);
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each(['missing', 'split'])(
    'merges a %s alias outside the page before using known routes',
    async (state) => {
      const rows = [
        createCollectionRow('kinopoisk:1', 'movie', 'picks', 1, 1),
        createCollectionRow('imdb:tt0000002', 'movie', 'picks', 1, 2),
      ];
      const { service, mediaRegistry, repository } = createService({ collectionRows: rows });
      jest.spyOn(repository, 'findPublishedIdentities').mockResolvedValue([
        {
          mediaRef: rows[1].mediaRef,
          externalIds: { kinopoisk: '1', imdb: 'tt0000002' },
          provenance: ['test'],
        },
      ]);
      const old = { mediaRef: canonicalMediaRef('old'), slug: 'old' };
      const current =
        state === 'split' ? { mediaRef: canonicalMediaRef('winner'), slug: 'winner' } : old;
      const known = new Map([[rows[0].mediaRef, old]]);
      if (state === 'split') known.set(rows[1].mediaRef, current);
      const batch = jest
        .spyOn(mediaRegistry, 'resolveRoutes')
        .mockResolvedValueOnce(known)
        .mockResolvedValueOnce(
          new Map([
            [old.mediaRef, current],
            [current.mediaRef, current],
          ]),
        );
      const merge = jest.spyOn(mediaRegistry, 'resolveOrMergeVerified').mockResolvedValue({
        ...current,
        type: 'movie',
        ids: { imdb: 'tt0000002', kinopoisk: '1' },
        aliases: rows.map((row) => row.mediaRef),
      });
      const page = await service.getCollection('editorial-picks', 0, 1);
      expect(page.items).toMatchObject([current]);
      batch.mockResolvedValue(new Map(rows.map(({ mediaRef }) => [mediaRef, current])));
      expect(await service.getCollection('editorial-picks', 0, 1)).toEqual(page);
      expect(merge).toHaveBeenCalledTimes(1);
      expect(merge).toHaveBeenCalledWith(
        expect.objectContaining({ ids: { imdb: 'tt0000002', kinopoisk: '1' } }),
      );
    },
  );

  it('builds the combined editorial collection in movie-series-anime order', async () => {
    const rows = [
      createCollectionRow('anilist:1', 'anime', 'anime-editorial-picks', 1, 1),
      createCollectionRow('imdb:tt0000003', 'movie', 'movie-editorial-picks', 1, 1),
      createCollectionRow('imdb:tt0000004', 'series', 'series-editorial-picks', 1, 1),
      createCollectionRow('anilist:2', 'anime', 'anime-modern', 2, 1),
      createCollectionRow('imdb:tt0000005', 'movie', 'movie-modern', 2, 1),
      createCollectionRow('imdb:tt0000006', 'series', 'series-modern', 2, 1),
    ];
    const { service, getDetailsByRef } = createService({ collectionRows: rows });

    const result = await service.getCollection('editorial-picks', 1, 4);

    expect(result.items.map(({ mediaRef }) => mediaRef)).toEqual([
      canonicalMediaRef('imdb:tt0000004'),
      canonicalMediaRef('aniList:1'),
      canonicalMediaRef('imdb:tt0000005'),
      canonicalMediaRef('imdb:tt0000006'),
    ]);
    expect(result).toEqual(expect.objectContaining({ total: 6, offset: 1, limit: 4 }));
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('resolves known summaries locally and only falls back for unknown refs', async () => {
    const known = createRow('imdb:tt0000001', 'movie');
    const getDetailsByRef = jest.fn().mockResolvedValue({
      details: {
        mediaRef: unknownCanonicalRef,
        slug: 'external-title',
        type: 'movie',
        title: 'External title',
        genres: [],
        countries: [],
        languages: [],
        persons: [],
      },
      meta: healthyMeta,
    });
    const { service } = createService({ publishedItems: [known], getDetailsByRef });

    const result = await service.resolveMediaRefs(['imdb:tt0000001', 'imdb:tt9999999']);

    expect(result.items.map(({ mediaRef }) => mediaRef)).toEqual([
      canonicalMediaRef('imdb:tt0000001'),
      unknownCanonicalRef,
    ]);
    expect(getDetailsByRef).toHaveBeenCalledTimes(1);
    expect(getDetailsByRef).toHaveBeenCalledWith('imdb:tt9999999', 0, {
      includeSeasonChain: false,
    });
  });

  it('skips an unregistered work without losing the next card or calling providers', async () => {
    const getDetailsByRef = jest.fn();
    const row = createRow('imdb:tt0000001', 'movie');
    const { service } = createService({ publishedItems: [row], getDetailsByRef });
    await expect(
      service.resolveMediaRefs([unknownCanonicalRef, row.mediaRef]),
    ).resolves.toMatchObject({
      partial: true,
      degraded: true,
      matches: [{ requestIndex: 1, item: { mediaRef: canonicalMediaRef(row.mediaRef) } }],
    });
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('resolves a stored alias to the canonical catalog item', async () => {
    const canonical = createRow('anilist:154587', 'anime');
    const getDetailsByRef = jest.fn();
    const { service } = createService({
      publishedAliases: { 'shikimori:52991': canonical },
      getDetailsByRef,
    });

    await expect(service.resolveMediaRefs(['shikimori:52991'])).resolves.toEqual(
      expect.objectContaining({
        items: [expect.objectContaining({ mediaRef: canonicalMediaRef('aniList:154587') })],
        partial: false,
      }),
    );
    expect(getDetailsByRef).not.toHaveBeenCalled();
  });

  it('reuses a known route only when all published aliases already belong to it', async () => {
    const row = createRow('imdb:tt9999999', 'movie');
    const { service, mediaRegistry, repository } = createService({ publishedItems: [row] });
    const mediaRef = canonicalMediaRef(row.mediaRef);
    jest.spyOn(mediaRegistry, 'resolve').mockResolvedValue({
      mediaRef,
      slug: 'known',
      type: 'movie',
      ids: { imdb: 'tt9999999' },
      aliases: [row.mediaRef],
    });
    const merge = jest.spyOn(mediaRegistry, 'resolveOrMergeVerified');
    const result = await service.resolveMediaRefs([mediaRef]);
    expect(result.items[0].slug).toBe('known');
    expect(merge).not.toHaveBeenCalled();

    jest.spyOn(repository, 'findPublishedIdentities').mockResolvedValue([
      {
        mediaRef: row.mediaRef,
        externalIds: { imdb: 'tt9999999', kinopoisk: '123' },
        provenance: ['test'],
      },
    ]);
    await service.resolveMediaRefs([mediaRef]);
    expect(merge).toHaveBeenCalledTimes(1);
  });

  it('maps multiple legacy aliases to one canonical summary without duplicating the item', async () => {
    const canonical = createRow('anilist:154587', 'anime');
    const { service } = createService({
      publishedAliases: {
        'anilist:154587': canonical,
        'shikimori:52991': canonical,
      },
    });

    await expect(service.resolveMediaRefs(['anilist:154587', 'shikimori:52991'])).resolves.toEqual(
      expect.objectContaining({
        items: [expect.objectContaining({ mediaRef: canonicalMediaRef('aniList:154587') })],
        matches: [
          expect.objectContaining({ requestIndex: 0 }),
          expect.objectContaining({ requestIndex: 1 }),
        ],
        partial: false,
      }),
    );
  });

  describe('fallback cache', () => {
    const refs = Array.from({ length: 501 }, (_, index) => `imdb:tt${1000000 + index}`);
    const minute = 60_000;

    function setup() {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
      const getDetailsByRef = jest.fn((mediaRef: string) =>
        Promise.resolve({ details: createRow(mediaRef, 'movie'), meta: healthyMeta }),
      );
      const { service } = createService({ getDetailsByRef });
      return { clock, service, getDetailsByRef, cache: service['fallbackCache'] };
    }

    afterEach(() => jest.restoreAllMocks());

    it('refreshes at five minutes and stops serving stale data at 35 minutes', async () => {
      const { clock, service, getDetailsByRef, cache } = setup();
      const resolve = () => service.resolveMediaRefs([refs[0]]);
      const initial = await resolve();
      getDetailsByRef.mockRejectedValue(new ServiceUnavailableException());

      clock.mockReturnValue(5 * minute - 1);
      await expect(resolve()).resolves.toEqual(initial);
      expect(getDetailsByRef).toHaveBeenCalledTimes(1);
      for (const now of [5 * minute, 35 * minute - 1]) {
        clock.mockReturnValue(now);
        await expect(resolve()).resolves.toMatchObject({
          items: initial.items,
          degraded: true,
          stale: true,
        });
      }
      clock.mockReturnValue(35 * minute);
      await expect(resolve()).rejects.toThrow(ServiceUnavailableException);
      expect(cache.size).toBe(0);
    });

    it('removes expired keys even when the next batch uses entirely different refs', async () => {
      const { service, clock, cache } = setup();
      await service.resolveMediaRefs(refs.slice(0, 60));
      expect(cache.size).toBe(60);
      clock.mockReturnValue(36 * minute);
      const next = refs.slice(60, 120);
      await service.resolveMediaRefs(next);
      expect(new Set(cache.keys())).toEqual(new Set(next));
    });

    it('evicts the oldest write at capacity and keeps refreshed entries', async () => {
      const { service, clock, cache } = setup();
      for (let i = 0; i < 500; i += 60) {
        await service.resolveMediaRefs(refs.slice(i, Math.min(i + 60, 500)));
      }
      clock.mockReturnValue(5 * minute);
      await service.resolveMediaRefs([refs[0]]);
      await service.resolveMediaRefs([refs[500]]);
      expect(cache.size).toBe(500);
      expect(cache.has(refs[0])).toBe(true);
      expect(cache.has(refs[1])).toBe(false);
      expect(cache.has(refs[500])).toBe(true);
    });

    it('releases a shared failed request so the next call can retry', async () => {
      const { service, getDetailsByRef } = setup();
      getDetailsByRef.mockRejectedValueOnce(new Error('failed lookup'));
      const resolve = () => service.resolveMediaRefs([refs[0]]);
      await Promise.all(
        [resolve(), resolve()].map((result) => expect(result).rejects.toThrow('failed lookup')),
      );
      expect(getDetailsByRef).toHaveBeenCalledTimes(1);
      await expect(resolve()).resolves.toMatchObject({ partial: false });
      expect(getDetailsByRef).toHaveBeenCalledTimes(2);
    });
  });

  it('reuses one fallback request for simultaneous unknown summary resolutions', async () => {
    let complete:
      ((value: Awaited<ReturnType<MediaService['getDetailsByRef']>>) => void) | undefined;
    const getDetailsByRef = jest.fn(
      () =>
        new Promise<Awaited<ReturnType<MediaService['getDetailsByRef']>>>((resolve) => {
          complete = resolve;
        }),
    );
    const { service } = createService({ getDetailsByRef });
    const first = service.resolveMediaRefs(['imdb:tt9999999']);
    const second = service.resolveMediaRefs(['imdb:tt9999999']);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(getDetailsByRef).toHaveBeenCalledTimes(1);
    complete?.({
      details: {
        mediaRef: unknownCanonicalRef,
        slug: 'external-title',
        type: 'movie',
        title: 'External title',
        genres: [],
        countries: [],
        languages: [],
        persons: [],
      },
      meta: healthyMeta,
    });
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });

  it('distinguishes missing and temporarily unverifiable unknown refs', async () => {
    const missing = createService({
      getDetailsByRef: jest.fn().mockResolvedValue({ details: null, meta: healthyMeta }),
    }).service;
    await expect(missing.assertMediaRefsExist(['imdb:tt9999999'])).rejects.toThrow(
      new NotFoundException('Media not found'),
    );

    const unavailable = createService({
      getDetailsByRef: jest
        .fn()
        .mockRejectedValue(new ServiceUnavailableException('Provider unavailable')),
    }).service;
    await expect(unavailable.assertMediaRefsExist(['imdb:tt9999999'])).rejects.toThrow(
      new ServiceUnavailableException('Media providers are temporarily unavailable'),
    );
  });

  it('keeps discovery available without providers and rejects a missing published revision', async () => {
    const providerFailure = jest
      .fn()
      .mockRejectedValue(new ServiceUnavailableException('Provider unavailable'));
    const row = createCollectionRow('imdb:tt0000001', 'movie', 'movie-editorial-picks', 1, 1);
    const available = createService({ collectionRows: [row], getDetailsByRef: providerFailure });

    await expect(available.service.getCatalog('movie')).resolves.toEqual(
      expect.objectContaining({
        items: [expect.objectContaining({ mediaRef: canonicalMediaRef('imdb:tt0000001') })],
      }),
    );
    expect(providerFailure).not.toHaveBeenCalled();

    const missing = createService();
    await expect(missing.service.getCatalog('movie')).rejects.toThrow(
      new ServiceUnavailableException('Published media catalog is unavailable'),
    );
  });
});
