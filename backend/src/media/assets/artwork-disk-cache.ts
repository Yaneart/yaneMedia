import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Original = { bytes: Buffer; contentType: string };
type Entry = { path: string; size: number; contentType: string };
const filename = /^([a-f0-9]{64})\.(\d+)\.(jpeg|png|webp|gif|avif)$/;
const keyFor = (url: string) => createHash('sha256').update(url).digest('hex');

export class ArtworkDiskCache {
  private readonly entries = new Map<string, Entry>();
  private used = 0;
  private lastAccess = 0;
  private ready = false;
  private queue = Promise.resolve();

  constructor(
    private readonly root: string,
    private readonly limit = 10_000_000_000,
  ) {}

  // One backend owns the directory. Keep eviction, file replacement and LRU updates ordered.
  private run<T>(url: string, operation: (key: string) => Promise<T>) {
    const result = this.queue
      .then(async () => {
        if (!this.ready) await this.restore();
        return operation(keyFor(url));
      })
      .catch((error: NodeJS.ErrnoException) => {
        Logger.warn(`Artwork cache unavailable (${error.code ?? 'I/O'})`, ArtworkDiskCache.name);
        return undefined;
      });
    this.queue = result.then(() => undefined);
    return result;
  }

  private async restore() {
    await mkdir(this.root, { recursive: true });
    const files = await readdir(this.root, { withFileTypes: true });
    const found: (Entry & { key: string; time: number })[] = [];
    for (let i = 0; i < files.length; i += 32) {
      await Promise.all(
        files.slice(i, i + 32).map(async (file) => {
          if (!file.isFile()) return;
          const path = join(this.root, file.name);
          if (file.name === 'pending.tmp') return rm(path, { force: true });
          const match = filename.exec(file.name);
          if (!match) return;
          const [, key, length, type] = match;
          const { size, mtimeMs } = await stat(path);
          if (!size || size !== Number(length)) return rm(path, { force: true });
          found.push({ key, path, size, time: mtimeMs, contentType: 'image/' + type });
        }),
      );
    }
    this.entries.clear();
    this.used = 0;
    for (const entry of found.sort((a, b) => a.time - b.time)) {
      this.entries.set(entry.key, entry);
      this.used += entry.size;
      this.lastAccess = Math.ceil(entry.time);
    }
    await this.makeRoom(0);
    this.ready = true;
  }

  private async remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    await rm(entry.path, { force: true });
    this.entries.delete(key);
    this.used -= entry.size;
  }

  private async makeRoom(size: number) {
    for (const key of this.entries.keys()) {
      if (this.used + size <= this.limit) break;
      await this.remove(key);
    }
  }

  private async mark(key: string, entry: Entry) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.lastAccess = Math.max(Date.now(), this.lastAccess + 1);
    const time = new Date(this.lastAccess);
    await utimes(entry.path, time, time);
  }

  touch(url: string) {
    return this.run(url, async (key) => {
      const entry = this.entries.get(key);
      if (entry) await this.mark(key, entry);
    });
  }

  delete(url: string) {
    return this.run(url, (key) => this.remove(key));
  }

  get(url: string) {
    return this.run(url, async (key) => {
      const entry = this.entries.get(key);
      if (!entry) return;
      try {
        const bytes = await readFile(entry.path);
        if (bytes.length === entry.size) {
          await this.mark(key, entry);
          return { bytes, contentType: entry.contentType };
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await this.remove(key);
    });
  }

  put(url: string, { bytes, contentType }: Original) {
    return this.run(url, async (key) => {
      const size = bytes.length;
      const name = `${key}.${size}.${contentType.slice(6)}`;
      if (!size || size > this.limit || !filename.test(name)) return;
      await this.remove(key);
      await this.makeRoom(size);
      const path = join(this.root, name);
      const temp = join(this.root, 'pending.tmp');
      try {
        await writeFile(temp, bytes);
        await rename(temp, path);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
      this.used += size;
      await this.mark(key, { path, size, contentType });
    });
  }
}
