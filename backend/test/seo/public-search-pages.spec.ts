import { NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ExternalArtworkService } from '../../src/media/assets/external-artwork.service';
import type { MediaCatalogService } from '../../src/media/catalog/media-catalog.service';
import type { MediaService } from '../../src/media/media.service';
import type { ReleasesService } from '../../src/media/releases/releases.service';
import type { AppLogger } from '../../src/platform/logging/app-logger';
import { PublicSearchPages } from '../../src/seo/public-search-pages';

describe('public search pages', () => {
  const origin = 'https://yanemedia.online';
  const template =
    '<html><head><title>yaneMedia</title></head><body><div id="root"></div></body></html>';
  const work = {
    mediaRef: 'imdb:tt1234567',
    slug: 'example',
    type: 'movie',
    title: 'Пример & <script>alert(1)</script>',
    year: 2024,
    genres: ['драма'],
    shortDescription: 'Описание & сюжет',
    poster: { url: '/api/v1/media/assets/poster/example.jpg' },
    backdrop: { url: '/api/v1/media/assets/backdrop/example.jpg' },
  };

  const catalog = {
    getCatalog: jest.fn(async () => ({ items: [work] })),
    getPublishedSummary: jest.fn(async (locator: string) => {
      if (locator !== work.slug && locator !== work.mediaRef) throw new NotFoundException();
      return work;
    }),
  };
  const media = { getDetailsByRef: jest.fn() };
  let pages: PublicSearchPages;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(template));
    pages = new PublicSearchPages(
      origin,
      'http://frontend:8081/index.html',
      catalog as unknown as MediaCatalogService,
      media as unknown as MediaService,
      {} as ReleasesService,
      {} as ExternalArtworkService,
      { logUnexpectedError: jest.fn() } as unknown as AppLogger,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  async function request(url: string, userAgent = '') {
    const response = {
      vary: jest.fn().mockReturnThis(),
      status: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      type: jest.fn().mockReturnThis(),
      send: jest.fn(),
      redirect: jest.fn(),
    };
    const next = jest.fn();
    const path = url.split('?')[0];
    await pages.handle(
      { method: 'GET', path, url, headers: { 'user-agent': userAgent } } as Request,
      response as unknown as Response,
      next,
    );
    return { response, next, body: String(response.send.mock.calls[0]?.[0] ?? '') };
  }

  it('serves robots and a canonical, deduplicated XML sitemap from the published catalog', async () => {
    const robots = await request('/robots.txt');
    expect(robots.response.type).toHaveBeenCalledWith('text/plain');
    expect(robots.body).toContain(`Sitemap: ${origin}/sitemap.xml`);
    const sitemap = await request('/sitemap.xml');
    expect(sitemap.response.type).toHaveBeenCalledWith('application/xml');
    expect(sitemap.body).toContain(`<loc>${origin}/movies</loc>`);
    expect(sitemap.body.match(/\/media\/example<\/loc>/g)).toHaveLength(1);
    expect(sitemap.body).not.toContain('/search');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('renders canonical and escaped content in the initial HTML for published cards', async () => {
    const card = await request('/media/example?episode=1');
    expect(card.response.status).toHaveBeenCalledWith(200);
    expect(card.body).toContain(`rel="canonical" href="${origin}/media/example"`);
    expect(card.body).toContain('<h1>Пример &amp; &lt;script&gt;');
    expect(card.body).toContain('Описание &amp; сюжет');
    expect(card.body).not.toContain('<script>alert(1)</script>');
    expect(media.getDetailsByRef).not.toHaveBeenCalled();
  });

  it('preserves the episode when redirecting an external media reference', async () => {
    const alias = await request('/media/imdb%3Att1234567?episode=1');
    expect(alias.response.redirect).toHaveBeenCalledWith(308, `${origin}/media/example?episode=1`);
  });

  it('uses the poster in Telegram shares and preserves the canonical media page', async () => {
    const regular = await request('/media/example');
    expect(regular.body).toContain(`property="og:image" content="${origin}${work.backdrop.url}"`);
    const preview = await request('/media/example', 'TelegramBot (like TwitterBot)');
    expect(preview.response.vary).toHaveBeenCalledWith('User-Agent');
    expect(preview.body).toContain(`property="og:image" content="${origin}${work.poster.url}"`);
    const shared = await request('/media/example?share=telegram');
    expect(shared.body).toContain(`property="og:image" content="${origin}${work.poster.url}"`);
    expect(shared.body).toContain(`rel="canonical" href="${origin}/media/example"`);
  });

  it('keeps site sections crawlable and filtered lists and account pages out of the index', async () => {
    const home = await request('/');
    expect(home.body).toContain('href="/movies"');
    expect(home.body).toContain('"@type":"WebSite"');
    const movies = await request('/movies?utm_source=example');
    expect(movies.body).toContain(`rel="canonical" href="${origin}/movies"`);
    expect(movies.body).toContain('href="/media/example"');
    for (const path of ['/movies?country=JP', '/search?q=example', '/profile']) {
      const page = await request(path);
      expect(page.body).toContain('name="robots" content="noindex, follow"');
      expect(page.body).not.toContain('rel="canonical"');
    }
  });

  it('distinguishes missing pages from temporary metadata failure', async () => {
    const missing = await request('/does-not-exist');
    expect(missing.response.status).toHaveBeenCalledWith(404);
    expect(missing.body).toContain('noindex');
    media.getDetailsByRef.mockResolvedValueOnce({
      details: null,
      meta: { providers: { failed: ['provider'] } },
    });
    const unavailable = await request('/media/temporarily-unavailable');
    expect(unavailable.response.status).toHaveBeenCalledWith(503);
  });

  it('leaves existing API routes to Nest', async () => {
    const api = await request('/api/v1/media/home');
    expect(api.next).toHaveBeenCalled();
    expect(api.response.send).not.toHaveBeenCalled();
  });
});
