import type {
  MediaAssetStore,
  StoredMediaAsset,
} from '../../../src/media/assets/media-asset-store';
import {
  EditorialCatalogSyncService,
  type EditorialCatalogSyncOptions,
} from '../../../src/media/catalog/editorial-catalog-sync.service';
import type { EditorialCatalogManifest } from '../../../src/media/catalog/editorial-catalog';
import type { EditorialCatalogRepository } from '../../../src/media/catalog/editorial-catalog.repository';
import type { MediaSummaryDto } from '../../../src/media/dto/media-summary.dto';
import type { MediaService } from '../../../src/media/media.service';

const manifest: EditorialCatalogManifest = {
  version: 7,
  source: 'sync-test',
  identityOverrides: {},
  identities: {
    'imdb:tt0000001': {
      mediaRefs: ['imdb:tt0000001'],
      externalIds: { imdb: 'tt0000001' },
      provenance: 'sync-test',
    },
    'imdb:tt0000002': {
      mediaRefs: ['imdb:tt0000002'],
      externalIds: { imdb: 'tt0000002' },
      provenance: 'sync-test',
    },
    'anilist:199': {
      mediaRefs: ['anilist:199', 'shikimori:199', 'myanimelist:199'],
      externalIds: { aniList: '199', shikimori: '199', myAnimeList: '199' },
      provenance: 'editorial-verified',
    },
  },
  featuredMediaRefs: ['imdb:tt0000001'],
  catalogs: {
    movie: [
      {
        id: 'movies',
        title: 'Movies',
        mediaRefs: ['imdb:tt0000001'],
      },
    ],
    series: [
      {
        id: 'series',
        title: 'Series',
        mediaRefs: ['imdb:tt0000002'],
      },
    ],
    anime: [
      {
        id: 'anime',
        title: 'Anime',
        mediaRefs: ['anilist:199'],
      },
    ],
  },
  homeCollections: [
    {
      id: 'home-picks',
      title: 'Home picks',
      mediaRefs: ['imdb:tt0000001', 'imdb:tt0000002', 'anilist:199'],
    },
  ],
};

const typesByRef = new Map([
  ['imdb:tt0000001', 'movie'],
  ['imdb:tt0000002', 'series'],
  ['anilist:199', 'anime'],
] as const);

function summary(mediaRef: string): MediaSummaryDto {
  const type = typesByRef.get(mediaRef);
  if (!type) throw new Error('Unknown test media ref');
  const artworkHost = type === 'anime' ? 'shikimori.io' : 'image.tmdb.org';

  return {
    mediaRef,
    type,
    title: mediaRef,
    genres: ['Drama'],
    poster: { url: `https://${artworkHost}/${mediaRef}/poster.jpg` },
    backdrop: { url: `https://${artworkHost}/${mediaRef}/backdrop.jpg` },
  };
}

function storedAsset(kind: 'poster' | 'backdrop', sourceUrl: string): StoredMediaAsset {
  const checksum = Buffer.from(`${kind}:${sourceUrl}`).toString('hex').padEnd(64, '0').slice(0, 64);
  return {
    kind,
    sourceUrl,
    checksum,
    objectKey: `${checksum}.webp`,
    mimeType: 'image/webp',
    width: kind === 'backdrop' ? 1920 : 600,
    height: kind === 'backdrop' ? 1080 : 900,
    byteSize: 1000,
  };
}

