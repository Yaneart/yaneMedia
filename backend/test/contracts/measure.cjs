const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

module.exports = async function measure({
  rows,
  target,
  paths,
  cookie,
  origin,
  owner,
  name,
  pid,
  verifyReplies = false,
  http = fetch,
}) {
  const samples = [],
    replies = [];
  for (let i = -8; i < 40; i++) {
    if (i === 0) await rows('select pg_stat_statements_reset()');
    const start = performance.now();
    const res = await http(target + paths[(i + 8) % paths.length], {
      headers: { cookie, origin },
      signal: AbortSignal.timeout(3000),
    });
    const body = await res.json();
    if (i >= 0) samples.push(performance.now() - start);
    assert.equal(res.status, 200);
    assert(body.data);
    if (i >= 0 && i < paths.length) replies.push(body.data);
    else if (i >= paths.length && verifyReplies)
      assert.deepEqual(body.data, replies[i % paths.length]);
    assert.equal(res.headers.get('x-pilot-owner'), owner);
    assert.equal(
      res.headers.get('cache-control'),
      res.url.endsWith('/settings') ? 'private, no-store' : 'no-store',
    );
  }
  const [{ calls, boundaries }] = await rows(`select sum(calls)::int calls,
      coalesce(sum(calls) filter (where query like 'BEGIN%' or query='COMMIT'),0)::int boundaries
      from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
      and query not like '%pg_stat_statements%'`);
  assert(calls >= 40);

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
  return replies;
};
