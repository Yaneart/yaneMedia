/* global client, connections, document, old, RTCPeerConnection, tracks, video */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const dir = process.argv[2];
const switching = process.argv[3] === '--room-switch';
const states = [];
const ref = 'work_00000000-0000-4000-8000-000000000001';
const secret = readFileSync(dir + '/secret', 'utf8');
let socket;
const server = createServer((client) => {
  const upstream = connect(socket);
  client.on('error', () => client.destroy()).on('close', () => upstream.destroy());
  upstream.on('error', () => upstream.destroy()).on('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
});
const browsers = [];
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  writeFileSync(dir + '/origin', origin);
  for (const color of ['blue', 'green']) {
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=80x48:r=5:d=100',
      '-c:v',
      'libvpx-vp9',
      '-g',
      '5',
      dir + '/' + color + '.mp4',
    ]);
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=' + (color === 'blue' ? 440 : 680) + ':duration=4:sample_rate=48000',
      dir + '/' + color + '.wav',
    ]);
    browsers.push(
      await chromium.launch({
        args: [
          '--use-file-for-fake-audio-capture=' + dir + '/' + color + '.wav',
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
          '--autoplay-policy=no-user-gesture-required',
        ],
      }),
    );
  }
  for (const name of switching ? ['nest', 'axum', 'rollback'] : ['public_1', 'public_2']) {
    socket = dir + '/' + name + '.sock';
    for (let i = 0; !existsSync(socket); i++) {
      assert(i < 450 && !existsSync(dir + '/failed'), name);
      await wait(100);
    }
    const pages = [];
    const traffic = [];
    const errors = [];
    const bodies = [];
    try {
      for (const [i, browser] of browsers.entries()) {
        const page = await browser.newPage({
          storageState: states[i],
          viewport: { width: i ? 390 : 1440, height: 850 },
        });
        pages.push(page);
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('requestfinished', (request) => {
          if (request.url().startsWith(origin + '/api/'))
            bodies.push(
              request
                .response()
                .then((r) => (r.status() === 204 ? '' : r.text()))
                .catch(() => {
                  errors.push('Missing API response body');
                  return '';
                }),
            );
        });
        page.on('response', (r) => {
          const path = new URL(r.url()).pathname;
          if (
            (switching || name === 'public_2') &&
            /^\/api\/v1\/(rooms|friends|continue-watching|auth\/me)/.test(path) &&
            r.headers()['x-pilot-owner'] !==
              (name === 'public_2' || name === 'axum' ? 'axum' : 'nest')
          )
            errors.push('Unexpected owner ' + path);
          if (r.status() >= 400 && !(!switching && r.status() === 404 && path.endsWith('/chat')))
            errors.push(r.status() + ' ' + path);
        });
        const frames = [];
        traffic.push(frames);
        page.on('websocket', (ws) => {
          for (const event of ['framesent', 'framereceived'])
            ws.on(event, ({ payload }) => frames.push(String(payload)));
        });
        page.on('request', (r) => {
          if (r.url().startsWith(origin + '/api/')) frames.push(r.url(), r.postData() ?? '');
        });
        await device(page, i, origin);
      }
      const sources = await Promise.all(pages.map((p) => p.evaluate(() => video.src)));
      assert.notEqual(sources[0], sources[1]);
      await scenario(...pages);
      console.log('checking API and WS');
      const responses = (await Promise.all(bodies)).join('\n');
      for (const [i, frames] of traffic.entries()) {
        const wire = frames.join('\n') + '\n' + responses;
        if (switching) {
          const state = await pages[i].context().storageState();
          const session = (s) => s.cookies.find((c) => c.name === 'yanemedia_session')?.value;
          assert(session(state) && (!states[i] || session(state) === session(states[i])));
          states[i] = state;
        }
        const source = await pages[i].evaluate(() => video.src);
        assert.equal(source, sources[i]);
        assert(
          !sources.some((url) => wire.includes(url)) &&
            !wire.includes(secret) &&
            !wire.includes('/private-'),
        );
        const peer = traffic[1 - i]
          .filter((f) => f.startsWith('{'))
          .map((f) => JSON.parse(f))
          .filter((m) => m.turn);
        assert(peer.length > 0);
        for (const { turn } of peer) assert(!wire.includes(turn.credential));
      }

      assert.deepEqual(errors, []);
      console.log(name, 'two Web clients passed');
    } finally {
      await Promise.all(pages.map((p) => p.close()));
    }
    writeFileSync(dir + '/' + name + '.done', '');
  }
} catch (error) {
  writeFileSync(dir + '/failed', '');
  throw error;
} finally {
  server.close();
  await Promise.all(browsers.map((b) => b.close()));
}

