import { BadGatewayException, type INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import { ExternalArtworkController } from '../../../src/media/assets/external-artwork.controller';
import { ExternalArtworkService } from '../../../src/media/assets/external-artwork.service';
import type { MediaEgress } from '../../../src/media/media-egress';
import { ApiExceptionFilter } from '../../../src/platform/http/api-error/api-exception/api-exception.filter';
import type { AppLogger } from '../../../src/platform/logging/app-logger';

const poster = 'https://image.tmdb.org/t/p/w500/poster.jpg';
const signal = new AbortController().signal;

function fixture(enabled = true) {
  const fetch = jest.fn<Promise<Response>, Parameters<MediaEgress['fetch']>>();
  return {
    artwork: new ExternalArtworkService({ enabled, fetch } as unknown as MediaEgress),
    fetch,
  };
}

describe('artwork HTTP errors', () => {
  const { artwork, fetch: fetchImage } = fixture();
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ExternalArtworkController],
      providers: [{ provide: ExternalArtworkService, useValue: artwork }],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalFilters(
      new ApiExceptionFilter({ logUnexpectedError: jest.fn() } as unknown as AppLogger),
    );
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/media/artwork`;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('omits the path and query from the default Nest 404', async () => {
    const response = await fetch(`${url}/private-path?url=private-query`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'Not Found' },
    });
  });

  it('reports an unavailable image provider as a public 502', async () => {
    fetchImage.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const response = await fetch(`${url}/external?url=${encodeURIComponent(poster)}`);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'External artwork unavailable' },
    });
  });
});

it('rewrites allowed external artwork and preserves local artwork', () => {
  const { artwork } = fixture();
  const url = new URL(artwork.publicUrl(poster), 'https://example.test');
  expect(url.pathname).toBe('/api/v1/media/artwork/external');
  expect(url.searchParams.get('url')).toBe(poster);
  expect(artwork.publicUrl('/api/v1/media/assets/poster/local.webp')).toBe(
    '/api/v1/media/assets/poster/local.webp',
  );
  expect(fixture(false).artwork.publicUrl(poster)).toBe(poster);
});

it('streams an allowed image after validating a redirect', async () => {
  const { artwork, fetch } = fixture();
  const redirected = 'https://shikimori.io/uploads/poster/animes/20/poster.webp';
  fetch.mockResolvedValueOnce(Response.redirect(redirected));
  fetch.mockResolvedValueOnce(
    new Response(new Uint8Array([7, 20]), { headers: { 'content-type': 'image/webp' } }),
  );

  const { body, contentType } = await artwork.open(poster, signal);
  expect(contentType).toBe('image/webp');
  expect(await new Response(body).bytes()).toEqual(new Uint8Array([7, 20]));
  expect(fetch).toHaveBeenLastCalledWith(new URL(redirected), { signal, redirect: 'manual' });
});

it('rejects unapproved requests and redirects before making the next request', async () => {
  const { artwork, fetch } = fixture();
  await expect(artwork.open('https://shikimori.io/api/graphql', signal)).rejects.toBeInstanceOf(
    NotFoundException,
  );
  await expect(artwork.open('http://127.0.0.1/private', signal)).rejects.toBeInstanceOf(
    NotFoundException,
  );
  expect(fetch).not.toHaveBeenCalled();

  fetch.mockResolvedValueOnce(Response.redirect('https://example.test/poster.jpg'));
  await expect(artwork.open(poster, signal)).rejects.toBeInstanceOf(BadGatewayException);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects non-image responses from approved hosts', async () => {
  const { artwork, fetch } = fixture();
  fetch.mockResolvedValueOnce(
    new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
  );
  await expect(artwork.open(poster, signal)).rejects.toBeInstanceOf(BadGatewayException);
});

it('coalesces poster conversion, caches its WebP and keeps the original aspect ratio', async () => {
  const { artwork, fetch } = fixture();
  const png = await sharp({
    create: { width: 700, height: 1050, channels: 3, background: '#336699' },
  })
    .png()
    .toBuffer();
  fetch.mockImplementation(
    async () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } }),
  );
  const source = 'https://shikimori.io/uploads/poster/animes/20/poster.png';
  const [first, second] = await Promise.all([
    artwork.getPoster(source, '192'),
    artwork.getPoster(source, '192'),
  ]);
  expect(first).toBe(second);
  expect(await artwork.getPoster(source, '192')).toBe(first);
  expect(await sharp(first).metadata()).toMatchObject({ width: 192, height: 288, format: 'webp' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('validates poster widths and sources and permits retries after conversion failures', async () => {
  const { artwork, fetch } = fixture();
  await expect(artwork.getPoster(poster, '999')).rejects.toBeInstanceOf(NotFoundException);
  await expect(artwork.getPoster('https://example.test/poster.jpg', '192')).rejects.toBeInstanceOf(
    NotFoundException,
  );
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockImplementation(
    async () => new Response('broken', { headers: { 'content-type': 'image/jpeg' } }),
  );
  await expect(artwork.getPoster(poster, '96')).rejects.toBeInstanceOf(BadGatewayException);
  await expect(artwork.getPoster(poster, '96')).rejects.toBeInstanceOf(BadGatewayException);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('resizes 4K backdrops for the player using only allowed widths and artwork hosts', async () => {
  const { artwork, fetch } = fixture();
  const source = 'https://images.metahub.space/background/original/example.jpg';
  await expect(artwork.getBackdrop(source, '512')).rejects.toBeInstanceOf(NotFoundException);
  await expect(artwork.getBackdrop('https://example.test/bg.jpg', '1280')).rejects.toBeInstanceOf(
    NotFoundException,
  );
  expect(fetch).not.toHaveBeenCalled();

  const jpeg = await sharp({
    create: { width: 3840, height: 2160, channels: 3, background: '#336699' },
  })
    .jpeg()
    .toBuffer();
  fetch.mockResolvedValueOnce(
    new Response(new Uint8Array(jpeg), { headers: { 'content-type': 'image/jpeg' } }),
  );
  const backdrop = await artwork.getBackdrop(source, '1280');
  expect(await sharp(backdrop).metadata()).toMatchObject({
    width: 1280,
    height: 720,
    format: 'webp',
  });
  expect(await artwork.getBackdrop(source, '1280')).toBe(backdrop);
  expect(fetch).toHaveBeenCalledTimes(1);
});
