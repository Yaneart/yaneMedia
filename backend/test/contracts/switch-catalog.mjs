import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

async function view(browser, origin, api, owner, route, path, titles) {
  const page = await browser.newPage({
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 1200 },
  });
  page.setDefaultTimeout(6000);
  await page.clock.setFixedTime(new Date('2026-01-01T12:32:00Z'));
  const isMedia = (request) =>
    request.method() === 'GET' && request.url().startsWith(api + '/api/v1/media/');
  const responses = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (isMedia(r.request())) responses.push(r);
  });
  page.on('requestfailed', (request) => {
    if (isMedia(request)) errors.push([request.url(), request.failure()?.errorText]);
  });
  await page.route('**/*', (r) =>
    [origin, api].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort(),
  );
  await page.goto(origin + route);
  const links = page.locator('article a[href^="/media/"]');
  await links.nth(titles.length - 1).waitFor();
  const cards = await links.evaluateAll((nodes) =>
    nodes.map((a) => [a.getAttribute('href'), a.querySelector('p').textContent]),
  );
  assert.deepEqual(
    cards,
    titles.map((title) => ['/media/' + title.split(' ').at(-1).toLowerCase(), title]),
  );
  const images = await page.locator('img[src*="/media/assets/"]').evaluateAll((nodes) =>
    Promise.all(
      nodes.map(async (img) => {
        await img.decode();
        return img.currentSrc;
      }),
    ),
  );
  assert.equal(images.filter((url) => url.includes('/card-v1/')).length, titles.length);
  if (route === '/') assert.ok(images.some((url) => url.includes('/hero-v1/')));
  for (const url of images)
    assert.ok(
      responses.some((r) => r.url() === url),
      url,
    );
  const response = responses.findLast((r) => new URL(r.url()).pathname === '/api/v1/media/' + path);
  assert.ok(response, path);
  const request = response.url();
  const data = await response.json();
  if (route === '/') {
    assert.equal(await page.locator('h1').innerText(), data.data.featured.title);
    assert.equal(
      await page.locator('section:has(h1) a[href^="/media/"]').first().getAttribute('href'),
      '/media/' + data.data.featured.slug,
    );
  }
  await page.close();
  assert.deepEqual(errors, []);
  for (const r of responses) {
    assert.equal(r.status(), 200, r.url());
    assert.equal(r.headers()['x-pilot-owner'], owner, r.url());
  }
  console.log(
    owner,
    route,
    cards.map((c) => c[1]).join(),
    images.map((url) => url.split('.png').at(-1)).join(),
  );
  return { cards, images, request, data };
}

export async function runCatalog({
  browser,
  origin,
  api,
  app,
  db,
  mode,
  port,
  inside,
  docker,
  reload,
}) {
  const name = mode + '_' + port;
  const fixture = (action) =>
    inside(
      'node',
      '-r',
      'ts-node/register/transpile-only',
      'test/contracts/catalog-switch.cjs',
      action,
      name,
    );
  const sql = () =>
    Number(
      docker(
        db,
        'psql',
        '-U',
        'pilot',
        '-d',
        'postgres',
        '-Atc',
        "select coalesce(sum(calls),0) from pg_stat_statements where dbid=(select oid from pg_database where datname='" +
          name +
          "')",
      ),
    );
  async function ready(port) {
    for (let i = 0; i < 120; i++) {
      if (
        (await fetch(api + '/api/v1/health', { signal: AbortSignal.timeout(1000) })
          .then((r) => r.ok)
          .catch(() => false)) &&
        (port === 3100 || inside('cat', '/fixture/axum.log').includes('listening'))
      )
        return;
      await sleep(200);
    }
    throw Error('startup ' + port);
  }
  let state, baseline;
  async function check(owner, fresh) {
    const before = sql();
    const results = [];
    for (const [route, path, titles] of [
      ['/', 'home', ['East', 'North']],
      ['/movies', 'catalog', ['South', 'North']],
      ['/series', 'catalog', ['East']],
      ['/anime', 'catalog', ['West']],
      [
        '/collections/editorial-picks',
        'collections/editorial-picks',
        ['South', 'East', 'West', 'North'],
      ],
    ]) {
      if (fresh && titles.length > 1)
        [titles[0], titles[titles.length - 1]] = [titles.at(-1), titles[0]];
      results.push(
        await view(
          browser,
          origin,
          api,
          owner,
          route,
          path,
          titles.map((t) => (fresh ? 'New ' + t : t)),
        ),
      );
    }
    const browserSql = sql() - before;
    const metrics = JSON.parse(
      inside(
        'node',
        'test/contracts/catalog-probe.mjs',
        origin,
        owner,
        fresh ? 'New North' : 'North',
      ),
    );
    const calls = sql() - before - browserSql;
    console.log(JSON.stringify({ owner, fresh, browserSql, calls, ...metrics }));
    baseline ??= metrics;
    assert.ok(metrics.p95 <= baseline.p95 + Math.max(2, baseline.p95 / 2));
    assert.ok(metrics.nest + metrics.axum <= baseline.nest + 64);
    const registry = JSON.parse(fixture('registry'));
    const added = registry.aliases.filter((a) => a.namespace === 'aniList');
    assert.deepEqual(
      added,
      fresh
        ? [
            {
              namespace: 'aniList',
              value: '991',
              media_ref: registry.works.find((w) => w.slug === 'north').media_ref,
            },
          ]
        : [],
    );
    const current = JSON.stringify({
      ...registry,
      aliases: registry.aliases.filter((a) => a.namespace !== 'aniList'),
    });
    state ??= current;
    assert.equal(current, state);
    return results;
  }
  await ready(3100);
  const old = await check('nest', false);
  const oldPoster = old[1].images[0];
  async function posterBytes(owner) {
    const response = await fetch(oldPoster);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-pilot-owner'), owner);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length);
    return bytes;
  }
  const original = await posterBytes('nest');
  docker(
    '-d',
    app,
    'sh',
    '-ec',
    'echo $$ >/fixture/axum.pid; exec env -i LD_LIBRARY_PATH=/backend/node_modules/@img/sharp-libvips-linux-x64/lib DATABASE_URL=postgresql://pilot:pilot@127.0.0.1:5432/' +
      name +
      ' PORT=3200 MEDIA_ASSETS_ROOT=/fixture/media FRONTEND_ORIGIN=' +
      origin +
      ' /axum 2>/fixture/axum.log',
  );
  await ready(3200);
  reload('catalog');
  let published;
  try {
    assert.deepEqual(await check('axum', false), old);
    fixture('publish');
    published = await check('axum', true);
    assert.notEqual(published[1].images[0], oldPoster);
    assert.deepEqual(await posterBytes('axum'), original);
    inside(
      'sh',
      '-ec',
      'kill -TERM $(cat /fixture/axum.pid); timeout 5 sh -c "until grep -q stopped /fixture/axum.log; do sleep .05; done"',
    );
    for (const path of ['/api/v1/media/home', new URL(old[0].images[0]).pathname])
      assert.equal((await fetch(api + path)).status, 502);
    await ready(3100);
  } finally {
    reload('nest');
  }
  assert.deepEqual(await check('nest', true), published);
  assert.deepEqual(await posterBytes('nest'), original);
}
