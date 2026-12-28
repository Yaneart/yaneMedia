const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { run } = require('./catalog.cjs');
const { prepare, connected } = require('./postgres.cjs');
const { seed, hash } = require('./catalog-fixture.cjs');
const sharp = require('sharp');
const { answer } = require('./external-fetch.cjs');
const base = 'http://127.0.0.1:3100';
const image = (name, kind = 'external', width = '') =>
  '/api/v1/media/artwork/' +
  kind +
  '?url=' +
  encodeURIComponent('https://image.tmdb.org/t/p/w500/' + name + '.png') +
  '&width=' +
  width;
const calls = () =>
  fs
    .readFileSync('/fixture/calls', 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((s) => (s.startsWith('{') ? JSON.parse(s).path : s));
async function request(path, method = 'GET', agent = 'Mozilla/5.0') {
  const r = await fetch(base + path, {
    method,
    headers: {
      Accept:
        agent === 'Mozilla/5.0' && !path.startsWith('/api/')
          ? 'text/html,application/xhtml+xml,*/*;q=0.8'
          : '*/*',
      'User-Agent': agent,
      Cookie: 'session=private-token',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  const headers = Object.fromEntries(r.headers);
  for (const k of ['date', 'connection', 'keep-alive', 'x-powered-by']) delete headers[k];
  if (headers.vary) headers.vary = headers.vary.split(', ').sort().join(', ');
  const bytes = Buffer.from(await r.arrayBuffer());
  const body = headers['content-type']?.startsWith('image/') ? hash(bytes) : bytes.toString();
  assert.doesNotMatch(body, /private-token|fixture-only-key|Hidden/);
  const row = { path, method, status: r.status, headers, body };
  if (headers['content-type'] === 'image/webp' && method === 'GET') {
    const { width, height } = await sharp(bytes).metadata();
    row.size = [width, height];
  }
  return row;
}
async function record(db) {
  const rows = [];
  async function get(...args) {
    const r = await request(...args);
    rows.push(r);
    return r;
  }
  for (const p of [
    '/robots.txt',
    '/sitemap.xml',
    '/',
    '/movies',
    '/series',
    '/anime',
    '/collections/editorial-picks',
    '/releases',
    '/schedule',
    '/MOVIES/?q=x',
    '/media/north',
    '/media/imdb%3Att0000001?episode=3&season=2',
    '/media/legacy',
    '/media/north?share=telegram',
    '/media/none',
    '/media/remote',
    '/media/remote?share=telegram',
    '/media/partial',
    '/media/missing',
    '/unknown',
  ]) {
    const page = await get(p);
    if (p === '/media/missing' || p === '/media/partial') assert.equal(page.status, 503);
    if (p === '/media/remote') assert.match(page.body, /artwork\/external/);
    if (page.status === 200) assert.equal((await get(p, 'GET', 'Googlebot')).body, page.body);
    await get(p, 'HEAD');
  }
  for (const p of [
    '/movies?q=',
    '/anime?country=JP',
    '/releases?period=upcoming',
    '/schedule?favorites=1',
    '/profile',
    '/history',
    '/favorites',
    '/admin',
    '/u/private-token',
    '/reviews/private-token',
    '/reset-password?token=private-token',
  ]) {
    const page = await get(p);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.match(page.body, /noindex, follow/);
    assert.doesNotMatch(page.body, /canonical|\/media\/north/);
  }
  assert.match((await get('/media/north', 'GET', 'TelegramBot')).body, /assets\/poster\//);
  assert.match((await get('/media/north')).body, /assets\/backdrop\//);
  await db.query("update media_catalog_items set title='Changed' where title='South'");
  assert.doesNotMatch((await get('/movies')).body, /Changed/);
  fs.writeFileSync('/fixture/offline', '');
  assert.equal((await get('/')).status, 503);
  await get('/robots.txt');
  fs.unlinkSync('/fixture/offline');
  fs.writeFileSync('/fixture/calls', '');
  await get(image('north'));
  await get(image('north'), 'HEAD');
  for (const width of [96, 192, 384, 512, '096', 513]) await get(image('north', 'poster', width));
  for (const width of [640, 1280, 1920, 2560, 960]) await get(image('north', 'backdrop', width));
  assert.equal((await get(image('north', 'poster', 192))).status, 200);
  assert.equal(calls().length, 1);
  for (const p of [
    image('north') + '&url=x',
    image('north').replace('https', 'http'),
    image('north').replace('image.tmdb.org', 'localhost'),
    image('north').replace('w500', '..%2F..'),
    image('north', 'poster', 192) + '&width=96',
  ])
    assert.equal((await get(p)).status, 404);
  for (const format of ['jpeg', 'webp', 'avif', 'gif']) {
    const r = await get(image(format));
    assert.equal(r.headers['content-type'], 'image/' + format);
  }
  assert.deepEqual((await get(image('jpeg', 'poster', 192))).size, [192, 384]);
  for (const kind of ['poster', 'backdrop']) {
    assert.equal((await get(image('pixels', kind, kind === 'poster' ? 192 : 640))).status, 502);
  }
  for (const name of [
    'redirect',
    'denied',
    'bad',
    'mime',
    'missing',
    'large',
    'limit',
    'cold',
    'north',
  ])
    await get(image(name));
  assert.equal(rows.at(-2).status, 503);
  assert.equal(rows.at(-1).status, 200);
  return { rows, files: fs.readdirSync('/fixture/media/external').sort() };
}
async function main() {
  await prepare();
  const input = { create: { width: 40, height: 80, channels: 3, background: '#249ade' } };
  for (const format of ['webp', 'avif', 'gif']) {
    await sharp(input)
      .toFormat(format)
      .toFile('/fixture/' + format);
  }
  await sharp({ create: { ...input.create, width: 1800, height: 900 } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toFile('/fixture/jpeg');
  await sharp({ create: { ...input.create, width: 3500, height: 3000 } })
    .png()
    .toFile('/fixture/pixels');
  await connected('fixture', async (db) => {
    await seed(db);
    await db.query(
      "insert into media_works(media_ref,type,slug) values ('work_00000000-0000-4000-8000-000000000009','movie','partial')",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) values ('imdb','tt0000009','work_00000000-0000-4000-8000-000000000009'),('tmdb','9','work_00000000-0000-4000-8000-000000000009')",
    );
    await db.query(
      "insert into media_works(media_ref,type,slug) values ('work_00000000-0000-4000-8000-000000000007','movie','missing'),('work_00000000-0000-4000-8000-000000000006','movie','remote')",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('missing','remote')",
    );
    await db.query(
      "update media_catalog_items set title='A <B> & C', short_description=repeat('A & B ',45) where title='North'",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('north','south')",
    );
  });
  Object.assign(process.env, {
    PAGES_FIXTURE: '1',
    EXTERNAL_FIXTURE: '1',
    MEDIA_EGRESS_SOCKET: '/fixture/providers.sock',
    SEO_TEMPLATE_URL: 'http://127.0.0.1:3111/index.html',
    TMDB_API_KEY: 'fixture-only-key',
  });
  fs.writeFileSync('/fixture/clock', String(Date.parse('2026-01-01T12:30:00Z')));
  const template = createServer((req, res) => {
    assert.equal(req.headers.cookie, undefined);
    if (fs.existsSync('/fixture/offline')) res.statusCode = 503;
    res.end(fs.readFileSync('/template.html'));
  });
  const held = new Map();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'https://' + req.headers.host);
    fs.appendFileSync('/fixture/calls', url.pathname + '\n');
    if (url.pathname.includes('/hold')) {
      held.set(url.pathname, res);
      res.on('close', () => held.delete(url.pathname));
      return;
    }
    const r = answer(url);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  template.listen(3111, '127.0.0.1');
  server.listen(process.env.MEDIA_EGRESS_SOCKET);
  await once(server, 'listening');
  try {
    for (const mode of ['home', 'public']) {
      fs.writeFileSync('/fixture/calls', '');
      process.env.SEO_TEMPLATE_URL = 'http://127.0.0.1:3111/index.html';
      process.env.MEDIA_EGRESS_SOCKET = '/fixture/providers.sock';
      const nest = await run(mode, mode + '_1', record);
      const rust = await run(mode, mode + '_2', record, true);
      for (const [i, row] of nest.rows.entries()) assert.deepEqual(rust.rows[i], row);
      assert.deepEqual(rust.files, nest.files);
      delete process.env.SEO_TEMPLATE_URL;
      await run(
        mode,
        mode + '_disk',
        async () => {
          fs.writeFileSync('/fixture/calls', '');
          for (const p of ['/', '/sitemap.xml', '/robots.txt', '/media/north']) {
            for (const method of ['GET', 'HEAD'])
              assert.equal((await request(p, method)).status, 404);
          }
          assert.equal(
            (await request(image('north'))).body,
            nest.rows.find((r) => r.path === image('north')).body,
          );
          assert.deepEqual(calls(), []);
          async function wait(test) {
            for (let i = 0; i < 300; i++) {
              if (test()) return;
              await sleep(10);
            }
            assert.fail('held requests: ' + [...held.keys()]);
          }
          const first = new AbortController();
          const client = fetch(base + image('hold'), { signal: first.signal });
          await wait(() => held.size === 1);
          const others = [
            request(image('hold')),
            request(image('hold', 'poster', 96)),
            request(image('hold', 'poster', 96)),
          ];
          await sleep(100);
          first.abort();
          await assert.rejects(client, { name: 'AbortError' });
          await sleep(50);
          assert.equal(calls().length, 1);
          const res = held.values().next().value;
          res.setHeader('Content-Type', 'image/png');
          res.end(
            fs.readFileSync(
              '/fixture/originals/posters/' + fs.readdirSync('/fixture/originals/posters')[0],
            ),
          );
          const responses = await Promise.all(others);
          assert.ok(responses.every((r) => r.status === 200));
          assert.deepEqual(responses[1], responses[2]);
          await wait(() => !held.size);
          const active = new AbortController();
          const queued = new AbortController();
          const start = (i, controller) =>
            fetch(base + image('hold' + i), { signal: controller.signal });
          const pending = Array.from({ length: 6 }, (_, i) => start(i, active));
          await wait(() => held.size === 6);
          for (let i = 6; i < 55; i++) pending.push(start(i, queued));
          const done = Promise.allSettled(pending);
          const full = await Promise.race([...pending, sleep(4000, null, { ref: false })]);
          assert.equal(full?.status, 503);
          assert.match(await full.text(), /queue full/);
          await wait(() => held.size === 6);
          queued.abort();
          await sleep(100);
          active.abort();
          await done;
          await wait(() => !held.size);
          assert.equal(calls().length, 7);
          assert.equal((await request(image('recovered'))).status, 200);
          return calls();
        },
        true,
        true,
      );
      delete process.env.MEDIA_EGRESS_SOCKET;
      await run(
        mode,
        mode + '_disabled',
        async () => {
          const result = await request(image('north'));
          assert.equal(result.status, 404);
          return result;
        },
        true,
        true,
      );
      console.log(mode, nest.rows.length, 'SEO and artwork responses match');
    }
  } finally {
    template.close();
    server.close();
  }
}
main();
