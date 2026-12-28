const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const sharp = require('sharp');
const { run } = require('./catalog.cjs');
const { prepare, connected, url } = require('./postgres.cjs');
const { seed, hash } = require('./catalog-fixture.cjs');
const { metadata, image } = require('./sync-fixture.cjs');
const movie = 'imdb:tt0000001',
  series = 'imdb:tt0000003',
  anime = 'shikimori:11';
const group = (id, ...mediaRefs) => ({ id, title: id, mediaRefs });
const manifest = {
  source: 'fixture',
  version: 1,
  featuredMediaRefs: [movie, anime],
  catalogs: {
    movie: [group('editorial-picks', movie)],
    series: [group('editorial-picks', series)],
    anime: [group('editorial-picks', anime)],
  },
  homeCollections: [group('home-editorial-picks', anime, series)],
  kidsCollections: [group('kids-one', movie)],
  identityOverrides: { [anime]: { mediaRefs: ['kinopoisk:12345'], provenance: 'override' } },
};
const origin = 'http://127.0.0.1:3100';
const page = 'catalog?type=movie&offset=0&limit=2';
const clock = (ms) =>
  fs.writeFileSync('/fixture/clock', String(Date.parse('2026-01-02T12:00:00Z') + ms));
async function read(path = page, tag) {
  const r = await fetch(origin + '/api/v1/media/' + path, {
    headers: tag ? { 'If-None-Match': tag } : {},
  });
  assert.equal(r.status, 200, path);
  return { data: (await r.json()).data, tag: r.headers.get('etag') };
}
async function snapshot(db) {
  const rows = async (q) => (await db.query(q)).rows;
  const items =
    await rows(`select media_ref,type,title,original_title,year,short_description,genres,rating,active,
  p.object_key poster,b.object_key backdrop from media_catalog_items i join catalog_revisions r on r.id=i.revision_id
  join media_assets p on p.id=poster_asset_id join media_assets b on b.id=backdrop_asset_id where r.status='published' order by 1`);
  const aliases = await rows(
    "select media_ref,external_media_ref,provenance from media_catalog_identities i join catalog_revisions r on r.id=i.revision_id where r.status='published' order by 2",
  );
  const collections = await rows(
    `select stable_id,scope,type,title,c.position,m.position as pos,media_ref from media_collections c join media_collection_items m on m.collection_id=c.id join catalog_revisions r on r.id=c.revision_id where r.status='published' order by 1,6`,
  );
  const assets = await rows(
    'select kind,object_key,width,height,byte_size,mime_type,source_url from media_assets order by 2',
  );
  for (const a of assets) {
    const data = fs.readFileSync('/fixture/media/' + a.kind + 's/' + a.object_key);
    assert.equal(hash(data), a.object_key.split('.')[0]);
    assert.equal(data.length, +a.byte_size);
  }
  return { items, aliases, collections, assets };
}
let broken = false;
let incomplete = false;
let limited = false;
let retryAt = 0;
let limitedPath;
async function scenario(mode, rustReader) {
  const name = mode + (rustReader ? '_2' : '_1');
  clock(0);
  const command = async (rust, ...args) => {
    const env = {
      ...process.env,
      DATABASE_URL: url + name,
      MEDIA_ASSETS_ROOT: '/fixture/media',
      LD_LIBRARY_PATH: '/backend/node_modules/@img/sharp-libvips-linux-x64/lib',
      FRONTEND_ORIGIN: 'http://localhost:5173',
      TORRENT_STREAMING_ENABLED: 'false',
    };
    const cli = rust
      ? ['/catalog-sync']
      : [
          process.execPath,
          '-r',
          'ts-node/register/transpile-only',
          'test/contracts/sync-fixture.cjs',
        ];
    try {
      const { stdout, stderr } = await promisify(execFile)(cli[0], [...cli.slice(1), ...args], {
        env,
        timeout: 65000,
      });
      fs.appendFileSync('/output/' + name + '.cli', stderr + stdout);
      return JSON.parse(stdout.slice(stdout.indexOf('{')));
    } catch (e) {
      fs.appendFileSync('/output/' + name + '.cli', e.stdout + e.stderr);
      throw e;
    }
  };
  return run(
    mode,
    name,
    async (db) => {
      const publisher = !rustReader;
      fs.writeFileSync('/fixture/requests', '');
      const old = await read();
      const before = await snapshot(db);
      const dry = await command(publisher, '--dry-run');
      assert.deepEqual(await snapshot(db), before);
      assert.equal(fs.readFileSync('/fixture/requests', 'utf8'), '');
      assert.equal(
        (await db.query("select from catalog_revisions where source='fixture@1'")).rowCount,
        0,
      );
      await assert.rejects(command(publisher, '--dry-run', '--rebuild'), /cannot be used together/);
      if (publisher) {
        await assert.rejects(command(true, '--bad'), /Unknown argument/);
        broken = incomplete = limited = true;
        await assert.rejects(command(true), /below catalog requirements/);
        broken = false;
        assert.equal(limitedPath, undefined);
        const retries = fs.readFileSync('/output/' + name + '.cli', 'utf8');
        assert.match(retries, /missing (fresh metadata|artwork).*Retry/);
        assert.match(retries, /provider unavailable.*Retry/);
        assert.deepEqual((await snapshot(db)).items, before.items);
        assert.equal(
          (await db.query("select from media_assets where mime_type='image/webp'")).rowCount,
          3,
        );
      }
      // Stop the real publisher between retiring the old revision and committing the new one.
      await db.query(`create function gate() returns trigger language plpgsql as $$begin
      if new.status='published' then perform pg_advisory_xact_lock(990);end if;return new;end$$;
      create trigger gate before update on catalog_revisions for each row execute function gate();
      select pg_advisory_lock(990)`);
      const writing = command(publisher);
      writing.catch(() => {});
      try {
        for (let i = 0; i < 1000; i++) {
          if (
            (
              await db.query(
                "select from pg_locks where locktype='advisory' and objid=990 and not granted",
              )
            ).rowCount
          )
            break;
          await Promise.race([sleep(25), writing]);
          assert.ok(i < 999, 'publisher never reached gate');
        }
        await assert.rejects(command(!publisher), /Another catalog command is running/);
        assert.deepEqual((await snapshot(db)).items, before.items);
        assert.deepEqual(await read(page + '&gate'), old);
      } finally {
        await db.query('select pg_advisory_unlock(990)');
      }
      const first = await writing;
      assert.equal(first.reusedAssets, publisher ? 3 : 0);
      assert.equal(first.downloadedAssets, publisher ? 1 : 4);
      assert.deepEqual(first.changes, dry.changes);
      const current = await snapshot(db);
      const fresh = await read(page + '&fresh', old.tag);
      assert.equal(fresh.data.total, 1);
      clock(59999);
      assert.deepEqual(await read(), old);
      clock(60000);
      assert.deepEqual(await read(page, old.tag), fresh);
      assert.equal((await read('catalog/south')).data.title, 'South');
      assert.equal((await read('catalog/legacy')).data.title, fresh.data.items[0].title);
      assert.equal((await fetch(origin + old.data.items[0].poster.url)).status, 200);
      fs.writeFileSync('/fixture/requests', '');
      const skip = await command(!publisher);
      assert.equal(skip.skipped, true);
      assert.equal(fs.readFileSync('/fixture/requests', 'utf8'), '');
      if (!publisher) {
        await db.query(
          "create or replace function gate() returns trigger language plpgsql as $$begin if new.status='published' then raise exception 'rollback test';end if;return new;end$$",
        );
        await assert.rejects(command(true, '--rebuild'), /rollback test/);
        assert.deepEqual(await snapshot(db), current);
        await db.query('drop trigger gate on catalog_revisions');
        const poster = current.assets.find(
          (a) => a.kind === 'poster' && a.mime_type === 'image/webp',
        );
        fs.writeFileSync(
          '/fixture/media/posters/' + poster.object_key,
          Buffer.alloc(+poster.byte_size),
        );
      }
      fs.writeFileSync('/fixture/requests', '');
      const rebuild = await command(!publisher, '--rebuild');
      assert.match(fs.readFileSync('/fixture/requests', 'utf8'), /\/3\/movie\/1/);
      assert.equal(rebuild.reusedAssets, publisher ? 0 : 3);
      assert.equal(
        (await db.query("select from catalog_revisions where status='published'")).rowCount,
        1,
      );
      assert.deepEqual(await snapshot(db), current);
      assert.equal(rebuild.downloadedAssets, publisher ? 4 : 1);
      assert.equal(
        (
          await db.query(
            "select from catalog_revisions where source='fixture@1' and status='staging'",
          )
        ).rowCount,
        0,
      );
      const changed = structuredClone(manifest);
      changed.version++;
      changed.identityOverrides[anime].mediaRefs = ['kinopoisk:12346'];
      fs.writeFileSync('/fixture/manifest.json', JSON.stringify(changed));
      await assert.rejects(command(true), /Conflicting kinopoisk aliases for shikimori:11/);
      assert.deepEqual(await snapshot(db), current);
      assert.equal((await read('catalog/kinopoisk:12345')).data.title, 'Луна');
      fs.writeFileSync('/fixture/manifest.json', JSON.stringify(manifest));
      return { dry, skip, current, changes: rebuild.changes };
    },
    rustReader,
  );
}