function setup(options: {
  getSummaryByRef?: jest.Mock;
  findReusableRevision?: jest.Mock;
  findAssetsBySourceUrls?: jest.Mock;
  findPublishedItemStates?: jest.Mock;
}) {
  const getSummaryByRef =
    options.getSummaryByRef ??
    jest.fn((mediaRef: string) => Promise.resolve({ summary: summary(mediaRef), meta: {} }));
  const assetImport = jest.fn((kind: 'poster' | 'backdrop', url: string) =>
    Promise.resolve(storedAsset(kind, url)),
  );
  const getPublicAsset = jest.fn().mockResolvedValue(undefined);
  const upsertAssets = jest.fn((assets: readonly StoredMediaAsset[]) =>
    Promise.resolve(
      assets.map((asset, index) => ({ id: `asset-${index}`, checksum: asset.checksum })),
    ),
  );
  const repository = {
    findReusableRevision: options.findReusableRevision ?? jest.fn().mockResolvedValue(undefined),
    findPublishedItemStates: options.findPublishedItemStates ?? jest.fn().mockResolvedValue([]),
    createStagingRevision: jest.fn().mockResolvedValue('revision-1'),
    findAssetsBySourceUrls: options.findAssetsBySourceUrls ?? jest.fn().mockResolvedValue([]),
    upsertAssets,
    upsertStagingItems: jest.fn().mockResolvedValue(undefined),
    replaceStagingIdentities: jest.fn().mockResolvedValue(undefined),
    carryPublishedItemsAsInactive: jest.fn().mockResolvedValue(undefined),
    upsertStagingCollection: jest.fn().mockResolvedValue(undefined),
    publishRevision: jest.fn().mockResolvedValue(undefined),
  };
  const service = new EditorialCatalogSyncService(
    { getSummaryByRef } as unknown as MediaService,
    { import: assetImport, getPublicAsset } as unknown as MediaAssetStore,
    repository as unknown as EditorialCatalogRepository,
  );

  return { service, getSummaryByRef, assetImport, getPublicAsset, repository };
}

const noRetry: EditorialCatalogSyncOptions = { concurrency: 2, retryDelaysMs: [] };

