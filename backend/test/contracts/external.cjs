const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');

const { prepare, connected } = require('./postgres.cjs');
const { run, registry } = require('./catalog.cjs');
const { seed, hash } = require('./catalog-fixture.cjs');

function calls() {
  return fs
    .readFileSync('/fixture/calls', 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse);
}

async function waitFor(status) {
  for (let i = 0; i < 200; i++) {
    if (calls().some((call) => call.status === status)) return;
    await sleep(10);
  }
  assert.fail('Provider did not reach ' + status);
}

function files() {
  const root = '/fixture/media/';
  return Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true })
      .sort()
      .filter((p) => fs.statSync(root + p).isFile())
      .map((p) => [p, hash(fs.readFileSync(root + p))]),
  );
}

async function record(db) {
  const state = async () => ({ ...(await registry(db)), files: files() });
  const before = await state();
  let previous = before;
  const requests = [];
  async function request(path, method = 'GET', body) {
    fs.writeFileSync('/fixture/calls', '');
    const headers = {
      Origin: 'http://localhost:5173',
      'User-Agent': 'Fixture/1',
      ...(body && { 'Content-Type': 'application/json' }),
    };
    const stream = path.endsWith('/stream');
    if (stream) {
      headers.Accept = 'text/event-stream';
      fs.writeFileSync('/fixture/hold', '');
    }
    const route = path.startsWith('/') ? path : '/api/v1/media/' + path;
    const controller = new AbortController();
    const pending = fetch('http://127.0.0.1:3100' + route, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    if (path.includes('hang.png')) {
      await waitFor('waiting');
      controller.abort();
      await assert.rejects(pending, { name: 'AbortError' });
      await waitFor('aborted');
      assert.deepEqual(await state(), previous);
      requests.push({ path, method, headers, status: 'disconnect', calls: calls() });
      return;
    }
    const response = await pending;
    const fields = Object.fromEntries(response.headers);
    delete fields.date;
    const chunks = [];
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk);
      // Release VideoHUB only once a complete Collaps frame has crossed HTTP.
      if (
        stream &&
        fs.existsSync('/fixture/hold') &&
        Buffer.concat(chunks).toString().includes('\n\n')
      )
        fs.unlinkSync('/fixture/hold');
    }
    const bytes = Buffer.concat(chunks);
    const type = fields['content-type'] ?? '';
    const result = type.startsWith('image/')
      ? hash(bytes)
      : type.includes('json') && bytes.length
        ? JSON.parse(bytes)
        : bytes.toString();

    const row = {
      path,
      method,
      headers,
      body,
      status: response.status,
      fields,
      result,
      calls: calls(),
    };
    const after = await state();
    if (JSON.stringify(previous) !== JSON.stringify(after)) row.after = previous = after;
    requests.push(row);

    return row;
  }
  await request('kids');
  await request('kids/search?query=North');
  await request('kids/search?query=Broken');
  await request('kids/details/south');
  await request('kids/details/north');
  await request('search?query=North&type=movie');
  await request('search?country=US&type=movie');
  await request('search?country=US');
  assert.equal((await request('south')).status, 404);
  await request('north');
  await request('summaries/resolve', 'POST', { mediaRefs: ['imdb:tt0000001', 'imdb:tt0000002'] });
  await request('north/recommendations');
  await request('releases?type=movie&period=recent&page=1');
  await request('releases?type=series&period=schedule&page=1');
  const stream = await request('north/availability/stream');
  const frames = stream.result
    .trim()
    .split('\n\n')
    .map((frame) => JSON.parse(frame.split('data: ')[1]));
  assert.deepEqual(
    frames.map((f) => f.state),
    ['pending', 'pending', 'complete'],
  );
  assert.deepEqual(
    frames.map((f) => f.availability.sources.map((s) => s.kind)),
    [['embed'], ['embed', 'mp4'], ['embed', 'mp4']],
  );
  const ordinary = await request('north/availability');
  assert.deepEqual(frames.at(-1).availability, ordinary.result.data);
  const image = 'url=' + encodeURIComponent('https://image.tmdb.org/t/p/w500/north.png');
  await request('artwork/external?' + image);
  await request('artwork/poster?width=192&' + image);
  await request('artwork/backdrop?width=640&' + image);
  await request('artwork/external?' + image.replace('north', 'hang'));
  await request('artwork/external?' + image.replace('north', 'limit'));
  await request('artwork/external?' + image.replace('north', 'cold'));
  await request('/robots.txt');
  await request('/sitemap.xml');
  await request('/movies/');
  await request('/movies', 'HEAD');
  await request('/media/north');
  await request('/media/north?share=telegram');
  await request('/profile');
  return { before, requests };
}

async function main() {
  await prepare();
  await connected('fixture', async (db) => {
    await seed(db);
    // South deliberately disagrees with the provider year.
    await db.query("update media_catalog_items set year=2025 where media_ref='imdb:tt0000001'");
    await db.query(
      "update media_collections set stable_id='kids-test' where stable_id='home-editorial-picks'",
    );
    await db.query(
      "insert into media_work_aliases(namespace,value,media_ref) select 'tmdb',right(media_ref,1),media_ref from media_works where slug in ('north','south')",
    );
  });
  process.env.EXTERNAL_FIXTURE = '1';
  let baseline;
  for (const mode of ['home', 'public'])
    for (const n of [1, 2]) {
      const trace = await run(mode, mode + '_' + n, record);
      const json = JSON.stringify(trace);
      assert.doesNotMatch(
        fs.readFileSync('/output/' + mode + '_' + n + '.log', 'utf8'),
        /fixture-only-key/,
      );
      assert.doesNotMatch(json, /fixture-only-key|api_key|authorization|set-cookie/i);
      console.log(mode, n, trace.requests.length, 'requests', hash(json));
      baseline ??= trace;
      compare(trace, baseline);
    }
  negatives(baseline);
  console.log('5 mutations detected');
  assert.equal(
    hash(JSON.stringify(baseline)),
    'bdc15b0e1f1134dc02a14ffef62f4aadde7c126a3b456e17512f7d1a5e34e3cf',
  );
}

function compare(trace, baseline) {
  assert.deepEqual(trace, baseline);
}

function negatives(baseline) {
  for (const mutate of [
    (get) => {
      get('north').result.data.details.title = 'Changed';
    },
    (get) => {
      const row = get('north/availability/stream');
      const frames = row.result.split('\n\n');
      [frames[1], frames[2]] = [frames[2], frames[1]];
      row.result = frames.join('\n\n');
    },
    (get) => {
      get('kids').after.works.at(-1).redirect_media_ref = null;
    },
    (get) => {
      get('artwork/external').after.files = { ...baseline.before.files };
    },
    (get) => {
      get('kids/search').calls.pop();
    },
  ]) {
    const copy = structuredClone(baseline);
    mutate((path) => copy.requests.find((row) => row.path.split('?')[0] === path));
    assert.throws(() => compare(copy, baseline), assert.AssertionError);
  }
}

main();
