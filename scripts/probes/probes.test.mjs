import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { promisify } from 'node:util';

function run(name, env, ...args) {
  return promisify(execFile)(process.execPath, [`probe-${name}.mjs`, ...args], {
    cwd: import.meta.dirname,
    env,
    timeout: 10000,
  });
}

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  return { MEDIA_PROBE_BASE_URL: base, DISCOVERY_PROBE_BASE_URL: base };
}

test('reject invalid selections before requesting media', async (t) => {
  let requests = 0;
  const urls = await fixture(t, (_, res) => {
    requests++;
    res.end('{}');
  });
  for (const env of [
    { MEDIA_PROBE_IDS: '21,unknown' },
    { MEDIA_PROBE_IDS: '9999999' },
    { MEDIA_PROBE_CONCURRENCY: '0' },
    { MEDIA_PROBE_CONCURRENCY: 'NaN' },
  ]) {
    await assert.rejects(run('anime-matrix', { ...urls, ...env }), {
      code: 1,
      stdout: '',
      stderr: /MEDIA_PROBE_/,
    });
  }
  await assert.rejects(run('discovery', urls, '--unknown'), {
    code: 1,
    stdout: '',
    stderr: /--unknown/,
  });
  assert.equal(requests, 0);
});

test('standalone HTTP probes complete and emit JSON lines', async (t) => {
  const episode = { seasonNumber: 1, episodeNumber: 1, absoluteEpisodeNumber: 1 };
  const urls = await fixture(t, async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const send = (data) => res.end(JSON.stringify({ data }));
    if (pathname.endsWith('/search')) {
      const type = searchParams.get('type');
      if (type)
        return send(
          [1999, 2006, 2023, 2001, 2011, 2024, 2014, 2008].map((year) => ({
            type,
            year,
            mediaRef: type + ':' + year,
          })),
        );
      const start = Number(searchParams.get('offset'));
      return send(Array.from({ length: 49 }, (_, i) => ({ mediaRef: 'movie:' + (start + i) })));
    }
    if (pathname.endsWith('/resolve')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const items = JSON.parse(body).mediaRefs.map((mediaRef) => ({ mediaRef }));
      return send({ items, matches: items.map((item, requestIndex) => ({ item, requestIndex })) });
    }
    if (pathname.endsWith('/availability')) {
      return send({
        episodes: [episode],
        sources: [
          { provider: 'kodik-streaming', kind: 'embed' },
          { provider: 'direct', kind: 'mp4' },
        ],
      });
    }
    const mediaRef = decodeURIComponent(pathname.split('/').at(-1));
    return send({ details: { mediaRef, type: 'anime', animeKind: 'tv', episodes: [episode] } });
  });
  for (const [name, count] of Object.entries({
    discovery: 6,
    'media-providers': 7,
    'media-platform': 9,
    'kodik-coverage': 31,
    'anime-matrix': 3,
  })) {
    const { stdout } = await run(name, {
      ...urls,
      MEDIA_PROBE_IDS: '21,20',
    });
    const rows = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(rows.length, count, name);
    if (name === 'anime-matrix')
      assert.deepEqual(rows.at(-1), { summary: { DIRECT: 2 }, checked: 2 });
  }
});