describe('EditorialCatalogSyncService', () => {
  it('resolves in a bounded queue and publishes one complete ordered revision', async () => {
    let active = 0;
    let maximumActive = 0;
    const getSummaryByRef = jest.fn(async (mediaRef: string) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return { summary: summary(mediaRef), meta: {} };
    });
    const { service, repository, assetImport } = setup({ getSummaryByRef });

    await expect(service.sync(manifest, noRetry)).resolves.toEqual({
      source: 'sync-test@7',
      skipped: false,
      dryRun: false,
      items: 3,
      collections: 5,
      downloadedAssets: 6,
      reusedAssets: 0,
      changes: {
        add: ['anilist:199', 'imdb:tt0000001', 'imdb:tt0000002'],
        update: [],
        deactivate: [],
      },
    });

    expect(maximumActive).toBe(2);
    expect(assetImport).toHaveBeenCalledTimes(6);
    expect(getSummaryByRef).toHaveBeenCalledWith('anilist:199', expect.any(Number), {
      aniList: '199',
      shikimori: '199',
      myAnimeList: '199',
    });
    expect(repository.upsertStagingItems).toHaveBeenCalledWith(
      'revision-1',
      expect.arrayContaining([
        expect.objectContaining({ mediaRef: 'imdb:tt0000001', status: 'ready' }),
        expect.objectContaining({ mediaRef: 'imdb:tt0000002', status: 'ready' }),
        expect.objectContaining({ mediaRef: 'anilist:199', status: 'ready' }),
      ]),
    );
    expect(repository.replaceStagingIdentities).toHaveBeenCalledWith(
      'revision-1',
      expect.arrayContaining([
        expect.objectContaining({
          mediaRef: 'anilist:199',
          identities: [
            { mediaRef: 'anilist:199', provenance: 'editorial-verified' },
            { mediaRef: 'shikimori:199', provenance: 'editorial-verified' },
            { mediaRef: 'myanimelist:199', provenance: 'editorial-verified' },
            expect.objectContaining({ mediaRef: 'imdb:tt0245429' }),
          ],
        }),
      ]),
    );
    expect(repository.upsertStagingCollection).toHaveBeenCalledTimes(5);
    expect(repository.carryPublishedItemsAsInactive).toHaveBeenCalledWith('revision-1', [
      'imdb:tt0000001',
      'imdb:tt0000002',
      'anilist:199',
    ]);
    expect(repository.publishRevision).toHaveBeenCalledWith('revision-1');
    expect(repository.publishRevision.mock.invocationCallOrder[0]).toBeGreaterThan(
      repository.upsertStagingCollection.mock.invocationCallOrder.at(-1)!,
    );
  });

  it('reports rotation changes without creating staging during a dry run', async () => {
    const { service, getSummaryByRef, assetImport, repository } = setup({
      findPublishedItemStates: jest.fn().mockResolvedValue([
        { mediaRef: 'imdb:tt0000001', active: true },
        { mediaRef: 'imdb:tt9999999', active: true },
        { mediaRef: 'imdb:tt8888888', active: false },
      ]),
    });

    await expect(service.sync(manifest, { ...noRetry, dryRun: true })).resolves.toMatchObject({
      dryRun: true,
      changes: {
        add: ['anilist:199', 'imdb:tt0000002'],
        update: ['imdb:tt0000001'],
        deactivate: ['imdb:tt9999999'],
      },
    });
    expect(getSummaryByRef).not.toHaveBeenCalled();
    expect(assetImport).not.toHaveBeenCalled();
    expect(repository.createStagingRevision).not.toHaveBeenCalled();
    expect(repository.publishRevision).not.toHaveBeenCalled();
  });

  it('is idempotent for an already published manifest', async () => {
    const { service, getSummaryByRef, repository } = setup({
      findReusableRevision: jest
        .fn()
        .mockResolvedValue({ id: 'published-revision', status: 'published' }),
    });

    await expect(service.sync(manifest, noRetry)).resolves.toMatchObject({
      skipped: true,
      items: 3,
    });
    expect(getSummaryByRef).not.toHaveBeenCalled();
    expect(repository.createStagingRevision).not.toHaveBeenCalled();
    expect(repository.publishRevision).not.toHaveBeenCalled();
  });

  it('retries a transient metadata failure with bounded backoff', async () => {
    const getSummaryByRef = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary'))
      .mockImplementation((mediaRef: string) =>
        Promise.resolve({ summary: summary(mediaRef), meta: {} }),
      );
    const { service, repository } = setup({ getSummaryByRef });

    await expect(
      service.sync(manifest, { concurrency: 1, retryDelaysMs: [0] }),
    ).resolves.toMatchObject({ skipped: false });
    expect(getSummaryByRef).toHaveBeenCalledTimes(4);
    expect(repository.publishRevision).toHaveBeenCalledTimes(1);
  });

  it('accepts a canonical work ref while preserving the editorial catalog ref', async () => {
    const getSummaryByRef = jest.fn((mediaRef: string) => {
      const resolved = summary(mediaRef);
      return Promise.resolve({
        summary: {
          ...resolved,
          mediaRef: 'work_00000000-0000-4000-8000-000000000001',
        },
        meta: {},
      });
    });
    const { service, repository } = setup({ getSummaryByRef });

    await expect(service.sync(manifest, noRetry)).resolves.toMatchObject({ skipped: false });
    expect(repository.upsertStagingItems).toHaveBeenCalledWith(
      'revision-1',
      expect.arrayContaining([
        expect.objectContaining({ mediaRef: 'imdb:tt0000001' }),
        expect.objectContaining({ mediaRef: 'imdb:tt0000002' }),
        expect.objectContaining({ mediaRef: 'anilist:199' }),
      ]),
    );
  });

  it('reuses a matching persisted asset only when its local file still exists', async () => {
    const posterUrl = summary('imdb:tt0000001').poster!.url;
    const persisted = { id: 'existing-asset', ...storedAsset('poster', posterUrl) };
    const { service, assetImport, getPublicAsset } = setup({
      findAssetsBySourceUrls: jest.fn().mockResolvedValue([persisted]),
    });
    getPublicAsset.mockResolvedValueOnce({ path: 'poster', byteSize: 1000 });

    await expect(service.sync(manifest, noRetry)).resolves.toMatchObject({
      downloadedAssets: 5,
      reusedAssets: 1,
    });
    expect(assetImport).not.toHaveBeenCalledWith('poster', posterUrl);
  });

  it('replaces a persisted asset that does not match the catalog image profile', async () => {
    const posterUrl = summary('imdb:tt0000001').poster!.url;
    const persisted = {
      id: 'legacy-asset',
      ...storedAsset('poster', posterUrl),
      width: 2000,
      height: 3000,
    };
    const { service, assetImport, getPublicAsset } = setup({
      findAssetsBySourceUrls: jest.fn().mockResolvedValue([persisted]),
    });

    await expect(service.sync(manifest, noRetry)).resolves.toMatchObject({
      downloadedAssets: 6,
      reusedAssets: 0,
    });
    expect(assetImport).toHaveBeenCalledWith('poster', posterUrl);
    expect(getPublicAsset).not.toHaveBeenCalled();
  });

  it('reports progress and identifies the failed artwork request', async () => {
    const progress = jest.fn();
    const { service, assetImport, repository } = setup({});
    const posterUrl = summary('imdb:tt0000001').poster!.url;
    assetImport.mockImplementation((kind: 'poster' | 'backdrop', url: string) => {
      if (kind === 'poster' && url === posterUrl) {
        return Promise.reject(new Error('blocked by DNS'));
      }
      return Promise.resolve(storedAsset(kind, url));
    });

    await expect(service.sync(manifest, { ...noRetry, onProgress: progress })).rejects.toThrow(
      `Failed to download poster from ${posterUrl}: blocked by DNS`,
    );
    expect(progress).toHaveBeenCalledWith({ phase: 'metadata', completed: 0, total: 3 });
    expect(progress).toHaveBeenCalledWith({ phase: 'metadata', completed: 3, total: 3 });
    expect(progress).toHaveBeenCalledWith({ phase: 'assets', completed: 0, total: 6 });
    expect(repository.publishRevision).not.toHaveBeenCalled();
  });

  it('resumes a failed rebuild with the files already persisted in staging', async () => {
    const createdAt = new Date();
    const staging = { id: 'revision-1', status: 'staging', createdAt };
    const findReusableRevision = jest
      .fn()
      .mockResolvedValueOnce({ id: 'published-revision', status: 'published' })
      .mockResolvedValue(staging);
    const { service, assetImport, getPublicAsset, repository } = setup({ findReusableRevision });
    const posterUrl = summary('imdb:tt0000001').poster!.url;
    assetImport.mockRejectedValueOnce(new Error('connection reset'));
    const rebuild = { ...noRetry, rebuild: true };

    await expect(service.sync(manifest, rebuild)).rejects.toThrow(posterUrl);
    expect(repository.publishRevision).not.toHaveBeenCalled();
    expect(repository.findAssetsBySourceUrls).not.toHaveBeenCalled();
    expect(repository.upsertAssets).toHaveBeenCalledTimes(5);

    const persisted = repository.upsertAssets.mock.calls.map(([assets], index) => ({
      ...assets[0],
      id: `asset-${index}`,
    }));
    repository.findAssetsBySourceUrls.mockResolvedValue(persisted);
    getPublicAsset.mockResolvedValue({ byteSize: 1000 });
    assetImport.mockClear();

    await expect(service.sync(manifest, rebuild)).resolves.toMatchObject({
      downloadedAssets: 1,
      reusedAssets: 5,
    });
    expect(repository.findAssetsBySourceUrls).toHaveBeenCalledWith(
      expect.arrayContaining([posterUrl]),
      createdAt,
    );
    expect(assetImport.mock.calls).toEqual([['poster', posterUrl]]);
    expect(repository.createStagingRevision).toHaveBeenCalledTimes(1);
    expect(repository.publishRevision).toHaveBeenCalledWith(staging.id);
  });

  it('rejects artwork outside TMDB and Shikimori', async () => {
    const getSummaryByRef = jest.fn((mediaRef: string) => {
      const resolved = summary(mediaRef);
      if (mediaRef === 'imdb:tt0000001') {
        resolved.poster = { url: 'https://images.example/poster.jpg' };
      }
      return Promise.resolve({ summary: resolved, meta: {} });
    });
    const { service, repository } = setup({ getSummaryByRef });

    await expect(service.sync(manifest, noRetry)).rejects.toThrow(
      'Unexpected artwork source for imdb:tt0000001: images.example',
    );
    expect(repository.publishRevision).not.toHaveBeenCalled();
  });

  it('requires a backdrop for every catalog item', async () => {
    const getSummaryByRef = jest.fn((mediaRef: string) => {
      const resolved = summary(mediaRef);
      if (mediaRef === 'imdb:tt0000002') delete resolved.backdrop;
      return Promise.resolve({ summary: resolved, meta: {} });
    });
    const failed = setup({ getSummaryByRef });

    await expect(failed.service.sync(manifest, noRetry)).rejects.toThrow(
      'Backdrop is required for imdb:tt0000002',
    );
    expect(failed.repository.publishRevision).not.toHaveBeenCalled();
  });

  it('rejects a low-resolution backdrop before publishing the revision', async () => {
    const { service, assetImport, repository } = setup({});
    assetImport.mockImplementation((kind: 'poster' | 'backdrop', url: string) => {
      const asset = storedAsset(kind, url);
      return Promise.resolve(kind === 'backdrop' ? { ...asset, width: 640, height: 360 } : asset);
    });

    await expect(service.sync(manifest, noRetry)).rejects.toThrow(
      'Backdrop does not meet quality requirements',
    );
    expect(repository.upsertStagingItems).not.toHaveBeenCalled();
    expect(repository.publishRevision).not.toHaveBeenCalled();
  });

  it('accepts a full-resolution 4:3 anime backdrop', async () => {
    const { service, assetImport } = setup({});
    assetImport.mockImplementation((kind: 'poster' | 'backdrop', url: string) => {
      const asset = storedAsset(kind, url);
      return Promise.resolve(
        kind === 'backdrop' ? { ...asset, width: 1_440, height: 1_080 } : asset,
      );
    });

    await expect(service.sync(manifest, noRetry)).resolves.toMatchObject({ skipped: false });
  });

  it('leaves the previous published revision untouched when any item fails', async () => {
    const getSummaryByRef = jest.fn((mediaRef: string) =>
      Promise.resolve({
        summary: mediaRef === 'imdb:tt0000002' ? null : summary(mediaRef),
        meta: {},
      }),
    );
    const { service, repository } = setup({ getSummaryByRef });

    await expect(service.sync(manifest, noRetry)).rejects.toThrow(
      'Failed to resolve metadata for imdb:tt0000002: No metadata found for imdb:tt0000002',
    );
    expect(repository.createStagingRevision).toHaveBeenCalledTimes(1);
    expect(repository.upsertStagingItems).not.toHaveBeenCalled();
    expect(repository.publishRevision).not.toHaveBeenCalled();
  });

  it('stops taking queued work after a failure and waits for the active worker', async () => {
    const getSummaryByRef = jest.fn((mediaRef: string) =>
      mediaRef === 'imdb:tt0000001'
        ? Promise.reject(new Error('first item failed'))
        : Promise.resolve({ summary: summary(mediaRef), meta: {} }),
    );
    const { service } = setup({ getSummaryByRef });

    await expect(service.sync(manifest, { concurrency: 1, retryDelaysMs: [] })).rejects.toThrow(
      'Failed to resolve metadata for imdb:tt0000001: first item failed',
    );
    expect(getSummaryByRef).toHaveBeenCalledTimes(1);
  });

  it('validates the whole manifest before creating a staging revision', async () => {
    const { service, repository } = setup({});
    const invalid = structuredClone(manifest);
    invalid.homeCollections[0].mediaRefs[0] = 'file:///unsafe';

    await expect(service.sync(invalid, noRetry)).rejects.toThrow(
      'Invalid editorial catalog manifest',
    );
    expect(repository.findReusableRevision).not.toHaveBeenCalled();
    expect(repository.createStagingRevision).not.toHaveBeenCalled();
  });
});
