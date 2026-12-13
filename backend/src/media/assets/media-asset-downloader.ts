import { BadGatewayException, Injectable } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isPublicIpAddress } from './network-address';

const MAX_REDIRECTS = 3;
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const ALLOWED_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export type DownloadedAsset = { bytes: Buffer; contentType?: string; sourceUrl: string };

export class MediaAssetDownloadError extends BadGatewayException {
  constructor(
    message: string,
    readonly retryable = true,
    readonly retryAfterMs = 0,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

@Injectable()
export class MediaAssetDownloader {
  async download(source: string): Promise<DownloadedAsset> {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      throw new MediaAssetDownloadError('Invalid media asset URL', false);
    }

    const signal = AbortSignal.timeout(TIMEOUT_MS);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const response = await this.request(url, signal);

      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
        const location = response.headers.location;
        response.destroy();
        if (!location || redirects === MAX_REDIRECTS) {
          throw new MediaAssetDownloadError('Media asset redirect limit exceeded', false);
        }
        url = new URL(location, url);
        continue;
      }

      const status = response.statusCode ?? 0;
      if (status !== 200) {
        response.destroy();
        const retryAfter = response.headers['retry-after'];
        const retryAfterMs = !retryAfter
          ? 0
          : /^\d+$/.test(retryAfter)
            ? Number(retryAfter) * 1_000
            : Date.parse(retryAfter) - Date.now();
        throw new MediaAssetDownloadError(
          `Media asset download returned HTTP ${status}`,
          status === 408 || status === 429 || status >= 500,
          Number.isNaN(retryAfterMs) ? 0 : retryAfterMs,
        );
      }

      const contentType = response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
      if (contentType && !ALLOWED_CONTENT_TYPES.has(contentType)) {
        response.destroy();
        throw new MediaAssetDownloadError(
          `Unsupported media asset content type: ${contentType}`,
          false,
        );
      }

      const announcedSize = Number(response.headers['content-length']);
      if (Number.isFinite(announcedSize) && announcedSize > MAX_BYTES) {
        response.destroy();
        throw new MediaAssetDownloadError(
          `Media asset is too large (${announcedSize} bytes)`,
          false,
        );
      }

      return {
        bytes: await this.readBody(response, signal),
        ...(contentType ? { contentType } : {}),
        sourceUrl: url.toString(),
      };
    }

    throw new MediaAssetDownloadError('Media asset redirect limit exceeded', false);
  }

  protected async resolve(hostname: string): Promise<Array<{ address: string; family: number }>> {
    return lookup(hostname, { all: true, verbatim: true });
  }

  private async request(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      throw new MediaAssetDownloadError('Unsafe media asset URL', false);
    }

    const addresses = await this.resolve(url.hostname).catch(() => []);
    if (addresses.length === 0) {
      throw new MediaAssetDownloadError(
        `Media asset host "${url.hostname}" could not be resolved by DNS`,
      );
    }

    const blockedAddress = addresses.find(({ address }) => !isPublicIpAddress(address));
    if (blockedAddress) {
      throw new MediaAssetDownloadError(
        `Unsafe media asset host "${url.hostname}": DNS resolved to blocked address ${blockedAddress.address}`,
        false,
      );
    }

    return this.open(url, addresses[0], signal);
  }

  protected open(
    url: URL,
    target: { address: string; family: number },
    signal = AbortSignal.timeout(TIMEOUT_MS),
  ): Promise<IncomingMessage> {
    const options: RequestOptions = {
      protocol: url.protocol,
      hostname: target.address,
      family: target.family,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers: { Accept: 'image/webp,image/png,image/jpeg', Host: url.host },
      servername: url.hostname,
      signal,
    };

    return new Promise((resolve, reject) => {
      const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(options, resolve);
      request.once('error', (error: NodeJS.ErrnoException) =>
        reject(
          new MediaAssetDownloadError(
            signal.aborted
              ? `Media asset request timed out after ${TIMEOUT_MS / 1_000}s`
              : `Media asset connection failed: ${error.code ?? error.message}`,
            true,
            0,
            error,
          ),
        ),
      );
      request.end();
    });
  }

  private async readBody(response: IncomingMessage, signal: AbortSignal): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of response as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_BYTES) {
          throw new MediaAssetDownloadError('Media asset is too large', false);
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size);
    } catch (error) {
      if (error instanceof MediaAssetDownloadError) throw error;
      throw new MediaAssetDownloadError(
        signal.aborted
          ? `Media asset transfer timed out after ${TIMEOUT_MS / 1_000}s (${size} bytes received)`
          : `Media asset download interrupted (${size} bytes received)`,
        true,
        0,
        error,
      );
    }
  }
}
