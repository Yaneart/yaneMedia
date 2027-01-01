const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { streamMediaAvailability } = require('/web.cjs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { proxy, blocked } = require('./stream.cjs');
const { run } = require('./catalog.cjs');
const { connected } = require('./postgres.cjs');

const origin = 'http://127.0.0.1:18180';
const base = origin + '/api/v1/media/';
const gate = '/fixture/hold';
async function request(path, status = path === 'summaries/resolve' ? 201 : 200) {
  const res = await fetch(path.startsWith('/') ? origin + path : base + path, {
    signal: AbortSignal.timeout(10000),
    headers: { accept: path === '/movies' ? 'text/html' : '*/*' },
    ...(path === 'summaries/resolve' && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaRefs: ['imdb:tt0000001'] }),
    }),
  });
  assert.equal(res.status, status, path);
  if (res.headers.get('content-type')?.includes('json')) return (await res.json()).data;
  return Buffer.from(await res.arrayBuffer());
}
async function measure(db, child, label) {
  const http = [],
    first = [],
    complete = [];
  await db.query('select pg_stat_statements_reset()');
  for (let n = 0; n < 20; n++) {
    const start = performance.now();
    await request('north');
    http.push(performance.now() - start);
    const t = performance.now();
    let end;
    await streamMediaAvailability('north', { signal: AbortSignal.timeout(10000) }, (frame) => {
      if (first.length === n && frame.availability.sources.length)
        first.push(performance.now() - t);
      end = frame;
    });
    assert.equal(end.state, 'complete');
    assert.ok(end.availability.sources.some((s) => s.kind === 'mp4'));
    complete.push(performance.now() - t);
  }
  assert.equal(first.length, 20);
  const p95 = (xs) => +xs.sort((a, b) => a - b)[18].toFixed(2);
  const queries =
    await db.query(`select calls,query from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
    and query not like '%pg_stat_statements%' order by calls desc`);
  fs.writeFileSync('/output/' + label + '.sql.json', JSON.stringify(queries.rows, null, 2));
  const {
    rows: [stats],
  } = await db.query(`select sum(calls)::int calls,round(sum(total_exec_time)::numeric,2) sql_ms
    from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and query not like '%pg_stat_statements%'`);
  return {
    http: p95(http),
    first: p95(first),
    complete: p95(complete),
    rssKiB: Number(
      fs.readFileSync('/proc/' + child.pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1],
    ),
    ...stats,
  };
}
async function interrupt(child, rust) {
  fs.writeFileSync(gate, '');
  const abort = new AbortController();
  let seen = 0;
  try {
    const http = global.fetch;
    global.fetch = (url, init) =>
      http(url, { ...init, headers: { ...init.headers, 'user-agent': 'Interrupt/1' } });
    const pending = streamMediaAvailability(
      'north',
      { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]) },
      (frame) => {
        assert.equal(frame.state, 'pending');
        seen++;
      },
    );
    global.fetch = http;
    const aborted = assert.rejects(pending, { name: 'AbortError' });

    const waiting = () =>
      rust ? blocked() : fs.readFileSync('/fixture/calls', 'utf8').includes('waiting');
    for (let i = 0; !seen || !waiting(); i++) {
      assert.ok(i < 300, 'pending stream ' + rust + ' ' + seen);
      await Promise.race([sleep(10), aborted]);
    }
    const exited = rust && once(child, 'exit');
    if (rust) {
      child.kill('SIGTERM');
      await sleep(50);
      assert.equal(child.exitCode, null);
    }
    abort.abort();
    await aborted;
    if (rust) {
      await Promise.race([exited, sleep(3000, 0, { ref: false })]).then((result) =>
        assert.deepEqual(result, [0, null]),
      );
      await request('north', 502);
    }
  } finally {
    fs.rmSync(gate, { force: true });
  }
}
module.exports = async ({ cli, cleanup, snapshot }) => {
  Object.assign(process.env, {
    EXTERNAL_FIXTURE: '1',
    PAGES_FIXTURE: '1',
    SEO_TEMPLATE_URL: 'http://127.0.0.1:8081/index.html',
    YANEMEDIA_RELEASE_WARMUP: '1',
    COLLAPS_API_KEY: 'fixture-only-key',
  });
  await connected('fixture', (db) => db.query('create extension pg_stat_statements'));
  const caddy = await proxy();
  try {
    const mode = 'public';
    const name = mode + '_1',
      command = cli(name);
    let current, oldUrl, oldBytes;
    for (const owner of ['nest', 'rust', 'rollback']) {
      const rust = owner === 'rust',
        restart = owner !== 'nest';
      fs.writeFileSync('/fixture/calls', '');
      fs.writeFileSync('/fixture/requests', '');
      await run(
        mode,
        name,
        async (db, child) => {
          const log = rust ? '/fixture/requests' : '/fixture/calls';
          for (let i = 0; !fs.readFileSync(log, 'utf8').includes('/3/discover/tv'); i++) {
            assert.ok(i < 200, 'release warmup ' + owner);
            await sleep(20);
          }
          if (restart) assert.deepEqual(await snapshot(db), current);
          else {
            oldUrl = (await request('catalog?type=movie')).items[0].poster.url;
            oldBytes = await request(oldUrl);
          }
          assert.deepEqual(await request(oldUrl), oldBytes);
          assert.equal((await request('catalog/south')).title, 'South');
          const { stdout } = await promisify(execFile)(
            process.execPath,
            ['/probes/probe-discovery.mjs'],
            {
              env: { ...process.env, DISCOVERY_PROBE_BASE_URL: origin + '/api/v1' },
            },
          );
          fs.writeFileSync('/output/' + mode + '-' + owner + '.discovery', stdout);
          assert.deepEqual(
            stdout
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line).status),
            Array(6).fill(200),
          );
          for (const path of [
            'search?query=North&type=movie',
            'kids/search?query=North',
            'kids/details/north',
            'summaries/resolve',
            'north/recommendations',
            'releases?type=series&period=schedule',
            'north/availability',
          ])
            await request(path);
          const image = 'url=' + encodeURIComponent('https://image.tmdb.org/t/p/w500/north.png');
          for (const query of ['external?', 'poster?width=192&', 'backdrop?width=640&'])
            await request('artwork/' + query + image);
          assert.match((await request('/movies')).toString(), /<title>/);
          await request('north/availability?seasonNumber=1', 400);
          const metrics = await measure(db, child, mode + '-' + owner);
          console.log(mode, owner, JSON.stringify(metrics));
          const report = await command(rust, ...(restart ? ['--rebuild'] : []));
          assert.equal(report.skipped, false);
          await request('kids');
          await cleanup(db, command, rust);
          const after = await snapshot(db);
          if (current) assert.deepEqual(after, current);
          current = after;
          assert.deepEqual(await request(oldUrl), oldBytes);
          assert.equal((await request('catalog/legacy')).title, 'Север');
          if (rust) await probes();
          await interrupt(child, rust);
          fs.writeFileSync(
            '/output/' + mode + '-' + owner + '.json',
            JSON.stringify({ metrics, current }, null, 2),
          );
          return metrics;
        },
        rust,
        restart,
        restart,
      );
    }
  } finally {
    caddy.kill();
  }
};

