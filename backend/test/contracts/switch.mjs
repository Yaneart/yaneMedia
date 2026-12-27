import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { once } from 'node:events';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const [app, dir, port, mode, suite, db] = process.argv.slice(2);
const origin = 'http://127.0.0.1:' + port;
const api = 'http://127.0.0.1:18180';
const docker = (...args) =>
  execFileSync('docker', ['exec', ...args], {
    encoding: 'utf8',
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
const inside = (...args) => docker(app, ...args).trim();
const node = (file, ...args) => inside('node', 'test/contracts/' + file + '.mjs', ...args);
const reload = (owner) =>
  inside('env', 'PILOT=' + owner, 'caddy', 'reload', '--config', 'test/contracts/Caddyfile');

// Expose only the two test listeners from the networkless namespace.
async function bridge(port, name) {
  const server = createServer((client) => {
    const upstream = connect(dir + '/' + name);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
const servers = [await bridge(18180, 'api'), await bridge(15173, 'web')];
const browser = await chromium.launch();
let baseline;
let original, variant, initialPaths;
async function check(owner) {
  const log = () => inside('cat', '/fixture/axum.log');
  const before = owner === 'axum' ? log().length : 0;
  const page = await browser.newPage({
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 1200 },
  });
  const responses = new Map();
  page.on('response', (r) => responses.set(r.url(), r));
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) =>
    [origin, api].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.goto(origin);
  const cards = page.locator('img[src*="/media/assets/"]');
  await cards.last().scrollIntoViewIfNeeded({ timeout: 5000 });
  const paths = await cards.evaluateAll(async (images) =>
    Promise.all(
      images.map(async (img) => {
        await img.decode();
        return img.currentSrc;
      }),
    ),
  );
  await page.close();
  assert.deepEqual(errors, []);
  console.log(owner, paths);
  initialPaths ??= paths;
  assert.deepEqual(paths, initialPaths);
  original = paths
    .find((url) => url.startsWith(api + '/api/v1/media/assets/poster/') && url.endsWith('.jpg'))
    ?.slice(api.length);
  variant = paths
    .find(
      (url) => url.startsWith(api + '/api/v1/media/assets/poster/') && url.includes('/card-v1/'),
    )
    ?.slice(api.length);
  const backdrop = paths
    .find((url) => url.startsWith(api + '/api/v1/media/assets/backdrop/') && url.endsWith('.jpg'))
    ?.slice(api.length);
  assert.ok(original && variant && backdrop);
  for (const [path, target] of [
    [backdrop, owner],
    [original, owner],
    [variant, 'nest'],
  ]) {
    const response = responses.get(api + path);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['x-pilot-owner'], target);
  }
  if (owner === 'axum') {
    const entries = log().slice(before);
    for (const path of [original, backdrop])
      assert.ok(entries.includes('Axum GET ' + path + ' 200'), entries);
    assert.ok(!entries.includes('/card-v1/'));
  }
  console.log(
    inside(
      'env',
      'PILOT_ORIGIN=' + origin,
      'PILOT_OWNER=' + owner,
      'node',
      'test/contracts/http.mjs',
      api,
    ),
  );
  const metrics = JSON.parse(node('probe', origin, owner, original, variant));
  console.log(JSON.stringify(metrics));
  baseline ??= metrics;
  if (
    metrics.p95 > baseline.p95 + Math.max(2, baseline.p95 / 2) ||
    metrics.nest + metrics.axum > baseline.nest + 64
  ) {
    console.error('Performance limit exceeded', owner);
    process.exitCode = 1;
  }
}
async function runOriginal() {
  console.log(
    inside(
      'env',
      'PILOT_ORIGIN=' + origin,
      'node',
      'test/contracts/http.mjs',
      'http://127.0.0.1:3100',
      '--nest-' + mode,
    ),
  );
  await check('nest');
  docker(
    '-d',
    app,
    'sh',
    '-ec',
    'echo $$ >/fixture/axum.pid; exec env -i PORT=3200 MEDIA_ASSETS_ROOT=/fixture/media FRONTEND_ORIGIN=' +
      origin +
      ' /axum 2>/fixture/axum.log',
  );
  console.log(
    inside(
      'env',
      'PILOT_ORIGIN=' + origin,
      'node',
      'test/contracts/http.mjs',
      'http://127.0.0.1:3200',
      '--axum',
    ),
  );
  reload('axum');
  try {
    await check('axum');
    inside(
      'sh',
      '-ec',
      'kill -TERM $(cat /fixture/axum.pid); timeout 5 sh -c "until grep -q stopped /fixture/axum.log; do sleep .05; done"',
    );
    console.log(node('probe', origin, 'down', original, variant));
  } finally {
    reload('nest');
  }
  await check('nest');
}
try {
  if (suite === 'catalog') {
    const { runCatalog } = await import('./switch-catalog.mjs');
    await runCatalog({ browser, origin, api, app, db, mode, port, inside, docker, reload });
  } else await runOriginal();
} finally {
  await browser.close();
  for (const server of servers) server.close();
}