async function main() {
  await prepare();
  await connected('fixture', seed);
  fs.writeFileSync('/fixture/manifest.json', JSON.stringify(manifest));
  for (const name of ['movie', 'anime']) {
    const background = name === 'movie' ? '#c86521' : '#356892';
    await sharp({ create: { width: 1500, height: 1000, channels: 3, background } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile('/fixture/' + name + 'poster');
    await sharp({ create: { width: 4000, height: 2200, channels: 3, background } })
      .png()
      .toFile('/fixture/' + name + 'backdrop');
  }
  const small = await sharp({
    create: { width: 1279, height: 720, channels: 3, background: 'red' },
  })
    .png()
    .toBuffer();
  Object.assign(process.env, {
    MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
    TMDB_API_KEY: 'fixture-only-key',
    MEDIA_ENGINE_SHIKIMORI_USER_AGENT: 'yaneMedia',
  });
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, 'https://' + req.headers.host);
    if (
      u.hostname === 'image.tmdb.org' ||
      u.pathname.startsWith('/uploads/') ||
      u.pathname.startsWith('/system/')
    ) {
      if (limited && u.hostname === 'image.tmdb.org') {
        limited = false;
        limitedPath = u.pathname;
        retryAt = Date.now() + 1900;
        res.writeHead(429, { 'Retry-After': '2' });
        return res.end();
      }
      if (limitedPath === u.pathname) {
        assert.ok(Date.now() >= retryAt);
        limitedPath = undefined;
      }
      const a = image(u);
      res.setHeader('content-type', a.contentType);
      return res.end(broken && u.pathname.startsWith('/system/') ? small : a.bytes);
    }
    let body = '';
    for await (const part of req) body += part;
    const r = metadata(u, body ? JSON.parse(body) : undefined);
    if (incomplete && u.pathname === '/3/movie/1') {
      incomplete = false;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ...(await r.json()), backdrop_path: null }));
    }
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  server.listen(process.env.MEDIA_EGRESS_SOCKET);
  await once(server, 'listening');
  try {
    for (const mode of ['home', 'public']) {
      const nest = await scenario(mode, true);
      const rust = await scenario(mode, false);
      assert.deepEqual(rust, nest);
      console.log(mode, 'sync, rebuild, resume, lock, rollback, cache, aliases and WebP OK');
    }
  } finally {
    server.close();
  }
}
main();