async function device(page, i, origin) {
  page.setDefaultTimeout(9000);

  const color = i ? 'green' : 'blue';
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin + '/web.js') return route.fulfill({ path: dir + '/public.js' });
    if (url === origin + '/private-' + color)
      return route.fulfill({ path: dir + '/' + color + '.mp4' });
    if (
      url === origin.replace('http:', 'ws:') + '/api/v1/friends/live' ||
      url.startsWith(origin + '/api/v1/')
    )
      return route.continue();
    return route.abort();
  });
  await page.addInitScript(() => {
    window.connections = [];
    window.tracks = [];
    const media = navigator.mediaDevices;
    const get = media.getUserMedia.bind(media);
    media.getUserMedia = async (options) => {
      const stream = await get({
        ...options,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      tracks.push(...stream.getTracks());
      return stream;
    };
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor({ iceServers }) {
        super({ iceServers: iceServers.filter((s) => s.username), iceTransportPolicy: 'relay' });
        connections.push(this);
      }
    };
  });
  await page.goto(origin + '/api/v1/auth/me');
  await page.setContent(
    '<body><aside></aside><main></main><video muted></video><script type="module" src="/web.js"></script>',
  );
  if (!states[i]) {
    await page.waitForFunction(() => window.client?.status === 'guest');
    await page.evaluate((email) => client.login(email), i ? 'b@example.org' : 'a@example.org');
  }
  await page.waitForFunction(() => !!client.socket() && client.peer);
  if (states[i])
    assert.deepEqual(await page.evaluate(() => client.progress()), [[ref, i ? 42 : 12]]);
  await page.evaluate(async (color) => {
    window.video = document.querySelector('video');
    video.src = URL.createObjectURL(await (await fetch('/private-' + color)).blob());
    await new Promise((resolve) => (video.onloadedmetadata = resolve));
    video.currentTime = color === 'blue' ? 12 : 42;
  }, color);
  await page.waitForFunction(() => video.readyState >= 3 && !video.seeking);
  assert.equal(await page.evaluate(() => video.currentTime), i ? 42 : 12);
}
async function scenario(a, b) {
  const both = (fn) => Promise.all([a, b].map(fn));
  const join = async () => {
    await a.evaluate(() => client.post('invite', { userId: client.peer }));
    await b.waitForFunction(() => client.invitation);
    await b.evaluate(() => client.join());
    await both((p) => p.waitForFunction(() => client.room?.members.length === 2));
  };

  await a.evaluate(() => client.create());
  await a.waitForFunction(() => client.room);
  await join();
  await both((p) => p.evaluate(() => client.save()));
  await a.evaluate(() => client.post('waiting', { action: 'wait', version: 0 }));
  await a.evaluate(() => client.post('status', { status: 'ready', generation: 0 }));
  await b.evaluate(() => client.post('status', { status: 'loading', generation: 0 }));
  const command = (action, position) =>
    a.evaluate(
      ([action, positionSeconds]) =>
        client.post('playback', {
          action,
          positionSeconds,
          version: client.room.playback.version,
          provider: 'video',
          edition: 'default',
          durationSeconds: video.duration,
        }),
      [action, position],
    );
  const sync = async (target) => {
    await both((p) =>
      p.waitForFunction(
        (t) =>
          client.room.playback.playing && Math.abs(client.room.playback.positionSeconds - t) < 0.1,
        target,
      ),
    );
    await both((p) => p.evaluate(() => client.sync()));
    await both((p) =>
      p.waitForFunction(
        (t) => !video.paused && !video.seeking && video.currentTime > t + 0.5,
        target,
      ),
    );
    const [x, y] = await both((p) => p.evaluate(() => video.currentTime));
    console.log('positions', x, y);
    assert(Math.abs(x - y) < 0.9 && x < target + 5);
  };
  await command('play', 12);
  await both((p) =>
    p.waitForFunction(
      () => client.room.waitingFor.length === 1 && !client.room.playback.playing && video.paused,
    ),
  );
  await b.evaluate(() => client.post('status', { status: 'ready', generation: 0 }));
  await sync(12);
  await command('seek', 57);
  await sync(57);
  assert.deepEqual(await both((p) => p.evaluate(() => client.progress())), [
    [[ref, 12]],
    [[ref, 42]],
  ]);
  await both((p) => p.getByRole('button', { name: 'Чат комнаты' }).click());
  await a.getByPlaceholder('Сообщение…').fill('Hello room');
  await a.getByRole('button', { name: 'Отправить' }).click();
  await b.getByText('Hello room').waitFor();
  await b.evaluate(() => client.post('reactions', { emoji: '🔥' }));
  await a.waitForFunction(() => window.reaction === '🔥');
  await b.waitForFunction(() => window.reaction === '🔥');

  const dial = (p) => p.getByRole('button', { name: 'Войти в голосовой чат' }).click();
  await both(dial);
  await audio(a, b);
  const closed = (p) =>
    p.waitForFunction(
      () => connections.length && connections.every((pc) => pc.connectionState === 'closed'),
    );
  const stopped = (p) =>
    p.waitForFunction(() => tracks.length && tracks.every((t) => t.readyState === 'ended'));
  if (switching) {
    await a.evaluate(() => client.post('leave'));
    await both((p) => p.waitForFunction(() => !client.room));
    await both(closed);
    await both(stopped);
    for (const page of [a, b]) {
      const response = await page.request.get(new URL('/api/v1/rooms', page.url()).href);
      assert.equal(response.status(), 200);
      assert.deepEqual((await response.json()).data, { rooms: [], invitations: [] });
    }
    return;
  }
  await b.evaluate(() => {
    window.old = client.socket();
    old.close();
  });
  await both(closed);
  await stopped(b);
  await b.waitForFunction(() => client.socket() && client.socket() !== old);
  await b.evaluate(() => client.post('leave'));
  await b.waitForFunction(() => !client.room);
  await join();
  await dial(b);
  await audio(a, b);
  const id = await a.evaluate(() => client.room.id);
  await a.evaluate(() => client.block());
  await b.waitForFunction(() => !client.room);
  await a.waitForFunction(() => client.room.members.length === 1);
  await both(closed);
  await stopped(b);
  await a.getByRole('button', { name: 'Выйти из голосового чата' }).click();
  await stopped(a);
  assert.equal(
    await b.evaluate(async (id) => (await fetch('/api/v1/rooms/' + id + '/chat')).status, id),
    404,
  );
  await b.evaluate(() => {
    window.viewer = client.socket();
    window.events = [];
    window.viewer.addEventListener('message', (e) => window.events.push(e.data));
  });
  await a.evaluate(() => client.post('chat', { text: 'after-block' }));
  await a.evaluate(() => client.post('reactions', { emoji: '😂' }));
  await a.waitForFunction(() => window.reaction === '😂');
  // The reply on this socket follows all earlier queued frames.
  await b.evaluate(
    (room) => window.viewer.send(JSON.stringify({ type: 'join', room, attempt: 'blocked' })),
    id,
  );
  await b.waitForFunction(() =>
    window.events.some((f) => f.startsWith('{') && JSON.parse(f).type === 'denied'),
  );
  const frames = await b.evaluate(() =>
    window.events.filter((f) => /^(chat:|reaction:|\{)/.test(f)),
  );
  assert.equal(frames.length, 1);
  assert.deepEqual(JSON.parse(frames[0]), { room: id, type: 'denied', attempt: 'blocked' });
}

async function audio(...pages) {
  const bytes = await Promise.all(
    pages.map(async (page) => {
      // The production meter samples decoded audio. RTP alone can carry silence.
      await page.waitForFunction(() => document.querySelector('[data-speaking="true"]'));
      const read = () =>
        page.evaluate(async () => {
          const pc = connections.at(-1);
          const stats = await pc.getStats();
          const rows = [...stats.values()];
          const pair = stats.get(rows.find((r) => r.type === 'transport').selectedCandidatePairId);
          return {
            local: stats.get(pair.localCandidateId).candidateType,
            remote: stats.get(pair.remoteCandidateId).candidateType,
            bytes: rows.find((r) => r.type === 'inbound-rtp' && r.kind === 'audio').bytesReceived,
            kinds: pc.getSenders().map((s) => s.track?.kind),
          };
        });
      const first = await read();
      await page.waitForFunction(() => document.querySelector('[data-receiving="true"]'));
      for (let i = 0; i < 20; i++) {
        const sample = await read();
        assert.equal(sample.local, 'relay');
        assert.equal(sample.remote, 'relay');
        assert.deepEqual(sample.kinds, ['audio']);
        if (sample.bytes - first.bytes > 1000) return sample.bytes - first.bytes;
        await wait(200);
      }
      assert.fail('TURN audio stalled');
    }),
  );
  console.log('TURN audio bytes', bytes);
}
