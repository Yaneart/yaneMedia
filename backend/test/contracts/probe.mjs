import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';

const [origin, owner, original, variant] = process.argv.slice(2);
const base = 'http://127.0.0.1:18180';
async function get(path, expected = 'nest', status = 200) {
  const response = await fetch(base + path, {
    headers: { Origin: origin },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, status, path);
  assert.equal(response.headers.get('x-pilot-owner'), expected, path);
  return response;
}
if (owner === 'down') {
  await get(original, null, 502);
  await get('/api/v1/health');
  await get(variant);
  console.log('Stopped Axum: original 502, health and card 200');
  process.exit(0);
}
assert.match(await (await get('/robots.txt')).text(), /Sitemap:/);
const ws = new WebSocket('ws://127.0.0.1:18180/api/v1/friends/live', {
  origin,
  headers: { Cookie: 'yanemedia_session=' + 'x'.repeat(43) },
  handshakeTimeout: 3000,
});
ws.on('upgrade', (r) => assert.equal(r.statusCode, 101));
await once(ws, 'open');
ws.ping();
await once(ws, 'pong', { signal: AbortSignal.timeout(3000) });
ws.close();
const stream = await get(
  '/api/v1/media/work_00000000-0000-4000-8000-000000000001/availability/stream',
);
assert.match(stream.headers.get('content-type'), /text\/event-stream/);
let events = '';
for await (const chunk of stream.body) {
  events += Buffer.from(chunk).toString();
  if (events.includes('"step":2')) break;
}
assert.match(events, /data:.*"step":1.*\ndata:.*"step":2/s);
const direct = await fetch('http://127.0.0.1:3100' + original);
const bytes = Buffer.from(await direct.arrayBuffer());
assert.equal(direct.status, 200);
const times = [];
const series = [];
const p95 = (sample) => sample.toSorted((a, b) => a - b)[Math.ceil(sample.length * 0.95) - 1];
for (let i = -20; i < 600; i++) {
  const start = performance.now();
  const response = await get(original, owner);
  const body = Buffer.from(await response.arrayBuffer());
  if (i >= 0) times.push(performance.now() - start);
  assert.deepEqual(body, bytes);
  if (i >= 0 && (i + 1) % 200 === 0) series.push(p95(times.slice(-200)));
}
function rss(name) {
  const pid = readFileSync('/fixture/' + name + '.pid', 'utf8').trim();
  return Number(readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024;
}
console.log(
  JSON.stringify({
    p95: p95(times),
    series,
    nest: rss('nest'),
    axum: owner === 'axum' ? rss('axum') : 0,
  }),
);
