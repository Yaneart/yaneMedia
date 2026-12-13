import { Injectable } from '@nestjs/common';
import type { MediaSummaryDto } from '../dto/media-summary.dto';
import type { MediaExternalIds, MediaRefType } from '../media-ref';
import { MediaService } from '../media.service';
import { MediaAssetDownloadError } from '../assets/media-asset-downloader';
import {
  MEDIA_ASSET_MAX_DIMENSIONS,
  MediaAssetStore,
  type MediaAssetKind,
  type StoredMediaAsset,
} from '../assets/media-asset-store';
import {
  editorialManifest,
  parseEditorialCatalogManifest,
  type EditorialCatalogManifest,
} from './editorial-catalog';
import { resolveAnimeIdentityMappings, type ResolvedIdentityRef } from './anime-identity-mapping';
import {
  EditorialCatalogRepository,
  type StagingCatalogItem,
} from './editorial-catalog.repository';

const DEFAULT_CONCURRENCY = 3;
const DEFAULT_ASSET_CONCURRENCY = 2;
const MAX_CONSECUTIVE_ASSET_FAILURES = 3;
const DEFAULT_METADATA_RETRY_DELAYS_MS = [1_000, 10_000, 30_000] as const;
const DEFAULT_ASSET_RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000] as const;
const MIN_BACKDROP_WIDTH = 1_280;
const MIN_BACKDROP_ASPECT_RATIO = 4 / 3;

export interface EditorialCatalogSyncOptions {
  concurrency?: number;
  /** @deprecated Prefer the phase-specific retry options. */
  retryDelaysMs?: readonly number[];
  metadataRetryDelaysMs?: readonly number[];
  assetRetryDelaysMs?: readonly number[];
  dryRun?: boolean;
  rebuild?: boolean;
  onProgress?: (progress: EditorialCatalogSyncProgress) => void;
  onRetry?: (message: string) => void;
}

export interface EditorialCatalogSyncProgress {
  phase: 'metadata' | 'assets' | 'publish';
  completed: number;
  total: number;
}

export interface EditorialCatalogRotationPlan {
  add: string[];
  update: string[];
  deactivate: string[];
}

export interface EditorialCatalogSyncReport {
  source: string;
  skipped: boolean;
  dryRun: boolean;
  items: number;
  collections: number;
  downloadedAssets: number;
  reusedAssets: number;
  changes: EditorialCatalogRotationPlan;
}

interface ManifestItem {
  mediaRef: string;
  type: MediaRefType;
  externalIds: MediaExternalIds;
  identities: readonly ResolvedIdentityRef[];
}

interface ResolvedItem extends ManifestItem {
  summary: MediaSummaryDto;
}

@Injectable()
export class EditorialCatalogSyncService {
  private readonly pendingMetadata = new Map<string, Promise<ResolvedItem>>();

  constructor(
    private readonly mediaService: MediaService,
    private readonly assetStore: MediaAssetStore,
    private readonly repository: EditorialCatalogRepository,
  ) {}

