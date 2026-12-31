import { NestFactory } from '@nestjs/core';
import { ValidationPipe, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import { ApiResponseInterceptor } from './platform/http/api-response/api-response.interceptor';
import { ApiExceptionFilter } from './platform/http/api-error/api-exception/api-exception.filter';
import type { Express, NextFunction, Response, Request } from 'express';
import type { Server } from 'node:http';
import { AppLogger } from './platform/logging/app-logger';
import {
  DiscoveryResponseMetricsInterceptor,
  discoveryPerformanceMiddleware,
} from './platform/http/discovery-performance/discovery-performance';
import { socialPerformanceMiddleware } from './platform/http/social-performance/social-performance';
import { ReleasesService } from './media/releases/releases.service';
import { MediaCatalogService } from './media/catalog/media-catalog.service';
import { MediaService } from './media/media.service';
import { ExternalArtworkService } from './media/assets/external-artwork.service';
import { PublicSearchPages } from './seo/public-search-pages';

export async function bootstrap(applicationModule: Type) {
  const app = await NestFactory.create(applicationModule);
  const configService = app.get(ConfigService);
  const expressApplication = app.getHttpAdapter().getInstance() as Express;

  expressApplication.disable('etag');

  app.setGlobalPrefix('api/v1');

  const searchTemplateUrl = configService.get<string>('SEO_TEMPLATE_URL');
  if (searchTemplateUrl) {
    const searchPages = new PublicSearchPages(
      configService.getOrThrow<string>('FRONTEND_ORIGIN'),
      searchTemplateUrl,
      app.get(MediaCatalogService),
      app.get(MediaService),
      app.get(ReleasesService),
      app.get(ExternalArtworkService),
      app.get(AppLogger),
    );
    app.use(searchPages.handle.bind(searchPages));
  }

  app.use(discoveryPerformanceMiddleware(app.get(AppLogger)));
  app.use(socialPerformanceMiddleware(app.get(AppLogger)));

  app.use(
    [
      '/api/v1/auth',
      '/api/v1/admin/playback-ads',
      '/api/v1/playback/ads/events',
      '/api/v1/friends',
      '/api/v1/push-notifications',
      '/api/v1/release-notifications',
      '/api/v1/rooms',
      '/api/v1/favorites',
      '/api/v1/history',
      '/api/v1/continue-watching',
      '/api/v1/profile',
      '/api/v1/profiles',
    ],
    (_request: Request, response: Response, next: NextFunction) => {
      response.setHeader('Cache-Control', 'no-store');
      next();
    },
  );

  app.use(cookieParser());

  app.enableCors({
    origin: configService.getOrThrow<string>('FRONTEND_ORIGIN'),
    credentials: true,
    exposedHeaders: ['Retry-After', 'ETag', 'Content-Location'],
  });

  app.useGlobalFilters(app.get(ApiExceptionFilter));
  app.useGlobalInterceptors(
    new ApiResponseInterceptor(),
    new DiscoveryResponseMetricsInterceptor(),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
    }),
  );

  app.enableShutdownHooks();

  const port = configService.getOrThrow<number>('PORT');

  const server = (await app.listen(port)) as Server;
  // Bound incomplete headers/uploads, including multipart requests before controller code runs.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  app.get(ReleasesService).startWarmup();
}
