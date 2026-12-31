import { Injectable, UnsupportedMediaTypeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const PLAYBACK_AD_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const videoKey = /^[0-9a-f]{64}$/;
const storedVideo =
  /^\/playback\/ads\/videos\/([0-9a-f]{64})\/(?:[\w.!~*'()-]|%[0-9A-F]{2})+\.mp4$/;

function isMp4(bytes: Buffer): boolean {
  if (bytes.length < 24 || bytes.toString('latin1', 4, 8) !== 'ftyp') return false;
  const headerSize = bytes.readUInt32BE(0);
  if (headerSize < 16 || headerSize > bytes.length) return false;

  let movie = false;
  let media = false;
  for (let offset = headerSize; offset < bytes.length;) {
    const remaining = bytes.length - offset;
    if (remaining < 8) return false;
    const length = bytes.readUInt32BE(offset);
    const header = length === 1 ? 16 : 8;
    if (remaining < header) return false;
    const size = length === 1 ? Number(bytes.readBigUInt64BE(offset + 8)) : length || remaining;
    if (size < header || size > remaining) return false;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (size > header && type === 'moov') movie = true;
    if (size > header && type === 'mdat') media = true;
    offset += size;
  }
  return movie && media;
}

@Injectable()
export class PlaybackAdVideoStore {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.getOrThrow<string>('PLAYBACK_AD_VIDEOS_ROOT'));
  }

  async save(bytes: Buffer, name: unknown): Promise<string> {
    if (typeof name !== 'string' || !/\.mp4$/i.test(name) || !isMp4(bytes)) {
      throw new UnsupportedMediaTypeException('Выберите видео в формате MP4.');
    }
    const key = createHash('sha256').update(bytes).digest('hex');
    const stem = name
      .slice(0, -4)
      .replace(/[\p{Cc}/\\]/gu, '_')
      .trim();
    const fileName = encodeURIComponent([...stem].slice(0, 120).join('') || 'video') + '.mp4';
    const videoUrl = `/playback/ads/videos/${key}/${fileName}`;
    const destination = join(this.root, `${key}.mp4`);
    if (await this.find(key)) return videoUrl;

    await mkdir(this.root, { recursive: true });
    const temporary = join(this.root, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { flag: 'wx' });
      await rename(temporary, destination);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
    return videoUrl;
  }

  async find(key: string): Promise<string | null> {
    if (!videoKey.test(key)) return null;
    const path = join(this.root, `${key}.mp4`);
    try {
      return (await stat(path)).isFile() ? path : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async hasUrl(url: string): Promise<boolean> {
    const key = storedVideo.exec(url)?.[1];
    return key !== undefined && (await this.find(key)) !== null;
  }
}