  async sync(
    input: unknown = editorialManifest,
    options: EditorialCatalogSyncOptions = {},
  ): Promise<EditorialCatalogSyncReport> {
    const manifest = parseEditorialCatalogManifest(input);
    const source = `${manifest.source}@${manifest.version}`;
    const items = this.toManifestItems(manifest);
    const collections = this.collectionCount(manifest);
    const existingRevision = await this.repository.findReusableRevision(source);

    if (existingRevision?.status === 'published' && !options.rebuild) {
      return {
        source,
        skipped: true,
        dryRun: options.dryRun === true,
        items: items.length,
        collections,
        downloadedAssets: 0,
        reusedAssets: 0,
        changes: { add: [], update: [], deactivate: [] },
      };
    }

    const changes = await this.planRotation(items.map(({ mediaRef }) => mediaRef));
    if (options.dryRun) {
      return {
        source,
        skipped: false,
        dryRun: true,
        items: items.length,
        collections,
        downloadedAssets: 0,
        reusedAssets: 0,
        changes,
      };
    }

    const staging = existingRevision?.status === 'staging' ? existingRevision : undefined;
    const revisionId = staging?.id ?? (await this.repository.createStagingRevision(source));
    const metadataRetryDelaysMs =
      options.metadataRetryDelaysMs ?? options.retryDelaysMs ?? DEFAULT_METADATA_RETRY_DELAYS_MS;
    const assetRetryDelaysMs =
      options.assetRetryDelaysMs ?? options.retryDelaysMs ?? DEFAULT_ASSET_RETRY_DELAYS_MS;
    options.onProgress?.({ phase: 'metadata', completed: 0, total: items.length });
    const resolvedItems = await this.runBounded(
      items,
      this.concurrency(options.concurrency, DEFAULT_CONCURRENCY),
      (item, queuedAt) =>
        this.resolveMetadata(item, queuedAt, metadataRetryDelaysMs, options.onRetry),
      (completed) => options.onProgress?.({ phase: 'metadata', completed, total: items.length }),
    );
    const assetRequests = this.toAssetRequests(resolvedItems);
    const existingAssets =
      options.rebuild && !staging
        ? new Map<string, { id: string }>()
        : await this.findUsableAssets(
            assetRequests,
            options.rebuild ? staging?.createdAt : undefined,
          );
    options.onProgress?.({ phase: 'assets', completed: 0, total: assetRequests.length });
    const resolvedAssets = await this.runBounded(
      assetRequests,
      this.concurrency(options.concurrency, DEFAULT_ASSET_CONCURRENCY),
      async ({ kind, url }) => {
        const existing = existingAssets.get(`${kind}:${url}`);
        if (existing) return { id: existing.id, reused: true };

        const label = `Failed to download ${kind} from ${url}`;
        const asset = await this.retry(
          () => this.assetStore.import(kind, url),
          assetRetryDelaysMs,
          label,
          options.onRetry,
        );
        this.assertAssetQuality(asset);
        const [stored] = await this.repository.upsertAssets([{ ...asset, sourceUrl: url }]);
        if (!stored) throw new Error(`Failed to persist ${kind} from ${url}`);
        return { id: stored.id, reused: false };
      },
      (completed) =>
        options.onProgress?.({ phase: 'assets', completed, total: assetRequests.length }),
      MAX_CONSECUTIVE_ASSET_FAILURES,
    );
    const assetIds = new Map(
      assetRequests.map((request, index) => [
        `${request.kind}:${request.url}`,
        resolvedAssets[index].id,
      ]),
    );

    options.onProgress?.({ phase: 'publish', completed: 0, total: 1 });
    await this.repository.upsertStagingItems(
      revisionId,
      resolvedItems.map((item) => this.toStagingItem(item, assetIds)),
    );
    await this.repository.replaceStagingIdentities(
      revisionId,
      items.map(({ mediaRef, identities }) => ({
        mediaRef,
        identities,
      })),
    );
    await this.repository.carryPublishedItemsAsInactive(
      revisionId,
      items.map(({ mediaRef }) => mediaRef),
    );
    await this.storeCollections(revisionId, manifest);
    await this.repository.publishRevision(revisionId);
    options.onProgress?.({ phase: 'publish', completed: 1, total: 1 });

    return {
      source,
      skipped: false,
      dryRun: false,
      items: items.length,
      collections,
      downloadedAssets: resolvedAssets.filter(({ reused }) => !reused).length,
      reusedAssets: resolvedAssets.filter(({ reused }) => reused).length,
      changes,
    };
  }

  private async planRotation(
    activeMediaRefs: readonly string[],
  ): Promise<EditorialCatalogRotationPlan> {
    const publishedItems = await this.repository.findPublishedItemStates();
    const publishedByRef = new Map(publishedItems.map((item) => [item.mediaRef, item]));
    const activeSet = new Set(activeMediaRefs);

    return {
      add: activeMediaRefs.filter((mediaRef) => !publishedByRef.has(mediaRef)).sort(),
      update: activeMediaRefs.filter((mediaRef) => publishedByRef.has(mediaRef)).sort(),
      deactivate: publishedItems
        .filter(({ mediaRef, active }) => active && !activeSet.has(mediaRef))
        .map(({ mediaRef }) => mediaRef)
        .sort(),
    };
  }

  private toManifestItems(manifest: EditorialCatalogManifest): ManifestItem[] {
    const items = (['movie', 'series', 'anime'] as const).flatMap((type) =>
      (type === 'movie'
        ? [...manifest.catalogs.movie, ...manifest.kidsCollections]
        : manifest.catalogs[type]
      ).flatMap((collection) =>
        collection.mediaRefs.map((mediaRef) => {
          const identity = manifest.identities[mediaRef];
          const mapped =
            type === 'anime'
              ? resolveAnimeIdentityMappings(
                  identity.mediaRefs,
                  manifest.identityOverrides[mediaRef],
                ).identities
              : [];
          const identities = [
            ...identity.mediaRefs.map((ref) => ({
              mediaRef: ref,
              provenance: identity.provenance,
            })),
            ...mapped,
          ];
          return {
            mediaRef,
            type,
            externalIds: identity.externalIds,
            identities,
          };
        }),
      ),
    );
    return [...new Map(items.map((item) => [item.mediaRef, item])).values()];
  }

