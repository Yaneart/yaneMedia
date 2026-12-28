import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const dir = process.argv[2];
execFileSync(
  'bun',
  [
    'build',
    'scripts/availability-contract.jsx',
    '--define',
    'import.meta.env={}',
    '--production',
    '--outdir',
    dir,
  ],
  { cwd: new URL('../../../frontend/', import.meta.url), maxBuffer: 16000000 },
);
const script = fs.readFileSync(dir + '/availability-contract.js');
const video = execFileSync('ffmpeg', [
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=160x90:rate=12:duration=6',
  '-c:v',
  'libvpx-vp9',
  '-movflags',
  'frag_keyframe+empty_moov',
  '-f',
  'mp4',
  'pipe:1',
]);
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  for (const mode of ['home', 'public']) {
    const trace = JSON.parse(fs.readFileSync(dir + '/' + mode + '-rust.json'));
    const data = trace.find((r) => r.path === 'north/availability' && r.phase === 'normal').result
      .data;
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text());
    });
    await page.clock.setFixedTime(new Date(data.checkedAt));
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url === 'https://web.test/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<body><script type="module" src="/player.js"></script>',
        });
      if (url === 'https://web.test/player.js')
        return route.fulfill({ contentType: 'application/javascript', body: script });
      if (url === 'https://cdn.test/b.mp4')
        return route.fulfill({
          contentType: 'video/mp4',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: video,
        });
      if (url === 'https://player.test/watch')
        return route.fulfill({ contentType: 'text/html', body: '<body>Test iframe' });
      return route.abort();
    });
    await page.goto('https://web.test/');
    assert.deepEqual(errors, []);
    await page.evaluate((v) => window.launch(v, 'mp4'), data);
    await page.waitForFunction(() => window.position > 0);
    await page.evaluate((v) => window.launch(v, 'embed'), data);
    await page.frameLocator('iframe').getByText('Test iframe').waitFor();
    assert.deepEqual(errors, []);
    console.log(mode, 'direct video played and iframe loaded');
    await page.close();
  }
} finally {
  await browser.close();
}
