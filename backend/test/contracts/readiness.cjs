const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const { prepare, connected } = require('./postgres.cjs');

async function check(db) {
  const root = '/fixture/media';
  mkdirSync(root);
  const servers = [
    ['node', ['-r', 'ts-node/register/transpile-only', 'test/contracts/nest.cjs', 'public']],
    ['/public-server', []],
  ].map(([cmd, args], i) => {
    const port = String(3100 + i);
    const env = {
      ...process.env,
      PORT: port,
      FRONTEND_ORIGIN: 'http://localhost:5173',
      MEDIA_ASSETS_ROOT: root,
      PROFILE_ASSETS_ROOT: '/fixture/profile',
      PLAYBACK_AD_VIDEOS_ROOT: '/fixture/ads',
      TORRENT_STREAMING_ENABLED: 'true',
    };
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'ignore', 'inherit'] });
    const base = 'http://127.0.0.1:' + port;
    return {
      child,
      base,
      rejectStartup() {
        const result = spawnSync(cmd, args, {
          env: { ...env, PORT: '3200' },
          timeout: 20000,
          encoding: 'utf8',
        });
        assert.equal(result.status, 1, base + ' startup');
        assert.match(
          result.stderr,
          i ? /PostgreSQL connection failed/ : /not currently accepting connections/,
        );
      },
      verify() {
        execFileSync(
          'node',
          ['test/contracts/http.mjs', base, '--readiness', ...(i ? ['--axum'] : [])],
          { stdio: 'inherit' },
        );
      },
    };
  });
  async function ads(status) {
    for (const { base } of servers) {
      const response = await fetch(base + '/api/v1/playback/ads', {
        signal: AbortSignal.timeout(8000),
      });
      assert.equal(response.status, status, base + ' ads ' + response.status);
      assert.deepEqual(
        await response.json(),
        status === 200
          ? { data: null }
          : { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
      );
    }
  }
  try {
    for (const { child, base, verify } of servers) {
      for (let i = 0; ; i++) {
        assert(child.exitCode === null && i < 200, base);
        if ((await fetch(base + '/api/v1/health').catch(() => null))?.ok) break;
        await wait(100);
      }
      verify();
    }
    await ads(200);
    // Only the disposable database created by run.sh is reachable here.
    await db.query('ALTER DATABASE pilot ALLOW_CONNECTIONS false');
    const { rows } = await db.query(
      "SELECT pg_terminate_backend(pid, 3000) AS stopped FROM pg_stat_activity WHERE datname='pilot'",
    );
    assert(rows.length >= 2 && rows.every((row) => row.stopped));
    await ads(500);
    servers[0].verify();
    const ready = () => fetch(servers[1].base + '/api/v1/health/ready');
    assert.equal((await ready()).status, 503);
    assert.equal((await fetch(servers[1].base + '/api/v1/health')).status, 200);
    for (const server of servers) server.rejectStartup();
    await db.query('ALTER DATABASE pilot ALLOW_CONNECTIONS true');
    await ads(200);
    assert.equal((await ready()).status, 200);
    console.log('Both servers recovered without restart');
  } finally {
    for (const { child } of servers) child.kill();
  }
}

prepare().then(() => connected('postgres', check));