  private resolveMetadata(
    item: ManifestItem,
    queuedAt: number,
    retryDelaysMs: readonly number[],
    onRetry?: EditorialCatalogSyncOptions['onRetry'],
  ): Promise<ResolvedItem> {
    const pending = this.pendingMetadata.get(item.mediaRef);
    if (pending) return pending;

    const resolution = this.retry(
      async () => {
        const { summary, meta } = await this.mediaService.getSummaryByRef(
          item.mediaRef,
          performance.now() - queuedAt,
          item.externalIds,
        );
        const failures = meta?.providers?.failed.map(
          ({ provider, code }) => `${provider}: ${code}`,
        );
        const diagnostics = failures?.length ? ` (${[...new Set(failures)].join(', ')})` : '';
        if (!summary) throw new Error(`No metadata found for ${item.mediaRef}${diagnostics}`);
        if (summary.type !== item.type) {
          throw new Error(`Metadata identity mismatch for ${item.mediaRef}`);
        }
        if (!summary.title.trim() || summary.title.length > 300) {
          throw new Error(`Invalid title for ${item.mediaRef}`);
        }
        if (!summary.poster)
          throw new Error(`Poster is required for ${item.mediaRef}${diagnostics}`);
        if (!summary.backdrop)
          throw new Error(`Backdrop is required for ${item.mediaRef}${diagnostics}`);
        this.assertArtworkSource(item, summary.poster.url, diagnostics);
        this.assertArtworkSource(item, summary.backdrop.url, diagnostics);
        return { ...item, summary };
      },
      retryDelaysMs,
      `Failed to resolve metadata for ${item.mediaRef}`,
      onRetry,
    ).finally(() => {
      if (this.pendingMetadata.get(item.mediaRef) === resolution) {
        this.pendingMetadata.delete(item.mediaRef);
      }
    });

    this.pendingMetadata.set(item.mediaRef, resolution);
    return resolution;
  }

  private assertArtworkSource(item: ManifestItem, sourceUrl: string, diagnostics: string): void {
    const expectedHost = item.type === 'anime' ? 'shikimori.io' : 'image.tmdb.org';
    let host: string;
    try {
      host = new URL(sourceUrl).hostname;
    } catch {
      throw new Error(`Invalid artwork URL for ${item.mediaRef}`);
    }
    if (host !== expectedHost) {
      throw new Error(`Unexpected artwork source for ${item.mediaRef}: ${host}${diagnostics}`);
    }
  }

  private toAssetRequests(items: readonly ResolvedItem[]) {
    const requests = items.flatMap(({ summary }) => [
      { kind: 'poster' as const, url: summary.poster!.url },
      ...(summary.backdrop ? [{ kind: 'backdrop' as const, url: summary.backdrop.url }] : []),
    ]);

    return [
      ...new Map(requests.map((request) => [`${request.kind}:${request.url}`, request])).values(),
    ];
  }

  private assertAssetQuality(asset: StoredMediaAsset): void {
    if (!this.matchesAssetProfile(asset)) {
      throw new Error(`Asset does not match the catalog profile: ${asset.sourceUrl}`);
    }

    if (asset.kind === 'backdrop' && !this.matchesBackdropQuality(asset)) {
      throw new Error(`Backdrop does not meet quality requirements: ${asset.sourceUrl}`);
    }
  }

  private matchesBackdropQuality(asset: StoredMediaAsset): boolean {
    return (
      asset.width >= MIN_BACKDROP_WIDTH && asset.width / asset.height >= MIN_BACKDROP_ASPECT_RATIO
    );
  }

  private async findUsableAssets(
    requests: readonly { kind: MediaAssetKind; url: string }[],
    updatedSince?: Date,
  ) {
    const rows = await this.repository.findAssetsBySourceUrls(
      requests.map(({ url }) => url),
      updatedSince,
    );
    const candidates = await Promise.all(
      rows.map(async (asset) => {
        if (
          this.matchesAssetProfile(asset) &&
          (asset.kind !== 'backdrop' || this.matchesBackdropQuality(asset)) &&
          (await this.assetStore.getPublicAsset(asset.kind, asset.objectKey))?.byteSize ===
            asset.byteSize
        ) {
          return asset;
        }
      }),
    );
    const usable = new Map<string, { id: string }>();
    for (const asset of candidates) {
      if (!asset) continue;
      const key = `${asset.kind}:${asset.sourceUrl}`;
      if (!usable.has(key)) usable.set(key, asset);
    }
    return usable;
  }

  private matchesAssetProfile(asset: StoredMediaAsset): boolean {
    const maximum = MEDIA_ASSET_MAX_DIMENSIONS[asset.kind];
    return (
      asset.mimeType === 'image/webp' &&
      asset.width <= maximum.width &&
      asset.height <= maximum.height
    );
  }

