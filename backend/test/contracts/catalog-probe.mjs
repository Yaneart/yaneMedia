import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const [origin, owner, title] = process.argv.slice(2);
async function get(path) {
  const response = await fetch('http://127.0.0.1:18180/api/v1/media/' + path, {
    headers: { Origin: origin },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get('x-pilot-owner'), owner);
  return (await response.json()).data;
}
const legacy = await get('catalog/legacy');
assert.equal(legacy.title, title);
assert.deepEqual(await get('catalog/north'), legacy);
const feed = await get('home');
assert.deepEqual((await get('home/featured')).featured, feed.featured);
assert.deepEqual((await get('home/collections')).collections, feed.collections);
const times = [];
for (let i = -20; i < 600; i++) {
  const start = performance.now();
  const data = await get('home');
  if (i >= 0) times.push(performance.now() - start);
  assert.deepEqual(data, feed);
}
function rss(name) {
  const pid = readFileSync('/fixture/' + name + '.pid', 'utf8').trim();
  return Number(readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024;
}
console.log(
  JSON.stringify({
    p95: times.sort((a, b) => a - b)[569],
    nest: rss('nest'),
    axum: owner === 'axum' ? rss('axum') : 0,
  }),
);
