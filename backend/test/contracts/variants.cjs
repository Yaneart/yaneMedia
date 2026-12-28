const assert = require('node:assert/strict');
const fs = require('node:fs');
const sharp = require('sharp');
const { drizzle } = require('drizzle-orm/node-postgres');
const { run } = require('./catalog.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { seed, hash } = require('./catalog-fixture.cjs');
const {
  EditorialCatalogRepository,
} = require('../../src/media/catalog/editorial-catalog.repository');
const { MediaAssetStore } = require('../../src/media/assets/media-asset-store');
const { MediaAssetCleanupService } = require('../../src/media/assets/media-asset-cleanup.service');

const media = '/fixture/media';
const base = 'http://127.0.0.1:3100/api/v1/media/assets/';
function cases({ poster, backdrop }) {
  return [
    ['backdrop', backdrop, 'card', 'card-v1', 960],
    ...[640, 1280, 1920, 2560].map((w) => [
      'backdrop',
      backdrop,
      'player-v1/' + w,
      'player-v1-' + w,
      Math.min(w, 1600),
    ]),
    ...[640, 960, 1280, 1920, 2560, 2880].map((w) => [
      'backdrop',
      backdrop,
      'hero-v1/' + w,
      'hero-v1-' + w,
      Math.min(w, 1600),
    ]),
    ...[192, 384, 512].map((w) => ['poster', poster, 'card-v1/' + w, 'card-v1-' + w, w]),
    ['poster', poster, 'telegram-v1.jpg', 'telegram-v1', 600],
  ].map(([kind, key, path, suffix, width]) => {
    const jpg = suffix === 'telegram-v1';
    const original = media + '/' + kind + 's/' + key;
    return {
      url: kind + '/' + key + '/' + path,
      original,
      file: original + '.' + suffix + (jpg ? '.jpg' : '.webp'),
      tag: '"' + key + '-' + suffix + '"',
      format: jpg ? 'jpeg' : 'webp',
      width,
      height: width * (kind === 'poster' ? 1.5 : 9 / 16),
    };
  });
}
async function request(url, status = 200, method = 'GET', tag) {
  const r = await fetch(base + url, {
    method,
    headers: tag ? { 'If-None-Match': tag } : {},
    signal: AbortSignal.timeout(10000),
  });
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(r.status, status, url + ' ' + bytes.toString('utf8', 0, 100));
  if (method === 'HEAD' || status === 304) assert.equal(bytes.length, 0);
  if (status >= 400) {
    assert.equal(r.headers.get('etag'), null);
    return bytes.toString();
  }
  const fields = Object.fromEntries(r.headers);
  for (const key of ['date', 'connection', 'keep-alive', 'x-powered-by']) delete fields[key];
  return { fields, bytes };
}
async function matrix(rows, warm = false) {
  const trace = [];
  for (const { url, original, file, tag, format, width, height } of rows) {
    const before = warm ? fs.statSync(file) : null;
    if (!warm) assert.ok(!fs.existsSync(file));
    const { fields, bytes } = await request(
      url,
      200,
      'GET',
      '"' + hash(fs.readFileSync(original)) + '"',
    );
    assert.equal(fields.etag, tag);
    assert.equal(fields['content-type'], 'image/' + format);
    assert.equal(fields['content-length'], String(bytes.length));
    assert.deepEqual(bytes, fs.readFileSync(file));
    const info = await sharp(bytes).metadata();
    assert.deepEqual([info.format, info.width, info.height], [format, width, height]);
    const head = await request(url, 200, 'HEAD');
    const cached = await request(url, 304, 'GET', '"other", ' + tag);
    const cachedHead = await request(url, 304, 'HEAD', tag);
    if (warm) assert.deepEqual(fs.statSync(file).ctimeMs, before.ctimeMs);
    trace.push({
      url,
      fields,
      sha256: hash(bytes),
      head: head.fields,
      cached: cached.fields,
      cachedHead: cachedHead.fields,
    });
  }
  return trace;
}

async function errors({ poster, backdrop }) {
  const bad = '0'.repeat(64) + '.png';
  const file = media + '/posters/' + bad;
  const result = [];
  for (const url of [
    'poster/' + poster + '/card-v1/0192',
    'poster/' + poster + '/card-v1/193',
    'backdrop/' + backdrop + '/player-v1/960',
    'backdrop/' + backdrop + '/hero-v1/640x',
    'poster/' + poster + '/card',
    'poster/..%2F' + poster + '/card-v1/192',
    'poster/' + poster + '/card-v1/192%2F..',
    'poster/' + bad + '/telegram-v1.jpg',
  ])
    result.push(await request(url, 404));
  fs.writeFileSync(file, fs.readFileSync(media + '/posters/' + poster).subarray(0, 40));
  result.push(await request('poster/' + bad + '/card-v1/192', 500));
  fs.unlinkSync(file);
  assert.ok(!fs.readdirSync(media + '/posters').some((name) => name.includes(bad)));
  return result;
}

async function failures(rows, child) {
  const { url, file, original } = rows[0];
  const expected = fs.readFileSync(file);
  fs.unlinkSync(file);
  fs.symlinkSync(original, file);
  await request(url, 404);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  fs.unlinkSync(file);
  const batch = await Promise.all(Array.from({ length: 12 }, () => request(url)));
  for (const { bytes } of batch) assert.deepEqual(bytes, expected);
  assert.deepEqual(fs.readFileSync(file), expected);

  // Two old orphans with Rust-generated variants, removed on rollback.
  for (const index of [0, 11]) {
    const row = rows[index];
    const key = 'a'.repeat(64) + '.png';
    fs.copyFileSync(row.original, row.original.replace(/\w{64}\.png/, key));
    await request(row.url.replace(/\w{64}\.png/, key), 200, 'HEAD');
    assert.ok(fs.existsSync(row.file.replace(/\w{64}\.png/, key)));
  }

  // Kill the encoder only once its anonymous output file is open.
  const dir = media + '/backdrops';
  const before = fs.readdirSync(dir);
  const interrupted = url
    .replace(/\w{64}\.png/, 'a'.repeat(64) + '.png')
    .replace('/card', '/hero-v1/1280');
  const pending = fetch(base + interrupted).then(
    () => false,
    () => true,
  );
  const fds = '/proc/' + child.pid + '/fd/';
  for (let i = 0; i < 2000; i++) {
    if (
      fs.readdirSync(fds).some((fd) => {
        try {
          const path = fs.readlinkSync(fds + fd);
          return path.startsWith(dir + '/') && path.endsWith(' (deleted)');
        } catch (e) {
          if (e.code !== 'ENOENT') throw e;
          return false;
        }
      })
    ) {
      child.kill('SIGKILL');
      assert.ok(await pending);
      assert.deepEqual(fs.readdirSync(dir), before);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail('anonymous output not observed');
}

async function cleanup(db, rows) {
  const config = { getOrThrow: () => media, get: () => 30 };
  const store = new MediaAssetStore(config);
  const service = new MediaAssetCleanupService(
    config,
    new EditorialCatalogRepository({ db: drizzle(db) }),
    store,
  );
  const options = { now: new Date(Date.now() + 60 * 86400000) };
  const dry = await service.cleanup(options);
  assert.equal(dry.candidates.length, 2);
  await assert.rejects(service.cleanup({ ...options, apply: true }), /staging revision/);
  await db.query("update catalog_revisions set status='retired' where status='staging'");
  assert.equal((await service.cleanup({ ...options, apply: true })).deleted, 2);
  for (const dir of ['posters', 'backdrops']) {
    const paths = rows
      .flatMap((r) => [r.file, r.original])
      .filter((path) => path.startsWith(media + '/' + dir + '/'));
    assert.deepEqual(
      fs.readdirSync(media + '/' + dir).sort(),
      [...new Set(paths.map((path) => path.split('/').pop()))].sort(),
    );
  }
}

// A solid PNG cannot detect a different JPEG shrink-on-load factor.
async function patterned() {
  const width = 3840;
  const height = 2160;
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = ((i % width) * 0.03 + (i % 3) * 80 + Math.floor(i / width) * 0.5) % 256;
  const source = sharp(pixels, { raw: { width, height, channels: 3 } });
  const files = [];
  for (const ext of ['jpg', 'webp']) {
    const bytes = await source.clone().toFormat(ext).toBuffer();
    const key = hash(bytes) + '.' + ext;
    const file = media + '/backdrops/' + key;
    fs.writeFileSync(file, bytes);
    const row = cases({ backdrop: key }).find((r) => r.url.endsWith('/hero-v1/640'));
    files.push(...(await matrix([row])));
    fs.unlinkSync(row.file);
    fs.unlinkSync(file);
  }
  const poster = await source
    .clone()
    .extract({ left: 0, top: 0, width: 639, height: 957 })
    .jpeg()
    .toBuffer();
  const key = hash(poster) + '.jpg';
  const row = cases({ poster: key }).find((r) => r.url.endsWith('/card-v1/192'));
  fs.writeFileSync(row.original, poster);
  const { bytes } = await request(row.url);
  files.push({ url: row.url, sha256: hash(bytes) });
  fs.unlinkSync(row.file);
  fs.unlinkSync(row.original);
  return files;
}

async function main() {
  await prepare();
  const keys = await connected('fixture', seed);
  const rows = cases(keys);
  for (const mode of ['home', 'public']) {
    const nest = await run(mode, mode + '_1', async () => ({
      errors: await errors(keys),
      files: await matrix(rows),
      patterned: await patterned(),
    }));
    const rust = await run(
      mode,
      mode + '_rust',
      async (db, child) => {
        assert.deepEqual(await errors(keys), nest.errors);
        assert.deepEqual(await patterned(), nest.patterned);
        assert.deepEqual(await matrix(rows, true), nest.files);
        for (const { file } of rows) fs.unlinkSync(file);
        const result = await matrix(rows);
        await failures(rows, child);
        return result;
      },
      true,
      true,
    );
    rust.forEach((r, i) => assert.deepEqual(r, nest.files[i]));
    const rollback = await run(
      mode,
      mode + '_2',
      async (db) => {
        await request('backdrop/' + 'a'.repeat(64) + '.png/hero-v1/1280');
        await cleanup(db, rows);
        return matrix(rows, true);
      },
      false,
      true,
    );
    assert.deepEqual(rollback, nest.files);
    console.log(mode, rows.length, 'variants matched cold and warm in both directions');
  }
}
main();
