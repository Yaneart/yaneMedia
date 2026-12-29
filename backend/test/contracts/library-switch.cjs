const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');

module.exports = async function handover(db, name, target, { children, origin }) {
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  await rows('create extension pg_stat_statements');
  const gate = require('./auth-gate.cjs')(rows, origin);
  gate.listen(3300, '127.0.0.1');
  await once(gate, 'listening');
  let owner = 'nest';
  async function control(path, cookie) {
    if (path === '/pilot' || path === '/rollback' || path === '/baseline') {
      owner = path === '/pilot' ? 'axum' : 'nest';
      execFileSync('caddy', ['reload', '--config', 'test/contracts/Caddyfile'], {
        env: { ...process.env, PILOT: owner === 'axum' ? 'switch-library' : 'switch-nest' },
        stdio: 'ignore',
      });
      if (path === '/rollback') {
        const stopped = once(children[1], 'exit', { signal: AbortSignal.timeout(5000) });
        assert(children[1].kill());
        await stopped;
      }
      return true;
    }
    if (path !== '/measure') return false;
    const paths = [
      '/history',
      '/favorites',
      '/continue-watching',
      '/media/work_00000000-0000-4000-8000-000000000002/rating',
    ];
    const samples = [];
    for (let i = -8; i < 40; i++) {
      if (i === 0) await rows('select pg_stat_statements_reset()');
      const start = performance.now();
      const res = await fetch(target + paths[(i + 8) % 4], {
        headers: { cookie, origin },
        signal: AbortSignal.timeout(3000),
      });
      const body = await res.json();
      if (i >= 0) samples.push(performance.now() - start);
      assert.equal(res.status, 200);
      assert(body.data);
      assert.equal(res.headers.get('x-pilot-owner'), owner);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    const [{ calls, boundaries }] = await rows(`select sum(calls)::int calls,
      coalesce(sum(calls) filter (where query like 'BEGIN%' or query='COMMIT'),0)::int boundaries
      from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
      and query not like '%pg_stat_statements%'`);
    assert(calls >= 40);
    const pid = children[owner === 'nest' ? 0 : 1].pid;
    const rss = readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1];
    console.log(
      name,
      owner,
      '40/40 p95 ms',
      samples.sort((a, b) => a - b)[37].toFixed(2),
      'RSS KiB',
      rss,
      'SQL',
      calls,
      'including BEGIN/COMMIT',
      boundaries,
    );
    return true;
  }
  return { control, close: () => gate.close() };
};
