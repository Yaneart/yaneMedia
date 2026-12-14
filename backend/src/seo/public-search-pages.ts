import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { ExternalArtworkService } from '../media/assets/external-artwork.service';
import type { MediaCatalogService } from '../media/catalog/media-catalog.service';
import type { MediaSummaryDto } from '../media/dto/media-summary.dto';
import type { MediaRefType } from '../media/media-ref';
import type { MediaService } from '../media/media.service';
import type { ReleasesService } from '../media/releases/releases.service';
import type { AppLogger } from '../platform/logging/app-logger';
import {
  escapeHtml,
  mediaPath,
  renderMediaLinks,
  renderSearchDocument,
  sections,
  type SearchDocument,
  type SearchSection,
} from './search-document';

const catalogTypes = { '/movies': 'movie', '/series': 'series', '/anime': 'anime' } as const;
const catalogFilters = ['q', 'genre', 'country', 'year', 'rating'];
const utilityTitles = new Map([
  ['/search', 'Поиск'],
  ['/favorites', 'Избранное'],
  ['/history', 'История'],
  ['/profile', 'Профиль'],
  ['/admin', 'Админка'],
  ['/login', 'Вход'],
  ['/register', 'Регистрация'],
  ['/verify-email', 'Подтверждение почты'],
  ['/forgot-password', 'Восстановление пароля'],
  ['/reset-password', 'Новый пароль'],
]);

const sitemapLimit = 50_000;
const sectionLinkLimit = 32;

function simplePage(heading: string): SearchDocument {
  return { heading, title: `${heading} — yaneMedia` };
}

export class PublicSearchPages {
  private catalogSnapshot?: { items: MediaSummaryDto[]; expiresAt: number };
  private refreshingCatalog?: Promise<MediaSummaryDto[]>;

  constructor(
    private readonly origin: string,
    private readonly templateUrl: string,
    private readonly catalog: MediaCatalogService,
    private readonly media: MediaService,
    private readonly releases: ReleasesService,
    private readonly artwork: ExternalArtworkService,
    private readonly logger: AppLogger,
  ) {}

  async handle(request: Request, response: Response, next: NextFunction) {
    if (
      (request.method !== 'GET' && request.method !== 'HEAD') ||
      /^\/api(?:\/|$)/i.test(request.path)
    ) {
      next();
      return;
    }

    const path = request.path;
    const queryString = request.url.slice(path.length);
    const params = new URLSearchParams(queryString);
    const normalizedPath = path.replace(/\/+$/, '') || '/';
    let status = 200;
    let page: SearchDocument;

    try {
      if (path === '/robots.txt') {
        response
          .set('Cache-Control', 'public, max-age=300')
          .type('text/plain')
          .send(`User-agent: *\nDisallow:\nSitemap: ${this.origin}/sitemap.xml\n`);
        return;
      }

      if (path === '/sitemap.xml') {
        const items = await this.getCatalog();
        const paths = [
          ...Object.keys(sections),
          ...new Set(items.map(({ slug }) => mediaPath(slug))),
        ].slice(0, sitemapLimit);
        const entries = paths.map(
          (entry) => `<url><loc>${escapeHtml(this.origin + entry)}</loc></url>`,
        );
        response
          .set('Cache-Control', 'public, max-age=300')
          .type('application/xml')
          .send(
            '<?xml version="1.0" encoding="UTF-8"?>\n' +
              '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
              entries.join('\n') +
              '\n</urlset>\n',
          );
        return;
      }

      const section = normalizedPath.toLowerCase();
      if (Object.hasOwn(sections, section)) {
        if (path !== section) {
          response.redirect(308, this.origin + section + queryString);
          return;
        }
        page = await this.sectionPage(section as SearchSection, params);
      } else if (/^\/media\/[^/]+$/i.test(normalizedPath)) {
        const locator = decodeURIComponent(normalizedPath.slice('/media/'.length));
        const telegram =
          params.get('share') === 'telegram' ||
          /TelegramBot/i.test(request.headers['user-agent'] ?? '');
        response.vary('User-Agent');
        const mediaPage = await this.mediaPage(locator, telegram);
        if (mediaPage.canonical !== this.origin + path) {
          response.redirect(308, mediaPage.canonical + queryString);
          return;
        }
        page = mediaPage;
      } else if (utilityTitles.has(section)) {
        page = simplePage(utilityTitles.get(section)!);
      } else if (/^\/u\/[^/]+$/i.test(normalizedPath)) {
        page = simplePage('Публичный профиль');
      } else if (/^\/reviews\/[^/]+$/i.test(normalizedPath)) {
        page = simplePage('Рецензия');
      } else {
        throw new NotFoundException();
      }
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof URIError) {
        status = 404;
        page = simplePage('Страница не найдена');
      } else {
        this.logger.logUnexpectedError('PublicSearchPages');
        status = 503;
        page = simplePage('Страница временно недоступна');
      }
    }

