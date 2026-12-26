import {
  BadGatewayException,
  Injectable,
  Optional,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppLogger } from '../../platform/logging/app-logger';
import { ArtworkDiskCache, type Original } from './artwork-disk-cache';
import sharp from 'sharp';
import { MediaEgress, redirectLocation } from '../media-egress';
import type { MediaDetailsDto } from '../dto/media-details.dto';
import type { MediaArtworkDto, MediaSummaryDto } from '../dto/media-summary.dto';
import { PLAYER_BACKDROP_WIDTHS, type MediaAssetKind } from './media-asset-store';

const SHIKIMORI_ARTWORK =
  /^\/(uploads\/(poster|person|character)\/|system\/(animes|mangas|people|characters|screenshots)\/)/;
const ARTWORK_PATHS = new Map<string, RegExp>([
  ['image.tmdb.org', /^\/t\/p\//],
  ['media.themoviedb.org', /^\/t\/p\//],
  ['shikimori.io', SHIKIMORI_ARTWORK],
  ['shikimori.one', SHIKIMORI_ARTWORK],
  ['s4.anilist.co', /^\/file\/anilistcdn\//],
  ['cdn.anilist.co', /^\/file\/anilistcdn\//],
  ['images.metahub.space', /^\/(poster|background|logo)\//],
  ['static.tvmaze.com', /^\/uploads\/images\//],
  ['m.media-amazon.com', /^\/images\/M\//],
]);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);
export const EXTERNAL_ARTWORK_MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const VARIANTS = {
  poster: { widths: [96, 192, 384, 512], maxPixels: 8_000_000, maxBytes: 256 * 1024 },
  backdrop: { widths: PLAYER_BACKDROP_WIDTHS, maxPixels: 10_000_000, maxBytes: 768 * 1024 },
} satisfies Record<
  MediaAssetKind,
  { widths: readonly number[]; maxPixels: number; maxBytes: number }
>;
const MAX_DOWNLOADS = 6;
const MAX_PENDING = MAX_DOWNLOADS + 48;
const MAX_CACHED_ORIGINALS = 256;
const ORIGINAL_CACHE_BYTES = 64 * 1024 * 1024;
const ARTWORK_HAPP_TIMEOUT_MS = 3_000;
type Download = { request: Promise<Original>; cancel: AbortController; users: number };

const VARIANT_CACHE_SIZE = 64;
const VARIANT_CACHE_MS = 60 * 60_000;
const VARIANT_MAX_PENDING = 4;

export function artworkUrl(value: string): URL | undefined {
  if (value.length > 2_048) return;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      ARTWORK_PATHS.get(url.hostname)?.test(url.pathname)
    ) {
      return url;
    }
  } catch {
    return;
  }
}

@Injectable()
export class ExternalArtworkService {
  private readonly variants = new Map<string, { bytes: Buffer; expiresAt: number }>();
  private readonly pendingVariants = new Map<string, Promise<Buffer>>();

  private originalBytes = 0;
  private readonly originals = new Map<string, Original & { expiresAt: number }>();
  private readonly retryAt = new Map<string, number>();
  private readonly downloads = new Map<string, Download>();
  private readonly waiting = new Set<() => void>();
  private active = 0;

  constructor(
    private readonly egress: MediaEgress,
    @Optional() private readonly logger?: AppLogger,
    @Optional() private readonly disk?: ArtworkDiskCache,
  ) {}

  publicUrl(source: string): string {
    const url = this.egress.enabled && artworkUrl(source);
    return url
      ? `/api/v1/media/artwork/external?${new URLSearchParams({ url: url.href })}`
      : source;
  }

  summary<T extends MediaSummaryDto>(item: T): T {
    if (!this.egress.enabled) return item;
    return { ...item, poster: this.image(item.poster), backdrop: this.image(item.backdrop) };
  }

  details(item: MediaDetailsDto): MediaDetailsDto {
    if (!this.egress.enabled) return item;
    const result = this.summary(item);
    result.persons = result.persons.map((person) => ({
      ...person,
      photo: this.image(person.photo),
    }));
    const episodes = <T extends { still?: MediaArtworkDto }>(items: T[]) =>
      items.map((episode) => ({ ...episode, still: this.image(episode.still) }));
    if (result.type === 'series') {
      result.seasons = result.seasons.map((season) => ({
        ...season,
        poster: this.image(season.poster),
        episodes: episodes(season.episodes),
      }));
    } else if (result.type === 'anime') {
      result.episodes = episodes(result.episodes);
    }
    return result;
  }

  private image(image?: MediaArtworkDto): MediaArtworkDto | undefined {
    return image && { ...image, url: this.publicUrl(image.url) };
  }

  getPoster(source: string, size: unknown): Promise<Buffer> {
    return this.getVariant('poster', source, size);
  }

  getBackdrop(source: string, size: unknown): Promise<Buffer> {
    return this.getVariant('backdrop', source, size);
  }

  private async getVariant(kind: MediaAssetKind, source: string, size: unknown): Promise<Buffer> {
    const url = this.egress.enabled && artworkUrl(source);
    const dimensions = VARIANTS[kind];
    const width = dimensions.widths.find((candidate) => String(candidate) === size);
    if (!url || width === undefined) throw new NotFoundException(`External ${kind} not found`);

    const key = `${kind}:${width}:${url.href}`;
    const cached = this.variants.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      await this.disk?.touch(url.href);
      return cached.bytes;
    }
    const pending = this.pendingVariants.get(key);
    if (pending) return pending;
    if (this.pendingVariants.size >= VARIANT_MAX_PENDING) {
      throw new ServiceUnavailableException(`External ${kind} conversion is busy`);
    }

    const request = this.resizeArtwork(kind, url.href, width)
      .then((bytes) => {
        this.variants.delete(key);
        const [oldest] = this.variants.keys();
        if (this.variants.size >= VARIANT_CACHE_SIZE && oldest !== undefined)
          this.variants.delete(oldest);
        this.variants.set(key, { bytes, expiresAt: Date.now() + VARIANT_CACHE_MS });
        return bytes;
      })
      .finally(() => this.pendingVariants.delete(key));
    this.pendingVariants.set(key, request);
    return request;
  }

  private async resizeArtwork(
    kind: MediaAssetKind,
    source: string,
    width: number,
  ): Promise<Buffer> {
    const { bytes } = await this.getOriginal(source);
    const { maxPixels, maxBytes } = VARIANTS[kind];
    try {
      const artwork = await sharp(bytes, { limitInputPixels: maxPixels })
        .rotate()
        .resize({ width, height: width * 2, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78, effort: 2 })
        .toBuffer();
      if (artwork.length > maxBytes) throw new Error('Converted artwork exceeds size limit');
      return artwork;
    } catch {
      const original = this.originals.get(source);
      if (original) {
        this.originals.delete(source);
        this.originalBytes -= original.bytes.length;
      }
      await this.disk?.delete(source);
      throw new BadGatewayException(`External ${kind} unavailable`);
    }
  }

  async getOriginal(source: string, signal?: AbortSignal): Promise<Original> {
    const url = this.egress.enabled && artworkUrl(source);
    if (!url) throw new NotFoundException('External artwork not found');
    signal?.throwIfAborted();
    const key = url.href;
    const cached = this.originals.get(key);
    if (cached) {
      this.originals.delete(key);
      if (cached.expiresAt > Date.now()) {
        this.originals.set(key, cached);
        await this.disk?.touch(key);
        return cached;
      }
      this.originalBytes -= cached.bytes.length;
    }
    let task = this.downloads.get(key);
    if (!task) {
      if (this.downloads.size >= MAX_PENDING)
        throw new ServiceUnavailableException('Artwork queue full');
      const cancel = new AbortController();
      const deadline = AbortSignal.any([cancel.signal, AbortSignal.timeout(15_000)]);
      const request = this.load(url, deadline).finally(() => {
        if (this.downloads.get(key)?.cancel === cancel) this.downloads.delete(key);
      });
      task = { request, cancel, users: 0 };
      this.downloads.set(key, task);
    }
    const shared = task;
    shared.users++;
    const release = () => {
      if (--shared.users === 0 && this.downloads.get(key) === shared) {
        this.downloads.delete(key);
        shared.cancel.abort();
      }
    };
    signal?.addEventListener('abort', release, { once: true });
    try {
      return await shared.request;
    } finally {
      signal?.removeEventListener('abort', release);
      if (!signal?.aborted) release();
    }
  }

  private async load(url: URL, signal: AbortSignal): Promise<Original> {
    const stored = this.disk && (await this.disk.get(url.href));
    signal.throwIfAborted();
    const image = stored ?? (await this.download(url, signal));
    if (!stored && this.disk && !signal.aborted) await this.disk.put(url.href, image);
    const size = image.bytes.length;
    if (size <= 1024 * 1024) {
      for (const [key, oldest] of this.originals) {
        if (
          this.originals.size < MAX_CACHED_ORIGINALS &&
          this.originalBytes + size <= ORIGINAL_CACHE_BYTES
        )
          break;
        this.originals.delete(key);
        this.originalBytes -= oldest.bytes.length;
      }
      const previous = this.originals.get(url.href);
      this.originalBytes += size - (previous?.bytes.length ?? 0);
      this.originals.set(url.href, { ...image, expiresAt: Date.now() + VARIANT_CACHE_MS });
    }
    return image;
  }

  private async download(url: URL, signal: AbortSignal): Promise<Original> {
    if (this.active >= MAX_DOWNLOADS) {
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          this.waiting.delete(start);
          reject(new ServiceUnavailableException('Artwork queue timeout'));
        };
        const start = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        this.waiting.add(start);
        signal.addEventListener('abort', abort, { once: true });
      });
    } else {
      this.active++;
    }
    const started = performance.now();
    let reason = 'body';
    try {
      const { body, contentType } = await this.open(url.href, signal);
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > EXTERNAL_ARTWORK_MAX_BYTES) {
          reason = 'size';
          throw new Error('Artwork exceeds size limit');
        }
        chunks.push(chunk);
      }
      if (!size) throw new Error('Empty artwork');
      const bytes = Buffer.concat(chunks, size);
      if (this.disk) {
        reason = 'invalid_image';
        await sharp(bytes).metadata();
      }
      return { bytes, contentType };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadGatewayException ||
        error instanceof ServiceUnavailableException
      )
        throw error;
      if (
        signal.aborted &&
        signal.reason instanceof DOMException &&
        signal.reason.name === 'AbortError'
      )
        throw error;
      this.logger?.logArtworkFailure({
        host: url.hostname,
        reason: signal.aborted ? 'timeout' : reason,
        durationMs: Math.round(performance.now() - started),
      });
      throw new BadGatewayException('External artwork unavailable');
    } finally {
      const [next] = this.waiting;
      if (next) {
        this.waiting.delete(next);
        next();
      } else this.active--;
    }
  }

  async open(source: string, signal: AbortSignal) {
    let url = this.egress.enabled ? artworkUrl(source) : undefined;
    if (!url) throw new NotFoundException('External artwork not found');

    const started = performance.now();
    let host = url.hostname;
    let status: number | undefined;
    let reason = 'redirect';
    try {
      for (let redirects = 0; ; redirects += 1) {
        host = url.hostname;
        if ((this.retryAt.get(host) ?? 0) > Date.now()) {
          throw new ServiceUnavailableException('Artwork provider rate limited');
        }
        const response = await this.egress.fetch(
          url,
          { signal, redirect: 'manual' },
          ARTWORK_HAPP_TIMEOUT_MS,
        );
        status = response.status;
        if (status === 429) {
          const header = response.headers.get('retry-after')?.trim() ?? '';
          const delay = /^\d+$/.test(header)
            ? Number(header) * 1000
            : Date.parse(header) - Date.now();
          const cooldown = delay > 0 ? Math.min(delay, 60_000) : 5_000;
          this.retryAt.set(host, Math.max(this.retryAt.get(host) ?? 0, Date.now() + cooldown));
        }
        const location = redirectLocation(response);
        if (location) {
          await response.body?.cancel();
          url = artworkUrl(new URL(location, url).href);
          if (!url || redirects >= MAX_REDIRECTS) break;
          continue;
        }

        const contentType = response.headers
          .get('content-type')
          ?.split(';', 1)[0]
          .trim()
          .toLowerCase();
        const size = Number(response.headers.get('content-length'));
        if (
          response.ok &&
          response.body &&
          contentType &&
          IMAGE_TYPES.has(contentType) &&
          size <= EXTERNAL_ARTWORK_MAX_BYTES
        ) {
          return { body: response.body, contentType };
        }
        await response.body?.cancel();
        reason = !response.ok
          ? 'http'
          : size > EXTERNAL_ARTWORK_MAX_BYTES
            ? 'size'
            : 'invalid_image';
        if (response.status === 404) throw new NotFoundException('External artwork not found');
        break;
      }
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ServiceUnavailableException)
        throw error;
      if (
        signal.aborted &&
        signal.reason instanceof DOMException &&
        signal.reason.name === 'AbortError'
      )
        throw error;
      const cause = error instanceof Error ? error.cause : undefined;
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
      reason = signal.aborted
        ? 'timeout'
        : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
          ? 'dns'
          : 'network';
      status = undefined;
    }
    this.logger?.logArtworkFailure({
      host,
      status,
      reason,
      durationMs: Math.round(performance.now() - started),
    });
    throw new BadGatewayException('External artwork unavailable');
  }
}
