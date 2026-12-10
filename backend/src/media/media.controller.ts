import { MediaAvailabilityQueryDto } from './dto/media-availability-query.dto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  type MessageEvent,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  Sse,
} from '@nestjs/common';
import type { Response } from 'express';
import { defer, finalize, from, map, type Observable, switchMap, throwError } from 'rxjs';
import { MediaService } from './media.service';
import { MediaSearchQueryDto } from './dto/media-search-query.dto';
import { MediaAvailabilityDto } from './dto/media-availability.dto';
import type { MediaDetailsResponseDto } from './dto/media-details-response.dto';
import type { MediaSummaryDto } from './dto/media-summary.dto';
import { MediaCatalogService } from './catalog/media-catalog.service';
import { MediaCatalogQueryDto } from './catalog/dto/media-catalog-query.dto';
import type { MediaCatalogResponseDto } from './catalog/dto/media-catalog-response.dto';
import { MediaCollectionQueryDto } from './catalog/dto/media-collection-query.dto';
import type { MediaCollectionResponseDto } from './catalog/dto/media-collection-response.dto';
import type {
  HomeCollectionsPageDto,
  HomeFeaturedDto,
  HomeFeedDto,
} from './home/dto/home-feed.dto';
import { HomeFeedService } from './home/home-feed.service';
import { ExternalArtworkService } from './assets/external-artwork.service';
import { MediaSummaryResolutionRequestDto } from './summary-resolution/dto/media-summary-resolution-request.dto';
import type { MediaSummaryResolutionResponseDto } from './summary-resolution/dto/media-summary-resolution-response.dto';
import { NoStore, PublicMetadataCache } from '../platform/http/cache-policy';
import { KidsService, type KidsFeedDto } from './kids/kids.service';

@Controller('media')
export class MediaController {
  constructor(
    private readonly mediaService: MediaService,
    private readonly mediaCatalogService: MediaCatalogService,
    private readonly homeFeedService: HomeFeedService,
    @Optional() private readonly artwork?: ExternalArtworkService,
    @Optional() private readonly kids?: KidsService,
  ) {}

  @Get('kids')
  @PublicMetadataCache({ server: true })
  getKids(): Promise<KidsFeedDto> {
    if (!this.kids) throw new ServiceUnavailableException('Kids feed is unavailable');
    return this.kids.getCollections();
  }

  @Get('kids/search')
  @NoStore()
  async searchKids(@Query('query') value: unknown): Promise<MediaSummaryDto[]> {
    const title = typeof value === 'string' ? value.trim() : '';
    if (title.length < 2 || title.length > 100) {
      throw new BadRequestException('Search title must have 2 to 100 characters');
    }
    if (!this.kids) throw new ServiceUnavailableException('Kids search is unavailable');
    const items = await this.kids.search(title);
    const artwork = this.artwork;
    return artwork ? items.map((item) => artwork.summary(item)) : items;
  }

  @Get('kids/details/:mediaRef')
  @NoStore()
  async getKidsDetails(@Param('mediaRef') mediaRef: string): Promise<MediaDetailsResponseDto> {
    if (!this.kids) throw new ServiceUnavailableException('Kids catalog is unavailable');
    await this.kids.assertAvailable(mediaRef);
    return this.getDetails(mediaRef);
  }

  @Get('search')
  @NoStore()
  search(@Query() query: MediaSearchQueryDto): Promise<MediaSummaryDto[]> {
    if (
      !query.query &&
      !query.genre &&
      !query.country &&
      query.year === undefined &&
      query.minimumRating === undefined
    ) {
      throw new BadRequestException('Search requires a title or catalog filter');
    }

    if (query.country && !query.type) {
      throw new BadRequestException('Country search requires a media type');
    }

    const items = this.mediaService.searchMedia({
      title: query.query,
      type: query.type,
      genre: query.genre,
      ...(query.country ? { country: query.country } : {}),
      year: query.year,
      minimumRating: query.minimumRating,
      offset: query.offset,
      limit: query.limit,
    });
    const artwork = this.artwork;
    return artwork ? items.then((results) => results.map((item) => artwork.summary(item))) : items;
  }

  @Get('home')
  @PublicMetadataCache({ server: true })
  getHome(): Promise<HomeFeedDto> {
    return this.homeFeedService.getHomeFeed();
  }

  @Get('home/featured')
  @PublicMetadataCache({ server: true })
  getHomeFeatured(): Promise<HomeFeaturedDto> {
    return this.homeFeedService.getFeatured();
  }