  private toStagingItem(
    item: ResolvedItem,
    assetIds: ReadonlyMap<string, string>,
  ): StagingCatalogItem {
    const posterAssetId = assetIds.get(`poster:${item.summary.poster!.url}`);
    const backdropAssetId = assetIds.get(`backdrop:${item.summary.backdrop!.url}`);
    if (!posterAssetId || !backdropAssetId) {
      throw new Error(`Failed to persist required artwork for ${item.mediaRef}`);
    }

    return {
      mediaRef: item.mediaRef,
      type: item.type,
      title: item.summary.title,
      originalTitle: item.summary.originalTitle,
      year: item.summary.year,
      shortDescription: item.summary.shortDescription,
      genres: [...new Set(item.summary.genres.map((genre) => genre.trim()).filter(Boolean))],
      rating: item.summary.rating?.value,
      posterAssetId,
      backdropAssetId,
      status: 'ready',
      active: true,
    };
  }

  private async storeCollections(
    revisionId: string,
    manifest: EditorialCatalogManifest,
  ): Promise<void> {
    for (const type of ['movie', 'series', 'anime'] as const) {
      for (const [index, collection] of manifest.catalogs[type].entries()) {
        await this.repository.upsertStagingCollection(
          revisionId,
          {
            stableId: `${type}-${collection.id}`,
            scope: 'catalog',
            type,
            title: collection.title,
            position: index + 1,
            active: true,
          },
          collection.mediaRefs.map((mediaRef, itemIndex) => ({
            mediaRef,
            position: itemIndex + 1,
          })),
        );
      }
    }

    await this.repository.upsertStagingCollection(
      revisionId,
      {
        stableId: 'featured',
        scope: 'home',
        type: null,
        title: 'Главное',
        position: 1,
        active: true,
      },
      manifest.featuredMediaRefs.map((mediaRef, index) => ({ mediaRef, position: index + 1 })),
    );
    for (const [index, collection] of [
      ...manifest.homeCollections,
      ...manifest.kidsCollections,
    ].entries()) {
      await this.repository.upsertStagingCollection(
        revisionId,
        {
          stableId: collection.id,
          scope: 'home',
          type: null,
          title: collection.title,
          position: index + 2,
          active: true,
        },
        collection.mediaRefs.map((mediaRef, itemIndex) => ({
          mediaRef,
          position: itemIndex + 1,
        })),
      );
    }
  }

  private collectionCount(manifest: EditorialCatalogManifest): number {
    return (
      manifest.homeCollections.length +
      manifest.kidsCollections.length +
      1 +
      (['movie', 'series', 'anime'] as const).reduce(
        (total, type) => total + manifest.catalogs[type].length,
        0,
      )
    );
  }

  private async runBounded<T, R>(
    values: readonly T[],
    concurrency: number,
    run: (value: T, queuedAt: number) => Promise<R>,
    onCompleted?: (completed: number) => void,
    maxConsecutiveFailures = 1,
  ): Promise<R[]> {
    const results = new Array<R>(values.length);
    const queuedAt = performance.now();
    let nextIndex = 0;
    const failures: unknown[] = [];
    let consecutiveFailures = 0;
    let stopped = false;
    let completed = 0;
    const worker = async () => {
      while (!stopped && nextIndex < values.length) {
        const index = nextIndex++;
        try {
          results[index] = await run(values[index], queuedAt);
          consecutiveFailures = 0;
          completed += 1;
          onCompleted?.(completed);
        } catch (error) {
          failures.push(error);
          consecutiveFailures += 1;
          if (consecutiveFailures >= maxConsecutiveFailures) stopped = true;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()));
    if (failures.length === 1 || (maxConsecutiveFailures === 1 && failures.length > 0)) {
      throw failures[0];
    }
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        failures.map((error) => this.errorMessage(error)).join('\n'),
      );
    }
    return results;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private concurrency(value: number | undefined, fallback: number): number {
    return value === undefined ? fallback : Math.max(1, Math.floor(value));
  }

  private async retry<T>(
    operation: () => Promise<T>,
    delays: readonly number[],
    label: string,
    onRetry?: EditorialCatalogSyncOptions['onRetry'],
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        const retryAfterMs = error instanceof MediaAssetDownloadError ? error.retryAfterMs : 0;
        const delay = delays[attempt];
        const message = `${label}: ${this.errorMessage(error)}`;
        if (delay === undefined || (error instanceof MediaAssetDownloadError && !error.retryable)) {
          throw new Error(message, { cause: error });
        }
        const wait = Math.max(delay, Math.min(retryAfterMs, 120_000));
        onRetry?.(`${message}. Retry ${attempt + 1}/${delays.length} in ${wait / 1_000}s.`);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }
}
