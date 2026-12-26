import { Logger } from '@nestjs/common';
import { mkdtemp, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ArtworkDiskCache } from '../../../src/media/assets/artwork-disk-cache';
import { ExternalArtworkService } from '../../../src/media/assets/external-artwork.service';
import type { MediaEgress } from '../../../src/media/media-egress';

let root: string;
const poster = 'https://image.tmdb.org/t/p/w500/poster.jpg';
const image = (size: number) => ({ bytes: Buffer.alloc(size), contentType: 'image/jpeg' });
const fetch = jest.fn<Promise<Response>, Parameters<MediaEgress['fetch']>>();
const service = (limit?: number) =>
  new ExternalArtworkService(
    { enabled: true, fetch } as unknown as MediaEgress,
    undefined,
    new ArtworkDiskCache(root, limit),
  );

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'artwork-'));
  fetch.mockReset();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it('shares one original across concurrent users, sizes and backend restarts', async () => {
  const bytes = await sharp({ create: { width: 300, height: 450, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  fetch.mockImplementation(
    async () => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg' } }),
  );
  const first = service(bytes.length * 2);
  await Promise.all([first.getOriginal(poster), first.getPoster(poster, '96')]);
  await first.getOriginal(poster + '?v=2');
  await first.getPoster(poster, '96');
  const second = service(bytes.length * 2);
  await second.getOriginal(poster + '?v=3');
  expect(await second.getOriginal(poster)).toMatchObject({ bytes, contentType: 'image/jpeg' });
  expect(await sharp(await second.getPoster(poster, '192')).metadata()).toMatchObject({
    width: 192,
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  await second.getOriginal(poster + '?v=2');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('serializes writes and evicts only as many least recently used entries as necessary', async () => {
  const disk = new ArtworkDiskCache(root, 10);
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map((key) => disk.put(key, image(2))));
  await disk.get('a');
  await disk.put('large', image(4));
  await disk.put('oversize', image(11));
  const restarted = new ArtworkDiskCache(root, 10);
  for (const key of ['a', 'd', 'e', 'large']) expect(await restarted.get(key)).toBeDefined();
  for (const key of ['b', 'c', 'oversize']) expect(await restarted.get(key)).toBeUndefined();
  expect(await readdir(root)).toHaveLength(4);
});

it('discards interrupted and truncated writes without touching unrelated files', async () => {
  await new ArtworkDiskCache(root).put('a', image(10));
  await truncate(join(root, (await readdir(root))[0]), 5);
  await writeFile(join(root, 'pending.tmp'), 'partial');
  await writeFile(join(root, 'other'), 'keep');
  expect(await new ArtworkDiskCache(root).get('a')).toBeUndefined();
  expect(await readdir(root)).toEqual(['other']);
});

it('serves downloads when the cache directory is unavailable', async () => {
  jest.spyOn(Logger, 'warn').mockImplementation(() => {});
  await rm(root, { recursive: true });
  await writeFile(root, 'unavailable');
  const bytes = await sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  fetch.mockResolvedValueOnce(
    new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } }),
  );
  expect((await service().getOriginal(poster)).bytes).toEqual(bytes);
});

it('removes an undecodable disk hit so a subsequent request can retry', async () => {
  await new ArtworkDiskCache(root).put(poster, image(20));
  await expect(service().getPoster(poster, '96')).rejects.toThrow('External poster unavailable');
  expect(await readdir(root)).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not persist errors or non-images sent with an image content type', async () => {
  fetch.mockImplementation(
    async () => new Response('broken', { headers: { 'content-type': 'image/jpeg' } }),
  );
  fetch.mockResolvedValueOnce(new Response(null, { status: 502 }));
  const artwork = service();
  for (let i = 0; i < 2; i++) {
    await expect(artwork.getOriginal(poster)).rejects.toThrow('External artwork unavailable');
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await readdir(root)).toEqual([]);
});

it('reuses the original backdrop from disk after restart at a different width', async () => {
  const source = 'https://image.tmdb.org/t/p/original/backdrop.jpg';
  const bytes = await sharp({
    create: { width: 1600, height: 900, channels: 3, background: 'blue' },
  })
    .jpeg()
    .toBuffer();
  fetch.mockResolvedValueOnce(
    new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg' } }),
  );
  await service().getBackdrop(source, '640');
  const larger = await service().getBackdrop(source, '1280');
  expect(await sharp(larger).metadata()).toMatchObject({ width: 1280, height: 720 });
  expect(fetch).toHaveBeenCalledTimes(1);
});
