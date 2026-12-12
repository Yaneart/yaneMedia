import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AuthRepository } from '../../src/auth/auth.repository';
import { SESSION_COOKIE_NAME } from '../../src/auth/session-cookie';
import { AppConfigModule } from '../../src/config/config.module';
import { DatabaseService } from '../../src/database/database.service';
import type { PlaybackAdSettingsDto } from '../../src/playback-ads/playback-ads.dto';
import { PlaybackAdsModule } from '../../src/playback-ads/playback-ads.module';
import { ApiResponseInterceptor } from '../../src/platform/http/api-response/api-response.interceptor';

@Module({
  providers: [
    {
      provide: ConfigService,
      useFactory: () =>
        new ConfigService({
          FRONTEND_ORIGIN: 'http://localhost:5173',
          PLAYBACK_AD_VIDEOS_ROOT: videoRoot,
        }),
    },
  ],
  exports: [ConfigService],
})
class TestConfigModule {}
let videoRoot: string;

describe('playback ads HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  let saved: PlaybackAdSettingsDto | undefined;
  const saveClips = jest.fn<void, [unknown]>();
  const writeEvent = jest.fn<void, [unknown[]]>();
  const deleteImpressions = jest.fn<void, [ReturnType<PgDialect['sqlToQuery']>]>();
  const clipIds = (urls: string[]) =>
    urls.map((url) => createHash('sha256').update(url).digest('hex'));
  const findUserBySessionHash = jest.fn();
  const settings: PlaybackAdSettingsDto = {
    enabled: true,
    videoUrls: ['https://cdn.example/spot.mp4?asset=demo', 'https://cdn.example/second.mp4'],
    prerollEnabled: false,
    midrollEnabled: true,
    skipAfterSeconds: 5,
    midrollIntervalMinutes: 30,
  };
  const cookie = `${SESSION_COOKIE_NAME}=${'a'.repeat(43)}`;
  const adminHeaders = { Cookie: cookie, 'X-YaneMedia-CSRF': '1' };

  beforeAll(async () => {
    videoRoot = await mkdtemp(join(tmpdir(), 'yane-ad-video-test-'));
    const module = await Test.createTestingModule({ imports: [PlaybackAdsModule] })
      .overrideModule(AppConfigModule)
      .useModule(TestConfigModule)
      .overrideProvider(AuthRepository)
      .useValue({ findUserBySessionHash })
      .overrideProvider(DatabaseService)
      .useValue({
        db: {
          select: () => ({
            from: () => ({
              limit: () => (saved ? [saved] : []),
              innerJoin: () => ({ groupBy: () => ({ orderBy: () => [] }) }),
            }),
          }),
          transaction: (run: (tx: unknown) => unknown) =>
            run({
              insert: () => ({
                values: (values: unknown) => ({
                  onConflictDoNothing: () => saveClips(values),
                  onConflictDoUpdate: ({ set }: { set: PlaybackAdSettingsDto }) => {
                    saved = set;
                  },
                }),
              }),
            }),
          execute: (query: SQL) => writeEvent(new PgDialect().sqlToQuery(query).params),
          delete: () => ({
            where: (query: SQL) => deleteImpressions(new PgDialect().sqlToQuery(query)),
          }),
        },
      })
      .compile();

    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(() => {
    saved = undefined;
    saveClips.mockClear();
    writeEvent.mockClear();
    deleteImpressions.mockClear();
    authorize('admin');
  });

  afterAll(async () => {
    await app?.close();
    if (videoRoot && dirname(resolve(videoRoot)) === resolve(tmpdir())) {
      await rm(videoRoot, { recursive: true });
    }
  });

  function authorize(
    role: 'user' | 'admin',
    sponsorship?: { sponsorSince: Date; sponsorUntil: Date | null },
  ) {
    findUserBySessionHash.mockReset().mockResolvedValue({
      id: 'test-account',
      role,
      displayName: 'Viewer',
      email: 'viewer@example.com',
      createdAt: new Date(),
      ...sponsorship,
    });
  }

  it('omits both ad placements for active sponsors and restores the policy after expiry', async () => {
    expect((await update({ ...settings, prerollEnabled: true })).status).toBe(200);
    const sponsorSince = new Date(Date.now() - 86_400_000);
    const request = () => fetch(`${baseUrl}/playback/ads`, { headers: { Cookie: cookie } });

    authorize('user', { sponsorSince, sponsorUntil: null });
    const permanent = await request();
    expect(permanent.headers.get('Cache-Control')).toBe('no-store');
    expect(await permanent.json()).toEqual({ data: null });

    authorize('user', { sponsorSince, sponsorUntil: new Date(Date.now() + 86_400_000) });
    expect(await (await request()).json()).toEqual({ data: null });

    authorize('user', { sponsorSince, sponsorUntil: new Date(Date.now() - 1) });
    const expected = { data: { prerollEnabled: true, midrollEnabled: true } };
    expect(await (await request()).json()).toMatchObject(expected);
    expect(await (await fetch(`${baseUrl}/playback/ads`)).json()).toMatchObject(expected);
  });

  function update(body: unknown, headers: Record<string, string> = adminHeaders) {
    return fetch(`${baseUrl}/admin/playback-ads`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  it('defaults to disabled and reads newly saved policies without caching', async () => {
    const disabled = await fetch(`${baseUrl}/playback/ads`);
    expect(disabled.headers.get('Cache-Control')).toBe('no-store');
    expect(await disabled.json()).toEqual({ data: null });
    const admin = await fetch(`${baseUrl}/admin/playback-ads`, { headers: adminHeaders });
    expect(await admin.json()).toMatchObject({
      data: { enabled: false, videoUrls: [], skipAfterSeconds: 8 },
    });

    expect((await update(settings)).status).toBe(200);
    expect(await (await fetch(`${baseUrl}/playback/ads`)).json()).toEqual({
      data: {
        videoUrls: settings.videoUrls,
        clipIds: clipIds(settings.videoUrls),
        prerollEnabled: false,
        midrollEnabled: true,
        skipAfterSeconds: 5,
        midrollIntervalMinutes: 30,
      },
    });
    const replacement = { ...settings, enabled: false, skipAfterSeconds: 10 };
    expect(await (await update(replacement)).json()).toEqual({ data: replacement });
    expect(await (await fetch(`${baseUrl}/playback/ads`)).json()).toEqual({ data: null });
  });

  it('keeps a clip identifier when its queue position changes', async () => {
    await update(settings);
    const videoUrls = [...settings.videoUrls].reverse();
    await update({ ...settings, videoUrls });
    const { data } = (await (await fetch(`${baseUrl}/playback/ads`)).json()) as {
      data: { clipIds: string[] };
    };
    expect(data.clipIds).toEqual(clipIds(videoUrls));
    expect(saveClips.mock.calls[0]).toEqual(saveClips.mock.calls[1]);
  });

  it('uploads an MP4 as admin, mixes it with a URL, and serves byte ranges anonymously', async () => {
    const bytes = Buffer.from(
      '000000106674797069736f6d00000000000000096d6f6f7601000000096d64617402',
      'hex',
    );
    const upload = (headers: Record<string, string>, blob: Blob = new Blob([bytes])) => {
      const body = new FormData();
      body.append('name', 'Рекламный ролик.mp4');
      body.append('video', blob, 'upload.mp4');
      return fetch(`${baseUrl}/admin/playback-ads/videos`, { method: 'POST', headers, body });
    };

    expect((await upload({})).status).toBe(401);
    expect((await upload({ Cookie: cookie })).status).toBe(403);
    authorize('user');
    expect((await upload(adminHeaders)).status).toBe(403);
    authorize('admin');
    expect((await upload(adminHeaders, new Blob(['fake MP4']))).status).toBe(415);
    const uploaded = await upload(adminHeaders);
    expect(uploaded.status).toBe(201);
    const { data } = (await uploaded.json()) as { data: { videoUrl: string } };
    const { videoUrl } = data;
    expect(decodeURIComponent(videoUrl)).toMatch(/\/Рекламный ролик\.mp4$/);
    expect(await (await upload(adminHeaders)).json()).toEqual({ data });
    expect(
      (await update({ ...settings, videoUrls: [videoUrl.replace(/[a-f0-9]{64}/, '0'.repeat(64))] }))
        .status,
    ).toBe(400);

    const videoUrls = [...settings.videoUrls, videoUrl];
    expect((await update({ ...settings, videoUrls })).status).toBe(200);
    expect(await (await fetch(`${baseUrl}/playback/ads`)).json()).toMatchObject({
      data: { videoUrls, clipIds: clipIds(videoUrls) },
    });
    const range = await fetch(baseUrl + videoUrl, { headers: { Range: 'bytes=4-7' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('Content-Type')).toBe('video/mp4');
    expect(range.headers.get('Content-Range')).toBe(`bytes 4-7/${bytes.length}`);
    expect(await range.text()).toBe('ftyp');
    expect(
      (await fetch(baseUrl + videoUrl, { method: 'HEAD' })).headers.get('Content-Length'),
    ).toBe(String(bytes.length));
  });

  it('saves optional destinations in queue order and can clear them', async () => {
    const clickUrls = [null, 'https://advertiser.example/campaign'];
    expect(await (await update({ ...settings, clickUrls })).json()).toEqual({
      data: { ...settings, clickUrls },
    });
    expect(await (await fetch(`${baseUrl}/playback/ads`)).json()).toMatchObject({
      data: { clickUrls, clipIds: clipIds(settings.videoUrls) },
    });
    expect(
      await (await fetch(`${baseUrl}/admin/playback-ads`, { headers: adminHeaders })).json(),
    ).toEqual({ data: { ...settings, clickUrls } });
    expect(await (await update({ ...settings, clickUrls: [null, null] })).json()).toEqual({
      data: settings,
    });
    expect(await (await fetch(`${baseUrl}/playback/ads`)).json()).not.toHaveProperty(
      'data.clickUrls',
    );
  });

  it('accepts anonymous events with strict fields and restricts the report to administrators', async () => {
    const [clipId] = clipIds(settings.videoUrls);
    const impressionId = randomUUID();
    const event = { impressionId, clipId, placement: 'midroll', event: 'complete' };
    const post = (body: unknown, headers: Record<string, string> = { 'X-YaneMedia-CSRF': '1' }) =>
      fetch(`${baseUrl}/playback/ads/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    expect((await post(event, {})).status).toBe(403);
    expect((await post({ ...event, clipId: 'invalid' })).status).toBe(400);
    expect((await post({ ...event, event: 'adcomplete' })).status).toBe(400);
    expect((await post({ ...event, viewerId: 'private' })).status).toBe(400);
    expect((await post(event)).status).toBe(204);
    expect(writeEvent.mock.calls).toEqual([[[impressionId, 'midroll', false, 'complete', clipId]]]);
    const burst = await Promise.all(
      Array.from({ length: 12 }, () => post({ ...event, impressionId: randomUUID() })),
    );
    expect(burst.map(({ status }) => status)).toEqual(Array<number>(12).fill(204));

    const report = `${baseUrl}/admin/playback-ads/statistics`;
    expect((await fetch(report)).status).toBe(401);
    const response = await fetch(report, { headers: adminHeaders });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ data: [] });
    authorize('user');
    expect((await fetch(report, { headers: adminHeaders })).status).toBe(403);
  });

  it('clears impressions for one clip and placement with admin and CSRF protection', async () => {
    const [clipId] = clipIds(settings.videoUrls);
    const remove = (
      id: string,
      placement: string,
      headers: Record<string, string> = adminHeaders,
    ) =>
      fetch(`${baseUrl}/admin/playback-ads/statistics/${id}/${placement}`, {
        method: 'DELETE',
        headers,
      });

    expect((await remove(clipId, 'midroll', {})).status).toBe(401);
    expect((await remove(clipId, 'midroll', { Cookie: cookie })).status).toBe(403);
    expect((await remove('invalid', 'midroll')).status).toBe(400);
    expect((await remove(clipId, 'invalid')).status).toBe(400);
    authorize('user');
    expect((await remove(clipId, 'midroll')).status).toBe(403);
    expect(deleteImpressions).not.toHaveBeenCalled();
    authorize('admin');
    const response = await remove(clipId, 'midroll');
    expect(response.status).toBe(204);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(deleteImpressions).toHaveBeenCalledTimes(1);
    const [[query]] = deleteImpressions.mock.calls;
    expect(query.sql).toMatch(/"clip_id" = \$1 and .*"placement" = \$2/);
    expect(query.params).toEqual([clipId, 'midroll']);
  });

  it('requires an administrator and CSRF protection', async () => {
    expect((await update(settings, {})).status).toBe(401);
    expect((await update(settings, { Cookie: cookie })).status).toBe(403);
    expect(
      (await update(settings, { ...adminHeaders, Origin: 'https://other.example' })).status,
    ).toBe(403);
    authorize('user');
    expect((await update(settings)).status).toBe(403);
    expect((await fetch(`${baseUrl}/admin/playback-ads`, { headers: adminHeaders })).status).toBe(
      403,
    );
    expect(saved).toBeUndefined();
  });

  it.each([
    { videoUrls: ['http://cdn.example/spot.mp4'] },
    { videoUrls: ['https://user:secret@cdn.example/spot.mp4'] },
    { videoUrls: ['https:///cdn.example/spot.mp4'] },
    { videoUrls: ['https://cdn.example/spot.mp4', ' '] },
    { videoUrls: ['https://cdn.example/spot.mp4', false] },
    { videoUrls: 'https://cdn.example/spot.mp4' },
    { videoUrls: [] },
    { videoUrls: null },
    { videoUrls: undefined },
    { clickUrls: null },
    { clickUrls: ['https://advertiser.example'] },
    { clickUrls: [null, 42] },
    { clickUrls: [null, 'https://person:secret@advertiser.example'] },
    { clickUrls: ['javascript:alert(1)', null] },
    { skipAfterSeconds: 1.5 },
    { skipAfterSeconds: -1 },
    { midrollIntervalMinutes: 0 },
    { enabled: 'false' },
    { extra: true },
    { prerollEnabled: false, midrollEnabled: false },
  ])('rejects invalid settings %j without writing', async (invalid) => {
    expect((await update({ ...settings, ...invalid })).status).toBe(400);
    expect(saved).toBeUndefined();
  });
});
