import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
const axum = args.at(-1) === '--axum';
if (axum) args.pop();
const [target, option] = args;
const pilot = process.env.PILOT_OWNER;
const origin = process.env.PILOT_ORIGIN ?? 'http://localhost:5173';
const missing = '0'.repeat(64) + '.png';
const invalid = 'A'.repeat(64) + '.png';

async function fixtures() {
  const { default: sharp } = await import('sharp');
  const files = [];
  for (const kind of ['poster', 'backdrop']) {
    for (const ext of ['jpg', 'png', 'webp']) {
      const width = kind === 'poster' ? 2 : 4;
      const image = sharp({ create: { width, height: 3, channels: 3, background: '#3487ca' } });
      const bytes = await image.toFormat(ext).toBuffer();
      const hash = createHash('sha256').update(bytes).digest('hex');
      const type = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
      files.push({ kind, key: hash + '.' + ext, bytes, type, etag: '"' + hash + '"' });
    }
  }
  return files;
}

if (target === 'seed') {
  await mkdir(option);
  for (const kind of ['posters', 'backdrops']) await mkdir(join(option, kind));
  for (const { kind, key, bytes } of await fixtures()) {
    await writeFile(join(option, kind + 's', key), bytes);
  }
  await writeFile(join(option, 'posters', invalid), 'invalid key');
  await writeFile(join(option, '..', 'outside.png'), 'outside media root', { flag: 'wx' });
  process.exit(0);
}

const base = new URL(target);
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && base.origin === target);
assert.ok([undefined, '--nest-public', '--health', '--errors', '--readiness'].includes(option));
if (option?.startsWith('--nest-')) {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(base + 'api/v1/health', { signal: AbortSignal.timeout(500) });
      await response.arrayBuffer();
      break;
    } catch {
      await sleep(250);
    }
  }
  // A guest can distinguish the Nest entry points without a session or DB writes.
  const rooms = await fetch(base + 'api/v1/rooms/watchlist/guest', {
    signal: AbortSignal.timeout(5000),
    redirect: 'manual',
  });
  assert.equal(rooms.status, 401);
  await rooms.arrayBuffer();
}

let count = 0;
async function check(path, method, status, bytes, headers, request = {}) {
  const url = new URL('/api/v1/' + path, base);
  const response = await fetch(url, {
    method,
    headers: { Origin: origin, ...request },
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  const label = method + ' ' + path + ' ' + (request['If-None-Match'] ?? '');
  assert.equal(response.status, status, label + ' status ' + response.status);
  const preflight = method === 'OPTIONS';
  const original = /^media\/assets\/(poster|backdrop)\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(path);
  const expected = {
    'content-type': null,
    // Hyper omits Content-Length on 204 per RFC 9110 §8.6. Keep Nest's exact baseline.
    'content-length': preflight ? (axum || pilot ? null : '0') : String(bytes.length),
    'cache-control': null,
    etag: null,
    'x-content-type-options': null,
    vary: preflight ? 'Origin, Access-Control-Request-Headers' : 'Origin',
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers': 'Retry-After,ETag,Content-Location',
    'access-control-allow-methods': preflight ? 'GET,HEAD,PUT,PATCH,POST,DELETE' : null,
    'access-control-allow-headers': preflight ? 'If-None-Match' : null,
    'set-cookie': null,
    'x-robots-tag': pilot ? 'noindex' : null,
    'x-pilot-owner': (pilot && (original && !preflight ? pilot : 'nest')) || null,
    ...headers,
    // Caddy strips representation headers and varies on negotiated encoding.
    ...(pilot && status === 304
      ? { 'content-type': null, 'content-length': null, vary: 'Origin, Accept-Encoding' }
      : {}),
  };
  for (const [key, value] of Object.entries(expected)) {
    const actual = response.headers.get(key);
    assert.equal(actual, value, label + ' ' + key + ': ' + actual + ' expected ' + value);
  }
  const body = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(body, method === 'HEAD' || status === 304 ? Buffer.alloc(0) : bytes, label);
  count++;
}

async function route(path, status, bytes, headers) {
  for (const method of ['GET', 'HEAD']) await check(path, method, status, bytes, headers);
  await check(
    path,
    'OPTIONS',
    204,
    Buffer.alloc(0),
    {},
    {
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'If-None-Match',
    },
  );
}

const json = { 'content-type': 'application/json; charset=utf-8' };
const notFound = (path) =>
  route(
    path,
    404,
    Buffer.from('{"error":{"code":"RESOURCE_NOT_FOUND","message":"Not Found"}}'),
    json,
  );
await route('health', 200, Buffer.from('{"data":{"status":"ok"}}'), json);
await notFound('pilot-missing');

if (option === '--readiness') {
  const headers = { ...json, 'cache-control': 'no-store' };
  const torrent = { status: 'disabled' };
  for (const [path, data] of [
    ['health/ready', { status: 'ready', features: { torrent } }],
    ['health/ready/torrent', torrent],
  ]) {
    await route(path, 200, Buffer.from(JSON.stringify({ data })), headers);
  }
  for (const path of ['torrent-sessions', 'torrent-hls/anything', 'health/torrent-metrics']) {
    await notFound(path);
  }
} else if (option !== '--health') {
  const assets = 'media/assets/';
  const files = option === '--errors' ? [] : await fixtures();
  for (const { kind, key, bytes, type, etag } of files) {
    const path = assets + kind + '/' + key;
    const headers = {
      'content-type': type,
      etag,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    };
    await route(path, 200, bytes, headers);
    await check(path, 'GET', 200, bytes, headers, { Origin: 'https://other.invalid' });
    for (const tag of [etag, '"miss", ' + etag]) {
      await check(path, 'GET', 304, bytes, headers, { 'If-None-Match': tag });
    }
    await check(path, 'HEAD', 304, bytes, headers, { 'If-None-Match': etag });
    for (const tag of ['"miss"', 'W/' + etag, '*']) {
      await check(path, 'GET', 200, bytes, headers, { 'If-None-Match': tag });
    }
  }
  const poster = files[0]?.key ?? '1'.repeat(64) + '.jpg';
  for (const path of [
    'poster/' + missing,
    'backdrop/' + missing,
    'poster/' + invalid,
    'poster/short.jpg',
    'poster/..%2F..%2Foutside.png',
    'other/' + poster,
    'backdrop/' + poster,
  ]) {
    await notFound(assets + path);
  }
}
console.log(count + ' HTTP checks passed');
