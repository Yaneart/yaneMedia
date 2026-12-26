const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { writeFileSync, readFileSync } = require('node:fs');

async function nest() {
  const root = require('./nest.cjs');
  const { NestFactory } = require('@nestjs/core');
  const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
  const app = await NestFactory.createApplicationContext(root, {
    logger: false,
    abortOnError: false,
  });
  try {
    const registry = app.get(MediaRegistryService);
    const cases = JSON.parse(readFileSync('/output/handover.json'));
    const samples = [];
    for (let i = 0; i < 220; i++) {
      const start = performance.now();
      for (const { method, input, result } of cases) {
        const value = await registry[method](input);
        assert.deepEqual(value instanceof Map ? [...value] : value, result);
      }
      if (i >= 20) samples.push(performance.now() - start);
    }
    console.log('samples=' + JSON.stringify(samples));
    console.log('peak=' + process.resourceUsage().maxRSS);
  } finally {
    await app.close();
  }
}

if (require.main === module) void nest();

module.exports = async ({ connected, snapshot, cases }) => {
  assert.deepEqual(
    cases.map(({ method }) => method),
    ['resolve', 'resolveRefs', 'resolveRoutes', 'resolve', 'resolveOrMergeVerified'],
  );
  writeFileSync(
    '/output/handover.json',
    JSON.stringify(cases.map(({ method, input, result }) => ({ method, input, result }))),
  );
  const report = [];
  await connected('postgres', async (observer) => {
    await observer.query('create extension pg_stat_statements');
    for (const mode of ['home', 'public']) {
      for (const runtime of ['nest', 'rust']) {
        const rust = runtime === 'rust';
        const db = rust ? 'from_nest' : 'from_rust';
        await observer.query(
          'create database ' + db + ' template ' + (rust ? 'merge_baseline' : 'merge_replay'),
        );
        const before = await connected(db, snapshot);
        await observer.query('select pg_stat_statements_reset()');
        const env = {
          ...process.env,
          DATABASE_URL: 'postgresql://pilot:pilot@127.0.0.1:5432/' + db,
          PORT: '3100',
          FRONTEND_ORIGIN: 'http://localhost:5173',
          MEDIA_ASSETS_ROOT: '/fixture/media',
          PROFILE_ASSETS_ROOT: '/fixture/profile',
          PLAYBACK_AD_VIDEOS_ROOT: '/fixture/ads',
          TORRENT_STREAMING_ENABLED: 'false',
          PROBE_MODE: mode,
        };
        const output = execFileSync(
          rust ? '/probe' : process.execPath,
          rust
            ? ['--ignored', '--exact', 'registry::tests::handover', '--nocapture']
            : ['-r', 'ts-node/register/transpile-only', __filename, mode, '--registry'],
          { encoding: 'utf8', env, timeout: 30000 },
        );
        if (rust) assert.match(output, /test result: ok\. 1 passed;/);
        const samples = JSON.parse(output.match(/^samples=(.*)$/m)[1]);
        assert.equal(samples.length, 200);
        const peakKiB = Number(output.match(/^peak=(\d+)/m)[1]);
        const {
          rows: [stats],
        } = await observer.query(
          `
          select sum(calls)::int calls, sum(shared_blks_hit)::int hits, sum(shared_blks_read)::int reads
          from pg_stat_statements where dbid=(select oid from pg_database where datname=$1)`,
          [db],
        );
        assert.ok(stats.calls >= cases.length * 220);
        assert.deepEqual(await connected(db, snapshot), before);
        await observer.query('drop database ' + db);
        const metrics = {
          mode,
          runtime,
          p95ms: samples.sort((a, b) => a - b)[189],
          peakKiB,
          ...stats,
        };
        console.log(JSON.stringify(metrics));
        report.push({ ...metrics, samples });
      }
    }
  });
  writeFileSync('/output/metrics.json', JSON.stringify(report, null, 2));
};
