import assert from 'node:assert/strict';
import {
  readdir,
  readFile,
  readlink,
  rename,
  symlink,
  truncate,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [work, pid] = process.argv.slice(2);
const root = join(work, 'media');
const base = 'http://127.0.0.1:3100/api/v1/media/assets/';
const key = 'b'.repeat(64) + '.png';
const poster = join(root, 'posters', key);
const backdrops = join(root, 'backdrops');

async function denied(path) {
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(base + path, { method, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('etag'), null);
    assert.equal(
      await response.text(),
      method === 'HEAD' ? '' : '{"error":{"code":"RESOURCE_NOT_FOUND","message":"Not Found"}}',
    );
  }
}

await symlink(join(work, 'outside.png'), poster);
await denied('poster/' + key);
await unlink(poster);

// Keep a real, validly named target behind the directory link.
await rename(backdrops, join(work, 'saved'));
await writeFile(join(work, key), 'outside', { flag: 'wx' });
await symlink(work, backdrops);
await denied('backdrop/' + key);
await unlink(backdrops);
await rename(join(work, 'saved'), backdrops);
await unlink(join(work, key));

const size = 128 * 1024 * 1024;
await writeFile(poster, 'stream', { flag: 'wx' });
await truncate(poster, size);
await denied('poster/' + key + '/card-v1/192');
const response = await fetch(base + 'poster/' + key, { signal: AbortSignal.timeout(5000) });
assert.equal(response.status, 200);
assert.equal(response.headers.get('content-length'), String(size));
const reader = response.body.getReader();
assert.equal(
  Buffer.from((await reader.read()).value)
    .subarray(0, 6)
    .toString(),
  'stream',
);

async function descriptor() {
  const dir = '/proc/' + pid + '/fd';
  for (const fd of await readdir(dir)) {
    try {
      if ((await readlink(join(dir, fd))) === poster) return fd;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
const fd = await descriptor();
assert.ok(fd, 'expected open file during transfer');
const info = await readFile('/proc/' + pid + '/fdinfo/' + fd, 'utf8');
assert.ok(Number(info.match(/^pos:\s+(\d+)/m)[1]) < size, 'file read in full');
await reader.cancel();
for (let i = 0; i < 100 && (await descriptor()); i++) await sleep(20);
assert.equal(await descriptor(), undefined, 'file still open after disconnect');
await unlink(poster);
console.log('File and directory symlinks rejected, variant absent, stream closed on disconnect');
