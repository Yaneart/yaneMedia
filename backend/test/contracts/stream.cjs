const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { streamMediaAvailability } = require('/web.cjs');
const base = 'http://127.0.0.1:18180/api/v1/media/';
const gate = '/fixture/hold';
async function wait(check) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await sleep(10);
  }
  throw Error('Timeout: ' + check);
}
async function proxy() {
  process.env.STREAM_FIXTURE = '1';
  const log = fs.openSync('/output/caddy.log', 'w');
  const child = spawn('caddy', ['run', '--config', 'test/contracts/Caddyfile'], {
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  await wait(() =>
    fetch(base).then(
      (r) => r.status === 502,
      () => false,
    ),
  );
  return child;
}
let waiting = 0;
async function hold(url, res) {
  const gate = require('./stream-gate.cjs')(url);
  if (!gate || !fs.existsSync(gate)) return false;
  waiting++;
  try {
    while (fs.existsSync(gate) && !res.destroyed) await sleep(5);
    return res.destroyed;
  } finally {
    waiting--;
  }
}
const phase = (name) => fs.writeFileSync('/fixture/phase', name);
const lock = () => fs.writeFileSync(gate, '');
const release = () => fs.rmSync(gate, { force: true });
const normalized = (value) =>
  JSON.parse(
    JSON.stringify(value, (k, v) => (['checkedAt', 'expiresAt'].includes(k) ? 'time' : v)),
  );
async function record(name) {
  const rust = name.endsWith('rust');
  const trace = [];
  const call = async (agent, options = {}, key = 'north', onProgress = () => {}) => {
    const frames = [];
    const fetchHTTP = global.fetch;
    let wire;
    // Capture exactly the fetch started synchronously by the Web client.
    global.fetch = async (url, init) => {
      assert.equal(init.headers.Accept, 'text/event-stream');
      const res = await fetchHTTP(url, {
        ...init,
        headers: { ...init.headers, 'user-agent': agent, 'last-event-id': '99' },
      });
      wire = res
        .clone()
        .text()
        .catch(() => null);
      if (!res.ok) assert.equal(res.headers.get('cache-control'), 'no-store');
      if (res.ok) {
        assert.equal(res.headers.get('connection'), null);
        for (const [k, v] of Object.entries({
          'content-type': 'text/event-stream',
          'cache-control': 'private, no-cache, no-store, must-revalidate, max-age=0, no-transform',
          pragma: 'no-cache',
          expire: '0',
          'x-accel-buffering': 'no',
        }))
          assert.equal(res.headers.get(k), v, k);
      }
      return res;
    };
    const result = streamMediaAvailability(
      key,
      { signal: AbortSignal.timeout(15000), ...options },
      (frame) => {
        frames.push(frame);
        onProgress(frame);
      },
    );
    global.fetch = fetchHTTP;
    const error = await result.then(
      () => null,
      (e) => e,
    );
    const raw = await wire;
    if (error?.name === 'AbortError') return { frames, error };
    if (error && !error.status && !/invalid JSON/.test(error.message)) throw error;
    if (!raw) throw error ?? Error('empty body');
    assert.doesNotMatch(raw, /fixture-only-key/);
    if (!error?.status) {
      const ids = [...raw.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
      assert.deepEqual(
        ids,
        Array.from({ length: frames.length + Number(!!error) }, (_, i) => i + 1),
      );
      if (error) assert.match(raw, /event: error/);
    }
    if (!error) {
      assert.deepEqual(
        frames.map((f) => f.state),
        [...frames.slice(1).map(() => 'pending'), 'complete'],
      );
      const dto = raw
        .trim()
        .split('\n\n')
        .map((s) => JSON.parse(s.split('data: ')[1]));

      const path =
        key + '/availability' + (options.episodeNumber ? '?' + new URLSearchParams(options) : '');
      const ordinary = await fetchHTTP(base + path, { headers: { 'user-agent': agent } }).then(
        (r) => r.json(),
      );
      assert.deepEqual(normalized(dto.at(-1).availability), normalized(ordinary.data));
      trace.push(normalized(dto));
    } else trace.push([error.status ?? 200, raw.trim()]);
    return { frames, error };
  };
  phase('normal');
  assert.equal((await call('invalid', { seasonNumber: 1 })).error.status, 400);
  assert.match((await call('invalid-ref', {}, 'unknown-work')).error.message, /invalid JSON/);
  assert.match((await call('missing', {}, 'imdb:tt0000008')).error.message, /invalid JSON/);
  assert.deepEqual(trace.at(-1), [200, 'event: error\nid: 1\ndata: Media not found']);
  phase('down');
  assert.match((await call('outage')).error.message, /invalid JSON/);
  phase('normal');
  lock();
  const first = await call('first', {}, 'north', (frame) => {
    if (frame.state === 'pending' && frame.availability.sources[0]?.kind === 'embed') release();
  });
  assert.deepEqual(
    first.frames.map((f) => f.availability.sources.map((s) => s.kind)),
    [['embed'], ['embed', 'mp4', 'mp4'], ['embed', 'mp4', 'mp4']],
  );
  phase('down');
  assert.equal((await call('restore')).frames[0].availability.sources[0].kind, 'embed');
  phase('normal');
  const direct = await fetch('http://127.0.0.1:3100/api/v1/media/north/availability/stream');
  assert.equal(direct.headers.get('connection'), 'keep-alive');
  await direct.text();
  const cancel = new AbortController();
  const unopened = streamMediaAvailability('north', { signal: cancel.signal }, assert.fail);
  cancel.abort();
  await assert.rejects(unopened, { name: 'AbortError' });
  for (const before of [true, false]) {
    fs.writeFileSync('/fixture/calls', '');
    lock();
    if (before) fs.writeFileSync('/fixture/collaps', '');
    const controller = new AbortController();
    let seen = 0;
    const aborted = call(
      'abort' + before,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) },
      'north',
      () => seen++,
    );
    await wait(() =>
      rust
        ? waiting === (before ? 2 : 1)
        : fs.readFileSync('/fixture/calls', 'utf8').includes('waiting'),
    );
    let neighbor;
    if (!before) {
      await wait(() => seen === 1);
      let started = false;
      neighbor = call('neighbor', {}, 'north', () => {
        started = true;
      });
      await wait(() => started && (!rust || waiting === 2));
    }
    controller.abort();
    assert.equal((await aborted).error.name, 'AbortError');
    assert.equal(seen, Number(!before));
    if (rust) await wait(() => waiting === Number(!before));
    fs.rmSync('/fixture/collaps', { force: true });
    release();
    if (neighbor) assert.equal((await neighbor).frames.at(-1).state, 'complete');
  }
  lock();
  assert.equal((await call('abortfalse', {}, 'north', release)).frames.at(-1).state, 'complete');
  lock();
  const slow = await fetch(base + 'north/availability/stream', {
    headers: { 'user-agent': 'slow' },
    signal: AbortSignal.timeout(10000),
  });
  await sleep(100);
  const reader = slow.body.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    if (Buffer.concat(chunks).includes('\n\n')) release();
    await sleep(50);
  }
  const events = Buffer.concat(chunks).toString().trim().split('\n\n');
  assert.deepEqual(
    events.map((s) => JSON.parse(s.split('data: ')[1]).state),
    ['pending', 'pending', 'complete'],
  );
  // Replay the real first frame with a truncated response.
  const original = global.fetch;
  global.fetch = async () => new Response(events[0] + '\n\n');
  const truncated = streamMediaAvailability('north', {}, (frame) =>
    assert.equal(frame.state, 'pending'),
  );
  global.fetch = original;
  await assert.rejects(truncated, /ended before completion/);
  phase('progress');
  fs.writeFileSync('/fixture/collaps', '');
  fs.writeFileSync('/fixture/second', '');
  const change = await call('change', {}, 'north', (frame) => {
    if (frame.availability.degraded) fs.rmSync('/fixture/second', { force: true });
    else fs.rmSync('/fixture/collaps', { force: true });
  });
  assert.deepEqual(
    change.frames.map((f) => [f.state, f.availability.degraded]),
    [
      ['pending', false],
      ['pending', true],
      ['pending', true],
      ['complete', true],
    ],
  );
  assert.deepEqual(change.frames[0].availability.sources, change.frames[1].availability.sources);
  phase('combined');
  const anime = await call(
    'anime',
    { seasonNumber: 1, episodeNumber: 13, absoluteEpisodeNumber: 13 },
    'moon13',
  );
  assert.equal(
    anime.frames.at(-1).availability.episodes[0].sources[0].url,
    'https://cdn.test/13.m3u8',
  );
  return trace;
}
module.exports = { hold, record, proxy, blocked: () => waiting > 0 };
