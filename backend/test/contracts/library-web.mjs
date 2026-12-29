import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const dir = process.argv[2];

const browser = await chromium.launch();
const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
const origin = 'http://localhost:5173';
const a = 'a@example.org',
  b = 'b@example.org';
async function check(name) {
  const script = readFileSync(dir + '/' + name.split('_')[0] + '.js');
  const socketPath = dir + '/' + name + '.sock';
  for (let i = 0; !existsSync(socketPath); i++) {
    assert(i < 400, name);
    await wait(100);
  }
  function send(path, method = 'GET', headers = {}, data) {
    return new Promise((resolve, reject) => {
      request({ socketPath, path, method, headers, agent: false }, async (res) => {
        let body = '';
        res.setEncoding('utf8');
        for await (const chunk of res) body += chunk;
        const headers = { ...res.headers };
        if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'][0];
        resolve({ status: res.statusCode, body, headers });
      })
        .on('error', reject)
        .end(data);
    });
  }
  const state = async () => JSON.parse((await send('/state')).body);
  const initial = [['owner_a', 'progress', '2', 77]];
  assert.deepEqual(await state(), initial);
  let fault = 'deny';
  let held = 0;
  let dropped = 0;
  const barrier = Promise.withResolvers();
  async function device(ref, context) {
    const page = await (context ?? (await browser.newContext())).newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => console.error(e));
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<body><script type="module" src="/web.js"></script>',
        });
      if (url.pathname === '/web.js')
        return route.fulfill({ contentType: 'application/javascript', body: script });
      const path = url.pathname.slice('/api/v1'.length);
      const headers = await req.allHeaders();
      const write = req.method() !== 'GET' && !path.startsWith('/auth/');
      const action = ref && write ? fault : null;
      if (action === 'deny') delete headers['x-yanemedia-csrf'];
      const res = await send(path, req.method(), headers, req.postDataBuffer());
      assert.equal(res.status, action === 'deny' ? 403 : 200, path + ' ' + res.body.slice(0, 100));
      if (name.endsWith('2') && !path.startsWith('/auth/'))
        assert.equal(res.headers['x-pilot-owner'], 'axum');
      if (action === 'hold') {
        held++;
        await barrier.promise;
      }
      if (action === 'drop') {
        dropped++;
        return route.abort();
      }
      await route.fulfill(res);
    });
    if (ref)
      await page.addInitScript(
        ([queued, mediaRef, duplicate, local]) => {
          if (sessionStorage.seed) return;
          sessionStorage.seed = '1';
          const store = (key, value) =>
            localStorage.setItem('yanemedia-' + key, JSON.stringify({ version: 2, ...value }));
          const date = new Date().toISOString();
          store('favorites', { mediaRefs: [mediaRef] });
          store('opening-history', {
            entries: [mediaRef, duplicate].map((mediaRef) => ({ mediaRef, openedAt: date })),
          });
          store('continue-watching', {
            entries: [queued, mediaRef, duplicate, local].map((mediaRef) => ({
              mediaRef,
              mediaSnapshot: { title: 'Movie' },
              episode: null,
              sourceRef: mediaRef === local ? 'local-torrent' : 'direct',
              positionSeconds: 12,
              durationSeconds: 100,
              updatedAt: date,
            })),
          });
        },
        [work(4), work(ref), work(2), work(5)],
      );
    await page.goto(origin);
    await page.waitForFunction(() => window.library?.owner === 'guest');
    return page;
  }
  async function login(page, email) {
    await page.evaluate((email) => window.library.login(email), email);
    await page.waitForFunction(
      (email) => window.library.owner === email && window.library.ready,
      email,
    );
  }
  const failed = (page) => page.waitForFunction(() => window.library.errors.every(Boolean));
  const page = await device(1);
  await login(page, a);
  await failed(page);
  assert.deepEqual(await state(), initial);
  fault = 'drop';
  await page.evaluate(() => window.library.retry());
  for (let i = 0; dropped < 3; i++) {
    assert(i < 100);
    await wait(50);
  }
  await failed(page);
  const partial = [
    ['owner_a', 'favorites', '1', 0],
    ['owner_a', 'history', '2', 0],
    ['owner_a', 'progress', '1', 12],
    ...initial,
  ];
  assert.deepEqual(await state(), partial);
  const other = await device();
  // Simulate quota exhaustion between reading guest data and claiming it.
  await other.evaluate(
    (ref) =>
      localStorage.setItem('yanemedia-favorites', JSON.stringify({ version: 2, mediaRefs: [ref] })),
    work(5),
  );
  await other.reload();
  await other.waitForFunction(
    () => window.library?.owner === 'guest' && window.library.favorites.length === 1,
  );
  await other.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    };
  });
  await login(other, a);
  assert.deepEqual(
    await other.evaluate(() => JSON.parse(localStorage['yanemedia-favorites']).mediaRefs),
    [work(5)],
  );
  assert.deepEqual(await other.evaluate(() => window.library.favorites), [work(1)]);
  assert.deepEqual(await other.evaluate(() => window.library.progress), [
    [work(1), 12],
    [work(2), 77],
  ]);
  for (const [ref, positionSeconds] of [
    [work(1), 55],
    [work(4), 66],
  ])
    await other.evaluate(
      ([ref, positionSeconds]) =>
        window.library.saveAccountContinueWatching(ref, {
          sourceRef: 'direct',
          episode: null,
          positionSeconds,
          durationSeconds: 100,
        }),
      [ref, positionSeconds],
    );
  assert.deepEqual(await state(), [
    partial[0],
    partial[1],
    ['owner_a', 'progress', '1', 55],
    ...initial,
    ['owner_a', 'progress', '4', 66],
  ]);
  fault = null;
  await page.evaluate(() => window.library.retry());
  await page.waitForFunction(
    () =>
      !Object.keys(localStorage).some((k) => k.includes(':pending:')) &&
      JSON.parse(localStorage['yanemedia-continue-watching']).entries.length === 1,
  );
  await page.waitForLoadState('networkidle');
  const final = [
    partial[0],
    ['owner_a', 'history', '1', 0],
    partial[1],
    ['owner_a', 'progress', '1', 55],
    ...initial,
    ['owner_a', 'progress', '4', 66],
  ];
  assert.deepEqual(await state(), final);
  assert.deepEqual(await page.evaluate(() => window.library.progress), [
    [work(4), 66],
    [work(1), 55],
    [work(2), 77],
  ]);
  assert.deepEqual(
    await page.evaluate(() =>
      JSON.parse(localStorage['yanemedia-continue-watching']).entries.map((e) => [
        e.mediaRef,
        e.sourceRef,
        e.positionSeconds,
      ]),
    ),
    [[work(5), 'local-torrent', 12]],
  );
  const switcher = await device(3);
  const stale = await device(null, switcher.context());
  assert.deepEqual(await stale.evaluate(() => window.library.favorites), [work(3)]);
  fault = 'hold';
  await login(switcher, a);
  for (let i = 0; held < 3; i++) {
    assert(i < 100);
    await wait(50);
  }
  await switcher.evaluate(() => window.library.logout());
  await switcher.waitForFunction(() => window.library.owner === 'guest');
  assert.deepEqual(
    await switcher.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], [[work(5), 12]]],
  );
  fault = null;
  await login(switcher, b);
  await stale.evaluate(() => window.library.refresh());
  await stale.waitForFunction(
    () => window.library.owner === 'b@example.org' && window.library.ready,
  );
  assert.deepEqual(
    await stale.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], []],
  );
  barrier.resolve();
  await switcher.waitForLoadState('networkidle');
  const snapshot = await state();
  assert.deepEqual(
    await switcher.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], []],
  );
  assert.deepEqual(
    snapshot.filter((row) => row[0] === 'owner_b'),
    [],
  );
  assert.deepEqual(
    snapshot.filter((row) => row[2] !== '3'),
    final,
  );
  await switcher.reload();
  await switcher.waitForFunction(
    () => window.library?.owner === 'b@example.org' && window.library.ready,
  );
  assert.deepEqual(
    await switcher.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], []],
  );
  await switcher.evaluate(() => window.library.logout());
  await login(switcher, a);
  await switcher.waitForFunction(
    () => !Object.keys(localStorage).some((k) => k.includes(':pending:')),
  );
  assert.deepEqual(await state(), [
    final[0],
    ['owner_a', 'favorites', '3', 0],
    final[1],
    final[2],
    ['owner_a', 'history', '3', 0],
    final[3],
    final[4],
    ['owner_a', 'progress', '3', 12],
    final[5],
  ]);
  console.log(name, 'denial, lost response, two devices, switch and recovery passed');
  await send('/done');
  for (const p of [page, other, switcher]) await p.context().close();
}
try {
  for (const mode of ['home', 'public']) for (const copy of [1, 2]) await check(mode + '_' + copy);
} finally {
  await browser.close();
}
