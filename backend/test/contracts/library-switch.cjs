const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');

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
    await require('./measure.cjs')({
      rows,
      target,
      paths,
      cookie,
      origin,
      owner,
      name,
      pid: children[owner === 'nest' ? 0 : 1].pid,
    });
    return true;
  }
  return { control, close: () => gate.close() };
};