    if (path === '/sitemap.xml') {
      response
        .status(status)
        .set('Cache-Control', 'no-store')
        .type('text/plain')
        .send('Sitemap unavailable');
      return;
    }

    try {
      const template = await fetch(this.templateUrl, { signal: AbortSignal.timeout(2000) });
      if (!template.ok) throw new Error('Frontend HTML unavailable');

      response
        .status(status)
        .set('Cache-Control', page.canonical ? 'public, max-age=60' : 'no-store')
        .type('html')
        .send(renderSearchDocument(await template.text(), this.origin, page));
    } catch {
      this.logger.logUnexpectedError('PublicSearchPages template');
      response
        .status(503)
        .set('Cache-Control', 'no-store')
        .type('text/plain')
        .send('Service unavailable');
    }
  }

  private async sectionPage(path: SearchSection, params: URLSearchParams): Promise<SearchDocument> {
    const { label, title, description } = sections[path];
    const page = { heading: path === '/' ? title : label, title, description };
    const type: MediaRefType | undefined = catalogTypes[path as keyof typeof catalogTypes];

    if (
      (type && catalogFilters.some((filter) => params.has(filter))) ||
      (path === '/schedule' &&
        (params.get('favorites') === '1' || params.get('type') === 'anime')) ||
      (path === '/releases' &&
        (['series', 'anime'].includes(params.get('type') ?? '') ||
          params.get('period') === 'upcoming'))
    ) {
      return page;
    }

    let items: MediaSummaryDto[] = [];
    if (type || path === '/collections/editorial-picks') {
      items = (await this.getCatalog()).filter((item) => !type || item.type === type);
    } else if (path === '/releases' || path === '/schedule') {
      const schedule = path === '/schedule';
      items = (
        await this.releases.getReleases({
          type: schedule ? 'series' : 'movie',
          period: schedule ? 'schedule' : 'recent',
          page: 1,
        })
      ).items;
    }

    return {
      ...page,
      canonical: this.origin + path,
      body: renderMediaLinks(items.slice(0, sectionLinkLimit)),
      ...(path === '/' && {
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: 'yaneMedia',
          url: this.origin + '/',
          inLanguage: 'ru',
        },
      }),
    };
  }

  private async mediaPage(
    locator: string,
    preferPoster: boolean,
  ): Promise<SearchDocument & { canonical: string }> {
    if (!/^[a-z\d][a-z\d_:-]{0,319}$/i.test(locator)) throw new NotFoundException();

    const media = await this.getMedia(locator);
    const heading = media.year ? `${media.title} (${media.year})` : media.title;
    const kind = { movie: 'Фильм', series: 'Сериал', anime: 'Аниме' }[media.type];
    const facts = [
      kind,
      media.originalTitle !== media.title ? media.originalTitle : undefined,
      ...media.genres,
    ]
      .filter(Boolean)
      .join(' · ');
    const synopsis = media.description ?? media.shortDescription;
    const description =
      synopsis?.replace(/\s+/g, ' ').trim() ||
      `${heading}. ${facts}. Карточка в медиатеке yaneMedia.`;
    const snippet =
      description.length > 180
        ? description.slice(0, 177).replace(/\s+\S*$/, '') + '…'
        : description;
    const posterPath = media.poster?.url;
    const artworkPath =
      preferPoster && posterPath?.startsWith('/api/')
        ? posterPath
        : (media.backdrop?.url ?? posterPath);

    return {
      heading,
      title: `${heading} — ${kind.toLowerCase()} | yaneMedia`,
      canonical: this.origin + mediaPath(media.slug),
      description,
      snippet,
      image: artworkPath?.startsWith('/api/') ? this.origin + artworkPath : undefined,
      body: `<p>${escapeHtml(facts)}</p>`,
    };
  }

  private async getMedia(locator: string): Promise<MediaSummaryDto & { description?: string }> {
    try {
      return await this.catalog.getPublishedSummary(locator);
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    }

    try {
      const { details, meta } = await this.media.getDetailsByRef(locator);
      if (details) return this.artwork.details(details);
      if (meta.providers.failed.length || meta.stale)
        throw new Error('Metadata temporarily unavailable');
      throw new NotFoundException();
    } catch (error) {
      if (error instanceof BadRequestException) throw new NotFoundException();
      throw error;
    }
  }

  private getCatalog() {
    if (this.catalogSnapshot && this.catalogSnapshot.expiresAt > Date.now()) {
      return Promise.resolve(this.catalogSnapshot.items);
    }

    this.refreshingCatalog ??= Promise.all(
      Object.values(catalogTypes).map((type) => this.catalog.getCatalog(type)),
    )
      .then((catalogs) => {
        const items = catalogs.flatMap((catalog) => catalog.items);
        this.catalogSnapshot = { items, expiresAt: Date.now() + 5 * 60_000 };
        return items;
      })
      .finally(() => {
        this.refreshingCatalog = undefined;
      });

    return this.refreshingCatalog;
  }
}