// The fixture only serves North, South and Moon. Missing real titles must fail visibly.
async function probes() {
  for (const [name, count] of Object.entries({
    'media-providers': 7,
    'media-platform': 8,
    'kodik-coverage': 31,
    'anime-matrix': 2,
  })) {
    await assert.rejects(
      promisify(execFile)(process.execPath, [`/probes/probe-${name}.mjs`], {
        env: { MEDIA_PROBE_BASE_URL: origin + '/api/v1', MEDIA_PROBE_IDS: '21' },
        timeout: 90000,
      }),
      ({ code, stdout, stderr }) => {
        fs.writeFileSync('/output/' + name + '.jsonl', stdout);
        assert.equal(code, 1);
        assert.equal(stderr, '');
        const rows = stdout
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
        assert.equal(rows.length, count);
        if (name === 'media-providers') {
          assert.ok(rows.every((row) => [404, 503].includes(row.status)));
        } else if (name === 'media-platform') {
          assert.ok(
            rows.every(
              (row) => row.result === 'FAIL' && /^(503 |No |Search results)/.test(row.error),
            ),
          );
        } else if (name === 'kodik-coverage') {
          assert.ok(
            rows
              .slice(0, -1)
              .every((row) => row.status === 'search-miss' || /^503 /.test(row.error)),
          );
          assert.equal(rows.at(-1).summary.anime.kodik, 0);
        } else {
          assert.equal(rows[0].aniListId, 21);
          assert.match(rows[0].error, /^503 /);
          assert.deepEqual(rows[1], { summary: { ERROR: 1 }, checked: 1 });
        }
        return true;
      },
    );
  }
}
