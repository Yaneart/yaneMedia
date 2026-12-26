import { join } from 'node:path';
import { ArtworkDiskCache } from './assets/artwork-disk-cache';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from '../database/database.module';
import { MediaCatalogService } from './catalog/media-catalog.service';
import { EditorialCatalogRepository } from './catalog/editorial-catalog.repository';
import { EditorialCatalogSyncService } from './catalog/editorial-catalog-sync.service';
import { HomeFeedService } from './home/home-feed.service';
import { MediaController } from './media.controller';
import { MEDIA_ENGINE, MediaService } from './media.service';
import { AppLogger } from '../platform/logging/app-logger';
import { AppConfigModule } from '../config/config.module';
import { MediaAssetDownloader } from './assets/media-asset-downloader';
import { MediaAssetStore } from './assets/media-asset-store';
import { MediaAssetsController } from './assets/media-assets.controller';
import { ExternalArtworkController } from './assets/external-artwork.controller';
import { ExternalArtworkService } from './assets/external-artwork.service';
import { MediaAssetCleanupService } from './assets/media-asset-cleanup.service';
import { MediaRegistryService } from './registry/media-registry.service';
import { createMediaEngine } from './media-engine.config';
import { CountrySearchService } from './country-search.service';
import { MediaRecommendationsService } from './media-recommendations.service';
import { MediaEgress } from './media-egress';
import { ReleasesService } from './releases/releases.service';
import { ReleasesController } from './releases/releases.controller';
import { KidsService } from './kids/kids.service';

@Module({
  imports: [AppConfigModule, DatabaseModule],
  controllers: [
    ReleasesController,
    MediaController,
    MediaAssetsController,
    ExternalArtworkController,
  ],
  providers: [
    {
      provide: MEDIA_ENGINE,
      inject: [ConfigService, MediaEgress],
      useFactory: (config: ConfigService, egress: MediaEgress) =>
        createMediaEngine(
          {
            TMDB_API_KEY: config.get<string>('TMDB_API_KEY'),
            MEDIA_ENGINE_SHIKIMORI_USER_AGENT: config.get<string>(
              'MEDIA_ENGINE_SHIKIMORI_USER_AGENT',
            ),
            KODIK_API_KEY: config.get<string>('KODIK_API_KEY'),
            VEOVEO_API_KEY: config.get<string>('VEOVEO_API_KEY'),
            FILMIX_API_KEY: config.get<string>('FILMIX_API_KEY'),
            FILMIX_API_BASE_URL: config.get<string>('FILMIX_API_BASE_URL'),
            COLLAPS_API_KEY: config.get<string>('COLLAPS_API_KEY'),
            ALOHA_API_KEY: config.get<string>('ALOHA_API_KEY'),
            MIRAGE_API_KEY: config.get<string>('MIRAGE_API_KEY'),
          },
          egress,
          { freshDetails: process.env.YANEMEDIA_CATALOG_SYNC === '1' },
        ),
    },
    MediaService,
    CountrySearchService,
    MediaRecommendationsService,
    MediaEgress,
    {
      provide: ArtworkDiskCache,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new ArtworkDiskCache(join(config.getOrThrow<string>('MEDIA_ASSETS_ROOT'), 'external')),
    },
    ExternalArtworkService,
    ReleasesService,
    KidsService,
    MediaRegistryService,
    MediaCatalogService,
    EditorialCatalogRepository,
    EditorialCatalogSyncService,
    MediaAssetDownloader,
    MediaAssetStore,
    MediaAssetCleanupService,
    HomeFeedService,
    AppLogger,
  ],
  exports: [
    MediaService,
    ReleasesService,
    MediaRegistryService,
    MediaCatalogService,
    EditorialCatalogRepository,
    EditorialCatalogSyncService,
    MediaAssetDownloader,
    MediaAssetStore,
    MediaAssetCleanupService,
    ExternalArtworkService,
  ],
})
export class MediaModule {}