  @Get('home/collections')
  @PublicMetadataCache({ server: true })
  getHomeCollections(@Query() query: MediaCollectionQueryDto): Promise<HomeCollectionsPageDto> {
    return this.homeFeedService.getCollections(query.offset, query.limit);
  }

  @Get('catalog')
  @PublicMetadataCache({ server: true })
  getCatalog(@Query() query: MediaCatalogQueryDto): Promise<MediaCatalogResponseDto> {
    return query.offset === undefined || query.limit === undefined
      ? this.mediaCatalogService.getCatalog(query.type)
      : this.mediaCatalogService.getCatalog(query.type, query.offset, query.limit);
  }

  @Get('catalog/:mediaRef')
  @PublicMetadataCache({ server: true })
  getCatalogSummary(@Param('mediaRef') mediaRef: string): Promise<MediaSummaryDto> {
    return this.mediaCatalogService.getPublishedSummary(mediaRef);
  }

  @Get('collections/editorial-picks')
  @PublicMetadataCache({ server: true })
  getEditorialPicks(@Query() query: MediaCollectionQueryDto): Promise<MediaCollectionResponseDto> {
    return this.mediaCatalogService.getCollection('editorial-picks', query.offset, query.limit);
  }

  @Get(':mediaRef')
  @NoStore()
  async getDetails(@Param('mediaRef') mediaRef: string): Promise<MediaDetailsResponseDto> {
    const { details, meta, animeSeasonChain } = await this.mediaService.getDetailsByRef(mediaRef);

    if (!details) {
      throw new NotFoundException('Media not found');
    }

    return {
      details: this.artwork?.details(details) ?? details,
      ...(animeSeasonChain ? { animeSeasonChain } : {}),
      degraded:
        meta.providers.failed.length > 0 || (meta.warnings?.length ?? 0) > 0 || meta.stale === true,
    };
  }

  @Post('summaries/resolve')
  @NoStore()
  async resolveMediaSummaries(
    @Body() body: MediaSummaryResolutionRequestDto,
  ): Promise<MediaSummaryResolutionResponseDto> {
    const result = await this.mediaCatalogService.resolveMediaRefs(body.mediaRefs);
    const artwork = this.artwork;
    if (!artwork) return result;
    return {
      ...result,
      items: result.items.map((item) => artwork.summary(item)),
      matches: result.matches.map((match) => ({ ...match, item: artwork.summary(match.item) })),
    };
  }

  @Get(':mediaRef/recommendations')
  @PublicMetadataCache({ server: true })
  async getRecommendations(@Param('mediaRef') mediaRef: string): Promise<MediaSummaryDto[]> {
    const items = await this.mediaService.getRecommendationsByRef(mediaRef);
    const artwork = this.artwork;
    return artwork ? items.map((item) => artwork.summary(item)) : items;
  }

  @Get(':mediaRef/availability')
  @NoStore()
  async getAvailability(
    @Param('mediaRef') mediaRef: string,
    @Query() query: MediaAvailabilityQueryDto,
    @Headers('user-agent') playbackUserAgent?: string,
  ): Promise<MediaAvailabilityDto> {
    if (query.seasonNumber !== undefined && query.episodeNumber === undefined) {
      throw new BadRequestException('episodeNumber is required when seasonNumber is provided');
    }

    const availability = await this.mediaService.getAvailabilityByRef(
      mediaRef,
      playbackUserAgent,
      query,
    );

    if (!availability) {
      throw new NotFoundException('Media not found');
    }

    return availability;
  }

  @Sse(':mediaRef/availability/stream')
  @NoStore()
  streamAvailability(
    @Param('mediaRef') mediaRef: string,
    @Query() query: MediaAvailabilityQueryDto,
    @Headers('user-agent') playbackUserAgent: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Observable<MessageEvent> {
    if (query.seasonNumber !== undefined && query.episodeNumber === undefined) {
      throw new BadRequestException('episodeNumber is required when seasonNumber is provided');
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    response.once('close', abort);

    return defer(() =>
      from(
        this.mediaService.getAvailabilityProgressivelyByRef(
          mediaRef,
          playbackUserAgent,
          query,
          controller.signal,
        ),
      ),
    ).pipe(
      switchMap((snapshots) =>
        snapshots ? from(snapshots) : throwError(() => new NotFoundException('Media not found')),
      ),
      map((snapshot) => ({ data: snapshot })),
      finalize(() => {
        response.off('close', abort);
        controller.abort();
      }),
    );
  }
}
