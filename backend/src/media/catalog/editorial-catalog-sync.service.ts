import { Injectable } from '@nestjs/common';
import type { MediaSummaryDto } from '../dto/media-summary.dto';
import type { MediaExternalIds, MediaRefType } from '../media-ref';
import { MediaService } from '../media.service';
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
const DEFAULT_METADATA_RETRY_DELAYS_MS = [1_000, 10_000, 30_000] as const;
const DEFAULT_ASSET_RETRY_DELAYS_MS = [250, 1_000] as const;
const MIN_BACKDROP_WIDTH = 1_280;
const MIN_BACKDROP_ASPECT_RATIO = 4 / 3;

export interface EditorialCatalogSyncOptions {
  concurrency?: number;
  /** @deprecated Prefer the phase-specific retry options. */
  retryDelaysMs?: readonly number[];
  metadataRetryDelaysMs?: readonly number[];
  assetRetryDelaysMs?: readonly number[];
  dryRun?: boolean;
  onProgress?: (progress: EditorialCatalogSyncProgress) => void;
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

    if (existingRevision?.status === 'published') {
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

    const revisionId =
      existingRevision?.id ?? (await this.repository.createStagingRevision(source));
    const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY));
    const metadataRetryDelaysMs =
      options.metadataRetryDelaysMs ?? options.retryDelaysMs ?? DEFAULT_METADATA_RETRY_DELAYS_MS;
    const assetRetryDelaysMs =
      options.assetRetryDelaysMs ?? options.retryDelaysMs ?? DEFAULT_ASSET_RETRY_DELAYS_MS;
    options.onProgress?.({ phase: 'metadata', completed: 0, total: items.length });
    const resolvedItems = await this.runBounded(
      items,
      concurrency,
      (item, queuedAt) => this.resolveMetadata(item, queuedAt, metadataRetryDelaysMs),
      (completed) => options.onProgress?.({ phase: 'metadata', completed, total: items.length }),
    );
    const assetRequests = this.toAssetRequests(resolvedItems);
    const existingAssets = await this.findUsableAssets(assetRequests);
    options.onProgress?.({ phase: 'assets', completed: 0, total: assetRequests.length });
    const resolvedAssets = await this.runBounded(
      assetRequests,
      concurrency,
      async ({ kind, url }) => {
        const existing = existingAssets.get(`${kind}:${url}`);
        if (existing) return { asset: existing, reused: true };

        try {
          const asset = await this.retry(
            () => this.assetStore.import(kind, url),
            assetRetryDelaysMs,
          );
          return { asset, reused: false };
        } catch (error) {
          throw new Error(`Failed to download ${kind} from ${url}: ${this.errorMessage(error)}`, {
            cause: error,
          });
        }
      },
      (completed) =>
        options.onProgress?.({ phase: 'assets', completed, total: assetRequests.length }),
    );
    for (const { asset } of resolvedAssets) this.assertAssetQuality(asset);
    const assetsByRequest = new Map(
      assetRequests.map((request, index) => [
        `${request.kind}:${request.url}`,
        resolvedAssets[index].asset,
      ]),
    );
    const uniqueAssets = [
      ...new Map(resolvedAssets.map(({ asset }) => [asset.checksum, asset])).values(),
    ];
    const storedAssets = await this.repository.upsertAssets(uniqueAssets);
    const assetIdByChecksum = new Map(
      storedAssets.map(({ checksum, id }) => [checksum, id] as const),
    );

    options.onProgress?.({ phase: 'publish', completed: 0, total: 1 });
    await this.repository.upsertStagingItems(
      revisionId,
      resolvedItems.map((item) => this.toStagingItem(item, assetsByRequest, assetIdByChecksum)),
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
  ): Promise<ResolvedItem> {
    const pending = this.pendingMetadata.get(item.mediaRef);
    if (pending) return pending;

    const resolution = this.retry(async () => {
      const { summary } = await this.mediaService.getSummaryByRef(
        item.mediaRef,
        performance.now() - queuedAt,
        item.externalIds,
      );
      if (!summary) throw new Error(`No metadata found for ${item.mediaRef}`);
      if (summary.type !== item.type) {
        throw new Error(`Metadata identity mismatch for ${item.mediaRef}`);
      }
      if (!summary.title.trim() || summary.title.length > 300) {
        throw new Error(`Invalid title for ${item.mediaRef}`);
      }
      if (!summary.poster) throw new Error(`Poster is required for ${item.mediaRef}`);
      if (!summary.backdrop) throw new Error(`Backdrop is required for ${item.mediaRef}`);
      this.assertArtworkSource(item, summary.poster.url);
      this.assertArtworkSource(item, summary.backdrop.url);
      return { ...item, summary };
    }, retryDelaysMs)
      .catch((error: unknown) => {
        throw new Error(
          `Failed to resolve metadata for ${item.mediaRef}: ${this.errorMessage(error)}`,
          { cause: error },
        );
      })
      .finally(() => {
        if (this.pendingMetadata.get(item.mediaRef) === resolution) {
          this.pendingMetadata.delete(item.mediaRef);
        }
      });

    this.pendingMetadata.set(item.mediaRef, resolution);
    return resolution;
  }

  private assertArtworkSource(item: ManifestItem, sourceUrl: string): void {
    const expectedHost = item.type === 'anime' ? 'shikimori.io' : 'image.tmdb.org';
    let host: string;
    try {
      host = new URL(sourceUrl).hostname;
    } catch {
      throw new Error(`Invalid artwork URL for ${item.mediaRef}`);
    }
    if (host !== expectedHost) {
      throw new Error(`Unexpected artwork source for ${item.mediaRef}: ${host}`);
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

    if (
      asset.kind === 'backdrop' &&
      (asset.width < MIN_BACKDROP_WIDTH || asset.width / asset.height < MIN_BACKDROP_ASPECT_RATIO)
    ) {
      throw new Error(`Backdrop does not meet quality requirements: ${asset.sourceUrl}`);
    }
  }

  private async findUsableAssets(requests: readonly { kind: MediaAssetKind; url: string }[]) {
    const rows = await this.repository.findAssetsBySourceUrls(requests.map(({ url }) => url));
    const usable = new Map<string, StoredMediaAsset>();

    await Promise.all(
      rows.map(async (asset) => {
        if (
          this.matchesAssetProfile(asset) &&
          (await this.assetStore.getPublicAsset(asset.kind, asset.objectKey))
        ) {
          usable.set(`${asset.kind}:${asset.sourceUrl}`, asset);
        }
      }),
    );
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
    assetsByRequest: ReadonlyMap<string, StoredMediaAsset>,
    assetIdByChecksum: ReadonlyMap<string, string>,
  ): StagingCatalogItem {
    const poster = assetsByRequest.get(`poster:${item.summary.poster!.url}`);
    const backdrop = item.summary.backdrop
      ? assetsByRequest.get(`backdrop:${item.summary.backdrop.url}`)
      : undefined;
    const posterAssetId = poster && assetIdByChecksum.get(poster.checksum);
    const backdropAssetId = backdrop && assetIdByChecksum.get(backdrop.checksum);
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
  ): Promise<R[]> {
    const results = new Array<R>(values.length);
    const queuedAt = performance.now();
    let nextIndex = 0;
    let failed = false;
    let failure: unknown;
    let completed = 0;
    const worker = async () => {
      while (!failed && nextIndex < values.length) {
        const index = nextIndex++;
        try {
          results[index] = await run(values[index], queuedAt);
          completed += 1;
          onCompleted?.(completed);
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()));
    if (failed) throw failure;
    return results;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private async retry<T>(operation: () => Promise<T>, delays: readonly number[]): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        const delay = delays[attempt];
        if (delay === undefined) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
}
